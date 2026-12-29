// The desk tools on the web server: starting, running, trying again, files, links, the API and chat apps. No request reaches Claude, the runner or a website: the backend and the answers are stood in for.
import { DESK, type VoiceBody } from "@climbos/engine";
import { beforeEach, describe, expect, test, vi } from "vitest";

vi.mock("server-only", () => ({}));
type Any = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const later: (() => unknown)[] = [], ID = "aaaaaaaa-0000-4000-8000-000000000001", team = "team1" as never;
vi.mock("next/server", async (original) => ({ ...(await original<object>()), after: (work: () => unknown) => { later.push(work); } }));
vi.mock("./session", async (original) => ({ ...(await original<object>()), token: async () => "t" }));
const db = { row: null as Any | null, calls: [] as [string, Any][], sent: [] as Any[], fail: null as Error | null, role: "member", claim: null as Error | null, brand: null as Any | null, shared: true };
const use = { people: "p", prepare: "p", situations: "p", visitors: "v", report: "claude-opus-5-6", check: "claude-sonnet-5-6", questions: "q", translate: "t" };
const fake: Record<string, (a: Any) => unknown> = {
  "keys.touch": () => null, "keys.scopes": () => ["runs:read", "runs:write"], "models.ofTeam": () => ({ team: "team1", use, defaults: {} }), "teams.get": () => ({ role: db.role, use, models: false }), "projects.named": (a) => ({ host: "~abcdefghijkl", name: a.project }), "projects.names": () => ({ names: [{ host: "~abcdefghijkl", name: "Spring sale" }] }), "credits.balance": () => ({ balance: 1e7, held: 0 }),
  "desk.create": (a) => { if (db.row?.uuid !== a.uuid) db.row = { ...a, host: a.host ?? null, project: a.host ? "Spring sale" : null, status: "new", body: null, choices: null, material: a.material ?? null, error: null, createdAt: 0, by: "Ann", share: null, first: null }; return null; },
  "desk.claim": () => { if (db.claim) throw db.claim; if (["working", "done"].includes(db.row!.status)) return false; db.row!.status = "working"; return true; },
  "desk.get": () => db.row, "desk.list": (a) => ({ more: false, works: db.row ? [{ ...db.row, tool: a.tool }] : [] }), "desk.finish": (a) => { Object.assign(db.row!, { body: a.body, first: a.first, status: "done" }); return null; },
  "desk.stop": (a) => { Object.assign(db.row!, { status: "stopped", error: a.error }); return null; }, "desk.refuse": (a) => { Object.assign(db.row!, { status: "stopped", error: a.error }); return null; }, "desk.remove": () => null, "desk.share": (a) => ({ share: a.on ? "tok" : null, host: null }),
  "desk.view": (a) => (db.shared && a.share === "s".repeat(32) ? { ...db.row, brand: db.brand } : null), "reviews.view": () => null, "shares.view": () => null, "shares.brand": () => db.brand, "works.list": () => [{ uuid: "w1", type: "story", title: "Salt Road", form: "novel", words: 9, seconds: null, until: 1 }],
};
vi.mock("./cloud", () => { class CloudError extends Error { constructor(public code: string, message: string) { super(message); } } return { CloudError, env: () => "http://runner.invalid", site: () => "https://climbos.test", cloud: async (fn: string, a: Any) => { db.calls.push([fn, a]); if (!fake[fn]) throw new CloudError("server", `${fn} isn't asked`); return structuredClone(fake[fn](a)); } }; });
const answer = (): Omit<VoiceBody, "words"> & { words: Any[] } => ({ do_first: "Fix the zip", why: "It breaks early.", rests_on: [1], next: [], themes: [{ kind: "struggles", title: "The zip fails", says: "It breaks early.", voices: [1], quotes: [{ voice: 1, words: "The zip broke" }] }], words: [], safe: [], unsafe: [] });
vi.mock("./people", async (original) => ({ ...(await original<object>()), gateway: (token: string, _: unknown, act: Any) => ({ send: async (r: Any) => { db.sent.push({ token, act, job: r.job, model: r.model, words: JSON.stringify(r.messages) }); if (db.fail) throw db.fail; return { content: [{ type: "text", text: JSON.stringify(answer()) }], stopReason: "end_turn", usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 }, model: r.model }; } }) }));
const { custom } = await import("./actions"), { DESKS } = await import("./works"), v1 = await import("@/app/api/v1/[...path]/route"), mcp = await import("@/app/api/mcp/route"), file = await import("@/app/api/desk/[id]/route"), shared = await import("@/app/r/[share]/[[...image]]/route"), { CloudError } = await import("./cloud");
const TEXT = "The zip broke after two weeks. Mail ann@shop.example\n\nWarm and light, 5 stars", ask = { token: "t", request: new Request("https://climbos.test") } as never;
const begin = (x: Any = {}) => custom["desk.start"](ask, { team, uuid: ID, tool: "voice", ask: { source: "reviews", text: TEXT }, ...x } as never), run = async () => { for (const w of later.splice(0)) await w(); }, said = (p: Promise<unknown>) => p.then(() => "ok", (e: Error) => e.message);
const sent = (fn: string) => db.calls.filter(([f]) => f === fn).map(([, a]) => a);
beforeEach(() => { Object.assign(db, { row: null, calls: [], sent: [], fail: null, role: "member", claim: null, brand: null, shared: true }); later.length = 0; });

test("every tool that is there to be used has a desk, and no other", () => { expect(DESK.filter((d) => d.ready).map((d) => d.id)).toEqual(DESK.filter((d) => DESKS[d.id]).map((d) => d.id)); });

describe("starting and running one", () => {
  test("answers at once, stores the text only without personal details, and works after it", async () => {
    expect(await begin()).toEqual({ uuid: ID }); expect(db.sent).toHaveLength(0); expect(db.row).toMatchObject({ tool: "voice", title: "2 reviews", status: "working" }); expect(JSON.stringify(sent("desk.create"))).not.toContain("ann@"); expect(JSON.parse(db.row!.material).voices).toHaveLength(2);
    await run(); expect(db.row).toMatchObject({ status: "done", first: "Fix the zip" }); expect(db.sent).toMatchObject([{ job: "report", model: "claude-opus-5-6", act: { id: `work:${ID}`, kind: "voice", label: "Read 2 reviews" } }]); expect(db.sent[0]!.words).not.toContain("ann@");
  });
  test("customer voice hears no business brief, and a project is only named", async () => { await begin({ project: "Spring sale", brief: true }); await run(); expect(db.row!.host).toBe("~abcdefghijkl"); expect(sent("briefs.get")).toEqual([]); });
  test("voices the form has split already are taken as they are, and cleaned once more", async () => { await begin({ ask: { source: "survey", voices: ["One\n\nstill one", "Call 0151 2345 6789 about the zip"] } }); expect(JSON.parse(db.row!.material).voices).toEqual(["One\n\nstill one", expect.not.stringContaining("6789")]); expect(db.row!.title).toBe("2 survey answers"); });
  test("nothing, too much, a tool that isn't there and a viewer are refused before anything is kept", async () => {
    for (const [x, says] of [[{ ask: { source: "reviews", text: " \n " } }, /Paste what customers wrote/], [{ ask: { source: "reviews", text: "word ".repeat(13_000) } }, /60,000/], [{ ask: { source: "tweets", text: "x" } }, /source/], [{ tool: "poem" }, /tool/]] as const) { expect(await said(begin(x))).toMatch(says); expect(db.row).toBeNull(); }
    for (const d of DESK) if (!d.ready) expect(await said(begin({ tool: d.id }))).toMatch(/tool/);
    db.role = "viewer"; expect(await said(begin())).toMatch(/^Viewers can’t/); expect(db.row).toBeNull();
  });
  test("without credit it says so where people look, and Claude isn't asked", async () => { db.claim = new CloudError("credit", "This team has no credits left."); await begin(); await run(); expect(db.row).toMatchObject({ status: "stopped", error: "This team has no credits left." }); expect(db.sent).toHaveLength(0); });
  test("one that stopped can be tried again, once at a time", async () => {
    db.fail = new CloudError("claude", "Claude is busy."); await begin(); await run(); expect(db.row).toMatchObject({ status: "stopped", error: "Claude is busy." });
    db.fail = null; const again = () => custom["desk.again"](ask, { team, uuid: ID } as never); await again(); await again(); expect(later).toHaveLength(1); await run(); expect(db.row!.status).toBe("done");
  });
  test("what it would take grows with the text", async () => { const cost = (letters: number) => custom["desk.cost"](ask, { team, tool: "voice", letters } as never), [a, b] = [await cost(1000), await cost(60_000)]; expect(a).toBeGreaterThan(0); expect(b).toBeGreaterThan(a); });
});

describe("as a file and as a link", () => {
  const get = (q: string) => file.GET(new Request(`https://climbos.test/api/desk/x?${q}`), { params: Promise.resolve({ id: ID }) }), open = () => shared.GET(new Request("https://climbos.test/r/x"), { params: Promise.resolve({ share: "s".repeat(32) }) });
  test("the page has the result and not the whole text, and an unfinished one has no file", async () => { await begin(); expect((await get("team=t1&format=html")).status).toBe(400); await run(); const r = await get("team=t1&format=html"), text = await r.text(); expect(text).toContain("Fix the zip"); expect(text).toContain("“The zip broke”"); expect(text).not.toContain("5 stars"); expect((await get("format=html")).status).toBe(401); });
  test("the link opens at the same address as a report, safely, and carries the team's look", async () => { await begin(); await run(); db.brand = { company: "Agency", color: "#123456", website: "", footer: "", logo: null }; const r = await open(), text = await r.text(); expect(r.status).toBe(200); expect(text).toContain("Agency"); expect(text).not.toMatch(/climbos|claude/i); expect(r.headers.get("content-security-policy")).toContain("default-src 'none'"); db.shared = false; expect((await open()).status).toBe(404); });
});

const head = { authorization: "Bearer cos_live_x", "content-type": "application/json" };
async function api(method: "GET" | "POST" | "DELETE", path: string, body?: unknown, more: Record<string, string> = {}) {
  const r = await v1[method](new Request(`https://climbos.test/api/v1/${path}`, { method, headers: { ...head, ...more }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }), { params: Promise.resolve({ path: path.split("?")[0]!.split("/").map(decodeURIComponent) }) });
  return { status: r.status, body: (r.headers.get("content-type")?.includes("json") ? await r.json() : await r.text()) as Any };
}
describe("by the API", () => {
  test("one starts, is read and is listed, and the text never comes back", async () => {
    const r = await api("POST", "works", { tool: "voice", text: TEXT, source: "reviews", project: "Spring sale" }); expect(r.status).toBe(202); expect(r.body).toMatchObject({ tool: "voice", status: "running", name: "2 reviews", project: { id: "~abcdefghijkl", name: "Spring sale" }, result: null, url: expect.stringMatching(/^https:\/\/climbos\.test\/app\/voice\/results\//) }); await run();
    const got = await api("GET", `works/${ID}`); expect(got.body).toMatchObject({ status: "finished", do_first: "Fix the zip", result: { themes: [{ title: "The zip fails", voices: 1, quotes: ["The zip broke"] }] } }); expect(JSON.stringify(got.body)).not.toContain("5 stars");
    expect((await api("GET", "works?tool=voice")).body.data).toMatchObject([{ tool: "voice", do_first: "Fix the zip" }]); expect((await api("GET", "works?tool=voice&project=other.example")).body.data).toEqual([]);
  });
  test("without a tool the list is still the works prepared for tests, as before", async () => { expect((await api("GET", "works")).body.data).toMatchObject([{ id: "w1", title: "Salt Road" }]); });
  test("the same key makes the same one, an estimate starts nothing, and what is wrong is said", async () => {
    await api("POST", "works", { tool: "voice", text: TEXT }, { "idempotency-key": "k1" }); await api("POST", "works", { tool: "voice", text: TEXT }, { "idempotency-key": "k1" }); expect(new Set(sent("desk.create").map((a) => a.uuid)).size).toBe(1); db.calls = [];
    const e = await api("POST", "works", { tool: "voice", text: TEXT, estimate_only: true }); expect(e.status).toBe(200); expect(e.body).toMatchObject({ started: false, estimate: { credits: expect.any(Number) } });
    for (const [b, says] of [[{ text: "x" }, /^tool: use voice/], [{ tool: "voice" }, /Paste what customers/], [{ tool: "voice", text: "x", estimate_only: 1 }, /true or false/], [{ tool: "voice", text: "x", project: 3 }, /^project/]] as const) { const r = await api("POST", "works", b); expect([r.status, r.body.error.message]).toEqual([400, expect.stringMatching(says)]); }
    expect(sent("desk.create")).toEqual([]); expect((await api("GET", "works?tool=poem")).status).toBe(400);
  });
  test("no credit is an answer of its own, and it can be tried again, shared, exported and deleted", async () => {
    db.claim = new CloudError("credit", "This team has no credits left."); expect((await api("POST", "works", { tool: "voice", text: TEXT })).body.error.code).toBe("credit"); db.claim = null; expect((await api("POST", `works/${ID}/retry`)).status).toBe(202); await run();
    expect((await api("POST", `works/${ID}/share`)).body).toEqual({ url: "https://climbos.test/r/tok", password: false, last_day: null, downloads: false }); expect((await api("DELETE", `works/${ID}/share`)).status).toBe(204); expect((await api("GET", `works/${ID}/report`)).body).toContain("Fix the zip"); expect((await api("DELETE", `works/${ID}`)).status).toBe(204);
  });
});
describe("by a chat app", () => {
  const rpc = async (method: string, params: Any = {}) => ((await (await mcp.POST(new Request("https://climbos.test/api/mcp", { method: "POST", headers: { ...head, accept: "application/json, text/event-stream" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) }))).json()) as Any).result as Any, tool = async (name: string, args: Any = {}) => JSON.parse((await rpc("tools/call", { name, arguments: args })).content[0].text) as Any;
  test("the tools are there, name only what can be used, and ask before spending", async () => {
    const { tools } = await rpc("tools/list") as { tools: Any[] }, start = tools.find((t) => t.name === "start_work")!; expect(tools.filter((t) => t.name === "list_works")).toHaveLength(1); expect(tools.some((t) => t.name === "get_work")).toBe(true);
    expect(start.inputSchema.properties.tool.enum).toEqual(DESK.filter((d) => d.ready).map((d) => d.id)); expect(start.description).toContain("ask the person first"); expect(start.inputSchema.required).toEqual(["tool"]);
  });
  test("one is started, read and listed", async () => {
    const r = await tool("start_work", { tool: "voice", text: TEXT }); expect(r).toMatchObject({ status: "running", link: expect.stringContaining("/app/voice/results/"), next: expect.any(String) }); await run(); expect(await tool("get_work", { id: ID })).toMatchObject({ result: { do_first: "Fix the zip" } });
    expect(await tool("list_works", { tool: "voice" })).toMatchObject([{ tool: "voice" }]); expect(await tool("list_works")).toMatchObject([{ id: "w1" }]);
  });
});
