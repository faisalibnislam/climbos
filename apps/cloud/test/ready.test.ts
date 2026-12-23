// What a start asks before it pays for something of its own: everything `create` would refuse the team for, and whether it is the first.
import { convexTest } from "convex-test";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { Id } from "../convex/_generated/dataModel";
import { internal as i } from "../convex/_generated/api";
import schema from "../convex/schema";
import { b64url, sha256, totpAt } from "../convex/lib";
import { DOLLAR } from "../convex/money";

const modules = import.meta.glob("../convex/**/*.ts");
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(Date.UTC(2027, 0, 11, 9));
  Object.assign(process.env, { MAIL: "off", SEAL_KEY: b64url(new Uint8Array(32).fill(7)), STAFF_EMAILS: "boss@climbos.test", SITE_URL: "https://climbos.test" });
});
afterEach(() => { vi.useRealTimers(); });
const begin = () => convexTest(schema, modules);
type T = ReturnType<typeof begin>;
const message = async (reply: Promise<unknown>) => reply.then((v) => v, (e: { data?: unknown }) => ((typeof e.data === "string" ? JSON.parse(e.data) : e.data) as { message?: string } | undefined)?.message ?? String(e));

async function owner(t: T, credit = 50) {
  const email = "ann@x.test";
  await t.run(async (c) => { await c.db.insert("users", { email, name: "", staff: false, recovery: [], createdAt: Date.now() }); });
  await t.mutation(i.auth.start, { email, ip: email });
  const mail = await t.run(async (c) => (await c.db.query("outbox").collect()).filter((m) => m.to === email && /^\d{6}/.test(m.subject)).at(-1)!);
  const r = await t.action(i.auth.choose, { email, code: mail.subject.slice(0, 6), password: "three plain copper spoons", ip: email, client: "web", device: "Test" });
  if (!r.ok) throw new Error(r.message);
  const { secret } = await t.mutation(i.auth.beginTotp, { token: r.token });
  await t.mutation(i.auth.confirmTotp, { token: r.token, code: await totpAt(secret, Math.floor(Date.now() / 30_000)), name: "Ann Lee" });
  const { createTeam } = await import("../convex/teams"), { post } = await import("../convex/credits");
  const team = await t.run(async (c) => {
    const u = (await c.db.query("users").withIndex("by_email", (q) => q.eq("email", email)).unique())!;
    const made = await createTeam(c, u._id, "Ann’s team");
    await c.db.patch(u._id, { lastTeam: made });
    if (credit) await post(c, { team: made, ref: "t:1", kind: "grant", amount: credit * DOLLAR, note: "test" });
    return made as Id<"teams">;
  });
  return { token: r.token, team };
}
type Who = Awaited<ReturnType<typeof owner>>;
const ask = (t: T, who: Who, extra: Record<string, unknown> = {}) => message(t.mutation(i.runs.ready, { ...who, host: "larkfield.example", tests: 1, place: "cloud", once: "one", ...extra } as never));
const create = (t: T, who: Who, extra: Record<string, unknown> = {}) => t.mutation(i.runs.create, { ...who, uuid: crypto.randomUUID(), body: JSON.stringify({ setup: {} }), host: "larkfield.example", visitors: 5, limit: 5 * DOLLAR, date: Date.now(), source: "web", place: "cloud", ...extra } as never);
const GO = { go: true, page: null };
const STARTING = "This test is already starting. Look for it in your tests, or try again in two minutes.";

test("the first start goes on, a second identical one within two minutes doesn't, and neither makes a test", async () => {
  const t = begin(), who = await owner(t);
  expect(await ask(t, who)).toEqual(GO);
  expect(await ask(t, who)).toBe(STARTING);
  expect(await ask(t, who, { once: "two" })).toEqual(GO);
  vi.setSystemTime(Date.now() + 121_000);
  expect(await ask(t, who)).toEqual(GO);
  expect(await t.run(async (c) => (await c.db.query("runs").take(5)).length)).toBe(0);
});

test("a start may hold its place for longer, five minutes at most, and one that crashed frees itself then", async () => {
  const t = begin(), who = await owner(t), at = Date.now();
  expect(await ask(t, who, { hold: 300, mark: "a" })).toEqual(GO);
  // A press after three minutes, while the first is still writing.
  vi.setSystemTime(at + 180_000);
  expect(await ask(t, who, { hold: 300, mark: "b" })).toBe(STARTING);
  vi.setSystemTime(at + 299_000);
  expect(await ask(t, who, { hold: 300, mark: "b" })).toBe(STARTING);
  vi.setSystemTime(at + 301_000);
  expect(await ask(t, who, { hold: 300, mark: "b" })).toEqual(GO);
  // The one that hung can't free it, and the one that holds it frees it at once.
  await message(t.mutation(i.runs.release, { ...who, once: "one", mark: "a" } as never));
  expect(await ask(t, who, { mark: "c" })).toBe(STARTING);
  await message(t.mutation(i.runs.release, { ...who, once: "one", mark: "b" } as never));
  expect(await ask(t, who, { hold: 86_400, mark: "c" })).toEqual(GO);
  vi.setSystemTime(at + 301_000 + 301_000);
  expect(await ask(t, who)).toEqual(GO);
});

test("without a length, as an older web server asks, or with one that means nothing, it is two minutes", async () => {
  for (const extra of [{}, { hold: 0 }, { hold: -5 }, { hold: Number.NaN }]) {
    const t = begin(), who = await owner(t), at = Date.now();
    expect(await ask(t, who, extra)).toEqual(GO);
    vi.setSystemTime(at + 119_000);
    expect(await ask(t, who, extra)).toBe(STARTING);
    vi.setSystemTime(at + 121_000);
    expect(await ask(t, who, extra)).toEqual(GO);
  }
});

test("a key whose test exists says so, even while the first start is fresh", async () => {
  const t = begin(), who = await owner(t);
  expect(await ask(t, who, { key: "k" })).toEqual(GO);
  await create(t, who, { key: "k" });
  expect(await ask(t, who, { key: "k" })).toEqual({ go: false, page: null });
});

test("viewers, keys that only read, and teams without credit are refused", async () => {
  const t = begin(), who = await owner(t), hash = await sha256("cos_live_read");
  await t.run(async (c) => { const by = (await c.db.query("users").first())!._id; await c.db.insert("apiKeys", { team: who.team, by, hash, scopes: ["runs:read"], name: "r", tail: "read", createdAt: Date.now() } as never); });
  expect(await ask(t, { ...who, token: "cos_live_read" })).toBe("This needs the runs:write permission.");
  await t.run(async (c) => { const m = (await c.db.query("members").withIndex("by_team", (q) => q.eq("team", who.team)).first())!; await c.db.patch(m._id, { role: "viewer" }); });
  expect(await ask(t, who)).toBe("Viewers can read reports but can’t start tests. Ask an admin to make you a member.");
  const poor = begin();
  expect(await ask(poor, await owner(poor, 0))).toBe("This team has no credits left. Ask climbOS for more.");
});

test("too many waiting, too many today and a sign-in nobody made are refused, for every test it would start", async () => {
  const t = begin(), who = await owner(t);
  expect(await ask(t, who, { signedIn: true })).toBe("Sign in to the website first.");
  for (let n = 0; n < 19; n++) await create(t, who);
  expect(await ask(t, who, { tests: 2 })).toBe("20 tests are waiting already. Let some finish first.");
  await t.run(async (c) => {
    for (const r of await c.db.query("runs").take(30)) await c.db.patch(r._id, { status: "finished" });
    const row = (await c.db.query("limits").withIndex("by_key", (q) => q.eq("key", `runs:${who.team}`)).unique())!;
    await c.db.patch(row._id, { count: 99 });
  });
  expect(await ask(t, who, { tests: 2 })).toBe("This team has started 100 tests today. Try again tomorrow.");
  expect(await ask(t, who)).toEqual(GO);
});

const keep = (t: T, who: Who, page: string, once = "one") => message(t.mutation(i.runs.keepPage, { ...who, once, page }));
const release = (t: T, who: Who, once = "one") => message(t.mutation(i.runs.release, { ...who, once }));

test("a released start may go again at once, with the page it paid for, for 30 minutes", async () => {
  const t = begin(), who = await owner(t);
  await ask(t, who);
  expect(await keep(t, who, "the page")).toBeNull();
  expect(await ask(t, who)).toBe(STARTING);
  expect(await release(t, who)).toBeNull();
  expect(await ask(t, who)).toEqual({ go: true, page: "the page" });
  expect(await ask(t, who, { once: "two" })).toEqual(GO);
  await release(t, who);
  await keep(t, who, "a later page");
  vi.setSystemTime(Date.now() + 29 * 60_000);
  expect(await ask(t, who)).toEqual({ go: true, page: "a later page" });
  vi.setSystemTime(Date.now() + 2 * 60_000);
  expect(await ask(t, who)).toEqual(GO);
  expect(await keep(t, who, "x".repeat(40_001))).toBe("That results page is too long to keep.");
});

test("a start that hung can't free a later one: only the mark that took the place gives it back", async () => {
  const t = begin(), who = await owner(t), free = (mark?: string) => message(t.mutation(i.runs.release, { ...who, once: "one", ...(mark ? { mark } : {}) }));
  expect(await ask(t, who, { mark: "first" })).toEqual(GO);
  vi.setSystemTime(Date.now() + 121_000);
  expect(await ask(t, who, { mark: "second" })).toEqual(GO);
  // The first gives up only now, and so does a program that sends no mark.
  expect(await free("first")).toBeNull();
  expect(await free()).toBeNull();
  expect(await ask(t, who, { mark: "third" })).toBe(STARTING);
  expect(await free("second")).toBeNull();
  expect(await ask(t, who, { mark: "third" })).toEqual(GO);
});

test("one team can't read or release another's start, and a viewer can do neither", async () => {
  const t = begin(), who = await owner(t);
  const { createTeam } = await import("../convex/teams"), { post } = await import("../convex/credits");
  const other = await t.run(async (c) => {
    const team = await createTeam(c, (await c.db.query("users").first())!._id, "Second team");
    await post(c, { team, ref: "t:2", kind: "grant", amount: 5 * DOLLAR, note: "test" });
    return { token: who.token, team: team as Id<"teams"> };
  });
  await ask(t, who); await keep(t, who, "private");
  expect(await release(t, other)).toBeNull();
  expect(await ask(t, who)).toBe(STARTING);
  expect(await ask(t, other)).toEqual(GO);
  await t.run(async (c) => { const m = (await c.db.query("members").withIndex("by_team", (q) => q.eq("team", who.team)).first())!; await c.db.patch(m._id, { role: "viewer" }); });
  expect(await release(t, who)).toMatch(/^Viewers can read/);
  expect(await keep(t, who, "x")).toMatch(/^Viewers can read/);
  expect(await release(t, { ...who, token: "nobody" })).not.toBeNull();
});
