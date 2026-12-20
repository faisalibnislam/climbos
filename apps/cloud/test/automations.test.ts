import { memory, standins } from "@climbos/crm";
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { Id } from "../convex/_generated/dataModel";
import { internal as i } from "../convex/_generated/api";
import { addressWith, blank, clockOf, fill, momentOf, problemsOf, type Graph, type Step } from "../convex/automationGraph";
import { codeOf } from "../convex/crm";
import { b64url, DAY, HOUR, MINUTE, seal, sha256, signWebhook } from "../convex/lib";
import { eraseNext } from "../convex/plugs";
import schema from "../convex/schema";

// Sending one email isn't there yet. Here it is, so the rules around it can be tried.
const mail = vi.hoisted(() => ({ off: false, sent: [] as { key: string; email: string; subject: string; texts: Record<string, string> }[] }));
vi.mock("../convex/automationSend", async (real) => ({ ...(await real<object>()), cantSend: async () => (mail.off ? "Not yet." : null), sendOne: async (_: unknown, m: (typeof mail.sent)[number]) => { mail.sent.push(m); return { sent: true }; } }));

const modules = import.meta.glob("../convex/**/*.ts"), NOW = Date.UTC(2027, 0, 11, 9); // a Monday
beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(NOW); mail.off = false; mail.sent = []; Object.assign(process.env, { MAIL: "off", SEAL_KEY: b64url(new Uint8Array(32).fill(7)), SITE_URL: "https://climbos.test", CONVEX_SITE_URL: "https://cloud.climbos.test" }); });
afterEach(() => { standins.clear(); vi.unstubAllGlobals(); vi.useRealTimers(); });
const start = () => convexTest(schema, modules);
type T = ReturnType<typeof start>;
const why = async (reply: Promise<unknown>) => reply.then(() => ({ code: "ok", message: "" }), (e) => codeOf(e) ?? { code: String(e), message: "" });
const code = async (reply: Promise<unknown>) => (await why(reply)).code;
/** Lets time pass and does what came due. Clocks never end, so "all" isn't an option. */
async function pass(t: T, ms = 0) { vi.advanceTimersByTime(ms); for (let n = 0; n < 40; n++) { vi.advanceTimersByTime(1); await t.finishInProgressScheduledFunctions(); } }

async function join(t: T, name: string, o: { team?: Id<"teams">; role?: "admin" | "member" } = {}) {
  const token = `session-${name}`, hash = await sha256(token), at = Date.now(), url = `https://crm.test/${name}`, crm = memory();
  const made = await t.run(async (c) => {
    const user = await c.db.insert("users", { email: `${name}@climbos.test`, name, staff: false, recovery: [], createdAt: at }), { createTeam } = await import("../convex/teams"), team = o.team ?? (await createTeam(c, user, `${name}’s team`));
    if (o.team) await c.db.insert("members", { team, user, role: o.role ?? "member", joinedAt: at } as never);
    await c.db.insert("sessions", { hash, user, stage: "full", client: "web", device: "Test", createdAt: at, seenAt: at, expiresAt: at + 9e12 } as never);
    return { user, team };
  });
  if (!o.team) { standins.set(url, crm); const key = await seal("key", `crm:${made.team}`); await t.run(async (c) => { await c.db.insert("crms", { team: made.team, url, sealed: key, tail: "key", secret: "shh", hook: "h", by: made.user, createdAt: at }); }); }
  return { ...made, crm, at: { token, team: made.team } };
}
type A = Awaited<ReturnType<typeof join>>;
const ann = async (a: A, first = "Ann") => (await a.crm.create("person", [{ values: { firstName: first, lastName: "Lee", emails: [`${first.toLowerCase()}@x.test`] } }]))[0]!;
const agree = (t: T, a: A, email: string) => t.run(async (c) => { const { choose } = await import("../convex/consent"); await choose(c as never, a.team, email, "agreed", "Test", { themself: true }); });
let nth = 0;
const happens = (t: T, a: A, kind: string, more: object = {}) => t.mutation(i.happenings.write, { team: a.team, list: [{ kind, title: "Filled in Book a demo", key: `k${++nth}`, ...more }] as never });
const FORM = { kind: "happening", what: "form.filled", details: [] } as const;
const note = (id = "n", next: string | null = null): Step => ({ id, kind: "note", title: "Hello {{firstName}}", next });
const graph = (steps: Step[], more: Partial<Graph> = {}): Graph => ({ ...blank("UTC"), trigger: FORM as never, first: steps[0]!.id, steps, ...more });
async function on(t: T, a: A, g: Graph, name = "Follow up") { const { id } = await t.mutation(i.automations.create, { ...a.at, name, graph: g }); await t.mutation(i.automations.approve, { ...a.at, id, rev: 1 }); await pass(t); return id; }
const runs = async (t: T, a: A, automation: string) => (await t.query(i.automationRuns.list, { ...a.at, automation })).items;
const all = async (a: A, kind: "note" | "task" | "person" | "deal") => (await a.crm.list(kind, { limit: 200 })).items;
const box = (t: T) => t.run(async (c) => (await c.db.query("outbox").collect()).map((m) => m as unknown as { to: string; subject: string; text: string }));

describe("the graph", () => {
  test("says what is missing, and refuses loops, dead ends and bad addresses", () => {
    const says = (g: Graph) => problemsOf(g).map((p) => p.text).join(" ");
    expect(says(blank())).toMatch(/what starts it.*first step/);
    expect(says(graph([note()]))).toBe("");
    expect(says(graph([note("a", "b"), note("b", "a")]))).toMatch(/circles/);
    expect(says(graph([note("a"), note("b")]))).toMatch(/Nothing leads/);
    expect(says(graph([note("a", "x")]))).toMatch(/deleted/);
    expect(says(graph([{ id: "a", kind: "wait", amount: 1, unit: "days", next: null }]))).toMatch(/Nothing comes after/);
    expect(says(graph([{ id: "a", kind: "split", parts: [{ share: 50, next: "n" }, { share: 40, next: null }] }, note()]))).toMatch(/100%/);
    const call = (url: string) => says(graph([{ id: "a", kind: "call", url, data: {}, next: null }]));
    expect(call("https://hooks.example.com/x?e={{email}}")).toBe("");
    for (const bad of ["http://example.com", "https://localhost/x", "https://10.0.0.1/", "https://me:pw@example.com"]) expect(call(bad)).toMatch(/public https/);
    expect(call("https://{{company.website}}/x")).toMatch(/after the \?/);
  });
  test("fills in fields safely for each place", () => {
    const x = { firstName: "A\r\nBcc: z", q: "a&b=c", long: "[x](javascript:1)<b>", nest: "{{email}}", email: "e@x.test" };
    expect(fill("Hi {{firstName}}", x, "line")).toBe("Hi A Bcc: z");
    expect(fill("{{long}}", x, "long")).toBe("\\[x\\](javascript:1)\\<b\\>");
    expect(fill("{{nest}} {{none|there}}", x, "plain")).toBe("{{email}} there");
    expect(addressWith("https://a.example.com/p?q={{q}}", x)).toBe("https://a.example.com/p?q=a%26b%3Dc");
  });
  test("times of day follow the zone, also when the clocks change", () => {
    expect(new Date(momentOf("2027-03-28", "09:00", "Europe/Berlin")).toISOString()).toBe("2027-03-28T07:00:00.000Z");
    expect(new Date(momentOf("2027-03-27", "09:00", "Europe/Berlin")).toISOString()).toBe("2027-03-27T08:00:00.000Z");
    const month = { zone: "UTC", trigger: { kind: "clock", every: "month", day: 31, time: "08:00", of: "person" } } as const;
    expect(new Date(clockOf(month as never, Date.UTC(2027, 1, 1))!).toISOString()).toBe("2027-02-28T08:00:00.000Z");
  });
});

describe("starting", () => {
  test("the same happening starts one run, and an earlier one or an import none", async () => {
    const t = start(), a = await join(t, "ann"), p = await ann(a), id = await on(t, a, graph([note()], { again: 0 }));
    const h = { person: p.id, key: "same" };
    await happens(t, a, "form.filled", h); await pass(t); await happens(t, a, "form.filled", h); await pass(t);
    const rows = await t.run(async (c) => await c.db.query("happenings").collect());
    await t.mutation(i.automations.heard, { id: rows.find((x) => x.key === "same")!._id }); await pass(t); // heard twice
    await happens(t, a, "form.filled", { person: p.id, data: { earlier: true } }); await happens(t, a, "form.filled", { person: p.id, data: { import: "x" } }); await pass(t);
    expect(await runs(t, a, id)).toMatchObject([{ name: "Ann Lee", state: "finished", cause: "Filled in Book a demo" }]);
    expect((await all(a, "note")).map((n) => n.title)).toEqual(["Hello Ann"]);
  });
  test("once each, or again after some days", async () => {
    const t = start(), a = await join(t, "ann"), p = await ann(a), once = await on(t, a, graph([note()])), week = await on(t, a, graph([note()], { again: 7 }));
    for (const ms of [0, DAY, 7 * DAY]) { await pass(t, ms); await happens(t, a, "form.filled", { person: p.id }); await pass(t); }
    expect([(await runs(t, a, once)).length, (await runs(t, a, week)).length]).toEqual([1, 2]);
  });
  test("only the chosen form, and only who matches the filter", async () => {
    const t = start(), a = await join(t, "ann"), p = await ann(a), q = await ann(a, "Bo");
    const id = await on(t, a, graph([note()], { again: 0, trigger: { kind: "happening", what: "form.filled", details: ["f1"], filter: { match: "all", rules: [{ field: "firstName", op: "is", value: "Ann" }, { did: false, what: "invoice.paid" }] } } }));
    await happens(t, a, "form.filled", { person: p.id, about: "f2" }); await happens(t, a, "form.filled", { person: q.id, about: "f1" }); await happens(t, a, "form.filled", { person: p.id, about: "f1" }); await pass(t);
    expect((await runs(t, a, id)).map((r) => r.name)).toEqual(["Ann Lee"]);
    await happens(t, a, "invoice.paid", { person: p.id }); await happens(t, a, "form.filled", { person: p.id, about: "f1" }); await pass(t);
    expect(await runs(t, a, id)).toHaveLength(1);
  });
  test("automations that start each other stop after three", async () => {
    const t = start(), a = await join(t, "ann"), p = await ann(a), flip = (job: string): Step => ({ id: "c", kind: "change", what: "person", values: { jobTitle: job }, next: null });
    const changed = { kind: "happening", what: "person.changed", details: [] } as const;
    const x = await on(t, a, graph([flip("X")], { again: 0, trigger: changed })), y = await on(t, a, graph([flip("Y")], { again: 0, trigger: changed }));
    await t.action(i.crm.change, { ...a.at, kind: "person", list: [{ id: p.id, values: { jobTitle: "start" } }] });
    for (let n = 0; n < 5; n++) await pass(t, MINUTE);
    const n = (await runs(t, a, x)).length + (await runs(t, a, y)).length;
    expect(n).toBeGreaterThanOrEqual(2); expect(n).toBeLessThanOrEqual(6);
    expect(await t.run(async (c) => Math.max(...(await c.db.query("automationRuns").collect()).map((r) => r.chain)))).toBeLessThan(3);
  });
  test("a clock looks at everyone who matches, once each time", async () => {
    const t = start(), a = await join(t, "ann"); for (let n = 0; n < 60; n++) await ann(a, `P${n}`);
    const id = await on(t, a, graph([note()], { again: 0, trigger: { kind: "clock", every: "day", time: "10:00", of: "person", filter: { match: "all", rules: [{ field: "firstName", op: "isnt", value: "P0" }] } } }));
    await pass(t, 59 * MINUTE); expect(await all(a, "note")).toHaveLength(0);
    await pass(t, MINUTE); await pass(t); expect((await a.crm.list("note", { limit: 1 })).total).toBe(59);
    await t.mutation(i.automationClock.due, {}); await pass(t); expect((await a.crm.list("note", { limit: 1 })).total).toBe(59);
    await pass(t, DAY); await pass(t); expect((await a.crm.list("note", { limit: 1 })).total).toBe(118);
    await t.mutation(i.automations.pause, { ...a.at, id });
  });
  test("quiet deals and late invoices start it once", async () => {
    const t = start(), a = await join(t, "ann"), [d] = await a.crm.create("deal", [{ values: { name: "Big" } }]);
    const quiet = await on(t, a, graph([{ id: "t", kind: "task", title: "Move {{deal.name}}", for: "owner", days: 1, next: null }], { again: 0, trigger: { kind: "quiet", days: 2, stages: [], time: "10:00" } }));
    await t.run(async (c) => { const bill = { team: a.team, number: "7", state: "sent" as const, customer: "Acme", email: "pay@x.test", currency: "USD", subtotal: 1, tax: 0, total: 1, at: NOW, asOf: NOW }; await c.db.insert("invoices", { ...bill, invoice: "late", due: "2027-01-10" }); await c.db.insert("invoices", { ...bill, invoice: "old", due: "2026-01-10" }); });
    const bill = await on(t, a, graph([{ id: "t", kind: "tell", title: "Invoice {{trigger.number}} is late", for: a.user, next: null }], { again: 0, trigger: { kind: "overdue", days: 3, time: "10:00" } }));
    for (let n = 0; n < 5; n++) { await pass(t, DAY); await pass(t); }
    expect(await runs(t, a, quiet)).toHaveLength(1); expect((await all(a, "task")).map((x) => [x.title, x.values.owner])).toEqual([["Move Big", a.user]]); expect(d).toBeTruthy();
    expect(await runs(t, a, bill)).toHaveLength(1); expect((await box(t)).map((m) => m.subject)).toEqual(["Invoice 7 is late"]);
  });
  test("another app's message counts once and finds the person by address", async () => {
    const t = start(), a = await join(t, "ann"), p = await ann(a), id = await on(t, a, graph([{ id: "n", kind: "note", title: "{{trigger.plan}}", next: null }], { again: 0, trigger: { kind: "hook" } }));
    const url = new URL((await t.query(i.automations.get, { ...a.at, id })).door!).pathname, say = (body: string, headers = {}) => t.fetch(url, { method: "POST", body, headers });
    const body = JSON.stringify({ customer: { email: "ANN@x.test" }, plan: "Gold", chain: 9, list: [1] });
    expect([(await say(body)).status, (await say(body)).status, (await say("[]")).status, (await t.fetch("/in/automation/aaaaaaaaaaaaaaaaaaaaaaaa", { method: "POST", body })).status]).toEqual([202, 202, 400, 404]); await pass(t);
    expect(await runs(t, a, id)).toMatchObject([{ person: p.id, state: "finished" }]); expect((await all(a, "note"))[0]!.title).toBe("Gold");
    await t.mutation(i.automations.pause, { ...a.at, id }); expect((await say(`{"a":1}`)).status).toBe(404);
  });
});

describe("running", () => {
  const letter = (id: string, next: string | null): Step => ({ id, kind: "email", subject: "Hi {{firstName}}", text: "Hello", next });
  test("consent and the limit are asked at the moment of sending", async () => {
    const t = start(), a = await join(t, "ann"), p = await ann(a); await agree(t, a, "ann@x.test");
    const day = (id: string, next: string): Step => ({ id, kind: "wait", amount: 1, unit: "days", next });
    const id = await on(t, a, graph([letter("a", "b"), day("b", "c"), letter("c", "d"), day("d", "e"), letter("e", "n"), note()], { again: 0, cap: { emails: 2, days: 7 } }));
    await happens(t, a, "form.filled", { person: p.id }); await pass(t); await pass(t, DAY); await pass(t, DAY);
    expect(mail.sent.map((m) => [m.email, m.subject])).toEqual([["ann@x.test", "Hi {{firstName}}"], ["ann@x.test", "Hi {{firstName}}"]]); expect(mail.sent[0]!.texts.firstName).toBe("Ann");
    expect((await runs(t, a, id))[0]).toMatchObject({ state: "stopped", why: expect.stringMatching(/2 emails in 7 days/) });
    const bo = await ann(a, "Bo"); await happens(t, a, "form.filled", { person: bo.id }); await pass(t);
    const r = (await runs(t, a, id))[0]!; expect(mail.sent).toHaveLength(2);
    expect((await t.query(i.automationRuns.get, { ...a.at, id: r.id })).steps[0]).toMatchObject({ state: "skipped", what: "Skipped: they haven’t agreed to email" });
  });
  test("a reply or an unsubscribe stops it, and waiting for a click goes the right way", async () => {
    const t = start(), a = await join(t, "ann"), p = await ann(a), q = await ann(a, "Bo"), r = await ann(a, "Cy");
    const id = await on(t, a, graph([{ id: "h", kind: "hear", what: "email.clicked", days: 3, next: "y", late: "z" }, { ...note("y"), title: "clicked" } as Step, { ...note("z"), title: "late" } as Step]));
    for (const x of [p, q, r]) await happens(t, a, "form.filled", { person: x.id }); await pass(t);
    await happens(t, a, "email.clicked", { person: p.id }); await t.action(i.crm.replied, { ...a.at, id: q.id }); expect(await code(t.action(i.crm.replied, { ...a.at, id: "nobody" }))).toBe("not_found"); await pass(t, HOUR); await pass(t, 3 * DAY);
    const by = Object.fromEntries((await runs(t, a, id)).map((x) => [x.name, [x.state, x.why]]));
    expect(by).toEqual({ "Ann Lee": ["finished", null], "Bo Lee": ["stopped", "They replied"], "Cy Lee": ["finished", null] });
    expect((await all(a, "note")).map((n) => n.title).sort()).toEqual(["clicked", "late"]);
    expect((await t.query(i.automations.get, { ...a.at, id })).counts.h).toMatchObject({ here: 0, done: 2, skipped: 1, ways: { next: 1, late: 1 } });
  });
  test("a web call is signed, escaped, tried again with the same id, then gives up and says why", async () => {
    const t = start(), a = await join(t, "ann"), p = await ann(a), calls: { url: string; h: Record<string, string>; body: string }[] = []; let status = 503;
    vi.stubGlobal("fetch", async (url: string, o: { headers: Record<string, string>; body: string; redirect: string }) => { calls.push({ url, h: o.headers, body: o.body }); expect(o.redirect).toBe("manual"); return new Response("", { status }); });
    const id = await on(t, a, graph([{ id: "c", kind: "call", url: "https://hooks.example.com/x?n={{name}}", data: { who: "{{firstName}}" }, next: "n" }, note()], { again: 0 })), { secret } = await t.query(i.automations.get, { ...a.at, id });
    await happens(t, a, "form.filled", { person: p.id }); await pass(t); expect(calls).toHaveLength(1); expect((await runs(t, a, id))[0]).toMatchObject({ state: "active", why: "hooks.example.com didn’t answer.".replace("didn’t answer", "didn’t accept it (HTTP 503)") });
    for (const ms of [MINUTE, 5 * MINUTE, 30 * MINUTE, 2 * HOUR, 6 * HOUR, DAY]) await pass(t, ms);
    expect(calls).toHaveLength(6); expect(new Set(calls.map((c) => c.h["webhook-id"])).size).toBe(1); expect(calls[0]!.url).toBe("https://hooks.example.com/x?n=Ann%20Lee");
    expect(calls[0]!.h["webhook-signature"]).toBe(await signWebhook(secret!, calls[0]!.h["webhook-id"]!, Number(calls[0]!.h["webhook-timestamp"]), calls[0]!.body)); expect(JSON.parse(calls[0]!.body)).toMatchObject({ data: { who: "Ann" }, person: { email: "ann@x.test" } });
    const [r] = await runs(t, a, id); expect(r).toMatchObject({ state: "failed", why: "hooks.example.com didn’t accept it (HTTP 503)." });
    const m = await join(t, "max", { team: a.team }); expect(await code(t.mutation(i.automationRuns.again, { ...m.at, id: r!.id }))).toBe("forbidden");
    status = 200; await t.mutation(i.automationRuns.again, { ...a.at, id: r!.id }); await pass(t);
    expect((await runs(t, a, id))[0]).toMatchObject({ state: "finished" }); expect(new Set(calls.map((c) => c.h["webhook-id"])).size).toBe(1); expect(await all(a, "note")).toHaveLength(1);
    status = 400; await happens(t, a, "form.filled", { person: p.id }); await pass(t); const [bad] = await runs(t, a, id); expect(bad).toMatchObject({ state: "failed" });
    await t.mutation(i.automationRuns.again, { ...a.at, id: bad!.id, skip: true }); await pass(t); expect((await runs(t, a, id))[0]).toMatchObject({ state: "finished" });
    expect(await t.query(i.automationRuns.counts, { ...a.at, automation: id })).toMatchObject({ inside: 0, started: 2, finished: 2 });
  });
  test("a step that was cut off after it worked doesn't work twice", async () => {
    const t = start(), a = await join(t, "ann"), p = await ann(a), id = await on(t, a, graph([{ id: "t", kind: "task", title: "Call", for: "owner", next: "n" }, note()]));
    const real = a.crm.create.bind(a.crm); let cut = 0;
    a.crm.create = (async (k: never, l: never) => { const made = await real(k, l); if (!cut++) throw new Error("cut off"); return made; }) as never;
    await happens(t, a, "form.filled", { person: p.id }); await pass(t); await pass(t, MINUTE); await pass(t);
    expect((await runs(t, a, id))[0]).toMatchObject({ state: "finished" }); expect(await all(a, "task")).toHaveLength(1); expect(await all(a, "note")).toHaveLength(1);
  });
  test("work that never answers is found by the clock", async () => {
    const t = start(), a = await join(t, "ann"), p = await ann(a), id = await on(t, a, graph([{ id: "w", kind: "wait", amount: 2, unit: "hours", next: "n" }, note()]));
    await happens(t, a, "form.filled", { person: p.id }); await pass(t);
    await t.run(async (c) => { const r = (await c.db.query("automationRuns").first())!; await c.db.patch(r._id, { turn: r.turn + 5 }); }); // the call that was planned won't find it
    await pass(t, 3 * HOUR); expect((await runs(t, a, id))[0]).toMatchObject({ state: "active" });
    await t.mutation(i.automationRuns.tick, {}); await pass(t); expect((await runs(t, a, id))[0]).toMatchObject({ state: "finished" });
  });
  test("a run stays on the version it began with, also through a pause", async () => {
    const t = start(), a = await join(t, "ann"), p = await ann(a), q = await ann(a, "Bo"), w: Step = { id: "w", kind: "wait", amount: 1, unit: "days", next: "n" }, id = await on(t, a, graph([w, { ...note(), title: "one" } as Step]));
    await happens(t, a, "form.filled", { person: p.id }); await pass(t);
    expect(await code(t.mutation(i.automations.save, { ...a.at, id, rev: 1, graph: graph([note()]) }))).toBe("invalid");
    expect(await t.mutation(i.automations.pause, { ...a.at, id })).toEqual({ inside: 1 }); await pass(t, 2 * DAY);
    expect((await runs(t, a, id))[0]).toMatchObject({ state: "held" }); expect(await all(a, "note")).toHaveLength(0);
    await t.mutation(i.automations.save, { ...a.at, id, rev: 1, graph: graph([{ ...note(), title: "two" } as Step]) });
    expect(await code(t.mutation(i.automations.save, { ...a.at, id, rev: 1, graph: graph([note()]) }))).toBe("changed"); expect(await code(t.mutation(i.automations.resume, { ...a.at, id }))).toBe("changed");
    await t.mutation(i.automations.approve, { ...a.at, id, rev: 2 }); await pass(t); await happens(t, a, "form.filled", { person: q.id }); await pass(t);
    expect((await all(a, "note")).map((n) => n.title).sort()).toEqual(["one", "two"]);
  });
  test("someone can be taken out, and a deleted automation leaves nothing", async () => {
    const t = start(), a = await join(t, "ann"), p = await ann(a), b = await join(t, "bob"), id = await on(t, a, graph([{ id: "w", kind: "wait", amount: 1, unit: "days", next: "n" }, note()], { again: 0 }));
    await happens(t, a, "form.filled", { person: p.id }); await pass(t); const [r] = await runs(t, a, id);
    expect(r).toMatchObject({ state: "active", until: expect.any(Number), now: { n: 2, words: "Wait 1 day" } });
    for (const f of [() => t.query(i.automationRuns.get, { ...b.at, id: r!.id }), () => t.mutation(i.automationRuns.stop, { ...b.at, id: r!.id }), () => t.query(i.automations.get, { ...b.at, id }), () => t.mutation(i.automations.remove, { ...b.at, id }), () => t.query(i.automationRuns.list, { ...b.at, automation: id })]) expect(await code(f())).toBe("not_found");
    await t.mutation(i.automationRuns.stop, { ...a.at, id: r!.id }); await pass(t, 2 * DAY); expect((await runs(t, a, id))[0]).toMatchObject({ state: "stopped", why: "Taken out" }); expect(await all(a, "note")).toHaveLength(0);
    await t.mutation(i.automations.remove, { ...a.at, id }); await pass(t, 1000);
    expect(await t.run(async (c) => (await Promise.all((["automations", "automationGraphs", "automationRuns", "automationSteps", "automationSeen", "automationDays", "automationCounts"] as const).map((x) => c.db.query(x).collect()))).flat().length)).toBe(0);
  });
  test("old runs go in pieces, and erasing someone leaves no name", async () => {
    const t = start(), a = await join(t, "ann"), p = await ann(a), id = await on(t, a, graph([note()], { again: 0 }));
    await happens(t, a, "form.filled", { person: p.id }); await pass(t); await t.mutation(i.automationRuns.person, { team: a.team, from: p.id, to: null }); await pass(t);
    expect((await runs(t, a, id))[0]).toMatchObject({ name: "Someone erased", person: null }); expect(await t.run(async (c) => JSON.stringify([...(await c.db.query("automationRuns").collect()), ...(await c.db.query("automationSeen").collect()), ...(await c.db.query("automationSteps").collect())]))).not.toContain(p.id);
    await pass(t, 91 * DAY); await t.mutation(i.automationRuns.sweep, {}); expect(await runs(t, a, id)).toEqual([]);
  });
});

describe("a yes", () => {
  const calls = graph([{ id: "c", kind: "call", url: "https://hooks.example.com/x", data: {}, next: null }]);
  test("a member turns on what stays inside, and asks for what goes out", async () => {
    const t = start(), a = await join(t, "ann"), m = await join(t, "max", { team: a.team }), own = await t.mutation(i.automations.create, { ...m.at, graph: graph([note()]) });
    await t.mutation(i.automations.approve, { ...m.at, id: own.id, rev: 1 });
    const { id } = await t.mutation(i.automations.create, { ...m.at, name: "Out", graph: calls }); expect(await code(t.mutation(i.automations.approve, { ...m.at, id, rev: 1 }))).toBe("forbidden");
    await t.mutation(i.automations.ask, { ...m.at, id, rev: 1, note: "Please" }); expect(await code(t.mutation(i.automations.save, { ...m.at, id, rev: 1, graph: graph([note()]) }))).toBe("invalid");
    expect((await box(t)).map((x) => [x.to, x.subject])).toEqual([["ann@climbos.test", "max asks you to turn on “Out”"]]); expect(await code(t.mutation(i.automations.sendBack, { ...m.at, id, why: "x" }))).toBe("forbidden");
    await t.mutation(i.automations.sendBack, { ...a.at, id, why: "Other address" }); expect(await t.query(i.automations.get, { ...m.at, id })).toMatchObject({ state: "draft", back: { why: "Other address" }, can: { approve: false } });
    await t.mutation(i.automations.save, { ...m.at, id, rev: 1, graph: { ...calls, perDay: 9 } }); await t.mutation(i.automations.ask, { ...m.at, id, rev: 2 });
    expect(await code(t.mutation(i.automations.approve, { ...a.at, id, rev: 1 }))).toBe("changed"); await t.mutation(i.automations.approve, { ...a.at, id, rev: 2 });
    expect(await t.query(i.automations.get, { ...a.at, id })).toMatchObject({ state: "on", version: 1, changed: false, yes: { by: { name: "ann" } } });
    await t.mutation(i.automations.pause, { ...m.at, id }); await t.mutation(i.automations.resume, { ...m.at, id }); // the same version keeps its yes
  });
  test("a connected app can't give the yes, also for an admin", async () => {
    const t = start(), a = await join(t, "ann"), token = "cos_at_x", hash = await sha256(token), { id } = await t.mutation(i.automations.create, { ...a.at, graph: calls });
    await t.run(async (c) => { await c.db.insert("oauthGrants", { hash, kind: "access", user: a.user, team: a.team, scopes: ["crm:read", "crm:write"], client: "x", family: "x", createdAt: NOW, expiresAt: Date.now() + DAY }); });
    expect(await why(t.mutation(i.automations.approve, { token, team: a.team, id, rev: 1 }))).toMatchObject({ code: "forbidden", message: expect.stringMatching(/in climbOS itself/) });
    await t.mutation(i.automations.ask, { token, team: a.team, id, rev: 1 });
  });
  test("what isn't finished or can't send yet stays off", async () => {
    const t = start(), a = await join(t, "ann"), half = await t.mutation(i.automations.create, { ...a.at }), full = await t.mutation(i.automations.create, { ...a.at, graph: graph([{ id: "e", kind: "email", subject: "Hi", text: "x", next: null }]) }), lost = await t.mutation(i.automations.create, { ...a.at, graph: graph([{ id: "s", kind: "segment", put: "in", segment: "nope", next: null }]) });
    mail.off = true;
    expect(await code(t.mutation(i.automations.approve, { ...a.at, id: half.id, rev: 1 }))).toBe("not_ready"); expect(await code(t.mutation(i.automations.approve, { ...a.at, id: full.id, rev: 1 }))).toBe("not_set_up"); expect(await why(t.mutation(i.automations.approve, { ...a.at, id: lost.id, rev: 1 }))).toMatchObject({ message: "This segment isn’t there any more." });
  });
  test("too many in a day pauses it, says so, and an admin starts it again", async () => {
    const t = start(), a = await join(t, "ann"), m = await join(t, "max", { team: a.team }), people = await Promise.all(["A", "B", "C", "D", "E"].map((x) => ann(a, x))), id = await on(t, a, graph([note()], { perDay: 2 }));
    for (const p of people.slice(0, 4)) { await happens(t, a, "form.filled", { person: p.id }); await pass(t); }
    expect(await t.query(i.automations.get, { ...a.at, id })).toMatchObject({ state: "paused", problem: expect.stringMatching(/2 entered today/) }); expect(await all(a, "note")).toHaveLength(2);
    expect((await box(t)).map((x) => [x.to, x.subject])).toEqual([["ann@climbos.test", "climbOS paused the automation “Follow up”"]]);
    expect(await code(t.mutation(i.automations.resume, { ...m.at, id }))).toBe("forbidden"); await t.mutation(i.automations.resume, { ...a.at, id }); await pass(t);
    expect(await all(a, "note")).toHaveLength(3); // the third waited, the fourth came while it was off
    expect(await t.query(i.automations.get, { ...a.at, id })).toMatchObject({ state: "on", problem: null });
  });
});

describe("trying it and starting from a recipe", () => {
  test("a test run tells the whole story and does nothing", async () => {
    const t = start(), a = await join(t, "ann"), p = await ann(a); await agree(t, a, "ann@x.test"); const asked = vi.fn(); vi.stubGlobal("fetch", asked);
    const { id } = await t.mutation(i.automations.create, { ...a.at, graph: graph([
      { id: "w", kind: "wait", amount: 1, unit: "days", next: "e" }, { id: "e", kind: "email", subject: "Hi {{firstName}}", text: "x", next: "c" }, { id: "c", kind: "check", filter: { match: "all", rules: [{ did: true, what: "email.clicked" }] }, yes: null, no: "t" },
      { id: "t", kind: "task", title: "Call {{name}}", for: "owner", next: "u" }, { id: "u", kind: "call", url: "https://hooks.example.com", data: {}, next: "a" }, { id: "a", kind: "add", what: "deal", values: { name: "New" }, next: null },
    ]) });
    const r = await t.action(i.automationSteps.test, { ...a.at, id, person: p.id });
    expect(r.lines.map((l) => [l.n, l.state, l.text])).toEqual([[1, "done", "Starts as if this happened to Ann Lee: Someone filled in a form"], [2, "waited", "Wait 1 day. Skipped in a test."], [3, "done", "Would send “Hi Ann” to ann@x.test"], [4, "done", "Checked Ann Lee: No"], [5, "done", "Would make “Call Ann Lee” for ann"], [6, "done", "Would send to hooks.example.com"], [7, "done", "Would add the deal New"]]);
    expect(r).toMatchObject({ works: true, emails: 1, tasks: 1, calls: 1 }); expect((await t.action(i.automationSteps.test, { ...a.at, id, person: p.id, ways: { c: "yes" } })).lines).toHaveLength(4);
    expect([asked.mock.calls.length, mail.sent.length, (await all(a, "task")).length, (await all(a, "deal")).length, (await t.run(async (c) => await c.db.query("automationRuns").collect())).length]).toEqual([0, 0, 0, 0, 0]);
    expect(await t.query(i.automations.get, { ...a.at, id })).toMatchObject({ tested: { name: "Ann Lee", fresh: true } });
  });
  test("every recipe makes a draft that only lacks what can't be known yet", async () => {
    const t = start(), a = await join(t, "ann"), segment = await t.run(async (c) => (await c.db.insert("segments", { team: a.team, name: "News", kind: "fixed", filter: "{}", tally: {}, watchers: [], next: 9e15, by: a.user, editedBy: a.user, at: NOW })) as string);
    const l = await t.query(i.automationRecipes.list, a.at); expect(l).toHaveLength(10); expect(l[0]!.needs).toEqual([{ id: "forms", has: false }, { id: "sending", has: true }]);
    for (const r of l) {
      const { id } = await t.mutation(i.automationRecipes.use, { ...a.at, recipe: r.id, answers: { form: "f1", segment, stage: "WON", page: "/pricing" } }), g = await t.query(i.automations.get, { ...a.at, id });
      expect([r.id, g.problems.map((p) => p.text)]).toEqual([r.id, r.id === "blank" ? ["Choose what starts it.", "Add a first step."] : []]);
    }
    expect(await code(t.mutation(i.automationRecipes.use, { ...a.at, recipe: "form", answers: {} }))).toBe("invalid"); expect((await t.query(i.automations.list, a.at)).map((x) => x.when)).toContain("Someone joined a segment: News");
  });
  test("segments: in, out, and starting when someone joins", async () => {
    const t = start(), a = await join(t, "ann"), p = await ann(a), segment = (await t.action(i.segments.create, { ...a.at, name: "News", kind: "fixed" })).id as string;
    const joined = await on(t, a, graph([note()], { trigger: { kind: "happening", what: "segment.joined", details: [segment] } })), put = await on(t, a, graph([{ id: "s", kind: "segment", put: "in", segment, next: "w" }, { id: "w", kind: "wait", amount: 1, unit: "hours", next: "o" }, { id: "o", kind: "segment", put: "out", segment, next: null }]));
    await happens(t, a, "form.filled", { person: p.id }); await pass(t); await pass(t);
    expect(await runs(t, a, joined)).toHaveLength(1); expect(await t.query(i.automations.inside, { team: a.team, segment, person: p.id })).toBe(true);
    await pass(t, HOUR); expect(await t.query(i.automations.inside, { team: a.team, segment, person: p.id })).toBe(false); expect((await runs(t, a, put))[0]).toMatchObject({ state: "finished" });
  });
  test("a deleted team takes everything along", async () => {
    const t = start(), a = await join(t, "ann"), p = await ann(a); await on(t, a, graph([note()])); await happens(t, a, "form.filled", { person: p.id }); await pass(t);
    await t.run(async (c) => { for (let n = 0; n < 60; n++) if (!(await eraseNext(c as never, a.team))) break; });
    expect(await t.run(async (c) => (await Promise.all((["automations", "automationGraphs", "automationRuns", "automationSteps", "automationSeen", "automationDays", "automationCounts"] as const).map((x) => c.db.query(x).collect()))).flat().length)).toBe(0);
  });
});
