// Bugs found in the audit of 2026-12-23. No test reaches Claude, Polar or a mail server: a fake fetch answers.
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { Doc, Id } from "../convex/_generated/dataModel";
import { internal as i } from "../convex/_generated/api";
import schema from "../convex/schema";
import { b64url, DAY, netOf, randomToken, sha256, totpAt } from "../convex/lib";
import { DOLLAR } from "../convex/money";

const modules = import.meta.glob("../convex/**/*.ts");
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(Date.UTC(2027, 0, 11, 9));
  Object.assign(process.env, { MAIL: "off", SEAL_KEY: b64url(new Uint8Array(32).fill(7)), STAFF_EMAILS: "boss@climbos.test", SITE_URL: "https://climbos.test" });
  vi.stubGlobal("fetch", async () => new Response("{}", { status: 404 }));
});
let current: T | undefined;
afterEach(async () => {
  for (let n = 0; n < 5 && current; n++) { await new Promise((r) => setTimeout(r, 20)); await current.finishInProgressScheduledFunctions(); }
  current = undefined;
  vi.useRealTimers(); vi.unstubAllGlobals();
}, 60_000);
const start = () => (current = convexTest(schema, modules));
type T = ReturnType<typeof convexTest>;
const code = async (reply: Promise<unknown>) => reply.then(() => "ok", (e) => { const d = e.data; return (typeof d === "string" ? JSON.parse(d) : d)?.code ?? String(e); });

/** Someone signed in through both steps, and a team they own. */
async function someone(t: T, email: string, more: Partial<Doc<"users">> = {}) {
  const token = randomToken(), hash = await sha256(token), now = Date.now();
  return await t.run(async (c) => {
    const user = await c.db.insert("users", { email, name: email.split("@")[0]!, staff: false, recovery: [], totp: "sealed", createdAt: now, ...more });
    const team = await c.db.insert("teams", { name: "Team", doors: { api: true, mcp: true }, owner: user, balance: 0, held: 0, defaults: { spendLimit: 20 * DOLLAR, visitorCount: 10, parallel: 4 }, createdAt: now, updatedAt: now });
    await c.db.insert("members", { team, user, role: "owner", joinedAt: now } as never);
    await c.db.insert("sessions", { hash, user, stage: "full", client: "web", device: "Test", createdAt: now, seenAt: now, provedAt: now, expiresAt: now + DAY });
    return { token, team, user };
  });
}
type Who = Awaited<ReturnType<typeof someone>>;
const joins = (t: T, who: Who, team: Id<"teams">, role: "admin" | "member") => t.run(async (c) => { await c.db.insert("members", { team, user: who.user, role, joinedAt: Date.now() } as never); });
const runRow = (team: Id<"teams">, more: Partial<Doc<"runs">> = {}) => ({ team, uuid: crypto.randomUUID(), host: "example.com", body: "{}", status: "finished" as const, visitors: 2, done: 2, charged: 0, held: 0, limit: DOLLAR, attempts: 0, place: "cloud" as const, source: "web" as const, date: Date.now(), updatedAt: Date.now(), ...more });
const topUp = (by: Id<"users">) => ({ on: true, pack: 10, below: 5 * DOLLAR, monthLimit: 100 * DOLLAR, by });

describe("erasing a deleted team", () => {
  test("leaves nothing behind, however much it had, and doesn't hold up the next team", async () => {
    const t = start(), a = await someone(t, "ann@example.com"), b = await someone(t, "bo@example.com");
    await t.run(async (c) => {
      for (let n = 0; n < 1200; n++) await c.db.insert("notes", { team: a.team, host: "example.com", at: n, text: "x", createdAt: 1 } as never);
      // Together more than one function may read.
      for (let n = 0; n < 40; n++) await c.db.insert("visitorSets", { team: a.team, setId: `s${n}`, name: "Set", people: "p".repeat(700_000), count: 1, updatedAt: 1 });
      await c.db.insert("chatJobs", { team: a.team, by: a.user, uuid: "j", kind: "ask", label: "Asked", app: "x", status: "done", input: "private words", answers: "{}", step: 1, steps: 1, createdAt: 1, updatedAt: 1 });
      await c.db.patch(a.team, { deletedAt: Date.now() - 32 * DAY });
      await c.db.patch(b.team, { deletedAt: Date.now() - 31 * DAY });
    });
    const read: number[] = [];
    for (let n = 0; n < 60; n++) {
      const before = await t.run(async (c) => (await c.db.query("visitorSets").collect()).length);
      await t.mutation(i.teams.purge, {});
      read.push(before - (await t.run(async (c) => (await c.db.query("visitorSets").collect()).length)));
    }
    expect(Math.max(...read)).toBeLessThan(20); // 20 × 0.7 MB is near the most one function may read
    expect(await t.run(async (c) => ({ notes: (await c.db.query("notes").collect()).length, sets: (await c.db.query("visitorSets").collect()).length, jobs: (await c.db.query("chatJobs").collect()).length, teams: (await c.db.query("teams").collect()).length }))).toEqual({ notes: 0, sets: 0, jobs: 0, teams: 0 });
  });
});

describe("schedules", () => {
  test("many large ones due together are spread over several turns", async () => {
    const t = start(), a = await someone(t, "ann@example.com"), now = Date.now();
    await t.run(async (c) => { for (let n = 0; n < 24; n++) await c.db.insert("schedules", { team: a.team, by: a.user, host: "example.com", url: "https://example.com", kind: "full", setup: JSON.stringify("s".repeat(700_000)), visitors: 2, limit: DOLLAR, every: "week", on: true, nextAt: now - 1000 + n, drop: 5, hook: `h${n}`, createdAt: 1 } as never); });
    const due = () => t.run(async (c) => (await c.db.query("schedules").withIndex("by_next", (q) => q.eq("on", true).lte("nextAt", now)).collect()).length);
    await t.mutation(i.schedules.tick, {});
    const left = await due();
    // Fewer than 20 of 700 KB in one turn stays under the 16 MB one mutation may read. All 24 would not.
    expect(24 - left).toBeLessThan(20);
    expect(left).toBeLessThan(24);
  });
});

describe("signing in", () => {
  test("Google opens the Mac app only for someone in the owner's own team", async () => {
    const t = start(), a = await someone(t, "ann@example.com");
    const google = () => t.mutation(i.auth.google, { email: "ann@example.com", ip: "1", client: "mac", device: "Mac" });
    expect(await google()).toMatchObject({ ok: false, reason: "mac" });
    const boss = await someone(t, "boss@climbos.test", { staff: true }); await t.run(async (c) => { await c.db.insert("members", { team: boss.team, user: a.user, role: "member", joinedAt: 1 }); });
    expect(await google()).toMatchObject({ ok: true, stage: "second" });
  });
  test("someone taken off the staff list loses staff access at once", async () => {
    const t = start(), boss = await someone(t, "boss@climbos.test", { staff: true });
    expect(await code(t.query(i.admin.overview, { token: boss.token }))).toBe("ok");
    process.env.STAFF_EMAILS = "other@climbos.test";
    expect(await code(t.query(i.admin.overview, { token: boss.token }))).not.toBe("ok");
    expect(await t.query(i.auth.me, { token: boss.token })).toMatchObject({ staff: false });
  });
  test("an old half-finished sign-in can't replace an authenticator set up since", async () => {
    const t = start(), token = randomToken(), hash = await sha256(token), now = Date.now();
    const user = await t.run(async (c) => {
      const u = await c.db.insert("users", { email: "ann@example.com", name: "Ann", staff: false, recovery: [], createdAt: now });
      await c.db.insert("sessions", { hash, user: u, stage: "setup", client: "web", device: "Old", createdAt: now, seenAt: now, expiresAt: now + DAY });
      return u;
    });
    const { secret } = await t.mutation(i.auth.beginTotp, { token });
    await t.run((c) => c.db.patch(user, { totp: "set up on another device" }));
    expect(await code(t.mutation(i.auth.beginTotp, { token }))).not.toBe("ok");
    expect(await code(t.mutation(i.auth.confirmTotp, { token, code: await totpAt(secret, Math.floor(Date.now() / 30_000)) }))).not.toBe("ok");
    expect((await t.run((c) => c.db.get(user)))!.totp).toBe("set up on another device");
  });
  test("deleting an account takes the bell and saved searches with it", async () => {
    const t = start(), a = await someone(t, "ann@example.com"), b = await someone(t, "bo@example.com");
    await joins(t, b, a.team, "member");
    await t.run(async (c) => {
      await c.db.delete(b.team);
      await c.db.insert("savedSearches", { team: a.team, user: b.user, query: "checkout", plan: "{}", known: [], email: false, createdAt: 1 });
    });
    await t.mutation(i.auth.deleteAccount, { token: b.token });
    expect(await t.run(async (c) => (await c.db.query("savedSearches").collect()).length)).toBe(0);
  });
});

describe("abuse while sign-up is open", () => {
  const openUp = (t: T, by: Id<"users">) => t.run(async (c) => { await c.db.insert("settings", { openSignUp: true, by, updatedAt: 1 } as never); });
  test("a new account without credit can invite ten people a day, over all its teams", async () => {
    const t = start(), a = await someone(t, "ann@example.com");
    await openUp(t, a.user);
    const second = await t.mutation(i.teams.create, { token: a.token, name: "Two" }) as Id<"teams">;
    const send = (n: number) => code(t.mutation(i.teams.invite, { token: a.token, team: n % 2 ? a.team : second, email: `p${n}@example.com`, role: "member" }));
    for (let n = 0; n < 10; n++) expect(await send(n)).toBe("ok");
    expect(await send(10)).toBe("slow_down");
    const { post } = await import("../convex/credits");
    await t.run(async (c) => { await post(c, { team: a.team, ref: "g", kind: "grant", amount: DOLLAR, note: "test" }); });
    expect(await send(11)).toBe("ok"); // a team climbOS knows may go on
  });
  test("one network can't use up the day's new accounts by changing its address", async () => {
    const t = start(), a = await someone(t, "ann@example.com");
    await openUp(t, a.user);
    const from = (n: number, ip: string) => code(t.mutation(i.auth.start, { email: `n${n}@example.com`, ip }));
    for (let n = 0; n < 20; n++) expect(await from(n, `2001:db8:1:2::${n + 1}`)).toBe("ok");
    expect(await from(20, "2001:db8:1:2:aaaa::9")).toBe("slow_down");
    expect(await from(21, "2001:db8:1:3::1")).toBe("ok");
  });
  test("networks", () => {
    expect(netOf("203.0.113.9")).toBe("203.0.113.9");
    expect(netOf("::ffff:203.0.113.9")).toBe("203.0.113.9");
    expect(netOf("2001:0db8:1:2:3:4:5:6")).toBe(netOf("2001:db8:1:2::1"));
    expect(netOf("2001:db8::1")).toBe("2001:db8:0:0::/64");
  });
  test("a sign-in window is for members of a team that can start a test", async () => {
    const t = start(), a = await someone(t, "ann@example.com"), b = await someone(t, "bo@example.com"), begin = (who: Who) => code(t.mutation(i.signIns.begin, { token: who.token, team: a.team }));
    expect(await begin(a)).toBe("credit");
    await t.run(async (c) => { await c.db.patch(a.team, { balance: DOLLAR }); await c.db.insert("members", { team: a.team, user: b.user, role: "viewer", joinedAt: 1 } as never); });
    expect(await begin(a)).toBe("ok");
    expect(await begin(b)).toBe("forbidden");
  });
});

test("a schedule says what all its audiences together may spend", async () => {
  const t = start(), a = await someone(t, "ann@example.com");
  const audience = (set: string, limit: number) => ({ set, name: set, setup: "{}", visitors: 3, limit });
  await t.run(async (c) => { const row = { team: a.team, by: a.user, host: "a.example", url: "https://a.example", every: "week", on: true, nextAt: 1, lastAt: 0, setup: "{}", visitors: 3, limit: 5, kind: "full", drop: 10, hook: "h", createdAt: 1 }; await c.db.insert("schedules", { ...row, audiences: [audience("x", 5), audience("y", 20)] } as never); await c.db.insert("schedules", { ...row, hook: "i" } as never); });
  expect((await t.query(i.schedules.list, { token: a.token, team: a.team })).map((s) => s.most)).toEqual([25, 5]);
});
test("an open problem stays on the list however many are fixed", async () => {
  const t = start(), a = await someone(t, "ann@example.com");
  await t.run(async (c) => { for (let n = 0; n < 1001; n++) await c.db.insert("problems", { team: a.team, host: n < 1000 ? "a.example" : "z.example", key: `k${n}`, title: `P${n}`, area: "Trust", severity: "low", fix: "", first: 1, last: n, times: 1, run: "r", finding: "F1", state: n < 1000 ? "fixed" : "open", missed: 0 } as never); });
  const list = await t.query(i.problems.list, { token: a.token, team: a.team });
  expect(list).toHaveLength(1000);
  expect(list.filter((p) => p.state === "open").map((p) => p.host)).toEqual(["z.example"]);
});

describe("the assistant", () => {
  test("a proposal is taken once", async () => {
    const t = start(), a = await someone(t, "ann@example.com"), at = { token: a.token, team: a.team };
    const id = await t.mutation(i.chats.save, { ...at, title: "Hi", body: JSON.stringify({ messages: [], pending: { kind: "approve", id: "p1" }, results: [] }) });
    const take = () => code(t.mutation(i.chats.take, { ...at, id, pending: "p1", body: JSON.stringify({ messages: [], pending: null, results: [] }) }));
    expect(await take()).toBe("ok");
    expect(await take()).toBe("taken");
  });
});

describe("keys", () => {
  test("a key that reads reports gets the branding a report carries, and only that way", async () => {
    const t = start(), a = await someone(t, "ann@example.com"), token = `cos_live_${randomToken()}`, hash = await sha256(token);
    await t.run(async (c) => { await c.db.insert("apiKeys", { team: a.team, by: a.user, name: "K", hash, tail: "x", scopes: ["runs:read"], createdAt: 1 } as never); });
    expect(await code(t.query(i.shares.brand, { token, team: null, report: true }))).toBe("ok");
    expect(await code(t.query(i.shares.brand, { token, team: null }))).toBe("forbidden");
  });
});

describe("automatic top-up", () => {
  test("ends when the team changes hands: the card is the old owner's", async () => {
    const t = start(), a = await someone(t, "ann@example.com"), b = await someone(t, "bo@example.com");
    await joins(t, b, a.team, "admin");
    await t.run((c) => c.db.patch(a.team, { topUp: { ...topUp(a.user), order: "ord_1" } }));
    await t.mutation(i.teams.handOver, { token: a.token, team: a.team, user: b.user });
    expect((await t.run((c) => c.db.get(a.team)))!.topUp).toMatchObject({ on: false, order: "ord_1" }); // an order on its way is still known, so its payment is
  });
  test("never charges for a deleted team", async () => {
    const t = start(), a = await someone(t, "ann@example.com"), { topUpIfLow } = await import("../convex/topUp");
    await t.run(async (c) => { await c.db.patch(a.team, { topUp: topUp(a.user), deletedAt: Date.now() }); await topUpIfLow(c, (await c.db.get(a.team))!); });
    expect((await t.run((c) => c.db.get(a.team)))!.topUp!.waitUntil).toBeUndefined();
  });
});

describe("tests", () => {
  test("a member's connected app can't delete someone else's test", async () => {
    const t = start(), a = await someone(t, "ann@example.com"), b = await someone(t, "bo@example.com"), token = `cos_at_${randomToken()}`, hash = await sha256(token);
    await joins(t, b, a.team, "member");
    const [theirs, own] = [runRow(a.team, { by: a.user }), runRow(a.team, { by: b.user })];
    await t.run(async (c) => {
      await c.db.insert("runs", theirs); await c.db.insert("runs", own);
      await c.db.insert("oauthGrants", { hash, family: "f", client: "c", kind: "access", user: b.user, team: a.team, scopes: ["runs:read", "runs:write"], expiresAt: Date.now() + DAY, createdAt: 1 } as never);
    });
    expect(await code(t.mutation(i.runs.remove, { token, team: a.team, uuid: theirs.uuid }))).toBe("forbidden");
    expect(await code(t.mutation(i.runs.remove, { token, team: a.team, uuid: own.uuid }))).toBe("ok");
  });
  test("a test whose server kept breaking off says so and tells the team's webhook", async () => {
    const t = start(), a = await someone(t, "ann@example.com"), run = runRow(a.team, { by: a.user, status: "running", done: 0, attempts: 4, lease: "gone", leaseUntil: Date.now() - 1000 });
    await t.run(async (c) => { await c.db.insert("runs", run); await c.db.insert("webhooks", { team: a.team, url: "https://hooks.example.com/x", secret: "whsec_x", events: ["run.failed"], createdAt: 1 }); });
    await t.mutation(i.runs.claim, {});
    const got = await t.run(async (c) => ({ run: await c.db.query("runs").withIndex("by_uuid", (q) => q.eq("uuid", run.uuid)).unique(), sent: await c.db.query("deliveries").collect(), body: (await c.db.query("bodies").collect())[0]?.body }));
    expect(got.run).toMatchObject({ status: "failed" });
    expect(got.run!.headline).toMatch(/server/);
    expect(JSON.parse(got.body!)).toMatchObject({ status: "failed", failure: got.run!.headline });
    expect(got.sent.map((d) => d.event)).toEqual(["run.failed"]);
  });
});
