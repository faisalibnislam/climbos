// Where a provider's redirect goes next: only to climbOS's own addresses, with one of climbOS's own words, never the provider's.
import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { PROBLEMS } from "@/lib/connect";
import { safeNext } from "./google";

const at = vi.hoisted(() => ({ cloud: vi.fn(), session: "s1" as string | null }));
vi.mock("server-only", () => ({}));
vi.mock("./cloud", async () => ({ cloud: at.cloud, site: () => "https://climbos.test", CloudError: (await import("@climbos/cloud/client")).CloudError }));
vi.mock("./session", async (original) => ({ ...(await original<object>()), token: async () => at.session }));
const { NextRequest } = await import("next/server"), { CloudError } = await import("./cloud"), { arrive, finish, SETTINGS } = await import("./connect");
const google = await import("@/app/link/[home]/back/route"), app = await import("@/app/link/finish/route"), answer = await import("@/app/link/answer/route");

const q = (o: Record<string, string>) => new URLSearchParams(o), good = q({ state: "abc", code: "one-time" }), SIGN_IN = `/sign-in?next=${encodeURIComponent(`${SETTINGS}?problem=session`)}`, HERE = "https://climbos.test";
/** Where someone goes at once, without the cloud being asked. */
const goes = (from: "google" | "meta" | "app", o: URLSearchParams, session: string | null = "s1") => arrive(from, o, session).headers.get("location")!.replace(HERE, "");
beforeEach(() => { at.session = "s1"; at.cloud.mockReset().mockResolvedValue({ provider: "gmail", label: "owner@example.test", team: "t1" }); });

describe("coming back from a provider", () => {
  test("the Mac app's goes to the app", () => {
    const to = new URL(goes("meta", q({ state: "m.a&b", code: "c=d&e" }), null));
    expect([to.protocol, to.host, to.searchParams.get("state"), to.searchParams.get("code")]).toEqual(["climbos:", "connect", "m.a&b", "c=d&e"]);
  });
  test("one that ended without a code tells the Mac app why, in the same words as the browser's address and never the provider's", () => {
    for (const o of [{ error: "access_denied", error_description: "<script>", code: "x" }, { error: "server_error", error_description: "Their words" }, { error: "<b>" }, { error: "" }, {}]) {
      const web = new URLSearchParams(goes("google", q({ state: "abc", ...o } as Record<string, string>)).split("?")[1]).get("problem")!;
      expect(goes("google", q({ state: "m.a", ...o } as Record<string, string>), null)).toBe(`climbos://connect?state=m.a&problem=${web}`);
      expect(Object.keys(PROBLEMS)).toContain(web);
    }
  });
  test("the Mac app knows every word it can be sent, and no other", () => {
    const swift = readFileSync(new URL("../../../mac/App/ConnectWindow.swift", import.meta.url), "utf8"), known = [.../problems: Set = \[([^\]]*)\]/.exec(swift)![1]!.matchAll(/"(\w+)"/g)].map((m) => m[1]!);
    expect(known).toEqual(expect.arrayContaining(["cancelled", "provider", "no_permission", "failed"]));
    for (const code of known) expect(Object.keys(PROBLEMS)).toContain(code);
  });
  test("a cancelled one says so, and a provider's own fault isn't called cancelled; never in its words", () => {
    expect(goes("google", q({ state: "abc", error: "access_denied", error_description: "<script>alert(1)</script>", error_reason: "user_denied" }))).toBe(`${SETTINGS}?problem=cancelled`);
    for (const error of ["server_error", "temporarily_unavailable", "<b>", ""]) expect(goes("meta", q({ state: "abc", error, error_description: "Their words" }))).toBe(`${SETTINGS}?problem=provider`);
  });
  test("without a session the person signs in, and Settings then says it wasn't finished", () => {
    expect(goes("google", good, null)).toBe(SIGN_IN);
    expect(safeNext(new URL(SIGN_IN, HERE).searchParams.get("next"))).toBe(`${SETTINGS}?problem=session`);
  });
  test("with no code or no state, or one too long to be real, it failed", () => {
    for (const o of [q({}), q({ state: "abc" }), q({ code: "x" }), q({ state: "abc", code: "x".repeat(4000) }), q({ state: "abc", code: "é".repeat(1000) })]) expect(goes("meta", o)).toBe(`${SETTINGS}?problem=failed`);
  });
  test("it always stays on climbOS", () => {
    const odd = ["https://evil.test", "//evil.test", "\r\nlocation: x", "../..", "<script>", "m.", "abc"];
    for (const state of odd) for (const code of ["", ...odd]) for (const error of [null, ...odd]) for (const session of [null, "s1"]) {
      expect(goes("google", q({ state, code, ...(error === null ? {} : { error }) }), session)).toMatch(/^(\/app\/settings\/accounts\?problem=\w+$|\/sign-in\?next=[\w%]+$|climbos:\/\/connect\?state=|\/link\/wait\?with=google&id=[\w-]+$)/);
    }
  });
});

describe("while the cloud asks the provider", () => {
  const ask = (path: string, cookie?: string) => new NextRequest(`${HERE}${path}`, { headers: { host: "climbos.test", ...(cookie ? { cookie } : {}) } }), home = (h: string) => ({ params: Promise.resolve({ home: h }) });
  const post = (id: unknown, cookie = "", origin = HERE) => answer.POST(new NextRequest(`${HERE}/link/answer`, { method: "POST", headers: { host: "climbos.test", origin, cookie }, body: JSON.stringify({ id }) }));
  const kept = (r: Response) => [r.headers.get("cache-control"), r.headers.get("referrer-policy")], idOf = (r: Response) => new URL(r.headers.get("location")!).searchParams.get("id")!, cookieOf = (r: Response) => r.headers.get("set-cookie")!.split(";")[0]!;

  test("the person is on climbOS before the cloud is asked, and the address they see has no code", async () => {
    const all = [await google.GET(ask("/link/google/back?state=abc&code=one-time"), home("google")), await google.GET(ask("/link/meta/back?state=abc&code=one-time"), home("meta")), await app.GET(ask("/link/finish?state=m.a&code=one-time"))];
    expect(all.map((r) => [r.status, r.headers.get("location")!.replace(/id=[\w-]{20,}$/, "id=…")])).toEqual([[303, `${HERE}/link/wait?with=google&id=…`], [303, `${HERE}/link/wait?with=meta&id=…`], [303, `${HERE}/link/wait?with=app&id=…`]]);
    for (const r of all) {
      expect(kept(r)).toEqual(["no-store", "no-referrer"]);
      // Only climbOS's own page can use it, scripts can't read it, and it is gone when the start would be.
      expect(r.headers.get("set-cookie")).toMatch(/; Path=\/link;.*Max-Age=600;.*HttpOnly; SameSite=strict$/i);
    }
    expect(at.cloud).not.toHaveBeenCalled();
  });
  test("then climbOS's page has it finished once, and the code is dropped", async () => {
    const r = await google.GET(ask("/link/google/back?state=a%26b&code=c%3Dd%3B%26e"), home("google")), done = await post(idOf(r), cookieOf(r));
    expect(await done.json()).toEqual({ to: `${SETTINGS}?connected=gmail&team=t1` });
    expect(at.cloud).toHaveBeenCalledExactlyOnceWith("connections.finish", { token: "s1", state: "a&b", code: "c=d;&e" });
    expect(done.headers.get("cache-control")).toBe("no-store");
    expect(done.headers.get("set-cookie")).toMatch(new RegExp(`^${cookieOf(r).split("=")[0]}=;.*Path=/link;.*(Max-Age=0|Expires=Thu, 01 Jan 1970)`, "i"));
  });
  test("two on their way at once don't take each other's place", async () => {
    const a = await google.GET(ask("/link/google/back?state=first&code=1"), home("google")), b = await google.GET(ask("/link/meta/back?state=second&code=2"), home("meta"));
    await post(idOf(a), `${cookieOf(a)}; ${cookieOf(b)}`);
    expect(at.cloud).toHaveBeenCalledExactlyOnceWith("connections.finish", { token: "s1", state: "first", code: "1" });
  });
  test("opened again when there is nothing left to finish, it goes to Settings and claims nothing", async () => {
    for (const id of ["11111111-1111-4111-8111-111111111111", "", "../x", null, 5]) expect(await (await post(id)).json()).toEqual({ to: SETTINGS });
    expect(at.cloud).not.toHaveBeenCalled();
  });
  test("the Mac app's page sends the code itself, so it can finish without being left", async () => {
    const send = (body: object, origin = HERE) => answer.POST(new NextRequest(`${HERE}/link/answer`, { method: "POST", headers: { host: "climbos.test", origin }, body: JSON.stringify(body) }));
    expect((await send({ state: "m.a", code: "c" }, "https://evil.test")).status).toBe(403);
    expect(at.cloud).not.toHaveBeenCalled();
    const r = await send({ state: "m.a&b", code: "c+d=" });
    expect([await r.json(), r.headers.get("cache-control"), r.headers.get("set-cookie")]).toEqual([{ to: `${SETTINGS}?connected=gmail&team=t1` }, "no-store", null]);
    expect(at.cloud).toHaveBeenCalledExactlyOnceWith("connections.finish", { token: "s1", state: "m.a&b", code: "c+d=" });
    at.cloud.mockRejectedValue(new CloudError("no_permission", "x"));
    expect(await (await send({ state: "m.a", code: "c" })).json()).toEqual({ to: `${SETTINGS}?problem=no_permission` });
  });
  test("another website can't have it finished", async () => {
    const r = await google.GET(ask("/link/google/back?state=abc&code=one-time"), home("google"));
    expect((await post(idOf(r), cookieOf(r), "https://evil.test")).status).toBe(403);
    expect(at.cloud).not.toHaveBeenCalled();
  });
  test("the Mac app's address is left as it is", async () => {
    const r = await google.GET(ask("/link/meta/back?state=m.a&code=x"), home("meta"));
    expect(r.headers.get("location")).toBe("climbos://connect?state=m.a&code=x");
    expect(r.headers.get("set-cookie")).toBeNull();
  });
  test("the security headers put before every page don't undo that", async () => {
    vi.stubEnv("SITE_URL", HERE);
    const { proxy } = await import("@/proxy"), rule = (path: string) => proxy(ask(path)).headers.get("referrer-policy");
    for (const path of ["/link/google/back?code=x", "/link/finish?code=x", "/link/fake?state=x", "/link/wait?id=x"]) expect(rule(path)).toBe("no-referrer");
    for (const path of ["/app", "/linked", "/connect"]) expect(rule(path)).toBe("strict-origin-when-cross-origin");
    vi.unstubAllEnvs();
  });
  test("only Google and Meta have one", async () => {
    const r = await google.GET(ask("/link/fake/back?state=abc&code=x"), home("fake"));
    expect(r.status).toBe(404);
  });
});

describe("where a finished one goes next", () => {
  test("Settings, with which kind it was and the team it went to", async () => {
    expect(await finish("google", good, "s1")).toBe(`${SETTINGS}?connected=gmail&team=t1`);
    expect(await finish("app", q({ state: "m.a", code: "one-time" }), "s1")).toBe(`${SETTINGS}?connected=gmail&team=t1`);
  });
  test.each(["signed_out", "second_step"])("a session that has ended (%s) is the same as none", async (code) => {
    at.cloud.mockRejectedValue(new CloudError(code, "Sign in."));
    expect(await finish("google", good, "s1")).toBe(SIGN_IN);
    expect(await finish("google", good, null)).toBe(SIGN_IN);
  });
  test("a refusal climbOS has a sentence for keeps its name", async () => {
    expect(Object.keys(PROBLEMS)).toEqual(expect.arrayContaining(["forbidden", "slow_down", "off", "full"]));
    for (const code of Object.keys(PROBLEMS)) {
      at.cloud.mockRejectedValue(new CloudError(code, "Words that stay here."));
      expect(await finish("google", good, "s1")).toBe(`${SETTINGS}?problem=${code}`);
    }
  });
  test("any other failure is only “failed”", async () => {
    const said = vi.spyOn(console, "error").mockImplementation(() => {});
    for (const e of [new CloudError("weird", "x"), new CloudError("toString", "x"), new Error("one-time <b>")]) {
      at.cloud.mockRejectedValue(e);
      expect(await finish("meta", good, "s1")).toBe(`${SETTINGS}?problem=failed`);
    }
    expect(JSON.stringify(said.mock.calls)).not.toContain("one-time");
    said.mockRestore();
  });
});
