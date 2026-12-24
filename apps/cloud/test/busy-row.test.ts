// Every request to Claude counts money on a test's row, and every step of every visitor used to write the same row: 524 collisions in three days (Convex insights, 2026-12-25).
import { convexTest } from "convex-test";
import { expect, test, vi } from "vitest";
import { internal as i } from "../convex/_generated/api";
import schema from "../convex/schema";
const modules = import.meta.glob("../convex/**/*.ts"), NOW = Date.UTC(2027, 0, 11, 9);
test("a step that changes only a visit leaves the test's row alone for a moment, and is still there for whoever follows", async () => {
  vi.useFakeTimers({ now: NOW }); // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const t = convexTest(schema, modules) as any, uuid = crypto.randomUUID();
  const id = await t.run(async (c: any) => { const user = await c.db.insert("users", { email: "a@x.test", name: "A", staff: false, recovery: [], createdAt: 1 }), team = await c.db.insert("teams", { name: "T", owner: user, balance: 0, held: 0, defaults: { spendLimit: 1, visitorCount: 1, parallel: 1 }, updatedAt: 1, createdAt: 1 }); // eslint-disable-line @typescript-eslint/no-explicit-any
    return await c.db.insert("runs", { team, uuid, host: "e.com", status: "running", visitors: 2, done: 0, charged: 0, held: 0, limit: 1, attempts: 1, place: "cloud", source: "web", date: NOW, updatedAt: NOW, lease: "L", leaseUntil: NOW + 60_000 }); });
  const row = () => t.run((c: any) => c.db.get(id)), save = (body: string, more = {}) => t.mutation(i.runs.save, { uuid, by: { lease: "L" }, visits: [{ visit: "V01", body }], ...more }); // eslint-disable-line @typescript-eslint/no-explicit-any
  vi.setSystemTime(NOW + 500); await save("one"); expect((await row()).updatedAt).toBe(NOW);
  const [visit] = await t.run((c: any) => c.db.query("visits").collect()); expect([visit.body, visit.updatedAt]).toEqual(["one", NOW + 500]); // eslint-disable-line @typescript-eslint/no-explicit-any
  vi.setSystemTime(NOW + 600); await save("two", { done: 1 }); expect([(await row()).updatedAt, (await row()).done]).toEqual([NOW + 600, 1]);
  vi.setSystemTime(NOW + 2200); await save("three"); expect((await row()).updatedAt).toBe(NOW + 2200);
  vi.useRealTimers();
});
