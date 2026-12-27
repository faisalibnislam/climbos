// The email that says a test is ready, or that it paused and needs someone. MAIL=off keeps every email in the outbox.
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { Doc, Id } from "../convex/_generated/dataModel";
import { internal as i } from "../convex/_generated/api";
import { WAITING } from "../convex/listen";
import schema from "../convex/schema";
import { b64url, DAY, randomToken, sha256 } from "../convex/lib";
import { DOLLAR } from "../convex/money";
import { BUSY } from "../convex/ready";
import { BUSY_PAUSE, LISTEN_PAUSE } from "../../../packages/engine/src/claude";

const modules = import.meta.glob("../convex/**/*.ts");
beforeEach(() => {
  Object.assign(process.env, { MAIL: "off", SEAL_KEY: b64url(new Uint8Array(32).fill(7)), STAFF_EMAILS: "", SITE_URL: "https://climbos.test" });
  vi.stubGlobal("fetch", async () => new Response("{}", { status: 404 }));
});
type T = ReturnType<typeof convexTest>;
let current: T | undefined;
/** Lets what a mutation left for a moment later run. */
const settle = async (t: T) => { for (let n = 0; n < 3; n++) { await new Promise((r) => setTimeout(r, 5)); await t.finishInProgressScheduledFunctions(); } };
afterEach(async () => { if (current) await settle(current); current = undefined; vi.unstubAllGlobals(); });

async function setUp(more: Partial<Doc<"users">> = {}) {
  const t = (current = convexTest(schema, modules)), token = randomToken(), hash = await sha256(token), now = Date.now();
  const ids = await t.run(async (c) => {
    const user = await c.db.insert("users", { email: "ann@example.com", name: "Ann", staff: false, recovery: [], totp: "sealed", createdAt: now, ...more });
    const team = await c.db.insert("teams", { name: "Team", owner: user, balance: 0, held: 0, defaults: { spendLimit: 20 * DOLLAR, visitorCount: 10, parallel: 4 }, createdAt: now, updatedAt: now });
    await c.db.insert("members", { team, user, role: "owner", joinedAt: now } as never);
    await c.db.insert("sessions", { hash, user, stage: "full", client: "web", device: "Test", createdAt: now, seenAt: now, provedAt: now, expiresAt: now + DAY });
    return { team, user };
  });
  return { t, token, ...ids };
}
type Who = Awaited<ReturnType<typeof setUp>>;
async function run(who: Who, more: Partial<Doc<"runs">> = {}) {
  const row = { team: who.team, by: who.user, uuid: crypto.randomUUID(), host: "larkfield.example", body: "{}", status: "running" as const, visitors: 2, done: 2, charged: 0, held: 0, limit: 5 * DOLLAR, attempts: 1, place: "cloud" as const, source: "web" as const, date: Date.now(), updatedAt: Date.now(), lease: "L", leaseUntil: Date.now() + 60_000, ...more };
  await who.t.run((c) => c.db.insert("runs", row as never));
  return row.uuid;
}
const save = async (who: Who, uuid: string, more: object) => { await who.t.mutation(i.runs.save, { uuid, by: { lease: "L" }, visits: [], ...more } as never); await settle(who.t); };
const finish = (who: Who, uuid: string, more: object = {}) => save(who, uuid, { status: "finished", score: 71, headline: "Nobody found the delivery price", ...more });
const mails = (who: Who) => who.t.run((c) => c.db.query("outbox").collect());

describe("a finished test", () => {
  test("sends the person who started it one email with the grade and the report", async () => {
    const who = await setUp(), uuid = await run(who);
    await finish(who, uuid);
    const [mail, ...rest] = await mails(who);
    expect(rest).toEqual([]);
    expect(mail).toMatchObject({ to: "ann@example.com", subject: "Your report on larkfield.example is ready" });
    for (const words of [mail!.text, mail!.html!]) { expect(words).toContain(`https://climbos.test/app/tests/${uuid}`); expect(words).toContain("Nobody found the delivery price"); expect(words).toContain("71"); expect(words).toContain("https://climbos.test/app/settings/account"); }
  });
  test("a test without a grade says nothing about one", async () => {
    const who = await setUp();
    const uuid = await run(who, { condition: "slow" });
    await finish(who, uuid);
    // The link holds a random id, and now and then that has a 71 in it.
    const { text } = (await mails(who))[0]!;
    expect(text).toContain(uuid); expect(text.replaceAll(uuid, "")).not.toContain("71");
  });
  test("is told once, also when its report is written again", async () => {
    const who = await setUp(), uuid = await run(who);
    await finish(who, uuid);
    await who.t.run(async (c) => { const r = (await c.db.query("runs").collect())[0]!; await c.db.patch(r._id, { status: "running", lease: "L" }); });
    await finish(who, uuid);
    expect(await mails(who)).toHaveLength(1);
  });
  test("nobody is told who switched it off, was suspended or left the team, or when a team's key started it", async () => {
    for (const more of [{ readyOff: true }, { suspended: true }]) { const who = await setUp(more); await finish(who, await run(who)); expect(await mails(who)).toEqual([]); }
    const left = await setUp();
    await left.t.run(async (c) => { for (const m of await c.db.query("members").collect()) await c.db.delete(m._id); });
    await finish(left, await run(left));
    expect(await mails(left)).toEqual([]);
    const key = await setUp();
    await finish(key, await run(key, { by: undefined, source: "api" }));
    expect(await mails(key)).toEqual([]);
  });
  test("a stopped or deleted test sends nothing", async () => {
    const who = await setUp();
    await save(who, await run(who), { status: "interrupted" });
    await finish(who, await run(who, { deletedAt: Date.now() }));
    expect(await mails(who)).toEqual([]);
  });
  test("a scheduled test sends nothing here: its schedule says what changed", async () => {
    const who = await setUp();
    const schedule = await who.t.run((c) => c.db.insert("schedules", { team: who.team, by: who.user, host: "larkfield.example", url: "https://larkfield.example", kind: "full", setup: "{}", visitors: 2, limit: DOLLAR, every: "week", on: true, nextAt: Date.now() + DAY, drop: 5, hook: "h", createdAt: 1 } as never)) as Id<"schedules">;
    await finish(who, await run(who, { schedule, source: "schedule" }));
    expect(await mails(who)).toEqual([]);
  });
});

describe("tests that belong together", () => {
  test("a comparison sends one email, once every side has ended", async () => {
    const who = await setUp(), a = await run(who, { pair: "p", side: 0, relation: "competitor" }), b = await run(who, { pair: "p", side: 1, relation: "competitor", host: "rival.example" });
    await finish(who, a);
    expect(await mails(who)).toEqual([]);
    await finish(who, b);
    const [mail, ...rest] = await mails(who);
    expect(rest).toEqual([]);
    expect(mail!.subject).toBe("Your comparison for larkfield.example is ready");
    expect(mail!.text).toContain("https://climbos.test/app/compare/p");
  });
  test("a comparison whose last side was stopped still says that the other is ready", async () => {
    const who = await setUp(), a = await run(who, { pair: "p", side: 0, relation: "competitor" }), b = await run(who, { pair: "p", side: 1, relation: "competitor", status: "queued", lease: undefined, leaseUntil: undefined });
    await finish(who, a);
    await who.t.mutation(i.runs.control, { token: who.token, team: who.team, uuid: b, command: "cancel" });
    await settle(who.t);
    expect(await mails(who)).toHaveLength(1);
  });
  test("a test with several audiences sends one email, with the combined grade", async () => {
    const who = await setUp(), study = crypto.randomUUID(), a = await run(who, { study }), b = await run(who, { study });
    await who.t.run((c) => c.db.insert("studies", { team: who.team, uuid: study, host: "larkfield.example", audiences: [{ set: "x", name: "X", run: a }, { set: "y", name: "Y", run: b }], weight: "equal", createdAt: 1 }));
    await finish(who, a, { score: 60 });
    expect(await mails(who)).toEqual([]);
    await finish(who, b, { score: 80 });
    const [mail, ...rest] = await mails(who);
    expect(rest).toEqual([]);
    expect(mail!.text).toContain(`https://climbos.test/app/studies/${study}`);
    expect(mail!.text).toContain("70");
  });
});

test("an email reads little: tests too large to read whole send none, and the report is kept", async () => {
  const who = await setUp(), old = { pair: "p", relation: "competitor" as const, body: JSON.stringify("s".repeat(400_000)) };
  await run(who, { ...old, side: 0, status: "finished" });
  const b = await run(who, { ...old, side: 1 });
  await finish(who, b);
  expect(await mails(who)).toEqual([]);
  expect((await who.t.run((c) => c.db.query("runs").collect())).every((r) => r.status === "finished")).toBe(true);
});

describe("a paused test", () => {
  test("that waits until climbOS can listen again tells nobody by email: it goes on by itself, and finds the pause by the engine's words", async () => {
    const who = await setUp(), uuid = await run(who); await save(who, uuid, { status: "paused", pause: "owner", stage: LISTEN_PAUSE }); expect(await mails(who)).toEqual([]); expect(WAITING).toBe(LISTEN_PAUSE);
  });
  test("says why, and that it waits", async () => {
    for (const [pause, stage, words] of [["limit", "", "500 credits"], ["credit", "", "out of credit"], ["month", "", "this month"], ["owner", BUSY_PAUSE, "busy"]] as const) {
      const who = await setUp(), uuid = await run(who);
      await save(who, uuid, { status: "paused", pause, stage });
      const [mail, ...rest] = await mails(who);
      expect(rest).toEqual([]);
      expect(mail!.subject).toBe("Your test of larkfield.example is paused");
      expect(mail!.text).toContain(words);
      expect(mail!.text).toContain(`https://climbos.test/app/tests/${uuid}`);
    }
  });
  test("the words for a busy Claude are the engine's", () => { expect(BUSY).toBe(BUSY_PAUSE); });
  test("nothing comes when a person paused it, or resumed it at once", async () => {
    const who = await setUp();
    await save(who, await run(who), { status: "paused", pause: "owner", stage: "Visitors are browsing" });
    expect(await mails(who)).toEqual([]);
  });
  test("several audiences that stop for the same reason send one email", async () => {
    const who = await setUp(), study = crypto.randomUUID(), a = await run(who, { study }), b = await run(who, { study });
    await who.t.run((c) => c.db.insert("studies", { team: who.team, uuid: study, host: "larkfield.example", audiences: [{ set: "x", name: "X", run: a }, { set: "y", name: "Y", run: b }], weight: "equal", createdAt: 1 }));
    await save(who, a, { status: "paused", pause: "credit" });
    await save(who, b, { status: "paused", pause: "credit" });
    expect(await mails(who)).toHaveLength(1);
  });
  test("a scheduled test that paused tells its person, who isn't there to see it", async () => {
    const who = await setUp();
    const schedule = await who.t.run((c) => c.db.insert("schedules", { team: who.team, by: who.user, host: "larkfield.example", url: "https://larkfield.example", kind: "full", setup: "{}", visitors: 2, limit: DOLLAR, every: "week", on: true, nextAt: Date.now() + DAY, drop: 5, hook: "h", createdAt: 1 } as never)) as Id<"schedules">;
    await save(who, await run(who, { schedule, source: "schedule" }), { status: "paused", pause: "credit" });
    expect(await mails(who)).toHaveLength(1);
  });
});

test("the switch is a person's own, and on at first", async () => {
  const who = await setUp();
  expect(await who.t.query(i.ready.of, { token: who.token })).toEqual({ on: true });
  await who.t.mutation(i.ready.set, { token: who.token, on: false });
  expect(await who.t.query(i.ready.of, { token: who.token })).toEqual({ on: false });
  await who.t.mutation(i.ready.set, { token: who.token, on: true });
  expect(await who.t.query(i.ready.of, { token: who.token })).toEqual({ on: true });
});
