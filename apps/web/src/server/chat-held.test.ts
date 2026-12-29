// The desk tools and the draft of a brief, done by a chat app on the person's own plan: from the form's press to the result, with wrong answers in between. The backend, the runner and the chat app are stood in for, and nothing asks Claude.
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { BRIEF } from "@climbos/engine";

vi.mock("server-only", () => ({}));
type Any = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const later: (() => unknown)[] = [], ID = "aaaaaaaa-0000-4000-8000-000000000001", team = "team1" as never, APP = "Claude Desktop";
vi.mock("next/server", async (original) => ({ ...(await original<object>()), after: (work: () => unknown) => { later.push(work); } }));
vi.mock("./session", async (original) => ({ ...(await original<object>()), token: async () => "t" }));
const db = { row: null as Any | null, brief: null as Any | null, jobs: new Map<string, Any>(), calls: [] as [string, Any][], role: "member", claim: null as Error | null, once: null as Error | null, looked: [] as Any[], look: [] as Any[] };
const use = Object.fromEntries(["people", "prepare", "situations", "visitors", "report", "check", "questions", "translate"].map((k) => [k, "claude-opus-5-6"]));
/** What waits for a job, and what becomes of it when the job ends without a result, as in convex/chatHeld.ts. */
const waits = (j: Any) => (j.holds.what === "work" ? db.row : db.brief), letGo = (j: Any, error: string | null) => { const w = waits(j); if (!w || w.hold !== j.uuid) return; Object.assign(w, { hold: null, job: null, error }, j.holds.what === "work" ? { status: "stopped" } : { drafting: false }); };
const gone = () => { throw new CloudError("gone", "This is being run by someone else now."); };
const fake: Record<string, (a: Any) => unknown> = {
  "teams.get": () => ({ role: db.role, use }), "projects.named": (a) => ({ host: a.project, name: a.project }),
  "desk.create": (a) => { db.row = { ...a, host: a.host ?? null, project: a.host ?? null, status: "new", body: null, choices: null, material: a.material ?? null, error: null, createdAt: 0, by: "Ann", share: null, first: null, chat: a.chat ?? null, job: null, hold: null }; return null; },
  "desk.claim": (a) => { if (db.claim) throw db.claim; if (["working", "done"].includes(db.row!.status)) return false; if (db.row!.chat && !a.chat && !a.credit) throw new CloudError("invalid", `${db.row!.chat} was doing this. Choose who does it now.`); Object.assign(db.row!, { status: "working", hold: a.hold, chat: a.chat ?? null, error: null }); return true; },
  "desk.get": () => ({ ...db.row, hold: undefined, job: db.row!.job ? { uuid: db.row!.job, mine: true, by: "Ann", mayStop: true } : null }), "desk.keepMaterial": (a) => { if (db.row!.hold !== a.hold) gone(); db.row!.material = a.material; return null; },
  "desk.finish": (a) => { if (db.once) { const e = db.once; db.once = null; throw e; } if (db.row!.hold !== a.hold || db.row!.status !== "working") gone(); Object.assign(db.row!, { body: a.body, first: a.first, chat: a.chat ?? db.row!.chat, status: "done", hold: null }); return null; },
  "desk.stop": (a) => { Object.assign(db.row!, { status: "stopped", error: a.error, hold: null }); return null; }, "desk.refuse": (a) => { Object.assign(db.row!, { status: "stopped", error: a.error }); return null; }, "shares.brand": () => null,
  "briefs.get": () => ({ brief: {}, website: true, drafting: false, ...db.brief, hold: undefined, job: db.brief?.job ? { uuid: db.brief.job, mine: true } : null }), "briefs.begin": (a) => { if (db.claim) throw db.claim; db.brief = { hold: a.hold, chat: a.chat ?? null, drafting: true, error: null }; return true; },
  "briefs.keep": (a) => { if (db.brief!.hold !== a.hold) gone(); Object.assign(db.brief!, { kept: JSON.parse(a.draft), drafting: false, hold: null }); return null; }, "briefs.release": (a) => { Object.assign(db.brief!, { drafting: false, hold: null, error: a.error ?? null }); return null; },
  "localMcp.create": (a) => { const uuid = crypto.randomUUID(), w = waits(a); if (w?.hold !== a.holds.hold) gone(); Object.assign(w!, { hold: uuid, job: uuid }); db.jobs.set(uuid, { ...a, uuid, status: "waiting", answers: "{}", question: null, result: null, error: null, step: 0 }); return uuid; },
  "localMcp.save": (a) => { const j = db.jobs.get(a.uuid)!; if (["done", "failed", "cancelled"].includes(j.status)) throw new CloudError("invalid", "This job is finished already."); Object.assign(j, { answers: a.answers, step: a.step, steps: Math.max(j.steps, a.step + 1), question: a.result || a.error ? null : a.question, result: a.result ?? null, error: a.error ?? null, status: a.result ? "done" : a.error ? "failed" : j.status }); if (a.error) letGo(j, a.error); return { ...j }; },
  "localMcp.hold": (a) => { const j = db.jobs.get(a.uuid)!; if (j.step !== a.step) throw new CloudError("taken", "That question was answered already. Call next_job."); return { question: j.question, answers: j.answers, input: j.input }; },
  "localMcp.get": (a) => { const j = db.jobs.get(a.uuid); if (!j) throw new CloudError("not_found", "That job doesn’t exist."); return { ...j }; },
  // As the backend answers: without what the job holds.
  "localMcp.next": (a) => { const j = [...db.jobs.values()].find((x) => x.question); if (!j) return { none: true }; Object.assign(j, { status: "working", app: a.app }); const { input: _, answers: __, ...rest } = j; return { job: rest }; },
};
vi.mock("./cloud", () => { class CloudError extends Error { constructor(public code: string, message: string) { super(message); } } return { CloudError, env: (n: string) => (n === "RUNNER_URL" ? "http://runner.invalid" : "secret"), site: () => "https://climbos.test", cloud: async (fn: string, a: Any) => { db.calls.push([fn, a]); if (!fake[fn]) throw new CloudError("server", `${fn} isn't asked`); return structuredClone(fake[fn](a)); } }; });
const { CloudError } = await import("./cloud"), { custom } = await import("./actions"), { chatTool, queue } = await import("./chat-jobs"), { exportWork } = await import("./works");
const who = { token: "t", team }, ask = { token: "t", request: new Request("https://climbos.test") } as never, run = async () => { for (const w of later.splice(0)) await w(); }, said = (p: Promise<unknown>) => p.then(() => "ok", (e: Error) => e.message);
const TEXT = "Subject: Our spring news\n\nWe offer innovative solutions for people who walk. Come and see them at https://shop.example/spring for $20.";
const begin = (x: Any = {}) => custom["desk.start"](ask, { team, uuid: ID, tool: "copy", chat: APP, ask: { form: "email", text: TEXT, goal: "Get people to look" }, ...x } as never);
const tool = (name: string, args: Any = {}, app = APP) => chatTool(who, app, name, args), numbers = (text: string) => ({ job: /JOB ([0-9a-f-]{36})/.exec(text)![1]!, question: Number(/Question (\d+)/.exec(text)![1]) });
const answer = (text: string, given: unknown, app = APP) => tool("submit_job", { ...numbers(text), answer: given }, app);
const page = (text: string) => ({ url: "https://shop.example/offer", title: "Offer", text });
let fetched: string[] = [];
beforeEach(() => { Object.assign(db, { row: null, brief: null, calls: [], role: "member", claim: null, once: null, looked: [], look: [] }); db.jobs.clear(); later.length = 0; fetched = []; vi.stubGlobal("fetch", async (url: string, o: Any) => { if (url !== "http://runner.invalid/look") { fetched.push(String(url)); throw new Error("Nothing may be asked"); } db.looked.push(JSON.parse(o.body)); const pages = db.look.shift(); return pages ? Response.json({ pages }) : Response.json({ error: { code: "closed", message: "The page didn’t open." } }, { status: 400 }); }); });
afterEach(() => { vi.unstubAllGlobals(); expect(fetched).toEqual([]); expect(db.calls.filter(([f]) => /^credits\.|^runs\.ready|^usage/.test(f))).toEqual([]); });

const change = (now: string, to: string) => ({ title: "Say what you make", why: "Nobody knows what a solution is.", now, new: to }), copyAnswer = (...changes: Any[]) => ({ verdict: "It hides what you sell.", changes, first: 1, opening: { now: "", options: [] }, keep: [] });
const good = () => copyAnswer(change("innovative solutions", "jackets"));
/** An answer in the shape a schema asks for, over what is given. */
const shaped = (s: Any, v?: Any): Any => (s.type === "object" ? Object.fromEntries(Object.entries(s.properties as Any).map(([k, x]) => [k, shaped(x as Any, v?.[k] as Any)])) : s.type === "array" ? (v ?? []).map((x: Any) => shaped(s.items, x)) : v ?? (s.enum ? s.enum[0] : s.type === "integer" ? 0 : s.type === "boolean" ? false : ""));
const schemaIn = (text: string) => JSON.parse(/follows this schema exactly:\n(.+)$/m.exec(text)![1]!) as Any;

describe("Copy desk", () => {
  test("a text: handed over at once, asked without the paid way, corrected once, and kept with the name of the chat app", async () => {
    expect(await begin()).toEqual({ uuid: ID }); await run();
    expect(db.row).toMatchObject({ status: "working", chat: APP }); expect([...db.jobs.values()]).toMatchObject([{ kind: "work", label: "Worked on an email", holds: { what: "work", id: ID }, steps: 1 }]);
    // The job keeps which question is open, and not the text once more.
    expect(JSON.stringify([...db.jobs.values()])).not.toContain("innovative");
    let r = await tool("next_job"); expect(r.text).toContain("innovative solutions"); expect(r.text).toContain("Question 1");
    const shape = schemaIn(r.text);
    r = await answer(r.text, { changes: 3 }); expect(r).toMatchObject({ isError: true, text: expect.stringContaining("Fix the answer") }); // not even the right form: the question stays
    r = await tool("next_job"); r = await answer(r.text, shaped(shape, copyAnswer(change("words that aren’t there", "x"))));
    expect(r.text).toContain("Question 2"); expect(r.text).toContain("can't be used"); expect(r.text).toContain("Give the whole answer again"); expect(r.text).not.toContain("https://shop.example/spring"); // only what is new
    expect((await tool("next_job")).text).toContain("https://shop.example/spring"); // and all of it for whoever asks
    r = await answer(r.text, shaped(shape, good())); expect(r.text).toContain("IS DONE");
    expect(db.row).toMatchObject({ status: "done", chat: APP }); expect(JSON.parse(db.row!.body).changes).toMatchObject([{ now: "innovative solutions", new: "jackets" }]); expect((await tool("next_job")).text).toContain("Nothing is waiting");
    const file = await exportWork(who, ID, { pdf: false }); expect(file.html).toContain("Claude suggested the changes."); db.row!.chat = "ChatGPT"; expect((await exportWork(who, ID, { pdf: false })).html).toContain("ChatGPT suggested the changes.");
  });
  test("a web page is read once, however many answers it takes", async () => {
    db.look = [[page("We offer innovative solutions for people who walk.")]]; await begin({ ask: { url: "shop.example/offer", goal: "Get people to look" } }); expect(db.jobs.size).toBe(0); await run();
    expect(db.looked).toHaveLength(1); expect(JSON.parse(db.row!.material).text).toContain("innovative"); const r = await tool("next_job"), shape = schemaIn(r.text), two = await answer(r.text, shaped(shape, copyAnswer(change("not there", "x"))));
    expect((await answer(two.text, shaped(shape, good()))).text).toContain("IS DONE"); expect(db.looked).toHaveLength(1); expect(db.row!.status).toBe("done");
  });
  test("a page that doesn't open is said on its page, and no chat app is asked", async () => { await begin({ ask: { url: "shop.example/offer", goal: "x" } }); await run(); expect(db.row).toMatchObject({ status: "stopped", error: "The page didn’t open.", chat: APP }); expect(db.jobs.size).toBe(0); });
  test("the brief is read by a chat app as by Claude", async () => { fake["briefs.get"] = () => ({ brief: { sells: { text: "Silver rings", by: "person" } }, website: true, drafting: false }); try { await begin({ project: "shop.example" }); await run(); expect((await tool("next_job")).text).toContain("Silver rings"); } finally { fake["briefs.get"] = () => ({ brief: {}, website: true, drafting: false, ...db.brief, hold: undefined, job: db.brief?.job ? { uuid: db.brief.job, mine: true } : null }); } });
  test("a price that nobody gave is asked about again, and two answers of no use end it with none", async () => {
    await begin(); await run(); let r = await tool("next_job"); const shape = schemaIn(r.text);
    r = await answer(r.text, shaped(shape, copyAnswer(change("innovative solutions", "jackets for $99")))); expect(r.text).toContain("Question 2");
    r = await answer(r.text, shaped(shape, copyAnswer(change("innovative solutions", "jackets for $99")))); expect(r.text).toContain("IS DONE"); expect(db.row!.status).toBe("done"); expect(JSON.parse(db.row!.body).changes).toEqual([]);
  });
  test("one that stopped is tried again on credits only when that is chosen", async () => {
    await begin(); await run(); let r = await tool("next_job"); const shape = schemaIn(r.text); db.jobs.clear(); Object.assign(db.row!, { status: "stopped", error: "Claude Desktop gave answers that couldn’t be used. Try again.", body: null });
    // Again on credits only when that is chosen.
    const again = (more: Any = {}) => custom["desk.again"](ask, { team, uuid: ID, ...more } as never); expect(await said(again())).toBe("Claude Desktop was doing this. Choose who does it now."); expect(later).toHaveLength(0);
    await again({ chat: "ChatGPT" }); await run(); r = await tool("next_job", {}, "ChatGPT"); expect(r.text).toContain("Question 1"); expect((await answer(r.text, shaped(shape, good()), "ChatGPT")).text).toContain("IS DONE"); expect(db.row).toMatchObject({ status: "done", chat: "ChatGPT" });
  });
  test("a result that couldn't be kept leaves the question open, and the same answer finishes it", async () => {
    await begin(); await run(); const r = await tool("next_job"), given = shaped(schemaIn(r.text), good()); db.once = new CloudError("server", "The backend is away."); expect(await answer(r.text, given)).toMatchObject({ isError: true }); expect(db.row!.status).toBe("working");
    expect((await answer(r.text, given)).text).toContain("IS DONE"); expect(db.row!.status).toBe("done");
  });
  test("a second chat app goes on where the first left off", async () => { await begin(); await run(); let r = await tool("next_job"); const shape = schemaIn(r.text); await answer(r.text, shaped(shape, copyAnswer(change("not there", "x")))); r = await tool("next_job", {}, "ChatGPT"); expect(r.text).toContain("Question 2"); expect(r.text).toContain("innovative solutions"); expect((await answer(r.text, shaped(shape, good()), "ChatGPT")).text).toContain("IS DONE"); expect(db.row!.chat).toBe("ChatGPT"); });
  test("only through its own way in, and refusals are said where people look", async () => {
    for (const kind of ["work", "brief"]) expect(await said(queue(who, { kind, uuid: ID, host: "x", pages: [] }, APP))).toBe("climbOS can’t hand that to a chat app.");
    db.claim = new CloudError("forbidden", "Local MCP works only in the climbOS Mac app."); await begin(); await run(); expect(db.row).toMatchObject({ status: "stopped", error: "Local MCP works only in the climbOS Mac app." }); expect(db.jobs.size).toBe(0);
    db.role = "viewer"; db.row = null; expect(await said(begin())).toMatch(/^Viewers can’t/); expect(db.row).toBeNull();
  });
  test("asking for the question changes nothing, so that it can't undo an answer that is being worked through", async () => {
    await begin(); await run(); db.calls = []; const r = await tool("next_job"); expect(r.text).toContain("Question 1"); expect(db.calls.map(([f]) => f)).not.toContain("localMcp.save"); expect(db.calls.map(([f]) => f)).not.toContain("localMcp.hold");
  });
  test("when an update of climbOS changed the question meanwhile, the new one is asked and an answer to the old one doesn't count", async () => {
    await begin(); await run(); const r = await tool("next_job"), given = shaped(schemaIn(r.text), good()); [...db.jobs.values()][0]!.question = '{"key":"rold"}'; const now = await answer(r.text, given); expect(now.text).toContain("Question 1"); expect(now.text).toContain("innovative solutions"); expect(db.row!.status).toBe("working"); expect((await answer(now.text, given)).text).toContain("IS DONE");
  });
  test("work that was stopped meanwhile takes no answer", async () => { await begin(); await run(); const r = await tool("next_job"), given = shaped(schemaIn(r.text), good()); Object.assign([...db.jobs.values()][0]!, { status: "cancelled", question: null }); expect((await answer(r.text, given)).text).toContain("cancelled"); expect(db.row!.body).toBeNull(); });
});

describe("Customer voice", () => {
  const voiceAnswer = (words: string, voice = 1) => ({ do_first: "Fix the zip", why: "It breaks early.", rests_on: [1], next: [], themes: [{ kind: "struggles", title: "The zip fails", says: "It breaks early.", voices: [voice], quotes: [{ voice, words }] }], words: [], safe: [], unsafe: [] });
  test("60,000 letters come in parts, and an answer is about all of them", async () => {
    const voices = Array.from({ length: 500 }, (_, n) => `Voice of person ${n}: ${"the zip broke and I sent it back. ".repeat(2)}`); await begin({ tool: "voice", ask: { source: "reviews", voices } }); await run();
    let r = await tool("next_job"); const parts = Number(/comes in (\d) parts/.exec(r.text)![1]); expect(parts).toBeGreaterThan(1); let all = r.text; const job = numbers(r.text);
    for (let part = 2; part <= parts; part++) { expect(r.text).toContain(`{"part": ${part}}`); r = await tool("submit_job", { ...job, answer: { part } }); expect(r.isError).toBeFalsy(); expect(r.text.length).toBeLessThan(32_000); all += r.text; }
    for (const n of [0, 250, 499]) expect(all).toContain(`Voice of person ${n}:`); expect([...db.jobs.values()][0]).toMatchObject({ step: 0 }); // reading isn't answering
    r = await answer(r.text, voiceAnswer("Voice of person 499", 500)); expect(r.text).toContain("IS DONE"); expect(JSON.parse(db.row!.body).themes[0].quotes).toEqual([{ voice: 500, words: "Voice of person 499" }]); expect([...db.jobs.values()][0]).toMatchObject({ label: "Read 500 reviews" });
  });
  test("a made-up quote is asked for again, and in the last try left out", async () => {
    await begin({ tool: "voice", ask: { source: "reviews", text: "The zip broke\n\nWarm and light" } }); await run(); let r = await tool("next_job"); r = await answer(r.text, voiceAnswer("Nobody said this")); expect(r.text).toContain("Question 2");
    r = await answer(r.text, voiceAnswer("Nobody said that")); const two = voiceAnswer("The zip broke"); r = await answer(r.text, { ...two, themes: [...two.themes, { ...two.themes[0], title: "Made up", quotes: [{ voice: 2, words: "Invented" }] }] }); expect(r.text).toContain("IS DONE"); expect(JSON.parse(db.row!.body).themes).toHaveLength(1);
  });
  test("an answer longer than any real one is refused", async () => { await begin({ tool: "voice", ask: { source: "reviews", text: "The zip broke" } }); await run(); const r = await tool("next_job"); expect((await answer(r.text, { ...voiceAnswer("The zip broke"), why: "x".repeat(70_000) })).text).toContain("too long"); });
});

describe("the draft of a brief", () => {
  const none = { text: "", page: 0, quote: "" }, drafted = (quote: string) => ({ ...Object.fromEntries(BRIEF.map((p) => [p.id, none])), sells: { text: "Bracelets", page: 1, quote } }), draft = () => custom["briefs.draft"](ask, { team, host: "shop.example", go: true, chat: APP } as never);
  test("the website is read once, a wrong answer is corrected, and the draft is kept", async () => {
    db.look = [[page("Evil eye bracelets"), page("About us")]]; await draft(); expect(db.jobs.size).toBe(0); await run(); expect([...db.jobs.values()]).toMatchObject([{ kind: "brief", label: "Drafted the brief of shop.example", holds: { what: "brief", id: "shop.example" } }]);
    let r = await tool("next_job"); expect(r.text).toContain("Evil eye bracelets"); r = await answer(r.text, drafted("Made up")); expect(r.text).toContain("Question 2"); expect(r.text).toContain("letter for letter"); r = await answer(r.text, drafted("Evil eye bracelets")); expect(r.text).toContain("IS DONE");
    expect(db.brief).toMatchObject({ drafting: false, kept: { sells: { text: "Bracelets", from: { url: "https://shop.example/offer", quote: "Evil eye bracelets" } } } }); expect(db.looked).toHaveLength(1);
  });
  test("a website that doesn't open, or answers of no use, free the brief and say why", async () => {
    await draft(); await run(); expect(db.brief).toMatchObject({ drafting: false, error: "The page didn’t open." }); expect(db.jobs.size).toBe(0);
    db.look = [[page("Evil eye bracelets")]]; await draft(); await run(); let r = await tool("next_job"); for (let n = 0; n < 3; n++) r = await answer(r.text, drafted(`Made up ${n}`)); expect(r.text).toContain("STOPPED"); expect(db.brief).toMatchObject({ drafting: false, error: "Claude Desktop gave answers that couldn’t be used. Try again." });
  });
  test("where it isn't allowed nothing is read", async () => { db.claim = new CloudError("forbidden", "Local MCP isn’t on for you in this team."); expect(await said(draft())).toBe("Local MCP isn’t on for you in this team."); await run(); expect(db.looked).toEqual([]); });
});
