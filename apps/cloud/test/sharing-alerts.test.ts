// Check history, which parts a link shows, client pages, kept searches, Slack and Teams channels, and comments on a combined report.
// No test reaches Slack, Teams, Claude or a mail server: posts are only scheduled, and the one post that runs gets a fake fetch.
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { Id } from "../convex/_generated/dataModel";
import { internal as i } from "../convex/_generated/api";
import schema from "../convex/schema";
import { checkHook, payload } from "../convex/channels";
import { cleanParts } from "../convex/shares";
import { b64url, totpAt } from "../convex/lib";
import { DOLLAR } from "../convex/money";

const modules = import.meta.glob("../convex/**/*.ts");
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(Date.UTC(2027, 0, 11, 9));
  Object.assign(process.env, { MAIL: "off", SEAL_KEY: b64url(new Uint8Array(32).fill(7)), STAFF_EMAILS: "boss@climbos.test", SITE_URL: "https://climbos.test" });
});
// Each test's scheduled work (a channel post, say) ends before the next test starts, and none reaches the network.
beforeEach(() => { vi.stubGlobal("fetch", async () => new Response("ok", { status: 200 })); });
let current: T | undefined;
afterEach(async () => {
  for (let n = 0; n < 5 && current; n++) { await new Promise((r) => setTimeout(r, 20)); await current.finishInProgressScheduledFunctions(); }
  current = undefined;
  vi.useRealTimers(); vi.unstubAllGlobals();
});
const start = () => (current = convexTest(schema, modules));
type T = ReturnType<typeof convexTest>;
type Who = { token: string; team: Id<"teams"> };
const code = async (reply: Promise<unknown>) => reply.then(() => "ok", (e) => { const d = e.data; return (typeof d === "string" ? JSON.parse(d) : d)?.code ?? String(e); });

async function join(t: T, email: string): Promise<Who> {
  await t.run(async (c) => { if (!(await c.db.query("users").withIndex("by_email", (q) => q.eq("email", email)).unique())) await c.db.insert("users", { email, name: "", staff: false, recovery: [], createdAt: Date.now() }); });
  await t.mutation(i.auth.start, { email, ip: email });
  const mail = await t.run(async (c) => (await c.db.query("outbox").collect()).filter((m) => m.to === email && /^\d{6}/.test(m.subject)).at(-1)!);
  const r = await t.action(i.auth.choose, { email, code: mail.subject.slice(0, 6), password: "three plain copper spoons", ip: email, client: "web", device: "Test" });
  if (!r.ok) throw new Error(r.message);
  const { secret } = await t.mutation(i.auth.beginTotp, { token: r.token });
  await t.mutation(i.auth.confirmTotp, { token: r.token, code: await totpAt(secret, Math.floor(Date.now() / 30_000)), name: email.split("@")[0]! });
  const { createTeam } = await import("../convex/teams");
  await t.run(async (c) => { const u = await c.db.query("users").withIndex("by_email", (q) => q.eq("email", email)).unique(); if (!u!.lastTeam) await c.db.patch(u!._id, { lastTeam: await createTeam(c, u!._id, "Team") }); });
  return { token: r.token, team: (await t.query(i.auth.me, { token: r.token })).team as Id<"teams"> };
}
async function add(t: T, by: Who, email: string, role: "member" | "viewer" | "admin"): Promise<Who> {
  await t.mutation(i.teams.invite, { token: by.token, team: by.team, email, role });
  const p = await join(t, email), invite = (await t.query(i.auth.me, { token: p.token })).invites?.find((x) => x.role === role);
  if (invite) await t.mutation(i.teams.answerInvite, { token: p.token, id: invite.id, accept: true });
  return { token: p.token, team: by.team };
}
async function credit(t: T, team: Id<"teams">, dollars: number) {
  const { post } = await import("../convex/credits");
  await t.run(async (c) => { await post(c, { team, ref: `t:${Math.random()}`, kind: "grant", amount: dollars * DOLLAR, note: "test" }); });
}
const uuid = () => crypto.randomUUID();
const body = (o: { checks?: { id: string; result: string }[]; findings?: { title: string; detail: string }[] }) => JSON.stringify({
  audit: o.checks ? { pages: [{ url: "https://example.com/" }], checks: o.checks.map((c) => ({ ...c, area: "speed", title: c.id.toUpperCase(), detail: "", examples: [], weight: 1 })) } : undefined,
  analysis: o.findings ? { summary: "", findings: o.findings.map((f, n) => ({ id: `F${n + 1}`, area: "pricing", severity: "high", recommendation: "", ...f })) } : undefined,
});
/** Starts tests of example.com (a study when audience names are given, else one test after another) and plays each to the end. */
async function tested(t: T, who: Who, runs: { score: number; body?: string }[], names?: string[]) {
  let study: string | undefined;
  if (names) {
    study = uuid();
    await t.mutation(i.studies.create, { ...who, uuid: study, host: "example.com", date: Date.now(), source: "web" as const, tests: names.map((name, n) => ({ uuid: uuid(), body: "{}", visitors: 10, limit: 5 * DOLLAR, audience: { set: `set-${n}`, name } })) });
  }
  const out: string[] = [];
  for (const r of runs) {
    if (!names) await t.mutation(i.runs.create, { ...who, uuid: uuid(), body: "{}", host: "example.com", visitors: 10, limit: 5 * DOLLAR, date: Date.now(), source: "web", place: "cloud", audience: { set: "everyday", name: "Everyday people" } });
    const claimed = await t.mutation(i.runs.claim, {});
    if (!claimed) throw new Error("nothing to claim");
    await t.mutation(i.runs.save, { uuid: claimed.uuid, by: { lease: claimed.lease }, visits: [], status: "finished", score: r.score, done: 10, ...(r.body ? { body: r.body } : {}) });
    out.push(claimed.uuid);
    vi.setSystemTime(Date.now() + 60_000);
  }
  return { study: study!, runs: out };
}
const scheduled = (t: T, name: string) => t.run(async (c) => (await c.db.system.query("_scheduled_functions").collect()).filter((f) => f.name.startsWith(name)).map((f) => f.args[0] as Record<string, unknown>));

describe("technical", () => {
  test("check history: each check's result in the site's tests, oldest first", async () => {
    const t = start(), a = await join(t, "ann@example.com");
    await credit(t, a.team, 50);
    await tested(t, a, [{ score: 70, body: body({ checks: [{ id: "lcp", result: "fail" }, { id: "alt", result: "pass" }] }) }, { score: 75, body: body({ checks: [{ id: "lcp", result: "pass" }, { id: "alt", result: "pass" }] }) }]);
    const v = await add(t, a, "vera@example.com", "viewer"), h = await t.query(i.checks.history, { ...v, host: "www.example.com" });
    expect(h.tests.map((x) => x.checks.lcp)).toEqual(["fail", "pass"]);
    expect(h.checks.map((c) => c.id).sort()).toEqual(["alt", "lcp"]);
  });
});

describe("sharing", () => {
  test("a link keeps only known parts, and every part or none means all", async () => {
    expect(cleanParts(["visitors", "made-up", "findings"])).toEqual(["findings", "visitors"]);
    expect(cleanParts([])).toBeUndefined();
    const t = start(), a = await join(t, "ann@example.com");
    await credit(t, a.team, 50);
    const { runs: [run] } = await tested(t, a, [{ score: 80 }]);
    const { share } = await t.mutation(i.shares.create, { ...a, uuid: run!, parts: ["findings", "technical"] });
    expect((await t.query(i.shares.view, { share, host: null }))).toMatchObject({ parts: ["findings", "technical"] });
    await t.mutation(i.shares.setParts, { ...a, uuid: run!, parts: [] });
    expect((await t.query(i.shares.of, { ...a, uuid: run! }))?.parts).toBeNull();
  });

  test("a client page lists the folder's shared reports, never cost, and stops when turned off", async () => {
    const t = start(), a = await join(t, "ann@example.com");
    await credit(t, a.team, 50);
    const { runs: [shared, unshared] } = await tested(t, a, [{ score: 82 }, { score: 64 }]);
    const folder = await t.mutation(i.folders.save, { ...a, name: "Client A" });
    for (const r of [shared!, unshared!]) await t.mutation(i.runs.file, { ...a, uuid: r, folder });
    await t.mutation(i.shares.create, { ...a, uuid: shared! });
    const viewer = await add(t, a, "vera@example.com", "viewer");
    expect(await code(t.mutation(i.portals.create, { ...viewer, folder }))).toBe("forbidden");
    const { portal } = await t.mutation(i.portals.create, { ...a, folder });
    expect(portal.length).toBeGreaterThanOrEqual(30);
    const page = await t.query(i.portals.view, { portal, host: null });
    expect(page).toMatchObject({ folder: "Client A", brand: null });
    expect(page!.reports.map((r) => [r.host, r.score])).toEqual([["example.com", 82]]);
    expect(JSON.stringify(page)).not.toMatch(/charged|limit|cost/);
    expect(await t.query(i.portals.view, { portal, host: "someone-else.example" })).toBeNull();
    await t.mutation(i.portals.revoke, { ...a, folder });
    expect(await t.query(i.portals.view, { portal, host: null })).toBeNull();
  });
});

describe("kept searches", () => {
  test("new matches after a test finishes ring the bell, without Claude", async () => {
    const t = start(), a = await join(t, "ann@example.com");
    await credit(t, a.team, 50);
    await tested(t, a, [{ score: 70, body: body({ findings: [{ title: "Prices are hidden", detail: "Nobody found the price." }] }) }]);
    const plan = { types: ["findings" as const], hosts: [], terms: ["price"], severities: [], leave: [] };
    const id = await t.mutation(i.savedSearches.save, { ...a, query: "pricing problems", plan, email: true });
    expect((await t.query(i.savedSearches.list, a)).map((s) => [s.query, s.news])).toEqual([["pricing problems", 0]]);
    const { runs: [next] } = await tested(t, a, [{ score: 60, body: body({ findings: [{ title: "Price shock at checkout", detail: "The price doubled." }] }) }]);
    const checks = await scheduled(t, "savedSearches:check");
    expect(checks.length).toBeGreaterThan(0);
    for (const c of checks) await t.mutation(i.savedSearches.check, c as never);
    const bell = await t.query(i.comments.inbox, a);
    expect(bell.items[0]).toMatchObject({ kind: "search", uuid: next, count: 1, search: { id, query: "pricing problems" } });
    expect((await t.query(i.savedSearches.list, a))[0]!.news).toBe(1);
    const mail = await t.run(async (c) => (await c.db.query("outbox").collect()).filter((m) => m.subject.startsWith("New results")));
    expect(mail.length).toBe(1);
    // Looking again finds nothing new.
    for (const c of checks) await t.mutation(i.savedSearches.check, c as never);
    expect((await t.query(i.comments.inbox, a)).items.filter((x) => x.kind === "search").length).toBe(1);
    const results = await t.query(i.savedSearches.results, { ...a, id });
    expect(results.items.map((x) => x.title)).toContain("Price shock at checkout");
    await t.mutation(i.savedSearches.remove, { ...a, id });
    expect((await t.query(i.comments.inbox, a)).items.filter((x) => x.kind === "search").length).toBe(0);
  });
});

describe("Slack and Teams", () => {
  test("only Slack's and Microsoft's own https addresses", () => {
    expect(checkHook("slack", "https://hooks.slack.com/services/T000/B000/xyz")).toBe("https://hooks.slack.com/services/T000/B000/xyz");
    expect(() => checkHook("slack", "http://hooks.slack.com/services/T000/B000/xyz")).toThrow();
    expect(() => checkHook("slack", "https://hooks.slack.com.evil.example/services/x")).toThrow();
    expect(() => checkHook("slack", "https://example.com/services/T/B/x")).toThrow();
    expect(checkHook("teams", "https://acme.webhook.office.com/webhookb2/abc")).toContain("acme.webhook.office.com");
    expect(() => checkHook("teams", "https://webhook.office.com.example/x")).toThrow();
    expect(payload("slack", { title: "a <b>", text: "", link: "https://x.test" })).toEqual({ text: "*a &lt;b&gt;*\n<https://x.test|Open in climbOS>" });
    expect(payload("teams", { title: "t", text: "x", link: "https://x.test" })).toMatchObject({ "@type": "MessageCard", title: "t" });
  });

  test("admins add a sealed channel; grade drops and mentions are posted", async () => {
    const t = start(), a = await join(t, "ann@example.com"), url = "https://hooks.slack.com/services/T000/B000/secret-part";
    await credit(t, a.team, 50);
    const m = await add(t, a, "max@example.com", "member");
    expect(await code(t.mutation(i.channels.add, { ...m, kind: "slack", url, label: "Web team", events: ["grade.dropped"] }))).toBe("forbidden");
    const id = await t.mutation(i.channels.add, { ...a, kind: "slack", url, label: "Web team", events: ["grade.dropped", "mention"], drop: 10 });
    const stored = await t.run(async (c) => (await c.db.query("channels").collect())[0]!);
    expect(stored.sealed).not.toContain("secret-part");
    expect((await t.query(i.channels.list, a))[0]).toMatchObject({ id, tail: url.slice(-6), drop: 10 });

    await tested(t, a, [{ score: 85 }, { score: 80 }, { score: 60 }]);
    const posts = await scheduled(t, "channels:post");
    expect(posts.map((p) => p.title)).toEqual(["example.com (Everyday people) dropped 20 points, from 80 to 60"]);

    // The post itself, with a stand-in for Slack.
    const sent: { url: string; body: string }[] = [];
    vi.stubGlobal("fetch", async (u: string, o: { body: string }) => { sent.push({ url: u, body: o.body }); return new Response("ok", { status: 200 }); });
    await t.action(i.channels.post, posts[0] as never);
    expect(sent[0]!.url).toBe(url);
    expect(JSON.parse(sent[0]!.body).text).toContain("dropped 20 points");
    expect((await t.query(i.channels.list, a))[0]!.last).toMatchObject({ ok: true, answer: "Delivered" });

    await t.mutation(i.channels.test, { ...a, id });
    expect((await scheduled(t, "channels:post")).some((p) => p.title === "Test message")).toBe(true);
    await t.mutation(i.channels.remove, { ...a, id });
    expect(await t.query(i.channels.list, a)).toEqual([]);
  });
});

describe("comments on a combined report", () => {
  test("threads on the study stay off each audience's own report, and mentions reach the channel", async () => {
    const t = start(), a = await join(t, "ann@example.com");
    await credit(t, a.team, 50);
    const b = await add(t, a, "bo@example.com", "viewer"), me = await t.query(i.comments.of, { ...a, uuid: "x", study: undefined }).catch(() => null);
    expect(me).toBeNull();
    await t.mutation(i.channels.add, { ...a, kind: "teams", url: "https://acme.webhook.office.com/webhookb2/abc", label: "Teams", events: ["mention"] });
    const { study, runs } = await tested(t, a, [{ score: 70 }, { score: 72 }], ["IT buyers", "Students"]);
    const people = (await t.query(i.comments.of, { ...a, uuid: runs[0]!, study })).people, bo = people.find((p) => p.name === "bo")!;
    await t.mutation(i.comments.start, { ...b, uuid: runs[0]!, study, anchor: { kind: "finding", key: "pricing" }, body: "Both audiences hit this", mentions: [] });
    await t.mutation(i.comments.start, { ...a, uuid: runs[0]!, study, anchor: { kind: "finding", key: "pricing" }, body: "Agreed @bo", mentions: [bo.id] });
    const onStudy = await t.query(i.comments.of, { ...a, uuid: runs[0]!, study });
    expect(onStudy.threads.map((x) => [x.anchor.key, x.comments.length])).toEqual([["pricing", 2]]);
    expect((await t.query(i.comments.of, { ...a, uuid: runs[0]! })).threads).toEqual([]);
    const bell = await t.query(i.comments.inbox, b);
    expect(bell.items.find((x) => x.kind === "mention")).toMatchObject({ study });
    const mail = await t.run(async (c) => (await c.db.query("outbox").collect()).find((m) => m.subject.includes("mentioned you")));
    expect(mail?.text).toContain(`/app/studies/${study}?thread=`);
    expect((await scheduled(t, "channels:post")).map((p) => p.title)).toEqual(["ann mentioned bo on the example.com report"]);
  });
});
