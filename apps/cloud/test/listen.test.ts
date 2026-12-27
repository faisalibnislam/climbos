// Listening to a film or a recording, clip by clip: nothing is paid twice, nothing is paid for a test that ends there, and no clip stays longer than it is needed. Google is a stand-in.
import { convexTest } from "convex-test";
import { newRun, type Run } from "@climbos/engine";
import raw from "@climbos/engine/shared/examples.json" with { type: "json" };
import { stepsFor } from "@climbos/engine/media";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { Id } from "../convex/_generated/dataModel";
import { internal as i } from "../convex/_generated/api";
import { calls } from "../host/here";
import { listenTo } from "../host/listen";
import { b64url, DAY, MINUTE, seal, sha256 } from "../convex/lib";
import { books } from "../convex/listen";
import { SEALED_FOR } from "../convex/models";
import { charge, CREDIT, DOLLAR } from "../convex/money";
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
const usage = { total_input_tokens: 9000, total_output_tokens: 1000, total_tokens: 10_000 }, PRICE = 9000 * 1.5 + 1000 * 7.5;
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
const listen = (p: Place, a: Test, signal = new AbortController().signal, said: string[] = [], lease = `L-${a.uuid}`) => {
  const ctx = { runQuery: p.t.query, runMutation: p.t.mutation } as never, cloud = calls(ctx);
  const download = async (asset: string) => { const url = await cloud("runs.asset", { uuid: a.uuid, lease, asset }); return url ? new Uint8Array(await (await fetch(url)).arrayBuffer()) : null; };
  return listenTo({ cloud, books: books(ctx), uuid: a.uuid, lease, base: BASE, pause: () => breath(1) }, a.run, download, signal, (s) => { said.push(s); });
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

test("played by an action: the listening is on screen as it goes, and whoever writes the answer key reads the beginning, with what is heard", async () => {
  vi.stubEnv("GOOGLE_AI_BASE_URL", BASE);
  const p = await setUp(), stages: string[] = []; before = async () => { await breath(30); stages.push((await runOf(p, "u1")).stage ?? ""); };
  const setup = { ...(raw as unknown as { run: Run }).run.setup, url: "https://scene.climbos.invalid/", quick: undefined, confirm: undefined, subject: { type: "video", title: "Salt Road", files: await made(p, "Film", "video", 60), fields: { form: "youtube" } } } as unknown as Run["setup"], run = newRun("u1", setup);
  await addRun(p, "u1", "video", setup.subject!.files as never, {}, { lease: undefined, status: "queued", attempts: 0, body: JSON.stringify({ ...run, visits: [] }) });
  await p.t.run(async (c) => { const row = (await c.db.query("settings").first())!; await c.db.patch(row._id, { key: { sealed: await seal("sk-ant-a-stand-in", SEALED_FOR), tail: "d-in", addedAt: 1 } }); });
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
  test("of a host that died goes on at once, and the answer that still comes to the dead one is climbOS's to pay", async () => {
    let go = () => {}, n = 0; before = () => (n++ ? undefined : new Promise<void>((ok) => { go = ok; }));
    const p = await setUp(), a = await addRun(p, "u1", "song", await made(p, "Tune", "song", 60)), dead = why(listen(p, a));
    while (!asked.length) await breath(2);
    await listen(p, a); go(); await dead;
    const rows = await all(p, "usage"); expect(rows.map((u) => [u.charge, u.lost ?? false])).toEqual([[charge(PRICE), false], [0, true]]); await balanced(p, charge(PRICE));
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
    // Whoever tries again may.
    before = () => {}; expect((await listen(p, a)).pieces.length).toBeGreaterThan(1);
  });
  test("because there aren't enough credits for all of it: nothing was listened to", async () => {
    const p = await setUp(120 * CREDIT), a = await addRun(p, "u1", "video", await made(p, "Film", "video", 3600));
    expect(await why(listen(p, a))).toBe("There aren’t enough credits to listen to all of this. Add credits, then start it again. It cost nothing."); expect(asked).toEqual([]); await balanced(p, 0);
    // The claims are free again.
    expect(await all(p, "heard")).toEqual([]);
  });
  test("because the test's own limit or climbOS's for the month is reached", async () => {
    const p = await setUp(undefined, { monthLimit: DOLLAR }), film = await made(p, "Film", "video", 3600);
    expect(await why(listen(p, await addRun(p, "u1", "video", film)))).toBe("climbOS can’t listen to more videos and recordings this month. Other tests go on as usual. It cost nothing.");
    expect(await why(listen(p, await addRun(p, "u2", "video", film, {}, { limit: 10 * CREDIT })))).toBe("The limit of this test is too low to listen to all of it. Start it again with a higher one. It cost nothing."); expect(asked).toEqual([]);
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
