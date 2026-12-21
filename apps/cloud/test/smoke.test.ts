// The staging smoke test's account: made only on staging, never on production.
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { internal as i } from "../convex/_generated/api";
import schema from "../convex/schema";
import { b64url, totpAt } from "../convex/lib";
import { DOLLAR } from "../convex/money";

const modules = import.meta.glob("../convex/**/*.ts");
const EMAIL = "smoke@staging.invalid";
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(Date.UTC(2027, 0, 11, 9));
  Object.assign(process.env, { CLIMBOS_ENV: "staging", MAIL: "off", SEAL_KEY: b64url(new Uint8Array(32).fill(7)), STAFF_EMAILS: "boss@climbos.test", SITE_URL: "https://climbos.test" });
});
afterEach(() => { vi.useRealTimers(); delete process.env.CLIMBOS_ENV; });
const start = () => convexTest(schema, modules);
const message = async (reply: Promise<unknown>) => reply.then(() => "ok", (e) => { const d = e.data; return (typeof d === "string" ? JSON.parse(d) : d)?.message ?? String(e); });
const counts = (t: ReturnType<typeof start>) => t.run(async (c) => ({
  users: (await c.db.query("users").collect()).length,
  teams: (await c.db.query("teams").collect()).length,
  members: (await c.db.query("members").collect()).length,
}));
const credit = (t: ReturnType<typeof start>) => t.run(async (c) => (await c.db.query("teams").collect()).find((x) => x.name === "Smoke test")?.balance);

describe("smoke account", () => {
  test("refuses without CLIMBOS_ENV=staging, as on production", async () => {
    for (const env of [undefined, "production", "Staging", ""]) {
      if (env === undefined) delete process.env.CLIMBOS_ENV; else process.env.CLIMBOS_ENV = env;
      const t = start();
      expect(await message(t.action(i.smoke.prepare, {}))).toBe("Only on staging.");
      expect(await counts(t)).toEqual({ users: 0, teams: 0, members: 0 });
    }
  });
  test("refuses on staging when mail isn't off", async () => {
    for (const mail of [undefined, "on", ""]) {
      if (mail === undefined) delete process.env.MAIL; else process.env.MAIL = mail;
      const t = start();
      expect(await message(t.action(i.smoke.prepare, {}))).toBe("Only on staging.");
      expect(await counts(t)).toEqual({ users: 0, teams: 0, members: 0 });
    }
  });
  test("the step that writes the account refuses on its own too", async () => {
    delete process.env.CLIMBOS_ENV;
    const t = start();
    expect(await message(t.mutation(i.smoke.account, { password: "1.x.y" }))).toBe("Only on staging.");
    expect(await counts(t)).toEqual({ users: 0, teams: 0, members: 0 });
  });
  test("makes an owner who can sign in with the password and an authenticator code", async () => {
    const t = start(), r = await t.action(i.smoke.prepare, {});
    expect(r.email).toBe(EMAIL);
    expect(r.password.length).toBeGreaterThanOrEqual(20);
    expect(r.totp).toMatch(/^[A-Z2-7]{32}$/);
    const opened = await t.action(i.auth.enter, { email: EMAIL, password: r.password, ip: "smoke", client: "web", device: "Smoke" });
    expect(opened).toMatchObject({ ok: true, stage: "second" });
    if (!opened.ok) return;
    expect(await t.mutation(i.auth.checkSecond, { token: opened.token, code: await totpAt(r.totp, Math.floor(Date.now() / 30_000)) })).toMatchObject({ ok: true });
    const me = await t.query(i.auth.me, { token: opened.token });
    expect(me).toMatchObject({ email: EMAIL });
    const team = await t.run(async (c) => (await c.db.get(me.team!))!);
    expect(team.name).toBe("Smoke test");
    const role = await t.run(async (c) => (await c.db.query("members").withIndex("by_user", (q) => q.eq("user", team.owner)).collect()).map((m) => m.role));
    expect(role).toEqual(["owner"]);
    expect(await t.run(async (c) => (await c.db.query("outbox").collect()).length)).toBe(0);
  });
  test("a second call keeps the authenticator, changes the password and makes nothing new", async () => {
    const t = start(), first = await t.action(i.smoke.prepare, {}), before = await counts(t);
    expect(before).toEqual({ users: 1, teams: 1, members: 1 });
    vi.setSystemTime(Date.UTC(2027, 0, 11, 9, 5));
    const second = await t.action(i.smoke.prepare, {});
    expect(second.totp).toBe(first.totp);
    expect(second.password).not.toBe(first.password);
    expect(await counts(t)).toEqual(before);
    expect(await t.action(i.auth.enter, { email: EMAIL, password: first.password, ip: "smoke", client: "web", device: "Smoke" })).toMatchObject({ ok: false });
    expect(await t.action(i.auth.enter, { email: EMAIL, password: second.password, ip: "smoke", client: "web", device: "Smoke" })).toMatchObject({ ok: true });
  });
  test("credit is $2 after the first call and still $2 after the second", async () => {
    const t = start();
    await t.action(i.smoke.prepare, {});
    expect(await credit(t)).toBe(2 * DOLLAR);
    await t.action(i.smoke.prepare, {});
    expect(await credit(t)).toBe(2 * DOLLAR);
    const grants = await t.run(async (c) => (await c.db.query("ledger").collect()).map((l) => [l.kind, l.amount]));
    expect(grants).toEqual([["grant", 2 * DOLLAR]]);
  });
  test("tops up to $2 once the credit falls under $1", async () => {
    const t = start();
    await t.action(i.smoke.prepare, {});
    await t.run(async (c) => { const team = (await c.db.query("teams").collect())[0]!; await c.db.patch(team._id, { balance: Math.round(0.4 * DOLLAR) }); });
    await t.action(i.smoke.prepare, {});
    expect(await credit(t)).toBe(2 * DOLLAR);
    await t.run(async (c) => { const team = (await c.db.query("teams").collect())[0]!; await c.db.patch(team._id, { balance: Math.round(1.5 * DOLLAR) }); });
    await t.action(i.smoke.prepare, {});
    expect(await credit(t)).toBe(Math.round(1.5 * DOLLAR));
  });
});
