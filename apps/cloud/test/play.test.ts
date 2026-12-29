// Tests that need no browser, played by a Convex action: two lines that never mix, nothing paid twice, nothing lost when an action dies. Claude and the stored files are stand-ins.
import { convexTest } from "convex-test";
import { COMING, kindOf, newRun, pieces, READ_KINDS, readingBlocks, readShelf, sections, type Material, type Request, type Run, type Setup, type Subject, type Visit } from "@climbos/engine";
import raw from "@climbos/engine/shared/examples.json" with { type: "json" };
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { calls } from "../host/calls";
import { ROOM, tools } from "../host/here";
import { host as hosted } from "../host/hosted";
import type { Doc, Id } from "../convex/_generated/dataModel";
import { internal as i } from "../convex/_generated/api";
import { b64url, DAY, MINUTE, randomToken, seal, sha256 } from "../convex/lib";
import { SEALED_FOR } from "../convex/models";
import { CREDIT, DOLLAR } from "../convex/money";
import { EACH, HERE, TURN, WAITS } from "../convex/play";
import { READS } from "../convex/reads";
import schema from "../convex/schema";
import { closePicture, MATERIAL, shelfPicture } from "../convex/uploads";

type Any = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const modules = import.meta.glob("../convex/**/*.ts"), example = (raw as unknown as { run: Run }).run;
/** The clock of this computer, which no test stops. */
const real = setTimeout, breath = (ms = 0) => new Promise<void>((go) => { real(go, ms); });

// Claude and the stored files

type Asked = { job: "visitors" | "other"; who: string; part: number; tool: string; body: Any; size: number; text: string };
/** What the stand-in was asked, in order. */
let asked: Asked[] = [], flying = 0, most = 0, bytesNow = 0, mostBytes = 0, seen = new Set<string>(), files = new Map<string, { bytes: Uint8Array; type: string }>(), strange: string[] = [];
/** Answers in place of the usual one, or waits first. */
let before: (a: Asked) => Promise<Any | Response | void> | Any | void = () => {};
const hash = async (bytes: Uint8Array) => btoa(String.fromCharCode(...new Uint8Array(await crypto.subtle.digest("SHA-256", bytes as Uint8Array<ArrayBuffer>))));
/** Something that fits a schema, with the ids a report needs. */
function fill(s: Any, name = ""): unknown {
  if (name === "visitor") return "V01";
  if (s.enum) return s.enum[0];
  if (s.type === "object") return Object.fromEntries(Object.entries(s.properties as Any).map(([k, x]) => [k, fill(x as Any, k)]));
  if (s.type === "array") return name === "visitors" || name === "understood" ? ["V01"] : [fill(s.items)];
  return s.type === "string" ? "Fine words" : s.type === "boolean" ? true : ["step", "same_as", "number"].includes(name) ? 0 : 3;
}
const event = (v: Any) => `event: ${v.type}\ndata: ${JSON.stringify(v)}\n\n`;
function reply(model: string, content: Any, usage: Any): Response {
  const tool = content.type === "tool_use", text = tool ? JSON.stringify(content.input) : content.text;
  return new Response([{ type: "message_start", message: { model, usage: { ...usage, output_tokens: 1 } } }, { type: "content_block_start", index: 0, content_block: tool ? { ...content, input: {} } : { type: "text", text: "" } },
    { type: "content_block_delta", index: 0, delta: tool ? { type: "input_json_delta", partial_json: text } : { type: "text_delta", text } }, { type: "content_block_stop", index: 0 },
    { type: "message_delta", delta: { stop_reason: tool ? "tool_use" : "end_turn" }, usage: { output_tokens: 120 } }, { type: "message_stop" }].map(event).join(""), { headers: { "content-type": "text/event-stream" } });
}
async function claude(init: RequestInit): Promise<Response> {
  const sent = String(init.body), body = JSON.parse(sent) as Any, blocks = readingBlocks(body as Request), schema = body.output_config?.format?.schema as Any | undefined;
  const question = blocks?.question ?? "", tool = /The visit is over\./.test(question) ? "interview" : (/Use the (\w+) tool once\./.exec(question)?.[1] ?? "");
  const a: Asked = { job: blocks ? "visitors" : "other", who: blocks ? (example.setup.personas.concat(crowd).find((p) => blocks.person.includes(p.name))?.name ?? "?") : "", part: Number(/just reached part (\d+)/.exec(question)?.[1] ?? 0), tool, body, size: sent.length, text: JSON.stringify(body.messages) };
  asked.push(a);
  most = Math.max(most, ++flying); mostBytes = Math.max(mostBytes, (bytesNow += sent.length));
  try {
    const cut = init.signal, own = await Promise.race([before(a), new Promise<never>((_, no) => { const stop = () => no(new DOMException("Aborted", "AbortError")); if (cut?.aborted) stop(); else cut?.addEventListener("abort", stop, { once: true }); })]);
    if (own instanceof Response) return own;
    // Claude says that it kept the start of the first one, and read it from there for the rest.
    const start = JSON.stringify([body.tools, body.system, blocks?.shared]), again = seen.has(start), letters = Math.round(start.length / 4);
    seen.add(start);
    const usage = blocks ? { input_tokens: 400, cache_read_input_tokens: again ? letters : 0, cache_creation_input_tokens: again ? 0 : letters } : { input_tokens: 2000 };
    if (schema) return reply(body.model, { type: "text", text: JSON.stringify(own ?? fill(schema)) }, usage);
    const t = (body.tools as Any[]).find((x) => x.name === tool)!, input = { ...(fill(t.input_schema) as Any), ...(tool === "interview" ? {} : { mood: "interested", comment: `${a.who} at ${a.part}`, ...(t.input_schema.properties.action ? { action: "go_on", leave_reason: "not_leaving", want: 4 } : {}) }), ...(own as Any | undefined) };
    return reply(body.model, { type: "tool_use", id: "t", name: tool, input }, usage);
  } finally { flying--; bytesNow -= sent.length; }
}
const outside = async (to: string | URL | globalThis.Request, init: RequestInit = {}) => {
  const url = String(to instanceof globalThis.Request ? to.url : to);
  if (url.startsWith("https://api.anthropic.com/v1/messages")) return await claude(init);
  const file = /^https:\/\/some-deployment\.convex\.cloud\/api\/storage\/(.+)$/.exec(url), kept = file && files.get(decodeURIComponent(file[1]!));
  if (kept) return new Response(kept.bytes as Uint8Array<ArrayBuffer>, { headers: { "content-type": kept.type } });
  strange.push(url);
  return new Response("{}", { status: 404 });
};

beforeEach(() => {
  Object.assign(process.env, { MAIL: "off", SEAL_KEY: b64url(new Uint8Array(32).fill(7)), STAFF_EMAILS: "", SITE_URL: "https://climbos.test" });
  delete process.env.RUNNER_URL;
  vi.stubEnv("CLIMBOS_COMING", "1");
  [asked, strange, seen, files, before] = [[], [], new Set(), new Map(), () => {}];
  flying = most = bytesNow = mostBytes = 0;
  vi.stubGlobal("fetch", outside);
  vi.spyOn(console, "error").mockImplementation(() => {}); vi.spyOn(console, "warn").mockImplementation(() => {});
});
type T = ReturnType<typeof convexTest>;
let current: T | undefined;
afterEach(async () => {
  if (vi.isFakeTimers()) { await vi.advanceTimersByTimeAsync(1000); vi.useRealTimers(); }
  if (current) for (let n = 0; n < 4; n++) { await breath(5); await current.finishInProgressScheduledFunctions(); }
  current = undefined;
  vi.unstubAllGlobals(); vi.unstubAllEnvs(); vi.restoreAllMocks();
  expect(strange).toEqual([]);
});
const stopClock = () => vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
/** Lets this much time pass, a little at a time, so everybody gets their turn. */
async function pass(ms: number, step = 2500) { for (let gone = 0; gone < ms; gone += step) { await vi.advanceTimersByTimeAsync(Math.min(step, ms - gone)); await breath(); } }
const until = async (ok: () => boolean | Promise<boolean>, clock = false) => { for (let n = 0; !(await ok()); n++) { if (n > 4000) throw new Error("Waited too long"); if (clock) await vi.advanceTimersByTimeAsync(200); await breath(clock ? 0 : 3); } };

// A team, its files and its tests

async function setUp(credit = 500 * DOLLAR) {
  const t = (current = convexTest(schema, modules)), now = Date.now(), key = { sealed: await seal("sk-ant-a-stand-in", SEALED_FOR), tail: "d-in", addedAt: now };
  const who = async (name: string, balance: number) => {
    const token = randomToken(), hash = await sha256(token), { post } = await import("../convex/credits");
    const ids = await t.run(async (c) => {
      const user = await c.db.insert("users", { email: `${name}@example.com`, name, staff: false, recovery: [], totp: "sealed", mayTest: now, createdAt: now } as never) as Id<"users">;
      const team = await c.db.insert("teams", { name, owner: user, balance: 0, held: 0, defaults: { spendLimit: 20 * DOLLAR, visitorCount: 10, parallel: 4 }, createdAt: now, updatedAt: now });
      await c.db.insert("members", { team, user, role: "owner", joinedAt: now } as never);
      await c.db.insert("sessions", { hash, user, stage: "full", client: "web", device: "Test", createdAt: now, seenAt: now, provedAt: now, expiresAt: now + 90 * DAY });
      if (balance) await post(c, { team, ref: `grant:${name}`, kind: "grant", amount: balance, note: "test" });
      return { team, user };
    });
    return { ...ids, me: { token, team: ids.team } };
  };
  const ann = await who("ann", credit);
  await t.run((c) => c.db.insert("settings", { key, by: ann.user, updatedAt: now, monthLimit: 10_000 * DOLLAR }));
  return { t, who, ...ann };
}
type Who = Pick<Awaited<ReturnType<typeof setUp>>, "team" | "user" | "me">;
type Place = Awaited<ReturnType<typeof setUp>>;

const LINE = "The lorry left the yard before anyone was awake and nobody asked where it went. ";
/** Parts of about so many letters each, with a word in each that is nowhere else. */
const work = (n: number, letters = 300): Material => ({ v: 1, unit: "words", length: n * 100, pieces: Array.from({ length: n }, (_, k) => ({ title: `Chapter ${k + 1}`, from: k * 100, to: (k + 1) * 100, text: `SECRET${k + 1}. ${LINE.repeat(Math.ceil(letters / LINE.length))}`.slice(0, letters) })) });
async function put(p: Place, who: Who, name: string, mime: string, what: Uint8Array | object) {
  const bytes = what instanceof Uint8Array ? what : new TextEncoder().encode(JSON.stringify(what));
  files.set(await hash(bytes), { bytes, type: mime });
  const asset = await p.t.run(async (c) => c.db.insert("assets", { team: who.team, file: await c.storage.store(new Blob([bytes as Uint8Array<ArrayBuffer>], { type: mime })), name, mime, size: bytes.byteLength, by: who.user, at: Date.now(), linked: false }));
  return { asset: asset as string, name, mime, size: bytes.byteLength };
}
const picture = (n: number) => new Uint8Array([255, 216, 255, 224, n, n + 1, n + 2]);
/** More people than the example has. */
const crowd = Array.from({ length: 50 }, (_, n) => ({ ...example.setup.personas[n % 6]!, id: `p${n}`, name: `Reader${String(n).padStart(2, "0")} Quist`, need: "none" as const, english: "native" as const, language: "English", life: undefined, patience: 90, attention: 90, frustrationTolerance: 90 }));
const setupOf = (subject: Subject, people: number, more: Partial<Setup> = {}): Setup => ({ ...example.setup, url: "https://scene.climbos.invalid/", mode: "blind", task: "", visitorModel: "claude-opus-5-6", reportModel: "claude-opus-5-6", quick: undefined, confirm: undefined, personas: crowd.slice(0, people), parallelVisitors: 50, ...more, subject });
/** Starts a test as the web server does. */
async function start(p: Place, who: Who, subject: Subject, o: { people?: number; setup?: Partial<Setup>; limit?: number; more?: object } = {}) {
  const uuid = crypto.randomUUID(), people = o.people ?? 3, run = newRun(uuid, setupOf(subject, people, o.setup));
  await p.t.mutation(i.runs.create, { ...who.me, uuid, body: JSON.stringify({ ...run, visits: [] }), host: "saltroad.example", visitors: people, limit: o.limit ?? 100 * DOLLAR, date: Date.now(), source: "web", place: "cloud", ...o.more } as never);
  return uuid;
}
const story = async (p: Place, who: Who = p, m: Material = work(3), form = "novel"): Promise<Subject> => ({ type: "story", title: "Salt Road", files: [await put(p, who, "material.json", MATERIAL, m)], fields: { form } });
const rowOf = (p: Place, uuid: string) => p.t.run(async (c) => (await c.db.query("runs").withIndex("by_uuid", (q) => q.eq("uuid", uuid)).unique())!);
const stored = async (p: Place, who: Who, uuid: string) => { const r = await p.t.query(i.runs.get, { ...who.me, uuid }); return { ...r, run: JSON.parse(r.body) as Run, visits: r.visits.map((v) => JSON.parse(v.body) as Visit) }; };
/** A row in the line that nobody here plays. */
const row = (p: Place, who: Who, more: Partial<Doc<"runs">> = {}) => p.t.run((c) => c.db.insert("runs", { team: who.team, by: who.user, uuid: crypto.randomUUID(), body: "{}", host: "a.test", visitors: 1, source: "web", place: "cloud", status: "queued", done: 0, charged: 0, held: 0, limit: DOLLAR, attempts: 0, date: Date.now(), updatedAt: Date.now(), ...more } as never));
const planned = (p: Place, name: string) => p.t.run(async (c) => (await c.db.system.query("_scheduled_functions").collect()).filter((f) => f.name.includes(name)).length);
/** The books: what came in, less what went out, is what is left, and nothing is set aside any more. */
async function books(p: Place, who: Who, uuid: string) {
  const { team, entries, usage, run, holds } = await p.t.run(async (c) => ({ team: (await c.db.get(who.team))!, entries: await c.db.query("ledger").collect(), usage: await c.db.query("usage").collect(), run: (await c.db.query("runs").withIndex("by_uuid", (q) => q.eq("uuid", uuid)).unique())!, holds: await c.db.query("holds").collect() }));
  const sum = (all: { team: Id<"teams"> }[], of: (x: never) => number) => all.filter((x) => x.team === who.team).reduce((n, x) => n + of(x as never), 0);
  expect(team.balance).toBe(sum(entries, (e: { amount: number }) => e.amount) - sum(usage, (u: { charge: number }) => u.charge));
  expect([team.held, run.held, holds.length]).toEqual([0, 0, 0]);
  expect(run.charged).toBe(usage.filter((u) => u.run === run._id).reduce((n, u) => n + u.charge, 0));
  return { usage, run, team };
}
const steps = (all = asked) => all.filter((a) => a.job === "visitors").map((a) => `${a.who} ${a.tool} ${a.part}`);
const twice = (all: string[]) => all.filter((x, n) => all.indexOf(x) !== n);
const over = async (p: Place, uuid: string) => ["finished", "failed", "interrupted"].includes((await rowOf(p, uuid)).status);

describe("a story, from New test to its report", () => {
  test("is played here, and the books match to the unit", async () => {
    const p = await setUp(), uuid = await start(p, p, await story(p), { setup: { mode: "motivation" } });
    await until(() => over(p, uuid));
    const r = await stored(p, p, uuid);
    expect([r.status, r.done, r.run.failure]).toEqual(["finished", 3, undefined]);
    expect(r.visits.map((v) => [v.steps.map((s) => s.part), v.leaveReason, Boolean(v.interview)])).toEqual(Array(3).fill([[1, 2, 3], "seen_enough", true]));
    expect(r.run.analysis!.headline).toBe("Fine words");
    expect(r.run.work).toMatchObject({ unit: "words", parts: [{ title: "Chapter 1" }, { title: "Chapter 2" }, { title: "Chapter 3" }] });
    expect(twice(steps())).toEqual([]);
    const { usage } = await books(p, p, uuid);
    // Every answer is in the books once, and nothing else is.
    expect(usage).toHaveLength(asked.length);
    // Nobody drew or stored a picture, and the text is in its file alone.
    expect(await p.t.run((c) => c.db.query("images").collect())).toEqual([]);
    expect(r.body + JSON.stringify(r.visits)).not.toMatch(/SECRET3/);
  });
  test("whoever writes the answer key reads the beginning and never the ending, and no picture", async () => {
    const p = await setUp(), long = work(6, 5000), uuid = await start(p, p, await story(p, p, long));
    await until(() => over(p, uuid));
    const key = asked.find((a) => a.job === "other")!;
    expect(key.text).toContain("SECRET1");
    expect(key.text).not.toMatch(/SECRET[3-6]|"image"/);
    expect(key.text.length).toBeLessThan(9000);
    // The free checks name the parts and are on the report.
    expect((await stored(p, p, uuid)).run.audit!.checks.length).toBeGreaterThan(3);
    // A work of one part: its second half stays unread.
    asked = [];
    const one = work(1, 4000); one.pieces[0]!.text = `${one.pieces[0]!.text} THE BUTLER.`;
    const second = await start(p, p, await story(p, p, one, "shortStory"));
    await until(() => over(p, second));
    expect(asked[0]!.text).toContain("SECRET1");
    expect(asked[0]!.text).not.toContain("BUTLER");
  });
  test("asks for eight at a time and no more", async () => {
    before = async () => { await breath(40); };
    const p = await setUp(), uuid = await start(p, p, await story(p, p, work(2)), { people: 20 });
    await until(() => over(p, uuid));
    expect([EACH, most]).toEqual([8, 8]);
  });
  test("nobody is read anything that its file holds beside titles and words", async () => {
    const p = await setUp(), m = work(2);
    m.pieces = m.pieces.map((x) => ({ ...x, title: `${x.title} ${"x".repeat(5000)}`, silent: "HIDDEN", heard: "HIDDEN", byPick: { none: { stills: [], note: "HIDDEN ".repeat(2000) } } }));
    const uuid = await start(p, p, await story(p, p, m));
    await until(() => over(p, uuid));
    expect(asked.some((a) => a.text.includes("SECRET2"))).toBe(true);
    expect(asked.filter((a) => /HIDDEN|x{200}/.test(a.text))).toEqual([]);
  });
  test("a text that is gone, or can't be read, ends the test before anything is paid", async () => {
    const p = await setUp(), broken = await start(p, p, { ...(await story(p)), files: [await put(p, p, "material.json", MATERIAL, { v: 1, unit: "words", length: 3, pieces: [] })] });
    await until(() => over(p, broken));
    expect((await stored(p, p, broken)).headline).toBe("This work can’t be read: there is nothing in it.");
    const s = await story(p), gone = await p.t.run(async (c) => { const a = (await c.db.get(s.files[0]!.asset as Id<"assets">))!; await c.storage.delete(a.file); return a; });
    expect(gone.name).toBe("material.json");
    const lost = await start(p, p, s);
    await until(() => over(p, lost));
    expect((await stored(p, p, lost)).headline).toBe("The work of this test couldn’t be loaded. It cost nothing.");
    expect([asked.length, (await rowOf(p, lost)).charged]).toEqual([0, 0]);
  });
});

describe("two lines", () => {
  test("the list here is the engine's, and none of it starts before the release", async () => {
    expect([...READS].sort()).toEqual([...READ_KINDS].sort());
    const p = await setUp(), NOT_YET = "climbOS servers can’t play this type of test yet, so nothing was started or charged.";
    vi.stubEnv("CLIMBOS_COMING", "0");
    for (const type of COMING) await expect(start(p, p, { type: type as never, title: "x", files: [], fields: {} })).rejects.toThrow(NOT_YET);
    expect(await planned(p, "")).toBe(0);
  });
  test("they need no word from a runner, and the runner isn't woken for one", async () => {
    stopClock();
    process.env.RUNNER_URL = "https://runner.test";
    const p = await setUp();
    await start(p, p, await story(p));
    expect([await planned(p, "play"), await planned(p, "wake")]).toEqual([1, 0]);
    await row(p, p, { status: "paused", uuid: "web" });
    await p.t.mutation(i.runs.control, { ...p.me, uuid: "web", command: "resume" });
    expect([await planned(p, "play"), await planned(p, "wake")]).toEqual([1, 1]);
    delete process.env.RUNNER_URL;
  });
  test("neither ever takes a test of the other, whatever it says it plays", async () => {
    stopClock();
    const p = await setUp(), bo = await p.who("bo", DOLLAR);
    await row(p, bo, { uuid: "tale", subject: "story", date: 1 }); await row(p, bo, { uuid: "site", date: 2 });
    // One of each that was lost stays with its own line, and isn't put back in it by the other.
    await row(p, p, { uuid: "lostTale", subject: "idea", status: "running", lease: "x", leaseUntil: 1, attempts: 1 }); await row(p, p, { uuid: "lostSite", status: "running", lease: "y", leaseUntil: 1, attempts: 1 });
    const here = async () => (await p.t.mutation(i.runs.claimHere, { most: HERE }))?.uuid, fly = async () => (await p.t.mutation(i.runs.claim, { kinds: ["website", ...READS] }))?.uuid;
    expect([await fly(), (await rowOf(p, "lostTale")).status]).toEqual(["lostSite", "running"]);
    expect([await fly(), await fly()]).toEqual(["site", undefined]);
    expect([await here(), await here(), await here()]).toEqual(["lostTale", "tale", undefined]);
  });
  test("the ninth waits until one of the eight is done", async () => {
    stopClock();
    const p = await setUp(), others = await Promise.all(Array.from({ length: 8 }, (_, n) => p.who(`t${n}`, 0)));
    // One of them is paused and still held here, so it takes a place too.
    for (const [n, o] of others.entries()) await row(p, o, { uuid: `on${n}`, subject: "look", status: n ? "running" : "paused", lease: `l${n}`, leaseUntil: Date.now() + MINUTE });
    const uuid = await start(p, p, await story(p)), claim = () => p.t.mutation(i.runs.claimHere, { most: HERE });
    expect([HERE, await claim()]).toEqual([8, null]);
    // The runner's tests take none of the places here.
    await p.t.run(async (c) => { const r = (await c.db.query("runs").withIndex("by_uuid", (q) => q.eq("uuid", "on3")).unique())!; await c.db.patch(r._id, { status: "finished", lease: undefined }); });
    expect((await claim())?.uuid).toBe(uuid);
  });
  test("a place in line counts only the tests of the same line", async () => {
    stopClock();
    const p = await setUp(), bo = await p.who("bo", 0);
    await row(p, bo, { uuid: "s1", date: 1 }); await row(p, bo, { uuid: "t1", subject: "song", date: 2 }); await row(p, p, { uuid: "mine", subject: "story", date: 3 });
    expect(await p.t.query(i.runs.line, { ...p.me, uuid: "mine" })).toMatchObject({ before: 1 });
  });
});

describe("tick", () => {
  test("starts an action for a test in line and for one whose action went silent, and leaves the runner asleep", async () => {
    stopClock(); vi.setSystemTime(new Date().setUTCMinutes(5)); // on the hour it looks in anyway
    process.env.RUNNER_URL = "https://runner.test";
    const p = await setUp(), tick = async () => { await p.t.mutation(i.wake.tick, {}); return [await planned(p, "play"), await planned(p, "wake:call")]; };
    await row(p, p, { subject: "story", status: "running", lease: "l", leaseUntil: Date.now() + MINUTE });
    expect(await tick()).toEqual([0, 0]);
    // However long it has waited: a look here costs nothing, and nobody else asks.
    await row(p, p, { subject: "story", updatedAt: Date.now() - DAY });
    expect(await tick()).toEqual([1, 0]);
    await p.t.run(async (c) => { for (const r of await c.db.query("runs").collect()) await c.db.patch(r._id, r.status === "queued" ? { status: "finished" } : { leaseUntil: 1 }); });
    expect(await tick()).toEqual([2, 0]);
    delete process.env.RUNNER_URL;
  });
  test("sees a story behind many websites", async () => {
    stopClock();
    const p = await setUp();
    await row(p, p, { subject: "story", date: 1 });
    for (let n = 0; n < 30; n++) await row(p, p, { date: 10 + n });
    await p.t.mutation(i.wake.tick, {});
    expect(await planned(p, "play")).toBe(1);
  });
});

describe("an action that ends", () => {
  test("at its turn's end hands over what Claude was answering, and no step is asked twice", async () => {
    stopClock();
    // Everybody's third part begins shortly before the turn is over and takes until after it.
    const from = Date.now(), leases = new Set<string>(), at = async (minutes: number) => { await new Promise((go) => setTimeout(go, Math.max(0, from + minutes * MINUTE - Date.now()))); };
    before = async (a) => { if (a.job === "visitors" && a.part <= 3) await at([0, 8, 16, 20][a.part]!); };
    const p = await setUp(), uuid = await start(p, p, await story(p, p, work(5)), { people: 10 }), look = async () => { const r = await rowOf(p, uuid); if (r.lease) leases.add(r.lease); return r; };
    await pass(TURN + MINUTE);
    // The first of them is at it. The others would have followed, and nobody new is asked any more.
    expect([(await look()).status, asked.filter((a) => a.part === 3).length, leases.size]).toEqual(["running", 1, 1]);
    await until(async () => { await look(); return await over(p, uuid); }, true);
    const r = await stored(p, p, uuid);
    expect([r.status, r.done, leases.size, (await rowOf(p, uuid)).attempts]).toEqual(["finished", 10, 2, 1]);
    expect(twice(steps())).toEqual([]);
    expect(r.visits.every((v) => v.steps.length === 5)).toBe(true);
    await books(p, p, uuid);
  });
  test("in the middle of a step: another goes on from the last saved ones, and none of those is paid for again", async () => {
    stopClock();
    const p = await setUp(), uuid = await start(p, p, await story(p, p, work(4)), { people: 3 });
    // This host dies at part 3, while Claude is answering: it says nothing to anybody, and its lease runs out.
    const c = (await p.t.mutation(i.runs.claimHere, { most: HERE }))!, cloud = calls({ runQuery: p.t.query, runMutation: p.t.mutation } as never);
    let stuck = false;
    before = async (a) => { if (a.part === 3) { stuck = true; await new Promise(() => {}); } };
    const dying = hosted(c, { cloud, gateway: { cloud }, parallel: EACH }, (at) => tools(at));
    await until(() => stuck, true);
    void dying.abandon();
    const paid = steps().filter((s) => !s.endsWith(" 3"));
    before = () => {};
    await p.t.mutation(i.wake.tick, {});
    await pass(30_000);
    expect((await rowOf(p, uuid)).lease).toBe(c.lease);
    await pass(40_000);
    await p.t.mutation(i.wake.tick, {});
    await until(() => over(p, uuid), true);
    const r = await stored(p, p, uuid);
    expect([r.status, r.done]).toEqual(["finished", 3]);
    expect(twice(steps()).filter((s) => paid.includes(s))).toEqual([]);
    expect(asked.filter((a) => a.job === "other" && a.text.includes("The text of the")).length).toBe(1);
    // What the lost one had set aside comes back when its hold runs out.
    await pass(36 * MINUTE, MINUTE);
    await p.t.mutation(i.credits.expireHolds, {});
    await books(p, p, uuid);
  });
  test("again and again ends the test, says so and gives the credit back", async () => {
    stopClock();
    const p = await setUp(), uuid = await start(p, p, await story(p)), attempts: number[] = [];
    for (let n = 0; n < 6; n++) {
      if (!(await p.t.mutation(i.runs.claimHere, { most: HERE }))) break;
      attempts.push((await rowOf(p, uuid)).attempts);
      if (n === 0) await p.t.run(async (c) => { const r = (await c.db.query("runs").withIndex("by_uuid", (q) => q.eq("uuid", uuid)).unique())!, team = (await c.db.get(p.team))!; await c.db.insert("usage", { team: p.team, run: r._id, ref: "u1", model: "claude-opus-5-6", input: 1, output: 1, cacheRead: 0, cacheWrite: 0, customKey: false, cost: 100, charge: 300, at: Date.now() } as never); await c.db.patch(r._id, { charged: 300 }); await c.db.patch(team._id, { balance: team.balance - 300 }); });
      vi.setSystemTime(Date.now() + 61_000);
    }
    const r = await rowOf(p, uuid), team = await p.t.run((c) => c.db.get(p.team));
    // The same count as for the runner.
    expect(attempts).toEqual([1, 2, 3, 4]);
    expect([r.status, r.headline, team!.balance]).toEqual(["failed", "This test stopped: the server playing it broke off several times. Try again, or contact climbOS support. The credits it had used are back.", 500 * DOLLAR]);
  });
});

describe("a test that waits for its owner", () => {
  test("for credit: it gives its place back soon, and goes on after a top-up without asking anything again", async () => {
    stopClock();
    const p = await setUp(12 * CREDIT), uuid = await start(p, p, await story(p, p, work(4, 3000)));
    await until(async () => (await rowOf(p, uuid)).pause === "credit", true);
    await pass(WAITS + 10_000);
    const waiting = await rowOf(p, uuid), before = steps();
    expect([waiting.status, waiting.pause, waiting.lease]).toEqual(["paused", "credit", undefined]);
    // Nobody plays it, however often somebody looks.
    await p.t.mutation(i.wake.tick, {});
    await pass(5000);
    expect([(await rowOf(p, uuid)).status, steps()]).toEqual(["paused", before]);
    const { post } = await import("../convex/credits");
    await p.t.run((c) => post(c, { team: p.team, ref: "top-up", kind: "purchase", amount: 100 * DOLLAR, note: "test" }));
    await p.t.mutation(i.runs.control, { ...p.me, uuid, command: "resume" });
    await until(() => over(p, uuid), true);
    expect((await stored(p, p, uuid)).status).toBe("finished");
    expect(twice(steps())).toEqual([]);
    await books(p, p, uuid);
  });
  test("what they ask for while it is given back isn't lost", async () => {
    stopClock();
    const p = await setUp(), give = async (command: Doc<"runs">["command"]) => { const uuid = crypto.randomUUID(); await row(p, p, { uuid, subject: "story", status: "running", lease: "l", leaseUntil: Date.now() + MINUTE, command, attempts: 1 }); await p.t.mutation(i.runs.letGo, { uuid, lease: "l", paused: true }); const r = await rowOf(p, uuid); return [r.status, r.command]; };
    expect(await give(undefined)).toEqual(["paused", undefined]);
    expect(await give("pause")).toEqual(["paused", undefined]);
    for (const c of ["resume", "finish", "cancel"] as const) expect(await give(c)).toEqual(["queued", c]);
  });
  test("a report asked for in the middle is written from whoever has read a part", async () => {
    let go = () => {};
    const gate = new Promise<void>((open) => { go = open; });
    before = async (a) => { if (a.part === 2) await gate; };
    stopClock();
    const p = await setUp(), uuid = await start(p, p, await story(p, p, work(4)));
    await until(() => asked.some((a) => a.part === 2), true);
    await p.t.mutation(i.runs.control, { ...p.me, uuid, command: "finish" });
    await pass(6000);
    go();
    await until(() => over(p, uuid), true);
    const r = await stored(p, p, uuid);
    expect([r.status, r.done, new Set(r.visits.map((v) => v.leaveReason))]).toEqual(["finished", 3, new Set(["cut_short"])]);
  });
});

test("a stopped test whose files were deleted still gets its report, from what people said", async () => {
  // The last of them never gets through the closing questions.
  before = async (a) => { if (a.tool === "interview" && asked.filter((b) => b.tool === "interview").length === 3) await new Promise(() => {}); };
  stopClock();
  const p = await setUp(), uuid = await start(p, p, await story(p));
  await until(async () => (await rowOf(p, uuid)).done === 2, true);
  await p.t.mutation(i.runs.control, { ...p.me, uuid, command: "cancel" });
  await pass(6000);
  expect((await rowOf(p, uuid)).status).toBe("interrupted");
  await p.t.mutation(i.runs.deleteFiles, { ...p.me, uuid });
  before = () => {};
  await p.t.mutation(i.runs.control, { ...p.me, uuid, command: "finish" });
  await until(() => over(p, uuid), true);
  const r = await stored(p, p, uuid);
  expect([r.status, r.run.analysis!.headline, r.done]).toEqual(["finished", "Fine words", 2]);
});

describe("the other kinds", () => {
  const pictures = async (p: Place, uuid: string) => { const link = await p.t.query(i.runs.image, { ...p.me, uuid, name: "nothing.jpg" }); expect(link).toBeNull(); return (name: string) => p.t.query(i.runs.image, { ...p.me, uuid, name }); };
  const linked = (all = asked) => [...new Set(all.flatMap((a) => [...a.text.matchAll(/"type":"image","source":\{"type":"(\w+)","url":"([^"]+)"/g)].map((m) => m[2]!)))];

  test("a novel's first look: its pictures go to Claude as links that stay the same, and are stored once", async () => {
    const p = await setUp(), looks = [], m = { ...work(2), first: { title: "Salt Road", orders: [1, 2, 3, 4, 5, 6].map((n) => ({ picture: `first-${n}.jpg`, place: n })) } };
    for (const n of [1, 2, 3, 4, 5, 6]) looks.push(await put(p, p, `first-${n}.jpg`, "image/jpeg", picture(n)));
    const s = await story(p, p, m), uuid = await start(p, p, { ...s, files: [...s.files, ...looks] });
    await until(() => over(p, uuid));
    const r = await stored(p, p, uuid), of = await pictures(p, uuid);
    expect(r.status).toBe("finished");
    expect(r.visits.map((v) => v.steps[0]!.screenshot)).toEqual(["first-1.jpg", "first-2.jpg", "first-3.jpg"]);
    expect(linked()).toEqual([await of("first-1.jpg"), await of("first-2.jpg"), await of("first-3.jpg")]);
    // The work itself is no picture, so it is never given out as one.
    expect(await of("material.json")).toBeNull();
    // Its host says which pictures the report shows, so the rest can be deleted with the text (deleting.test.ts).
    expect((await rowOf(p, uuid)).shown).toEqual(["first-1.jpg", "first-2.jpg", "first-3.jpg"]);
    await p.t.mutation(i.runs.deleteFiles, { ...p.me, uuid });
    expect([await of("first-1.jpg"), await of("first-4.jpg")]).toEqual([expect.stringMatching(/^https:/), null]);
    expect(await p.t.run((c) => c.db.query("images").collect())).toEqual([]);
  });
  test("a logo, an idea and a shelf are built from what the subject says and its pictures", async () => {
    const p = await setUp(), logo = await put(p, p, "Our logo (2).png", "image/png", picture(9));
    const look = await start(p, p, { type: "look", title: "Larkfield", files: [logo], fields: { form: "logo", name: "Larkfield" } });
    await until(() => over(p, look));
    const seen = await stored(p, p, look);
    expect([seen.status, seen.run.failure]).toEqual(["finished", undefined]);
    expect(linked()).toHaveLength(1);
    expect(linked()[0]).toBe(await (await pictures(p, look))(seen.visits[0]!.steps[0]!.screenshot));

    asked = [];
    const idea = await start(p, p, { type: "idea", title: "Warm lunch", text: "Someone brings you a warm lunch at your desk every day.", files: [], fields: { form: "idea", about: "lunch on workdays" } });
    await until(() => over(p, idea));
    expect([(await stored(p, p, idea)).status, asked[0]!.text.includes("warm lunch at your desk"), linked()]).toEqual(["finished", true, []]);

    asked = [];
    const subject: Subject = { type: "shelf", title: "Oat Lane", files: [], fields: { form: "packaging", what: "oat drink", price: "$3.20" } }, letter = readShelf(subject).things.find((t) => t.own)!.id;
    for (const n of [1, 2, 3, 4, 5, 6]) subject.files.push(await put(p, p, shelfPicture(n), "image/jpeg", picture(20 + n)));
    subject.files.push(await put(p, p, closePicture(letter, 1), "image/jpeg", picture(40)));
    before = (a) => (a.job === "visitors" && "picked" in a.body.tools[0].input_schema.properties ? { picked: [letter] } : undefined);
    const shelf = await start(p, p, subject), of = await pictures(p, shelf);
    await until(() => over(p, shelf));
    const r = await stored(p, p, shelf);
    expect([r.status, r.run.failure]).toEqual(["finished", undefined]);
    // Each saw the shelf in an order of their own, and the thing they picked up close.
    expect(new Set(linked())).toEqual(new Set(await Promise.all([shelfPicture(1), shelfPicture(2), shelfPicture(3), closePicture(letter, 1)].map(of))));
    expect(asked.find((a) => a.job === "other")!.text).toContain("oat drink");
  });
  test("a picture that is lost ends the test and gives its credit back, and one too big for it is refused before anything is paid", async () => {
    const p = await setUp(), logo = await put(p, p, "logo.png", "image/png", picture(9)), fields = { form: "logo" };
    before = async (a) => { if (a.job === "other") await p.t.run(async (c) => { const f = (await c.db.get(logo.asset as Id<"assets">))!; await c.storage.delete(f.file); }); };
    const lost = await start(p, p, { type: "look", title: "Larkfield", files: [logo], fields });
    await until(() => over(p, lost));
    const r = await rowOf(p, lost), team = await p.t.run((c) => c.db.get(p.team));
    expect([asked.length, r.headline, team!.balance]).toEqual([1, "A picture of this test couldn’t be loaded. The credits it had used are back.", 500 * DOLLAR]);
    const big = await start(p, p, { type: "look", title: "Larkfield", files: [{ ...logo, size: 3_000_001 }], fields });
    await until(() => over(p, big));
    expect([asked.length, (await rowOf(p, big)).headline]).toEqual([1, "logo.png is over 3 MB, so nobody could be shown it."]);
  });
  test("a picture Claude can't fetch, on a developer's own computer, is sent whole", async () => {
    const p = await setUp(), logo = await put(p, p, "logo.png", "image/png", picture(9));
    const query = p.t.query, link = `http://127.0.0.1:9/${logo.asset}`, cloud = calls({ runMutation: p.t.mutation, runQuery: async (f: never, a: Any) => { const url = await query(f, a as never); return typeof url === "string" && url.includes("/api/storage/") ? link : url; } } as never);
    vi.stubGlobal("fetch", async (to: string, init?: RequestInit) => (String(to) === link ? new Response(picture(9)) : outside(to, init)));
    stopClock();
    const uuid = await start(p, p, { type: "look", title: "Larkfield", files: [logo], fields: { form: "logo" } }, { people: 1 }), c = (await p.t.mutation(i.runs.claimHere, { most: HERE }))!;
    const h = hosted(c, { cloud, gateway: { cloud }, parallel: 1, links: true }, (at) => tools(at));
    let done = false;
    void h.done.then(() => { done = true; });
    await until(() => done, true);
    expect(h.engine.run.status).toBe("finished");
    expect(asked.find((a) => a.part === 1)!.text).toContain('"type":"base64"');
    expect(linked()).toEqual([]);
  });
  test("a video, a song and the rest that somebody has to listen to first end before anything is paid while nobody can listen", async () => {
    const p = await setUp();
    for (const type of ["video", "song", "spoken", "audioAd"] as const) {
      const uuid = await start(p, p, { type, title: "Salt Road", files: [], fields: { link: "https://www.youtube.com/watch?v=dQw4w9WgXcQ", seconds: "60" } });
      await until(() => over(p, uuid));
      const r = await stored(p, p, uuid);
      expect([r.status, r.headline, r.charged]).toEqual(["failed", "climbOS can’t listen to anything yet. It cost nothing.", 0]);
    }
    expect(asked).toEqual([]);
  });
});

test("one test's changes reach the database one after the other, and one that failed doesn't hold up the next", async () => {
  // Eight visitors write to the same test and the same team. At once, Convex would refuse most of them time and again.
  let now = 0, top = 0, n = 0;
  const cloud = calls({ runQuery: async () => "address", runMutation: async () => { top = Math.max(top, ++now); await breath(2); now--; if (++n === 3) throw new Error("changed while it was being run"); return n; } } as never), beat = () => cloud("runs.beat", { uuid: "u", lease: "l" }).then(Number, (e: { code: string }) => e.code);
  expect(await Promise.all([beat(), beat(), beat(), cloud("runs.picture", { uuid: "u", lease: "l", name: "n" }), beat()])).toEqual([1, 2, "server", "address", 4]);
  expect(top).toBe(1);
});
test("fifty people with a book of 150,000 words: requests, saves and what is held stay small", async () => {
  const words = Array.from({ length: 150_000 / 15 }, () => LINE).join(""), parts = pieces(sections(words, "novel"), "novel"), book: Material = { v: 1, unit: "words", length: parts.at(-1)!.to, pieces: parts };
  const p = await setUp(100_000 * DOLLAR), subject = await story(p, p, book), last = parts.length, saves: number[] = [];
  stopClock();
  const uuid = await start(p, p, subject, { people: 50, limit: 500 * DOLLAR, setup: { quick: undefined } });
  // Everybody has read all but the last part, with as much to say as people have.
  await p.t.run(async (c) => {
    const r = (await c.db.query("runs").withIndex("by_uuid", (q) => q.eq("uuid", uuid)).unique())!, fresh = newRun(uuid, setupOf(subject, 50));
    for (const v of fresh.visits) {
      const said = (n: number) => ({ ...example.visits[0]!.steps[0]!, index: n - 1, part: n, url: `part:${n}`, pageTitle: `Chapter ${n}`, screenshot: "", act: { ...example.visits[0]!.steps[0]!.act, action: "go_on" as never, leave_reason: "not_leaving" as const, mood: "interested" as const, comment: "I like that nobody asks where the lorry went, because it makes me want to know. ".repeat(2), works: "The yard at night, before anyone is up", want: 4 } });
      await c.db.insert("visits", { run: r._id, visit: v.id, updatedAt: 1, body: JSON.stringify({ ...v, status: { browsing: {} }, steps: Array.from({ length: last - 1 }, (_, n) => said(n + 1)) }) });
    }
  });
  const c = (await p.t.mutation(i.runs.claimHere, { most: HERE }))!, cloud = calls({ runQuery: p.t.query, runMutation: async (f: never, a: Any) => { if ("visits" in a) saves.push(JSON.stringify(a).length); return await p.t.mutation(f, a as never); } } as never);
  vi.useRealTimers();
  before = async () => { await breath(1); };
  const run = hosted(c, { cloud, gateway: { cloud }, parallel: EACH, links: true, second: 0 }, (at) => tools(at));
  await run.done;
  expect(run.engine.run.status).toBe("finished");
  const visits = asked.filter((a) => a.job === "visitors");
  expect(visits).toHaveLength(100);
  // The whole book goes out once with each request, and eight of them are the most there is at once.
  expect(Math.max(...visits.map((a) => a.size))).toBeLessThan(1_100_000);
  expect([most <= EACH, mostBytes < ROOM * 1.5]).toEqual([true, true]);
  // A step stores that person alone, and the test's own body holds neither the book nor anybody's visit.
  expect(Math.max(...saves)).toBeLessThan(120_000);
}, 60_000);
