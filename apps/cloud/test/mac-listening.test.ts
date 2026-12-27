// A test on a Mac about a film or a recording: climbOS listens for it, on credits, and the Mac gets what was written down through its lease. Google is a stand-in.
import { convexTest } from "convex-test";
import { ClaudeError, LISTEN_PAUSE, type Material, type Run } from "@climbos/engine";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { internal as i } from "../convex/_generated/api";
import { cloud, LEASED } from "../client";
import { heardFor } from "../host/heard";
import { b64url, seal } from "../convex/lib";
import { CREDIT, DOLLAR } from "../convex/money";
import schema from "../convex/schema";
import { runner } from "../table";

type Any = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const modules = import.meta.glob("../convex/**/*.ts"), BASE = "https://google.test", real = setTimeout, breath = (ms = 0) => new Promise<void>((go) => { real(go, ms); });
let asked: string[] = [], before: () => Promise<Response | void> | Response | void = () => {};
const usage = { total_input_tokens: 9000, total_output_tokens: 1000, total_tokens: 10_000 };
async function outside(to: string | URL | Request, init: RequestInit = {}): Promise<Response> {
  if (String(to) !== `${BASE}/v1beta/interactions`) throw new Error(`Nobody should ask ${String(to)}`);
  const text = String((JSON.parse(String(init.body)) as Any).input[1].text);
  asked.push(text);
  const own = await before();
  if (own) return own;
  const steps = [.../in seconds: (.+?)\. Give/.exec(text)![1]!.matchAll(/([\d.]+) to ([\d.]+)/g)].map((m) => [Number(m[1]), Number(m[2])]);
  return Response.json({ status: "completed", usage, steps: [{ type: "model_output", content: [{ type: "text", text: JSON.stringify({ language: "en", moments: steps.map(([from, to]) => ({ from, to, said: `Words at ${from}`, seen: "A hand", heard: "A guitar", energy: 3, change: "" })) }) }] }] });
}
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: Date.UTC(2027, 0, 11, 9) });
  Object.assign(process.env, { MAIL: "off", SEAL_KEY: b64url(new Uint8Array(32).fill(7)), SITE_URL: "https://climbos.test", GOOGLE_AI_BASE_URL: BASE });
  [asked, before] = [[], () => {}];
  vi.stubGlobal("fetch", outside); vi.spyOn(console, "error").mockImplementation(() => {});
});
type T = ReturnType<typeof convexTest>;
let current: T | null = null;
/** Lets what was scheduled run to its end. convex-test holds one backend at a time, so this comes before the next one too. */
const settled = async () => { if (current) for (let n = 0; n < 4; n++) { await breath(5); await current.finishInProgressScheduledFunctions(); } current = null; };
afterEach(async () => { await settled(); vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); delete process.env.GOOGLE_AI_BASE_URL; });

async function setUp(balance = 5000 * CREDIT, more: object = {}) {
  await settled();
  const t = (current = convexTest(schema, modules)), key = { sealed: await seal("AIzaSyA-stand-in-that-nobody-has-1234567", "climbos:listening"), tail: "4567", addedAt: 1 };
  const film = { setup: { subject: { type: "video", title: "Salt Road", files: [], fields: { link: "https://www.youtube.com/watch?v=abcdefghijk", seconds: "20" } } } } as unknown as Run;
  const ids = await t.run(async (c) => {
    const user = await c.db.insert("users", { email: "ann@x.test", name: "Ann", staff: false, recovery: [], createdAt: 1 });
    const team = await c.db.insert("teams", { name: "Team", owner: user, balance, held: 0, defaults: { spendLimit: 50 * DOLLAR, visitorCount: 10, parallel: 2 }, updatedAt: 1, createdAt: 1 });
    await c.db.insert("settings", { by: user, updatedAt: 1, listen: { key, links: true } } as never);
    const run = await c.db.insert("runs", { team, by: user, uuid: "u1", lease: "L1", leaseUntil: Date.now() + 60_000, host: "Salt Road", place: "mac", source: "chat", chat: "Claude Desktop", subject: "video", body: JSON.stringify(film), status: "running", visitors: 5, done: 0, charged: 0, held: 0, limit: 50 * DOLLAR, attempts: 1, date: Date.now(), updatedAt: Date.now(), ...more } as never);
    return { team, run };
  });
  /** What a Mac reaches: only what a lease may do. */
  const leased = (async (fn: (typeof LEASED)[number], args: never) => { expect(LEASED).toContain(fn); const [kind, f] = runner[fn]; try { return await (t[kind as "query"] as (f: unknown, a: unknown) => Promise<unknown>)(f, args); } catch (e) { const d = (e as { data?: unknown }).data; throw Object.assign(new Error(String(e)), typeof d === "string" ? JSON.parse(d) : d); } }) as unknown as ReturnType<typeof cloud<"runner">>;
  const said: string[] = [], hear = (lease = "L1", signal = new AbortController().signal) => heardFor(leased, "u1", lease, 3)(film, async () => null, signal, (s) => { said.push(s); });
  const row = <N extends "usage" | "holds" | "heard">(table: N) => t.run((c) => c.db.query(table).collect());
  return { t, ...ids, film, hear, said, row, test: () => t.run(async (c) => (await c.db.get(ids.run))!), purse: () => t.run(async (c) => (await c.db.get(ids.team))!) };
}
const why = (work: Promise<unknown>) => work.then(() => null, (e: Error & { needs?: string; busy?: boolean }) => e);

describe("a film tested on a Mac", () => {
  test("is listened to by climbOS, on credits, and its parts reach the Mac through the lease", async () => {
    const p = await setUp(), m = (await p.hear()) as Material;
    expect(m).toMatchObject({ v: 1, unit: "seconds", length: 20, language: "en" });
    expect(m.pieces.map((x) => [x.from, x.to])).toEqual([[0, 3], [3, 8], [8, 18], [18, 20]].slice(0, m.pieces.length));
    expect(m.pieces[1]!.text).toContain("Words at 3");
    expect(asked).toHaveLength(1);
    const [paid] = await p.row("usage");
    expect(paid).toMatchObject({ job: "listen", run: p.run }); expect(paid!.charge).toBeGreaterThan(0);
    expect((await p.purse()).balance).toBe(5000 * CREDIT - paid!.charge);
    expect([(await p.purse()).held, (await p.row("holds")).length]).toEqual([0, 0]);
  });
  test("is listened to once, however often the Mac begins again", async () => {
    const p = await setUp();
    await p.hear(); await p.t.run((c) => c.db.patch(p.run, { lease: "L2" })); await p.hear("L2");
    expect([asked.length, (await p.row("usage")).length]).toEqual([1, 1]);
  });
  test("goes on while the Mac is away, and nobody listens a second time meanwhile", async () => {
    let go = () => {}; before = () => new Promise<void>((done) => { go = done; });
    const p = await setUp(), stop = new AbortController(), first = why(p.hear("L1", stop.signal));
    while (!asked.length) await breath(3);
    stop.abort(new Error("The Mac quit")); expect((await first)?.message).toBe("The Mac quit");
    await p.t.run((c) => c.db.patch(p.run, { lease: "L2" }));
    const second = p.hear("L2"); await breath(30); go();
    expect((await second).pieces.length).toBeGreaterThan(1);
    expect(asked).toHaveLength(1); expect((await p.row("usage")).filter((u) => u.charge)).toHaveLength(1);
  });
  test("waits for credits as a test on the servers does, and goes on once there are some", async () => {
    const p = await setUp(0), e = await why(p.hear());
    expect(e).toBeInstanceOf(ClaudeError); expect(e!.needs).toBe("credit"); expect(asked).toEqual([]);
    await p.t.run((c) => c.db.patch(p.team, { balance: 5000 * CREDIT }));
    expect((await p.hear()).pieces.length).toBeGreaterThan(1);
  });
  test("waits while Google can't be reached, and ends with the reason when nobody can listen to it", async () => {
    const p = await setUp(); await p.t.run((c) => c.db.insert("outages", { misses: 5, until: Date.now() + 600_000 } as never));
    expect(await why(p.hear())).toMatchObject({ busy: true, message: LISTEN_PAUSE });
    const q = await setUp(); await q.t.run(async (c) => { const s = (await c.db.query("settings").first())!; await c.db.patch(s._id, { listen: { ...s.listen, links: false } } as never); });
    const e = await why(q.hear()); expect(e).not.toBeInstanceOf(ClaudeError); expect(e!.message).toBe("YouTube links can’t be tested right now. Add the video as a file. It cost nothing.");
  });
  test("goes on by itself on the Mac that has it once Google is back, and no place is kept for one that is asleep", async () => {
    for (const awake of [true, false]) {
      const p = await setUp(5000 * CREDIT, { status: "paused", pause: "owner", stage: LISTEN_PAUSE, leaseUntil: Date.now() + (awake ? 60_000 : -60_000) });
      await p.t.mutation(i.listen.goOn, {});
      expect(await p.test()).toMatchObject({ status: "paused", ...(awake ? { command: "resume" } : {}) });
      expect((await p.test()).command).toBe(awake ? "resume" : undefined);
    }
  });
  test("is nobody else's: another lease hears nothing", async () => {
    const p = await setUp(); expect(await why(p.hear("other-lease"))).toMatchObject({ code: "lost_lease" }); expect(asked).toEqual([]);
  });
});
