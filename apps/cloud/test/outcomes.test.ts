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
