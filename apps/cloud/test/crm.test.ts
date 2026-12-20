import { memory, standins, type Crm } from "@climbos/crm";
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { Id } from "../convex/_generated/dataModel";
import { internal as i } from "../convex/_generated/api";
import schema from "../convex/schema";
import { codeOf } from "../convex/crm";
import { eraseNext } from "../convex/plugs";
import { b64url, seal, sha256 } from "../convex/lib";

const modules = import.meta.glob("../convex/**/*.ts"), URL_ = "https://crm.test", SECRET = "shh";
beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(Date.UTC(2027, 0, 11, 9)); Object.assign(process.env, { MAIL: "off", SEAL_KEY: b64url(new Uint8Array(32).fill(7)), SITE_URL: "https://climbos.test" }); });
afterEach(() => { standins.clear(); vi.useRealTimers(); });
const start = () => convexTest(schema, modules);
type T = ReturnType<typeof start>;
const why = async (reply: Promise<unknown>) => reply.then(() => ({ code: "ok", message: "" }), (e) => codeOf(e) ?? { code: String(e), message: "" });
const code = async (reply: Promise<unknown>) => (await why(reply)).code;
const settled = (t: T) => t.finishAllScheduledFunctions(vi.runAllTimers);

/** A team with one signed-in person and, unless told otherwise, a CRM of its own. */
async function join(t: T, name: string, o: { team?: Id<"teams">; role?: "owner" | "admin" | "member"; crm?: boolean } = {}) {
  const token = `session-${name}`, hash = await sha256(token), at = Date.now(), url = `${URL_}/${name}`, sealed = o.team || o.crm === false ? "" : "x";
  const made = await t.run(async (c) => {
    const user = await c.db.insert("users", { email: `${name}@climbos.test`, name, staff: false, recovery: [], createdAt: at });
    const { createTeam } = await import("../convex/teams");
    const team = o.team ?? (await createTeam(c, user, `${name}’s team`));
    if (o.team) await c.db.insert("members", { team, user, role: o.role ?? "member", joinedAt: at } as never);
    await c.db.insert("sessions", { hash, user, stage: "full", client: "web", device: "Test", createdAt: at, seenAt: at, expiresAt: at + 9e9 } as never);
    return { user, team };
  });
  const crm = memory();
  if (sealed) { standins.set(url, crm); const key = await seal("key", `crm:${made.team}`); await t.run(async (c) => { await c.db.insert("crms", { team: made.team, url, sealed: key, tail: "key", secret: SECRET, hook: "h", by: made.user, createdAt: at }); }); }
  return { ...made, crm, at: { token, team: made.team } };
}
const history = (t: T, kind?: string) => t.run(async (c) => (await c.db.query("happenings").collect()).filter((h) => !kind || h.kind === kind).map((h) => ({ ...h, data: JSON.parse(h.data) })));
const address = (t: T, email: string) => t.run(async (c) => await c.db.query("addresses").filter((q) => q.eq(q.field("email"), email)).first());
const stop = (t: T, a: { at: { token: string; team: Id<"teams"> } }, email: string) => t.mutation(i.consent.set, { ...a.at, emails: [email], state: "stopped", source: "Asked by phone" });

describe("records", () => {
  test("a new person gets an owner, a place in the history and an address", async () => {
    const t = start(), a = await join(t, "ann"), id = crypto.randomUUID(), args = { ...a.at, kind: "person" as const, list: [{ id, values: { firstName: "Bo", lastName: "Diaz", emails: ["Bo@x.test"] } }] };
    expect(await t.action(i.crm.create, args)).toMatchObject([{ id, title: "Bo Diaz", ownerName: "ann", values: { owner: a.user } }]);
    expect(await t.action(i.crm.create, args)).toHaveLength(1); // sent twice
    expect(await history(t)).toMatchObject([{ kind: "person.added", person: id, by: a.user, email: "bo@x.test" }]);
    expect(await address(t, "bo@x.test")).toMatchObject({ state: "unknown", person: id, source: "Added by ann" });
    expect(await t.action(i.crm.get, { ...a.at, kind: "person", id })).toMatchObject({ item: { title: "Bo Diaz" }, consent: [{ email: "bo@x.test", state: "unknown" }] });
    expect(await t.action(i.crm.search, { ...a.at, text: "diaz" })).toEqual([{ kind: "person", id, title: "Bo Diaz", note: "bo@x.test" }]);
  });
  test("another team, an outsider's id as owner, and bad values are refused", async () => {
    const t = start(), a = await join(t, "ann"), b = await join(t, "bob"), [p] = await a.crm.create("person", [{ values: { firstName: "Bo" } }]);
    expect(await code(t.action(i.crm.list, { token: b.at.token, team: a.team, kind: "person" }))).toBe("not_found");
    expect(await code(t.action(i.crm.get, { ...b.at, kind: "person", id: p!.id }))).toBe("not_found");
    expect((await why(t.action(i.crm.change, { ...a.at, kind: "person", list: [{ id: p!.id, values: { owner: b.user } }] }))).message).toMatch(/isn’t someone in the team/);
    expect((await why(t.action(i.crm.change, { ...a.at, kind: "person", list: [{ id: p!.id, values: { emails: ["nope"] } }] }))).message).toMatch(/isn’t an email/);
    expect(await code(t.action(i.crm.list, { ...a.at, kind: "person", query: { filter: { match: "all", rules: [{ field: "createdAt", op: "before", value: "never" }] } } }))).toBe("invalid");
    expect(await code(t.action(i.crm.list, { ...a.at, kind: "person", query: { filter: { match: "all", rules: [{ field: "firstName", op: "more", value: 3 }] } } }))).toBe("invalid");
    expect(await code(t.action(i.crm.change, { ...a.at, kind: "person", list: Array.from({ length: 501 }, (_, n) => ({ id: `x${n}`, values: {} })) }))).toBe("invalid");
  });
  test("a bulk change can be undone, except where someone changed it since", async () => {
    const t = start(), a = await join(t, "ann"), made = await a.crm.create("person", Array.from({ length: 40 }, (_, n) => ({ values: { firstName: `P${n}`, jobTitle: `Old ${n}` } })));
    const r = await t.action(i.crm.change, { ...a.at, kind: "person", list: [...made.map((p) => ({ id: p.id, values: { jobTitle: "New" } })), { id: "gone", values: { jobTitle: "New" } }] });
    expect([r.items.length, r.undo.length, r.failed]).toEqual([40, 40, [{ id: "gone", why: "That record isn’t there any more." }]]);
    await a.crm.change("person", [{ id: made[3]!.id, values: { jobTitle: "Newer" } }]);
    expect(await t.action(i.crm.undo, { ...a.at, kind: "person", undo: r.undo })).toEqual({ changed: 39, kept: 1, failed: [] });
    expect((await a.crm.get("person", [made[2]!.id, made[3]!.id])).map((p) => p.values.jobTitle)).toEqual(["Old 2", "Newer"]);
    expect((await history(t, "person.changed"))[0]).toMatchObject({ title: "Changed Job title", by: a.user, data: { changes: [{ label: "Job title", from: "Old 0", to: "New" }] } });
  });
  test("one bad record in a piece doesn't stop the others", async () => {
    const t = start(), a = await join(t, "ann"), made = await a.crm.create("person", ["a", "b", "c"].map((n) => ({ values: { firstName: n, emails: [`${n}@x.test`] } })));
    const r = await t.action(i.crm.change, { ...a.at, kind: "person", list: [{ id: made[0]!.id, values: { emails: ["b@x.test"] } }, { id: made[2]!.id, values: { emails: ["d@x.test"] } }] });
    expect(r.failed).toMatchObject([{ id: made[0]!.id, why: expect.stringMatching(/already exists/) }]);
    expect((await a.crm.get("person", [made[2]!.id]))[0]!.values.emails).toEqual(["d@x.test"]);
    expect(await address(t, "d@x.test")).toMatchObject({ person: made[2]!.id });
  });
  test("a deal's move, a finished task, totals and the bin", async () => {
    const t = start(), a = await join(t, "ann"), [c] = await t.action(i.crm.create, { ...a.at, kind: "company", list: [{ values: { name: "Acme" } }] });
    const [d] = await t.action(i.crm.create, { ...a.at, kind: "deal", list: [{ values: { name: "Big", company: c!.id, amount: { amount: 500, currency: "USD" } } }] }), [k] = await t.action(i.crm.create, { ...a.at, kind: "task", list: [{ values: { title: "Call" }, about: [{ kind: "deal", id: d!.id }] }] });
    await t.action(i.crm.change, { ...a.at, kind: "deal", list: [{ id: d!.id, values: { stage: "PROPOSAL", name: "Bigger" } }] });
    await t.action(i.crm.change, { ...a.at, kind: "task", list: [{ id: k!.id, values: { status: "DONE" } }] });
    expect(await history(t, "deal.moved")).toMatchObject([{ title: "Moved Bigger from New to Proposal", about: "PROPOSAL", deal: d!.id, company: c!.id, data: { from: "NEW", to: "PROPOSAL" } }]);
    expect(await history(t, "deal.changed")).toMatchObject([{ title: "Changed Name" }]);
    expect(await history(t, "task.done")).toMatchObject([{ deal: d!.id, title: "Finished Call" }]);
    expect(await t.action(i.crm.totals, { ...a.at, kind: "deal", by: "stage", sum: "amount" })).toEqual([{ value: "PROPOSAL", count: 1, sum: 500 }]);
    expect(await t.action(i.crm.remove, { ...a.at, kind: "deal", ids: [d!.id] })).toEqual({ removed: 1 });
    expect((await t.action(i.crm.list, { ...a.at, kind: "deal", query: { deleted: true } })).total).toBe(1);
    expect(await t.action(i.crm.restore, { ...a.at, kind: "deal", ids: [d!.id] })).toEqual({ restored: 1 });
    expect(await history(t, "record.removed")).toMatchObject([{ deal: d!.id }]);
  });
  test("erasing is for admins, takes everything, and remembers who asked to stop", async () => {
    const t = start(), a = await join(t, "ann"), m = await join(t, "mo", { team: a.team });
    const [p, q] = await t.action(i.crm.create, { ...a.at, kind: "person", list: [{ values: { firstName: "Bo", emails: ["bo@x.test", "bo2@x.test"] } }, { values: { firstName: "Al", emails: ["al@x.test"] } }] });
    const [d] = await t.action(i.crm.create, { ...a.at, kind: "deal", list: [{ values: { name: "Big", person: p!.id } }] });
    await stop(t, a, "bo@x.test");
    await t.action(i.crm.remove, { ...a.at, kind: "person", ids: [p!.id] });
    expect(await code(t.action(i.crm.erase, { ...m.at, kind: "person", ids: [p!.id] }))).toBe("forbidden");
    await t.action(i.crm.erase, { ...a.at, kind: "person", ids: [p!.id] }); await settled(t);
    expect(a.crm.rows.has(p!.id)).toBe(false);
    const left = await history(t);
    expect(left.filter((h) => h.person === p!.id || h.email?.startsWith("bo"))).toEqual([]);
    expect(left.find((h) => h.deal === d!.id && h.kind === "deal.added")).toBeTruthy();
    expect(left.some((h) => h.person === q!.id)).toBe(true);
    const kept = await address(t, "bo@x.test");
    expect([kept?.state, kept?.person, await address(t, "bo2@x.test")]).toEqual(["stopped", undefined, null]);
  });
  test("export runs through the pages and can't start a formula", async () => {
    const t = start(), a = await join(t, "ann");
    await a.crm.create("person", Array.from({ length: 230 }, (_, n) => ({ values: { firstName: n ? `P${n}` : "=cmd()", owner: a.user } })));
    const one = await t.action(i.crm.exportPiece, { ...a.at, kind: "person", columns: ["firstName", "owner"], sort: { field: "firstName", down: false } }), two = await t.action(i.crm.exportPiece, { ...a.at, kind: "person", columns: ["firstName", "owner"], sort: { field: "firstName", down: false }, cursor: one.next! });
    expect([one.count, two.count, two.next]).toEqual([200, 30, null]);
    expect(one.csv.split("\r\n").slice(0, 2)).toEqual(["First name,Owner", "'=cmd(),ann"]);
    expect((one.csv + two.csv).trim().split("\r\n")).toHaveLength(231);
  });
});

describe("form answers, meetings and invoices follow the person", () => {
  const kept = async (t: T, a: { team: Id<"teams">; user: Id<"users"> }, people: string[]) => await t.run(async (c) => {
    const { team } = a, at = Date.now(), form = await c.db.insert("forms", { team, form: "f1", title: "Contact", on: false, questions: "[]", matches: [], matched: true, from: at, since: at, seenTo: at, by: a.user });
    for (const person of people) {
      await c.db.insert("answers", { team, form, answer: `a-${person}`, at, body: "{\"why\":\"private\"}", state: "done", name: "Bo", email: "bo@x.test", person, filled: [], skipped: [], version: 1, tries: 0 });
      await c.db.insert("meetings", { team, booking: `b-${person}`, reference: "R", type: "Call", minutes: 30, startsAt: at, endsAt: at, state: "booked", name: "Bo", email: "bo@x.test", zone: "UTC", place: "", rsvp: "", answers: "[]", person, moves: 0, todo: [], asOf: at, createdAt: at, tries: 0 });
      await c.db.insert("invoices", { team, invoice: `i-${person}`, number: "1", state: "sent", customer: "Bo", email: "bo@x.test", person, currency: "USD", subtotal: 1, tax: 0, total: 1, due: "2027-02-01", at, asOf: at });
    }
  });
  const linked = (t: T) => t.run(async (c) => ({ answers: await c.db.query("answers").collect(), meetings: await c.db.query("meetings").collect(), invoices: await c.db.query("invoices").collect() }));
  const three = (a: Awaited<ReturnType<typeof join>>) => ["Bo", "B", "Bob"].map((firstName) => ({ id: crypto.randomUUID(), values: { firstName, emails: [`${firstName.toLowerCase()}@${a.user}.test`] } }));
  test("when people are merged", async () => {
    const t = start(), a = await join(t, "ann"), [x, y, z] = await a.crm.create("person", three(a));
    await kept(t, a, [x!.id, y!.id, z!.id]);
    await t.action(i.crm.merge, { ...a.at, kind: "person", keep: x!.id, others: [y!.id, z!.id] }); await settled(t);
    const l = await linked(t);
    for (const rows of [l.answers, l.meetings, l.invoices]) expect(rows.map((r) => r.person)).toEqual([x!.id, x!.id, x!.id]);
  });
  test("when a person is erased, and only theirs", async () => {
    const t = start(), a = await join(t, "ann"), [x, y, z] = await a.crm.create("person", three(a));
    await kept(t, a, [x!.id, y!.id, z!.id]);
    await t.action(i.crm.erase, { ...a.at, kind: "person", ids: [x!.id, y!.id] }); await settled(t);
    const l = await linked(t);
    expect(l.meetings.map((m) => m.person)).toEqual([z!.id]);
    expect(l.invoices.map((m) => m.person)).toEqual([undefined, undefined, z!.id]);
    expect(l.answers.map((r) => [r.person, r.body.includes("private")])).toEqual([[undefined, false], [undefined, false], [z!.id, true]]);
  });
});

test("own fields and stages are for admins, and a stage in use stays", async () => {
  const t = start(), a = await join(t, "ann"), m = await join(t, "mo", { team: a.team });
  const add = { kind: "person" as const, label: "Plan", type: "choice" as const, choices: [{ label: "Free" }, { label: "2 seats" }] };
  expect(await code(t.action(i.crm.addField, { ...m.at, ...add }))).toBe("forbidden");
  const f = await t.action(i.crm.addField, { ...a.at, ...add });
  expect(f.choices).toEqual([{ value: "FREE", label: "Free", color: "gray" }, { value: "_2_SEATS", label: "2 seats", color: "gray" }]);
  expect(await code(t.action(i.crm.addField, { ...a.at, ...add }))).toBe("invalid");
  expect((await t.action(i.crm.changeField, { ...a.at, kind: "person", key: f.key, label: "Tier" })).label).toBe("Tier");
  await t.action(i.crm.removeField, { ...a.at, kind: "person", key: f.key });
  expect(await code(t.action(i.crm.removeField, { ...a.at, kind: "person", key: "jobTitle" }))).toBe("invalid");
  await a.crm.create("deal", [{ values: { name: "Big", stage: "MEETING" } }]);
  const stages = (await t.action(i.crm.fields, { ...a.at, kind: "deal" })).find((x) => x.key === "stage")!.choices!;
  expect((await why(t.action(i.crm.changeField, { ...a.at, kind: "deal", key: "stage", choices: stages.filter((s) => s.value !== "MEETING") }))).message).toBe("1 record is still in Meeting. Move it first.");
  expect((await t.action(i.crm.changeField, { ...a.at, kind: "deal", key: "stage", choices: [...stages.filter((s) => s.value !== "PROPOSAL"), { label: "Won" }] })).choices!.map((c) => c.value)).toEqual(["NEW", "SCREENING", "MEETING", "CUSTOMER", "WON"]);
});

test("views are private until shared, and only their maker or an admin changes them", async () => {
  const t = start(), a = await join(t, "ann"), m = await join(t, "mo", { team: a.team }), b = await join(t, "bob"), filter = { match: "all", rules: [{ field: "jobTitle", op: "has", value: "sales" }] };
  const id = await t.mutation(i.views.save, { ...a.at, kind: "person", name: "Sales", filter, columns: ["firstName"] });
  expect(await t.query(i.views.list, { ...m.at, kind: "person" })).toEqual([]);
  expect(await code(t.mutation(i.views.save, { ...m.at, id, name: "Mine" }))).toBe("not_found");
  await t.mutation(i.views.save, { ...a.at, id, shared: true });
  expect(await t.query(i.views.list, { ...m.at, kind: "person" })).toMatchObject([{ name: "Sales", filter, mine: false, canChange: false }]);
  expect(await code(t.mutation(i.views.remove, { ...m.at, id }))).toBe("forbidden");
  expect(await code(t.mutation(i.views.remove, { ...b.at, id }))).toBe("not_found");
  await t.mutation(i.views.remove, { ...a.at, id });
});

describe("what the CRM tells us", () => {
  async function tell(t: T, team: string, body: object, o: { secret?: string; at?: number } = {}) {
    const text = JSON.stringify(body), stamp = String(o.at ?? Date.now()), enc = new TextEncoder(), key = await crypto.subtle.importKey("raw", enc.encode(o.secret ?? SECRET), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
    const sig = [...new Uint8Array(await crypto.subtle.sign("HMAC", key, enc.encode(`${stamp}:${text}`)))].map((b) => b.toString(16).padStart(2, "0")).join("");
    return (await t.fetch(`/in/crm/${team}`, { method: "POST", body: text, headers: { "X-Twenty-Webhook-Signature": sig, "X-Twenty-Webhook-Timestamp": stamp } })).status;
  }
  const event = (name: string, id: string, updatedFields?: string[], ms = 0) => ({ eventName: name, record: { id }, updatedFields, eventDate: new Date(Date.now() + ms).toISOString() });
  test("only signed, fresh messages for that team count", async () => {
    const t = start(), a = await join(t, "ann"), [p] = await a.crm.create("person", [{ values: { firstName: "Bo", emails: ["bo@x.test"] } }]), e = event("person.created", p!.id);
    expect([await tell(t, a.team, e, { secret: "wrong" }), await tell(t, a.team, e, { at: Date.now() - 6 * 60_000 }), await tell(t, "nothing", e), (await t.fetch(`/in/crm/${a.team}`, { method: "POST", body: "{}" })).status]).toEqual([401, 401, 401, 401]);
    expect([await tell(t, a.team, e), await tell(t, a.team, e)]).toEqual([200, 200]); await settled(t);
    expect(await history(t)).toMatchObject([{ kind: "person.added", title: "Added Bo", data: { inCrm: true } }]);
    expect(await address(t, "bo@x.test")).toMatchObject({ state: "unknown", source: "Added in the CRM" });
  });
  test("climbOS's own changes aren't written twice, and someone else's are", async () => {
    const t = start(), a = await join(t, "ann"), [d] = await t.action(i.crm.create, { ...a.at, kind: "deal", list: [{ values: { name: "Big" } }] });
    await t.action(i.crm.change, { ...a.at, kind: "deal", list: [{ id: d!.id, values: { stage: "MEETING" } }] });
    await tell(t, a.team, event("opportunity.created", d!.id));
    const own = event("opportunity.updated", d!.id, ["stage", "updatedBy", "position"], 5);
    await tell(t, a.team, own); await tell(t, a.team, own); await settled(t);
    expect((await history(t)).map((h) => h.kind)).toEqual(["deal.added", "deal.moved"]);
    vi.setSystemTime(Date.now() + 30_000);
    await a.crm.change("deal", [{ id: d!.id, values: { stage: "CUSTOMER" } }]);
    const theirs = event("opportunity.updated", d!.id, ["stage"]);
    await tell(t, a.team, theirs); await tell(t, a.team, theirs); await settled(t);
    expect((await history(t, "deal.moved")).slice(1)).toMatchObject([{ title: "Moved Big from Meeting to Customer", data: { from: "MEETING", to: "CUSTOMER", inCrm: true } }]);
    await tell(t, a.team, event("opportunity.updated", d!.id, ["updatedAt", "searchVector"], 9)); await settled(t);
    expect(await history(t)).toHaveLength(3);
  });
  test("waits for a CRM that is down", async () => {
    const t = start(), a = await join(t, "ann"), [p] = await a.crm.create("person", [{ values: { firstName: "Bo" } }]), url = `${URL_}/ann`;
    const { CrmError } = await import("@climbos/crm");
    standins.set(url, { ...a.crm, fields: async () => { throw new CrmError("offline", "Down."); } } as Crm);
    await tell(t, a.team, event("person.created", p!.id)); await settled(t).catch(() => null);
    expect(await history(t)).toHaveLength(0);
    standins.set(url, a.crm);
    vi.setSystemTime(Date.now() + 5 * 60_000);
    await t.mutation(i.crmSync.tick, {}); await settled(t);
    expect(await history(t)).toHaveLength(1);
  });
});

describe("duplicates", () => {
  test("are found, kept apart when told, and merged with consent and history", async () => {
    const t = start(), a = await join(t, "ann"), [c] = await a.crm.create("company", [{ values: { name: "Acme" } }]);
    const make = (firstName: string, emails: string[], more = {}) => ({ values: { firstName, lastName: "Diaz", emails, ...more } });
    const [x, y, z] = await t.action(i.crm.create, { ...a.at, kind: "person", list: [make("Bo", ["bo@x.test"], { phones: ["+88017110000"] }), make("B", ["b@x.test", "bo@x.test"]), make("Bob", ["bob@x.test"], { phones: ["88017110000"], jobTitle: "CFO" }), make("Al", ["al1@x.test"], { company: c!.id }), make("al", ["al2@x.test"], { company: c!.id })] });
    await a.crm.create("person", Array.from({ length: 250 }, (_, n) => ({ values: { firstName: `P${n}`, phones: ["55555555"] } }))); // a switchboard
    await t.mutation(i.crmSync.look, { ...a.at, kind: "person" }); await settled(t);
    expect(await t.query(i.crmSync.lookOf, { ...a.at, kind: "person" })).toMatchObject({ status: "finished", done: 255, total: 255, groups: 2 });
    const { groups } = await t.action(i.crmSync.duplicates, { ...a.at, kind: "person" }), three = groups.find((g) => g.items.length === 3)!, two = groups.find((g) => g.items.length === 2)!;
    expect([three.why.sort(), two.why]).toEqual([["Same email address", "Same phone number"], ["Same name"]]);
    await t.mutation(i.crmSync.notSame, { ...a.at, group: two.id, apart: true });
    await stop(t, a, "bob@x.test");
    await t.mutation(i.consent.set, { ...a.at, emails: ["bo@x.test"], state: "agreed", source: "Form" });
    const kept = await t.action(i.crm.merge, { ...a.at, kind: "person", keep: x!.id, others: [y!.id, z!.id], values: { firstName: "Robert" } }); await settled(t);
    expect(kept).toMatchObject({ id: x!.id, values: { firstName: "Robert", jobTitle: "CFO" } });
    expect((await Promise.all(["bo@x.test", "b@x.test", "bob@x.test"].map((e) => address(t, e)))).map((r) => [r!.state, r!.person])).toEqual([["stopped", x!.id], ["stopped", x!.id], ["stopped", x!.id]]);
    expect((await history(t)).filter((h) => h.person === y!.id || h.person === z!.id)).toEqual([]);
    expect(await history(t, "record.merged")).toMatchObject([{ person: x!.id, data: { from: [{ id: y!.id }, { id: z!.id }] } }]);
    vi.setSystemTime(Date.now() + 60_000);
    await t.mutation(i.crmSync.look, { ...a.at, kind: "person" }); await settled(t);
    expect((await t.action(i.crmSync.duplicates, { ...a.at, kind: "person" })).groups).toEqual([]);
    expect(await t.run(async (q) => [(await q.db.query("crmKeys").collect()).length, (await q.db.query("crmLooks").collect()).length])).toEqual([0, 1]);
  });
  test("agreeing stays with its own address", async () => {
    const t = start(), a = await join(t, "ann"), [x, y] = await t.action(i.crm.create, { ...a.at, kind: "person", list: [{ values: { firstName: "Bo", emails: ["bo@x.test"] } }, { values: { firstName: "B", emails: ["b@x.test"] } }] });
    await t.mutation(i.consent.set, { ...a.at, emails: ["b@x.test"], state: "agreed", source: "Form" });
    await t.action(i.crm.merge, { ...a.at, kind: "person", keep: x!.id, others: [y!.id] });
    expect([(await address(t, "bo@x.test"))!.state, (await address(t, "b@x.test"))!.state]).toEqual(["unknown", "agreed"]);
  });
  test("another team's groups are out of reach", async () => {
    const t = start(), a = await join(t, "ann"), b = await join(t, "bob");
    await a.crm.create("company", [{ values: { name: "Acme" } }, { values: { name: "ACME." } }]);
    await t.mutation(i.crmSync.look, { ...a.at, kind: "company" }); await settled(t);
    const [g] = (await t.action(i.crmSync.duplicates, { ...a.at, kind: "company" })).groups;
    expect(g!.why).toEqual(["Same name"]);
    expect(await code(t.mutation(i.crmSync.notSame, { ...b.at, group: g!.id, apart: true }))).toBe("not_found");
    expect(await t.query(i.crmSync.lookOf, { ...b.at, kind: "company" })).toBeNull();
  });
});

describe("import", () => {
  const COLUMNS = ["First name", "Last name", "Email", "Company", "Job title"], MATCH = ["firstName", "lastName", "emails", "company", "jobTitle"];
  async function load(t: T, a: { at: { token: string; team: Id<"teams"> } }, rows: string[][]) {
    const id = await t.mutation(i.imports.create, { ...a.at, kind: "person", name: "fair.csv", columns: COLUMNS, total: rows.length });
    for (let n = 0; n < rows.length; n += 500) await t.mutation(i.imports.addRows, { ...a.at, import: id, from: n, rows: rows.slice(n, n + 500) });
    return id;
  }
  const people = (n: number) => Array.from({ length: n }, (_, k) => [`P${k}`, "Lee", `p${k}@x.test`, k % 2 ? "Acme" : "", "Buyer"]);
  const get = (t: T, a: { at: { token: string; team: Id<"teams"> } }, id: Id<"imports">) => t.query(i.imports.get, { ...a.at, import: id });
  test("checks, fills in what is empty, and undoes it", async () => {
    const t = start(), a = await join(t, "ann"), b = await join(t, "bob"), [old, none] = await a.crm.create("person", [{ values: { firstName: "Zed", emails: ["p1@x.test"] } }, { values: { firstName: "P2", lastName: "Lee", jobTitle: "Chief", emails: ["p2@x.test"] } }]);
    const rows = [...people(120), ["Bad", "", "not an address", "", ""], ["Again", "", "P5@x.test", "", ""], ["", "", "", "Nobody Ltd", ""]], id = await load(t, a, rows);
    expect(await t.mutation(i.imports.addRows, { ...a.at, import: id, from: 0, rows: rows.slice(0, 5) })).toEqual({ loaded: 123 });
    expect(await code(t.query(i.imports.get, { ...b.at, import: id }))).toBe("not_found");
    expect((await t.action(i.imports.suggest, { ...a.at, import: id })).matching).toEqual(MATCH);
    expect(await code(t.action(i.imports.match, { ...a.at, import: id, matching: ["firstName", "firstName", null, null, null] }))).toBe("invalid");
    expect(await code(t.mutation(i.imports.start, { ...a.at, import: id, mode: "fill" }))).toBe("invalid");
    await t.action(i.imports.match, { ...a.at, import: id, matching: MATCH }); await settled(t);
    expect(await get(t, a, id)).toMatchObject({ status: "ready", counts: { fresh: 118, known: 2, repeated: 1, bad: 2 } });
    expect((await t.query(i.imports.rows, { ...a.at, import: id, state: "repeated" })).rows).toMatchObject([{ n: 121, why: "The same as row 6." }]);
    await t.run(async (c) => { await c.db.insert("addresses", { team: a.team, email: "p7@x.test", state: "stopped", source: "Link", at: 1, without: [], token: "t" }); });
    const own = await t.run(async (c) => { const m = (await c.db.query("members").collect()).find((x) => x.team === a.at.team)!; await c.db.patch(m._id, { role: "member" }); return m; });
    expect(await code(t.mutation(i.imports.start, { ...a.at, import: id, mode: "fill", agreed: "Signed up at our booth" }))).toBe("forbidden");
    await t.run(async (c) => { await c.db.patch(own._id, { role: own.role }); });
    await t.mutation(i.imports.start, { ...a.at, import: id, mode: "fill", agreed: "Signed up at our booth" }); await settled(t);
    expect(await get(t, a, id)).toMatchObject({ status: "finished", counts: { added: 118, changed: 1, same: 1, failed: 0 } });
    expect(await a.crm.get("person", [old!.id, none!.id])).toMatchObject([{ values: { firstName: "Zed", lastName: "Lee", jobTitle: "Buyer", company: { title: "Acme" } } }, { values: { jobTitle: "Chief" } }]);
    expect((await a.crm.list("company")).total).toBe(1);
    expect((await address(t, "p3@x.test"))).toMatchObject({ state: "agreed", source: "Signed up at our booth (imported from fair.csv)" });
    expect((await address(t, "p7@x.test"))!.state).toBe("stopped");
    expect((await t.query(i.imports.failed, { ...a.at, import: id })).csv.split("\r\n").slice(0, 2)).toEqual(["First name,Last name,Email,Company,Job title,Why it wasn’t imported", "Bad,,not an address,,,Email: “not an address” isn’t an email address."]);
    const brought = await t.query(i.imports.records, { ...a.at, import: id });
    expect([brought.ids.length, new Set(brought.ids).size, brought.ids.includes(old!.id), brought.next]).toEqual([120, 120, true, null]);
    expect(await code(t.query(i.imports.records, { ...b.at, import: id }))).toBe("not_found");
    // Someone works on one of them, then it is undone.
    await a.crm.change("person", [{ id: old!.id, values: { jobTitle: "Boss" } }]);
    await t.mutation(i.imports.control, { ...a.at, import: id, command: "undo" }); await settled(t);
    expect(await get(t, a, id)).toMatchObject({ status: "undone", undoUntil: null, counts: { undone: 119, kept: 1 } });
    expect((await t.query(i.imports.records, { ...a.at, import: id })).ids).not.toContain(old!.id);
    expect(await a.crm.get("person", [old!.id])).toMatchObject([{ values: { firstName: "Zed", lastName: null, jobTitle: "Boss", company: null } }]);
    expect([(await a.crm.list("person")).total, (await a.crm.list("company")).total]).toEqual([2, 0]);
    expect([(await address(t, "p3@x.test"))!.state, (await address(t, "p7@x.test"))!.state]).toEqual(["unknown", "stopped"]);
  });
  test("pauses and goes on, waits out a CRM that is down, and never adds a row twice", async () => {
    const t = start(), a = await join(t, "ann"), id = await load(t, a, people(130)), { CrmError } = await import("@climbos/crm");
    await t.action(i.imports.match, { ...a.at, import: id, matching: MATCH }); await settled(t);
    let calls = 0;
    // The second piece is written, but the answer gets lost.
    standins.set(`${URL_}/ann`, { ...a.crm, create: async (k, l) => { const r = await a.crm.create(k, l); if (k === "person" && ++calls === 2) throw new CrmError("offline", "Lost."); return r; } } as Crm);
    await t.mutation(i.imports.start, { ...a.at, import: id, mode: "skip" });
    await t.mutation(i.imports.control, { ...a.at, import: id, command: "pause" }); await settled(t);
    expect(await get(t, a, id)).toMatchObject({ status: "paused", counts: { added: 0 } });
    await t.mutation(i.imports.control, { ...a.at, import: id, command: "resume" }); await settled(t);
    expect(await get(t, a, id)).toMatchObject({ status: "finished", counts: { added: 130, failed: 0, skipped: 0 }, problem: null });
    expect([(await a.crm.list("person")).total, (await a.crm.list("company")).total]).toEqual([130, 1]);
    expect((await address(t, "p3@x.test"))).toMatchObject({ state: "unknown", source: "Imported from fair.csv" });
  });
  test("gives up after five tries, says why, and can be resumed", async () => {
    const t = start(), a = await join(t, "ann"), id = await load(t, a, people(10)), { CrmError } = await import("@climbos/crm"), url = `${URL_}/ann`;
    standins.set(url, { ...a.crm, find: async () => { throw new CrmError("offline", "The CRM didn’t answer."); } } as Crm);
    await t.action(i.imports.match, { ...a.at, import: id, matching: MATCH }); await settled(t);
    expect(await get(t, a, id)).toMatchObject({ status: "paused", doing: "check", problem: "The CRM didn’t answer." });
    standins.set(url, a.crm);
    await t.mutation(i.imports.control, { ...a.at, import: id, command: "resume" }); await settled(t);
    expect(await get(t, a, id)).toMatchObject({ status: "ready", counts: { fresh: 10 } });
  });
  test("replace puts new addresses first and loses none; a short list can be asked about first and starts by itself", async () => {
    const t = start(), a = await join(t, "ann"), [p] = await a.crm.create("person", [{ values: { firstName: "Bo", jobTitle: "Old", emails: ["old@x.test", "bo@x.test"] } }]);
    const columns = ["Name", "Email", "Job title"], rows = [["Robert Diaz", "bo@x.test", "New"], ["New One", "n@x.test", ""]], seen = await t.action(i.imports.preview, { ...a.at, kind: "person", columns, rows });
    expect(seen).toMatchObject({ fresh: 1, known: 1, repeated: 0, bad: 0, matching: ["name", "emails", "jobTitle"] });
    const id = await t.mutation(i.imports.create, { ...a.at, kind: "person", name: "list", columns, total: 2, auto: { matching: seen.matching, mode: "replace" } });
    await t.mutation(i.imports.addRows, { ...a.at, import: id, from: 0, rows }); await settled(t);
    expect(await get(t, a, id)).toMatchObject({ status: "finished", counts: { added: 1, changed: 1 } });
    expect((await a.crm.get("person", [p!.id]))[0]!.values).toMatchObject({ firstName: "Robert", lastName: "Diaz", jobTitle: "New", emails: ["bo@x.test", "old@x.test"] });
  });
  test("the rows go after 30 days, and everything goes with the team", async () => {
    const t = start(), a = await join(t, "ann"), id = await load(t, a, people(3));
    await t.action(i.imports.match, { ...a.at, import: id, matching: MATCH }); await settled(t);
    await t.mutation(i.imports.start, { ...a.at, import: id, mode: "skip" }); await settled(t);
    vi.setSystemTime(Date.now() + 31 * 86_400_000);
    await t.mutation(i.imports.eraseOld, {}); await settled(t);
    expect(await t.run(async (c) => (await c.db.query("importRows").collect()).length)).toBe(0);
    expect((await t.run(async (c) => await c.db.get(id)))).toMatchObject({ cleared: true });
    await load(t, a, people(2));
    while (await t.run(async (c) => await eraseNext(c, a.team)));
    expect(await t.run(async (c) => (await Promise.all((["imports", "importRows", "importMade", "crmWrites", "crmHeard", "happenings", "addresses", "crms"] as const).map(async (x) => (await c.db.query(x).collect()).length))).reduce((x, y) => x + y))).toBe(0);
  });
});
