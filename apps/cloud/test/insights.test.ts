// Tests of the Overview's site context (grade over time, notes, benchmarks), the weekly digest and comparisons with several competitors.
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { Id } from "../convex/_generated/dataModel";
import { internal as i } from "../convex/_generated/api";
import schema from "../convex/schema";
import { digestOf } from "../convex/digest";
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
const body = (mode = "blind") => JSON.stringify({ setup: { mode } });
const runOf = (a: { token: string; team: Id<"teams"> }, more: object = {}) => ({ ...a, uuid: crypto.randomUUID(), body: body(), host: "example.com", visitors: 2, limit: 5 * DOLLAR, date: Date.now(), source: "web" as const, place: "cloud" as const, ...more });
const DAYS = 86_400_000;
/** A finished, graded test of a site, put straight into the table. */
async function graded(t: T, team: Id<"teams">, host: string, score: number, daysAgo: number, more: object = {}) {
  const uuid = crypto.randomUUID();
  await t.run(async (c) => { await c.db.insert("runs", { team, uuid, host, body: "{}", status: "finished", score, visitors: 2, done: 2, charged: 0, held: 0, limit: DOLLAR, attempts: 0, place: "cloud", source: "web", date: Date.now() - daysAgo * DAYS, updatedAt: Date.now(), ...more }); });
  return uuid;
}

describe("a site's grade over time, notes and benchmarks", () => {
  test("reads the site's own graded tests, oldest first, and the newest grade of every other site", async () => {
    const t = start(), a = await join(t, "ann@example.com");
    await graded(t, a.team, "example.com", 60, 20); await graded(t, a.team, "example.com", 70, 10); await graded(t, a.team, "example.com", 90, 5, { condition: "slow" }); await graded(t, a.team, "example.com", 99, 4, { kind: "quick" });
    await graded(t, a.team, "rival.com", 50, 9); await graded(t, a.team, "rival.com", 55, 3); await graded(t, a.team, "other.com", 80, 2);
    const s = await t.query(i.insights.site, { ...a, host: "www.Example.com" });
    expect(s.history.map((h) => h.score)).toEqual([60, 70]);
    expect(s.others.sort((x, y) => x.host.localeCompare(y.host))).toEqual([{ host: "other.com", grade: 80 }, { host: "rival.com", grade: 55 }]);
  });
  test("says there are older grades only when some are left out", async () => {
    const t = start(), a = await join(t, "ann@example.com"), read = () => t.query(i.insights.site, { ...a, host: "example.com" });
    for (let n = 0; n < 40; n++) await graded(t, a.team, "example.com", 60, n + 1);
    expect(await read()).toMatchObject({ more: false });
    await graded(t, a.team, "example.com", 60, 50);
    const s = await read();
    expect(s.more).toBe(true);
    expect(s.history).toHaveLength(40);
  });
  test("members mark what changed; viewers only read; only the author or an admin removes a note", async () => {
    const t = start(), a = await join(t, "ann@example.com"), viewer = await add(t, a, "vic@example.com", "viewer"), bob = await add(t, a, "bob@example.com", "member");
    expect(await code(t.mutation(i.insights.addNote, { ...viewer, host: "example.com", at: Date.now(), text: "New pricing page" }))).toBe("forbidden");
    expect(await code(t.mutation(i.insights.addNote, { ...a, host: "example.com", at: Date.now() + 5 * DAYS, text: "Later" }))).toBe("invalid");
    expect(await code(t.mutation(i.insights.addNote, { ...a, host: "example.com", at: Date.now(), text: "   " }))).toBe("invalid");
    const id = await t.mutation(i.insights.addNote, { ...bob, host: "www.example.com", at: Date.now() - DAYS, text: "New  pricing page" });
    const seen = await t.query(i.insights.site, { ...viewer, host: "example.com" });
    expect(seen.notes).toMatchObject([{ text: "New pricing page", mine: false }]);
    expect(await code(t.mutation(i.insights.removeNote, { ...viewer, id }))).toBe("forbidden");
    const carl = await add(t, a, "carl@example.com", "member");
    expect(await code(t.mutation(i.insights.removeNote, { ...carl, id }))).toBe("forbidden");
    await t.mutation(i.insights.removeNote, { ...a, id }); // the owner outranks an admin
    expect((await t.query(i.insights.site, { ...a, host: "example.com" })).notes).toEqual([]);
    const other = await join(t, "zed@example.com");
    expect(await code(t.query(i.insights.site, { token: other.token, team: a.team, host: "example.com" }))).toBe("not_found");
  });
});

describe("the weekly digest", () => {
  test("says nothing about a quiet week, and lists moved grades, new problems and fixed ones", () => {
    expect(digestOf({ team: "Ann’s team", moved: [], fresh: [], fixed: [] })).toBeNull();
    const m = digestOf({ team: "A <b>", moved: [{ host: "example.com", before: 60.4, after: 71.6, uuid: "u1" }], fresh: [{ host: "example.com", title: "Prices <hidden>", severity: "high" }], fixed: [] }, "https://climbos.test")!;
    expect(m.subject).toBe("A <b>: your week in climbOS (1 grade moved, 1 new problem)");
    expect(m.text).toContain("example.com: 60 → 72 (+12)  https://climbos.test/app/tests/u1");
    expect(m.text).not.toContain("Fixed problems");
    expect(m.html).not.toContain("<hidden>");
    expect(m.html).not.toContain("A <b>");
    expect(m.text).toContain("Settings > Account");
  });
  test("goes to everyone in the team except those who turned it off", async () => {
    const t = start(), a = await join(t, "ann@example.com"), bob = await add(t, a, "bob@example.com", "member");
    await graded(t, a.team, "example.com", 60, 12); await graded(t, a.team, "example.com", 63, 8); await graded(t, a.team, "example.com", 80, 2);
    await graded(t, a.team, "quiet.com", 70, 10); await graded(t, a.team, "quiet.com", 73, 1); // within normal variation
    await t.run(async (c) => {
      const base = { team: a.team, host: "example.com", area: "trust", fix: "", times: 1, run: "r", finding: "f", missed: 0 };
      await c.db.insert("problems", { ...base, key: "k1", title: "No prices", severity: "high", first: Date.now() - 2 * DAYS, last: Date.now(), state: "open" });
      await c.db.insert("problems", { ...base, key: "k2", title: "Old problem", severity: "low", first: Date.now() - 40 * DAYS, last: Date.now(), state: "open" });
      await c.db.insert("problems", { ...base, key: "k3", title: "Broken link", severity: "medium", first: Date.now() - 40 * DAYS, last: Date.now(), state: "fixed", changed: Date.now() - DAYS });
    });
    expect((await t.query(i.digest.of, { token: bob.token })).on).toBe(true);
    await t.mutation(i.digest.set, { token: bob.token, on: false });
    expect((await t.query(i.digest.of, { token: bob.token })).on).toBe(false);
    const before = await t.run(async (c) => (await c.db.query("outbox").collect()).length);
    expect(await t.mutation(i.digest.team, { team: a.team })).toBe(1);
    const sent = await t.run(async (c) => (await c.db.query("outbox").collect()).slice(before));
    expect(sent.map((m) => m.to)).toEqual(["ann@example.com"]);
    expect(sent[0]!.text).toContain("example.com: 63 → 80 (+17)");
    expect(sent[0]!.text).not.toContain("quiet.com");
    expect(sent[0]!.text).toContain("No prices (high)");
    expect(sent[0]!.text).not.toContain("Old problem");
    expect(sent[0]!.text).toContain("Broken link");
  });
});

describe("three competitors", () => {
  test("starts every side together, each later side waiting for the first side's reasons", async () => {
    const t = start(), a = await join(t, "ann@example.com");
    await credit(t, a.team, 50);
    const other = { uuid: crypto.randomUUID(), body: body("motivation"), host: "one.com", relation: "competitor" as const };
    const more = ["two.com", "three.com"].map((host) => ({ uuid: crypto.randomUUID(), body: body("motivation"), host }));
    const args = runOf(a, { body: body("motivation"), other, more });
    expect(await code(t.mutation(i.runs.create, { ...args, more: [...more, { ...more[0]!, uuid: crypto.randomUUID() }] }))).toBe("invalid");
    expect(await code(t.mutation(i.runs.create, { ...args, other: { ...other, relation: "versions" as const } }))).toBe("invalid");
    expect(await code(t.mutation(i.runs.create, { ...args, more: [{ ...more[0]!, uuid: other.uuid }] }))).toBe("taken");
    await t.mutation(i.runs.create, args);
    const all = await t.query(i.runs.pair, { ...a, pair: args.uuid });
    expect(all.map((r) => [r.host, r.side])).toEqual([["example.com", 0], ["one.com", 1], ["two.com", 2], ["three.com", 3]]);
    const first = (await t.mutation(i.runs.claim, {}))!;
    expect(await t.mutation(i.runs.claim, {})).toBeNull(); // the reasons aren't written yet
    await t.mutation(i.runs.save, { uuid: first.uuid, by: { lease: first.lease }, visits: ["V01", "V02"].map((visit) => ({ visit, body: JSON.stringify({ situation: `why ${visit}` }) })) });
    expect(await t.mutation(i.runs.claim, {})).toMatchObject({ host: "one.com", situations: { V01: "why V01" } });
    await t.mutation(i.runs.save, { uuid: first.uuid, by: { lease: first.lease }, status: "finished", score: 70, visits: [] });
    expect(await t.mutation(i.runs.claim, {})).toMatchObject({ host: "two.com", situations: { V02: "why V02" } });
    const list = await t.query(i.projects.list, { token: a.token, team: a.team });
    expect(list.map((p) => p.host)).toEqual(["example.com"]);
  });
});

describe("suggested audiences", () => {
  test("are kept for a website and type, with the team's line, and members only", async () => {
    const t = start(), a = await join(t, "hint@x.test"), at = { ...a, host: "www.Example.com", type: "website" };
    expect(await t.query(i.hints.get, at)).toEqual({ about: "", body: null, mark: null, tested: {} });
    await t.mutation(i.hints.keep, { ...at, about: " Greek  families " });
    await t.mutation(i.hints.keep, { ...at, body: "{}", mark: "m" });
    expect(await t.query(i.hints.get, { ...at, host: "example.com" })).toMatchObject({ about: "Greek families", body: "{}", mark: "m" });
    expect(await t.query(i.hints.get, { ...at, type: "coldEmail" })).toMatchObject({ about: "", body: null });
    await t.mutation(i.hints.keep, { ...at, about: "" });
    expect(await t.query(i.hints.get, at)).toMatchObject({ about: "", body: "{}" });
    expect(await code(t.mutation(i.hints.keep, { ...at, about: "x".repeat(301) }))).toBe("invalid");
    expect(await code(t.mutation(i.hints.keep, { ...at, body: "x".repeat(8001) }))).toBe("invalid");
    const viewer = await add(t, a, "see@x.test", "viewer"), other = await join(t, "else@x.test");
    expect(await code(t.mutation(i.hints.keep, { ...at, ...viewer, about: "Mine" }))).toBe("forbidden");
    expect(await code(t.query(i.hints.get, { ...at, token: other.token }))).not.toBe("ok");
  });
  test("go with the website when it is deleted", async () => {
    const t = start(), a = await join(t, "gone@x.test"), at = { ...a, host: "example.com", type: "website" };
    await t.mutation(i.hints.keep, { ...at, about: "Bakers" });
    await t.mutation(i.projects.remove, { ...a, hosts: ["example.com"] });
    expect(await t.run(async (c) => (await c.db.query("hints").collect()).length)).toBe(0);
  });
});
