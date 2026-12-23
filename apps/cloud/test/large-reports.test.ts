// A team with a lot of large reports. Convex stops a function that reads 16.8 MB; convex-test doesn't, so these tests measure it.
// "Old" tests hold their report themselves, as every test saved before 2026-12-22 does. New ones have it on a row of its own.
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { Doc, Id } from "../convex/_generated/dataModel";
import { internal as i } from "../convex/_generated/api";
import schema from "../convex/schema";
import { b64url, sha256 } from "../convex/lib";
import { DOLLAR } from "../convex/money";

const modules = import.meta.glob("../convex/**/*.ts"), NOW = Date.UTC(2027, 0, 11, 9), LIMIT = 16_777_216, HOST = "larkfield.example", DAY = 86_400_000;
beforeEach(() => { vi.useFakeTimers({ now: NOW }); Object.assign(process.env, { MAIL: "off", SEAL_KEY: b64url(new Uint8Array(32).fill(7)), SITE_URL: "https://climbos.test" }); });
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });
type T = ReturnType<typeof convexTest>;
type Who = { token: string; team: Id<"teams"> };

const read = { bytes: 0 };
function start() {
  const t = convexTest(schema, modules), syscalls = (globalThis as unknown as { Convex: { asyncSyscall: (op: string, args: string) => Promise<string> } }).Convex, real = syscalls.asyncSyscall;
  syscalls.asyncSyscall = async (op, args) => {
    const answer = await real(op, args);
    if (op === "1.0/get" || op === "1.0/queryStreamNext" || op === "1.0/queryPage") read.bytes += answer.length;
    return answer;
  };
  return t;
}
/** Runs one function and fails where Convex would. */
async function within<R>(run: () => Promise<R>): Promise<R> {
  read.bytes = 0;
  const answer = await run();
  expect(read.bytes, "bytes read").toBeLessThan(LIMIT);
  return answer;
}
async function join(t: T): Promise<Who & { user: Id<"users"> }> {
  const hash = await sha256("ann"), { createTeam } = await import("../convex/teams");
  process.env.STAFF_EMAILS = "owner@x.test,ann@x.test";
  return await t.run(async (c) => {
    const user = await c.db.insert("users", { email: "ann@x.test", name: "Ann", staff: true, recovery: [], createdAt: 1 });
    await c.db.insert("sessions", { hash, user, stage: "full", client: "web", device: "T", createdAt: 1, seenAt: 1, expiresAt: NOW * 2 });
    return { token: "ann", user, team: await createTeam(c as never, user, "A") };
  });
}
const report = (kb: number) => JSON.stringify({ id: "r", analysis: { summary: "The price is hidden", findings: [] }, audit: { checks: [{ id: "c1", area: "seo", title: "Title", result: "fail", detail: "No title", weight: 1 }] }, pad: "x".repeat(kb * 1000) });
type More = Partial<Doc<"runs">> | ((n: number) => Partial<Doc<"runs">>);
/** `count` finished tests, a minute apart, the newest last. Old ones hold their report. */
const seed = (t: T, who: { team: Id<"teams">; user: Id<"users"> }, count: number, kb: number, o: { old: boolean; more?: More }) => t.run(async (c) => {
  const body = report(kb);
  for (let n = 0; n < count; n++) {
    const id = await c.db.insert("runs", { team: who.team, by: who.user, uuid: `run-${n}`, host: HOST, status: "finished", score: 70, headline: "H", visitors: 5, done: 5, charged: 100, held: 0, limit: DOLLAR, attempts: 1, place: "cloud", source: "web", date: NOW - DAY + n * 60_000, updatedAt: 1, ...(o.old ? { body } : {}), ...(typeof o.more === "function" ? o.more(n) : o.more) });
    if (!o.old) await c.db.insert("bodies", { run: id, body });
  }
});
const COUNT = 80, KB = 300; // 24 MB
const all = { from: NOW - 30 * DAY, to: NOW + DAY };

describe("lists of a team with 24 MB of reports", () => {
  const lists: [string, (t: T, a: Who) => Promise<{ count: number; more: boolean }>, More?][] = [
    ["projects.list", async (t, a) => { const r = await t.query(i.projects.list, a); return { count: r.reduce((n, p) => n + p.tests, 0), more: r[0]!.more }; }],
    ["projects.tests", async (t, a) => { const r = await t.query(i.projects.tests, { ...a, host: HOST }); return { count: r.tests.length, more: r.more }; }],
    ["runs.list", async (t, a) => { const r = await t.query(i.runs.list, { ...a, limit: 200 }); return { count: r.length, more: r.every((x) => x.more) }; }],
    ["spending.list", async (t, a) => { const r = await t.query(i.spending.list, { ...a, ...all }); return { count: r.lines.length, more: r.more }; }],
    ["spending.list, deleted tests", async (t, a) => { const r = await t.query(i.spending.list, { ...a, ...all }); return { count: r.lines.length, more: r.more }; }, { deletedAt: NOW - 1000 }],
    ["portals.view", async (t, a) => {
      const portal = await t.run(async (c) => { const f = (await c.db.query("folders").first())!; await c.db.insert("portals", { team: a.team, folder: f._id, token: "p", by: f.by, createdAt: 1 }); for (const r of await c.db.query("runs").collect()) { await c.db.patch(r._id, { folder: f._id }); await c.db.insert("shares", { team: a.team, run: r._id, token: r.uuid, createdAt: 1 }); } return "p"; });
      const r = await within(() => t.query(i.portals.view, { portal, host: null }));
      return { count: r!.reports.length, more: r!.more };
    }],
  ];
  for (const [name, ask, more] of lists) for (const old of [true, false]) test(`${name}: ${old ? "old tests, cut and said so" : "new tests, whole"}`, async () => {
    const t = start(), a = await join(t), who = { token: a.token, team: a.team };
    await t.run(async (c) => { await c.db.insert("folders", { team: a.team, name: "F", send: false, by: a.user, createdAt: 1 }); });
    await seed(t, a, COUNT, KB, { old, more });
    const got = name === "portals.view" ? await ask(t, who) : await within(() => ask(t, who));
    if (old) { expect(got.more).toBe(true); expect(got.count).toBeGreaterThan(8); expect(got.count).toBeLessThan(COUNT); }
    else if (name === "portals.view") expect(got.count).toBeGreaterThan(20); // it lists the newest ones
    else expect(got).toEqual({ count: COUNT, more: false });
  });
  test("runs.list reads on with `before`, so old tests can all be reached", async () => {
    const t = start(), a = await join(t), found: string[] = [];
    await seed(t, a, COUNT, KB, { old: true });
    for (let before: number | undefined, n = 0; n < 9; n++) {
      const page = await within(() => t.query(i.runs.list, { token: a.token, team: a.team, limit: 200, before }));
      found.push(...page.map((r) => r.uuid));
      if (!page[0]?.more) break;
      before = page.at(-1)!.date;
    }
    expect(found).toHaveLength(COUNT);
  });
  test("comparisons, history, others, payments, checks and Admin stay within it", async () => {
    const t = start(), a = await join(t), who = { token: a.token, team: a.team };
    await seed(t, a, COUNT, KB, { old: true, more: (n) => ({ pair: `p${n >> 1}`, side: n % 2, relation: "competitor", host: n % 2 ? "rival.example" : HOST }) });
    expect(await within(() => t.query(i.projects.tests, { ...who, host: HOST }))).toMatchObject({ more: true });
    expect(await within(() => t.query(i.insights.site, { ...who, host: HOST }))).toMatchObject({ more: true, othersMore: true });
    expect(await within(() => t.query(i.credits.history, who))).toMatchObject({ more: true });
    expect((await within(() => t.query(i.checks.history, { ...who, host: HOST }))).tests).toHaveLength(12);
    await t.run(async (c) => { for (const r of await c.db.query("runs").collect()) await c.db.patch(r._id, { status: r.side ? "queued" : "running" }); });
    expect(await within(() => t.query(i.admin.overview, { token: a.token }))).toMatchObject({ more: true });
    await t.run(async (c) => { for (const r of await c.db.query("runs").collect()) await c.db.patch(r._id, { place: "mac" }); });
    await within(() => t.mutation(i.crons.sweep, {}));
  });
  test("schedules: each says whether its older grades were left out", async () => {
    const t = start(), a = await join(t);
    const ids = await t.run(async (c) => { const out: Id<"schedules">[] = []; for (let n = 0; n < 10; n++) out.push(await c.db.insert("schedules", { team: a.team, by: a.user, host: HOST, url: "https://x.example", kind: "full", setup: "{}", visitors: 5, limit: 1, every: "week", on: true, nextAt: 1, drop: 5, hook: `h${n}`, createdAt: 1 })); return out; });
    await seed(t, a, COUNT, KB, { old: true, more: (n) => ({ schedule: ids[n % 10] }) });
    const got = await within(() => t.query(i.schedules.list, { token: a.token, team: a.team }));
    expect(got.map((s) => s.more)).toEqual([...Array(3).fill(false), ...Array(7).fill(true)]);
    expect(got[0]!.grades).toHaveLength(8);
  });
  test("audience tests: one that can't be read whole is left out, and the rest say so", async () => {
    const t = start(), a = await join(t);
    await seed(t, a, COUNT, KB, { old: true, more: (n) => ({ study: `s${n >> 2}` }) });
    await t.run(async (c) => { for (let n = 0; n < 20; n++) await c.db.insert("studies", { team: a.team, uuid: `s${n}`, host: HOST, audiences: [0, 1, 2, 3].map((k) => ({ set: `a${k}`, name: "A", run: `run-${n * 4 + k}` })), weight: "equal", createdAt: n }); });
    const got = await within(() => t.query(i.studies.ofHost, { token: a.token, team: a.team, host: HOST }));
    expect(got.length).toBeGreaterThan(5);
    for (const s of got) { expect(s).toMatchObject({ more: true, score: 70 }); expect(s.audiences.every((x) => x.test)).toBe(true); }
    expect((await within(() => t.query(i.projects.list, { token: a.token, team: a.team })))[0]).toMatchObject({ combined: true, grade: 70, more: true });
  });
  test("projects: no grade when the newest audience test can't be read whole, rather than one audience's", async () => {
    const t = start(), a = await join(t), who = { token: a.token, team: a.team };
    await seed(t, a, COUNT, KB, { old: true });
    // Its other audience is the oldest test, past what one list reads.
    await t.run(async (c) => {
      const at = async (n: number) => (await c.db.query("runs").withIndex("by_uuid", (q) => q.eq("uuid", `run-${n}`)).unique())!._id;
      await c.db.patch(await at(COUNT - 1), { study: "s", score: 95 }); await c.db.patch(await at(0), { study: "s", score: 35 });
      await c.db.insert("studies", { team: a.team, uuid: "s", host: HOST, audiences: [COUNT - 1, 0].map((n) => ({ set: `a${n}`, name: "A", run: `run-${n}` })), weight: "equal", createdAt: 1 });
    });
    expect((await within(() => t.query(i.projects.list, who)))[0]).toMatchObject({ grade: null, gradeAt: null, combined: false, more: true });
    // Once the reports are apart, it is read whole and has its combined grade.
    await t.mutation(i.runs.apart, { cursor: null }); await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect((await within(() => t.query(i.projects.list, who)))[0]).toMatchObject({ grade: 65, combined: true, more: false });
  });
  test("search looks at the newest and says when it left some out; a kept search costs one reading of a new test", async () => {
    const t = start(), a = await join(t), who = { token: a.token, team: a.team }, plan = { types: [], hosts: [], terms: ["price"], severities: [], leave: [] };
    await seed(t, a, COUNT, KB, { old: false });
    await t.run(async (c) => {
      for (const r of await c.db.query("runs").collect()) for (let n = 0; n < 5; n++) await c.db.insert("visits", { run: r._id, visit: `V0${n}`, updatedAt: 1, body: JSON.stringify({ id: `V0${n}`, persona: { name: "P" }, steps: [{ act: { comment: "What is the price?" } }], pad: "x".repeat(100_000) }) });
      for (let n = 0; n < 40; n++) await c.db.insert("savedSearches", { team: a.team, user: a.user, query: `q${n}`, plan: JSON.stringify(plan), known: [], email: false, createdAt: 1 });
    });
    const got = await within(() => t.query(i.search.candidates, { ...who, ...plan }));
    expect(got.scanned).toMatchObject({ more: true });
    expect(got.scanned.reports).toBeGreaterThan(20);
    expect(got.items.some((x) => x.type === "visitors")).toBe(true);
    const run = await t.run(async (c) => (await c.db.query("runs").first())!._id);
    await within(() => t.mutation(i.savedSearches.check, { run }));
    expect(await t.run(async (c) => (await c.db.query("notifications").collect()).length)).toBe(40);
  });
  test("the Monday email says when older tests weren't looked at, and only then", async () => {
    const { digestOf, weekOf } = await import("../convex/digest");
    for (const old of [true, false]) {
      const t = start(), a = await join(t);
      await seed(t, a, COUNT, KB, { old, more: (n) => ({ score: n % 2 ? 70 : 90 }) });
      const week = await within(() => t.run(async (c) => weekOf(c as never, (await c.db.get(a.team))!, NOW)));
      const mail = digestOf(week)!;
      for (const words of [mail.text, mail.html]) expect(words.includes("Some older tests weren’t looked at")).toBe(old);
    }
  });
});

describe("changes to a team with 24 MB of reports", () => {
  test("a finished report is saved, and the drop is told, whatever came before it", async () => {
    const t = start(), a = await join(t);
    const schedule = await t.run(async (c) => { await c.db.insert("channels", { team: a.team, kind: "slack", label: "l", sealed: "s", tail: "t", events: ["grade.dropped"], drop: 5, by: a.user, createdAt: 1 }); return await c.db.insert("schedules", { team: a.team, by: a.user, host: HOST, url: "https://x.example", kind: "full", setup: "{}", visitors: 5, limit: 1, every: "week", on: true, nextAt: 1, drop: 5, hook: "h", createdAt: 1 }); });
    // None of the newest can be compared with, so the old code read them all.
    await seed(t, a, COUNT, KB, { old: true, more: (n) => ({ schedule, status: n < COUNT - 5 ? "finished" : "failed" }) });
    await t.run(async (c) => { await c.db.insert("runs", { team: a.team, by: a.user, uuid: "now", host: HOST, schedule, body: "{}", status: "running", lease: "l", leaseUntil: NOW * 2, visitors: 5, done: 5, charged: 0, held: 0, limit: 1, attempts: 1, place: "cloud", source: "schedule", date: NOW, updatedAt: 1 }); });
    const body = report(600);
    await within(() => t.mutation(i.runs.save, { uuid: "now", by: { lease: "l" }, visits: [], body, status: "finished", score: 40 }));
    const run = await t.run(async (c) => (await c.db.query("runs").withIndex("by_uuid", (q) => q.eq("uuid", "now")).unique())!);
    expect(run).toMatchObject({ status: "finished", score: 40 });
    expect(run).not.toHaveProperty("body");
    expect((await t.query(i.runs.get, { token: a.token, team: a.team, uuid: "now" })).body).toBe(body);
    expect(await t.run(async (c) => (await c.db.query("outbox").collect()).map((m) => m.subject))).toEqual([expect.stringContaining("dropped from")]);
  });
  describe("a drop whose comparison lies behind large tests that can't be compared", () => {
    /** `gap` failed tests of 300 KB stand between the finished one and the last graded one. */
    const drop = async (gap: number, o: { schedule: boolean; before?: number }) => {
      const t = start(), a = await join(t), warned = vi.spyOn(console, "warn").mockImplementation(() => {});
      const schedule = await t.run(async (c) => {
        if (!o.schedule) await c.db.insert("channels", { team: a.team, kind: "slack", label: "l", sealed: "s", tail: "t", events: ["grade.dropped"], drop: 5, by: a.user, createdAt: 1 });
        return o.schedule ? await c.db.insert("schedules", { team: a.team, by: a.user, host: HOST, url: "https://x.example", kind: "full", setup: "{}", visitors: 5, limit: 1, every: "week", on: true, nextAt: 1, drop: 5, hook: "h", createdAt: 1 }) : undefined;
      }) ?? undefined;
      await seed(t, a, COUNT, KB, { old: true, more: (n) => ({ schedule, score: o.before ?? 70, status: n < COUNT - gap ? "finished" : "failed" }) });
      await t.run(async (c) => { await c.db.insert("runs", { team: a.team, by: a.user, uuid: "now", host: HOST, schedule, body: "{}", status: "running", lease: "l", leaseUntil: NOW * 2, visitors: 5, done: 5, charged: 0, held: 0, limit: 1, attempts: 1, place: "cloud", source: "schedule", date: NOW, updatedAt: 1 }); });
      await within(() => t.mutation(i.runs.save, { uuid: "now", by: { lease: "l" }, visits: [], body: report(1), status: "finished", score: 40 }));
      const planned = (what: string) => t.run(async (c) => (await c.db.system.query("_scheduled_functions").collect()).filter((f) => f.name.includes(what)));
      const waiting = async () => (await planned("lookBack")).filter((f) => f.state.kind === "pending").map((f) => f.args[0]);
      const told = async () => (o.schedule ? await t.run(async (c) => (await c.db.query("outbox").collect()).map((m) => m.subject)) : (await planned("post")).map((f) => (f.args[0] as { title: string }).title));
      return { t, warned, waiting, told, look: o.schedule ? i.schedules.lookBack : i.channels.lookBack };
    };
    for (const schedule of [true, false]) test(`${schedule ? "the schedule's email" : "the channel's message"} is logged, and looked for again in small parts`, async () => {
      const { t, warned, waiting, told, look } = await drop(15, { schedule });
      expect(await told()).toEqual([]);
      expect(warned).toHaveBeenCalledWith(expect.stringContaining("now"));
      let parts = 0;
      for (let next: unknown = (await waiting())[0]; next; parts++) {
        read.bytes = 0;
        const left: object | null = await t.mutation(look, next as never);
        expect(read.bytes).toBeLessThan(6_000_000);
        next = left && { ...(next as object), ...left };
      }
      expect(parts).toBeGreaterThan(1);
      expect(await told()).toEqual([schedule ? `${HOST} dropped from C (70) to F (40)` : `${HOST} dropped 30 points, from 70 to 40`]);
    });
    test("the parts follow by themselves, tell it once, and stop at the usual number of tests", async () => {
      const near = await drop(15, { schedule: true });
      await near.t.finishAllScheduledFunctions(vi.runAllTimers);
      expect(await near.told()).toHaveLength(1);
      const far = await drop(25, { schedule: true });
      await far.t.finishAllScheduledFunctions(vi.runAllTimers);
      expect([await far.told(), await far.waiting()]).toEqual([[], []]);
    });
    test("nothing is told when the grade didn't drop, or the test was deleted meanwhile", async () => {
      const same = await drop(15, { schedule: true, before: 41 });
      await same.t.finishAllScheduledFunctions(vi.runAllTimers);
      expect(await same.told()).toEqual([]);
      const gone = await drop(15, { schedule: true });
      await gone.t.run(async (c) => { await c.db.patch((await c.db.query("runs").withIndex("by_uuid", (q) => q.eq("uuid", "now")).unique())!._id, { deletedAt: 1 }); });
      await gone.t.finishAllScheduledFunctions(vi.runAllTimers);
      expect(await gone.told()).toEqual([]);
    });
  });
  test("filing goes in pieces and reaches every test, both ways; a later filing wins", async () => {
    const t = start(), a = await join(t), who = { token: a.token, team: a.team };
    // Every test at the same moment, as the tests of one audience test are.
    await seed(t, a, 40, KB, { old: true, more: { date: NOW - DAY } });
    const [f, g] = await t.run(async (c) => [await c.db.insert("folders", { team: a.team, name: "F", send: false, by: a.user, createdAt: 1 }), await c.db.insert("folders", { team: a.team, name: "G", send: false, by: a.user, createdAt: 1 })]);
    const filed = () => t.run(async (c) => { const n: Record<string, number> = {}; for (const r of await c.db.query("runs").collect()) n[r.folder ?? "none"] = (n[r.folder ?? "none"] ?? 0) + 1; return n; });
    await within(() => t.mutation(i.projects.set, { ...who, hosts: [HOST], folder: f }));
    expect((await filed())[f!]).toBeLessThan(12);
    await t.mutation(i.projects.set, { ...who, hosts: [HOST], folder: g });
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect(await filed()).toEqual({ [g!]: 40 });
    await within(() => t.mutation(i.folders.remove, { ...who, id: g! }));
    expect(await t.query(i.projects.list, who)).toMatchObject([{ folder: null }]);
  });
  test("deleting an audience test's last test, and erasing it, reads its tests once", async () => {
    const t = start(), a = await join(t);
    await seed(t, a, 8, 690, { old: true, more: (n) => ({ study: "s", ...(n < 7 ? { deletedAt: 5 } : {}) }) });
    await t.run(async (c) => { await c.db.insert("studies", { team: a.team, uuid: "s", host: HOST, audiences: Array.from({ length: 8 }, (_, n) => ({ set: `a${n}`, name: "A", run: `run-${n}` })), weight: "equal", createdAt: 1 }); });
    await within(() => t.mutation(i.runs.remove, { token: a.token, team: a.team, uuid: "run-7" }));
    expect(await t.run(async (c) => (await c.db.query("studies").first())!.deletedAt)).toBeTypeOf("number");
    await within(() => t.mutation(i.runs.eraseDeleted, {}));
  });
});

describe("a report on a row of its own", () => {
  const counts = (t: T) => t.run(async (c) => ({ held: (await c.db.query("runs").collect()).filter((r) => r.body !== undefined).length, apart: (await c.db.query("bodies").collect()).length }));
  test("a new test starts that way; an old one moves when its report is saved, not before; erasing takes both", async () => {
    const t = start(), a = await join(t), body = JSON.stringify({ setup: { subject: { type: "page", title: "Flyer" } } });
    await t.run(async (c) => { await c.db.patch(a.team, { balance: 50 * DOLLAR }); });
    const uuid = crypto.randomUUID(), who = { token: a.token, team: a.team };
    expect(await t.mutation(i.runs.create, { ...who, uuid, body, host: HOST, visitors: 3, limit: DOLLAR, date: NOW, source: "web", place: "cloud" })).toMatchObject({ subject: "page", title: "Flyer" });
    expect(await counts(t)).toEqual({ held: 0, apart: 1 });
    expect((await t.mutation(i.runs.claim, {}))!.body).toBe(body);
    await seed(t, a, 1, 1, { old: true, more: { lease: "l", status: "running" } });
    await t.mutation(i.runs.save, { uuid: "run-0", by: { lease: "l" }, visits: [], done: 1 });
    expect(await counts(t)).toEqual({ held: 1, apart: 1 });
    await t.mutation(i.runs.save, { uuid: "run-0", by: { lease: "l" }, visits: [], body: "{\"a\":1}" });
    await t.mutation(i.runs.save, { uuid: "run-0", by: { lease: "l" }, visits: [], body: "{\"a\":2}" });
    expect(await counts(t)).toEqual({ held: 0, apart: 2 });
    expect((await t.query(i.runs.get, { ...who, uuid: "run-0" })).body).toBe("{\"a\":2}");
    const { eraseRun } = await import("../convex/teams");
    await t.run(async (c) => { for (const r of await c.db.query("runs").collect()) await eraseRun(c as never, r); });
    expect(await counts(t)).toEqual({ held: 0, apart: 0 });
  });
  test("the one-off moves every old report, and can put them back, without changing one", async () => {
    const t = start(), a = await join(t), bodies = async () => { const out = []; for (let n = 0; n < 7; n++) out.push((await t.query(i.runs.get, { token: a.token, team: a.team, uuid: `run-${n}` })).body); return out; };
    await seed(t, a, 7, 1, { old: true });
    const before = await bodies();
    await within(() => t.mutation(i.runs.apart, { cursor: null })); await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect([await counts(t), await bodies()]).toEqual([{ held: 0, apart: 7 }, before]);
    await t.mutation(i.runs.apart, { cursor: null }); await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect(await counts(t)).toEqual({ held: 0, apart: 7 });
    await t.mutation(i.runs.apart, { cursor: null, back: true }); await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect([await counts(t), await bodies()]).toEqual([{ held: 7, apart: 0 }, before]);
  });
});

describe("a pile-up of landing pages whose ad tests failed", () => {
  for (const old of [true, false]) test(`every claim answers, the pile is worked off and an ordinary test gets its turn (${old ? "old" : "new"} tests)`, async () => {
    const t = start(), a = await join(t), said = vi.spyOn(console, "warn").mockImplementation(() => {});
    await seed(t, a, 60, 350, { old, more: (n) => { const pair = `run-${n - (n % 2)}`; return { pair, relation: "adToPage", side: n % 2, date: 1, done: 0, headline: undefined, score: undefined, ...(n % 2 ? { status: "queued" } : { subject: "searchAd", status: "failed" }) }; } });
    await seed(t, a, 1, 1, { old, more: { uuid: "ordinary", status: "queued", done: 0, date: 2 } });
    const left = () => t.run(async (c) => (await c.db.query("runs").withIndex("by_status", (q) => q.eq("place", "cloud").eq("status", "queued")).collect()).length);
    let got = null as string | null, before = await left();
    for (let n = 0; n < 12 && !got; n++) {
      got = (await within(() => t.mutation(i.runs.claim, {})))?.uuid ?? null;
      const now = await left();
      expect(now, "worked off").toBeLessThan(before);
      before = now;
    }
    expect(got).toBe("ordinary");
    expect(before).toBe(0);
    said.mockRestore();
  });
});
