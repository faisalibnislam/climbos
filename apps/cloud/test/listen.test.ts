// Listening to a film or a recording, clip by clip: nothing is paid twice, nothing is paid for a test that ends there, and no clip stays longer than it is needed. Google is a stand-in.
import { convexTest } from "convex-test";
import { LISTEN_PAUSE, newRun, Stopped, StoppedByOwner, type Run } from "@climbos/engine";
import raw from "@climbos/engine/shared/examples.json" with { type: "json" };
import { stepsFor } from "@climbos/engine/media";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { Id } from "../convex/_generated/dataModel";
import { internal as i } from "../convex/_generated/api";
import { calls } from "../host/calls";
import { listenTo, Turn } from "../host/listen";
import { b64url, DAY, MINUTE, seal, sha256 } from "../convex/lib";
import { books, roomToListen, tryAgain } from "../convex/listen";
import { SEALED_FOR } from "../convex/models";
import { TURN } from "../convex/play";
import { charge, cost, CREDIT, DOLLAR, heldFor, likelyHeard, setAside } from "../convex/money";
import schema from "../convex/schema";
import { eraseRun } from "../convex/teams";
import { PREPARED } from "../convex/uploads";

type Any = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const modules = import.meta.glob("../convex/**/*.ts"), BASE = "https://google.test", KEY = "AIzaSyA-stand-in-that-nobody-has-1234567";
const real = setTimeout, breath = (ms = 0) => new Promise<void>((go) => { real(go, ms); });

// Google and the stored files

type Asked = { clip: string; seconds: number; text: string; body: Any };
let claude: string[] = [], asked: Asked[] = [], strange: string[] = [], files = new Map<string, Uint8Array>(), at = new Map<string, string>(), now = { asking: 0, sending: 0 }, most = { asking: 0, sending: 0 };
/** Answers in place of the usual one, or waits first. */
let before: (a: Asked) => Promise<Response | void> | Response | void = () => {};
const hash = async (bytes: Uint8Array) => btoa(String.fromCharCode(...new Uint8Array(await crypto.subtle.digest("SHA-256", bytes as Uint8Array<ArrayBuffer>))));
const usage = { total_input_tokens: 9000, total_output_tokens: 1000, total_tokens: 10_000 }, PRICE = 9000 * 1.5 + 1000 * 7.5, /** What ten minutes of an hour of film are booked at when no answer came. */ FILM = cost("gemini-3.8-flash", likelyHeard(600, "video", 3600), Date.UTC(2027, 0, 11));
/** One moment for each step it was told of. */
const answer = (a: Asked, more: Any = {}) => { const steps = [.../in seconds: (.+?)\. Give/.exec(a.text)![1]!.matchAll(/([\d.]+) to ([\d.]+)/g)].map((m) => [Number(m[1]), Number(m[2])]); return Response.json({ status: "completed", usage, steps: [{ type: "model_output", content: [{ type: "text", text: JSON.stringify({ language: "en", moments: steps.map(([from, to]) => ({ from, to, said: `${a.clip} at ${from}`, seen: `Picture of ${a.clip}`, heard: "A guitar", energy: 3, change: "" })) }) }] }], ...more }); };
const blocked = (code: string) => Response.json({ error: { code } }, { status: 400 });
async function outside(to: string | URL | Request, init: RequestInit = {}): Promise<Response> {
  const url = String(to), method = init.method ?? "GET";
  init.signal?.throwIfAborted();
  if (url.startsWith("https://api.anthropic.com/")) { claude.push(String(init.body)); return Response.json({ type: "error", error: { type: "invalid_request_error", message: "no" } }, { status: 400 }); }
  const file = /^https:\/\/some-deployment\.convex\.cloud\/api\/storage\/(.+)$/.exec(url), kept = file && files.get(decodeURIComponent(file[1]!));
  if (kept) return new Response(kept as Uint8Array<ArrayBuffer>);
  if (url === `${BASE}/upload/v1beta/files`) return new Response("{}", { headers: { "x-goog-upload-url": `${BASE}/up` } });
  if (url === `${BASE}/up`) {
    most.sending = Math.max(most.sending, ++now.sending); await breath(2); now.sending--;
    const id = `files/f${at.size + 1}`; at.set(id, new TextDecoder().decode(init.body as ArrayBuffer));
    return Response.json({ file: { name: id, uri: `${BASE}/v1beta/${id}`, state: "ACTIVE" } });
  }
  if (method === "DELETE" && url.startsWith(`${BASE}/v1beta/files/`)) { at.set(url.slice(`${BASE}/v1beta/`.length), ""); return new Response("{}"); }
  if (url === `${BASE}/v1beta/interactions`) {
    const body = JSON.parse(String(init.body)) as Any, uri = String(body.input[0].uri), text = String(body.input[1].text), p = body.input[0].processing;
    const a: Asked = { clip: at.get(uri.replace(`${BASE}/v1beta/`, "")) ?? `${uri.split("v=")[1]} ${p.start_offset}-${p.end_offset}`, seconds: Number(/it is ([\d.]+) seconds long/.exec(text)![1]), text, body };
    asked.push(a); most.asking = Math.max(most.asking, ++now.asking);
    const stopped = new Promise<never>((_, no) => init.signal?.addEventListener("abort", () => no(init.signal!.reason)));
    try { return (await Promise.race([Promise.resolve(before(a)), stopped])) ?? answer(a); } finally { now.asking--; }
  }
  strange.push(url);
  return new Response("{}", { status: 404 });
}
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: Date.UTC(2027, 0, 11, 9) });
  Object.assign(process.env, { MAIL: "off", SEAL_KEY: b64url(new Uint8Array(32).fill(7)), SITE_URL: "https://climbos.test" });
  claude = [];
  [asked, strange, files, at, now, most, before] = [[], [], new Map(), new Map(), { asking: 0, sending: 0 }, { asking: 0, sending: 0 }, () => {}];
  vi.stubGlobal("fetch", outside); vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); expect(strange).toEqual([]); });

// A team, its files and its tests

type T = ReturnType<typeof convexTest>;
async function setUp(balance = 5000 * CREDIT, listen: object = {}) {
  const t = convexTest(schema, modules), key = { sealed: await seal(KEY, "climbos:listening"), tail: "4567", addedAt: 1 };
  const ids = await t.run(async (c) => {
    const user = await c.db.insert("users", { email: "ann@x.test", name: "Ann", staff: false, recovery: [], createdAt: 1 });
    const team = await c.db.insert("teams", { name: "Team", owner: user, balance, held: 0, defaults: { spendLimit: 50 * DOLLAR, visitorCount: 10, parallel: 2 }, updatedAt: 1, createdAt: 1 });
    await c.db.insert("ledger", { team, ref: "g", kind: "grant", amount: balance, note: "", at: 1 });
    await c.db.insert("settings", { by: user, updatedAt: 1, listen: { key, ...listen } });
    return { user, team };
  });
  return { t, ...ids };
}
type Place = Awaited<ReturnType<typeof setUp>>;
type File = { asset: string; name: string; mime: string; size: number };
async function put(p: Place, name: string, mime: string, what: string): Promise<File> {
  const bytes = new TextEncoder().encode(what);
  files.set(await hash(bytes), bytes);
  return { asset: await p.t.run(async (c) => c.db.insert("assets", { team: p.team, file: await c.storage.store(new Blob([bytes], { type: mime })), name, mime, size: bytes.byteLength, by: p.user, at: Date.now(), linked: true })), name, mime, size: bytes.byteLength };
}
/** What the form stores of something `seconds` long. `name` goes into its clips, so the answers say whose they are. */
async function made(p: Place, name: string, type: string, seconds: number, more: Any = {}): Promise<File[]> {
  const video = type === "video", mime = video ? "video/mp4" : "audio/webm", clips = Array.from({ length: Math.ceil(seconds / 600) }, (_, n) => ({ name: `clip-${n + 1}.${video ? "mp4" : "webm"}`, from: n * 600, to: Math.min(seconds, (n + 1) * 600) })), stills = video ? stepsFor(seconds, []).map(([at], n) => ({ name: `still-${n + 1}.jpg`, at })) : [];
  const json = { v: 1, seconds, clips, stills, measured: { loudness: Array(Math.ceil(seconds)).fill(0.5), quiet: [], bpm: null }, ...more };
  return [await put(p, "prepared.json", PREPARED, JSON.stringify({ ...json, name })), ...(await Promise.all([...clips.map((c, n) => put(p, c.name, mime, `${name} ${n + 1}`)), ...stills.map((s) => put(p, s.name, "image/jpeg", `${name} ${s.name}`))]))];
}
async function addRun(p: Place, uuid: string, type: string, list: File[], fields: Record<string, string> = {}, more: object = {}) {
  const run = { setup: { subject: { type, title: "Salt Road", files: list, fields } } } as unknown as Run;
  await p.t.run(async (c) => { const id = await c.db.insert("runs", { team: p.team, by: p.user, uuid, lease: `L-${uuid}`, host: "Salt Road", place: "cloud", source: "web", subject: type, body: JSON.stringify(run), status: "running", visitors: 5, done: 0, charged: 0, held: 0, limit: 50 * DOLLAR, attempts: 1, date: Date.now(), updatedAt: Date.now(), ...more } as never) as Id<"runs">; for (const f of list) await c.db.insert("runAssets", { run: id, asset: f.asset as Id<"assets"> }); });
  return { uuid, run };
}
type Test = Awaited<ReturnType<typeof addRun>>;
const listen = (p: Place, a: Test, signal = new AbortController().signal, said: string[] = [], lease = `L-${a.uuid}`, turn = new Turn(), rests: (ms: number) => void = () => {}) => {
  const ctx = { runQuery: p.t.query, runMutation: p.t.mutation } as never, cloud = calls(ctx);
  const download = async (asset: string) => { const url = await cloud("runs.asset", { uuid: a.uuid, lease, asset }); const r = url ? await fetch(url) : null; return r?.ok ? new Uint8Array(await r.arrayBuffer()) : null; };
  return listenTo({ cloud, books: books(ctx), uuid: a.uuid, lease, turn, base: BASE, pause: (ms) => { rests(ms); return breath(1); } }, a.run, download, signal, (s) => { said.push(s); });
};
const why = async (work: Promise<unknown>) => await work.then(() => "it worked", (e: Error) => e.message);
const all = <N extends "usage" | "holds" | "heard" | "assets">(p: Place, table: N) => p.t.run((c) => c.db.query(table).collect());
const runOf = (p: Place, uuid: string) => p.t.run(async (c) => (await c.db.query("runs").withIndex("by_uuid", (q) => q.eq("uuid", uuid)).unique())!);
const stored = (p: Place) => p.t.run(async (c) => (await c.db.system.query("_storage").collect()).length);
/** The balance is what came in less what was charged, and nothing is set aside any more. */
async function balanced(p: Place, charged: number) {
  const team = await p.t.run(async (c) => (await c.db.get(p.team))!), rows = await all(p, "usage");
  expect([(await all(p, "ledger" as never) as Any[]).reduce((n, l) => n + l.amount, 0) - team.balance, rows.reduce((n, u) => n + u.charge, 0), team.held, (await all(p, "holds")).length]).toEqual([charged, charged, 0, 0]);
}

describe("something that is listened to", () => {
  test("a film without sound is only watched, and its report will know", async () => {
    const p = await setUp(), said: string[] = [], list = await made(p, "Film", "video", 20, { measured: { loudness: [], quiet: [], bpm: null } }), m = await listen(p, await addRun(p, "u1", "video", list), undefined, said);
    expect(said).toEqual(["Watching it"]); expect(m.soundless).toBe(true); expect(m.pieces[0]!.heard).toBe("It has no sound.");
    const loud = await listen(p, await addRun(p, "u2", "video", await made(p, "Other", "video", 20)));
    expect(loud).not.toHaveProperty("soundless");
  });
  test("becomes parts with their stills, is paid for once, and its clip goes", async () => {
    const p = await setUp(), list = await made(p, "Film", "video", 20), a = await addRun(p, "u1", "video", list), said: string[] = [], had = await stored(p);
    const m = await listen(p, a, undefined, said);
    expect(m).toMatchObject({ v: 1, unit: "seconds", length: 20, language: "en" }); expect(m.pieces).toHaveLength(4);
    expect(m.pieces[1]).toMatchObject({ from: 3, to: 8, text: "On screen: Picture of Film 1\nWords: “Film 1 at 3”", stills: [list.find((f) => f.name === "still-2.jpg")!.asset] });
    expect(m).not.toHaveProperty("wordless"); expect(said).toEqual(["Watching and listening to it"]);
    expect(asked[0]!.body.input[0]).toMatchObject({ mime_type: "video/mp4", resolution: "low", processing: { fps: 10 } });
    await balanced(p, charge(PRICE)); expect([...at.values()]).toEqual([""]);
    // The clip is gone from storage. Its row stays, so the test still knows that it had one.
    expect(await stored(p)).toBe(had - 1); expect(await all(p, "assets")).toHaveLength(list.length);
    // Again, for the same test or a new one of the same film: the same parts to the letter, and nobody is asked.
    const again = await addRun(p, "u2", "video", list);
    expect(JSON.stringify(await listen(p, a))).toBe(JSON.stringify(m)); expect(JSON.stringify(await listen(p, again))).toBe(JSON.stringify(m));
    expect(asked).toHaveLength(1); await balanced(p, charge(PRICE)); expect((await runOf(p, "u2")).charged).toBe(0);
  });
  test("for an hour: three clips at once, one in memory at a time, and every time counts from the beginning", async () => {
    before = async () => { await breath(10); };
    const p = await setUp(), a = await addRun(p, "u1", "video", await made(p, "Film", "video", 3600)), said: string[] = [], m = await listen(p, a, undefined, said);
    expect([asked.length, most.asking, most.sending]).toEqual([6, 3, 1]);
    expect(asked.map((x) => x.seconds)).toEqual(Array(6).fill(600)); expect(asked[0]!.body.input[0]).toMatchObject({ processing: { fps: 1 } }); expect(asked[0]!.body.input[0]).not.toHaveProperty("resolution");
    expect(m.pieces.at(-1)!.to).toBe(3600); expect(m.pieces.map((x) => x.from)).toEqual(stepsFor(3600, []).map(([from]) => from));
    expect(m.pieces.at(-1)!.text).toContain("Film 6 at"); expect(m.pieces.find((x) => x.from >= 1800)!.text).toMatch(/Film 4 at/);
    expect(said.at(-1)).toBe("Watching and listening to it: 5 of 6 parts done"); await balanced(p, 6 * charge(PRICE));
  });
  test("sound alone has no pictures, and its first look names the stored ones", async () => {
    const p = await setUp(), list = await made(p, "Tune", "song", 60, { first: { title: "Salt", orders: [{ picture: "first-1.jpg", place: 2 }] } }), first = await put(p, "first-1.jpg", "image/jpeg", "look"), said: string[] = [];
    const m = await listen(p, await addRun(p, "u1", "song", [...list, first]), undefined, said);
    expect(m.pieces.every((x) => !x.stills)).toBe(true); expect(m.first).toEqual({ title: "Salt", orders: [{ picture: first.asset, place: 2 }] }); expect(said).toEqual(["Listening to it"]);
  });
  test("whose lyrics are refused goes on without them, and says so", async () => {
    before = (a) => (a.text.includes("said: word for word") ? blocked("recitation") : undefined);
    const p = await setUp(), a = await addRun(p, "u1", "song", await made(p, "Tune", "song", 60)), m = await listen(p, a);
    expect(m.wordless).toBe(true); expect(m.pieces.some((x) => x.text.includes("Words:"))).toBe(false); expect((await listen(p, a)).wordless).toBe(true);
  });
  test("that a Mac wrote the words of is only described, and never loses them to a service that adds its own", async () => {
    const words = [{ from: 0.2, to: 2.6, text: "Good morning." }, { from: 9, to: 11, text: "Water them." }], p = await setUp(), list = await made(p, "Film", "video", 20, { words, language: "en-GB" }), a = await addRun(p, "u1", "video", list), m = await listen(p, a);
    expect(asked[0]!.text).toContain("- said: leave this empty."); expect(asked[0]!.text).not.toContain("word for word what is said");
    expect(m.pieces.map((x) => /Words: .+/.exec(x.text)?.[0])).toEqual(["Words: “Good morning.”", undefined, "Words: “Water them.”", undefined]);
    expect(m.language).toBe("en-GB"); expect(m).not.toHaveProperty("wordless");
    // The same clip without those words: nobody is paid to listen again, so the report says that they are missing.
    const bare = await put(p, "prepared.json", PREPARED, JSON.stringify({ ...JSON.parse(new TextDecoder().decode([...files.values()].find((f) => new TextDecoder().decode(f).startsWith('{"v":1'))!)), words: undefined, language: undefined }));
    expect((await listen(p, await addRun(p, "u2", "video", [bare, ...list.slice(1)]))).wordless).toBe(true); expect(asked).toHaveLength(1);
  });
  test("two versions are described apart", async () => {
    const p = await setUp(), one = await addRun(p, "u1", "song", await made(p, "First", "song", 60)), two = await addRun(p, "u2", "song", await made(p, "Second", "song", 60));
    const [a, b] = await Promise.all([listen(p, one), listen(p, two)]);
    expect(a.pieces[0]!.text).toContain("First 1"); expect(b.pieces[0]!.text).toContain("Second 1"); expect(asked).toHaveLength(2); await balanced(p, 2 * charge(PRICE));
  });
  test("by several groups at once is listened to and paid for once: the others wait for it", async () => {
    let go = () => {}; before = () => new Promise<void>((ok) => { go = ok; });
    const p = await setUp(), list = await made(p, "Film", "video", 20), tests = await Promise.all(["u1", "u2", "u3"].map((u) => addRun(p, u, "video", list))), running = tests.map((a) => listen(p, a));
    while (!asked.length) await breath(2);
    await breath(30); go();
    const got = await Promise.all(running);
    expect(asked).toHaveLength(1); expect(new Set(got.map((m) => JSON.stringify(m))).size).toBe(1); await balanced(p, charge(PRICE));
  });
});

/** A test in the line, as New test starts it, with Claude's key too. */
async function inLine(p: Place, uuid: string, list: File[], fields: Record<string, string> = {}) {
  const setup = { ...(raw as unknown as { run: Run }).run.setup, url: "https://scene.climbos.invalid/", quick: undefined, confirm: undefined, subject: { type: "video", title: "Salt Road", files: list, fields: { form: "youtube", ...fields } } } as unknown as Run["setup"];
  await addRun(p, uuid, "video", list, fields, { lease: undefined, status: "queued", attempts: 0, body: JSON.stringify({ ...newRun(uuid, setup), visits: [] }) });
  await p.t.run(async (c) => { const row = (await c.db.query("settings").first())!; await c.db.patch(row._id, { key: { sealed: await seal("sk-ant-a-stand-in", SEALED_FOR), tail: "d-in", addedAt: 1 } }); });
}
test("played by an action: the listening is on screen as it goes, and whoever writes the answer key reads the beginning, with what is heard", async () => {
  vi.stubEnv("GOOGLE_AI_BASE_URL", BASE);
  const p = await setUp(), stages: string[] = []; before = async () => { await breath(30); stages.push((await runOf(p, "u1")).stage ?? ""); };
  await inLine(p, "u1", await made(p, "Film", "video", 60));
  await p.t.action(i.play.look, {});
  expect(stages).toEqual(["Watching and listening to it"]); expect(asked).toHaveLength(1);
  // This Claude refuses everything, so the test ends there. It had listened by then, which it did pay for.
  expect(claude[0]).toContain("Film 1 at 0"); expect(claude[0]).toContain("A guitar"); expect(claude.join()).not.toContain("Film 1 at 48");
  for (let n = 0; n < 4; n++) { await breath(5); await p.t.finishInProgressScheduledFunctions(); }
  await balanced(p, charge(PRICE)); vi.unstubAllEnvs();
});

describe("a restart", () => {
  test("between two clips pays for neither again", async () => {
    const p = await setUp(), a = await addRun(p, "u1", "spoken", await made(p, "Talk", "spoken", 1500)), stop = new AbortController();
    before = (x) => (x.clip === "Talk 3" ? new Promise<void>(() => {}) : undefined);
    const dying = why(listen(p, a, stop.signal));
    while ((await all(p, "usage")).length < 2) await breath(2);
    stop.abort(new Error("Handed over")); expect(await dying).toBe("Handed over");
    // What it had paid stays paid: the test isn't over. What it had set aside is free again, and nothing of it is left at Google.
    await balanced(p, 2 * charge(PRICE)); expect([...at.values()]).toEqual(["", "", ""]);
    await p.t.run(async (c) => { const r = (await c.db.query("runs").first())!; await c.db.patch(r._id, { lease: "L2" }); });
    before = () => {}; asked = [];
    const m = await listen(p, a, undefined, [], "L2");
    expect(asked.map((x) => x.clip)).toEqual(["Talk 3"]); expect(m.pieces.at(-1)!.to).toBe(1500); await balanced(p, 3 * charge(PRICE));
  });
  test("of a host that died goes on at once, with what that one had set aside, and its requests are climbOS's to pay", async () => {
    // Enough for the film once, and not for what the dead one holds beside it.
    const p = await setUp(600 * CREDIT), a = await addRun(p, "u1", "video", await made(p, "Film", "video", 3600)); before = () => new Promise<void>(() => {});
    void listen(p, a).catch(() => {}); while (asked.length < 3) await breath(2);
    vi.setSystemTime(Date.now() + MINUTE); await p.t.run(async (c) => { const r = (await c.db.query("runs").first())!; await c.db.patch(r._id, { lease: "L2" }); });
    before = () => {};
    expect((await listen(p, a, undefined, [], "L2")).length).toBe(3600);
    expect((await all(p, "usage")).filter((u) => u.lost).map((u) => [u.charge, u.cost])).toEqual(Array(3).fill([0, FILM])); await balanced(p, 6 * charge(PRICE));
  });
  test("lets an answer that still comes to the dead one pass: it is in the books already", async () => {
    let go = () => {}, n = 0; before = () => (n++ ? undefined : new Promise<void>((ok) => { go = ok; }));
    const p = await setUp(), a = await addRun(p, "u1", "song", await made(p, "Tune", "song", 60)), dead = why(listen(p, a));
    while (!asked.length) await breath(2);
    vi.setSystemTime(Date.now() + MINUTE); await listen(p, a); go(); await dead;
    expect((await all(p, "usage")).map((u) => [u.charge, u.lost ?? false])).toEqual([[0, true], [charge(PRICE), false]]); await balanced(p, charge(PRICE));
  });
  test("that nobody comes back for: its request is booked when what was set aside runs out", async () => {
    before = () => new Promise<void>(() => {}); const p = await setUp(), a = await addRun(p, "u1", "song", await made(p, "Tune", "song", 60)); void listen(p, a).catch(() => {}); while (!asked.length) await breath(2);
    vi.setSystemTime(Date.now() + 36 * MINUTE); await p.t.mutation(i.credits.expireHolds, {});
    expect((await all(p, "usage")).map((u) => [u.charge, u.lost])).toEqual([[0, true]]); await balanced(p, 0);
  });
});

/** Stops every clock, and lets this many minutes pass a little at a time. */
const stopClock = () => { vi.useRealTimers(); vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout", "setInterval", "clearInterval"], now: Date.UTC(2027, 0, 11, 9) }); vi.stubEnv("GOOGLE_AI_BASE_URL", BASE); };
const pass = async (minutes: number) => { for (let n = 0; n < minutes * 12; n++) { await vi.advanceTimersByTimeAsync(5000); await breath(); } };
const goOn = async (p: Place) => { vi.useRealTimers(); for (let n = 0; n < 4; n++) { await breath(5); await p.t.finishInProgressScheduledFunctions(); } vi.unstubAllEnvs(); };

describe("a turn that ends while it listens", () => {
  test("waits for what Google is at, keeps it, and begins nothing new", async () => {
    const go: (() => void)[] = []; before = () => new Promise<void>((ok) => { go.push(ok); });
    const p = await setUp(), a = await addRun(p, "u1", "spoken", await made(p, "Talk", "spoken", 3000)), turn = new Turn(), stop = new AbortController(), work = why(listen(p, a, stop.signal, [], undefined, turn));
    while (go.length < 3) await breath(2);
    let landed = false; const land = turn.land(10_000).then(() => { landed = true; });
    await breath(20); expect(landed).toBe(false); go.forEach((g) => g()); await land;
    stop.abort(new Error("Handed over")); expect(await work).toBe("Handed over");
    expect(asked).toHaveLength(3); expect((await all(p, "usage")).map((u) => u.lost ?? false)).toEqual([false, false, false]); await balanced(p, 3 * charge(PRICE));
    before = () => {}; await listen(p, a); expect(asked).toHaveLength(5);
  });
  test("asks for no second answer when the first is no use", async () => {
    let go = () => {}; before = (x) => new Promise<Response>((ok) => { go = () => ok(answer(x, { status: "incomplete" })); });
    const p = await setUp(), a = await addRun(p, "u1", "song", await made(p, "Tune", "song", 60)), turn = new Turn(), stop = new AbortController(), work = why(listen(p, a, stop.signal, [], undefined, turn));
    while (!asked.length) await breath(2);
    const land = turn.land(10_000); go(); await land; stop.abort(new Error("Handed over")); await work;
    expect(asked).toHaveLength(1); expect((await all(p, "usage")).map((u) => [u.cost, u.lost])).toEqual([[PRICE, true]]);
  });
  test("Google never answers: three tries in all, each in the books, then the test ends", async () => {
    stopClock(); before = () => new Promise<void>(() => {});
    const p = await setUp(); await inLine(p, "u1", [], { link: "https://www.youtube.com/watch?v=dQw4w9WgXcQ", seconds: "60" });
    await p.t.mutation(i.wake.tick, {}); await pass(17);
    const r = await runOf(p, "u1");
    expect([r.status, r.headline, r.charged, asked.length]).toEqual(["failed", "Listening took too long, three times in a row. Try another file, or this one again later. It cost nothing.", 0, 3]);
    expect((await all(p, "usage")).map((u) => [u.charge, u.lost, u.cost > 0])).toEqual(Array(3).fill([0, true, true])); await balanced(p, 0);
    await goOn(p);
  }, 60_000);
  test("an action whose turn is over in the middle of an answer waits for it, so nobody asks a third time", async () => {
    stopClock(); const times = new Map<string, number>(), from = Date.now(); let last = 0;
    // The first try at each clip gets no answer, and the second takes nearly as long as it may: the last three come after the turn is over.
    before = async (a) => { const n = (times.get(a.clip) ?? 0) + 1; times.set(a.clip, n); await new Promise<void>((go) => { if (n > 1) setTimeout(go, 4.9 * MINUTE); }); last = Date.now() - from; };
    const p = await setUp(); await inLine(p, "u1", [], { link: "https://www.youtube.com/watch?v=dQw4w9WgXcQ", seconds: "3600" }); await p.t.mutation(i.wake.tick, {});
    await pass(22); expect(last).toBeGreaterThan(TURN); expect([...times.values()]).toEqual(Array(6).fill(2));
    expect((await all(p, "usage")).filter((u) => u.job === "listen").map((u) => u.lost ?? false).sort()).toEqual([...Array(6).fill(false), ...Array(6).fill(true)]); await balanced(p, 6 * charge(PRICE)); expect(claude.length).toBeGreaterThan(0);
    await goOn(p);
  }, 60_000);
  test("the tries of one test are counted from host to host, and later another test begins anew", async () => {
    before = () => new Promise<void>(() => {}); const p = await setUp(), list = await made(p, "Tune", "song", 60), a = await addRun(p, "u1", "song", list);
    for (let n = 1; n <= 3; n++) { const stop = new AbortController(), w = why(listen(p, a, stop.signal)); while (asked.length < n) await breath(2); stop.abort(new Error("Handed over")); await w; }
    expect(await why(listen(p, a))).toMatch(/^Listening took too long, three times in a row\./); expect(asked).toHaveLength(3); await balanced(p, 0);
    vi.setSystemTime(Date.now() + 61 * MINUTE); before = () => {}; expect((await listen(p, await addRun(p, "u2", "song", list))).length).toBe(60);
  });
});

describe("a team without room for all of it", () => {
  test("has its test wait, as for Claude, and it goes on with what is kept once there are credits", async () => {
    vi.stubEnv("GOOGLE_AI_BASE_URL", BASE);
    const p = await setUp(10 * CREDIT); await inLine(p, "u1", await made(p, "Film", "video", 1200)); void p.t.action(i.play.look, {}).catch(() => {});
    while ((await runOf(p, "u1")).status !== "paused") await breath(5);
    expect([(await runOf(p, "u1")).pause, asked.length]).toEqual(["credit", 0]); expect(await all(p, "heard")).toEqual([]);
    await p.t.run(async (c) => { await c.db.insert("ledger", { team: p.team, ref: "g2", kind: "grant", amount: 1000 * CREDIT, note: "", at: 2 }); await c.db.patch(p.team, { balance: 1010 * CREDIT }); const r = (await c.db.query("runs").first())!; await c.db.patch(r._id, { command: "resume" }); });
    while ((await runOf(p, "u1")).status !== "failed") await breath(20);
    expect(asked).toHaveLength(2); expect(claude.length).toBeGreaterThan(0);
    for (let n = 0; n < 4; n++) { await breath(5); await p.t.finishInProgressScheduledFunctions(); } await balanced(p, 2 * charge(PRICE)); vi.unstubAllEnvs();
  }, 20_000);
  test("has it wait at its own limit too", async () => {
    const p = await setUp(), a = await addRun(p, "u1", "video", await made(p, "Film", "video", 3600), {}, { limit: 100 * CREDIT }), e = await listen(p, a).then(() => null, (x: { needs?: string }) => x);
    expect(e?.needs).toBe("limit"); expect(asked).toEqual([]); await balanced(p, 0);
  });
});

describe("a test that was listened to already", () => {
  const LINK = { link: "https://youtu.be/dQw4w9WgXcQ", seconds: "60" };
  const change = (p: Place, listen: object) => p.t.run(async (c) => { const s = (await c.db.query("settings").first())!; await c.db.patch(s._id, { listen: { ...s.listen, ...listen } } as never); });
  test("goes on when links are turned off or the key is taken away", async () => {
    const p = await setUp(), a = await addRun(p, "u1", "video", [], LINK); await listen(p, a); await change(p, { links: false, key: undefined });
    expect((await listen(p, a)).length).toBe(60); await balanced(p, charge(PRICE));
  });
  test("tries again when a file or the cloud is away for a moment", async () => {
    const p = await setUp(), a = await addRun(p, "u1", "song", await made(p, "Tune", "song", 60)), was = fetch, m = await listen(p, a); let n = 0, k = 0;
    vi.stubGlobal("fetch", async (u: string, o?: RequestInit) => (u.includes("/api/storage/") && n++ < 2 ? new Response("", { status: 503 }) : was(u, o)));
    const mutation = p.t.mutation.bind(p.t); p.t.mutation = (async (f: never, x: { key?: string }) => { if (x.key && k++ < 2) throw new Error("away"); return await mutation(f, x as never); }) as never;
    expect(await listen(p, a)).toEqual(m); expect([n, k]).toEqual([3, 3]);
  });
  test("whose file can't be had at all doesn't say that it cost nothing", async () => {
    const p = await setUp(), a = await addRun(p, "u1", "song", await made(p, "Tune", "song", 60)); await listen(p, a);
    const was = fetch; vi.stubGlobal("fetch", async (u: string, o?: RequestInit) => (u.includes("/api/storage/") ? new Response("", { status: 503 }) : was(u, o)));
    // The cloud knows these words as climbOS's own fault, gives everything back and says so itself.
    expect(await why(listen(p, a))).toBe("The work of this test couldn’t be loaded."); expect((await runOf(p, "u1")).charged).toBe(charge(PRICE));
  });
  test("says that it cost nothing only when that is so", async () => {
    const p = await setUp(), a = await addRun(p, "u1", "song", await made(p, "Tune", "song", 60)); before = () => blocked("jailbreak");
    await p.t.mutation(i.credits.reserve, { by: { lease: "L-u1" }, run: "u1", ref: "c1", model: "claude-opus-5-6", estimate: 1000, pastLimit: false, job: "visitors" }); await p.t.mutation(i.credits.settle, { ref: "c1", model: "claude-opus-5-6", usage: { input: 1000, output: 100, cacheRead: 0, cacheWrite: 0 } });
    expect(await why(listen(p, a))).toBe("This can’t be tested: the service that listens to it declined what is in it.");
  });
  test("gets its credits back once, however often it ends", async () => {
    const p = await setUp(), a = await addRun(p, "u1", "video", await made(p, "Film", "video", 600)); await listen(p, a);
    await p.t.mutation(i.runs.save, { uuid: "u1", by: { lease: "L-u1" }, body: JSON.stringify({ failure: "climbOS can’t reach Claude right now." }), status: "interrupted", headline: "climbOS can’t reach Claude right now.", visits: [] } as never);
    const whole = async () => (await p.t.run(async (c) => (await c.db.get(p.team))!)).balance; expect(await whole()).toBe(5000 * CREDIT);
    // Asked to go on a month later, when what was written down is gone, and the clip with it.
    vi.setSystemTime(Date.now() + 31 * DAY); await p.t.mutation(i.listen.forget, {}); await p.t.run(async (c) => { const r = (await c.db.query("runs").first())!; await c.db.patch(r._id, { lease: "L2", status: "running" }); });
    expect(await why(listen(p, a, undefined, [], "L2"))).toMatch(/isn’t kept any more/); expect(await whole()).toBe(5000 * CREDIT);
  });
});

describe("a clip that can't be described", () => {
  test("is known for a day, so nobody pays for it again", async () => {
    const p = await setUp(), list = await made(p, "Film", "video", 600); before = (a) => answer(a, { status: "incomplete" });
    const first = await why(listen(p, await addRun(p, "u1", "video", list))); expect(asked).toHaveLength(2);
    for (const u of ["u2", "u3"]) expect(await why(listen(p, await addRun(p, u, "video", list)))).toBe(first);
    expect(asked).toHaveLength(2); await balanced(p, 0);
    vi.setSystemTime(Date.now() + DAY + 1); before = () => {}; expect((await listen(p, await addRun(p, "u4", "video", list))).length).toBe(600);
  });
  test("a video that wasn't public yet may be tried at once", async () => {
    const p = await setUp(), LINK = { link: "https://youtu.be/dQw4w9WgXcQ", seconds: "60" }; before = () => Response.json({ error: { code: "permission_denied" } }, { status: 403 });
    expect(await why(listen(p, await addRun(p, "u1", "video", [], LINK)))).toMatch(/public/); before = () => {}; expect((await listen(p, await addRun(p, "u2", "video", [], LINK))).length).toBe(60);
  });
});

describe("a test that ends there", () => {
  test("because one clip is refused: a plain sentence, and all of its credit back", async () => {
    before = async (a) => { if (a.clip === "Film 3") return blocked("prohibited_content"); await breath(20); };
    const p = await setUp(), a = await addRun(p, "u1", "video", await made(p, "Film", "video", 3000)), said = await why(listen(p, a));
    expect(said).toBe("This can’t be tested: the service that listens to it declined what is in it. It cost nothing."); expect(said).not.toMatch(/google|gemini/i);
    await balanced(p, 0); expect(await runOf(p, "u1")).toMatchObject({ charged: 0, held: 0 });
    // What was answered cost climbOS its price, and stands in its books. Nothing new was begun after the refusal.
    const rows = await all(p, "usage"); expect(rows.map((u) => [u.cost, u.lost])).toEqual([[PRICE, true], [PRICE, true]]); expect(asked).toHaveLength(3); expect(at.size).toBe([...at.values()].filter((x) => x === "").length);
  });
  test("because no answer fits: both are climbOS's to pay", async () => {
    before = (a) => answer(a, { status: "incomplete" });
    const p = await setUp(), a = await addRun(p, "u1", "song", await made(p, "Tune", "song", 60));
    expect(await why(listen(p, a))).toMatch(/^Listening didn’t work.+It cost nothing\.$/); await balanced(p, 0);
    expect((await all(p, "usage")).map((u) => [u.cost, u.lost])).toEqual([[2 * PRICE, true]]);
  });
  test("because climbOS's limit for the month is reached", async () => {
    const p = await setUp(undefined, { monthLimit: DOLLAR }), film = await made(p, "Film", "video", 3600);
    expect(await why(listen(p, await addRun(p, "u1", "video", film)))).toBe("climbOS can’t listen to more videos and recordings this month. Other tests go on as usual. It cost nothing.");
    expect(asked).toEqual([]);
  });
  test("because nobody can listen yet, or its clip is gone", async () => {
    const p = await setUp(undefined, { key: undefined }), list = await made(p, "Tune", "song", 60);
    expect(await why(listen(p, await addRun(p, "u1", "song", list)))).toBe("climbOS can’t listen to anything yet. It cost nothing.");
    const q = await setUp(), gone = await made(q, "Tune", "song", 60); await q.t.run(async (c) => { const f = (await c.db.get(gone[1]!.asset as Id<"assets">))!; await c.storage.delete(f.file); });
    expect(await why(listen(q, await addRun(q, "u1", "song", gone)))).toBe("The file of this test isn’t kept any more. Add it again to test it. It cost nothing."); await balanced(q, 0);
  });
});

describe("a YouTube link", () => {
  const link = { link: "https://www.youtube.com/watch?v=dQw4w9WgXcQ", seconds: "900" };
  test("is watched where it is, stretch by stretch, without stills or anything measured", async () => {
    const p = await setUp(), a = await addRun(p, "u1", "video", [], link), m = await listen(p, a);
    expect(asked.map((x) => x.clip).sort()).toEqual(["dQw4w9WgXcQ 0s-600s", "dQw4w9WgXcQ 600s-900s"]); expect(at.size).toBe(0);
    expect(m.length).toBe(900); expect(m.pieces.every((x) => !x.stills && !x.heard?.includes("Loudness"))).toBe(true); await balanced(p, 2 * charge(PRICE));
    await listen(p, await addRun(p, "u2", "video", [], link)); expect(asked).toHaveLength(2);
  });
  test("is refused while links are off, and when it isn't one", async () => {
    const p = await setUp(undefined, { links: false });
    expect(await why(listen(p, await addRun(p, "u1", "video", [], link)))).toBe("YouTube links can’t be tested right now. Add the video as a file. It cost nothing.");
    const q = await setUp(); for (const bad of ["https://evil.test/watch?v=dQw4w9WgXcQ", "http://169.254.169.254/"]) expect(await why(listen(q, await addRun(q, bad, "video", [], { ...link, link: bad })))).toBe("This YouTube link can’t be read. It cost nothing.");
    expect(asked).toEqual([]);
  });
});

describe("what is kept", () => {
  const erase = (p: Place, uuid: string) => p.t.run(async (c) => { await eraseRun(c as never, (await c.db.query("runs").withIndex("by_uuid", (q) => q.eq("uuid", uuid)).unique())!); });
  test("goes with the last test of the file, with every one of its many files", async () => {
    const p = await setUp(), list = await made(p, "Film", "video", 60), many = await Promise.all(Array.from({ length: 80 }, (_, n) => put(p, `more-${n}.jpg`, "image/jpeg", `more ${n}`))), a = await addRun(p, "u1", "video", [...list, ...many]);
    await addRun(p, "u2", "video", list); await listen(p, a);
    await erase(p, "u1"); expect(await all(p, "heard")).toHaveLength(1);
    await erase(p, "u2"); expect([await all(p, "heard"), await all(p, "assets"), await stored(p)]).toEqual([[], [], 0]);
  });
  test("is known to the team it belongs to, so the web server needn't measure a clip that is gone", async () => {
    const p = await setUp(), list = await made(p, "Tune", "song", 60), a = await addRun(p, "u1", "song", list), clip = list[1]!.asset, token = "t-ann";
    await p.t.run(async (c) => { await c.db.insert("members", { team: p.team, user: p.user, role: "member", joinedAt: 1 }); await c.db.insert("sessions", { user: p.user, hash: await sha256(token), client: "web", device: "T", stage: "full", createdAt: Date.now(), seenAt: Date.now(), expiresAt: Date.now() * 2 }); });
    const known = () => p.t.query(i.listen.known, { token, team: p.team, ids: [clip, list[0]!.asset, "nonsense"] });
    expect(await known()).toEqual([]); await listen(p, a); expect(await known()).toEqual([clip]);
    await expect(p.t.query(i.listen.known, { token: "t-someone", team: p.team, ids: [clip] })).rejects.toThrow();
  });
  test("of a link goes with the test that paid for it", async () => {
    const p = await setUp(); await listen(p, await addRun(p, "u1", "video", [], { link: "https://youtu.be/dQw4w9WgXcQ", seconds: "60" })); expect(await all(p, "heard")).toHaveLength(1);
    await erase(p, "u1"); expect(await all(p, "heard")).toEqual([]);
  });
  test("goes 30 days after it was last used", async () => {
    const p = await setUp(), a = await addRun(p, "u1", "song", await made(p, "Tune", "song", 60)); await listen(p, a);
    const days = async (n: number) => { vi.setSystemTime(Date.now() + n * DAY); await p.t.mutation(i.listen.forget, {}); return (await all(p, "heard")).length; };
    expect(await days(29)).toBe(1); await listen(p, a); expect(await days(29)).toBe(1); expect(await days(2)).toBe(0);
    vi.setSystemTime(Date.now() + MINUTE); expect(await why(listen(p, a))).toMatch(/isn’t kept any more/);
  });
});

describe("what has to be free before a test starts", () => {
  const body = (list: File[], fields: Record<string, string>, type = "video") => JSON.stringify({ status: "running", setup: { subject: { type, title: "Salt Road", files: list, fields } } });
  const NEED = setAside(3600, "video", { at: Date.UTC(2027, 0, 11) }), n = (micro: number) => Math.ceil(micro / CREDIT).toLocaleString("en-US");
  const enter = (p: Place, tests: { body: string; limit?: number }[]) => p.t.run(async (c) => { await roomToListen(c, (await c.db.get(p.team))!, p.user, tests.map((t) => ({ limit: 50 * DOLLAR, ...t }))); });
  const told = async (work: Promise<unknown>) => await work.then(() => "ok", (e: { data?: unknown }) => { let d = e.data; while (typeof d === "string") d = JSON.parse(d); const { code, message } = (d ?? { code: "?", message: String(e) }) as { code: string; message: string }; return `${code}: ${message}`; });
  test("is what listening sets aside, and not only its price", async () => {
    const p = await setUp(NEED - 1), film = body(await made(p, "Film", "video", 3600), { seconds: "3600" });
    expect(NEED).toBeGreaterThan(6 * charge(FILM));
    expect(await told(enter(p, [{ body: film }]))).toBe(`credit: Listening to this sets aside up to ${n(NEED)} credits until it is done, and the team has ${Math.floor((NEED - 1) / CREDIT)} free. What it doesn’t take comes back. Add credits first.`);
    await p.t.run((c) => c.db.patch(p.team, { balance: NEED })); expect(await told(enter(p, [{ body: film }]))).toBe("ok");
    // What other tests hold isn't free.
    await p.t.run((c) => c.db.patch(p.team, { held: 1 })); expect(await told(enter(p, [{ body: film }]))).toMatch(/^credit/);
  });
  test("counts two versions apart, and one film for several groups once, where one of them has the room", async () => {
    const p = await setUp(NEED), one = { body: body(await made(p, "One", "video", 3600), { seconds: "3600" }) }, two = { body: body(await made(p, "Two", "video", 3600), { seconds: "3600" }) };
    expect(await told(enter(p, [one, one, one]))).toBe("ok"); expect(await told(enter(p, [{ ...one, limit: NEED }, { ...one, limit: CREDIT }, { ...one, limit: CREDIT }]))).toBe("ok");
    expect(await told(enter(p, [{ ...one, limit: NEED - 1 }, { ...one, limit: CREDIT }]))).toBe(`invalid: Listening to this sets aside up to ${n(NEED)} credits until it is done, and no group’s share of the limit has room for that. Raise the limit, so that one group gets as much.`); expect(await told(enter(p, [one, two]))).toContain(`up to ${n(2 * NEED)} credits`);
  });
  test("is nothing for what was listened to before, for writing, and in credits for a team climbOS pays for", async () => {
    const p = await setUp(5000 * CREDIT), list = await made(p, "Tune", "song", 60); await listen(p, await addRun(p, "u1", "song", list)); await listen(p, await addRun(p, "u2", "video", [], { link: "https://www.youtube.com/watch?v=dQw4w9WgXcQ", seconds: "900" }));
    await p.t.run((c) => c.db.patch(p.team, { balance: 1 }));
    for (const b of [body(list, { seconds: "60" }, "song"), body([], { link: "https://www.youtube.com/watch?v=dQw4w9WgXcQ", seconds: "900" }), body([], {}, "story"), "{}"]) expect(await told(enter(p, [{ body: b }]))).toBe("ok");
    const film = body(await made(p, "Film", "video", 3600), { seconds: "3600" }); expect(await told(enter(p, [{ body: film }]))).toMatch(/^credit/);
    await p.t.run((c) => c.db.patch(p.team, { house: true })); expect(await told(enter(p, [{ body: film }]))).toBe("ok");
  });
  test("a team's own Claude key doesn't pay for it", async () => {
    const p = await setUp(10 * CREDIT), film = body(await made(p, "Film", "video", 3600), { seconds: "3600" }); await p.t.run((c) => c.db.patch(p.team, { customKeyAllowed: true, customKey: { sealed: "x", tail: "own1", addedAt: 1 } }));
    expect(await told(enter(p, [{ body: film }]))).toMatch(/^credit/);
  });
  test("fits within the test's own limit, or the test would wait at once", async () => {
    const p = await setUp(), film = body(await made(p, "Film", "video", 3600), { seconds: "3600" });
    expect(await told(enter(p, [{ body: film, limit: NEED - 1 }]))).toBe(`invalid: Listening to this sets aside up to ${n(NEED)} credits until it is done, so give the test a limit of at least that.`); expect(await told(enter(p, [{ body: film, limit: NEED }]))).toBe("ok");
  });
  test("is asked where tests start", async () => {
    const p = await setUp(CREDIT), list = await made(p, "Film", "video", 3600), token = "t-ann"; vi.stubEnv("CLIMBOS_COMING", "1");
    await p.t.run(async (c) => { await c.db.patch(p.user, { mayTest: 1, totp: "sealed" } as never); await c.db.insert("members", { team: p.team, user: p.user, role: "owner", joinedAt: 1 }); await c.db.insert("sessions", { user: p.user, hash: await sha256(token), client: "web", device: "T", stage: "full", createdAt: Date.now(), seenAt: Date.now(), expiresAt: Date.now() * 2 }); });
    expect(await told(p.t.mutation(i.runs.create, { token, team: p.team, uuid: crypto.randomUUID(), body: body(list, { seconds: "3600" }), host: "saltroad.example", visitors: 3, limit: 50 * DOLLAR, date: Date.now(), source: "web", place: "cloud" } as never))).toMatch(/^credit: Listening/); vi.unstubAllEnvs();
  });
});

describe("Google out of reach", () => {
  /** Nothing gets through: every request to Google fails at once. */
  const cutOff = () => { const was = fetch; let sent = 0, on = true; vi.stubGlobal("fetch", async (u: string, o?: RequestInit) => { if (on && String(u).startsWith(BASE)) { sent++; throw new TypeError("fetch failed"); } return await was(u, o); }); return { sent: () => sent, mend: () => { on = false; } }; };
  const outage = (p: Place) => p.t.run(async (c) => await c.db.query("outages").first());
  const link = (k: number) => ({ link: `https://www.youtube.com/watch?v=aaaaaaaaa${String(k).padStart(2, "0")}`, seconds: "3600" }), waits = async (work: Promise<unknown>) => await work.then(() => "worked", (e: { busy?: boolean; message: string }) => (e.busy ? "waits" : e.message));
  test("books nothing, stops asking after five in a row, and has every test wait instead of failing", async () => {
    const p = await setUp(100_000 * CREDIT), google = cutOff();
    for (let k = 0; k < 30; k++) expect(await waits(listen(p, await addRun(p, `u${k}`, "video", [], link(k))))).toBe("waits");
    // What was on its way when the fifth failed still ends, and after that nobody asks.
    expect(google.sent()).toBeLessThanOrEqual(7); expect(await all(p, "usage")).toEqual([]); await balanced(p, 0);
    expect(await outage(p)).toMatchObject({ until: Date.now() + 10 * MINUTE });
  });
  test("waits five seconds, then twenty, before it asks again, and a request that never got there is no try", async () => {
    const p = await setUp(), google = cutOff(), rests: number[] = [], a = await addRun(p, "u1", "song", await made(p, "Tune", "song", 60));
    expect(await waits(listen(p, a, undefined, [], undefined, undefined, (ms) => { rests.push(ms); if (ms === 20_000) google.mend(); }))).toBe("worked");
    expect(rests.filter((ms) => ms >= 5000)).toEqual([5000, 20_000]); await balanced(p, charge(PRICE)); expect(await outage(p)).toBeNull();
  });
  test("after ten minutes one test tries for all, the next one waits for it, and once it gets through everybody goes on", async () => {
    // Nothing scheduled runs by itself here, so no action takes the tests away.
    stopClock(); const p = await setUp(100_000 * CREDIT), google = cutOff(), LINE = LISTEN_PAUSE, song = async (u: string) => await addRun(p, u, "song", await made(p, u, "song", 60)), one = await song("u1"), two = await song("u2"), three = await song("u3");
    for (const a of [one, two, three]) expect(await waits(listen(p, a))).toBe("waits");
    // As the action gives them back: paused, with the sentence.
    await p.t.run(async (c) => { for (const r of await c.db.query("runs").collect()) await c.db.patch(r._id, { status: "paused", pause: "owner", stage: LINE, lease: undefined }); });
    const states = async () => (await p.t.run((c) => c.db.query("runs").collect())).map((r) => r.status);
    await p.t.mutation(i.listen.goOn, {}); expect(await states()).toEqual(["paused", "paused", "paused"]);
    vi.setSystemTime(Date.now() + 10 * MINUTE); await p.t.mutation(i.listen.goOn, {}); expect(await states()).toEqual(["queued", "paused", "paused"]);
    const lease = (uuid: string) => p.t.run(async (c) => { const r = (await c.db.query("runs").withIndex("by_uuid", (q) => q.eq("uuid", uuid)).unique())!; await c.db.patch(r._id, { status: "running", lease: `L-${uuid}` }); });
    // Still out: the probe alone asked, and it is ten minutes again.
    await lease("u1"); const before1 = google.sent(); expect(await waits(listen(p, one))).toBe("waits"); /* One try: a clip is sent twice, and each time asked for twice. */ expect(google.sent() - before1).toBe(4); expect((await outage(p))!.until).toBe(Date.now() + 10 * MINUTE);
    // Back: while the probe is under way somebody else waits, and when it is through all go on.
    vi.setSystemTime(Date.now() + 10 * MINUTE); google.mend(); let go = () => {}; before = () => new Promise<void>((ok) => { go = ok; });
    const probe = listen(p, one); while (!asked.length) await breath(2);
    await lease("u2"); expect(await waits(listen(p, two))).toBe("waits"); expect(asked).toHaveLength(1);
    await p.t.run(async (c) => { const r = (await c.db.query("runs").withIndex("by_uuid", (q) => q.eq("uuid", "u2")).unique())!; await c.db.patch(r._id, { status: "paused", pause: "owner", stage: LINE, lease: "alive", leaseUntil: Date.now() + MINUTE }); });
    go(); await probe; expect(await outage(p)).toBeNull(); await p.t.mutation(i.listen.goOn, {});
    // One is still held by its action, so it is told there. The other is back in the line.
    const [, b, c] = await p.t.run((x) => x.db.query("runs").collect()); expect([b!.command, c!.status, c!.pause]).toEqual(["resume", "queued", undefined]); vi.unstubAllEnvs();
  });
  test("a probe whose test is stopped leaves its place to the next", async () => {
    const p = await setUp(100_000 * CREDIT), google = cutOff(); for (const u of ["u1"]) await waits(listen(p, await addRun(p, u, "video", [], link(1))));
    google.mend(); vi.setSystemTime(Date.now() + 11 * MINUTE); before = () => new Promise<void>(() => {});
    const stop = new AbortController(), w = why(listen(p, await addRun(p, "u2", "song", await made(p, "Two", "song", 60)), stop.signal)); while (!asked.length) await breath(2); stop.abort(new Error("Handed over")); await w;
    before = () => {}; expect(await waits(listen(p, await addRun(p, "u3", "song", await made(p, "Three", "song", 60))))).toBe("worked");
    // That is news for everybody who waits, which is told right after.
    await breath(10); await p.t.finishInProgressScheduledFunctions();
  });
  test("is told on the test's page while it lasts, and the test goes on by itself", async () => {
    stopClock(); const p = await setUp(), google = cutOff(); await inLine(p, "u1", [], { link: "https://www.youtube.com/watch?v=dQw4w9WgXcQ", seconds: "60" }); await p.t.mutation(i.wake.tick, {});
    await pass(4); expect(await runOf(p, "u1")).toMatchObject({ status: "paused", pause: "owner", stage: LISTEN_PAUSE, charged: 0 }); expect((await runOf(p, "u1")).lease).toBeUndefined();
    google.mend(); for (let n = 0; n < 10; n++) { await pass(1); await p.t.mutation(i.wake.tick, {}); } expect((await runOf(p, "u1")).status).toBe("failed"); expect(claude.length).toBeGreaterThan(0); expect(asked).toHaveLength(1); await balanced(p, charge(PRICE)); await pass(1); await goOn(p);
  }, 60_000);
});

describe("Google hanging for everybody", () => {
  test("takes a fifth of the month at most: guesses past that stop nobody, and still stand in the books", async () => {
    const p = await setUp(undefined, { monthLimit: 10 * DOLLAR }), month = (key: string, cost: number) => p.t.run((c) => c.db.insert("months", { month: `2027-01:${key}`, cost, held: 0 })), a = await addRun(p, "u1", "video", await made(p, "Film", "video", 3600));
    const need = setAside(3600, "video", { at: Date.now() }) / 2; expect(need).toBeLessThan(3 * DOLLAR);
    // $9.90 used, all of it guesses: only two dollars of them count.
    await month("listening", 9.9 * DOLLAR); expect(await why(listen(p, a))).toContain("this month");
    await month("guessed", 9.9 * DOLLAR); expect((await listen(p, a)).length).toBe(3600);
  });
});

describe("stopped by its team while it listens", () => {
  const begun = async (p: Place, uuid: string, seconds = 3600) => { const n = asked.length, stop = new AbortController(), work = why(listen(p, await addRun(p, uuid, "video", await made(p, uuid, "video", seconds)), stop.signal)); while (asked.length < n + Math.min(3, Math.ceil(seconds / 600))) await breath(2); return { stop, work }; };
  test("the team pays for what Google was at, as for an answer of Claude's that broke off, and never more than was set aside", async () => {
    before = () => new Promise<void>(() => {}); const p = await setUp(), { stop, work } = await begun(p, "u1"); vi.setSystemTime(Date.now() + 6000);
    stop.abort(new StoppedByOwner()); await work;
    expect((await all(p, "usage")).map((u) => [u.charge, u.cost, u.lost ?? false])).toEqual(Array(3).fill([charge(FILM), FILM, false])); await balanced(p, 3 * charge(FILM));
    expect(charge(FILM)).toBeLessThanOrEqual(charge(heldFor(600, "video", 3600, { at: Date.now() }))); expect((await runOf(p, "u1")).charged).toBe(3 * charge(FILM));
  });
  test("within five seconds nothing is booked: the request hardly got there", async () => {
    before = () => new Promise<void>(() => {}); const p = await setUp(), { stop, work } = await begun(p, "u1"); stop.abort(new StoppedByOwner()); await work; expect(await all(p, "usage")).toEqual([]); await balanced(p, 0);
  });
  test("handed over or lost to another host, the team pays nothing", async () => {
    before = () => new Promise<void>(() => {}); const p = await setUp(), { stop, work } = await begun(p, "u1"); vi.setSystemTime(Date.now() + 6000); stop.abort(new Stopped("abandoned")); await work;
    expect((await all(p, "usage")).map((u) => [u.charge, u.cost, u.lost])).toEqual(Array(3).fill([0, FILM, true])); await balanced(p, 0);
    expect((await p.t.run((c) => c.db.query("monthParts").collect())).filter((m) => m.month === "2027-01:guessed").reduce((n, m) => n + m.cost, 0)).toBe(3 * FILM);
  });
  test("with the Stop button or by deleting it, through the action that plays it", async () => {
    for (const how of ["stop", "delete"] as const) {
      stopClock(); asked = []; before = () => new Promise<void>(() => {}); const p = await setUp(), token = "t-ann"; await inLine(p, "u1", [], { link: "https://www.youtube.com/watch?v=dQw4w9WgXcQ", seconds: "60" });
      await p.t.run(async (c) => { await c.db.insert("members", { team: p.team, user: p.user, role: "owner", joinedAt: 1 }); await c.db.insert("sessions", { user: p.user, hash: await sha256(token), client: "web", device: "T", stage: "full", createdAt: Date.now(), seenAt: Date.now(), provedAt: Date.now() * 2, expiresAt: Date.now() * 2 }); });
      await p.t.mutation(i.wake.tick, {}); await pass(1); expect(asked).toHaveLength(1);
      if (how === "stop") await p.t.mutation(i.runs.control, { token, team: p.team, uuid: "u1", command: "cancel" }); else await p.t.mutation(i.runs.remove, { token, team: p.team, uuid: "u1" });
      await pass(1); const [row] = await all(p, "usage"); expect([row!.charge, row!.lost ?? false]).toEqual([charge(row!.cost), false]); await balanced(p, charge(row!.cost)); await goOn(p);
    }
  }, 60_000);
});

describe("several groups that share a limit", () => {
  const FILM_ROOM = setAside(3600, "video", { at: Date.UTC(2027, 0, 11) });
  test("only the one with room listens, whoever comes first, and the others wait for it", async () => {
    const p = await setUp(), list = await made(p, "Film", "video", 3600), poor = await addRun(p, "u1", "video", list, {}, { study: "s1", limit: FILM_ROOM / 4 }), rich = await addRun(p, "u2", "video", list, {}, { study: "s1", limit: FILM_ROOM });
    const first = listen(p, poor); await breath(30); expect(asked).toEqual([]); const got = await Promise.all([first, listen(p, rich)]); expect(got[0]).toEqual(got[1]); expect(asked).toHaveLength(6);
    expect([(await runOf(p, "u1")).charged, (await runOf(p, "u2")).charged]).toEqual([0, 6 * charge(PRICE)]);
  });
  test("when that one is over, another says that its own limit is reached", async () => {
    const p = await setUp(), list = await made(p, "Film", "video", 3600), poor = await addRun(p, "u1", "video", list, {}, { study: "s1", limit: FILM_ROOM / 4 }); await addRun(p, "u2", "video", list, {}, { study: "s1", limit: FILM_ROOM, status: "failed", lease: undefined });
    expect(await listen(p, poor).then(() => null, (e: { needs?: string }) => e.needs)).toBe("limit"); expect(asked).toEqual([]);
  });
});

describe("waiting for Google, minute by minute", () => {
  const LINK = (id: string) => ({ link: `https://www.youtube.com/watch?v=${id}`, seconds: "600" }), minutes = async (p: Place, n: number) => { for (let k = 0; k < n; k++) { await pass(1); await p.t.mutation(i.wake.tick, {}); } };
  /** Ann with a session, for what is pressed on the page. */
  const signedIn = async (p: Place) => { const token = "t-ann"; await p.t.run(async (c) => { await c.db.insert("members", { team: p.team, user: p.user, role: "owner", joinedAt: 1 }); await c.db.insert("sessions", { user: p.user, hash: await sha256(token), client: "web", device: "T", stage: "full", createdAt: Date.now(), seenAt: Date.now(), provedAt: Date.now() * 2, expiresAt: Date.now() * 2 }); }); return { token, team: p.team }; };
  const out = (p: Place, more: object = {}) => p.t.run((c) => c.db.insert("outages", { misses: 5, until: Date.now() - 1, ...more })), never = () => new Promise<void>(() => {});
  const waiting = (p: Place, uuid: string, more: object = {}) => addRun(p, uuid, "video", [], LINK("bbbbbbbbbbb"), { status: "paused", pause: "owner", stage: LISTEN_PAUSE, lease: undefined, ...more });
  test("the one that tries for all is stopped: whoever waits tries next, though nothing was scheduled", async () => {
    stopClock(); before = never; const p = await setUp(), me = await signedIn(p); await out(p);
    await inLine(p, "n", [], LINK("aaaaaaaaaaa")); await p.t.mutation(i.wake.tick, {}); await pass(1); expect(asked).toHaveLength(1);
    await inLine(p, "m", [], LINK("bbbbbbbbbbb")); await p.t.mutation(i.wake.tick, {}); await pass(1); expect((await runOf(p, "m")).status).toBe("paused");
    await p.t.mutation(i.runs.control, { ...me, uuid: "n", command: "cancel" }); before = () => {}; await minutes(p, 4);
    expect(asked).toHaveLength(2); expect((await runOf(p, "m")).status).toBe("failed"); expect(claude.length).toBeGreaterThan(0); expect(await p.t.run((c) => c.db.query("outages").first())).toBeNull(); await goOn(p);
  }, 60_000);
  test("one that began to wait just as Google came back goes on too", async () => {
    stopClock(); const p = await setUp(); await waiting(p, "late"); await p.t.mutation(i.wake.tick, {}); await vi.advanceTimersByTimeAsync(1); await breath(5);
    expect((await runOf(p, "late")).status).not.toBe("paused"); await pass(1); await goOn(p);
  });
  test("while nobody knows, one is called and no second one until it had its time", async () => {
    stopClock(); const p = await setUp(); await out(p); for (const u of ["a", "b"]) await waiting(p, u);
    const states = async () => (await p.t.run((c) => c.db.query("runs").collect())).map((r) => r.status);
    for (let n = 0; n < 3; n++) await p.t.mutation(i.listen.goOn, {}); expect(await states()).toEqual(["queued", "paused"]);
    vi.setSystemTime(Date.now() + 7 * MINUTE); await p.t.mutation(i.listen.goOn, {}); expect(await states()).toEqual(["queued", "queued"]); vi.unstubAllEnvs();
  });
  test("what its team pressed meanwhile is never written over", async () => {
    stopClock(); const p = await setUp(), me = await signedIn(p), held = { lease: "l", leaseUntil: Date.now() + MINUTE };
    for (const command of ["cancel", "finish", "pause"] as const) { await waiting(p, command, held); await p.t.mutation(i.runs.control, { ...me, uuid: command, command }); }
    await waiting(p, "free", held); await p.t.mutation(i.listen.goOn, {});
    expect((await p.t.run((c) => c.db.query("runs").collect())).map((r) => r.command)).toEqual(["cancel", "finish", "pause", "resume"]); vi.unstubAllEnvs();
  });
  test("costs one small read a minute while nobody waits", async () => {
    const p = await setUp(); for (let n = 0; n < 3; n++) await addRun(p, `u${n}`, "video", [], LINK("aaaaaaaaaaa"), { status: "paused", pause: "owner", stage: "Watching", lease: undefined });
    await p.t.mutation(i.wake.tick, {}); expect(await p.t.run(async (c) => (await c.db.system.query("_scheduled_functions").collect()).map((f) => f.name))).toEqual([]);
  });
});

describe("a team that stops its test while Google hangs", () => {
  const stopped = async (p: Place, a: Test) => { const n = asked.length, stop = new AbortController(), w = why(listen(p, a, stop.signal)); while (asked.length === n) await breath(2); vi.setSystemTime(Date.now() + MINUTE); stop.abort(new StoppedByOwner()); await w; }, last = async (p: Place) => { const u = (await all(p, "usage")).at(-1)!; return [u.charge, u.lost ?? false]; };
  test("pays nothing while Google is known to leave requests without an answer", async () => {
    before = () => new Promise<void>(() => {}); const p = await setUp(); await p.t.run((c) => c.db.insert("outages", { misses: 7, until: Date.now() - 1 }));
    await stopped(p, await addRun(p, "u1", "song", await made(p, "Tune", "song", 60))); expect(await last(p)).toEqual([0, true]); await balanced(p, 0);
    // Before it is an outage too: the last request of all tests got none.
    await p.t.run(async (c) => { const o = (await c.db.query("outages").first())!; await c.db.replace(o._id, { misses: 1 }); }); await stopped(p, await addRun(p, "u2", "song", await made(p, "Two", "song", 60))); expect(await last(p)).toEqual([0, true]); await balanced(p, 0);
  });
  test("pays nothing for a clip that Google left without an answer before", async () => {
    before = () => new Promise<void>(() => {}); const p = await setUp(), a = await addRun(p, "u1", "song", await made(p, "Tune", "song", 60)), gone = new AbortController(), w = why(listen(p, a, gone.signal)); while (!asked.length) await breath(2); gone.abort(new Stopped("abandoned")); await w;
    await stopped(p, a); expect(await last(p)).toEqual([0, true]); await balanced(p, 0);
  });
});

describe("climbOS's own account at Google", () => {
  const says = (status: number, code: string, message = "") => () => Response.json({ error: { code, message } }, { status }), waits = async (work: Promise<unknown>) => await work.then(() => "worked", (e: { busy?: boolean; message: string }) => (e.busy ? "waits" : e.message));
  const mails = (p: Place) => p.t.run(async (c) => (await c.db.query("outbox").collect()).map((m) => m.subject));
  test("a key that is refused, or a day that is used up, has tests wait and the owner told at once, and once", async () => {
    process.env.OWNER_EMAILS = "boss@climbos.test";
    for (const [reply, subject] of [[says(401, "authentication"), "Google doesn’t take climbOS’s key"], [says(402, "payment_required"), "Google doesn’t take climbOS’s key"], [says(400, "invalid_request", "API key not valid. Please pass a valid API key."), "Google doesn’t take climbOS’s key"], [says(429, "quota_exceeded"), "Google’s quota for today is used up"]] as const) {
      asked = []; before = reply; const p = await setUp(), songs = [await addRun(p, "u1", "song", await made(p, "One", "song", 60)), await addRun(p, "u2", "video", [], { link: "https://www.youtube.com/watch?v=dQw4w9WgXcQ", seconds: "60" })];
      for (const a of songs) expect(await waits(listen(p, a))).toBe("waits");
      expect(asked).toHaveLength(1); expect(await mails(p)).toEqual([subject]); expect(await p.t.run(async (c) => (await c.db.query("alerts").collect()).map((a) => a.kind))).toEqual(["listening"]); await balanced(p, 0);
      // A new key is tried at once, and then everybody goes on.
      before = () => {}; await p.t.run(async (c) => { await tryAgain(c); }); expect(await waits(listen(p, songs[0]!))).toBe("worked"); expect(await p.t.run((c) => c.db.query("outages").first())).toBeNull();
      await breath(10); await p.t.finishInProgressScheduledFunctions();
    }
    delete process.env.OWNER_EMAILS;
  });
  test("a video that isn't public is still the video's fault", async () => {
    before = says(403, "permission_denied"); const p = await setUp(); expect(await waits(listen(p, await addRun(p, "u1", "video", [], { link: "https://www.youtube.com/watch?v=dQw4w9WgXcQ", seconds: "60" })))).toMatch(/public/); expect(await p.t.run((c) => c.db.query("outages").first())).toBeNull();
  });
});
