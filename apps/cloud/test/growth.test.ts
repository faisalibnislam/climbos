// The growth agent beyond the website: what it is told, which ideas are kept, and that making one only ever makes a draft. No model is asked: its answers are written here.
import { memory, standins } from "@climbos/crm";
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { Id } from "../convex/_generated/dataModel";
import { internal as i } from "../convex/_generated/api";
import { b64url, seal, sha256, totpAt } from "../convex/lib";
import schema from "../convex/schema";

const modules = import.meta.glob("../convex/**/*.ts"), NOW = Date.UTC(2027, 0, 11, 9), DAY = 86_400_000;
beforeEach(() => {
  vi.useFakeTimers(); vi.setSystemTime(NOW);
  Object.assign(process.env, { MAIL: "off", SEAL_KEY: b64url(new Uint8Array(32).fill(7)), SITE_URL: "https://climbos.test", CONVEX_SITE_URL: "https://cloud.climbos.test" });
  vi.stubGlobal("fetch", async () => { throw new TypeError("no network"); });
});
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); standins.clear(); });
const start = () => convexTest(schema, modules);
type T = ReturnType<typeof start>;
const code = async (reply: Promise<unknown>) => reply.then(() => "ok", (e) => { let d = e.data; for (let n = 0; n < 3 && typeof d === "string"; n++) d = JSON.parse(d); return d?.code ?? String(e); });
const settled = async (t: T) => { for (let n = 0; n < 20; n++) { await vi.advanceTimersByTimeAsync(500); await t.finishInProgressScheduledFunctions(); } };
async function join(t: T, email = "ann@example.test") {
  await t.run(async (c) => { await c.db.insert("users", { email, name: "", staff: false, recovery: [], createdAt: Date.now() }); });
  await t.mutation(i.auth.start, { email, ip: email });
  const mail = await t.run(async (c) => (await c.db.query("outbox").collect()).filter((m) => m.to === email).at(-1)!);
  const r = await t.action(i.auth.choose, { email, code: mail.subject.slice(0, 6), password: "three plain copper spoons", ip: email, client: "web", device: "Test" });
  if (!r.ok) throw new Error(r.message);
  const { secret } = await t.mutation(i.auth.beginTotp, { token: r.token });
  await t.mutation(i.auth.confirmTotp, { token: r.token, code: await totpAt(secret, Math.floor(Date.now() / 30_000)), name: "Ann Lee" });
  const { createTeam } = await import("../convex/teams");
  await t.run(async (c) => { const u = await c.db.query("users").withIndex("by_email", (q) => q.eq("email", email)).unique(); if (!u!.lastTeam) await c.db.patch(u!._id, { lastTeam: await createTeam(c, u!._id, "A team") }); });
  return { token: r.token, team: (await t.query(i.auth.me, { token: r.token })).team as Id<"teams"> };
}
type At = Awaited<ReturnType<typeof join>>;
const userOf = (t: T, a: At) => t.run(async (c) => (await c.db.query("members").withIndex("by_team_user", (q) => q.eq("team", a.team)).first())!.user);
async function crmFor(t: T, a: At) {
  const url = `https://crm-${a.team}.climbos.test`, crm = memory(), by = await userOf(t, a); standins.set(url, crm);
  await t.run(async (c) => { await c.db.insert("crms", { team: a.team, url, sealed: await seal("key-for-tests", `crm:${a.team}`), tail: "ests", secret: "unused", by, createdAt: Date.now() }); });
  return crm;
}
const AGREED = { match: "all", rules: [{ field: "jobTitle", op: "is", value: "Buyer" }] };
const base = { title: "Write to buyers", why: "2 buyers never heard from us.", expect: "They know what is new.", source: "2 people" };
/** A team with two buyers, a segment and a website. */
async function ready() {
  const t = start(), a = await join(t), crm = await crmFor(t, a), by = await userOf(t, a);
  await crm.create("person", [{ values: { firstName: "Bo", lastName: "Quill", emails: ["bo@people.test"], jobTitle: "Buyer" } }, { values: { firstName: "Cy", lastName: "Quill", emails: ["cy@people.test"], jobTitle: "Buyer" } }]);
  const segment = (await t.action(i.segments.create, { ...a, name: "Buyers of bo@people.test", kind: "live", filter: AGREED })).id as string; await settled(t);
  // An idea for an email needs someone in the segment who may get it.
  await t.run(async (c) => { const id = c.db.normalizeId("segments", segment)!; await c.db.patch(id, { tally: { all: 3, may: 2 } }); });
  await t.run(async (c) => { await c.db.insert("reportTests", { team: a.team, uuid: "u1", host: "example.test", date: NOW, finishedAt: NOW, full: true, score: 70 }); });
  const seg = { ...base, kind: "segment", name: "Buyers", filter: AGREED }, email = { ...base, kind: "email", name: "News for buyers", segment, subject: "What is new", preview: "Two short things", paragraphs: ["Hi {{firstName|there}},", "We made two things better."], button: "See them", link: "https://example.test/new" };
  const auto = { ...base, kind: "automation", name: "Follow up", graph: { trigger: { kind: "happening", what: "segment.joined", details: [segment] }, first: "a", again: null, steps: [{ id: "a", kind: "wait", amount: 1, unit: "days", next: "b" }, { id: "b", kind: "email", subject: "Hello", text: "Hi {{firstName|there}},\n\nWelcome.", next: "c" }, { id: "c", kind: "task", title: "Call {{name|them}}", days: 1, for: "owner", next: null }] } };
  const propose = (...ideas: object[]) => t.action(i.growthPlan.propose, { ...a, ideas }), list = () => t.query(i.growth.list, a);
  return { t, a, by, crm, segment, seg, email, auto, propose, list };
}
/** A key or a connected app with these permissions. */
async function program(t: T, a: At, kind: "key" | "app", scopes: string[]) {
  const token = kind === "key" ? `cos_live_${scopes.join("")}` : `cos_at_${scopes.join("")}`, hash = await sha256(token), user = await userOf(t, a);
  await t.run(async (c) => { await (c.db.insert as any)(kind === "key" ? "apiKeys" : "oauthGrants", kind === "key" ? { team: a.team, name: "Test", hash, tail: "1234", scopes, by: user, createdAt: NOW } : { team: a.team, user, hash, kind: "access", client: "test", family: "f", scopes, expiresAt: NOW + DAY, createdAt: NOW }); });
  return { token, team: a.team };
}

describe("what the growth agent is told", () => {
  test("totals and the team's own names, and nobody's name or address", async () => {
    const r = await ready(), f = await r.t.action(i.growthPlan.facts, r.a), text = JSON.stringify(f.facts);
    expect([f.enough, f.can]).toEqual([true, ["website", "segment", "email", "automation"]]);
    expect(text).toContain(r.segment); expect(text).toContain("example.test"); expect(text).toContain("jobTitle");
    expect(text).not.toMatch(/Quill|people\.test|bo@/);
  });
  test("without a CRM, or with an API key, ideas stay about the website", async () => {
    const t = start(), a = await join(t); expect((await t.action(i.growthPlan.facts, a)).can).toEqual(["website"]);
    const r = await ready(); expect((await r.t.action(i.growthPlan.facts, await program(r.t, r.a, "key", ["runs:read", "runs:write", "crm:read", "crm:write"]))).can).toEqual(["website"]);
    expect(await code(r.t.action(i.growthPlan.facts, await program(r.t, r.a, "key", ["runs:read", "runs:write"])))).toBe("forbidden");
  });
});

describe("which ideas are kept", () => {
  test("good ones, with what the card needs", async () => {
    const r = await ready(); expect(await r.propose(r.seg, r.email, r.auto)).toEqual({ kept: 3 });
    const l = await r.list(), of = (k: string) => l.find((x) => x.kind === k)!;
    expect(of("segment")).toMatchObject({ state: "suggested", made: null, draft: { people: 2, filter: AGREED } });
    expect(of("email")).toMatchObject({ draft: { segmentName: "Buyers of bo@people.test", subject: "What is new", lines: ["Hi {{firstName|there}},", "We made two things better."] } });
    expect(of("automation").draft).toMatchObject({ emails: 1 }); expect((of("automation").draft as { steps: string[] }).steps).toHaveLength(3);
  });
  test("a wrong one is dropped, and doesn't take the good one with it", async () => {
    const r = await ready(), g = r.auto.graph, step = (over: object) => ({ ...r.auto, graph: { ...g, first: "x", steps: [{ id: "x", kind: "task", title: "Call", for: "owner", next: null, ...over }] } });
    const bad: [string, object][] = [
      ["a field that isn't there", { ...r.seg, filter: { match: "all", rules: [{ field: "shoeSize", op: "is", value: "9" }] } }], ["everyone", { ...r.seg, filter: { match: "all", rules: [] } }], ["nobody", { ...r.seg, filter: { match: "all", rules: [{ field: "jobTitle", op: "is", value: "Pilot" }] } }], ["not a filter", { ...r.seg, filter: null }],
      ["a segment it made up", { ...r.email, segment: "made-up" }], ["another website", { ...r.email, link: "https://evil.test/x" }], ["another website in the text", { ...r.email, paragraphs: ["Go to https://evil.test now"] }], ["a script", { ...r.email, link: "javascript:alert(1)" }], ["an empty email", { ...r.email, paragraphs: [" "] }], ["a button to nowhere", { ...r.email, link: "" }], ["an unknown field", { ...r.email, subject: "Hi {{secret|x}}" }], ["a long subject", { ...r.email, subject: "x".repeat(151) }],
      ["not a graph", { ...r.auto, graph: "delete all people" }], ["a circle", { ...r.auto, graph: { ...g, steps: [{ ...g.steps[0], next: "a" }] } }], ["a step that sends data out", step({ kind: "call", title: undefined, for: undefined, url: "https://evil.test/x", data: {} })], ["a step that spends credit", step({ kind: "test", title: undefined, for: undefined, like: "u1" })], ["a step that changes records", step({ kind: "change", what: "person", title: undefined, for: undefined, values: { jobTitle: "x" } })],
      ["someone it made up", step({ for: "someone" })], ["a step it made up", step({ kind: "explode" })], ["a form it made up", { ...r.auto, graph: { ...g, trigger: { kind: "happening", what: "form.filled", details: ["nope"] } } }], ["a message from outside as the start", { ...r.auto, graph: { ...g, trigger: { kind: "hook" } } }], ["another website in its email", { ...r.auto, graph: { ...g, first: "b", steps: [{ id: "b", kind: "email", subject: "Hi", text: "www.evil.test", next: null }] } }],
      ["a kind it made up", { ...r.seg, kind: "delete" }], ["a problem it made up", { ...base, kind: "website", problem: "x/F1", change: "Do it", before: "", after: "" }],
    ];
    for (const [name, x] of bad) expect([name, await r.propose(x)]).toEqual([name, { kept: 0 }]);
    expect(await r.propose(bad[0]![1], r.seg)).toEqual({ kept: 1 });
    // A round without a good idea leaves the earlier ones alone.
    expect(await r.propose(bad[4]![1])).toEqual({ kept: 0 }); expect(await r.list()).toHaveLength(1);
  });
  test("new ones replace undecided ones and leave those set aside", async () => {
    const r = await ready(); await r.propose(r.seg); const [one] = await r.list();
    await r.t.mutation(i.growth.decide, { ...r.a, id: one!.id, to: "dismissed" }); await r.propose(r.email); await r.propose(r.auto);
    expect((await r.list()).map((x) => [x.kind, x.state]).sort()).toEqual([["automation", "suggested"], ["segment", "dismissed"]]);
    expect(await code(r.t.mutation(i.growth.decide, { ...r.a, id: (await r.list()).find((x) => x.kind === "automation")!.id, to: "approved" }))).toBe("invalid");
  });
});

describe("making the draft", () => {
  const all = (r: Awaited<ReturnType<typeof ready>>) => r.t.run(async (c) => ({ campaigns: await c.db.query("campaigns").collect(), autos: await c.db.query("automations").collect(), segments: await c.db.query("segments").collect(), sends: await c.db.query("sends").collect(), outbox: (await c.db.query("outbox").collect()).length }));
  test("makes a segment, a draft email and a draft automation, once each, and sends nothing", async () => {
    const r = await ready(); await r.propose(r.seg, r.email, r.auto); const before = await all(r), made: Record<string, string> = {};
    for (const x of await r.list()) { const m = await r.t.action(i.growthPlan.make, { ...r.a, id: x.id, zone: "Asia/Dhaka" }); made[m.kind] = m.id; expect(await r.t.action(i.growthPlan.make, { ...r.a, id: x.id })).toEqual(m); }
    await settled(r.t);
    const now = await all(r);
    expect([now.campaigns.length, now.autos.length, now.segments.length, now.sends.length, now.outbox]).toEqual([1, 1, before.segments.length + 1, 0, before.outbox]);
    expect(now.campaigns[0]).toMatchObject({ _id: made.email, state: "draft", subject: "What is new" }); expect(now.campaigns[0]!.yes).toBeUndefined();
    expect(now.autos[0]).toMatchObject({ _id: made.automation, state: "draft" }); expect(now.autos[0]!.live).toBeUndefined();
    expect((await r.t.query(i.automations.get, { ...r.a, id: made.automation! })).graph.zone).toBe("Asia/Dhaka");
    expect(Object.fromEntries((await r.list()).map((x) => [x.kind, x.state]))).toEqual({ segment: "done", email: "approved", automation: "approved" });
    // Deleted since: it can be made again.
    await r.t.mutation(i.campaigns.remove, { ...r.a, id: made.email! }); const e = (await r.list()).find((x) => x.kind === "email")!;
    expect(e).toMatchObject({ made: null, gone: true }); expect((await r.t.action(i.growthPlan.make, { ...r.a, id: e.id })).id).not.toBe(made.email);
  });
  test("is for this team's people and for apps that may write to the CRM", async () => {
    const r = await ready(), b = await join(r.t, "bob@example.test"); await r.propose(r.seg); const { id } = (await r.list())[0]!, make = (by: At) => code(r.t.action(i.growthPlan.make, { ...by, id }));
    expect(await make(b)).toBe("not_found"); expect(await make({ ...b, team: r.a.team })).toBe("not_found");
    expect(await make(await program(r.t, r.a, "key", ["runs:write", "crm:read", "crm:write"]))).toBe("forbidden"); expect(await make(await program(r.t, r.a, "app", ["runs:write", "crm:read"]))).toBe("forbidden");
    expect(await code(r.t.action(i.growthPlan.propose, { ...b, team: r.a.team, ideas: [r.seg] }))).toBe("not_found");
    // An old key sees what it saw before: nothing about the CRM.
    expect(await r.t.query(i.growth.list, await program(r.t, r.a, "key", ["runs:read"]))).toEqual([]);
    expect(await code(r.t.mutation(i.growth.decide, { ...(await program(r.t, r.a, "app", ["runs:read", "runs:write"])), id, to: "dismissed" }))).toBe("forbidden");
    expect(await make(await program(r.t, r.a, "app", ["crm:write"]))).toBe("ok");
  });
  test("puts the numbers next to the team's own campaigns from before, and marks small groups", async () => {
    const r = await ready(); await r.propose(r.email); const x = (await r.list())[0]!, { id } = await r.t.action(i.growthPlan.make, { ...r.a, id: x.id });
    const counts = (delivered: number, clicked: number) => ({ to: delivered, left: 0, sent: delivered, delivered, clicked, stopped: 0, bounced: 0, complained: 0, failed: 0 });
    const set = (d: number, n: number, state: "sending" | "sent") => r.t.run(async (c) => { await c.db.patch(id as Id<"campaigns">, { state, startedAt: NOW, counts: counts(d, n) }); });
    await set(100, 27, "sending"); expect((await r.list())[0]).toMatchObject({ state: "measuring", numbers: null });
    await set(100, 27, "sent"); expect((await r.list())[0]).toMatchObject({ state: "done", numbers: { clicked: 27, delivered: 100, before: null, small: false } });
    for (const [n, clicked] of [[1, 10], [2, 20], [3, 27], [4, 90]] as const) { const o = await r.t.mutation(i.campaigns.create, { ...r.a, name: `Old ${n}` }); await r.t.run(async (c) => { await c.db.patch(o.id as Id<"campaigns">, { state: "sent", startedAt: NOW - n * DAY, counts: counts(100, clicked) }); }); }
    expect((await r.list())[0]!.numbers).toEqual({ clicked: 27, delivered: 100, before: { clicked: 19, campaigns: 3 }, small: false });
    await set(10, 3, "sent"); expect((await r.list())[0]!.numbers).toMatchObject({ clicked: 30, small: true });
  });
});
