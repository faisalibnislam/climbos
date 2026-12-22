// The check for the switch to reports on a row of their own: what it counts, that it never shows a report, and a lost report.
import { convexTest } from "convex-test";
import { createHash } from "node:crypto";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { Doc, Id } from "../convex/_generated/dataModel";
import { internal as i } from "../convex/_generated/api";
import schema from "../convex/schema";

const modules = import.meta.glob("../convex/**/*.ts"), SECRET = "The price is hidden";
beforeEach(() => { vi.useFakeTimers({ now: Date.UTC(2027, 0, 11, 9) }); process.env.MAIL = "off"; });
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });
type T = ReturnType<typeof convexTest>;
type World = { user: Id<"users">; team: Id<"teams"> };
const report = (n: number | string) => JSON.stringify({ id: `r${n}`, analysis: { summary: SECRET } });
const hash = (s: string) => createHash("sha256").update(s).digest("base64url");
async function world(t: T): Promise<World> {
  const { createTeam } = await import("../convex/teams");
  return await t.run(async (c) => {
    const user = await c.db.insert("users", { email: "ann@x.test", name: "Ann", staff: false, recovery: [], createdAt: 1 });
    return { user, team: await createTeam(c as never, user, "A") };
  });
}
const add = (t: T, w: World, uuid: string, held: string | null, apart: string[], more: Partial<Doc<"runs">> = {}) => t.run(async (c) => {
  const run = await c.db.insert("runs", { team: w.team, by: w.user, uuid, host: "a.example", status: "finished", visitors: 5, done: 5, charged: 0, held: 0, limit: 1, attempts: 1, place: "cloud", source: "web", date: 1, updatedAt: 1, ...(held === null ? {} : { body: held }), ...more });
  for (const body of apart) await c.db.insert("bodies", { run, body });
  return run;
});

test("a missing report is logged as an error, and still reads as an empty one", async () => {
  const t = convexTest(schema, modules), w = await world(t), error = vi.spyOn(console, "error").mockImplementation(() => {});
  const { bodyOf } = await import("../convex/bodies"), lost = await add(t, w, "lost", null, []), kept = await add(t, w, "kept", null, [report(1)]);
  const read = (id: Id<"runs">) => t.run(async (c) => await bodyOf(c as never, (await c.db.get(id))!));
  expect(await read(kept)).toBe(report(1));
  expect(error).not.toHaveBeenCalled();
  expect(await read(lost)).toBe("{}");
  expect(error).toHaveBeenCalledWith(expect.stringContaining(lost));
});
test("putting reports back leaves a test without one alone, and says how many", async () => {
  const t = convexTest(schema, modules), w = await world(t), warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  for (let n = 0; n < 5; n++) await add(t, w, `ok-${n}`, null, [report(n)]);
  const lost = [await add(t, w, "lost-1", null, []), await add(t, w, "lost-2", null, [])];
  await t.mutation(i.runs.apart, { cursor: null, back: true }); await t.finishAllScheduledFunctions(vi.runAllTimers);
  for (const id of lost) expect(await t.run(async (c) => await c.db.get(id))).not.toHaveProperty("body");
  expect(await t.run(async (c) => [(await c.db.query("bodies").collect()).length, (await c.db.query("runs").collect()).filter((r) => r.body).length])).toEqual([0, 5]);
  expect(warn).toHaveBeenLastCalledWith(expect.stringMatching(/\b2 tests.*lost-1, lost-2/));
});
test("moving them names a test without a report, and only says that all were moved when they were", async () => {
  const t = convexTest(schema, modules), w = await world(t), warn = vi.spyOn(console, "warn").mockImplementation(() => {}), log = vi.spyOn(console, "log").mockImplementation(() => {});
  const move = async () => { await t.mutation(i.runs.apart, { cursor: null }); await t.finishAllScheduledFunctions(vi.runAllTimers); };
  for (let n = 0; n < 3; n++) await add(t, w, `ok-${n}`, report(n), []);
  await add(t, w, "two", null, [report(1), report(2)]); // not this one's fault to find, and no reason to stop
  await move();
  expect(warn).not.toHaveBeenCalled();
  expect(log).toHaveBeenLastCalledWith(expect.stringContaining("every report was moved"));
  log.mockClear();
  await add(t, w, "lost", null, []);
  await move();
  expect(warn).toHaveBeenLastCalledWith(expect.stringMatching(/\b1 test has no report.*lost/));
  expect(log).not.toHaveBeenCalled();
});
test("the check counts every state, and names the rows that are wrong", async () => {
  const t = convexTest(schema, modules), w = await world(t);
  for (let n = 0; n < 12; n++) await add(t, w, `old-${n}`, report(n), []);
  for (let n = 0; n < 9; n++) await add(t, w, `new-${n}`, null, [report(n)]);
  await add(t, w, "going", report("g"), [], { status: "running" });
  await add(t, w, "waiting", report("w"), [], { status: "queued" }); await add(t, w, "resting", null, [report("p")], { status: "paused" });
  await add(t, w, "none", null, []); await add(t, w, "two", null, [report(1), report(2)]); await add(t, w, "both", report(1), [report(1)]);
  const gone = await add(t, w, "gone", null, [report(3)]);
  const orphan = await t.run(async (c) => { await c.db.delete(gone); return (await c.db.query("bodies").withIndex("by_run", (q) => q.eq("run", gone)).unique())!._id; });
  const r = await t.action(i.reportCheck.all, {});
  expect(r).toMatchObject({ runs: 27, held: 15, bodies: 14, none: 1, two: 2, orphans: 1, names: ["none none", "two two", "two both", `orphans ${orphan}`], ready: false });
  const lines = r.hashes.split("\n");
  expect(lines).toContain(`old-3 finished ${hash(report(3))}`);
  expect(lines).toContain(`waiting queued ${hash(report("w"))}`);
  expect(lines).toContain(`resting paused ${hash(report("p"))}`);
  expect(r.hashes).not.toContain("going"); // still changing
  expect(lines).toHaveLength(23); // not the three wrong ones
  expect(JSON.stringify(r)).not.toContain(SECRET);
});
test("the hashes are the same before and after the move, and after putting it back", async () => {
  const t = convexTest(schema, modules), w = await world(t);
  for (let n = 0; n < 13; n++) await add(t, w, `r-${n}`, report(n), []);
  const move = async (back?: boolean) => { await t.mutation(i.runs.apart, { cursor: null, back }); await t.finishAllScheduledFunctions(vi.runAllTimers); return await t.action(i.reportCheck.all, {}); };
  const before = await t.action(i.reportCheck.all, {}), after = await move(), back = await move(true);
  expect([before.held, after.held, back.held]).toEqual([13, 0, 13]);
  expect([before.bodies, after.bodies, back.bodies]).toEqual([0, 13, 0]);
  expect(before.hashes.split("\n")).toHaveLength(13);
  expect(after.hashes).toBe(before.hashes); expect(back.hashes).toBe(before.hashes);
  expect([before.ready, after.ready]).toEqual([false, true]);
});
test("says what the code from before phase 4 can't store", async () => {
  const t = convexTest(schema, modules), w = await world(t), none = { panel: 0, engaged: 0, who: 0, mark: 0, removedAt: 0, engagementRate: 0, traffic: 0, row: 0, campaign: 0, watch: 0, searches: 0, translated: 0, polite: 0, connect: 0, source: 0, connections: 0, connectStarts: 0, origins: 0 };
  const run = await add(t, w, "a", report(1), [], { signals: { people: 5, acted: 1 } });
  expect((await t.action(i.reportCheck.all, {})).newer).toEqual(none);
  await t.run(async (c) => {
    const panel = await c.db.insert("panels", { team: w.team, host: "a.example", name: "P", people: "[]", size: 0, by: w.user, at: 1 });
    await c.db.patch(run, { panel, signals: { people: 5, acted: 1, engaged: 2 } });
    await c.db.insert("projects", { team: w.team, host: "a.example", removedAt: 1, updatedAt: 1 });
    const outcome = { team: w.team, run, note: "", by: w.user, at: 1 };
    await c.db.insert("outcomes", { ...outcome, measure: "engagementRate", value: 2 });
    await c.db.insert("outcomes", { ...outcome, measure: "winner", winnerSide: 0, sides: [{ side: 0, signals: { people: 5, acted: 1, engaged: 0, who: { counted: ["a"], did: [] } } }] });
    await c.db.insert("visitorSets", { team: w.team, setId: "g", name: "G", people: "[]", count: 0, updatedAt: 1, traffic: "{}" });
    await c.db.insert("limits", { key: "starting:x", count: 1, resetsAt: 1, mark: "m" }); await c.db.insert("limits", { key: "k", count: 1, resetsAt: 1 });
  });
  expect((await t.action(i.reportCheck.all, {})).newer).toEqual({ panel: 1, engaged: 2, who: 1, mark: 1, removedAt: 1, engagementRate: 1, traffic: 1, row: 0, campaign: 0, watch: 0, searches: 0, translated: 0, polite: 0, connect: 0, source: 0, connections: 0, connectStarts: 0, origins: 0 });
});
test("counts a job post's row of results on tests and on real results, which the code from before phase 5 can't store", async () => {
  const t = convexTest(schema, modules), w = await world(t), signals = { people: 5, acted: 1, row: "Baker" };
  const run = await add(t, w, "a", report(1), [], { signals });
  await add(t, w, "b", report(2), [], { signals: { ...signals, row: "" } });
  const outcome = { team: w.team, run, note: "", by: w.user, at: 1, measure: "winner" as const, winnerSide: 0 };
  await t.run(async (c) => { await c.db.insert("outcomes", { ...outcome, sides: [{ side: 0, signals }, { side: 1, signals }] }); await c.db.insert("outcomes", { ...outcome, sides: [{ side: 0, signals: { people: 5, acted: 1 } }] }); });
  expect((await t.action(i.reportCheck.all, {})).newer).toEqual({ panel: 0, engaged: 0, who: 0, mark: 0, removedAt: 0, engagementRate: 0, traffic: 0, row: 3, campaign: 0, watch: 0, searches: 0, translated: 0, polite: 0, connect: 0, source: 0, connections: 0, connectStarts: 0, origins: 0 });
});
