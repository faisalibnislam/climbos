// How many problems are open on each project: kept on its row, so the list of projects never reads the problems themselves.
import { convexTest } from "convex-test";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { Doc, Id } from "../convex/_generated/dataModel";
import { internal as i } from "../convex/_generated/api";
import schema from "../convex/schema";
import { sha256 } from "../convex/lib";
import { note } from "../convex/problems";
import { bytesRead } from "./meter";

const modules = import.meta.glob("../convex/**/*.ts"), NOW = Date.UTC(2027, 0, 11, 9), HOST = "larkfield.example";
beforeEach(() => { vi.useFakeTimers({ now: NOW }); });
afterEach(() => { vi.useRealTimers(); });
type T = ReturnType<typeof start>;
type Who = { token: string; team: Id<"teams">; user: Id<"users"> };
const start = () => convexTest(schema, modules);
async function join(t: T, email = "ann@x.test"): Promise<Who> {
  const token = `token-${email}`, hash = await sha256(token), { createTeam } = await import("../convex/teams");
  return await t.run(async (c) => {
    const user = await c.db.insert("users", { email, name: email, staff: false, recovery: [], createdAt: 1 });
    await c.db.insert("sessions", { hash, user, stage: "full", client: "web", device: "Test", createdAt: 1, seenAt: 1, expiresAt: NOW * 2 });
    return { token, user, team: await createTeam(c, user, email) };
  });
}
const finding = (id: string, more: object = {}) => ({ id, title: `Problem ${id}`, area: "content", severity: "high", recommendation: "Fix it", visitors: ["V01"], ...more });
/** A finished test, whose problems are noted as when its report is saved. */
async function tested(t: T, who: Who, findings: object[], o: Partial<Doc<"runs">> & { checks?: object[] } = {}) {
  const uuid = crypto.randomUUID(), { checks, ...more } = o;
  vi.setSystemTime(Date.now() + 60_000);
  await t.run(async (c) => {
    const id = await c.db.insert("runs", { team: who.team, by: who.user, uuid, host: HOST, body: JSON.stringify({ id: uuid, analysis: { findings }, audit: { checks: checks ?? [] } }), status: "finished", score: 70, visitors: 5, done: 5, charged: 0, held: 0, limit: 1, attempts: 1, place: "cloud", source: "web", date: Date.now(), updatedAt: Date.now(), ...more } as never);
    await note(c, (await c.db.get(id)) as Doc<"runs">);
  });
  return uuid;
}
const listed = async (t: T, { token, team }: Who, host = HOST) => (await t.query(i.projects.list, { token, team })).find((p) => p.host === host)?.problems;
const kept = (t: T, host = HOST) => t.run(async (c) => (await c.db.query("projects").collect()).find((p) => p.host === host)?.open);
const keys = (t: T) => t.run(async (c) => (await c.db.query("problems").collect()).map((p) => p.key));
/** What is kept, what is listed and what is there: all the same. */
async function count(t: T, who: Who, host = HOST) {
  const there = await t.run(async (c) => (await c.db.query("problems").collect()).filter((p) => p.state === "open" && p.host === host).length);
  expect([await kept(t, host), await listed(t, who, host)]).toEqual([there, there]);
  return there;
}
const settle = (t: T) => t.finishAllScheduledFunctions(vi.runAllTimers);

test("the count follows every way a problem opens, closes, joins, parts or goes", async () => {
  const t = start(), ann = await join(t), at = { token: ann.token, team: ann.team };
  const first = await tested(t, ann, [finding("F1"), finding("F2"), finding("F3", { check: "links" })]);
  expect(await count(t, ann)).toBe(3);
  const [a, b, c] = await keys(t) as [string, string, string];
  await t.mutation(i.problems.mark, { ...at, key: a, fixed: true }); expect(await count(t, ann)).toBe(2);
  await t.mutation(i.problems.mark, { ...at, key: a, fixed: false }); expect(await count(t, ann)).toBe(3);
  await t.mutation(i.problems.join, { ...at, key: a, into: b }); expect(await count(t, ann)).toBe(2);
  await t.mutation(i.problems.separate, { ...at, key: a }); expect(await count(t, ann)).toBe(3);
  // Fixed by a measurement, one seen again, and a new one.
  await t.mutation(i.problems.mark, { ...at, key: a, fixed: true });
  const second = await tested(t, ann, [finding("G1", { problem: a }), finding("G2")], { checks: [{ id: "links", result: "pass" }] });
  expect(await t.run(async (x) => (await x.db.query("problems").collect()).find((p) => p.key === c)?.state)).toBe("fixed");
  expect(await count(t, ann)).toBe(3);
  await t.mutation(i.runs.remove, { ...at, uuid: second }); await settle(t);
  expect(await count(t, ann)).toBe(2);
  await t.mutation(i.runs.remove, { ...at, uuid: first }); await settle(t);
  expect(await kept(t)).toBe(0);
});
test("a deleted website starts again from nothing, also when a test finished while it went", async () => {
  const t = start(), ann = await join(t), at = { token: ann.token, team: ann.team };
  await tested(t, ann, [finding("F1")]);
  await t.run(async (c) => { for (let n = 0; n < 40; n++) await c.db.insert("runs", { team: ann.team, by: ann.user, uuid: crypto.randomUUID(), host: HOST, body: "x".repeat(120_000), status: "finished", visitors: 5, done: 5, charged: 0, held: 0, limit: 1, attempts: 1, place: "cloud", source: "web", date: NOW, updatedAt: NOW } as never); });
  vi.setSystemTime(Date.now() + 60_000);
  await t.mutation(i.projects.remove, { ...at, hosts: [HOST] });
  await tested(t, ann, [finding("F1"), finding("F2")]);
  expect(await count(t, ann)).toBe(2);
  await settle(t);
  expect(await count(t, ann)).toBe(2);
});
test("before the count is kept, the list counts that website’s own problems, so it is right from the first minute", async () => {
  const t = start(), ann = await join(t);
  await tested(t, ann, [finding("F1"), finding("F2")]);
  await tested(t, ann, [finding("F1")], { host: "other.example" });
  // As the live backend is: one website with a row, one without.
  await t.run(async (c) => { for (const p of await c.db.query("projects").collect()) if (p.host === HOST) await c.db.patch(p._id, { open: undefined }); else await c.db.delete(p._id); });
  expect([await listed(t, ann), await listed(t, ann, "other.example")]).toEqual([2, 1]);
});
test("filling in the counts reaches every website, with a row or without, and may run again and beside other work", async () => {
  const t = start(), ann = await join(t), at = { token: ann.token, team: ann.team };
  for (let n = 0; n < 25; n++) await tested(t, ann, [finding("F1"), finding("F2")], { host: `s${n}.example` });
  await t.mutation(i.projects.set, { ...at, hosts: ["empty.example"], pinned: true });
  await t.run(async (c) => { for (const [n, p] of (await c.db.query("projects").collect()).entries()) if (n % 2) await c.db.patch(p._id, { open: undefined }); else if (p.pinned) await c.db.patch(p._id, { open: undefined }); else await c.db.delete(p._id); });
  await t.mutation(i.problems.fillOpen, {});
  const [key] = await keys(t);
  await t.mutation(i.problems.mark, { ...at, key: key!, fixed: true });
  await settle(t);
  for (let n = 0; n < 25; n++) expect(await kept(t, `s${n}.example`)).toBe(n ? 2 : 1);
  expect(await kept(t, "empty.example")).toBe(0);
  // A count that is wrong for whatever reason is put right by running it once more.
  await t.run(async (c) => { for (const p of await c.db.query("projects").collect()) await c.db.patch(p._id, { open: 99 }); });
  await t.mutation(i.problems.fillOpen, {}); await settle(t);
  for (let n = 0; n < 25; n++) expect(await count(t, ann, `s${n}.example`)).toBe(n ? 2 : 1);
  expect(await t.run(async (c) => (await c.db.query("projects").collect()).length)).toBe(26);
});
test("filling in never reads more than one step may, however much is open, and says when nothing is left", async () => {
  const t = start(), ann = await join(t), long = "字".repeat(2000), left = () => t.query(i.problems.openLeft, {});
  await t.run(async (c) => {
    for (let n = 0; n < 12; n++) { await c.db.insert("projects", { team: ann.team, host: `s${n}.example`, updatedAt: 1 }); for (let k = 0; k < 500; k++) await c.db.insert("problems", { team: ann.team, host: `s${n}.example`, key: `${n}/${k}`, title: "x", area: "a", severity: "high", fix: long, first: 1, last: 1, times: 1, run: "r", finding: "f", state: "open", missed: 0 }); }
    // Rows as they are when nothing was counted yet: one without problems, one that is being deleted, and one of the time before "www." was left out.
    await c.db.insert("projects", { team: ann.team, host: "empty.example", updatedAt: 1 }); await c.db.insert("projects", { team: ann.team, host: "going.example", removedAt: 5, updatedAt: 1 });
  });
  expect(await left()).toEqual({ left: 12, more: false });
  for (const of of ["projects", "problems"] as const) { const read = bytesRead(); await t.mutation(i.problems.fillOpen, { of }); expect(read(), of).toBeLessThan(13_000_000); }
  // Twice at once, and a problem is settled in between.
  await t.mutation(i.problems.mark, { token: ann.token, team: ann.team, key: "11/0", fixed: true }); await settle(t);
  expect(await left()).toEqual({ left: 0, more: false }); expect([await kept(t, "s0.example"), await kept(t, "s11.example"), await kept(t, "empty.example")]).toEqual([500, 499, 0]);
  // A project made later without a count has nothing open, or counts itself.
  await t.run((c) => c.db.insert("projects", { team: ann.team, host: "later.example", updatedAt: 1 })); expect(await left()).toEqual({ left: 0, more: false });
});
