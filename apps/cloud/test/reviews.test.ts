// Reviews by the marketing critics: who may use them, one run at a time, each answer kept as it comes, and nothing left behind when they are deleted.
import { DESK } from "@climbos/engine/desk-parts";
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { Id } from "../convex/_generated/dataModel";
import { internal as i } from "../convex/_generated/api";
import schema from "../convex/schema";
import { DAY, MINUTE, sha256 } from "../convex/lib";
import { DOLLAR } from "../convex/money";

const modules = import.meta.glob("../convex/**/*.ts"), NOW = Date.UTC(2027, 0, 11, 9);
beforeEach(() => { vi.useFakeTimers({ now: NOW }); Object.assign(process.env, { MAIL: "off", STAFF_EMAILS: "boss@climbos.test", SITE_URL: "https://climbos.test" }); });
afterEach(() => { vi.useRealTimers(); });
const start = () => convexTest(schema, modules);
type T = ReturnType<typeof start>;
type Who = { token: string; team: Id<"teams">; user: Id<"users"> };
const said = async (reply: Promise<unknown>) => reply.then(() => "ok", (e) => { const d = typeof e.data === "string" ? JSON.parse(e.data) : e.data; return d ? `${d.code}: ${d.message}` : String(e); });
async function join(t: T, email: string, o: { staff?: boolean; into?: Who; role?: "admin" | "member" | "viewer"; closed?: true } = {}): Promise<Who> {
  const token = `token-${email}`, hash = await sha256(token), { createTeam } = await import("../convex/teams"), { post } = await import("../convex/credits");
  return await t.run(async (c) => {
    const user = await c.db.insert("users", { email, name: email.split("@")[0]!, staff: o.staff === true, recovery: [], createdAt: 1 });
    await c.db.insert("sessions", { hash, user, stage: "full", client: "web", device: "Test", createdAt: 1, seenAt: 1, provedAt: NOW, expiresAt: NOW * 2 });
    if (o.into) { await c.db.insert("members", { team: o.into.team, user, role: o.role ?? "member", joinedAt: 1 }); return { token, user, team: o.into.team }; }
    const team = await createTeam(c, user, email);
    if (o.closed && !(await c.db.query("settings").first())) await c.db.insert("settings", { doors: { critics: false }, by: user, updatedAt: 1 });
    if (!o.closed) await c.db.patch(team, { doors: { critics: true } });
    await post(c, { team, ref: `grant:${email}`, kind: "grant", amount: 10 * DOLLAR, note: "test" });
    return { token, user, team };
  });
}
/** The tools beside the critics, which have doors of their own (desk.test.ts). */
const DESKS = DESK.filter((d) => d.ready).map((d) => d.id);
const at = ({ token, team }: Who) => ({ token, team });
const A = "a".repeat(8) + "-0000-4000-8000-000000000001", B = "a".repeat(8) + "-0000-4000-8000-000000000002";
const ask = (more: object = {}) => ({ uuid: A, title: "shop.example", kind: "page" as const, ask: JSON.stringify({ kind: "page", url: "https://shop.example/" }), seats: ["copy", "offer"], host: "shop.example", ...more });
const make = async (t: T, who: Who, more: object = {}) => { await t.mutation(i.reviews.create, { ...at(who), ...ask(more) }); return { ...at(who), uuid: (more as { uuid?: string }).uuid ?? A }; };
const jpeg = (t: T, words = "one") => t.run((c) => c.storage.store(new Blob([words], { type: "image/jpeg" })));
const count = (t: T) => t.run(async (c) => [(await c.db.query("reviews").collect()).length, (await c.db.query("reviewParts").collect()).length, (await c.db.query("reviewShots").collect()).length, (await c.db.system.query("_storage").collect()).length]);
/** A review with a page read, two answers and advice. */
async function done(t: T, who: Who, more: object = {}) {
  const r = await make(t, who, more), h = { ...r, hold: `hold-${r.uuid}` };
  await t.mutation(i.reviews.claim, h);
  await t.mutation(i.reviews.keepPage, { ...h, material: '{"text":"Warm"}', shots: [{ name: "S1", file: await jpeg(t, r.uuid) }] });
  for (const critic of ["copy", "offer"]) await t.mutation(i.reviews.keepTake, { ...h, critic, body: `{"critic":"${critic}"}` });
  await t.mutation(i.reviews.keepAdvice, { ...h, body: '{"do_first":"Name the reader"}', first: "Name the reader" });
  return r;
}
const CLOSED = "forbidden: Marketing critics isn’t open for this team yet.";

describe("the switch", () => {
  test("open to every team, unless climbOS's owner closes it", async () => {
    const t = start(), ann = await join(t, "ann@x.test"); await t.run((c) => c.db.patch(ann.team, { doors: undefined }));
    expect(await said(t.query(i.reviews.list, at(ann)))).toBe("ok"); expect(await t.query(i.auth.me, { token: ann.token })).toMatchObject({ teams: [{ tools: ["critics", ...DESKS] }] });
  });
  test("closed: nothing can be read or made, and people aren't shown the tool", async () => {
    const t = start(), ann = await join(t, "ann@x.test", { closed: true });
    expect(await said(t.query(i.reviews.list, at(ann)))).toBe(CLOSED); expect(await said(t.mutation(i.reviews.create, { ...at(ann), ...ask() }))).toBe(CLOSED);
    expect(await t.query(i.auth.me, { token: ann.token })).toMatchObject({ teams: [{ tools: DESKS }] });
  });
  test("climbOS's owner opens it for one team or for all, and the API and MCP stay as they are", async () => {
    const t = start(), boss = await join(t, "boss@climbos.test", { staff: true, closed: true }), ann = await join(t, "ann@x.test", { closed: true }), bob = await join(t, "bob@x.test", { closed: true });
    await t.mutation(i.doors.setTeam, { token: boss.token, team: ann.team, door: "critics", open: true });
    expect([await said(t.query(i.reviews.list, at(ann))), await said(t.query(i.reviews.list, at(bob)))]).toEqual(["ok", CLOSED]);
    expect(await t.query(i.auth.me, { token: ann.token })).toMatchObject({ teams: [{ tools: ["critics", ...DESKS] }] });
    expect((await t.query(i.teams.get, at(ann))).doors).toEqual({ api: false, mcp: false, critics: true, council: false, voice: true, copy: true, search: true });
    expect((await t.query(i.doors.list, { token: boss.token })).teams.map((x) => [x.name, x.critics])).toEqual([["ann@x.test", true]]);
    await t.mutation(i.doors.setAll, { token: boss.token, door: "critics", open: true });
    expect(await said(t.query(i.reviews.list, at(bob)))).toBe("ok"); expect((await t.query(i.doors.list, { token: boss.token })).all).toEqual({ api: false, mcp: false, critics: true, council: false, voice: true, copy: true, search: true });
  });
  test("turned off again, a review can't go on", async () => {
    const t = start(), ann = await join(t, "ann@x.test"), r = await make(t, ann); await t.mutation(i.reviews.claim, { ...r, hold: "h1" });
    await t.run(async (c) => { await c.db.patch(ann.team, { doors: {} }); await c.db.insert("settings", { doors: { critics: false }, by: ann.user, updatedAt: 1 }); });
    expect(await said(t.mutation(i.reviews.keepTake, { ...r, hold: "h1", critic: "copy", body: "{}" }))).toBe(CLOSED);
  });
});

describe("making one", () => {
  test("the same start twice makes one review", async () => { const t = start(), ann = await join(t, "ann@x.test"); await make(t, ann); await make(t, ann); expect((await count(t))[0]).toBe(1); });
  test("somebody else's id is refused, and so are bad critics, a viewer and a project that isn't there", async () => {
    const t = start(), ann = await join(t, "ann@x.test"), bob = await join(t, "bob@x.test"), eve = await join(t, "eve@x.test", { into: ann, role: "viewer" }); await make(t, ann);
    expect(await said(t.mutation(i.reviews.create, { ...at(bob), ...ask() }))).toMatch(/^invalid/);
    for (const seats of [["copy"], ["copy", "copy"], ["copy", "Offer!"], Array.from({ length: 7 }, (_, n) => `c${"abcdefg"[n]}`)]) expect(await said(t.mutation(i.reviews.create, { ...at(ann), ...ask({ uuid: B, seats }) }))).toMatch(/^invalid/);
    expect(await said(t.mutation(i.reviews.create, { ...at(eve), ...ask({ uuid: B }) }))).toMatch(/^forbidden/);
    expect(await said(t.mutation(i.reviews.create, { ...at(ann), ...ask({ uuid: B, host: "~0123456789ab" }) }))).toMatch(/^(not_found|invalid)/);
  });
  test("another team never sees it", async () => { const t = start(), ann = await join(t, "ann@x.test"), bob = await join(t, "bob@x.test"); await make(t, ann); expect(await said(t.query(i.reviews.get, { ...at(bob), uuid: A }))).toMatch(/^not_found/); expect(await t.query(i.reviews.list, at(bob))).toMatchObject({ reviews: [] }); });
});

describe("running one", () => {
  test("only one run at a time, and a run that died can be taken over after six minutes", async () => {
    const t = start(), ann = await join(t, "ann@x.test"), r = await make(t, ann);
    expect(await t.mutation(i.reviews.claim, { ...r, hold: "h1" })).toBe(true); expect(await t.mutation(i.reviews.claim, { ...r, hold: "h2" })).toBe(false);
    vi.setSystemTime(NOW + 6 * MINUTE + 1);
    expect(await t.query(i.reviews.get, r)).toMatchObject({ status: "stopped" });
    expect(await t.mutation(i.reviews.claim, { ...r, hold: "h2" })).toBe(true);
    expect(await said(t.mutation(i.reviews.keepTake, { ...r, hold: "h1", critic: "copy", body: "{}" }))).toMatch(/^gone/);
  });
  test("a start that nobody took up, because the server stopped, can be tried again after two minutes", async () => {
    const t = start(), ann = await join(t, "ann@x.test"), r = await make(t, ann), now = async () => (await t.query(i.reviews.get, r)).status;
    expect(await now()).toBe("new"); vi.setSystemTime(NOW + 2 * MINUTE + 1); expect(await now()).toBe("stopped"); expect(await t.mutation(i.reviews.claim, { ...r, hold: "h1" })).toBe(true); expect(await now()).toBe("working");
  });
  test("a team without credit is told so before a page is opened", async () => {
    const t = start(), ann = await join(t, "ann@x.test"), r = await make(t, ann); await t.run((c) => c.db.patch(ann.team, { balance: 0 }));
    expect(await said(t.mutation(i.reviews.claim, { ...r, hold: "h1" }))).toMatch(/^credit: This team has no credits left/); expect((await t.query(i.reviews.get, r)).status).toBe("new");
    await t.mutation(i.reviews.refuse, { ...r, error: "No credits" }); expect(await t.query(i.reviews.get, r)).toMatchObject({ status: "stopped", error: "No credits" });
    const d = await done(t, await join(t, "bob@x.test"), { uuid: B }); await t.mutation(i.reviews.refuse, { ...d, error: "No credits" }); expect((await t.query(i.reviews.get, d)).status).toBe("done");
  });
  test("each answer is there at once, and an answer that comes twice counts once", async () => {
    const t = start(), ann = await join(t, "ann@x.test"), r = await make(t, ann), h = { ...r, hold: "h1" }; await t.mutation(i.reviews.claim, h);
    await t.mutation(i.reviews.keepTake, { ...h, critic: "offer", body: "1" }); await t.mutation(i.reviews.keepTake, { ...h, critic: "offer", body: "2" });
    expect(await t.query(i.reviews.get, r)).toMatchObject({ status: "working", takes: [{ critic: "offer", body: "2" }], advice: null });
    expect(await said(t.mutation(i.reviews.keepTake, { ...h, critic: "brand", body: "1" }))).toMatch(/^invalid/);
  });
  test("it ends with the advice, and a finished one is never run again", async () => {
    const t = start(), ann = await join(t, "ann@x.test"), r = await done(t, ann);
    expect(await t.query(i.reviews.get, r)).toMatchObject({ status: "done", advice: '{"do_first":"Name the reader"}', shots: ["S1"], material: '{"text":"Warm"}' });
    expect(await t.query(i.reviews.list, at(ann))).toMatchObject({ reviews: [{ uuid: A, status: "done", first: "Name the reader", answered: 2, by: "ann" }] });
    expect(await t.mutation(i.reviews.claim, { ...r, hold: "h9" })).toBe(false);
  });
  test("one that stops says why, keeps what it has and can go on without who is missing", async () => {
    const t = start(), ann = await join(t, "ann@x.test"), r = await make(t, ann, { seats: ["copy", "offer", "brand"] }), h = { ...r, hold: "h1" }; await t.mutation(i.reviews.claim, h);
    await t.mutation(i.reviews.keepTake, { ...h, critic: "copy", body: "1" });
    await t.mutation(i.reviews.stop, { ...h, error: "Claude is busy." });
    expect(await t.query(i.reviews.get, r)).toMatchObject({ status: "stopped", error: "Claude is busy.", takes: [{ critic: "copy" }] });
    expect(await said(t.mutation(i.reviews.without, r))).toMatch(/^invalid/); // one critic is no panel
    await t.mutation(i.reviews.claim, { ...r, hold: "h2" }); await t.mutation(i.reviews.keepTake, { ...r, hold: "h2", critic: "offer", body: "1" }); await t.mutation(i.reviews.stop, { ...r, hold: "h2", error: "x" });
    await t.mutation(i.reviews.without, r); expect((await t.query(i.reviews.get, r)).seats).toEqual(["copy", "offer"]);
  });
  test("a page read again replaces the old screens", async () => {
    const t = start(), ann = await join(t, "ann@x.test"), r = await make(t, ann), h = { ...r, hold: "h1" }; await t.mutation(i.reviews.claim, h);
    for (const w of ["one", "two"]) await t.mutation(i.reviews.keepPage, { ...h, material: "{}", shots: [{ name: "S1", file: await jpeg(t, w) }] });
    expect(await count(t)).toEqual([1, 2, 1, 1]);
  });
});

describe("afterwards", () => {
  test("anyone renames it; only who made it or an admin deletes it, with everything it had", async () => {
    const t = start(), ann = await join(t, "ann@x.test"), mia = await join(t, "mia@x.test", { into: ann }), leo = await join(t, "leo@x.test", { into: ann }), r = await done(t, mia);
    await t.mutation(i.reviews.rename, { ...r, ...at(leo), title: "  Spring   page " }); expect((await t.query(i.reviews.get, r)).title).toBe("Spring page");
    expect(await said(t.mutation(i.reviews.remove, { ...r, ...at(leo) }))).toMatch(/^forbidden/);
    await t.mutation(i.reviews.remove, { ...r, ...at(ann) }); expect(await count(t)).toEqual([0, 0, 0, 0]);
  });
  test("a link opens the finished review without who made it, stops when turned off, and a team's own address shows only its own", async () => {
    const t = start(), ann = await join(t, "ann@x.test"), bob = await join(t, "bob@x.test"), r = await done(t, ann);
    const { share } = await t.mutation(i.reviews.share, { ...r, on: true }), open = (host: string | null = null) => t.query(i.reviews.view, { share: share!, host });
    expect((await t.mutation(i.reviews.share, { ...r, on: true })).share).toBe(share);
    const seen = await open(); expect(seen).toMatchObject({ title: "shop.example", advice: '{"do_first":"Name the reader"}', brand: null }); expect(JSON.stringify(seen)).not.toMatch(/ann|token/);
    expect(await t.query(i.reviews.sharedImage, { share: share!, host: null, name: "S1" })).toMatch(/^https?:/);
    await t.run((c) => c.db.patch(bob.team, { domain: { host: "bob.example", verified: true, checkedAt: 1 } } as never)); expect(await open("bob.example")).toBeNull();
    await t.mutation(i.reviews.share, { ...r, on: false }); expect(await open()).toBeNull();
  });
  test("an unfinished one can't be shared", async () => { const t = start(), ann = await join(t, "ann@x.test"), r = await make(t, ann); expect(await said(t.mutation(i.reviews.share, { ...r, on: true }))).toMatch(/^invalid/); });
  test("deleting a project deletes its reviews and no others, and someone else's need an admin", async () => {
    const t = start(), ann = await join(t, "ann@x.test"), mia = await join(t, "mia@x.test", { into: ann }); await done(t, ann); await done(t, ann, { uuid: B, host: "other.example" });
    expect(await said(t.mutation(i.projects.remove, { ...at(mia), hosts: ["shop.example"] }))).toMatch(/^forbidden/);
    await t.mutation(i.projects.remove, { ...at(ann), hosts: ["shop.example"] }); await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect((await t.query(i.reviews.list, at(ann))).reviews.map((x) => x.host)).toEqual(["other.example"]); expect(await count(t)).toEqual([1, 5, 1, 1]);
  });
  test("a project with many reviews loses all of them", async () => {
    const t = start(), ann = await join(t, "ann@x.test"); for (let n = 0; n < 20; n++) await make(t, ann, { uuid: `${A.slice(0, -2)}${10 + n}` });
    await t.mutation(i.projects.remove, { ...at(ann), hosts: ["shop.example"] }); await t.finishAllScheduledFunctions(vi.runAllTimers); expect(await count(t)).toEqual([0, 0, 0, 0]);
  });
  test("a deleted team's reviews are erased with it", async () => {
    const t = start(), ann = await join(t, "ann@x.test"); await done(t, ann); await done(t, ann, { uuid: B });
    await t.run((c) => c.db.patch(ann.team, { deletedAt: NOW - 31 * DAY })); await t.mutation(i.teams.purge, {}); await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect(await count(t)).toEqual([0, 0, 0, 0]);
  });
  test("the round that clears files nobody names leaves its screens alone", async () => {
    const t = start(), ann = await join(t, "ann@x.test"); await done(t, ann); vi.setSystemTime(NOW + 10 * DAY); await t.mutation(i.assets.sweepFiles, {}); expect((await count(t))[3]).toBe(1);
  });
  test("what the critics took is one line of its own in Spending", async () => {
    const t = start(), ann = await join(t, "ann@x.test");
    await t.run(async (c) => { for (const job of ["check", "check", "report"]) await c.db.insert("usage", { team: ann.team, by: ann.user, at: NOW, ref: `r-${Math.random()}`, model: "m", job, act: "act-1", label: "Reviewed shop.example with 2 critics", kind: "critics", input: 1, output: 1, cacheRead: 0, cacheWrite: 0, cost: 1000, charge: 1000, customKey: false } as never); });
    const { lines } = await t.query(i.spending.list, { ...at(ann), from: NOW - DAY, to: NOW + DAY } as never) as { lines: { kind: string; label: string; calls: number }[] };
    expect(lines.filter((l) => l.kind === "critics")).toMatchObject([{ label: "Reviewed shop.example with 2 critics", calls: 3 }]);
  });
});

describe("when the tool is closed again, and tidying up", () => {
  test("a link can still be turned off and a review deleted, and nothing else can be done", async () => {
    const t = start(), ann = await join(t, "ann@x.test"), r = await done(t, ann), { share } = await t.mutation(i.reviews.share, { ...r, on: true }); await t.run(async (c) => { await c.db.patch(ann.team, { doors: {} }); await c.db.insert("settings", { doors: { critics: false }, by: ann.user, updatedAt: 1 }); });
    expect((await t.query(i.shares.listed, at(ann))).links).toMatchObject([{ id: A, kind: "review", title: "shop.example", url: `https://climbos.test/r/${share}` }]);
    expect(await said(t.query(i.reviews.get, r))).toBe(CLOSED); expect(await said(t.mutation(i.reviews.share, { ...r, on: true }))).toBe(CLOSED);
    await t.mutation(i.reviews.share, { ...r, on: false }); expect(await t.query(i.reviews.view, { share: share!, host: null })).toBeNull(); expect((await t.query(i.shares.listed, at(ann))).links).toEqual([]);
    await t.mutation(i.reviews.remove, r); expect(await count(t)).toEqual([0, 0, 0, 0]);
  });
  test("a project's reviews and brief go together without touching its tests; what others made needs an admin", async () => {
    const t = start(), ann = await join(t, "ann@x.test"), mia = await join(t, "mia@x.test", { into: ann }), leo = await join(t, "leo@x.test", { into: ann }), drop = (who: Who, host = "shop.example") => said(t.mutation(i.reviews.removeSite, { ...at(who), host }));
    await done(t, mia); await done(t, mia, { uuid: B, host: "other.example" }); await t.mutation(i.briefs.type, { ...at(mia), host: "shop.example", part: "sells", text: "Rings" });
    await t.run((c) => c.db.insert("projects", { team: ann.team, host: "shop.example", pinned: true, updatedAt: 1 } as never));
    expect(await drop(leo)).toMatch(/^forbidden/); expect(await drop(mia)).toBe("ok"); await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect((await t.query(i.reviews.list, at(ann))).reviews.map((x) => x.host)).toEqual(["other.example"]); expect(await t.run((c) => c.db.query("briefs").collect())).toEqual([]); expect(await t.run((c) => c.db.query("projects").collect())).toHaveLength(1);
    await t.mutation(i.briefs.type, { ...at(mia), host: "shop.example", part: "sells", text: "Rings" }); expect(await drop(leo)).toMatch(/^forbidden/); expect(await drop(ann)).toBe("ok");
  });
  test("a project that was only a name goes with them when it has no tests", async () => {
    const t = start(), ann = await join(t, "ann@x.test"), { host } = await t.mutation(i.projects.named, { ...at(ann), project: "Spring sale" }); await done(t, ann, { host }); await t.mutation(i.reviews.removeSite, { ...at(ann), host }); expect(await t.run((c) => c.db.query("projects").collect())).toEqual([]);
  });
  test("deleting a project needs an admin when a colleague wrote its brief", async () => {
    const t = start(), ann = await join(t, "ann@x.test"), mia = await join(t, "mia@x.test", { into: ann }); await t.mutation(i.briefs.type, { ...at(ann), host: "shop.example", part: "sells", text: "Rings" });
    expect(await said(t.mutation(i.projects.remove, { ...at(mia), hosts: ["shop.example"] }))).toMatch(/^forbidden/); expect(await said(t.mutation(i.projects.remove, { ...at(ann), hosts: ["shop.example"] }))).toBe("ok");
  });
});

describe("by a program", () => {
  const key = async (t: T, who: Who, scopes: string[], k = scopes.join()) => { const token = `cos_live_${k}`, hash = await sha256(token); await t.run(async (c) => { await c.db.patch(who.team, { doors: { critics: true, api: true, mcp: true } }); await c.db.insert("apiKeys", { team: who.team, name: k, hash, tail: "1234", scopes: scopes as never, by: who.user, createdAt: 1 }); }); return { token, team: null }; };
  const app = async (t: T, who: Who, scopes = ["runs:read", "runs:write"]) => { const token = `cos_at_${who.user}`, hash = await sha256(token); await t.run(async (c) => { await c.db.insert("oauthGrants", { kind: "access", hash, client: "c", user: who.user, team: who.team, scopes: scopes as never, family: "f", createdAt: 1, expiresAt: NOW * 2 }); }); return { token, team: null }; };
  test("a key that writes runs a review from start to end, and one that reads only reads", async () => {
    const t = start(), ann = await join(t, "ann@x.test"), w = await key(t, ann, ["runs:read", "runs:write"]), r = await key(t, ann, ["runs:read"]), h = { ...w, uuid: A, hold: "h1" };
    expect(await said(t.mutation(i.reviews.create, { ...r, ...ask() }))).toMatch(/^forbidden/); await t.mutation(i.reviews.create, { ...w, ...ask() }); expect(await t.mutation(i.reviews.claim, h)).toBe(true);
    await t.mutation(i.reviews.keepPage, { ...h, material: "{}", shots: [] }); for (const critic of ["copy", "offer"]) await t.mutation(i.reviews.keepTake, { ...h, critic, body: "{}" }); await t.mutation(i.reviews.keepAdvice, { ...h, body: "{}", first: "Name the reader" });
    expect((await t.query(i.reviews.list, r)).reviews).toMatchObject([{ uuid: A, status: "done", first: "Name the reader", by: null }]); expect(await t.query(i.reviews.get, { ...r, uuid: A })).toMatchObject({ status: "done", by: null });
    expect(await said(t.mutation(i.reviews.share, { ...r, uuid: A, on: true }))).toMatch(/^forbidden/); expect((await t.mutation(i.reviews.share, { ...w, uuid: A, on: true })).share).toBeTruthy();
    expect(await said(t.mutation(i.reviews.remove, { ...r, uuid: A }))).toMatch(/^forbidden/); await t.mutation(i.reviews.remove, { ...w, uuid: A }); expect((await count(t))[0]).toBe(0);
  });
  test("a key opens its own team's reviews alone, and nothing while the critics or its door are closed", async () => {
    const t = start(), ann = await join(t, "ann@x.test"), bob = await join(t, "bob@x.test"), b = await key(t, bob, ["runs:read"], "bob"); await done(t, ann);
    expect(await said(t.query(i.reviews.get, { ...b, uuid: A }))).toMatch(/^not_found/); expect((await t.query(i.reviews.list, b)).reviews).toEqual([]);
    await t.run((c) => c.db.patch(bob.team, { doors: { critics: true } })); expect(await said(t.query(i.reviews.list, b))).toMatch(/^forbidden: The API/);
    await t.run(async (c) => { await c.db.patch(bob.team, { doors: { api: true } }); await c.db.insert("settings", { doors: { critics: false }, by: bob.user, updatedAt: 1 }); }); expect(await said(t.query(i.reviews.list, b))).toBe(CLOSED);
  });
  test("a connected app does what its person may: a member's can't delete a colleague's review", async () => {
    const t = start(), ann = await join(t, "ann@x.test"), mia = await join(t, "mia@x.test", { into: ann }); await key(t, ann, ["runs:read"]); await done(t, ann); const m = await app(t, mia);
    expect(await said(t.mutation(i.reviews.remove, { ...m, uuid: A }))).toMatch(/^forbidden: Someone else/); await t.mutation(i.reviews.remove, { ...(await app(t, ann)), uuid: A }); expect((await count(t))[0]).toBe(0);
  });
  test("the pass of an audit request opens nothing here", async () => {
    const t = start(), ann = await join(t, "ann@x.test"); expect(await said(t.query(i.reviews.list, { token: "cos_rq_x", team: null }))).toMatch(/^signed_out|^forbidden/); expect(await said(t.query(i.reviews.list, { token: ann.token, team: null }))).toMatch(/^invalid/);
  });
  test("a brief is read and written too", async () => {
    const t = start(), ann = await join(t, "ann@x.test"), w = { ...(await key(t, ann, ["runs:read", "runs:write"])), host: "shop.example" }, r = { ...(await key(t, ann, ["runs:read"])), host: "shop.example" };
    await t.mutation(i.briefs.type, { ...w, part: "sells", text: "Rings" }); expect(await t.query(i.briefs.get, r)).toMatchObject({ brief: { sells: { text: "Rings", by: "person" } }, by: null }); expect(await said(t.mutation(i.briefs.type, { ...r, part: "sells", text: "No" }))).toMatch(/^forbidden/);
    expect(await t.mutation(i.briefs.begin, { ...w, hold: "h1" })).toBe(true); await t.mutation(i.briefs.keep, { ...w, hold: "h1", draft: "{}" }); expect((await t.query(i.briefs.list, { token: r.token, team: null })).map((x) => x.host)).toEqual(["shop.example"]);
  });
});

describe("what a second review found", () => {
  const read = ["runs:read", "runs:write"] as never;
  test("an app's hour ends before its token does, so work it started can finish", async () => {
    const t = start(), ann = await join(t, "ann@x.test"); await t.run((c) => c.db.patch(ann.team, { doors: { critics: true, mcp: true } }));
    const grant = await t.run((c) => c.db.insert("oauthGrants", { kind: "code", hash: "code", client: "c", user: ann.user, team: ann.team, scopes: read, family: "f", createdAt: NOW, expiresAt: NOW + MINUTE } as never)), { tokensFor } = await import("../convex/keys");
    const { access, expiresIn } = await t.run(async (c) => await tokensFor(c as never, (await c.db.get(grant as never))!)), touch = () => said(t.mutation(i.keys.touch, { token: access, via: "mcp" })), list = () => said(t.query(i.reviews.list, { token: access, team: null })); expect(expiresIn).toBe(3600);
    vi.setSystemTime(NOW + 59 * MINUTE); expect([await touch(), await list()]).toEqual(["ok", "ok"]); vi.setSystemTime(NOW + 60 * MINUTE + 1); expect([await touch(), await list()]).toEqual([expect.stringMatching(/^signed_out/), "ok"]); vi.setSystemTime(NOW + 67 * MINUTE); expect(await list()).toMatch(/^signed_out/);
  });
  test("a viewer's app reads and can start, retry, write and delete nothing", async () => {
    const t = start(), ann = await join(t, "ann@x.test"), vic = await join(t, "vic@x.test", { into: ann, role: "viewer" }); await done(t, ann); await t.run((c) => c.db.patch(ann.team, { doors: { critics: true, mcp: true } }));
    const token = "cos_at_vic", hash = await sha256(token), v = { token, team: null }; await t.run((c) => c.db.insert("oauthGrants", { kind: "access", hash, client: "c", user: vic.user, team: ann.team, scopes: read, family: "f", createdAt: 1, expiresAt: NOW * 2 } as never));
    expect(await said(t.query(i.reviews.get, { ...v, uuid: A }))).toBe("ok"); for (const r of [t.mutation(i.reviews.create, { ...v, ...ask({ uuid: B }) }), t.mutation(i.reviews.claim, { ...v, uuid: A, hold: "h" }), t.mutation(i.reviews.remove, { ...v, uuid: A }), t.mutation(i.briefs.type, { ...v, host: "shop.example", part: "sells", text: "x" })]) expect(await said(r)).toMatch(/^forbidden/);
  });
  test("many reviews don't use up what the team may ask of Claude otherwise in an hour", async () => {
    const t = start(), ann = await join(t, "ann@x.test"); let n = 0; const ask = (kind: string) => said(t.mutation(i.credits.reserve, { by: { token: ann.token, team: ann.team, act: { id: "a", label: "x", kind } }, ref: `r${n++}`, model: "claude-haiku-5-5", estimate: 1, job: "check", run: null, pastLimit: false } as never));
    for (let k = 0; k < 121; k++) expect(await ask("critics")).toBe("ok"); expect(await ask("questions")).toBe("ok");
    for (let k = 0; k < 119; k++) await ask("questions"); expect(await ask("questions")).toMatch(/^slow_down/); expect(await ask("critics")).toBe("ok");
  });
});

describe("rivals, more pages and pictures", () => {
  const png = (t: T, x: { type?: string; size?: number } = {}) => t.run((c) => c.storage.store(new Blob([new Uint8Array(x.size ?? 9)], { type: x.type ?? "image/png" })));
  const added = async (t: T, who: Who, x: { type?: string; size?: number } = {}) => await t.mutation(i.assets.add, { ...at(who), file: await png(t, x), name: "ad.png", mime: x.type ?? "image/png", size: x.size ?? 9 }) as Id<"assets">;
  const ofPictures = (pictures: Id<"assets">[], more: object = {}) => ask({ kind: "picture", title: "Ad", ask: JSON.stringify({ kind: "picture", form: "ad", count: pictures.length, ...more }), pictures });
  test("the backend counts them too, whatever the form let through", async () => {
    const t = start(), ann = await join(t, "ann@x.test"), many = (n: number) => Array.from({ length: n }, (_, k) => `https://r${k}.example/`), go = (x: object) => said(t.mutation(i.reviews.create, { ...at(ann), ...ask({ ask: JSON.stringify({ kind: "page", url: "https://shop.example/", ...x }) }) }));
    for (const x of [{ pages: many(5) }, { rivals: many(4) }, { rivals: ["file:///etc"] }]) expect(await go(x)).toMatch(/^invalid/); expect((await count(t))[0]).toBe(0); expect(await go({ pages: many(4), rivals: many(3) })).toBe("ok");
  });
  test("pictures move into the review, are replaced by what critics see, and go with it", async () => {
    const t = start(), ann = await join(t, "ann@x.test"), files = [await added(t, ann), await added(t, ann)]; await t.mutation(i.reviews.create, { ...at(ann), ...ofPictures(files) }); const r = { ...at(ann), uuid: A };
    expect(await t.run((c) => c.db.query("assets").collect())).toEqual([]); expect(await t.query(i.reviews.get, r)).toMatchObject({ kind: "picture", shots: ["U1", "U2"] }); expect(await t.query(i.reviews.image, { ...r, name: "U1" })).toMatch(/^https?:/);
    vi.setSystemTime(NOW + 10 * DAY); await t.mutation(i.assets.sweepFiles, {}); await t.mutation(i.assets.sweep, {}); expect((await count(t))[3]).toBe(2);
    const h = { ...r, hold: "h1" }; await t.mutation(i.reviews.claim, h); await t.mutation(i.reviews.keepPage, { ...h, material: "{}", shots: [{ name: "S1", file: await jpeg(t, "a") }, { name: "S2", file: await jpeg(t, "b") }, { name: "R1", file: await jpeg(t, "c") }] });
    expect((await t.query(i.reviews.get, r)).shots).toEqual(["S1", "S2", "R1"]); expect(await count(t)).toEqual([1, 2, 3, 3]); await t.mutation(i.reviews.remove, r); expect(await count(t)).toEqual([0, 0, 0, 0]);
  });
  test("a second press with the same number takes nothing twice", async () => { const t = start(), ann = await join(t, "ann@x.test"), files = [await added(t, ann)]; for (let n = 0; n < 2; n++) await t.mutation(i.reviews.create, { ...at(ann), ...ofPictures(files) }); expect(await count(t)).toEqual([1, 1, 1, 1]); });
  test("what isn't a picture of the team, is too large, too many or in use is refused, and stays where it was", async () => {
    const t = start(), ann = await join(t, "ann@x.test"), bob = await join(t, "bob@x.test"), good = await added(t, ann), go = (pictures: Id<"assets">[], more: object = {}) => said(t.mutation(i.reviews.create, { ...at(ann), ...ofPictures(pictures, more) }));
    expect(await go([await added(t, ann, { type: "application/pdf" })])).toBe("invalid: Use PNG, JPEG or WebP pictures."); expect(await go([await added(t, ann, { size: 10 * 1024 * 1024 + 1 })])).toBe("too_big: A picture can be 10 MB at most.");
    expect(await go([await added(t, bob)])).toMatch(/^not_found/); expect(await go([good, good])).toMatch(/^invalid/); expect(await go([])).toMatch(/^invalid/); expect(await go([good], { count: 2 })).toMatch(/^invalid/); expect(await go(await Promise.all([1, 2, 3, 4, 5].map(() => added(t, ann))))).toMatch(/^invalid/);
    const used = await added(t, ann); await t.run((c) => c.db.patch(used, { linked: true })); expect(await go([used])).toMatch(/^invalid/); expect(await said(t.mutation(i.reviews.create, { ...at(ann), ...ask({ pictures: [good] }) }))).toMatch(/^invalid/);
    expect((await count(t))[0]).toBe(0); expect(await t.run((c) => c.db.get(good))).toBeTruthy(); expect(await go([good])).toBe("ok");
  });
  test("a review keeps as many screens as it can have, and nothing under another name", async () => {
    const t = start(), ann = await join(t, "ann@x.test"), r = await make(t, ann), h = { ...r, hold: "h1" }, names = [...Array.from({ length: 9 }, (_, n) => `S${n + 1}`), "R1", "R2", "R3"]; await t.mutation(i.reviews.claim, h);
    const keep = async (all: string[]) => said(t.mutation(i.reviews.keepPage, { ...h, material: "{}", shots: await Promise.all(all.map(async (name) => ({ name, file: await jpeg(t, name) }))) }));
    for (const bad of [[...names, "S10"], ["R4"], ["U1"], ["S0"], ["../x"]]) expect(await keep(bad)).toMatch(/^invalid/); expect(await keep(names)).toBe("ok"); expect((await t.query(i.reviews.get, r)).shots).toEqual(names);
  });
  test("a link never opens a rival's screen", async () => {
    const t = start(), ann = await join(t, "ann@x.test"), r = await make(t, ann), h = { ...r, hold: "h1" }; await t.mutation(i.reviews.claim, h); await t.mutation(i.reviews.keepPage, { ...h, material: "{}", shots: [{ name: "S1", file: await jpeg(t, "a") }, { name: "R1", file: await jpeg(t, "b") }] });
    for (const critic of ["copy", "offer"]) await t.mutation(i.reviews.keepTake, { ...h, critic, body: "{}" }); await t.mutation(i.reviews.keepAdvice, { ...h, body: "{}", first: "x" }); const { share } = await t.mutation(i.reviews.share, { ...r, on: true }), see = (name: string) => t.query(i.reviews.sharedImage, { share: share!, host: null, name });
    expect(await see("S1")).toMatch(/^https?:/); expect(await see("R1")).toBeNull(); expect(await t.query(i.reviews.image, { ...r, name: "R1" })).toMatch(/^https?:/);
  });
});
