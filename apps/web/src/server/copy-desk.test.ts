// Copy desk on the web server: a pasted text and a web page, the business brief, choices, files, links and programs. No request reaches Claude, the runner or a website: the backend, the page and the answers are stood in for.
import type { CopyGiven } from "@climbos/engine";
import { beforeEach, describe, expect, test, vi } from "vitest";

vi.mock("server-only", () => ({}));
type Any = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const later: (() => unknown)[] = [], ID = "aaaaaaaa-0000-4000-8000-000000000002", team = "team1" as never;
vi.mock("next/server", async (original) => ({ ...(await original<object>()), after: (work: () => unknown) => { later.push(work); } }));
vi.mock("./session", async (original) => ({ ...(await original<object>()), token: async () => "t" }));
const db = { row: null as Any | null, calls: [] as [string, Any][], sent: [] as Any[], brief: {} as Any, page: null as Any | null, looks: [] as Any[], fail: null as Error | null };
const use = { people: "p", prepare: "p", situations: "p", visitors: "v", report: "claude-opus-5-6", check: "claude-sonnet-5-6", questions: "q", translate: "t" };
const fake: Record<string, (a: Any) => unknown> = {
  "keys.touch": () => null, "keys.scopes": () => ["runs:read", "runs:write"], "models.ofTeam": () => ({ team: "team1", use, defaults: {} }), "teams.get": () => ({ role: "member", use, models: false }), "projects.named": (a) => ({ host: "~abcdefghijkl", name: a.project }), "briefs.get": () => ({ brief: db.brief }), "credits.balance": () => ({ balance: 1e7, held: 0 }),
  "desk.create": (a) => { if (db.row?.uuid !== a.uuid) db.row = { ...a, host: a.host ?? null, project: a.host ?? null, status: "new", body: null, choices: null, material: a.material ?? null, error: null, createdAt: 0, by: "Ann", share: null, first: null }; return null; },
  "desk.claim": () => { if (["working", "done"].includes(db.row!.status)) return false; db.row!.status = "working"; return true; }, "desk.keepMaterial": (a) => { db.row!.material = a.material; return null; },
  "desk.get": () => db.row, "desk.finish": (a) => { Object.assign(db.row!, { body: a.body, first: a.first, status: "done" }); return null; }, "desk.stop": (a) => { Object.assign(db.row!, { status: "stopped", error: a.error }); return null; }, "desk.choose": (a) => { db.row!.choices = a.choices; return null; }, "shares.brand": () => null,
};
vi.mock("./cloud", () => { class CloudError extends Error { constructor(public code: string, message: string) { super(message); } } return { CloudError, env: () => "http://runner.invalid", site: () => "https://climbos.test", cloud: async (fn: string, a: Any) => { db.calls.push([fn, a]); if (!fake[fn]) throw new CloudError("server", `${fn} isn't asked`); return structuredClone(fake[fn](a)); } }; });
const answer = (): CopyGiven => ({ verdict: "Good offer, late.", changes: [{ now: "We offer solutions.", around: "", new: "We make jackets.", title: "Say what you make", why: "Nobody can picture a solution." }], opening: { now: "", around: "", options: [{ line: "Jackets we mend", why: "Clear." }] }, keep: [] });
vi.mock("./people", async (original) => ({ ...(await original<object>()), gateway: (_: string, __: unknown, act: Any) => ({ send: async (r: Any) => { db.sent.push({ act, job: r.job, words: JSON.stringify(r.messages) }); if (db.fail) throw db.fail; return { content: [{ type: "text", text: JSON.stringify(answer()) }], stopReason: "end_turn", usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 }, model: r.model }; } }) }));
const { custom } = await import("./actions"), v1 = await import("@/app/api/v1/[...path]/route"), mcp = await import("@/app/api/mcp/route"), file = await import("@/app/api/desk/[id]/route"), { CloudError } = await import("./cloud");
const TEXT = "Subject: News\n\nHello,\n\nWe offer solutions. They cost $289 and we mend them.", who = { token: "t", request: new Request("https://climbos.test") } as never, GOAL = "Get people to look at the jackets";
const begin = (ask: Any, x: Any = {}) => custom["desk.start"](who, { team, uuid: ID, tool: "copy", ask: { goal: GOAL, ...ask }, ...x } as never), run = async () => { for (const w of later.splice(0)) await w(); }, said = (p: Promise<unknown>) => p.then(() => "ok", (e: Error) => e.message), body = () => JSON.parse(db.row!.body);
const sent = (fn: string) => db.calls.filter(([f]) => f === fn).map(([, a]) => a);
beforeEach(() => {
  Object.assign(db, { row: null, calls: [], sent: [], brief: {}, page: { url: "https://shop.example/jackets", title: "Shop", text: "Menu\nJackets\nWe offer solutions.\nFrom $289." }, looks: [], fail: null }); later.length = 0;
  vi.stubGlobal("fetch", async (url: string, o: Any) => { if (!String(url).startsWith("http://runner.invalid/look")) throw new Error(`asked ${url}`); db.looks.push(JSON.parse(o.body)); return new Response(JSON.stringify(db.page?.error ? db.page : { pages: [db.page] })); });
});

describe("a pasted text", () => {
  test("is kept, worked on and answered with changes that stand in it", async () => {
    await begin({ form: "email", text: `${TEXT}\r\n`, tone: " Warm " }, { project: "Spring sale" }); expect(db.row).toMatchObject({ tool: "copy", title: "News", status: "working", host: "~abcdefghijkl" }); expect(JSON.parse(db.row!.material)).toEqual({ text: TEXT }); expect(JSON.parse(db.row!.ask)).toEqual({ form: "email", goal: GOAL, tone: "Warm" }); expect(db.looks).toEqual([]);
    await run(); expect(db.row).toMatchObject({ status: "done", first: "Say what you make" }); expect(body().changes).toMatchObject([{ at: TEXT.indexOf("We offer"), now: "We offer solutions.", new: "We make jackets." }]); expect(body().opening).toMatchObject({ now: "News", options: [{ line: "Jackets we mend" }] });
    expect(db.sent).toMatchObject([{ job: "report", act: { id: `work:${ID}`, kind: "copy", label: "Worked on an email" } }]);
  });
  test("reads the project's business brief, unless it is left out", async () => {
    db.brief = { sells: { text: "Jackets for walkers", by: "ann" } }; await begin({ form: "ad", text: TEXT }, { project: "Spring sale" }); await run(); expect(db.sent[0]!.words).toContain("Jackets for walkers");
    db.row = null; db.sent = []; await begin({ form: "ad", text: TEXT }, { project: "Spring sale", brief: false }); await run(); expect(db.sent[0]!.words).not.toContain("Jackets for walkers");
  });
  test("what is missing or too long is said before anything is kept", async () => {
    for (const [ask, says] of [[{ form: "email", text: "  " }, /Paste the text/], [{ form: "email", text: TEXT, goal: " " }, /achieve/], [{ form: "poem", text: TEXT }, /form/], [{ form: "ad", text: "word ".repeat(4100) }, /20,000/], [{ text: TEXT, goal: "x".repeat(501) }, /500/], [{ text: TEXT, tone: "x".repeat(201) }, /200/], [{ text: TEXT, url: "shop.example" }, /not both/], [{ url: "http://localhost:3000" }, /open to the internet/], [{ url: "not an address" }, /web address/]] as const) { expect([ask, await said(begin(ask))]).toEqual([ask, expect.stringMatching(says)]); expect(db.row).toBeNull(); }
  });
});

describe("a web page", () => {
  test("is read once in words, belongs to its website, and isn't read again by another try", async () => {
    db.brief = { sells: { text: "Jackets for walkers", by: "ann" } }; await begin({ url: "www.shop.example/jackets" }); expect(db.row).toMatchObject({ title: "shop.example/jackets", host: "shop.example", material: null }); expect(JSON.parse(db.row!.ask)).toMatchObject({ form: "page", url: "https://www.shop.example/jackets" });
    db.fail = new CloudError("claude", "Claude is busy."); await run(); expect(db.looks).toEqual([{ url: "https://www.shop.example/jackets", pages: 1, team: "team1" }]); expect(db.row).toMatchObject({ status: "stopped", error: "Claude is busy." }); expect(JSON.parse(db.row!.material)).toEqual({ text: db.page!.text, url: "https://shop.example/jackets" });
    db.fail = null; await custom["desk.again"](who, { team, uuid: ID } as never); await run(); expect(db.looks).toHaveLength(1); expect(db.row!.status).toBe("done"); expect(db.sent.at(-1)!.words).toMatch(/menu/); expect(db.sent.at(-1)!.words).toContain("Jackets for walkers"); expect(db.sent.at(-1)!.act.label).toBe("Worked on shop.example/jackets");
  });
  test("that doesn't open says why, and Claude isn't asked", async () => { db.page = { error: { code: "closed", message: "The page didn’t open." } }; await begin({ url: "shop.example" }); await run(); expect(db.row).toMatchObject({ status: "stopped", error: "The page didn’t open." }); expect(db.sent).toEqual([]); });
});

test("what somebody took is in the file, and the rest of the text and the brief aren't", async () => {
  db.brief = { sells: { text: "Secret words", by: "ann" } }; await begin({ form: "email", text: TEXT }, { project: "Spring sale" }); await run(); db.row!.choices = JSON.stringify({ taken: [0], left: [], opening: null });
  const r = await file.GET(new Request("https://climbos.test/api/desk/x?team=t1&format=html"), { params: Promise.resolve({ id: ID }) }), page = await r.text(); expect(r.status).toBe(200); for (const x of ["Say what you make", "We make jackets.", "Taken"]) expect(page).toContain(x); expect(page).not.toMatch(/Secret words|we mend them/);
});

const head = { authorization: "Bearer cos_live_x", "content-type": "application/json" };
describe("for programs", () => {
  const post = async (b: Any) => { const r = await v1.POST(new Request("https://climbos.test/api/v1/works", { method: "POST", headers: head, body: JSON.stringify(b) }), { params: Promise.resolve({ path: ["works"] }) }); return { status: r.status, body: (await r.json()) as Any }; };
  test("the API starts one, says what is wrong and gives the changes back without the text", async () => {
    expect((await post({ tool: "copy", form: "email", text: TEXT, goal: GOAL })).status).toBe(202); await run(); const got = (await (await v1.GET(new Request(`https://climbos.test/api/v1/works/${ID}`, { headers: head }), { params: Promise.resolve({ path: ["works", ID] }) })).json()) as Any;
    expect(got).toMatchObject({ tool: "copy", used_brief: false, result: { do_first: "Say what you make", changes: [{ now: "We offer solutions.", new: "We make jackets.", taken: null }], first_lines: { now: "News", options: ["Jackets we mend"] } } }); expect(JSON.stringify(got)).not.toContain("we mend them");
    expect((await post({ tool: "copy", text: TEXT })).body.error.message).toMatch(/^goal/); const e = await post({ tool: "copy", url: "shop.example", goal: GOAL, estimate_only: true }); expect(e.body).toMatchObject({ started: false, estimate: { credits: expect.any(Number) } }); expect(e.body.estimate.credits).toBeGreaterThan(0); expect(sent("desk.create")).toHaveLength(1);
  });
  test("a chat app is told every field, and one field of two tools takes what either needs", async () => {
    const r = ((await (await mcp.POST(new Request("https://climbos.test/api/mcp", { method: "POST", headers: { ...head, accept: "application/json, text/event-stream" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }) }))).json()) as Any).result, { properties: p } = (r.tools as Any[]).find((t) => t.name === "start_work")!.inputSchema as Any;
    for (const f of ["text", "source", "url", "form", "goal", "tone", "use_brief"]) expect(p).toHaveProperty(f); expect(p.text.maxLength).toBeGreaterThanOrEqual(120_000); expect(p.text.description).toMatch(/For voice[\s\S]*For copy/);
  });
});
