import { convexTest } from "convex-test";
import { beforeEach, expect, test, vi } from "vitest";
import type { Id } from "../convex/_generated/dataModel";
import { internal as i } from "../convex/_generated/api";
import schema from "../convex/schema";
import { sha256 } from "../convex/lib";
import { DOLLAR, EMAIL } from "../convex/money";

const modules = import.meta.glob("../convex/**/*.ts");
beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(1_800_000_000_000); process.env.EMAIL_CHECKS = "on"; process.env.MAIL = "off"; });
const later = (ms: number) => vi.setSystemTime(Date.now() + ms);
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const code = async (reply: Promise<unknown>) => reply.then(() => "ok", (e) => { const d = e.data; return (typeof d === "string" ? JSON.parse(d) : d)?.code ?? String(e); });

/** A team with credit, and its API key. */
async function start(dollars = 10) {
  const t = convexTest(schema, modules), token = "cos_live_test", hash = await sha256(token);
  const team = await t.run(async (c) => {
    const now = Date.now(), user = await c.db.insert("users", { email: "a@a.test", name: "Ann", staff: false, recovery: [], createdAt: now });
    const team = await c.db.insert("teams", { name: "A", owner: user, balance: dollars * DOLLAR, held: 0, createdAt: now, updatedAt: now, defaults: { spendLimit: 1, visitorCount: 1, parallel: 1 } });
    await c.db.insert("apiKeys", { team, name: "k", hash, tail: "test", scopes: ["emails:read", "emails:write"], by: user, createdAt: now });
    return team;
  });
  let n = 0;
  const who = { token, team: null };
  /** In checks, not money. The balance must always be what was bought less what was used. */
  const books = async () => await t.run(async (c) => {
    const x = (await c.db.get(team))!, used = (await c.db.query("usage").collect()).reduce((s, u) => s + u.charge, 0);
    expect(x.balance).toBe(dollars * DOLLAR - used);
    return { used: used / EMAIL, held: x.held / EMAIL };
  });
  const make = (addresses: string[], o: { single?: boolean; key?: string } = {}) => t.mutation(i.emails.create, { ...who, uuid: uuid(++n), source: "api", name: "List", single: o.single ?? false, key: o.key, addresses });
  return { t, team, who, books, make };
}
type T = Awaited<ReturnType<typeof start>>["t"];
const result = (id: Id<"emails">, verdict: "deliverable" | "unknown", cost = 0) => ({ id, verdict, reasons: [verdict === "deliverable" ? ("mailbox_exists" as const) : ("unclear" as const)], acceptsAll: false, mx: ["mx.x.com"], disposable: false, cost });
const names = (n: number, at = "acme.com") => Array.from({ length: n }, (_, k) => `p${k}@${at}`);
const finish = async (t: T) => {
  for (let c = await t.mutation(i.emails.claim, { most: 50 }); c; c = await t.mutation(i.emails.claim, { most: 50 })) await t.mutation(i.emails.save, { lease: c.lease, back: [], results: c.rows.map((r) => result(r.id, "deliverable")) });
};

test("a list: the price is set aside, answers are charged once, Unknown and broken addresses are free", async () => {
  const { t, who, books, make } = await start();
  const l = await make(["ann@acme.com", "ANN@acme.com", "info@acme.com", "x@mailinator.com", "gone@acme.com", "not an address", "bob@gmial.com"]);
  expect(l).toMatchObject({ status: "checking", total: 6, done: 1, counts: { undeliverable: 1 } });
  expect(await books()).toEqual({ used: 0, held: 5 });
  const c = (await t.mutation(i.emails.claim, { most: 50 }))!;
  expect(c.rows.map((r) => r.email)).toEqual(["ann@acme.com", "info@acme.com", "x@mailinator.com", "gone@acme.com", "bob@gmial.com"]);
  expect(await t.mutation(i.emails.claim, { most: 50 })).toBeNull();
  const [ann, info, trash, gone, bob] = c.rows.map((r) => r.id) as [Id<"emails">, Id<"emails">, Id<"emails">, Id<"emails">, Id<"emails">];
  const first = { lease: c.lease, back: [], results: [result(ann, "deliverable", 3900), result(info, "deliverable"), result(trash, "unknown")] };
  await t.mutation(i.emails.save, first);
  await t.mutation(i.emails.save, first); // a repeated save changes nothing
  await t.mutation(i.emails.save, { ...first, lease: "someone else", results: [result(gone, "deliverable")] });
  expect(await books()).toEqual({ used: 3, held: 2 }); // the throwaway address is risky, which is an answer
  await t.mutation(i.emails.save, { lease: c.lease, back: [], results: [result(gone, "unknown"), result(bob, "unknown")] });
  expect(await books()).toEqual({ used: 3, held: 0 });
  expect(await t.query(i.emails.get, { ...who, uuid: l.uuid })).toMatchObject({ status: "finished", done: 6, charged: 3 * EMAIL, counts: { deliverable: 2, risky: 1, undeliverable: 1, unknown: 2 }, row: null });
  const rows = await t.query(i.emails.rows, { ...who, uuid: l.uuid, cursor: null, count: 100 });
  expect(rows.rows.map((r) => [r.email, r.verdict, r.reasons[0], r.suggestion])).toEqual([
    ["ann@acme.com", "deliverable", "mailbox_exists", null], ["info@acme.com", "deliverable", "mailbox_exists", null], ["x@mailinator.com", "risky", "disposable", null],
    ["gone@acme.com", "unknown", "unclear", null], ["not an address", "undeliverable", "invalid_syntax", null], ["bob@gmial.com", "unknown", "unclear", "bob@gmail.com"],
  ]);
  expect((await t.query(i.emails.rows, { ...who, uuid: l.uuid, verdict: "unknown", cursor: null, count: 100 })).rows).toHaveLength(2);
  expect((await t.query(i.emails.rows, { ...who, uuid: null, verdict: "deliverable", cursor: null, count: 1 })).cursor).not.toBeNull();
  expect(await t.run(async (c) => (await c.db.query("usage").collect()).map((u) => [u.model, u.cost, u.charge / EMAIL]))).toEqual([["email", 3900, 3]]);
});
test("credit, the switch, permissions and other teams", async () => {
  const { t, who, make, books } = await start(0.02);
  expect(await code(make(names(4)))).toBe("credit");
  expect(await books()).toEqual({ used: 0, held: 0 });
  const l = await make(names(3), { key: "k" });
  expect((await make(names(3), { key: "k" })).uuid).toBe(l.uuid);
  expect(await code(make(["a@b.com"], { single: true }))).toBe("credit");
  expect(await code(make([]))).toBe("invalid");
  expect(await code(make(names(2), { single: true }))).toBe("invalid");
  process.env.EMAIL_CHECKS = "";
  expect(await code(make(["a@b.com"]))).toBe("not_ready");
  process.env.EMAIL_CHECKS = "on";
  const other = await t.run(async (c) => {
    const user = await c.db.insert("users", { email: "b@b.test", name: "B", staff: false, recovery: [], createdAt: 0 });
    const team = await c.db.insert("teams", { name: "B", owner: user, balance: 0, held: 0, createdAt: 0, updatedAt: 0, defaults: { spendLimit: 1, visitorCount: 1, parallel: 1 } });
    await c.db.insert("apiKeys", { team, name: "k", hash: await sha256("cos_live_b"), tail: "b", scopes: ["emails:read"], by: user, createdAt: 0 });
    return { token: "cos_live_b", team: null };
  });
  expect(await code(t.query(i.emails.get, { ...other, uuid: l.uuid }))).toBe("not_found");
  expect(await code(t.query(i.emails.rows, { ...other, uuid: l.uuid, cursor: null, count: 9 }))).toBe("not_found");
  expect(await code(t.mutation(i.emails.remove, { ...other, uuid: l.uuid }))).toBe("forbidden");
  expect((await t.query(i.credits.balance, other)).balance).toBe(0); // any key may read the balance
  expect(await code(t.query(i.runs.list, who))).toBe("forbidden");
});
test("stop frees what is left, and going on sets it aside again", async () => {
  const { t, who, books, make } = await start(), l = await make(names(10));
  const c = (await t.mutation(i.emails.claim, { most: 4 }))!;
  await t.mutation(i.emails.save, { lease: c.lease, back: [], results: [result(c.rows[0]!.id, "deliverable")] });
  expect(await t.mutation(i.emails.control, { ...who, uuid: l.uuid, command: "stop" })).toMatchObject({ status: "stopped", done: 1 });
  expect(await books()).toEqual({ used: 1, held: 0 });
  await t.mutation(i.emails.save, { lease: c.lease, back: [], results: [result(c.rows[1]!.id, "deliverable")] }); // it was on its way: kept, and free
  expect(await books()).toEqual({ used: 1, held: 0 });
  expect(await t.mutation(i.emails.claim, { most: 50 })).toBeNull();
  await t.mutation(i.emails.control, { ...who, uuid: l.uuid, command: "resume" });
  expect(await books()).toEqual({ used: 1, held: 8 });
  later(11 * 60_000);
  await t.mutation(i.emails.reclaim, {});
  await finish(t);
  expect(await t.query(i.emails.get, { ...who, uuid: l.uuid })).toMatchObject({ status: "finished", done: 10 });
  expect(await books()).toEqual({ used: 9, held: 0 });
});
test("single checks go first, long lists take turns, and a lost runner's rows come back until they are called unknown", async () => {
  const { t, who, books, make } = await start(), a = await make(names(30, "a.com"));
  later(10);
  const b = await make(names(30, "b.com"));
  later(10);
  const one = await make(["solo@c.com"], { single: true }), c = (await t.mutation(i.emails.claim, { most: 10 }))!;
  expect([c.rows[0]!.email, c.rows[1]!.email]).toEqual(["solo@c.com", "p0@a.com"]);
  later(10);
  expect((await t.mutation(i.emails.claim, { most: 10 }))!.rows[0]!.email).toBe("p0@b.com");
  later(10);
  expect((await t.mutation(i.emails.claim, { most: 10 }))!.rows[0]!.email).toBe("p10@a.com");
  for (let n = 0; n < 4; n++) { later(11 * 60_000); await t.mutation(i.emails.reclaim, {}); await t.mutation(i.emails.claim, { most: 0 }); }
  later(11 * 60_000);
  await t.mutation(i.emails.reclaim, {});
  expect(await t.query(i.emails.get, { ...who, uuid: one.uuid })).toMatchObject({ status: "finished", charged: 0, row: { verdict: "unknown", reasons: ["unclear"] } });
  await finish(t);
  for (const l of [a, b]) expect((await t.query(i.emails.get, { ...who, uuid: l.uuid })).status).toBe("finished");
  expect(await books()).toEqual({ used: 60, held: 0 });
  expect((await t.query(i.emails.lists, who)).lists).toHaveLength(2);
});
test("a long list is unpacked in pieces, deleting a list frees its credit, and old ones go after 90 days", async () => {
  const { t, team, who, books, make } = await start(60), l = await make([...names(2500), "broken@"]);
  await t.finishAllScheduledFunctions(vi.runAllTimers);
  expect(await t.run(async (c) => [(await c.db.query("emails").collect()).length, (await c.db.query("emailPieces").collect()).length])).toEqual([2501, 0]);
  expect(await books()).toEqual({ used: 0, held: 2500 });
  await t.mutation(i.emails.remove, { ...who, uuid: l.uuid });
  expect(await books()).toEqual({ used: 0, held: 0 });
  await t.finishAllScheduledFunctions(vi.runAllTimers);
  expect(await t.run(async (c) => [(await c.db.query("emails").collect()).length, (await c.db.query("emailLists").collect()).length])).toEqual([0, 0]);
  await make(names(3));
  later(91 * 86_400_000);
  await t.mutation(i.emails.eraseOld, {});
  await t.finishAllScheduledFunctions(vi.runAllTimers);
  expect(await t.run(async (c) => [(await c.db.query("emails").collect()).length, (await c.db.query("emailLists").collect()).length, (await c.db.get(team))!.held])).toEqual([0, 0, 0]);
  expect(await code(make(names(10_001)))).toBe("invalid");
}, 60_000);
