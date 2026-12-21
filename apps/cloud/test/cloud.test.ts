import { convexTest } from "convex-test";
import { beforeEach, describe, expect, test, vi } from "vitest";
import type { Id } from "../convex/_generated/dataModel";
import { internal as i } from "../convex/_generated/api";
import schema from "../convex/schema";
import { b64url, base32, bytes, recoveryCode, signWebhook, totpAt, totpStep } from "../convex/lib";
import { charge, cost, DOLLAR } from "../convex/money";

const modules = import.meta.glob("../convex/**/*.ts");
const SECRET = `whsec_${btoa("a secret of thirty-two bytes....")}`;
let now = 1_800_000_000_000;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(now);
  Object.assign(process.env, {
    MAIL: "off", SEAL_KEY: b64url(new Uint8Array(32).fill(7)), WEB_SECRET: "web", RUNNER_SECRET: "runner", STAFF_EMAILS: "boss@climbos.test",
    POLAR_PRODUCTS: '{"5":"prod_5","10":"prod_10"}', POLAR_WEBHOOK_SECRET: SECRET,
  });
});
const later = (ms: number) => vi.setSystemTime(Date.now() + ms);
const start = () => convexTest(schema, modules);
type T = ReturnType<typeof start>;
const code = async (reply: Promise<unknown>) => reply.then(() => "ok", (e) => { const d = e.data; return (typeof d === "string" ? JSON.parse(d) : d)?.code ?? String(e); });

const PASSWORD = "three plain copper spoons";
const codeFor = (t: T, email: string) => t.run(async (c) => (await c.db.query("outbox").collect()).filter((m) => m.to === email.toLowerCase() && /^\d{6}/.test(m.subject)).at(-1)?.subject.slice(0, 6) ?? null);
const enter = (t: T, email: string, password = PASSWORD, client: "web" | "mac" = "web") => t.action(i.auth.enter, { email, password, ip: "1", client, device: "Test" });
/** Sets a password with an emailed code, as someone invited does. */
async function choose(t: T, email: string, password = PASSWORD, client: "web" | "mac" = "web") {
  await t.mutation(i.auth.start, { email, ip: "1" });
  return await t.action(i.auth.choose, { email, code: (await codeFor(t, email)) ?? "000000", password, ip: "1", client, device: "Test" });
}
async function finish(t: T, token: string, name: string) {
  const { secret } = await t.mutation(i.auth.beginTotp, { token });
  const done = await t.mutation(i.auth.confirmTotp, { token, code: await totpAt(secret, Math.floor(Date.now() / 30_000)), name });
  if (!done.ok) throw new Error(done.message);
  return { secret, recovery: done.recovery };
}
/** Signs someone up through every step and gives them a team of their own, or signs them in again with their password. */
async function join(t: T, email: string, name = "Ann Lee") {
  const kept = await t.run(async (c) => {
    const u = await c.db.query("users").withIndex("by_email", (q) => q.eq("email", email.toLowerCase())).unique();
    if (!u) await c.db.insert("users", { email: email.toLowerCase(), name: "", staff: false, recovery: [], createdAt: Date.now() });
    return Boolean(u?.totp);
  });
  const r = kept ? await enter(t, email) : await choose(t, email);
  if (!r.ok) throw new Error(r.message);
  if (r.stage !== "setup") return { token: r.token, secret: "", team: "" as Id<"teams">, recovery: [] as string[] };
  const done = await finish(t, r.token, name);
  const { createTeam } = await import("../convex/teams");
  await t.run(async (c) => { const u = await c.db.query("users").withIndex("by_email", (q) => q.eq("email", email.toLowerCase())).unique(); if (!u!.lastTeam) await c.db.patch(u!._id, { lastTeam: await createTeam(c, u!._id, `${name.split(" ")[0]}’s team`) }); });
  const me = await t.query(i.auth.me, { token: r.token });
  return { token: r.token, team: me.team as Id<"teams">, ...done };
}
/** Tests that play on a Mac need someone who works for climbOS. */
const hire = (t: T, email: string) => t.run(async (c) => { const u = await c.db.query("users").withIndex("by_email", (q) => q.eq("email", email)).unique(); await c.db.patch(u!._id, { staff: true }); });
async function credit(t: T, team: Id<"teams">, dollars: number) {
  const { post } = await import("../convex/credits");
  await t.run(async (c) => { await post(c, { team, ref: `t:${Math.random()}`, kind: "grant", amount: dollars * DOLLAR, note: "test" }); });
}
const uuid = () => crypto.randomUUID();
const runArgs = (token: string, team: Id<"teams"> | null, place: "cloud" | "mac" = "cloud") =>
  ({ token, team, uuid: uuid(), body: "{}", host: "example.com", visitors: 2, limit: 20 * DOLLAR, date: Date.now(), source: place === "mac" ? "mac" as const : "web" as const, place });

describe("codes and money", () => {
  test("authenticator codes match RFC 6238", async () => {
    const secret = base32(new TextEncoder().encode("12345678901234567890"));
    expect(await totpAt(secret, 1)).toBe("287082");
    expect(await totpAt(secret, Math.floor(1111111109 / 30))).toBe("081804");
    expect(await totpAt(secret, Math.floor(20000000000 / 30))).toBe("353130");
    expect(await totpStep(secret, "287082", 89_000)).toBe(1); // one step late is fine
    expect(await totpStep(secret, "287082", 120_000)).toBeNull();
    expect(await totpStep(secret, "287082", 59_000, 1)).toBeNull(); // used already
  });
  test("recovery codes and random bytes", () => {
    expect(recoveryCode()).toMatch(/^[a-z2-9]{5}-[a-z2-9]{5}$/);
    expect(bytes(16)).toHaveLength(16);
  });
  test("credit costs 50% more than Claude", () => {
    expect(charge(DOLLAR)).toBe(1.5 * DOLLAR);
    expect(cost("claude-opus-5-5", { input: 1_000_000, output: 100_000, cacheRead: 1_000_000, cacheWrite: 1_000_000 })).toBe((4 + 2 + 0.2 + 5) * DOLLAR);
    expect(cost("claude-haiku-5-5", { input: 100_000, output: 1000, cacheRead: 0, cacheWrite: 0 })).toBe(10_500);
    expect(cost("claude-haiku-5-5", { input: 100_001, output: 1000, cacheRead: 0, cacheWrite: 0 })).toBe(52_501); // long prompts cost 5 times as much
    expect(cost("claude-opus-5", { input: 1_000_000, output: 0, cacheRead: 0, cacheWrite: 0 })).toBe(5 * DOLLAR);
  });
});

describe("signing in", () => {
  test("sign up, sign out, sign in again", async () => {
    const t = start();
    const a = await join(t, "Ann@Example.com");
    expect(await t.query(i.auth.me, { token: a.token })).toMatchObject({ stage: "full", email: "ann@example.com", teams: [{ name: "Ann’s team", role: "owner" }] });
    await t.mutation(i.auth.signOut, { token: a.token });
    expect(await code(t.query(i.auth.me, { token: a.token }))).toBe("signed_out");
    const b = await join(t, "ann@example.com");
    expect(await t.query(i.auth.me, { token: b.token })).toMatchObject({ stage: "second" });
    expect(await code(t.query(i.teams.get, { token: b.token, team: a.team }))).toBe("second_step");
    const used = await totpAt(a.secret, Math.floor(Date.now() / 30_000));
    expect((await t.mutation(i.auth.checkSecond, { token: b.token, code: used })).ok).toBe(false); // the sign-up used this code
    later(30_000);
    expect((await t.mutation(i.auth.checkSecond, { token: b.token, code: await totpAt(a.secret, Math.floor(Date.now() / 30_000)) })).ok).toBe(true);
    expect(await t.query(i.auth.me, { token: b.token })).toMatchObject({ stage: "full" });
  });
  test("a half-finished session can't get in by starting over", async () => {
    const t = start();
    await join(t, "ann@example.com");
    const b = await join(t, "ann@example.com");
    expect(await code(t.mutation(i.auth.beginTotp, { token: b.token }))).toBe("second_step");
    expect(await code(t.mutation(i.auth.confirmTotp, { token: b.token, code: "000000" }))).toBe("invalid");
    expect(await code(t.mutation(i.auth.renewRecovery, { token: b.token }))).toBe("second_step");
  });
  test("five wrong email codes end the code", async () => {
    const t = start();
    await join(t, "x@example.com");
    await t.mutation(i.auth.start, { email: "x@example.com", ip: "1" });
    const right = (await codeFor(t, "x@example.com"))!, wrong = right === "000000" ? "111111" : "000000";
    const attempt = (c: string) => t.action(i.auth.choose, { email: "x@example.com", code: c, password: PASSWORD, ip: "1", client: "web", device: "" });
    for (let n = 0; n < 5; n++) expect((await attempt(wrong)).ok).toBe(false);
    expect((await attempt(right)).ok).toBe(false);
  });
  test("codes expire and are limited per address", async () => {
    const t = start();
    await join(t, "x@example.com");
    await t.mutation(i.auth.start, { email: "x@example.com", ip: "1" });
    const right = (await codeFor(t, "x@example.com"))!;
    later(11 * 60_000);
    expect((await t.action(i.auth.choose, { email: "x@example.com", code: right, password: PASSWORD, ip: "1", client: "web", device: "" })).ok).toBe(false);
    for (let n = 0; n < 3; n++) await t.mutation(i.auth.start, { email: "x@example.com", ip: "1" });
    expect(await code(t.mutation(i.auth.start, { email: "x@example.com", ip: "1" }))).toBe("slow_down");
  });
  test("only invited people get in, and an uninvited address learns nothing", async () => {
    const t = start(), boss = await join(t, "boss@climbos.test", "Boss");
    expect((await choose(t, "eve@example.com")).ok).toBe(false);
    expect(await codeFor(t, "eve@example.com")).toBeNull();
    expect(await t.run(async (c) => (await c.db.query("users").collect()).length)).toBe(1);
    await t.mutation(i.teams.invite, { token: boss.token, team: boss.team, email: "ann@example.com", role: "member" });
    const r = await choose(t, "Ann@Example.com"); if (!r.ok) throw new Error(r.message);
    await finish(t, r.token, "Ann Lee");
    const me = await t.query(i.auth.me, { token: r.token });
    expect(me).toMatchObject({ stage: "full", staff: false, team: boss.team, teams: [{ role: "member" }], invites: [] });
    expect(await code(t.mutation(i.teams.create, { token: r.token, name: "Mine" }))).not.toBe("ok");
    expect(await code(t.mutation(i.teams.create, { token: boss.token, name: "Second" }))).toBe("ok");
    // An invitation that was withdrawn before its code was used
    await t.mutation(i.teams.invite, { token: boss.token, team: boss.team, email: "bo@example.com", role: "member" });
    await t.mutation(i.auth.start, { email: "bo@example.com", ip: "1" });
    await t.run(async (c) => { for (const x of await c.db.query("invites").collect()) await c.db.delete(x._id); });
    expect((await t.action(i.auth.choose, { email: "bo@example.com", code: (await codeFor(t, "bo@example.com"))!, password: PASSWORD, ip: "1", client: "web", device: "" })).ok).toBe(false);
  });
  test("Google replaces only the password: invite only, and the authenticator still follows", async () => {
    const t = start(), boss = await join(t, "boss@climbos.test", "Boss");
    const google = (email: string, client: "web" | "mac" = "web") => t.mutation(i.auth.google, { email, ip: "1", client, device: "Test" });
    expect(await google("eve@example.com")).toEqual({ ok: false, reason: "invite" });
    expect(await t.run(async (c) => (await c.db.query("users").collect()).length)).toBe(1);
    await t.mutation(i.teams.invite, { token: boss.token, team: boss.team, email: "ann@example.com", role: "member" });
    expect(await google("ann@example.com", "mac")).toEqual({ ok: false, reason: "mac" });
    const r = await google("Ann@Example.com"); if (!r.ok) throw new Error("refused");
    expect(r).toMatchObject({ stage: "setup" });
    expect(await t.query(i.auth.me, { token: r.token })).toMatchObject({ stage: "setup" });
    await finish(t, r.token, "Ann Lee");
    expect(await google("ann@example.com")).toMatchObject({ ok: true, stage: "second" });
    await t.run(async (c) => { const u = await c.db.query("users").withIndex("by_email", (q) => q.eq("email", "ann@example.com")).unique(); await c.db.patch(u!._id, { suspended: true }); });
    expect(await google("ann@example.com")).toEqual({ ok: false, reason: "suspended" });
  });
  test("a password opens only the second step, and wrong ones are limited", async () => {
    const t = start(), a = await join(t, "ann@example.com");
    const r = await enter(t, " ANN@example.com "); if (!r.ok) throw new Error(r.message);
    expect(r.stage).toBe("second");
    expect(await code(t.query(i.runs.list, { token: r.token, team: a.team }))).not.toBe("ok");
    const wrong = await enter(t, "ann@example.com", "three plain copper spoon"), nobody = await enter(t, "nobody@example.com");
    expect(wrong).toEqual(nobody);
    expect(wrong.ok).toBe(false);
    for (let n = 0; n < 8; n++) await enter(t, "ann@example.com", "wrong wrong wrong");
    expect(await enter(t, "ann@example.com").then(() => "ok", (e) => String(e))).toContain("slow_down");
    later(16 * 60_000); expect((await enter(t, "ann@example.com")).ok).toBe(true);
    const kept = await t.run(async (c) => (await c.db.query("users").first())!.password!);
    expect(kept).toMatch(/^600000\.[\w-]{22}\.[\w-]{43}$/);
  });
  test("a new password signs out other devices and must be a good one", async () => {
    const t = start(), a = await join(t, "ann@example.com"), refuses = (password: string) => t.action(i.auth.changePassword, { token: a.token, password }).then(() => "ok", (e) => String(e));
    for (const p of ["short", "aaaaaaaaaaaa", "x".repeat(201)]) expect(await refuses(p)).toContain("invalid");
    const b = await join(t, "ann@example.com");
    await t.mutation(i.auth.checkSecond, { token: b.token, code: a.recovery[0]! });
    expect(await refuses("seven green paper boats")).toBe("ok");
    expect(await code(t.query(i.auth.me, { token: b.token }))).toBe("signed_out");
    expect(await t.query(i.auth.me, { token: a.token })).toMatchObject({ stage: "full" });
    expect((await enter(t, "ann@example.com")).ok).toBe(false);
    expect((await enter(t, "ann@example.com", "seven green paper boats")).ok).toBe(true);
    later(11 * 60_000); expect(await refuses("nine yellow wooden doors")).toContain("prove");
    expect((await choose(t, "ann@example.com", "nine yellow wooden doors")).ok).toBe(true); // forgotten
    expect(await code(t.query(i.auth.me, { token: a.token }))).toBe("signed_out");
  });
  test("a recovery code works once", async () => {
    const t = start();
    const a = await join(t, "ann@example.com");
    const b = await join(t, "ann@example.com");
    expect(await t.mutation(i.auth.checkSecond, { token: b.token, code: a.recovery[0]!.toUpperCase() })).toMatchObject({ ok: true, recoveryLeft: 9 });
    const c = await join(t, "ann@example.com");
    expect((await t.mutation(i.auth.checkSecond, { token: c.token, code: a.recovery[0]! })).ok).toBe(false);
  });
  test("sensitive changes need a fresh code", async () => {
    const t = start();
    const a = await join(t, "ann@example.com");
    later(11 * 60_000);
    expect(await code(t.mutation(i.keys.create, { token: a.token, team: a.team, name: "k", scopes: ["runs:read"] }))).toBe("prove");
    await t.mutation(i.auth.checkSecond, { token: a.token, code: await totpAt(a.secret, Math.floor(Date.now() / 30_000)) });
    expect(await code(t.mutation(i.keys.create, { token: a.token, team: a.team, name: "k", scopes: ["runs:read"] }))).toBe("ok");
  });
});

describe("teams", () => {
  test("invite, join, roles, leave", async () => {
    const t = start();
    const a = await join(t, "ann@example.com"), b = await join(t, "bob@example.com", "Bob Ray");
    expect(await code(t.query(i.teams.get, { token: b.token, team: a.team }))).toBe("not_found");
    await t.mutation(i.teams.invite, { token: a.token, team: a.team, email: "bob@example.com", role: "member" });
    const invite = (await t.query(i.auth.me, { token: b.token })).invites![0]!;
    expect(await code(t.mutation(i.teams.answerInvite, { token: a.token, id: invite.id, accept: true }))).toBe("not_found"); // someone else's
    await t.mutation(i.teams.answerInvite, { token: b.token, id: invite.id, accept: true });
    const bob = (await t.query(i.teams.get, { token: b.token, team: a.team })).people.find((p) => p.you)!;
    for (const change of [
      () => t.mutation(i.teams.rename, { token: b.token, team: a.team, name: "Mine" }),
      () => t.mutation(i.teams.invite, { token: b.token, team: a.team, email: "c@example.com", role: "admin" }),
      () => t.mutation(i.teams.setRole, { token: b.token, team: a.team, user: bob.id, role: "admin" }),
      () => t.mutation(i.keys.create, { token: b.token, team: a.team, name: "k", scopes: ["runs:read"] }),
      () => t.mutation(i.teams.setCustomKey, { token: b.token, team: a.team, key: null }),
      () => t.mutation(i.credits.buyer, { token: b.token, team: a.team }),
      () => t.mutation(i.teams.destroy, { token: b.token, team: a.team }),
    ]) expect(await code(change())).toBe("forbidden");
    await t.mutation(i.teams.handOver, { token: a.token, team: a.team, user: bob.id });
    expect(await t.query(i.teams.get, { token: a.token, team: a.team })).toMatchObject({ role: "admin" });
    expect(await code(t.mutation(i.teams.remove, { token: a.token, team: a.team, user: bob.id }))).toBe("forbidden");
    expect(await code(t.mutation(i.auth.deleteAccount, { token: b.token }))).toBe("owns_team");
  });
  test("staff invite someone to a team made for them, with credit, and it becomes theirs", async () => {
    const t = start();
    const a = await join(t, "ann@example.com"), boss = await join(t, "boss@climbos.test", "Boss");
    expect(await code(t.mutation(i.admin.invite, { token: a.token, email: "new@example.com", newTeam: "New Co" }))).toBe("not_found");
    expect(await code(t.mutation(i.admin.invite, { token: boss.token, email: "new@example.com" }))).toBe("invalid");
    const team = await t.mutation(i.admin.invite, { token: boss.token, email: "New@Example.com", newTeam: "New Co", dollars: 25 });
    await t.mutation(i.admin.invite, { token: boss.token, email: "sam@example.com", team: a.team, role: "admin" });
    const open = await t.query(i.admin.invites, { token: boss.token });
    expect(open.map((o) => [o.email, o.role, o.team]).sort()).toEqual([["new@example.com", "owner", "New Co"], ["sam@example.com", "admin", "Ann’s team"]]);
    await t.mutation(i.admin.resendInvite, { token: boss.token, id: open.find((o) => o.email === "sam@example.com")!.id });
    await t.mutation(i.admin.cancelInvite, { token: boss.token, id: open.find((o) => o.email === "sam@example.com")!.id });
    expect((await t.query(i.admin.invites, { token: boss.token })).map((o) => o.email)).toEqual(["new@example.com"]);
    // The invited address may sign up, and accepting hands the team over.
    const r = await choose(t, "new@example.com");
    if (!r.ok) throw new Error(r.message);
    await finish(t, r.token, "Nia Cole");
    const got = await t.query(i.teams.get, { token: r.token, team });
    expect(got.people.map((p) => [p.email, p.role])).toEqual([["new@example.com", "owner"]]);
    expect(await code(t.query(i.teams.get, { token: boss.token, team }))).not.toBe("ok");
    const balance = await t.run(async (c) => (await c.db.get(team))!.balance);
    expect(balance).toBe(25 * DOLLAR);
  });

  test("a custom key needs climbOS staff's permission", async () => {
    const t = start();
    const a = await join(t, "ann@example.com"), boss = await join(t, "boss@climbos.test", "Boss");
    const key = `sk-ant-${"x".repeat(40)}`;
    expect(await code(t.mutation(i.teams.setCustomKey, { token: a.token, team: a.team, key }))).toBe("forbidden");
    expect(await code(t.mutation(i.admin.allowCustomKey, { token: a.token, team: a.team, allowed: true }))).toBe("not_found");
    await t.mutation(i.admin.allowCustomKey, { token: boss.token, team: a.team, allowed: true });
    await t.mutation(i.teams.setCustomKey, { token: a.token, team: a.team, key });
    expect(JSON.stringify(await t.query(i.teams.get, { token: a.token, team: a.team }))).not.toContain(key);
    expect(JSON.stringify(await t.run((c) => c.db.query("teams").collect()))).not.toContain(key);
    await hire(t, "ann@example.com");
    const r = runArgs(a.token, a.team, "mac");
    await t.mutation(i.runs.create, r);
    const { lease } = await t.mutation(i.runs.take, { token: a.token, team: a.team, uuid: r.uuid }), hold = { by: { lease }, run: r.uuid, model: "claude-opus-5-5", estimate: 1000, pastLimit: false };
    expect(await t.mutation(i.credits.reserve, { ...hold, ref: "1" })).toEqual({ ok: true, key, own: true });
    await t.mutation(i.credits.settle, { ref: "1", model: "claude-opus-5-5", usage: { input: 1000, output: 0, cacheRead: 0, cacheWrite: 0 } });
    expect(await t.query(i.credits.balance, { token: a.token, team: a.team })).toEqual({ balance: 0, held: 0 });
    await t.mutation(i.admin.allowCustomKey, { token: boss.token, team: a.team, allowed: false });
    expect(await t.mutation(i.credits.reserve, { ...hold, ref: "2" })).toEqual({ ok: false, reason: "credit" }); // back to credits at once
  });
  test("staff choose the models, and teams they allow may choose their own", async () => {
    const t = start();
    const a = await join(t, "ann@example.com"), boss = await join(t, "boss@climbos.test", "Boss");
    const all = (id: string) => ({ people: id, prepare: id, visitors: id, report: id }), see = async () => { const r = await t.query(i.teams.get, { token: a.token, team: a.team }); return [r.models, r.ownModels, r.use.visitors]; };
    const ann = (await t.query(i.teams.get, { token: a.token, team: a.team })).people[0]!.id, mine = { token: a.token, team: a.team, use: all("claude-haiku-5-5") };
    expect(await see()).toEqual([false, false, "claude-opus-5-5"]);
    expect(await code(t.query(i.models.get, { token: a.token }))).toBe("not_found");
    expect(await code(t.mutation(i.models.set, { token: a.token, use: all("claude-haiku-5-5") }))).toBe("not_found");
    expect(await code(t.mutation(i.models.setForTeam, mine))).toBe("forbidden");
    expect(await code(t.mutation(i.models.set, { token: boss.token, use: all("gpt") }))).toBe("invalid");
    await t.mutation(i.models.set, { token: boss.token, use: all("claude-sonnet-5-5") });
    expect(await see()).toEqual([false, false, "claude-sonnet-5-5"]);
    await t.mutation(i.admin.allowCustomKey, { token: boss.token, user: ann, allowed: true });
    await t.mutation(i.models.setForTeam, mine); expect(await see()).toEqual([true, true, "claude-haiku-5-5"]);
    await t.mutation(i.models.setForTeam, { ...mine, use: null }); expect(await see()).toEqual([true, false, "claude-sonnet-5-5"]);
    await t.mutation(i.models.setForTeam, mine);
    await t.mutation(i.admin.allowCustomKey, { token: boss.token, user: ann, allowed: false });
    expect(await see()).toEqual([false, false, "claude-sonnet-5-5"]);
    later(11 * 60_000); expect(await code(t.mutation(i.models.set, { token: boss.token, use: all("claude-opus-5-5") }))).toBe("prove");
  });
  test("the Mac app is only for staff", async () => {
    const t = start(), a = await join(t, "ann@example.com");
    await join(t, "boss@climbos.test", "Boss");
    const signIn = (email: string) => enter(t, email, PASSWORD, "mac");
    expect(await signIn("ann@example.com")).toMatchObject({ ok: false, message: expect.stringContaining("only for climbOS admins") });
    expect(await code(t.mutation(i.runs.create, runArgs(a.token, a.team, "mac")))).toBe("forbidden");
    const boss = await signIn("boss@climbos.test"); if (!boss.ok) throw new Error(boss.message);
    expect(await t.query(i.auth.me, { token: boss.token })).toMatchObject({ stage: "second" });
    await t.run(async (c) => { const u = await c.db.query("users").withIndex("by_email", (q) => q.eq("email", "boss@climbos.test")).unique(); await c.db.patch(u!._id, { staff: false }); });
    expect(await code(t.query(i.auth.me, { token: boss.token }))).toBe("signed_out"); // the day someone leaves, their Mac stops working
  });
});

describe("credit", () => {
  const usage = { input: 100_000, output: 10_000, cacheRead: 0, cacheWrite: 0 }; // $0.60 on Opus, so $0.90 of credit
  async function macRun(t: T, dollars: number, limit = 20 * DOLLAR) {
    const a = await join(t, "ann@example.com");
    if (dollars) await credit(t, a.team, dollars);
    await hire(t, "ann@example.com");
    const r = { ...runArgs(a.token, a.team, "mac"), source: "chat" as const, limit }; // a chat app's test may start without credit
    await t.mutation(i.runs.create, r);
    const { lease } = await t.mutation(i.runs.take, { token: a.token, team: a.team, uuid: r.uuid });
    const reserve = (ref: string, estimate = 600_000, pastLimit = false) =>
      t.mutation(i.credits.reserve, { by: { lease }, run: r.uuid, ref, model: "claude-opus-5-5", estimate, pastLimit });
    return { a, r, reserve, balance: () => t.query(i.credits.balance, { token: a.token, team: a.team }) };
  }
  test("climbOS's key is sealed, staff-only and pays when an admin says so", async () => {
    const t = start(), a = await join(t, "ann@example.com"), boss = await join(t, "boss@climbos.test", "Boss"), key = `sk-ant-${"k".repeat(30)}WXYZ`;
    expect(await code(t.mutation(i.models.setKey, { token: a.token, key }))).toBe("not_found");
    expect(await code(t.query(i.models.account, { token: a.token }))).toBe("not_found");
    await t.mutation(i.models.setKey, { token: boss.token, key });
    expect(await t.query(i.models.account, { token: boss.token })).toMatchObject({ key: { tail: "WXYZ" }, monthLimit: 100 * DOLLAR, spent: 0, held: 0 });
    expect(await t.run(async (c) => JSON.stringify([await c.db.query("settings").collect(), await c.db.query("log").collect()]))).not.toContain(key);
    expect(await code(t.mutation(i.runs.create, runArgs(a.token, a.team)))).toBe("credit");
    await t.mutation(i.admin.payFor, { token: boss.token, team: a.team, on: true });
    expect(await t.query(i.teams.get, { token: a.token, team: a.team })).toMatchObject({ pays: "climbos" });
    const r = runArgs(a.token, a.team); await t.mutation(i.runs.create, r);
    const lease = (await t.mutation(i.runs.claim, {}))!.lease;
    const hold = (ref: string, estimate = 600_000) => t.mutation(i.credits.reserve, { by: { lease }, run: r.uuid, ref, model: "claude-opus-5-5", estimate, pastLimit: false, job: "visitors" });
    expect(await hold("1")).toEqual({ ok: true, key, own: false });
    expect(await t.query(i.models.account, { token: boss.token })).toMatchObject({ spent: 0, held: 600_000 });
    expect(await t.mutation(i.credits.settle, { ref: "1", model: "claude-opus-5-5", usage })).toEqual({ charged: 600_000, total: 600_000 });
    expect(await t.query(i.models.account, { token: boss.token })).toMatchObject({ spent: 600_000, held: 0 });
    expect(await t.query(i.credits.balance, { token: a.token, team: a.team })).toMatchObject({ balance: 0, held: 0 });
    // The customer never sees what Anthropic charged; an admin does.
    expect((await t.query(i.runs.list, { token: a.token, team: a.team }))[0]).toMatchObject({ cost: null, house: true });
    expect(await t.query(i.admin.overview, { token: boss.token })).toMatchObject({ jobs: { visitors: { cost: 600_000, calls: 1 } }, free: 600_000, teams: [{ cost: 600_000 }] });
    await t.mutation(i.admin.payFor, { token: boss.token, team: a.team, on: false });
    expect(await hold("2")).toEqual({ ok: false, reason: "credit" });
    const ann = (await t.run((c) => c.db.query("users").withIndex("by_email", (q) => q.eq("email", "ann@example.com")).unique()))!._id;
    await t.mutation(i.admin.payFor, { token: boss.token, user: ann, on: true });
    expect((await hold("3")).ok).toBe(true);
  });
  /** Staff again after a month away. */
  async function signedIn(t: T, secret: string) { const r = await enter(t, "boss@climbos.test"); if (!r.ok) throw new Error(r.message); await t.mutation(i.auth.checkSecond, { token: r.token, code: await totpAt(secret, Math.floor(Date.now() / 30_000)) }); return r.token; }
  test("the month's limit stops calls and new tests, and the next month starts over", async () => {
    const t = start(), a = await join(t, "ann@example.com"), boss = await join(t, "boss@climbos.test", "Boss");
    await credit(t, a.team, 20); await t.mutation(i.models.setMonthLimit, { token: boss.token, dollars: 1 });
    expect(await code(t.mutation(i.models.setMonthLimit, { token: boss.token, dollars: 0 }))).toBe("invalid");
    const r = runArgs(a.token, a.team); await t.mutation(i.runs.create, r);
    const lease = (await t.mutation(i.runs.claim, {}))!.lease;
    const hold = (ref: string, estimate: number) => t.mutation(i.credits.reserve, { by: { lease }, run: r.uuid, ref, model: "claude-opus-5-5", estimate, pastLimit: true });
    expect((await hold("1", 600_000)).ok).toBe(true);
    expect(await hold("2", 600_000)).toEqual({ ok: false, reason: "month" });
    expect((await hold("3", 400_000)).ok).toBe(true);
    expect(await code(t.mutation(i.runs.create, runArgs(a.token, a.team)))).toBe("month");
    await t.mutation(i.credits.settle, { ref: "3", model: "claude-opus-5-5", usage: null });
    expect(await t.query(i.models.account, { token: boss.token })).toMatchObject({ held: 600_000 });
    await t.mutation(i.credits.settle, { ref: "1", model: "claude-opus-5-5", usage: { ...usage, input: 200_000 } });
    expect(await code(t.mutation(i.runs.create, runArgs(a.token, a.team)))).toBe("month");
    later(32 * 86_400_000);
    expect((await t.query(i.models.account, { token: await signedIn(t, boss.secret) })).spent).toBe(0);
  });
  test("holds money, then charges the real cost once", async () => {
    const t = start(), x = await macRun(t, 5);
    expect(await x.reserve("1", 1_000_000)).toEqual({ ok: true, key: null, own: false });
    expect(await x.balance()).toEqual({ balance: 5 * DOLLAR, held: 1.5 * DOLLAR });
    await t.mutation(i.credits.settle, { ref: "1", model: "claude-opus-5-5", usage });
    await t.mutation(i.credits.settle, { ref: "1", model: "claude-opus-5-5", usage });
    expect(await x.balance()).toEqual({ balance: 4_100_000, held: 0 });
    expect(await code(x.reserve("1"))).toBe("invalid"); // a ref is good for one call
  });
  test("no credit, no call", async () => {
    const t = start(), x = await macRun(t, 0);
    expect(await x.reserve("1", 1)).toEqual({ ok: false, reason: "credit" });
  });
  test("two calls can't spend the same dollar", async () => {
    const t = start(), x = await macRun(t, 1);
    const both = await Promise.all([x.reserve("1"), x.reserve("2")]);
    expect(both.filter((r) => r.ok)).toHaveLength(1);
  });
  test("the test's own limit pauses it, and the report may pass it", async () => {
    const t = start(), x = await macRun(t, 5, DOLLAR);
    expect((await x.reserve("1")).ok).toBe(true);
    await t.mutation(i.credits.settle, { ref: "1", model: "claude-opus-5-5", usage });
    expect(await x.reserve("2")).toEqual({ ok: false, reason: "limit" });
    expect((await x.reserve("3", 600_000, true)).ok).toBe(true);
  });
  test("a call that never came back frees its hold", async () => {
    const t = start(), x = await macRun(t, 5);
    await x.reserve("1");
    later(36 * 60_000);
    await t.mutation(i.credits.expireHolds, {});
    expect(await x.balance()).toEqual({ balance: 5 * DOLLAR, held: 0 });
  });
  test("Polar orders and refunds", async () => {
    const t = start(), a = await join(t, "ann@example.com");
    const post = async (type: string, data: object, secret = SECRET) => {
      const body = JSON.stringify({ type, data }), at = Math.floor(Date.now() / 1000);
      return (await t.fetch("/polar", { method: "POST", body, headers: { "webhook-id": "e1", "webhook-timestamp": String(at), "webhook-signature": await signWebhook(secret, "e1", at, body) } })).status;
    };
    const order = { id: "o1", product_id: "prod_5", paid: true, net_amount: 500, refunded_amount: 0, metadata: { team: a.team } };
    const balance = async () => (await t.query(i.credits.balance, { token: a.token, team: a.team })).balance;
    expect(await post("order.paid", order, `whsec_${btoa("wrong")}`)).toBe(401);
    expect(await balance()).toBe(0);
    for (let n = 0; n < 3; n++) expect(await post("order.paid", order)).toBe(200);
    expect(await balance()).toBe(5 * DOLLAR);
    await post("order.refunded", { ...order, refunded_amount: 250 });
    await post("order.refunded", { ...order, refunded_amount: 250 });
    expect(await balance()).toBe(2.5 * DOLLAR);
    await post("order.refunded", { ...order, refunded_amount: 500 });
    expect(await balance()).toBe(0);
    await post("order.paid", { ...order, id: "o2", product_id: "other" });
    expect(await balance()).toBe(0);
  });
  test("the books add up", async () => {
    const t = start(), x = await macRun(t, 5);
    await x.reserve("1");
    await t.mutation(i.credits.settle, { ref: "1", model: "claude-opus-5-5", usage });
    await t.mutation(i.credits.check, { team: x.a.team, cursor: null, sum: 0, until: Date.now() });
    expect((await t.run((c) => c.db.query("audit").collect())).filter((n) => n.what.startsWith("The balance"))).toEqual([]);
  });
});

describe("tests in the cloud", () => {
  test("one runner at a time, commands, finish", async () => {
    const t = start(), a = await join(t, "ann@example.com");
    expect(await code(t.mutation(i.runs.create, runArgs(a.token, a.team)))).toBe("credit");
    await credit(t, a.team, 5);
    const r = runArgs(a.token, a.team);
    await t.mutation(i.runs.create, { ...r, key: "same" });
    expect(await t.mutation(i.runs.create, { ...runArgs(a.token, a.team), key: "same" })).toMatchObject({ uuid: r.uuid });
    const job = (await t.mutation(i.runs.claim, {}))!;
    expect(job.uuid).toBe(r.uuid);
    expect(await t.mutation(i.runs.claim, {})).toBeNull();
    const by = { lease: job.lease };
    expect(await code(t.mutation(i.runs.save, { uuid: r.uuid, by: { lease: "other" }, visits: [] }))).toBe("lost_lease");
    await t.mutation(i.runs.control, { token: a.token, team: a.team, uuid: r.uuid, command: "pause" });
    expect(await t.mutation(i.runs.beat, { uuid: r.uuid, lease: job.lease })).toMatchObject({ command: "pause" });
    expect(await t.mutation(i.runs.beat, { uuid: r.uuid, lease: job.lease })).toMatchObject({ command: null });
    await t.mutation(i.runs.save, { uuid: r.uuid, by, visits: [{ visit: "V01", body: "{}" }], done: 1 });
    later(61_000); // the runner went silent
    const second = (await t.mutation(i.runs.claim, {}))!;
    expect(second.visits).toHaveLength(1);
    expect(await code(t.mutation(i.runs.beat, { uuid: r.uuid, lease: job.lease }))).toBe("lost_lease");
    await t.mutation(i.runs.save, { uuid: r.uuid, by: { lease: second.lease }, visits: [], status: "finished", score: 84, headline: "Good" });
    expect(await t.query(i.runs.get, { token: a.token, team: a.team, uuid: r.uuid })).toMatchObject({ status: "finished", score: 84 });
  });
  test("a test on a Mac: only its person may take it, it obeys the web, and it survives a Mac that goes to sleep", async () => {
    const t = start(), a = await join(t, "ann@example.com"), b = await join(t, "bob@example.com");
    await credit(t, a.team, 5);
    await hire(t, "ann@example.com");
    const r = runArgs(a.token, a.team, "mac"), at = { token: a.token, team: a.team, uuid: r.uuid };
    await t.mutation(i.runs.create, r);
    expect(await t.mutation(i.runs.claim, {})).toBeNull(); // a server never plays it
    expect(await code(t.mutation(i.runs.take, { ...at, token: b.token, team: b.team }))).toBe("not_found");
    const job = await t.mutation(i.runs.take, at), by = { lease: job.lease };
    expect(await code(t.mutation(i.runs.take, at))).toBe("invalid"); // one Mac at a time
    await t.mutation(i.runs.save, { uuid: r.uuid, by, visits: [{ visit: "V01", body: "{}" }], done: 1 });
    expect(await t.query(i.runs.get, at)).toMatchObject({ status: "running", done: 1, place: "mac", mine: true, held: true });
    await t.mutation(i.runs.control, { ...at, command: "pause", limit: 3 * DOLLAR });
    expect(await t.mutation(i.runs.beat, { uuid: r.uuid, lease: job.lease })).toMatchObject({ command: "pause", limit: 3 * DOLLAR });
    later(10 * 60_000);
    expect(await t.query(i.runs.get, at)).toMatchObject({ held: false });
    const again = await t.mutation(i.runs.take, at);
    expect(again.visits).toHaveLength(1);
    expect(await code(t.mutation(i.runs.save, { uuid: r.uuid, by, visits: [] }))).toBe("lost_lease");
    later(25 * 60 * 60_000);
    await t.mutation(i.crons.sweep, {});
    expect(await t.query(i.runs.get, at)).toMatchObject({ status: "interrupted" });
  });
  test("a deleted test stops and is gone from the list", async () => {
    const t = start(), a = await join(t, "ann@example.com");
    await credit(t, a.team, 5);
    const r = runArgs(a.token, a.team);
    await t.mutation(i.runs.create, r);
    const job = (await t.mutation(i.runs.claim, {}))!;
    await t.mutation(i.runs.remove, { token: a.token, team: a.team, uuid: r.uuid });
    expect(await t.mutation(i.runs.beat, { uuid: r.uuid, lease: job.lease })).toMatchObject({ command: "cancel" });
    expect(await t.query(i.runs.list, { token: a.token, team: a.team })).toEqual([]);
  });
});

describe("outsiders", () => {
  test("another team can't read or change anything", async () => {
    const t = start(), a = await join(t, "ann@example.com"), b = await join(t, "eve@example.com", "Eve");
    await credit(t, a.team, 5);
    const r = runArgs(a.token, a.team);
    await t.mutation(i.runs.create, r);
    const at = { token: b.token, team: a.team };
    for (const reply of [
      () => t.query(i.runs.list, at), () => t.query(i.runs.get, { ...at, uuid: r.uuid }), () => t.query(i.runs.get, { token: b.token, team: b.team, uuid: r.uuid }),
      () => t.query(i.runs.image, { token: b.token, team: b.team, uuid: r.uuid, name: "V01-00.jpg" }), () => t.mutation(i.runs.control, { token: b.token, team: b.team, uuid: r.uuid, command: "cancel" }),
      () => t.mutation(i.runs.remove, { token: b.token, team: b.team, uuid: r.uuid }), () => t.query(i.runs.sets, at),
      () => t.mutation(i.runs.saveSet, { ...at, id: "x", name: "x", people: "[]", count: 0 }), () => t.query(i.credits.history, at), () => t.query(i.teams.history, at), () => t.query(i.keys.list, at), () => t.query(i.hooks.list, at),
      () => t.mutation(i.shares.create, { token: b.token, team: b.team, uuid: r.uuid }), () => t.mutation(i.teams.setBranding, { ...at, on: true, company: "x", color: "#000000", website: "", footer: "" }),
      () => t.query(i.admin.search, { token: b.token, text: "" }), () => t.query(i.admin.overview, { token: b.token }),
    ]) expect(await code(reply())).toBe("not_found");
    expect(await code(t.mutation(i.runs.create, { ...runArgs(b.token, b.team), uuid: r.uuid }))).toBe("taken");
  });
  test("API keys keep to their permissions and team", async () => {
    const t = start(), a = await join(t, "ann@example.com"), b = await join(t, "eve@example.com", "Eve");
    const { key } = await t.mutation(i.keys.create, { token: a.token, team: a.team, name: "k", scopes: ["runs:read"] });
    expect(await t.query(i.keys.whoami, { token: key })).toMatchObject({ team: a.team });
    expect(await t.query(i.runs.list, { token: key, team: null })).toEqual([]);
    expect(await code(t.mutation(i.runs.create, runArgs(key, null)))).toBe("forbidden");
    expect(await code(t.query(i.runs.list, { token: key, team: b.team }))).toBe("not_found");
    expect(await code(t.query(i.teams.get, { token: key, team: a.team }))).toBe("signed_out"); // account pages are for people
    const { keys } = await t.query(i.keys.list, { token: a.token, team: a.team });
    await t.mutation(i.keys.remove, { token: a.token, team: a.team, id: keys[0]!.id });
    expect(await code(t.query(i.runs.list, { token: key, team: null }))).toBe("signed_out");
  });
  test("shared links: white label, own address only, revocable", async () => {
    const t = start(), a = await join(t, "ann@example.com"), b = await join(t, "eve@example.com", "Eve");
    await hire(t, "ann@example.com");
    await credit(t, a.team, 5);
    const r = runArgs(a.token, a.team), at = { token: a.token, team: a.team };
    await t.mutation(i.runs.create, r);
    await t.mutation(i.runs.save, { uuid: r.uuid, by: { lease: (await t.mutation(i.runs.claim, {}))!.lease }, visits: [], status: "finished" });
    const { share } = await t.mutation(i.shares.create, { ...at, uuid: r.uuid });
    await t.mutation(i.teams.setBranding, { ...at, on: true, company: "Acme", color: "#112233", website: "", footer: "" });
    const seen = await t.query(i.shares.view, { share, host: null });
    expect(seen).toMatchObject({ brand: { company: "Acme" } });
    expect(seen).not.toHaveProperty("charged");
    await t.mutation(i.teams.setDomain, { token: b.token, team: b.team, host: "reports.eve.com" });
    expect(await t.query(i.shares.host, { host: "reports.eve.com" })).toBe(false);
    await t.mutation(i.teams.markDomain, { token: b.token, team: b.team, host: "reports.eve.com", verified: true });
    expect(await t.query(i.shares.view, { share, host: "reports.eve.com" })).toBeNull();
    expect(await code(t.mutation(i.teams.setDomain, { ...at, host: "reports.eve.com" }))).toBe("taken");
    await t.mutation(i.shares.remove, { ...at, uuid: r.uuid });
    expect(await t.query(i.shares.view, { share, host: null })).toBeNull();
  });
  test("connected apps: PKCE, rotation, reuse ends the connection", async () => {
    const t = start(), a = await join(t, "ann@example.com");
    const redirect = "http://127.0.0.1:5000/cb", verifier = b64url(bytes(32));
    const challenge = b64url(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier))));
    expect(await code(t.mutation(i.keys.register, { name: "x", redirects: ["http://evil.com/cb"], ip: "1" }))).toBe("invalid_redirect_uri");
    expect(await code(t.mutation(i.keys.register, { name: "x", redirects: ["javascript:alert(1)"], ip: "1" }))).toBe("invalid_redirect_uri");
    const { client } = await t.mutation(i.keys.register, { name: "Chat", redirects: ["http://127.0.0.1/cb"], ip: "1" });
    const ask = { token: a.token, team: a.team, client, challenge, scopes: ["runs:read" as const] };
    expect(await code(t.mutation(i.keys.approve, { ...ask, redirect: "https://evil.com/cb" }))).toBe("invalid_redirect_uri");
    const { code: secret } = await t.mutation(i.keys.approve, { ...ask, redirect });
    expect((await t.mutation(i.keys.exchange, { kind: "code", secret, client, redirect, verifier: "wrong" })).ok).toBe(false);
    const { code: good } = await t.mutation(i.keys.approve, { ...ask, redirect });
    const first = await t.mutation(i.keys.exchange, { kind: "code", secret: good, client, redirect, verifier });
    if (!first.ok) throw new Error();
    expect(await t.query(i.runs.list, { token: first.access, team: null })).toEqual([]);
    const second = await t.mutation(i.keys.exchange, { kind: "refresh", secret: first.refresh, client });
    if (!second.ok) throw new Error();
    expect((await t.mutation(i.keys.exchange, { kind: "refresh", secret: first.refresh, client })).ok).toBe(false);
    expect(await code(t.query(i.runs.list, { token: second.access, team: null }))).toBe("signed_out");
  });
  test("the service door", async () => {
    const t = start();
    const post = async (path: string, secret: string, body: object) => { const r = await t.fetch(path, { method: "POST", headers: { authorization: `Bearer ${secret}` }, body: JSON.stringify(body) }); return [r.status, (await r.json()).error?.code]; };
    expect(await post("/rpc/web", "wrong", { fn: "auth.start", args: {} })).toEqual([401, "unauthorized"]);
    expect(await post("/rpc/runner", "web", { fn: "runs.claim", args: {} })).toEqual([401, "unauthorized"]);
    expect(await post("/rpc/web", "web", { fn: "runs.claim", args: {} })).toEqual([404, "unknown"]);
    expect(await post("/rpc/web", "web", { fn: "constructor", args: {} })).toEqual([404, "unknown"]);
    expect(await post("/rpc/web", "web", { fn: "auth.me", args: { token: "x" } })).toEqual([400, "signed_out"]);
    expect(await post("/rpc/runner", "runner", { fn: "runs.claim", args: {} })).toEqual([200, undefined]);
  });
});

describe("webhooks", () => {
  test("a finished test is announced, signed, and tried again after a failure", async () => {
    const t = start(), a = await join(t, "ann@example.com");
    for (const url of ["http://example.com", "https://127.0.0.1/x", "https://example.com:8443/", "https://me@example.com/", "https://box.local/"])
      expect(await code(t.mutation(i.hooks.add, { token: a.token, team: a.team, url, events: ["run.finished"] }))).toBe("invalid");
    const { secret } = await t.mutation(i.hooks.add, { token: a.token, team: a.team, url: "https://example.com/hook", events: ["run.finished"] });
    const { announce } = await import("../convex/hooks");
    const sent: { url: string; init: RequestInit }[] = [];
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => { sent.push({ url, init }); return new Response(null, { status: sent.length === 1 ? 500 : 200 }); });
    try {
      await t.run(async (c) => {
        await announce(c as never, a.team, "run.failed", { id: "not asked for" });
        await announce(c as never, a.team, "run.finished", { id: "r1" });
      });
      const [d, ...more] = await t.run(async (c) => c.db.query("deliveries").collect());
      expect(more).toHaveLength(0);
      const state = async () => (await t.query(i.hooks.list, { token: a.token, team: a.team }))[0]!.last;
      await vi.waitFor(async () => expect(await state()).toMatchObject({ status: "waiting", answer: "HTTP 500" })); // sent by the scheduler
      await t.action(i.hooks.deliver, { id: d!._id });
      expect(await state()).toMatchObject({ status: "sent", answer: "HTTP 200" });
      await t.action(i.hooks.deliver, { id: d!._id }); // already sent
      expect(sent).toHaveLength(2);
      const h = sent[1]!.init.headers as Record<string, string>, body = sent[1]!.init.body as string;
      expect(JSON.parse(body)).toMatchObject({ type: "run.finished", data: { id: "r1" } });
      expect(h["webhook-signature"]).toBe(await signWebhook(secret, h["webhook-id"]!, Number(h["webhook-timestamp"]), body));
    } finally { vi.unstubAllGlobals(); }
  });
});

describe("websites someone signed in to", () => {
  const state = JSON.stringify({ cookies: [{ name: "session", value: "very-secret" }], origins: [] });
  async function two() {
    const t = start(), a = await join(t, "ann@example.com"), b = await join(t, "bo@example.com", "Bo");
    await credit(t, a.team, 5);
    const { _id } = (await t.run(async (c) => (await c.db.query("users").collect()).find((u) => u.email === "bo@example.com")))!;
    await t.run(async (c) => { await c.db.insert("members", { team: a.team, user: _id, role: "admin", joinedAt: Date.now() }); });
    await t.mutation(i.signIns.save, { token: a.token, team: a.team, host: "example.com", state });
    return { t, a, b, bo: _id };
  }
  test("is sealed, private to the person, and reaches only their own test", async () => {
    const { t, a, b } = await two();
    const row = (await t.run(async (c) => await c.db.query("signIns").first()))!;
    expect(row.sealed).not.toContain("very-secret");
    expect(await t.query(i.signIns.list, { token: a.token, team: a.team })).toEqual([{ host: "example.com", savedAt: row.savedAt }]);
    expect(await t.query(i.signIns.list, { token: b.token, team: a.team })).toEqual([]);
    expect(await code(t.mutation(i.runs.create, { ...runArgs(b.token, a.team), signedIn: true }))).toBe("invalid");
    expect(await code(t.mutation(i.runs.create, { ...runArgs(a.token, a.team), host: "other.com", signedIn: true }))).toBe("invalid");
    await t.mutation(i.runs.create, { ...runArgs(b.token, a.team) });
    expect((await t.mutation(i.runs.claim, {}))!.signIn).toBeNull();
    later(1000);
    await t.mutation(i.runs.create, { ...runArgs(a.token, a.team), signedIn: true });
    expect((await t.mutation(i.runs.claim, {}))!.signIn).toBe(state);
  });
  test("an API key can’t use it", async () => {
    const { t, a } = await two(), { key } = await t.mutation(i.keys.create, { token: a.token, team: a.team, name: "k", scopes: ["runs:read", "runs:write"] });
    expect(await code(t.mutation(i.runs.create, { ...runArgs(key, null), signedIn: true }))).toBe("invalid");
    expect(await code(t.query(i.signIns.list, { token: key, team: a.team }))).toBe("signed_out");
  });
  test("goes when it is removed, when it is old, and when the person leaves", async () => {
    const { t, a, b, bo } = await two(), left = async () => (await t.run(async (c) => (await c.db.query("signIns").collect()).length));
    await t.mutation(i.runs.create, { ...runArgs(a.token, a.team), signedIn: true });
    await t.mutation(i.signIns.remove, { token: a.token, team: a.team, host: "example.com" });
    expect((await t.mutation(i.runs.claim, {}))!.signIn).toBeNull();
    await t.mutation(i.signIns.save, { token: b.token, team: a.team, host: "example.com", state });
    expect(await left()).toBe(1);
    await t.mutation(i.teams.remove, { token: a.token, team: a.team, user: bo });
    expect(await left()).toBe(0);
    await t.mutation(i.signIns.save, { token: a.token, team: a.team, host: "example.com", state });
    later(91 * 86_400_000);
    await t.mutation(i.crons.sweep, {});
    expect(await left()).toBe(0);
  });
});

test("spending lists each action once, in credit for customers and at Anthropic's cost for staff", async () => {
  const t = start();
  const a = await join(t, "ann@example.com");
  await credit(t, a.team, 10);
  const act = { id: "act-1", label: "Created 5 visitors", kind: "visitors" }, usage = { input: 200_000, output: 10_000, cacheRead: 0, cacheWrite: 0 };
  for (const ref of ["s1", "s2"]) {
    expect((await t.mutation(i.credits.reserve, { by: { token: a.token, team: a.team, act }, run: null, ref, model: "claude-haiku-5-5", estimate: 1000, pastLimit: false })).ok).toBe(true);
    await t.mutation(i.credits.settle, { ref, model: "claude-haiku-5-5", usage });
  }
  const one = cost("claude-haiku-5-5", usage), range = { token: a.token, team: a.team, from: now - 1000, to: now + 1000 };
  const seen = await t.query(i.spending.list, range);
  expect(seen.staff).toBe(false);
  expect(seen.lines.find((l) => l.kind === "visitors")).toMatchObject({ label: "Created 5 visitors", by: "Ann Lee", calls: 2, amount: 2 * charge(one), real: false });
  expect(seen.lines.find((l) => l.kind === "credit")).toMatchObject({ amount: 10 * DOLLAR });
  await hire(t, "ann@example.com");
  expect((await t.query(i.spending.list, range)).lines.find((l) => l.kind === "visitors")).toMatchObject({ amount: 2 * one, real: true });
  expect(await code(t.query(i.spending.list, { ...range, from: now - 500 * 86_400_000 }))).toBe("invalid");
  const b = await join(t, "bob@example.com", "Bob Ray");
  expect(await code(t.query(i.spending.list, { ...range, token: b.token }))).toBe("not_found");
});
