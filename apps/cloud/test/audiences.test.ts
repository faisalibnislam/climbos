// Tests of one website with several audiences: the study that links them, who may do what, and the arithmetic of the combined report.
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { Id } from "../convex/_generated/dataModel";
import { internal as i } from "../convex/_generated/api";
import schema from "../convex/schema";
import { combined, gap, merge, reachOf } from "../convex/audiences";
import { b64url, totpAt } from "../convex/lib";
import { DOLLAR } from "../convex/money";
import { earlierOf } from "../convex/same";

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
/** Someone invited to a team in a role. */
async function add(t: T, by: { token: string; team: Id<"teams"> }, email: string, role: "member" | "viewer") {
  await t.mutation(i.teams.invite, { token: by.token, team: by.team, email, role });
  const p = await join(t, email), invite = (await t.query(i.auth.me, { token: p.token })).invites?.find((x) => x.role === role);
  if (invite) await t.mutation(i.teams.answerInvite, { token: p.token, id: invite.id, accept: true });
  return { token: p.token, team: by.team };
}
async function credit(t: T, team: Id<"teams">, dollars: number) {
  const { post } = await import("../convex/credits");
  await t.run(async (c) => { await post(c, { team, ref: `t:${Math.random()}`, kind: "grant", amount: dollars * DOLLAR, note: "test" }); });
}
const uuid = () => crypto.randomUUID();
const audienceTest = (who: { token: string; team: Id<"teams"> }, names = ["IT buyers", "Students"]) => ({
  ...who, uuid: uuid(), host: "www.Example.com", date: Date.now(), source: "web" as const,
  tests: names.map((name, n) => ({ uuid: uuid(), body: "{}", visitors: 10, limit: 5 * DOLLAR, audience: { set: `set-${n}`, name } })),
});
/** Plays every waiting test to the end with these grades, in the order they were started. */
async function finishAll(t: T, scores: number[], done = 10) {
  for (const score of scores) {
    const r = await t.mutation(i.runs.claim, {});
    if (!r) throw new Error("nothing to claim");
    await t.mutation(i.runs.save, { uuid: r.uuid, by: { lease: r.lease }, visits: [], status: "finished", score, done });
  }
}

describe("audience tests", () => {
  test("start one linked test per audience, and every test records its audience", async () => {
    const t = start(), a = await join(t, "ann@example.com");
    await credit(t, a.team, 50);
    const s = audienceTest(a);
    expect(await t.mutation(i.studies.create, s)).toEqual({ study: s.uuid, runs: s.tests.map((x) => x.uuid) });
    const list = await t.query(i.runs.list, a);
    expect(list.map((r) => [r.study, r.audience?.name, r.host, r.limit]).sort()).toEqual([[s.uuid, "IT buyers", "example.com", 5 * DOLLAR], [s.uuid, "Students", "example.com", 5 * DOLLAR]]);
    const study = await t.query(i.studies.get, { ...a, uuid: s.uuid });
    expect(study).toMatchObject({ host: "example.com", weight: "equal", score: null, matching: null });
    expect(study.audiences.map((x) => [x.name, x.run, x.test?.status])).toEqual([["IT buyers", s.tests[0]!.uuid, "queued"], ["Students", s.tests[1]!.uuid, "queued"]]);
    // The site remembers its audiences for "Test all audiences".
    expect((await t.query(i.projects.tests, { ...a, host: "example.com" })).audiences.map((x) => x.name)).toEqual(["IT buyers", "Students"]);
    // Each test names its audience by id as well, since two can share a name.
    expect((await t.query(i.projects.tests, { ...a, host: "example.com" })).tests.map((x) => [x.audience, x.audienceSet]).sort()).toEqual(s.tests.map((x) => [x.audience.name, x.audience.set]).sort());
    // A test of one group records it too.
    const one = { ...a, uuid: uuid(), body: "{}", host: "example.com", visitors: 3, limit: DOLLAR, date: Date.now(), source: "web" as const, place: "cloud" as const, audience: { set: "built-in", name: "Everyday people" } };
    expect(await t.mutation(i.runs.create, one)).toMatchObject({ audience: { set: "built-in", name: "Everyday people" }, study: null });
  });

  test("refuse one audience, the same audience twice, quick checks and ids in use", async () => {
    const t = start(), a = await join(t, "ann@example.com");
    await credit(t, a.team, 50);
    expect(await code(t.mutation(i.studies.create, audienceTest(a, ["Only"])))).toBe("invalid");
    const twice = audienceTest(a);
    twice.tests[1]!.audience.set = twice.tests[0]!.audience.set;
    expect(await code(t.mutation(i.studies.create, twice))).toBe("invalid");
    expect(await code(t.mutation(i.studies.create, { ...audienceTest(a), kind: "quick" }))).toBe("invalid");
    const s = audienceTest(a);
    await t.mutation(i.studies.create, s);
    expect(await code(t.mutation(i.studies.create, { ...audienceTest(a), uuid: s.uuid }))).toBe("taken");
    // Nothing half-started: a refused study leaves no tests behind.
    expect(await t.query(i.runs.list, a)).toHaveLength(2);
  });

  test("a viewer reads the combined report but can't start one or change it", async () => {
    const t = start(), a = await join(t, "ann@example.com");
    await credit(t, a.team, 50);
    const s = audienceTest(a);
    await t.mutation(i.studies.create, s);
    const v = await add(t, a, "vic@example.com", "viewer");
    expect(await code(t.query(i.studies.get, { ...v, uuid: s.uuid }))).toBe("ok");
    expect(await code(t.query(i.studies.ofHost, { ...v, host: "example.com" }))).toBe("ok");
    expect(await code(t.mutation(i.studies.create, audienceTest(v)))).toBe("forbidden");
    expect(await code(t.mutation(i.studies.setWeight, { ...v, uuid: s.uuid, weight: "visitors" }))).toBe("forbidden");
    expect(await code(t.mutation(i.studies.claimMatching, { ...v, uuid: s.uuid }))).toBe("forbidden");
    expect(await code(t.mutation(i.projects.setAudiences, { ...v, host: "example.com", audiences: [] }))).toBe("forbidden");
    // Another team doesn't see it at all.
    const b = await join(t, "bo@example.com");
    expect(await code(t.query(i.studies.get, { ...b, uuid: s.uuid }))).toBe("not_found");
    // A member may change the weighting for everyone.
    const m = await add(t, a, "max@example.com", "member");
    await t.mutation(i.studies.setWeight, { ...m, uuid: s.uuid, weight: "visitors" });
    expect((await t.query(i.studies.get, { ...a, uuid: s.uuid })).weight).toBe("visitors");
  });

  test("the combined grade, the site's grade and the one matching pass", async () => {
    const t = start(), a = await join(t, "ann@example.com");
    await credit(t, a.team, 50);
    const s = audienceTest(a);
    await t.mutation(i.studies.create, s);
    expect(await code(t.mutation(i.studies.claimMatching, { ...a, uuid: s.uuid }))).toBe("invalid"); // still running
    await finishAll(t, [80, 60]);
    expect((await t.query(i.studies.get, { ...a, uuid: s.uuid })).score).toBe(70);
    expect((await t.query(i.projects.list, a))[0]).toMatchObject({ host: "example.com", grade: 70, combined: true });
    expect(await t.mutation(i.studies.claimMatching, { ...a, uuid: s.uuid })).toBe("go");
    expect(await t.mutation(i.studies.claimMatching, { ...a, uuid: s.uuid })).toBe("busy"); // someone else's pass is going
    await t.mutation(i.studies.saveMatching, { ...a, uuid: s.uuid, groups: [["a/F1", "b/F2"], ["lonely"]] });
    expect((await t.query(i.studies.get, { ...a, uuid: s.uuid })).matching).toEqual([["a/F1", "b/F2"]]);
    expect(await t.mutation(i.studies.claimMatching, { ...a, uuid: s.uuid })).toBe("done");
  });

  test("Spending shows an audience test as one line with each audience and the matching pass", async () => {
    const t = start(), a = await join(t, "ann@example.com");
    await credit(t, a.team, 50);
    const s = audienceTest(a);
    await t.mutation(i.studies.create, s);
    await t.run(async (c) => {
      for (const [n, x] of s.tests.entries()) { const r = (await c.db.query("runs").withIndex("by_uuid", (q) => q.eq("uuid", x.uuid)).unique())!; await c.db.patch(r._id, { charged: (n + 1) * DOLLAR }); }
      await c.db.insert("usage", { team: a.team, ref: "m1", model: "claude-haiku-5-5", input: 1, output: 1, cacheRead: 0, cacheWrite: 0, cost: 0, charge: DOLLAR / 10, customKey: false, act: `study:${s.uuid}:match`, label: "Matched findings across audiences", kind: "matching", at: Date.now() });
    });
    const { lines } = await t.query(i.spending.list, { ...a, from: Date.now() - 1000, to: Date.now() + 1000 });
    const line = lines.filter((l) => l.kind !== "credit");
    expect(line).toHaveLength(1);
    expect(line[0]).toMatchObject({ label: "Tested example.com with 2 audiences", amount: 3.1 * DOLLAR, study: s.uuid });
    expect(line[0]!.parts).toEqual([{ label: "IT buyers", amount: DOLLAR, run: s.tests[0]!.uuid }, { label: "Students", amount: 2 * DOLLAR, run: s.tests[1]!.uuid }, { label: "Matched findings across audiences", amount: DOLLAR / 10, run: null }]);
  });

  test("each audience is compared with its own last test, never another audience's", () => {
    const old = (set: string | null, date: number, u: string) => ({ host: "x.com", status: "finished", date, uuid: u, audience: set ? { set } : undefined });
    const list = [old("students", 30, "s2"), old("buyers", 20, "b1"), old("students", 10, "s1"), old(null, 5, "legacy")];
    expect(earlierOf({ host: "x.com", status: "running", date: 40, audience: { set: "buyers" } }, list)?.uuid).toBe("b1");
    // An audience of an audience test with no test of its own yet has nothing to compare with.
    expect(earlierOf({ host: "x.com", status: "running", date: 40, study: "st", audience: { set: "new" } }, list)).toBeUndefined();
    // A test of one group may follow a test from before audiences were recorded, but not another audience's.
    expect(earlierOf({ host: "x.com", status: "running", date: 40, audience: { set: "new" } }, list)?.uuid).toBe("legacy");
    expect(earlierOf({ host: "x.com", status: "running", date: 40 }, list)?.uuid).toBe("legacy");
    expect(earlierOf({ host: "x.com", status: "running", date: 40 }, list.slice(0, 3))).toBeUndefined();
  });

  test("a problem isn't counted as missed by another audience's test", async () => {
    const t = start(), a = await join(t, "ann@example.com");
    await credit(t, a.team, 50);
    const finding = (id: string, title: string) => ({ id, title, area: "content", severity: "high", recommendation: "Fix it", visitors: ["V01"], detail: "" });
    const body = (id: string, findings: object[], gone: string[] = []) => JSON.stringify({ id, analysis: { findings, earlier: gone.map((title) => ({ title, stillPresent: false })) } });
    const finish = async (bodies: Record<string, string>) => {
      for (let n = 0; n < Object.keys(bodies).length; n++) {
        const r = await t.mutation(i.runs.claim, {});
        await t.mutation(i.runs.save, { uuid: r!.uuid, by: { lease: r!.lease }, visits: [], status: "finished", score: 70, done: 10, body: bodies[r!.uuid]! });
      }
    };
    const s = audienceTest(a), [buyers, students] = s.tests.map((x) => x.uuid) as [string, string];
    await t.mutation(i.studies.create, s);
    // The students' report says "Menu" is gone, but only the buyers saw it.
    await finish({ [buyers]: body(buyers, [finding("F1", "Menu")]), [students]: body(students, [], ["Menu"]) });
    const missed = async () => (await t.query(i.problems.list, { ...a, host: "example.com" })).find((p) => p.title === "Menu")!.missed;
    expect(await missed()).toBe(0);
    // The buyers' next test doesn't see it: that one counts.
    vi.setSystemTime(Date.now() + 60_000);
    const next = { ...audienceTest(a), date: Date.now() }, again = next.tests[0]!.uuid;
    await t.mutation(i.studies.create, next);
    await finish({ [again]: body(again, [], ["Menu"]), [next.tests[1]!.uuid]: body(next.tests[1]!.uuid, []) });
    expect(await missed()).toBe(1);
  });

  test("a failed matching pass lets go of its claim, and one Claude was paid for runs again only when asked", async () => {
    const t = start(), a = await join(t, "ann@example.com");
    await credit(t, a.team, 50);
    const s = audienceTest(a), which = { ...a, uuid: s.uuid };
    await t.mutation(i.studies.create, s);
    await finishAll(t, [80, 60]);
    expect(await t.mutation(i.studies.claimMatching, which)).toBe("go");
    // Claude never answered: nothing was paid, so the next person may run it straight away.
    await t.mutation(i.studies.releaseMatching, { ...which, paid: false });
    expect(await t.mutation(i.studies.claimMatching, which)).toBe("go");
    // Claude answered but the answer couldn't be used: an empty result, marked, so opening the report doesn't pay again.
    await t.mutation(i.studies.releaseMatching, { ...which, paid: true });
    expect(await t.query(i.studies.get, which)).toMatchObject({ matching: [], matchingFailed: true });
    expect(await t.mutation(i.studies.claimMatching, which)).toBe("done");
    // A member's "Try again".
    expect(await t.mutation(i.studies.claimMatching, { ...which, again: true })).toBe("go");
    await t.mutation(i.studies.saveMatching, { ...which, groups: [["a/F1", "b/F1"]] });
    expect(await t.query(i.studies.get, which)).toMatchObject({ matching: [["a/F1", "b/F1"]], matchingFailed: false });
    // A kept result isn't run again, even when asked.
    expect(await t.mutation(i.studies.claimMatching, { ...which, again: true })).toBe("done");
    // A viewer can't let go of anyone's claim.
    const v = await add(t, a, "vic@example.com", "viewer");
    expect(await code(t.mutation(i.studies.releaseMatching, { ...v, uuid: s.uuid, paid: true }))).toBe("forbidden");
  });

  test("an audience test is deleted with its last test, and its combined link stops working", async () => {
    const t = start(), a = await join(t, "ann@example.com");
    await credit(t, a.team, 50);
    const s = audienceTest(a), kept = audienceTest(a);
    await t.mutation(i.studies.create, s);
    await t.mutation(i.studies.create, kept);
    await finishAll(t, [80, 60, 70, 70]);
    const { share } = await t.mutation(i.shares.createStudy, { ...a, uuid: s.uuid });
    const view = await t.query(i.shares.view, { share, host: null });
    expect(view && "study" in view && view.study?.parts.map((p) => p.name)).toEqual(["IT buyers", "Students"]);
    // Each audience's report is its own read, and only that study's tests can be read through the link.
    expect(await t.query(i.shares.part, { share, host: null, uuid: s.tests[0]!.uuid })).toMatchObject({ uuid: s.tests[0]!.uuid, status: "finished" });
    expect(await t.query(i.shares.part, { share, host: null, uuid: kept.tests[0]!.uuid })).toBeNull();
    expect(await t.query(i.shares.part, { share, host: "reports.other.com", uuid: s.tests[0]!.uuid })).toBeNull();
    await t.mutation(i.runs.remove, { ...a, uuid: s.tests[0]!.uuid });
    expect(await code(t.query(i.studies.get, { ...a, uuid: s.uuid }))).toBe("ok"); // one audience is left
    await t.mutation(i.runs.remove, { ...a, uuid: s.tests[1]!.uuid });
    expect(await code(t.query(i.studies.get, { ...a, uuid: s.uuid }))).toBe("not_found");
    expect((await t.query(i.studies.ofHost, { ...a, host: "example.com" })).map((x) => x.uuid)).toEqual([kept.uuid]);
    expect(await t.query(i.shares.view, { share, host: null })).toBeNull();
    // Deleting the website deletes the rest.
    await t.mutation(i.projects.remove, { ...a, hosts: ["example.com"] });
    expect(await t.query(i.studies.ofHost, { ...a, host: "example.com" })).toEqual([]);
  });
});

describe("the arithmetic of a combined report", () => {
  test("the combined grade counts each audience the same, or by its visitors", () => {
    const parts = [{ score: 90, visitors: 30 }, { score: 60, visitors: 10 }, { score: null, visitors: 5 }];
    expect(combined(parts, "equal")).toBe(75);
    expect(combined(parts, "visitors")).toBe(82.5);
    expect(combined([{ score: null, visitors: 3 }], "equal")).toBeNull();
  });

  test("findings merge by problem key and by later matching, keeping the highest severity", () => {
    const f = (id: string, severity: string, visitors: string[], problem?: string) => ({ id, severity, visitors, problem });
    const parts = [
      { run: "a", finished: 10, findings: [f("F1", "medium", ["V01", "V02", "V03", "V04", "V05", "V06"], "price"), f("F2", "low", ["V01"])] },
      { run: "b", finished: 10, findings: [f("F1", "critical", ["V01", "V02"], "price"), f("F2", "high", ["V03"]), f("F3", "medium", ["V09"], "price")] },
    ];
    const plain = merge(parts, "equal");
    expect(plain.map((m) => [m.key, m.severity, m.reach.map((r) => r.hit)])).toEqual([["price", "critical", [6, 3]], ["b/F2", "high", [0, 1]], ["a/F2", "low", [1, 0]]]);
    const matched = merge(parts, "equal", [["a/F2", "b/F2"]]);
    expect(matched.map((m) => [m.key, m.severity, m.reach.map((r) => `${r.hit}/${r.of}`)])).toEqual([["price", "critical", ["6/10", "3/10"]], ["a/F2", "high", ["1/10", "1/10"]]]);
    // The order follows the weighting.
    expect(reachOf([{ hit: 6, of: 10 }, { hit: 0, of: 40 }], "equal")).toBe(0.3);
    expect(reachOf([{ hit: 6, of: 10 }, { hit: 0, of: 40 }], "visitors")).toBe(0.12);
  });

  test("a gap shows only with five visitors on each side and more than five points, and says whether it is likely real", () => {
    const yes = (n: number, of: number) => Array.from({ length: of }, (_, k) => (k < n ? 100 : 0));
    expect(gap(yes(4, 4), yes(0, 10))).toBeNull(); // too few
    expect(gap(yes(5, 10), yes(5, 10))).toBeNull(); // no gap
    expect(gap([60, 60, 60, 60, 60], [56, 56, 56, 56, 56])).toBeNull(); // 4 points
    expect(gap(yes(8, 10), yes(2, 10))).toMatchObject({ a: 80, b: 20, gap: 60, likely: true });
    expect(gap(yes(6, 10), yes(4, 10))).toMatchObject({ gap: 20, likely: false });
  });
});
