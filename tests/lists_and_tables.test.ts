// People lists and table basics (supabase/migrations/20261226400000_lists_and_tables.sql): a list holds companies
// or people, people go on a list themselves (with or without a company), Remove from list has Undo, a campaign
// reads a people list, last contacted comes only from what happened, and both tables sort and page every way.
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { as, createUser, freshDatabase } from "./db";

let db: PGlite;
let owner: string;
let outsider: string;
let ws: string;

type Who = { userId?: string; role?: "service_role" };
const svc: Who = { role: "service_role" };
const q = async <T = Record<string, unknown>>(who: Who, sql: string, params: unknown[] = []) => as(db, who, async (tx) => (await tx.query<T>(sql, params)).rows);
const one = async <T = Record<string, unknown>>(who: Who, sql: string, params: unknown[] = []) => (await q<T>(who, sql, params))[0]!;
const me = () => ({ userId: owner });

const person = async (name: string) => (await one<{ id: string }>(svc, "select id from public.contacts where workspace_id = $1 and full_name = $2", [ws, name])).id;
const company = async (name: string) => (await one<{ id: string }>(svc, "select id from public.companies where workspace_id = $1 and name = $2", [ws, name])).id;
const people = async (f: Record<string, unknown> = {}, sort = "new", off = 0, dir: string | null = null, lim = 100) =>
  (await q<{ full_name: string; total: string; last_contacted_at: string | null }>(me(), "select * from public.contact_search($1, null, $2, null, $3, $4::jsonb, $5, $6)", [ws, sort, lim, JSON.stringify(f), off, dir])).map((r) => r.full_name);
const companies = async (f: Record<string, unknown> = {}, sort = "score", off = 0, dir: string | null = null, lim = 100) =>
  (await q<{ name: string }>(me(), "select * from public.company_search($1, $2::jsonb, $3, null, $4, $5, $6)", [ws, JSON.stringify(f), sort, lim, off, dir])).map((r) => r.name);

beforeAll(async () => {
  db = await freshDatabase();
  owner = await createUser(db, "o@example.com");
  outsider = await createUser(db, "x@example.com");
  ws = await as(db, { userId: owner }, async (tx) => (await tx.query<{ id: string }>("select public.create_workspace('acme', 'acme') as id")).rows[0]!.id);
});

beforeEach(async () => {
  await q(svc, "delete from public.lead_lists where workspace_id = $1", [ws]);
  await q(svc, "delete from public.activities where workspace_id = $1", [ws]);
  await q(svc, "delete from public.contacts where workspace_id = $1", [ws]);
  await q(svc, "delete from public.companies where workspace_id = $1", [ws]);
  await q(svc, "insert into public.companies (workspace_id, name, fit_score) values ($1, 'Bravo', 50), ($1, 'alpha', 90), ($1, 'Charlie', null)", [ws]);
  await q(
    svc,
    `insert into public.contacts (workspace_id, company_id, full_name, email, created_at)
     values ($1, (select id from public.companies where workspace_id = $1 and name = 'Bravo'), 'Zoe Bravo', 'zoe@bravo.test', now() - interval '3 days'),
            ($1, (select id from public.companies where workspace_id = $1 and name = 'alpha'), 'Adam Alpha', 'adam@alpha.test', now() - interval '2 days'),
            ($1, null, 'Mia Alone', 'mia@home.test', now() - interval '1 day')`,
    [ws],
  );
});

describe("people lists", () => {
  it("adds the people themselves, those without a company too, and makes the list", async () => {
    const r = await one<{ list_id: string; added: string; total: string }>(me(), "select * from public.add_people_to_list($1, 'Founders', $2::uuid[])", [ws, [await person("Mia Alone"), await person("Zoe Bravo")]]);
    expect([Number(r.added), Number(r.total)]).toEqual([2, 2]);
    const list = await one<{ kind: string; entity: string }>(svc, "select kind, entity from public.lead_lists where id = $1", [r.list_id]);
    expect(list).toEqual({ kind: "static", entity: "people" });
    // Nobody's company went on a list.
    expect((await q(svc, "select 1 from public.lead_list_members where workspace_id = $1", [ws])).length).toBe(0);
    // Again: already there.
    const again = await one<{ added: string; total: string }>(me(), "select * from public.add_people_to_list($1, 'Founders', $2::uuid[])", [ws, [await person("Mia Alone")]]);
    expect([Number(again.added), Number(again.total)]).toEqual([0, 1]);
    expect((await people({ saved_list: r.list_id })).sort()).toEqual(["Mia Alone", "Zoe Bravo"]);
    const counts = await q<{ list_id: string; people: string }>(me(), "select * from public.lead_list_people_counts($1)", [ws]);
    expect(counts.map((c) => [c.list_id, Number(c.people)])).toEqual([[r.list_id, 2]]);
  });

  it("keeps companies and people apart: names, members and campaigns", async () => {
    await q(me(), "select * from public.add_companies_to_list($1, 'Accounts', $2::uuid[])", [ws, [await company("Bravo")]]);
    const pl = (await one<{ list_id: string }>(me(), "select * from public.add_people_to_list($1, 'People', $2::uuid[])", [ws, [await person("Adam Alpha")]])).list_id;
    await expect(q(me(), "select * from public.add_people_to_list($1, 'Accounts', $2::uuid[])", [ws, [await person("Adam Alpha")]])).rejects.toThrow(/list of companies/);
    await expect(q(me(), "select * from public.add_companies_to_list($1, 'People', $2::uuid[])", [ws, [await company("Bravo")]])).rejects.toThrow(/list of people/);
    await expect(q(me(), "insert into public.lead_list_members (list_id, company_id, workspace_id) values ($1, $2, $3)", [pl, await company("Bravo"), ws])).rejects.toThrow(/list of companies/);
    await expect(q(me(), "update public.lead_lists set entity = 'companies' where id = $1", [pl])).rejects.toThrow(/can't change/);
    await expect(q(me(), "update public.lead_lists set kind = 'filter' where id = $1", [pl])).rejects.toThrow();
    // A people list on Companies, or a companies list on People, shows nobody.
    expect(await companies({ saved_list: pl })).toEqual([]);
    const accounts = (await one<{ id: string }>(svc, "select id from public.lead_lists where name = 'Accounts'")).id;
    expect(await people({ saved_list: accounts })).toEqual([]);
  });

  it("takes people out with Undo, once, keeping when they were added", async () => {
    const list = (await one<{ list_id: string }>(me(), "select * from public.add_people_to_list($1, 'Founders', $2::uuid[])", [ws, [await person("Mia Alone"), await person("Zoe Bravo")]])).list_id;
    const before = await one<{ added_at: string }>(svc, "select added_at::text from public.lead_list_people where contact_id = $1", [await person("Mia Alone")]);
    const r = await one<{ removed: string; batch: string; list_name: string }>(me(), "select * from public.remove_people_from_list($1, $2, $3::uuid[])", [ws, list, [await person("Mia Alone")]]);
    expect([Number(r.removed), r.list_name]).toEqual([1, "Founders"]);
    expect(await people({ saved_list: list })).toEqual(["Zoe Bravo"]);
    // The person stays in People.
    expect(await people()).toContain("Mia Alone");
    expect(Number((await one<{ n: string }>(me(), "select public.undo_people_list_removal($1, $2) as n", [ws, r.batch])).n)).toBe(1);
    expect((await one<{ added_at: string }>(svc, "select added_at::text from public.lead_list_people where contact_id = $1", [await person("Mia Alone")])).added_at).toBe(before.added_at);
    await expect(q(me(), "select public.undo_people_list_removal($1, $2)", [ws, r.batch])).rejects.toThrow(/can't be undone/);
    // Nobody to take out: no batch.
    const none = await one<{ removed: string; batch: string | null }>(me(), "select * from public.remove_people_from_list($1, $2, $3::uuid[])", [ws, list, [await person("Adam Alpha")]]);
    expect([Number(none.removed), none.batch]).toEqual([0, null]);
  });

  it("is for the team only", async () => {
    await expect(q({ userId: outsider }, "select * from public.add_people_to_list($1, 'X', $2::uuid[])", [ws, [await person("Mia Alone")]])).rejects.toThrow(/not found/i);
    await expect(q({ userId: outsider }, "select * from public.lead_list_people_counts($1)", [ws])).rejects.toThrow(/not found/i);
  });

  it("is what a campaign takes when the list is emailed", async () => {
    await q(svc, "update public.contacts set email_status = 'valid', kind = 'business' where workspace_id = $1", [ws]);
    await q(svc, "update public.companies set domain = lower(name) || '.test', country = 'US' where workspace_id = $1", [ws]);
    const list = (await one<{ list_id: string }>(me(), "select * from public.add_people_to_list($1, 'Founders', $2::uuid[])", [ws, [await person("Adam Alpha")]])).list_id;
    const batch = (await one<{ id: string }>(svc, "insert into public.outreach_batches (workspace_id, name, engine) values ($1, 'Spring', 'v2') returning id", [ws])).id;
    const r = await one<{ r: { added: number } }>(me(), "select public.add_outreach_people($1, $2::jsonb, false) as r", [batch, JSON.stringify({ list_id: list })]);
    expect(r.r.added).toBe(1);
    const who = await q<{ contact_id: string }>(svc, "select contact_id from public.outreach_items where batch_id = $1", [batch]);
    expect(who.map((x) => x.contact_id)).toEqual([await person("Adam Alpha")]);
  });
});

describe("last contacted", () => {
  it("follows logged calls, sends and replies, forward only, and people can't set it", async () => {
    const zoe = await person("Zoe Bravo");
    await q(me(), "insert into public.activities (workspace_id, contact_id, kind, title, actor_id) values ($1, $2, 'note', 'Just a note', $3)", [ws, zoe, owner]);
    expect((await one<{ at: string | null }>(svc, "select last_contacted_at as at from public.contacts where id = $1", [zoe])).at).toBeNull();
    await q(me(), "insert into public.activities (workspace_id, contact_id, kind, title, created_at, actor_id) values ($1, $2, 'call', 'Called', now() - interval '10 days', $3)", [ws, zoe, owner]);
    const after = await one<{ p: string; c: string }>(svc, "select p.last_contacted_at::text as p, c.last_contacted_at::text as c from public.contacts p join public.companies c on c.id = p.company_id where p.id = $1", [zoe]);
    expect(after.p).toBeTruthy();
    expect(after.c).toBe(after.p);
    const mailbox = (await one<{ id: string }>(svc, "insert into public.outreach_mailboxes (workspace_id, provider, address) values ($1, 'gmail', 'me@acme.test') returning id", [ws])).id;
    // Queued isn't contact; sent is.
    await q(svc, "insert into public.outreach_messages (workspace_id, mailbox_id, contact_id, direction, kind, status, idempotency_key) values ($1, $2, $3, 'out', 'campaign', 'queued', 'k1')", [ws, mailbox, zoe]);
    expect((await one<{ p: string }>(svc, "select last_contacted_at::text as p from public.contacts where id = $1", [zoe])).p).toBe(after.p);
    await q(svc, "update public.outreach_messages set status = 'sent', sent_at = now() - interval '2 days' where idempotency_key = 'k1'");
    const sent = (await one<{ p: string }>(svc, "select last_contacted_at::text as p from public.contacts where id = $1", [zoe])).p;
    expect(Date.parse(sent)).toBeGreaterThan(Date.parse(after.p));
    // An older activity logged later doesn't move it back.
    await q(me(), "insert into public.activities (workspace_id, contact_id, kind, title, created_at, actor_id) values ($1, $2, 'meeting', 'Met', now() - interval '30 days', $3)", [ws, zoe, owner]);
    expect((await one<{ p: string }>(svc, "select last_contacted_at::text as p from public.contacts where id = $1", [zoe])).p).toBe(sent);
    // A person can't write it (people edit contacts through update_person; companies directly).
    const co = await company("Bravo");
    const was = (await one<{ c: string }>(svc, "select last_contacted_at::text as c from public.companies where id = $1", [co])).c;
    await q(me(), "update public.companies set last_contacted_at = now() + interval '1 day', city = 'Leeds' where id = $1", [co]);
    expect(await one(svc, "select last_contacted_at::text as c, city from public.companies where id = $1", [co])).toEqual({ c: was, city: "Leeds" });
  });

  it("filters people and companies by when they were last contacted", async () => {
    await q(me(), "insert into public.activities (workspace_id, contact_id, kind, title, created_at, actor_id) values ($1, $2, 'call', 'Called', now() - interval '3 days', $3)", [ws, await person("Zoe Bravo"), owner]);
    await q(me(), "insert into public.activities (workspace_id, contact_id, kind, title, created_at, actor_id) values ($1, $2, 'call', 'Called', now() - interval '45 days', $3)", [ws, await person("Adam Alpha"), owner]);
    expect(await people({ contacted: "7d" })).toEqual(["Zoe Bravo"]);
    expect((await people({ contacted: "30d" })).sort()).toEqual(["Zoe Bravo"]);
    expect((await people({ contacted: "90d" })).sort()).toEqual(["Adam Alpha", "Zoe Bravo"]);
    expect(await people({ contacted: "never" })).toEqual(["Mia Alone"]);
    expect((await people({ contacted: "over30d" })).sort()).toEqual(["Adam Alpha", "Mia Alone"]);
    expect(await companies({ contacted: "7d" })).toEqual(["Bravo"]);
    expect(await companies({ contacted: "never" })).toEqual(["Charlie"]);
    expect((await companies({ contacted: "over30d" })).sort()).toEqual(["Charlie", "alpha"]);
    // Sorted by last contacted: most recent first; ascending puts never-contacted first.
    expect(await people({}, "contacted")).toEqual(["Zoe Bravo", "Adam Alpha", "Mia Alone"]);
    expect(await people({}, "contacted", 0, "asc")).toEqual(["Mia Alone", "Adam Alpha", "Zoe Bravo"]);
    expect(await companies({}, "contacted")).toEqual(["Bravo", "alpha", "Charlie"]);
  });
});

describe("sorting and paging", () => {
  it("sorts companies by name either way (case doesn't matter), and by score with blanks last", async () => {
    expect(await companies({}, "name")).toEqual(["alpha", "Bravo", "Charlie"]);
    expect(await companies({}, "name", 0, "desc")).toEqual(["Charlie", "Bravo", "alpha"]);
    expect(await companies({}, "score")).toEqual(["alpha", "Bravo", "Charlie"]);
    expect(await companies({}, "score", 0, "asc")).toEqual(["Bravo", "alpha", "Charlie"]);
    expect(await companies({}, "new", 0, "asc")).toHaveLength(3);
  });

  it("sorts people by name, company (people without one last) and newest", async () => {
    expect(await people({}, "name")).toEqual(["Adam Alpha", "Mia Alone", "Zoe Bravo"]);
    expect(await people({}, "name", 0, "desc")).toEqual(["Zoe Bravo", "Mia Alone", "Adam Alpha"]);
    expect(await people({}, "company")).toEqual(["Adam Alpha", "Zoe Bravo", "Mia Alone"]);
    expect(await people({}, "new")).toEqual(["Mia Alone", "Adam Alpha", "Zoe Bravo"]);
    expect(await people({}, "new", 0, "asc")).toEqual(["Zoe Bravo", "Adam Alpha", "Mia Alone"]);
  });

  it("pages by offset, forwards and back, with the total on every page", async () => {
    expect(await people({}, "name", 0, null, 2)).toEqual(["Adam Alpha", "Mia Alone"]);
    expect(await people({}, "name", 2, null, 2)).toEqual(["Zoe Bravo"]);
    const page = await q<{ total: string }>(me(), "select total from public.contact_search($1, null, 'name', null, 2, '{}'::jsonb, 2)", [ws]);
    expect(Number(page[0]!.total)).toBe(3);
    expect(await companies({}, "name", 1, null, 1)).toEqual(["Bravo"]);
    const ctotal = await q<{ total: string }>(me(), "select total from public.company_search($1, '{}'::jsonb, 'name', null, 1, 2)", [ws]);
    expect(Number(ctotal[0]!.total)).toBe(3);
  });
});

describe("columns each person hid", () => {
  it("are kept per person and per table, and only their own", async () => {
    const r = await one<{ r: Record<string, string[]> }>(me(), "select public.set_my_table_columns('people', array['intent', 'consent', 'intent', 'Bad key!']) as r");
    expect(r.r.people!.sort()).toEqual(["consent", "intent"]);
    await q(me(), "select public.set_my_table_columns('companies', array['tools'])");
    const mine = await one<{ table_columns: Record<string, string[]> }>(me(), "select table_columns from public.user_settings");
    expect(mine.table_columns.companies).toEqual(["tools"]);
    expect(mine.table_columns.people!.sort()).toEqual(["consent", "intent"]);
    await expect(q(me(), "select public.set_my_table_columns('deals', array['x'])")).rejects.toThrow(/Unknown table/);
    expect(await q({ userId: outsider }, "select table_columns from public.user_settings")).toEqual([]);
  });
});
