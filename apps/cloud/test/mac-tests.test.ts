// Tests that a Mac plays: what they take in credits, which of them waits for whom, and who may go on with one. No Claude is asked.
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { Id } from "../convex/_generated/dataModel";
import { internal as i } from "../convex/_generated/api";
import { b64url, DAY, MINUTE, sha256 } from "../convex/lib";
import { charge, cost, CREDIT, DOLLAR, SERVER } from "../convex/money";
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
    const here = await t.mutation(i.runs.take, { ...w.me, uuid: mac });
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
    const { lease } = await t.mutation(i.runs.take, { ...w.me, uuid: mac });
    expect((await call(t, mac, lease, "listen")).charged).toBe(charge(cost("gemini-3.8-flash", used)));
  });
});

describe("versions on a Mac", () => {
  test("play one after another, and all their people come for the same reasons", async () => {
    const t = start(), w = await boss(t), [a, b] = ids(2) as [string, string];
    await begin(t, w, [a, b]);
    expect(await code(t.mutation(i.runs.take, { ...w.me, uuid: b }))).toBe("invalid");
    await t.mutation(i.runs.take, { ...w.me, uuid: a });
    const first = await run(t, a);
    await t.run(async (x) => { for (const [visit, situation] of [["V01", "You need one."], ["V02", "A friend has one."]]) await x.db.insert("visits", { run: first._id, visit: visit!, body: JSON.stringify({ situation }), updatedAt: NOW }); });
    await end(t, a);
    expect(await t.mutation(i.runs.take, { ...w.me, uuid: b })).toMatchObject({ situations: { V01: "You need one.", V02: "A friend has one." } });
  });
});
