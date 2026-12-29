// The runner sleeps when it has nothing to do. These are the calls that wake it.
import { convexTest } from "convex-test";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { internal as i } from "../convex/_generated/api";
import type { Doc } from "../convex/_generated/dataModel";
import { DAY, HOUR, MINUTE } from "../convex/lib";
import { DOLLAR } from "../convex/money";
import { createTeam } from "../convex/teams";
import schema from "../convex/schema";

const modules = import.meta.glob("../convex/**/*.ts"), NOW = Date.UTC(2027, 0, 11, 9, 7);
let asked: [string, RequestInit][] = [];
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date", "setTimeout"] });
  vi.setSystemTime(NOW);
  Object.assign(process.env, { RUNNER_URL: "https://runner.test/", RUNNER_SECRET: "s3" });
  asked = [];
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => { asked.push([url, init]); return new Response("{}"); });
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); delete process.env.RUNNER_URL; delete process.env.RUNNER_SECRET; });
const KINDS = ["sequence", "productEmail", "appListing", "youtube", "aiAnswer", "brandVoice", "support", "translated", "polite", "battle", "application", "cv", "portfolio", "message", "fundraiser", "invitation", "copy"];
/** A cloud whose runner was heard of `quiet` ago, with these tests in it. */
async function start(rows: Partial<Doc<"runs">>[] = [], quiet = 0) {
  const t = convexTest(schema, modules);
  await t.run(async (c) => {
    const team = await createTeam(c, await c.db.insert("users", { email: "ann@x.test", name: "", staff: false, recovery: [], createdAt: NOW }), "T");
    await c.db.insert("limits", { key: "runners", count: 0, resetsAt: NOW + DAY, page: JSON.stringify(Object.fromEntries(KINDS.map((k) => [k, NOW - quiet]))) });
    for (const [n, r] of rows.entries()) await c.db.insert("runs", { team, uuid: `r${n}`, body: "{}", host: "a.test", visitors: 1, source: "web", place: "cloud", status: "queued", done: 0, charged: 0, held: 0, limit: DOLLAR, attempts: 0, date: NOW, updatedAt: NOW, ...r } as never);
  });
  return t;
}
const calls = (t: Awaited<ReturnType<typeof start>>) => t.run(async (c) => (await c.db.system.query("_scheduled_functions").collect()).filter((f) => f.name.includes("wake")).length);
const tick = async (t: Awaited<ReturnType<typeof start>>, at = NOW) => { vi.setSystemTime(at); await t.mutation(i.wake.tick, {}); return calls(t); };

test("nothing waiting leaves it asleep", async () => {
  expect(await tick(await start([{ status: "finished" }, { status: "paused" }, { place: "mac" }, { status: "running", leaseUntil: NOW + MINUTE }]))).toBe(0);
});
test("a test in line wakes it", async () => { expect(await tick(await start([{}]))).toBe(1); });
test("a new test wakes it behind many that wait for something else", async () => {
  expect(await tick(await start([...Array.from({ length: 30 }, (_, n) => ({ date: NOW - DAY - n, updatedAt: NOW - DAY })), {}]))).toBe(1);
});
test("a test its runner lost wakes it", async () => { expect(await tick(await start([{ status: "running", leaseUntil: NOW - 1 }]))).toBe(1); });
test("one that waits long is looked at once an hour", async () => {
  const t = await start([{ updatedAt: NOW - 31 * MINUTE }]);
  expect(await tick(t)).toBe(0);
  expect(await tick(t, Date.UTC(2027, 0, 11, 10, 0))).toBe(1);
});
test("it checks in before a day of silence, so no test type is refused", async () => {
  const hour = Date.UTC(2027, 0, 11, 10, 0);
  expect(await tick(await start([], 18 * HOUR), hour)).toBe(0);
  expect(await tick(await start([], 20 * HOUR), hour)).toBe(1);
});
test("the call is signed, and a runner that doesn't answer is no error", async () => {
  const t = await start();
  await t.action(i.wake.call, {});
  expect(asked[0]![0]).toBe("https://runner.test/wake");
  expect(asked[0]![1]).toMatchObject({ method: "POST", headers: { authorization: "Bearer s3" } });
  const said = vi.spyOn(console, "error").mockImplementation(() => {});
  vi.stubGlobal("fetch", async () => { throw new Error("down"); });
  await t.action(i.wake.call, {});
  expect(said).toHaveBeenCalledWith("wake", "down");
  said.mockRestore();
});
test("without RUNNER_URL nothing is called", async () => { delete process.env.RUNNER_URL; expect(await tick(await start([{}]))).toBe(0); });
