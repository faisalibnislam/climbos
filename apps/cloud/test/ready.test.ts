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
const STARTING = "This test is already starting. Look for it in your tests, or try again in two minutes.";

test("the first start goes on, a second identical one within two minutes doesn't, and neither makes a test", async () => {
  const t = begin(), who = await owner(t);
  expect(await ask(t, who)).toBe(true);
  expect(await ask(t, who)).toBe(STARTING);
  expect(await ask(t, who, { once: "two" })).toBe(true);
  vi.setSystemTime(Date.now() + 121_000);
  expect(await ask(t, who)).toBe(true);
  expect(await t.run(async (c) => (await c.db.query("runs").take(5)).length)).toBe(0);
});

test("a key whose test exists says so, even while the first start is fresh", async () => {
  const t = begin(), who = await owner(t);
  expect(await ask(t, who, { key: "k" })).toBe(true);
  await create(t, who, { key: "k" });
  expect(await ask(t, who, { key: "k" })).toBe(false);
});

test("viewers, keys that only read, and teams without credit are refused", async () => {
  const t = begin(), who = await owner(t), hash = await sha256("cos_live_read");
  await t.run(async (c) => { const by = (await c.db.query("users").first())!._id; await c.db.insert("apiKeys", { team: who.team, by, hash, scopes: ["runs:read"], name: "r", tail: "read", createdAt: Date.now() } as never); });
  expect(await ask(t, { ...who, token: "cos_live_read" })).toBe("This needs the runs:write permission.");
  await t.run(async (c) => { const m = (await c.db.query("members").withIndex("by_team", (q) => q.eq("team", who.team)).first())!; await c.db.patch(m._id, { role: "viewer" }); });
  expect(await ask(t, who)).toBe("Viewers can read reports but can’t start tests. Ask an admin to make you a member.");
  const poor = begin();
  expect(await ask(poor, await owner(poor, 0))).toBe("This team has no credit left. Ask climbOS for more.");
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
  expect(await ask(t, who)).toBe(true);
});
