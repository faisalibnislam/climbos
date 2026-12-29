// Running a review by the marketing critics on the web server. No request reaches Claude, the runner or a website: the backend, the runner's page and the answers are stood in for.
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

vi.mock("server-only", () => ({}));
type Any = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const later: (() => unknown)[] = [];
vi.mock("next/server", async (original) => ({ ...(await original<object>()), after: (work: () => unknown) => { later.push(work); } }));
const db = { row: null as Any | null, calls: [] as [string, Any][], sent: [] as Any[], fail: null as null | ((n: number) => Error | null), role: "member", looks: 0, page: null as Any | null, brief: {} as Any };
const use = { people: "p", prepare: "p", situations: "p", visitors: "v", report: "claude-opus-5-6", check: "claude-sonnet-5-6", questions: "q", translate: "t" };
const fake: Record<string, (a: Any) => unknown> = {
  "teams.get": () => ({ role: db.role, use, models: false, doors: { critics: true } }),
  "projects.named": (a) => ({ host: "~abcdefghijkl", name: a.project }),
  "briefs.get": (a) => { if (db.brief instanceof Error) throw db.brief; return { brief: a.host === "shop.example" || a.host === "~abcdefghijkl" ? db.brief : {}, website: true, drafting: false, drafted: true }; },
  "reviews.create": (a) => { db.row = { ...a, status: "new", takes: [], material: null, advice: null, shots: [], error: null, createdAt: 1 }; return null; },
  "reviews.claim": () => { if (["working", "done"].includes(db.row!.status)) return false; db.row!.status = "working"; return true; },
  "reviews.get": () => db.row, "reviews.uploadUrl": () => "https://store.invalid/up", "reviews.image": (a) => `https://store.invalid/${a.name}`,
  "reviews.keepPage": (a) => { db.row!.material = a.material; db.row!.shots = a.shots.map((s: Any) => s.name); return null; },
  "reviews.keepTake": (a) => { db.row!.takes.push({ critic: a.critic, body: a.body }); return null; },
  "reviews.keepAdvice": (a) => { Object.assign(db.row!, { advice: a.body, first: a.first, status: "done" }); return null; },
  "reviews.stop": (a) => { Object.assign(db.row!, { status: "stopped", error: a.error }); return null; }, "reviews.refuse": (a) => { Object.assign(db.row!, { status: "stopped", error: a.error }); return null; }, "reviews.without": () => { db.row!.seats = db.row!.takes.map((t: Any) => t.critic); return null; },
};
vi.mock("./cloud", () => { class CloudError extends Error { constructor(public code: string, message: string) { super(message); } } return { CloudError, env: (n: string) => (n === "RENDER_SECRET" ? "render" : "http://runner.invalid"), site: () => "https://climbos.test", cloud: async (fn: string, args: Any) => { db.calls.push([fn, args]); if (!fake[fn]) throw new CloudError("server", `${fn} isn't asked`); return structuredClone(await fake[fn](args)); } }; });
const TEXT = "Warm jackets for walkers. From $89.", point = (critic: string) => ({ kind: "change", title: `By ${critic}`, why: "w", do: "d", quote: "Warm jackets for walkers", screen: "" });
/** The gateway's place: says who asked for what, and answers as each critic or the chair would. */
vi.mock("./people", async (original) => ({ ...(await original<object>()), gateway: (_: string, __: string, act: Any) => ({ send: async (r: Any) => {
  const words = JSON.stringify(r.messages), n = db.sent.push({ act, job: r.job, model: r.model, words }), bad = db.fail?.(n);
  if (bad) throw bad;
  const answer = r.job === "report" ? { do_first: "Name the reader", why: "w", rests_on: ["copy 1"], next: [], disagreements: [], agree: [], watch: "" } : { verdict: "v", first: "f", points: [point("x")] };
  return { content: [{ type: "text", text: JSON.stringify(answer) }], stopReason: "end_turn", usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 }, model: r.model };
} }) }));
const { custom } = await import("./actions");
const ask = { token: "t", request: new Request("https://climbos.test") } as never, UUID = "aaaaaaaa-0000-4000-8000-000000000001", team = "team1" as never;
const begin = (x: Any = {}) => custom["critics.start"](ask, { team, uuid: UUID, ask: { kind: "text", form: "ad", text: TEXT }, seats: ["copy", "offer"], ...x } as never), run = async () => { for (const w of later.splice(0)) await w(); };
const said = (p: Promise<unknown>) => p.then(() => "ok", (e: Error) => e.message);
beforeEach(() => {
  Object.assign(db, { row: null, calls: [], sent: [], fail: null, role: "member", looks: 0, page: null, brief: {} }); later.length = 0;
  vi.stubGlobal("fetch", async (url: string, o: Any = {}) => {
    if (url === "http://runner.invalid/look") { db.looks++; db.page = { url: JSON.parse(o.body).url, auth: o.headers.authorization }; return Response.json({ url: "https://shop.example/", title: "Jackets", text: TEXT, shots: [{ id: "S1", device: "desktop", at: "top", jpeg: Buffer.from("pic").toString("base64") }] }); }
    if (url === "https://store.invalid/up") return Response.json({ storageId: "file1" });
    if (url.startsWith("https://store.invalid/")) return new Response("pic");
    throw new Error(`Nothing may be asked of ${url}`);
  });
});
afterEach(() => { vi.unstubAllGlobals(); });

describe("starting one", () => {
  test("answers at once, and the critics work after it", async () => {
    expect(await begin()).toEqual({ uuid: UUID }); expect(db.sent).toHaveLength(0); expect(db.row!.status).toBe("working");
    await run(); expect(db.row).toMatchObject({ status: "done", first: "Name the reader" }); expect(db.sent.map((s) => [s.job, s.model])).toEqual([["check", "claude-sonnet-5-6"], ["check", "claude-sonnet-5-6"], ["report", "claude-opus-5-6"]]);
  });
  test("is one line of its own in Spending, a second try included", async () => {
    await begin(); await run();
    expect(new Set(db.sent.map((s) => JSON.stringify(s.act)))).toEqual(new Set([JSON.stringify({ id: `review:${UUID}`, label: "Reviewed an ad with 2 critics", kind: "critics" })]));
  });
  test("a page is read once by the runner, belongs to its website, and is named after it", async () => {
    await begin({ ask: { kind: "page", url: "www.shop.example" } }); await run();
    expect(db.looks).toBe(1); expect(db.page).toMatchObject({ auth: "Bearer render" }); expect(db.row).toMatchObject({ host: "shop.example", title: "shop.example", shots: ["S1"] }); expect(db.sent[0]!.words).toContain("From $89"); expect(db.sent[0]!.words).toContain("image");
  });
  test("text and questions never wake the runner", async () => {
    await begin(); await run(); await begin({ uuid: `${UUID.slice(0, -1)}2`, ask: { kind: "question", question: "Should warm jackets for walkers cost $19?" } }); await run(); expect(db.looks).toBe(0);
  });
  test("the kind, the words, the critics and the address are checked first, and a viewer can't", async () => {
    const no = async (x: Any) => { const r = await said(begin(x)); expect(db.row).toBeNull(); return r; };
    expect(await no({ ask: { kind: "text", form: "ad", text: "  " } })).toBe("Paste the text to review."); expect(await no({ ask: { kind: "text", form: "ad", text: "x".repeat(20_001) } })).toMatch(/20,000/);
    expect(await no({ ask: { kind: "question", question: "" } })).toBe("Type a question."); expect(await no({ ask: { kind: "page", url: "nothing" } })).toMatch(/web address/); expect(await no({ ask: { kind: "page", url: "http://192.168.1.4/" } })).toMatch(/your own computer or network/);
    expect(await no({ seats: ["copy"] })).toBe("Choose 2 to 6 critics."); expect(await no({ seats: ["copy", "stranger"] })).toBe("Choose 2 to 6 critics.");
    db.role = "viewer"; expect(await no({})).toMatch(/^Viewers can’t/);
  });
  test("a text can go to a project", async () => { await begin({ project: "Spring sale" }); expect(db.row!.host).toBe("~abcdefghijkl"); });
});

describe("when something goes wrong", () => {
  test("a team without credit is told so, and no page is opened", async () => {
    const { CloudError } = await import("./cloud"), was = fake["reviews.claim"]!; fake["reviews.claim"] = () => { throw new CloudError("credit", "This team has no credits left."); };
    try { await begin({ ask: { kind: "page", url: "shop.example" } }); await run(); expect(db.row).toMatchObject({ status: "stopped", error: "This team has no credits left." }); expect(db.looks).toBe(0); } finally { fake["reviews.claim"] = was; }
  });
  test("it stops with the reason, and a second try asks only who is missing", async () => {
    const { CloudError } = await import("./cloud");
    db.fail = (n) => (n === 2 ? new CloudError("credit", "This team has no credits left.") : null); await begin(); await run();
    expect(db.row).toMatchObject({ status: "stopped", error: "This team has no credits left.", takes: [{ critic: "copy" }] });
    db.fail = null; db.sent = []; await custom["critics.again"](ask, { team, uuid: UUID } as never); await run();
    expect(db.sent.map((s) => s.job)).toEqual(["check", "report"]); expect(db.row!.status).toBe("done");
  });
  test("a page is not read again for a second try", async () => {
    db.fail = () => new Error("bug"); await begin({ ask: { kind: "page", url: "shop.example" } }); await run(); expect(db.row!.error).toBe("climbOS had a problem. Try again in a minute.");
    db.fail = null; await custom["critics.again"](ask, { team, uuid: UUID } as never); await run(); expect(db.looks).toBe(1); expect(db.sent.at(-2)!.words).toContain("image");
  });
  test("a viewer can’t go on with one, and nothing is asked", async () => { await begin(); later.length = 0; db.role = "viewer"; expect(await said(custom["critics.again"](ask, { team, uuid: UUID } as never))).toMatch(/^Viewers can’t/); expect(later).toHaveLength(0); });
  test("two presses run it once", async () => { await begin(); await custom["critics.again"](ask, { team, uuid: UUID } as never); await run(); expect(db.sent).toHaveLength(3); });
  test("trying again has begun when the answer comes, and says at once why it can't", async () => {
    db.fail = () => new Error("bug"); await begin(); await run(); db.fail = null; await custom["critics.again"](ask, { team, uuid: UUID } as never); expect(db.row!.status).toBe("working"); await run(); expect(db.row!.status).toBe("done");
    const { CloudError } = await import("./cloud"), was = fake["reviews.claim"]!; db.row!.status = "stopped"; fake["reviews.claim"] = () => { throw new CloudError("credit", "This team has no credits left."); };
    try { expect(await said(custom["critics.again"](ask, { team, uuid: UUID } as never))).toBe("This team has no credits left."); expect(later).toHaveLength(0); } finally { fake["reviews.claim"] = was; }
  });
  test("an answer that couldn't be stored is offered once more before it is given up", async () => {
    const was = fake["reviews.keepTake"]!; let n = 0; fake["reviews.keepTake"] = (a) => { if (n++ === 0) throw new Error("busy"); return was(a); };
    try { await begin(); await run(); expect(db.row!.status).toBe("done"); expect(db.sent).toHaveLength(3); } finally { fake["reviews.keepTake"] = was; }
  });
  test("what the runner says of a page that didn't open reaches the person", async () => {
    vi.stubGlobal("fetch", async () => Response.json({ error: { code: "closed", message: "The page didn’t open. The server answered with error 404." } }, { status: 400 }));
    await begin({ ask: { kind: "page", url: "shop.example" } }); await run(); expect(db.row!.error).toBe("The page didn’t open. The server answered with error 404."); expect(db.sent).toHaveLength(0);
  });
});
test("the price is in credits and grows with who sits; nobody is told what Claude costs", async () => {
  const at = async (seats: number, letters = 1000, page = false) => (await custom["critics.cost"](ask, { team, seats, letters, page } as never)) as number;
  expect(await at(6)).toBeGreaterThan(await at(4)); expect(await at(4, 1000, true)).toBeGreaterThan(await at(4)); expect(await at(4, 6000, true)).toBeGreaterThan(0.2); expect(await at(6, 20_000, true)).toBeLessThan(2);
});

describe("the business brief", () => {
  const brief = { sells: { text: "Jackets", by: "person" }, tone: { text: "", by: "person", suggested: { text: "Warm", from: { url: "x", quote: "x" } } } }, stored = () => JSON.parse(db.row!.ask) as Any;
  test("of the project goes with a review as it is then, and later changes don't reach it", async () => {
    db.brief = brief; await begin({ ask: { kind: "page", url: "https://www.shop.example/sale" } }); expect(stored()).toMatchObject({ kind: "page", brief: "What you sell: Jackets" });
    db.brief = { sells: { text: "Boots", by: "person" } }; await run(); expect(db.sent.length).toBeGreaterThan(1); for (const s of db.sent) { expect(s.words).toContain("What you sell: Jackets"); expect(s.words).not.toContain("Boots"); }
  });
  test("is left out when the person says so, when it is empty, and when no project is chosen", async () => {
    db.brief = brief; await begin({ brief: false, project: "Shop" }); expect(stored()).not.toHaveProperty("brief");
    await begin(); expect(stored()).not.toHaveProperty("brief"); db.brief = {}; await begin({ project: "Shop" }); expect(stored()).not.toHaveProperty("brief");
    db.brief = brief; await begin({ project: "Shop" }); expect(stored().brief).toBe("What you sell: Jackets");
  });
  test("comes from the backend and never from the page that asks", async () => { await begin({ ask: { kind: "text", form: "ad", text: TEXT, brief: "Made up" } }); expect(stored()).not.toHaveProperty("brief"); });
});
