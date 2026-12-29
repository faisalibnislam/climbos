// Running a review by the marketing critics on the web server. No request reaches Claude, the runner or a website: the backend, the runner's page and the answers are stood in for.
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

vi.mock("server-only", () => ({}));
type Any = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const later: (() => unknown)[] = [];
vi.mock("next/server", async (original) => ({ ...(await original<object>()), after: (work: () => unknown) => { later.push(work); } }));
const db = { row: null as Any | null, calls: [] as [string, Any][], sent: [] as Any[], fail: null as null | ((n: number) => Error | null), role: "member", looks: 0, page: null as Any | null, brief: {} as Any, before: null as Any | null, disagree: [] as Any[], says: "I stand by it.", own: [] as Any[] };
const use = { people: "p", prepare: "p", situations: "p", visitors: "v", report: "claude-opus-5-6", check: "claude-sonnet-5-6", questions: "q", translate: "t" };
const fake: Record<string, (a: Any) => unknown> = {
  "ownCritics.list": () => db.own,
  "teams.get": () => ({ role: db.role, use, models: false, doors: { critics: true } }),
  "projects.named": (a) => ({ host: "~abcdefghijkl", name: a.project }),
  "briefs.get": (a) => { if (db.brief instanceof Error) throw db.brief; return { brief: a.host === "shop.example" || a.host === "~abcdefghijkl" ? db.brief : {}, website: true, drafting: false, drafted: true }; },
  "reviews.create": (a) => { db.row = { ...a, status: "new", takes: [], material: null, advice: null, shots: [], error: null, createdAt: 1, before: a.follows ? JSON.stringify(db.before) : null, left: [], compared: null, replies: [], questions: [] }; return null; },
  "reviews.claim": () => { if (db.row!.status === "done") { const again = db.row!.left.length > 0 && !db.row!.held; db.row!.held = again || db.row!.held; return again; } if (db.row!.status === "working") return false; db.row!.status = "working"; return true; },
  "reviews.get": () => db.row, "reviews.uploadUrl": () => "https://store.invalid/up", "reviews.image": (a) => `https://store.invalid/${a.name}`,
  "reviews.keepPage": (a) => { db.row!.material = a.material; db.row!.shots = a.shots.map((s: Any) => s.name); return null; },
  "reviews.keepTake": (a) => { db.row!.takes.push({ critic: a.critic, body: a.body }); return null; },
  "reviews.keepAdvice": (a) => { Object.assign(db.row!, { advice: a.body, first: a.first, status: "done", left: a.left ?? [], held: Boolean(a.left) }); return null; },
  "reviews.ask": (a) => { const q = db.row!.questions.find((x: Any) => x.id === a.id); if (q) return { state: q.answer === null ? "wait" : "done", answer: q.answer }; db.row!.questions.push({ id: a.id, critic: a.critic, point: a.point ?? null, question: a.question, answer: null, by: "Ann", at: 1 }); return { state: "ask", answer: null }; },
  "reviews.answer": (a) => { const all = db.row!.questions; db.row!.questions = a.answer === null ? all.filter((q: Any) => q.id !== a.id) : all.map((q: Any) => (q.id === a.id ? { ...q, answer: a.answer } : q)); return null; },
  "reviews.keepMore": (a) => { if (a.key.startsWith("reply:")) db.row!.replies.push(a.body); else db.row![a.key] = a.body; db.row!.left = db.row!.left.filter((k: string) => k !== a.key); return null; },
  "reviews.stop": (a) => { Object.assign(db.row!, { ...(db.row!.status === "done" ? { held: false } : { status: "stopped" }), error: a.error }); return null; }, "reviews.refuse": (a) => { Object.assign(db.row!, { status: "stopped", error: a.error }); return null; }, "reviews.without": () => { db.row!.seats = db.row!.takes.map((t: Any) => t.critic); return null; },
};
vi.mock("./cloud", () => { class CloudError extends Error { constructor(public code: string, message: string) { super(message); } } return { CloudError, env: (n: string) => (n === "RENDER_SECRET" ? "render" : "http://runner.invalid"), site: () => "https://climbos.test", cloud: async (fn: string, args: Any) => { db.calls.push([fn, args]); if (!fake[fn]) throw new CloudError("server", `${fn} isn't asked`); return structuredClone(await fake[fn](args)); } }; });
const TEXT = "Warm jackets for walkers. From $89.", point = (critic: string) => ({ kind: "change", title: `By ${critic}`, why: "w", do: "d", quote: "Warm jackets for walkers", screen: "", effort: "day", where: "", against: { rival: "", quote: "" } });
/** The gateway's place: says who asked for what, and answers as each critic or the chair would. */
vi.mock("./people", async (original) => ({ ...(await original<object>()), gateway: (_: string, __: string, act: Any) => ({ send: async (r: Any) => {
  const words = JSON.stringify(r.messages), n = db.sent.push({ act, job: r.job, model: r.model, words }), bad = db.fail?.(n);
  if (bad) throw bad;
  const answer = words.includes("THE EARLIER POINTS") ? { points: [{ number: 1, now: "still", quote: "From $89", same: "" }] } : words.includes("WHAT THE OTHER SAID") ? { moved: words.includes("Your field: Copy"), says: db.says } : words.includes("THE QUESTION") ? { answer: db.says } : r.job === "report" ? { do_first: "Name the reader", why: "w", rests_on: ["copy 1"], next: [], disagreements: db.disagree, agree: [], watch: "" } : { verdict: "v", first: "f", points: [point("x")] };
  return { content: [{ type: "text", text: JSON.stringify(answer) }], stopReason: "end_turn", usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 }, model: r.model };
} }) }));
const { custom } = await import("./actions");
const ask = { token: "t", request: new Request("https://climbos.test") } as never, UUID = "aaaaaaaa-0000-4000-8000-000000000001", team = "team1" as never;
const begin = (x: Any = {}) => custom["critics.start"](ask, { team, uuid: UUID, ask: { kind: "text", form: "ad", text: TEXT }, seats: ["copy", "offer"], ...x } as never), run = async () => { for (const w of later.splice(0)) await w(); };
const said = (p: Promise<unknown>) => p.then(() => "ok", (e: Error) => e.message);
beforeEach(() => {
  Object.assign(db, { own: [], disagree: [], says: "I stand by it.", row: null, calls: [], sent: [], fail: null, role: "member", looks: 0, page: null, brief: {} }); later.length = 0;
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
  const at = async (seats: number, letters = 1000, page = false) => (await custom["critics.cost"](ask, { team, seats, letters, page } as never) as { likely: number }).likely;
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

describe("rivals, more pages and pictures", () => {
  type Sent = { url?: string; also?: { url: string; rival?: boolean }[] };
  const PAGE = { url: "https://shop.example/", title: "Jackets", text: TEXT, shots: [{ id: "S1", device: "desktop", at: "top", jpeg: Buffer.from("pic").toString("base64") }] }, looks: Sent[] = [];
  let answer: (a: Sent) => Any, png: Buffer, up: Any[];
  beforeEach(async () => {
    looks.length = 0; up = []; png = await (await import("sharp")).default({ create: { width: 3000, height: 1000, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } }).png().toBuffer();
    answer = (a) => ({ ...(a.url ? PAGE : {}), ...(a.also ? { also: a.also.map((x) => (x.url.includes("gone") ? { asked: x.url, error: "The server answered with error 404." } : { asked: x.url, url: x.url, title: "T", text: x.rival ? "Coats for every walk. From $149." : "Prices from $89.", jpeg: Buffer.from("pic").toString("base64") })) } : {}) });
    vi.stubGlobal("fetch", async (url: string, o: Any = {}) => {
      if (url === "http://runner.invalid/look") { const a = JSON.parse(o.body) as Sent; looks.push(a); const r = answer(a); return Response.json(r, { status: r.error ? 400 : 200 }); }
      if (url === "https://store.invalid/up") { up.push(o); return Response.json({ storageId: `file${up.length}` }); }
      if (url.startsWith("https://store.invalid/U")) return new Response(new Uint8Array(png));
      if (url.startsWith("https://store.invalid/")) return new Response("pic");
      throw new Error(`Nothing may be asked of ${url}`);
    });
  });
  const stored = () => JSON.parse(db.row!.ask) as Any, material = () => JSON.parse(db.row!.material) as Any, page = (x: Any = {}) => ({ ask: { kind: "page", url: "shop.example", ...x } });
  test("they are read with the page, at once and in one request, and everybody gets them", async () => {
    await begin(page({ pages: ["shop.example/prices", " "], rivals: ["ridge.example", "https://gone.example/"] })); expect(stored()).toMatchObject({ pages: ["https://shop.example/prices"], rivals: ["https://ridge.example", "https://gone.example/"] }); await run();
    expect(looks).toEqual([{ url: "https://shop.example", also: [{ url: "https://shop.example/prices" }, { url: "https://ridge.example", rival: true }, { url: "https://gone.example/", rival: true }], team: "team1" }]);
    expect(db.row).toMatchObject({ status: "done", shots: ["S1", "S2", "R1"] }); expect(material()).toMatchObject({ pages: [{ id: "P2" }], rivals: [{ id: "R1" }], missed: [{ url: "https://gone.example/", rival: true }] }); for (const s of db.sent.slice(0, 2)) expect(s.words).toContain("Coats for every walk");
  });
  test("a second try reads nothing again, and has every screen", async () => {
    db.fail = () => new Error("bug"); await begin(page({ rivals: ["ridge.example"] })); await run(); expect(db.row!.status).toBe("stopped"); db.fail = null; await custom["critics.again"](ask, { team, uuid: UUID } as never); await run();
    expect(looks).toHaveLength(1); expect(db.row!.status).toBe("done"); expect(db.sent.at(-2)!.words.match(/"type":"image"/g)).toHaveLength(2);
  });
  test("a page alone is asked for as before", async () => { await begin(page()); await run(); expect(looks).toEqual([{ url: "https://shop.example", team: "team1" }]); expect(material()).toEqual({ title: "Jackets", url: "https://shop.example/", text: TEXT, shots: [{ id: "S1", device: "desktop", at: "top" }] }); });
  test("a runner that knows nothing of them yet costs only them", async () => {
    answer = (a) => (a.url ? PAGE : { error: { code: "invalid", message: "That isn’t a web address." } }); await begin(page({ rivals: ["ridge.example"] })); await run(); expect(db.row!.status).toBe("done"); expect(material().missed).toEqual([{ url: "https://ridge.example", why: "climbOS couldn’t read it this time.", rival: true }]);
    await begin({ uuid: `${UUID.slice(0, -1)}2`, ask: { kind: "text", form: "ad", text: TEXT, leadsTo: "shop.example/a" } }); await run(); expect(db.row!.status).toBe("done"); expect(material()).toMatchObject({ text: TEXT, missed: [{ url: "https://shop.example/a" }] });
  });
  test("when the reader itself is busy nobody is asked and nothing is paid", async () => { answer = () => ({ error: { code: "busy", message: "climbOS is reading other pages. Try again in a minute." } }); await begin({ ask: { kind: "text", form: "ad", text: TEXT, rivals: ["ridge.example"] } }); await run(); expect(db.row).toMatchObject({ status: "stopped", error: "climbOS is reading other pages. Try again in a minute." }); expect(db.sent).toHaveLength(0); });
  test("a text is read with the page it leads to, and a question with rivals", async () => {
    await begin({ ask: { kind: "text", form: "ad", text: TEXT, leadsTo: "shop.example/a" } }); await run(); expect(looks).toEqual([{ also: [{ url: "https://shop.example/a" }], team: "team1" }]); expect(material()).toMatchObject({ text: TEXT, pages: [{ id: "P1" }], shots: [{ id: "S1", of: "P1" }] });
    await begin({ uuid: `${UUID.slice(0, -1)}2`, ask: { kind: "question", question: "Should warm jackets for walkers cost $19?", rivals: ["ridge.example"] } }); await run(); expect(looks[1]).toEqual({ also: [{ url: "https://ridge.example", rival: true }], team: "team1" }); expect(material().rivals).toHaveLength(1);
  });
  test("pictures are drawn again as smaller ones, on white, and the runner isn't woken for them", async () => {
    await begin({ ask: { kind: "picture", form: "ad", text: "" , count: 9 }, pictures: ["a1", "a2"] }); expect(db.calls.find(([f]) => f === "reviews.create")![1]).toMatchObject({ kind: "picture", title: "Ad in pictures", pictures: ["a1", "a2"] }); expect(stored()).toEqual({ kind: "picture", form: "ad", count: 2 });
    await run(); expect(looks).toEqual([]); expect(db.row!.shots).toEqual(["S1", "S2"]); const sharp = (await import("sharp")).default, first = sharp(Buffer.from(up[0].body)), { format, width } = await first.metadata(), { dominant } = await first.stats(); expect([format, width]).toEqual(["jpeg", 1568]); expect(dominant.r).toBeGreaterThan(240);
    expect(db.sent[0]!.act.label).toBe("Reviewed an ad with 2 critics"); expect(db.sent[0]!.words).toContain("Picture S1");
  });
  test("a file that is no picture says which one", async () => { png = Buffer.from("no"); await begin({ ask: { kind: "picture", form: "post" }, pictures: ["a1"] }); await run(); expect(db.row!.error).toBe("Picture 1 can’t be opened. Save it as a PNG, JPEG or WebP and start again."); });
  test("what is asked for is checked before anything is kept", async () => {
    const no = async (x: Any) => { const r = await said(begin(x)); expect([x, db.row]).toEqual([x, null]); return r; }, many = (n: number) => Array.from({ length: n }, (_, k) => `r${k}.example`);
    expect(await no(page({ pages: Array.from({ length: 5 }, (_, k) => `shop.example/${k}`) }))).toBe("Add up to 4 more pages."); expect(await no(page({ rivals: many(4) }))).toBe("Add up to 3 rivals."); expect(await no(page({ pages: ["other.example/a"] }))).toBe("other.example/a isn’t on shop.example. Add pages of the same website.");
    expect(await no(page({ rivals: ["www.shop.example/b"] }))).toBe("shop.example is the website under review. Add a rival’s address."); expect(await no(page({ rivals: ["nothing"] }))).toBe("“nothing” isn’t a web address."); expect(await no(page({ rivals: ["10.0.0.1"] }))).toMatch(/your own computer or network/);
    expect(await no({ ask: { kind: "picture", form: "ad" } })).toBe("Add a picture to review."); expect(await no({ ask: { kind: "picture", form: "ad" }, pictures: ["1", "2", "3", "4", "5"] })).toBe("Add up to 4 pictures."); expect(await no({ ask: { kind: "text", form: "ad", text: TEXT }, pictures: ["1"] })).toBe("Pictures are a review of their own.");
  });
  test("the same address twice counts once, and the page itself isn't added to itself", async () => { await begin(page({ pages: ["shop.example/", "shop.example/a", "https://shop.example/a#top"], rivals: ["ridge.example", "www.ridge.example/"] })); expect(stored()).toMatchObject({ pages: ["https://shop.example/a"], rivals: ["https://ridge.example"] }); });
  test("the price rises with each of them", async () => {
    const at = async (x: Any = {}) => (await custom["critics.cost"](ask, { team, seats: 4, letters: 0, page: true, ...x } as never) as { likely: number }).likely, bare = await at(); expect(await at({ pages: 0, rivals: 0, pictures: 0 })).toBe(bare);
    for (const k of ["pages", "rivals", "pictures"]) expect(await at({ [k]: 2 })).toBeGreaterThan(bare); expect(await said(at({ rivals: 9 }) as never)).not.toBe("ok");
  });
});

describe("one that follows another", () => {
  const before = { uuid: "aaaaaaaa-0000-4000-8000-000000000009", title: "First ad", date: 1, kind: "text", points: [{ ref: "copy 1", title: "Price first", do: "Move it", quote: "from $99", on: "" }], closed: [{ title: "No jokes", do: "Take it out", quote: "Ha ha", on: "" }] };
  beforeEach(() => { db.before = before; });
  test("is done with its advice, and after it says what became of the earlier points", async () => {
    await begin({ follows: before.uuid }); await run(); const at = (f: string) => db.calls.findIndex(([x]) => x === f); expect(at("reviews.keepAdvice")).toBeGreaterThan(-1); expect(at("reviews.keepAdvice")).toBeLessThan(at("reviews.keepMore")); expect(db.calls.find(([f]) => f === "reviews.keepAdvice")![1].left).toEqual(["compared"]);
    expect(JSON.parse(db.row!.compared)).toMatchObject({ points: [{ ref: "copy 1", now: "still", words: "From $89" }], fresh: ["copy 1", "offer 1"] }); expect(db.sent).toHaveLength(4); expect(db.sent.at(-1)).toMatchObject({ job: "report", model: "claude-opus-5-6" }); for (const s of db.sent) expect(s.words).toContain("No jokes");
  });
  test("when that fails or takes too long, the advice stays, and another try asks for that alone", async () => {
    db.fail = (n) => (n === 4 ? new Error("bug") : null); await begin({ follows: before.uuid }); await run(); expect(db.row).toMatchObject({ status: "done", first: "Name the reader", compared: null, error: "climbOS had a problem. Try again in a minute." });
    db.fail = null; db.sent = []; await custom["critics.again"](ask, { team, uuid: UUID } as never); await run(); expect(db.sent).toHaveLength(1); expect(db.sent[0]!.words).toContain("THE EARLIER POINTS"); expect(db.row!.compared).toBeTruthy(); db.sent = []; await custom["critics.again"](ask, { team, uuid: UUID } as never); await run(); expect(db.sent).toHaveLength(0);
  });
  test("without anything to look up nobody is asked, and it is still said", async () => { db.before = { ...before, kind: "page", points: [{ ...before.points[0], on: "https://other.example/" }] }; await begin({ follows: before.uuid }); await run(); expect(db.sent).toHaveLength(3); expect(JSON.parse(db.row!.compared).points[0].now).toBe("unclear"); });
  test("one that stands alone asks nothing more", async () => { await begin(); await run(); expect(db.sent).toHaveLength(3); expect(db.calls.find(([f]) => f === "reviews.keepAdvice")![1]).not.toHaveProperty("left"); });
});

describe("one reply each", () => {
  const d = (topic: string) => ({ topic, first: { critic: "copy", says: "Late" }, second: { critic: "offer", says: "Early" }, settles: "Ask" });
  test("comes after the advice, with the model of the critics, two for each of two disagreements", async () => {
    db.disagree = [d("Price"), d("Tone"), d("Length")]; await begin(); await run(); expect(db.sent.map((s) => s.job)).toEqual(["check", "check", "report", "check", "check", "check", "check"]); expect(db.calls.find(([f]) => f === "reviews.keepAdvice")![1].left).toEqual(["reply:0:copy", "reply:0:offer", "reply:1:copy", "reply:1:offer"]);
    expect(db.row!.replies.map((x: string) => JSON.parse(x)).sort((a: Any, b: Any) => a.about - b.about || a.critic.localeCompare(b.critic))[0]).toEqual({ about: 0, critic: "copy", moved: true, says: "I stand by it." }); expect(db.row!.left).toEqual([]);
  });
  test("one that fails leaves the others, and another try asks for it alone", async () => {
    db.disagree = [d("Price")]; db.fail = (n) => (n === 4 ? new Error("bug") : null); await begin(); await run(); expect(db.row).toMatchObject({ status: "done", first: "Name the reader" }); expect(db.row!.replies).toHaveLength(1); expect(db.row!.left).toHaveLength(1);
    db.fail = null; db.sent = []; await custom["critics.again"](ask, { team, uuid: UUID } as never); await run(); expect(db.sent).toHaveLength(1); expect(db.row!.replies).toHaveLength(2); expect(db.row!.left).toEqual([]);
  });
  test("the price says what it takes at the most", async () => { const c = (await custom["critics.cost"](ask, { team, seats: 4, letters: 0, page: true } as never)) as unknown as { likely: number; most: number }; expect(c.most).toBeGreaterThan(c.likely); expect(c.most).toBeLessThan(c.likely * 1.7); });
});

describe("asking a critic", () => {
  const Q = "bbbbbbbb-0000-4000-8000-000000000001", put = (x: Any = {}) => custom["critics.ask"](ask, { team, uuid: UUID, id: Q, critic: "copy", question: "What instead?", ...x } as never);
  beforeEach(async () => { await begin(); await run(); db.sent = []; db.calls = []; });
  test("is answered from the same material, kept, and a line of its own in Spending", async () => {
    db.says = "Say who it is for."; expect(await put({ point: 1 })).toEqual({ answer: "Say who it is for." }); expect(db.sent).toHaveLength(1); expect(db.sent[0]).toMatchObject({ job: "check", model: "claude-sonnet-5-6", act: { id: `asked:${UUID}`, label: "Asked critics about an ad", kind: "critics" } }); expect(db.sent[0]!.words).toContain("From $89"); expect(db.sent[0]!.words).toContain("about your point 1"); expect(db.row!.questions).toMatchObject([{ answer: "Say who it is for.", point: 1 }]);
  });
  test("the same press again asks Claude nothing", async () => { await put(); await put(); expect(db.sent).toHaveLength(1); db.row!.questions[0].answer = null; expect(await put()).toEqual({ answer: null }); expect(db.sent).toHaveLength(1); });
  test("what was asked of this critic goes along, and not what another was asked", async () => { db.row!.questions = [{ id: "x", critic: "offer", question: "To Owen", answer: "a" }, { id: "y", critic: "copy", question: "First to copy", answer: "b" }]; await put(); expect(db.sent[0]!.words).toContain("First to copy"); expect(db.sent[0]!.words).not.toContain("To Owen"); });
  test("one that fails is taken back and says why", async () => { const { CloudError } = await import("./cloud"); db.fail = () => new CloudError("credit", "This team has no credits left."); expect(await said(put())).toBe("This team has no credits left."); expect(db.row!.questions).toEqual([]); db.fail = () => new Error("bug"); expect(await said(put())).toBe("climbOS had a problem. Try again in a minute."); expect(db.row!.questions).toEqual([]); db.fail = null; db.says = "It will double sales."; expect(await said(put())).toMatch(/^There is no answer to this/); });
  test("a page's screens go along, and the price is a few credits", async () => { await begin({ uuid: UUID.replace(/1$/, "3"), ask: { kind: "page", url: "shop.example" } }); await run(); db.sent = []; await put(); expect(db.sent[0]!.words).toContain("image"); const c = (await custom["critics.askCost"](ask, { team, letters: 6000, shots: 5 } as never)) as unknown as number; expect(c).toBeGreaterThan(0.01); expect(c).toBeLessThan(0.12); });
});

describe("critics of the team's own", () => {
  const priya = { id: "ownabcdef", name: "Priya Shah", title: "Support", lens: "What people write about", asks: ["One?", "Two?"], holds: "Clear beats clever.", color: 1 };
  test("one that is chosen goes along with the review as it is now, and answers like the others", async () => {
    db.own = [priya, { ...priya, id: "ownzzzzzz", name: "Not asked" }]; await begin({ seats: ["ownabcdef", "copy"] }); expect(JSON.parse(db.row!.ask).own).toEqual([priya]); await run(); expect(db.row).toMatchObject({ status: "done" }); expect(db.sent[0]!.words).toContain("Clear beats clever."); expect(JSON.stringify(db.sent.map((s) => s.words))).not.toContain("Priya");
  });
  test("one that was deleted meanwhile is said, and nobody is looked up for the eight", async () => { expect(await said(begin({ seats: ["ownabcdef", "copy", "offer"] }))).toMatch(/^One of your own critics was deleted/); db.calls = []; await begin(); expect(db.calls.some(([f]) => f === "ownCritics.list")).toBe(false); });
});
