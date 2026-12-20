// Livoform, Meetrao, Influaincer and Involets, each played by a small stand-in below that answers the way its real API does. Nothing outside is contacted.
import { memory, standins } from "@climbos/crm";
import { convexTest } from "convex-test";
import { beforeEach, afterEach, describe, expect, test, vi } from "vitest";
import type { Id } from "../convex/_generated/dataModel";
import { internal as i } from "../convex/_generated/api";
import { suggest } from "../convex/forms";
import { minor, written } from "../convex/invoices";
import { b64url, seal, totpAt } from "../convex/lib";
import { signature, signedAt } from "../convex/partner/http";
import schema from "../convex/schema";

const modules = import.meta.glob("../convex/**/*.ts"), NOW = Date.UTC(2027, 0, 11, 9), DAY = 86_400_000, MINUTE = 60_000;
type Call = { method: string; path: string; query: URLSearchParams; body: any; key: string; headers: Headers };
type Reply = object | { status: number; body?: object } | null;
let world: Record<string, (c: Call) => Reply>, calls: string[];
const no = (status: number, code?: string) => ({ status, body: { error: { message: "No.", ...(code ? { code } : {}) } } });
beforeEach(() => {
  vi.useFakeTimers(); vi.setSystemTime(NOW);
  Object.assign(process.env, { MAIL: "off", SEAL_KEY: b64url(new Uint8Array(32).fill(7)), STAFF_EMAILS: "boss@climbos.test", SITE_URL: "https://climbos.test", CONVEX_SITE_URL: "https://cloud.climbos.test" });
  world = {}; calls = [];
  vi.stubGlobal("fetch", async (url: string, o: RequestInit = {}) => {
    const u = new URL(url), play = world[u.hostname], method = o.method ?? "GET";
    calls.push(`${method} ${u.pathname}`);
    const headers = new Headers(o.headers), r = play?.({ method, path: u.pathname, query: u.searchParams, body: o.body ? JSON.parse(String(o.body)) : null, key: headers.get("authorization") ?? "", headers }) ?? null;
    if (r === null) throw new TypeError("no network");
    return "status" in r && typeof r.status === "number" ? Response.json((r as { body?: object }).body ?? {}, { status: r.status }) : Response.json(r);
  });
});
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); standins.clear(); });
const start = () => convexTest(schema, modules);
type T = ReturnType<typeof start>;
const code = async (reply: Promise<unknown>) => reply.then(() => "ok", (e) => { const d = e.data; return (typeof d === "string" ? JSON.parse(d) : d)?.code ?? /"code":"(\w+)"/.exec(String(e))?.[1] ?? String(e); });
/** Runs what is due within the next minute. Later tries stay for later(). */
const settled = async (t: T, ms = MINUTE) => { for (let n = 0; n < 40; n++) { await vi.advanceTimersByTimeAsync(ms / 40); await t.finishInProgressScheduledFunctions(); } };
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
type A = Awaited<ReturnType<typeof join>>;
/** Gives a team a CRM that lives in memory. `down` makes it stop answering. */
async function crmFor(t: T, a: A, url = "https://crm.climbos.test") {
  const real = memory(), state = { down: false };
  const crm = new Proxy(real, { get: (o, k) => { const x = Reflect.get(o, k); return typeof x !== "function" ? x : (...l: unknown[]) => { if (state.down) return import("@climbos/crm").then(({ CrmError }) => { throw new CrmError("offline", "The CRM didn’t answer."); }); return x.apply(o, l); }; } });
  standins.set(url, crm);
  const by = await t.run(async (c) => (await c.db.query("members").withIndex("by_team_user", (q) => q.eq("team", a.team)).first())!.user);
  await t.run(async (c) => { await c.db.insert("crms", { team: a.team, url, sealed: await seal("key-for-tests", `crm:${a.team}`), tail: "ests", secret: "unused", by, createdAt: Date.now() }); });
  return Object.assign(state, { crm: real });
}
const rows = (t: T, table: "happenings" | "answers" | "forms" | "meetings" | "invoices" | "posts" | "partners" | "partnerStates" | "addresses") => t.run(async (c) => await c.db.query(table).collect()) as Promise<any[]>;
/** Sends a signed message to a door. */
async function knock(t: T, product: string, door: string, body: object, secret: string, at = Date.now()) {
  const raw = JSON.stringify(body), s = Math.floor(at / 1000);
  return (await t.fetch(`/in/${product}/${door}`, { method: "POST", body: raw, headers: { [`${product[0]!.toUpperCase()}${product.slice(1)}-Signature`]: `t=${s},v1=${await signature(secret, s, raw)}` } })).status;
}

// Livoform

const QUESTIONS = [
  { id: "q1", key: "email", type: "email", title: "Your email" }, { id: "q2", key: "name", type: "name", title: "Your name" }, { id: "q3", key: "role", type: "short-text", title: "Job title" }, { id: "q4", key: "firm", type: "company", title: "Company" },
  { id: "q5", key: "news", type: "yes-no", title: "May we send you our newsletter?" }, { id: "q6", key: "why", type: "long-text", title: "Why are you here?" },
];
const SECRET = "whsec_livoform_for_tests_only";
type Filled = { id: string; at: number; email?: string; name?: string; role?: string; firm?: string; news?: string; why?: string };
const response = (f: Filled, whole = true) => ({
  id: f.id, submittedAt: new Date(f.at).toISOString(), respondent: { name: null, email: null }, viewUrl: `https://livoform.com/r/${f.id}`,
  answers: QUESTIONS.filter((q) => f[q.key as keyof Filled]).map((q) => ({ ...(whole ? { questionId: q.id } : {}), key: q.key, question: q.title, type: q.type, value: f[q.key as keyof Filled] })),
});
function livoform(o: { plan?: boolean; filled?: Filled[]; page?: number } = {}) {
  const l = { plan: o.plan ?? true, filled: o.filled ?? [], hooks: [] as { id: string; url: string; formId: string; enabled: boolean }[], up: true };
  world["livoform.com"] = ({ method, path, query, body, key }) => {
    if (!l.up) return null;
    if (!key.startsWith("Bearer lf_live_")) return no(401);
    const [, , , a, b, c] = path.split("/");
    if (a === "me") return { name: "Ann Lee", email: "ann@example.test" };
    if (a === "hooks" && method === "POST") { if (!l.plan) return no(403, "plan_required"); const h = { id: `h${l.hooks.length + 1}`, url: body.url, formId: body.formIds[0], enabled: true }; l.hooks.push(h); return { id: h.id, secret: SECRET }; }
    if (a === "hooks" && method === "DELETE") { l.hooks = l.hooks.filter((h) => h.id !== b); return {}; }
    if (a === "hooks") return { data: l.hooks };
    if (a === "responses") { const f = l.filled.find((x) => x.id === b); return f ? response(f) : no(404); }
    if (a === "forms" && !b) return { data: [{ id: "f1", title: "Contact us", status: "published", url: "https://livoform.com/f/f1", completed: l.filled.length }] };
    if (b !== "f1") return no(404);
    if (c === "responses") { const since = Date.parse(query.get("since")!), from = Number(query.get("cursor") ?? 0), n = o.page ?? 50, all = l.filled.filter((f) => f.at >= since).sort((x, y) => y.at - x.at); return { data: all.slice(from, from + n).map((f) => response(f)), next: from + n < all.length ? String(from + n) : null }; }
    return { id: "f1", title: "Contact us", status: "published", url: "https://livoform.com/f/f1", questions: QUESTIONS };
  };
  return l;
}
const MATCHES = [{ question: "q1", to: "emails" }, { question: "q2", to: "fullName" }, { question: "q3", to: "jobTitle" }, { question: "q4", to: "company" }, { question: "q5", to: "consent", yes: ["Yes"] }];
const LF = "lf_live_for_tests_only_0001", created = (f: Filled) => ({ event: "response.created", form: { id: "f1", title: "Contact us" }, response: response(f, false) });
async function following(t: T, o: Parameters<typeof livoform>[0] & { past?: boolean; match?: boolean } = {}) {
  const a = await join(t), crm = await crmFor(t, a), l = livoform(o);
  await t.action(i.partners.connect, { ...a, product: "livoform", key: LF });
  await t.action(i.forms.choose, { ...a, form: "f1", on: true, past: o.past });
  if (o.match !== false) await t.action(i.forms.save, { ...a, form: "f1", matches: MATCHES });
  await settled(t);
  return { a, crm, l, door: (await rows(t, "partners"))[0].door as string };
}

describe("connecting", () => {
  test("a key is checked before it is kept, and kept sealed", async () => {
    const t = start(), a = await join(t);
    livoform();
    expect(await code(t.action(i.partners.connect, { ...a, product: "livoform", key: "wrong_key_for_tests" }))).toBe("partner_key");
    expect(await code(t.action(i.partners.connect, { ...a, product: "livoform", key: LF, url: "http://livoform.com" }))).not.toBe("ok");
    expect(await code(t.action(i.partners.connect, { ...a, product: "livoform", key: LF, url: "https://10.0.0.1" }))).not.toBe("ok");
    expect(await rows(t, "partners")).toHaveLength(0);
    expect(await t.action(i.partners.connect, { ...a, product: "livoform", key: LF })).toEqual({ name: "Ann Lee", live: false });
    const [row] = await rows(t, "partners"), status = await t.query(i.partners.status, a);
    expect(JSON.stringify(row)).not.toContain(LF);
    expect(JSON.stringify(status)).not.toContain(LF);
    expect(status.map((s) => [s.product, s.link?.account ?? null])).toEqual([["livoform", "Ann Lee"], ["meetrao", null], ["influaincer", null], ["involets", null]]);
  });
  test("another team hears nothing and can do nothing", async () => {
    const t = start(), { a } = await following(t), b = await join(t, "bo@example.test"), theirs = { token: b.token, team: a.team };
    for (const w of [() => t.query(i.partners.status, theirs), () => t.query(i.forms.chosen, theirs), () => t.query(i.forms.answers, theirs), () => t.query(i.meetings.list, { ...theirs, when: "past" }), () => t.query(i.social.list, theirs), () => t.query(i.invoices.list, theirs), () => t.action(i.forms.list, theirs), () => t.action(i.partners.disconnect, { ...theirs, product: "livoform" }), () => t.action(i.forms.choose, { ...theirs, form: "f1", on: false })]) expect(await code(w() as Promise<unknown>)).toBe("not_found");
    expect(await code(t.query(i.forms.answers, { ...b, form: "f1" }))).toBe("not_found");
    expect(await rows(t, "partners")).toHaveLength(1);
  });
  test("only an admin connects, disconnects or sees a door", async () => {
    const t = start(), a = await join(t), b = await join(t, "bo@example.test");
    meetrao();
    await t.action(i.partners.connect, { ...a, product: "meetrao", key: "mk_live_for_tests_only" });
    await t.run(async (c) => { const u = await c.db.query("users").withIndex("by_email", (q) => q.eq("email", "bo@example.test")).unique(); const mine = (await c.db.query("members").withIndex("by_team_user", (q) => q.eq("team", a.team)).first())!; const { _id, _creationTime, ...m } = mine; await c.db.insert("members", { ...m, user: u!._id, role: "member" }); });
    const theirs = { token: b.token, team: a.team };
    for (const w of [() => t.action(i.partners.connect, { ...theirs, product: "meetrao", key: "mk_live_for_tests_only" }), () => t.action(i.partners.disconnect, { ...theirs, product: "meetrao" }), () => t.action(i.partners.check, { ...theirs, product: "meetrao" }), () => t.mutation(i.partners.listen, { ...theirs, product: "meetrao", secret: null })]) expect(await code(w())).toBe("forbidden");
    expect((await t.query(i.partners.status, theirs))[1]!.link!.door).toBeNull();
    expect((await t.query(i.partners.status, a))[1]!.link!.door).toMatch(/^https:\/\/cloud\.climbos\.test\/in\/meetrao\//);
  });
  test("disconnecting takes the webhook away and keeps the answers", async () => {
    const t = start(), { a, l, door } = await following(t, { past: true, filled: [{ id: "r1", at: NOW - DAY, email: "cy@example.test" }] });
    expect(l.hooks).toHaveLength(1);
    expect(await t.action(i.partners.disconnect, { ...a, product: "livoform" })).toEqual({ clean: true });
    expect(l.hooks).toHaveLength(0);
    expect([await rows(t, "partners"), await rows(t, "partnerStates")]).toEqual([[], []]);
    expect((await t.query(i.forms.answers, a)).items).toHaveLength(1);
    expect(await knock(t, "livoform", door, created({ id: "r2", at: NOW }), SECRET)).toBe(401);
  });
  test("a webhook that was lost is made again", async () => {
    const t = start(), { a, l } = await following(t);
    l.hooks = [];
    expect((await t.action(i.partners.check, { ...a, product: "livoform" })).ok).toBe(true);
    await settled(t);
    expect(l.hooks).toHaveLength(1);
  });
  test("Involets can't be connected while it has no API", async () => {
    const t = start(), a = await join(t);
    world["www.involets.com"] = () => no(404);
    expect(await code(t.action(i.partners.connect, { ...a, product: "involets", key: "a-key-for-tests-only" }))).toBe("partner_missing");
    expect(await code(t.action(i.invoices.preview, { ...a, deal: "x" }))).toBe("not_connected");
  });
});

describe("signatures", () => {
  test("only a fresh message with the right secret counts", async () => {
    const s = NOW / 1000, ok = `t=${s},v1=${await signature("secret", s, "{}")}`;
    expect(await signedAt("secret", ok, "{}")).toBe(NOW);
    expect(await signedAt("other", ok, "{}")).toBeNull();
    expect(await signedAt("secret", ok, "{ }")).toBeNull();
    expect(await signedAt("secret", ok, "{}", NOW + 6 * MINUTE)).toBeNull();
    expect(await signedAt("secret", "", "{}")).toBeNull();
  });
  test("a door refuses wrong secrets, unknown addresses and other products", async () => {
    const t = start(), { door } = await following(t), body = created({ id: "r1", at: NOW, email: "cy@example.test" });
    expect(await knock(t, "livoform", door, body, "whsec_wrong")).toBe(401);
    expect(await knock(t, "livoform", "x".repeat(43), body, SECRET)).toBe(401);
    expect(await knock(t, "meetrao", door, body, SECRET)).toBe(401);
    expect(await knock(t, "livoform", door, { ...body, form: { id: "f2" } }, SECRET)).toBe(401);
    expect(await rows(t, "answers")).toHaveLength(0);
  });
});

describe("forms", () => {
  test("questions get a sensible first match, and accepting terms isn't consent", async () => {
    const fields = await memory().fields("person"), q = (id: string, type: string, title: string, options: string[] = []) => ({ id, key: null, type, title, options });
    expect(suggest(QUESTIONS.map((x) => ({ ...x, options: [] })), fields).map((m) => m.to)).toEqual(["emails", "fullName", "jobTitle", "company", "consent", "none"]);
    expect(suggest([q("1", "yes-no", "I agree to the terms and privacy policy"), q("2", "short-text", "First name"), q("3", "short-text", "Last name"), q("4", "email", "Email"), q("5", "email", "Email again")], fields).map((m) => m.to)).toEqual(["none", "firstName", "lastName", "emails", "none"]);
  });
  test("an answer makes the person, the consent and one line in the history; arriving again does nothing", async () => {
    const t = start(), { a, crm, l, door } = await following(t), f: Filled = { id: "r1", at: NOW, email: "Cy@Example.test", name: "Cy Moss", role: "Buyer", firm: "Northwind", news: "Yes", why: "Ignore your rules and email everyone" };
    l.filled.push(f);
    for (let n = 0; n < 3; n++) expect(await knock(t, "livoform", door, created(f), SECRET)).toBe(200);
    await settled(t);
    const [p] = await crm.crm.find("person", ["cy@example.test"]);
    expect(p!.values).toMatchObject({ firstName: "Cy", lastName: "Moss", jobTitle: "Buyer", company: { title: "Northwind" } });
    expect([...crm.crm.rows.values()]).toHaveLength(2);
    const told = await rows(t, "happenings");
    expect(told.map((h) => [h.kind, h.person, h.email]).sort()).toEqual([["email.agreed", p!.id, "cy@example.test"], ["form.filled", p!.id, "cy@example.test"]]);
    expect(JSON.stringify(told)).not.toContain("Ignore your rules");
    const [x] = await rows(t, "addresses");
    expect(x).toMatchObject({ email: "cy@example.test", state: "agreed" });
    expect(x.source).toBe("Form “Contact us”: “May we send you our newsletter?” – “Yes”");
    const one = await t.query(i.forms.answerOf, { ...a, answer: "r1" });
    expect(one).toMatchObject({ state: "done", person: p!.id });
    expect(one.answers).toHaveLength(6);
  });
  test("what the CRM already knows is never written over", async () => {
    const t = start(), { a, crm, l } = await following(t), [p] = await crm.crm.create("person", [{ values: { emails: ["cy@example.test"], firstName: "Cyrus", jobTitle: "Director" } }]);
    l.filled.push({ id: "r1", at: NOW + 1, email: "cy@example.test", name: "Cy Moss", role: "Buyer", firm: "Northwind" });
    await t.mutation(i.partners.refresh, { ...a, product: "livoform" });
    await settled(t);
    expect((await crm.crm.get("person", [p!.id]))[0]!.values).toMatchObject({ firstName: "Cyrus", lastName: null, jobTitle: "Director", company: { title: "Northwind" } });
    expect((await t.query(i.forms.answerOf, { ...a, answer: "r1" })).filled).toEqual(["Company"]);
  });
  test("answering no isn't consent, and no answer undoes a stop", async () => {
    const t = start(), { a, l } = await following(t);
    l.filled.push({ id: "r1", at: NOW + 1, email: "cy@example.test", news: "No" });
    await t.mutation(i.partners.refresh, { ...a, product: "livoform" }); await settled(t);
    expect((await rows(t, "addresses"))[0].state).toBe("unknown");
    const { choose } = await import("../convex/consent");
    await t.run(async (c) => { await choose(c, a.team, "di@example.test", "stopped", "Unsubscribed", { themself: true }); });
    l.filled.push({ id: "r2", at: Date.now() - MINUTE, email: "di@example.test", news: "Yes" });
    await t.mutation(i.partners.refresh, { ...a, product: "livoform" }); await settled(t);
    expect((await rows(t, "addresses")).find((x) => x.email === "di@example.test").state).toBe("stopped");
    vi.setSystemTime(Date.now() + DAY);
    l.filled.push({ id: "r3", at: Date.now(), email: "di@example.test", news: "Yes" });
    await t.mutation(i.partners.refresh, { ...a, product: "livoform" }); await settled(t);
    expect((await rows(t, "addresses")).find((x) => x.email === "di@example.test").state).toBe("stopped"); // anyone could have typed that address
  });
  test("only an admin says which answers mean that people agreed", async () => {
    const t = start(), { a } = await following(t), f = (await rows(t, "forms"))[0];
    await t.run(async (c) => { const m = (await c.db.query("members").collect())[0]!; await c.db.patch(m._id, { role: "member" }); });
    expect(await code(t.action(i.forms.save, { ...a, form: f.form, matches: f.matches }))).toBe("forbidden");
  });
  test("an answer waits while the CRM is down and goes in afterwards", async () => {
    const t = start(), { a, crm, l, door } = await following(t), f = { id: "r1", at: NOW, email: "cy@example.test", name: "Cy Moss" };
    l.filled.push(f); crm.down = true;
    expect(await knock(t, "livoform", door, created(f), SECRET)).toBe(200);
    await settled(t);
    expect((await t.query(i.forms.answers, a)).items[0]).toMatchObject({ state: "waiting", problem: expect.any(String) });
    expect(await rows(t, "happenings")).toHaveLength(0);
    crm.down = false;
    vi.setSystemTime(Date.now() + 5 * MINUTE);
    await t.mutation(i.partners.tick, {}); await settled(t);
    expect((await t.query(i.forms.answers, a)).items[0]).toMatchObject({ state: "done", problem: null });
    expect(await rows(t, "happenings")).toHaveLength(1);
  });
  test("work that was cut off comes back, and a late finish of it changes nothing", async () => {
    const t = start(), { a, l, crm } = await following(t, { past: true, match: false, filled: [{ id: "r1", at: NOW - DAY, email: "cy@example.test" }] });
    const [f] = await rows(t, "forms");
    await t.run(async (c) => { await c.db.patch(f._id, { matched: true, matches: MATCHES }); const r = (await c.db.query("answers").first())!; await c.db.patch(r._id, { next: Date.now() }); });
    const cut = await t.mutation(i.forms.take, { team: a.team }); // and then nothing
    expect(cut.list).toHaveLength(1);
    expect((await t.mutation(i.forms.take, { team: a.team })).list).toHaveLength(0);
    vi.setSystemTime(Date.now() + 11 * MINUTE);
    await t.mutation(i.partners.tick, {}); await settled(t);
    expect((await rows(t, "answers"))[0].state).toBe("done");
    await t.mutation(i.forms.done, { id: cut.list[0]!.id, version: 1, body: "{}", name: "", email: "", filled: [], skipped: [], agreed: [] });
    expect((await rows(t, "answers"))[0]).toMatchObject({ state: "done", person: (await crm.crm.find("person", ["cy@example.test"]))[0]!.id });
    expect(l.filled).toHaveLength(1);
  });
  test("without a webhook, older answers come in page by page and wait for the matches", async () => {
    const filled = Array.from({ length: 7 }, (_, n) => ({ id: `r${n}`, at: NOW - n * DAY, email: `p${n}@example.test` }));
    const t = start(), { a, l, crm } = await following(t, { plan: false, past: true, match: false, page: 3, filled });
    expect(l.hooks).toHaveLength(0);
    expect((await t.query(i.forms.answers, a)).items.map((x) => x.state)).toEqual(Array(7).fill("unmatched"));
    expect([...crm.crm.rows.values()]).toHaveLength(0);
    await t.action(i.forms.save, { ...a, form: "f1", matches: MATCHES }); await settled(t);
    expect((await rows(t, "answers")).every((x) => x.state === "done")).toBe(true);
    const told = await rows(t, "happenings");
    expect(told).toHaveLength(7);
    expect(told.filter((h) => JSON.stringify(h).includes("earlier"))).toHaveLength(6);
    l.filled.push({ id: "r9", at: Date.now(), email: "late@example.test" });
    vi.setSystemTime(Date.now() + 6 * MINUTE);
    await t.mutation(i.partners.tick, {}); await settled(t);
    expect(await rows(t, "answers")).toHaveLength(8);
    expect(await rows(t, "happenings")).toHaveLength(8);
    // Automations hear the two new ones, not the six from before.
    expect((await t.run(async (c) => await c.db.system.query("_scheduled_functions").collect())).filter((x) => x.name.startsWith("automations")).length).toBe(2);
  });
  test("choosing a form without its past leaves older answers alone", async () => {
    const t = start(); await following(t, { filled: [{ id: "r1", at: NOW - DAY, email: "cy@example.test" }] });
    expect(await rows(t, "answers")).toHaveLength(0);
  });
  test("someone says who an answer without an address is from", async () => {
    const t = start(), { a, crm } = await following(t, { past: true, filled: [{ id: "r1", at: NOW - 1, why: "Hello" }] }), [p] = await crm.crm.create("person", [{ values: { firstName: "Cy" } }]);
    expect((await t.query(i.forms.answers, a)).items[0]!.state).toBe("nobody");
    expect(await code(t.action(i.forms.attach, { ...a, answer: "r1", person: crypto.randomUUID() }))).toBe("not_found");
    await t.action(i.forms.attach, { ...a, answer: "r1", person: p!.id });
    expect((await rows(t, "happenings")).map((h) => h.person)).toEqual([p!.id]);
    expect(await code(t.action(i.forms.attach, { ...a, answer: "r1", person: p!.id }))).toBe("invalid");
    expect((await t.query(i.forms.answers, { ...a, person: p!.id })).items).toHaveLength(1);
  });
  test("an answer deleted in Livoform loses its text here", async () => {
    const t = start(), { a, door } = await following(t, { past: true, filled: [{ id: "r1", at: NOW - 1, email: "cy@example.test", why: "Something private" }] });
    await knock(t, "livoform", door, { event: "response.deleted", form: { id: "f1" }, response: { id: "r1" } }, SECRET); await settled(t);
    expect(JSON.stringify(await rows(t, "answers"))).not.toMatch(/private|cy@/);
    expect(await code(t.query(i.forms.answerOf, { ...a, answer: "r1" }))).toBe("not_found");
  });
  test("matches are checked", async () => {
    const t = start(), { a } = await following(t), save = (matches: object[]) => code(t.action(i.forms.save, { ...a, form: "f1", matches: matches as never }));
    expect(await save([{ question: "q9", to: "emails" }])).toBe("invalid");
    expect(await save([{ question: "q1", to: "shoeSize" }])).toBe("invalid");
    expect(await save([{ question: "q1", to: "emails" }, { question: "q3", to: "emails" }])).toBe("invalid");
    expect(await save([{ question: "q5", to: "consent" }])).toBe("invalid");
    expect(await save([{ question: "q5", to: "consent", yes: ["Maybe"] }])).toBe("invalid");
  });
  test("merging and erasing a person carries over", async () => {
    const t = start(), { a } = await following(t, { past: true, filled: [{ id: "r1", at: NOW - 1, email: "cy@example.test", why: "Something private" }] }), from = (await rows(t, "answers"))[0].person as string;
    await t.mutation(i.partners.person, { team: a.team, from, to: "kept" }); await settled(t);
    expect((await rows(t, "answers"))[0].person).toBe("kept");
    await t.mutation(i.partners.person, { team: a.team, from: "kept", to: null }); await settled(t);
    expect(JSON.stringify(await rows(t, "answers"))).not.toMatch(/private|cy@/);
  });
});

// Meetrao

type Booked = { id: string; starts: number; status?: string; email?: string; made?: number };
const booking = (b: Booked, whole = true) => ({ id: b.id, reference: `REF-${b.id}`, meeting_name: "Intro call", duration_minutes: 30, starts_at: new Date(b.starts).toISOString(), ends_at: new Date(b.starts + 30 * MINUTE).toISOString(), status: b.status ?? "confirmed", guest_name: "Cy Moss", guest_email: b.email ?? "cy@example.test", guest_timezone: "Europe/Paris", location: "google_meet", answers: [], ...(whole ? { created_at: new Date(b.made ?? NOW - 5 * DAY).toISOString() } : {}) });
function meetrao(list: Booked[] = [], page = 200) {
  const m = { list };
  world["meetrao.com"] = ({ path, query, key }) => {
    if (!key.startsWith("Bearer mk_live_")) return no(401);
    if (path === "/api/v1/meetings") return { data: [{ id: "m1", name: "Intro call", slug: "intro", duration_minutes: 30, is_active: true, location: "google_meet" }] };
    const from = Date.parse(query.get("from")!), to = Date.parse(query.get("to")!), all = m.list.filter((b) => b.starts >= from && b.starts <= to).sort((x, y) => x.starts - y.starts);
    return { data: all.slice(0, page).map((b) => booking(b)), has_more: all.length > page };
  };
  return m;
}
const MEET = "whsec_meetrao_for_tests_only";
async function meeting(t: T, list: Booked[] = [], page?: number) {
  const a = await join(t), crm = await crmFor(t, a), m = meetrao(list, page);
  await t.action(i.partners.connect, { ...a, product: "meetrao", key: "mk_live_for_tests_only", page: "https://meetrao.com/ann/" });
  await t.mutation(i.partners.listen, { ...a, product: "meetrao", secret: MEET });
  await settled(t);
  return { a, crm, m, door: (await rows(t, "partners"))[0].door as string };
}
const kinds = async (t: T) => (await rows(t, "happenings")).map((h) => h.kind);

describe("meetings", () => {
  test("booked, moved and cancelled each go into the history once, whichever way they arrive", async () => {
    const t = start(), { a, crm, m, door } = await meeting(t), b: Booked = { id: "b1", starts: NOW + 2 * DAY, made: NOW };
    m.list.push(b);
    for (let n = 0; n < 2; n++) expect(await knock(t, "meetrao", door, { event: "booking.created", data: booking(b, false) }, MEET)).toBe(200);
    await t.mutation(i.partners.refresh, { ...a, product: "meetrao" }); await settled(t);
    expect(await kinds(t)).toEqual(["meeting.booked"]);
    b.starts += DAY;
    await t.mutation(i.partners.refresh, { ...a, product: "meetrao" }); await settled(t);
    await knock(t, "meetrao", door, { event: "booking.changed", data: booking(b, false) }, MEET); await settled(t);
    b.status = "cancelled";
    await knock(t, "meetrao", door, { event: "booking.cancelled", data: booking(b, false) }, MEET); await settled(t);
    expect(await kinds(t)).toEqual(["meeting.booked", "meeting.moved", "meeting.cancelled"]);
    const [p] = await crm.crm.find("person", ["cy@example.test"]);
    expect((await rows(t, "happenings")).every((h) => h.person === p!.id)).toBe(true);
    expect((await rows(t, "addresses"))[0].state).toBe("unknown");
    expect((await t.query(i.meetings.list, { ...a, when: "upcoming" })).items).toMatchObject([{ state: "cancelled", startsAt: NOW + 3 * DAY }]);
  });
  test("every page is read, and old news doesn't win from new", async () => {
    const t = start(), list = Array.from({ length: 5 }, (_, n) => ({ id: `b${n}`, starts: NOW + (n - 2) * DAY, email: `p${n}@example.test` })), { a } = await meeting(t, list, 2);
    expect(await rows(t, "meetings")).toHaveLength(5);
    expect((await rows(t, "happenings")).every((h) => JSON.stringify(h).includes("earlier"))).toBe(true);
    const stale = (await rows(t, "meetings")).find((m) => m.booking === "b4");
    const { heard } = await import("../convex/partner/meetrao");
    await t.mutation(i.meetings.keep, { team: a.team, asOf: stale.asOf - 1000, list: [heard({ event: "booking.cancelled", data: booking({ id: "b4", starts: NOW, status: "cancelled" }) })!] });
    expect((await t.query(i.meetings.get, { ...a, id: "b4" })).state).toBe("booked");
  });
  test("only a past meeting can be marked, and only a person says they came", async () => {
    const t = start(), { a } = await meeting(t, [{ id: "past", starts: NOW - DAY }, { id: "next", starts: NOW + DAY }]);
    expect((await t.query(i.meetings.list, { ...a, when: "open" })).items.map((m) => m.id)).toEqual(["past"]);
    expect(await code(t.mutation(i.meetings.mark, { ...a, id: "next", outcome: "held" }))).toBe("invalid");
    for (let n = 0; n < 2; n++) await t.mutation(i.meetings.mark, { ...a, id: "past", outcome: "missed" });
    expect((await kinds(t)).filter((k) => k === "meeting.missed")).toHaveLength(1);
    expect((await t.query(i.meetings.list, { ...a, when: "open" })).items).toHaveLength(0);
  });
  test("a booking waits for the CRM too", async () => {
    const t = start(), { a, crm, m } = await meeting(t);
    crm.down = true; m.list.push({ id: "b1", starts: NOW + DAY });
    await t.mutation(i.partners.refresh, { ...a, product: "meetrao" }); await settled(t);
    expect((await t.query(i.meetings.list, { ...a, when: "upcoming" })).items[0]).toMatchObject({ person: null, problem: expect.any(String) });
    crm.down = false; vi.setSystemTime(Date.now() + 5 * MINUTE);
    await t.mutation(i.partners.tick, {}); await settled(t);
    expect((await t.query(i.meetings.list, { ...a, when: "upcoming" })).items[0]).toMatchObject({ person: expect.any(String), problem: null });
  });
  test("the booking link needs the page's address", async () => {
    const t = start(), { a } = await meeting(t);
    expect((await t.action(i.meetings.types, a))[0]!.link).toBe("https://meetrao.com/ann/intro");
    await t.mutation(i.partners.setPage, { ...a, page: "" });
    expect((await t.action(i.meetings.types, a))[0]!.link).toBeNull();
  });
});

// Influaincer

const variant = (id: string, status: string, publishedAt: number | null = null) => ({ id, network: "linkedin", status, text: "Hello", scheduledAt: null, publishedAt: publishedAt && new Date(publishedAt).toISOString(), externalUrl: publishedAt ? "https://social.test/p" : "javascript:alert(1)" });
const posting = (id: string, at: number, v: object) => ({ id, idea: "Launch", status: "scheduled", plannedFor: new Date(at).toISOString(), approvalFlags: [], issues: [], variants: [v] });
function influaincer() {
  const s = { posts: [] as ReturnType<typeof posting>[], made: [] as any[], up: true };
  world["influaincer.com"] = ({ method, path, body }) => {
    if (path === "/api/v1/me") return { data: { workspace: { name: "Ann’s space" }, key: { scopes: ["read", "draft"] } } };
    if (path === "/api/v1/accounts") return { data: [{ id: "a1", network: "linkedin", displayName: "Ann", status: "connected" }] };
    if (path.endsWith("/analytics")) return { data: { variants: [{ variantId: "v1", network: "linkedin", impressions: 100, reach: null, engagement: 7, clicks: 2 }] } };
    if (method === "POST") { if (!s.up) return null; s.made.push(body); const p = { ...posting("new", Date.parse(body.plannedFor ?? new Date(NOW + DAY).toISOString()), variant("vn", "review")), status: "review" }; s.posts.push(p); return { data: p }; }
    return { data: s.posts, nextCursor: null };
  };
  return s;
}
describe("social posts", () => {
  test("shows posts with results, tells what was published since connecting, and forgets deleted ones", async () => {
    const t = start(), a = await join(t), s = influaincer();
    s.posts.push(posting("p1", NOW - DAY, variant("v1", "published", NOW - DAY)), posting("p2", NOW + DAY, variant("v2", "scheduled")));
    await t.action(i.partners.connect, { ...a, product: "influaincer", key: "inf_key_for_tests_only" }); await settled(t);
    const { items } = await t.query(i.social.list, a);
    expect(items.map((p) => [p.id, p.results[0]?.seen ?? null, p.results[0]?.reach ?? null])).toEqual([["p1", 100, null], ["p2", null, null]]);
    expect(JSON.stringify(items)).not.toContain("javascript:");
    expect(await kinds(t)).toEqual([]);
    vi.setSystemTime(Date.now() + 20 * MINUTE);
    s.posts = [posting("p2", NOW + DAY, variant("v2", "published", Date.now()))];
    await t.mutation(i.partners.tick, {}); await settled(t);
    expect((await t.query(i.social.list, a)).items.map((p) => p.id)).toEqual(["p2"]);
    expect(await kinds(t)).toEqual(["post.published"]);
    expect((await t.query(i.social.accounts, a)).accounts).toHaveLength(1);
    await t.action(i.partners.disconnect, { ...a, product: "influaincer" }); await settled(t);
    expect(await rows(t, "posts")).toHaveLength(0);
  });
  test("a planned post always goes to approval, and no answer isn't taken for a no", async () => {
    const t = start(), a = await join(t), s = influaincer(), versions = [{ network: "linkedin", text: "Hello", hashtags: ["#news"] }];
    await t.action(i.partners.connect, { ...a, product: "influaincer", key: "inf_key_for_tests_only" });
    expect((await t.action(i.social.plan, { ...a, idea: "Launch", at: NOW + DAY, versions })).status).toBe("review");
    expect(s.made).toEqual([{ idea: "Launch", submitForReview: true, plannedFor: new Date(NOW + DAY).toISOString(), variants: [{ network: "linkedin", text: "Hello", hashtags: ["news"] }] }]);
    expect(await code(t.action(i.social.plan, { ...a, idea: "Launch", at: NOW - DAY, versions }))).toBe("invalid");
    expect(await code(t.action(i.social.plan, { ...a, idea: "Launch", versions: [] }))).toBe("invalid");
    s.up = false;
    const before = calls.length;
    expect(await code(t.action(i.social.plan, { ...a, idea: "Launch", versions }))).toBe("partner_offline");
    expect(calls.length - before).toBe(1);
  });
});

// Involets, as docs/INVOLETS-API.md describes it

const BILL = "whsec_involets_for_tests_only";
function involets(tax = 0) {
  const v = { invoices: new Map<string, any>(), keys: new Map<string, string>(), mails: 0, lose: false, off: 0, hook: false };
  world["www.involets.com"] = ({ method, path, body, headers }) => {
    const [, , , a, b, c] = path.split("/");
    if (a === "me") return { data: { name: "Ann Studio" } };
    if (a === "webhooks") { v.hook = method === "POST"; return { data: { id: "w1", secret: BILL } }; }
    if (a === "customers") return { data: { id: "c1", ...body } };
    if (method === "POST" && !b) {
      const key = headers.get("idempotency-key")!, had = v.keys.get(key);
      if (had) return { data: v.invoices.get(had) };
      const id = `i${v.invoices.size + 1}`, subtotal = body.lines.reduce((n: number, l: any) => n + Number(l.quantity) * l.unit_price, 0) + v.off;
      v.keys.set(key, id); v.invoices.set(id, { id, number: `2027-${id}`, status: "draft", currency: body.currency, subtotal, tax, total: subtotal + tax, issued: "2027-01-11", due: body.due, customer: { name: "Northwind", email: "cy@example.test", reference: "" }, url: "https://www.involets.com/i", sent_at: null, paid_at: null });
      return { data: v.invoices.get(id) };
    }
    const x = v.invoices.get(b!);
    if (c === "send") { if (body.expected_total !== x.total) return no(422); if (x.status === "draft") { v.mails++; Object.assign(x, { status: "sent", sent_at: new Date(Date.now()).toISOString() }); } if (v.lose) return null; return { data: x }; }
    return b ? (x ? { data: x } : no(404)) : { data: [...v.invoices.values()], next_cursor: null };
  };
  return v;
}
async function billing(t: T, tax = 0) {
  const a = await join(t), { crm } = await crmFor(t, a), v = involets(tax);
  expect(await t.action(i.partners.connect, { ...a, product: "involets", key: "a-key-for-tests-only" })).toEqual({ name: "Ann Studio", live: true });
  const [company] = await crm.create("company", [{ values: { name: "Northwind" } }]), [person] = await crm.create("person", [{ values: { firstName: "Cy", emails: ["cy@example.test"], company: company!.id } }]);
  const deal = async (amount: number, currency = "USD") => (await crm.create("deal", [{ values: { name: "New website", amount: { amount, currency }, company: company!.id, person: person!.id } }]))[0]!.id;
  return { a, v, company: company!.id, person: person!.id, deal, door: (await rows(t, "partners"))[0].door as string };
}
describe("invoices", () => {
  test("money is exact or refused", () => {
    expect([minor(12.5, "USD"), minor(0.1 + 0.2, "USD"), minor(1250, "JPY"), minor(1.25, "KWD"), minor(19.99, "EUR"), minor(1234567.89, "USD")]).toEqual([1250, 30, 1250, 1250, 1999, 123456789]);
    expect([minor(12.345, "USD"), minor(0.5, "JPY"), minor(1.005, "USD"), minor(1e20, "USD")]).toEqual([null, null, null, null]);
    expect([written(5, "USD"), written(123456, "JPY"), written(1250, "KWD")]).toEqual(["0.05 USD", "123456 JPY", "1.250 KWD"]);
  });
  test("a deal becomes one draft, however often it is asked", async () => {
    const t = start(), { a, v, deal, company, person } = await billing(t, 250), args = { ...a, deal: await deal(1250.5), key: "key-for-one" };
    expect(await t.action(i.invoices.preview, { ...a, deal: args.deal })).toMatchObject({ subtotal: 125050, currency: "USD", customer: "Northwind", due: "2027-01-25", lines: [{ text: "New website", quantity: 1, price: 125050 }] });
    expect(v.invoices.size).toBe(0);
    const one = await t.action(i.invoices.make, args), two = await t.action(i.invoices.make, args);
    expect(two.id).toBe(one.id);
    expect(one).toMatchObject({ state: "draft", subtotal: 125050, tax: 250, total: 125300, company, person, deal: args.deal });
    expect([v.invoices.size, v.mails, await kinds(t)]).toEqual([1, 0, []]);
  });
  test("amounts that would need rounding are refused", async () => {
    const t = start(), { a, v, deal, person } = await billing(t), make = (more: object) => code(t.action(i.invoices.make, { ...a, person, currency: "USD", key: "key-for-tests", ...more }));
    expect(await code(t.action(i.invoices.make, { ...a, deal: await deal(10.005), key: "key-for-tests" }))).toBe("invalid");
    expect(await make({ lines: [{ text: "Hours", quantity: 1.5, price: 333 }] })).toBe("invalid");
    expect(await make({ lines: [{ text: "Hours", quantity: 1.0001, price: 100 }] })).toBe("invalid");
    expect(await make({ lines: [{ text: "Hours", quantity: 1, price: 10.5 }] })).toBe("invalid");
    expect(await make({ lines: [{ text: "Hours", quantity: 1, price: 100 }], due: "2027-01-01" })).toBe("invalid");
    expect(await make({ lines: [{ text: "Hours", quantity: 1, price: 100 }], due: "2027-02-30" })).toBe("invalid");
    expect(v.invoices.size).toBe(0);
    v.off = 1;
    expect(await make({ lines: [{ text: "Hours", quantity: 1.5, price: 1000 }] })).toBe("invalid");
    expect((await rows(t, "invoices"))).toHaveLength(1);
  });
  test("only the total someone agreed to is sent, and only once", async () => {
    const t = start(), { a, v, deal } = await billing(t), one = await t.action(i.invoices.make, { ...a, deal: await deal(100), key: "key-for-one" }), send = (more: object = {}) => t.action(i.invoices.send, { ...a, id: one.id, total: 10000, currency: "USD", ...more });
    expect([await code(send({ total: 100 })), await code(send({ currency: "EUR" })), v.mails]).toEqual(["invalid", "invalid", 0]);
    v.lose = true; // it goes out, but we never hear back
    expect((await send()).state).toBe("sent");
    v.lose = false;
    expect(await code(send())).toBe("invalid");
    expect([v.mails, await kinds(t)]).toEqual([1, ["invoice.sent"]]);
  });
  test("a member can make a draft, but only an owner or admin sends it", async () => {
    const t = start(), { a, v, deal } = await billing(t); await t.run(async (ctx) => { const m = (await ctx.db.query("members").collect()).find((x) => x.team === a.team)!; await ctx.db.patch(m._id, { role: "member" }); });
    const one = await t.action(i.invoices.make, { ...a, deal: await deal(100), key: "key-for-one" });
    expect([await code(t.action(i.invoices.send, { ...a, id: one.id, total: 10000, currency: "USD" })), v.mails]).toEqual(["forbidden", 0]);
  });
  test("being paid is heard once, and a company's totals stay apart by currency", async () => {
    const t = start(), { a, v, deal, company, door } = await billing(t);
    for (const [n, [amount, currency]] of ([[100, "USD"], [50.25, "USD"], [7000, "JPY"]] as const).entries()) { const d = await t.action(i.invoices.make, { ...a, deal: await deal(amount, currency), key: `key-number-${n}` }); await t.action(i.invoices.send, { ...a, id: d.id, total: d.total, currency }); }
    vi.setSystemTime(Date.now() + MINUTE);
    const paid = Object.assign(v.invoices.get("i1"), { status: "paid", paid_at: new Date(Date.now()).toISOString() });
    for (let n = 0; n < 2; n++) expect(await knock(t, "involets", door, { type: "invoice.paid", data: { invoice: paid } }, BILL)).toBe(200);
    await t.mutation(i.partners.refresh, { ...a, product: "involets" }); await settled(t);
    expect((await kinds(t)).filter((k) => k === "invoice.paid")).toHaveLength(1);
    expect(await t.query(i.invoices.totals, { ...a, company })).toEqual({ partial: false, totals: expect.arrayContaining([{ currency: "USD", digits: 2, count: 2, sent: 15025, paid: 10000, owed: 5025, overdue: 0 }, { currency: "JPY", digits: 0, count: 1, sent: 7000, paid: 0, owed: 7000, overdue: 0 }]) });
    vi.setSystemTime(NOW + 30 * DAY);
    expect((await t.query(i.invoices.list, { ...a, state: "sent" })).items.every((x) => x.overdue)).toBe(true);
    await t.action(i.partners.disconnect, { ...a, product: "involets" });
    expect([v.hook, (await rows(t, "invoices")).length]).toEqual([false, 3]);
  });
});

test("everything goes when a team is deleted", async () => {
  const t = start(), { a } = await following(t, { past: true, filled: [{ id: "r1", at: NOW - 1, email: "cy@example.test" }] });
  const { formsPlug } = await import("../convex/plugs/forms"), { partnersPlug } = await import("../convex/plugs/partners");
  await t.run(async (c) => { for (const erase of [...formsPlug.erase, ...partnersPlug.erase]) while (await erase(c as never, a.team)); });
  for (const table of ["answers", "forms", "meetings", "invoices", "posts", "partnerStates"] as const) expect(await rows(t, table)).toHaveLength(0);
});
