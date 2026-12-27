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
async function staffed(t: T) {
  const boss = await join(t, "boss@climbos.test");
  await t.run(async (c) => { const u = await c.db.query("users").withIndex("by_email", (q) => q.eq("email", "boss@climbos.test")).unique(); await c.db.patch(u!._id, { staff: true }); });
  return boss;
}
async function versions(t: T, team: Id<"teams">, sides: More[], relation: "versions" | "adToPage" = "versions") {
  const pair = `typed-pair-${++n}`, uuids: string[] = [];
  for (const [side, more] of sides.entries()) uuids.push(await typed(t, team, { ...more, pair, side, relation }));
  return uuids;
}

describe("a fetched result", () => {
  const KEYS = { CONNECT_GOOGLE_ID: "g", CONNECT_GOOGLE_SECRET: "gs", CONNECT_META_ID: "m", CONNECT_META_SECRET: "ms" };
  beforeEach(() => { Object.assign(process.env, KEYS); });
  afterEach(() => { for (const k of Object.keys(KEYS)) delete process.env[k]; });
  const turn = (t: T, connect: { gmail?: boolean; googleAds?: boolean; meta?: boolean }) => t.run(async (c) => { const s = await c.db.query("settings").first(), by = (await c.db.query("users").first())!._id; if (s) await c.db.patch(s._id, { connect }); else await c.db.insert("settings", { connect, by, updatedAt: Date.now() }); });
  const ready = async () => { const t = start(), ann = await join(t, "ann@example.com"); await turn(t, { googleAds: true, meta: true }); return { t, ann }; };
  const rate = (t: T, who: Who, uuid: string, value: number, more: { source?: "googleAds" | "meta" | "gmail"; measure?: "clickRate" | "conversionRate"; note?: string } = {}) => t.mutation(i.outcomes.add, { ...who, uuid, measure: "clickRate", value, note: `From Google Ads: ${value}`, ...more });
  const rows = async (t: T, who: Who, uuid: string) => (await t.query(i.outcomes.forRun, { ...who, uuid })).outcomes.map((o) => [o.measure, o.value, o.source]);
  test("takes the place of the same rate from the same account, and of nothing else", async () => {
    const { t, ann } = await ready(), [a, b] = await pair(t, ann.team, [80, 60]), source = "googleAds" as const;
    await rate(t, ann, a, 4, { source }); await rate(t, ann, a, 9); await rate(t, ann, a, 3, { source: "meta" }); await rate(t, ann, a, 14, { source, measure: "conversionRate" }); await rate(t, ann, b, 1, { source });
    vi.setSystemTime(Date.now() + 86_400_000); await rate(t, ann, a, 5, { source });
    expect((await rows(t, ann, a)).sort()).toEqual([["clickRate", 3, "meta"], ["clickRate", 5, source], ["clickRate", 9, null], ["conversionRate", 14, source]]);
    expect((await t.query(i.outcomes.forRun, { ...ann, uuid: a })).outcomes.find((o) => o.value === 5)).toMatchObject({ note: "From Google Ads: 5", at: Date.now() });
    expect(await rows(t, ann, b)).toEqual([["clickRate", 1, source]]);
    // A typed one never takes a place, whatever its note says.
    await rate(t, ann, a, 6); expect(await rows(t, ann, a)).toHaveLength(5);
  });
  test("can be fetched again on a full report", async () => {
    const { t, ann } = await ready(), [a] = await pair(t, ann.team, [80, 60]);
    await rate(t, ann, a, 4, { source: "googleAds" }); for (let k = 0; k < 49; k++) await rate(t, ann, a, 9);
    expect(await code(rate(t, ann, a, 9))).toBe("invalid"); expect(await code(rate(t, ann, a, 9, { source: "meta" }))).toBe("invalid");
    expect(await code(rate(t, ann, a, 5, { source: "googleAds" }))).toBe("ok"); expect(await rows(t, ann, a)).toHaveLength(50);
  });
  test("may be fetched again by any Member, who can't touch what someone else typed; a Viewer can't", async () => {
    const { t, ann } = await ready(), me = await add(t, ann, "me@example.com", "member"), vi_ = await add(t, ann, "vi@example.com", "viewer"), [a] = await pair(t, ann.team, [80, 60]);
    const typed = await rate(t, ann, a, 9); await rate(t, ann, a, 4, { source: "googleAds" });
    expect(await code(rate(t, vi_, a, 5, { source: "googleAds" }))).toBe("forbidden"); await rate(t, me, a, 5, { source: "googleAds" });
    expect((await t.query(i.outcomes.forRun, { ...me, uuid: a })).outcomes.map((o) => [o.value, o.mine])).toEqual(expect.arrayContaining([[9, false], [5, true]])); expect(await rows(t, me, a)).toHaveLength(2);
    expect(await code(t.mutation(i.outcomes.remove, { ...me, id: typed }))).toBe("forbidden");
  });
  test("only from a kind of account that can be read now; what someone typed is taken either way", async () => {
    const { t, ann } = await ready(), [a] = await pair(t, ann.team, [80, 60]), said = async (p: Promise<unknown>) => p.then(() => "ok", (e) => (typeof e.data === "string" ? JSON.parse(e.data) : e.data));
    await rate(t, ann, a, 4, { source: "googleAds" });
    expect(await said(rate(t, ann, a, 5, { source: "gmail" }))).toEqual({ code: "off", message: "Gmail can’t be read right now, so this can’t be added as a result from there. Type the result instead." });
    await turn(t, {});
    expect(await said(rate(t, ann, a, 5, { source: "googleAds" }))).toEqual({ code: "off", message: "Google Ads can’t be read right now, so this can’t be added as a result from there. Type the result instead." });
    await turn(t, { googleAds: true }); delete process.env.CONNECT_GOOGLE_SECRET;
    expect(await code(rate(t, ann, a, 5, { source: "googleAds" }))).toBe("off");
    await rate(t, ann, a, 9);
    expect((await rows(t, ann, a)).sort()).toEqual([["clickRate", 4, "googleAds"], ["clickRate", 9, null]]);
  });
  test("is a rate: a winner has no source", async () => {
    const { t, ann } = await ready(), [a] = await pair(t, ann.team, [80, 60]);
    expect(await code(t.mutation(i.outcomes.add, { ...ann, uuid: a, measure: "winner", winnerSide: 0, note: "", source: "googleAds" }))).toBe("invalid");
  });
});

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
  test("what was sold and what real people chose are kept as rates, and set against no simulated share", async () => {
    const t = start(), owner = await join(t, "ann@example.com"), uuid = await typed(t, owner.team, { subject: "shelf", signals: { people: 10, acted: 4 } });
    for (const measure of ["soldRate", "chosenRate"] as const) await t.mutation(i.outcomes.add, { ...owner, uuid, measure, value: 12, note: "" });
    for (const [n, measure] of ["soldRate", "chosenRate"].entries()) { const row = (await stored(t))[n]!; expect(row).toMatchObject({ subject: "shelf", measure, value: 12 }); expect(row).not.toHaveProperty("sim"); }
    expect(await code(t.mutation(i.outcomes.add, { ...owner, uuid, measure: "soldRate", value: 101, note: "" }))).toBe("invalid");
  });
  test("a post takes an engagement rate, beside the share who engaged", async () => {
    const t = start(), owner = await join(t, "ann@example.com"), uuid = await typed(t, owner.team, { subject: "socialPost", signals: { people: 10, clicked: 1, engaged: 3, acted: 0 } });
    await t.mutation(i.outcomes.add, { ...owner, uuid, measure: "engagementRate", value: 4.5, note: "" });
    expect((await stored(t))[0]).toMatchObject({ subject: "socialPost", measure: "engagementRate", value: 4.5, sim: 30 });
    expect(await code(t.mutation(i.outcomes.add, { ...owner, uuid, measure: "engagementRate", value: 101, note: "" }))).toBe("invalid");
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
  test("byType keeps types and measures apart, and says when a type has nothing to compare", async () => {
    const t = start(), owner = await join(t, "ann@example.com");
    await rising(t, owner, 5); await rising(t, owner, 5, "claude-a", "newsletter");
    for (let k = 0; k < 5; k++) await rate(t, owner, await typed(t, owner.team, { signals: { people: 10, acted: 2 } }), "conversionRate", k); // every share is the same
    expect((await t.query(i.outcomes.byType, owner)).map((r) => [r.subject, r.measure, r.results, r.pairs])).toEqual([["newsletter", "clickRate", 5, 10], ["searchAd", "clickRate", 5, 10], ["website", "conversionRate", 5, 0]]);
  });
  test("models is for climbOS staff only, and gives counts and nothing else", async () => {
    const t = start(), owner = await join(t, "ann@example.com"), other = await join(t, "bo@example.com"), boss = await staffed(t);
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
    const signals = { people: 10, clicked: 4, engaged: 3, acted: 1, who: { counted: ["p1", "p2"], did: ["p2"] } };
    await t.mutation(i.runs.save, { uuid, by: { lease }, visits: [], signals, model: "m".repeat(100) });
    expect(await runNamed(t, uuid)).toMatchObject({ signals, model: "m".repeat(80) });
    await t.mutation(i.runs.save, { uuid, by: { lease }, visits: [] });
    await t.mutation(i.runs.save, { uuid, by: { lease }, visits: [], signals: { people: 2, acted: 9 } });
    expect(await runNamed(t, uuid)).toMatchObject({ signals, model: "m".repeat(80) });
  });
});

describe("which results count", () => {
  test("a landing page's people are only the ones who clicked, so its rates never count as a website's; its ad's do", async () => {
    const t = start(), owner = await join(t, "ann@example.com"), boss = await staffed(t);
    for (let k = 1; k <= 5; k++) {
      const [ad, page] = await versions(t, owner.team, [{ subject: "searchAd", model: "claude-a", signals: { people: 10, clicked: k, acted: 0 } }, { model: "claude-a", signals: { people: 10, acted: k } }], "adToPage");
      await rate(t, owner, ad!, "clickRate", k);
      await rate(t, owner, page!, "conversionRate", k);
    }
    const pages = (await stored(t)).filter((o) => o.measure === "conversionRate");
    expect(pages.map((o) => o.value)).toEqual([1, 2, 3, 4, 5]);
    for (const o of pages) expect(o).not.toHaveProperty("sim");
    const ads = { results: 5, pairs: 10, agreed: 10 };
    expect(await t.query(i.outcomes.byType, owner)).toEqual([{ subject: "searchAd", measure: "clickRate", ...ads }]);
    expect(await t.query(i.outcomes.models, { token: boss.token })).toEqual([{ subject: "searchAd", model: "claude-a", ...ads }]);
  });
  test("a deleted test's results stop counting at once, one by one or with its whole website", async () => {
    const t = start(), owner = await join(t, "ann@example.com"), boss = await staffed(t);
    await rising(t, owner, 6);
    const first = (await t.run(async (c) => (await c.db.query("runs").collect())[0]!)).uuid;
    await t.mutation(i.runs.remove, { ...owner, uuid: first });
    expect(await t.query(i.outcomes.byType, owner)).toMatchObject([{ results: 5 }]);
    expect(await t.query(i.outcomes.models, { token: boss.token })).toMatchObject([{ results: 5 }]);
    await t.mutation(i.projects.remove, { ...owner, hosts: ["larkfield.example"] });
    expect(await t.query(i.outcomes.byType, owner)).toEqual([]);
    expect(await t.query(i.outcomes.models, { token: boss.token })).toEqual([]);
  });
  test("models counts tests, not rates, and needs two to compare", async () => {
    const t = start(), owner = await join(t, "ann@example.com"), boss = await staffed(t), two = async (k: number, same: boolean) => {
      const uuid = await typed(t, owner.team, { subject: same ? "coldEmail" : "newsletter", model: "claude-a", signals: { people: 10, opened: same ? 5 : k, clicked: same ? 5 : k, acted: 0 } });
      await rate(t, owner, uuid, "openRate", k); await rate(t, owner, uuid, "clickRate", k);
    };
    for (let k = 1; k <= 4; k++) await two(k, false);
    for (let k = 1; k <= 5; k++) await two(k, true); // every share is the same, so there is nothing to compare
    expect(await t.query(i.outcomes.models, { token: boss.token })).toEqual([]);
    await two(5, false);
    expect(await t.query(i.outcomes.models, { token: boss.token })).toEqual([{ subject: "newsletter", model: "claude-a", results: 5, pairs: 20, agreed: 20 }]);
  });
  test("forRun counts only the sides that are still there", async () => {
    const t = start(), owner = await join(t, "ann@example.com"), [a, , c] = await versions(t, owner.team, [{}, {}, {}]);
    await t.mutation(i.runs.remove, { ...owner, uuid: c! });
    expect(await t.query(i.outcomes.forRun, { ...owner, uuid: a! })).toMatchObject({ sides: 2 });
  });
});

describe("the winner score reads little and compares what is there", () => {
  const five = async (t: T, who: Who) => { for (let k = 0; k < 5; k++) { const [a] = await pair(t, who.team, [80, 60]); await winner(t, who, a, 0); } };
  test("a winner that is deleted or has no grade is no disagreement: that comparison is skipped", async () => {
    const t = start(), owner = await join(t, "ann@example.com");
    await five(t, owner);
    const [, , ungraded] = await versions(t, owner.team, [{ score: 80 }, { score: 60 }, {}]);
    await winner(t, owner, ungraded!, 2);
    const [kept, , gone] = await versions(t, owner.team, [{ score: 80 }, { score: 60 }, { score: 90 }]);
    await winner(t, owner, kept!, 2);
    expect(await score(t, owner)).toEqual({ pairs: 6, agreed: 6 });
    await t.mutation(i.runs.remove, { ...owner, uuid: gone! });
    expect(await score(t, owner)).toEqual({ pairs: 5, agreed: 5 });
  });
  test("a winner keeps what its sides had, so the score doesn't open the tests", async () => {
    const t = start(), owner = await join(t, "ann@example.com"), signals = { people: 10, opened: 3, acted: 0 };
    const [a] = await versions(t, owner.team, [{ subject: "newsletter", score: 80, signals }, { subject: "newsletter", score: 60, signals: { ...signals, opened: 6 } }]);
    await winner(t, owner, a!, 1);
    expect((await stored(t))[0]!.sides).toEqual([{ side: 0, subject: "newsletter", score: 80, signals }, { side: 1, subject: "newsletter", score: 60, signals: { ...signals, opened: 6 } }]);
    await five(t, owner);
    await t.run(async (c) => { for (const r of await c.db.query("runs").collect()) await c.db.patch(r._id, { score: undefined, signals: undefined }); });
    expect(await score(t, owner)).toEqual({ pairs: 6, agreed: 6 });
  });
  test("a winner added before every side was over follows the tests until they are", async () => {
    const t = start(), owner = await join(t, "ann@example.com");
    await five(t, owner);
    const [a, b] = await versions(t, owner.team, [{ score: 80 }, {}]);
    await patch(t, b!, { status: "running" });
    await winner(t, owner, a!, 0);
    expect(await score(t, owner)).toEqual({ pairs: 5, agreed: 5 });
    await patch(t, b!, { status: "finished", score: 90 });
    expect(await score(t, owner)).toEqual({ pairs: 6, agreed: 5 });
  });
  test("older winners read the newest tests first and stop before they have read too much", async () => {
    const t = start(), owner = await join(t, "ann@example.com"), body = JSON.stringify({ text: "x".repeat(900_000) });
    for (let k = 0; k < 12; k++) {
      const [a, b] = await versions(t, owner.team, [{ score: 80 }, { score: 60 }]);
      for (const u of [a!, b!]) await patch(t, u, { body });
      await oldRow(t, a!, { measure: "winner", winnerSide: k < 6 ? 1 : 0, pair: (await runNamed(t, a!)).pair });
    }
    // Two tests of 0.9 MB each time, up to 8 MB: the newest five, which all agreed.
    expect(await score(t, owner)).toEqual({ pairs: 5, agreed: 5 });
  });
});
