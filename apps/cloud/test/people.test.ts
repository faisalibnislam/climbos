// Owners and due dates on problems, the bell that tells an owner, and questions put to a whole group at once.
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

async function join(t: T, email: string, name: string) {
  await t.run(async (c) => { if (!(await c.db.query("users").withIndex("by_email", (q) => q.eq("email", email)).unique())) await c.db.insert("users", { email, name: "", staff: false, recovery: [], createdAt: Date.now() }); });
  await t.mutation(i.auth.start, { email, ip: email });
  const mail = await t.run(async (c) => (await c.db.query("outbox").collect()).filter((m) => m.to === email && /^\d{6}/.test(m.subject)).at(-1)!);
  const r = await t.action(i.auth.choose, { email, code: mail.subject.slice(0, 6), password: "three plain copper spoons", ip: email, client: "web", device: "Test" });
  if (!r.ok) throw new Error(r.message);
  const { secret } = await t.mutation(i.auth.beginTotp, { token: r.token });
  await t.mutation(i.auth.confirmTotp, { token: r.token, code: await totpAt(secret, Math.floor(Date.now() / 30_000)), name });
  const { createTeam } = await import("../convex/teams");
  await t.run(async (c) => { const u = await c.db.query("users").withIndex("by_email", (q) => q.eq("email", email)).unique(); if (!u!.lastTeam) await c.db.patch(u!._id, { lastTeam: await createTeam(c, u!._id, "A team") }); });
  return { token: r.token, team: (await t.query(i.auth.me, { token: r.token })).team as Id<"teams"> };
}
async function add(t: T, by: { token: string; team: Id<"teams"> }, email: string, role: "member" | "viewer", name: string) {
  await t.mutation(i.teams.invite, { token: by.token, team: by.team, email, role });
  const p = await join(t, email, name), invite = (await t.query(i.auth.me, { token: p.token })).invites?.find((x) => x.role === role);
  if (invite) await t.mutation(i.teams.answerInvite, { token: p.token, id: invite.id, accept: true });
  const id = (await t.query(i.teams.get, { token: p.token, team: by.team })).people.find((x) => x.you)!.id as string;
  return { token: p.token, team: by.team, id };
}
/** A team with a finished report and one open problem on it. */
async function withProblem(t: T) {
  const a = await join(t, "ann@example.com", "Ann Lee");
  const { post } = await import("../convex/credits");
  await t.run(async (c) => { await post(c, { team: a.team, ref: "t:1", kind: "grant", amount: 50 * DOLLAR, note: "test" }); });
  const uuid = crypto.randomUUID();
  await t.mutation(i.runs.create, { token: a.token, team: a.team, uuid, body: "{}", host: "shop.com", visitors: 2, limit: 20 * DOLLAR, date: Date.now(), source: "web", place: "cloud" });
  await t.run(async (c) => { await c.db.insert("problems", { team: a.team, host: "shop.com", key: "P1", title: "Prices are hidden", area: "pricing", severity: "high", fix: "Show them", first: 1, last: 2, times: 1, run: uuid, finding: "F1", state: "open", missed: 0 }); });
  return { a, uuid };
}

describe("owners of problems", () => {
  test("a member gives a problem to a teammate with a date; the owner hears about it on the bell", async () => {
    const t = start(), { a, uuid } = await withProblem(t), m = await add(t, a, "max@example.com", "member", "Max Bo");
    const due = Date.UTC(2027, 0, 18, 23, 59);
    const p = await t.mutation(i.problems.assign, { token: a.token, team: a.team, key: "P1", owner: m.id, due });
    expect(p).toMatchObject({ owner: m.id, due });
    const bell = await t.query(i.comments.inbox, { token: m.token, team: a.team });
    expect(bell).toMatchObject({ unread: 1, items: [{ kind: "problem", uuid, text: "Prices are hidden", href: `/app/tests/${uuid}?tab=findings#F1` }] });
    // Giving it to yourself rings nothing; clearing the owner and the date works.
    await t.mutation(i.problems.assign, { token: m.token, team: a.team, key: "P1", owner: m.id });
    expect((await t.query(i.comments.inbox, { token: m.token, team: a.team })).items).toHaveLength(1);
    expect(await t.mutation(i.problems.assign, { token: m.token, team: a.team, key: "P1", owner: null, due: null })).toMatchObject({ owner: null, due: null });
    expect((await t.query(i.problems.list, { token: a.token, team: a.team }))[0]).toMatchObject({ owner: null, due: null });
  });
  test("viewers can't, nobody outside the team can own it, and dates stay within a year", async () => {
    const t = start(), { a } = await withProblem(t), v = await add(t, a, "vic@example.com", "viewer", "Vic Moe");
    const stranger = await join(t, "sam@example.com", "Sam Ng"), sam = (await t.query(i.teams.get, stranger)).people[0]!.id as string;
    expect(await code(t.mutation(i.problems.assign, { token: v.token, team: a.team, key: "P1", owner: v.id }))).toBe("forbidden");
    expect(await code(t.mutation(i.problems.assign, { token: a.token, team: a.team, key: "P1", owner: sam }))).toBe("invalid");
    expect(await code(t.mutation(i.problems.assign, { token: a.token, team: a.team, key: "P1", due: Date.now() + 400 * 86_400_000 }))).toBe("invalid");
    expect(await code(t.mutation(i.problems.assign, { token: a.token, team: a.team, key: "nope", owner: null }))).toBe("not_found");
  });
});

describe("asking the whole group", () => {
  test("answers are kept under one batch; viewers can read them but not ask", async () => {
    const t = start(), { a, uuid } = await withProblem(t), v = await add(t, a, "vic@example.com", "viewer", "Vic Moe");
    const answers = [{ visit: "V01", answer: "The price." }, { visit: "V02", answer: "Nothing." }];
    await t.mutation(i.afterwards.answeredMany, { token: a.token, team: a.team, uuid, question: " What almost made you leave? ", batch: "batch-0001", answers });
    const kept = await t.query(i.afterwards.questions, { token: v.token, team: a.team, uuid });
    expect(kept.map((q) => [q.visit, q.question, q.batch])).toEqual([["V01", "What almost made you leave?", "batch-0001"], ["V02", "What almost made you leave?", "batch-0001"]]);
    expect(await code(t.mutation(i.afterwards.answeredMany, { token: v.token, team: a.team, uuid, question: "Hi", batch: "batch-0002", answers }))).toBe("forbidden");
    expect(await code(t.mutation(i.afterwards.answeredMany, { token: a.token, team: a.team, uuid, question: "Hi", batch: "batch-0003", answers: [{ visit: "x", answer: "y" }] }))).toBe("invalid");
  });
});
