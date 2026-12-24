// What an independent review of the money code found before sales opened: each case once went wrong.
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { Id } from "../convex/_generated/dataModel";
import { internal as i } from "../convex/_generated/api";
import schema from "../convex/schema";
import { b64url, DAY, seal, sha256 } from "../convex/lib";
import { CREDIT, DOLLAR } from "../convex/money";
import { tally } from "../convex/days";
import { begin } from "../convex/schedules";

const modules = import.meta.glob("../convex/**/*.ts"), NOW = Date.UTC(2027, 0, 11, 9), MONTH = "2027-01";
beforeEach(() => {
  vi.useFakeTimers({ now: NOW });
  Object.assign(process.env, { MAIL: "off", SEAL_KEY: b64url(new Uint8Array(32).fill(7)), STAFF_EMAILS: "boss@climbos.test", SITE_URL: "https://climbos.test", POLAR_TOKEN: "t", POLAR_API: "https://polar.test", POLAR_PRODUCTS: JSON.stringify({ 10: "p10", 30: "p30", 50: "p50", 100: "p100" }) });
  delete process.env.OWNER_EMAILS;
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); for (const k of ["POLAR_TOKEN", "POLAR_API", "POLAR_PRODUCTS"]) delete process.env[k]; });
const start = () => convexTest(schema, modules);
type T = ReturnType<typeof start>;
type Who = { token: string; team: Id<"teams">; user: Id<"users"> };
const said = async (reply: Promise<unknown>) => reply.then(() => "ok", (e) => { const d = typeof e.data === "string" ? JSON.parse(e.data) : e.data; return d?.code ?? String(e); });
const flush = (t: T) => t.finishAllScheduledFunctions(vi.runAllTimers);
async function join(t: T, email: string, team?: Id<"teams">): Promise<Who> {
  const token = `t-${email}`, hash = await sha256(token);
  return await t.run(async (c) => {
    const user = await c.db.insert("users", { email, name: email, staff: email.startsWith("boss"), recovery: [], createdAt: 1 });
    const own = team ?? (await c.db.insert("teams", { name: "Team", owner: user, balance: 0, held: 0, defaults: { spendLimit: 20 * DOLLAR, visitorCount: 10, parallel: 2 }, updatedAt: 1, createdAt: 1 }));
    await c.db.insert("members", { team: own, user, role: team ? "admin" : "owner", joinedAt: 1 });
    await c.db.insert("sessions", { user, hash, client: "web", device: "T", stage: "full", createdAt: NOW, seenAt: NOW, provedAt: NOW * 2, expiresAt: NOW * 2 });
    return { token, team: own, user };
  });
}
const order = (t: T, team: string, id: string, more: object = {}) => t.mutation(i.credits.polarOrder, { order: id, product: "p30", team, paid: 3000, refunded: 0, isPaid: true, ...more });
const settings = (t: T, by: Id<"users">, dollars = 100) => t.run(async (c) => { await c.db.insert("settings", { by, updatedAt: 1, monthLimit: dollars * DOLLAR, key: { sealed: await seal("sk", "climbos"), tail: "abcd", addedAt: 1 } }); });
const month = (t: T, cost: number, held = 0) => t.run(async (c) => { const r = await c.db.query("months").first(); if (r) await c.db.patch(r._id, { cost: cost * DOLLAR, held: held * DOLLAR }); else await c.db.insert("months", { month: MONTH, cost: cost * DOLLAR, held: held * DOLLAR }); });
/** Polar, with a saved card for these people only. */
function polar(cards: string[]) {
  const calls: { path: string; body: Record<string, unknown> }[] = [];
  vi.stubGlobal("fetch", async (url: string, o?: { body?: string }) => {
    const path = new URL(url).pathname, who = /external\/([^/]+)/.exec(path)?.[1]; calls.push({ path, body: o?.body ? JSON.parse(o.body) : {} });
    if (path.endsWith("/payment-methods")) return cards.includes(who!) ? Response.json({ items: [{ type: "card" }] }) : new Response("{}", { status: 404 });
    return Response.json(who ? { id: `cus-${who}` } : { id: "x1", url: "https://polar.test/pay" });
  });
  return calls;
}
const TOP = { pack: 30, below: 500 * CREDIT, monthLimit: 100 * DOLLAR };

describe("whose card is charged", () => {
  test("a person's card is theirs: after a handover the new owner buys once before top-up can be turned on", async () => {
    const t = start(), ann = await join(t, "ann@x.test"), bob = await join(t, "bob@x.test", ann.team), calls = polar([ann.user]);
    await t.action(i.credits.checkout, { token: ann.token, team: ann.team, pack: 30 });
    expect(calls[0]!.body).toMatchObject({ external_customer_id: ann.user, metadata: { team: ann.team } });
    await t.mutation(i.teams.handOver, { token: ann.token, team: ann.team, user: bob.user });
    expect(await said(t.action(i.topUp.set, { token: bob.token, team: ann.team, ...TOP }))).toBe("no_card");
  });
  test("an automatic top-up charges whoever turned it on", async () => {
    const t = start(), ann = await join(t, "ann@x.test"), calls = polar([ann.user]);
    await t.action(i.topUp.set, { token: ann.token, team: ann.team, ...TOP }); await flush(t);
    expect(calls.find((c) => c.path === "/v1/orders/")!.body).toMatchObject({ customer_id: `cus-${ann.user}`, metadata: { team: ann.team } });
  });
});
test("a refund for a team that was erased is written down, and never fails", async () => {
  const t = start(), boss = await join(t, "boss@climbos.test"), ann = await join(t, "ann@x.test"); await order(t, ann.team, "o1");
  await t.run(async (c) => { for (const m of await c.db.query("members").withIndex("by_team", (q) => q.eq("team", ann.team)).collect()) await c.db.delete(m._id); await c.db.delete(ann.team); });
  expect(await said(order(t, ann.team, "o1", { refunded: 3000 }))).toBe("ok");
  expect((await t.run((c) => c.db.query("orders").first()))!.refunded).toBe(3000);
  expect((await t.query(i.admin.totals, { token: boss.token, days: 7 })).money!.now.refunded).toBe(3000);
  expect((await t.query(i.admin.needs, { token: boss.token })).map((n) => [n.kind, n.team])).toEqual([["refund", null]]);
});
test("a top-up that had to wait is tried again by itself, also with nothing left", async () => {
  const t = start(), boss = await join(t, "boss@climbos.test"), ann = await join(t, "ann@x.test"), calls = polar([ann.user]); await settings(t, boss.user); await month(t, 96);
  await t.run((c) => c.db.patch(ann.team, { topUp: { on: true, ...TOP, by: ann.user } }));
  await t.mutation(i.topUp.look, {}); await flush(t); expect(calls).toEqual([]);
  await t.mutation(i.models.setMonthLimit, { token: boss.token, dollars: 1000 });
  await t.mutation(i.topUp.look, {}); await flush(t); expect(calls.map((c) => c.path)).toContain("/v1/orders/");
});

describe("a pause", () => {
  const watch = (t: T, w: Who) => t.run(async (c) => await c.db.insert("schedules", { team: w.team, by: w.user, host: "rival.example", url: "https://rival.example/", setup: "{}", visitors: 3, limit: DOLLAR, kind: "full", hook: "h1", every: "month", drop: 10, on: true, nextAt: NOW + 30 * DAY, createdAt: 1, watch: { name: "Rival" } } as never));
  test("leaves competitor watches on, and looks again the next day", async () => {
    const t = start(), boss = await join(t, "boss@climbos.test"), ann = await join(t, "ann@x.test"); await settings(t, boss.user); await month(t, 96);
    await t.run((c) => c.db.patch(ann.team, { balance: 50 * DOLLAR })); const id = await watch(t, ann);
    await t.run(async (c) => { await begin(c, (await c.db.get(id))!, undefined, true); });
    expect(await t.run((c) => c.db.get(id))).toMatchObject({ on: true, watch: { waits: 1 } });
    expect((await t.run((c) => c.db.query("outbox").collect())).map((m) => m.subject)).toEqual([]);
    const later = await t.run((c) => c.db.system.query("_scheduled_functions").collect()); expect(later.some((f) => f.scheduledTime === NOW + DAY)).toBe(true);
  });
  test("no credits still ends a watch, as before", async () => {
    const t = start(), boss = await join(t, "boss@climbos.test"), ann = await join(t, "ann@x.test"); await settings(t, boss.user); const id = await watch(t, ann);
    await t.run(async (c) => { await begin(c, (await c.db.get(id))!, undefined, true); }); expect((await t.run((c) => c.db.get(id)))!.on).toBe(false);
  });
  const ask = (t: T, by: object, run: string | null, ref: string) => t.mutation(i.credits.reserve, { by, run, ref, model: "claude-haiku-5-5", estimate: 300_000, pastLimit: true } as never);
  test("keeps the last part for tests that run: other calls wait, and so does the line", async () => {
    const t = start(), boss = await join(t, "boss@climbos.test"), ann = await join(t, "ann@x.test"); await settings(t, boss.user);
    await t.run((c) => c.db.patch(ann.team, { balance: 50 * DOLLAR, house: true }));
    const run = (uuid: string, more: object) => t.run(async (c) => { await c.db.insert("runs", { team: ann.team, by: ann.user, uuid, source: "web", place: "cloud", host: "shop.com", body: "{}", status: "queued", visitors: 3, done: 0, charged: 0, held: 0, limit: 20 * DOLLAR, attempts: 0, date: NOW, updatedAt: NOW, ...more } as never); });
    await run("going", { status: "running", lease: "l1", leaseUntil: NOW + DAY, attempts: 1 }); await run("waiting", {}); await month(t, 95.5);
    expect(await ask(t, { token: ann.token, team: ann.team }, null, "a")).toEqual({ ok: false, reason: "month" });
    expect(await t.run(async (c) => (await c.db.query("months").first())!.held)).toBe(0);
    expect(await said(ask(t, { lease: "l1" }, "going", "b"))).not.toBe("month"); expect(await t.mutation(i.runs.claim, {})).toBeNull();
    await t.mutation(i.models.setMonthLimit, { token: boss.token, dollars: 1000 }); expect(await t.mutation(i.runs.claim, {})).toMatchObject({ uuid: "waiting" });
  });
  test("is told to the owner by the same sum that pauses, once", async () => {
    const t = start(), boss = await join(t, "boss@climbos.test"); await settings(t, boss.user); await month(t, 40, 56);
    for (const ref of ["a", "b"]) { await t.run(async (c) => { await c.db.insert("holds", { team: boss.team, ref, amount: 0, customKey: false, house: true, month: MONTH, cost: 0, expiresAt: NOW * 2 } as never); }); await t.mutation(i.credits.settle, { ref, model: "claude-haiku-5-5", usage: { input: 10, output: 10, cacheRead: 0, cacheWrite: 0 } }); }
    expect((await t.run((c) => c.db.query("outbox").collect())).map((m) => m.subject)).toEqual(["New tests and sales have paused"]);
  });
});

describe("with many teams", () => {
  test("a sudden spender is found behind any number of big ones", async () => {
    const t = start(), boss = await join(t, "boss@climbos.test"), today = "2027-01-11";
    await t.run(async (c) => {
      const team = (name: string) => c.db.insert("teams", { name, owner: boss.user, balance: 0, held: 0, defaults: { spendLimit: 1, visitorCount: 1, parallel: 1 }, updatedAt: 1, createdAt: 1 });
      for (let n = 0; n < 130; n++) { const id = await team(`Big ${n}`); for (const period of ["2027-01-09", "2027-01-10", today]) await c.db.insert("spends", { team: id, period, used: 9000 * CREDIT, cost: 0, calls: 1 }); }
      await c.db.insert("spends", { team: await team("New one"), period: today, used: 8000 * CREDIT, cost: 0, calls: 1 });
    });
    await t.mutation(i.alerts.look, {}); await flush(t);
    expect((await t.query(i.admin.needs, { token: boss.token })).map((n) => n.team?.name)).toEqual(["New one"]);
  });
  test("a team let in shows in the list, however many came before it", async () => {
    const t = start(), boss = await join(t, "boss@climbos.test"); const id = await t.run(async (c) => { for (let n = 0; n < 2100; n++) await c.db.insert("teams", { name: `T${n}`, owner: boss.user, balance: 0, held: 0, defaults: { spendLimit: 1, visitorCount: 1, parallel: 1 }, updatedAt: 1, createdAt: 1 }); return await c.db.insert("teams", { name: "Last", owner: boss.user, balance: 0, held: 0, defaults: { spendLimit: 1, visitorCount: 1, parallel: 1 }, updatedAt: 1, createdAt: 1, doors: { mcp: true } }); });
    expect((await t.query(i.doors.list, { token: boss.token })).teams.map((x) => x.id)).toEqual([id]);
  });
  test("the books of every team that used something are checked, not only of the last ones", async () => {
    const t = start(), ann = await join(t, "ann@x.test"); await t.run(async (c) => { await c.db.insert("spends", { team: ann.team, period: "2027-01-10", used: 1, cost: 0, calls: 1 }); await c.db.patch(ann.team, { balance: 5 }); });
    const error = vi.spyOn(console, "error").mockImplementation(() => {}); await t.mutation(i.credits.reconcile, {}); await flush(t);
    expect(error).toHaveBeenCalledWith("BOOKS", ann.team, 5, 0); error.mockRestore();
  });
});
test("a refund the totals saw themselves isn't added again by the filling-in", async () => {
  const t = start(), boss = await join(t, "boss@climbos.test"); await order(t, boss.team, "old");
  await t.run(async (c) => { for (const r of await c.db.query("days").collect()) await c.db.delete(r._id); });
  vi.setSystemTime(NOW + 60_000); await t.run(async (c) => { await tally(c, { tests: 1 }); });
  vi.setSystemTime(NOW + 120_000); await order(t, boss.team, "old", { refunded: 1000 });
  await t.mutation(i.days.fill, {}); await flush(t); await t.mutation(i.days.fill, {}); await flush(t);
  expect((await t.query(i.admin.totals, { token: boss.token, days: 7 })).money!.now).toMatchObject({ paid: 3000, refunded: 1000 });
});
