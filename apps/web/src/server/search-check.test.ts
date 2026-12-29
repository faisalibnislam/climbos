// Search check on the web server: the address, the look by the runner, Claude's questions, the brief, and what a program and a link get. No request reaches Claude, the runner or a website: all of them are stood in for.
import type { PageFacts, SiteSeen } from "@climbos/engine";
import { beforeEach, describe, expect, test, vi } from "vitest";

vi.mock("server-only", () => ({}));
type Any = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const later: (() => unknown)[] = [], ID = "aaaaaaaa-0000-4000-8000-000000000002", team = "team1" as never;
vi.mock("next/server", async (original) => ({ ...(await original<object>()), after: (work: () => unknown) => { later.push(work); } }));
vi.mock("./session", async (original) => ({ ...(await original<object>()), token: async () => "t" }));
const db = { row: null as Any | null, calls: [] as [string, Any][], sent: [] as Any[], brief: {} as Any, asked: [] as [string, Any][], runner: (): { status: number; body: unknown } => ({ status: 200, body: seen() }) };
const use = { people: "p", prepare: "p", situations: "p", visitors: "v", report: "claude-opus-5-6", check: "claude-sonnet-5-6", questions: "q", translate: "t" };
const fake: Record<string, (a: Any) => unknown> = {
  "keys.touch": () => null, "keys.scopes": () => ["runs:read", "runs:write"], "models.ofTeam": () => ({ team: "team1", use, defaults: {} }), "teams.get": () => ({ role: "member", use, models: false }), "projects.names": () => ({ names: [] }), "briefs.get": () => ({ brief: db.brief, website: true }),
  "desk.create": (a) => { db.row = { ...a, host: a.host ?? null, project: a.host ?? null, status: "new", body: null, choices: null, material: a.material ?? null, error: null, createdAt: 0, by: "Ann", share: null, first: null }; return null; }, "desk.claim": () => { if (["working", "done"].includes(db.row!.status)) return false; db.row!.status = "working"; return true; },
  "desk.get": () => db.row, "desk.keepMaterial": (a) => { db.row!.material = a.material; return null; }, "desk.finish": (a) => { Object.assign(db.row!, { body: a.body, first: a.first, status: "done" }); return null; }, "desk.stop": (a) => { Object.assign(db.row!, { status: "stopped", error: a.error }); return null; }, "shares.brand": () => null,
};
vi.mock("./cloud", () => { class CloudError extends Error { constructor(public code: string, message: string) { super(message); } } return { CloudError, env: () => "http://runner.invalid", site: () => "https://climbos.test", cloud: async (fn: string, a: Any) => { db.calls.push([fn, a]); if (!fake[fn]) throw new CloudError("server", `${fn} isn't asked`); return structuredClone(fake[fn](a)); } }; });
const answer = { questions: [{ question: "How long does delivery take?", page: 1, quote: "Orders leave within two days", where: 0, add: "", basis: "", needs: "" }, { question: "Can I send a jacket back?", page: 0, quote: "", where: 1, add: "Send it back within [number of days].", basis: "", needs: "How many days people have" }] };
vi.mock("./people", async (original) => ({ ...(await original<object>()), gateway: (_t: string, _: unknown, act: Any) => ({ send: async (r: Any) => { db.sent.push({ act, model: r.model, words: JSON.stringify(r.messages) }); return { content: [{ type: "text", text: JSON.stringify(answer) }], stopReason: "end_turn", usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 }, model: r.model }; } }) }));
const facts: PageFacts = { title: "Jackets", lang: "en", description: "Warm", robots: [], canonicals: [], h1: ["Jackets"], letters: 900, images: 0, noAlt: 0, noAltExamples: [], data: { types: [], broken: [] } };
const seen = (x: Partial<SiteSeen> = {}): SiteSeen => ({ start: "https://shop.example/offer", closed: null, robots: { status: 404, text: null }, sitemap: null, plain: null, links: { tested: 1, unclear: 0, dead: [] }, pages: [{ url: "https://shop.example/offer", status: 200, hops: [], tags: [], link: "", whole: true, sent: facts, drawn: facts, title: "Jackets", text: "Walking jackets, made to last and mended for life. Orders leave within two days, from our own workshop in Kendal.", cookies: false }], ...x });
vi.stubGlobal("fetch", async (url: string, o: Any) => { db.asked.push([url, JSON.parse(o.body)]); const { status, body } = db.runner(); return new Response(JSON.stringify(body), { status }); });
const { custom } = await import("./actions"), v1 = await import("@/app/api/v1/[...path]/route");
const begin = (x: Any = {}) => custom["desk.start"]({ token: "t", request: new Request("https://climbos.test") } as never, { team, uuid: ID, tool: "search", ask: { url: "www.shop.example/offer" }, ...x } as never), run = async () => { for (const w of later.splice(0)) await w(); }, said = (p: Promise<unknown>) => p.then(() => "ok", (e: Error) => e.message), sent = (fn: string) => db.calls.filter(([f]) => f === fn).map(([, a]) => a);
beforeEach(() => { Object.assign(db, { row: null, calls: [], sent: [], brief: {}, asked: [], runner: () => ({ status: 200, body: seen() }) }); later.length = 0; });

describe("a search check", () => {
  test("belongs to its website, has the runner look, asks Claude once and is kept", async () => {
    await begin(); expect(db.row).toMatchObject({ tool: "search", host: "shop.example", title: "shop.example/offer", status: "working" }); await run();
    expect(db.asked).toEqual([["http://runner.invalid/site", { url: "https://www.shop.example/offer", team: "team1" }]]); expect(db.sent).toMatchObject([{ model: use.report, act: { kind: "searchCheck", label: "Checked shop.example/offer for search" } }]);
    const body = JSON.parse(db.row!.body); expect(db.row).toMatchObject({ status: "done", first: body.do_first }); expect(body.questions).toMatchObject([{ page: "https://shop.example/offer", quote: "Orders leave within two days" }, { page: null, add: "Send it back within [number of days]." }]);
  });
  test("what the runner saw is kept, so another try doesn't open the website again", async () => { await begin(); await run(); Object.assign(db.row!, { status: "stopped", body: null }); await custom["desk.again"]({ token: "t" } as never, { team, uuid: ID } as never); await run(); expect(db.asked).toHaveLength(1); expect(db.row!.status).toBe("done"); });
  test("the brief of the website is read beside the pages, unless somebody leaves it out", async () => {
    db.brief = { why: { text: "We mend jackets free", by: "owner" } }; await begin(); await run(); expect(db.sent[0]!.words).toContain("We mend jackets free"); expect(sent("briefs.get")).toMatchObject([{ host: "shop.example" }]);
    db.calls = []; db.sent = []; db.row = null; await begin({ brief: false }); await run(); expect(sent("briefs.get")).toEqual([]); expect(db.sent[0]!.words).not.toContain("mend jackets free");
  });
  test("a site that refuses is a result without Claude", async () => { db.runner = () => ({ status: 200, body: seen({ closed: "Its robots.txt asks programs to stay away.", pages: [], links: null }) }); await begin(); await run(); expect(db.sent).toEqual([]); expect(db.row!.status).toBe("done"); expect(JSON.parse(db.row!.body)).toMatchObject({ questions: null, closed: expect.stringContaining("stay away") }); });
  test("a runner that doesn't know this check yet, a page that doesn't open and a runner that is away say what happened", async () => {
    for (const [status, body, why] of [[404, { error: { code: "not_found", message: "Nothing here." } }, /isn’t ready yet\. Try again later/], [400, { error: { code: "closed", message: "The page didn’t open. The server answered with error 404." } }, /error 404/], [200, { error: { code: "late", message: "The page took too long to open. Try again in a minute." } }, /took too long/], [502, null, /couldn’t be read/], [200, { url: "x", shots: [] }, /isn’t ready yet/]] as const) { db.row = null; db.runner = () => ({ status, body }); await begin(); await run(); expect(db.row).toMatchObject({ status: "stopped", error: expect.stringMatching(why) }); }
  });
  test("no address, one that isn't any and a private one are refused before anything is kept", async () => { for (const [url, why] of [[undefined, /web address/], ["nothing at all", /web address/], ["http://192.168.1.4/", /open to the internet/], ["localhost:3000", /open to the internet/]] as const) { expect(await said(begin({ ask: { url } }))).toMatch(why); expect(db.row).toBeNull(); } });
  test("a price is told before it is known how long the pages are", async () => { expect(await custom["desk.cost"]({ token: "t" } as never, { team, tool: "search", letters: 25_000 } as never)).toBeGreaterThan(0); });
});
test("a program gets the checks and the answers, never the brief or the pages", async () => {
  const api = async (method: "GET" | "POST", path: string, body?: unknown) => (await v1[method](new Request(`https://climbos.test/api/v1/${path}`, { method, headers: { authorization: "Bearer cos_live_x", "content-type": "application/json" }, ...(body ? { body: JSON.stringify(body) } : {}) }), { params: Promise.resolve({ path: path.split("/") }) })).json() as Promise<Any>;
  db.brief = { why: { text: "A secret from the brief", by: "owner" } }; const made = await api("POST", "works", { tool: "search", url: "shop.example/offer" }); expect(made).toMatchObject({ tool: "search", status: "running", used_brief: true }); await run();
  const got = await api("GET", `works/${made.id}`), t = JSON.stringify(got); expect(got).toMatchObject({ status: "finished", result: { url: "https://shop.example/offer", questions: [{ answered: true }, { answered: false, only_you_know: "How many days people have" }] } }); expect(got.result.checks.length).toBeGreaterThan(12); expect(t).not.toMatch(/secret from the brief|our own workshop/);
  expect(await api("POST", "works", { tool: "search", url: "shop.example", estimate_only: true })).toMatchObject({ started: false, estimate: { credits: expect.any(Number) } });
});
