import { collectNothing } from "@climbos/errors";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Stands in for Sentry, so no test ever reaches it.
const sentry = vi.hoisted(() => ({ init: vi.fn(), captureRequestError: vi.fn() }));
vi.mock("@sentry/nextjs", () => sentry);
const DSN = "https://pubkey@o1.ingest.us.sentry.io/2";

describe("error tracking on the web", () => {
  beforeEach(() => { vi.resetModules(); sentry.init.mockClear(); sentry.captureRequestError.mockClear(); });
  afterEach(() => { vi.unstubAllEnvs(); });

  it("starts nothing on the server without a DSN", async () => {
    vi.stubEnv("SENTRY_DSN", "");
    const { register, onRequestError } = await import("./instrumentation");
    await register();
    await onRequestError(new Error("x"), { path: "/app", method: "GET", headers: {} }, { routerKind: "App Router", routePath: "/app", routeType: "render" });
    expect(sentry.init).not.toHaveBeenCalled();
    expect(sentry.captureRequestError).not.toHaveBeenCalled();
  });

  it("starts the server's tracking scrubbed and without traces once a DSN is set", async () => {
    vi.stubEnv("SENTRY_DSN", DSN);
    vi.stubEnv("NEXT_RUNTIME", "nodejs");
    const { register, onRequestError } = await import("./instrumentation");
    await register();
    const o = (sentry.init.mock.calls[0] as unknown as [Record<string, unknown>])[0];
    expect(o).toMatchObject({ dsn: DSN, environment: "production", tracesSampleRate: 0, tracePropagationTargets: [], dataCollection: collectNothing, initialScope: { tags: { app: "web" } } });
    expect((o.beforeSend as (e: object) => object)({ user: { email: "ann@x.com" } })).toEqual({});
    expect((o.beforeBreadcrumb as (b: object) => unknown)({ category: "console", message: "hi" })).toBeNull();
    await onRequestError(new Error("x"), { path: "/app", method: "GET", headers: {} }, { routerKind: "App Router", routePath: "/app", routeType: "render" });
    expect(sentry.captureRequestError).toHaveBeenCalledOnce();
  });

  it("starts nothing in the browser without a DSN", async () => {
    vi.stubEnv("NEXT_PUBLIC_SENTRY_DSN", "");
    await import("./instrumentation-client");
    await new Promise((r) => setTimeout(r, 0));
    expect(sentry.init).not.toHaveBeenCalled();
  });

  it("sends the browser's errors through climbOS, scrubbed, without replays or traces", async () => {
    vi.stubEnv("NEXT_PUBLIC_SENTRY_DSN", DSN);
    await import("./instrumentation-client");
    await vi.waitFor(() => expect(sentry.init).toHaveBeenCalled());
    const o = (sentry.init.mock.calls[0] as unknown as [Record<string, unknown>])[0];
    expect(o).toMatchObject({ dsn: DSN, tunnel: "/api/errors", tracesSampleRate: 0, tracePropagationTargets: [], dataCollection: collectNothing, sendClientReports: false, initialScope: { tags: { app: "web" } } });
    expect(o.replaysSessionSampleRate ?? 0).toBe(0);
    expect((o.beforeBreadcrumb as (b: object) => unknown)({ category: "navigation", data: { to: "/app/tests/abc?x=1" } })).toEqual({ category: "navigation", data: { to: "/app/tests/abc" } });
    const kept = (o.integrations as (d: { name: string }[]) => { name: string }[])([{ name: "BrowserSession" }, { name: "Breadcrumbs" }, { name: "Replay" }, { name: "BrowserTracing" }]);
    expect(kept.map((i) => i.name)).toEqual(["Breadcrumbs"]);
  });
});
