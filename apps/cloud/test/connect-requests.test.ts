// Another website connects for audit requests with Connect and Allow: who may allow it, what its token can do, its own webhook, and what ends it.
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { Id } from "../convex/_generated/dataModel";
import { internal as i } from "../convex/_generated/api";
import schema from "../convex/schema";
import { b64url, DAY, HOUR, sha256 } from "../convex/lib";
import { DOLLAR } from "../convex/money";
import { createTeam } from "./open";

const modules = import.meta.glob("../convex/**/*.ts"), NOW = Date.UTC(2027, 0, 11, 9), BACK = "https://airly.test/connect/done", VERIFIER = "v".repeat(50), ASKS = ["requests:write" as const];
const sent: { url: string; body: { type: string; data: Record<string, never> }; signature: string }[] = [];
beforeEach(() => {
  vi.useFakeTimers({ now: NOW }); sent.length = 0;
  Object.assign(process.env, { MAIL: "off", SEAL_KEY: b64url(new Uint8Array(32).fill(7)), SITE_URL: "https://climbos.test", STAFF_EMAILS: "boss@climbos.test" });
  vi.stubGlobal("fetch", async (url: string, o: { body: string; headers: Record<string, string> }) => { sent.push({ url: String(url), body: JSON.parse(o.body), signature: o.headers["webhook-signature"]! }); return new Response(null, { status: 204 }); });
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });
const start = () => convexTest(schema, modules);
type T = ReturnType<typeof start>;
type Who = { token: string; team: Id<"teams">; user: Id<"users"> };
const said = async (reply: Promise<unknown>) => reply.then(() => "ok", (e) => { const d = typeof e.data === "string" ? JSON.parse(e.data) : e.data; return d ? `${d.code}: ${d.message}` : String(e); });
async function join(t: T, email: string, of?: Who, role: "admin" | "member" | "viewer" = "member"): Promise<Who> {
  const token = `token-${email}`, hash = await sha256(token);
  return await t.run(async (c) => {
    const user = await c.db.insert("users", { email, name: email, staff: false, recovery: [], createdAt: 1 });
    await c.db.insert("sessions", { hash, user, stage: "full", client: "web", device: "Test", createdAt: 1, seenAt: 1, provedAt: NOW, expiresAt: NOW * 2 });
    if (of) await c.db.insert("members", { team: of.team, user, role, joinedAt: 1 });
    return { token, user, team: of?.team ?? (await createTeam(c, user, "Climb")) };
  });
}
const at = ({ token, team }: Who) => ({ token, team });
const register = async (t: T, name = "Airly", redirect = BACK) => (await t.mutation(i.keys.register, { name, redirects: [redirect], ip: "1.1.1.1" })).client;
const allow = async (t: T, who: Who, client: string, scopes: ("requests:write" | "runs:read" | "runs:write" | "branding:read")[] = ASKS) => (await t.mutation(i.keys.approve, { ...at(who), client, redirect: BACK, challenge: await sha256(VERIFIER), scopes })).code;
const swap = (t: T, client: string, code: string) => t.mutation(i.keys.exchange, { kind: "code", secret: code, client, redirect: BACK, verifier: VERIFIER });
const renew = (t: T, client: string, refresh: string) => t.mutation(i.keys.exchange, { kind: "refresh", secret: refresh, client });
async function connect(t: T, who: Who, client?: string) {
  const app = client ?? (await register(t)), got = await swap(t, app, await allow(t, who, app));
  if (!got.ok) throw new Error("not swapped");
  return { ...got, client: app };
}
const list = async (t: T, who: Who) => (await t.query(i.intake.list, at(who))).intakes;
const works = async (t: T, token: string) => (await said(t.query(i.intake.options, { token }))) === "ok";
const count = (t: T, table: "intakes" | "webhooks" | "apiKeys" | "oauthGrants") => t.run(async (c) => (await c.db.query(table).collect()).length);
let n = 0;
const want = (token: string, more: object = {}) => ({ token, type: "website", about: `site${++n}.com`, site: `site${n}.com`, input: "{}", most: 4 * DOLLAR, email: `p${n}@mail.com`, ...more });
const mails = (t: T, to: string) => t.run(async (c) => (await c.db.query("outbox").collect()).filter((m) => m.to === to).map((m) => ({ subject: m.subject, text: m.text })));
const flush = (t: T) => t.finishAllScheduledFunctions(vi.runAllTimers);
const deliver = async (t: T) => { for (const d of await t.run(async (c) => (await c.db.query("deliveries").collect()).filter((x) => x.status === "waiting"))) await t.action(i.hooks.deliver, { id: d._id }); };
const teamHook = (t: T, who: Who, events: string[]) => t.mutation(i.hooks.add, { ...at(who), url: "https://team.example/hook", events: events as never });
const money = async (t: T, who: Who) => { const { post } = await import("../convex/credits"); await t.run(async (c) => { await post(c, { team: who.team, ref: "t:1", kind: "grant", amount: 100 * DOLLAR, note: "t" }); }); };
const confirmIn = (text: string) => /\/audit\/([\w-]+)/.exec(text)![1]!;
/** Plays a request's test to its end, the way the web server and a runner do. */
async function finish(t: T, pass: string) {
  const uuid = crypto.randomUUID(), lease = "l1", audit = { checks: [{ id: "a", title: "Images have no text", detail: "4 of 9.", result: "fail", weight: 3, area: "accessibility" }] }, analysis = { headline: "People can’t find the price", findings: [] };
  const body = (more: object) => JSON.stringify({ id: uuid, setup: { mode: "motivation", personas: [{}, {}, {}] }, ...more });
  await t.mutation(i.runs.create, { token: pass, team: null, uuid, body: body({}), host: "site.com", visitors: 3, limit: 4 * DOLLAR, date: Date.now(), source: "api", place: "cloud", kind: "quick" });
  await t.mutation(i.intake.started, { pass, uuid });
  await t.run(async (c) => { const r = (await c.db.query("runs").withIndex("by_uuid", (q) => q.eq("uuid", uuid)).unique())!; await c.db.patch(r._id, { lease, leaseUntil: NOW * 2, status: "running" }); });
  await t.mutation(i.runs.save, { uuid, by: { lease }, visits: [], body: body({ audit }), status: "running" });
  await t.mutation(i.runs.save, { uuid, by: { lease }, visits: [], body: body({ audit, analysis }), status: "finished", done: 3, score: 62, headline: analysis.headline });
}

describe("allowing it", () => {
  test("makes a connection named after the app, with the usual settings and no key", async () => {
    const t = start(), ann = await join(t, "ann@climb.test"), { access, scopes } = await connect(t, ann);
    expect(scopes).toEqual(ASKS);
    expect(await list(t, ann)).toMatchObject([{ name: "Airly", tail: null, app: { name: "Airly", connected: true }, rules: { start: "confirm", mails: "own", report: "all", monthLimit: 50 * DOLLAR, tell: ["ann@climb.test"] } }]);
    expect(await count(t, "apiKeys")).toBe(0);
    expect(await works(t, access)).toBe(true);
    expect((await t.query(i.teams.history, at(ann))).map((h: { what: string }) => h.what)).toContain("Connected “Airly” for audit requests");
  });
  test("asked together with anything else, it is still only for audit requests", async () => {
    const t = start(), ann = await join(t, "ann@climb.test"), client = await register(t), got = await swap(t, client, await allow(t, ann, client, ["runs:read", "requests:write", "runs:write", "branding:read"]));
    expect(got).toMatchObject({ ok: true, scopes: ASKS });
  });
  test("takes an admin or the owner, who showed just now that it is them, and a team that was let in", async () => {
    const t = start(), ann = await join(t, "ann@climb.test"), bob = await join(t, "bob@climb.test", ann), adam = await join(t, "adam@climb.test", ann, "admin"), eve = await join(t, "eve@else.test"), client = await register(t);
    expect(await said(allow(t, bob, client))).toMatch(/^forbidden/);
    expect(await said(allow(t, { ...eve, team: ann.team }, client))).toMatch(/^not_found/);
    expect(await said(allow(t, adam, client))).toBe("ok");
    await t.run(async (c) => { await c.db.patch(ann.team, { doors: { api: true, mcp: false } }); });
    expect(await said(allow(t, ann, client))).toBe("ok");
    await t.run(async (c) => { await c.db.patch(ann.team, { doors: { api: false, mcp: false } }); });
    expect(await said(allow(t, ann, client))).toMatch(/^forbidden/);
    await t.run(async (c) => { await c.db.patch(ann.team, { doors: { api: true, mcp: true } }); });
    vi.setSystemTime(NOW + 11 * 60_000);
    expect(await said(allow(t, ann, client))).toMatch(/^prove/);
    // Reading needs no new proof, as before.
    expect(await said(allow(t, bob, client, ["runs:read"]))).toBe("ok");
  });
  test("a code that is never swapped leaves nothing, and doesn't touch the access there was", async () => {
    const t = start(), ann = await join(t, "ann@climb.test"), client = await register(t), code = await allow(t, ann, client);
    expect([await count(t, "intakes"), await works(t, code)]).toEqual([0, false]);
    const one = await connect(t, ann, client);
    await allow(t, ann, client);
    expect(await works(t, one.access)).toBe(true);
  });
  test("someone who stopped being an admin before the code was swapped gets nothing", async () => {
    const t = start(), ann = await join(t, "ann@climb.test"), adam = await join(t, "adam@climb.test", ann, "admin"), client = await register(t), code = await allow(t, adam, client);
    await t.run(async (c) => { const m = (await c.db.query("members").collect()).find((x) => x.user === adam.user)!; await c.db.patch(m._id, { role: "member" }); });
    expect(await swap(t, client, code)).toEqual({ ok: false });
    expect(await count(t, "intakes")).toBe(0);
  });
  test("a code used twice ends the connection's access and takes its webhook", async () => {
    const t = start(), ann = await join(t, "ann@climb.test"), client = await register(t), code = await allow(t, ann, client), one = await swap(t, client, code);
    if (!one.ok) throw new Error();
    await t.mutation(i.intake.setHook, { token: one.access, url: "https://airly.example/hook" });
    expect(await swap(t, client, code)).toEqual({ ok: false });
    expect([await works(t, one.access), (await renew(t, client, one.refresh)).ok, await count(t, "webhooks")]).toEqual([false, false, 0]);
    expect(await list(t, ann)).toMatchObject([{ name: "Airly", app: { connected: false } }]);
  });
  test("a team at its most connections is told so on the Allow page, unless the app has one already", async () => {
    const t = start(), ann = await join(t, "ann@climb.test"), one = await connect(t, ann);
    for (let k = 0; k < 19; k++) await t.mutation(i.intake.create, { ...at(ann), name: `site ${k}` });
    expect(await said(allow(t, ann, await register(t, "Other")))).toContain("20 connections");
    expect(await said(allow(t, ann, one.client))).toBe("ok");
  });
});

describe("what its token can do", () => {
  test("everything a connection's key can, and nothing else", async () => {
    const t = start(), ann = await join(t, "ann@climb.test"), { access: token } = await connect(t, ann), a = await t.mutation(i.intake.add, want(token, { once: "x" }));
    expect((await t.mutation(i.intake.add, want(token, { once: "x" }))).ask.id).toBe(a.ask.id);
    expect((await t.query(i.intake.get, { token, ref: a.ask.id })).state).toBe("confirm_email");
    expect(await said(t.mutation(i.intake.reading, { token, ref: a.ask.id }))).toMatch(/^not_found: There is no PDF/);
    for (const call of [t.query(i.runs.list, { token, team: null }), t.query(i.credits.balance, { token, team: null }), t.query(i.problems.list, { token, team: null }), t.query(i.projects.names, { token, team: null }), t.query(i.keys.whoami, { token }), t.query(i.shares.brand, { token, team: null }), t.query(i.intake.asks, { token, team: ann.team }), t.query(i.intake.list, { token, team: ann.team })]) expect(await said(call)).toMatch(/^(forbidden|signed_out)/);
  });
  test("a connected chat app can't hand one in or set the webhook, and is as it was", async () => {
    const t = start(), ann = await join(t, "ann@climb.test"), client = await register(t, "Chat"), got = await swap(t, client, await allow(t, ann, client, ["runs:read", "runs:write"]));
    if (!got.ok) throw new Error();
    for (const call of [t.query(i.intake.options, { token: got.access }), t.mutation(i.intake.add, want(got.access)), t.mutation(i.intake.setHook, { token: got.access, url: "https://a.example/h" })]) expect(await said(call)).toMatch(/^forbidden/);
    expect(await t.query(i.runs.list, { token: got.access, team: null })).toEqual([]);
    expect(await count(t, "intakes")).toBe(0);
  });
  test("a row that somehow holds more scopes, or no connection, still opens nothing else", async () => {
    const t = start(), ann = await join(t, "ann@climb.test"), { access } = await connect(t, ann), common = { kind: "access" as const, client: "x", user: ann.user, team: ann.team, createdAt: 1, expiresAt: NOW * 2 };
    await t.run(async (c) => { for (const g of await c.db.query("oauthGrants").collect()) await c.db.patch(g._id, { scopes: ["requests:write", "runs:read"] }); });
    expect(await said(t.query(i.runs.list, { token: access, team: null }))).toMatch(/^forbidden/);
    const hash = await sha256("cos_at_loose"); await t.run(async (c) => { await c.db.insert("oauthGrants", { ...common, hash, family: "f", scopes: ["requests:write"] }); });
    expect(await works(t, "cos_at_loose")).toBe(false);
  });
  test("one connection can't read another's requests", async () => {
    const t = start(), ann = await join(t, "ann@climb.test"), one = await connect(t, ann), two = await connect(t, ann, await register(t, "Other")), { key } = await t.mutation(i.intake.create, { ...at(ann), name: "k" }), a = await t.mutation(i.intake.add, want(one.access));
    for (const token of [two.access, key]) expect(await said(t.query(i.intake.get, { token, ref: a.ask.id }))).toMatch(/^not_found/);
  });
  test("refreshing keeps the same connection, and an old refresh token used again ends it", async () => {
    const t = start(), ann = await join(t, "ann@climb.test"), one = await connect(t, ann), a = await t.mutation(i.intake.add, want(one.access));
    await t.mutation(i.intake.setHook, { token: one.access, url: "https://airly.example/hook" });
    vi.setSystemTime(NOW + HOUR + 1);
    expect(await works(t, one.access)).toBe(false);
    const two = await renew(t, one.client, one.refresh);
    if (!two.ok) throw new Error();
    expect((await t.query(i.intake.get, { token: two.access, ref: a.ask.id })).id).toBe(a.ask.id);
    expect([two.scopes, await count(t, "intakes"), await count(t, "webhooks")]).toEqual([ASKS, 1, 1]);
    expect((await renew(t, one.client, one.refresh)).ok).toBe(false);
    expect([await works(t, two.access), await count(t, "webhooks")]).toEqual([false, 0]);
  });
});

describe("connecting again", () => {
  test("uses the same connection with its settings and requests, and ends the older access", async () => {
    const t = start(), ann = await join(t, "ann@climb.test"), adam = await join(t, "adam@climb.test", ann, "admin"), one = await connect(t, ann), a = await t.mutation(i.intake.add, want(one.access)), [x] = await list(t, ann);
    await t.mutation(i.intake.change, { ...at(ann), id: x!.id, name: "airly.io", rules: { ...x!.rules, monthLimit: 9 * DOLLAR } as never });
    await t.mutation(i.intake.setHook, { token: one.access, url: "https://airly.example/hook" });
    const two = await connect(t, adam, one.client);
    expect([await works(t, one.access), (await renew(t, one.client, one.refresh)).ok, await works(t, two.access), await count(t, "webhooks")]).toEqual([false, false, true, 0]);
    expect(await list(t, ann)).toMatchObject([{ id: x!.id, name: "airly.io", rules: { monthLimit: 9 * DOLLAR }, app: { connected: true } }]);
    expect((await t.query(i.intake.get, { token: two.access, ref: a.ask.id })).id).toBe(a.ask.id);
  });
  test("giving back an old token afterwards leaves the new access and its webhook alone", async () => {
    const t = start(), ann = await join(t, "ann@climb.test"), one = await connect(t, ann), two = await connect(t, ann, one.client);
    await t.mutation(i.intake.setHook, { token: two.access, url: "https://airly.example/hook" });
    for (const secret of [one.refresh, one.access]) await t.mutation(i.keys.giveBack, { secret, client: one.client });
    expect([await works(t, two.access), (await renew(t, one.client, two.refresh)).ok, await count(t, "webhooks")]).toEqual([true, true, 1]);
  });
  test("an app that registered again under the same name and address is the same app; another address or name isn't", async () => {
    const t = start(), ann = await join(t, "ann@climb.test");
    await connect(t, ann); await connect(t, ann, await register(t));
    expect(await count(t, "intakes")).toBe(1);
    await connect(t, ann, await register(t, "Airly two"));
    const other = "https://else.test/done", client = await register(t, "Airly", other), { code } = await t.mutation(i.keys.approve, { ...at(ann), client, redirect: other, challenge: await sha256(VERIFIER), scopes: ASKS });
    expect((await t.mutation(i.keys.exchange, { kind: "code", secret: code, client, redirect: other, verifier: VERIFIER })).ok).toBe(true);
    expect(await count(t, "intakes")).toBe(3);
  });
  test("a connection of another team, or one made with a key, is never taken over", async () => {
    const t = start(), ann = await join(t, "ann@climb.test"), eve = await join(t, "eve@else.test"), { key } = await t.mutation(i.intake.create, { ...at(ann), name: "Airly" }), client = await register(t);
    const one = await connect(t, ann, client), two = await connect(t, eve, client);
    expect([await count(t, "intakes"), await works(t, key), await works(t, one.access), await works(t, two.access)]).toEqual([3, true, true, true]);
  });
  test("the Allow page knows the limit that will count and what starts an audit", async () => {
    const t = start(), ann = await join(t, "ann@climb.test"), client = await register(t), ask = { ...at(ann), client, redirect: BACK };
    expect(await t.query(i.intake.ofApp, ask)).toEqual({ before: false, limit: 50 * DOLLAR, start: "confirm" });
    await connect(t, ann, client);
    const [x] = await list(t, ann); await t.mutation(i.intake.change, { ...at(ann), id: x!.id, name: "Airly", rules: { ...x!.rules, start: "approve", monthLimit: 9 * DOLLAR } as never });
    expect(await t.query(i.intake.ofApp, ask)).toEqual({ before: true, limit: 9 * DOLLAR, start: "approve" });
    expect(await said(t.query(i.intake.ofApp, { ...ask, ...at(await join(t, "bob@climb.test", ann)) }))).toMatch(/^forbidden/);
  });
});

describe("its own webhook", () => {
  test("hears of its own requests and of no other connection's, signed with its own secret", async () => {
    const t = start(), ann = await join(t, "ann@climb.test"), one = await connect(t, ann), two = await connect(t, ann, await register(t, "Other")), { key } = await t.mutation(i.intake.create, { ...at(ann), name: "k" });
    const hook = await t.mutation(i.intake.setHook, { token: one.access, url: "https://airly.example/hook" });
    expect(hook).toEqual({ url: "https://airly.example/hook", secret: expect.stringMatching(/^whsec_.{40,}/) });
    await t.mutation(i.intake.add, want(one.access, { email: "one@mail.com" })); await t.mutation(i.intake.add, want(two.access, { email: "two@mail.com" })); await t.mutation(i.intake.add, want(key, { email: "key@mail.com" }));
    await deliver(t);
    expect(sent.map((s) => [s.url, s.body.type, (s.body.data.visitor as { email: string }).email])).toEqual([["https://airly.example/hook", "request.confirm", "one@mail.com"]]);
    // The other two have nobody listening, so climbOS writes the email itself.
    expect([(await mails(t, "one@mail.com")).length, (await mails(t, "two@mail.com")).length, (await mails(t, "key@mail.com")).length]).toEqual([0, 1, 1]);
  });
  test("a second call replaces it, with a new secret", async () => {
    const t = start(), ann = await join(t, "ann@climb.test"), { access: token } = await connect(t, ann), a = await t.mutation(i.intake.setHook, { token, url: "https://airly.example/old" }), b = await t.mutation(i.intake.setHook, { token, url: "https://airly.example/new" });
    expect(b.secret).not.toBe(a.secret);
    await t.mutation(i.intake.add, want(token)); await deliver(t);
    expect([sent.map((s) => s.url), await count(t, "webhooks")]).toEqual([["https://airly.example/new"], 1]);
    const { signWebhook } = await import("../convex/lib"), [d] = await t.run((c) => c.db.query("deliveries").collect());
    expect(sent[0]!.signature).toBe(await signWebhook(b.secret, d!._id, Math.floor(Date.now() / 1000), d!.body));
    expect(JSON.stringify(await t.run((c) => c.db.query("webhooks").collect()))).not.toContain(b.secret);
    expect(await list(t, ann)).toMatchObject([{ hook: "https://airly.example/new", hears: { confirm: true, ready: true } }]);
  });
  test("the usual checks of an address, and it can be taken away", async () => {
    const t = start(), ann = await join(t, "ann@climb.test"), { access: token } = await connect(t, ann);
    for (const url of ["http://airly.example/h", "https://127.0.0.1/h", "https://airly.internal/h", "nothing"]) expect(await said(t.mutation(i.intake.setHook, { token, url }))).toMatch(/^invalid/);
    await t.mutation(i.intake.setHook, { token, url: "https://airly.example/hook" });
    await t.mutation(i.intake.dropHook, { token }); await t.mutation(i.intake.dropHook, { token });
    expect(await count(t, "webhooks")).toBe(0);
  });
  test("a team's own webhooks still hear everything, stay listed alone and keep their ten places", async () => {
    const t = start(), ann = await join(t, "ann@climb.test"), one = await connect(t, ann);
    await t.mutation(i.intake.setHook, { token: one.access, url: "https://airly.example/hook" });
    await teamHook(t, ann, ["request.confirm"]);
    expect((await t.query(i.hooks.list, at(ann))).map((h) => h.url)).toEqual(["https://team.example/hook"]);
    await t.mutation(i.intake.add, want(one.access)); await deliver(t);
    expect(sent.map((s) => s.url).sort()).toEqual(["https://airly.example/hook", "https://team.example/hook"]);
    for (let k = 0; k < 9; k++) await teamHook(t, ann, ["run.finished"]);
    expect(await said(teamHook(t, ann, ["run.finished"]))).toContain("10 webhooks");
    expect(await said(t.mutation(i.intake.setHook, { token: one.access, url: "https://airly.example/hook" }))).toBe("ok");
  });
  test("every one of many connections is heard, past the first twenty webhooks", async () => {
    const t = start(), ann = await join(t, "ann@climb.test"), keys = [];
    for (let k = 0; k < 10; k++) await teamHook(t, ann, ["run.finished"]);
    for (let k = 0; k < 20; k++) { const { key } = await t.mutation(i.intake.create, { ...at(ann), name: `s${k}` }); await t.mutation(i.intake.setHook, { token: key, url: `https://s${k}.example/hook` }); keys.push(key); }
    await t.mutation(i.intake.add, want(keys[19]!)); await deliver(t);
    expect(sent.map((s) => s.url)).toEqual(["https://s19.example/hook"]);
  });
  test("works for a connection with a key too, and goes quiet with the key", async () => {
    const t = start(), ann = await join(t, "ann@climb.test"), { key, id } = await t.mutation(i.intake.create, { ...at(ann), name: "k" });
    await t.mutation(i.intake.setHook, { token: key, url: "https://k.example/hook" });
    const { key: next } = await t.mutation(i.intake.renew, { ...at(ann), id });
    await t.mutation(i.intake.add, want(next)); await deliver(t);
    expect(sent).toHaveLength(1);
    await t.mutation(i.intake.remove, { ...at(ann), id });
    expect(await count(t, "webhooks")).toBe(0);
  });
});

describe("ending it", () => {
  const ready = async () => { const t = start(), ann = await join(t, "ann@climb.test"), adam = await join(t, "adam@climb.test", ann, "admin"), one = await connect(t, adam); await t.mutation(i.intake.setHook, { token: one.access, url: "https://airly.example/hook" }); const [x] = await list(t, ann); return { t, ann, adam, one, x: x! }; };
  const ended = async ({ t, one }: Awaited<ReturnType<typeof ready>>) => [await works(t, one.access), (await renew(t, one.client, one.refresh)).ok, await count(t, "webhooks"), await count(t, "intakes")];
  test("either token gives it back; settings and requests stay", async () => {
    for (const which of ["access", "refresh"] as const) {
      const r = await ready(), a = await r.t.mutation(i.intake.add, want(r.one.access));
      await r.t.mutation(i.keys.giveBack, { secret: r.one[which], client: r.one.client });
      expect(await ended(r)).toEqual([false, false, 0, 1]);
      expect(await list(r.t, r.ann)).toMatchObject([{ id: r.x.id, app: { connected: false }, hook: null }]);
      expect((await r.t.query(i.intake.asks, at(r.ann))).asks).toHaveLength(1);
      const two = await connect(r.t, r.ann, r.one.client);
      expect((await r.t.query(i.intake.get, { token: two.access, ref: a.ask.id })).id).toBe(a.ask.id);
    }
  });
  test("an admin disconnects it, by the name it has in the list", async () => {
    const r = await ready();
    await r.t.mutation(i.keys.disconnect, { ...at(r.ann), family: r.x.app!.family! });
    expect(await ended(r)).toEqual([false, false, 0, 1]);
  });
  test("removing the connection ends it all", async () => {
    const r = await ready();
    await r.t.mutation(i.intake.remove, { ...at(r.ann), id: r.x.id });
    expect(await ended(r)).toEqual([false, false, 0, 0]);
    expect(await count(r.t, "oauthGrants")).toBe(0);
  });
  test("its person losing admin rights, or leaving, ends it", async () => {
    for (const go of [(r: Awaited<ReturnType<typeof ready>>) => r.t.mutation(i.teams.setRole, { ...at(r.ann), user: r.adam.user, role: "member" }), (r: Awaited<ReturnType<typeof ready>>) => r.t.mutation(i.teams.remove, { ...at(r.ann), user: r.adam.user })]) {
      const r = await ready(); await go(r);
      expect(await ended(r)).toEqual([false, false, 0, 1]);
      expect(await list(r.t, r.ann)).toMatchObject([{ app: { connected: false } }]);
    }
  });
  test("losing admin rights leaves the person's chat apps as they were", async () => {
    const r = await ready(), client = await register(r.t, "Chat"), chat = await swap(r.t, client, await allow(r.t, r.adam, client, ["runs:read"]));
    if (!chat.ok) throw new Error();
    await r.t.mutation(i.teams.setRole, { ...at(r.ann), user: r.adam.user, role: "member" });
    expect(await r.t.query(i.runs.list, { token: chat.access, team: null })).toEqual([]);
  });
  test("access that ran out by itself counts as disconnected, and its webhook hears nothing", async () => {
    const r = await ready(), { t } = r, { key } = await t.mutation(i.intake.create, { ...at(r.ann), name: "k" });
    vi.setSystemTime(NOW + 61 * DAY);
    await t.run(async (c) => { for (const s of await c.db.query("sessions").collect()) await c.db.patch(s._id, { provedAt: Date.now() }); });
    expect((await list(t, r.ann)).find((x) => x.id === r.x.id)).toMatchObject({ app: { connected: false }, hears: { confirm: false, ready: false } });
    await t.mutation(i.intake.add, want(key)); await deliver(t);
    expect(sent).toEqual([]);
  });
  test("one long in use ends whole, and what is left to erase later can't touch a new connection", async () => {
    const t = start(), ann = await join(t, "ann@climb.test"), one = await connect(t, ann), family = (await list(t, ann))[0]!.app!.family!;
    await t.run(async (c) => { const [g] = await c.db.query("oauthGrants").collect(); const { _id, _creationTime, ...row } = g!; void _id; void _creationTime; for (let k = 0; k < 600; k++) await c.db.insert("oauthGrants", { ...row, hash: `h${k}`, kind: "refresh", used: true }); });
    const two = await renew(t, one.client, one.refresh);
    if (!two.ok) throw new Error();
    const three = await connect(t, ann, one.client);
    await t.mutation(i.intake.setHook, { token: three.access, url: "https://airly.example/hook" });
    await flush(t);
    expect(await t.run(async (c) => (await c.db.query("oauthGrants").collect()).filter((g) => g.family === family).length)).toBe(0);
    expect([await works(t, two.access), await count(t, "webhooks")]).toEqual([false, 1]);
  });
});

describe("requests on their way when it is disconnected", () => {
  test("still finish; nothing goes to the old webhook, and climbOS writes to the person instead", async () => {
    const t = start(), ann = await join(t, "ann@climb.test"), one = await connect(t, ann);
    await money(t, ann);
    await t.mutation(i.intake.setHook, { token: one.access, url: "https://airly.example/hook" });
    await t.mutation(i.intake.add, want(one.access, { email: "sam@mail.com", about: "shop.com" })); await deliver(t);
    const secret = confirmIn(String(sent[0]!.body.data.confirm_url)); sent.length = 0;
    await t.mutation(i.keys.giveBack, { secret: one.refresh });
    const { go } = await t.mutation(i.intake.confirm, { secret });
    await finish(t, go!.pass); await deliver(t);
    expect(sent).toEqual([]);
    expect((await mails(t, "sam@mail.com")).map((m) => m.subject)).toEqual(["Your audit of shop.com is ready"]);
    expect((await t.query(i.intake.asks, at(ann))).asks[0]!.state).toBe("ready");
  });
  test("a message that was waiting for the old webhook is never sent, not even after connecting again", async () => {
    const t = start(), ann = await join(t, "ann@climb.test"), one = await connect(t, ann);
    await t.mutation(i.intake.setHook, { token: one.access, url: "https://airly.example/hook" });
    await t.mutation(i.intake.add, want(one.access));
    const two = await connect(t, ann, one.client); await t.mutation(i.intake.setHook, { token: two.access, url: "https://airly.example/hook" });
    await deliver(t);
    expect(sent).toEqual([]);
  });
  test("while the app listens it writes, and climbOS doesn't", async () => {
    const t = start(), ann = await join(t, "ann@climb.test"), one = await connect(t, ann);
    await money(t, ann);
    await t.mutation(i.intake.setHook, { token: one.access, url: "https://airly.example/hook" });
    await t.mutation(i.intake.add, want(one.access, { email: "sam@mail.com" })); await deliver(t);
    const { go } = await t.mutation(i.intake.confirm, { secret: confirmIn(String(sent[0]!.body.data.confirm_url)) });
    await finish(t, go!.pass); await deliver(t);
    expect(sent.map((s) => s.body.type)).toEqual(["request.confirm", "request.checked", "request.ready"]);
    expect(await mails(t, "sam@mail.com")).toEqual([]);
  });
});

describe("a connection with a key", () => {
  test("is as it was: its key works, can be renewed, and with nobody listening the person isn't written to about the result", async () => {
    const t = start(), ann = await join(t, "ann@climb.test"), { key, id } = await t.mutation(i.intake.create, { ...at(ann), name: "k" });
    await money(t, ann);
    expect(await list(t, ann)).toMatchObject([{ id, app: null, hook: null, tail: key.slice(-4) }]);
    await t.mutation(i.intake.add, want(key, { email: "sam@mail.com" }));
    const { go } = await t.mutation(i.intake.confirm, { secret: confirmIn((await mails(t, "sam@mail.com"))[0]!.text) });
    await finish(t, go!.pass);
    expect(await mails(t, "sam@mail.com")).toHaveLength(1);
  });
  test("and one made with Allow has no key to make", async () => {
    const t = start(), ann = await join(t, "ann@climb.test"); await connect(t, ann);
    const [x] = await list(t, ann);
    expect(await said(t.mutation(i.intake.renew, { ...at(ann), id: x!.id }))).toMatch(/^invalid/);
  });
  test("an API key still can't be made with this permission", async () => {
    const t = start(), ann = await join(t, "ann@climb.test");
    expect(await said(t.mutation(i.keys.create, { ...at(ann), name: "k", scopes: ["requests:write"] }))).toMatch(/^invalid/);
  });
});
