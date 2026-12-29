// What happens around a test: what lists say of a project, which tests are compared, and what is left when a test breaks or is deleted.
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { Doc, Id } from "../convex/_generated/dataModel";
import { internal as i } from "../convex/_generated/api";
import schema from "../convex/schema";
import { gradeDropped } from "../convex/channels";
import { historyOf } from "../convex/insights";
import { b64url, DAY, MINUTE, randomToken, sha256 } from "../convex/lib";
import { DOLLAR } from "../convex/money";
import { note } from "../convex/problems";
import { climbosFault } from "../convex/ready";
import { earlierOf, moveOf, newestOther, NOISE, siteGrades } from "../convex/same";
import { tellAfter } from "../convex/schedules";
import { eraseRun } from "../convex/teams";
import { cutOff, SEARCH_OFF, unreadable } from "../../../packages/engine/src/claude";

const modules = import.meta.glob("../convex/**/*.ts");
beforeEach(() => {
  Object.assign(process.env, { MAIL: "off", SEAL_KEY: b64url(new Uint8Array(32).fill(7)), STAFF_EMAILS: "", SITE_URL: "https://climbos.test" });
  vi.stubGlobal("fetch", async () => new Response("{}", { status: 404 }));
});
type T = ReturnType<typeof convexTest>;
let current: T | undefined;
/** Lets what a mutation left for a moment later run. */
const settle = async (t: T) => { for (let n = 0; n < 4; n++) { await new Promise((r) => setTimeout(r, 5)); await t.finishInProgressScheduledFunctions(); } };
afterEach(async () => { if (current) await settle(current); current = undefined; vi.unstubAllGlobals(); });

async function setUp(more: Partial<Doc<"users">> = {}) {
  const t = (current = convexTest(schema, modules)), token = randomToken(), hash = await sha256(token), now = Date.now();
  const ids = await t.run(async (c) => {
    const user = await c.db.insert("users", { email: "ann@example.com", name: "Ann", staff: false, recovery: [], totp: "sealed", createdAt: now, ...more });
    const team = await c.db.insert("teams", { name: "Team", owner: user, balance: 50 * DOLLAR, held: 0, defaults: { spendLimit: 20 * DOLLAR, visitorCount: 10, parallel: 4 }, createdAt: now, updatedAt: now });
    await c.db.insert("members", { team, user, role: "owner", joinedAt: now } as never);
    await c.db.insert("sessions", { hash, user, stage: "full", client: "web", device: "Test", createdAt: now, seenAt: now, provedAt: now, expiresAt: now + DAY });
    return { team, user };
  });
  return { t, token, ...ids, me: { token, team: ids.team } };
}
type Who = Awaited<ReturnType<typeof setUp>>;
const finding = (id: string, title: string, o: object = {}) => ({ id, title, area: "content", severity: "high", recommendation: `Fix ${title}`, visitors: ["V01"], ...o });
const HOST = "larkfield.example";
/** A stored test. `ago` is in minutes. */
async function run(who: Who, ago: number, { findings, ...more }: Partial<Doc<"runs">> & { findings?: object[] } = {}) {
  const uuid = more.uuid ?? crypto.randomUUID(), date = Date.now() - ago * MINUTE;
  const row = { team: who.team, by: who.user, host: HOST, status: "finished" as const, visitors: 5, done: 5, charged: 0, held: 0, limit: 5 * DOLLAR, attempts: 1, place: "cloud" as const, source: "web" as const, date, updatedAt: date, ...more, uuid,
    body: JSON.stringify({ id: uuid, setup: more.subject ? { subject: { type: more.subject, title: more.title ?? "x", files: [], fields: {} } } : {}, visits: [], ...(findings ? { analysis: { findings } } : {}) }) };
  await who.t.run((c) => c.db.insert("runs", row as never));
  return uuid;
}
const rowOf = (who: Who, uuid: string) => who.t.run(async (c) => (await c.db.query("runs").withIndex("by_uuid", (q) => q.eq("uuid", uuid)).unique())!);
const mails = (who: Who) => who.t.run((c) => c.db.query("outbox").collect());
const site = async (who: Who, host = HOST) => (await who.t.query(i.projects.list, who.me)).find((s) => s.host === host)!;

describe("a project whose newest report isn't of its website", () => {
  test("carries that report, until its website has a newer one", async () => {
    const who = await setUp();
    await run(who, 30, { score: 80 });
    expect((await site(who)).report).toBeNull();
    const mail = await run(who, 20, { subject: "newsletter", title: "Spring sale", score: 71 });
    expect((await site(who)).report).toMatchObject({ uuid: mail, subject: "newsletter", title: "Spring sale", score: 71 });
    // One still running has nothing to show yet, and a retest is no news of the website.
    await run(who, 15, { subject: "deck", title: "Pitch", status: "running" });
    await run(who, 14, { score: 60, retest: "p", retestOf: "x" });
    expect((await site(who)).report?.uuid).toBe(mail);
    await run(who, 10, { score: 82 });
    expect((await site(who)).report).toBeNull();
  });
  test("newestOther reads any list, newest first", () => {
    const at = (uuid: string, o: object = {}) => ({ uuid, status: "finished", ...o });
    expect(newestOther([at("a", { status: "failed", subject: "deck" }), at("b", { subject: "deck" }), at("c")])?.uuid).toBe("b");
    expect(newestOther([at("a"), at("b", { subject: "deck" })])).toBeUndefined();
  });
  test("its first fixes come from the report itself, the worst first and three at most", async () => {
    const who = await setUp(), id = await run(who, 5, { subject: "newsletter", findings: [finding("f1", "Small", { severity: "low" }), finding("f2", "Few hit it"), finding("f3", "Worst", { severity: "critical" }), finding("f4", "Many hit it", { visitors: ["V01", "V02"] })] });
    const top = await who.t.query(i.problems.ofReport, { ...who.me, uuid: id });
    expect(top).toEqual({ total: 4, first: [{ id: "f3", title: "Worst", severity: "critical", fix: "Fix Worst" }, { id: "f4", title: "Many hit it", severity: "high", fix: "Fix Many hit it" }, { id: "f2", title: "Few hit it", severity: "high", fix: "Fix Few hit it" }] });
    await who.t.run(async (c) => { const other = await c.db.insert("teams", { name: "Other", owner: who.user, balance: 0, held: 0, defaults: { spendLimit: 1, visitorCount: 1, parallel: 1 }, createdAt: 1, updatedAt: 1 }); const r = (await c.db.query("runs").first())!; await c.db.patch(r._id, { team: other }); });
    await expect(who.t.query(i.problems.ofReport, { ...who.me, uuid: id })).rejects.toThrow();
  });
});

describe("how far a grade moved", () => {
  const at = (uuid: string, date: number, score: number, o: object = {}) => ({ uuid, host: HOST, status: "finished", date, score, ...o });
  test("is told between two full tests by the same group only", () => {
    const now = at("now", 9, 70, { audience: { set: "a" } });
    expect(moveOf(now, [now, at("old", 1, 80, { audience: { set: "a" } })])).toMatchObject({ by: -10, before: 80, after: 70, uuid: "now", since: 1 });
    for (const old of [{ retest: "p", retestOf: "x" }, { kind: "quick" }, { condition: "slow" }, { audience: { set: "b" } }, { relation: "versions" }]) expect(moveOf(now, [now, at("old", 1, 80, { audience: { set: "a" }, ...old })])).toBeNull();
    for (const o of [{ retest: "p", retestOf: "old" }, { kind: "quick" }, { condition: "slow" }, { side: 1 }]) { const r = { ...now, ...o }; expect(moveOf(r, [r, at("old", 1, 80, { audience: { set: "a" }, ...("kind" in o ? o : {}) })])).toBeNull(); }
    expect(NOISE).toBe(5);
  });
  test("the project's list and page say the same, whatever small tests came after", async () => {
    const who = await setUp(), a = { set: "a", name: "A" };
    await run(who, 60, { score: 80, audience: a });
    const now = await run(who, 50, { score: 68, audience: a });
    await run(who, 40, { score: 20, audience: a, retest: "p", retestOf: now }); await run(who, 30, { score: 30, kind: "quick", audience: a }); await run(who, 20, { score: 10, condition: "slow", audience: a });
    const s = await site(who), page = await who.t.query(i.projects.tests, { ...who.me, host: HOST });
    expect(s).toMatchObject({ grade: 68, trend: [80, 68], move: { by: -12, uuid: now, group: null } }); expect(page.move).toEqual(s.move);
  });
  test("a website with nothing but quick checks still has a grade, and no change", async () => {
    const who = await setUp();
    await run(who, 60, { score: 80, kind: "quick" }); await run(who, 50, { score: 60, kind: "quick" });
    expect(await site(who)).toMatchObject({ grade: 60, move: null });
  });
  test("of an audience test, the group that moved most is named", async () => {
    const who = await setUp(), a = { set: "a", name: "A" }, b = { set: "b", name: "B" };
    await run(who, 60, { score: 80, audience: a }); await run(who, 59, { score: 80, audience: b });
    await run(who, 10, { score: 78, audience: a, study: "s" }); await run(who, 10, { score: 60, audience: b, study: "s" });
    expect((await site(who)).move).toMatchObject({ by: -20, group: "B" });
    // One group's drop isn't hidden by another's larger rise.
    await run(who, 5, { score: 99, audience: a, study: "t" }); await run(who, 5, { score: 50, audience: b, study: "t" });
    expect((await site(who)).move).toMatchObject({ by: -10, group: "B" });
  });
  test("the weekly email leaves quick checks out too", async () => {
    const who = await setUp(), { weekOf } = await import("../convex/digest");
    await run(who, 60, { score: 80, kind: "quick" }); await run(who, 50, { score: 60, kind: "quick" });
    expect((await who.t.run(async (c) => weekOf(c, (await c.db.get(who.team))!, Date.now()))).moved).toEqual([]);
  });
});

describe("a test that isn't of a website", () => {
  const mail = { subject: "newsletter", title: "Spring sale" };
  test("is compared only with the one it was started again from", async () => {
    const who = await setUp(), first = await run(who, 60, { ...mail, score: 90 }), other = await run(who, 50, { ...mail, title: "Autumn", score: 90 });
    const again = await run(who, 40, { ...mail, score: 60, again: first }), alone = await run(who, 30, { ...mail, score: 50 });
    const previous = (uuid: string) => who.t.query(i.runs.previous, { ...who.me, uuid });
    expect(await previous(again)).toBe(first); expect(await previous(alone)).toBeNull(); expect(await previous(other)).toBeNull();
    const like = (o: object) => ({ host: HOST, status: "finished", date: 9, subject: "newsletter", ...o }), list = [like({ uuid: "b", date: 5 }), like({ uuid: "a", date: 1 })] as { uuid: string; host: string; status: string; date: number }[];
    expect(earlierOf(like({ again: "a" }), list)?.uuid).toBe("a"); expect(earlierOf(like({}), list)).toBeUndefined();
    // Other readers, another kind of test or one that never finished says nothing about before and after.
    for (const o of [{ audience: { set: "x" } }, { kind: "quick" }, { status: "failed" }, { subject: "deck" }]) expect(earlierOf(like({ again: "a", audience: { set: "y" } }), [like({ uuid: "a", date: 1, audience: { set: "y" }, ...o })])).toBeUndefined();
  });
  test("its runner is given that report, and no other", async () => {
    const who = await setUp(), first = await run(who, 60, { ...mail, score: 90 });
    await run(who, 30, { ...mail, status: "queued", done: 0, attempts: 0 }); await run(who, 20, { ...mail, status: "queued", done: 0, attempts: 0, again: first });
    const got = [await who.t.mutation(i.runs.claim, {}), await who.t.mutation(i.runs.claim, {})];
    expect(got.every(Boolean)).toBe(true); expect(got.map((g) => g?.previous?.uuid ?? null).sort()).toEqual([first, null].sort());
  });
  test("a channel hears of a drop only then, and its grades over time are that one line of tests", async () => {
    const who = await setUp(), told = () => who.t.run(async (c) => (await c.db.system.query("_scheduled_functions").collect()).length);
    await who.t.run((c) => c.db.insert("channels", { team: who.team, kind: "slack", label: "W", sealed: "x", tail: "x", events: ["grade.dropped"], drop: 5, by: who.user, createdAt: 1 }));
    const first = await run(who, 60, { ...mail, score: 90 }), alone = await run(who, 50, { ...mail, score: 40 }), again = await run(who, 40, { ...mail, score: 60, again: first });
    const drop = (uuid: string) => who.t.run(async (c) => gradeDropped(c, (await c.db.query("runs").withIndex("by_uuid", (q) => q.eq("uuid", uuid)).unique())!));
    await drop(alone); expect(await told()).toBe(0);
    await drop(again); expect(await told()).toBe(1);
    const line = (of?: string) => who.t.run(async (c) => (await historyOf(c, who.team, HOST, undefined, "newsletter", undefined, of)).points.map((h) => h.uuid));
    expect(await line(again)).toEqual([first, again]); expect(await line(alone)).toEqual([alone]);
  });
  const uuid = (n: number) => `00000000-0000-4000-8000-0000000000${String(n).padStart(2, "0")}`;
  const body = (id: string, type = "newsletter") => JSON.stringify({ id, setup: { personas: [{}], subject: { type, title: "Spring sale", files: [], fields: {} } } });
  const create = (who: Who, id: string, more: object = {}) => who.t.mutation(i.runs.create, { ...who.me, uuid: id, body: body(id), host: HOST, visitors: 1, limit: DOLLAR, date: Date.now(), source: "web", place: "cloud", ...more } as never);
  test("the start keeps what it was started from, when that is the team's and of the same type", async () => {
    const who = await setUp(), first = await run(who, 60, mail);
    await create(who, uuid(1), { again: first }); expect((await rowOf(who, uuid(1))).again).toBe(first);
    // One that never got a report leads on to what it came from itself.
    await who.t.run(async (c) => { const r = (await c.db.query("runs").withIndex("by_uuid", (q) => q.eq("uuid", uuid(1))).unique())!; await c.db.patch(r._id, { status: "failed" }); });
    await create(who, uuid(2), { again: uuid(1) }); expect((await rowOf(who, uuid(2))).again).toBe(first);
    const deck = await run(who, 50, { subject: "deck" }), gone = await run(who, 50, { ...mail, deletedAt: Date.now() });
    for (const [n, from] of [deck, gone, "nope"].entries()) { await create(who, uuid(3 + n), { again: from }); expect((await rowOf(who, uuid(3 + n))).again).toBeUndefined(); }
  });
  test("each group of an audience test follows its own", async () => {
    const who = await setUp(), a = { set: "a", name: "A" }, b = { set: "b", name: "B" };
    const old = [await run(who, 60, { ...mail, audience: a, study: "s" }), await run(who, 60, { ...mail, audience: b, study: "s" })];
    await who.t.mutation(i.studies.create, { ...who.me, uuid: uuid(20), host: HOST, date: Date.now(), source: "web", again: old[0], tests: [a, b].map((audience, n) => ({ uuid: uuid(21 + n), body: body(uuid(21 + n)), visitors: 1, limit: DOLLAR, audience })) });
    expect([(await rowOf(who, uuid(21))).again, (await rowOf(who, uuid(22))).again]).toEqual(old);
  });
});

describe("a test that breaks on climbOS's side", () => {
  const paid = (who: Who, uuid: string, charge = 2 * DOLLAR) => who.t.run(async (c) => {
    const r = (await c.db.query("runs").withIndex("by_uuid", (q) => q.eq("uuid", uuid)).unique())!;
    await c.db.insert("usage", { team: who.team, run: r._id, ref: `u${uuid}`, model: "claude-haiku-5-5", input: 1, output: 1, cacheRead: 0, cacheWrite: 0, cost: charge, charge, customKey: false, at: Date.now() } as never);
    await c.db.patch(r._id, { charged: charge }); await c.db.patch(who.team, { balance: (await c.db.get(who.team))!.balance - charge });
  });
  const balance = (who: Who) => who.t.run(async (c) => (await c.db.get(who.team))!.balance);
  const lost = (o: object = {}) => ({ status: "running" as const, attempts: 4, lease: "gone", leaseUntil: Date.now() - 1000, ...o });
  test("gives its credit back once, says so in the test, and emails the person who started it", async () => {
    const who = await setUp(), id = await run(who, 5, lost({ done: 0 }));
    await paid(who, id); await who.t.mutation(i.runs.claim, {}); await settle(who.t);
    expect(await balance(who)).toBe(50 * DOLLAR); expect(await rowOf(who, id)).toMatchObject({ status: "failed", headline: expect.stringContaining("The credits it had used are back.") });
    const [mail, ...rest] = await mails(who); expect(rest).toEqual([]);
    expect(mail).toMatchObject({ to: "ann@example.com", subject: `Your test of ${HOST} stopped` });
    for (const words of [mail!.text, mail!.html!]) { expect(words).toContain("The credits it had used are back."); expect(words).toContain(`https://climbos.test/app/tests/${id}`); expect(words).toContain("https://climbos.test/app/settings/account"); }
    await who.t.mutation(i.runs.claim, {}); expect(await balance(who)).toBe(50 * DOLLAR); expect(await mails(who)).toHaveLength(1);
  });
  test("with people who finished, the report can still be asked for", async () => {
    const who = await setUp(), id = await run(who, 5, lost({ done: 3 }));
    await paid(who, id); await who.t.mutation(i.runs.claim, {}); await settle(who.t);
    expect(await balance(who)).toBe(50 * DOLLAR); expect((await rowOf(who, id)).headline).toContain("You can still finish the report"); expect((await mails(who))[0]!.text).toContain("You can still finish the report");
  });
  test("one that cost nothing says that, and a scheduled one is told too", async () => {
    const who = await setUp(), schedule = await who.t.run((c) => c.db.insert("schedules", { team: who.team, by: who.user, host: HOST, url: `https://${HOST}`, kind: "full", setup: "{}", visitors: 2, limit: DOLLAR, every: "week", on: true, nextAt: Date.now() + DAY, drop: 5, hook: "h", createdAt: 1 } as never)) as Id<"schedules">;
    await run(who, 5, lost({ done: 0, schedule })); await who.t.mutation(i.runs.claim, {}); await settle(who.t);
    const [mail] = await mails(who); expect(mail!.text).toContain("It cost nothing."); expect(mail!.text).not.toContain("back in your credit");
  });
  const end = async (who: Who, failure: string | null, o: Partial<Doc<"runs">> = {}) => {
    const id = await run(who, 5, { status: "running", lease: "L", leaseUntil: Date.now() + MINUTE, done: 0, ...o }); await paid(who, id);
    await who.t.mutation(i.runs.save, { uuid: id, by: { lease: "L" }, visits: [], status: "failed", body: JSON.stringify({ id, setup: {}, status: "failed", ...(failure ? { failure } : {}) }), ...(failure ? { headline: failure } : {}) } as never); await settle(who.t);
    return id;
  };
  test("a runner that says climbOS's own part failed gives it back as well", async () => {
    const who = await setUp(), id = await end(who, `No visitor finished, so there is nothing to report. The first problem was: ${cutOff().message}`);
    expect(await balance(who)).toBe(50 * DOLLAR); expect(await mails(who)).toHaveLength(1);
    expect(JSON.parse((await who.t.query(i.runs.get, { ...who.me, uuid: id })).body).failure).toContain("The credits it had used are back.");
  });
  test("a website that didn't open, a person's Stop, and a Mac give nothing back", async () => {
    for (const [failure, o] of [["The website didn’t open. It answered 503.", {}], [null, { command: "cancel" }], [cutOff().message, { command: "cancel" }], [cutOff().message, { place: "mac" }]] as [string | null, Partial<Doc<"runs">>][]) {
      const who = await setUp(); await end(who, failure, o);
      expect(await balance(who)).toBe(48 * DOLLAR); expect(await mails(who)).toEqual([]);
    }
  });
  test("a runner that marks its own fault gives it back whatever the words say, and one that doesn't is still known by them", async () => {
    const said = "No visitor finished, so there is nothing to report. The first problem was: climbOS’s browser stopped.";
    const save = async (who: Who, more: object) => {
      const id = await run(who, 5, { status: "running", lease: "L", leaseUntil: Date.now() + MINUTE, done: 0 }); await paid(who, id);
      await who.t.mutation(i.runs.save, { uuid: id, by: { lease: "L" }, visits: [], status: "failed", body: JSON.stringify({ id, setup: {}, status: "failed", failure: said }), headline: said, ...more } as never); await settle(who.t);
    };
    const marked = await setUp(); await save(marked, { ours: true });
    expect([await balance(marked), (await mails(marked)).length]).toEqual([50 * DOLLAR, 1]);
    const silent = await setUp(); await save(silent, {});
    expect([await balance(silent), (await mails(silent)).length]).toEqual([48 * DOLLAR, 0]);
    const words = await setUp(); await save(words, { headline: cutOff().message });
    expect(await balance(words)).toBe(50 * DOLLAR);
    // It only counts with an end: nothing goes back while a test still plays.
    const plays = await setUp(); await save(plays, { ours: true, status: "running" });
    expect(await balance(plays)).toBe(48 * DOLLAR);
  });
  const LEASED = { status: "running" as const, lease: "L", leaseUntil: Date.now() + MINUTE, attempts: 1 };
  test("a test whose process died ends at once, with its credit back once and one email", async () => {
    const who = await setUp(), id = await run(who, 5, { ...LEASED, done: 0 }), broke = () => who.t.mutation(i.runs.broke, { uuid: id, lease: "L" });
    await paid(who, id); await broke(); await settle(who.t);
    expect(await balance(who)).toBe(50 * DOLLAR);
    expect(await rowOf(who, id)).toMatchObject({ status: "failed", headline: "This test stopped: the part of climbOS’s server that played it broke off. The credits it had used are back." });
    expect(JSON.parse((await who.t.query(i.runs.get, { ...who.me, uuid: id })).body)).toMatchObject({ status: "failed", failure: expect.stringContaining("broke off") });
    expect((await mails(who)).map((m) => m.subject)).toEqual([`Your test of ${HOST} stopped`]);
    // Told twice, or by a runner that lost the test meanwhile, nothing more happens.
    await expect(broke()).rejects.toThrow(); expect(await balance(who)).toBe(50 * DOLLAR);
    await who.t.mutation(i.runs.claim, {}); expect((await rowOf(who, id)).status).toBe("failed");
  });
  test("with people who finished, its report can still be asked for", async () => {
    const who = await setUp(), id = await run(who, 5, { ...LEASED, done: 2 });
    await paid(who, id); await who.t.mutation(i.runs.broke, { uuid: id, lease: "L" }); await settle(who.t);
    expect(await rowOf(who, id)).toMatchObject({ status: "interrupted", headline: expect.stringContaining("You can still finish the report") }); expect(await balance(who)).toBe(50 * DOLLAR);
  });
  test("one that waited for its owner goes on waiting, and one its owner had stopped is stopped by the next runner and gives nothing back", async () => {
    for (const [o, after] of [[{ status: "paused", pause: "owner" }, "paused"], [{ command: "cancel" }, "queued"], [{ deletedAt: Date.now() }, "queued"]] as [Partial<Doc<"runs">>, string][]) {
      const who = await setUp(), id = await run(who, 5, { ...LEASED, done: 0, ...o }); await paid(who, id);
      await who.t.mutation(i.runs.broke, { uuid: id, lease: "L" }); await settle(who.t);
      const left = await rowOf(who, id);
      expect([left.status, left.lease, left.command, await balance(who), await mails(who)]).toEqual([after, undefined, o.command, 48 * DOLLAR, []]);
    }
  });
  test("knows climbOS's own faults by the engine's and the runner's words", () => {
    for (const said of [cutOff().message, unreadable().message, SEARCH_OFF, "No visitor finished, so there is nothing to report. The first problem was: climbOS’s server was too busy to take a picture of the page.", "climbOS isn’t connected to Claude yet. An admin can add the key under Admin."]) expect(climbosFault(said)).toBe(true);
    for (const said of [undefined, "The website didn’t open.", "Anthropic doesn’t accept your team’s key."]) expect(climbosFault(said)).toBe(false);
  });
});

describe("deleting a test", () => {
  const problems = (who: Who) => who.t.run((c) => c.db.query("problems").collect());
  const noted = async (who: Who, ago: number, findings: object[], o: object = {}) => { const id = await run(who, ago, { findings, ...o }); await who.t.run(async (c) => note(c, (await c.db.query("runs").withIndex("by_uuid", (q) => q.eq("uuid", id)).unique())!)); return id; };
  test("points each problem to an older test that saw it, and removes the rest", async () => {
    const who = await setUp(), a = await noted(who, 60, [finding("f1", "Price hidden")]);
    await noted(who, 50, [finding("f9", "Something else")]);
    const b = await noted(who, 40, [finding("f3", "Price still hidden", { problem: `${a}/f1`, severity: "critical" }), finding("f4", "Only here")]);
    expect((await problems(who)).find((p) => p.key === `${a}/f1`)).toMatchObject({ run: b, times: 2 });
    await who.t.mutation(i.runs.remove, { ...who.me, uuid: b }); await settle(who.t);
    const left = await problems(who), was = (await rowOf(who, a)).date;
    expect(left.map((p) => p.title).sort()).toEqual(["Price hidden", "Something else"]);
    expect(left.find((p) => p.key === `${a}/f1`)).toMatchObject({ run: a, finding: "f1", severity: "high", times: 1, fix: "Fix Price hidden", first: was, last: was });
    await who.t.mutation(i.runs.remove, { ...who.me, uuid: a }); await settle(who.t);
    expect((await problems(who)).map((p) => p.title)).toEqual(["Something else"]);
  });
  test("an email or a quick check that names the same thing doesn't keep it", async () => {
    const who = await setUp(), b = await noted(who, 40, [finding("f1", "Price hidden", { problem: "k" })]);
    await run(who, 60, { subject: "page", findings: [finding("f1", "x", { problem: "k" })] }); await run(who, 61, { kind: "quick", findings: [finding("f1", "x", { problem: "k" })] });
    await who.t.mutation(i.runs.remove, { ...who.me, uuid: b }); await settle(who.t);
    expect(await problems(who)).toEqual([]);
  });
  test("goes on in steps when the older reports are large", async () => {
    const who = await setUp(), big = "x".repeat(700_000), old = await noted(who, 900, [finding("f1", "Price hidden", { problem: "k" })]);
    for (let n = 0; n < 14; n++) await run(who, 100 + n, { findings: [finding("f1", "Other", { detail: big })] });
    const b = await noted(who, 40, [finding("f1", "Price hidden", { problem: "k" })]);
    await who.t.mutation(i.runs.remove, { ...who.me, uuid: b }); await settle(who.t); await settle(who.t);
    expect((await problems(who))[0]).toMatchObject({ run: old });
  });
  test("erasing after 30 days takes problems a test deleted before still had", async () => {
    const who = await setUp(), b = await noted(who, 40, [finding("f1", "Price hidden")]), row = await rowOf(who, b);
    await who.t.run(async (c) => { await c.db.patch(row._id, { deletedAt: 1 }); await eraseRun(c, (await c.db.get(row._id))!); }); await settle(who.t);
    expect(await problems(who)).toEqual([]);
  });
});

describe("the deploy hook", () => {
  const plan = (who: Who) => who.t.run((c) => c.db.insert("schedules", { team: who.team, by: who.user, host: HOST, url: `https://${HOST}`, kind: "full", setup: JSON.stringify({ personas: [{}, {}] }), visitors: 2, limit: DOLLAR, every: "update", on: true, nextAt: Date.now() + DAY, drop: 5, hook: "hook", createdAt: 1 } as never)) as Promise<Id<"schedules">>;
  const call = (who: Who) => who.t.mutation(i.schedules.updated, { hook: "hook" }), at = (who: Who, id: Id<"schedules">) => who.t.run(async (c) => (await c.db.get(id))!);
  test("waits 20 hours after a test that started, not after a start that failed", async () => {
    const who = await setUp(), id = await plan(who);
    await who.t.run((c) => c.db.patch(who.team, { balance: 0 }));
    expect(await call(who)).toBe("soon"); expect(await call(who)).toBe("soon");
    await who.t.mutation(i.schedules.start, { id });
    expect(await at(who, id)).toMatchObject({ problem: expect.stringContaining("no credit"), waiting: true }); expect((await at(who, id)).lastAt).toBeUndefined();
    await who.t.run((c) => c.db.patch(who.team, { balance: 50 * DOLLAR }));
    expect(await call(who)).toBe("soon"); await who.t.mutation(i.schedules.start, { id });
    expect((await at(who, id)).lastAt).toBeGreaterThan(0); expect((await at(who, id)).waiting).toBeUndefined();
    expect(await call(who)).toBe("later");
  });
  test("two calls in the same two minutes start one test", async () => {
    const who = await setUp();
    await plan(who); await call(who); await call(who);
    expect(await who.t.run(async (c) => (await c.db.system.query("_scheduled_functions").collect()).length)).toBe(1);
  });
});

test("the weekly email reaches every team, a page at a time", async () => {
  const who = await setUp(), { TEAMS } = await import("../convex/digest");
  await who.t.run(async (c) => { const { _id, _creationTime, ...team } = (await c.db.get(who.team))!; for (let n = 0; n < TEAMS + 5; n++) await c.db.insert("teams", { ...team, name: `T${n}` }); });
  await who.t.mutation(i.digest.weekly, {}); await settle(who.t); await settle(who.t);
  const jobs = await who.t.run(async (c) => (await c.db.system.query("_scheduled_functions").collect()).filter((j) => /digest\W+team$/.test(j.name)));
  expect(new Set(jobs.map((j) => (j.args[0] as { team: string }).team)).size).toBe(TEAMS + 6);
});

describe("grades on the old and the new scale are never held against each other", () => {
  const like = (o: object) => ({ uuid: "a", host: HOST, status: "finished", date: 1, score: 60, ...o });
  test("no move, and a line that starts afresh", () => {
    const old = like({ uuid: "old", score: 60 }), now = like({ uuid: "new", date: 2, score: 78, scale: 2 }), next = like({ uuid: "next", date: 3, score: 70, scale: 2 });
    expect(moveOf(now, [now, old])).toBeNull();
    expect(moveOf(next, [next, now, old])).toMatchObject({ by: -8 });
    expect(siteGrades([next, now, old]).map((r) => r.uuid)).toEqual(["next", "new"]);
    expect(siteGrades([old]).map((r) => r.uuid)).toEqual(["old"]);
  });
  test("the lists, the grade over time and the other websites", async () => {
    const who = await setUp();
    await run(who, 30, { score: 60 });
    await run(who, 40, { score: 90, host: "other.example" });
    await run(who, 20, { score: 78, scale: 2 });
    expect(await site(who)).toMatchObject({ grade: 78, move: null, trend: [78] });
    const got = (scale?: number) => who.t.query(i.insights.site, { ...who.me, host: HOST, scale });
    expect((await got(2)).history.map((h) => h.score)).toEqual([78]);
    expect((await got(2)).rescaled).toBe(true);
    expect((await got(2)).others).toEqual([]);
    expect((await got(1)).history.map((h) => h.score)).toEqual([60]);
    expect((await got(1)).others).toEqual([{ host: "other.example", grade: 90 }]);
  });
  test("a schedule and a channel tell nobody of a drop between two scales", async () => {
    const who = await setUp(), schedule = await who.t.run((c) => c.db.insert("schedules", { team: who.team, by: who.user, host: HOST, url: `https://${HOST}`, kind: "full", every: "week", on: true, nextAt: Date.now() + DAY, drop: 5, setup: "{}", visitors: 3, limit: DOLLAR, hook: "h", createdAt: Date.now() } as never)) as Id<"schedules">;
    await run(who, 30, { score: 95, schedule });
    const now = await run(who, 1, { score: 70, schedule, scale: 2 });
    await who.t.run(async (c) => { const row = (await c.db.query("runs").withIndex("by_uuid", (q) => q.eq("uuid", now)).unique())!; await tellAfter(c as never, row); });
    expect(await mails(who)).toEqual([]);
    const again = await run(who, 0, { score: 60, schedule, scale: 2 });
    await who.t.run(async (c) => { const row = (await c.db.query("runs").withIndex("by_uuid", (q) => q.eq("uuid", again)).unique())!; await tellAfter(c as never, row); });
    expect(await mails(who)).toHaveLength(1);
  });
});
