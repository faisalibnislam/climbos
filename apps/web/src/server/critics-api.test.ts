// Marketing critics and the business brief for programs: the API and the MCP server. Nothing here reaches Claude, the runner or a website.
import { beforeEach, describe, expect, test, vi } from "vitest";

vi.mock("server-only", () => ({}));
type Any = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const later: (() => unknown)[] = [], ID = "aaaaaaaa-0000-4000-8000-000000000001";
vi.mock("next/server", async (original) => ({ ...(await original<object>()), after: (work: () => unknown) => { later.push(work); } }));
const take = (critic: string) => ({ critic, body: JSON.stringify({ critic, verdict: `${critic} says`, first: "Name them", points: [{ kind: "change", title: "Who for", why: "Unclear", do: "Name them", quote: "Warm jackets", screen: "" }] }) });
const advice = { do_first: "Name the reader", why: "All say so", rests_on: ["copy 1"], next: ["Show the price"], disagreements: [{ topic: "Price", first: { critic: "copy", says: "Late" }, second: { critic: "offer", says: "Early" }, settles: "Ask five" }], agree: [{ what: "Unclear", critics: ["copy", "offer"] }], watch: "Keep the tone" };
const row = (x: Any = {}) => ({ uuid: ID, title: "shop.example", kind: "page", host: "shop.example", project: null, status: "done", error: null, seats: ["copy", "offer"], answered: 2, first: "Name the reader", by: null, createdAt: 0, share: null, mayDelete: true, ask: JSON.stringify({ kind: "page", url: "https://shop.example/", brief: "What you sell: Rings", about: "Private" }), material: JSON.stringify({ title: "Shop", text: "Warm jackets", shots: [] }), advice: JSON.stringify(advice), takes: [take("copy"), take("offer")], shots: [], points: null, marks: {}, useful: {}, own: [], questions: [], replies: [], follows: null, before: null, compared: null, left: [], more: null, ...x });
const db = { calls: [] as [string, Any][], row: row() as Any, brief: { brief: { sells: { text: "Rings", by: "person" }, tone: { text: "Warm", by: "site", from: { url: "https://shop.example/", quote: "Warm" }, suggested: undefined } }, updatedAt: 0, by: null, drafting: false, drafted: true, website: true, error: null } as Any, refuse: null as Error | null, gate: [] as Any[] };
const use = { check: "claude-sonnet-5-6", report: "claude-opus-5-6", prepare: "claude-sonnet-5-6" };
const fake: Record<string, (a: Any) => unknown> = {
  "keys.touch": () => null, "keys.scopes": () => ["runs:read", "runs:write"], "credits.balance": () => ({ balance: 1e7, held: 0 }), "models.ofTeam": () => ({ team: "team1", use, defaults: {} }), "projects.named": (a) => ({ host: "~abcdefghijkl", name: a.project }), "projects.names": () => ({ names: [{ host: "~abcdefghijkl", name: "Spring sale" }] }),
  "reviews.list": () => ({ more: false, reviews: [db.row, row({ uuid: ID.replace(/1$/, "2"), host: "other.example", status: "working", first: null, answered: 1 })] }), "reviews.get": () => db.row, "reviews.create": () => null, "reviews.claim": () => { if (db.refuse) throw db.refuse; if (db.row.status === "done") return false; db.row = { ...db.row, status: "working", error: null }; return true; }, "reviews.refuse": () => null, "reviews.keepPage": () => null, "reviews.keepTake": () => null, "reviews.keepAdvice": () => null, "reviews.stop": () => null, "reviews.keepMore": () => null, "ownCritics.list": () => [{ id: "ownabcdef", name: "Priya Shah", title: "Support", lens: "What people write about", asks: ["One?"], holds: "Secret view", color: 1 }], "reviews.ask": () => ({ state: "ask", answer: null }), "reviews.answer": () => null, "reviews.mark": (a) => { if (a.critic === "brand") throw new Error("no"); return { of: 2, done: 1, later: 0, no: 0 }; }, "reviews.remove": () => null, "reviews.without": () => null, "reviews.share": (a) => ({ share: a.on ? "tok" : null, host: null }),
  "briefs.get": () => db.brief, "briefs.list": () => [{ host: "shop.example", name: "shop.example" }], "briefs.type": () => null, "briefs.begin": () => true, "briefs.release": () => null, "shares.brand": () => null,
};
vi.mock("./cloud", () => { class CloudError extends Error { constructor(public code: string, message: string) { super(message); } } return { CloudError, env: () => "http://runner.invalid", site: () => "https://climbos.test", cloud: async (fn: string, a: Any) => { db.calls.push([fn, a]); if (!fake[fn]) throw new CloudError("server", `${fn} isn't asked`); return structuredClone(fake[fn](a)); } }; });
vi.mock("./people", async (original) => ({ ...(await original<object>()), gateway: (token: string, team: unknown, act: Any) => ({ send: async (r: Any) => { db.gate.push({ token, team, act }); const said = JSON.stringify(r.messages).includes("WHAT THE OTHER SAID") ? { moved: false, says: "No." } : JSON.stringify(r.messages).includes("THE QUESTION") ? { answer: "Say who." } : r.job === "report" ? { ...advice, rests_on: ["copy 1"] } : { verdict: "v", first: "f", points: [{ kind: "change", title: "t", why: "w", do: "d", quote: "Drop the price", screen: "", effort: "day" }] }; return { content: [{ type: "text", text: JSON.stringify(said) }], stopReason: "end_turn", usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 }, model: r.model }; } }) }));
const v1 = await import("@/app/api/v1/[...path]/route"), mcp = await import("@/app/api/mcp/route");
const head = { authorization: "Bearer cos_live_x", "content-type": "application/json" };
async function api(method: "GET" | "POST" | "DELETE", path: string, body?: unknown, more: Record<string, string> = {}) {
  const r = await v1[method](new Request(`https://climbos.test/api/v1/${path}`, { method, headers: { ...head, ...more }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }), { params: Promise.resolve({ path: path.split("?")[0]!.split("/").map(decodeURIComponent) }) });
  return { status: r.status, body: (r.headers.get("content-type")?.includes("json") ? await r.json() : await r.text()) as Any };
}
async function rpc(method: string, params: Any = {}) { const r = await mcp.POST(new Request("https://climbos.test/api/mcp", { method: "POST", headers: { ...head, accept: "application/json, text/event-stream" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) })); return ((await r.json()) as Any).result as Any; }
const tool = async (name: string, args: Any = {}) => { const r = await rpc("tools/call", { name, arguments: args }); return { bad: r.isError === true, says: r.content[0].text as string, value: r.isError ? null : JSON.parse(r.content[0].text) as Any } as { bad: boolean; says: string; value: Any }; };
const sent = (fn: string) => db.calls.filter(([f]) => f === fn).map(([, a]) => a);
beforeEach(() => { Object.assign(db, { calls: [], row: row({ by: "Ann Lee" }), refuse: null, gate: [] }); db.brief.drafting = false; db.brief.website = true; later.length = 0; });

describe("reviews by the API", () => {
  test("a page, a text and a question start one, with the critics suggested or chosen, and the work goes on after the answer", async () => {
    db.row = row({ status: "working", advice: null, takes: [], first: null, answered: 0 }); const r = await api("POST", "reviews", { url: "shop.example/sale", background: "We sell" });
    expect(r.status).toBe(202); expect(r.body).toMatchObject({ status: "running", critics: [{ id: "copy", name: "Copy", person: "Tess Moreau" }, { id: "offer", name: "Offer and price", person: "Owen Adeyemi" }], url: `https://climbos.test/app/critics/reviews/${ID}`, result: null }); expect(later).toHaveLength(1);
    expect(sent("reviews.create")[0]).toMatchObject({ team: null, kind: "page", host: "shop.example", seats: ["positioning", "offer", "copy", "brand"] }); expect(JSON.parse(sent("reviews.create")[0]!.ask)).toMatchObject({ url: "https://shop.example/sale", about: "We sell", brief: expect.stringContaining("Rings") });
    await api("POST", "reviews", { text: "Warm jackets", form: "ad", critics: ["copy", "trust"], project: "Spring sale", use_brief: false }); expect(sent("reviews.create")[1]).toMatchObject({ kind: "text", host: "~abcdefghijkl", seats: ["copy", "trust"] }); expect(JSON.parse(sent("reviews.create")[1]!.ask)).toEqual({ kind: "text", form: "ad", text: "Warm jackets" });
    await api("POST", "reviews", { question: "Drop the price to $19?" }); expect(sent("reviews.create")[2]).toMatchObject({ kind: "question" });
  });
  test("what is wrong with a request is said, and nothing starts", async () => {
    for (const [b, says] of [[{}, "Send one of url, text or question."], [{ url: "a.example", text: "x" }, "Send one of url, text or question."], [{ text: "x", form: "poem" }, "form: use email, ad, post or other."], [{ url: "a.example", critics: ["godin"] }, "critics: use 2 to 6 of positioning, offer, copy, brand, psychology, response, trust, attention, or ids of the team’s own critics."], [{ url: "a.example", critics: "copy" }, "critics: use 2 to 6 of positioning, offer, copy, brand, psychology, response, trust, attention, or ids of the team’s own critics."], [{ url: "a.example", use_brief: "no" }, "use_brief: use true or false."], [{ url: "a.example", estimate_only: "yes" }, "estimate_only: use true or false."], [{ url: "http://10.0.0.1" }, /only read pages that are open to the internet/]] as [Any, string | RegExp][]) {
      const r = await api("POST", "reviews", b); expect([b, r.status]).toEqual([b, 400]); if (typeof says === "string") expect(r.body.error.message).toBe(says); else expect(r.body.error.message).toMatch(says);
    }
    expect(sent("reviews.create")).toEqual([]);
  });
  test("an estimate starts nothing, and the same Idempotency-Key makes one review", async () => {
    const e = await api("POST", "reviews", { url: "shop.example", estimate_only: true }); expect(e).toMatchObject({ status: 200, body: { started: false } }); expect(e.body.estimate.credits).toBeGreaterThan(15); expect(e.body.estimate.credits).toBeLessThan(80); expect(sent("reviews.create")).toEqual([]);
    for (const k of ["a", "a", "b"]) await api("POST", "reviews", { url: "shop.example" }, { "idempotency-key": k }); const ids = sent("reviews.create").map((a) => a.uuid); expect(ids[0]).toBe(ids[1]); expect(ids[2]).not.toBe(ids[0]); expect(ids[0]).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  });
  test("a finished one is read with who said what, and never with the brief or the background", async () => {
    const { body } = await api("GET", `reviews/${ID}`); expect(body).toMatchObject({ id: ID, name: "shop.example", kind: "page", project: { id: "shop.example", name: "shop.example" }, status: "finished", used_brief: true, result: { do_first: "Name the reader", then: ["Show the price"], disagreements: [{ about: "Price", sides: [{ critic: "copy", says: "Late" }, { critic: "offer", says: "Early" }], settled_by: "Ask five" }], agree: [{ what: "Unclear", critics: ["copy", "offer"] }], watch: "Keep the tone", critics: [{ id: "copy", name: "Copy", verdict: "copy says", would_change_first: "Name them", points: [{ kind: "change", quote: "Warm jackets" }] }, { id: "offer" }] } });
    expect(JSON.stringify(body)).not.toMatch(/Rings|Private|Ann Lee|claude|usd|\$/i); expect(body.result.note).toMatch(/simulated specialists/);
  });
  test("the list has them newest first, of one project when asked", async () => {
    expect((await api("GET", "reviews")).body.data.map((r: Any) => [r.status, r.do_first])).toEqual([["finished", "Name the reader"], ["running", null]]); expect((await api("GET", "reviews?project=other.example")).body.data).toHaveLength(1); expect((await api("GET", "reviews?limit=1")).body.data).toHaveLength(1);
  });
  test("one that stopped can be tried again, alone or without who is missing; and it is shared, exported and deleted", async () => {
    db.row = row({ status: "stopped", error: "No credits.", advice: null }); expect((await api("GET", `reviews/${ID}`)).body).toMatchObject({ status: "stopped", stopped_because: "No credits.", result: null });
    await api("POST", `reviews/${ID}/retry`); expect(sent("reviews.claim")).toHaveLength(1); expect(later).toHaveLength(1); await api("POST", `reviews/${ID}/retry`, { without_missing: true }); expect(sent("reviews.without")).toHaveLength(1); db.row = row();
    expect((await api("POST", `reviews/${ID}/share`)).body).toEqual({ url: "https://climbos.test/r/tok", password: false, last_day: null, downloads: false }); expect((await api("DELETE", `reviews/${ID}/share`)).status).toBe(204); const f = await api("GET", `reviews/${ID}/report`); expect(f.body).toContain("Name the reader"); expect(f.body).not.toMatch(/Rings|Private/); expect((await api("DELETE", `reviews/${ID}`)).status).toBe(204); expect(sent("reviews.remove")).toHaveLength(1);
  });
  test("the critics are listed with what each looks at", async () => { const { body } = await api("GET", "critics"); expect(body.data).toHaveLength(9); expect(body.data[0]).toEqual({ id: "positioning", name: "Positioning", person: "Mara Lindqvist", looks_at: expect.any(String), own: false }); });
});

describe("the brief by the API", () => {
  test("is read part by part with where each came from, and written by its parts", async () => {
    expect((await api("GET", "briefs")).body.data).toEqual([{ id: "shop.example", name: "shop.example" }]);
    const { body } = await api("GET", "briefs/shop.example"); expect(body).toMatchObject({ project: "shop.example", drafting: false, parts: { sells: { title: "What you sell", text: "Rings", from: null }, tone: { text: "Warm", from: { url: "https://shop.example/", quote: "Warm" } }, goal: { title: "Main goal", text: "" } } });
    await api("POST", "briefs/shop.example", { parts: { sells: "Rings and charms", goal: "Buy" } }); expect(sent("briefs.type").map((a) => [a.part, a.text])).toEqual([["sells", "Rings and charms"], ["goal", "Buy"]]);
    for (const parts of [{ secret: "x" }, { sells: 5 }, {}, { sells: "a".repeat(601) }]) expect((await api("POST", "briefs/shop.example", { parts })).status).toBe(400); expect(sent("briefs.type")).toHaveLength(2);
  });
  test("is drafted after the answer, with its price first when asked", async () => {
    const e = await api("POST", "briefs/shop.example/draft", { estimate_only: true }); expect(e.body).toMatchObject({ started: false }); expect(e.body.estimate.credits).toBeGreaterThan(5); expect(e.body.estimate.credits).toBeLessThan(25); expect(sent("briefs.begin")).toEqual([]);
    const r = await api("POST", "briefs/shop.example/draft"); expect(r.status).toBe(202); expect(sent("briefs.begin")).toHaveLength(1); expect(later).toHaveLength(1);
    vi.stubGlobal("fetch", async () => Response.json({ error: { code: "closed", message: "The page didn’t open." } }, { status: 400 })); try { await later[0]!(); } finally { vi.unstubAllGlobals(); } expect(sent("briefs.release")[0]).toMatchObject({ error: "The page didn’t open." });
  });
});

describe("in a chat app", () => {
  test("the tools are there, say what costs credits, and read what critics said as material", async () => {
    const { tools } = await rpc("tools/list") as { tools: Any[] }, by = new Map(tools.map((x) => [x.name, x])); for (const n of ["review_marketing", "get_review", "list_reviews", "retry_review", "share_review", "get_brief", "update_brief", "draft_brief"]) expect([n, by.has(n)]).toEqual([n, true]);
    for (const n of ["review_marketing", "draft_brief", "retry_review"]) expect(by.get(n)!.description).toMatch(/credit/); expect(by.get("get_review")!.annotations.readOnlyHint).toBe(true); const init = await rpc("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "1" } }); expect(init.instructions).toMatch(/critics/i);
  });
  test("start, read, write", async () => {
    const s = await tool("review_marketing", { question: "Drop the price?", critics: ["offer", "brand"] }); expect(s.value).toMatchObject({ id: ID, link: `https://climbos.test/app/critics/reviews/${ID}` }); expect(sent("reviews.create")[0]).toMatchObject({ kind: "question", seats: ["offer", "brand"] });
    expect((await tool("review_marketing", { url: "a.example", text: "b" })).says).toBe("Send one of url, text or question."); expect((await tool("get_review", { id: ID })).value.result.do_first).toBe("Name the reader"); expect((await tool("get_brief", { project: "Spring sale" })).bad).toBe(false); expect(sent("briefs.get").at(-1)).toMatchObject({ host: "~abcdefghijkl" });
    await tool("update_brief", { project: "shop.example", parts: { goal: "Buy" } }); expect(sent("briefs.type")).toHaveLength(1); expect((await tool("draft_brief", { project: "shop.example" })).value).toMatchObject({ drafting: true });
  });
});

describe("what a second review found", () => {
  test("the same key for a review that stopped goes on with it, and the answer says that it runs", async () => {
    db.row = row({ status: "stopped", error: "No credits.", advice: null }); const r = await api("POST", "reviews", { question: "Drop the price?" }, { "idempotency-key": "k" }); expect(r).toMatchObject({ status: 202, body: { status: "running", stopped_because: null } }); expect(sent("reviews.claim")).toHaveLength(1); expect(later).toHaveLength(1);
  });
  test("a team without credits hears so at once, with 402", async () => {
    const { CloudError } = await import("./cloud"); db.refuse = new CloudError("credit", "This team has no credits left."); const r = await api("POST", "reviews", { question: "Drop the price?" }); expect(r.status).toBe(402); expect(r.body.error.code).toBe("credit"); expect(later).toEqual([]); expect(sent("reviews.refuse")).toHaveLength(1);
  });
  test("one runs to its end on the team's own credits", async () => {
    db.row = row({ status: "new", advice: null, takes: [], material: null, kind: "question", ask: JSON.stringify({ kind: "question", question: "Drop the price?" }) }); await api("POST", "reviews", { question: "Drop the price?" }); await later[0]!();
    expect(db.gate).toHaveLength(5); for (const g of db.gate) expect(g).toMatchObject({ token: "cos_live_x", team: "team1", act: { kind: "critics" } }); expect(sent("reviews.keepTake")).toHaveLength(2); expect(sent("reviews.keepAdvice")).toHaveLength(1); expect(sent("reviews.stop")).toEqual([]);
  });
  test("odd input is refused in words", async () => {
    const no = async (b: Any, h: Record<string, string> = {}) => { const r = await api("POST", "reviews", b, h); return [r.status, r.body.error?.message]; };
    expect(await no({ question: "x" }, { "idempotency-key": "k".repeat(201) })).toEqual([400, "Idempotency-Key: use at most 200 characters."]); expect((await no({ url: "a.example", critics: [{ toString: 1, valueOf: 1 }, "copy"] }))[0]).toBe(400);
    for (const url of ["not a url", "http://192.168.0.1/"]) expect((await no({ url, estimate_only: true }))[0]).toBe(400); expect((await no({ question: "" }))[0]).toBe(400); expect(sent("reviews.create")).toEqual([]);
    db.brief.website = false; expect((await api("POST", "briefs/Spring sale/draft", { estimate_only: true })).status).toBe(400);
    await api("POST", "briefs/shop.example", { parts: { sells: "Rings \ud800" } }); expect(sent("briefs.type")[0]!.text.isWellFormed()).toBe(true); await api("POST", "reviews", { question: "Why \ud800?" }); expect(JSON.parse(sent("reviews.create")[0]!.ask).question.isWellFormed()).toBe(true);
  });
  test("a draft that is being written already answers 409", async () => { const was = fake["briefs.begin"]!; fake["briefs.begin"] = () => false; try { expect((await api("POST", "briefs/shop.example/draft")).status).toBe(409); } finally { fake["briefs.begin"] = was; } });
});

describe("rivals and more pages by a program", () => {
  test("are sent as addresses, by the API and by a chat app, and make the estimate larger", async () => {
    await api("POST", "reviews", { url: "shop.example", pages: ["shop.example/prices"], rivals: ["ridge.example"] }); expect(JSON.parse(sent("reviews.create")[0]!.ask)).toMatchObject({ pages: ["https://shop.example/prices"], rivals: ["https://ridge.example"] });
    await tool("review_marketing", { text: "Warm jackets", form: "ad", leads_to: "shop.example/a", rivals: ["ridge.example"] }); expect(JSON.parse(sent("reviews.create")[1]!.ask)).toMatchObject({ leadsTo: "https://shop.example/a", rivals: ["https://ridge.example"] });
    const cost = async (x: Any) => (await api("POST", "reviews", { url: "shop.example", estimate_only: true, ...x })).body.estimate.credits as number; expect(await cost({ rivals: ["ridge.example"] })).toBeGreaterThan(await cost({})); expect(await cost({ pages: ["shop.example/a"] })).toBeGreaterThan(await cost({}));
  });
  test("what is wrong with them is said", async () => {
    for (const [b, says] of [[{ url: "a.example", pages: "a.example/b" }, "pages: send a list of up to 4 addresses."], [{ url: "a.example", rivals: [5] }, "rivals: send a list of up to 3 addresses."], [{ text: "x", pages: ["a.example"] }, "pages: only with url. For a text, send leads_to."], [{ url: "a.example", leads_to: "a.example/b" }, "leads_to: only with text. For a page, send pages."], [{ text: "x", leads_to: 5 }, "leads_to: send an address."], [{ url: "a.example", rivals: ["b.example", "c.example", "d.example", "e.example"] }, "Add up to 3 rivals."]] as [Any, string][]) { const r = await api("POST", "reviews", b); expect([r.status, r.body.error.message]).toEqual([400, says]); }
    expect(sent("reviews.create")).toEqual([]);
  });
  test("a finished one says which page each point is about, quotes the rival with its address, and names what wasn't read", async () => {
    const point = { kind: "change", title: "t", why: "w", do: "d", quote: "Warm jackets", screen: "", where: "P2", against: { rival: "R1", quote: "Coats for every walk" } };
    db.row = row({ ask: JSON.stringify({ kind: "page", url: "https://shop.example/", pages: ["https://shop.example/a"], rivals: ["https://ridge.example/", "https://gone.example/"], about: "Private" }), material: JSON.stringify({ title: "Shop", url: "https://shop.example/", text: "Warm", shots: [], pages: [{ id: "P2", url: "https://shop.example/a", title: "", text: "SECRET TEXT" }], rivals: [{ id: "R1", url: "https://ridge.example/", title: "", text: "x" }], missed: [{ url: "https://gone.example/", why: "Error 404.", rival: true }] }), takes: [{ critic: "copy", body: JSON.stringify({ critic: "copy", verdict: "v", first: "f", points: [point, { ...point, where: undefined, against: undefined }] }) }] });
    const { body } = await api("GET", `reviews/${ID}`); expect(body).toMatchObject({ pages: ["https://shop.example/a"], rivals: ["https://ridge.example/", "https://gone.example/"], leads_to: null, not_read: [{ url: "https://gone.example/", why: "Error 404." }] });
    expect(body.result.critics[0].points).toMatchObject([{ where: "https://shop.example/a", against: { rival: "https://ridge.example/", quote: "Coats for every walk" } }, { where: null, against: null }]); expect(JSON.stringify(body)).not.toMatch(/Private|SECRET/);
    db.row = row(); expect((await api("GET", `reviews/${ID}`)).body).toMatchObject({ pages: [], rivals: [], not_read: [] });
  });
  test("one of pictures is read, though a program can't start one", async () => { db.row = row({ kind: "picture", ask: JSON.stringify({ kind: "picture", form: "ad", count: 1 }), material: null }); expect((await api("GET", `reviews/${ID}`)).body).toMatchObject({ kind: "picture", reviewed: null }); });
});

describe("after the advice, by a program", () => {
  const compared = { uuid: ID.replace(/1$/, "3"), title: "First", date: 0, points: [{ ref: "copy 1", title: "Old", quote: "x", now: "still", words: "Warm jackets", same: "offer 1" }, { ref: "copy 2", title: "Older", quote: "", now: "unclear" }], fresh: ["copy 1"] };
  test("marks, the work a point is and what became of the earlier ones are read, without the name of whoever marked", async () => {
    db.row = row({ points: { of: 2, done: 1, later: 0, no: 1 }, marks: { "copy 1": { as: "no", note: "We like it", by: "ann@x.test", at: 0 } }, follows: { uuid: compared.uuid, title: "First", date: 0, closed: 1, there: true }, compared: JSON.stringify(compared), takes: [{ critic: "copy", body: JSON.stringify({ ...JSON.parse(take("copy").body), points: [{ kind: "change", title: "Who for", why: "w", do: "d", quote: "Warm jackets", screen: "", effort: "week" }] }) }] });
    const { body } = await api("GET", `reviews/${ID}`); expect(body).toMatchObject({ follows: compared.uuid, changes: { all: 2, done: 1, later: 0, not_for_us: 1 }, marks: [{ critic: "copy", point: 1, mark: "not_for_us", note: "We like it", at: "1970-01-01T00:00:00.000Z" }], compared: { with: compared.uuid, points: [{ critic: "copy", point: 1, title: "Old", now: "still_there", words_now: "Warm jackets", same_as: { critic: "offer", point: 1 } }, { now: "cannot_tell", words_now: null, same_as: null }], new: [{ critic: "copy", point: 1 }] }, more: { status: "finished", missing: [] } });
    expect(body.result.critics[0].points[0]).toMatchObject({ number: 1, effort: "week", mark: "not_for_us" }); expect(JSON.stringify(body)).not.toMatch(/ann@x|Private|Rings/);
  });
  test("an older review has none of it, and says so", async () => { const { body } = await api("GET", `reviews/${ID}`); expect(body).toMatchObject({ changes: null, marks: [], compared: null, follows: null, more: { status: "finished" } }); expect(body.result.critics[0].points[0]).toMatchObject({ effort: null, mark: null }); });
  test("a point is marked by API and chat apps, and what is wrong with it is said", async () => {
    expect((await api("POST", `reviews/${ID}/marks`, { critic: "copy", point: 1, mark: "not_for_us", note: "No" })).body).toEqual({ critic: "copy", point: 1, mark: "not_for_us", changes: { all: 2, done: 1, later: 0, not_for_us: 0 } }); expect(sent("reviews.mark")[0]).toMatchObject({ team: null, uuid: ID, critic: "copy", point: 1, as: "no", note: "No" });
    await tool("mark_point", { id: ID, critic: "copy", point: 1, mark: null }); expect(sent("reviews.mark")[1]).toMatchObject({ as: null }); expect(sent("reviews.mark")[1]).not.toHaveProperty("note");
    for (const [b, says] of [[{ point: 1, mark: "done" }, /critic/], [{ critic: "copy", mark: "done" }, /point/], [{ critic: "copy", point: 1, mark: "no" }, "mark: use done, later, not_for_us or null."], [{ critic: "copy", point: 1 }, /mark/], [{ critic: "copy", point: 1, mark: "done", note: 5 }, /note/]] as [Any, string | RegExp][]) { const r = await api("POST", `reviews/${ID}/marks`, b); expect([b, r.status]).toEqual([b, 400]); expect(r.body.error.message).toMatch(says); } expect(sent("reviews.mark")).toHaveLength(2);
  });
  test("replies stand with their disagreement, and questions with the review", async () => {
    db.row = row({ replies: ['{"about":0,"critic":"offer","moved":true,"says":"Late, then."}'], questions: [{ id: "a", critic: "copy", point: 1, question: "What instead?", answer: "This.", by: "ann@x.test", at: 0 }, { id: "b", critic: "copy", point: null, question: "On its way?", answer: null, by: null, at: 0 }] });
    const { body } = await api("GET", `reviews/${ID}`); expect(body.result.disagreements[0].replies).toEqual([{ critic: "offer", changed_mind: true, says: "Late, then." }]); expect(body.questions).toEqual([{ critic: "copy", point: 1, question: "What instead?", answer: "This." }]); expect(JSON.stringify(body)).not.toContain("ann@x");
  });
  test("a critic is asked by API and chat apps, once for each key", async () => {
    const r = await api("POST", `reviews/${ID}/questions`, { critic: "copy", point: 1, question: "What instead?" }, { "idempotency-key": "k" }); expect(r).toMatchObject({ status: 201, body: { critic: { id: "copy" }, answer: "Say who." } }); await api("POST", `reviews/${ID}/questions`, { critic: "copy", question: "x" }, { "idempotency-key": "k" }); const [a, b] = sent("reviews.ask"); expect(a!.id).toBe(b!.id); expect(a).toMatchObject({ team: null, uuid: ID, critic: "copy", point: 1 });
    expect((await tool("ask_critic", { id: ID, critic: "copy", question: "And now?" })).value).toMatchObject({ answer: "Say who." }); for (const b of [{ question: "x" }, { critic: "copy" }, { critic: "copy", question: "x", point: "1" }]) expect((await api("POST", `reviews/${ID}/questions`, b)).status).toBe(400);
  });
  test("the team's own critics are listed, can be asked to sit, and are named in what they said", async () => {
    const { body } = await api("GET", "critics"); expect(body.data).toHaveLength(9); expect(body.data[8]).toEqual({ id: "ownabcdef", name: "Support", person: "Priya Shah", looks_at: "What people write about", own: true }); expect((await tool("list_critics")).value.critics).toHaveLength(9); await api("POST", "reviews", { url: "shop.example", critics: ["copy", "ownabcdef"] }); expect(sent("reviews.create")[0]!.seats).toEqual(["copy", "ownabcdef"]); expect((await api("POST", "reviews", { url: "shop.example", critics: ["copy", "ownzzzzzz"] })).status).toBe(400);
    db.row = row({ own: [{ id: "ownabcdef", name: "Priya Shah", title: "Support", color: 1 }], seats: ["copy", "ownabcdef"], takes: [take("copy"), take("ownabcdef")] }); const r = await api("GET", `reviews/${ID}`); expect(r.body.critics[1]).toEqual({ id: "ownabcdef", name: "Support", person: "Priya Shah" }); expect(r.body.result.critics[1]).toMatchObject({ person: "Priya Shah" });
  });
  test("house rules are a part of the brief like any other", async () => { expect((await api("GET", "briefs/shop.example")).body.parts.rules).toMatchObject({ title: "Rules we keep", text: "" }); await api("POST", "briefs/shop.example", { parts: { rules: "We never discount" } }); expect(sent("briefs.type")[0]).toMatchObject({ part: "rules", text: "We never discount" }); });
  test("the estimate says what it takes at the most", async () => { const { body } = await api("POST", "reviews", { url: "shop.example", estimate_only: true }); expect(body.estimate.up_to).toBeGreaterThan(body.estimate.credits); });
  test("a review follows one that is finished, and the estimate counts it", async () => {
    await api("POST", "reviews", { url: "shop.example", follows: compared.uuid }); expect(sent("reviews.create")[0]).toMatchObject({ follows: compared.uuid }); const e = async (b: Any) => (await api("POST", "reviews", { url: "shop.example", estimate_only: true, ...b })).body.estimate.credits; expect(await e({ follows: compared.uuid })).toBeGreaterThan(await e({}));
    db.row = row({ status: "working" }); expect((await api("POST", "reviews", { url: "shop.example", follows: compared.uuid })).body.error.message).toBe("follows: that review isn’t finished."); expect((await api("POST", "reviews", { url: "shop.example", follows: 5 })).status).toBe(400); expect(sent("reviews.create")).toHaveLength(1);
  });
});
