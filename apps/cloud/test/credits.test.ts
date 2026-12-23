// What customers pay and what the owner keeps. Polar and Claude are never reached.
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { internal as i } from "../convex/_generated/api";
import type { Id } from "../convex/_generated/dataModel";
import schema from "../convex/schema";
import { b64url, sha256 } from "../convex/lib";
import { charge, cost, CREDIT, creditsOf, DOLLAR, PACKS, SERVER } from "../convex/money";

const modules = import.meta.glob("../convex/**/*.ts"), start = () => convexTest(schema, modules);
type T = ReturnType<typeof start>;
beforeEach(() => {
  vi.useFakeTimers(); vi.setSystemTime(Date.UTC(2027, 0, 11, 9)); vi.spyOn(console, "error").mockImplementation(() => {});
  Object.assign(process.env, { MAIL: "off", SEAL_KEY: b64url(new Uint8Array(32).fill(7)), STAFF_EMAILS: "boss@climbos.test,kim@climbos.test", OWNER_EMAILS: "boss@climbos.test", SITE_URL: "https://climbos.test", POLAR_TOKEN: "t", POLAR_API: "https://polar.test", POLAR_PRODUCTS: JSON.stringify({ 10: "p10", 30: "p30", 50: "p50", 100: "p100" }) });
});
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); vi.useRealTimers(); });
const settled = (t: T) => t.finishAllScheduledFunctions(vi.runAllTimers);
const code = async (r: Promise<unknown>) => r.then(() => "ok", (e: { data?: unknown }) => /"code":"(\w+)"/.exec(typeof e.data === "string" ? e.data : JSON.stringify(e.data ?? String(e)))?.[1] ?? String(e));
const ids = new Map<string, Id<"users">>();
/** A signed-in person with a team of their own. */
async function person(t: T, email: string, staff = false, team?: Id<"teams">) {
  const token = `session-of-${email}`, hash = await sha256(token);
  return await t.run(async (c) => {
    const user = await c.db.insert("users", { email, name: email.split("@")[0]!, staff, recovery: [], createdAt: 1 });
    const own = team ?? (await c.db.insert("teams", { name: `${email} team`, owner: user, balance: 0, held: 0, defaults: { spendLimit: 20 * DOLLAR, visitorCount: 10, parallel: 2 }, updatedAt: 1, createdAt: 1 }));
    await c.db.insert("members", { team: own, user, role: team ? "member" : "owner", joinedAt: 1 } as never);
    await c.db.insert("sessions", { user, hash, client: "web", device: "Test", stage: "full", createdAt: Date.now(), seenAt: Date.now(), expiresAt: Date.now() + 9e8 } as never);
    ids.set(token, user); return { token, team: own };
  });
}
const order = (t: T, team: string, id: string, pack: number, more: object = {}) => t.mutation(i.credits.polarOrder, { order: id, product: `p${pack}`, team, paid: pack * 100, refunded: 0, isPaid: true, ...more });
const balance = async (t: T, a: { token: string; team: Id<"teams"> }) => (await t.query(i.credits.balance, a)).balance / CREDIT;

describe("the packages", () => {
  test("give these credits, and leave these margins of the price", () => {
    expect(PACKS.map((p) => [p, creditsOf(p)])).toEqual([[10, 1000], [30, 3300], [50, 6000], [100, 15_000]]);
    // What the credits can cost climbOS at most, the AI and the servers together, against the price.
    const margin = PACKS.map((p) => 1 - (creditsOf(p) * CREDIT) / 2 / DOLLAR / p);
    expect(margin.map((m) => Math.round(m * 1000) / 10)).toEqual([50, 45, 40, 25]);
    // After Polar's 5% and 50 cents.
    expect(PACKS.map((p, n) => Math.round((p * margin[n]! - p * 0.05 - 0.5) * 100) / 100)).toEqual([4, 11.5, 17, 19.5]);
  });
  test("a customer never spends less than climbOS does, whatever a request costs", () => {
    for (const spent of [0, 1, 399, 400, 12_345, 3_000_000]) { expect(charge(spent)).toBe((spent + SERVER) * 2); expect(Number.isInteger(charge(spent))).toBe(true); }
    expect(charge(1000.2)).toBe(Math.ceil((1000.2 + SERVER) * 2));
    // A test of ten visitors, about 125 requests: the servers' share is more than the 2 cents Fly bills for it.
    expect((125 * SERVER) / DOLLAR).toBe(0.05);
  });
});

describe("buying", () => {
  test("adds the package's credits once, however often Polar says so", async () => {
    const t = start(), a = await person(t, "ann@x.test");
    for (const [n, p] of PACKS.entries()) { const before = await balance(t, a); await order(t, a.team, `o${n}`, p); await order(t, a.team, `o${n}`, p); expect((await balance(t, a)) - before).toBe(creditsOf(p)); }
    const { entries, packs, buying } = await t.query(i.credits.history, a);
    expect(entries[0]!.note).toBe("15,000 credits"); expect(buying).toBe(true);
    expect(packs).toEqual(PACKS.map((price) => ({ price, credits: creditsOf(price) })));
  });
  test("a refund takes back the same part of the credits, tax included in what was paid", async () => {
    const t = start(), a = await person(t, "ann@x.test"); await order(t, a.team, "o", 30, { paid: 3750 });
    await order(t, a.team, "o", 30, { paid: 3750, refunded: 1875 }); expect(await balance(t, a)).toBe(1650);
    await order(t, a.team, "o", 30, { paid: 3750, refunded: 1875 }); await order(t, a.team, "o", 30, { paid: 3750, refunded: 3750 }); expect(await balance(t, a)).toBe(0);
  });
  test("an unknown product or an unpaid order adds nothing", async () => {
    const t = start(), a = await person(t, "ann@x.test");
    await t.mutation(i.credits.polarOrder, { order: "x", product: "p5", team: a.team, paid: 500, refunded: 0, isPaid: true }); await order(t, a.team, "y", 10, { isPaid: false });
    expect(await balance(t, a)).toBe(0);
    expect(await code(t.action(i.credits.checkout, { token: a.token, team: a.team, pack: 25 } as never))).not.toBe("ok");
  });
  test("nothing is on sale until every package has its product", async () => {
    const t = start(), a = await person(t, "ann@x.test"); process.env.POLAR_PRODUCTS = JSON.stringify({ 10: "p10" });
    expect((await t.query(i.credits.history, a)).buying).toBe(false);
  });
  test("automatic top-up counts the money paid against its monthly limit, not the credits", async () => {
    const t = start(), a = await person(t, "ann@x.test"), { topUpIfLow } = await import("../convex/topUp"), made: string[] = [];
    vi.stubGlobal("fetch", async (url: string) => { const path = new URL(url).pathname; if (path === "/v1/orders/") made.push(path); return new Response(JSON.stringify(path.includes("/customers/") ? { id: "c" } : { id: `auto${made.length}` }), { status: 200 }); });
    await t.run((c) => c.db.patch(a.team, { topUp: { on: true, pack: 100, below: 500 * CREDIT, monthLimit: 200 * DOLLAR, by: ids.get(a.token)! } }));
    for (const n of [1, 2, 3]) {
      await t.run(async (c) => { await c.db.patch(a.team, { balance: 0 }); await topUpIfLow(c, (await c.db.get(a.team))!); }); await settled(t);
      if (made.length === n) await order(t, a.team, `auto${n}`, 100, { auto: true });
    }
    // $200 a month is two packages of $100, though each brings 15,000 credits.
    expect(made).toHaveLength(2);
  });
});

describe("what the independent review found", () => {
  /** A Polar that takes a while to answer, so two tries can overlap. */
  const polar = (made: string[], paid: string[] = []) => vi.stubGlobal("fetch", async (url: string) => {
    const path = new URL(url).pathname;
    if (path === "/v1/orders/") made.push(path);
    if (path.endsWith("/finalize")) paid.push(path);
    return new Response(JSON.stringify(path.endsWith("/payment-methods") ? { items: [{ type: "card" }] } : path.includes("/customers/") ? { id: "c" } : { id: `auto${made.length}` }), { status: 200 });
  });
  const top = (t: T, a: { team: Id<"teams">; token: string }, more: object = {}) => t.run((c) => c.db.patch(a.team, { balance: 0, topUp: { on: true, pack: 100, below: 500 * CREDIT, monthLimit: 100 * DOLLAR, by: ids.get(a.token)!, ...more } }));
  const low = async (t: T, a: { team: Id<"teams"> }) => { const { topUpIfLow } = await import("../convex/topUp"); await t.run(async (c) => { await topUpIfLow(c, (await c.db.get(a.team))!); }); };
  const topUp = async (t: T, a: { team: Id<"teams"> }) => (await t.run((c) => c.db.get(a.team)))!.topUp!;

  test("a package that isn't sold any more still brings its credits when it is paid", async () => {
    const t = start(), a = await person(t, "ann@x.test");
    process.env.POLAR_PRODUCTS = JSON.stringify({ 5: "p5", 10: "p10", 25: "p25", 30: "p30", 50: "p50", 100: "p100" });
    await order(t, a.team, "old5", 5); await order(t, a.team, "old25", 25);
    expect(await balance(t, a)).toBe(500 + 2500);
    expect((await t.query(i.credits.history, a)).packs.map((p) => p.price)).toEqual([10, 30, 50, 100]);
  });
  test("automatic top-up with such a package charges nothing, and asks for another", async () => {
    const t = start(), a = await person(t, "ann@x.test"), made: string[] = []; polar(made);
    await top(t, a, { pack: 25 }); await low(t, a); await settled(t);
    expect(made).toEqual([]); expect((await topUp(t, a)).problem).toMatch(/isn’t sold any more/);
  });
  test("saving twice while a payment is being made charges once", async () => {
    const t = start(), a = await person(t, "ann@x.test"), made: string[] = [], paid: string[] = []; polar(made, paid);
    await top(t, a); await low(t, a);
    const next = { token: a.token, team: a.team, pack: 100, below: 500 * CREDIT, monthLimit: 100 * DOLLAR };
    await t.mutation(i.topUp.save, next); await t.mutation(i.topUp.save, next); await t.mutation(i.topUp.again, { token: a.token, team: a.team });
    await settled(t);
    expect(made).toHaveLength(1); expect(paid).toHaveLength(1);
  });
  test("two payments under way at once: only the one kept is finished", async () => {
    const t = start(), a = await person(t, "ann@x.test"), made: string[] = [], paid: string[] = []; polar(made, paid);
    await top(t, a, { order: "first" });
    expect(await t.mutation(i.topUp.drafted, { team: a.team, order: "second" })).toBe(false);
    expect((await topUp(t, a)).order).toBe("first");
  });
  test("one product alone opens no checkout and no top-up", async () => {
    const t = start(), a = await person(t, "ann@x.test"), made: string[] = []; polar(made); process.env.POLAR_PRODUCTS = JSON.stringify({ 10: "p10" });
    expect(await code(t.action(i.credits.checkout, { token: a.token, team: a.team, pack: 10 }))).toBe("not_ready");
    await top(t, a, { pack: 10 }); await low(t, a); await settled(t); expect(made).toEqual([]);
  });
});

describe("tests and limits from before credits", () => {
  test("those that counted Claude's price are brought to credits once, and the rest stay", async () => {
    const t = start(), a = await person(t, "ann@x.test"), h = await person(t, "house@x.test");
    await t.run((c) => c.db.patch(h.team, { house: true } as never));
    const base = { host: "x.test", place: "cloud", source: "web", body: "{}", visitors: 5, done: 5, held: 0, attempts: 0, date: 1, updatedAt: 1 } as const;
    const add = (team: Id<"teams">, uuid: string, more: object) => t.run((c) => c.db.insert("runs", { ...base, team, uuid, ...more } as never));
    await add(h.team, "done", { status: "finished", charged: 600_000, cost: 600_000, limit: 2 * DOLLAR, house: true });
    await add(h.team, "waiting", { status: "queued", charged: 0, limit: 2 * DOLLAR });
    await add(a.team, "paid", { status: "finished", charged: 900_000, cost: 600_000, limit: 2 * DOLLAR });
    const saved = (team: Id<"teams">) => ({ team, by: ids.get(h.token)!, host: "x.test", url: "https://x.test", setup: "{}", visitors: 5, limit: 2 * DOLLAR, on: true, hook: "h", kind: "full", every: "month", nextAt: 9e12, drop: 10, createdAt: 1 });
    const mine = await t.run((c) => c.db.insert("schedules", saved(h.team) as never));
    for (let n = 0; n < 2; n++) { await t.mutation(i.toCredits.begin, {}); await settled(t); }
    const run = (uuid: string) => t.run(async (c) => (await c.db.query("runs").withIndex("by_uuid", (q) => q.eq("uuid", uuid)).unique())!);
    expect(await run("done")).toMatchObject({ charged: charge(600_000), limit: 5 * DOLLAR });
    expect(await run("waiting")).toMatchObject({ charged: 0, limit: 5 * DOLLAR });
    expect(await run("paid")).toMatchObject({ charged: 900_000, limit: 2 * DOLLAR });
    expect(await t.run((c) => c.db.get(mine))).toMatchObject({ limit: 5 * DOLLAR });
    expect((await t.run((c) => c.db.get(h.team)))!.defaults.spendLimit).toBe(50 * DOLLAR);
    expect((await t.run((c) => c.db.get(a.team)))!.defaults.spendLimit).toBe(20 * DOLLAR);
  });
});

describe("one unit for everyone, and the real cost for the owner alone", () => {
  const usage = { input: 100_000, output: 5000, cacheRead: 0, cacheWrite: 0 }, model = "claude-opus-5-6", spent = cost(model, usage);
  async function used(t: T, a: { token: string; team: Id<"teams"> }) {
    expect(await t.mutation(i.credits.reserve, { by: { token: a.token, team: a.team, act: { id: "v1", label: "Created 5 visitors", kind: "visitors" } }, run: null, ref: `r${a.team}`, model, estimate: spent, pastLimit: false })).toMatchObject({ ok: true });
    expect(await t.mutation(i.credits.settle, { ref: `r${a.team}`, model, usage })).toMatchObject({ charged: charge(spent) });
  }
  const lines = async (t: T, a: { token: string; team: Id<"teams"> }) => (await t.query(i.spending.list, { token: a.token, team: a.team, from: Date.now() - 1000, to: Date.now() + 1000 })).lines.filter((l) => l.kind === "visitors");
  test("a customer sees credits and no trace of the cost", async () => {
    const t = start(), a = await person(t, "ann@x.test"); await order(t, a.team, "o", 10); await used(t, a);
    const [line] = await lines(t, a); expect(line).toMatchObject({ amount: charge(spent), cost: null });
    expect(await balance(t, a)).toBe(1000 - charge(spent) / CREDIT);
  });
  test("a team climbOS pays for counts the same credits, keeps its balance, and only the owner sees what Claude cost", async () => {
    const t = start(), boss = await person(t, "boss@climbos.test", true), kim = await person(t, "kim@climbos.test", true, boss.team), ann = await person(t, "ann@x.test", false, boss.team);
    await t.run((c) => c.db.patch(boss.team, { house: true } as never)); await used(t, boss);
    expect((await t.run((c) => c.db.get(boss.team)))!.balance).toBe(0);
    expect((await lines(t, boss))[0]).toMatchObject({ amount: charge(spent), cost: spent });
    for (const other of [kim, ann]) expect((await lines(t, other))[0]).toMatchObject({ amount: charge(spent), cost: null });
  });
});
