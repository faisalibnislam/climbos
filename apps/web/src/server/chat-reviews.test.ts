// A review by the marketing critics with all that belongs to it, a question to a critic, and Search check, done by a chat app on the person's own plan: from the press to the result, with wrong answers in between. The backend, the runner and the chat app are stood in for, and nothing asks Claude.
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

vi.mock("server-only", () => ({}));
type Any = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const later: (() => unknown)[] = [], UUID = "aaaaaaaa-0000-4000-8000-000000000001", ASK = "aaaaaaaa-0000-4000-8000-000000000002", team = "team1" as never, APP = "Claude Desktop";
vi.mock("next/server", async (original) => ({ ...(await original<object>()), after: (work: () => unknown) => { later.push(work); } }));
const db = { row: null as Any | null, work: null as Any | null, jobs: new Map<string, Any>(), calls: [] as [string, Any][], role: "member", before: null as Any | null, own: [] as Any[], looks: 0, images: 0, lose: null as string | null, site: null as Any | null, saves: 0 };
const use = Object.fromEntries(["people", "prepare", "situations", "visitors", "report", "check", "questions", "translate"].map((k) => [k, "claude-opus-5-6"]));
const gone = () => { throw new CloudError("gone", "This review is being run by someone else now."); }, soon = () => new Promise((go) => setTimeout(go, 5));
const waits = (j: Any) => (j.holds.what === "work" ? db.work : j.holds.what === "review" ? db.row : db.row!.questions.find((q: Any) => q.answer === null && j.holds.id === `${UUID}:${q.id}`));
const over = (hold: string) => { const j = db.jobs.get(hold); if (j) Object.assign(j, { status: "done", question: null, answers: "{}" }); }, mine = (a: Any) => { if (db.row!.hold !== a.hold) gone(); };
const letGo = (j: Any, error: string | null) => { const w = waits(j); if (j.holds.what === "asked") { db.row!.questions = db.row!.questions.filter((q: Any) => q !== w); return; } Object.assign(w!, { hold: null, job: null, error, ...(w!.status === "done" ? {} : { status: "stopped" }) }); };
const claim = (w: Any, a: Any) => { if (w.status === "done" ? !w.left?.length || w.hold : w.status === "working") return false; if (w.chat && !a.chat && !a.credit) throw new CloudError("invalid", `${w.chat} was doing this. Choose who does it now.`); Object.assign(w, { ...(w.status === "done" ? {} : { status: "working" }), hold: a.hold, chat: a.chat ?? null, error: null }); return true; };
const job = (w: Any) => (w.job && w.hold === w.job ? { uuid: w.job, mine: true, by: "Ann", mayStop: true } : null);
/** Whose AI had a part, as the backend counts it. */
const made = (a: Any) => { const r = db.row!, who = r.job === a.hold ? a.chat : "climbOS", all = r.made ?? (r.job === a.hold && r.takes.length ? ["climbOS"] : []); if ((r.job === a.hold || r.made) && !all.includes(who)) r.made = [...all, who]; };
const fake: Record<string, (a: Any) => unknown> = {
  "ownCritics.list": () => db.own, "teams.get": () => ({ role: db.role, use, doors: { critics: true } }), "projects.named": (a) => ({ host: a.project, name: a.project }), "briefs.get": () => ({ brief: {}, website: true, drafting: false }), "shares.brand": () => null,
  "reviews.create": (a) => { db.row = { ...a, status: "new", takes: [], material: null, advice: null, shots: [], error: null, createdAt: 1, before: a.follows ? JSON.stringify(db.before) : null, left: [], compared: null, replies: [], questions: [], chat: a.chat ?? null, job: null, hold: null, made: null }; return null; },
  "reviews.claim": (a) => claim(db.row!, a), "reviews.get": () => ({ ...db.row, hold: undefined, job: job(db.row!), questions: db.row!.questions.map((q: Any) => ({ ...q, hold: undefined, job: job(q) })) }), "reviews.uploadUrl": () => "https://store.invalid/up", "reviews.image": (a) => `https://store.invalid/${a.name}`,
  "reviews.keepPage": (a) => { mine(a); db.row!.material = a.material; db.row!.shots = a.shots.map((s: Any) => s.name); return null; },
  // Slow, as a backend is: whatever is said to the chat app has to wait for it.
  "reviews.keepTake": async (a) => { await soon(); mine(a); if (!db.row!.takes.some((t: Any) => t.critic === a.critic)) { made(a); db.row!.takes.push({ critic: a.critic, body: a.body }); } return null; },
  "reviews.keepAdvice": async (a) => { await soon(); mine(a); if (db.row!.status === "done") throw new CloudError("invalid", "That advice can’t be kept."); made(a); Object.assign(db.row!, { advice: a.body, first: a.first, status: "done", left: a.left ?? [] }); if (!a.left?.length) { db.row!.hold = null; over(a.hold); } return null; },
  "reviews.keepMore": async (a) => { await soon(); mine(a); if (!db.row!.left.includes(a.key)) throw new CloudError("invalid", "That can’t be kept with this review."); made(a); if (a.key.startsWith("reply:")) db.row!.replies.push(a.body); else db.row![a.key] = a.body; db.row!.left = db.row!.left.filter((k: string) => k !== a.key); if (!db.row!.left.length) { db.row!.hold = null; over(a.hold); } return null; },
  "reviews.stop": (a) => { mine(a); Object.assign(db.row!, { ...(db.row!.status === "done" ? {} : { status: "stopped" }), error: a.error, hold: null }); return null; }, "reviews.refuse": (a) => { Object.assign(db.row!, { status: "stopped", error: a.error }); return null; }, "reviews.without": () => { db.row!.seats = db.row!.takes.map((t: Any) => t.critic); return null; },
  "reviews.ask": (a) => { db.row!.questions.push({ id: a.id, critic: a.critic, point: a.point ?? null, question: a.question, answer: null, by: "Ann", at: 1, chat: a.chat ?? null, hold: a.hold, job: null }); return { state: "ask", answer: null }; },
  "reviews.answer": (a) => { const q = db.row!.questions.find((x: Any) => x.id === a.id && x.answer === null); if (!q || q.hold !== a.hold) return null; if (a.answer === null) db.row!.questions = db.row!.questions.filter((x: Any) => x !== q); else { Object.assign(q, { answer: a.answer, hold: null, chat: a.chat }); over(a.hold); } return null; },
  "desk.create": (a) => { db.work = { ...a, host: a.host, status: "new", body: null, choices: null, material: null, error: null, createdAt: Date.UTC(2026, 11, 29), chat: a.chat ?? null, job: null, hold: null }; return null; }, "desk.claim": (a) => claim(db.work!, a), "desk.get": () => ({ ...db.work, job: job(db.work!) }), "desk.keepMaterial": (a) => { db.work!.material = a.material; return null; }, "desk.finish": (a) => { if (db.work!.hold !== a.hold) gone(); Object.assign(db.work!, { body: a.body, first: a.first, chat: a.chat, status: "done", hold: null }); over(a.hold); return null; }, "desk.stop": (a) => { Object.assign(db.work!, { status: "stopped", error: a.error }); return null; },
  "localMcp.create": (a) => { const uuid = crypto.randomUUID(), w = waits(a); if (!w || w.hold !== a.holds.hold) gone(); Object.assign(w!, { hold: uuid, job: uuid }); db.jobs.set(uuid, { ...a, uuid, status: "waiting", answers: "{}", question: null, result: null, error: null, step: 0 }); return uuid; },
  "localMcp.save": (a) => { db.saves++; const j = db.jobs.get(a.uuid)!; if (j.status === "done" && a.result) return { ...j }; if (["done", "failed", "cancelled"].includes(j.status)) throw new CloudError("invalid", "This job is finished already."); Object.assign(j, { answers: a.answers, step: a.step, steps: Math.max(j.steps, a.step + 1), question: a.result || a.error ? null : a.question, error: a.error ?? null, status: a.result ? "done" : a.error ? "failed" : j.status }); if (a.error) letGo(j, a.error); return { ...j }; },
  "localMcp.hold": (a) => { const j = db.jobs.get(a.uuid)!; if (j.step !== a.step) throw new CloudError("taken", "That question was answered already. Call next_job."); return { question: j.question, answers: j.answers, input: j.input }; }, "localMcp.get": (a) => ({ ...db.jobs.get(a.uuid) }),
  "localMcp.next": (a) => { const j = [...db.jobs.values()].find((x) => x.question); if (!j) return { none: true }; Object.assign(j, { status: "working", app: a.app }); const { input: _, answers: __, ...rest } = j; return { job: rest }; },
};
vi.mock("./cloud", () => { class CloudError extends Error { constructor(public code: string, message: string) { super(message); } } return { CloudError, env: (n: string) => (n === "RENDER_SECRET" ? "render" : "http://runner.invalid"), site: () => "https://climbos.test", cloud: async (fn: string, a: Any) => { db.calls.push([fn, a]); if (!fake[fn]) throw new CloudError("server", `${fn} isn't asked`); const got = structuredClone(await fake[fn](a)); if (db.lose === fn) { db.lose = null; throw new CloudError("gone", "The answer got lost."); } return got; } }; });
const { CloudError } = await import("./cloud"), { custom } = await import("./actions"), { chatTool, queue } = await import("./chat-jobs"), { exportReview } = await import("./critics"), { exportWork } = await import("./works");
const who = { token: "t", team }, ask = { token: "t", request: new Request("https://climbos.test") } as never, run = async () => { for (const w of later.splice(0)) await w(); }, said = (p: Promise<unknown>) => p.then(() => "ok", (e: Error) => e.message);
const TEXT = "Warm jackets for walkers. From $89.", RIVAL = "Cheap jackets from $19.", ALSO = [{ asked: "https://rival.example", url: "https://rival.example/", title: "Rival", text: RIVAL, jpeg: Buffer.from("rival").toString("base64") }];
const begin = (x: Any = {}) => custom["critics.start"](ask, { team, uuid: UUID, chat: APP, ask: { kind: "page", url: "shop.example", rivals: ["rival.example"] }, seats: ["copy", "offer"], ...x } as never), text = { ask: { kind: "text", form: "ad", text: TEXT } };
const tool = (name: string, args: Any = {}, app = APP) => chatTool(who, app, name, args), numbers = (t: string) => ({ job: /JOB ([0-9a-f-]{36})/.exec(t)![1]!, question: Number(/Question (\d+)/.exec(t)![1]) }), answer = (t: string, given: unknown, app = APP) => tool("submit_job", { ...numbers(t), answer: given }, app);
const point = (title = "Say it sooner") => ({ kind: "change", title, why: "w", do: "d", quote: "Warm jackets for walkers", screen: "", effort: "day", where: "", against: { rival: "", quote: "" } }), take = (title?: string) => ({ verdict: "v", first: "f", points: [point(title)] });
const chair = (x: Any = {}) => ({ do_first: "Name the reader", why: "w", rests_on: ["copy 1"], next: [], disagreements: [], agree: [], watch: "", ...x }), SPLIT = [{ topic: "The price", first: { critic: "copy", says: "Show it late" }, second: { critic: "offer", says: "Show it first" }, settles: "Ask ten walkers" }];
/** Reads all parts of a question. */
async function whole(t: Any) { let all = t.text as string; const pictures = [...(t.images ?? [])], parts = Number(/comes in (\d+) parts/.exec(all)?.[1] ?? 1); for (let part = 2; part <= parts; part++) { const r = await tool("submit_job", { ...numbers(t.text), answer: { part } }); all += r.text; pictures.push(...(r.images ?? [])); } return { all, pictures }; }
/** What a sensible chat app says to whatever it is asked. */
const sensible = (t: string, more: Any = {}) => (t.includes("THE EARLIER POINTS") ? { points: [{ number: 1, now: "still", quote: "From $89", same: "" }] } : t.includes("WHAT THE OTHER SAID") ? { moved: /Your field: Copy/i.test(t), says: "I hold it." } : t.includes("THE QUESTION") ? { answer: "Name the walker first." } : t.includes("You chair a panel") ? chair(more) : take());
async function through(r: { text: string }, more: Any = {}, app = APP) { const texts: string[] = []; while (/^JOB .* Question/.test(r.text) && texts.length < 40) { texts.push(r.text); r = await answer(r.text, sensible(r.text, more), app); } return { texts, last: r }; }
let asked: string[] = [];
beforeEach(() => {
  Object.assign(db, { row: null, work: null, calls: [], role: "member", before: null, own: [], looks: 0, images: 0, lose: null, site: null, saves: 0 }); db.jobs.clear(); later.length = 0; asked = [];
  vi.stubGlobal("fetch", async (url: string, o: Any = {}) => {
    if (url === "http://runner.invalid/look") { db.looks++; const { also } = JSON.parse(o.body) as Any; return Response.json({ url: "https://shop.example/", title: "Jackets", text: TEXT, shots: [{ id: "S1", device: "desktop", at: "top", jpeg: Buffer.from("pic").toString("base64") }], ...(also ? { also: ALSO } : {}) }); }
    if (url === "http://runner.invalid/site") { db.looks++; return Response.json(db.site); }
    if (url === "https://store.invalid/up") return Response.json({ storageId: "file1" });
    if (url.startsWith("https://store.invalid/")) { db.images++; return new Response(url.endsWith("R1") ? "rival" : "pic"); }
    asked.push(url); throw new Error(`Nothing may be asked of ${url}`);
  });
});
afterEach(() => { vi.unstubAllGlobals(); expect(asked).toEqual([]); expect(db.calls.filter(([f]) => /^credits\.|^usage/.test(f))).toEqual([]); });

describe("a review", () => {
  test("of a page with a rival: every critic, the chair and the two who disagree, wrong answers included", async () => {
    expect(await begin()).toEqual({ uuid: UUID }); expect(db.jobs.size).toBe(0); await run(); expect(db.looks).toBe(1); expect([...db.jobs.values()]).toMatchObject([{ kind: "review", label: "Reviewed shop.example with 2 critics", holds: { what: "review", id: UUID }, steps: 3 }]); expect(JSON.stringify([...db.jobs.values()])).not.toContain("walkers");
    let r = await tool("next_job"); const { all, pictures } = await whole(r); expect(all).toContain(TEXT); expect(all).toContain(RIVAL); expect(all).toContain("[Picture 2]"); expect(pictures.map((p) => Buffer.from(p, "base64").toString()).sort()).toEqual(["pic", "rival"]);
    r = await answer(r.text, { ...take(), points: [{ ...point(), quote: "Cheap jackets" }] }); expect(r.text).toContain("Question 2"); expect(r.text).toContain("can't be used"); expect(db.row!.takes).toEqual([]); // a rival's words prove nothing
    r = await answer(r.text, take()); expect(db.row!.takes.map((t: Any) => t.critic)).toEqual(["copy"]); // kept before the next question is asked
    // The second critic gets their own part and not the page once more, but all of it on asking.
    expect(r.text).toContain("same material"); expect(r.text).not.toContain(RIVAL); expect(r.images).toEqual([]); expect((await whole(await tool("next_job"))).all).toContain(RIVAL);
    r = await answer(r.text, take()); expect(r.text).toContain("You chair a panel"); expect(db.row!.takes).toHaveLength(2); r = await answer(r.text, chair({ rests_on: ["nobody 9"] })); expect(r.text).toContain("which points it rests on"); r = await answer(r.text, chair({ disagreements: SPLIT }));
    expect(db.row).toMatchObject({ status: "done", first: "Name the reader", left: ["reply:0:copy", "reply:0:offer"] }); expect(r.text).toContain("WHAT THE OTHER SAID"); r = await answer(r.text, { moved: false, says: "Everybody will buy it for $4,000." }); const { texts, last } = await through(r); expect(texts).toHaveLength(2); expect(texts[1]).toContain("can't be used"); // the other is asked first, then this one once more
    expect(last.text).toContain("IS DONE"); expect(db.row).toMatchObject({ status: "done", left: [], made: [APP] }); expect(db.row!.replies.map((x: string) => JSON.parse(x).critic).sort()).toEqual(["copy", "offer"]); expect(db.looks).toBe(1); expect((await tool("next_job")).text).toContain("Nothing is waiting");
    expect((await exportReview(who, UUID, { pdf: false })).html).toContain("Claude played each critic in turn"); db.row!.made = ["climbOS", "ChatGPT"]; expect((await exportReview(who, UUID, { pdf: false })).html).toContain("Claude and ChatGPT played each critic in turn");
  });
  test("that follows another says what became of its points", async () => {
    db.before = { uuid: "old", title: "Ad", date: 1, kind: "text", points: [{ ref: "copy 1", title: "Price late", do: "Move it up", quote: "From $89" }], closed: [] }; await begin({ ...text, follows: "old" }); await run(); expect([...db.jobs.values()][0]!.steps).toBe(4);
    const { texts, last } = await through(await tool("next_job")); expect(last.text).toContain("IS DONE"); expect(texts).toHaveLength(4); expect(texts.at(-1)).toContain("Price late"); expect(JSON.parse(db.row!.compared)).toMatchObject({ points: [{ ref: "copy 1", now: "still", words: "From $89" }] });
  });
  test("with a critic of the team's own, who is asked as they are described", async () => {
    db.own = [{ id: "ownabcdefgh", name: "Grandma", title: "Customer", lens: "l", asks: ["Would I wear it?"], holds: "h", color: 1 }]; await begin({ ...text, seats: ["copy", "ownabcdefgh"] }); await run(); const { texts, last } = await through(await tool("next_job")); expect(texts[1]).toContain("Would I wear it?"); expect(last.text).toContain("IS DONE"); expect(db.row!.takes.map((t: Any) => t.critic)).toEqual(["copy", "ownabcdefgh"]);
  });
  test("whose critic gives nothing of use keeps the others, and a new try asks only for that one", async () => {
    await begin(text); await run(); let r = await tool("next_job"); for (let n = 0; n < 3; n++) r = await answer(r.text, { ...take(), points: [{ ...point(), quote: `Made up ${n}` }] }); expect(r.text).toContain("Question 4"); r = await answer(r.text, take());
    expect(r).toMatchObject({ isError: true, text: expect.stringContaining("STOPPED") }); expect(db.row).toMatchObject({ status: "stopped", error: "Claude Desktop gave answers that couldn’t be used. Try again." }); expect(db.row!.takes.map((t: Any) => t.critic)).toEqual(["offer"]);
    const again = (x: Any = {}) => custom["critics.again"](ask, { team, uuid: UUID, ...x } as never); expect(await said(again())).toBe("Claude Desktop was doing this. Choose who does it now."); expect(later).toHaveLength(0);
    await again({ chat: "ChatGPT" }); await run(); expect([...db.jobs.values()].at(-1)).toMatchObject({ app: "ChatGPT", steps: 2 }); const { texts, last } = await through(await tool("next_job", {}, "ChatGPT"), {}, "ChatGPT"); expect(texts).toHaveLength(2); expect(last.text).toContain("IS DONE"); expect(db.row!.made).toEqual([APP, "ChatGPT"]);
  });
  test("goes on without whoever is missing, and one stopped after the advice asks only for the rest", async () => {
    await begin({ ...text, seats: ["copy", "offer", "brand"] }); await run(); let r = await tool("next_job"); r = await answer(r.text, take()); r = await answer(r.text, take()); letGo([...db.jobs.values()][0]!, null); [...db.jobs.values()][0]!.status = "cancelled"; [...db.jobs.values()][0]!.question = null;
    await custom["critics.again"](ask, { team, uuid: UUID, without: true, chat: APP } as never); await run(); r = await tool("next_job"); expect(r.text).toContain("You chair a panel"); r = await answer(r.text, chair({ disagreements: SPLIT })); const j = [...db.jobs.values()].at(-1)!; letGo(j, null); Object.assign(j, { status: "cancelled", question: null }); expect(db.row).toMatchObject({ status: "done", left: ["reply:0:copy", "reply:0:offer"] });
    await custom["critics.again"](ask, { team, uuid: UUID, chat: APP } as never); await run(); const { texts, last } = await through(await tool("next_job")); expect(texts).toHaveLength(2); expect(last.text).toContain("IS DONE"); expect(db.row!.left).toEqual([]);
  });
  test("when the word that an answer was kept gets lost, nothing is asked twice or stuck", async () => {
    await begin(text); await run(); let r = await tool("next_job"); r = await answer(r.text, take()); r = await answer(r.text, take()); db.lose = "reviews.keepAdvice"; expect(await answer(r.text, chair())).toMatchObject({ isError: true }); expect(db.row).toMatchObject({ status: "done", left: [] }); expect((await answer(r.text, chair())).text).toContain("finished already"); expect((await tool("next_job")).text).toContain("Nothing is waiting");
  });
  test("screens that can't be fetched change no question: it is said, and asked again later", async () => {
    await begin(); await run(); const r = await tool("next_job"), was = globalThis.fetch; vi.resetModules(); vi.stubGlobal("fetch", async (url: string) => (String(url).startsWith("https://store.invalid/") ? new Response("no", { status: 500 }) : was(url)));
    const fresh = await import("./chat-jobs"), saves = db.saves, no = await fresh.chatTool(who, APP, "submit_job", { ...numbers(r.text), answer: take() }); expect(no).toMatchObject({ isError: true, text: expect.stringContaining("screens couldn’t be read") }); expect(db.saves).toBe(saves); vi.stubGlobal("fetch", was); expect((await answer(r.text, take())).text).toContain("Question 2");
  });
  test("comes only from its own start, and says so when it isn't allowed", async () => {
    for (const kind of ["review", "asked"]) expect(await said(queue(who, { kind, uuid: UUID, id: ASK }, APP))).toBe("climbOS can’t hand that to a chat app."); fake["reviews.claim"] = () => { throw new CloudError("forbidden", "Local MCP works only in the climbOS Mac app."); };
    try { await begin(text); await run(); expect(db.row).toMatchObject({ status: "stopped", error: "Local MCP works only in the climbOS Mac app." }); expect(db.jobs.size).toBe(0); } finally { fake["reviews.claim"] = (a) => claim(db.row!, a); }
  });
});

describe("a question to a critic", () => {
  const put = (x: Any = {}) => custom["critics.ask"](ask, { team, uuid: UUID, id: ASK, critic: "copy", question: "What would you write?", chat: APP, ...x } as never);
  const ready = async () => { await begin(text); await run(); await through(await tool("next_job")); };
  test("is answered by the chat app, checked, and kept with the review", async () => {
    await ready(); expect(await put({ point: 1 })).toEqual({ answer: null }); expect([...db.jobs.values()].at(-1)).toMatchObject({ kind: "asked", label: "Asked critics about an ad", holds: { what: "asked", id: `${UUID}:${ASK}` } });
    let r = await tool("next_job"); expect(r.text).toContain("What would you write?"); expect(r.text).toContain("about your point 1"); r = await answer(r.text, { answer: "Your sales will rise by 40%." }); expect(r.text).toContain("Question 2"); r = await answer(r.text, { answer: "Jackets for walkers, warm all day." }); expect(r.text).toContain("IS DONE"); expect(db.row!.questions).toMatchObject([{ answer: "Jackets for walkers, warm all day.", chat: APP }]);
  });
  test("another answer that comes in between doesn't change what is asked", async () => {
    await ready(); await put(); const r = await tool("next_job"); db.row!.questions.unshift({ id: "other", critic: "copy", point: null, question: "And the price?", answer: "Say it.", by: "Bo", at: 0 }); expect((await answer(r.text, { answer: "Name the walker." })).text).toContain("IS DONE");
  });
  test("that can only be answered with a promise ends, says why, and doesn't count", async () => {
    await ready(); await put(); let r = await tool("next_job"); for (let n = 0; n < 3; n++) r = await answer(r.text, { answer: `Sales will rise by ${n + 3}0%.` }); expect(r).toMatchObject({ isError: true, text: expect.stringContaining("There is no answer to this without a promise") }); expect(db.row!.questions).toEqual([]);
  });
});

describe("Search check", () => {
  const facts = { title: "Jackets", lang: "en", description: "Warm", robots: [], canonicals: [], h1: ["Jackets"], letters: 900, images: 0, noAlt: 0, noAltExamples: [], data: { types: [], broken: [] } };
  test("asks a chat app what buyers ask, after the server has read the site once", async () => {
    db.site = { start: "https://shop.example/", closed: null, robots: { status: 404, text: null }, sitemap: null, plain: null, links: { tested: 1, unclear: 0, dead: [] }, pages: [{ url: "https://shop.example/", status: 200, hops: [], tags: [], link: "", whole: true, sent: facts, drawn: facts, title: "Jackets", text: "Warm jackets for walkers, made by hand in Kendal. From $89. We mend each of them for free for as long as you own it.", cookies: false }] };
    await custom["desk.start"](ask, { team, uuid: UUID, tool: "search", chat: APP, ask: { url: "shop.example" } } as never); await run(); expect(db.work).toMatchObject({ status: "working", chat: APP }); let r = await tool("next_job"); expect(r.text).toContain("Warm jackets for walkers");
    const q = (question: string, quote: string) => ({ question, page: 1, quote, where: 0, add: "", basis: "", needs: "" }); vi.useFakeTimers({ now: Date.UTC(2030, 0, 1), toFake: ["Date"] });
    try { r = await answer(r.text, { questions: [] }); expect(r.text).toContain("Question 2"); r = await answer(r.text, { questions: [q("What does it cost?", "From $89"), q("Is it warm in snow?", "Made up")] }); } finally { vi.useRealTimers(); }
    expect(r.text).toContain("IS DONE"); expect(JSON.parse(db.work!.body).questions).toMatchObject([{ quote: "From $89" }, { page: null }]); expect(db.looks).toBe(1); db.work!.chat = "ChatGPT"; expect((await exportWork(who, UUID, { pdf: false })).html).toContain("ChatGPT thought of the questions");
  });
});
