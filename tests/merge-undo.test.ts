// Undo for merges in a workspace (migration 20261220120000): the merge log, undo with links and
// deleted rows restored, changes made since the merge kept, consent never raised, chains, the
// 30 days, who may undo, and what syncs to the team's other Macs.
import { beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { as, createUser, freshDatabase, joinTeam } from "./db";

let db: PGlite;
let owner: string;
let member: string;
let outsider: string;
let ws: string;

type Who = { userId?: string; role?: "service_role" };
const svc: Who = { role: "service_role" };
const q = async <T = Record<string, unknown>>(who: Who, sql: string, params: unknown[] = []) => as(db, who, async (tx) => (await tx.query<T>(sql, params)).rows);
const one = async <T = Record<string, unknown>>(who: Who, sql: string, params: unknown[] = []) => (await q<T>(who, sql, params))[0]!;
const id = async (sql: string, params: unknown[] = []) => (await one<{ id: string }>(svc, sql, params)).id;
const insert = (table: string, fields: Record<string, unknown>) => {
  const cols = Object.keys(fields);
  return id(
    `insert into public.${table} (workspace_id, ${cols.join(", ")}) values ($1, ${cols.map((_, i) => `$${i + 2}`).join(", ")}) returning id`,
    [ws, ...cols.map((c) => (typeof fields[c] === "object" && fields[c] !== null ? JSON.stringify(fields[c]) : fields[c]))],
  );
};
type Log = { id: string; kind: string; keep_id: string; keep_name: string; merged_ids: string[]; merged_names: string[]; moved: Record<string, number>; merged_by: string; undone_at: string | null; snapshot: unknown };
const logFor = (keep: string) => one<Log>(svc, "select * from public.merge_log where keep_id = $1 order by merged_at desc limit 1", [keep]);
type Undo = { restored: number; links_back: Record<string, number>; rows_back: Record<string, number>; kept_newer: string[]; not_back: Record<string, number>; notes: string[] };
const undo = async (who: Who, log: string) => (await one<{ r: Undo }>(who, "select public.undo_merge($1) as r", [log])).r;

beforeAll(async () => {
  db = await freshDatabase();
  owner = await createUser(db, "owner@example.com");
  member = await createUser(db, "member@example.com");
  outsider = await createUser(db, "outsider@example.com");
  ws = await as(db, { userId: owner }, async (tx) => (await tx.query<{ id: string }>("select public.create_workspace('Undo', 'undo') as id")).rows[0]!.id);
  await joinTeam(db, member, "member");
}, 120_000);

describe("companies: merge, then undo", () => {
  let keep: string, o1: string, o2: string, person: string, deal: string, list1: string, list2: string, signal: string, opp: string, log: Log;

  beforeAll(async () => {
    keep = await insert("companies", { name: "Undo Me", city: "Leeds", notes: "Met at the fair" });
    o1 = await insert("companies", { name: "Undo Me Ltd", city: "York", phone: "0113 000 2222", domain: "undo-me.com", notes: "Call after 2pm" });
    o2 = await insert("companies", { name: "Undo Me Limited", email: "hi@undo-me.com", fit_score: 70 });
    person = await insert("contacts", { full_name: "Mo Undo", company_id: o1 });
    deal = await insert("deals", { title: "Big job", company_id: o2 });
    await q(svc, "insert into public.activities (workspace_id, company_id, kind, title) values ($1, $2, 'note', 'Called them')", [ws, o1]);
    list1 = await insert("lead_lists", { name: "Both", kind: "static" });
    list2 = await insert("lead_lists", { name: "Others", kind: "static" });
    await q(svc, "insert into public.lead_list_members (list_id, company_id, workspace_id) values ($1, $2, $4), ($1, $3, $4)", [list1, keep, o1, ws]);
    await q(svc, "insert into public.lead_list_members (list_id, company_id, workspace_id) values ($1, $2, $4), ($1, $3, $4)", [list2, o1, o2, ws]);
    signal = await insert("company_signals", { company_id: o1, kind: "hiring", title: "Hiring a CFO", strength: 0.5, source: "website" });
    opp = await id(
      "insert into public.opportunities (workspace_id, company_id, problem, problem_key, evidence_ids, score) values ($1, $2, 'Books by hand', 'undo-1', array[$3::uuid], 70) returning id",
      [ws, o2, signal],
    );
    // A member of the team merges (members can merge, so members can undo).
    expect((await one<{ n: number }>({ userId: member }, "select public.merge_companies($1, $2::uuid[]) as n", [keep, [o1, o2]])).n).toBe(2);
    log = await logFor(keep);
  });

  it("logs who merged what into what, with the links that moved", async () => {
    expect(log).toMatchObject({ kind: "companies", keep_name: "Undo Me", merged_by: member, undone_at: null });
    expect([...log.merged_ids].sort()).toEqual([o1, o2].sort());
    expect([...log.merged_names].sort()).toEqual(["Undo Me Limited", "Undo Me Ltd"]);
    expect(log.moved).toMatchObject({ "public.contacts": 1, "public.deals": 1, "public.company_signals": 1 });
    expect(log.snapshot).toBeTruthy();
    // The signal now follows the kept company; the opportunity went with the merged one.
    expect((await one<{ company_id: string }>(svc, "select company_id from public.company_signals where id = $1", [signal])).company_id).toBe(keep);
    expect(await q(svc, "select 1 from public.opportunities where id = $1", [opp])).toEqual([]);
    // Members read the log; people off the team don't.
    expect(await q({ userId: member }, "select id from public.merge_log where id = $1", [log.id])).toHaveLength(1);
    expect(await q({ userId: outsider }, "select id from public.merge_log where id = $1", [log.id])).toEqual([]);
  });

  it("puts both companies back with their links, and keeps what changed since", async () => {
    // Since the merge: the kept company's phone (filled from o1) was edited, a note was added to the kept company,
    // and the person who came from o1 was deleted.
    await q({ userId: owner }, "update public.companies set phone = '0113 999 9999' where id = $1", [keep]);
    await q(svc, "insert into public.activities (workspace_id, company_id, kind, title) values ($1, $2, 'note', 'After the merge')", [ws, keep]);
    const later = await insert("contacts", { full_name: "New Hire", company_id: keep });

    await expect(undo({ userId: outsider }, log.id)).rejects.toThrow(/isn't in the merge log/);
    const r = await undo({ userId: member }, log.id);
    expect(r.restored).toBe(2);
    expect(r.kept_newer).toContain("phone");

    const companies = await q<Record<string, unknown>>(svc, "select id, name, domain, phone, email, city, fit_score, notes, source from public.companies where id = any ($1::uuid[]) order by name", [[keep, o1, o2]]);
    expect(companies.map((c) => c.name)).toEqual(["Undo Me", "Undo Me Limited", "Undo Me Ltd"]);
    const [k, b, a] = companies as [Record<string, unknown>, Record<string, unknown>, Record<string, unknown>];
    // The kept company: what the merge filled in is gone again, the edit since stays.
    expect(k).toMatchObject({ phone: "0113 999 9999", domain: null, email: null, fit_score: null, notes: "Met at the fair", city: "Leeds" });
    expect((k.source as Record<string, unknown>).merged).toBeUndefined();
    expect(a).toMatchObject({ phone: "0113 000 2222", domain: "undo-me.com", city: "York", notes: "Call after 2pm" });
    expect(b).toMatchObject({ email: "hi@undo-me.com", fit_score: 70 });

    // Links back where they were; what was added since stays with the kept company.
    expect((await one<{ company_id: string }>(svc, "select company_id from public.contacts where id = $1", [person])).company_id).toBe(o1);
    expect((await one<{ company_id: string }>(svc, "select company_id from public.deals where id = $1", [deal])).company_id).toBe(o2);
    expect((await one<{ company_id: string }>(svc, "select company_id from public.contacts where id = $1", [later])).company_id).toBe(keep);
    expect((await one<{ company_id: string }>(svc, "select company_id from public.company_signals where id = $1", [signal])).company_id).toBe(o1);
    expect(await q(svc, "select title from public.activities where company_id = $1 and kind = 'note'", [o1])).toEqual([{ title: "Called them" }]);
    expect((await q<{ title: string }>(svc, "select title from public.activities where company_id = $1 and kind = 'note'", [keep])).map((x) => x.title)).toEqual(["After the merge"]);
    // Lists: list1 had both (o1's entry was dropped by the merge, now back), list2 had o1 and o2.
    const members = await q<{ list_id: string; company_id: string }>(svc, "select list_id, company_id from public.lead_list_members where list_id = any ($1::uuid[]) order by list_id, company_id", [[list1, list2]]);
    expect(members.filter((m) => m.list_id === list1).map((m) => m.company_id).sort()).toEqual([keep, o1].sort());
    expect(members.filter((m) => m.list_id === list2).map((m) => m.company_id).sort()).toEqual([o1, o2].sort());
    // The opportunity (deleted with o2) is back with the same id, without a second "created" history row.
    expect((await one<{ company_id: string }>(svc, "select company_id from public.opportunities where id = $1", [opp])).company_id).toBe(o2);
    expect(await q(svc, "select action from public.opportunity_history where opportunity_id = $1", [opp])).toEqual([{ action: "created" }]);

    // The log says it was undone, by whom; the snapshot is gone; the audit has it as the person.
    const after = await one<Log & { undone_by: string; undo_result: Undo }>(svc, "select * from public.merge_log where id = $1", [log.id]);
    expect(after).toMatchObject({ undone_by: member, snapshot: null });
    expect(after.undo_result.restored).toBe(2);
    expect(await q(svc, "select actor_id from public.audit_log where action = 'company.merge_undone' and target_id = $1", [keep])).toEqual([{ actor_id: member }]);
    await expect(undo({ userId: member }, log.id)).rejects.toThrow(/already undone/);
  });
});

describe("people: merge, then undo", () => {
  it("restores the people, their consent, journeys and campaign items; consent is never raised", async () => {
    const keep = await insert("contacts", { full_name: "Kim Keep", email: "kim@undo.example" });
    const other = await insert("contacts", { full_name: "Kim K", email: "kim.k@undo.example", phone: "07700 900111", consent: "legitimate_interest", consent_source: "Their website" });
    const gone = await insert("contacts", { full_name: "Kimberly", unsubscribed_at: "2026-10-01T00:00:00Z" });
    const journey = await insert("journeys", { name: "Welcome" });
    await q(svc, "insert into public.journey_enrollments (workspace_id, journey_id, contact_id, state) values ($1, $2, $3, 'active'), ($1, $2, $4, 'completed')", [ws, journey, keep, other]);
    const batch = await insert("outreach_batches", { name: "Spring campaign" });
    await q(svc, "insert into public.outreach_items (workspace_id, batch_id, contact_id, email) values ($1, $2, $3, 'kim@undo.example'), ($1, $2, $4, 'kim.k@undo.example')", [ws, batch, keep, other]);
    const mailbox = await insert("outreach_mailboxes", { provider: "gmail", address: "me@undo.example" });
    const thread = await insert("outreach_threads", { mailbox_id: mailbox, contact_id: other, subject: "Hello Kim" });
    const consents = (await q(svc, "select 1 from public.contact_consents where contact_id = $1", [other])).length;
    expect(consents).toBe(1);

    await q({ userId: owner }, "select public.merge_contacts($1, $2::uuid[])", [keep, [other, gone]]);
    const k1 = await one<{ unsubscribed_at: string | null; phone: string }>(svc, "select unsubscribed_at, phone from public.contacts where id = $1", [keep]);
    expect(k1.unsubscribed_at).not.toBeNull();
    expect(k1.phone).toBe("07700 900111");
    expect(await q(svc, "select state from public.journey_enrollments where journey_id = $1", [journey])).toEqual([{ state: "unsubscribed" }]);
    // The conversation followed the person (it used to be deleted with them).
    expect((await one<{ contact_id: string }>(svc, "select contact_id from public.outreach_threads where id = $1", [thread])).contact_id).toBe(keep);

    const log = await logFor(keep);
    const r = await undo({ userId: owner }, log.id);
    expect(r.restored).toBe(2);
    const back = await one<Record<string, unknown>>(svc, "select full_name, email, phone, consent, unsubscribed_at from public.contacts where id = $1", [other]);
    expect(back).toEqual({ full_name: "Kim K", email: "kim.k@undo.example", phone: "07700 900111", consent: "legitimate_interest", unsubscribed_at: null });
    expect((await one<{ unsubscribed_at: string | null }>(svc, "select unsubscribed_at from public.contacts where id = $1", [gone])).unsubscribed_at).not.toBeNull();
    // Consent evidence back with them, not doubled.
    expect((await q(svc, "select 1 from public.contact_consents where contact_id = $1", [other])).length).toBe(consents);
    // Their own journey enrollment (dropped by the merge), campaign item and conversation are back.
    expect(await q(svc, "select state from public.journey_enrollments where journey_id = $1 and contact_id = $2", [journey, other])).toEqual([{ state: "completed" }]);
    expect(await q(svc, "select email from public.outreach_items where batch_id = $1 and contact_id = $2", [batch, other])).toEqual([{ email: "kim.k@undo.example" }]);
    expect((await one<{ contact_id: string }>(svc, "select contact_id from public.outreach_threads where id = $1", [thread])).contact_id).toBe(other);
    // The kept person: phone back to empty, but the unsubscribe the merge brought stays (never raised), and says so.
    const k2 = await one<{ unsubscribed_at: string | null; phone: string | null }>(svc, "select unsubscribed_at, phone from public.contacts where id = $1", [keep]);
    expect(k2.phone).toBeNull();
    expect(k2.unsubscribed_at).not.toBeNull();
    expect(r.notes.join(" ")).toMatch(/stays unsubscribed/);
    // Their journey enrollment (stopped by the merge's unsubscribe) stays stopped.
    expect(await q(svc, "select state from public.journey_enrollments where journey_id = $1 and contact_id = $2", [journey, keep])).toEqual([{ state: "unsubscribed" }]);
  });

  it("gives an address taken since to nobody twice, and says so", async () => {
    const keep = await insert("contacts", { full_name: "Ann Keep" });
    const other = await insert("contacts", { full_name: "Ann Other", email: "ann@undo.example" });
    await q({ userId: owner }, "select public.merge_contacts($1, $2::uuid[])", [keep, [other]]);
    // The merge gave the kept person the address; then someone edited it to a new one and added a person with the old one.
    await q(svc, "update public.contacts set email = 'ann.new@undo.example' where id = $1", [keep]);
    await insert("contacts", { full_name: "Ann Again", email: "ann@undo.example" });
    const r = await undo({ userId: owner }, (await logFor(keep)).id);
    expect(r.kept_newer).toContain("email");
    expect(r.notes.join(" ")).toMatch(/without the address ann@undo.example/);
    expect((await one<{ email: string | null }>(svc, "select email from public.contacts where id = $1", [other])).email).toBeNull();
  });
});

describe("chains, the 30 days and who may undo", () => {
  it("asks for the later merge to be undone first", async () => {
    const a = await insert("companies", { name: "Chain A" });
    const b = await insert("companies", { name: "Chain B" });
    const c = await insert("companies", { name: "Chain C" });
    await q({ userId: owner }, "select public.merge_companies($1, $2::uuid[])", [b, [c]]);
    const first = await logFor(b);
    await q({ userId: owner }, "select public.merge_companies($1, $2::uuid[])", [a, [b]]);
    const second = await logFor(a);
    await expect(undo({ userId: owner }, first.id)).rejects.toThrow(/Chain B was merged into Chain A .* Undo that merge first/);
    await undo({ userId: owner }, second.id);
    await undo({ userId: owner }, first.id);
    expect((await q<{ name: string }>(svc, "select name from public.companies where id = any ($1::uuid[]) order by name", [[a, b, c]])).map((x) => x.name)).toEqual(["Chain A", "Chain B", "Chain C"]);
  });

  it("keeps the log entry after 30 days, drops what undo needed, and refuses to undo", async () => {
    const a = await insert("companies", { name: "Old A" });
    const b = await insert("companies", { name: "Old B" });
    await q({ userId: owner }, "select public.merge_companies($1, $2::uuid[])", [a, [b]]);
    const log = await logFor(a);
    await q(svc, "update public.merge_log set merged_at = now() - interval '31 days', undo_until = now() - interval '1 day' where id = $1", [log.id]);
    await expect(undo({ userId: owner }, log.id)).rejects.toThrow(/30 days/);
    // Members can't run the clean-up; housekeeping (service role) does.
    await expect(q({ userId: owner }, "select public.purge_merge_snapshots()")).rejects.toThrow(/permission denied/);
    expect((await one<{ n: number }>(svc, "select public.purge_merge_snapshots() as n")).n).toBeGreaterThanOrEqual(1);
    const after = await one<Log>(svc, "select * from public.merge_log where id = $1", [log.id]);
    expect(after.snapshot).toBeNull();
    expect(after.keep_name).toBe("Old A");
  });

  it("lets only people on the team who can merge undo, and members read their workspace's log", async () => {
    const a = await insert("companies", { name: "Role A" });
    const b = await insert("companies", { name: "Role B" });
    await q({ userId: owner }, "select public.merge_companies($1, $2::uuid[])", [a, [b]]);
    const log = await logFor(a);
    await expect(undo({ userId: outsider }, log.id)).rejects.toThrow();
    await expect(q({ userId: member }, "update public.merge_log set undone_at = now() where id = $1", [log.id])).rejects.toThrow(/permission denied/);
    expect((await q({ userId: member }, "select keep_name from public.merge_log where workspace_id = $1", [ws])).length).toBeGreaterThan(0);
    expect((await undo({ userId: member }, log.id)).restored).toBe(1);
  });
});
