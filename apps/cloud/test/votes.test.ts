// "Was this useful?" on a finding: one vote per person, anyone in the team, gone with the report.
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
/** A finished report with one finding, F1 (area "navigation"), and one unsure item, U1 (area "trust"). */
async function report(t: T, team: Id<"teams">) {
  const uuid = `votes-${++n}`, body = JSON.stringify({ id: uuid, analysis: { findings: [{ id: "F1", area: "navigation", title: "x" }], unsure: [{ id: "U1", area: "trust", title: "y" }] } });
  await t.run(async (c) => { await c.db.insert("runs", { team, uuid, host: "site.test", body, status: "finished", visitors: 2, done: 2, charged: 0, held: 0, limit: DOLLAR, attempts: 0, place: "cloud", source: "web", date: Date.now(), updatedAt: Date.now() }); });
  return uuid;
}
const rows = (t: T) => t.run(async (c) => await c.db.query("findingVotes").collect());

describe("was this useful", () => {
  test("a viewer and a member can vote, and each sees only their own", async () => {
    const t = start(), owner = await join(t, "ann@example.com"), viewer = await add(t, owner, "vi@example.com", "viewer"), member = await add(t, owner, "me@example.com", "member"), uuid = await report(t, owner.team);
    expect(await code(t.mutation(i.votes.set, { ...viewer, uuid, finding: "F1", useful: true }))).toBe("ok");
    expect(await code(t.mutation(i.votes.set, { ...member, uuid, finding: "U1", useful: false }))).toBe("ok");
    expect(await t.query(i.votes.mine, { ...viewer, uuid })).toEqual({ F1: true });
    expect(await t.query(i.votes.mine, { ...member, uuid })).toEqual({ U1: false });
    expect((await rows(t)).map((r) => r.area).sort()).toEqual(["navigation", "trust"]);
  });
  test("voting twice keeps one row with the latest value, and null takes it away", async () => {
    const t = start(), owner = await join(t, "ann@example.com"), uuid = await report(t, owner.team);
    await t.mutation(i.votes.set, { ...owner, uuid, finding: "F1", useful: true });
    await t.mutation(i.votes.set, { ...owner, uuid, finding: "F1", useful: false });
    expect(await rows(t)).toMatchObject([{ useful: false, finding: "F1" }]);
    await t.mutation(i.votes.set, { ...owner, uuid, finding: "F1", useful: null });
    expect(await rows(t)).toEqual([]);
    expect(await t.query(i.votes.mine, { ...owner, uuid })).toEqual({});
  });
  test("a finding the report doesn't have, or a deleted report, is not found", async () => {
    const t = start(), owner = await join(t, "ann@example.com"), uuid = await report(t, owner.team);
    expect(await code(t.mutation(i.votes.set, { ...owner, uuid, finding: "F9", useful: true }))).toBe("not_found");
    await t.run(async (c) => { const r = await c.db.query("runs").withIndex("by_uuid", (q) => q.eq("uuid", uuid)).unique(); await c.db.patch(r!._id, { deletedAt: Date.now() }); });
    expect(await code(t.mutation(i.votes.set, { ...owner, uuid, finding: "F1", useful: true }))).toBe("not_found");
  });
  test("another team's token can't vote or read", async () => {
    const t = start(), owner = await join(t, "ann@example.com"), other = await join(t, "bob@example.com"), uuid = await report(t, owner.team);
    expect(await code(t.mutation(i.votes.set, { ...other, uuid, finding: "F1", useful: true }))).toBe("not_found");
    expect(await code(t.mutation(i.votes.set, { token: other.token, team: owner.team, uuid, finding: "F1", useful: true }))).toBe("not_found");
    expect(await code(t.query(i.votes.mine, { token: other.token, team: owner.team, uuid }))).toBe("not_found");
  });
  test("erasing the report removes its votes", async () => {
    const t = start(), owner = await join(t, "ann@example.com"), a = await report(t, owner.team), b = await report(t, owner.team);
    await t.mutation(i.votes.set, { ...owner, uuid: a, finding: "F1", useful: true });
    await t.mutation(i.votes.set, { ...owner, uuid: b, finding: "F1", useful: true });
    await t.run(async (c) => { const { eraseRun } = await import("../convex/teams"); await eraseRun(c, (await c.db.query("runs").withIndex("by_uuid", (q) => q.eq("uuid", a)).unique())!); });
    expect(await rows(t)).toHaveLength(1);
  });

  describe("what the report writer hears", () => {
    /** A report with findings in the given areas, and `n` members each voting on one of them. */
    const vote = async (t: T, team: Id<"teams">, area: string, useful: boolean, count: number, o: { at?: number; team?: Id<"teams"> } = {}) => {
      await t.run(async (c) => {
        const user = await c.db.insert("users", { email: `v${++n}@example.com`, name: "", staff: false, recovery: [], createdAt: Date.now() });
        const run = (await c.db.query("runs").first())!._id;
        for (let k = 0; k < count; k++) await c.db.insert("findingVotes", { team: o.team ?? team, run, finding: `F${k + 1}`, area, useful, by: user, at: o.at ?? Date.now() });
      });
    };
    const leanings = (t: T, team: Id<"teams">) => t.run(async (c) => (await import("../convex/votes")).leaningsOf(c, team));
    test("4 votes in an area say nothing, 5 do, with exactly three keys", async () => {
      const t = start(), owner = await join(t, "ann@example.com");
      await report(t, owner.team);
      await vote(t, owner.team, "navigation", true, 4);
      expect(await leanings(t, owner.team)).toEqual([]);
      await vote(t, owner.team, "navigation", false, 1);
      const got = await leanings(t, owner.team);
      expect(got).toEqual([{ area: "navigation", useful: 4, notUseful: 1 }]);
      expect(Object.keys(got[0]!).sort()).toEqual(["area", "notUseful", "useful"]);
    });
    test("votes older than 180 days and another team's votes are ignored", async () => {
      const t = start(), owner = await join(t, "ann@example.com"), other = await join(t, "bob@example.com");
      await report(t, owner.team);
      await vote(t, owner.team, "trust", true, 3);
      await vote(t, owner.team, "trust", true, 3, { at: Date.now() - 181 * 86_400_000 });
      await vote(t, owner.team, "trust", true, 3, { team: other.team });
      expect(await leanings(t, owner.team)).toEqual([]);
      await vote(t, owner.team, "trust", true, 2, { at: Date.now() - 179 * 86_400_000 });
      expect(await leanings(t, owner.team)).toEqual([{ area: "trust", useful: 5, notUseful: 0 }]);
    });
    test("most votes first, at most nine areas", async () => {
      const t = start(), owner = await join(t, "ann@example.com");
      await report(t, owner.team);
      const areas = ["clarity", "navigation", "trust", "content", "forms", "pricing", "accessibility", "performance", "visual", "extra"];
      for (const [k, a] of areas.entries()) await vote(t, owner.team, a, true, 5 + k);
      const got = await leanings(t, owner.team);
      expect(got.map((l) => l.area)).toEqual(areas.slice().reverse().slice(0, 9));
    });
    test("one person can't set the leaning of a team of two; two people can; a team of one is its own voice", async () => {
      const t = start(), owner = await join(t, "ann@example.com"), solo = await join(t, "solo@example.com");
      await report(t, owner.team);
      await add(t, owner, "me@example.com", "member");
      // Six votes in one area, all from the same person.
      await t.run(async (c) => {
        const run = (await c.db.query("runs").first())!._id, by = (await c.db.query("users").withIndex("by_email", (q) => q.eq("email", "ann@example.com")).unique())!._id;
        for (let k = 0; k < 6; k++) await c.db.insert("findingVotes", { team: owner.team, run, finding: `F${k}`, area: "forms", useful: true, by, at: Date.now() });
      });
      expect(await leanings(t, owner.team)).toEqual([]);
      await vote(t, owner.team, "forms", false, 1);
      expect(await leanings(t, owner.team)).toEqual([{ area: "forms", useful: 6, notUseful: 1 }]);
      // A team with one member: one voter is enough.
      await t.run(async (c) => {
        const run = (await c.db.query("runs").first())!._id, by = (await c.db.query("users").withIndex("by_email", (q) => q.eq("email", "solo@example.com")).unique())!._id;
        for (let k = 0; k < 5; k++) await c.db.insert("findingVotes", { team: solo.team, run, finding: `F${k}`, area: "trust", useful: true, by, at: Date.now() });
      });
      expect(await leanings(t, solo.team)).toEqual([{ area: "trust", useful: 5, notUseful: 0 }]);
    });
    test("runs.claim hands the leanings to the runner", async () => {
      const t = start(), owner = await join(t, "ann@example.com"), uuid = await report(t, owner.team);
      await vote(t, owner.team, "forms", true, 6);
      await t.run(async (c) => { const r = await c.db.query("runs").withIndex("by_uuid", (q) => q.eq("uuid", uuid)).unique(); await c.db.patch(r!._id, { status: "queued" }); });
      const claimed = await t.mutation(i.runs.claim, {});
      expect(claimed!.leanings).toEqual([{ area: "forms", useful: 6, notUseful: 0 }]);
    });
  });
});
