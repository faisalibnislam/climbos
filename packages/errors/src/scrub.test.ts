import { afterEach, describe, expect, it, vi } from "vitest";
import { reportError, startErrors } from "./node.ts";
import { codesOnly, collectNothing, scrubEvent, scrubText } from "./scrub.ts";

describe("scrubText", () => {
  it("hides emails, phone numbers and what follows a URL's path", () => {
    expect(scrubText("Write to ann@x.com or +1 415 555 0100 at https://shop.com/cart?id=42#x")).toBe("Write to [email] or [phone] at https://shop.com/cart");
  });
  it("keeps short numbers and drops a URL's sign-in part", () => {
    expect(scrubText("Error 404 after 3 tries on https://bob:pw@shop.com/a/b")).toBe("Error 404 after 3 tries on https://shop.com/a/b");
  });
  it("leaves out what a page said in a Playwright error: quoted text and markup", () => {
    const out = scrubText(`locator.click: getByText('Ann Smith, 42 Elm Road') resolved to <div class="card">Ann Smith owes $40</div> which intercepts pointer events\nCall log:\n  - waiting for "Pay Ann"`);
    expect(out).toBe("locator.click: getByText('…') resolved to … which intercepts pointer events");
    expect(out).not.toMatch(/Ann|Elm|owes|Call log/);
  });
  it("keeps only the first line of a React hydration error, not the text it compared", () => {
    const out = scrubText("Hydration failed because the server rendered text didn't match the client.\n\n  <Page>\n    <p>\n+     Hello Ann Smith\n-     Hello Bob Jones\n");
    expect(out).toBe("Hydration failed because the server rendered text didn't match the client.");
  });
  it("keeps ids and dates that look like long numbers", () => {
    expect(scrubText("run 550e8400-e29b-41d4-a716-446655440000 at 2026-12-21T10:00:00Z, call 415-555-0100")).toBe("run 550e8400-e29b-41d4-a716-446655440000 at 2026-12-21T10:00:00Z, call [phone]");
    expect(scrubText("on 2026-12-21 and 12345678-1234-1234-1234-123456789012")).toBe("on 2026-12-21 and 12345678-1234-1234-1234-123456789012");
  });
  it("removes the tokens of connected accounts, in an address too", () => {
    const tokens = ["ya29.a0AfH6SMBx-9_z", "ya29.c.b0Aaek-1", "1//0gHx-9_1234567890", "EAABsbCS1iHgBAKZCqZCZA1234567", "GOCSPX-a_b-1", "1%2F%2F0gHx-9_12345", "fake-access-1", "fake-refresh-1", "fake-meta-long"];
    for (const t of tokens) {
      expect(scrubText(`Refused ${t} for now`)).toBe("Refused [token] for now");
      expect(scrubText(`GET https://x.test/a/${t}/b failed`)).not.toContain(t);
      expect(scrubText(`token=${t}`)).toBe("token=[token]");
      expect(scrubText(`token%22${t}%22`)).toBe("token%22[token]%22");
    }
    expect(scrubText("EACH of 1/2 fake-news and EAAshort")).toBe("EACH of 1/2 fake-news and EAAshort");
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

describe("codesOnly", () => {
  const event = (value: string) => ({ exception: { values: [{ type: "Error", value: "cause: Ann's notes" }, { type: "Error", value }] } });
  it("sends a cloud error's code and class, never its words", () => {
    class CloudError extends Error { constructor(public code: string, m: string) { super(m); this.name = "CloudError"; } }
    expect(codesOnly(event("Ann Smith couldn't be saved"), new CloudError("invalid", "Ann Smith couldn't be saved")).exception!.values).toEqual([{ type: "Error", value: "" }, { type: "CloudError", value: "invalid" }]);
  });
  it("sends Claude's status, or the class of a Playwright error", () => {
    expect(codesOnly(event("529 overloaded for Ann"), Object.assign(new Error("529 overloaded for Ann"), { status: 529 })).exception!.values![1]).toEqual({ type: "Error", value: "status 529" });
    class TimeoutError extends Error {}
    expect(codesOnly(event("getByText('Ann') timed out"), new TimeoutError("getByText('Ann') timed out")).exception!.values![1]).toEqual({ type: "TimeoutError", value: "" });
    expect(codesOnly({ message: "Ann", exception: { values: [{ type: "Error", value: "x" }] } }, "a string about Ann")).toEqual({ exception: { values: [{ type: "Error", value: "" }] } });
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
  it("a Sentry that fails to start is logged, not left to crash the process", async () => {
    sentry.init.mockImplementationOnce(() => { throw new Error("bad DSN"); });
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    vi.stubEnv("SENTRY_DSN", "https://key@o1.ingest.us.sentry.io/2");
    vi.resetModules();
    const fresh = await import("./node.ts");
    expect(fresh.startErrors({ app: "runner" })).toBe(true);
    await vi.waitFor(() => expect(logged).toHaveBeenCalledWith("errors", "bad DSN"));
    fresh.reportError(new Error("x"));
    await new Promise((r) => setTimeout(r, 0));
    expect(sentry.captureException).not.toHaveBeenCalled();
    logged.mockRestore();
  });
  it("starts Sentry without personal data, request traces or breadcrumbs, and reports with tags", async () => {
    vi.stubEnv("SENTRY_DSN", "https://key@o1.ingest.us.sentry.io/2");
    vi.stubEnv("CLIMBOS_ENV", "staging");
    expect(startErrors({ app: "helper", release: "1.7.1" })).toBe(true);
    reportError(new Error("boom"), { run: "r1" });
    await vi.waitFor(() => expect(sentry.captureException).toHaveBeenCalled());
    const o = (sentry.init.mock.calls.at(-1) as unknown as [Record<string, unknown>])[0];
    expect(o).toMatchObject({ dsn: "https://key@o1.ingest.us.sentry.io/2", environment: "staging", release: "1.7.1", dataCollection: collectNothing, tracesSampleRate: 0, defaultIntegrations: false, initialScope: { tags: { app: "helper" } } });
    expect(o.integrations).toEqual([{ name: "OnUncaughtException" }]); // a promise nobody caught is told of by carryOn, and the runner goes on
    expect((o.beforeBreadcrumb as () => unknown)()).toBeNull();
    const send = o.beforeSend as (e: object, hint: object) => object;
    expect(send({ user: { email: "ann@x.com" } }, {})).toEqual({});
    expect(send({ exception: { values: [{ type: "Error", value: "The page said Ann" }] } }, { originalException: new Error("The page said Ann") })).toEqual({ exception: { values: [{ type: "Error", value: "" }] } });
    expect(sentry.captureException).toHaveBeenCalledWith(expect.any(Error), { tags: { run: "r1" } });
  });
});

describe("addresses that are keys", () => {
  it("lose the key and keep the page", () => {
    const at = (url: string) => (scrubEvent({ request: { url, method: "GET" } } as never) as { request?: { url?: string } } | null)?.request?.url;
    expect(["/r/AbC123_x", "/stop/tok-en", "/audit/s3cret", "/audit/news/k3y", "/api/updated/h00k"].map((p) => at(`https://climbos.app${p}?x=1`))).toEqual(["/r/", "/stop/", "/audit/", "/audit/news/", "/api/updated/"].map((p) => `https://climbos.app${p}[secret]`));
    expect(at("https://climbos.app/app/tests/66581e11-33b8-48b9-a123-561002443eb2")).toContain("/app/tests/66581e11");
    expect(scrubText("Failed at https://climbos.app/r/AbC123_x")).toBe("Failed at https://climbos.app/r/[secret]");
  });
});
