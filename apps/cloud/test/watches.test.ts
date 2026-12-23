// A competitor watch: a monthly test of someone else's site, under a limit a person typed, with a note on what changed.
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { Doc, Id } from "../convex/_generated/dataModel";
import { internal as i } from "../convex/_generated/api";
import { bodyOf } from "../convex/bodies";
import { b64url, DAY, totpAt } from "../convex/lib";
import { DOLLAR } from "../convex/money";
import { MOST_WATCHES, REFUSES } from "../convex/watches";
import { allows, robotsSay } from "../robots";
import schema from "../convex/schema";

const modules = import.meta.glob("../convex/**/*.ts");
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date", "setTimeout"] });
  vi.setSystemTime(Date.UTC(2027, 0, 11, 9));
  Object.assign(process.env, { MAIL: "off", SEAL_KEY: b64url(new Uint8Array(32).fill(7)), STAFF_EMAILS: "boss@climbos.test", SITE_URL: "https://climbos.test" });
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });
const start = () => convexTest(schema, modules);
type T = ReturnType<typeof start>;
type Who = { token: string; team: Id<"teams"> };
const message = async (reply: Promise<unknown>) => reply.then(() => "ok", (e: { data?: unknown }) => {
  const d = e.data, parsed = (typeof d === "string" ? JSON.parse(d) : d) as { message?: string } | undefined;
  return parsed?.message ?? String(e);
});

/** A team with credit and one signed-in owner. */
async function ready(t: T): Promise<Who> {
  const email = "ann@x.test";
  await t.run(async (c) => { await c.db.insert("users", { email, name: "", staff: false, recovery: [], createdAt: Date.now() }); });
  await t.mutation(i.auth.start, { email, ip: email });
  const mail = await t.run(async (c) => (await c.db.query("outbox").collect()).filter((m) => m.to === email && /^\d{6}/.test(m.subject)).at(-1)!);
  const r = await t.action(i.auth.choose, { email, code: mail.subject.slice(0, 6), password: "three plain copper spoons", ip: email, client: "web", device: "Test" });
  if (!r.ok) throw new Error(r.message);
  const { secret } = await t.mutation(i.auth.beginTotp, { token: r.token });
  await t.mutation(i.auth.confirmTotp, { token: r.token, code: await totpAt(secret, Math.floor(Date.now() / 30_000)), name: "Ann Lee" });
  const { createTeam } = await import("../convex/teams"), { post } = await import("../convex/credits");
  await t.run(async (c) => {
    const u = (await c.db.query("users").withIndex("by_email", (q) => q.eq("email", email)).unique())!;
    if (!u.lastTeam) await c.db.patch(u._id, { lastTeam: await createTeam(c, u._id, "Ann’s team") });
  });
  const team = (await t.query(i.auth.me, { token: r.token })).team as Id<"teams">;
  await t.run(async (c) => { await post(c, { team, ref: "t:1", kind: "grant", amount: 50 * DOLLAR, note: "test" }); });
  return { token: r.token, team };
}


const SETUP = JSON.stringify({ url: "https://rival.example/", mode: "motivation", personas: [], signedIn: false });
const ask = (who: Who, over: Record<string, unknown> = {}) => ({ ...who, name: "Rival", url: "https://rival.example/", host: "rival.example", setup: SETUP, visitors: 5, kind: "full", every: "month", limit: 3 * DOLLAR, firstAt: Date.now() + DAY, drop: 10, ...over }) as never;
const add = async (t: T, who: Who, over: Record<string, unknown> = {}) => (await t.mutation(i.watches.create, ask(who, over))) as Id<"schedules">;
const row = (t: T, id: Id<"schedules">) => t.run(async (c) => (await c.db.get(id))!);
const runs = (t: T) => t.run(async (c) => (await c.db.query("runs").collect()).sort((a, b) => a.date - b.date));
const mails = (t: T) => t.run(async (c) => (await c.db.query("outbox").collect()).filter((m) => !/^\d{6}/.test(m.subject)).map((m) => ({ to: m.to, subject: m.subject, text: m.text })));
const jobs = (t: T, name: string) => t.run(async (c) => (await c.db.system.query("_scheduled_functions").collect()).filter((f) => f.name.includes(name)).length);
const WORDS = "alpha bravo cable delta eagle fable gamma house index jolly karma lemon mango noble ocean piano queen river stone tiger urban vivid water xenon yacht zebra amber bread chair dream extra frost".split(" ");
const page = (words = WORDS) => `<html><body><p>${words.join(" ")}</p></body></html>`;
/** What the watched site answers, by path. */
const web = (answers: Record<string, () => Response>) => {
  const asked: string[] = [];
  vi.stubGlobal("fetch", async (url: string) => { asked.push(url); return (answers[new URL(url).pathname] ?? (() => new Response("", { status: 404 })))(); });
  return asked;
};
const html = (body: string, status = 200) => () => new Response(body, { status, headers: { "content-type": "text/html" } });
/** Moves the clock, and keeps Ann signed in. */
async function go(t: T, at: number) { vi.setSystemTime(at); await t.run(async (c) => { for (const x of await c.db.query("sessions").collect()) await c.db.patch(x._id, { expiresAt: at + DAY }); }); }
/** The clock's own turn, at this time. */
async function due(t: T, id: Id<"schedules">, at: number) { await go(t, at); await t.run(async (c) => { await c.db.patch(id, { nextAt: at }); }); await t.mutation(i.schedules.tick, {}); }
/** The month's turn: the clock, the look at the home page, and the start that follows. */
async function month(t: T, id: Id<"schedules">, at: number) { await go(t, at); await t.action(i.watches.visit, { id }); return (await runs(t)).at(-1); }
type Found = { id: string; title: string; problem?: string; before?: string[] };
/** Plays a test to its end as a runner would. */
async function end(t: T, run: Doc<"runs">, o: { score?: number; headline?: string; findings?: Found[]; gone?: string[]; failure?: string; pause?: "limit" | "credit" | "owner" } = {}) {
  const lease = "l";
  await t.run(async (c) => { await c.db.patch(run._id, { lease, status: "running", leaseUntil: Date.now() + 1e6 }); });
  if (o.pause) return void (await t.mutation(i.runs.save, { uuid: run.uuid, by: { lease }, visits: [], status: "paused", pause: o.pause }));
  if (o.failure) return void (await t.mutation(i.runs.save, { uuid: run.uuid, by: { lease }, visits: [], status: "failed", headline: o.failure }));
  const body = JSON.stringify({ id: run.uuid, setup: {}, analysis: { findings: (o.findings ?? []).map((f) => ({ area: "content", severity: "major", recommendation: "Fix it", visitors: ["V01"], ...f })), earlier: (o.gone ?? []).map((title) => ({ title, stillPresent: false })) } });
  await t.mutation(i.runs.save, { uuid: run.uuid, by: { lease }, visits: [], status: "finished", score: o.score, headline: o.headline ?? "Clear prices.", body });
}
/** Writes the note, which happens just after the report is saved. */
const written = async (t: T, run: Doc<"runs">) => { await t.mutation(i.watches.write, { run: run._id }); };

describe("setting up a watch", () => {
  test("is refused without a name, a limit someone typed, or once a month", async () => {
    const t = start(), ann = await ready(t), said = (over: object) => message(t.mutation(i.watches.create, ask(ann, over as never)));
    expect(await said({ name: "  " })).toBe("Give the competitor a name.");
    expect(await said({ every: "week" })).toBe("A watch runs once a month.");
    expect(await said({ every: "update" })).toBe("A watch runs once a month.");
    for (const limit of [undefined, 0, -1, NaN, 501 * DOLLAR]) expect(await said({ limit })).toBe("Set a spending limit for each month’s test.");
    expect(await said({ visitors: 2 })).toBe("A watch takes 3 to 10 people.");
    expect(await said({ visitors: 11 })).toBe("A watch takes 3 to 10 people.");
    expect(await said({ setup: JSON.stringify({ subject: { type: "newsletter" } }) })).toBe("A watch tests a website.");
    expect(await said({ url: "http://localhost/" })).not.toBe("ok");
    expect(await t.run(async (c) => (await c.db.query("schedules").collect()).length)).toBe(0);
  });
  test("a site is watched once in a team, with or without www", async () => {
    const t = start(), ann = await ready(t);
    await add(t, ann);
    expect(await message(t.mutation(i.watches.create, ask(ann, { name: "Again", host: "WWW.rival.example" })))).toBe("Your team watches that site already, as Rival.");
  });
  test("a team has ten at most", async () => {
    const t = start(), ann = await ready(t);
    for (let n = 0; n < MOST_WATCHES; n++) await add(t, ann, { name: `Rival ${n}`, host: `rival${n}.example` });
    expect(await message(t.mutation(i.watches.create, ask(ann)))).toBe("A team can watch 10 competitors.");
  });
  test("its visitors come as a polite, signed-out visitor with no task, whatever was sent", async () => {
    const t = start(), ann = await ready(t), id = await add(t, ann, { setup: JSON.stringify({ ...JSON.parse(SETUP), signedIn: true, polite: false, mode: "task", task: "Sign up", goal: { page: "/x" }, spendLimit: 90 }) });
    const s = await row(t, id);
    expect(JSON.parse(s.setup)).toEqual({ url: "https://rival.example/", personas: [], mode: "motivation", task: "", signedIn: false, polite: true, spendLimit: 3 });
    expect(s).toMatchObject({ watch: { name: "Rival" }, every: "month", limit: 3 * DOLLAR, on: true });
  });
  test("it isn't listed among ordinary schedules, and another team can't read it", async () => {
    const t = start(), ann = await ready(t), id = await add(t, ann), { createTeam } = await import("../convex/teams");
    expect(await t.query(i.schedules.list, ann)).toEqual([]);
    expect(await t.query(i.watches.list, ann)).toMatchObject([{ id, name: "Rival", host: "rival.example", limit: 3 * DOLLAR, note: null, noteAt: null, refused: false, problem: null, by: "Ann Lee", grades: [] }]);
    const bo = await t.run(async (c) => createTeam(c as never, (await c.db.query("users").first())!._id, "Bo"));
    expect(await t.query(i.watches.list, { ...ann, team: bo })).toEqual([]);
    expect(await message(t.query(i.watches.tests, { ...ann, team: bo, id }))).toBe("That watch doesn’t exist.");
    expect(await message(t.query(i.watches.tests, { ...ann, id: "nonsense" }))).toBe("That watch doesn’t exist.");
  });
});

describe("a month's test", () => {
  test("the clock looks at the site first, and looks again when that look is lost", async () => {
    const t = start(), ann = await ready(t), id = await add(t, ann);
    vi.setSystemTime(Date.now() + DAY + 1000);
    await t.mutation(i.schedules.tick, {});
    expect([await jobs(t, "watches:visit"), await jobs(t, "schedules:start")]).toEqual([2, 0]);
    // A start without a look never happens.
    await t.mutation(i.schedules.start, { id });
    expect(await runs(t)).toEqual([]);
  });
  test("a month whose turn comes too soon after the last test waits, and isn't skipped", async () => {
    const t = start(), ann = await ready(t), id = await add(t, ann), late = Date.UTC(2027, 1, 2, 9);
    web({ "/": html(page()) });
    await end(t, (await month(t, id, late))!, { score: 70 });
    await t.run(async (c) => { await c.db.patch(id, { nextAt: Date.UTC(2027, 1, 28, 9) }); });
    await go(t, Date.UTC(2027, 1, 28, 9, 1)); await t.mutation(i.schedules.tick, {});
    expect(await jobs(t, "watches:visit")).toBe(0);
    expect((await row(t, id)).nextAt).toBe(late + 27 * DAY);
    await go(t, late + 27 * DAY); await t.mutation(i.schedules.tick, {});
    expect(await jobs(t, "watches:visit")).toBe(2);
    await month(t, id, late + 27 * DAY);
    expect(await runs(t)).toHaveLength(2);
  });
  test("the site isn't visited when no test can start, and each month says why", async () => {
    const t = start(), ann = await ready(t), id = await add(t, ann);
    web({ "/": html(page()) }); await end(t, (await month(t, id, Date.UTC(2027, 0, 12, 9)))!, { score: 70 });
    const again = web({ "/": html(page(WORDS.map((w) => `${w}x`))) }), print = (await row(t, id)).print;
    await month(t, id, Date.UTC(2027, 0, 20, 9));
    expect((await row(t, id)).print).toBe(print);
    // Twenty tests are waiting: that can pass, so the watch stays on and tells its maker, once each month.
    await t.run(async (c) => { const { _id, _creationTime, ...copy } = (await c.db.query("runs").collect())[0]!; void _id; void _creationTime; for (let n = 0; n < 20; n++) await c.db.insert("runs", { ...copy, uuid: crypto.randomUUID(), status: "queued", watch: undefined, schedule: undefined }); });
    for (const m of [1, 2]) { await due(t, id, Date.UTC(2027, m, 12, 9)); await t.action(i.watches.visit, { id }); await t.action(i.watches.visit, { id }); }
    expect((await mails(t)).filter((x) => x.text.includes("20 tests are waiting already"))).toHaveLength(2);
    expect((await row(t, id)).on).toBe(true);
    await t.run(async (c) => { const m = (await c.db.query("members").collect()).find((x) => x.team === ann.team)!; await c.db.patch(m._id, { role: "viewer" }); });
    await month(t, id, Date.UTC(2027, 4, 12, 9));
    expect((await row(t, id)).on).toBe(false);
    expect(again).toEqual([]);
  });
  test("no second test while the last one waits in line; each month says so once", async () => {
    const t = start(), ann = await ready(t), id = await add(t, ann), asked = web({ "/": html(page()) });
    await month(t, id, Date.UTC(2027, 0, 12, 9)); asked.length = 0;
    const why = "The last test of Rival is still waiting in line, so this month’s didn’t start.";
    for (const m of [1, 2]) {
      await due(t, id, Date.UTC(2027, m, 12, 9)); await t.action(i.watches.visit, { id }); await t.action(i.watches.visit, { id });
      expect(await row(t, id)).toMatchObject({ on: true, problem: why });
      expect((await mails(t)).map((x) => [x.subject, x.text.split("\n")[0]])).toEqual(Array(m).fill(["No report on Rival this month", why]));
    }
    expect(await runs(t)).toHaveLength(1);
    expect(asked).toEqual([]);
    await end(t, (await runs(t))[0]!, { score: 70 });
    await due(t, id, Date.UTC(2027, 3, 12, 9)); await t.action(i.watches.visit, { id });
    expect(await runs(t)).toHaveLength(2);
    expect((await row(t, id)).problem).toBeUndefined();
  });
  test("a watch's waiting test takes none of the team's 20 places", async () => {
    const t = start(), ann = await ready(t), id = await add(t, ann), own = () => t.mutation(i.runs.create, { ...ann, uuid: crypto.randomUUID(), body: "{}", host: "own.example", visitors: 5, limit: DOLLAR, date: Date.now(), source: "web", place: "cloud" } as never);
    web({ "/": html(page()) });
    await month(t, id, Date.UTC(2027, 0, 12, 9));
    for (let n = 0; n < 20; n++) await own();
    expect(await message(own())).toBe("20 tests are waiting already. Let some finish first.");
  });
  test("starts under the watch's own limit, once a month however often it is asked", async () => {
    const t = start(), ann = await ready(t), id = await add(t, ann), asked = web({ "/": html(page()) });
    const run = (await month(t, id, Date.UTC(2027, 0, 12, 9)))!;
    expect(asked).toEqual(["https://rival.example/robots.txt", "https://rival.example/"]);
    expect(run).toMatchObject({ limit: 3 * DOLLAR, watch: id, schedule: id, source: "schedule", host: "rival.example" });
    expect(JSON.parse(await t.run(async (c) => bodyOf(c, run))).setup).toMatchObject({ polite: true, signedIn: false });
    await t.action(i.watches.visit, { id });
    await month(t, id, Date.UTC(2027, 0, 30, 9));
    expect(await message(t.mutation(i.schedules.change, { ...ann, id, now: true }))).toBe("A watch starts by itself, once a month.");
    await t.mutation(i.schedules.change, { ...ann, id, on: false }); await t.mutation(i.schedules.change, { ...ann, id, on: true });
    await t.action(i.watches.visit, { id });
    expect(await runs(t)).toHaveLength(1);
    await end(t, run, { score: 70 });
    await month(t, id, Date.UTC(2027, 1, 12, 9));
    expect(await runs(t)).toHaveLength(2);
  });
  test("pausing at the limit turns the watch off and says so once", async () => {
    const t = start(), ann = await ready(t), id = await add(t, ann);
    web({ "/": html(page()) });
    const run = (await month(t, id, Date.UTC(2027, 0, 12, 9)))!;
    await end(t, run, { pause: "limit" }); await written(t, run); await written(t, run);
    expect(await row(t, id)).toMatchObject({ on: false, problem: "This month’s test paused at its limit of 300 credits, so the watch is off." });
    expect((await mails(t)).map((m) => m.subject)).toEqual(["climbOS stopped watching Rival"]);
    await month(t, id, Date.UTC(2027, 1, 12, 9));
    expect(await runs(t)).toHaveLength(1);
  });
  test("a person's own pause leaves the watch on", async () => {
    const t = start(), ann = await ready(t), id = await add(t, ann);
    web({ "/": html(page()) });
    const run = (await month(t, id, Date.UTC(2027, 0, 12, 9)))!;
    await end(t, run, { pause: "owner" }); await written(t, run);
    expect((await row(t, id)).on).toBe(true);
    expect(await mails(t)).toEqual([]);
  });
  test("no credit left: nothing starts, the watch goes off and says so once", async () => {
    const t = start(), ann = await ready(t), id = await add(t, ann);
    web({ "/": html(page()) });
    await t.run(async (c) => { await c.db.patch(ann.team, { balance: 0 }); });
    await month(t, id, Date.UTC(2027, 0, 12, 9)); await t.action(i.watches.visit, { id });
    expect(await runs(t)).toEqual([]);
    expect(await row(t, id)).toMatchObject({ on: false, problem: "This team has no credits left. Ask climbOS for more." });
    expect((await mails(t)).map((m) => [m.to, m.subject])).toEqual([["ann@x.test", "climbOS stopped watching Rival"]]);
  });
  test("a deleted team's watch is never visited, and is removed", async () => {
    const t = start(), ann = await ready(t), id = await add(t, ann), asked = web({ "/": html(page()) });
    await t.run(async (c) => { await c.db.patch(ann.team, { deletedAt: 1 }); });
    await month(t, id, Date.UTC(2027, 0, 12, 9));
    expect(asked).toEqual([]);
    expect(await t.run(async (c) => c.db.get(id))).toBeNull();
  });
});

describe("a site that refuses", () => {
  const SAID = "Rival’s site refuses automated visits, so climbOS stopped watching it.";
  const gone = async (t: T, ann: Who, id: Id<"schedules">) => {
    expect(await row(t, id)).toMatchObject({ on: false, watch: { refused: true } });
    expect((await mails(t)).map((m) => m.text.split("\n")[0])).toEqual([SAID]);
    await go(t, Date.UTC(2027, 4, 1));
    const before = (await runs(t)).length;
    await t.mutation(i.schedules.tick, {}); await t.mutation(i.schedules.start, { id }); await t.action(i.watches.visit, { id });
    expect((await runs(t)).length).toBe(before);
    expect(await message(t.mutation(i.schedules.change, { ...ann, id, on: true }))).toBe("Rival’s site refuses automated visits, so climbOS can’t watch it.");
    expect(await t.query(i.watches.list, ann)).toMatchObject([{ refused: true, on: false }]);
  };
  test("by robots.txt: its page is never opened and no test starts", async () => {
    const t = start(), ann = await ready(t), id = await add(t, ann), asked = web({ "/robots.txt": () => new Response("User-agent: *\nDisallow: /"), "/": html(page()) });
    await month(t, id, Date.UTC(2027, 0, 12, 9));
    expect(asked).toEqual(["https://rival.example/robots.txt"]);
    expect(await runs(t)).toEqual([]);
    await gone(t, ann, id);
  });
  for (const status of [401, 403, 429]) test(`by answering ${status}`, async () => {
    const t = start(), ann = await ready(t), id = await add(t, ann);
    web({ "/": html("no", status) });
    await month(t, id, Date.UTC(2027, 0, 12, 9));
    expect(await runs(t)).toEqual([]);
    await gone(t, ann, id);
  });
  test("while the test runs: the runner's refusal ends the watch, and it is said once", async () => {
    const t = start(), ann = await ready(t), id = await add(t, ann);
    web({ "/": html(page()) });
    const run = (await month(t, id, Date.UTC(2027, 0, 12, 9)))!;
    await end(t, run, { failure: REFUSES }); expect(await jobs(t, "watches:write")).toBe(1);
    await written(t, run); await written(t, run);
    await gone(t, ann, id);
  });
  test("a page that can't be reached hasn't refused: its test starts and finds out", async () => {
    const t = start(), ann = await ready(t), id = await add(t, ann);
    web({ "/": html("down", 503) });
    const run = (await month(t, id, Date.UTC(2027, 0, 12, 9)))!;
    expect(run).toMatchObject({ watch: id });
    await end(t, run, { failure: "The website didn’t answer." }); await written(t, run); await written(t, run);
    expect(await row(t, id)).toMatchObject({ on: true, problem: "The last test didn’t finish: The website didn’t answer." });
    expect((await mails(t)).map((m) => m.subject)).toEqual(["No report on Rival this month"]);
  });
  const unread: [string, () => Response][] = [["500", () => new Response("", { status: 500 })], ["403", () => new Response("", { status: 403 })], ["no answer", () => { throw new Error("timed out"); }], ["sent to a private address", () => new Response("", { status: 302, headers: { location: "http://127.0.0.1/robots.txt" } })]];
  for (const [name, answer] of unread) test(`robots.txt that can't be read (${name}) is no permission: a try a day, three at most, then a word`, async () => {
    const t = start(), ann = await ready(t), id = await add(t, ann), asked = web({ "/robots.txt": answer, "/": html(page()) }), at = Date.UTC(2027, 0, 12, 9);
    await month(t, id, at);
    expect(await jobs(t, "watches:visit")).toBe(2); // tomorrow's look, and the one that stands in for it
    await month(t, id, at + 5 * 60_000); // today's stand-in finds that today's look is done
    expect(asked).toHaveLength(1);
    await month(t, id, at + DAY);
    expect(await mails(t)).toEqual([]);
    await month(t, id, at + 2 * DAY); await month(t, id, at + 2 * DAY + 5 * 60_000);
    expect(asked).toEqual(Array(3).fill("https://rival.example/robots.txt"));
    expect(await jobs(t, "watches:visit")).toBe(4);
    expect(await runs(t)).toEqual([]);
    const why = "climbOS couldn’t read robots.txt on Rival’s site three days in a row, so it wasn’t tested this month.";
    expect(await row(t, id)).toMatchObject({ on: true, problem: why });
    expect((await mails(t)).map((m) => m.text.split("\n")[0])).toEqual([why]);
    // The next month starts afresh.
    web({ "/robots.txt": () => new Response("", { status: 410 }), "/": html(page()) });
    await due(t, id, Date.UTC(2027, 1, 12, 9)); await t.action(i.watches.visit, { id });
    expect(await runs(t)).toHaveLength(1);
    expect((await row(t, id)).problem).toBeUndefined();
  });
  test("a robots.txt that moved is followed", async () => {
    const t = start(), ann = await ready(t), id = await add(t, ann), asked = web({ "/robots.txt": () => new Response("", { status: 301, headers: { location: "/r.txt" } }), "/r.txt": () => new Response("User-agent: *\nDisallow: /") });
    await month(t, id, Date.UTC(2027, 0, 12, 9));
    expect(asked).toEqual(["https://rival.example/robots.txt", "https://rival.example/r.txt"]);
    expect(await row(t, id)).toMatchObject({ watch: { refused: true } });
  });
});

describe("the note", () => {
  test("says what changed since last month, about the site itself, and that it is simulated", async () => {
    const t = start(), ann = await ready(t), id = await add(t, ann), old = { id: "F1", title: "Hidden prices", problem: "a/F1" }, stays = { id: "F2", title: "Slow menu", problem: "a/F2" }, seen = { before: ["x"] };
    web({ "/": html(page()) });
    const first = (await month(t, id, Date.UTC(2027, 0, 12, 9)))!;
    await end(t, first, { score: 72, findings: [old, stays] }); await written(t, first);
    expect((await row(t, id)).watch).toMatchObject({ note: "First test, with simulated visitors. Next month’s note will say what changed.", noteAt: first.date });
    // Another team's or an ordinary test of the same site has no say in it.
    await t.run(async (c) => { const { _id, _creationTime, ...copy } = first; void _id; void _creationTime; await c.db.insert("runs", { ...copy, uuid: crypto.randomUUID(), watch: undefined, schedule: undefined, status: "finished", score: 10, date: Date.UTC(2027, 1, 1) }); });
    web({ "/": html(page([...WORDS.slice(0, 20), "fresh", "words", "about", "winter", "boots", "sale", "today", "only", "free", "returns", "and", "delivery"])) });
    const second = (await month(t, id, Date.UTC(2027, 1, 12, 9)))!;
    await end(t, second, { score: 84, headline: "Prices are\nclear now.", findings: [{ ...stays, ...seen, id: "F1" }, { id: "F2", title: "Tiny text" }], gone: ["Hidden prices"] }); await written(t, second);
    const note = "Simulated visitors graded it B (84), was C (72) last month. They hit 1 problem not seen last time, and 1 from last time wasn’t seen again. The home page’s wording changed. Prices are clear now.";
    expect((await row(t, id)).watch).toMatchObject({ note, noteAt: second.date });
    const mail = (await mails(t)).at(-1)!;
    expect(mail.to).toBe("ann@x.test");
    expect(mail.text).toContain(note);
    expect(mail.text).toContain(`https://climbos.test/app/tests/${second.uuid}`);
    expect(mail.text).toContain(`Seen one of their newsletters or ads this month? Add it: https://climbos.test/app/schedules/${id}`);
    // Every month keeps its own note, the newest first.
    expect((await t.query(i.watches.tests, { ...ann, id })).map((r) => [r.score, r.scheduled, r.note?.slice(0, 10)])).toEqual([[84, true, "Simulated "], [72, true, "First test"]]);
    expect((await t.query(i.watches.list, ann))[0]!.grades.map((g) => g.score)).toEqual([72, 84]);
  });
  test("names the month when one was skipped, and leaves out what it can't tell", async () => {
    const t = start(), ann = await ready(t), id = await add(t, ann);
    web({ "/": html("<html><body><script src='/a.js'></script></body></html>") });
    const first = (await month(t, id, Date.UTC(2027, 0, 12, 9)))!; await end(t, first, { score: 72 }); await written(t, first);
    web({ "/": html("<html><body><script src='/b.js'></script></body></html>") });
    const later = (await month(t, id, Date.UTC(2027, 3, 12, 9)))!; await end(t, later, { score: 72, headline: "Same." }); await written(t, later);
    expect((await row(t, id)).watch!.note).toBe("Simulated visitors graded it about the same as in January: 72 points, 72 then. They hit no problem that wasn’t seen last time. Same.");
  });
  for (const [now, says] of [[79, "about the same as last month: 79 points, 80 then."], [75, "about the same as last month: 75 points, 80 then."], [74, "C (74), was B (80) last month."], [86, "B (86), was B (80) last month."]] as const) test(`80 points and then ${now} is said for what it is`, async () => {
    const t = start(), ann = await ready(t), id = await add(t, ann);
    web({ "/": html(page()) });
    for (const [n, score] of [80, now].entries()) { const run = (await month(t, id, Date.UTC(2027, n, 12, 9)))!; await end(t, run, { score }); await written(t, run); }
    expect((await row(t, id)).watch!.note).toContain(`Simulated visitors graded it ${says}`);
  });
  test("its test is compared with the watch's own last report, not one run by hand in between", async () => {
    const t = start(), ann = await ready(t), id = await add(t, ann);
    web({ "/": html(page()) });
    const first = (await month(t, id, Date.UTC(2027, 0, 12, 9)))!;
    await end(t, first, { score: 72, findings: [{ id: "F1", title: "Hidden prices" }] });
    await t.run(async (c) => { const { _id, _creationTime, ...copy } = first; void _id; void _creationTime; const hand = await c.db.insert("runs", { ...copy, uuid: crypto.randomUUID(), watch: undefined, schedule: undefined, status: "finished", score: 10, date: Date.UTC(2027, 1, 1) }); await c.db.insert("bodies", { run: hand, body: "{}" }); });
    await month(t, id, Date.UTC(2027, 1, 12, 9));
    expect((await t.mutation(i.runs.claim, { kinds: ["website", "polite"] }))!.previous!.uuid).toBe(first.uuid);
  });
  test("a report that wasn't compared says nothing about problems", async () => {
    const t = start(), ann = await ready(t), id = await add(t, ann);
    web({ "/": html(page()) });
    for (const n of [0, 1]) { const run = (await month(t, id, Date.UTC(2027, n, 12, 9)))!; await end(t, run, { score: 72, findings: [{ id: "F1", title: "Hidden prices" }] }); await written(t, run); }
    expect((await row(t, id)).watch!.note).toBe("Simulated visitors graded it about the same as last month: 72 points, 72 then. Clear prices.");
  });
  test("one mail for one test, and none about a dropped grade besides", async () => {
    const t = start(), ann = await ready(t), id = await add(t, ann);
    await t.run(async (c) => { await c.db.insert("channels", { team: ann.team, kind: "slack", label: "l", sealed: "s", tail: "t", events: ["grade.dropped"], drop: 5, by: (await c.db.query("users").first())!._id, createdAt: 1 }); });
    web({ "/": html(page()) });
    for (const [n, score] of [90, 30].entries()) { const run = (await month(t, id, Date.UTC(2027, n, 12, 9)))!; await end(t, run, { score }); await written(t, run); await written(t, run); }
    expect((await mails(t)).map((m) => m.subject)).toEqual(["Rival’s first test is ready", "Rival this month"]);
    expect(await jobs(t, "channels:post")).toBe(0);
  });
  test("a newsletter added by hand joins the list and writes no note", async () => {
    const t = start(), ann = await ready(t), id = await add(t, ann);
    await t.mutation(i.runs.create, { ...ann, uuid: crypto.randomUUID(), body: JSON.stringify({ setup: { subject: { type: "newsletter", title: "Spring sale", files: [], fields: {} } } }), host: "rival.example", visitors: 5, limit: DOLLAR, date: Date.now(), source: "web", place: "cloud", watch: id } as never);
    const run = (await runs(t))[0]!;
    await end(t, run, { score: 50 });
    expect(await jobs(t, "watches:write")).toBe(0);
    expect(await t.query(i.watches.tests, { ...ann, id })).toMatchObject([{ subject: "newsletter", title: "Spring sale", scheduled: false, note: null }]);
  });
});

describe("who may play it", () => {
  const kinds = ["website", "page", "panel"];
  test("only a runner that says it is polite; an older one leaves it in line and takes the next test", async () => {
    const t = start(), ann = await ready(t), id = await add(t, ann);
    web({ "/": html(page()) });
    const run = (await month(t, id, Date.UTC(2027, 0, 12, 9)))!;
    for (const args of [{}, { kinds }]) expect(await t.mutation(i.runs.claim, args)).toBeNull();
    const other = crypto.randomUUID();
    await t.mutation(i.runs.create, { ...ann, uuid: other, body: "{}", host: "own.example", visitors: 5, limit: DOLLAR, date: Date.now(), source: "web", place: "cloud" } as never);
    expect((await t.mutation(i.runs.claim, { kinds }))!.uuid).toBe(other);
    expect((await t.mutation(i.runs.claim, { kinds: [...kinds, "polite"] }))!.uuid).toBe(run.uuid);
    // Its runner is lost, and the next one is an old one.
    await t.run(async (c) => { await c.db.patch(run._id, { leaseUntil: 1 }); });
    expect(await t.mutation(i.runs.claim, { kinds })).toBeNull();
    expect((await runs(t)).find((r) => r.uuid === run.uuid)!.status).toBe("queued");
  });
  test("after a day in line it ends with a plain reason, costs nothing, and the watch says so", async () => {
    const t = start(), ann = await ready(t), id = await add(t, ann), at = Date.UTC(2027, 0, 12, 9);
    web({ "/": html(page()) });
    const run = (await month(t, id, at))!, now = () => t.run(async (c) => (await c.db.get(run._id))!);
    await go(t, at + DAY - 60_000); await t.mutation(i.runs.claim, { kinds });
    expect((await now()).status).toBe("queued");
    await go(t, at + DAY + 60_000); await t.mutation(i.runs.claim, { kinds });
    const why = "No climbOS server that keeps to other websites’ rules was free for a day, so this test didn’t start. It cost nothing.";
    expect(await now()).toMatchObject({ status: "failed", headline: why, charged: 0, held: 0 });
    expect(JSON.parse(await t.run(async (c) => bodyOf(c, (await c.db.get(run._id))!)))).toMatchObject({ status: "failed", failure: why });
    expect(await jobs(t, "watches:write")).toBe(1);
    await written(t, run);
    expect(await row(t, id)).toMatchObject({ on: true, problem: `The last test didn’t finish: ${why}` });
  });
});

describe("a watch that ends while its test waits", () => {
  const cancelled = (why: string) => ({ status: "failed", headline: `${why} before this test started, so it was cancelled. It cost nothing.`, charged: 0, held: 0 });
  const POLITE = { kinds: ["website", "polite"] };
  /** A watch Bob set up, with a test in line. */
  async function waiting(t: T) {
    const ann = await ready(t), bob = (await t.run(async (c) => { const u = await c.db.insert("users", { email: "bob@x.test", name: "Bob", recovery: [], staff: false, createdAt: 1 }); await c.db.insert("members", { team: ann.team, user: u, role: "member", joinedAt: 1 }); return u; }));
    const id = await add(t, ann);
    await t.run(async (c) => { await c.db.patch(id, { by: bob }); });
    web({ "/": html(page()) });
    const run = (await month(t, id, Date.UTC(2027, 0, 12, 9)))!;
    return { ann, bob, id, run, now: () => t.run(async (c) => (await c.db.get(run._id))!) };
  }
  type Case = Awaited<ReturnType<typeof waiting>>;
  const ends: [string, string, (t: T, x: Case) => Promise<unknown>][] = [
    ["turned off", "The watch was turned off", (t, x) => t.mutation(i.schedules.change, { ...x.ann, id: x.id, on: false })],
    ["deleted", "The watch was deleted", (t, x) => t.mutation(i.schedules.remove, { ...x.ann, id: x.id })],
    ["its maker removed", "The person who set up the watch left the team", (t, x) => t.mutation(i.teams.remove, { ...x.ann, user: x.bob })],
    ["turned off by itself", "The watch was turned off", async (t, x) => { await t.run(async (c) => { const m = (await c.db.query("members").collect()).find((r) => r.user === x.bob)!; await c.db.patch(m._id, { role: "viewer" }); }); await month(t, x.id, Date.UTC(2027, 1, 12, 9)); }],
  ];
  for (const [name, why, act] of ends) {
    test(`${name}: the waiting test is cancelled at once, for nothing`, async () => {
      const t = start(), x = await waiting(t);
      await act(t, x);
      expect(await x.now()).toMatchObject(cancelled(why));
      expect(JSON.parse(await t.run(async (c) => bodyOf(c, (await c.db.get(x.run._id))!)))).toMatchObject({ status: "failed", failure: cancelled(why).headline });
      expect(await t.mutation(i.runs.claim, POLITE)).toBeNull();
    });
    test(`${name}: a test that is being played goes on and is kept, also when its runner is lost`, async () => {
      const t = start(), x = await waiting(t);
      expect((await t.mutation(i.runs.claim, POLITE))!.uuid).toBe(x.run.uuid);
      await act(t, x);
      expect(await x.now()).toMatchObject({ status: "running", limit: 3 * DOLLAR });
      await t.run(async (c) => { await c.db.patch(x.run._id, { status: "queued", lease: undefined, leaseUntil: undefined }); });
      await act(t, x).catch(() => {});
      const again = (await t.mutation(i.runs.claim, POLITE))!;
      expect(again.uuid).toBe(x.run.uuid);
      await t.mutation(i.runs.save, { uuid: x.run.uuid, by: { lease: again.lease }, visits: [], status: "finished", score: 70, headline: "Clear.", body: JSON.stringify({ id: x.run.uuid, setup: {}, analysis: { findings: [], earlier: [] } }) });
      await written(t, x.run);
      expect(await x.now()).toMatchObject({ status: "finished", score: 70 });
      expect((await x.now()).deletedAt).toBeUndefined();
    });
  }
  test("its maker deletes their account: cancelled too", async () => {
    const t = start(), x = await waiting(t);
    // Ann's session becomes Bob's, just proved.
    await t.run(async (c) => { for (const r of await c.db.query("sessions").collect()) await c.db.patch(r._id, { user: x.bob, provedAt: Date.now() }); });
    await t.mutation(i.auth.deleteAccount, { token: x.ann.token });
    expect(await x.now()).toMatchObject(cancelled("The person who set up the watch left the team"));
  });
  test("another watch's test stays in line", async () => {
    const t = start(), x = await waiting(t), other = await add(t, x.ann, { name: "Other", host: "other.example", url: "https://other.example/" });
    const kept = (await month(t, other, Date.UTC(2027, 0, 12, 10)))!;
    await t.mutation(i.schedules.remove, { ...x.ann, id: x.id });
    await t.mutation(i.teams.remove, { ...x.ann, user: x.bob });
    expect((await t.run(async (c) => c.db.get(kept._id)))!.status).toBe("queued");
  });
  describe("a cancelled test isn't the month's test", () => {
    const at = Date.UTC(2027, 0, 12, 9), H = 3600_000;
    const turn = async (t: T, x: Case, on: boolean) => { await t.mutation(i.schedules.change, { ...x.ann, id: x.id, on }); };
    /** The clock's turn at this time, with the look it brings when one is due. */
    const pass = async (t: T, x: Case, when: number) => { await go(t, when); const due = (await row(t, x.id)).nextAt <= when; await t.mutation(i.schedules.tick, {}); if (due) await t.action(i.watches.visit, { id: x.id }); return (await runs(t)).length; };
    /** A test the clock started, as `month` leaves the next turn where it was. */
    const begun = async (t: T) => { const x = await waiting(t); await t.run((c) => c.db.patch(x.id, { nextAt: at + 31 * 24 * H })); return x; };
    const cancel = (t: T, x: Case, uuid: string) => t.mutation(i.runs.control, { ...x.ann, uuid, command: "cancel" });
    test("nothing starts by itself after it, and turning the watch on again starts one, once", async () => {
      const t = start(), x = await begun(t);
      await cancel(t, x, x.run.uuid);
      expect((await x.now()).status).toBe("failed");
      // The second look, five minutes after the first, and the days after.
      await go(t, at + 5 * 60_000); await t.action(i.watches.visit, { id: x.id });
      expect([await pass(t, x, at + 6 * 60_000), await pass(t, x, at + 30 * H), await pass(t, x, at + 60 * H)]).toEqual([1, 1, 1]);
      // Already on: pressing it again changes nothing.
      await turn(t, x, true);
      expect(await pass(t, x, at + 61 * H)).toBe(1);
      await turn(t, x, false); await turn(t, x, true); await turn(t, x, false); await turn(t, x, true);
      expect([await pass(t, x, at + 62 * H), await pass(t, x, at + 63 * H)]).toEqual([2, 2]);
      // The new one counts: off and on brings no third.
      await turn(t, x, false); // cancels it while it waits, so this month is open again
      await turn(t, x, true);
      expect(await pass(t, x, at + 64 * H)).toBe(3);
      const third = (await runs(t)).at(-1)!;
      await end(t, third, { score: 70 });
      await turn(t, x, false); await turn(t, x, true);
      expect(await pass(t, x, at + 65 * H)).toBe(3);
      expect((await row(t, x.id)).nextAt).toBeGreaterThan(at + 20 * 24 * H);
    });
    test("one that is being played counts until it has stopped; one that finished all the same, or failed, counts", async () => {
      for (const how of ["stopped", "finished", "failed"] as const) {
        const t = start(), x = await begun(t), got = (await t.mutation(i.runs.claim, POLITE))!;
        if (how !== "failed") await cancel(t, x, got.uuid);
        await turn(t, x, false); await turn(t, x, true);
        expect(await pass(t, x, at + 2 * H)).toBe(1);
        await t.mutation(i.runs.save, { uuid: got.uuid, by: { lease: got.lease }, visits: [], status: how === "finished" ? "finished" : "failed", ...(how === "finished" ? { score: 70, body: JSON.stringify({ id: got.uuid, setup: {}, analysis: { findings: [], earlier: [] } }) } : {}) });
        await turn(t, x, false); await turn(t, x, true);
        expect([how, await pass(t, x, at + 30 * H)]).toEqual([how, how === "stopped" ? 2 : 1]);
      }
    });
    test("a cancelled test of an earlier month leaves this month's alone", async () => {
      const t = start(), x = await waiting(t);
      await t.mutation(i.runs.claim, POLITE);
      const next = (await month(t, x.id, Date.UTC(2027, 1, 12, 9)))!;
      expect(next.uuid).not.toBe(x.run.uuid);
      await cancel(t, x, x.run.uuid);
      expect((await row(t, x.id)).lastAt).toBe(Date.UTC(2027, 1, 12, 9));
    });
  });
  test("deleting the site ends the watch too, with its waiting test, until someone turns it on", async () => {
    const t = start(), x = await waiting(t);
    const watched = async () => (await t.query(i.projects.list, x.ann)).find((p) => p.host === "rival.example")?.watched;
    expect(await watched()).toBe(true);
    await t.mutation(i.projects.remove, { ...x.ann, hosts: ["rival.example"] });
    expect((await x.now()).deletedAt).toBeDefined();
    expect(await t.mutation(i.runs.claim, POLITE)).toBeNull();
    expect(await row(t, x.id)).toMatchObject({ on: false, problem: "Rival’s website was deleted from Websites, so climbOS stopped watching it. Turn it on to watch it again." });
    const asked = web({ "/": html(page()) });
    await due(t, x.id, Date.UTC(2027, 2, 12, 9)); await t.action(i.watches.visit, { id: x.id });
    expect(asked).toEqual([]);
    expect((await runs(t)).filter((r) => !r.deletedAt)).toEqual([]);
    // Its tests come back only when someone turns it on.
    await t.mutation(i.schedules.change, { ...x.ann, id: x.id, on: true });
    await month(t, x.id, Date.UTC(2027, 3, 12, 9));
    expect((await runs(t)).filter((r) => !r.deletedAt)).toHaveLength(1);
    await t.mutation(i.schedules.change, { ...x.ann, id: x.id, on: false });
    expect(await watched()).toBe(false);
  });
});

describe("a watched site isn't the team's own", () => {
  const plain = (who: Who, host: string) => ({ ...who, uuid: crypto.randomUUID(), body: "{}", host, visitors: 5, limit: DOLLAR, date: Date.now(), source: "web", place: "cloud" }) as never;
  test("its problems stay in its reports, and Projects marks it until the team tests it too", async () => {
    const t = start(), ann = await ready(t), id = await add(t, ann);
    web({ "/": html(page()) });
    const run = (await month(t, id, Date.UTC(2027, 0, 12, 9)))!;
    await end(t, run, { score: 40, findings: [{ id: "F1", title: "Hidden prices" }] });
    expect(await t.query(i.problems.list, ann)).toEqual([]);
    const both = async () => [(await t.query(i.projects.list, ann)).find((p) => p.host === "rival.example")!, await t.query(i.projects.tests, { ...ann, host: "rival.example" })] as const;
    expect((await both())[0]).toMatchObject({ competitor: true, problems: 0, grade: 40 });
    expect((await both())[1].competitor).toBe(true);
    expect((await t.query(i.insights.site, { ...ann, host: "own.example" })).others).toEqual([]);
    // It keeps its own history, and the mark when the watch is deleted.
    expect((await t.query(i.insights.site, { ...ann, host: "rival.example" })).history).toHaveLength(1);
    await t.mutation(i.schedules.remove, { ...ann, id });
    expect((await both())[0].competitor).toBe(true);
    await t.mutation(i.runs.create, plain(ann, "rival.example"));
    expect((await both()).map((x) => x.competitor)).toEqual([false, false]);
  });
  test("own, watch, own: the team's test is compared with its own last one, in the report, the digest and Problems", async () => {
    const t = start(), ann = await ready(t), id = await add(t, ann), prices = { title: "Hidden prices" };
    web({ "/": html(page()) });
    const own = async (at: number, score: number) => {
      await go(t, at); await t.mutation(i.runs.create, { ...(plain(ann, "rival.example") as object), date: at } as never);
      const got = (await t.mutation(i.runs.claim, {}))!, before = got.previous && (JSON.parse(got.previous.body) as { id: string; analysis: { findings: { id: string; title: string }[] } });
      // The engine gives a problem the key it had in the report before, and a new one when that report didn't have it.
      const old = before?.analysis.findings.find((f) => f.title === prices.title);
      await end(t, (await runs(t)).find((r) => r.uuid === got.uuid)!, { score, findings: [{ id: "F1", ...prices, ...(old ? { problem: `${before!.id}/${old.id}` } : {}) }] });
      return { uuid: got.uuid, previous: got.previous?.uuid ?? null };
    };
    const first = await own(Date.UTC(2027, 0, 12, 8), 60);
    await end(t, (await month(t, id, Date.UTC(2027, 0, 12, 9)))!, { score: 80, findings: [{ id: "F1", title: "Slow menu" }] });
    const last = await own(Date.UTC(2027, 0, 12, 10), 61);
    expect(last.previous).toBe(first.uuid);
    const { weekOf } = await import("../convex/digest");
    expect((await t.run(async (c) => weekOf(c as never, (await c.db.get(ann.team))!, Date.now()))).moved).toEqual([]);
    expect((await t.query(i.problems.list, ann)).map((p) => [p.title, p.times])).toEqual([["Hidden prices", 2]]);
    expect((await t.query(i.projects.list, ann)).find((p) => p.host === "rival.example")).toMatchObject({ competitor: false, problems: 1 });
  });
  test("Search keeps its findings and marks them; a kept search rings the bell and mails nobody", async () => {
    const t = start(), ann = await ready(t), id = await add(t, ann), plan = { types: ["findings" as const], hosts: [], terms: ["prices"], severities: [], leave: [] };
    web({ "/": html(page()) });
    await t.mutation(i.savedSearches.save, { ...ann, query: "hidden prices", plan, email: true });
    const run = (await month(t, id, Date.UTC(2027, 0, 12, 9)))!, found = async () => (await t.query(i.search.candidates, { ...ann, ...plan })).items.map((x) => [x.title, x.competitor]);
    await end(t, run, { score: 40, findings: [{ id: "F1", title: "Hidden prices" }] });
    expect(await found()).toEqual([["Hidden prices", true]]);
    expect((await t.query(i.runs.get, { ...ann, uuid: run.uuid })).competitor).toBe(true);
    await t.mutation(i.savedSearches.check, { run: run._id });
    expect((await t.query(i.savedSearches.list, ann))[0]!.news).toBe(1);
    expect((await mails(t)).filter((m) => m.subject.startsWith("New results"))).toEqual([]);
    // The team tests it too, so it isn't a competitor any more, and its own new match is mailed.
    await t.mutation(i.runs.create, plain(ann, "rival.example"));
    const own = (await runs(t)).find((r) => !r.watch)!;
    expect(await found()).toEqual([["Hidden prices", false]]);
    expect((await t.query(i.runs.get, { ...ann, uuid: run.uuid })).competitor).toBe(false);
    await end(t, own, { score: 40, findings: [{ id: "F1", title: "Prices in small print" }] });
    await t.mutation(i.savedSearches.check, { run: own._id });
    expect((await mails(t)).filter((m) => m.subject.startsWith("New results"))).toHaveLength(1);
  });
  test("a test of the team's own behind hundreds of newer ones still counts", async () => {
    const t = start(), ann = await ready(t), id = await add(t, ann);
    await t.run(async (c) => {
      const base = { team: ann.team, status: "finished" as const, visitors: 1, done: 1, charged: 0, held: 0, limit: 1, attempts: 1, place: "cloud" as const, source: "web" as const, updatedAt: 1 };
      await c.db.insert("runs", { ...base, uuid: "old", host: "rival.example", date: 1 });
      await c.db.insert("runs", { ...base, uuid: "new", host: "rival.example", date: 1000, watch: id });
      for (let n = 0; n < 310; n++) await c.db.insert("runs", { ...base, uuid: `n${n}`, host: "own.example", date: 100 + n });
    });
    expect((await t.query(i.projects.list, ann)).find((p) => p.host === "rival.example")!.competitor).toBe(false);
  });
});

test("robots.txt: our own group before everyone's, the longest rule, allow on a tie, wildcards", () => {
  const all = (txt: string, path: string) => allows(txt, path);
  expect(all("", "/")).toBe(true);
  expect(all("User-agent: *\nDisallow:", "/")).toBe(true);
  expect(all("User-agent: *\nDisallow: / # all", "/")).toBe(false);
  expect(all("User-agent: other\nDisallow: /", "/")).toBe(true);
  expect(all("User-agent: *\nDisallow: /\n\nUser-agent: ClimbOS\nAllow: /", "/")).toBe(true);
  expect(all("User-agent: *\nAllow: /\nUser-agent: a\nUser-agent: climbos\nDisallow: /", "/")).toBe(false);
  expect(all("User-agent: *\nDisallow: /\nAllow: /$", "/")).toBe(true);
  expect(all("User-agent: *\nDisallow: /\nAllow: /$", "/shop")).toBe(false);
  expect(all("User-agent: *\nDisallow: /*/cart*.php$", "/en/cart-1.php")).toBe(false);
  expect(all("User-agent: *\nDisallow: /*/cart*.php$", "/en/cart-1.php5")).toBe(true);
  expect(all("User-agent: *\nDisallow: /a\nAllow: /a", "/a")).toBe(true);
  expect(all(`User-agent: *\nDisallow: /${"*a".repeat(5000)}b`, `/${"a".repeat(5000)}`)).toBe(true);
});
test("robots.txt: a path is the same path however it is written, and our name counts with a version behind it", () => {
  const closed = (rule: string, path: string) => !allows(`User-agent: *\nDisallow: ${rule}`, path);
  for (const rule of ["/café", "/caf%c3%a9", "/caf%C3%A9"]) expect([rule, closed(rule, "/caf%C3%A9/menu")]).toEqual([rule, true]);
  expect([closed("/~a", "/%7Ea"), closed("/%7ea", "/~a"), closed("/{x}", "/%7Bx%7D"), closed("/a b", "/a%20b"), closed("/😀", "/%F0%9F%98%80")]).toEqual([true, true, true, true, true]);
  // A slash, a star or a dollar that is part of a name isn't the sign.
  expect([closed("/a%2Fb", "/a/b"), closed("/a%2A", "/abc"), closed("/a%24", "/a"), closed("/100%", "/100%")]).toEqual([false, false, false, true]);
  expect(allows("User-agent: climbOS/1.0\nDisallow: /", "/")).toBe(false);
  expect(allows("User-agent: climbOSaurus\nDisallow: /", "/")).toBe(true);
});
test("only a robots.txt that isn't there is permission without reading one", () => {
  const say = (status: number, text = "") => robotsSay({ status, text }, "/");
  for (const status of [404, 410]) expect(say(status)).toBe("yes");
  for (const status of [0, 304, 401, 403, 429, 500, 503]) expect(say(status)).toBe("unknown");
  expect(robotsSay(null, "/")).toBe("unknown");
  expect(say(200, "User-agent: *\nDisallow: /")).toBe("no");
  expect(say(200, "User-agent: *\nDisallow: /admin")).toBe("yes");
});
