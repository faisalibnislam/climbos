// Where a provider's redirect goes next: only to climbOS's own addresses, with one of climbOS's own words, never the provider's.
import { beforeEach, describe, expect, test, vi } from "vitest";
import { PROBLEMS } from "@/lib/connect";

const at = vi.hoisted(() => ({ cloud: vi.fn(), session: "s1" as string | null }));
vi.mock("server-only", () => ({}));
vi.mock("./cloud", async () => ({ cloud: at.cloud, site: () => "https://climbos.test", CloudError: (await import("@climbos/cloud/client")).CloudError }));
vi.mock("./session", () => ({ token: async () => at.session }));
const { CloudError } = await import("./cloud"), { back, finish, SETTINGS } = await import("./connect");
const google = await import("@/app/link/[home]/back/route"), app = await import("@/app/link/finish/route");

const q = (o: Record<string, string>) => new URLSearchParams(o), good = q({ state: "abc", code: "one-time" });
beforeEach(() => { at.session = "s1"; at.cloud.mockReset().mockResolvedValue({ provider: "gmail", label: "owner@example.test" }); });

describe("where a redirect goes next", () => {
  test("a finished one goes to Settings and says which kind it was", async () => {
    expect(await back("google", good, "s1")).toBe("/app/settings/accounts?connected=gmail");
    expect(at.cloud).toHaveBeenCalledExactlyOnceWith("connections.finish", { token: "s1", state: "abc", code: "one-time" });
  });
  test("one for the Mac app goes to the app, and the cloud isn't called", async () => {
    const to = new URL(await back("meta", q({ state: "m.a&b", code: "c=d&e" }), null));
    expect([to.protocol, to.host, to.searchParams.get("state"), to.searchParams.get("code")]).toEqual(["climbos:", "connect", "m.a&b", "c=d&e"]);
    expect(at.cloud).not.toHaveBeenCalled();
  });
  test("one cancelled for the Mac app closes its window with nothing to finish", async () => {
    const to = await back("google", q({ state: "m.a", error: "access_denied", error_description: "<script>", code: "x" }), null);
    expect(to).toBe("climbos://connect?state=m.a");
  });
  test("a cancelled one says so, never in the provider's words", async () => {
    const to = await back("google", q({ state: "abc", error: "access_denied", error_description: "<script>alert(1)</script>", error_reason: "user_denied" }), "s1");
    expect(to).toBe("/app/settings/accounts?problem=cancelled");
    expect(at.cloud).not.toHaveBeenCalled();
  });
  test("without a session the person signs in first and nothing is finished", async () => {
    expect(await back("google", good, null)).toBe("/sign-in?next=/app/settings/accounts");
    expect(at.cloud).not.toHaveBeenCalled();
  });
  test.each(["signed_out", "second_step"])("a session that has ended (%s) is the same as none", async (code) => {
    at.cloud.mockRejectedValue(new CloudError(code, "Sign in."));
    expect(await back("google", good, "s1")).toBe("/sign-in?next=/app/settings/accounts");
  });
  test("a refusal climbOS has a sentence for keeps its name", async () => {
    for (const code of Object.keys(PROBLEMS)) {
      at.cloud.mockRejectedValue(new CloudError(code, "Words that stay here."));
      expect(await back("google", good, "s1")).toBe(`/app/settings/accounts?problem=${code}`);
    }
  });
  test("any other failure is only “failed”", async () => {
    const said = vi.spyOn(console, "error").mockImplementation(() => {});
    for (const e of [new CloudError("weird", "x"), new CloudError("toString", "x"), new Error("one-time <b>")]) {
      at.cloud.mockRejectedValue(e);
      expect(await back("meta", good, "s1")).toBe("/app/settings/accounts?problem=failed");
    }
    expect(JSON.stringify(said.mock.calls)).not.toContain("one-time");
    said.mockRestore();
  });
  test("a redirect with no code or no state is a failure, and the cloud isn't asked", async () => {
    for (const o of [q({}), q({ state: "abc" }), q({ code: "x" })]) expect(await back("meta", o, "s1")).toBe("/app/settings/accounts?problem=failed");
    expect(at.cloud).not.toHaveBeenCalled();
  });
  test("it always stays on climbOS", async () => {
    const odd = ["https://evil.test", "//evil.test", "\r\nlocation: x", "../..", "<script>", "m.", "abc"];
    for (const state of odd) for (const code of ["", ...odd]) for (const error of ["", ...odd]) for (const session of [null, "s1"]) {
      expect(await back("google", q({ state, code, ...(error ? { error } : {}) }), session)).toMatch(/^(\/app\/settings\/accounts\?(connected|problem)=\w+$|\/sign-in\?next=\/app\/settings\/accounts$|climbos:\/\/connect\?state=)/);
    }
  });
  test("the Mac app's own window finishes what the system window began, and never goes round again", async () => {
    expect(await finish("app", q({ state: "m.a", code: "one-time" }), "s1")).toBe(`${SETTINGS}?connected=gmail`);
    expect(at.cloud).toHaveBeenCalledExactlyOnceWith("connections.finish", { token: "s1", state: "m.a", code: "one-time" });
  });
});

describe("the two addresses", () => {
  const ask = (path: string) => ({ nextUrl: new URL(`https://climbos.test${path}`) }) as never, home = (h: string) => ({ params: Promise.resolve({ home: h }) });
  const kept = (r: Response) => [r.headers.get("cache-control"), r.headers.get("referrer-policy")];
  test("both send the browser on, keep nothing and tell the next page nothing", async () => {
    const a = await google.GET(ask("/link/google/back?state=abc&code=one-time"), home("google")), b = await app.GET(ask("/link/finish?state=m.a&code=one-time"));
    for (const r of [a, b]) { expect(r.status).toBe(303); expect(r.headers.get("location")).toBe("https://climbos.test/app/settings/accounts?connected=gmail"); expect(kept(r)).toEqual(["no-store", "no-referrer"]); }
  });
  test("the Mac app's address is left as it is", async () => {
    expect((await google.GET(ask("/link/meta/back?state=m.a&code=x"), home("meta"))).headers.get("location")).toBe("climbos://connect?state=m.a&code=x");
  });
  test("the security headers put before every page don't undo that", async () => {
    vi.stubEnv("SITE_URL", "https://climbos.test");
    const { NextRequest } = await import("next/server"), { proxy } = await import("@/proxy"), rule = (path: string) => proxy(new NextRequest(`https://climbos.test${path}`, { headers: { host: "climbos.test" } })).headers.get("referrer-policy");
    for (const path of ["/link/google/back?code=x", "/link/finish?code=x", "/link/fake?state=x"]) expect(rule(path)).toBe("no-referrer");
    for (const path of ["/app", "/linked", "/connect"]) expect(rule(path)).toBe("strict-origin-when-cross-origin");
    vi.unstubAllEnvs();
  });
  test("only Google and Meta have one", async () => {
    const r = await google.GET(ask("/link/fake/back?state=abc&code=x"), home("fake"));
    expect(r.status).toBe(404);
    expect(at.cloud).not.toHaveBeenCalled();
  });
});
