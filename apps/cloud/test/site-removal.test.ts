// Deleting a website: large reports go in pieces, the website is gone from the list at once, and nobody erases what others made.
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { Doc, Id } from "../convex/_generated/dataModel";
import { internal as i } from "../convex/_generated/api";
import schema from "../convex/schema";
import { sha256 } from "../convex/lib";
import { DOLLAR } from "../convex/money";

const modules = import.meta.glob("../convex/**/*.ts"), NOW = Date.UTC(2027, 0, 11, 9);
beforeEach(() => { vi.useFakeTimers({ now: NOW }); });
afterEach(() => { vi.useRealTimers(); });
const start = () => convexTest(schema, modules);
type T = ReturnType<typeof start>;
type Who = { token: string; team: Id<"teams">; user: Id<"users"> };
const problem = async (reply: Promise<unknown>) => reply.then(() => ({ code: "ok", message: "" }), (e) => (typeof e.data === "string" ? JSON.parse(e.data) : e.data) ?? { code: String(e), message: "" });

/** Someone signed in, in a team of their own or in `of`'s. */
async function join(t: T, email: string, of?: Who, role: "admin" | "member" = "member"): Promise<Who> {
  const token = `token-${email}`, hash = await sha256(token), { createTeam } = await import("../convex/teams");
  return await t.run(async (c) => {
    const user = await c.db.insert("users", { email, name: email, staff: false, recovery: [], createdAt: 1 });
    await c.db.insert("sessions", { hash, user, stage: "full", client: "web", device: "Test", createdAt: 1, seenAt: 1, expiresAt: NOW * 2 });
    if (of) await c.db.insert("members", { team: of.team, user, role, joinedAt: 1 });
    return { token, user, team: of?.team ?? (await createTeam(c, user, email)) };
  });
}
const HOST = "larkfield.example", kb = (n: number) => JSON.stringify({ text: "x".repeat(n * 1000) });
const put = (t: T, who: Who, count: number, o: Partial<Doc<"runs">> = {}) => t.run(async (c) => {
  for (let n = 0; n < count; n++) await c.db.insert("runs", { team: who.team, by: who.user, uuid: crypto.randomUUID(), host: HOST, body: "{}", status: "finished", score: 70, visitors: 5, done: 5, charged: 0, held: 0, limit: DOLLAR, attempts: 1, place: "cloud", source: "web", date: Date.now(), updatedAt: 1, ...o });
});
const remove = ({ token, team }: Who, t: T, hosts = [HOST]) => t.mutation(i.projects.remove, { token, team, hosts });
const live = (t: T, host = HOST) => t.run(async (c) => (await c.db.query("runs").collect()).filter((r) => r.host === host && !r.deletedAt).length);
const hosts = async (t: T, { token, team }: Who) => (await t.query(i.projects.list, { token, team })).map((p) => p.host);
const later = (ms = 60_000) => vi.setSystemTime(Date.now() + ms);
const settle = (t: T) => t.finishAllScheduledFunctions(vi.runAllTimers);

describe("deleting a website with many large reports", () => {
  test("goes in pieces; the website is gone from the list and its own page at once", async () => {
    const t = start(), ann = await join(t, "ann@x.test"), { token, team } = ann;
    await put(t, ann, 60, { body: kb(120) });
    await put(t, ann, 1, { host: "other.example" });
    await t.mutation(i.projects.set, { token, team, hosts: [HOST], pinned: true });
    await t.run(async (c) => { await c.db.insert("problems", { team, host: HOST, key: "k", title: "t", area: "a", severity: "s", fix: "f", first: 1, last: 1, times: 1, run: "r", finding: "F1", state: "open", missed: 0 }); });
    later();
    const count = await remove(ann, t), left = await live(t);
    expect(count).toBeGreaterThan(5);
    expect(count * 120_000).toBeLessThan(3_000_000); // one piece
    expect(left).toBe(60 - count);
    expect(await hosts(t, ann)).toEqual(["other.example"]);
    expect(await t.query(i.projects.tests, { token, team, host: HOST })).toMatchObject({ tests: [], pinned: false });
    await settle(t);
    expect([await live(t), await live(t, "other.example")]).toEqual([0, 1]);
    expect(await t.run(async (c) => [await c.db.query("projects").collect(), await c.db.query("problems").collect()])).toEqual([[], []]);
  });
  test("a test started meanwhile stays, and brings the website back with what was set since", async () => {
    const t = start(), ann = await join(t, "ann@x.test"), { token, team } = ann;
    await put(t, ann, 40, { body: kb(120) });
    later();
    await remove(ann, t);
    later(500);
    await put(t, ann, 1, { score: 90 });
    await t.mutation(i.projects.set, { token, team, hosts: [HOST], pinned: true });
    const shown = async () => (await t.query(i.projects.list, { token, team })).map((p) => [p.host, p.tests, p.grade, p.pinned]);
    expect(await shown()).toEqual([[HOST, 1, 90, true]]);
    await settle(t);
    expect(await live(t)).toBe(1);
    expect(await shown()).toEqual([[HOST, 1, 90, true]]);
  });
  test("every side of its comparisons goes, a side in another website's comparison stays, and its studies end", async () => {
    const t = start(), ann = await join(t, "ann@x.test"), big = { body: kb(300) };
    await put(t, ann, 12, big);
    await put(t, ann, 1, { pair: "p", side: 0, relation: "competitor", ...big }); await put(t, ann, 1, { pair: "p", side: 1, relation: "competitor", host: "rival.example", ...big });
    await put(t, ann, 1, { pair: "q", side: 0, relation: "competitor", host: "rival.example" }); await put(t, ann, 1, { pair: "q", side: 1, relation: "competitor" });
    await put(t, ann, 1, { study: "s", uuid: "s1", ...big }); await put(t, ann, 1, { study: "s", uuid: "s2", ...big });
    await t.run(async (c) => { await c.db.insert("studies", { team: ann.team, uuid: "s", host: HOST, audiences: [{ set: "a", name: "A", run: "s1" }, { set: "b", name: "B", run: "s2" }], weight: "equal", createdAt: 1 }); });
    later();
    await remove(ann, t);
    await settle(t);
    expect(await t.run(async (c) => (await c.db.query("runs").collect()).filter((r) => !r.deletedAt).map((r) => [r.host, r.pair, r.side]))).toEqual([["rival.example", "q", 0], [HOST, "q", 1]]);
    expect(await t.run(async (c) => (await c.db.query("studies").first())!.deletedAt)).toBeTypeOf("number");
  });
  test("many websites at once share one piece, and all are gone from the list", async () => {
    const t = start(), ann = await join(t, "ann@x.test"), names = Array.from({ length: 10 }, (_, n) => `site${n}.example`);
    for (const host of names) await put(t, ann, 5, { host, body: kb(200) });
    later();
    expect(await remove(ann, t, names)).toBeLessThan(15);
    expect(await hosts(t, ann)).toEqual([]);
    await settle(t);
    for (const host of names) expect(await live(t, host)).toBe(0);
  });
});

describe("who may delete a website", () => {
  const panel = (t: T, who: Who, more: Partial<Doc<"panels">> = {}) => t.run(async (c) => c.db.insert("panels", { team: who.team, host: HOST, name: "R", people: "[]", size: 0, by: who.user, at: 1, ...more }));
  test("a member deletes only their own tests; someone else's, or a program's, need an admin, however far back", async () => {
    const t = start(), ann = await join(t, "ann@x.test"), bo = await join(t, "bo@x.test", ann);
    await put(t, bo, 3); await put(t, ann, 1, { host: "anns.example" }); await put(t, bo, 1, { host: "key.example", by: undefined }); await put(t, bo, 2, { host: "key.example" });
    for (const host of ["anns.example", "key.example"]) expect(await problem(remove(bo, t, [HOST, host]))).toEqual({ code: "forbidden", message: "Only the owner or an admin can do this." });
    expect(await live(t)).toBe(3);
    // The other side of someone else's comparison is no test of this website.
    await put(t, ann, 1, { pair: "q", side: 1, relation: "competitor" });
    expect(await remove(bo, t)).toBe(3);
  });
  test("a panel someone else made needs an admin, also a retired one; your own doesn't", async () => {
    const t = start(), ann = await join(t, "ann@x.test"), bo = await join(t, "bo@x.test", ann), cy = await join(t, "cy@x.test", ann, "admin");
    const refused = { code: "forbidden", message: "Someone else made this website’s panel. Ask the owner or an admin to delete the website." };
    await put(t, bo, 1);
    const theirs = await panel(t, ann, { retiredAt: 5 }), own = await panel(t, bo);
    expect(await problem(remove(bo, t))).toEqual(refused);
    expect(await t.run(async (c) => [(await c.db.get(own))!.retiredAt ?? null, (await c.db.get(theirs))!.retiredAt])).toEqual([null, 5]);
    await t.run(async (c) => { await c.db.delete(theirs); });
    expect((await problem(remove(bo, t))).code).toBe("ok");
    await settle(t);
    await put(t, bo, 1); await panel(t, ann);
    expect(await problem(remove(bo, t))).toEqual(refused);
    expect((await problem(remove(cy, t))).code).toBe("ok");
    await settle(t);
    expect(await t.run(async (c) => c.db.query("panels").collect())).toEqual([]);
  });
});

describe("what else of a website is others'", () => {
  const refused = { code: "forbidden", message: "Only the owner or an admin can do this." };
  test("a member can't delete the access an admin set, not even their own from when they were one", async () => {
    const t = start(), ann = await join(t, "ann@x.test"), bo = await join(t, "bo@x.test", ann), cy = await join(t, "cy@x.test", ann, "admin");
    await put(t, bo, 1);
    const pass = (by: Who) => t.run(async (c) => c.db.insert("passes", { team: ann.team, host: HOST, at: HOST, kind: "header", sealed: "x", by: by.user, savedAt: 1 }));
    for (const by of [ann, bo]) {
      const id = await pass(by);
      expect(await problem(remove(bo, t))).toEqual(refused);
      expect(await t.run((c) => c.db.get(id))).not.toBeNull();
      await t.run((c) => c.db.delete(id));
    }
    await pass(ann);
    expect((await problem(remove(cy, t))).code).toBe("ok"); await settle(t);
    expect(await t.run((c) => c.db.query("passes").collect())).toEqual([]);
  });
  test("a member can't delete somebody else's saved copy; their own goes", async () => {
    const t = start(), ann = await join(t, "ann@x.test"), bo = await join(t, "bo@x.test", ann);
    await put(t, bo, 1);
    const copy = (by: Who) => t.run(async (c) => c.db.insert("copies", { team: ann.team, host: HOST, url: `https://${HOST}/`, file: await c.storage.store(new Blob(["x"])), size: 1, at: 1, pages: [], by: by.user, until: NOW * 2 }));
    const theirs = await copy(ann);
    expect(await problem(remove(bo, t))).toEqual(refused);
    expect(await t.run((c) => c.db.get(theirs))).not.toBeNull();
    await t.run((c) => c.db.delete(theirs)); await copy(bo);
    expect((await problem(remove(bo, t))).code).toBe("ok"); await settle(t);
    expect(await t.run((c) => c.db.query("copies").collect())).toEqual([]);
  });
});

describe("schedules of a deleted website", () => {
  const plan = (t: T, who: Who, host: string, o: Partial<Doc<"schedules">> = {}) => t.run((c) => c.db.insert("schedules", { team: who.team, by: who.user, host, url: `https://${host}/`, kind: "full", setup: "{}", visitors: 5, limit: DOLLAR, every: "week", on: true, nextAt: NOW + 1000, drop: 10, hook: crypto.randomUUID(), createdAt: 1, ...o }));
  test("go off in pieces when they are too large for one, and one made since stays on", async () => {
    const t = start(), ann = await join(t, "ann@x.test"), setup = JSON.stringify({ x: "x".repeat(690_000) });
    await put(t, ann, 1);
    for (let n = 0; n < 14; n++) { await plan(t, ann, n % 5 ? HOST : "other.example", { setup, nextAt: NOW + 1e9 }); later(1000); }
    const on = () => t.run(async (c) => (await c.db.query("schedules").collect()).filter((s) => s.on).map((s) => s.host));
    await remove(ann, t);
    expect((await on()).length).toBeGreaterThan(8); // only one piece so far
    later(1000);
    await plan(t, ann, HOST, { nextAt: NOW + 1e9 });
    await settle(t);
    expect((await on()).sort()).toEqual([HOST, "other.example", "other.example", "other.example"]);
  });
  test("are turned off with it and start nothing, until someone turns one on", async () => {
    const t = start(), ann = await join(t, "ann@x.test"), bea = await join(t, "bea@x.test"), row = (id: Id<"schedules">) => t.run(async (c) => (await c.db.get(id))!);
    await put(t, ann, 1); await put(t, bea, 1);
    const own = [await plan(t, ann, HOST), await plan(t, ann, `www.${HOST}`, { every: "update", waiting: true })], stay = [await plan(t, ann, "other.example"), await plan(t, bea, HOST)], off = await plan(t, ann, HOST, { on: false, problem: "Old reason." });
    await remove(ann, t);
    const problem = "The website was deleted from Websites, so this is off. Turn it on to test it again.";
    for (const id of own) expect(await row(id)).toMatchObject({ on: false, problem });
    for (const id of stay) expect((await row(id)).on).toBe(true);
    expect(await row(off)).toMatchObject({ on: false, problem: "Old reason." });
    later(); await t.mutation(i.schedules.tick, {});
    // A start that was on its way when the website was deleted.
    await t.mutation(i.schedules.start, { id: own[0]! });
    expect((await t.run(async (c) => (await c.db.system.query("_scheduled_functions").collect()).map((f) => (f.args[0] as { id?: string }).id))).filter((id) => own.includes(id as never))).toEqual([]);
    expect(await live(t)).toBe(1); // Bea's
    await t.mutation(i.schedules.change, { token: ann.token, team: ann.team, id: own[0]!, on: true });
    expect(await row(own[0]!)).toMatchObject({ on: true });
    expect((await row(own[0]!)).problem).toBeUndefined();
  });
});
