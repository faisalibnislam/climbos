// What climbOS's own key spends in a month, when many tests write at once: each request adds to a small row of its own, and the total is added up once a minute.
import { convexTest } from "convex-test";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { internal as i } from "../convex/_generated/api";
import schema from "../convex/schema";
import { b64url, sha256 } from "../convex/lib";
import { DOLLAR } from "../convex/money";
import { addTo, SLOTS, spentIn } from "../convex/months";
import { runningLow } from "../convex/models";
import { createTeam } from "../convex/teams";

const modules = import.meta.glob("../convex/**/*.ts"), NOW = Date.UTC(2027, 0, 11, 9), MONTH = "2027-01", start = () => convexTest(schema, modules);
type T = ReturnType<typeof start>;
beforeEach(() => { vi.useFakeTimers({ now: NOW }); Object.assign(process.env, { MAIL: "off", SEAL_KEY: b64url(new Uint8Array(32).fill(7)), STAFF_EMAILS: "boss@climbos.test" }); });
afterEach(() => { vi.useRealTimers(); });
async function ann(t: T, limit = 100) {
  const token = "token-ann", hash = await sha256(token);
  return await t.run(async (c) => {
    const user = await c.db.insert("users", { email: "ann@x.test", name: "Ann", staff: false, recovery: [], createdAt: 1 });
    await c.db.insert("sessions", { hash, user, stage: "full", client: "web", device: "Test", createdAt: 1, seenAt: 1, provedAt: NOW, expiresAt: NOW * 2 });
    await c.db.insert("settings", { by: user, updatedAt: 1, monthLimit: limit * DOLLAR });
    const team = await createTeam(c, user, "Team"); await c.db.patch(team, { house: true, balance: 0 });
    return { token, team };
  });
}
const total = (t: T, cost: number, held = 0) => t.run((c) => c.db.insert("months", { month: MONTH, cost: cost * DOLLAR, held: held * DOLLAR }));
const kept = (t: T) => t.run(async (c) => { const m = await c.db.query("months").first(); return m && { cost: m.cost, held: m.held }; });
const sum = (t: T) => t.run((c) => spentIn(c, MONTH));
const ask = (t: T, a: { token: string; team: never }, ref: string, estimate = 300_000) => t.mutation(i.credits.reserve, { by: a, run: null, ref, model: "claude-haiku-5-5", estimate, pastLimit: false } as never);

test("with room to spare, a request leaves the month's total alone and is still counted", async () => {
  const t = start(), a = await ann(t); await total(t, 10);
  expect(await ask(t, a as never, "one")).toMatchObject({ ok: true });
  expect(await kept(t)).toEqual({ cost: 10 * DOLLAR, held: 0 });
  expect(await sum(t)).toEqual({ cost: 10 * DOLLAR, held: 300_000 });
  await t.mutation(i.credits.settle, { ref: "one", model: "claude-haiku-5-5", usage: { input: 1_000_000, output: 0, cacheRead: 0, cacheWrite: 0 } });
  expect(await kept(t)).toEqual({ cost: 10 * DOLLAR, held: 0 });
  const after = await sum(t); expect(after!.held).toBe(0); expect(after!.cost).toBeGreaterThan(10 * DOLLAR);
});
test("once a minute the total takes everything in, and nothing is counted twice", async () => {
  const t = start(); await ann(t); await total(t, 10, 1);
  await t.run(async (c) => { for (let n = 0; n < 3 * SLOTS; n++) await addTo(c, MONTH, DOLLAR, n % 2 ? DOLLAR : -DOLLAR); });
  const before = await sum(t); expect(before).toEqual({ cost: (10 + 3 * SLOTS) * DOLLAR, held: DOLLAR });
  await t.mutation(i.models.addUpMonth, {}); expect(await kept(t)).toEqual(before); expect(await sum(t)).toEqual(before);
  await t.mutation(i.models.addUpMonth, {}); expect(await sum(t)).toEqual(before);
});
test("the first request of a month starts its total", async () => {
  const t = start(), a = await ann(t); expect(await ask(t, a as never, "one")).toMatchObject({ ok: true });
  expect(await sum(t)).toEqual({ cost: 0, held: 300_000 }); await t.mutation(i.models.addUpMonth, {}); expect(await kept(t)).toEqual({ cost: 0, held: 300_000 });
});
test("near the limit every request is added up exactly, so it is never passed", async () => {
  const t = start(), a = await ann(t, 100); await total(t, 90);
  // The total still says 90, but what was added since leaves no room.
  await t.run((c) => addTo(c, MONTH, 4.9 * DOLLAR, 0));
  expect(await t.run((c) => runningLow(c))).toBe(false);
  await t.run((c) => addTo(c, MONTH, 0.2 * DOLLAR, 0));
  expect(await t.run((c) => runningLow(c))).toBe(true); expect(await ask(t, a as never, "one")).toEqual({ ok: false, reason: "month" });
});
test("a small limit is always added up exactly", async () => {
  const t = start(), a = await ann(t, 5); await total(t, 0); await t.run((c) => addTo(c, MONTH, 4.9 * DOLLAR, 0));
  expect(await ask(t, a as never, "one")).toEqual({ ok: false, reason: "month" });
});
test("the owner still hears when half is used, from the minute's total", async () => {
  const t = start(), a = await ann(t, 400); await total(t, 150); await t.run((c) => addTo(c, MONTH, 60 * DOLLAR, 0));
  await t.mutation(i.models.addUpMonth, {});
  expect((await t.run((c) => c.db.query("outbox").collect())).map((m) => m.subject)).toEqual(["Half of Claude’s budget for this month is left"]); void a;
});
