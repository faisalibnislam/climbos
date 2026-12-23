// An error that was answered politely is still told to Sentry. Sentry and the backend are stand-ins, so nothing leaves this computer.
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

const sentry = vi.hoisted(() => ({ captureException: vi.fn(), flush: vi.fn(async () => true) }));
const at = vi.hoisted(() => ({ fails: null as unknown, does: null as unknown, after: vi.fn((work: () => unknown) => { void work(); }) }));
vi.mock("server-only", () => ({}));
vi.mock("@sentry/nextjs", () => sentry);
vi.mock("next/server", async (original) => ({ ...(await original<object>()), after: at.after }));
vi.mock("@climbos/cloud/client", async (original) => ({ ...(await original<object>()), cloud: () => async () => { throw at.fails; } }));
vi.mock("@/server/actions", () => ({ perform: async () => { throw at.does; } }));
vi.mock("@/server/session", () => ({ sameOrigin: () => true, token: async () => null }));
vi.mock("@/server/tests", () => ({ readable: () => "x" }));
const { lost } = await import("./lost"), { cloud, CloudError } = await import("./cloud"), { POST } = await import("@/app/api/rpc/route");
const told = async () => { await new Promise((go) => setTimeout(go, 5)); return sentry.captureException.mock.calls; };
const ask = async (e: unknown) => { at.does = e; return (await POST(new Request("https://climbos.test/api/rpc", { method: "POST", body: JSON.stringify({ fn: "runs.list" }) }))).status; };
beforeEach(() => { vi.stubEnv("SENTRY_DSN", "https://k@o1.ingest.us.sentry.io/2"); vi.stubEnv("CLOUD_URL", "https://x.test"); vi.stubEnv("WEB_SECRET", "w"); vi.spyOn(console, "error").mockImplementation(() => {}); sentry.captureException.mockClear(); sentry.flush.mockClear(); at.after.mockClear(); });
afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks(); });

describe("an error nobody would see", () => {
  test("is logged and sent with where it was, before the server goes to sleep", async () => {
    const e = new Error("no such thing");
    lost("export", e);
    expect(await told()).toEqual([[e, { tags: { route: "export" } }]]);
    expect(sentry.flush).toHaveBeenCalled(); expect(at.after).toHaveBeenCalledOnce();
    expect(console.error).toHaveBeenCalledWith("export", "no such thing");
  });
  test("is sent outside a request too, and never breaks the answer", async () => {
    at.after.mockImplementationOnce(() => { throw new Error("outside a request"); });
    lost("api", new Error("a")); expect(await told()).toHaveLength(1);
    sentry.captureException.mockImplementationOnce(() => { throw new Error("Sentry is down"); });
    expect(() => lost("api", new Error("b"))).not.toThrow(); await told();
  });
  test("only goes to the log while Sentry is off", async () => {
    vi.stubEnv("SENTRY_DSN", ""); lost("api", new Error("a"));
    expect(await told()).toEqual([]); expect(console.error).toHaveBeenCalled();
  });
});
describe("the database", () => {
  test("a failure there is sent with the function's name, and still thrown", async () => {
    at.fails = new CloudError("server", "climbOS had a problem.");
    await expect(cloud("runs.list" as never, {} as never)).rejects.toBe(at.fails);
    expect(await told()).toEqual([[at.fails, { tags: { route: "cloud runs.list" } }]]);
  });
  test("a plain no isn't a bug", async () => {
    for (const code of ["not_found", "forbidden", "invalid", "signed_out", "offline"]) { at.fails = new CloudError(code as never, "No."); await expect(cloud("runs.list" as never, {} as never)).rejects.toBe(at.fails); }
    expect(await told()).toEqual([]);
  });
});
describe("the app's own requests", () => {
  test("tell of a bug, also one that is answered as a request that can't be read", async () => {
    const bug = new RangeError("a"), type = new TypeError("x is undefined");
    expect([await ask(bug), await ask(type)]).toEqual([500, 400]);
    expect((await told()).map(([e]) => e as unknown)).toEqual([bug, type]);
  });
  test("don't tell of a refusal or a broken body", async () => {
    expect([await ask(new CloudError("forbidden", "No.")), await ask(new SyntaxError("x"))]).toEqual([403, 400]);
    expect(await told()).toEqual([]);
  });
});
