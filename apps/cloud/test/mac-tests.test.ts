// Tests that a Mac plays: what they take in credits, which of them waits for whom, and who may go on with one. No Claude is asked.
import { readFileSync } from "node:fs";
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { Id } from "../convex/_generated/dataModel";
import { internal as i } from "../convex/_generated/api";
import { b64url, DAY, MINUTE, sha256 } from "../convex/lib";
import { charge, cost, CREDIT, DOLLAR, SERVER } from "../convex/money";
import { isPrivate } from "@climbos/engine";
import { privateHost } from "../convex/localMcp";
import { MAC_SINCE } from "../convex/reads";
import schema from "../convex/schema";

const modules = import.meta.glob("../convex/**/*.ts"), NOW = Date.UTC(2027, 0, 11, 9), start = () => convexTest(schema, modules), model = "claude-opus-5-5";
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: NOW });
  Object.assign(process.env, { MAIL: "off", SEAL_KEY: b64url(new Uint8Array(32).fill(7)), STAFF_EMAILS: "boss@climbos.test", OWNER_EMAILS: "boss@climbos.test", SITE_URL: "https://climbos.test", CLIMBOS_COMING: "1" });
});
afterEach(() => { vi.useRealTimers(); delete process.env.CLIMBOS_COMING; });
type T = ReturnType<typeof start>;
const later = (ms: number) => vi.setSystemTime(Date.now() + ms);
const code = async (reply: Promise<unknown>) => reply.then(() => "ok", (e) => { const d = typeof e.data === "string" ? JSON.parse(e.data) : e.data; return d?.code ?? String(e); });
async function boss(t: T, balance = 1000 * CREDIT) {
  const token = "t-boss", hash = await sha256(token);
  const ids = await t.run(async (c) => {
    const user = await c.db.insert("users", { email: "boss@climbos.test", name: "Boss", staff: true, recovery: [], createdAt: 1 });
    const team = await c.db.insert("teams", { name: "Team", owner: user, balance, held: 0, defaults: { spendLimit: 20 * DOLLAR, visitorCount: 10, parallel: 2 }, updatedAt: 1, createdAt: 1 });
    await c.db.insert("members", { team, user, role: "owner", joinedAt: 1 });
    await c.db.insert("sessions", { user, hash, client: "mac", device: "Mac", stage: "full", createdAt: NOW, seenAt: NOW, provedAt: NOW * 2, expiresAt: NOW * 2 });
    return { user, team };
  });
  return { ...ids, me: { token, team: ids.team } };
}
type Who = Awaited<ReturnType<typeof boss>>;
const body = (more: object = {}) => JSON.stringify({ setup: { mode: "motivation", personas: [{}, {}], subject: { type: "idea", title: "Idea", files: [], fields: {} }, ...more } });
/** What the app of today says it plays. */
const plays = ["reads", "battle"];
const ids = (n: number) => Array.from({ length: n }, (_, k) => `${String(k + 1).repeat(8)}-1111-4111-8111-111111111111`);
/** A test on this Mac, or versions of it. */
async function begin(t: T, w: Who, uuids: string[], more: object = {}) {
  const [first, ...rest] = uuids, side = (uuid: string) => ({ uuid, body: body(), host: "shop.com" });
  await t.mutation(i.runs.create, { ...w.me, ...side(first!), visitors: 2, limit: 5 * DOLLAR, date: Date.now(), source: "mac", place: "mac", ...(rest.length ? { other: { ...side(rest[0]!), relation: "versions" as const } } : {}), ...(rest.length > 1 ? { more: rest.slice(1).map(side) } : {}), ...more } as never);
}
const run = (t: T, uuid: string) => t.run(async (c) => (await c.db.query("runs").withIndex("by_uuid", (q) => q.eq("uuid", uuid)).unique())!);
const end = async (t: T, uuid: string, more: object = {}) => { const r = await run(t, uuid); await t.run((c) => c.db.patch(r._id, { status: "finished", lease: undefined, leaseUntil: undefined, ...more } as never)); };

describe("what a test on a Mac takes", () => {
  const used = { input: 10_000, output: 1000, cacheRead: 0, cacheWrite: 0 }, spent = cost(model, used);
  const call = async (t: T, uuid: string, lease: string, job: "visitors" | "listen" = "visitors") => {
    const ref = crypto.randomUUID(), of = job === "listen" ? "gemini-3.8-flash" : model;
    expect(await t.mutation(i.credits.reserve, { by: { lease }, run: uuid, ref, model: of, estimate: 100_000, pastLimit: false, job })).toMatchObject({ ok: true });
    const held = (await run(t, uuid)).held;
    return { held, ...(await t.mutation(i.credits.settle, { ref, model: of, usage: used }))! };
  };
  test("leaves out the servers' part, which a test on the servers has", async () => {
    const t = start(), w = await boss(t), [mac, cloud] = ids(2) as [string, string];
    await begin(t, w, [mac]);
    const here = await t.mutation(i.runs.take, { ...w.me, plays, uuid: mac });
    await t.run((c) => c.db.insert("runs", { team: w.team, by: w.user, uuid: cloud, lease: "L", host: "shop.com", place: "cloud", source: "web", body: "{}", status: "running", visitors: 2, done: 0, charged: 0, held: 0, limit: 5 * DOLLAR, attempts: 1, date: NOW, updatedAt: NOW } as never));
    expect(await call(t, mac, here.lease)).toMatchObject({ held: 200_000, charged: spent * 2 });
    expect(await call(t, cloud, "L")).toMatchObject({ held: 200_000 + 2 * SERVER, charged: charge(spent) });
    expect(charge(spent)).toBe((spent + SERVER) * 2);
    // The servers' share of the day is only that of the second.
    expect((await t.run((c) => c.db.query("days").collect())).reduce((n, d) => n + d.server, 0)).toBe(SERVER);
    expect((await t.run(async (c) => (await c.db.get(w.team))!)).balance).toBe(1000 * CREDIT - spent * 2 - charge(spent));
  });
  test("has it for listening, which the servers do", async () => {
    const t = start(), w = await boss(t), [mac] = ids(1) as [string];
    await begin(t, w, [mac]);
    const { lease } = await t.mutation(i.runs.take, { ...w.me, plays, uuid: mac });
    expect((await call(t, mac, lease, "listen")).charged).toBe(charge(cost("gemini-3.8-flash", used)));
  });
});

describe("what is set aside for a question on a Mac", () => {
  const INPUT = 100_000, WHOLE = 1_000_000, LESS = 100_000;
  const ask = async (t: T, lease: string, uuid: string, held?: number) => { const ref = crypto.randomUUID(), before = (await run(t, uuid)).held; expect(await t.mutation(i.credits.reserve, { by: { lease }, run: uuid, ref, model, estimate: held ? LESS : WHOLE, pastLimit: false, job: "visitors", reads: { input: INPUT, ...(held ? { held, whole: WHOLE } : {}) } })).toMatchObject({ ok: true }); return { ref, held: ((await run(t, uuid)).held - before) / 2 }; };
  const settle = (t: T, ref: string, usage: { input: number; cacheRead: number; cacheWrite: number }) => t.mutation(i.credits.settle, { ref, model, usage: { output: 100, ...usage } });
  const begun = async () => { const t = start(), w = await boss(t), [uuid] = ids(1) as [string]; await begin(t, w, [uuid], { limit: 50 * DOLLAR }); return { t, uuid, lease: (await t.mutation(i.runs.take, { ...w.me, plays, uuid })).lease }; };
  test("is the whole of it while nothing shows that Claude holds any", async () => {
    const { t, uuid, lease } = await begun(), one = await ask(t, lease, uuid, 90_000);
    expect(one.held).toBe(WHOLE);
    // A call that kept nothing in the cache shows nothing either.
    await settle(t, one.ref, { input: 50_000, cacheRead: 0, cacheWrite: 0 });
    expect((await ask(t, lease, uuid, 90_000)).held).toBe(WHOLE);
  });
  test("is less as far as the calls before it really wrote to the cache or read from it", async () => {
    const { t, uuid, lease } = await begun(), first = await ask(t, lease, uuid);
    // Nine tenths of what was sent went into the cache, whatever Claude counts as a token.
    await settle(t, first.ref, { input: 5000, cacheRead: 0, cacheWrite: 45_000 });
    expect((await ask(t, lease, uuid, 90_000)).held).toBe(LESS);
    expect((await ask(t, lease, uuid, 180_000)).held).toBe((WHOLE + LESS) / 2);
    // Somebody at an earlier part reads less, and that takes nothing from the others.
    const early = await ask(t, lease, uuid, 10_000); await settle(t, early.ref, { input: 40_000, cacheRead: 10_000, cacheWrite: 0 });
    expect((await ask(t, lease, uuid, 90_000)).held).toBe(LESS);
    // Whoever reads nearly all of it renews it, though a longer note of their own makes the share a little smaller.
    later(3 * MINUTE); const next = await ask(t, lease, uuid, 90_000); await settle(t, next.ref, { input: 6000, cacheRead: 45_000, cacheWrite: 0 });
    later(3 * MINUTE); expect((await ask(t, lease, uuid, 90_000)).held).toBe(LESS);
    // Claude lets go of it after five minutes without a call.
    later(5 * MINUTE); expect((await ask(t, lease, uuid, 90_000)).held).toBe(WHOLE);
  });
});

/** Takes a test for a Mac, whose helper then says its first word: only that shows that it plays. */
const go = async (t: T, w: Who, uuid: string, mac?: string) => { const { lease } = await t.mutation(i.runs.take, { ...w.me, plays, uuid, ...(mac ? { mac } : {}) }); await t.mutation(i.runs.beat, { uuid, lease }); return lease; };

describe("versions on a Mac", () => {
  test("play one after another, and all their people come for the same reasons", async () => {
    const t = start(), w = await boss(t), [a, b] = ids(2) as [string, string];
    await begin(t, w, [a, b]);
    expect(await code(t.mutation(i.runs.take, { ...w.me, plays, uuid: b }))).toBe("invalid");
    await t.mutation(i.runs.take, { ...w.me, plays, uuid: a });
    const first = await run(t, a);
    await t.run(async (x) => { for (const [visit, situation] of [["V01", "You need one."], ["V02", "A friend has one."]]) await x.db.insert("visits", { run: first._id, visit: visit!, body: JSON.stringify({ situation }), updatedAt: NOW }); });
    await end(t, a);
    expect(await t.mutation(i.runs.take, { ...w.me, plays, uuid: b })).toMatchObject({ situations: { V01: "You need one.", V02: "A friend has one." } });
  });
});

describe("an app from before battles and what is met part by part", () => {
  const old = (type: string | null) => ({ body: JSON.stringify({ setup: { mode: "motivation", personas: [{}, {}], ...(type ? { subject: { type, title: "Idea", files: [], fields: {} } } : {}) } }) });
  const said = async (reply: Promise<unknown>) => reply.then(() => "ok", (e) => { const d = typeof e.data === "string" ? JSON.parse(e.data) : e.data; return String(d?.message ?? e); });
  test("is given neither, and hears which version is needed", async () => {
    const t = start(), w = await boss(t), [idea, battle, page, website, later_] = ids(5) as [string, string, string, string, string];
    await begin(t, w, [idea]); await begin(t, w, [battle], old(null)); await begin(t, w, [page], old("page")); await begin(t, w, [website], old(null));
    await begin(t, w, [later_], old("page"));
    for (const [uuid, is] of [[battle, { battle: true }], [later_, { subject: "hologram" }]] as const) { const r = await run(t, uuid); await t.run((c) => c.db.patch(r._id, is)); }
    const take = (uuid: string, plays?: string[]) => said(t.mutation(i.runs.take, { ...w.me, uuid, ...(plays ? { plays } : {}) }));
    for (const uuid of [idea, battle]) { expect(await take(uuid)).toBe("This test needs climbOS for Mac 1.8.0 or later. Update climbOS on this Mac, then play it here."); expect(await take(uuid, [])).toContain("1.8.0"); expect((await run(t, uuid)).status).toBe("queued"); }
    expect(await take(later_, plays)).toBe("This test needs a newer climbOS for Mac. Update climbOS on this Mac, then play it here.");
    // What 1.7.9 played goes on as before, and each needs only its own word.
    expect([await take(page), await take(website), await take(idea, ["battle"]), await take(idea, ["reads"]), await take(battle, ["battle"])]).toEqual(["ok", "ok", expect.stringContaining("1.8.0"), "ok", "ok"]);
  });
  test("is told the number that the Mac app will really have", () => {
    // Before its release the app is still 1.7.9, and after it nobody may be sent to a version that doesn't exist.
    const version = /MARKETING_VERSION = ([\d.]+)/.exec(readFileSync(new URL("../../mac/Config/Version.xcconfig", import.meta.url), "utf8"))![1]!, number = (x: string) => x.split(".").reduce((n, p) => n * 1000 + Number(p), 0);
    for (const since of Object.values(MAC_SINCE)) expect(version === "1.7.9" || number(version) >= number(since), `the app is ${version} and tests ask for ${since}`).toBe(true);
  });
  test("isn't offered one by itself, and its chat app goes on with other work and says why one stays", async () => {
    const t = start(), w = await boss(t), [a, b, c] = ids(3) as [string, string, string], chat = { source: "chat", chat: "Claude Desktop" };
    await begin(t, w, [a]); await begin(t, w, [b], chat); later(2 * MINUTE);
    expect((await t.query(i.runs.forMac, { ...w.me, mac: "mac-a", plays: ["battle"] })).next).toBeNull();
    const next = (more: object = {}) => t.mutation(i.localMcp.next, { ...w.me, app: "Claude Desktop", ...more });
    expect(await next()).toEqual({ none: true, old: "This test needs climbOS for Mac 1.8.0 or later. Update climbOS on this Mac, then play it here." });
    await begin(t, w, [c], { ...chat, ...old("page") }); expect(await next()).toMatchObject({ test: c }); expect(await next({ plays })).toMatchObject({ test: b });
  });
});

describe("a test that waits for its Mac", () => {
  const mine = (t: T, w: Who, mac = "mac-a") => t.query(i.runs.forMac, { ...w.me, mac, plays });
  const drop = (t: T) => t.run(async (c) => { const { dropLostMacs } = await import("../convex/runs"); await dropLostMacs(c); });
  test("is taken up by the Mac that had it, and by another only after a day", async () => {
    const t = start(), w = await boss(t), [a] = ids(1) as [string];
    await begin(t, w, [a]); await go(t, w, a, "mac-a");
    // Its Mac went to sleep: nothing says so, but the lease runs out.
    expect((await mine(t, w)).next).toBeNull();
    later(2 * MINUTE);
    expect((await mine(t, w)).next).toMatchObject({ uuid: a, what: "Idea" });
    expect((await mine(t, w, "mac-b")).next).toBeNull();
    later(DAY);
    expect((await mine(t, w, "mac-b")).next).toMatchObject({ uuid: a });
    // Whoever is first has it, and the other hears so.
    await go(t, w, a, "mac-b");
    expect(await code(t.mutation(i.runs.take, { ...w.me, plays, uuid: a, mac: "mac-a" }))).toBe("invalid");
    expect([(await mine(t, w)).next, (await mine(t, w, "mac-b")).next]).toEqual([null, null]);
    // A person may always press the button, on any Mac.
    later(2 * MINUTE); expect(await code(t.mutation(i.runs.take, { ...w.me, plays, uuid: a, mac: "mac-a" }))).toBe("ok");
  });
  /** A website test, which a Mac with the sign-in or on the right network alone can play. */
  const site = (more: object) => ({ body: JSON.stringify({ setup: { mode: "motivation", personas: [{}, {}] } }), ...more });
  test("never moves to another Mac by itself when only its own can play it: it starts from a sign-in there, or its website is on that Mac's network", async () => {
    for (const only of [{ signedIn: true }, { host: "localhost" }, { host: "192.168.1.20" }, { host: "shop.local" }, { host: "[::1]" }, { host: "10.0.0.4:3000" }]) {
      const t = start(), w = await boss(t), [a] = ids(1) as [string];
      await begin(t, w, [a], site(only)); await go(t, w, a, "mac-a"); later(2 * DAY);
      expect([(await mine(t, w)).next?.uuid, (await mine(t, w, "mac-b")).next], JSON.stringify(only)).toEqual([a, null]);
      // A person may press the button there, and is told what is missing.
      expect(await t.query(i.runs.get, { ...w.me, uuid: a })).toMatchObject({ mac: "mac-a", only: "signedIn" in only ? "signIn" : "network" });
      expect(await code(t.mutation(i.runs.take, { ...w.me, plays, uuid: a, mac: "mac-b" }))).toBe("ok");
    }
    const t = start(), w = await boss(t), [a] = ids(1) as [string];
    await begin(t, w, [a], site({ host: "10downingstreet.com" })); await go(t, w, a, "mac-a"); later(2 * DAY);
    expect((await mine(t, w, "mac-b")).next?.uuid).toBe(a); expect((await t.query(i.runs.get, { ...w.me, uuid: a })).only).toBeNull();
  });
  test("knows such addresses as the engine does", () => {
    for (const h of ["localhost", "app.localhost", "shop.local", "nas.home", "a.lan", "b.internal", "c.test", "0.0.0.0", "10.1.2.3", "127.0.0.1", "169.254.1.1", "192.168.0.9", "172.16.0.1", "172.31.0.1", "172.32.0.1", "[::1]", "shop.com", "local.shop.com", "11.1.2.3", "192.169.0.1"]) {
      expect([h, privateHost(h)]).toEqual([h, isPrivate(`http://${h}/`)]); expect([h, privateHost(`${h}:3000`)]).toEqual([h, isPrivate(`http://${h}:3000/`)]);
    }
  });
  test("nor when its address only turned out to be on that Mac's network, as with a company's own names", async () => {
    const t = start(), w = await boss(t), [a] = ids(1) as [string];
    await begin(t, w, [a], site({ host: "intranet.shop.com" })); const lease = await go(t, w, a, "mac-a");
    await t.mutation(i.runs.near, { uuid: a, lease }); later(2 * DAY);
    expect([(await mine(t, w)).next?.uuid, (await mine(t, w, "mac-b")).next]).toEqual([a, null]);
    expect(await code(t.mutation(i.runs.near, { uuid: a, lease: "another".repeat(4) }))).toBe("lost_lease");
  });
  test("belongs to a Mac only once it really plays there, and a try that is refused changes neither whose it is nor how long it has waited", async () => {
    const t = start(), w = await boss(t), [a] = ids(1) as [string];
    await begin(t, w, [a]); await go(t, w, a, "mac-a"); const was = await run(t, a);
    // The other Mac tries every few minutes and is refused by its app each time, which nobody hears of here.
    for (later(2 * DAY); Date.now() < NOW + 6 * DAY; later(DAY / 2)) await t.mutation(i.runs.take, { ...w.me, plays, uuid: a, mac: "mac-b" });
    expect(await run(t, a)).toMatchObject({ mac: "mac-a", updatedAt: was.updatedAt });
    expect((await mine(t, w)).next).toMatchObject({ uuid: a });
    // Busy with another test: its helper gives it back at once, which is a refusal too.
    const { lease } = await t.mutation(i.runs.take, { ...w.me, plays, uuid: a, mac: "mac-b" }); await t.mutation(i.runs.letGo, { uuid: a, lease, paused: false });
    expect(await run(t, a)).toMatchObject({ mac: "mac-a", updatedAt: was.updatedAt, status: "queued" });
    later(1.1 * DAY); await drop(t); expect(await run(t, a)).toMatchObject({ status: "failed", headline: "This test waited 7 days for its Mac, so it ended." });
  });
  test("starts to wait anew when it did play, or when its owner did something to it", async () => {
    const t = start(), w = await boss(t), [a, b] = ids(2) as [string, string];
    await begin(t, w, [a]); await begin(t, w, [b]); await go(t, w, a, "mac-a"); await t.mutation(i.runs.take, { ...w.me, plays, uuid: b, mac: "mac-a" });
    later(5 * DAY); await go(t, w, a, "mac-b"); await t.mutation(i.runs.control, { ...w.me, uuid: b, command: "resume" });
    later(3 * DAY); await drop(t); expect([(await run(t, a)).status, (await run(t, a)).mac, (await run(t, b)).status]).toEqual(["running", "mac-b", "queued"]);
  });
  test("waits for seven days and then counts as stopped, unless a chat app plays it", async () => {
    const t = start(), w = await boss(t), [a, b] = ids(2) as [string, string];
    await begin(t, w, [a]); await begin(t, w, [b], { source: "chat", chat: "Claude Desktop" });
    later(6.9 * DAY); await drop(t); expect((await run(t, a)).status).toBe("queued");
    later(0.2 * DAY); await drop(t); expect(await run(t, a)).toMatchObject({ status: "failed", headline: "This test waited 7 days for its Mac, so it ended." });
    expect((await run(t, b)).status).toBe("queued");
  });
  test("counts as somebody's for its first day when no Mac has said that it is theirs, as an older app never does", async () => {
    const t = start(), w = await boss(t), [a, b] = ids(2) as [string, string];
    await begin(t, w, [a]); await go(t, w, a); later(1000); await begin(t, w, [b]);
    later(0.9 * DAY); expect((await mine(t, w)).next).toBeNull();
    later(0.2 * DAY); expect((await mine(t, w)).next).toMatchObject({ uuid: a });
    // Refused at its start, it is still that Mac's to try.
    await t.mutation(i.runs.take, { ...w.me, plays, uuid: b, mac: "mac-b" }); await end(t, a); later(2 * MINUTE); expect((await mine(t, w, "mac-b")).next).toMatchObject({ uuid: b });
  });
  test("isn't taken up when its owner paused it or when it waits for credits", async () => {
    const t = start(), w = await boss(t), [a] = ids(1) as [string];
    await begin(t, w, [a]); await go(t, w, a, "mac-a"); expect((await mine(t, w)).next).toBeNull();
    later(2 * MINUTE); expect((await mine(t, w)).next).toMatchObject({ uuid: a });
    const set = async (more: object) => { const r = await run(t, a); await t.run((c) => c.db.patch(r._id, more as never)); return (await mine(t, w)).next; };
    expect(await set({ status: "paused", pause: "owner" })).toBeNull(); expect(await set({ status: "paused", pause: "credit" })).toBeNull();
    expect(await set({ status: "paused", pause: "owner", stage: "climbOS can’t listen to anything right now, so the test waits. It goes on by itself." })).toMatchObject({ uuid: a });
  });
  test("lets versions follow each other by themselves, on the same Mac", async () => {
    const t = start(), w = await boss(t), [a, b] = ids(2) as [string, string];
    await begin(t, w, [a, b]); await go(t, w, a, "mac-a");
    expect((await mine(t, w)).next).toBeNull(); await end(t, a);
    expect([(await mine(t, w)).next?.uuid, (await mine(t, w, "mac-b")).next]).toEqual([b, null]);
  });
  test("is named to its owner when it waits for a chat app, which nobody calls for them, and versions wait in line there too", async () => {
    const t = start(), w = await boss(t), [a, b] = ids(2) as [string, string];
    await begin(t, w, [a, b], { source: "chat", chat: "Claude Desktop" }); later(2 * MINUTE);
    expect(await mine(t, w)).toMatchObject({ next: null, chat: { uuid: a, app: "Claude Desktop" } });
    const next = () => t.mutation(i.localMcp.next, { ...w.me, plays, app: "Claude Desktop" });
    await t.run(async (c) => { const r = (await c.db.query("runs").withIndex("by_uuid", (q) => q.eq("uuid", a)).unique())!; await c.db.patch(r._id, { status: "paused", pause: "owner" }); });
    expect(await next()).toEqual({ none: true }); await end(t, a, { pause: undefined }); expect(await next()).toMatchObject({ test: b });
  });
  test("isn't given to a chat app on another Mac either, when its website is on the network of its own", async () => {
    const t = start(), w = await boss(t), [a, b] = ids(2) as [string, string], chat = { source: "chat", chat: "Claude Desktop" }, next = (mac?: string) => t.mutation(i.localMcp.next, { ...w.me, plays, app: "Claude Desktop", ...(mac ? { mac } : {}) });
    await begin(t, w, [a], { ...site({ host: "localhost" }), ...chat }); expect(await next()).toMatchObject({ test: a }); await go(t, w, a, "mac-a"); later(2 * DAY);
    for (const mac of ["mac-b", undefined]) expect(await next(mac)).toEqual({ none: true, there: expect.stringMatching(/localhost.*only the Mac it was started on/) });
    expect(await next("mac-a")).toMatchObject({ test: a });
    // What waits behind it isn't held up.
    await begin(t, w, [b], chat); expect(await next("mac-b")).toMatchObject({ test: b });
  });
  test("is nobody else's, and no browser hears of it", async () => {
    const t = start(), w = await boss(t), [a] = ids(1) as [string]; await begin(t, w, [a]); later(2 * MINUTE);
    await t.run(async (c) => { const s = (await c.db.query("sessions").first())!; await c.db.patch(s._id, { client: "web" }); });
    expect(await mine(t, w)).toEqual({ next: null, chat: null });
  });
});
