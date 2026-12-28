// Admin's pages for prices, tests, health and what was changed: who may see and change what, and that a buyer always gets what their checkout promised.
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { Id } from "../convex/_generated/dataModel";
import { internal as i } from "../convex/_generated/api";
import schema from "../convex/schema";
import { b64url, DAY, sha256 } from "../convex/lib";
import { CREDIT, creditsOf, feeOf, PACKS, promised } from "../convex/money";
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

describe("what a package brings", () => {
  test("is what is left after Polar's fee, with the profit on top of cost", () => {
    expect(PACKS.map((p) => creditsOf(p, 20))).toEqual([1500, 4660, 7830, 15_750]);
    for (const p of PACKS) for (const profit of [0, 5, 20, 33.3, 100, 400]) { const cost = creditsOf(p, profit) * 0.005, left = p - feeOf(p) - cost; expect(left).toBeGreaterThanOrEqual(cost * (profit / 100) - 1e-9); expect(left).toBeLessThan(cost * (profit / 100) + 0.05 * (1 + profit / 100) + 1e-9); }
  });
  test("stays as it was until a profit is chosen, and for packages that aren't sold any more", () => {
    expect(PACKS.map((p) => creditsOf(p))).toEqual([1000, 3300, 6000, 15_000]); expect(creditsOf(5, 20)).toBe(500); expect(creditsOf(25, 20)).toBe(2500); expect(creditsOf(7, 20)).toBe(0);
  });
  test("a promise is kept only when it could be one of climbOS's", () => {
    expect(promised(1500, 10, 100)).toBe(1500); for (const no of [undefined, 0, -5, 1.5, Number.NaN, 2001, 1e9]) expect(promised(no, 10, 20)).toBe(1500);
  });
});
describe("the prices", () => {
  test("only the platform owner reads and changes them, and every change is written down", async () => {
    const t = start(), boss = await join(t, "boss@climbos.test"), sue = await join(t, "sue@climbos.test"), ann = await join(t, "ann@example.com");
    for (const w of [sue, ann]) { expect(await said(t.query(i.models.pricing, { token: w.token }))).not.toBe("ok"); expect(await said(t.mutation(i.models.setProfit, { token: w.token, profit: 10 }))).not.toBe("ok"); expect(await said(t.mutation(i.models.setBills, { token: w.token, bills: [] }))).not.toBe("ok"); }
    expect(await t.query(i.models.pricing, { token: boss.token })).toMatchObject({ profit: null, since: null, before: [], bills: [], tries: 20 });
    await t.mutation(i.models.setProfit, { token: boss.token, profit: 20 }); vi.setSystemTime(NOW + DAY); await t.mutation(i.models.setProfit, { token: boss.token, profit: 25 }); await t.mutation(i.models.setProfit, { token: boss.token, profit: 25 });
    expect(await t.query(i.models.pricing, { token: boss.token })).toMatchObject({ profit: 25, tries: 25, since: NOW + DAY, before: [{ profit: 20, until: NOW + DAY }, { profit: null, until: NOW }], bills: [] });
    for (const bad of [-1, 401, Number.NaN]) expect(await said(t.mutation(i.models.setProfit, { token: boss.token, profit: bad }))).toBe("invalid");
    const log = await t.query(i.admin.activity, { token: boss.token, who: "staff", cursor: null });
    expect(log.rows.map((r) => r.what)).toEqual(["climbOS staff (boss@climbos.test) set the profit on packages to 25%", "climbOS staff (boss@climbos.test) set the profit on packages to 20%"]);
  });
  test("what a package is made of adds up to its price, for any profit someone tries", async () => {
    const t = start(), boss = await join(t, "boss@climbos.test"), of = async (profit?: number) => await t.query(i.models.pricing, { token: boss.token, profit }), near = (n: number) => Math.round(n * 100) / 100;
    expect((await of()).packs.map((p) => [p.price, p.fee, near(p.cost), near(p.left), near(p.abroad), p.today, p.credits])).toEqual([[10, 1, 7.5, 1.5, 1.35, 1000, 1500], [30, 2, 23.3, 4.7, 4.25, 3300, 4660], [50, 3, 39.15, 7.85, 7.1, 6000, 7830], [100, 5.5, 78.75, 15.75, 14.25, 15_000, 15_750]]);
    for (const profit of [0, 7, 100, 9999]) for (const p of (await of(profit)).packs) expect(p.fee + p.cost + p.left).toBeCloseTo(p.price, 9);
    expect(await of()).toMatchObject({ credit: 0.005, servers: 0.4, abroad: 1.5, least: 0, most: 400 }); expect((await of(9999)).tries).toBe(400);
  });
  test("the website, the team's own page and a payment all say the same", async () => {
    const t = start(), boss = await join(t, "boss@climbos.test"), ann = await join(t, "ann@example.com"), credits = async () => ({ site: (await t.query(i.models.prices, {})).packs.map((p) => p.credits), team: (await t.query(i.credits.history, { token: ann.token, team: ann.team })).packs.map((p) => p.credits) });
    expect(await credits()).toEqual({ site: [1000, 3300, 6000, 15_000], team: [1000, 3300, 6000, 15_000] });
    await t.mutation(i.models.setProfit, { token: boss.token, profit: 20 });
    expect(await credits()).toEqual({ site: [1500, 4660, 7830, 15_750], team: [1500, 4660, 7830, 15_750] });
    await buy(t, ann.team, "o1"); expect((await t.run((c) => c.db.get(ann.team)))!.balance).toBe(4660 * CREDIT);
  });
  test("a checkout opened before a change brings what it promised, and credits people have keep their worth", async () => {
    const t = start(), boss = await join(t, "boss@climbos.test"), ann = await join(t, "ann@example.com"), balance = async () => (await t.run((c) => c.db.get(ann.team)))!.balance / CREDIT;
    await t.mutation(i.models.setProfit, { token: boss.token, profit: 20 }); const open = await t.mutation(i.credits.buyer, { token: ann.token, team: ann.team, pack: 30 }); expect(open.credits).toBe(4660);
    await buy(t, ann.team, "o0"); await t.mutation(i.models.setProfit, { token: boss.token, profit: 100 }); expect(await balance()).toBe(4660);
    await buy(t, ann.team, "o1", "p30", { credits: open.credits }); expect(await balance()).toBe(2 * 4660);
    await buy(t, ann.team, "o2"); expect(await balance()).toBe(2 * 4660 + creditsOf(30, 100));
  });
  test("the monthly bills are kept in cents, and nonsense isn't", async () => {
    const t = start(), boss = await join(t, "boss@climbos.test");
    await t.mutation(i.models.setBills, { token: boss.token, bills: [{ name: " Convex ", cents: 2500 }, { name: "Vercel", cents: 2000 }] });
    expect((await t.query(i.models.pricing, { token: boss.token })).bills).toEqual([{ name: "Convex", cents: 2500 }, { name: "Vercel", cents: 2000 }]);
    for (const bad of [[{ name: "", cents: 1 }], [{ name: "x", cents: -1 }], [{ name: "x", cents: 1e9 }], Array.from({ length: 21 }, () => ({ name: "x", cents: 1 }))]) expect(await said(t.mutation(i.models.setBills, { token: boss.token, bills: bad }))).toBe("invalid");
  });
});
describe("tests, days, health and what was changed", () => {
  const run = (t: T, team: Id<"teams">, n: number, status: string, more: object = {}) => t.run((c) => c.db.insert("runs", { team, uuid: `r${n}`, source: "web", place: "cloud", host: "shop.example", status, visitors: 5, done: 1, charged: 1, held: 0, limit: 1, attempts: 0, date: NOW + n, updatedAt: NOW + n, cost: 50_000, ...more } as never));
  test("tests of every team, by what goes on; costs only for the owner; nothing for anybody else", async () => {
    const t = start(), boss = await join(t, "boss@climbos.test"), sue = await join(t, "sue@climbos.test"), ann = await join(t, "ann@example.com");
    await run(t, ann.team, 1, "finished"); await run(t, ann.team, 2, "failed"); await run(t, sue.team, 3, "running", { place: "mac" }); await run(t, ann.team, 4, "queued"); await run(t, ann.team, 5, "finished", { deletedAt: 1 });
    const of = async (w: Who, which: "all" | "going" | "broken") => (await t.query(i.admin.tests, { token: w.token, which, before: null })).rows.map((r) => [r.teamName, r.status, r.cost]);
    expect(await of(boss, "all")).toEqual([["ann’s team", "queued", 50_000], ["sue’s team", "running", 50_000], ["ann’s team", "failed", 50_000], ["ann’s team", "finished", 50_000]]);
    expect(await of(sue, "going")).toEqual([["ann’s team", "queued", null], ["sue’s team", "running", null]]); expect(await of(boss, "broken")).toEqual([["ann’s team", "failed", 50_000]]);
    for (const call of [t.query(i.admin.tests, { token: ann.token, which: "all", before: null }), t.query(i.admin.activity, { token: ann.token, who: "all", cursor: null }), t.query(i.admin.health, { token: ann.token }), t.query(i.admin.daily, { token: ann.token, days: 7 })]) expect(await said(call)).toBe("not_found");
  });
  test("the next page goes on where the last one ended", async () => {
    const t = start(), boss = await join(t, "boss@climbos.test"); for (let n = 0; n < 35; n++) await run(t, boss.team, n, "finished");
    const one = await t.query(i.admin.tests, { token: boss.token, which: "all", before: null }), two = await t.query(i.admin.tests, { token: boss.token, which: "all", before: one.next });
    expect([one.rows.length, two.rows.length, two.next, new Set([...one.rows, ...two.rows].map((r) => r.id)).size]).toEqual([30, 5, null, 35]);
  });
  test("each day stands by itself, empty ones too", async () => {
    const t = start(), boss = await join(t, "boss@climbos.test"), sue = await join(t, "sue@climbos.test"); await t.run(async (c) => { await tally(c, { tests: 3, cost: 700 }, NOW - 2 * DAY); await tally(c, { tests: 1, paid: 1000 }); });
    const days = await t.query(i.admin.daily, { token: boss.token, days: 4 });
    expect(days.map((d) => [d.day, d.tests, d.money!.cost, d.money!.paid])).toEqual([["2027-01-08", 0, 0, 0], ["2027-01-09", 3, 700, 0], ["2027-01-10", 0, 0, 0], ["2027-01-11", 1, 0, 1000]]);
    expect((await t.query(i.admin.daily, { token: sue.token, days: 4 })).every((d) => d.money === null)).toBe(true);
  });
  test("health says what is missing, and never a key", async () => {
    const t = start(), sue = await join(t, "sue@climbos.test"), h = await t.query(i.admin.health, { token: sue.token });
    expect(h).toEqual({ claude: { key: false, calls: 0 }, google: { key: false, restsUntil: null }, runner: null, mail: { set: false, waiting: 0, stuck: 0 }, payments: true, signUp: false, breaking: 0 });
  });
});
