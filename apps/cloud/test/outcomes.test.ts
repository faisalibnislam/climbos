// Real results people add to a report, and how often the simulated readers pointed the same way.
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
type Who = { token: string; team: Id<"teams"> };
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
async function add(t: T, by: Who, email: string, role: "member" | "viewer") {
  await t.mutation(i.teams.invite, { token: by.token, team: by.team, email, role });
  const p = await join(t, email), invite = (await t.query(i.auth.me, { token: p.token })).invites?.find((x) => x.role === role);
  if (invite) await t.mutation(i.teams.answerInvite, { token: p.token, id: invite.id, accept: true });
  return { token: p.token, team: by.team };
}
let n = 0;
/** A compared test: two sides, with the grade the readers gave each. */
async function pair(t: T, team: Id<"teams">, grades: [number | undefined, number | undefined]) {
  const id = `pair-${++n}`, uuids = [`run-${n}-a`, `run-${n}-b`];
  await t.run(async (c) => {
    for (const [side, uuid] of uuids.entries()) await c.db.insert("runs", { team, uuid, host: `site${side}.test`, body: "{}", status: "finished", score: grades[side], visitors: 2, done: 2, charged: 0, held: 0, limit: DOLLAR, attempts: 0, place: "cloud", source: "web", date: Date.now(), updatedAt: Date.now(), pair: id, side });
  });
  return uuids as [string, string];
}
const winner = (t: T, who: Who, uuid: string, winnerSide: number) => t.mutation(i.outcomes.add, { ...who, uuid, measure: "winner", winnerSide, note: "" });
const score = (t: T, who: Who) => t.query(i.outcomes.score, who);

describe("real results", () => {
  test("a viewer can't add one; a member can", async () => {
    const t = start(), owner = await join(t, "ann@example.com"), viewer = await add(t, owner, "vi@example.com", "viewer"), member = await add(t, owner, "me@example.com", "member");
    const [a] = await pair(t, owner.team, [80, 60]);
    expect(await code(winner(t, viewer, a, 0))).toBe("forbidden");
    expect(await code(winner(t, member, a, 0))).toBe("ok");
    expect(await t.query(i.outcomes.forRun, { ...viewer, uuid: a })).toMatchObject({ outcomes: [{ measure: "winner", winnerSide: 0 }] });
  });
  test("a rate keeps its number and sits beside the readers' grade, with no forecast", async () => {
    const t = start(), owner = await join(t, "ann@example.com"), [a] = await pair(t, owner.team, [80, 60]);
    await t.mutation(i.outcomes.add, { ...owner, uuid: a, measure: "clickRate", value: 3.2, note: "Email, week 1" });
    const r = await t.query(i.outcomes.forRun, { ...owner, uuid: a });
    expect(r.outcomes[0]).toMatchObject({ measure: "clickRate", value: 3.2, note: "Email, week 1" });
    expect(r.grade).toBe(80);
    expect(Object.keys(r)).not.toContain("forecast");
  });
  test("refuses nonsense", async () => {
    const t = start(), owner = await join(t, "ann@example.com"), [a] = await pair(t, owner.team, [80, 60]);
    expect(await code(t.mutation(i.outcomes.add, { ...owner, uuid: a, measure: "openRate", note: "" }))).toBe("invalid"); // a rate needs its number
    expect(await code(t.mutation(i.outcomes.add, { ...owner, uuid: a, measure: "openRate", value: 140, note: "" }))).toBe("invalid");
    expect(await code(winner(t, owner, a, 5))).toBe("invalid"); // no such side
    expect(await code(t.mutation(i.outcomes.add, { ...owner, uuid: "nope", measure: "other", note: "x" }))).toBe("not_found");
  });
  test("four pairs give no score; five with four matches give 5 and 4; removing one changes it", async () => {
    const t = start(), owner = await join(t, "ann@example.com"), ids: Id<"outcomes">[] = [];
    for (let k = 0; k < 4; k++) { const [a] = await pair(t, owner.team, [80, 60]); ids.push(await winner(t, owner, a, 0)); }
    expect(await score(t, owner)).toBeNull();
    const [e] = await pair(t, owner.team, [60, 80]); // readers preferred side 1; side 0 really won
    ids.push(await winner(t, owner, e, 0));
    expect(await score(t, owner)).toEqual({ pairs: 5, agreed: 4 });
    await t.mutation(i.outcomes.remove, { ...owner, id: ids[4]! });
    expect(await score(t, owner)).toBeNull();
    const [f] = await pair(t, owner.team, [60, 80]);
    await winner(t, owner, f, 1);
    expect(await score(t, owner)).toEqual({ pairs: 4 + 1, agreed: 5 });
  });
  test("a pair counts once, ties and ungraded pairs are left out, and rates don't count", async () => {
    const t = start(), owner = await join(t, "ann@example.com");
    for (let k = 0; k < 5; k++) { const [a, b] = await pair(t, owner.team, [80, 60]); await winner(t, owner, a, 0); await winner(t, owner, b, 0); }
    const [tie] = await pair(t, owner.team, [70, 70]), [open] = await pair(t, owner.team, [undefined, 60]);
    await winner(t, owner, tie, 0); await winner(t, owner, open, 0);
    const [r] = await pair(t, owner.team, [80, 60]);
    await t.mutation(i.outcomes.add, { ...owner, uuid: r, measure: "clickRate", value: 2, note: "" });
    expect(await score(t, owner)).toEqual({ pairs: 5, agreed: 5 });
  });
  test("many rate rows don't crowd out the winners", async () => {
    const t = start(), owner = await join(t, "ann@example.com");
    for (let k = 0; k < 5; k++) { const [a] = await pair(t, owner.team, [80, 60]); await winner(t, owner, a, 0); }
    for (let k = 0; k < 30; k++) { const [a] = await pair(t, owner.team, [80, 60]); await t.mutation(i.outcomes.add, { ...owner, uuid: a, measure: "clickRate", value: 2, note: "" }); }
    expect(await score(t, owner)).toEqual({ pairs: 5, agreed: 5 });
  });
  test("each row says whether you may remove it", async () => {
    const t = start(), owner = await join(t, "ann@example.com"), member = await add(t, owner, "me@example.com", "member"), [a] = await pair(t, owner.team, [80, 60]);
    await winner(t, owner, a, 0);
    expect(await t.query(i.outcomes.forRun, { ...owner, uuid: a })).toMatchObject({ canRemoveAny: true, outcomes: [{ mine: true }] });
    expect(await t.query(i.outcomes.forRun, { ...member, uuid: a })).toMatchObject({ canRemoveAny: false, outcomes: [{ mine: false }] });
  });
  test("another team's results don't count", async () => {
    const t = start(), owner = await join(t, "ann@example.com"), other = await join(t, "bo@example.com");
    for (let k = 0; k < 5; k++) { const [a] = await pair(t, other.team, [80, 60]); await winner(t, other, a, 0); }
    expect(await score(t, owner)).toBeNull();
    const [a] = await pair(t, other.team, [80, 60]);
    expect(await code(winner(t, owner, a, 0))).toBe("not_found");
  });
  test("erasing a test deletes its results", async () => {
    const t = start(), owner = await join(t, "ann@example.com"), [a] = await pair(t, owner.team, [80, 60]);
    await winner(t, owner, a, 0);
    const { eraseRun } = await import("../convex/teams");
    await t.run(async (c) => eraseRun(c, (await c.db.query("runs").withIndex("by_uuid", (q) => q.eq("uuid", a)).unique())!));
    expect(await t.run(async (c) => (await c.db.query("outcomes").collect()).length)).toBe(0);
  });
});

type Signals = { people: number; opened?: number; clicked?: number; replied?: number; acted: number };
type More = { subject?: string; signals?: Signals; model?: string; score?: number; pair?: string; side?: number; relation?: "versions" | "adToPage" };
/** A finished test of one type, with the counts its runner saved. */
async function typed(t: T, team: Id<"teams">, more: More = {}) {
  const uuid = `typed-${++n}`;
  await t.run(async (c) => { await c.db.insert("runs", { team, uuid, host: "larkfield.example", body: "{}", status: "finished", visitors: 10, done: 10, charged: 0, held: 0, limit: DOLLAR, attempts: 0, place: "cloud", source: "web", date: Date.now(), updatedAt: Date.now(), ...more }); });
  return uuid;
}
const rate = (t: T, who: Who, uuid: string, measure: "openRate" | "clickRate" | "conversionRate", value: number) => t.mutation(i.outcomes.add, { ...who, uuid, measure, value, note: "" });
const stored = (t: T) => t.run(async (c) => c.db.query("outcomes").collect());
const runNamed = (t: T, uuid: string) => t.run(async (c) => (await c.db.query("runs").withIndex("by_uuid", (q) => q.eq("uuid", uuid)).unique())!);
const patch = (t: T, uuid: string, change: object) => t.run(async (c) => { const r = await c.db.query("runs").withIndex("by_uuid", (q) => q.eq("uuid", uuid)).unique(); await c.db.patch(r!._id, change); });
/** A result as it was stored before types: no subject, model or share. */
const oldRow = async (t: T, uuid: string, more: { measure: "clickRate" | "winner"; value?: number; winnerSide?: number; pair?: string }) => {
  const r = await runNamed(t, uuid);
  await t.run(async (c) => { await c.db.insert("outcomes", { team: r.team, run: r._id, note: "", by: (await c.db.query("users").first())!._id, at: Date.now(), ...more }); });
};
/** `count` tests whose real click rate rises with the simulated one. */
async function rising(t: T, who: Who, count: number, model = "claude-a", subject = "searchAd") {
  for (let k = 1; k <= count; k++) await rate(t, who, await typed(t, who.team, { subject, model, signals: { people: 10, clicked: k, acted: 0 } }), "clickRate", k / 2);
}
async function versions(t: T, team: Id<"teams">, sides: More[], relation: "versions" | "adToPage" = "versions") {
  const pair = `typed-pair-${++n}`, uuids: string[] = [];
  for (const [side, more] of sides.entries()) uuids.push(await typed(t, team, { ...more, pair, side, relation }));
  return uuids;
}

describe("real results by test type", () => {
  test("a result keeps the type, the model and the simulated share of that moment", async () => {
    const t = start(), owner = await join(t, "ann@example.com");
    const uuid = await typed(t, owner.team, { subject: "newsletter", model: "claude-a", signals: { people: 10, opened: 4, clicked: 1, acted: 0 } });
    await rate(t, owner, uuid, "openRate", 22);
    await t.mutation(i.outcomes.add, { ...owner, uuid, measure: "other", note: "Two people wrote back" });
    await patch(t, uuid, { signals: { people: 10, opened: 9, acted: 0 } });
    const [open, other] = await stored(t);
    expect(open).toMatchObject({ subject: "newsletter", model: "claude-a", sim: 40, value: 22 });
    expect(other).toMatchObject({ subject: "newsletter", model: "claude-a" });
    expect(other).not.toHaveProperty("sim");
  });
  test("an older test without counts still takes a result, without a share", async () => {
    const t = start(), owner = await join(t, "ann@example.com");
    await rate(t, owner, await typed(t, owner.team), "clickRate", 3);
    const [row] = await stored(t);
    expect(row).toMatchObject({ subject: "website", value: 3 });
    expect(row).not.toHaveProperty("sim");
    expect(row).not.toHaveProperty("model");
  });
  test("byType needs five results; a viewer may read; other teams and old rows don't count", async () => {
    const t = start(), owner = await join(t, "ann@example.com"), viewer = await add(t, owner, "vi@example.com", "viewer"), other = await join(t, "bo@example.com");
    await oldRow(t, await typed(t, owner.team, { subject: "searchAd" }), { measure: "clickRate", value: 50 });
    await rising(t, owner, 4);
    await rising(t, other, 6);
    await rate(t, owner, await typed(t, owner.team, { subject: "searchAd" }), "clickRate", 9); // no counts, so no share
    expect(await t.query(i.outcomes.byType, owner)).toEqual([]);
    await rate(t, owner, await typed(t, owner.team, { subject: "searchAd", signals: { people: 10, clicked: 0, acted: 0 } }), "clickRate", 40); // disagrees with the other four
    expect(await t.query(i.outcomes.byType, viewer)).toEqual([{ subject: "searchAd", measure: "clickRate", results: 5, pairs: 10, agreed: 6 }]);
    expect(await code(t.query(i.outcomes.byType, { token: other.token, team: owner.team }))).toBe("not_found");
  });
  test("byType keeps types and measures apart, and leaves out a type with nothing to compare", async () => {
    const t = start(), owner = await join(t, "ann@example.com");
    await rising(t, owner, 5); await rising(t, owner, 5, "claude-a", "newsletter");
    for (let k = 0; k < 5; k++) await rate(t, owner, await typed(t, owner.team, { signals: { people: 10, acted: 2 } }), "conversionRate", k); // every share is the same
    expect((await t.query(i.outcomes.byType, owner)).map((r) => [r.subject, r.measure, r.results])).toEqual([["newsletter", "clickRate", 5], ["searchAd", "clickRate", 5]]);
  });
  test("models is for climbOS staff only, and gives counts and nothing else", async () => {
    const t = start(), owner = await join(t, "ann@example.com"), other = await join(t, "bo@example.com"), boss = await join(t, "boss@climbos.test");
    await t.run(async (c) => { const u = await c.db.query("users").withIndex("by_email", (q) => q.eq("email", "boss@climbos.test")).unique(); await c.db.patch(u!._id, { staff: true }); });
    // Two teams, one model: pairs stay inside each team, so 3 + 1 of them and not 10.
    await rising(t, owner, 3); await rising(t, other, 2);
    await rising(t, owner, 4, "claude-b"); // too few
    await rising(t, owner, 6, "chat/claude-desktop");
    expect(await code(t.query(i.outcomes.models, { token: owner.token }))).toBe("not_found");
    expect(await t.query(i.outcomes.models, { token: boss.token })).toEqual([{ subject: "searchAd", model: "claude-a", results: 5, pairs: 4, agreed: 4 }]);
  });
  test("forRun says the type, the counts and how many sides, and never the model", async () => {
    const t = start(), owner = await join(t, "ann@example.com"), signals = { people: 10, clicked: 4, acted: 0 };
    const [a] = await versions(t, owner.team, [{ subject: "searchAd", signals, model: "claude-a" }, { subject: "searchAd" }, { subject: "searchAd" }]);
    await rate(t, owner, a!, "clickRate", 3);
    const r = await t.query(i.outcomes.forRun, { ...owner, uuid: a! });
    expect(r).toMatchObject({ subject: "searchAd", signals, sides: 3 });
    expect(JSON.stringify(r)).not.toContain("claude-a");
    expect(await t.query(i.outcomes.forRun, { ...owner, uuid: await typed(t, owner.team) })).toMatchObject({ subject: "website", signals: null, sides: 0 });
  });
});

describe("the winner score with new and old rows", () => {
  test("older email comparisons still go by grade, and an older winner without its pair still counts", async () => {
    const t = start(), owner = await join(t, "ann@example.com");
    for (let k = 0; k < 5; k++) {
      const [a] = await versions(t, owner.team, [{ subject: "newsletter", score: 80 }, { subject: "newsletter", score: 60 }]);
      await oldRow(t, a!, { measure: "winner", winnerSide: k ? 0 : 1 });
    }
    expect(await score(t, owner)).toEqual({ pairs: 5, agreed: 4 });
  });
  test("newer email comparisons go by opens, and three versions count", async () => {
    const t = start(), owner = await join(t, "ann@example.com"), side = (opened: number, grade: number) => ({ subject: "newsletter", score: grade, signals: { people: 10, opened, acted: 0 } });
    for (let k = 0; k < 5; k++) { const [a] = await versions(t, owner.team, [side(2, 90), side(3, 80), side(7, 50)]); await winner(t, owner, a!, 2); }
    expect(await score(t, owner)).toEqual({ pairs: 5, agreed: 5 });
  });
  test("an ad-to-page test has no winner and never counts", async () => {
    const t = start(), owner = await join(t, "ann@example.com");
    for (let k = 0; k < 4; k++) { const [a] = await pair(t, owner.team, [80, 60]); await winner(t, owner, a, 0); }
    const [ad, page] = await versions(t, owner.team, [{ subject: "searchAd", score: 80 }, { score: 60 }], "adToPage");
    expect(await code(winner(t, owner, ad!, 0))).toBe("invalid");
    expect(await t.query(i.outcomes.forRun, { ...owner, uuid: page! })).toMatchObject({ sides: 0 });
    await oldRow(t, ad!, { measure: "winner", winnerSide: 0, pair: (await runNamed(t, ad!)).pair });
    expect(await score(t, owner)).toBeNull();
  });
});

describe("runs.save keeps the counts", () => {
  test("signals and model are stored, a long model name is cut, and counts that can't be right are left out", async () => {
    const t = start(), owner = await join(t, "ann@example.com"), uuid = await typed(t, owner.team), lease = "lease";
    await patch(t, uuid, { lease, leaseUntil: Date.now() + 60_000, status: "running" });
    const signals = { people: 10, clicked: 4, acted: 1 };
    await t.mutation(i.runs.save, { uuid, by: { lease }, visits: [], signals, model: "m".repeat(100) });
    expect(await runNamed(t, uuid)).toMatchObject({ signals, model: "m".repeat(80) });
    await t.mutation(i.runs.save, { uuid, by: { lease }, visits: [] });
    await t.mutation(i.runs.save, { uuid, by: { lease }, visits: [], signals: { people: 2, acted: 9 } });
    expect(await runNamed(t, uuid)).toMatchObject({ signals, model: "m".repeat(80) });
  });
});
