// Faster lists: a test's title lives in its own field, and the score reads each winner's pair from the outcome.
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { Id } from "../convex/_generated/dataModel";
import { internal as i } from "../convex/_generated/api";
import schema from "../convex/schema";
import { b64url, totpAt } from "../convex/lib";
import { DOLLAR } from "../convex/money";

const modules = import.meta.glob("../convex/**/*.ts");
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(Date.UTC(2027, 0, 11, 9));
  Object.assign(process.env, { MAIL: "off", SEAL_KEY: b64url(new Uint8Array(32).fill(7)), STAFF_EMAILS: "boss@climbos.test", SITE_URL: "https://climbos.test" });
});
afterEach(() => { vi.useRealTimers(); });
const start = () => convexTest(schema, modules);
type T = ReturnType<typeof start>;
const code = async (reply: Promise<unknown>) => reply.then(() => "ok", (e) => { const d = e.data; return (typeof d === "string" ? JSON.parse(d) : d)?.code ?? String(e); });

async function join(t: T, email: string) {
  await t.run(async (c) => { if (!(await c.db.query("users").withIndex("by_email", (q) => q.eq("email", email)).unique())) await c.db.insert("users", { email, name: "", staff: false, recovery: [], createdAt: Date.now() }); });
  await t.mutation(i.auth.start, { email, ip: email });
  const mail = await t.run(async (c) => (await c.db.query("outbox").collect()).filter((m) => m.to === email && /^\d{6}/.test(m.subject)).at(-1)!);
  const r = await t.action(i.auth.choose, { email, code: mail.subject.slice(0, 6), password: "three plain copper spoons", ip: email, client: "web", device: "Test" });
  if (!r.ok) throw new Error(r.message);
  const { secret } = await t.mutation(i.auth.beginTotp, { token: r.token });
  await t.mutation(i.auth.confirmTotp, { token: r.token, code: await totpAt(secret, Math.floor(Date.now() / 30_000)), name: "Ann Lee" });
  const { createTeam } = await import("../convex/teams");
  await t.run(async (c) => { const u = await c.db.query("users").withIndex("by_email", (q) => q.eq("email", email)).unique(); if (!u!.lastTeam) await c.db.patch(u!._id, { lastTeam: await createTeam(c, u!._id, "Ann’s team") }); });
  return { token: r.token, team: (await t.query(i.auth.me, { token: r.token })).team as Id<"teams"> };
}
async function add(t: T, by: { token: string; team: Id<"teams"> }, email: string, role: "member" | "viewer") {
  await t.mutation(i.teams.invite, { token: by.token, team: by.team, email, role });
  const p = await join(t, email), invite = (await t.query(i.auth.me, { token: p.token })).invites?.find((x) => x.role === role);
  if (invite) await t.mutation(i.teams.answerInvite, { token: p.token, id: invite.id, accept: true });
  return { token: p.token, team: by.team };
}
async function credit(t: T, team: Id<"teams">) {
  const { post } = await import("../convex/credits");
  await t.run(async (c) => { await post(c, { team, ref: `t:${Math.random()}`, kind: "grant", amount: 50 * DOLLAR, note: "test" }); });
}
const bodyWith = (title: string) => JSON.stringify({ setup: { subject: { type: "page", title, files: [], fields: {} } } });
const create = (t: T, who: { token: string; team: Id<"teams"> }, body: string, extra: Record<string, unknown> = {}) =>
  t.mutation(i.runs.create, { ...who, uuid: crypto.randomUUID(), body, host: "scene.climbos.invalid", visitors: 3, limit: 5 * DOLLAR, date: Date.now(), source: "web", place: "cloud", ...extra } as never);
const row = (t: T, uuid: string) => t.run(async (c) => c.db.query("runs").withIndex("by_uuid", (q) => q.eq("uuid", uuid)).unique());
/** A test stored before this phase: a subject, but no title. */
const old = (t: T, team: Id<"teams">, uuid: string, body: string, subject: string | undefined = "page") =>
  t.run(async (c) => { await c.db.insert("runs", { team, uuid, host: "old.test", body, subject, status: "finished", visitors: 2, done: 2, charged: 0, held: 0, limit: DOLLAR, attempts: 0, place: "cloud", source: "web", date: Date.now(), updatedAt: Date.now() }); });
const titled = (t: T, team: Id<"teams">) => t.run(async (c) => Object.fromEntries((await c.db.query("runs").withIndex("by_team_date", (q) => q.eq("team", team)).take(20)).map((r) => [r.uuid, r.title ?? null])));
let n = 0;
async function pair(t: T, team: Id<"teams">, grades: [number | undefined, number | undefined]) {
  const id = `pair-${++n}`, uuids = [`run-${n}-a`, `run-${n}-b`];
  await t.run(async (c) => {
    for (const [side, uuid] of uuids.entries()) await c.db.insert("runs", { team, uuid, host: `site${side}.test`, body: "{}", status: "finished", score: grades[side], visitors: 2, done: 2, charged: 0, held: 0, limit: DOLLAR, attempts: 0, place: "cloud", source: "web", date: Date.now(), updatedAt: Date.now(), pair: id, side });
  });
  return uuids as [string, string];
}
const winner = (t: T, who: { token: string; team: Id<"teams"> }, uuid: string, winnerSide: number) => t.mutation(i.outcomes.add, { ...who, uuid, measure: "winner", winnerSide, note: "" });
const outcomes = (t: T) => t.run(async (c) => (await c.db.query("outcomes").take(100)).map((o) => o.pair ?? null));

describe("a test's title", () => {
  test("a new Page test stores its title, and lists no longer read the body", async () => {
    vi.useFakeTimers({ toFake: ["Date", "setTimeout"] });
    const t = start(), ann = await join(t, "ann@x.test");
    await credit(t, ann.team);
    const run = await create(t, ann, bodyWith("Brief"), { host: "shop.com" });
    expect((await row(t, run.uuid))?.title).toBe("Brief");
    await t.run(async (c) => c.db.patch((await c.db.query("runs").withIndex("by_uuid", (q) => q.eq("uuid", run.uuid)).unique())!._id, { body: "not json" }));
    expect((await t.query(i.runs.list, ann)).map((r) => r.title)).toEqual(["Brief"]);
    expect((await t.query(i.projects.tests, { ...ann, host: "shop.com" })).tests.map((r) => r.title)).toEqual(["Brief"]);
    expect((await t.query(i.projects.list, ann))[0]!.latest).toMatchObject({ title: "Brief" });
    await t.finishAllScheduledFunctions(vi.runAllTimers); // what starting a test schedules
    vi.useRealTimers();
  });
  test("a website test has no title", async () => {
    vi.useFakeTimers({ toFake: ["Date", "setTimeout"] });
    const t = start(), ann = await join(t, "ann@x.test");
    await credit(t, ann.team);
    const run = await create(t, ann, JSON.stringify({ setup: { url: "https://shop.com/" } }), { host: "shop.com" });
    expect((await row(t, run.uuid))?.title).toBeUndefined();
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    vi.useRealTimers();
  });
  test("the backfill titles old Page tests a page at a time, skips a broken body and a website test, and can run twice", async () => {
    const t = start(), ann = await join(t, "ann@x.test");
    await old(t, ann.team, "a", bodyWith("One")); await old(t, ann.team, "b", "not json"); await old(t, ann.team, "c", bodyWith("Three"));
    await old(t, ann.team, "d", JSON.stringify({ setup: { subject: { type: "page" } } })); // no title in the body
    await old(t, ann.team, "w", JSON.stringify({ setup: { url: "https://x.test/" } }), undefined);
    vi.useFakeTimers({ toFake: ["Date", "setTimeout"] });
    await t.mutation(i.runs.titles, { cursor: null, size: 1 });
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect(await titled(t, ann.team)).toEqual({ a: "One", b: null, c: "Three", d: null, w: null });
    await t.mutation(i.runs.titles, { cursor: null });
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    vi.useRealTimers();
    expect(await titled(t, ann.team)).toEqual({ a: "One", b: null, c: "Three", d: null, w: null });
  });
  test("without a size, a page is five runs", async () => {
    const t = start(), ann = await join(t, "ann@x.test");
    for (let k = 0; k < 12; k++) await old(t, ann.team, `r${k}`, bodyWith(`T${k}`));
    vi.useFakeTimers({ toFake: ["Date", "setTimeout"] });
    await t.mutation(i.runs.titles, { cursor: null });
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    vi.useRealTimers();
    // 12 runs at five a page: the mutation itself, then two scheduled pages.
    expect(await t.run(async (c) => (await c.db.system.query("_scheduled_functions").take(100)).filter((f) => f.name.endsWith("runs:titles")).length)).toBe(2);
    expect(Object.values(await titled(t, ann.team)).filter((x) => x !== null).length).toBe(12);
  });
});

describe("the score reads the pair from the outcome", () => {
  test("a new winner stores its pair; a rate does not", async () => {
    vi.useFakeTimers({ toFake: ["Date", "setTimeout"] });
    const t = start(), ann = await join(t, "ann@x.test"), [a] = await pair(t, ann.team, [80, 60]);
    await winner(t, ann, a, 0);
    await t.mutation(i.outcomes.add, { ...ann, uuid: a, measure: "clickRate", value: 2, note: "" });
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    vi.useRealTimers();
    expect((await outcomes(t)).sort()).toEqual([null, "pair-" + n]);
  });
  test("the same score before and after the backfill, with older outcomes that have no pair", async () => {
    vi.useFakeTimers({ toFake: ["Date", "setTimeout"] });
    const t = start(), ann = await join(t, "ann@x.test");
    for (let k = 0; k < 4; k++) { const [a] = await pair(t, ann.team, [80, 60]); await winner(t, ann, a, 0); }
    const [e] = await pair(t, ann.team, [60, 80]); await winner(t, ann, e, 0);
    await t.finishAllScheduledFunctions(vi.runAllTimers); // whatever adding a result schedules
    await t.run(async (c) => { for (const o of await c.db.query("outcomes").take(100)) await c.db.patch(o._id, { pair: undefined }); }); // as stored before
    expect(await outcomes(t)).toEqual([null, null, null, null, null]);
    expect(await t.query(i.outcomes.score, ann)).toEqual({ pairs: 5, agreed: 4 });
    await t.mutation(i.outcomes.pairs, { cursor: null, size: 2 });
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    vi.useRealTimers();
    expect((await outcomes(t)).every((p) => p !== null)).toBe(true);
    expect(await t.query(i.outcomes.score, ann)).toEqual({ pairs: 5, agreed: 4 });
  });
});
