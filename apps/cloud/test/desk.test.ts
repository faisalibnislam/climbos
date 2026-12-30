// The desk tools' results: who may use which tool, one run at a time, links, and nothing left behind when they are deleted. The same for every tool, so only the doors are looked at for each.
import { DESK } from "@climbos/engine/desk-parts";
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { Id } from "../convex/_generated/dataModel";
import { internal as i } from "../convex/_generated/api";
import schema from "../convex/schema";
import { DAY, HOUR, MINUTE, sha256 } from "../convex/lib";
import { DOLLAR } from "../convex/money";

const modules = import.meta.glob("../convex/**/*.ts"), NOW = Date.UTC(2027, 0, 11, 9);
beforeEach(() => { vi.useFakeTimers({ now: NOW }); Object.assign(process.env, { MAIL: "off", STAFF_EMAILS: "boss@climbos.test", SITE_URL: "https://climbos.test" }); });
afterEach(() => { vi.useRealTimers(); });
const start = () => convexTest(schema, modules);
type T = ReturnType<typeof start>;
type Who = { token: string; team: Id<"teams">; user: Id<"users"> };
const said = async (reply: Promise<unknown>) => reply.then(() => "ok", (e) => { const d = typeof e.data === "string" ? JSON.parse(e.data) : e.data; return d ? `${d.code}: ${d.message}` : String(e); });
async function join(t: T, email: string, o: { staff?: boolean; into?: Who; role?: "admin" | "member" | "viewer" } = {}): Promise<Who> {
  const token = `token-${email}`, hash = await sha256(token), { createTeam } = await import("../convex/teams"), { post } = await import("../convex/credits");
  return await t.run(async (c) => {
    const user = await c.db.insert("users", { email, name: email.split("@")[0]!, staff: o.staff === true, recovery: [], createdAt: 1 });
    await c.db.insert("sessions", { hash, user, stage: "full", client: "web", device: "Test", createdAt: 1, seenAt: 1, provedAt: NOW, expiresAt: NOW * 2 });
    if (o.into) { await c.db.insert("members", { team: o.into.team, user, role: o.role ?? "member", joinedAt: 1 }); return { token, user, team: o.into.team }; }
    const team = await createTeam(c, user, email);
    await post(c, { team, ref: `grant:${email}`, kind: "grant", amount: 10 * DOLLAR, note: "test" });
    return { token, user, team };
  });
}
const at = ({ token, team }: Who) => ({ token, team }), A = "aaaaaaaa-0000-4000-8000-000000000001", B = "aaaaaaaa-0000-4000-8000-000000000002";
const ask = (more: object = {}) => ({ uuid: A, tool: "voice" as const, title: "42 reviews", ask: '{"source":"reviews"}', material: '["The zip broke"]', host: "shop.example", ...more });
const make = async (t: T, who: Who, more: object = {}) => { await t.mutation(i.works.create, { ...at(who), ...ask(more) }); return { ...at(who), uuid: (more as { uuid?: string }).uuid ?? A }; };
const count = (t: T) => t.run(async (c) => [(await c.db.query("works").collect()).length, (await c.db.query("workParts").collect()).length]);
async function done(t: T, who: Who, more: object = {}) { const r = await make(t, who, more), h = { ...r, hold: `hold-${r.uuid}` }; await t.mutation(i.works.claim, h); await t.mutation(i.works.finish, { ...h, body: '{"do_first":"Fix the zip"}', first: "Fix the zip" }); return r; }
const list = async (t: T, who: Who, tool: "voice" | "copy" | "search" = "voice") => (await t.query(i.works.list, { ...at(who), tool })).works;
const close = (t: T, who: Who, doors: object) => t.run(async (c) => { await c.db.patch(who.team, { doors: {} }); await c.db.insert("settings", { doors, by: who.user, updatedAt: 1 }); });

describe("the doors", () => {
  test("each is open to every team until climbOS's owner closes it, and closing one leaves the others", async () => {
    for (const { id, title } of DESK) {
      const t = start(), boss = await join(t, "boss@climbos.test", { staff: true }), ann = await join(t, "ann@x.test"); expect(await said(t.query(i.works.list, { ...at(ann), tool: id }))).toBe("ok");
      await t.mutation(i.doors.setAll, { token: boss.token, door: id, open: false }); expect(await said(t.query(i.works.list, { ...at(ann), tool: id }))).toBe(`forbidden: ${title} isn’t open for this team yet.`); expect(await said(make(t, ann, { tool: id }))).toMatch(/^forbidden/);
      for (const other of DESK) if (other.id !== id) expect(await said(t.query(i.works.list, { ...at(ann), tool: other.id }))).toBe("ok");
      await t.mutation(i.doors.setTeam, { token: boss.token, team: ann.team, door: id, open: true }); expect(await said(t.query(i.works.list, { ...at(ann), tool: id }))).toBe("ok");
      const { all, teams } = await t.query(i.doors.list, { token: boss.token }); expect(all).toEqual({ api: false, mcp: false, critics: true, council: false, voice: true, copy: true, search: true, [id]: false }); expect(teams.map((x) => [x.name, x[id]])).toEqual([["ann@x.test", true]]);
      expect((await t.run((c) => c.db.query("audit").collect())).map((n) => n.what).join()).toContain(`turned ${title} on for this team`);
    }
  });
  test("people are shown the tools that are open and there to be used", async () => {
    const t = start(), ann = await join(t, "ann@x.test"), tools = async () => ((await t.query(i.auth.me, { token: ann.token })) as { teams: { tools: string[] }[] }).teams[0]!.tools, there = DESK.filter((d) => d.ready).map((d) => d.id);
    expect(await tools()).toEqual(["critics", ...there]); await close(t, ann, { voice: false }); expect(await tools()).toEqual(["critics", ...there.filter((d) => d !== "voice")]);
  });
});

describe("making and running one", () => {
  test("the same start twice makes one, and another team can't take its id or see it", async () => {
    const t = start(), ann = await join(t, "ann@x.test"), bob = await join(t, "bob@x.test"); await make(t, ann); await make(t, ann); expect(await count(t)).toEqual([1, 2]);
    expect(await said(make(t, bob))).toMatch(/^invalid/); expect(await said(t.query(i.works.get, { ...at(bob), uuid: A }))).toBe("not_found: That result doesn’t exist."); expect(await list(t, bob)).toEqual([]);
  });
  test("too long, a wrong id, a viewer and a project that isn't there are refused", async () => {
    const t = start(), ann = await join(t, "ann@x.test"), eve = await join(t, "eve@x.test", { into: ann, role: "viewer" });
    expect(await said(make(t, ann, { ask: "x".repeat(60_001) }))).toMatch(/^invalid/); expect(await said(make(t, ann, { material: "x".repeat(200_001) }))).toMatch(/^invalid/); expect(await said(make(t, ann, { uuid: "short" }))).toMatch(/^invalid/); expect(await said(make(t, eve))).toMatch(/^forbidden/); expect(await said(make(t, ann, { host: "~0123456789ab" }))).toMatch(/^not_found/);
    await done(t, ann); expect((await list(t, eve)).map((w) => w.title)).toEqual(["42 reviews"]); expect(await said(t.mutation(i.works.rename, { ...at(eve), uuid: A, title: "x" }))).toMatch(/^forbidden/);
  });
  test("sixty starts an hour for the team, whatever the tool", async () => {
    const t = start(), ann = await join(t, "ann@x.test"); for (let n = 0; n < 60; n++) await make(t, ann, { uuid: `${A.slice(0, -2)}${10 + n}`, tool: DESK[n % 3]!.id });
    expect(await said(make(t, ann, { uuid: B }))).toMatch(/^slow_down/); vi.setSystemTime(NOW + HOUR + 1); expect(await said(make(t, ann, { uuid: B }))).toBe("ok");
  });
  test("only one run at a time, and one that died can be taken over after six minutes", async () => {
    const t = start(), ann = await join(t, "ann@x.test"), r = await make(t, ann); expect(await t.mutation(i.works.claim, { ...r, hold: "h1" })).toBe(true); expect(await t.mutation(i.works.claim, { ...r, hold: "h2" })).toBe(false);
    vi.setSystemTime(NOW + 6 * MINUTE + 1); expect(await t.query(i.works.get, r)).toMatchObject({ status: "stopped" }); expect(await t.mutation(i.works.claim, { ...r, hold: "h2" })).toBe(true); expect(await said(t.mutation(i.works.finish, { ...r, hold: "h1", body: "{}", first: "x" }))).toMatch(/^gone/);
  });
  test("without credit it doesn't begin, and says why", async () => {
    const t = start(), ann = await join(t, "ann@x.test"), r = await make(t, ann); await t.run((c) => c.db.patch(ann.team, { balance: 0 })); expect(await said(t.mutation(i.works.claim, { ...r, hold: "h1" }))).toMatch(/^credit/);
    await t.mutation(i.works.refuse, { ...r, error: "No credits" }); expect(await t.query(i.works.get, r)).toMatchObject({ status: "stopped", error: "No credits" });
  });
  test("what it read is kept for the next try, and it ends with the result", async () => {
    const t = start(), ann = await join(t, "ann@x.test"), r = await make(t, ann, { material: undefined }), h = { ...r, hold: "h1" }; await t.mutation(i.works.claim, h); expect((await t.query(i.works.get, r)).material).toBeNull();
    await t.mutation(i.works.keepMaterial, { ...h, material: "[1]" }); await t.mutation(i.works.stop, { ...h, error: "Claude is busy." }); expect(await t.query(i.works.get, r)).toMatchObject({ status: "stopped", error: "Claude is busy.", material: "[1]", body: null });
    await t.mutation(i.works.claim, { ...r, hold: "h2" }); await t.mutation(i.works.finish, { ...r, hold: "h2", body: "{}", first: "Fix the zip" }); expect(await t.query(i.works.get, r)).toMatchObject({ status: "done", tool: "voice", body: "{}", error: null, by: "ann" });
    expect(await t.mutation(i.works.claim, { ...r, hold: "h3" })).toBe(false); expect(await list(t, ann)).toMatchObject([{ uuid: A, status: "done", first: "Fix the zip", host: "shop.example" }]);
  });
  test("what somebody chose in a finished one is kept", async () => {
    const t = start(), ann = await join(t, "ann@x.test"), open = await make(t, ann, { uuid: B }); expect(await said(t.mutation(i.works.choose, { ...open, choices: "[1]" }))).toMatch(/^invalid/);
    const r = await done(t, ann); await t.mutation(i.works.choose, { ...r, choices: "[1]" }); await t.mutation(i.works.choose, { ...r, choices: "[1,2]" }); expect((await t.query(i.works.get, r)).choices).toBe("[1,2]"); expect(await said(t.mutation(i.works.choose, { ...r, choices: "x".repeat(20_001) }))).toMatch(/^invalid/);
  });
});

describe("afterwards", () => {
  test("only who made it or an admin deletes it", async () => {
    const t = start(), ann = await join(t, "ann@x.test"), mia = await join(t, "mia@x.test", { into: ann }), leo = await join(t, "leo@x.test", { into: ann }), r = await done(t, mia);
    await t.mutation(i.works.rename, { ...r, title: "  Spring   reviews " }); expect((await t.query(i.works.get, r)).title).toBe("Spring reviews"); expect(await said(t.mutation(i.works.remove, { ...at(leo), uuid: A }))).toMatch(/^forbidden/); await t.mutation(i.works.remove, { ...at(ann), uuid: A }); expect(await count(t)).toEqual([0, 0]);
  });
  test("a link opens a finished one, is listed in Settings, and can be turned off when the tool is closed", async () => {
    const t = start(), ann = await join(t, "ann@x.test"), bob = await join(t, "bob@x.test"), r = await done(t, ann); expect(await said(t.mutation(i.works.share, { ...(await make(t, ann, { uuid: B })), on: true }))).toMatch(/^invalid/);
    const { share } = await t.mutation(i.works.share, { ...r, on: true }), open = (host: string | null = null) => t.query(i.works.view, { share: share!, host }); const seen = await open(); expect(seen).toMatchObject({ tool: "voice", title: "42 reviews", brand: null }); expect(JSON.stringify(seen)).not.toMatch(/ann|token/);
    await t.run((c) => c.db.patch(bob.team, { domain: { host: "bob.example", verified: true, checkedAt: 1 } } as never)); expect(await open("bob.example")).toBeNull();
    expect((await t.query(i.shares.listed, at(ann))).links).toMatchObject([{ id: A, kind: "work", tool: "voice", title: "42 reviews", on: "shop.example", url: `https://climbos.test/r/${share}` }]);
    await close(t, ann, { voice: false }); expect(await open()).not.toBeNull(); expect(await said(t.mutation(i.works.share, { ...r, on: true }))).toMatch(/^forbidden/); await t.mutation(i.works.share, { ...r, on: false }); expect(await open()).toBeNull(); await t.mutation(i.works.remove, r);
  });
  test("a deleted project takes them along, all of them, and someone else's need an admin", async () => {
    const t = start(), ann = await join(t, "ann@x.test"), mia = await join(t, "mia@x.test", { into: ann }); for (let n = 0; n < 45; n++) await make(t, ann, { uuid: `${A.slice(0, -2)}${10 + n}`, tool: DESK[n % 3]!.id }); await done(t, ann, { uuid: B, host: "other.example" });
    expect(await said(t.mutation(i.projects.remove, { ...at(mia), hosts: ["shop.example"] }))).toMatch(/^forbidden/); await t.mutation(i.projects.remove, { ...at(ann), hosts: ["shop.example"] }); await t.finishAllScheduledFunctions(vi.runAllTimers); expect(await count(t)).toEqual([1, 3]);
  });
  test("one tool's results of a project go alone, and a project that was only a name goes when nothing is left in it", async () => {
    const t = start(), ann = await join(t, "ann@x.test"), mia = await join(t, "mia@x.test", { into: ann }), { host } = await t.mutation(i.projects.named, { ...at(ann), project: "Spring sale" }), names = () => t.run(async (c) => (await c.db.query("projects").collect()).length), drop = (who: Who, tool: "voice" | "copy") => said(t.mutation(i.works.removeSite, { ...at(who), host, tool }));
    await done(t, ann, { host }); await done(t, ann, { host, uuid: B, tool: "copy" }); expect(await drop(mia, "voice")).toMatch(/^forbidden/); expect(await drop(ann, "voice")).toBe("ok"); expect((await list(t, ann, "copy")).length).toBe(1); expect(await names()).toBe(1);
    await t.mutation(i.reviews.removeSite, { ...at(ann), host }); expect(await names()).toBe(1); expect(await drop(ann, "copy")).toBe("ok"); expect(await names()).toBe(0);
  });
  test("a deleted team's are erased with it", async () => { const t = start(), ann = await join(t, "ann@x.test"); for (let n = 0; n < 30; n++) await make(t, ann, { uuid: `${A.slice(0, -2)}${10 + n}` }); await t.run((c) => c.db.patch(ann.team, { deletedAt: NOW - 31 * DAY })); await t.mutation(i.teams.purge, {}); await t.finishAllScheduledFunctions(vi.runAllTimers); expect(await count(t)).toEqual([0, 0]); });
  test("each tool has a line of its own in Spending, and an hour's count of its own", async () => {
    const t = start(), ann = await join(t, "ann@x.test"); let n = 0; const asks = (kind: string) => said(t.mutation(i.credits.reserve, { by: { token: ann.token, team: ann.team, act: { id: "a", label: "x", kind } }, ref: `r${n++}`, model: "claude-haiku-5-5", estimate: 1, job: "report", run: null, pastLimit: false } as never));
    for (let k = 0; k < 121; k++) expect(await asks(DESK[k % 3]!.act)).toBe("ok"); expect(await asks("questions")).toBe("ok");
    await t.run(async (c) => { for (const d of DESK) await c.db.insert("usage", { team: ann.team, by: ann.user, at: NOW, ref: `u-${d.id}`, model: "m", job: "report", act: d.id, label: d.title, kind: d.act, input: 1, output: 1, cacheRead: 0, cacheWrite: 0, cost: 1000, charge: 1000, customKey: false } as never); });
    const { lines } = await t.query(i.spending.list, { ...at(ann), from: NOW - DAY, to: NOW + DAY } as never) as { lines: { kind: string; label: string }[] }; for (const d of DESK) expect(lines.filter((l) => l.kind === d.act).map((l) => l.label)).toEqual([d.title]);
  });
});

describe("by a program", () => {
  test("a key that writes runs one from start to end, one that reads only reads, and an app's hour may end meanwhile", async () => {
    const t = start(), ann = await join(t, "ann@x.test"), key = async (scopes: string[]) => { const token = `cos_live_${scopes.join()}`, hash = await sha256(token); await t.run(async (c) => { await c.db.patch(ann.team, { doors: { api: true, mcp: true } }); await c.db.insert("apiKeys", { team: ann.team, name: "k", hash, tail: "1234", scopes: scopes as never, by: ann.user, createdAt: 1 }); }); return { token, team: null }; };
    const w = await key(["runs:read", "runs:write"]), r = await key(["runs:read"]), h = { ...w, uuid: A, hold: "h1" }; expect(await said(t.mutation(i.works.create, { ...r, ...ask() }))).toMatch(/^forbidden/); await t.mutation(i.works.create, { ...w, ...ask() }); await t.mutation(i.works.claim, h); await t.mutation(i.works.finish, { ...h, body: "{}", first: "x" });
    expect((await t.query(i.works.list, { ...r, tool: "voice" })).works).toMatchObject([{ uuid: A, status: "done", by: null }]); expect(await said(t.mutation(i.works.remove, { ...r, uuid: A }))).toMatch(/^forbidden/); expect(await said(t.query(i.works.list, { token: "cos_rq_x", team: null, tool: "voice" }))).toMatch(/^forbidden/);
    const token = "cos_at_x", hash = await sha256(token); await t.run((c) => c.db.insert("oauthGrants", { kind: "access", hash, client: "c", user: ann.user, team: ann.team, scopes: ["runs:read", "runs:write"], family: "f", createdAt: 1, expiresAt: NOW - MINUTE } as never)); expect(await said(t.query(i.works.get, { token, team: null, uuid: A }))).toBe("ok");
  });
});

describe("lines for the business brief", () => {
  const hear = (t: T, who: Who, more: object = {}) => said(t.mutation(i.briefs.hear, { ...at(who), host: "shop.example", part: "objections", text: "They ask about rain", quote: "Is it waterproof?", work: A, ...more })), brief = async (t: T, who: Who) => (await t.query(i.briefs.get, { ...at(who), host: "shop.example" })).brief;
  test("wait beside what stands there until a member uses or ignores them", async () => {
    const t = start(), ann = await join(t, "ann@x.test"), vic = await join(t, "vic@x.test", { into: ann, role: "viewer" }); await done(t, ann); await t.mutation(i.briefs.type, { ...at(ann), host: "shop.example", part: "objections", text: "Too dear" });
    expect(await hear(t, vic)).toMatch(/^forbidden/); expect(await hear(t, ann)).toBe("ok"); expect(await hear(t, ann)).toBe("ok"); expect(await brief(t, ann)).toEqual({ objections: { text: "Too dear", by: "person", heard: [{ text: "They ask about rain", quote: "Is it waterproof?", work: A }] } });
    await t.mutation(i.briefs.settleHeard, { ...at(ann), host: "shop.example", part: "objections", text: "They ask about rain", use: true }); expect(await brief(t, ann)).toEqual({ objections: { text: "Too dear\nThey ask about rain", by: "person" } });
  });
  test("come only from a finished result of Customer voice of that project, and only a few wait at once", async () => {
    const t = start(), ann = await join(t, "ann@x.test"), bob = await join(t, "bob@x.test"); expect(await hear(t, ann)).toMatch(/^not_found/); await done(t, ann); expect(await hear(t, bob)).toMatch(/^not_found/); expect(await hear(t, ann, { host: "other.example" })).toMatch(/^invalid/); await done(t, ann, { uuid: B, tool: "copy" }); expect(await hear(t, ann, { work: B })).toMatch(/^invalid/);
    expect(await hear(t, ann, { text: "x".repeat(601) })).toMatch(/^invalid/); expect(await hear(t, ann, { part: "nothing" })).toMatch(/^invalid/); for (let n = 0; n < 5; n++) expect(await hear(t, ann, { text: `Line ${n}` })).toBe("ok"); expect(await hear(t, ann, { text: "Line 6" })).toMatch(/^invalid: Use or ignore/);
  });
  test("one that would make the part too long isn't used, and says so", async () => { const t = start(), ann = await join(t, "ann@x.test"); await done(t, ann); await t.mutation(i.briefs.type, { ...at(ann), host: "shop.example", part: "objections", text: "x".repeat(590) }); await hear(t, ann); expect(await said(t.mutation(i.briefs.settleHeard, { ...at(ann), host: "shop.example", part: "objections", text: "They ask about rain", use: true }))).toMatch(/^invalid: .*600/); });
});
