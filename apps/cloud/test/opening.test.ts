// Opening climbOS to everyone: the check that a person asks, what must be there before sign-up opens, and the pause when Claude's budget runs low.
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { Id } from "../convex/_generated/dataModel";
import { internal as i } from "../convex/_generated/api";
import schema from "../convex/schema";
import { b64url, sha256 } from "../convex/lib";
import { DOLLAR } from "../convex/money";
import { createTeam } from "../convex/teams";

const modules = import.meta.glob("../convex/**/*.ts"), NOW = Date.UTC(2027, 0, 11, 9), MONTH = "2027-01";
const SET = { TURNSTILE_SECRET: "ts", TURNSTILE_SITE_KEY: "site", POLAR_TOKEN: "t", POLAR_PRODUCTS: JSON.stringify({ 10: "a", 30: "b", 50: "c", 100: "d" }), RESEND_API_KEY: "r" };
beforeEach(() => { vi.useFakeTimers({ now: NOW }); Object.assign(process.env, { MAIL: "off", SITE_URL: "https://climbos.test", SEAL_KEY: b64url(new Uint8Array(32).fill(7)), STAFF_EMAILS: "boss@climbos.test" }, SET); delete process.env.OWNER_EMAILS; });
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); for (const k of Object.keys(SET)) delete process.env[k]; });
const start = () => convexTest(schema, modules);
type T = ReturnType<typeof start>;
const said = async (reply: Promise<unknown>) => reply.then(() => "ok", (e) => { const d = typeof e.data === "string" ? JSON.parse(e.data) : e.data; return d ? `${d.code}: ${d.message}` : String(e); });
async function join(t: T, email: string) {
  const token = `token-${email}`, hash = await sha256(token);
  return await t.run(async (c) => {
    const user = await c.db.insert("users", { email, name: email, staff: email.endsWith("@climbos.test"), recovery: [], createdAt: 1 });
    await c.db.insert("sessions", { hash, user, stage: "full", client: "web", device: "Test", createdAt: 1, seenAt: 1, provedAt: NOW, expiresAt: NOW * 2 });
    return { token, user, team: await createTeam(c, user, "Team") };
  });
}
const settings = (t: T, by: Id<"users">, more: object = {}) => t.run(async (c) => { await c.db.insert("settings", { by, updatedAt: 1, key: { sealed: "x", tail: "abcd", addedAt: 1 }, monthLimit: 100 * DOLLAR, ...more }); });
const spent = (t: T, dollars: number, held = 0) => t.run(async (c) => { const r = await c.db.query("months").first(); if (r) await c.db.patch(r._id, { cost: dollars * DOLLAR, held: held * DOLLAR }); else await c.db.insert("months", { month: MONTH, cost: dollars * DOLLAR, held: held * DOLLAR }); });

describe("a person, not a script", () => {
  const cloudflare = (reply: () => Response | Promise<Response>) => { const f = vi.fn(async (_url: string, _o: RequestInit) => reply()); vi.stubGlobal("fetch", f); return f; };
  test("Cloudflare is asked about each answer, with the visitor's address", async () => {
    const t = start(), f = cloudflare(() => Response.json({ success: true }));
    expect(await said(t.action(i.bots.check, { answer: "tok", ip: "203.0.113.9" }))).toBe("ok");
    expect(f.mock.calls[0]![0]).toBe("https://challenges.cloudflare.com/turnstile/v0/siteverify");
    expect(Object.fromEntries(new URLSearchParams(String(f.mock.calls[0]![1].body)))).toEqual({ secret: "ts", response: "tok", remoteip: "203.0.113.9" });
  });
  test("no answer, a wrong one, or no word from Cloudflare: nobody gets in, and each says what to do", async () => {
    const t = start(), f = cloudflare(() => Response.json({ success: false }));
    expect(await said(t.action(i.bots.check, { answer: null, ip: "1" }))).toMatch(/^bot: /); expect(f).not.toHaveBeenCalled();
    expect(await said(t.action(i.bots.check, { answer: "old", ip: "1" }))).toMatch(/^bot: .*again/);
    cloudflare(() => { throw new Error("down"); }); expect(await said(t.action(i.bots.check, { answer: "tok", ip: "1" }))).toMatch(/^bot: .*minute/);
  });
  test("without its keys there is no check, and the page is told so", async () => {
    const t = start(); expect((await t.query(i.auth.openings, {})).bot).toBe("site");
    delete process.env.TURNSTILE_SECRET; const f = cloudflare(() => Response.json({}));
    expect((await t.query(i.auth.openings, {})).bot).toBeNull(); expect(await said(t.action(i.bots.check, { answer: null, ip: "1" }))).toBe("ok"); expect(f).not.toHaveBeenCalled();
  });
});

describe("opening sign-up", () => {
  test("waits for payments, the check, Claude's account and mail, and says which is missing", async () => {
    const t = start(), boss = await join(t, "boss@climbos.test"); await settings(t, boss.user, { key: undefined });
    delete process.env.POLAR_TOKEN; delete process.env.TURNSTILE_SITE_KEY; delete process.env.RESEND_API_KEY;
    expect((await t.query(i.models.account, { token: boss.token })).missing).toEqual(["polar", "bot", "claude", "mail"]);
    expect(await said(t.mutation(i.models.setSignUp, { token: boss.token, open: true }))).toMatch(/^not_ready: /);
    Object.assign(process.env, SET); await t.run(async (c) => { const s = (await c.db.query("settings").first())!; await c.db.patch(s._id, { key: { sealed: "x", tail: "abcd", addedAt: 1 } }); });
    expect((await t.query(i.models.account, { token: boss.token })).missing).toEqual([]);
    expect(await said(t.mutation(i.models.setSignUp, { token: boss.token, open: true }))).toBe("ok"); expect((await t.query(i.auth.openings, {})).signUp).toBe(true);
    // Closing never waits for anything.
    delete process.env.POLAR_TOKEN; expect(await said(t.mutation(i.models.setSignUp, { token: boss.token, open: false }))).toBe("ok");
  });
});

describe("when Claude's budget runs low", () => {
  const begin = (t: T, w: { token: string; team: Id<"teams"> }) => said(t.mutation(i.runs.create, { token: w.token, team: w.team, uuid: crypto.randomUUID(), body: "{}", host: "shop.com", visitors: 3, limit: DOLLAR, date: NOW, source: "web", place: "cloud" }));
  test("new tests and sales stop at the last twentieth, before it is empty, and start again with a higher limit", async () => {
    const t = start(), boss = await join(t, "boss@climbos.test"), ann = await join(t, "ann@example.com"); await settings(t, boss.user);
    await t.run((c) => c.db.patch(ann.team, { balance: 50 * DOLLAR }));
    await spent(t, 90, 4); expect(await begin(t, ann)).toBe("ok"); expect((await t.query(i.auth.openings, {})).buying).toBe(true);
    await spent(t, 90, 5); expect(await begin(t, ann)).toMatch(/^month: .*later/);
    expect((await t.query(i.auth.openings, {})).buying).toBe(false); expect(await t.query(i.credits.history, { token: ann.token, team: ann.team })).toMatchObject({ buying: false, paused: true });
    expect(await said(t.mutation(i.credits.buyer, { token: ann.token, team: ann.team, pack: 30 }))).toMatch(/^paused: /);
    await t.mutation(i.models.setMonthLimit, { token: boss.token, dollars: 200 });
    expect(await begin(t, ann)).toBe("ok"); expect(await said(t.mutation(i.credits.buyer, { token: ann.token, team: ann.team, pack: 30 }))).toBe("ok");
  });
  test("the owner hears of it with half, a fifth and a twentieth left, once each, and again after raising the limit", async () => {
    const t = start(), boss = await join(t, "boss@climbos.test"); await settings(t, boss.user); let n = 0;
    const settle = async () => { const ref = `r${++n}`; await t.run(async (c) => { await c.db.insert("holds", { team: boss.team, ref, amount: 0, customKey: false, house: true, month: MONTH, cost: 0, expiresAt: NOW * 2 } as never); }); await t.mutation(i.credits.settle, { ref, model: "claude-haiku-5-5", usage: { input: 10, output: 10, cacheRead: 0, cacheWrite: 0 } }); /* The clock adds the month up each minute. */ await t.mutation(i.models.addUpMonth, {}); };
    const mails = () => t.run(async (c) => (await c.db.query("outbox").collect()).map((m) => [m.to, m.subject]));
    await spent(t, 49); await settle(); expect(await mails()).toEqual([]);
    for (const at of [51, 60, 81, 96, 97]) { await spent(t, at); await settle(); }
    expect(await mails()).toEqual([["boss@climbos.test", "Half of Claude’s budget for this month is left"], ["boss@climbos.test", "20% of Claude’s budget for this month is left"], ["boss@climbos.test", "New tests and sales have paused"]]);
    await t.mutation(i.models.setMonthLimit, { token: boss.token, dollars: 180 }); await settle();
    expect((await mails()).slice(3)).toEqual([["boss@climbos.test", "Half of Claude’s budget for this month is left"]]);
  });
});
