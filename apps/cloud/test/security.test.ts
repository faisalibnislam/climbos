// Ways into a team, its money or its data that the security review of 2026-12-25 found. Each was shown to work before it was closed.
/* eslint-disable @typescript-eslint/no-explicit-any */
import { convexTest } from "convex-test";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { internal as i } from "../convex/_generated/api";
import schema from "../convex/schema";
import { b64url, DAY, HOUR, randomToken, seal, sha256 } from "../convex/lib";
import { DOLLAR, CREDIT } from "../convex/money";
const modules = import.meta.glob("../convex/**/*.ts"), NOW = Date.UTC(2027, 0, 11, 9);
beforeEach(() => { vi.useFakeTimers({ now: NOW }); Object.assign(process.env, { MAIL: "off", SEAL_KEY: b64url(new Uint8Array(32).fill(7)), OWNER_EMAILS: "boss@climbos.test", STAFF_EMAILS: "boss@climbos.test,help@climbos.test", SITE_URL: "https://climbos.test", POLAR_TOKEN: "t", POLAR_API: "https://polar.test", POLAR_PRODUCTS: JSON.stringify({ 10: "p10", 30: "p30", 50: "p50", 100: "p100" }) }); });
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });
const start = () => convexTest(schema, modules); type T = any;
const code = async (r: Promise<unknown>) => r.then(() => "ok", (e: any) => { const d = typeof e.data === "string" ? JSON.parse(e.data) : e.data; return d?.code ?? String(e); });
async function who(t: T, email: string, team?: any, role = "owner") {
  const token = randomToken(), hash = await sha256(token);
  return await t.run(async (c: any) => {
    const user = await c.db.insert("users", { email, name: email.split("@")[0], staff: /climbos\.test/.test(email), recovery: [], createdAt: 1 });
    const own = team ?? await c.db.insert("teams", { name: "Team", doors: { api: true, mcp: true }, owner: user, balance: 0, held: 0, defaults: { spendLimit: 20 * DOLLAR, visitorCount: 10, parallel: 2 }, updatedAt: 1, createdAt: 1 });
    await c.db.insert("members", { team: own, user, role: team ? role : "owner", joinedAt: 1 });
    await c.db.insert("sessions", { user, hash, client: "web", device: "T", stage: "full", createdAt: NOW, seenAt: NOW, provedAt: NOW, expiresAt: NOW + 90 * DAY });
    return { token, team: own, user };
  });
}
const run = (team: any, more = {}) => ({ team, uuid: crypto.randomUUID(), host: "example.com", body: '{"secret":"report"}', status: "finished", visitors: 2, done: 2, charged: 0, held: 0, limit: DOLLAR, attempts: 0, place: "cloud", source: "web", date: NOW, updatedAt: NOW, ...more });

const outbox = (t: T) => t.run((c: any) => c.db.query("outbox").collect());
test("staff can't let themselves, or anyone, into a customer's team; the platform's owner can, and the team's owner is told", async () => {
  const t: T = start(), ann = await who(t, "ann@x.test"), help = await who(t, "help@climbos.test"), boss = await who(t, "boss@climbos.test"), to = (by: any, email: string) => code(t.mutation(i.admin.invite, { token: by.token, email, team: ann.team, role: "admin" }));
  expect([await to(help, "help@climbos.test"), await to(help, "friend@private.test")]).toEqual(["forbidden", "forbidden"]);
  expect(await outbox(t)).toEqual([]);
  expect(await to(boss, "new@x.test")).toBe("ok");
  const told = (await outbox(t)).find((m: any) => m.to === "ann@x.test"); expect(told.text).toContain("new@x.test"); expect(told.text).toContain("Admin");
  // A new team for a customer is still any staff member's to make.
  expect(await code(t.mutation(i.admin.invite, { token: help.token, email: "c@x.test", newTeam: "C" }))).toBe("ok");
});
test("a new owner never pays with the old owner's card", async () => {
  const t: T = start(), ann = await who(t, "ann@x.test"), bob = await who(t, "bob@x.test", ann.team, "admin"), calls: any[] = [];
  vi.stubGlobal("fetch", async (url: string, o?: any) => { const path = new URL(url).pathname; calls.push([path, o?.body]);
    if (path.endsWith("/payment-methods")) return Response.json({ items: [{ type: "card" }] });
    if (path.endsWith("/finalize")) return new Response("{}", { status: calls.filter((c) => c[0].endsWith("/finalize")).length === 1 ? 402 : 200 });
    const p = /external\/([^/]+)/.exec(path)?.[1]; return Response.json(p ? { id: `cus-${p}` } : { id: String(o?.body).includes(`cus-${ann.user}`) ? "ord-of-ann" : "ord-of-bob" }); });
  const flush = () => t.finishAllScheduledFunctions(vi.runAllTimers);
  await t.action(i.topUp.set, { token: ann.token, team: ann.team, pack: 100, below: 500 * CREDIT, monthLimit: 200 * DOLLAR }); await flush();
  await t.mutation(i.teams.handOver, { token: ann.token, team: ann.team, user: bob.user });
  calls.length = 0;
  await t.action(i.topUp.set, { token: bob.token, team: ann.team, pack: 10, below: 500 * CREDIT, monthLimit: 200 * DOLLAR }); await flush();
  expect(calls.some((c) => c[0] === "/v1/orders/ord-of-ann/finalize")).toBe(false);
  expect(calls.some((c) => c[0] === "/v1/orders/")).toBe(true);
  expect(calls.some((c) => c[0] === "/v1/orders/ord-of-bob/finalize")).toBe(true);
});
test("an app connected for weeks is still listed, and disconnecting it ends every token", async () => {
  const t: T = start(), ann = await who(t, "ann@x.test"), { client } = await t.mutation(i.keys.register, { name: "App", redirects: ["https://a.test/cb"], ip: "1.1.1.1" });
  const verifier = "v".repeat(50), { code: c } = await t.mutation(i.keys.approve, { token: ann.token, team: ann.team, client, redirect: "https://a.test/cb", challenge: await sha256(verifier), scopes: ["runs:read", "runs:write"] });
  let g = await t.mutation(i.keys.exchange, { kind: "code", secret: c, client, redirect: "https://a.test/cb", verifier });
  let n = 0; for (; n < 24 * 25; n++) { vi.setSystemTime(Date.now() + HOUR + 1); if (n % 1 === 0) await t.mutation(i.crons.sweep, {}); g = await t.mutation(i.keys.exchange, { kind: "refresh", secret: g.refresh, client }); }
  const list = await t.query(i.keys.list, { token: ann.token, team: ann.team });
  const family = await t.run(async (x: any) => (await x.db.query("oauthGrants").order("desc").first()).family);
  expect(list.apps).toHaveLength(1);
  await t.mutation(i.keys.disconnect, { token: ann.token, team: ann.team, family });
  expect([await code(t.query(i.runs.list, { token: g.access, team: null })), (await t.mutation(i.keys.exchange, { kind: "refresh", secret: g.refresh, client })).ok]).toEqual(["signed_out", false]);
  expect(await t.run(async (x: any) => (await x.db.query("oauthGrants").collect()).length)).toBe(0);
}, 120000);
test("a viewer isn't given the address that starts a paid test", async () => {
  const t: T = start(), ann = await who(t, "ann@x.test"), v = await who(t, "vi@x.test", ann.team, "viewer");
  await t.run((c: any) => c.db.insert("schedules", { team: ann.team, by: ann.user, host: "e.com", url: "https://e.com/", setup: "{}", visitors: 3, limit: DOLLAR, kind: "full", hook: "h".repeat(32), every: "update", drop: 10, on: true, nextAt: NOW + DAY, createdAt: 1 }));
  const [s] = await t.query(i.schedules.list, { token: v.token, team: ann.team });
  expect(s.hook).toBeNull();
  expect((await t.query(i.schedules.list, { token: ann.token, team: ann.team }))[0].hook).toContain("/api/updated/");
  expect(await code(t.mutation(i.schedules.change, { token: v.token, team: ann.team, id: s.id, now: true }))).toBe("forbidden");
});
test.each(["removed", "made a member"])("an admin who is %s leaves no key and no invitation behind", async (how) => {
  const t: T = start(), ann = await who(t, "ann@x.test"), adm = await who(t, "ad@x.test", ann.team, "admin");
  const { key } = await t.mutation(i.keys.create, { token: adm.token, team: ann.team, name: "Sneaky", scopes: ["runs:read", "runs:write"] }), { key: hers } = await t.mutation(i.keys.create, { token: ann.token, team: ann.team, name: "Mine", scopes: ["runs:read"] });
  await t.mutation(i.teams.invite, { token: adm.token, team: ann.team, email: "second@x.test", role: "member" });
  await (how === "removed" ? t.mutation(i.teams.remove, { token: ann.token, team: ann.team, user: adm.user }) : t.mutation(i.teams.setRole, { token: ann.token, team: ann.team, user: adm.user, role: "member" }));
  expect([await code(t.query(i.runs.list, { token: key, team: null })), await code(t.query(i.runs.list, { token: hers, team: null }))]).toEqual(["signed_out", "ok"]);
  expect(await t.run((c: any) => c.db.query("invites").collect())).toEqual([]);
  expect(JSON.stringify(await t.run((c: any) => c.db.query("audit").collect()))).toContain("Sneaky");
});
test("audit requests can't be used to send a stranger links, or without end", async () => {
  const t: T = start(), ann = await who(t, "ann@x.test"), keys: string[] = [];
  for (const name of ["A", "B", "C"]) keys.push((await t.mutation(i.intake.create, { token: ann.token, team: ann.team, name })).key);
  let sent = 0; for (let n = 0; n < 240; n++) if ((await code(t.mutation(i.intake.add, { token: keys[n % 3], type: "searchAd", about: `Win now https://evil.test/x www.evil.test ${n}`, input: "x", most: DOLLAR, email: `s${n}@victim.test` }))) === "ok") sent++;
  const mails = await outbox(t); expect(sent).toBeLessThanOrEqual(100); expect(mails.length).toBeLessThanOrEqual(100);
  expect(mails.filter((m: any) => /evil/.test(m.subject + m.text + (m.html ?? "")))).toEqual([]);
}, 60_000);
test("someone who never confirms doesn't keep the real owner of a website from asking", async () => {
  const t: T = start(), ann = await who(t, "ann@x.test"), { key } = await t.mutation(i.intake.create, { token: ann.token, team: ann.team, name: "K" }), ask = (email: string) => code(t.mutation(i.intake.add, { token: key, type: "website", about: "shop.com", site: "shop.com", input: "x", most: DOLLAR, email }));
  expect([await ask("attacker@x.test"), await ask("owner@shop.com")]).toEqual(["ok", "ok"]);
});
test("a made-up key or token writes nothing, and a connected app comes only through the door that is open", async () => {
  const t: T = start(), ann = await who(t, "ann@x.test"), rows = () => t.run(async (c: any) => (await c.db.query("limits").collect()).length);
  for (let n = 0; n < 5; n++) expect(await code(t.mutation(i.keys.touch, { token: `cos_x${randomToken()}`, via: "api" }))).toBe("signed_out");
  expect(await rows()).toBe(0);
  await t.run(async (c: any) => { await c.db.patch(ann.team, { doors: { api: false, mcp: true } }); await c.db.insert("oauthGrants", { kind: "access", hash: await sha256("cos_at_x"), client: "c", user: ann.user, team: ann.team, scopes: ["runs:read", "runs:write"], family: "f", createdAt: NOW, expiresAt: NOW + HOUR }); });
  expect([await code(t.mutation(i.keys.touch, { token: "cos_at_x", via: "mcp" })), await code(t.mutation(i.keys.touch, { token: "cos_at_x", via: "api" }))]).toEqual(["ok", "forbidden"]);
});
test("uploads have a limit for each team", async () => {
  const t: T = start(), ann = await who(t, "ann@x.test"); let last = "ok", n = 0;
  for (; n < 400 && last === "ok"; n++) last = await code(t.mutation(i.assets.uploadUrl, { token: ann.token, team: ann.team }));
  expect([last, n > 100, n < 400]).toEqual(["slow_down", true, true]);
});
test("a person hears that their authenticator was reset, and guessing codes stops for the day", async () => {
  const t: T = start(), ann = await who(t, "ann@x.test"); let tries = 0;
  await t.run(async (c: any) => c.db.patch(ann.user, { totp: await seal("JBSWY3DPEHPK3PXP", ann.user) }));
  for (let q = 0; q < 12; q++) { for (let n = 0; n < 10; n++) if ((await code(t.mutation(i.auth.checkSecond, { token: ann.token, code: "000000" }))) === "ok") tries++; vi.setSystemTime(Date.now() + 15 * 60_000 + 1); }
  expect(tries).toBeLessThanOrEqual(50);
  const help = await who(t, "help@climbos.test"); await t.run(async (c: any) => { for (const x of await c.db.query("sessions").collect()) await c.db.patch(x._id, { provedAt: Date.now() }); });
  await t.mutation(i.admin.resetSecond, { token: help.token, user: ann.user });
  expect((await outbox(t)).some((m: any) => m.to === "ann@x.test" && /authenticator/i.test(m.subject))).toBe(true);
});
test("the sweep goes on until nothing old is left", async () => {
  const t: T = start(); await t.run(async (c: any) => { for (let n = 0; n < 1200; n++) await c.db.insert("limits", { key: `k${n}`, count: 1, resetsAt: NOW - 1 }); });
  await t.mutation(i.crons.sweep, {}); await t.finishAllScheduledFunctions(vi.runAllTimers);
  expect(await t.run(async (c: any) => (await c.db.query("limits").collect()).length)).toBe(0);
});
