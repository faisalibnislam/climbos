// Two-factor authentication is a choice. Nobody has to turn it on, whoever does is asked for it, and without it a sensitive change still asks who is there.
import { convexTest } from "convex-test";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { internal as i } from "../convex/_generated/api";
import type { Id } from "../convex/_generated/dataModel";
import { b64url, DAY, MINUTE, totpAt } from "../convex/lib";
import schema from "../convex/schema";

const modules = import.meta.glob("../convex/**/*.ts"), PASSWORD = "three plain copper spoons", ANN = "ann@example.com";
const make = () => convexTest(schema, modules);
type T = ReturnType<typeof make>;
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(1_800_000_000_000); delete process.env.OWNER_EMAILS;
  Object.assign(process.env, { MAIL: "off", SEAL_KEY: b64url(new Uint8Array(32).fill(7)), WEB_SECRET: "web", STAFF_EMAILS: "boss@climbos.test" });
});
const later = (ms: number) => vi.setSystemTime(Date.now() + ms), at = { client: "web" as const, device: "Test" };
const code = async (reply: Promise<unknown>) => reply.then(() => "ok", (e) => { const d = e.data; return (typeof d === "string" ? JSON.parse(d) : d)?.code ?? /"code":"(\w+)"/.exec(String(e))?.[1] ?? String(e); });
const mails = (t: T, to = ANN) => t.run(async (c) => (await c.db.query("outbox").collect()).filter((m) => m.to === to).map((m) => m.subject));
const mailed = async (t: T, to = ANN) => (await mails(t, to)).filter((s) => /^\d{6}/.test(s)).at(-1)!.slice(0, 6);
const user = (t: T, email = ANN) => t.run(async (c) => (await c.db.query("users").withIndex("by_email", (q) => q.eq("email", email)).unique())!);
const sessionsOf = (t: T, id: Id<"users">) => t.run((c) => c.db.query("sessions").withIndex("by_user", (q) => q.eq("user", id)).collect());
/** An invitation to a team that is there already. */
async function invited(t: T, email = ANN) {
  return await t.run(async (c) => {
    const { createTeam } = await import("../convex/teams"), owner = await c.db.insert("users", { email: `owner-of-${email}`, name: "Olga", staff: false, recovery: [], createdAt: 1 }), team = await createTeam(c, owner, "Tea");
    await c.db.insert("invites", { team, email, role: "member", invitedBy: owner, createdAt: 1, expiresAt: Date.now() + DAY } as never);
    return team;
  });
}
async function choose(t: T, email = ANN, password = PASSWORD) {
  await t.mutation(i.auth.start, { email, ip: "1" });
  const r = await t.action(i.auth.choose, { email, code: await mailed(t, email), password, ip: "1", ...at });
  if (!r.ok) throw new Error(r.message);
  return r;
}
const enter = async (t: T, password = PASSWORD) => await t.action(i.auth.enter, { email: ANN, password, ip: "1", ...at });
/** Someone who joined and never heard of an authenticator. */
async function join(t: T) { await invited(t); const { token } = await choose(t); await t.mutation(i.auth.finish, { token, name: "Ann Lee" }); return token; }
const codeNow = (secret: string) => totpAt(secret, Math.floor(Date.now() / 30_000));
async function turnOn(t: T, token: string) {
  const { secret } = await t.mutation(i.auth.beginTotp, { token }), r = await t.mutation(i.auth.confirmTotp, { token, code: await codeNow(secret) });
  if (!r.ok) throw new Error(r.message);
  return { secret, recovery: r.recovery };
}

describe("without two-factor", () => {
  test("a new person gives a name and is in, in the team that invited them", async () => {
    const t = make(), team = await invited(t), r = await choose(t);
    expect(r.stage).toBe("setup");
    expect(await code(t.query(i.teams.get, { token: r.token, team }))).toBe("second_step");
    expect(await code(t.mutation(i.auth.finish, { token: r.token, name: "  " }))).toBe("invalid");
    await t.mutation(i.auth.finish, { token: r.token, name: "Ann Lee" });
    expect(await t.query(i.auth.me, { token: r.token })).toMatchObject({ stage: "full", name: "Ann Lee", team, twoFactor: false, hasPassword: true });
    expect((await user(t)).totp).toBeUndefined();
  });
  test("signing in again takes the password alone, or Google alone", async () => {
    const t = make(); await join(t);
    const r = await enter(t); expect(r).toMatchObject({ ok: true, stage: "full" });
    if (r.ok) expect((await t.query(i.auth.me, { token: r.token })).stage).toBe("full");
    const g = await t.mutation(i.auth.google, { email: ANN, ip: "1", ...at }); expect(g).toMatchObject({ ok: true, stage: "full" });
    expect((await enter(t, "wrong wrong wrong")).ok).toBe(false);
    // The session lasts as long as any other, not the half hour of an unfinished one.
    later(20 * DAY); if (r.ok) expect((await t.query(i.auth.me, { token: r.token })).stage).toBe("full");
  });
  test("applies to climbOS's own staff too", async () => {
    const t = make(), { token } = await choose(t, "boss@climbos.test"); await t.mutation(i.auth.finish, { token, name: "Bo" });
    expect(await t.query(i.auth.me, { token })).toMatchObject({ stage: "full", staff: true, twoFactor: false });
  });
  test("a sensitive change asks for the password again after ten minutes", async () => {
    const t = make(), token = await join(t), change = () => code(t.action(i.auth.changePassword, { token, password: "nine yellow wooden doors" }));
    later(11 * MINUTE); expect(await change()).toBe("prove");
    expect(await t.action(i.auth.proveByPassword, { token, password: "wrong wrong wrong" })).toMatchObject({ ok: false }); expect(await change()).toBe("prove");
    expect(await t.action(i.auth.proveByPassword, { token, password: PASSWORD })).toEqual({ ok: true }); expect(await change()).toBe("ok");
  });
  test("someone who only uses Google confirms with a code by email, which is good for nothing else", async () => {
    const t = make(); await invited(t);
    const g = await t.mutation(i.auth.google, { email: ANN, ip: "1", ...at }); if (!g.ok) throw new Error("no"); const { token } = g;
    await t.mutation(i.auth.finish, { token, name: "Ann Lee" }); expect(await t.query(i.auth.me, { token })).toMatchObject({ hasPassword: false });
    later(11 * MINUTE); expect(await code(t.action(i.auth.proveByPassword, { token, password: PASSWORD }))).toBe("invalid");
    await t.mutation(i.auth.sendProof, { token }); const sent = await mailed(t);
    expect((await t.action(i.auth.choose, { email: ANN, code: sent, password: PASSWORD, ip: "1", ...at })).ok).toBe(false);
    expect((await t.mutation(i.auth.proveByCode, { token, code: sent === "000000" ? "111111" : "000000" })).ok).toBe(false);
    expect(await code(t.mutation(i.auth.beginTotp, { token }))).toBe("prove");
    expect(await t.mutation(i.auth.proveByCode, { token, code: sent })).toEqual({ ok: true }); expect(await code(t.mutation(i.auth.beginTotp, { token }))).toBe("ok");
    expect((await t.mutation(i.auth.proveByCode, { token, code: sent })).ok).toBe(false);
  });
  test("a code by email stops working after five wrong tries and after ten minutes", async () => {
    const t = make(), token = await join(t);
    await t.mutation(i.auth.sendProof, { token }); let sent = await mailed(t); const bad = sent === "000000" ? "111111" : "000000";
    for (let n = 0; n < 5; n++) expect((await t.mutation(i.auth.proveByCode, { token, code: bad })).ok).toBe(false);
    expect((await t.mutation(i.auth.proveByCode, { token, code: sent })).ok).toBe(false);
    later(16 * MINUTE); await t.mutation(i.auth.sendProof, { token }); sent = await mailed(t); later(11 * MINUTE);
    expect((await t.mutation(i.auth.proveByCode, { token, code: sent })).ok).toBe(false);
  });
});

describe("guessing, now that a password or a code by email can be all there is", () => {
  test("codes for a new password stop at 20 tries a day for one address, wherever they come from", async () => {
    const t = make(); await join(t); let tried = 0;
    for (let round = 0; round < 10; round++) {
      later(16 * MINUTE); await t.mutation(i.auth.start, { email: ANN, ip: String(round) }); const bad = (await mailed(t)) === "000000" ? "111111" : "000000";
      for (let n = 0; n < 5; n++) if ((await code(t.action(i.auth.choose, { email: ANN, code: bad, password: PASSWORD, ip: `${round}.${n}`, ...at }))) === "ok") tried++;
    }
    // The one that let her join counts too.
    expect(tried).toBe(19);
    later(26 * 60 * MINUTE); expect((await choose(t)).ok).toBe(true);
  });
  test("passwords stop at 100 tries a day", async () => {
    const t = make(); await join(t); let tried = 0;
    for (let round = 0; round < 12; round++) { later(16 * MINUTE); for (let n = 0; n < 10; n++) if ((await code(t.mutation(i.auth.door, { email: ANN, ip: String(round) }))) === "ok") tried++; }
    expect(tried).toBe(100);
  });
  test("proving who is there stops at 50 tries a day", async () => {
    const t = make(), token = await join(t); let tried = 0;
    for (let round = 0; round < 8; round++) { later(16 * MINUTE); for (let n = 0; n < 10; n++) if ((await code(t.mutation(i.auth.proveByCode, { token, code: "000000" }))) === "ok") tried++; }
    expect(tried).toBe(50);
  });
});

describe("with two-factor", () => {
  test("turning it on signs out the other devices, says so by email and is asked for from then on", async () => {
    const t = make(), token = await join(t); await enter(t); expect(await sessionsOf(t, (await user(t))._id)).toHaveLength(2);
    const { secret, recovery } = await turnOn(t, token); expect(recovery).toHaveLength(10);
    expect(await sessionsOf(t, (await user(t))._id)).toHaveLength(1);
    expect(await mails(t)).toContain("Two-factor authentication is on for climbOS");
    expect(await t.query(i.auth.me, { token })).toMatchObject({ twoFactor: true, recoveryLeft: 10 });
    const r = await enter(t); expect(r).toMatchObject({ stage: "second" }); if (!r.ok) return;
    expect(await code(t.mutation(i.auth.finish, { token: r.token, name: "Ann" }))).toBe("second_step");
    later(31_000); expect((await t.mutation(i.auth.checkSecond, { token: r.token, code: await codeNow(secret) })).ok).toBe(true);
  });
  test("turning it on takes someone who has just shown who they are", async () => {
    const t = make(), token = await join(t); later(11 * MINUTE);
    expect(await code(t.mutation(i.auth.beginTotp, { token }))).toBe("prove");
  });
  test("neither the password nor an email stands in for the app", async () => {
    const t = make(), token = await join(t); await turnOn(t, token); later(11 * MINUTE);
    expect(await code(t.action(i.auth.proveByPassword, { token, password: PASSWORD }))).toBe("prove");
    expect(await code(t.mutation(i.auth.sendProof, { token }))).toBe("prove"); expect(await code(t.mutation(i.auth.proveByCode, { token, code: "123456" }))).toBe("prove");
    expect((await choose(t)).stage).toBe("second");
  });
  test("turning it off takes a code, ends the recovery codes and is told by email", async () => {
    const t = make(), token = await join(t), { secret, recovery } = await turnOn(t, token); later(11 * MINUTE);
    expect(await code(t.mutation(i.auth.turnOffTotp, { token }))).toBe("prove");
    await t.mutation(i.auth.checkSecond, { token, code: await codeNow(secret) }); await t.mutation(i.auth.turnOffTotp, { token });
    const u = await user(t); expect([u.totp, u.totpStep, u.recovery]).toEqual([undefined, undefined, []]);
    expect(await mails(t)).toContain("Two-factor authentication is off for climbOS"); expect(recovery).toHaveLength(10);
    expect(await enter(t)).toMatchObject({ ok: true, stage: "full" });
  });
  test("someone whose app staff took away gets in with the password and isn't made to set up another", async () => {
    const t = make(), token = await join(t); await turnOn(t, token);
    const boss = (await choose(t, "boss@climbos.test")).token; await t.mutation(i.auth.finish, { token: boss, name: "Bo" });
    await t.mutation(i.admin.resetSecond, { token: boss, user: (await user(t))._id });
    expect(await enter(t)).toMatchObject({ ok: true, stage: "full" });
  });
});
