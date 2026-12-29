// Drafting a business brief on the server. Nothing here reaches a website, the runner or Claude.
import { beforeEach, describe, expect, test, vi } from "vitest";
import { BRIEF, type Request } from "@climbos/engine";

vi.mock("server-only", () => ({}));
type Any = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const db = { website: true, begin: true, kept: [] as Any[], asked: [] as string[], acts: [] as Any[], sent: [] as Request[], answer: {} as Any };
const fake: Record<string, (a: Any) => unknown> = {
  "teams.get": () => ({ role: "member", use: { prepare: "claude-sonnet-5-6" } }), "briefs.get": () => ({ brief: db.kept.length ? { sells: { text: "Bracelets", by: "site" } } : {}, website: db.website, drafting: false, drafted: false }),
  "briefs.begin": () => db.begin, "briefs.keep": (a) => { db.kept.push(a); return null; }, "briefs.release": () => null,
};
class CloudError extends Error { constructor(public code: string, message: string) { super(message); } }
vi.mock("./cloud", () => ({ CloudError, env: (n: string) => (n === "RUNNER_URL" ? "http://runner.invalid" : "secret"), cloud: async (fn: string, a: Any) => { db.asked.push(fn); if (!fake[fn]) throw new CloudError("server", `${fn} isn't asked`); return structuredClone(fake[fn](a)); } }));
vi.mock("./people", () => ({ act: (kind: string, label: string) => ({ id: "act", kind, label }), plainly: (w: () => Promise<unknown>) => w(), gateway: (_t: string, _team: string, what: Any) => ({ send: async (r: Request) => { db.acts.push(what); db.sent.push(r); return { content: [{ type: "text", text: JSON.stringify(db.answer) }], stopReason: "end_turn", usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 }, model: r.model }; } }) }));
const { draftFor } = await import("./brief");
const none = { text: "", page: 0, quote: "" }, good = { ...Object.fromEntries(BRIEF.map((p) => [p.id, none])), sells: { text: "Bracelets", page: 1, quote: "Evil eye bracelets" } };
const site = [{ url: "https://shop.example/", title: "Shop", text: "Evil eye bracelets" }], ask = { team: "t1" as never, host: "shop.example", go: true };
let looked: Any[] = [], replies: { status: number; body: unknown }[] = [];
beforeEach(() => { Object.assign(db, { website: true, begin: true, kept: [], asked: [], acts: [], sent: [], answer: good }); looked = []; replies = [{ status: 200, body: { pages: site } }]; vi.stubGlobal("fetch", async (url: string, o: Any) => { expect(url).toBe("http://runner.invalid/look"); looked.push(JSON.parse(o.body)); const r = replies.shift()!; return Response.json(r.body, { status: r.status }); }); });
const closed = { status: 400, body: { error: { code: "closed", message: "The page didn’t open. The server answered with error 404." } } };

describe("a draft", () => {
  test("says what it costs first, and does nothing yet", async () => {
    const { cost } = await draftFor("t", { ...ask, go: false }) as { cost: number }; expect(cost).toBeGreaterThan(0); expect(cost).toBeLessThan(0.25);
    expect(looked).toEqual([]); expect(db.sent).toEqual([]); expect(db.asked).not.toContain("briefs.begin");
  });
  test("reads five pages, asks once, keeps it, and is one line in Spending", async () => {
    expect(await draftFor("t", ask)).toMatchObject({ brief: { sells: { text: "Bracelets" } } });
    expect(looked).toEqual([{ url: "https://shop.example", pages: 5, team: "t1" }]);
    expect(db.sent).toHaveLength(1); expect(db.sent[0]!.model).toBe("claude-sonnet-5-6"); expect(db.acts).toEqual([expect.objectContaining({ kind: "critics", label: "Drafted the brief of shop.example" })]);
    expect(JSON.parse(db.kept[0]!.draft)).toEqual({ sells: { text: "Bracelets", from: { url: "https://shop.example/", quote: "Evil eye bracelets" } } }); expect(db.asked).not.toContain("briefs.release");
  });
  test("tries the address with www when the one without doesn't open", async () => {
    replies.unshift(closed); await draftFor("t", ask); expect(looked.map((l) => l.url)).toEqual(["https://shop.example", "https://www.shop.example"]); expect(db.kept).toHaveLength(1);
  });
  test("that can't read the website says why, asks nobody and frees the place", async () => {
    replies = [closed, closed]; await expect(draftFor("t", ask)).rejects.toThrow("The page didn’t open. The server answered with error 404.");
    expect(db.sent).toEqual([]); expect(db.kept).toEqual([]); expect(db.asked.at(-1)).toBe("briefs.release");
  });
  test("a busy runner isn't asked twice", async () => { replies = [{ status: 503, body: { error: { code: "busy", message: "climbOS is reading other pages. Try again in a minute." } } }]; await expect(draftFor("t", ask)).rejects.toThrow("reading other pages"); expect(looked).toHaveLength(1); });
  test("whose answer can't be used frees the place too", async () => { db.answer = { ...good, sells: { ...good.sells, quote: "Made up" } }; await expect(draftFor("t", ask)).rejects.toThrow(); expect(db.kept).toEqual([]); expect(db.asked.at(-1)).toBe("briefs.release"); });
  test("has one end for reading and writing together, well before the server's own", async () => {
    const ends: (AbortSignal | undefined)[] = [], real = AbortSignal.timeout, asked: number[] = []; AbortSignal.timeout = (ms) => { asked.push(ms); return real.call(AbortSignal, ms); }; const f = globalThis.fetch; vi.stubGlobal("fetch", async (u: string, o: Any) => { ends.push(o.signal); return f(u, o); });
    try { replies.unshift(closed); await draftFor("t", ask); } finally { AbortSignal.timeout = real; } expect(Math.max(...asked)).toBeLessThanOrEqual(280_000); expect(asked).toContain(280_000); expect(ends).toHaveLength(2); expect(ends.every(Boolean)).toBe(true);
  });
  test("isn't written twice at once, and needs a website", async () => {
    db.begin = false; await expect(draftFor("t", ask)).rejects.toThrow("Somebody in your team is drafting this brief now."); expect(looked).toEqual([]);
    db.website = false; await expect(draftFor("t", ask)).rejects.toThrow("has no website"); expect(db.asked.filter((f) => f === "briefs.release")).toEqual([]);
  });
});
