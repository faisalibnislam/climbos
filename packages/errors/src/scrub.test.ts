import { afterEach, describe, expect, it, vi } from "vitest";
import { reportError, startErrors } from "./node.ts";
import { collectNothing, scrubEvent, scrubText } from "./scrub.ts";

describe("scrubText", () => {
  it("hides emails, phone numbers and what follows a URL's path", () => {
    expect(scrubText("Write to ann@x.com or +1 415 555 0100 at https://shop.com/cart?id=42#x")).toBe("Write to [email] or [phone] at https://shop.com/cart");
  });
  it("keeps short numbers and drops a URL's sign-in part", () => {
    expect(scrubText("Error 404 after 3 tries on https://bob:pw@shop.com/a/b")).toBe("Error 404 after 3 tries on https://shop.com/a/b");
  });
  it("clips long text to 300 characters", () => {
    expect(scrubText("a".repeat(2000)).length).toBeLessThanOrEqual(300);
  });
});

describe("scrubEvent", () => {
  it("keeps only the error itself, its tags and where the person went", () => {
    const event = {
      message: "Failed for ann@x.com",
      request: { url: "https://climbos.app/app/tests/abc?token=secret", method: "POST", data: "notes", cookies: { s: "1" }, headers: { cookie: "s=1" }, query_string: "token=secret" },
      user: { email: "ann@x.com", ip_address: "1.2.3.4" },
      extra: { pageText: "The page said hello" },
      contexts: { run: { id: "r" }, os: { name: "macOS" }, runtime: { name: "node" } },
      tags: { team: "acme", app: "web", route: "/app/tests/[id]" },
      server_name: "Anns-MacBook-Pro",
      exception: { values: [{ type: "Error", value: "x".repeat(2000), stacktrace: { frames: [{ filename: "a.js", vars: { note: "private" } }] } }] },
      breadcrumbs: [
        { category: "console", message: "persona Ann, 34" },
        { category: "navigation", data: { from: "/app?x=1", to: "/app/tests/abc?x=1" } },
      ],
    };
    const out = scrubEvent(event);
    expect(out.request).toEqual({ url: "https://climbos.app/app/tests/abc", method: "POST" });
    expect(out.user).toBeUndefined();
    expect(out.extra).toBeUndefined();
    expect(out.server_name).toBeUndefined();
    expect(out.contexts).toEqual({ os: { name: "macOS" }, runtime: { name: "node" } });
    expect(out.tags).toEqual({ app: "web", route: "/app/tests/[id]" });
    expect(out.message).toBe("Failed for [email]");
    expect(out.exception.values[0]!.value!.length).toBeLessThanOrEqual(300);
    expect(out.exception.values[0]!.stacktrace!.frames![0]).toEqual({ filename: "a.js" });
    expect(out.breadcrumbs).toEqual([{ category: "navigation", data: { from: "/app", to: "/app/tests/abc" } }]);
    expect(JSON.stringify(out)).not.toMatch(/ann@|secret|notes|hello|acme|Anns/);
  });
  it("reduces a full URL in a navigation breadcrumb to its path", () => {
    const out = scrubEvent({ breadcrumbs: [{ category: "navigation", message: "to ann@x.com", data: { to: "https://climbos.app/p/x?y=1#z" } }] });
    expect(out.breadcrumbs).toEqual([{ category: "navigation", message: "to [email]", data: { to: "/p/x" } }]);
  });
});

describe("startErrors", () => {
  afterEach(() => { vi.unstubAllEnvs(); });
  it("does nothing without a DSN", () => {
    vi.stubEnv("SENTRY_DSN", "");
    expect(startErrors({ app: "runner" })).toBe(false);
    expect(() => reportError(new Error("x"), { run: "r" })).not.toThrow();
  });
});

// Stands in for Sentry, so no test ever reaches it.
const sentry = vi.hoisted(() => ({ init: vi.fn(() => ({})), captureException: vi.fn(), onUncaughtExceptionIntegration: vi.fn(() => ({ name: "OnUncaughtException" })), onUnhandledRejectionIntegration: vi.fn(() => ({ name: "OnUnhandledRejection" })) }));
vi.mock("@sentry/node", () => sentry);

describe("startErrors with a DSN", () => {
  afterEach(() => { vi.unstubAllEnvs(); });
  it("starts Sentry without personal data, request traces or breadcrumbs, and reports with tags", async () => {
    vi.stubEnv("SENTRY_DSN", "https://key@o1.ingest.us.sentry.io/2");
    vi.stubEnv("CLIMBOS_ENV", "staging");
    expect(startErrors({ app: "helper", release: "1.7.1" })).toBe(true);
    reportError(new Error("boom"), { run: "r1" });
    await vi.waitFor(() => expect(sentry.captureException).toHaveBeenCalled());
    const o = (sentry.init.mock.calls[0] as unknown as [Record<string, unknown>])[0];
    expect(o).toMatchObject({ dsn: "https://key@o1.ingest.us.sentry.io/2", environment: "staging", release: "1.7.1", dataCollection: collectNothing, tracesSampleRate: 0, defaultIntegrations: false, initialScope: { tags: { app: "helper" } } });
    expect(o.integrations).toHaveLength(2);
    expect((o.beforeBreadcrumb as () => unknown)()).toBeNull();
    expect((o.beforeSend as (e: object) => object)({ user: { email: "ann@x.com" } })).toEqual({});
    expect(sentry.captureException).toHaveBeenCalledWith(expect.any(Error), { tags: { run: "r1" } });
  });
});
