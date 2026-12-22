// Connecting an account from the Mac app: what the page shows while the system window is open, and what it does with the answer.
import { beforeEach, describe, expect, test, vi } from "vitest";

const at = vi.hoisted(() => ({ askMac: vi.fn(), refresh: vi.fn() }));
vi.mock("./mac", () => ({ askMac: at.askMac }));
vi.mock("./call", () => ({ refresh: at.refresh, Problem: Error }));
const { connecting, connectOnMac, ended, forget } = await import("./connecting");

const URL_1 = "https://accounts.google.com/x?state=m.a", begin = vi.fn(async () => URL_1), fetched = vi.fn();
const answers = (to: unknown) => fetched.mockResolvedValue({ ok: true, json: async () => ({ to }) });
/** A window that stays open until the test closes it. */
const held = () => { let close!: (to: string | null) => void, fail!: (e: Error) => void; at.askMac.mockReturnValueOnce(new Promise((a, b) => { close = a; fail = b; })); return { close, fail }; };
const open = async () => { const w = held(), done = connectOnMac("gmail", begin); await vi.waitFor(() => expect(connecting()?.url).toBe(URL_1)); return { ...w, done }; };
beforeEach(() => { forget(); begin.mockClear(); at.askMac.mockReset(); at.refresh.mockClear(); fetched.mockReset(); vi.stubGlobal("fetch", fetched); vi.stubGlobal("location", { get href() { throw new Error("The page must not be left"); }, assign() { throw new Error("The page must not be left"); } }); });

describe("connecting from the Mac app", () => {
  test("waits until the window closes, and says so", async () => {
    const w = await open();
    expect(connecting()).toMatchObject({ provider: "gmail", doing: "Waiting for you in Google’s window…" });
    w.close(null); await w.done;
    expect(connecting()).toBeNull();
    expect(ended()).toBeNull();
    expect(fetched).not.toHaveBeenCalled();
  });
  test("a yes is finished without leaving the page, so nothing typed is lost", async () => {
    const w = await open(); let answer!: (r: unknown) => void;
    fetched.mockReturnValue(new Promise((d) => { answer = d; }));
    w.close("/link/finish?state=m.a%26b&code=4/0A%2Bb%3D%3D");
    await vi.waitFor(() => expect(connecting()).toMatchObject({ doing: "Finishing with Google…" }));
    expect(connecting()!.url).toBeUndefined();
    const [to, sent] = fetched.mock.calls[0]!;
    expect([to, sent.method, JSON.parse(sent.body)]).toEqual(["/link/answer", "POST", { state: "m.a&b", code: "4/0A+b==" }]);
    answer({ ok: true, json: async () => ({ to: "/app/settings/accounts?connected=gmail&team=t1" }) }); await w.done;
    expect(ended()!.toString()).toBe("connected=gmail&team=t1");
    expect(at.refresh).toHaveBeenCalledWith("connections.list", "teams.history");
  });
  test("a no and a fault are kept for the Accounts page to say, also when the person is elsewhere meanwhile", async () => {
    const w = await open();
    w.close("/app/settings/accounts?problem=cancelled"); await w.done;
    expect(ended()!.toString()).toBe("problem=cancelled");
    expect(fetched).not.toHaveBeenCalled();
    const next = await open();
    expect(ended()).toBeNull();
    next.close(null); await next.done;
  });
  test("signed out meanwhile, or no answer from climbOS, is said too", async () => {
    answers("/sign-in?next=x");
    let w = await open(); w.close("/link/finish?state=m.a&code=b"); await w.done;
    expect(ended()!.toString()).toBe("problem=session");
    for (const bad of [() => fetched.mockRejectedValue(new TypeError("x")), () => fetched.mockResolvedValue({ ok: false }), () => answers(undefined)]) {
      bad(); w = await open(); w.close("/link/finish?state=m.a&code=b"); await w.done;
      expect(ended()!.toString()).toBe("problem=offline");
    }
  });
  test("a second Connect uses no new start, says the window is open where it was pressed, and leaves the first alone", async () => {
    const w = await open();
    at.askMac.mockRejectedValueOnce(new Error("The window to connect an account is already open."));
    await connectOnMac("meta", begin);
    expect(begin).toHaveBeenCalledTimes(1);
    expect(at.askMac).toHaveBeenLastCalledWith("connect", { url: URL_1 });
    expect(connecting()).toMatchObject({ provider: "gmail", said: { provider: "meta", text: "The window to connect an account is already open." } });
    w.close(null); await w.done;
    expect(connecting()).toBeNull();
  });
  test("a refused address or a window that won't open is a problem for the page, and Connect works again", async () => {
    at.askMac.mockRejectedValueOnce(new Error("climbOS can’t connect an account at that address."));
    await expect(connectOnMac("gmail", begin)).rejects.toThrow("at that address");
    expect(connecting()).toBeNull();
    const w = await open(); w.close(null); await w.done;
    begin.mockRejectedValueOnce(new Error("Too many"));
    await expect(connectOnMac("gmail", begin)).rejects.toThrow("Too many");
    expect(connecting()).toBeNull();
  });
});
