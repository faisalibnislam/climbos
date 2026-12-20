// Segments, campaigns and what goes out. The mail service is played by a small stand-in that keeps keys the way the real one does. Nothing outside is contacted.
import { memory, standins } from "@climbos/crm";
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { Id } from "../convex/_generated/dataModel";
import { internal as i } from "../convex/_generated/api";
import { blank, type Graph, type Step } from "../convex/automationGraph";
import { docOf, goodLink, linksOf, PLAIN, problemsOf, render, type EmailDoc } from "../convex/campaign/letter";
import { b64url, seal, signWebhook, totpAt } from "../convex/lib";
import { campaignsPlug } from "../convex/plugs/campaigns";
import schema from "../convex/schema";
import type { AnyFilter } from "../convex/segments";

const modules = import.meta.glob("../convex/**/*.ts"), NOW = Date.UTC(2027, 0, 11, 9), DAY = 86_400_000, MINUTE = 60_000, SECRET = "whsec_" + btoa("only for these tests, never real");
type Mail = { from: string; to: string[]; subject: string; html: string; text: string; reply_to?: string; headers?: Record<string, string>; tags?: { name: string; value: string }[] };
/** What the stand-in got: `kept` holds one email per key, as the real service does; `answer` decides what it says. */
let kept: Map<string, Mail>, posts: number, domain: { status: string } | null, answer: (m: Mail, n: number) => { status: number; body: object } | "lost" | "down" | null;
beforeEach(() => {
  vi.useFakeTimers(); vi.setSystemTime(NOW);
  Object.assign(process.env, { MAIL: "on", SEAL_KEY: b64url(new Uint8Array(32).fill(7)), STAFF_EMAILS: "boss@climbos.test", SITE_URL: "https://climbos.test", CONVEX_SITE_URL: "https://cloud.climbos.test", CAMPAIGN_MAIL_KEY: "key-for-tests", CAMPAIGN_WEBHOOK_SECRET: SECRET });
  kept = new Map(); posts = 0; domain = null; answer = () => null;
  vi.stubGlobal("fetch", async (url: string, o: RequestInit = {}) => {
    const u = new URL(url), body = o.body ? JSON.parse(String(o.body)) : null, say = (b: object, status = 200) => Response.json(b, { status });
    if (u.hostname !== "api.resend.com" || new Headers(o.headers).get("authorization") !== "Bearer key-for-tests") throw new TypeError("no network");
    if (u.pathname === "/emails") {
      const key = new Headers(o.headers).get("idempotency-key")!, r = answer(body, ++posts);
      if (r === "down") throw new TypeError("no network");
      if (r && r !== "lost") return say(r.body, r.status);
      if (!kept.has(key)) kept.set(key, body);
      if (r === "lost") throw new TypeError("no answer");
      return say({ id: `mail-${key}` });
    }
    if (o.method === "POST" && u.pathname === "/domains") { if (body.name === "taken.example.test") return say({ name: "validation_error" }, 403); domain = { status: "not_started" }; }
    if (o.method === "DELETE") domain = null;
    return domain ? say({ id: "dom-1", status: domain.status, records: [{ record: "DKIM", type: "TXT", name: "resend._domainkey", value: "p=abc", status: domain.status === "verified" ? "verified" : "not_started" }] }) : say({ name: "not_found" }, 404);
  });
});
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); standins.clear(); for (const k of ["CAMPAIGN_MAIL_KEY", "CAMPAIGN_WEBHOOK_SECRET", "CAMPAIGN_DAY_LIMIT"]) delete process.env[k]; process.env.MAIL = "off"; });
const start = () => convexTest(schema, modules);
type T = ReturnType<typeof start>;
const code = async (reply: Promise<unknown>) => reply.then(() => "ok", (e) => { const d = e.data; return (typeof d === "string" ? JSON.parse(d) : d)?.code ?? /"code":"(\w+)"/.exec(String(e))?.[1] ?? String(e); });
/** Runs what is due within the next minute. Later tries stay for later(). */
const settled = async (t: T, ms = MINUTE) => { for (let n = 0; n < 40; n++) { await vi.advanceTimersByTimeAsync(ms / 40); await t.finishInProgressScheduledFunctions(); } };
async function join(t: T, email = "ann@example.test") {
  process.env.MAIL = "off"; // sign-in codes are read from the outbox
  await t.run(async (c) => { await c.db.insert("users", { email, name: "", staff: false, recovery: [], createdAt: Date.now() }); });
  await t.mutation(i.auth.start, { email, ip: email });
  const mail = await t.run(async (c) => (await c.db.query("outbox").collect()).filter((m) => m.to === email).at(-1)!);
  const r = await t.action(i.auth.choose, { email, code: mail.subject.slice(0, 6), password: "three plain copper spoons", ip: email, client: "web", device: "Test" });
  if (!r.ok) throw new Error(r.message);
  const { secret } = await t.mutation(i.auth.beginTotp, { token: r.token });
  await t.mutation(i.auth.confirmTotp, { token: r.token, code: await totpAt(secret, Math.floor(Date.now() / 30_000)), name: "Ann Lee" });
  const { createTeam } = await import("../convex/teams");
  await t.run(async (c) => { const u = await c.db.query("users").withIndex("by_email", (q) => q.eq("email", email)).unique(); if (!u!.lastTeam) await c.db.patch(u!._id, { lastTeam: await createTeam(c, u!._id, "A team") }); });
  process.env.MAIL = "on";
  return { at: { token: r.token, team: (await t.query(i.auth.me, { token: r.token })).team as Id<"teams"> } };
}
type A = Awaited<ReturnType<typeof join>>;
/** Gives a team a CRM that lives in memory. `down` makes it stop answering. */
async function crmFor(t: T, a: A, url = "https://crm.climbos.test") {
  const real = memory(), state = { down: false };
  const crm = new Proxy(real, { get: (o, k) => { const x = Reflect.get(o, k); return typeof x !== "function" ? x : (...l: unknown[]) => { if (state.down) return import("@climbos/crm").then(({ CrmError }) => { throw new CrmError("offline", "The CRM didn’t answer."); }); return x.apply(o, l); }; } });
  standins.set(url, crm);
  const by = await t.run(async (c) => (await c.db.query("members").withIndex("by_team_user", (q) => q.eq("team", a.at.team)).first())!.user);
  await t.run(async (c) => { await c.db.insert("crms", { team: a.at.team, url, sealed: await seal("key-for-tests", `crm:${a.at.team}`), tail: "ests", secret: "unused", by, createdAt: Date.now() }); });
  return Object.assign(state, { crm: real });
}
type Table = "oneMails" | "stepMails" | "automationRuns" | "automationSteps" | "happenings" | "addresses" | "sends" | "segmentPeople" | "segmentSeen" | "campaigns" | "clicks" | "mailings" | "mailDays";
const rows = (t: T, table: Table) => t.run(async (c) => await c.db.query(table).collect()) as Promise<any[]>;
/** Someone else in the same team. */
async function mate(t: T, a: A, role: "admin" | "member", email = `${role}@example.test`) { const b = await join(t, email); await t.run(async (c) => { const u = await c.db.query("users").withIndex("by_email", (q) => q.eq("email", email)).unique(); await c.db.insert("members", { team: a.at.team, user: u!._id, role, joinedAt: Date.now() }); }); return { at: { token: b.at.token, team: a.at.team } }; }
type Who = { name: string; email?: string; job?: string; agreed?: boolean };
async function fill(t: T, a: A, crm: ReturnType<typeof memory>, list: Who[]) {
  const made = await crm.create("person", list.map((p) => ({ values: { firstName: p.name, lastName: "Example", emails: p.email ? [p.email] : [], jobTitle: p.job ?? "" } })));
  const yes = list.filter((p) => p.agreed !== false && p.email).map((p) => p.email!);
  for (let n = 0; n < yes.length; n += 500) await t.mutation(i.consent.set, { ...a.at, emails: yes.slice(n, n + 500), state: "agreed", source: "Signed our form" });
  return made.map((p) => p.id);
}
const ALL: AnyFilter = { match: "all", rules: [] };
const DOC = (over: Partial<EmailDoc> = {}): EmailDoc => ({ ...PLAIN, blocks: [{ id: "h", type: "heading", text: "Hello {{firstName|there}}", size: "large" }, { id: "t", type: "text", lines: [{ spans: [{ text: "Read " }, { text: "our news", link: "https://news.example.test/a" }] }] }, { id: "b", type: "button", text: "Book", link: "https://book.example.test/" }], ...over });
/** A team that can send, with its people, a live segment of everyone and a campaign ready for a yes. */
async function ready(t: T, people: Who[], o: { topic?: boolean } = {}) {
  const a = await join(t), s = await crmFor(t, a), ids = await fill(t, a, s.crm, people);
  await t.mutation(i.consent.save, { ...a.at, postal: "1 Example Street, Testville" });
  const topic = o.topic ? (await t.mutation(i.consent.addTopic, { ...a.at, name: "News", about: "Once a month" })).id : undefined;
  await t.action(i.sending.addDomain, { ...a.at, name: "mail.example.test" }); domain!.status = "verified"; await t.action(i.sending.check, a.at);
  await t.mutation(i.sending.save, { ...a.at, addresses: [{ name: "Ann at Example", address: "ann@mail.example.test" }], replyTo: "reply@example.test" });
  const seg = (await t.action(i.segments.create, { ...a.at, name: "Everyone", kind: "live", filter: ALL })).id; await settled(t, 1000);
  const id = (await t.mutation(i.campaigns.create, { ...a.at, name: "January", segment: seg })).id, me = { ...a.at, id };
  await t.mutation(i.campaigns.save, { ...me, subject: "News for {{firstName|you}}", when: { at: null, zone: "Europe/Berlin" } });
  await t.mutation(i.campaigns.saveEmail, { ...me, docRev: 1, doc: DOC() });
  const look = () => t.action(i.campaigns.review, me), yes = async (by = a) => { const r = await look(); return await t.mutation(i.campaigns.approve, { ...by.at, id, rev: r.rev, people: r.audience.people }); };
  const get = () => t.query(i.campaigns.results, me);
  return { a, s, ids, seg, id, me, topic, look, yes, get };
}
/** The mail service tells us something, signed. */
async function tell(t: T, type: string, token: string, data: object = {}, o: { id?: string; secret?: string; at?: number } = {}) {
  const body = JSON.stringify({ type, created_at: new Date(Date.now()).toISOString(), data: { email_id: `mail-send-${token}`, tags: { send: token }, ...data } }), id = o.id ?? `msg-${type}-${token}`, at = Math.floor((o.at ?? Date.now()) / 1000);
  return (await t.fetch("/in/resend", { method: "POST", body, headers: { "svix-id": id, "svix-timestamp": String(at), "svix-signature": `v1,bm90IHRoaXMgb25l ${await signWebhook(o.secret ?? SECRET, id, at, body)}` } })).status;
}
const PERSON = "Mozilla/5.0 (Macintosh) Safari/605", many = (n: number): Who[] => Array.from({ length: n }, (_, k) => ({ name: `P${k}`, email: `p${k}@people.test` }));
const linkIn = (m: Mail, n = 0) => [...m.text.matchAll(/https:\/\/cloud\.climbos\.test\/c\/([\w.-]+)/g)].map((x) => `/c/${x[1]}`)[n]!;
const sendOf = async (t: T, email: string) => (await rows(t, "sends")).find((s) => s.email === email);

describe("the email itself", () => {
  const around = { values: { firstName: "<b>Bo</b>" }, pictures: {}, logo: null, company: "A & B", postal: "1 <Street>", unsubscribe: "https://climbos.test/u/x", preferences: "https://climbos.test/u/x/preferences" };
  test("everything written into it is escaped, and it always carries the address and the way out", () => {
    const r = render(DOC({ foot: '<script>alert("x")</script>' }), "S", "P", around);
    expect(r.html).not.toMatch(/<script|<b>Bo/); expect(r.html).toContain("&lt;b&gt;Bo&lt;/b&gt;"); expect(r.html).toContain("A &amp; B"); expect(r.html).toContain("1 &lt;Street&gt;");
    for (const x of [r.html, r.text]) expect(x).toContain("https://climbos.test/u/x");
    expect(r.text).toContain("1 <Street>");
  });
  test("an empty field says the word after the bar", () => { const r = render(DOC(), "S", "P", { ...around, values: {} }); expect(r.text).toMatch(/hello there/i); expect(r.html).not.toContain("{{"); });
  test("links go only to web pages and email addresses", () => {
    for (const l of ["javascript:alert(1)", "data:text/html,x", "JaVaScript:x", "https://user:pw@a.test/", "//a.test", "file:///etc/passwd", "https://{{x}}.test", "mailto:a@b.test?bcc=c@d.test%0aX", ""]) expect([l, goodLink(l)?.startsWith("mailto:a@b.test") ? "mail" : goodLink(l)]).toEqual([l, l.startsWith("mailto") ? "mail" : null]);
    expect(goodLink("example.test/a")).toBe("https://example.test/a"); expect(goodLink("mailto:a@b.test")).toBe("mailto:a@b.test");
    const bad = DOC({ blocks: [{ id: "b", type: "button", text: "Go", link: "javascript:alert(1)" }] });
    expect(problemsOf(bad).some((p) => p.stops)).toBe(true); expect(linksOf(bad)).toEqual([]); expect(render(bad, "S", "P", around).html).not.toContain("javascript:");
  });
  test("only known blocks are kept", () => {
    expect(docOf({ blocks: [{ id: "x", type: "html", html: "<script>" }], look: PLAIN.look })).toBeNull(); expect(docOf({ blocks: "no" })).toBeNull(); expect(docOf({ ...PLAIN, look: { ...PLAIN.look, button: 'red;" onload="x' } })).toBeNull();
    expect(docOf({ ...DOC(), evil: 1 })).toEqual(DOC());
  });
});

describe("segments", () => {
  test("mixes fields with what people did, in groups, and counts who may be emailed", async () => {
    const t = start(), a = await join(t), { crm } = await crmFor(t, a), [bo, cy, di] = await fill(t, a, crm, [{ name: "Bo", email: "bo@people.test", job: "Buyer" }, { name: "Cy", email: "cy@people.test", job: "Buyer", agreed: false }, { name: "Di", job: "Seller" }]);
    for (const [person, about] of [[bo, "form-1"], [cy, "form-2"], [di, "form-1"]] as const) await t.mutation(i.happenings.write, { team: a.at.team, list: [{ kind: "form.filled", title: "Filled a form", key: `f:${person}`, person, about }] });
    const count = async (filter: AnyFilter) => (await t.action(i.segments.count, { ...a.at, filter })).people, filled = { did: true, what: "form.filled" as const };
    expect(await count({ match: "all", rules: [{ field: "jobTitle", op: "is", value: "Buyer" }, filled] })).toBe(2);
    expect(await count({ match: "all", rules: [{ ...filled, detail: "form-1" }] })).toBe(2);
    expect(await count({ match: "all", rules: [{ ...filled, did: false, detail: "form-1" }] })).toBe(1);
    expect(await count({ match: "all", rules: [{ ...filled, times: 2 }] })).toBe(0);
    expect(await count({ match: "all", rules: [{ match: "any", rules: [{ field: "jobTitle", op: "is", value: "Seller" }, { ...filled, detail: "form-2" }] }, { ...filled, within: { days: 7 } }] })).toBe(2);
    expect(await count({ match: "all", rules: [{ field: "consent", op: "any", value: ["agreed"] }] })).toBe(1);
    expect(await code(t.action(i.segments.count, { ...a.at, filter: { match: "all", rules: [{ match: "all", rules: [{ match: "all", rules: [] }] }] } }))).toBe("invalid");
    expect(await code(t.action(i.segments.count, { ...a.at, filter: { match: "all", rules: [{ field: "nope", op: "is", value: "x" }] } }))).toBe("invalid");
    const { id } = await t.action(i.segments.create, { ...a.at, name: "All", kind: "live", filter: ALL }); await settled(t, 1000);
    expect(await t.query(i.segments.get, { ...a.at, id })).toMatchObject({ people: 3, may: 1, not: { none: 1, unknown: 1, stopped: 0, dead: 0 }, counted: true });
    await t.mutation(i.consent.set, { ...a.at, emails: ["bo@people.test"], state: "stopped", source: "By phone" });
    expect(await t.query(i.segments.get, { ...a.at, id })).toMatchObject({ may: 0, not: { stopped: 1 } });
  });
  test("a large one is looked through in pieces, also when the CRM goes away halfway, and pages hold everyone once", async () => {
    const t = start(), a = await join(t), s = await crmFor(t, a); await fill(t, a, s.crm, many(450));
    const seg = (await t.action(i.segments.create, { ...a.at, name: "All", kind: "live", filter: ALL })).id;
    s.down = true; await settled(t, 1000);
    expect(await t.query(i.segments.get, { ...a.at, id: seg })).toMatchObject({ counted: false, problem: expect.any(String) });
    s.down = false; await settled(t, 2 * MINUTE);
    expect(await t.query(i.segments.get, { ...a.at, id: seg })).toMatchObject({ people: 450, may: 450, counted: true, problem: null });
    const seen = new Set<string>(); let cursor: string | undefined, n = 0;
    do { const p = await t.action(i.segments.people, { ...a.at, id: seg, cursor, limit: 100 }); for (const x of p.items) { seen.add(x.id); n++; } cursor = p.next ?? undefined; } while (cursor);
    expect([n, seen.size]).toEqual([450, 450]);
  });
  test("joining and leaving is written only while someone watches, and a person put in or taken out by hand stays so", async () => {
    const t = start(), a = await join(t), { crm } = await crmFor(t, a), [bo, cy] = await fill(t, a, crm, [{ name: "Bo", email: "bo@people.test", job: "Buyer" }, { name: "Cy", email: "cy@people.test", job: "Seller" }]);
    const { id } = await t.action(i.segments.create, { ...a.at, name: "Buyers", kind: "live", filter: { match: "all", rules: [{ field: "jobTitle", op: "is", value: "Buyer" }] } }), moves = async () => (await rows(t, "happenings")).filter((h) => h.kind.startsWith("segment.")).map((h) => [h.kind, h.person]);
    const again = async () => { vi.setSystemTime(Date.now() + 6 * MINUTE); await t.mutation(i.segments.refresh, { ...a.at, id }); await settled(t, 1000); }, inside = async () => (await t.action(i.segments.people, { ...a.at, id })).items.map((p) => p.id).sort();
    await settled(t, 1000);
    await crm.change("person", [{ id: cy!, values: { jobTitle: "Buyer" } }]); await again();
    expect(await inside()).toEqual([bo, cy].sort()); expect(await moves()).toEqual([]);
    const { watch } = await import("../convex/segments");
    await t.run(async (c) => { await watch(c as never, a.at.team, id, "auto-1", true); }); await settled(t, 1000);
    await crm.change("person", [{ id: cy!, values: { jobTitle: "Seller" } }]); await again();
    expect(await moves()).toEqual([["segment.left", cy]]);
    await t.mutation(i.segments.removePeople, { ...a.at, id, people: [bo!] }); await t.action(i.segments.addPeople, { ...a.at, id, people: [cy!] }); await again();
    expect(await inside()).toEqual([cy]);
    expect(await code(t.mutation(i.segments.remove, { ...a.at, id }))).toBe("in_use");
  });
  test("another team hears that it isn't there", async () => {
    const t = start(), a = await join(t), b = await join(t, "bea@example.test"); await crmFor(t, a); await crmFor(t, b, "https://other.climbos.test");
    const { id } = await t.action(i.segments.create, { ...a.at, name: "Mine", kind: "fixed" });
    expect(await code(t.query(i.segments.get, { ...b.at, id }))).toBe("not_found"); expect(await code(t.action(i.segments.addPeople, { ...b.at, id, people: ["x"] }))).toBe("not_found"); expect(await code(t.mutation(i.segments.remove, { ...b.at, id }))).toBe("not_found");
    expect(await code(t.query(i.segments.get, { token: b.at.token, team: a.at.team, id }))).not.toBe("ok");
  });
});

describe("writing and the yes", () => {
  test("without the switch nothing is sent and it says so plainly", async () => {
    const t = start(), w = await ready(t, many(2)); delete process.env.CAMPAIGN_WEBHOOK_SECRET;
    expect((await t.query(i.sending.state, w.a.at)).problem).toMatch(/isn’t set up/);
    expect(await code(w.yes())).toBe("not_set_up"); expect(await code(t.action(i.campaigns.test, w.me))).toBe("not_set_up"); expect((await w.look()).can).toBe(false);
    expect(posts).toBe(0);
  });
  test("a test goes only to people in the team", async () => {
    const t = start(), w = await ready(t, many(1)), out = await join(t, "bea@example.test"), bea = await t.run(async (c) => (await c.db.query("users").withIndex("by_email", (q) => q.eq("email", "bea@example.test")).unique())!._id);
    expect(await t.action(i.campaigns.test, w.me)).toEqual({ sent: 1 });
    const [m] = [...kept.values()]; expect(m!.to).toEqual(["ann@example.test"]); expect(m!.subject).toBe("[Test] News for Ann");
    expect(await code(t.action(i.campaigns.test, { ...w.me, to: [bea] }))).toBe("invalid"); expect(out.at.team).not.toBe(w.a.at.team);
  });
  test("a member asks and an admin decides; a change after the yes needs a new one", async () => {
    const t = start(), w = await ready(t, many(3)), m = await mate(t, w.a, "member"), r = await w.look();
    expect(r).toMatchObject({ can: true, audience: { people: 3 } });
    expect(await code(w.yes(m))).toBe("forbidden");
    await t.mutation(i.campaigns.ask, { ...m.at, id: w.id, rev: r.rev, note: "Please" });
    expect(await t.query(i.campaigns.asks, w.a.at)).toMatchObject([{ name: "January", note: "Please" }]);
    expect(await code(t.mutation(i.campaigns.save, { ...w.me, subject: "Other" }))).toBe("locked");
    await t.mutation(i.campaigns.withdraw, { ...m.at, id: w.id }); await t.mutation(i.campaigns.save, { ...w.me, subject: "Other" });
    expect(await code(t.mutation(i.campaigns.approve, { ...w.me, rev: r.rev, people: 3 }))).toBe("changed");
    await w.yes(); expect(await code(t.mutation(i.campaigns.saveEmail, { ...w.me, docRev: 2, doc: DOC() }))).toBe("locked");
    const other = { match: "all", rules: [{ field: "jobTitle", op: "filled" }] };
    expect(await code(t.action(i.segments.save, { ...m.at, id: w.seg, filter: other }))).toBe("in_use");
    expect(await code(t.action(i.segments.addPeople, { ...m.at, id: w.seg, people: [w.ids[0]!] }))).toBe("in_use");
    expect(await code(t.mutation(i.segments.removePeople, { ...w.a.at, id: w.seg, people: [w.ids[0]!] }))).toBe("in_use");
    await t.mutation(i.campaigns.unschedule, w.me); await settled(t);
    expect(await code(t.mutation(i.segments.removePeople, { ...w.a.at, id: w.seg, people: [w.ids[0]!] }))).toBe("ok");
    expect(posts).toBe(0); expect(await t.query(i.campaigns.get, w.me)).toMatchObject({ state: "draft", yes: null });
  });
  test("nothing goes out from a domain the team doesn't have any more", async () => {
    const t = start(), w = await ready(t, many(2)); await w.yes();
    await t.run(async (c) => { const m = (await c.db.query("mailings").collect())[0]!; await c.db.patch(m._id, { domain: { ...m.domain!, name: "mail.other.test" } }); });
    await settled(t);
    expect(posts).toBe(0); expect(await t.query(i.campaigns.get, w.me)).toMatchObject({ state: "paused", problem: expect.stringContaining("isn’t on your sending domain") });
    expect(await code(t.action(i.campaigns.test, w.me))).toBe("invalid");
  });
  test("two people writing at once don't overwrite each other", async () => {
    const t = start(), w = await ready(t, many(1)); await t.mutation(i.campaigns.saveEmail, { ...w.me, docRev: 2, doc: DOC() });
    expect(await code(t.mutation(i.campaigns.saveEmail, { ...w.me, docRev: 2, doc: DOC() }))).toBe("changed");
  });
  test("what is missing stops it: the postal address, the domain, nobody to send to", async () => {
    const t = start(), w = await ready(t, many(1)); await t.mutation(i.consent.save, { ...w.a.at, postal: "" });
    expect((await w.look()).checks.filter((c) => c.state === "stop").map((c) => c.fix)).toEqual(["consent"]); expect(await code(w.yes())).toBe("not_ready");
    await t.mutation(i.consent.save, { ...w.a.at, postal: "1 Street" }); await t.mutation(i.consent.addStops, { ...w.a.at, emails: ["p0@people.test"] });
    expect(await code(w.yes())).toBe("not_ready");
    expect(await code(t.mutation(i.campaigns.save, { ...w.me, from: { name: "X", address: "x@elsewhere.test" } }))).toBe("invalid");
  });
  test("a domain belongs to one team, and only an admin sets it up", async () => {
    const t = start(), w = await ready(t, many(1)), b = await join(t, "bea@example.test"), m = await mate(t, w.a, "member");
    expect(await code(t.action(i.sending.addDomain, { ...b.at, name: "mail.example.test" }))).toBe("taken"); expect(await code(t.action(i.sending.addDomain, { ...b.at, name: "taken.example.test" }))).toBe("taken");
    expect(await code(t.action(i.sending.removeDomain, m.at))).toBe("forbidden");
    expect(await t.query(i.sending.get, w.a.at)).toMatchObject({ domain: { name: "mail.example.test", state: "verified", records: [{ type: "TXT", state: "found" }] } });
  });
  test("another team can't read, change, approve or stop it", async () => {
    const t = start(), w = await ready(t, many(1)), b = await join(t, "bea@example.test"); await crmFor(t, b, "https://other.climbos.test"); const me = { ...b.at, id: w.id };
    const own = (await t.mutation(i.campaigns.create, b.at)).id;
    for (const x of [() => t.query(i.campaigns.get, me), () => t.query(i.campaigns.results, me), () => t.query(i.campaigns.links, me), () => t.query(i.campaigns.people, { ...me, what: "all" }), () => t.action(i.campaigns.review, me), () => t.action(i.campaigns.preview, me), () => t.mutation(i.campaigns.save, { ...me, name: "x" }), () => t.mutation(i.campaigns.copy, me), () => t.mutation(i.campaigns.approve, { ...me, rev: 1, people: 1 }), () => t.mutation(i.campaigns.stop, me), () => t.mutation(i.campaigns.save, { ...b.at, id: own, segment: w.seg })]) expect(await code(x() as Promise<unknown>)).toBe("not_found");
  });
});

describe("sending", () => {
  test("each person gets their own, once, with a one-click way out", async () => {
    const t = start(), w = await ready(t, [...many(25), { name: "No", email: "no@people.test", agreed: false }, { name: "Nil" }, { name: "", email: "blank@people.test" }]);
    await w.yes(); await settled(t, 3 * MINUTE);
    expect(await w.get()).toMatchObject({ state: "sent", counts: { to: 26, left: 2, sent: 26, failed: 0 } }); expect(kept.size).toBe(26); expect(posts).toBe(26);
    const m = [...kept.values()].find((x) => x.to[0] === "p3@people.test")!, s = await sendOf(t, "p3@people.test");
    expect(m).toMatchObject({ from: '"Ann at Example" <ann@mail.example.test>', reply_to: "reply@example.test", subject: "News for P3", headers: { "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" }, tags: [{ name: "send", value: s.token }] });
    expect(m.headers!["List-Unsubscribe"]).toMatch(/^<https:\/\/cloud\.climbos\.test\/u\/[\w-]+\.[\w-]+>$/); expect(m.text).toContain("1 Example Street"); expect(m.html).not.toContain("news.example.test/a");
    expect([...kept.values()].find((x) => x.to[0] === "blank@people.test")!.subject).toBe("News for you");
    expect((await rows(t, "happenings")).filter((h) => h.kind === "email.sent")).toHaveLength(26);
    expect((await t.query(i.campaigns.people, { ...w.me, what: "left" })).items.map((p) => p.why).sort()).toEqual(["none", "unknown"]);
  });
  test("lost answers and pieces that run twice never send twice", async () => {
    const t = start(), w = await ready(t, many(12)); answer = (_, n) => (n === 3 || n === 8 ? "lost" : n === 5 ? "down" : null);
    await w.yes(); await settled(t, MINUTE);
    const c = (await rows(t, "campaigns"))[0]; await t.action(i.sending.run, { id: w.id, turn: c.turn }); await t.action(i.sending.run, { id: w.id, turn: c.turn - 1 });
    await settled(t, 20 * MINUTE);
    expect(await w.get()).toMatchObject({ state: "sent", counts: { to: 12, sent: 12, failed: 0 } }); expect(kept.size).toBe(12); expect(new Set([...kept.values()].map((m) => m.to[0])).size).toBe(12); expect((await rows(t, "mailDays"))[0].sent).toBe(12);
  });
  test("a runner that was lost is picked up again", async () => {
    const t = start(), w = await ready(t, many(3)); await w.yes();
    const c = await t.run(async (x) => (await x.db.get(w.id))!); vi.setSystemTime(c.sendAt!);
    await t.run(async (x) => { await x.db.patch(w.id, { state: "sending", startedAt: Date.now(), phase: "gather", turn: 9, due: Date.now() + 5 * MINUTE }); });
    expect(await t.mutation(i.sending.prepare, { id: w.id, turn: 9 })).toBe("again");
    const r = await t.mutation(i.sending.take, { id: w.id, turn: 9, rows: (await rows(t, "sends")).map((s) => s._id), gone: [] }); expect(r.rows).toHaveLength(3);
    vi.setSystemTime(Date.now() + 11 * MINUTE); await t.mutation(i.sending.tick, {}); await settled(t);
    expect(await w.get()).toMatchObject({ state: "sent", counts: { to: 3, sent: 3 } }); expect(kept.size).toBe(3);
  });
  test("someone who stops after the yes doesn't get it, nor someone whose address changed", async () => {
    const t = start(), w = await ready(t, many(4), { topic: true }); await w.yes();
    await t.mutation(i.consent.addStops, { ...w.a.at, emails: ["p0@people.test"] }); await t.mutation(i.consent.turnOff, { ...w.a.at, emails: ["p1@people.test"], topic: w.topic! });
    const take = w.s.crm.get.bind(w.s.crm); w.s.crm.get = async (k, ids) => (await take(k, ids)).filter((p) => p.id !== w.ids[2]); // deleted in the CRM in the meantime
    await settled(t, 3 * MINUTE);
    expect([...kept.values()].map((m) => m.to[0])).toEqual(["p3@people.test"]); expect((await w.get()).counts).toMatchObject({ to: 1, left: 3, sent: 1 });
    expect(Object.fromEntries((await rows(t, "sends")).map((s) => [s.email, s.why]))).toMatchObject({ "p0@people.test": "stopped", "p1@people.test": "topic", "p2@people.test": "gone" });
  });
  test("keeps to the day's limit and goes on the next day with twice as many", async () => {
    const t = start(); process.env.CAMPAIGN_DAY_LIMIT = "15"; const w = await ready(t, many(30));
    expect((await w.look()).checks.some((c) => c.state === "warn" && c.text.includes("limit"))).toBe(true);
    await w.yes(); await settled(t, 5 * MINUTE);
    expect(await w.get()).toMatchObject({ state: "sending", counts: { sent: 15 }, waitUntil: expect.any(Number) }); expect(kept.size).toBe(15);
    vi.setSystemTime(NOW + DAY); await t.mutation(i.sending.tick, {}); await settled(t, 3 * MINUTE);
    expect(await w.get()).toMatchObject({ state: "sent", counts: { sent: 30 } });
    delete process.env.CAMPAIGN_DAY_LIMIT; vi.setSystemTime(NOW + 2 * DAY); expect((await t.query(i.sending.get, w.a.at)).today).toEqual({ used: 0, most: 800 });
  });
  test("pause holds, continue needs an admin, stop ends it", async () => {
    const t = start(), w = await ready(t, many(30)), m = await mate(t, w.a, "member"); let held = false;
    answer = (_, n) => { if (n === 5 && !held) { held = true; return "down"; } return null; };
    await w.yes(); await settled(t, 40_000); await t.mutation(i.campaigns.pause, { ...m.at, id: w.id }); const n = kept.size; expect(n).toBe(4);
    await settled(t, 10 * MINUTE); expect(kept.size).toBe(n);
    expect(await code(t.mutation(i.campaigns.resume, { ...m.at, id: w.id, people: 26 }))).toBe("forbidden"); await t.mutation(i.campaigns.resume, { ...w.me, people: 26 }); await settled(t, 3 * MINUTE);
    expect(await w.get()).toMatchObject({ state: "sent", counts: { sent: 30 } }); expect(await code(t.mutation(i.campaigns.stop, w.me))).toBe("locked"); expect(await code(t.mutation(i.campaigns.remove, w.me))).toBe("locked");
  });
  test("a refused address fails alone; a refused key pauses with the reason", async () => {
    const t = start(), w = await ready(t, many(3)); answer = (m) => (m.to[0] === "p1@people.test" ? { status: 422, body: { name: "validation_error" } } : null);
    await w.yes(); await settled(t, 3 * MINUTE); expect((await w.get()).counts).toMatchObject({ to: 3, sent: 2, failed: 1 });
    const two = { ...w.a.at, id: (await t.mutation(i.campaigns.copy, w.me)).id }; await t.mutation(i.campaigns.save, { ...two, when: { at: null, zone: "UTC" } });
    answer = () => ({ status: 403, body: { name: "invalid_api_key" } }); const r = await t.action(i.campaigns.review, two); await t.mutation(i.campaigns.approve, { ...two, rev: r.rev, people: r.audience.people }); await settled(t, 3 * MINUTE);
    expect(await t.query(i.campaigns.results, two)).toMatchObject({ state: "paused", counts: { sent: 0, failed: 0 }, problem: expect.stringContaining("refused") });
  });
  test("many more people than the yes was for need a new yes", async () => {
    const t = start(), w = await ready(t, many(2)); await w.yes(); await fill(t, w.a, w.s.crm, many(80).map((p) => ({ ...p, email: `new-${p.email}` }))); await t.run(async (c) => { await c.db.patch(w.seg, { asOf: 1 }); });
    await settled(t, 3 * MINUTE); expect(kept.size).toBe(0); expect(await w.get()).toMatchObject({ state: "paused", counts: { to: 82 }, problem: expect.stringContaining("82") });
  });
});

describe("what comes back", () => {
  const sent = async (people = many(3)) => { const t = start(), w = await ready(t, people); await w.yes(); await settled(t, 3 * MINUTE); return { t, w }; };
  test("only signed, fresh messages count, and each counts once in any order", async () => {
    const { t, w } = await sent(), { token } = await sendOf(t, "p0@people.test");
    expect(await tell(t, "email.delivered", token, {}, { secret: "whsec_" + btoa("someone else's secret here") })).toBe(401); expect(await tell(t, "email.delivered", token, {}, { at: Date.now() - 10 * MINUTE })).toBe(401);
    expect((await w.get()).counts.delivered).toBe(0);
    for (let n = 0; n < 2; n++) expect(await tell(t, "email.delivered", token)).toBe(200); await tell(t, "email.sent", token);
    expect((await w.get()).counts).toMatchObject({ sent: 3, delivered: 1 }); expect((await sendOf(t, "p0@people.test")).state).toBe("delivered");
  });
  test("a hard bounce and a complaint end an address; a full mailbox doesn't", async () => {
    const { t, w } = await sent(), tok = async (n: number) => (await sendOf(t, `p${n}@people.test`)).token;
    for (let n = 0; n < 2; n++) { await tell(t, "email.bounced", await tok(0), { bounce: { type: "Permanent" } }); await tell(t, "email.bounced", await tok(1), { bounce: { type: "Transient" } }); await tell(t, "email.complained", await tok(2)); }
    expect((await w.get()).counts).toMatchObject({ bounced: 2, complained: 1 });
    expect(Object.fromEntries((await rows(t, "addresses")).map((x) => [x.email, x.dead ?? null]))).toEqual({ "p0@people.test": "bounced", "p1@people.test": null, "p2@people.test": "complained" });
    expect(await t.query(i.segments.get, { ...w.a.at, id: w.seg })).toMatchObject({ may: 1, not: { dead: 2 } });
  });
  test("too many bounces pause everything until an admin looks", async () => {
    const { t, w } = await sent(many(60)); for (let n = 0; n < 4; n++) await tell(t, "email.bounced", (await sendOf(t, `p${n}@people.test`)).token, { bounce: { type: "Permanent" } });
    expect((await t.query(i.sending.state, w.a.at)).paused).toMatchObject({ why: "bounced" }); const m = await mate(t, w.a, "member");
    const two = { ...w.a.at, id: (await t.mutation(i.campaigns.copy, w.me)).id }; await t.mutation(i.campaigns.save, { ...two, when: { at: null, zone: "UTC" } }); expect((await t.action(i.campaigns.review, two)).can).toBe(false);
    expect(await code(t.mutation(i.sending.resume, m.at))).toBe("forbidden"); await t.mutation(i.sending.resume, w.a.at); expect((await t.query(i.sending.state, w.a.at)).problem).toBeNull();
  });
  test("a link leads only to a link of that email, and scanners aren't people", async () => {
    const { t, w } = await sent(), mail = (n: number) => [...kept.values()].find((m) => m.to[0] === `p${n}@people.test`)!, open = async (path: string, agent = PERSON) => (await t.fetch(path, { headers: { "user-agent": agent } })).headers.get("location");
    vi.setSystemTime(Date.now() + MINUTE);
    expect(await open(linkIn(mail(0)))).toBe("https://news.example.test/a"); expect(await open(linkIn(mail(0), 1))).toBe("https://book.example.test/"); await open(linkIn(mail(0)));
    const [tok, , sig] = linkIn(mail(0)).slice(3).split("."); for (const bad of [`/c/${tok}.1.${sig}`, `/c/${tok}.0.${sig}x`, `/c/${tok}.0`, "/c/https://evil.test", `/c/${tok}.0.${sig}?to=https://evil.test/`]) expect(["https://climbos.test", "https://news.example.test/a"]).toContain(await open(bad, "bot"));
    expect(await open(linkIn(mail(1)), "Barracuda Sentinel (EE)")).toBe("https://news.example.test/a");
    await settled(t);
    expect((await w.get()).counts.clicked).toBe(1); expect(await t.query(i.campaigns.links, w.me)).toEqual([{ url: "https://news.example.test/a", people: 1, clicks: 2 }, { url: "https://book.example.test/", people: 1, clicks: 1 }]);
    expect((await rows(t, "happenings")).filter((h) => h.kind === "email.clicked")).toHaveLength(2); expect((await w.get()).hours[0]).toBe(3);
  });
  test("a person's click on a counted website carries a ticket for that visit, a scanner's doesn't", async () => {
    const { t, w } = await sent(), mail = (n: number) => [...kept.values()].find((m) => m.to[0] === `p${n}@people.test`)!, open = async (path: string, agent = PERSON) => (await t.fetch(path, { headers: { "user-agent": agent } })).headers.get("location");
    await t.run(async (ctx) => { const by = (await ctx.db.query("members").first())!.user; await ctx.db.insert("trafficSites", { team: w.a.at.team, host: "news.example.test", key: "k".repeat(16), by, at: Date.now(), ask: true, own: false, words: { question: "OK?", yes: "Yes", no: "No" } } as never); });
    vi.setSystemTime(Date.now() + MINUTE);
    expect(await open(linkIn(mail(0)))).toMatch(/^https:\/\/news\.example\.test\/a\?cv=[\w-]{20,}$/); expect(await open(linkIn(mail(0), 1))).toBe("https://book.example.test/");
    expect(await open(linkIn(mail(1)), "Barracuda Sentinel (EE)")).toBe("https://news.example.test/a");
    const tickets = await rows(t, "trafficTickets"); expect(tickets).toHaveLength(1); expect(tickets[0]).toMatchObject({ email: "p0@people.test" });
  });
  test("a scanner that says it's a browser is told by its haste", async () => {
    const t = start(), w = await ready(t, many(1)); await t.mutation(i.campaigns.saveEmail, { ...w.me, docRev: 2, doc: DOC({ blocks: [1, 2, 3].map((n) => ({ id: `b${n}`, type: "button" as const, text: `B${n}`, link: `https://l${n}.example.test/` })) }) }); await w.yes(); await settled(t, 3 * MINUTE);
    vi.setSystemTime(Date.now() + MINUTE); const [m] = [...kept.values()]; for (const n of [0, 1, 2]) await t.fetch(linkIn(m!, n), { headers: { "user-agent": PERSON } });
    await settled(t); expect((await w.get()).counts.clicked).toBe(0);
  });
  test("what the clickers did in the two weeks after", async () => {
    const { t, w } = await sent(), [m] = [...kept.values()]; vi.setSystemTime(Date.now() + MINUTE); await t.fetch(linkIn(m!), { headers: { "user-agent": PERSON } }); await settled(t); const s = await sendOf(t, m!.to[0]!);
    const [d] = await w.s.crm.create("deal", [{ values: { name: "Big", person: s.person, amount: { amount: 500, currency: "EUR" } } }]);
    await t.mutation(i.happenings.write, { team: w.a.at.team, list: [{ kind: "form.filled", title: "x", key: "a", person: s.person }, { kind: "deal.added", title: "x", key: "b", person: s.person, deal: d!.id }, { kind: "meeting.booked", title: "x", key: "c", person: w.ids.find((x) => x !== s.person)! }] });
    expect(await t.action(i.campaigns.after, w.me)).toEqual({ clicked: 1, forms: 1, meetings: 0, deals: 1, worth: [{ currency: "EUR", amount: 500 }], exact: true });
  });
});

describe("the way out", () => {
  const sent = async (o: { topic?: boolean } = {}) => { const t = start(), w = await ready(t, many(2), o); await w.yes(); await settled(t, 3 * MINUTE); const m = [...kept.values()].find((x) => x.to[0] === "p0@people.test")!, url = /<(.+)>/.exec(m.headers!["List-Unsubscribe"]!)![1]!; return { t, w, path: new URL(url).pathname, token: new URL(url).pathname.slice(3) }; };
  const state = async (t: T) => (await rows(t, "addresses")).find((x) => x.email === "p0@people.test").state;
  test("the mail app's button stops everything at once; opening the link doesn't", async () => {
    const { t, w, path } = await sent(), post = (p: string, body: string) => t.fetch(p, { method: "POST", body, headers: { "content-type": "application/x-www-form-urlencoded" } });
    const g = await t.fetch(path); expect([g.status, g.headers.get("location")]).toEqual([302, `https://climbos.test${path}`]); expect(await state(t)).toBe("agreed");
    expect((await post(path, "x=1")).status).toBe(400); expect((await post("/u/not-a-token-anyone-was-given", "List-Unsubscribe=One-Click")).status).toBe(404); expect(await state(t)).toBe("agreed");
    for (let n = 0; n < 2; n++) expect((await post(path, "List-Unsubscribe=One-Click")).status).toBe(200);
    expect(await state(t)).toBe("stopped"); expect((await w.get()).counts.stopped).toBe(1); expect((await rows(t, "happenings")).filter((h) => h.kind === "email.stopped")).toHaveLength(1);
    expect(await t.mutation(i.consent.set, { ...w.a.at, emails: ["p0@people.test"], state: "agreed", source: "We say so" })).toEqual({ changed: 0, stopped: 1 });
  });
  test("the preferences page: topics, stop, why, and start again", async () => {
    const { t, w, token } = await sent({ topic: true }), other = (await t.mutation(i.consent.addTopic, { ...w.a.at, name: "Offers", about: "" })).id, me = { token, ip: "203.0.113.7" }, get = () => t.query(i.preferences.get, { token });
    expect(await get()).toMatchObject({ email: "p0@people.test", stopped: false, topics: [{ name: "News", on: true }, { name: "Offers", on: true }] }); expect(Object.keys((await get())!)).not.toContain("person");
    expect(await t.mutation(i.preferences.save, { ...me, on: [other] })).toEqual({ stopped: false, on: ["Offers"] }); expect((await get())!.topics.map((x) => x.on)).toEqual([false, true]); expect(await state(t)).toBe("agreed");
    expect((await t.query(i.campaigns.get, w.me)).audience).toMatchObject({ people: 1, left: { topic: 1 } });
    expect(await t.mutation(i.preferences.save, { ...me, on: [] })).toMatchObject({ stopped: true }); await t.mutation(i.preferences.reason, { ...me, why: "often" }); expect((await rows(t, "addresses")).find((x) => x.email === "p0@people.test").source).toMatch(/January.*Too many emails/);
    await t.mutation(i.preferences.again, me); expect(await state(t)).toBe("agreed");
    expect(await t.query(i.preferences.get, { token: "nothing-that-was-ever-made" })).toBeNull(); expect(await code(t.mutation(i.preferences.stop, { token: "x", ip: "203.0.113.8" }))).toBe("not_found");
  });
  test("ticking boxes doesn't turn someone who never agreed into someone who did", async () => {
    const t = start(), a = await join(t); await t.mutation(i.consent.addTopic, { ...a.at, name: "News", about: "" }); await t.mutation(i.consent.set, { ...a.at, emails: ["q@people.test"], state: "unknown", source: "List" }); const [x] = await rows(t, "addresses"), [topic] = await t.query(i.consent.topics, a.at);
    await t.mutation(i.preferences.save, { token: x.token, ip: "203.0.113.9", on: [topic!.id] }); expect((await rows(t, "addresses"))[0].state).toBe("unknown");
  });
  test("only an admin may record that people agreed", async () => { const t = start(), a = await join(t), m = await mate(t, a, "member"); expect(await code(t.mutation(i.consent.set, { ...m.at, emails: ["q@people.test"], state: "agreed", source: "x" }))).toBe("forbidden"); expect(await code(t.mutation(i.consent.set, { ...m.at, emails: ["q@people.test"], state: "stopped", source: "x" }))).toBe("ok"); });
});

describe("one email from an automation", () => {
  const letter = (id: string, next: string | null, more: object = {}): Step => ({ id, kind: "email", subject: "Hi {{firstName|you}}", doc: DOC(), next, ...more }) as Step;
  /** An automation that writes to whoever fills in a form. */
  async function flow(people: Who[], steps: Step[] = [letter("e", null)], o: { topic?: boolean } = {}) {
    const t = start(), w = await ready(t, people, o), graph: Graph = { ...blank("UTC"), trigger: { kind: "happening", what: "form.filled", details: [] } as never, first: "e", steps: w.topic ? steps.map((s) => (s.kind === "email" ? { ...s, topic: w.topic } : s)) : steps, again: 0 };
    const id = (await t.mutation(i.automations.create, { ...w.a.at, name: "Welcome", graph })).id, rev = (await t.query(i.automations.get, { ...w.a.at, id })).rev; await t.mutation(i.automations.approve, { ...w.a.at, id, rev }); await settled(t, 1000);
    let k = 0; const fills = async (...n: number[]) => { for (const x of n) await t.mutation(i.happenings.write, { team: w.a.at.team, list: [{ kind: "form.filled", title: "Filled in Hello", key: `fill-${++k}`, person: w.ids[x] }] }); };
    return { t, w, id, fills, mail: async () => (await t.query(i.automations.get, { ...w.a.at, id })).counts.e!.mail, later: async (ms: number) => { vi.setSystemTime(Date.now() + ms); await t.mutation(i.automationSend.tick, {}); await settled(t, 1000); } };
  }
  const one = async (f: Awaited<ReturnType<typeof flow>>, key: string, n = 0) => { const run = (await rows(f.t, "automationRuns"))[0], { sendOne } = await import("../convex/automationSend"); return await f.t.run(async (c) => await sendOne(c as never, { team: f.w.a.at.team, key, person: f.w.ids[n]!, email: `p${n}@people.test`, subject: "Hi", text: "Dear {{person.firstName|you}}", texts: { firstName: "Pat" }, by: run.by, automation: f.id as never, name: "Welcome", run: run._id, chain: 1 })); };

  test("goes out with everything a campaign has, and says where it came from", async () => {
    const f = await flow(many(2)); await f.fills(0, 1); await settled(f.t);
    const m = [...kept.values()].find((x) => x.to[0] === "p0@people.test")!; expect(kept.size).toBe(2);
    expect(m).toMatchObject({ from: '"Ann at Example" <ann@mail.example.test>', subject: "Hi P0", reply_to: "reply@example.test", headers: { "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" } }); expect(m.text).toContain("1 Example Street"); expect(m.html).not.toContain("news.example.test/a");
    const run = (await rows(f.t, "automationRuns")).find((r) => r.person === f.w.ids[0]), data = { automation: f.id, run: run._id, chain: 1 }, said = async (kind: string) => (await rows(f.t, "happenings")).filter((h) => h.kind === kind && h.person === f.w.ids[0]).map((h) => JSON.parse(h.data));
    expect(await said("email.sent")).toMatchObject([data]); expect(await rows(f.t, "oneMails")).toHaveLength(1); expect((await rows(f.t, "sends")).every((s) => !s.texts && !s.due)).toBe(true);
    const { token } = await sendOf(f.t, "p0@people.test"); await tell(f.t, "email.delivered", token); vi.setSystemTime(Date.now() + MINUTE);
    expect((await f.t.fetch(linkIn(m), { headers: { "user-agent": PERSON } })).headers.get("location")).toBe("https://news.example.test/a"); await settled(f.t);
    expect(await said("email.clicked")).toMatchObject([{ ...data, link: "https://news.example.test/a" }]);
    expect((await f.t.fetch(new URL(/<(.+)>/.exec(m.headers!["List-Unsubscribe"]!)![1]!).pathname, { method: "POST", body: "List-Unsubscribe=One-Click" })).status).toBe(200);
    expect(await said("email.stopped")).toMatchObject([{ ...data, source: expect.stringContaining("Welcome") }]);
    await tell(f.t, "email.bounced", (await sendOf(f.t, "p1@people.test")).token, { bounce: { type: "Permanent" } });
    expect(await f.mail()).toEqual({ sent: 2, delivered: 1, clicked: 1, stopped: 1, bounced: 1, complained: 0, failed: 0, left: 0 });
    expect((await rows(f.t, "mailDays"))[0].sent).toBe(2);
  });
  test("once per key, and a lost answer or a lost runner sends nothing twice", async () => {
    const f = await flow(many(2)); answer = (_, n) => (n === 1 ? "lost" : null); await f.fills(0); await settled(f.t);
    expect([kept.size, posts]).toEqual([1, 1]); expect((await sendOf(f.t, "p0@people.test")).state).toBe("waiting"); expect((await rows(f.t, "mailDays"))[0].sent).toBe(0);
    await f.later(2 * MINUTE); expect([kept.size, posts]).toEqual([1, 2]); expect((await f.mail())!.sent).toBe(1);
    expect(await one(f, "same")).toEqual({ sent: true }); expect(await one(f, "same")).toEqual({ sent: true }); const s = (await rows(f.t, "sends")).find((x) => x.key === "same");
    expect(await f.t.mutation(i.automationSend.take, { id: s._id })).toMatchObject({ email: "p0@people.test" }); expect(await f.t.mutation(i.automationSend.take, { id: s._id })).toBeNull(); // taken, and then the runner is lost
    await settled(f.t, 1000); expect(kept.size).toBe(1); await f.later(12 * MINUTE); await f.later(12 * MINUTE);
    expect(kept.size).toBe(2); expect([...kept.values()][1]!.text).toContain("Dear Pat"); expect((await rows(f.t, "mailDays"))[0].sent).toBe(2);
  });
  test("an answer that never comes is not tried again after the key is forgotten", async () => {
    const f = await flow(many(1)); answer = () => "lost"; await f.fills(0); await settled(f.t); const n = posts; await f.later(21 * 60 * MINUTE);
    expect(posts).toBe(n); expect(await sendOf(f.t, "p0@people.test")).toMatchObject({ state: "failed", why: "unsure" }); expect((await rows(f.t, "automationSteps"))[0].why).toMatch(/never said/);
  });
  test("a yes taken back between queueing and sending holds it back", async () => {
    const f = await flow(many(2), undefined, { topic: true }); await f.fills(0); await settled(f.t); kept.clear();
    await one(f, "a", 1); const { _id } = (await rows(f.t, "sends")).find((x) => x.key === "a"); await f.t.mutation(i.consent.addStops, { ...f.w.a.at, emails: ["p1@people.test"] });
    await settled(f.t); expect(kept.size).toBe(0); expect(await f.t.run(async (c) => await c.db.get(_id))).toMatchObject({ state: "left", why: "stopped" });
  });
  test("shares the day's limit with campaigns and waits for the next day", async () => {
    process.env.CAMPAIGN_DAY_LIMIT = "3"; const f = await flow(many(2)); await f.w.yes(); await settled(f.t, 2 * MINUTE); expect(kept.size).toBe(2);
    await f.fills(0); await settled(f.t); expect(kept.size).toBe(3); await f.fills(1); await settled(f.t); expect(kept.size).toBe(3);
    expect((await rows(f.t, "automationRuns")).find((r) => r.person === f.w.ids[1])).toMatchObject({ status: "active", why: expect.stringMatching(/limit/) });
    vi.setSystemTime(Date.UTC(2027, 0, 12, 0, 20)); await f.t.mutation(i.automationRuns.tick, {}); await settled(f.t); expect(kept.size).toBe(4);
  });
  test("one that was queued before the limit was reached waits too", async () => {
    process.env.CAMPAIGN_DAY_LIMIT = "2"; const f = await flow(many(2)); await f.fills(0); await settled(f.t); expect(kept.size).toBe(1);
    await one(f, "x", 1); await f.t.run(async (c) => { const d = (await c.db.query("mailDays").first())!; await c.db.patch(d._id, { sent: 2 }); }); await settled(f.t); expect(kept.size).toBe(1); // a campaign took the last place
    vi.setSystemTime(Date.UTC(2027, 0, 12, 0, 20)); await f.t.mutation(i.automationSend.tick, {}); await settled(f.t); expect(kept.size).toBe(2);
  });
  test("can't be turned on before sending works, and a pause holds what is queued", async () => {
    const f = await flow(many(1)); await f.fills(0); await settled(f.t); kept.clear(); await one(f, "x"); await f.t.mutation(i.automations.pause, { ...f.w.a.at, id: f.id }); await settled(f.t); expect(kept.size).toBe(0);
    await f.t.mutation(i.automations.resume, { ...f.w.a.at, id: f.id }); await f.later(16 * MINUTE); expect(kept.size).toBe(1);
    delete process.env.CAMPAIGN_MAIL_KEY; expect((await f.t.query(i.automations.get, { ...f.w.a.at, id: f.id })).blocked).toMatch(/isn’t set up/); expect(await one(f, "y")).toEqual({ why: expect.stringMatching(/isn’t set up/) });
  });
  test("a test goes to the tester only, with the pictures; a picture of another team is refused", async () => {
    const f = await flow(many(1)), b = await join(f.t, "bea@example.test"), pic = async (team: Id<"teams">) => await f.t.run(async (c) => { const file = await c.storage.store(new Blob(["x"])); const by = (await c.db.query("users").first())!._id; await c.db.insert("campaignPictures", { team, file, name: "x", width: 1, height: 1, by, at: 0 }); return file as string; });
    const own = await pic(f.w.a.at.team), other = await pic(b.at.team), g = (file: string): Graph => ({ ...blank("UTC"), trigger: { kind: "happening", what: "form.filled", details: [] } as never, first: "e", steps: [letter("e", null, { doc: DOC({ blocks: [{ id: "p", type: "picture", file, alt: "A cat" }] }) })] });
    const { id } = await f.t.mutation(i.automations.create, { ...f.w.a.at, graph: g(own) }), bad = await f.t.mutation(i.automations.create, { ...f.w.a.at, graph: g(other) });
    expect(await f.t.action(i.automationSteps.testSend, { ...f.w.a.at, id, person: f.w.ids[0] })).toEqual({ sent: 1 }); expect([...kept.values()].map((m) => m.to)).toEqual([["ann@example.test"]]); expect([...kept.values()][0]!.html).toMatch(/<img src="http/);
    expect((await f.t.query(i.automations.get, { ...f.w.a.at, id: bad.id })).problems).toMatchObject([{ step: "e", text: expect.stringContaining("pictures") }]); expect(await f.t.query(i.campaigns.pictures, { ...f.w.a.at, files: [own, other, "x"] })).toEqual({ [own]: expect.any(String) });
  });
  test("erasing a person takes what is queued, and deleting the automation its counts", async () => {
    const f = await flow(many(2)); await f.fills(1); await settled(f.t); kept.clear(); await one(f, "q"); await f.t.mutation(i.segments.person, { team: f.w.a.at.team, from: f.w.ids[0]!, to: null });
    const s = (await rows(f.t, "sends")).find((x) => x.key === "q"); expect(s).toMatchObject({ state: "left", email: "", person: "" }); expect(s.texts).toBeUndefined(); await settled(f.t); expect(kept.size).toBe(0);
    await f.t.mutation(i.automations.remove, { ...f.w.a.at, id: f.id }); await settled(f.t); expect(await rows(f.t, "stepMails")).toEqual([]);
  });
});

test("an erased person leaves no name behind, and an erased team leaves nothing", async () => {
  const t = start(), w = await ready(t, many(3)); await w.yes(); await settled(t, 3 * MINUTE); const s = await sendOf(t, "p0@people.test"); await t.run(async (c) => { await c.db.insert("oneMails", { team: w.a.at.team, hash: "x", frozen: "{}" }); });
  await t.mutation(i.segments.person, { team: w.a.at.team, from: s.person, to: null }); expect(JSON.stringify([...(await rows(t, "sends")), ...(await rows(t, "segmentPeople"))])).not.toContain("p0@people.test"); expect((await w.get()).counts.sent).toBe(3);
  await t.run(async (c) => { for (const f of campaignsPlug.erase) while (await f(c as never, w.a.at.team)); });
  const left = await t.run(async (c) => (await Promise.all((["segments", "segmentPeople", "segmentSeen", "segmentSizes", "topics", "mailings", "mailDays", "campaigns", "campaignMails", "campaignPictures", "sends", "clicks", "oneMails", "stepMails"] as const).map(async (x) => (await c.db.query(x).collect()).length))).reduce((x, y) => x + y)); expect(left).toBe(0);
});
