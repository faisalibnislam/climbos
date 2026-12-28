// What another of the owner's products reads after Connect and Allow: whose team it is, the tests that finished since it last looked, and a short result. And how it gives its access back.
import { convexTest } from "convex-test";
import { beforeEach, afterEach, describe, expect, test, vi } from "vitest";
import type { Id } from "../convex/_generated/dataModel";
import { internal as i } from "../convex/_generated/api";
import schema from "../convex/schema";
import { sha256 } from "../convex/lib";
import { foundOf } from "../convex/names";

const modules = import.meta.glob("../convex/**/*.ts"), NOW = Date.UTC(2027, 0, 11, 9);
beforeEach(() => { vi.useFakeTimers({ now: NOW }); process.env.MAIL = "off"; });
afterEach(() => { vi.useRealTimers(); });
const start = () => convexTest(schema, modules);
type T = ReturnType<typeof start>;
type Who = { token: string; team: Id<"teams">; user: Id<"users"> };
async function join(t: T, email: string): Promise<Who> {
  const token = `token-${email}`, hash = await sha256(token), { createTeam } = await import("../convex/teams");
  return await t.run(async (c) => {
    const user = await c.db.insert("users", { email, name: email, staff: false, recovery: [], createdAt: 1 });
    await c.db.insert("sessions", { hash, user, stage: "full", client: "web", device: "Test", createdAt: 1, seenAt: 1, provedAt: NOW, expiresAt: NOW * 2 });
    const team = await createTeam(c, user, email);
    await c.db.patch(team, { doors: { api: true, mcp: true } });
    return { token, user, team };
  });
}
/** A connection as the Allow page leaves it: an access and a refresh token of one family. */
async function connect(t: T, who: Who, family: string, client = "crossway") {
  const access = `cos_at_${family}`, refresh = `cos_rt_${family}`, common = { client, user: who.user, team: who.team, scopes: ["runs:read" as const], family, createdAt: 1, expiresAt: NOW * 2 };
  const [a, r] = [await sha256(access), await sha256(refresh)];
  await t.run(async (c) => { await c.db.insert("oauthGrants", { ...common, kind: "access", hash: a }); await c.db.insert("oauthGrants", { ...common, kind: "refresh", hash: r }); });
  return { access, refresh };
}
const f = (title: string, severity: string, visitors = 1) => ({ id: title, area: "content", detail: "d", recommendation: "r", title, severity, visitors: Array.from({ length: visitors }, (_, n) => `V${n}`) });
const report = (findings: object[]) => JSON.stringify({ analysis: { findings } });
async function add(t: T, who: Who, uuid: string, o: object = {}) {
  await t.run(async (c) => { await c.db.insert("runs", { team: who.team, uuid, source: "web", place: "cloud", host: "shop.example", status: "running", visitors: 3, done: 3, charged: 0, held: 0, limit: 1, attempts: 1, lease: "L", leaseUntil: NOW * 2, date: NOW, updatedAt: NOW, ...o }); });
}
const save = (t: T, uuid: string, o: object) => t.mutation(i.runs.save, { uuid, by: { lease: "L" }, visits: [], ...o });
const list = (t: T, token: string, o: object = {}) => t.query(i.runs.list, { token, team: null, ...o });

describe("the short result", () => {
  test("counts every problem by how bad it is, and names the three worst", () => {
    expect(foundOf(report([f("Small", "low"), f("One saw it", "high"), f("Broken", "critical"), f("Three saw it", "high", 3), f("Odd", "medium")])))
      .toEqual({ critical: 1, high: 2, medium: 1, low: 1, top: [{ title: "Broken", severity: "critical" }, { title: "Three saw it", severity: "high" }, { title: "One saw it", severity: "high" }] });
  });
  test("is all zeros for a report without problems, and missing when there is no report or it can't be read", () => {
    expect(foundOf(report([]))).toEqual({ critical: 0, high: 0, medium: 0, low: 0, top: [] });
    expect([foundOf("{}"), foundOf("not json")]).toEqual([undefined, undefined]);
  });
  test("is kept with the time when the test finishes, and nothing before that", async () => {
    const t = start(), ann = await join(t, "ann@x.test"), { access } = await connect(t, ann, "f1");
    await add(t, ann, "one");
    await save(t, "one", { done: 2 });
    expect((await list(t, access))[0]).toMatchObject({ found: null, finishedAt: null });
    vi.setSystemTime(NOW + 5000);
    await save(t, "one", { status: "finished", body: report([f("Broken", "critical")]) });
    expect((await list(t, access))[0]).toMatchObject({ found: { critical: 1, top: [{ title: "Broken" }] }, finishedAt: NOW + 5000 });
  });
  test("has no finish time when a test broke", async () => {
    const t = start(), ann = await join(t, "ann@x.test"), { access } = await connect(t, ann, "f1");
    await add(t, ann, "one"); await save(t, "one", { status: "failed", headline: "The website didn't open." });
    expect((await list(t, access))[0]).toMatchObject({ status: "failed", found: null, finishedAt: null });
  });
});

test("tests that finished since a time, the last to finish first, whenever they were started", async () => {
  const t = start(), ann = await join(t, "ann@x.test"), bob = await join(t, "bob@x.test"), { access } = await connect(t, ann, "f1");
  const done = { status: "finished", lease: undefined };
  await add(t, ann, "slow", { ...done, date: NOW - 9000, finishedAt: NOW + 30 });
  await add(t, ann, "quick", { ...done, date: NOW - 1000, finishedAt: NOW + 20 });
  await add(t, ann, "seen", { ...done, date: NOW - 500, finishedAt: NOW + 10 });
  await add(t, ann, "going"); await add(t, ann, "older", done);
  await add(t, ann, "deleted", { ...done, finishedAt: NOW + 40, deletedAt: NOW + 50 });
  await add(t, bob, "his", { ...done, finishedAt: NOW + 40 });
  const ids = async (o: object) => (await list(t, access, o)).map((r) => r.uuid);
  expect(await ids({ finishedSince: NOW + 20 })).toEqual(["slow", "quick"]);
  expect(await ids({ finishedSince: NOW, limit: 1 })).toEqual(["slow"]);
  expect(await ids({ finishedSince: NOW, before: NOW + 30 })).toEqual(["quick", "seen"]);
  expect(await ids({ finishedSince: NOW + 31 })).toEqual([]);
});

describe("giving access back", () => {
  const works = (t: T, token: string) => list(t, token).then(() => true, () => false);
  test("either token ends that connection, and no other", async () => {
    const t = start(), ann = await join(t, "ann@x.test"), one = await connect(t, ann, "f1"), two = await connect(t, ann, "f2"), three = await connect(t, ann, "f3");
    await t.mutation(i.keys.giveBack, { secret: one.refresh }); await t.mutation(i.keys.giveBack, { secret: two.access, client: "crossway" });
    expect([await works(t, one.access), await works(t, two.access), await works(t, three.access)]).toEqual([false, false, true]);
    expect((await t.mutation(i.keys.exchange, { kind: "refresh", secret: one.refresh, client: "crossway" })).ok).toBe(false);
  });
  test("a token nobody knows, an API key, or one of another app changes nothing and says nothing", async () => {
    const t = start(), ann = await join(t, "ann@x.test"), one = await connect(t, ann, "f1"), key = "cos_live_k", hash = await sha256(key);
    await t.run(async (c) => { await c.db.insert("apiKeys", { team: ann.team, name: "k", hash, tail: "k", scopes: ["runs:read"], by: ann.user, createdAt: 1 }); });
    for (const x of [{ secret: "cos_at_nobody" }, { secret: "" }, { secret: key }, { secret: one.access, client: "other" }]) expect(await t.mutation(i.keys.giveBack, x)).toBeNull();
    expect([await works(t, one.access), await works(t, key)]).toEqual([true, true]);
  });
});
