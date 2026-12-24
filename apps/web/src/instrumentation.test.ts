import { collectNothing } from "@climbos/errors";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Stands in for Sentry, so no test ever reaches it.
const sentry = vi.hoisted(() => ({ init: vi.fn(), captureRequestError: vi.fn(), captureException: vi.fn() }));
vi.mock("@sentry/nextjs", () => sentry);
const DSN = "https://pubkey@o1.ingest.us.sentry.io/2";

describe("error tracking on the web", () => {
  beforeEach(() => { vi.resetModules(); sentry.init.mockClear(); sentry.captureRequestError.mockClear(); sentry.captureException.mockClear(); });
  afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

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

  /** A window of its own for each test, so none hears another's errors. */
  const page = () => { const w = new EventTarget(); vi.stubGlobal("window", w); return { breaks: (error: unknown) => w.dispatchEvent(Object.assign(new Event("error"), { error })), rejects: (reason: unknown) => w.dispatchEvent(Object.assign(new Event("unhandledrejection"), { reason })) }; };
  const soon = () => new Promise((r) => setTimeout(r, 10));

  it("starts nothing in the browser without a DSN", async () => {
    vi.stubEnv("NEXT_PUBLIC_SENTRY_DSN", ""); const p = page();
    await import("./instrumentation-client"); p.breaks(new Error("x")); await soon();
    expect(sentry.init).not.toHaveBeenCalled();
  });
  it("isn't loaded while nothing goes wrong", async () => {
    vi.stubEnv("NEXT_PUBLIC_SENTRY_DSN", DSN); page();
    await import("./instrumentation-client"); await soon();
    expect(sentry.init).not.toHaveBeenCalled();
  });

  it("sends the browser's first errors through climbOS, scrubbed, once each, without replays or traces", async () => {
    vi.stubEnv("NEXT_PUBLIC_SENTRY_DSN", DSN); const p = page(), one = new Error("one"), two = new Error("two");
    await import("./instrumentation-client"); p.breaks(one); p.breaks(one); p.rejects(two); p.breaks(undefined);
    await vi.waitFor(() => expect(sentry.captureException).toHaveBeenCalledTimes(2));
    expect(sentry.captureException.mock.calls.map((c) => c[0])).toEqual([one, two]); expect(sentry.init).toHaveBeenCalledOnce();
    const o = (sentry.init.mock.calls[0] as unknown as [Record<string, unknown>])[0];
    expect(o).toMatchObject({ dsn: DSN, tunnel: "/api/errors", tracesSampleRate: 0, tracePropagationTargets: [], dataCollection: collectNothing, sendClientReports: false, initialScope: { tags: { app: "web" } } });
    expect(o.replaysSessionSampleRate ?? 0).toBe(0);
    expect((o.beforeBreadcrumb as (b: object) => unknown)({ category: "navigation", data: { to: "/app/tests/abc?x=1" } })).toEqual({ category: "navigation", data: { to: "/app/tests/abc" } });
    const kept = (o.integrations as (d: { name: string }[]) => { name: string }[])([{ name: "BrowserSession" }, { name: "Breadcrumbs" }, { name: "Replay" }, { name: "BrowserTracing" }, { name: "GlobalHandlers" }]);
    expect(kept.map((i) => i.name)).toEqual(["Breadcrumbs"]);
  });
  it("a page that breaks over and over is told of twenty times at most", async () => {
    vi.stubEnv("NEXT_PUBLIC_SENTRY_DSN", DSN); const p = page();
    await import("./instrumentation-client"); for (let n = 0; n < 50; n++) p.breaks(new Error(String(n)));
    await soon(); expect(sentry.captureException).toHaveBeenCalledTimes(20);
  });
});
