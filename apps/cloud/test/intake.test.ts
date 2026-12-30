// Audits asked for on another website: what its key can do, its limits, who says yes, what comes back, and forgetting who asked.
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { Doc, Id } from "../convex/_generated/dataModel";
import { internal as i } from "../convex/_generated/api";
import schema from "../convex/schema";
import { DAY, sha256 } from "../convex/lib";
import { DOLLAR } from "../convex/money";
import { createTeam } from "./open";

const modules = import.meta.glob("../convex/**/*.ts"), NOW = Date.UTC(2027, 0, 11, 9);
beforeEach(() => { vi.useFakeTimers({ now: NOW }); Object.assign(process.env, { MAIL: "off", SITE_URL: "https://climbos.test", STAFF_EMAILS: "boss@climbos.test" }); });
afterEach(() => { vi.useRealTimers(); });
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
    return { token, user, team: of?.team ?? (await createTeam(c, user, "Airly")) };
  });
}
const at = ({ token, team }: Who) => ({ token, team });
type Rules = Parameters<T["mutation"]> extends unknown ? Record<string, unknown> : never;
const RULES = { run: "checksFirst", types: [], start: "once", report: "all", mails: "climbos", ask: { name: "optional", company: "no", phone: "no" }, tell: ["ann@airly.test"], channels: false, monthLimit: 50 * DOLLAR, perPerson: 1, perSite: 1 };
async function connect(t: T, rules: Rules = {}) {
  const ann = await join(t, "ann@airly.test"), { id, key } = await t.mutation(i.intake.create, { ...at(ann), name: "airly.io" });
  await t.mutation(i.intake.change, { ...at(ann), id, name: "airly.io", rules: { ...RULES, ...rules } as never });
  const { post } = await import("../convex/credits"); await t.run(async (c) => { await post(c, { team: ann.team, ref: "t:1", kind: "grant", amount: 100 * DOLLAR, note: "t" }); });
  return { ann, id, key };
}
let n = 0;
const want = (key: string, more: object = {}) => ({ token: key, type: "website", about: `site${++n}.com`, site: `site${n}.com`, input: "{}", most: 4 * DOLLAR, email: `p${n}@mail.com`, ...more });
const mails = (t: T) => t.run(async (c) => (await c.db.query("outbox").collect()).map((m) => ({ to: m.to, subject: m.subject, text: m.text, html: m.html ?? "", name: m.name, replyTo: m.replyTo })));
const heard = (t: T) => t.run(async (c) => (await c.db.query("deliveries").collect()).map((d) => ({ event: d.event, data: JSON.parse(d.body).data })));
const hook = (t: T, who: Who, events: string[]) => t.run(async (c) => { await c.db.insert("webhooks", { team: who.team, url: "https://airly.test/hook", secret: "whsec_x", events: events as never, createdAt: 1 }); });
const ALL = ["request.confirm", "request.checked", "request.ready", "request.failed", "run.finished"];
const people = (k: number) => Array.from({ length: k }, () => ({}));
/** Plays a request's test the way the web server and a runner do. */
async function play(t: T, pass: string) {
  const uuid = crypto.randomUUID(), lease = "l1", body = (more: object) => JSON.stringify({ id: uuid, setup: { mode: "motivation", personas: people(3) }, ...more });
  await t.mutation(i.runs.create, { token: pass, team: null, uuid, body: body({}), host: "site.com", visitors: 3, limit: 4 * DOLLAR, date: Date.now(), source: "api", place: "cloud", kind: "quick" });
  await t.mutation(i.intake.started, { pass, uuid });
  await t.run(async (c) => { const r = (await c.db.query("runs").withIndex("by_uuid", (q) => q.eq("uuid", uuid)).unique())!; await c.db.patch(r._id, { lease, leaseUntil: NOW * 2, status: "running" }); });
  const audit = { checks: [{ id: "a", title: "Images have no text", detail: "4 of 9.", result: "fail", weight: 3, area: "accessibility" }, { id: "b", title: "Loads fast", detail: "", result: "pass", weight: 3, area: "speed" }] }, save = (more: object) => t.mutation(i.runs.save, { uuid, by: { lease }, visits: [], ...more });
  const analysis = { headline: "People can’t find the price", findings: [{ id: "f1", title: "No price", severity: "high", recommendation: "Show it.", detail: "", visitors: ["V01"], area: "content" }, { id: "f2", title: "Slow menu", severity: "low", recommendation: "Fix it.", detail: "", visitors: ["V01"], area: "speed" }] };
  return { uuid, save, checks: () => save({ body: body({ audit }), status: "running", stage: "Understanding the site" }), finish: () => save({ body: body({ audit, analysis }), status: "finished", done: 3, score: 62, headline: analysis.headline }) };
}
const goOf = (r: { go: { pass: string; input: string } | null }) => r.go!.pass;

describe("a connection's key", () => {
  test("hands in requests and nothing else", async () => {
    const t = start(), { key, ann } = await connect(t);
    expect((await t.query(i.intake.options, { token: key })).company).toBe("Airly");
    for (const call of [t.query(i.runs.list, { token: key, team: null }), t.query(i.credits.balance, { token: key, team: null }), t.query(i.problems.list, { token: key, team: null }), t.query(i.projects.names, { token: key, team: null }), t.query(i.intake.asks, { token: key, team: ann.team })]) expect(await said(call)).toMatch(/^(forbidden|signed_out)/);
  });
  test("an ordinary key can't hand one in, and one connection can't read another's", async () => {
    const t = start(), { key, ann } = await connect(t), { key: plain } = await t.mutation(i.keys.create, { ...at(ann), name: "k", scopes: ["runs:read", "runs:write"] }), { key: other } = await t.mutation(i.intake.create, { ...at(ann), name: "other" });
    expect(await said(t.mutation(i.intake.add, want(plain)))).toMatch(/^forbidden/);
    const { ask } = await t.mutation(i.intake.add, want(key));
    expect(await said(t.query(i.intake.get, { token: other, ref: ask.id }))).toMatch(/^not_found/);
    expect((await t.query(i.intake.get, { token: key, ref: ask.id })).about).toBe(ask.about);
  });
  test("a new key stops the old one, and removing the connection stops both", async () => {
    const t = start(), { key, ann, id } = await connect(t), { key: next } = await t.mutation(i.intake.renew, { ...at(ann), id });
    expect(await said(t.query(i.intake.options, { token: key }))).toMatch(/^signed_out/);
    expect(await said(t.query(i.intake.options, { token: next }))).toBe("ok");
    await t.mutation(i.intake.remove, { ...at(ann), id });
    expect(await said(t.query(i.intake.options, { token: next }))).toMatch(/^signed_out/);
  });
  test("only the owner and admins set it up", async () => {
    const t = start(), { ann, id } = await connect(t), bob = await join(t, "bob@airly.test", ann);
    for (const call of [t.query(i.intake.list, at(bob)), t.mutation(i.intake.create, { ...at(bob), name: "x" }), t.mutation(i.intake.remove, { ...at(bob), id })]) expect(await said(call)).toMatch(/^forbidden/);
  });
});
describe("handing one in", () => {
  test("starts at once where the team allows it, and a second press is the same request", async () => {
    const t = start(), { key } = await connect(t), it = want(key, { once: "press-1" }), a = await t.mutation(i.intake.add, it), b = await t.mutation(i.intake.add, it);
    expect(a.ask.state).toBe("checking");
    expect([b.ask.id, b.go]).toEqual([a.ask.id, null]);
  });
  test("one person and one website, once in 30 days", async () => {
    const t = start(), { key } = await connect(t);
    await t.mutation(i.intake.add, want(key, { email: "Sam@Mail.com", site: "www.shop.com" }));
    expect(await said(t.mutation(i.intake.add, want(key, { email: "sam@mail.com" })))).toContain("This email address already asked");
    expect(await said(t.mutation(i.intake.add, want(key, { site: "shop.com" })))).toContain("This website was already audited");
    vi.setSystemTime(NOW + 31 * DAY);
    expect(await said(t.mutation(i.intake.add, want(key, { email: "sam@mail.com", site: "shop.com" })))).toBe("ok");
  });
  test("what the team asks for is needed, and what it doesn't is never kept", async () => {
    const t = start(), { key } = await connect(t, { ask: { name: "needed", company: "optional", phone: "no" } });
    expect(await said(t.mutation(i.intake.add, want(key)))).toBe("invalid: Ask the person for their name.");
    await t.mutation(i.intake.add, want(key, { name: "Sam", phone: "+44 1" }));
    const [a] = await t.run((c) => c.db.query("asks").collect());
    expect([a!.name, a!.phone]).toEqual(["Sam", undefined]);
  });
  test("only the types the team offers, an address that is one, and few from one network", async () => {
    const t = start(), { key } = await connect(t, { types: ["website"] });
    expect(await said(t.mutation(i.intake.add, want(key, { type: "coldEmail" })))).toMatch(/^invalid/);
    expect(await said(t.mutation(i.intake.add, want(key, { email: "sam" })))).toMatch(/^invalid/);
    for (let k = 0; k < 5; k++) await t.mutation(i.intake.add, want(key, { ip: "203.0.113.9" }));
    expect(await said(t.mutation(i.intake.add, want(key, { ip: "203.0.113.9" })))).toMatch(/^slow_down/);
  });
});
describe("the month's limit", () => {
  test("requests on their way count at the most they may cost, so many at once can't pass it", async () => {
    const t = start(), { key } = await connect(t, { monthLimit: 10 * DOLLAR }), states = [];
    for (let k = 0; k < 4; k++) states.push((await t.mutation(i.intake.add, want(key))).ask.state);
    expect(states).toEqual(["checking", "checking", "waiting_for_approval", "waiting_for_approval"]);
    const told = (await mails(t)).map((m) => m.subject);
    expect(told.filter((s) => s.includes("reached this month’s limit"))).toHaveLength(1);
    expect(told.filter((s) => s.includes("close to this month’s limit"))).toHaveLength(1);
    vi.setSystemTime(Date.UTC(2027, 1, 2));
    expect((await t.mutation(i.intake.add, want(key))).ask.state).toBe("checking");
  });
  test("a finished one counts at its price, which makes room again", async () => {
    const t = start(), { key, ann, id } = await connect(t, { monthLimit: 5 * DOLLAR }), a = await t.mutation(i.intake.add, want(key)), run = await play(t, goOf(a));
    expect((await t.mutation(i.intake.add, want(key))).ask.state).toBe("waiting_for_approval");
    await t.run(async (c) => { const r = (await c.db.query("runs").withIndex("by_uuid", (q) => q.eq("uuid", run.uuid)).unique())!; await c.db.patch(r._id, { charged: DOLLAR / 2 }); });
    await run.checks(); await run.finish();
    expect((await t.query(i.intake.list, at(ann))).intakes.find((x) => x.id === id)!.spent).toBe(DOLLAR / 2);
    expect((await t.mutation(i.intake.add, want(key))).ask.state).toBe("checking");
  });
});
describe("confirming the address", () => {
  const linkIn = (text: string) => /\/audit\/([\w-]+)/.exec(text)![1]!;
  test("the link goes to the address and not into the answer; looking starts nothing; it works once", async () => {
    const t = start(), { key } = await connect(t, { start: "confirm" }), a = await t.mutation(i.intake.add, want(key, { email: "sam@mail.com", about: "shop.com" }));
    expect(a).toMatchObject({ go: null, ask: { state: "confirm_email" } });
    const mail = (await mails(t)).find((m) => m.to === "sam@mail.com")!, secret = linkIn(mail.text);
    expect(JSON.stringify(a)).not.toContain(secret);
    expect(await t.query(i.intake.look, { secret })).toMatchObject({ company: "Airly", about: "shop.com" });
    expect((await t.query(i.intake.get, { token: key, ref: a.ask.id })).state).toBe("confirm_email");
    expect((await t.mutation(i.intake.confirm, { secret })).state).toBe("checking");
    expect(await said(t.mutation(i.intake.confirm, { secret }))).toMatch(/^not_found/);
    expect(await t.query(i.intake.look, { secret })).toBeNull();
  });
  test("on a team's own address only that team's links open, and the pages get its look", async () => {
    const t = start(), { key, ann } = await connect(t, { start: "confirm", tell: ["hello@airly.io"] }), host = "reports.airly.example"; await t.run((c) => c.db.patch(ann.team, { domain: { host, verified: true, checkedAt: 1 } }));
    await t.mutation(i.intake.add, want(key, { email: "sam@mail.com" })); const all = await mails(t), secret = linkIn(all.find((m) => m.to === "sam@mail.com")!.text), news = /news\/([\w-]+)/.exec(all.find((m) => m.to === "hello@airly.io")!.text)![1]!;
    await t.mutation(i.teams.setBranding, { ...at(ann), on: true, company: "Airly Studio", color: "#243c8f", website: "", footer: "" }); await t.mutation(i.looks.set, { ...at(ann), part: { corners: 0 } });
    const other = await join(t, "bob@y.test"); await t.run((c) => c.db.patch(other.team, { domain: { host: "bob.example", verified: true, checkedAt: 1 } }));
    for (const no of ["bob.example", "nobody.example"]) { expect(await t.query(i.intake.look, { secret, host: no })).toBeNull(); expect(await said(t.mutation(i.intake.confirm, { secret, host: no }))).toMatch(/^not_found/); expect(await t.query(i.intake.hears, { key: news, host: no })).toBeNull(); expect(await t.mutation(i.intake.hear, { key: news, host: no })).toBeNull(); }
    const brand = { company: "Airly Studio", color: "#243c8f", look: { corners: 0 } };
    for (const h of [host, null, undefined]) { expect(await t.query(i.intake.look, { secret, host: h })).toMatchObject({ company: "Airly Studio", brand }); expect(await t.query(i.intake.hears, { key: news, host: h })).toMatchObject({ brand }); }
    // An address that stopped working shows nothing, as with reports.
    await t.run((c) => c.db.patch(ann.team, { domain: { host, verified: false, checkedAt: 1 } })); expect(await t.query(i.intake.look, { secret, host })).toBeNull(); expect(await t.query(i.intake.hears, { key: news, host })).toBeNull();
    await t.run((c) => c.db.patch(ann.team, { domain: { host, verified: true, checkedAt: 1 } })); expect((await t.mutation(i.intake.confirm, { secret, host })).state).toBe("checking"); expect(await t.mutation(i.intake.hear, { key: news, host })).toMatchObject({ company: "Airly Studio", brand }); expect(await t.query(i.intake.hears, { key: news, host })).toBeNull();
  });
  test("the team's own system gets the link when it listens for it, and climbOS writes nothing", async () => {
    const t = start(), { key, ann } = await connect(t, { start: "confirm", mails: "own" });
    await hook(t, ann, ALL);
    await t.mutation(i.intake.add, want(key, { email: "sam@mail.com" }));
    expect((await mails(t)).filter((m) => m.to === "sam@mail.com")).toEqual([]);
    const [d] = await heard(t);
    expect(d).toMatchObject({ event: "request.confirm", data: { visitor: { email: "sam@mail.com" }, connection: "airly.io" } });
    expect(d!.data.confirm_url).toMatch(/^https:\/\/climbos\.test\/audit\/[\w-]{20,}$/);
  });
  test("a team that listens for nothing still gets its visitors a link, from climbOS", async () => {
    const t = start(), { key } = await connect(t, { start: "confirm", mails: "own" });
    await t.mutation(i.intake.add, want(key, { email: "sam@mail.com" }));
    expect((await mails(t)).some((m) => m.to === "sam@mail.com")).toBe(true);
  });
});
describe("someone in the team decides", () => {
  test("they hear of it, say yes or no, and a viewer can't", async () => {
    const t = start(), { key, ann } = await connect(t, { start: "approve" }), viewer = await join(t, "vic@airly.test", ann, "viewer");
    const a = await t.mutation(i.intake.add, want(key, { name: "Sam" })), b = await t.mutation(i.intake.add, want(key));
    expect((await mails(t)).filter((m) => m.to === "ann@airly.test" && m.subject.includes("waiting for your yes"))).toHaveLength(2);
    const { asks } = await t.query(i.intake.asks, at(ann)), [second, first] = asks;
    expect(await said(t.mutation(i.intake.approve, { ...at(viewer), id: first!.id }))).toMatch(/^forbidden/);
    expect((await t.mutation(i.intake.approve, { ...at(ann), id: first!.id })).pass).toMatch(/^cos_rq_/);
    expect(await said(t.mutation(i.intake.approve, { ...at(ann), id: first!.id }))).toMatch(/^invalid/);
    await t.mutation(i.intake.refuse, { ...at(ann), id: second!.id });
    expect([(await t.query(i.intake.get, { token: key, ref: a.ask.id })).state, (await t.query(i.intake.get, { token: key, ref: b.ask.id })).state]).toEqual(["checking", "refused"]);
  });
});
describe("what comes back", () => {
  test("the checks first, then the report, to the team's system, the team and the visitor", async () => {
    const t = start(), { key, ann } = await connect(t);
    await hook(t, ann, ALL);
    const a = await t.mutation(i.intake.add, want(key, { email: "sam@mail.com", name: "Sam", about: "shop.com" })), run = await play(t, goOf(a));
    await run.checks();
    expect(await t.query(i.intake.get, { token: key, ref: a.ask.id })).toMatchObject({ state: "testing", checks: { score: 50, found: 1, first: [{ title: "Images have no text" }] } });
    await run.finish();
    const got = await t.query(i.intake.get, { token: key, ref: a.ask.id });
    expect(got).toMatchObject({ state: "ready", pdf: true, result: { headline: "People can’t find the price", grade: "D", score: 62, problems: [{ title: "No price" }, { title: "Slow menu" }] } });
    expect(got.report_url).toMatch(/^https:\/\/climbos\.test\/r\//);
    // One word each time, and nothing of an ordinary test's.
    expect((await heard(t)).map((d) => d.event)).toEqual(["request.checked", "request.ready"]);
    const mail = (await mails(t)).find((m) => m.to === "sam@mail.com")!;
    expect(mail).toMatchObject({ subject: "Your audit of shop.com is ready", name: "Airly", replyTo: "ann@airly.test" });
    for (const x of ["1. No price", got.report_url!, "simulated"]) expect(mail.text).toContain(x);
    expect(`${mail.subject} ${mail.text.replaceAll("https://climbos.test", "")} ${mail.html.replaceAll("https://climbos.test", "")}`).not.toMatch(/climbos/i);
    expect((await mails(t)).some((m) => m.to === "ann@airly.test" && m.subject.includes("is ready"))).toBe(true);
  });
  test("the pass that starts its test reads that team only while it is used", async () => {
    const t = start(), { key } = await connect(t), pass = goOf(await t.mutation(i.intake.add, want(key)));
    expect(await said(t.query(i.runs.list, { token: pass, team: null }))).toBe("ok");
    await play(t, pass);
    expect(await said(t.query(i.runs.list, { token: pass, team: null }))).toMatch(/^signed_out/);
  });
  test("with part of the report, the link shows the overview only and there is no PDF", async () => {
    const t = start(), { key } = await connect(t, { report: "part" }), a = await t.mutation(i.intake.add, want(key, { email: "sam@mail.com" })), run = await play(t, goOf(a));
    await run.checks(); await run.finish();
    const [s] = await t.run((c) => c.db.query("shares").collect());
    expect(s!.parts).toEqual(["overview"]);
    expect(await said(t.mutation(i.intake.reading, { token: key, ref: a.ask.id }))).toMatch(/^not_found/);
    expect((await mails(t)).find((m) => m.to === "sam@mail.com")!.text).toContain("Reply to this email");
  });
  test("with the whole report, the PDF is read with a pass of its own", async () => {
    const t = start(), { key } = await connect(t), a = await t.mutation(i.intake.add, want(key)), run = await play(t, goOf(a));
    await run.checks(); await run.finish();
    const got = await t.mutation(i.intake.reading, { token: key, ref: a.ask.id });
    expect((await t.query(i.runs.get, { token: got.pass, team: null, uuid: got.uuid })).status).toBe("finished");
  });
  test("the report carries the team's name, never climbOS's, on the link and in the PDF", async () => {
    const t = start(), { ann, key } = await connect(t, { report: "all" }), { go } = await t.mutation(i.intake.add, want(key)) as { go: { pass: string } };
    const p = await play(t, go.pass); await p.finish();
    const share = (await t.run(async (c) => (await c.db.query("shares").collect())))[0]!.token, one = (await t.run(async (c) => (await c.db.query("asks").collect())))[0]!;
    const seen = async () => (await t.query(i.shares.view, { share, host: null }))!.brand, reading = async () => t.query(i.shares.brand, { token: (await t.mutation(i.intake.reading, { token: key, ref: one.ref })).pass, team: null, report: true });
    expect(await seen()).toMatchObject({ company: "Airly", logo: null }); expect(await reading()).toMatchObject({ company: "Airly" });
    expect(await t.query(i.shares.brand, { ...at(ann), report: true })).toBeNull();
    await t.run(async (c) => { await c.db.patch(ann.team, { branding: { on: true, company: "Airly Studio", color: "#112233", website: "airly.io", footer: "" } }); });
    expect(await seen()).toMatchObject({ company: "Airly Studio", color: "#112233" });
  });
  test("checks alone end there, without visitors or a link", async () => {
    const t = start(), { key } = await connect(t, { run: "checks" }), a = await t.mutation(i.intake.add, want(key, { email: "sam@mail.com" })), run = await play(t, goOf(a));
    await run.checks();
    expect(await t.query(i.intake.get, { token: key, ref: a.ask.id })).toMatchObject({ state: "ready", result: null, report_url: null, checks: { found: 1 } });
    expect((await mails(t)).find((m) => m.to === "sam@mail.com")!.text).toContain("Images have no text");
    const [r] = await t.run((c) => c.db.query("runs").collect());
    expect([r!.command, r!.deletedAt !== undefined]).toEqual(["cancel", true]);
  });
  test("one that breaks says so to the team, costs what it cost, and can be started again", async () => {
    const t = start(), { key, ann } = await connect(t);
    await hook(t, ann, ALL);
    const a = await t.mutation(i.intake.add, want(key)), pass = goOf(a);
    await t.mutation(i.intake.broken, { pass, why: "The website didn’t open." });
    expect((await t.query(i.intake.get, { token: key, ref: a.ask.id })).state).toBe("failed");
    expect((await heard(t)).map((d) => d.event)).toEqual(["request.failed"]);
    const { asks } = await t.query(i.intake.asks, at(ann));
    expect(asks[0]).toMatchObject({ problem: "The website didn’t open.", again: true, cost: 0 });
    expect((await t.mutation(i.intake.approve, { ...at(ann), id: asks[0]!.id })).input).toBe("{}");
  });
  test("one nothing ever started is ended after a while", async () => {
    const t = start(), { key } = await connect(t), a = await t.mutation(i.intake.add, want(key)), [row] = await t.run((c) => c.db.query("asks").collect());
    await t.mutation(i.intake.stuck, { id: row!._id });
    expect((await t.query(i.intake.get, { token: key, ref: a.ask.id })).state).toBe("checking");
    vi.setSystemTime(NOW + 16 * 60_000);
    await t.mutation(i.intake.stuck, { id: row!._id });
    expect((await t.query(i.intake.get, { token: key, ref: a.ask.id })).state).toBe("failed");
  });
  test("reaching its limit writes the report from who is done, since nobody is there to ask", async () => {
    const t = start(), { key } = await connect(t), run = await play(t, goOf(await t.mutation(i.intake.add, want(key))));
    await run.save({ pause: "limit" });
    expect((await t.run((c) => c.db.query("runs").collect()))[0]!.command).toBe("finish");
  });
});
test("somebody else's website stays out of the team's projects, problems and weekly email", async () => {
  const t = start(), { key, ann } = await connect(t), run = await play(t, goOf(await t.mutation(i.intake.add, want(key))));
  await run.checks(); await run.finish();
  expect(await t.query(i.projects.list, at(ann))).toEqual([]);
  expect((await t.query(i.projects.names, at(ann))).last.any).toBeNull();
  expect(await t.query(i.problems.list, at(ann))).toEqual([]);
  expect((await t.query(i.intake.asks, at(ann))).asks[0]).toMatchObject({ run: run.uuid, grade: "D", state: "ready" });
});
describe("people's details", () => {
  const row = async (t: T): Promise<Doc<"asks">> => (await t.run((c) => c.db.query("asks").collect()))[0]!;
  test("leave the messages sent about them too, and other messages stay", async () => {
    const t = start(), { key, ann } = await connect(t);
    await hook(t, ann, ["request.confirm", "request.checked", "request.ready", "run.finished"]);
    const a = await t.mutation(i.intake.add, want(key, { name: "Sam" })), run = await play(t, goOf(a));
    await run.checks(); await run.finish();
    await t.run(async (c) => { const w = (await c.db.query("webhooks").collect())[0]!; await c.db.insert("deliveries", { webhook: w._id, team: ann.team, event: "run.finished", body: "{\"data\":{}}", tries: 1, status: "sent", at: 1 }); });
    const all = () => t.run((c) => c.db.query("deliveries").collect());
    expect(JSON.stringify(await all())).toContain("Sam");
    await t.mutation(i.intake.forget, { ...at(ann), id: (await row(t))._id });
    const left = await all();
    expect(JSON.stringify(left)).not.toContain("Sam");
    expect(left.map((d) => d.event)).toEqual(["run.finished"]);
  });
  test("are forgotten after 90 days, and the link ends; the team keeps the report", async () => {
    const t = start(), { key, ann } = await connect(t), a = await t.mutation(i.intake.add, want(key, { name: "Sam" })), run = await play(t, goOf(a));
    await run.checks(); await run.finish();
    vi.setSystemTime(NOW + 89 * DAY); await t.mutation(i.intake.forgetOld, {});
    expect((await row(t)).email).toBeDefined();
    vi.setSystemTime(NOW + 91 * DAY); await t.mutation(i.intake.forgetOld, {});
    const y = await row(t);
    expect([y.email, y.name, y.share, y.input]).toEqual([undefined, undefined, undefined, undefined]);
    expect(await t.run((c) => c.db.query("shares").collect())).toEqual([]);
    expect((await t.query(i.runs.get, { ...at(ann), uuid: run.uuid })).status).toBe("finished");
  });
  test("a report shared again after its last day keeps its request's link, and forgetting the person ends every link to it", async () => {
    const t = start(), { key, ann } = await connect(t), a = await t.mutation(i.intake.add, want(key, { name: "Sam" })), run = await play(t, goOf(a)); await run.checks(); await run.finish(); const was = (await row(t)).share!;
    await t.run(async (c) => { const s = (await c.db.query("shares").first())!; await c.db.patch(s._id, { access: { last: { day: "2027-01-10", zone: "UTC", until: 1 } } }); });
    const { share } = await t.mutation(i.shares.create, { ...at(ann), uuid: run.uuid }); expect(share).not.toBe(was); expect((await row(t)).share).toBe(share); expect((await t.query(i.intake.get, { token: key, ref: (await row(t)).ref }))!.report_url).toContain(share);
    // One from before links moved along, and one nobody told the request of.
    const its = await row(t); await t.run((c) => c.db.patch(its._id, { share: was }));
    await t.mutation(i.intake.forget, { ...at(ann), id: (await row(t))._id }); expect(await t.run((c) => c.db.query("shares").collect())).toEqual([]);
  });
  test("go with the team when it is erased", async () => {
    const t = start(), { key, ann } = await connect(t); await t.mutation(i.intake.add, want(key, { name: "Sam" }));
    await t.run((c) => c.db.patch(ann.team, { deletedAt: NOW })); vi.setSystemTime(NOW + 31 * DAY);
    for (let n = 0; n < 5; n++) await t.mutation(i.teams.purge, {});
    expect(await t.run(async (c) => [await c.db.get(ann.team), ...(await c.db.query("asks").collect()), ...(await c.db.query("askInputs").collect()), ...(await c.db.query("askMonths").collect()), ...(await c.db.query("intakes").collect())])).toEqual([null]);
  });
  test("an address outside the team hears nothing until it says yes", async () => {
    const t = start(), { key, ann, id } = await connect(t, { start: "approve", tell: ["hello@airly.io"] }), ask = (await mails(t)).find((m) => m.to === "hello@airly.io")!;
    expect(ask.subject).toBe("Get audit requests from Airly?");
    await t.mutation(i.intake.add, want(key));
    expect((await mails(t)).filter((m) => m.to === "hello@airly.io")).toHaveLength(1);
    expect((await t.query(i.intake.list, at(ann))).intakes.find((x) => x.id === id)!.unconfirmed).toEqual(["hello@airly.io"]);
    expect(await t.mutation(i.intake.hear, { key: /news\/([\w-]+)/.exec(ask.text)![1]! })).toMatchObject({ company: "Airly" });
    await t.mutation(i.intake.add, want(key));
    expect((await mails(t)).filter((m) => m.to === "hello@airly.io")).toHaveLength(2);
  });
});
describe("the month’s sum", () => {
  const all = (t: T) => t.run((c) => c.db.query("asks").collect()), inputs = async (t: T) => (await t.run((c) => c.db.query("askInputs").collect())).map((x) => x.input);
  /** What is kept for each month, beside what the requests themselves add up to. */
  async function sums(t: T) {
    const by = new Map<string, [number, number]>(), rows = await t.run((c) => c.db.query("askMonths").collect());
    for (const a of await all(t)) { const [sum, count] = by.get(a.month) ?? [0, 0]; by.set(a.month, [sum + a.cost, count + 1]); }
    expect(new Map(rows.filter((r) => r.count).map((r) => [r.month, [r.sum, r.count]]))).toEqual(by);
    return Object.fromEntries(by);
  }
  const spent = async (t: T, who: Who) => { const x = (await t.query(i.intake.list, at(who))).intakes[0]!; return [x.spent, x.count]; };
  test("follows a request from its start to its price, its end, another try and the next month", async () => {
    const t = start(), { key, ann } = await connect(t, { start: "confirm" }), said = async (n: number) => /\/audit\/([\w-]+)/.exec((await mails(t)).filter((m) => m.subject.startsWith("Start"))[n]!.text)![1]!;
    for (let k = 0; k < 3; k++) await t.mutation(i.intake.add, want(key));
    expect(await sums(t)).toEqual({ "2027-01": [0, 3] });
    const go = await t.mutation(i.intake.confirm, { secret: await said(0) });
    expect(await sums(t)).toEqual({ "2027-01": [4 * DOLLAR, 3] });
    const run = await play(t, goOf(go));
    await t.run(async (c) => { const r = (await c.db.query("runs").collect())[0]!; await c.db.patch(r._id, { charged: DOLLAR }); });
    await run.checks(); await run.finish();
    expect(await sums(t)).toEqual({ "2027-01": [DOLLAR, 3] });
    // Confirmed in the next month: it leaves the one it was asked in.
    vi.setSystemTime(Date.UTC(2027, 1, 2));
    const late = await t.mutation(i.intake.confirm, { secret: await said(1) });
    expect(await sums(t)).toEqual({ "2027-01": [DOLLAR, 2], "2027-02": [4 * DOLLAR, 1] });
    await t.mutation(i.intake.broken, { pass: goOf(late), why: "It didn’t open." });
    expect(await sums(t)).toEqual({ "2027-01": [DOLLAR, 2], "2027-02": [0, 1] });
    await t.mutation(i.intake.approve, { ...at(ann), id: (await all(t))[1]!._id });
    await t.mutation(i.intake.refuse, { ...at(ann), id: (await all(t))[2]!._id });
    expect(await sums(t)).toEqual({ "2027-01": [DOLLAR, 2], "2027-02": [4 * DOLLAR, 1] });
    expect(await spent(t, ann)).toEqual([4 * DOLLAR, 1]);
  });
  test("counts requests from before it was kept, and starts from them", async () => {
    const t = start(), { key, ann, id } = await connect(t, { monthLimit: 10 * DOLLAR });
    await t.run(async (c) => { for (let k = 0; k < 2; k++) await c.db.insert("asks", { team: ann.team, intake: id, ref: `old${k}`, state: k ? "failed" : "ready", type: "website", about: "old.com", input: k ? "{\"old\":1}" : undefined, most: DOLLAR, month: "2027-01", cost: k ? 0 : 3 * DOLLAR, createdAt: NOW, updatedAt: NOW }); });
    expect(await spent(t, ann)).toEqual([3 * DOLLAR, 2]);
    expect((await t.mutation(i.intake.add, want(key))).ask.state).toBe("checking");
    expect(await sums(t)).toEqual({ "2027-01": [7 * DOLLAR, 3] });
    expect((await t.mutation(i.intake.add, want(key))).ask.state).toBe("waiting_for_approval");
    // One that still holds what to start itself starts from that.
    const old = (await t.query(i.intake.asks, at(ann))).asks.find((a) => a.about === "old.com" && a.again)!, again = await t.mutation(i.intake.approve, { ...at(ann), id: old.id });
    expect(again.input).toBe("{\"old\":1}");
    await play(t, again.pass);
    expect((await all(t)).find((a) => a._id === old.id)!.input).toBeUndefined();
    expect(await sums(t)).toEqual({ "2027-01": [8 * DOLLAR, 4] });
  });
  test("is all that is read for it, and what to start lies apart until its test has it", async () => {
    const t = start(), { key, ann } = await connect(t), big = JSON.stringify({ text: "x".repeat(300_000) });
    const a = await t.mutation(i.intake.add, want(key, { input: big })), b = await t.mutation(i.intake.add, want(key, { input: big }));
    expect([JSON.stringify(await all(t)).length < 5000, (await inputs(t)).length, a.go!.input === big]).toEqual([true, 2, true]);
    await play(t, goOf(a));
    expect(await inputs(t)).toHaveLength(1);
    await t.mutation(i.intake.broken, { pass: goOf(b), why: "It didn’t open." });
    const failed = (await t.query(i.intake.asks, at(ann))).asks.find((x) => x.state === "failed")!;
    expect(failed.again).toBe(true);
    await t.mutation(i.intake.forget, { ...at(ann), id: failed.id });
    expect(await inputs(t)).toEqual([]);
    expect((await t.query(i.intake.asks, at(ann))).asks.find((x) => x.id === failed.id)!.again).toBe(false);
    expect(await said(t.mutation(i.intake.approve, { ...at(ann), id: failed.id }))).toMatch(/^invalid/);
  });
});
