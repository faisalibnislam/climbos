// Panels: a fixed group of people for one website, and the one line each keeps from every finished test.
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { Doc, Id } from "../convex/_generated/dataModel";
import { internal as i } from "../convex/_generated/api";
import schema from "../convex/schema";
import { b64url, sha256, totpAt } from "../convex/lib";
import { DOLLAR } from "../convex/money";
import { LEAST_PANEL, MEMORY_LENGTH, MOST_MEMORIES, MOST_PANEL } from "../convex/panelRules";

const modules = import.meta.glob("../convex/**/*.ts");
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(Date.UTC(2027, 0, 11, 9));
  Object.assign(process.env, { MAIL: "off", SEAL_KEY: b64url(new Uint8Array(32).fill(7)), STAFF_EMAILS: "boss@climbos.test", SITE_URL: "https://climbos.test" });
});
afterEach(() => { vi.useRealTimers(); });
const start = () => convexTest(schema, modules);
type T = ReturnType<typeof start>;
type Who = { token: string; team: Id<"teams"> };
const problem = async (reply: Promise<unknown>) => reply.then(() => ({ code: "ok", message: "ok" }), (e: { data?: unknown }) => {
  const d = (typeof e.data === "string" ? JSON.parse(e.data) : e.data) as { code: string; message: string } | undefined;
  return d ?? { code: String(e), message: String(e) };
});
const code = async (reply: Promise<unknown>) => (await problem(reply)).code;
const message = async (reply: Promise<unknown>) => (await problem(reply)).message;

async function join(t: T, email: string): Promise<Who> {
  await t.run(async (c) => { if (!(await c.db.query("users").withIndex("by_email", (q) => q.eq("email", email)).unique())) await c.db.insert("users", { email, name: "", staff: false, recovery: [], createdAt: Date.now() }); });
  await t.mutation(i.auth.start, { email, ip: email });
  const mail = await t.run(async (c) => (await c.db.query("outbox").collect()).filter((m) => m.to === email && /^\d{6}/.test(m.subject)).at(-1)!);
  const r = await t.action(i.auth.choose, { email, code: mail.subject.slice(0, 6), password: "three plain copper spoons", ip: email, client: "web", device: "Test" });
  if (!r.ok) throw new Error(r.message);
  const { secret } = await t.mutation(i.auth.beginTotp, { token: r.token });
  await t.mutation(i.auth.confirmTotp, { token: r.token, code: await totpAt(secret, Math.floor(Date.now() / 30_000)), name: "Ann Lee" });
  const { createTeam } = await import("../convex/teams"), { post } = await import("../convex/credits");
  await t.run(async (c) => {
    const u = (await c.db.query("users").withIndex("by_email", (q) => q.eq("email", email)).unique())!;
    if (!u.lastTeam) await c.db.patch(u._id, { lastTeam: await createTeam(c, u._id, "Ann’s team") });
  });
  const team = (await t.query(i.auth.me, { token: r.token })).team as Id<"teams">;
  await t.run(async (c) => { await post(c, { team, ref: `t:${email}`, kind: "grant", amount: 50 * DOLLAR, note: "test" }); });
  return { token: r.token, team };
}
async function add(t: T, by: Who, email: string, role: "member" | "viewer"): Promise<Who> {
  await t.mutation(i.teams.invite, { token: by.token, team: by.team, email, role });
  const p = await join(t, email), invite = (await t.query(i.auth.me, { token: p.token })).invites?.find((x) => x.role === role);
  if (invite) await t.mutation(i.teams.answerInvite, { token: p.token, id: invite.id, accept: true });
  return { token: p.token, team: by.team };
}

const HOST = "larkfield.example", CANT = "This panel can’t be used for this test.";
const crowd = (count: number) => Array.from({ length: count }, (_, n) => ({ id: `p${n + 1}`, name: `Person ${n + 1}`, age: 30 + n, need: "none" }));
const make = (t: T, who: Who, over: Partial<{ host: string; name: string; people: string }> = {}) =>
  t.mutation(i.panels.create, { ...who, host: HOST, name: "Regulars", people: JSON.stringify(crowd(5)), ...over });
const site = JSON.stringify({ setup: { url: `https://${HOST}/`, mode: "task" } });
const of = (type: string) => JSON.stringify({ setup: { subject: { type, title: "Spring sale", files: [], fields: {} } } });
const create = (t: T, who: Who, extra: Record<string, unknown> = {}) =>
  t.mutation(i.runs.create, { ...who, uuid: crypto.randomUUID(), body: site, host: HOST, visitors: 5, limit: 5 * DOLLAR, date: Date.now(), source: "web", place: "cloud", ...extra } as never);
const row = (t: T, uuid: string) => t.run(async (c) => (await c.db.query("runs").withIndex("by_uuid", (q) => q.eq("uuid", uuid)).unique())!);
const notes = (t: T) => t.run(async (c) => c.db.query("panelNotes").collect());
type Memory = { person: string; line: string };
const save = async (t: T, uuid: string, memories: Memory[] | undefined, status: Doc<"runs">["status"] | undefined) => {
  const run = await row(t, uuid), lease = "lease";
  await t.run(async (c) => { await c.db.patch(run._id, { status: "running", lease, leaseUntil: Date.now() + 60_000 }); });
  await t.mutation(i.runs.save, { uuid, by: { lease }, visits: [], done: 5, ...(status ? { status } : {}), ...(memories ? { memories } : {}) });
};
/** A finished test on a panel, a minute after the one before. */
async function play(t: T, who: Who, panel: Id<"panels">, memories?: Memory[], extra: Record<string, unknown> = {}) {
  vi.setSystemTime(Date.now() + 60_000);
  const { uuid } = await create(t, who, { panel, ...extra });
  await save(t, uuid, memories, "finished");
  return uuid;
}
const begin = (t: T, who: Who, panel: Id<"panels">) => t.query(i.panels.start, { ...who, panel });

describe("making a panel", () => {
  test("a member makes one per website; a viewer and another team can't", async () => {
    const t = start(), ann = await join(t, "ann@x.test"), member = await add(t, ann, "me@x.test", "member"), viewer = await add(t, ann, "vi@x.test", "viewer"), bo = await join(t, "bo@x.test");
    expect(await code(make(t, viewer))).toBe("forbidden");
    expect(await code(make(t, { token: bo.token, team: ann.team }))).toBe("not_found");
    const id = await make(t, member, { host: " WWW.Larkfield.example " });
    expect(await message(make(t, ann))).toBe("This website already has a panel. Retire it first.");
    expect(await code(make(t, ann, { host: "other.example" }))).toBe("ok");
    expect(await code(make(t, bo))).toBe("ok"); // the same website in another team
    expect(await t.query(i.panels.ofHost, { ...viewer, host: `www.${HOST}` })).toEqual({ id, name: "Regulars", size: 5, at: Date.now(), tests: 0, last: null, more: false });
    expect(await t.query(i.panels.ofHost, { ...viewer, host: "none.example" })).toBeNull();
  });
  test("nonsense is refused", async () => {
    const t = start(), ann = await join(t, "ann@x.test");
    const bad: Parameters<typeof make>[2][] = [
      { name: " " }, { name: "n".repeat(61) }, { host: " " }, { people: "{" }, { people: "{}" }, { people: "null" },
      { people: JSON.stringify(crowd(LEAST_PANEL - 1)) }, { people: JSON.stringify(crowd(MOST_PANEL + 1)) },
      { people: JSON.stringify([...crowd(5), crowd(1)[0]]) }, { people: JSON.stringify([...crowd(5), null]) }, { people: JSON.stringify([...crowd(5), ["p9"]]) },
      { people: JSON.stringify([...crowd(5), { id: 9 }]) }, { people: JSON.stringify([...crowd(5), { id: "" }]) },
      // Convex can't use these as the keys of what `start` returns.
      { people: JSON.stringify([...crowd(5), { id: "_p" }]) }, { people: JSON.stringify([...crowd(5), { id: "$p" }]) }, { people: JSON.stringify([...crowd(5), { id: "é" }]) },
      { people: JSON.stringify(crowd(5).map((p) => ({ ...p, temperament: "語".repeat(14_000) }))) }, // under 200,000 characters, over 200 KB
    ];
    for (const over of bad) expect(await code(make(t, ann, over)), JSON.stringify(over).slice(0, 80)).toBe("invalid");
    expect(await code(make(t, ann, { people: JSON.stringify(crowd(MOST_PANEL)) }))).toBe("ok");
  });
  test("its people come back identical, character for character, before and after a test", async () => {
    const t = start(), ann = await join(t, "ann@x.test"), people = JSON.stringify(crowd(6).reverse().map((p) => ({ ...p, gender: "Woman", income: "low", face: "w-12", 7: "x" })), null, 1);
    const panel = await make(t, ann, { people });
    expect(await begin(t, ann, panel)).toEqual({ host: HOST, name: "Regulars", people, remembers: {} });
    await play(t, ann, panel, [{ person: "p1", line: "You liked it." }]);
    expect((await begin(t, ann, panel)).people).toBe(people);
  });
  test("no memory is built from a person's gender or income: only the line the runner sent is kept", async () => {
    const t = start(), ann = await join(t, "ann@x.test"), panel = await make(t, ann, { people: JSON.stringify(crowd(5).map((p) => ({ ...p, gender: "zzgender", income: "zzincome" }))) });
    await play(t, ann, panel, crowd(5).map((p) => ({ person: p.id, line: `${p.name} liked it.` })));
    const kept = (await notes(t)).map(({ person, line }) => [person, line]);
    expect(kept).toEqual(crowd(5).map((p) => [p.id, `${p.name} liked it.`]));
    expect(JSON.stringify([await notes(t), (await begin(t, ann, panel)).remembers])).not.toMatch(/zz|gender|income/i);
  });
});

describe("what a panel remembers", () => {
  test("nothing at first, one line each after a test, and the newest five after six, oldest first", async () => {
    const t = start(), ann = await join(t, "ann@x.test"), panel = await make(t, ann);
    expect((await begin(t, ann, panel)).remembers).toEqual({});
    await play(t, ann, panel, [{ person: "p1", line: "one" }, { person: "p2", line: "uno" }]);
    expect((await begin(t, ann, panel)).remembers).toEqual({ p1: ["one"], p2: ["uno"] });
    for (const line of ["two", "three", "four", "five", "six"]) await play(t, ann, panel, [{ person: "p1", line }]);
    const { remembers } = await begin(t, ann, panel);
    expect(remembers).toEqual({ p1: ["two", "three", "four", "five", "six"], p2: ["uno"] });
    expect(remembers.p1).toHaveLength(MOST_MEMORIES);
  });
  test("a second save keeps the first memories; strangers, repeats and empty lines are dropped; a long line is cut", async () => {
    const t = start(), ann = await join(t, "ann@x.test"), panel = await make(t, ann);
    const uuid = await play(t, ann, panel, [
      { person: "p1", line: "x".repeat(500) }, { person: "p1", line: "again" }, { person: "stranger", line: "hello" },
      { person: "p2", line: "one\nline\u0000 \u2028only" }, { person: "p3", line: " \n " }, { person: "p4", line: `${"y".repeat(MEMORY_LENGTH - 1)}😀` },
    ]);
    const kept = { p1: ["x".repeat(MEMORY_LENGTH)], p2: ["one line only"], p4: ["y".repeat(MEMORY_LENGTH - 1)] };
    expect((await begin(t, ann, panel)).remembers).toEqual(kept);
    await save(t, uuid, [{ person: "p1", line: "later" }, { person: "p5", line: "new" }], "finished");
    expect((await begin(t, ann, panel)).remembers).toEqual(kept);
  });
  test("a stopped test's finishers keep their line; a test without a panel, or without memories, leaves none", async () => {
    const t = start(), ann = await join(t, "ann@x.test"), panel = await make(t, ann);
    const { uuid: plain } = await create(t, ann);
    await save(t, plain, [{ person: "p1", line: "no" }], "finished");
    await play(t, ann, panel);
    expect(await notes(t)).toEqual([]);
    const { uuid } = await create(t, ann, { panel });
    // Nothing is kept while the test is still going.
    for (const status of [undefined, "running", "paused"] as const) await save(t, uuid, [{ person: "p1", line: "too early" }], status);
    expect(await notes(t)).toEqual([]);
    await save(t, uuid, [{ person: "p1", line: "yes" }], "interrupted");
    expect((await begin(t, ann, panel)).remembers).toEqual({ p1: ["yes"] });
  });
  test("deleting a test takes its memories at once, and a late save brings none back", async () => {
    const t = start(), ann = await join(t, "ann@x.test"), panel = await make(t, ann);
    const first = await play(t, ann, panel, [{ person: "p1", line: "one" }]);
    await play(t, ann, panel, [{ person: "p1", line: "two" }]);
    await t.mutation(i.runs.remove, { ...ann, uuid: first });
    expect((await begin(t, ann, panel)).remembers).toEqual({ p1: ["two"] });
    await save(t, first, [{ person: "p1", line: "back" }], "finished");
    expect((await begin(t, ann, panel)).remembers).toEqual({ p1: ["two"] });
  });
  test("deleting a website removes its panels, old and new, and what they remember; nothing else, and not a panel made since", async () => {
    const t = start(), ann = await join(t, "ann@x.test"), bo = await join(t, "bo@x.test"), old = await make(t, ann);
    await play(t, ann, old, [{ person: "p1", line: "old" }]);
    await t.mutation(i.panels.retire, { ...ann, panel: old });
    const panel = await make(t, ann), other = await make(t, ann, { host: "other.example" }), theirs = await make(t, bo);
    await play(t, ann, panel, [{ person: "p1", line: "one" }]);
    await play(t, ann, other, [{ person: "p1", line: "elsewhere" }], { host: "other.example" });
    // Left from tests the deletion doesn't reach, and more than one piece.
    await t.run(async (c) => { for (let n = 0; n < 1200; n++) await c.db.insert("panelNotes", { panel, person: "p2", run: `far-${n}`, at: n, line: "x" }); });
    vi.useRealTimers();
    vi.useFakeTimers({ now: Date.UTC(2027, 0, 11, 10) });
    await t.mutation(i.projects.remove, { ...ann, hosts: [HOST] });
    // At once, before the clean-up has run.
    expect(await t.query(i.panels.ofHost, { ...ann, host: HOST })).toBeNull();
    expect(await code(begin(t, ann, panel))).not.toBe("ok");
    const since = await make(t, ann);
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect(await t.run(async (c) => (await c.db.query("panels").collect()).map((p) => p._id))).toEqual([other, theirs, since]);
    expect((await notes(t)).map((x) => x.line)).toEqual(["elsewhere"]);
  });
  test("a long list of tests is forgotten in pieces", async () => {
    vi.useRealTimers();
    vi.useFakeTimers();
    const t = start(), runs = Array.from({ length: 250 }, (_, n) => `r${n}`);
    await t.run(async (c) => {
      const by = await c.db.insert("users", { email: "a@x.test", name: "", staff: false, recovery: [], createdAt: 1 }), { createTeam } = await import("../convex/teams");
      const panel = await c.db.insert("panels", { team: await createTeam(c, by, "A"), host: HOST, name: "R", people: "[]", size: 0, by, at: 1 });
      for (const run of [...runs, "other"]) await c.db.insert("panelNotes", { panel, person: "p1", run, at: 1, line: "x" });
    });
    await t.mutation(i.panels.forget, { runs });
    expect(await notes(t)).toHaveLength(151);
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect((await notes(t)).map((x) => x.run)).toEqual(["other"]);
  });
  test("erasing a test erases any memories it still has", async () => {
    const t = start(), ann = await join(t, "ann@x.test"), panel = await make(t, ann), uuid = await play(t, ann, panel, [{ person: "p1", line: "one" }]);
    const { eraseRun } = await import("../convex/teams");
    await t.run(async (c) => eraseRun(c as never, (await c.db.query("runs").withIndex("by_uuid", (q) => q.eq("uuid", uuid)).unique())!));
    expect(await notes(t)).toEqual([]);
    expect((await begin(t, ann, panel)).remembers).toEqual({});
  });
  test("an erased team leaves no panel and no memory, however many; another team keeps its own", async () => {
    const t = start(), ann = await join(t, "ann@x.test"), bo = await join(t, "bo@x.test"), panel = await make(t, ann), theirs = await make(t, bo);
    await make(t, ann, { host: "other.example" });
    await play(t, bo, theirs, [{ person: "p1", line: "kept" }]);
    await t.run(async (c) => {
      for (let n = 0; n < 1500; n++) await c.db.insert("panelNotes", { panel, person: "p1", run: `gone-${n}`, at: n, line: "x" });
      await c.db.patch(ann.team, { deletedAt: Date.now() - 31 * 86_400_000 });
    });
    vi.useRealTimers();
    vi.useFakeTimers({ now: Date.UTC(2027, 0, 11, 10) });
    await t.mutation(i.teams.purge, {});
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect((await notes(t)).map((x) => x.line)).toEqual(["kept"]);
    expect(await t.run(async (c) => (await c.db.query("panels").collect()).map((p) => p._id))).toEqual([theirs]);
    expect(await t.run(async (c) => c.db.get(ann.team))).toBeNull();
  });
});

describe("who may use a panel, and for what", () => {
  test("another team's member finds nothing", async () => {
    const t = start(), ann = await join(t, "ann@x.test"), bo = await join(t, "bo@x.test"), panel = await make(t, ann), uuid = await play(t, ann, panel);
    for (const who of [bo, { token: bo.token, team: ann.team }]) {
      expect(await code(begin(t, who, panel))).toBe("not_found");
      expect(await code(t.mutation(i.panels.retire, { ...who, panel }))).toBe("not_found");
      expect(await code(t.query(i.panels.previous, { ...who, uuid }))).toBe("not_found");
    }
    expect(await code(t.query(i.panels.ofHost, { token: bo.token, team: ann.team, host: HOST }))).toBe("not_found");
    expect(await t.query(i.panels.ofHost, { ...bo, host: HOST })).toBeNull();
    expect(await message(create(t, bo, { panel }))).toBe(CANT);
  });
  test("a viewer reads about it but doesn't start or retire it", async () => {
    const t = start(), ann = await join(t, "ann@x.test"), viewer = await add(t, ann, "vi@x.test", "viewer"), panel = await make(t, ann), uuid = await play(t, ann, panel);
    expect(await code(begin(t, viewer, panel))).toBe("forbidden");
    expect(await code(t.mutation(i.panels.retire, { ...viewer, panel }))).toBe("forbidden");
    expect(await t.query(i.panels.previous, { ...viewer, uuid })).toBeNull();
  });
  test("an API key that may start tests starts one, and can't make or retire one", async () => {
    const t = start(), ann = await join(t, "ann@x.test"), panel = await make(t, ann), token = "cos_key", hash = await sha256(token);
    await t.run(async (c) => { const by = (await c.db.query("users").first())!._id; await c.db.insert("apiKeys", { team: ann.team, name: "k", hash, tail: "key", scopes: ["runs:read", "runs:write"], by, createdAt: Date.now() }); });
    const key = { token, team: ann.team };
    expect(await begin(t, key, panel)).toMatchObject({ remembers: {} });
    expect(await code(create(t, key, { panel, source: "api" }))).toBe("ok");
    expect(await code(make(t, key, { host: "b.example" }))).toBe("signed_out");
    expect(await code(t.mutation(i.panels.retire, { ...key, panel }))).toBe("signed_out");
  });
  test("a test keeps its panel; another website's, a comparison's and a retired one are refused", async () => {
    const t = start(), ann = await join(t, "ann@x.test"), panel = await make(t, ann);
    const { uuid } = await create(t, ann, { panel });
    expect((await row(t, uuid)).panel).toBe(panel);
    expect((await row(t, (await create(t, ann)).uuid)).panel).toBeUndefined();
    expect(await message(create(t, ann, { panel, host: "other.example" }))).toBe(CANT);
    expect(await message(create(t, ann, { panel, other: { uuid: crypto.randomUUID(), body: site, host: HOST, relation: "versions" } }))).toBe(CANT);
    await t.mutation(i.panels.retire, { ...ann, panel });
    await t.mutation(i.panels.retire, { ...ann, panel }); // twice changes nothing
    expect(await message(create(t, ann, { panel }))).toBe(CANT);
    expect(await code(begin(t, ann, panel))).toBe("invalid");
    expect(await t.query(i.panels.ofHost, { ...ann, host: HOST })).toBeNull();
    // A test that was under way still leaves its memories, and the website may have a new panel.
    await save(t, uuid, [{ person: "p1", line: "one" }], "finished");
    expect(await notes(t)).toHaveLength(1);
    expect(await make(t, ann)).not.toBe(panel);
  });
});

describe("the panel's earlier tests", () => {
  test("a website test follows the panel's website tests, a newsletter its newsletters", async () => {
    const t = start(), ann = await join(t, "ann@x.test"), panel = await make(t, ann), before = (uuid: string) => t.query(i.panels.previous, { ...ann, uuid });
    const one = await play(t, ann, panel), mail = await play(t, ann, panel, undefined, { body: of("newsletter") });
    await play(t, ann, panel, undefined, { panel: undefined }); // the same website, without the panel
    const { uuid: open } = await create(t, ann, { panel }); // never finished
    const two = await play(t, ann, panel), mail2 = await play(t, ann, panel, undefined, { body: of("newsletter") });
    expect(await before(one)).toBeNull();
    expect(await before(mail)).toBeNull();
    expect([await before(two), await before(open), await before(mail2)]).toEqual([one, one, mail]);
    expect(await before((await create(t, ann)).uuid)).toBeNull();
    expect(await t.query(i.panels.ofHost, { ...ann, host: HOST })).toMatchObject({ tests: 4, more: false, last: (await row(t, mail2)).date });
    await t.mutation(i.runs.remove, { ...ann, uuid: one });
    expect(await before(two)).toBeNull();
    expect(await t.query(i.panels.ofHost, { ...ann, host: HOST })).toMatchObject({ tests: 3 });
    expect(await code(before(one))).toBe("not_found");
  });
  test("a test with a trial condition is never compared, whichever of the two came first", async () => {
    const t = start(), ann = await join(t, "ann@x.test"), panel = await make(t, ann), before = (uuid: string) => t.query(i.panels.previous, { ...ann, uuid }), slow = { condition: "slow" };
    const first = await play(t, ann, panel, undefined, slow), one = await play(t, ann, panel), hard = await play(t, ann, panel, undefined, slow), two = await play(t, ann, panel);
    expect(await before(first)).toBeNull();
    expect(await before(one)).toBeNull(); // only a trial came before it
    expect(await before(hard)).toBeNull(); // it is a trial itself
    expect(await before(two)).toBe(one); // the trial in between is passed over
  });
  test("large reports never add up to more than one query may read", async () => {
    const t = start(), ann = await join(t, "ann@x.test"), panel = await make(t, ann), body = JSON.stringify({ pad: "x".repeat(600_000) });
    const finished = (uuid: string): Omit<Doc<"runs">, "_id" | "_creationTime"> => ({ team: ann.team, uuid, panel, host: HOST, body, status: "finished", visitors: 5, done: 5, charged: 0, held: 0, limit: DOLLAR, attempts: 0, place: "cloud", source: "web", subject: "page", date: 1, updatedAt: 1 });
    await t.run(async (c) => { await c.db.insert("runs", { ...finished("site"), subject: undefined }); for (let n = 0; n < 40; n++) await c.db.insert("runs", finished(`r${n}`)); });
    const { uuid } = await create(t, ann, { panel });
    const { tests: seen, more } = (await t.query(i.panels.ofHost, { ...ann, host: HOST }))!;
    expect(more).toBe(true); // so the page can say older tests aren't counted
    expect(seen).toBeGreaterThan(10);
    expect(seen).toBeLessThan(24); // 24 of these are 14.4 MB
    expect(await t.query(i.panels.previous, { ...ann, uuid })).toBeNull(); // too far back to look
  });
});
