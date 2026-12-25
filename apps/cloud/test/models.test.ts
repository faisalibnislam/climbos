import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { internal as i } from "../convex/_generated/api";
import schema from "../convex/schema";

const modules = import.meta.glob("../convex/**/*.ts");
const haiku = "claude-haiku-5-5", sonnet = "claude-sonnet-5-5", opus = "claude-opus-5-5";
const use = (people: string) => ({ people, prepare: sonnet, visitors: opus, report: opus });

async function team(t: ReturnType<typeof convexTest>, name: string, picked?: ReturnType<typeof use>) {
  return await t.run(async (c) => {
    const owner = await c.db.insert("users", { email: `${name}@x.test`, name, staff: false, recovery: [], createdAt: 1 });
    return await c.db.insert("teams", { name, owner, balance: 0, held: 0, defaults: { spendLimit: 1, visitorCount: 1, parallel: 1 }, updatedAt: 1, createdAt: 1, ...(picked ? { use: picked } : {}) });
  });
}

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });
const settled = (t: ReturnType<typeof convexTest>) => t.finishAllScheduledFunctions(vi.runAllTimers);

describe("who writes the people", () => {
  test("a new team with no choice of its own gets Opus for people", async () => {
    const t = convexTest(schema, modules);
    expect((await t.query(i.models.current, {})).people).toBe(opus);
  });
  test("and for the reason each of them visits, which is new in every test and shapes the whole visit", async () => {
    expect((await convexTest(schema, modules).query(i.models.current, {})).situations).toBe(opus);
  });

  test("the move to Opus changes teams and climbOS on Haiku, leaves other choices, and can run twice", async () => {
    const t = convexTest(schema, modules);
    const a = await team(t, "a", use(haiku)), b = await team(t, "b", use(sonnet)), c = await team(t, "c");
    await t.run(async (x) => { await x.db.insert("settings", { use: use(haiku), by: (await x.db.query("users").first())!._id, updatedAt: 1 }); });
    for (let n = 0; n < 2; n++) { await t.mutation(i.models.peopleToOpus, { cursor: null }); await settled(t); }
    const after = await t.run(async (x) => ({ a: (await x.db.get(a))!.use, b: (await x.db.get(b))!.use, c: (await x.db.get(c))!.use, s: (await x.db.query("settings").first())!.use }));
    expect(after.a).toEqual(use(opus));
    expect(after.b).toEqual(use(sonnet));
    expect(after.c).toBeUndefined();
    expect(after.s).toEqual(use(opus));
  });

  test("it works through many teams in batches", async () => {
    const t = convexTest(schema, modules);
    const ids = [];
    for (let n = 0; n < 5; n++) ids.push(await team(t, `t${n}`, use(haiku)));
    await t.mutation(i.models.peopleToOpus, { cursor: null, size: 2 });
    await settled(t);
    const all = await t.run(async (x) => await Promise.all(ids.map(async (id) => (await x.db.get(id))!.use!.people)));
    expect(all).toEqual(Array(5).fill(opus));
  });
});
