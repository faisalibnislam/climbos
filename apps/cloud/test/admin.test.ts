// Admin for thousands: totals kept as things happen, pages of people and teams, one team's page, and the list of what needs a person.
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { Doc, Id } from "../convex/_generated/dataModel";
import { internal as i } from "../convex/_generated/api";
import schema from "../convex/schema";
import { b64url, DAY, sha256 } from "../convex/lib";
import { charge, CREDIT, DOLLAR, SERVER } from "../convex/money";
import { tally } from "../convex/days";
import { createTeam } from "../convex/teams";

const modules = import.meta.glob("../convex/**/*.ts"), NOW = Date.UTC(2027, 0, 11, 9);
beforeEach(() => {
  vi.useFakeTimers({ now: NOW });
  Object.assign(process.env, { MAIL: "off", SITE_URL: "https://climbos.test", SEAL_KEY: b64url(new Uint8Array(32).fill(7)), STAFF_EMAILS: "boss@climbos.test,sue@climbos.test", POLAR_TOKEN: "t", POLAR_PRODUCTS: JSON.stringify({ 10: "p10", 30: "p30", 50: "p50", 100: "p100" }) });
  delete process.env.OWNER_EMAILS;
});
afterEach(() => { vi.useRealTimers(); delete process.env.POLAR_TOKEN; delete process.env.POLAR_PRODUCTS; });
const start = () => convexTest(schema, modules);
type T = ReturnType<typeof start>;
type Who = { token: string; team: Id<"teams">; user: Id<"users"> };
const said = async (reply: Promise<unknown>) => reply.then(() => "ok", (e) => { const d = typeof e.data === "string" ? JSON.parse(e.data) : e.data; return d?.code ?? String(e); });
async function join(t: T, email: string, name = email.split("@")[0]!): Promise<Who> {
  const token = `token-${email}`, hash = await sha256(token);
  return await t.run(async (c) => {
    const user = await c.db.insert("users", { email, name, staff: email.endsWith("@climbos.test"), recovery: [], createdAt: Date.now() });
    await c.db.insert("sessions", { hash, user, stage: "full", client: "web", device: "Test", createdAt: 1, seenAt: 1, provedAt: NOW * 2, expiresAt: NOW * 2 });
    return { token, user, team: await createTeam(c, user, `${name}’s team`) };
  });
}
const buy = (t: T, team: string, order: string, product = "p30", more: object = {}) => t.mutation(i.credits.polarOrder, { order, product, team, paid: 3000, refunded: 0, isPaid: true, ...more });
/** One call to Claude, set aside and settled. */
async function spend(t: T, team: Id<"teams">, ref: string, more: Partial<Doc<"holds">> = {}) {
  await t.run(async (c) => { await c.db.insert("holds", { team, ref, amount: 0, customKey: false, expiresAt: Date.now() + 60_000, job: "visitors", ...more } as never); });
  await t.mutation(i.credits.settle, { ref, model: "claude-haiku-5-5", usage: { input: 1_000_000, output: 100_000, cacheRead: 0, cacheWrite: 0 } });
  return (await t.run((c) => c.db.query("usage").withIndex("by_ref", (q) => q.eq("ref", ref)).unique()))!;
}
const totals = (t: T, w: Who, days = 30) => t.query(i.admin.totals, { token: w.token, days });

describe("the totals", () => {
  test("count people, teams, purchases, refunds, credits and cost as they happen, for the owner", async () => {
    const t = start(), boss = await join(t, "boss@climbos.test"), ann = await join(t, "ann@example.com");
    await buy(t, ann.team, "o1"); await buy(t, ann.team, "o1"); await buy(t, ann.team, "o1", "p30", { refunded: 1000 });
    const u = await spend(t, ann.team, "c1"), own = await spend(t, ann.team, "c2", { customKey: true }), free = await spend(t, ann.team, "c3", { house: true });
    const { now, before, money } = await totals(t, boss);
    expect(now).toMatchObject({ teams: 2, sold: 3300 * CREDIT, used: charge(u.cost) });
    expect(before).toMatchObject({ teams: 0, sold: 0, used: 0 });
    // $30 less 5% and 50 cents, $10 given back, and what Claude and the servers cost. The team's own key costs climbOS nothing.
    expect(money!.now).toEqual({ paid: 3000, refunded: 1000, fees: 200, cost: u.cost + free.cost, server: 2 * SERVER, free: free.cost, profit: Math.round((3000 - 1000 - 200) * 10_000 - (u.cost + free.cost) - 2 * SERVER) });
    expect(own.cost).toBeGreaterThan(0);
  });
  test("other staff see how many, never the money; nobody else sees any of it", async () => {
    const t = start(), sue = await join(t, "sue@climbos.test"), ann = await join(t, "ann@example.com"); await join(t, "boss@climbos.test");
    expect(await totals(t, sue)).toMatchObject({ now: { teams: 3 }, money: null });
    for (const call of [totals(t, ann), t.query(i.admin.needs, { token: ann.token }), t.query(i.admin.page, { token: ann.token, what: "teams", cursor: null }), t.query(i.admin.team, { token: ann.token, team: ann.team })]) expect(await said(call)).toBe("not_found");
  });
  test("compare with the days before, and a new day starts a new row", async () => {
    const t = start(), boss = await join(t, "boss@climbos.test");
    await t.run(async (c) => { await tally(c, { tests: 5 }, NOW - 8 * DAY); await tally(c, { tests: 2 }, NOW - 2 * DAY); await tally(c, { tests: 1 }); });
    const { now, before } = await totals(t, boss, 7);
    expect([now.tests, before.tests]).toEqual([3, 5]);
  });
  test("what happened before the totals began is added once, however often it is asked", async () => {
    const t = start(), boss = await join(t, "boss@climbos.test");
    await t.run(async (c) => {
      for (const r of await c.db.query("days").collect()) await c.db.delete(r._id);
      for (let n = 0; n < 3; n++) await c.db.insert("users", { email: `old${n}@example.com`, name: "", staff: false, recovery: [], createdAt: NOW - 3 * DAY });
      await c.db.insert("orders", { order: "old", team: boss.team, credit: 1000 * CREDIT, price: 10, paid: 1000, refunded: 0, at: NOW - 3 * DAY });
    });
    vi.setSystemTime(NOW + 60_000);
    const fill = async () => { await t.mutation(i.days.fill, {}); await t.finishAllScheduledFunctions(() => vi.advanceTimersByTime(10)); };
    await fill(); const first = await totals(t, boss); await fill();
    expect(first.now).toMatchObject({ people: 4, teams: 1, sold: 1000 * CREDIT }); expect((await totals(t, boss)).now).toEqual(first.now);
  });
});

describe("the lists", () => {
  test("come in pages of 50, newest first, to the last one", async () => {
    const t = start(), boss = await join(t, "boss@climbos.test");
    await t.run(async (c) => { for (let n = 0; n < 120; n++) { const user = await c.db.insert("users", { email: `p${n}@example.com`, name: `P${n}`, staff: false, recovery: [], createdAt: NOW }); await c.db.insert("teams", { name: `T${n}`, owner: user, balance: 0, held: 0, createdAt: NOW, updatedAt: NOW, defaults: { spendLimit: 1, visitorCount: 1, parallel: 1 } }); } });
    for (const what of ["people", "teams"] as const) {
      const seen = new Set<string>(); let cursor: string | null = null, sizes = [];
      for (;;) { const p: { rows: { id: string }[]; next: string | null } = await t.query(i.admin.page, { token: boss.token, what, cursor }); sizes.push(p.rows.length); p.rows.forEach((r) => seen.add(r.id)); if (!p.next) break; cursor = p.next; }
      expect(sizes.slice(0, 2)).toEqual([50, 50]); expect(seen.size).toBe(121);
    }
  });
  test("search finds a person by email or name, and a team by its name, its owner or a website it tested", async () => {
    const t = start(), boss = await join(t, "boss@climbos.test"), ann = await join(t, "ann@example.com", "Annika Berg");
    await t.run(async (c) => { await c.db.insert("runs", { team: ann.team, by: ann.user, uuid: "u1", source: "web", place: "cloud", host: "shop.com", status: "finished", visitors: 3, done: 3, charged: 0, held: 0, limit: 1, attempts: 0, date: NOW, updatedAt: NOW } as never); });
    const find = async (text: string) => { const r = await t.query(i.admin.search, { token: boss.token, text }); return [r.users.map((u) => u.email), r.teams.map((x) => x.name)]; };
    expect(await find("ann@")).toEqual([["ann@example.com"], ["Annika Berg’s team"]]);
    expect((await find("Annika"))[0]).toEqual(["ann@example.com"]); expect((await find("Berg"))[1]).toEqual(["Annika Berg’s team"]);
    for (const site of ["shop.com", "https://www.Shop.com/sale"]) expect(await find(site)).toEqual([[], ["Annika Berg’s team"]]);
    expect(await find("other.com")).toEqual([[], []]);
  });
});

describe("one team", () => {
  test("shows its people, purchases, credits and tests, and what it cost only to the owner", async () => {
    const t = start(), boss = await join(t, "boss@climbos.test"), sue = await join(t, "sue@climbos.test"), ann = await join(t, "ann@example.com");
    await buy(t, ann.team, "o1"); const u = await spend(t, ann.team, "c1");
    const seen = await t.query(i.admin.team, { token: boss.token, team: ann.team });
    expect(seen).toMatchObject({ name: "ann’s team", balance: 3300 * CREDIT - u.charge, people: [{ email: "ann@example.com", role: "owner" }], orders: [{ price: 30, paid: 3000, refunded: 0 }], entries: [{ amount: 3300 * CREDIT }], month: { used: u.charge, cost: u.cost } });
    expect((await t.query(i.admin.team, { token: sue.token, team: ann.team })).month).toEqual({ used: u.charge, cost: null });
    await t.run((c) => c.db.patch(ann.team, { deletedAt: NOW }));
    expect(await said(t.query(i.admin.team, { token: boss.token, team: ann.team }))).toBe("not_found");
  });
  test("the teams that cost most this month, without reading every request", async () => {
    const t = start(), boss = await join(t, "boss@climbos.test"), ann = await join(t, "ann@example.com"), max = await join(t, "max@example.com");
    await spend(t, max.team, "m1"); await spend(t, ann.team, "a1"); await spend(t, ann.team, "a2");
    const o = await t.query(i.admin.overview, { token: boss.token });
    expect(o.money!.teams.map((x) => x.name)).toEqual(["ann’s team", "max’s team"]); expect(o.money!.jobs.visitors).toMatchObject({ calls: 3 });
  });
});

describe("what needs a person", () => {
  const needs = async (t: T, w: Who) => (await t.query(i.admin.needs, { token: w.token })).map((n) => [n.kind, n.team?.name ?? null]);
  test("money that arrived without credits, a refund and a card that was refused; done ones go", async () => {
    const t = start(), boss = await join(t, "boss@climbos.test"), ann = await join(t, "ann@example.com");
    await buy(t, "nobody", "lost"); await buy(t, "nobody", "lost");
    await buy(t, ann.team, "o1"); await buy(t, ann.team, "o1", "p30", { refunded: 3000 });
    await t.run((c) => c.db.patch(ann.team, { topUp: { on: true, pack: 30, below: 1, monthLimit: 100 * DOLLAR, by: ann.user } }));
    await t.mutation(i.topUp.trouble, { team: ann.team, problem: "Your card was declined." });
    expect((await needs(t, boss)).sort()).toEqual([["order", null], ["payment", "ann’s team"], ["refund", "ann’s team"]]);
    // Only the first needs someone at once, so the owner gets an email about it.
    expect((await t.run((c) => c.db.query("outbox").collect())).filter((m) => m.to === "boss@climbos.test").map((m) => m.subject)).toEqual(["A payment brought no credits"]);
    const [first] = await t.query(i.admin.needs, { token: boss.token }); await t.mutation(i.admin.dealtWith, { token: boss.token, id: first!.id });
    expect(await needs(t, boss)).toHaveLength(2);
  });
  test("a team whose tests keep breaking, once a day", async () => {
    const t = start(), boss = await join(t, "boss@climbos.test"), ann = await join(t, "ann@example.com");
    const { brokeAgain } = await import("../convex/alerts");
    const broken = (n: number) => t.run(async (c) => { const id = await c.db.insert("runs", { team: ann.team, by: ann.user, uuid: `b${n}`, source: "web", place: "cloud", host: "shop.com", status: "failed", visitors: 3, done: 0, charged: 0, held: 0, limit: 1, attempts: 0, date: Date.now(), updatedAt: Date.now() } as never); await brokeAgain(c, (await c.db.get(id))!); });
    await broken(1); await broken(2); expect(await needs(t, boss)).toEqual([]);
    await broken(3); await broken(4); expect(await needs(t, boss)).toEqual([["tests", "ann’s team"]]);
  });
  test("a team that suddenly uses far more than it did, and not one that always does", async () => {
    const t = start(), boss = await join(t, "boss@climbos.test"), ann = await join(t, "ann@example.com"), max = await join(t, "max@example.com");
    await t.run(async (c) => {
      const row = (team: Id<"teams">, ago: number, n: number) => c.db.insert("spends", { team, period: new Date(NOW - ago * DAY).toISOString().slice(0, 10), used: n * CREDIT, cost: 0, calls: 1 });
      for (let d = 1; d < 10; d++) { await row(ann.team, d, 300); await row(max.team, d, 9000); }
      await row(ann.team, 0, 9000); await row(max.team, 0, 9000);
    });
    await t.mutation(i.alerts.look, {}); await t.mutation(i.alerts.look, {});
    expect(await needs(t, boss)).toEqual([["fast", "ann’s team"]]);
  });
});
