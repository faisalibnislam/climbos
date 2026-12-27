// Listening in the books: who pays, what a failure costs and whom, Google's own limit for the month, and the settings only the platform owner has. Nobody is called.
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { Doc, Id } from "../convex/_generated/dataModel";
import { internal as i } from "../convex/_generated/api";
import { b64url, seal, sha256, unseal } from "../convex/lib";
import { charge, cost, CREDIT, DOLLAR } from "../convex/money";
import schema from "../convex/schema";

const modules = import.meta.glob("../convex/**/*.ts"), NOW = Date.UTC(2027, 0, 11, 9), start = () => convexTest(schema, modules), model = "gemini-3.8-flash", KEY = "AIzaSyA-stand-in-that-nobody-has-1234567";
type T = ReturnType<typeof start>;
beforeEach(() => {
  vi.useFakeTimers({ now: NOW });
  Object.assign(process.env, { MAIL: "off", SEAL_KEY: b64url(new Uint8Array(32).fill(7)), STAFF_EMAILS: "boss@climbos.test,kim@climbos.test", OWNER_EMAILS: "boss@climbos.test", SITE_URL: "https://climbos.test" });
});
afterEach(() => { vi.useRealTimers(); });
const said = async (reply: Promise<unknown>) => reply.then(() => "ok", (e) => { const d = typeof e.data === "string" ? JSON.parse(e.data) : e.data; return d?.code ?? String(e); });
async function person(t: T, email: string, balance = 1000 * CREDIT) {
  const token = `t-${email}`, hash = await sha256(token);
  return await t.run(async (c) => {
    const user = await c.db.insert("users", { email, name: email, staff: email.endsWith("@climbos.test"), recovery: [], createdAt: 1 });
    const team = await c.db.insert("teams", { name: "Team", owner: user, balance, held: 0, defaults: { spendLimit: 20 * DOLLAR, visitorCount: 10, parallel: 2 }, updatedAt: 1, createdAt: 1 });
    if (balance) await c.db.insert("ledger", { team, ref: `g-${email}`, kind: "grant", amount: balance, note: "", at: 1 });
    await c.db.insert("members", { team, user, role: "owner", joinedAt: 1 });
    await c.db.insert("sessions", { user, hash, client: "web", device: "T", stage: "full", createdAt: NOW, seenAt: NOW, provedAt: NOW * 2, expiresAt: NOW * 2 });
    return { token, team, user };
  });
}
type Who = Awaited<ReturnType<typeof person>>;
const addRun = (t: T, a: Who, more: object = {}) => t.run((c) => c.db.insert("runs", { team: a.team, by: a.user, uuid: "u1", lease: "L", host: "Film", place: "cloud", source: "web", body: "{}", status: "running", visitors: 5, done: 0, charged: 0, held: 0, limit: 20 * DOLLAR, attempts: 1, date: NOW, updatedAt: NOW, ...more } as never));
const setUp = async (t: T, listen: object = {}) => { const boss = await person(t, "boss@climbos.test"); await t.run(async (c) => { await c.db.insert("settings", { by: boss.user, updatedAt: 1, key: { sealed: await seal("sk-ant", "climbos"), tail: "abcd", addedAt: 1 }, listen: { key: { sealed: await seal(KEY, "climbos:listening"), tail: "4567", addedAt: 1 }, ...listen } } as never); }); return boss; };
const reserve = (t: T, ref: string, more: object = {}) => t.mutation(i.credits.reserve, { by: { lease: "L" }, run: "u1", ref, model, estimate: 100_000, pastLimit: false, job: "listen", ...more } as never) as Promise<{ ok: boolean; reason?: string; key?: string | null }>;
const used = { input: 100_000, output: 5000, cacheRead: 0, cacheWrite: 0 }, spent = cost(model, used, NOW);
const team = (t: T, a: Who) => t.run(async (c) => (await c.db.get(a.team))!), run = (t: T) => t.run(async (c) => (await c.db.query("runs").first())!), rows = (t: T) => t.run((c) => c.db.query("usage").collect());
const months = (t: T) => t.run(async (c) => { const out: Record<string, { cost: number; held: number }> = {}; for (const p of [...(await c.db.query("months").collect()), ...(await c.db.query("monthParts").collect())]) { const m = (out[p.month] ??= { cost: 0, held: 0 }); m.cost += p.cost; m.held += p.held; } return out; });
/** The balance is what came in less what was charged, whatever happened. */
const balanced = async (t: T, a: Who) => { const sum = (await t.run((c) => c.db.query("ledger").collect())).filter((l) => l.team === a.team).reduce((n, l) => n + l.amount, 0) - (await rows(t)).reduce((n, u) => n + u.charge, 0); expect((await team(t, a)).balance).toBe(sum); expect((await team(t, a)).held).toBe(0); };

describe("who pays for listening", () => {
  test("credits do, and no key is handed out: Google's never leaves Convex", async () => {
    const t = start(); await setUp(t); const a = await person(t, "ann@x.test"); await addRun(t, a);
    expect(await reserve(t, "r1")).toEqual({ ok: true, key: null, own: false });
    expect(await t.mutation(i.credits.settle, { ref: "r1", model, usage: used })).toMatchObject({ charged: charge(spent) });
    expect((await team(t, a)).balance).toBe(1000 * CREDIT - charge(spent)); await balanced(t, a);
    expect(await months(t)).toEqual({ "2027-01:listening": { cost: spent, held: 0 } });
  });
  test("credits do for a team with its own Claude key too, which is never handed out for it", async () => {
    const t = start(); await setUp(t); const a = await person(t, "ann@x.test"); await addRun(t, a);
    await t.run(async (c) => c.db.patch(a.team, { customKeyAllowed: true, customKey: { sealed: await seal("sk-own", a.team), tail: "own1", addedAt: 1 } } as never));
    expect(await reserve(t, "r1")).toMatchObject({ ok: true, key: null, own: false }); await t.mutation(i.credits.settle, { ref: "r1", model, usage: used });
    expect((await rows(t))[0]).toMatchObject({ customKey: false, charge: charge(spent), job: "listen" }); await balanced(t, a);
    expect(await reserve(t, "r2", { model: "claude-opus-5-6", job: "visitors" })).toMatchObject({ ok: true, key: "sk-own", own: true });
  });
  test("credits do when a chat app plays the test, which can pay for nothing else", async () => {
    const t = start(); await setUp(t); const a = await person(t, "ann@x.test"); await addRun(t, a, { source: "chat", chat: "Claude" });
    expect(await reserve(t, "r1")).toMatchObject({ ok: true });
    for (const more of [{ model: "claude-opus-5-6", job: "visitors" }, { model: "claude-opus-5-6", job: "listen" }, { job: "visitors" }, { job: undefined }]) expect(await said(reserve(t, "r2", more))).not.toBe("ok");
  });
  test("a listening model does nothing but listen, and only in a test", async () => {
    const t = start(); await setUp(t); const a = await person(t, "ann@x.test"); await addRun(t, a);
    for (const more of [{ job: "visitors" }, { job: "report" }, { model: "claude-opus-5-6" }, { by: { token: a.token, team: a.team }, run: null }]) expect(await said(reserve(t, "r", more))).toBe("invalid");
    expect(await said(t.mutation(i.models.set, { token: "t-boss@climbos.test", use: { people: model, prepare: model, visitors: model, report: model } }))).toBe("invalid");
  });
  test("climbOS does for a team it pays for, and no team without credits hears anything", async () => {
    const t = start(); await setUp(t); const a = await person(t, "ann@x.test", 0); await addRun(t, a);
    expect(await reserve(t, "r1")).toMatchObject({ ok: false, reason: "credit" });
    await t.run((c) => c.db.patch(a.team, { house: true } as never)); expect(await reserve(t, "r1")).toMatchObject({ ok: true });
  });
});

describe("listening that failed", () => {
  test("costs the team nothing and stands in the owner's books at what it cost", async () => {
    const t = start(); await setUp(t); const a = await person(t, "ann@x.test"); await addRun(t, a);
    await reserve(t, "r1"); expect(await t.mutation(i.credits.settle, { ref: "r1", model, usage: null, lost: used })).toBeNull();
    expect((await team(t, a)).balance).toBe(1000 * CREDIT); await balanced(t, a);
    expect(await rows(t)).toMatchObject([{ ref: "r1:lost", charge: 0, cost: spent, lost: true, job: "listen" }]);
    expect(await run(t)).toMatchObject({ charged: 0, held: 0, cost: spent }); expect((await months(t))["2027-01:listening"]).toEqual({ cost: spent, held: 0 });
    const day = await t.run((c) => c.db.query("days").first()); expect(day).toMatchObject({ used: 0, cost: spent, free: spent });
  });
  test("once and then worked: only the answer that counted is charged", async () => {
    const t = start(); await setUp(t); const a = await person(t, "ann@x.test"); await addRun(t, a);
    await reserve(t, "r1"); expect(await t.mutation(i.credits.settle, { ref: "r1", model, usage: used, lost: used })).toMatchObject({ charged: charge(spent) });
    expect((await team(t, a)).balance).toBe(1000 * CREDIT - charge(spent)); await balanced(t, a); expect((await run(t)).cost).toBe(2 * spent);
  });
  test("at its last clip gives back what the others took, once, and leaves Claude's calls alone", async () => {
    const t = start(); await setUp(t); const a = await person(t, "ann@x.test"); await addRun(t, a);
    for (const ref of ["r1", "r2"]) { await reserve(t, ref); await t.mutation(i.credits.settle, { ref, model, usage: used }); }
    await reserve(t, "c1", { model: "claude-opus-5-6", job: "prepare" }); await t.mutation(i.credits.settle, { ref: "c1", model: "claude-opus-5-6", usage: used });
    const claude = charge(cost("claude-opus-5-6", used));
    for (let n = 0; n < 2; n++) await t.mutation(i.credits.unheard, { uuid: "u1", lease: "L" });
    expect((await team(t, a)).balance).toBe(1000 * CREDIT - claude); await balanced(t, a);
    expect(await run(t)).toMatchObject({ charged: claude, cost: 2 * spent + cost("claude-opus-5-6", used) });
    const sums = await t.run(async (c) => ({ days: await c.db.query("days").collect(), spends: await c.db.query("spends").collect() })), add = (k: "used" | "cost" | "free") => sums.days.reduce((n, d) => n + d[k], 0);
    expect([add("used"), add("free"), add("cost")]).toEqual([claude, 2 * spent, 2 * spent + cost("claude-opus-5-6", used)]);
    expect(sums.spends.map((s) => s.used)).toEqual([claude, claude]);
    expect(await said(t.mutation(i.credits.unheard, { uuid: "u1", lease: "other" }))).toBe("lost_lease");
    // A customer sees no line for what they didn't get, and no trace of who listens.
    const steps = await t.query(i.spending.steps, { token: a.token, team: a.team, uuid: "u1" }); expect(steps.map((s) => s.label)).toEqual(["Reading the website"]);
  });
});

describe("Google's limit for the month", () => {
  const at = (t: T, dollars: number) => t.run((c) => c.db.insert("months", { month: "2027-01:listening", cost: dollars * DOLLAR, held: 0 }));
  test("is $50 at first, and stops new listening without touching Claude", async () => {
    const t = start(); await setUp(t); const a = await person(t, "ann@x.test"); await addRun(t, a); await at(t, 49.95);
    expect(await reserve(t, "r1")).toMatchObject({ ok: false, reason: "month" }); expect(await reserve(t, "r2", { estimate: 40_000 })).toMatchObject({ ok: true });
    expect(await reserve(t, "c1", { model: "claude-opus-5-6", job: "visitors" })).toMatchObject({ ok: true });
  });
  test("counts what Claude spent for nothing, and Claude's limit doesn't stop listening", async () => {
    const t = start(); await setUp(t); const a = await person(t, "ann@x.test"); await addRun(t, a);
    await t.run((c) => c.db.insert("months", { month: "2027-01", cost: 100 * DOLLAR, held: 0 }));
    expect(await reserve(t, "c1", { model: "claude-opus-5-6", job: "visitors" })).toMatchObject({ ok: false, reason: "month" }); expect(await reserve(t, "r1")).toMatchObject({ ok: true });
  });
  test("is changed by the platform owner", async () => {
    const t = start(), boss = await setUp(t); const a = await person(t, "ann@x.test"); await addRun(t, a); await at(t, 60);
    await t.mutation(i.models.setListen, { token: boss.token, dollars: 80 }); expect(await reserve(t, "r1")).toMatchObject({ ok: true });
    expect(await t.query(i.models.listenAccount, { token: boss.token })).toMatchObject({ monthLimit: 80 * DOLLAR, spent: 60 * DOLLAR, held: 100_000 });
  });
});

describe("before Google's limit is reached", () => {
  test("the owner gets one email a month at 80% of it, and another when a new limit is nearly used too", async () => {
    const t = start(), boss = await setUp(t), mails = () => t.run(async (c) => (await c.db.query("outbox").collect()).map((m) => [m.to, m.subject])), spend = (dollars: number) => t.run((c) => c.db.insert("monthParts", { month: "2027-01:listening", slot: 0, cost: dollars * DOLLAR, held: 0 })), minute = () => t.mutation(i.models.addUpMonth, {});
    const NEAR = ["boss@climbos.test", "80% of Google’s budget for this month is used"];
    await spend(39.9); await minute(); expect(await mails()).toEqual([]);
    await spend(0.1); await minute(); await minute(); expect(await mails()).toEqual([NEAR]);
    // Changing something else says nothing again. A higher limit starts anew.
    await t.mutation(i.models.setListen, { token: boss.token, links: false }); await minute(); expect(await mails()).toHaveLength(1);
    await t.mutation(i.models.setListen, { token: boss.token, dollars: 60 }); await minute(); expect(await mails()).toHaveLength(1); await spend(10); await minute(); expect(await mails()).toEqual([NEAR, NEAR]);
    vi.setSystemTime(Date.UTC(2027, 1, 2)); await minute(); expect(await mails()).toHaveLength(2);
  });
});

describe("requests that Google left without an answer", () => {
  test("are told to the owner once a month when they take a fifth of the limit", async () => {
    const t = start(); await setUp(t); const mails = () => t.run(async (c) => (await c.db.query("outbox").collect()).map((m) => m.subject)), spend = (dollars: number) => t.run((c) => c.db.insert("monthParts", { month: "2027-01:guessed", slot: 0, cost: dollars * DOLLAR, held: 0 })), minute = () => t.mutation(i.models.addUpMonth, {});
    await spend(9.9); await minute(); expect(await mails()).toEqual([]); await spend(0.1); await minute(); await minute(); expect(await mails()).toEqual(["Google often leaves climbOS without an answer"]);
  });
});

describe("a new key", () => {
  test("ends the rest after a refused one, so somebody tries it at once", async () => {
    const t = start(), boss = await setUp(t); await t.run((c) => c.db.insert("outages", { misses: 5, until: Date.now() + 9e5 }));
    await t.mutation(i.models.setListenKey, { token: boss.token, key: KEY }); expect((await t.run((c) => c.db.query("outages").first()))!.until).toBeLessThanOrEqual(Date.now());
  });
});

describe("the settings", () => {
  test("start with the cheaper model, YouTube links on and no key, so nothing can be listened to", async () => {
    const t = start(), boss = await person(t, "boss@climbos.test");
    expect(await t.query(i.models.listening, {})).toEqual({ ready: false, links: true, model });
    expect(await t.query(i.models.listenAccount, { token: boss.token })).toEqual({ key: null, model, links: true, monthLimit: 50 * DOLLAR, spent: 0, held: 0, models: [{ id: model, title: "Gemini 3.8 Flash", input: 1.5, output: 7.5 }, { id: "gemini-helium", title: "Gemini Helium", input: 1.5, output: 7.5 }] });
  });
  test("keep the key sealed, apart from Claude's, and never say it again", async () => {
    const t = start(), boss = await person(t, "boss@climbos.test");
    await t.mutation(i.models.setListenKey, { token: boss.token, key: ` ${KEY} ` });
    const kept = (await t.run((c) => c.db.query("settings").first())) as Doc<"settings">, sealed = kept.listen!.key!.sealed;
    expect(JSON.stringify(kept)).not.toContain(KEY); expect(await unseal(sealed, "climbos:listening")).toBe(KEY); await expect(unseal(sealed, "climbos")).rejects.toThrow();
    const shown = await t.query(i.models.listenAccount, { token: boss.token }); expect(shown.key).toEqual({ tail: "4567", addedAt: NOW });
    expect(JSON.stringify([shown, await t.query(i.models.account, { token: boss.token }), await t.run((c) => c.db.query("audit").collect())])).not.toContain(KEY);
    // Changing something else keeps it.
    await t.mutation(i.models.setListen, { token: boss.token, links: false, model: "gemini-helium" });
    expect(await t.query(i.models.listening, {})).toEqual({ ready: true, links: false, model: "gemini-helium" });
    await t.mutation(i.models.removeListenKey, { token: boss.token }); expect(await t.query(i.models.listening, {})).toEqual({ ready: false, links: false, model: "gemini-helium" });
  });
  test("refuse what isn't a key, a model that doesn't listen and an amount out of range", async () => {
    const t = start(), boss = await person(t, "boss@climbos.test");
    for (const key of ["", "short", "sk-ant-api03-something-long-enough-to-be-one", `${KEY} and more`]) expect(await said(t.mutation(i.models.setListenKey, { token: boss.token, key }))).toBe("invalid");
    for (const no of [{ model: "claude-opus-5-6" }, { model: "toString" }, { dollars: 0 }, { dollars: NaN }]) expect(await said(t.mutation(i.models.setListen, { token: boss.token, ...no }))).toBe("invalid");
  });
  test("are only the platform owner's to see and to change: not other staff's, not a customer's", async () => {
    const t = start(); await setUp(t);
    for (const who of [await person(t, "kim@climbos.test"), await person(t, "ann@x.test")]) {
      expect(await said(t.query(i.models.listenAccount, { token: who.token }))).toMatch(/^(forbidden|not_found)$/);
      for (const no of [t.mutation(i.models.setListen, { token: who.token, links: false }), t.mutation(i.models.setListenKey, { token: who.token, key: KEY }), t.mutation(i.models.removeListenKey, { token: who.token })]) expect(await said(no)).toMatch(/^(forbidden|not_found)$/);
    }
  });
});
