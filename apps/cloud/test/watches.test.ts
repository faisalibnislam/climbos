// A competitor watch: a monthly test of someone else's site, under a limit a person typed, with a note on what changed.
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { Doc, Id } from "../convex/_generated/dataModel";
import { internal as i } from "../convex/_generated/api";
import { bodyOf } from "../convex/bodies";
import { b64url, DAY, totpAt } from "../convex/lib";
import { DOLLAR } from "../convex/money";
import { allows, MOST_WATCHES, REFUSES } from "../convex/watches";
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
/** The month's turn: the clock, the look at the home page, and the start that follows. */
async function month(t: T, id: Id<"schedules">, at: number) { await go(t, at); await t.action(i.watches.visit, { id }); return (await runs(t)).at(-1); }
type Found = { id: string; title: string; problem?: string; check?: string };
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
  test("a team has ten at most", async () => {
    const t = start(), ann = await ready(t);
    for (let n = 0; n < MOST_WATCHES; n++) await add(t, ann, { name: `Rival ${n}` });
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
  test("the clock looks at the site first, and starts the test even when that look is lost", async () => {
    const t = start(), ann = await ready(t), id = await add(t, ann);
    vi.setSystemTime(Date.now() + DAY + 1000);
    await t.mutation(i.schedules.tick, {});
    expect([await jobs(t, "watches:visit"), await jobs(t, "schedules:start")]).toEqual([1, 1]);
    await t.mutation(i.schedules.start, { id });
    expect(await runs(t)).toHaveLength(1);
  });
  test("starts under the watch's own limit, once a month however often it is asked", async () => {
    const t = start(), ann = await ready(t), id = await add(t, ann), asked = web({ "/": html(page()) });
    const run = (await month(t, id, Date.UTC(2027, 0, 12, 9)))!;
    expect(asked).toEqual(["https://rival.example/robots.txt", "https://rival.example/"]);
    expect(run).toMatchObject({ limit: 3 * DOLLAR, watch: id, schedule: id, source: "schedule", host: "rival.example" });
    expect(JSON.parse(await t.run(async (c) => bodyOf(c, run))).setup).toMatchObject({ polite: true, signedIn: false });
    await t.action(i.watches.visit, { id });
    await t.mutation(i.schedules.start, { id });
    await month(t, id, Date.UTC(2027, 0, 30, 9));
    expect(await message(t.mutation(i.schedules.change, { ...ann, id, now: true }))).toBe("A watch starts by itself, once a month.");
    await t.mutation(i.schedules.change, { ...ann, id, on: false }); await t.mutation(i.schedules.change, { ...ann, id, on: true });
    await t.mutation(i.schedules.start, { id });
    expect(await runs(t)).toHaveLength(1);
    await month(t, id, Date.UTC(2027, 1, 12, 9));
    expect(await runs(t)).toHaveLength(2);
  });
  test("pausing at the limit turns the watch off and says so once", async () => {
    const t = start(), ann = await ready(t), id = await add(t, ann);
    web({ "/": html(page()) });
    const run = (await month(t, id, Date.UTC(2027, 0, 12, 9)))!;
    await end(t, run, { pause: "limit" }); await written(t, run); await written(t, run);
    expect(await row(t, id)).toMatchObject({ on: false, problem: "This month’s test paused at its $3.00 limit, so the watch is off." });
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
    await month(t, id, Date.UTC(2027, 0, 12, 9)); await t.mutation(i.schedules.start, { id });
    expect(await runs(t)).toEqual([]);
    expect(await row(t, id)).toMatchObject({ on: false, problem: "This team has no credit left. Ask climbOS for more." });
    expect((await mails(t)).map((m) => [m.to, m.subject])).toEqual([["ann@x.test", "climbOS stopped watching Rival"]]);
  });
  test("a deleted team's watch is never visited, and is removed", async () => {
    const t = start(), ann = await ready(t), id = await add(t, ann), asked = web({ "/": html(page()) });
    await t.run(async (c) => { await c.db.patch(ann.team, { deletedAt: 1 }); });
    await month(t, id, Date.UTC(2027, 0, 12, 9));
    expect(asked).toEqual([]);
    await t.mutation(i.schedules.start, { id });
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
  test("a site that can't be reached hasn't refused: its test starts and finds out", async () => {
    const t = start(), ann = await ready(t), id = await add(t, ann);
    vi.stubGlobal("fetch", async () => { throw new Error("down"); });
    expect(await month(t, id, Date.UTC(2027, 0, 12, 9))).toMatchObject({ watch: id });
    const run = (await runs(t))[0]!;
    await end(t, run, { failure: "The website didn’t answer." }); await written(t, run);
    expect(await row(t, id)).toMatchObject({ on: true, problem: "The last test didn’t finish: The website didn’t answer." });
  });
});

describe("the note", () => {
  test("says what changed since last month, about the site itself, and that it is simulated", async () => {
    const t = start(), ann = await ready(t), id = await add(t, ann), old = { id: "F1", title: "Hidden prices", problem: "a/F1" }, stays = { id: "F2", title: "Slow menu", problem: "a/F2" };
    web({ "/": html(page()) });
    const first = (await month(t, id, Date.UTC(2027, 0, 12, 9)))!;
    await end(t, first, { score: 72, findings: [old, stays] }); await written(t, first);
    expect((await row(t, id)).watch).toMatchObject({ note: "First test, with simulated visitors. Next month’s note will say what changed.", noteAt: first.date });
    // Another team's or an ordinary test of the same site has no say in it.
    await t.run(async (c) => { const { _id, _creationTime, ...copy } = first; void _id; void _creationTime; await c.db.insert("runs", { ...copy, uuid: crypto.randomUUID(), watch: undefined, schedule: undefined, status: "finished", score: 10, date: Date.UTC(2027, 1, 1) }); });
    web({ "/": html(page([...WORDS.slice(0, 20), "fresh", "words", "about", "winter", "boots", "sale", "today", "only", "free", "returns", "and", "delivery"])) });
    const second = (await month(t, id, Date.UTC(2027, 1, 12, 9)))!;
    await end(t, second, { score: 84, headline: "Prices are\nclear now.", findings: [{ ...stays, id: "F1" }, { id: "F2", title: "Tiny text" }], gone: ["Hidden prices"] }); await written(t, second);
    const note = "Simulated visitors graded it B (84), was C (72) last month. 1 new problem, and 1 from before not seen this time. The home page’s wording changed. Prices are clear now.";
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
    expect((await row(t, id)).watch!.note).toBe("Simulated visitors graded it C (72), was C (72) in January. No new problems. Same.");
  });
  test("one mail for one test, and none about a dropped grade besides", async () => {
    const t = start(), ann = await ready(t), id = await add(t, ann);
    await t.run(async (c) => { await c.db.insert("channels", { team: ann.team, kind: "slack", label: "l", sealed: "s", tail: "t", events: ["grade.dropped"], drop: 5, by: (await c.db.query("users").first())!._id, createdAt: 1 }); });
    web({ "/": html(page()) });
    for (const [n, score] of [90, 30].entries()) { const run = (await month(t, id, Date.UTC(2027, n, 12, 9)))!; await end(t, run, { score }); await written(t, run); await written(t, run); }
    expect((await mails(t)).map((m) => m.subject)).toEqual(["Rival’s first test is ready", "What changed at Rival this month"]);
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
