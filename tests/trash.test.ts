// Trash and Undo for deletes (supabase/migrations/20261226510000_trash.sql): a delete takes the rows away for real
// (so they're gone from every view, count, search and export) and keeps a copy in the Trash for 30 days; restore
// puts back the rows, everything that cascaded from them and the links that were cleared. Privacy erasure and
// suppression stay immediate.
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { as, createUser, freshDatabase, joinTeam } from "./db";

let db: PGlite;
let owner: string;
let member: string;
let other: string;
let outsider: string;
let ws: string;

type Who = { userId?: string; role?: "service_role" };
type Row = Record<string, unknown>;
const svc: Who = { role: "service_role" };
const q = async <T = Row>(who: Who, sql: string, params: unknown[] = []) => as(db, who, async (tx) => (await tx.query<T>(sql, params)).rows);
const one = async <T = Row>(who: Who, sql: string, params: unknown[] = []) => (await q<T>(who, sql, params))[0]!;
const me = (u = owner): Who => ({ userId: u });
const count = async (sql: string, params: unknown[] = []) => Number((await one<{ n: string }>(svc, `select count(*) as n from (${sql}) x`, params)).n);
const idOf = async (name: string) => (await one<{ id: string }>(svc, "select id from public.companies where workspace_id = $1 and name = $2", [ws, name])).id;
const total = async (f: Row = {}) => Number((await one<{ total: string }>(me(), "select total from public.company_search($1, $2::jsonb)", [ws, JSON.stringify(f)]))?.total ?? 0);
type Put = { trashed: number; item: string | null; label: string | null };

beforeAll(async () => {
  db = await freshDatabase();
  owner = await createUser(db, "o@example.com");
  member = await createUser(db, "m@example.com");
  other = await createUser(db, "p@example.com");
  outsider = await createUser(db, "x@example.com");
  ws = await as(db, { userId: owner }, async (tx) => (await tx.query<{ id: string }>("select public.create_workspace('acme', 'acme') as id")).rows[0]!.id);
  await joinTeam(db, member, "member");
  await joinTeam(db, other, "member");
});

beforeEach(async () => {
  await q(svc, "delete from public.trash_items where workspace_id = $1", [ws]);
  await q(svc, "delete from public.lead_lists where workspace_id = $1", [ws]);
  await q(svc, "delete from public.deals where workspace_id = $1", [ws]);
  await q(svc, "delete from public.contacts where workspace_id = $1", [ws]);
  await q(svc, "delete from public.companies where workspace_id = $1", [ws]);
  await q(svc, "delete from public.suppressions where workspace_id = $1", [ws]);
  // Ten companies, Co 1..10 (even ones in Leeds), the first three with a website, one person each.
  await q(
    svc,
    `insert into public.companies (workspace_id, name, city, domain)
     select $1, 'Co ' || g, case when g % 2 = 0 then 'Leeds' else 'York' end, case when g <= 3 then 'co' || g || '.example' end
     from generate_series(1, 10) g`,
    [ws],
  );
  await q(svc, "insert into public.contacts (workspace_id, company_id, full_name, email) select workspace_id, id, 'Person at ' || name, lower(replace(name, ' ', '')) || '@mail.example' from public.companies where workspace_id = $1", [ws]);
  await q(me(), "select * from public.add_companies_to_list($1, 'Picked', $2::uuid[])", [ws, [await idOf("Co 1"), await idOf("Co 2")]]);
});

describe("companies", () => {
  it("go to the Trash with their data, keep their people (company-less), and come back exactly", async () => {
    const co = await idOf("Co 1");
    const person = (await one<{ id: string }>(svc, "select id from public.contacts where company_id = $1", [co])).id;
    const deal = (await one<{ id: string }>(svc, "insert into public.deals (workspace_id, title, company_id) values ($1, 'Big one', $2) returning id", [ws, co])).id;
    await q(svc, "insert into public.activities (workspace_id, company_id, kind, title, actor_id) values ($1, $2, 'note', 'Called them', $3)", [ws, co, owner]);

    const r = await one<Put & { people_kept: number; people_erased: number }>(me(), "select * from public.trash_companies($1, $2::uuid[])", [ws, [co]]);
    expect(r.trashed).toBe(1);
    expect(r.label).toBe("Co 1");
    expect(r.people_kept).toBe(1);
    expect(r.people_erased).toBe(0);
    // Gone everywhere: the table, the page's count, the list, search.
    expect(await count("select 1 from public.companies where id = $1", [co])).toBe(0);
    expect(await total()).toBe(9);
    expect(await count("select 1 from public.lead_list_members where company_id = $1", [co])).toBe(0);
    expect(await count("select 1 from public.activities where company_id = $1", [co])).toBe(0);
    // The person and the deal stay, without the company.
    expect((await one<{ company_id: string | null }>(svc, "select company_id from public.contacts where id = $1", [person])).company_id).toBeNull();
    expect((await one<{ company_id: string | null }>(svc, "select company_id from public.deals where id = $1", [deal])).company_id).toBeNull();

    const list = await q<{ label: string; kind: string; can_restore: boolean; purge_at: string; deleted_at: string; deleted_by_name: string }>(me(), "select * from public.trash_list($1)", [ws]);
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ label: "Co 1", kind: "company", can_restore: true });
    expect(Date.parse(list[0]!.purge_at) - Date.parse(list[0]!.deleted_at)).toBe(30 * 86_400_000);

    const back = await one<{ restored: number; skipped: number }>(me(), "select * from public.trash_restore($1, $2)", [ws, r.item]);
    expect(back).toMatchObject({ restored: 1, skipped: 0 });
    expect(await total()).toBe(10);
    expect(await count("select 1 from public.lead_list_members where company_id = $1", [co])).toBe(1);
    expect(await count("select 1 from public.activities where company_id = $1 and title = 'Called them'", [co])).toBe(1);
    expect((await one<{ company_id: string }>(svc, "select company_id from public.contacts where id = $1", [person])).company_id).toBe(co);
    expect((await one<{ company_id: string }>(svc, "select company_id from public.deals where id = $1", [deal])).company_id).toBe(co);
    expect(await q(me(), "select * from public.trash_list($1)", [ws])).toHaveLength(0);
    // Once: it's no longer in the Trash.
    await expect(q(me(), "select * from public.trash_restore($1, $2)", [ws, r.item])).rejects.toThrow(/isn't in the Trash/);
  });

  it("leaves a person's company empty if it was set to another since, on restore", async () => {
    const co = await idOf("Co 2");
    const person = (await one<{ id: string }>(svc, "select id from public.contacts where company_id = $1", [co])).id;
    const r = await one<Put>(me(), "select * from public.trash_companies($1, $2::uuid[])", [ws, [co]]);
    const elsewhere = await idOf("Co 3");
    await q(svc, "update public.contacts set company_id = $2 where id = $1", [person, elsewhere]);
    await q(me(), "select * from public.trash_restore($1, $2)", [ws, r.item]);
    expect((await one<{ company_id: string }>(svc, "select company_id from public.contacts where id = $1", [person])).company_id).toBe(elsewhere);
  });

  it("takes every company a filter matches (select all matching), as one Trash item", async () => {
    const r = await one<Put>(me(), "select * from public.trash_companies($1, null, $2::jsonb)", [ws, JSON.stringify({ city: "leeds" })]);
    expect(r.trashed).toBe(5);
    expect(r.label).toBe("5 companies");
    expect(await total()).toBe(5);
    // Their people stay.
    expect(await count("select 1 from public.contacts where workspace_id = $1", [ws])).toBe(10);
    const back = await one<{ restored: number }>(me(), "select * from public.trash_restore($1, $2)", [ws, r.item]);
    expect(back.restored).toBe(5);
    expect(await total({ city: "leeds" })).toBe(5);
  });

  it("erases the people only when asked, and that can't be undone; suppression stays", async () => {
    const co = await idOf("Co 3");
    const r = await one<Put & { people_erased: number }>(me(), "select * from public.trash_companies($1, $2::uuid[], null, true, true)", [ws, [co]]);
    expect(r.people_erased).toBe(1);
    expect(await count("select 1 from public.contacts where email = 'co3@mail.example'")).toBe(0);
    expect(await count("select 1 from public.suppressions where workspace_id = $1 and value = 'co3.example'", [ws])).toBe(1);
    // The Trash copy doesn't hold the erased person either.
    expect(await count("select 1 from public.trash_items where strpos(snapshot::text, 'co3@mail.example') > 0")).toBe(0);
    await q(me(), "select * from public.trash_restore($1, $2)", [ws, r.item]);
    expect(await count("select 1 from public.companies where id = $1", [co])).toBe(1);
    expect(await count("select 1 from public.contacts where email = 'co3@mail.example'")).toBe(0);
    expect(await count("select 1 from public.suppressions where workspace_id = $1 and value = 'co3.example'", [ws])).toBe(1);
  });

  it("skips a company added again since (same website) and says so", async () => {
    const co = await idOf("Co 1");
    const r = await one<Put>(me(), "select * from public.trash_companies($1, $2::uuid[])", [ws, [co]]);
    await q(svc, "insert into public.companies (workspace_id, name, domain) values ($1, 'Co 1 again', 'co1.example')", [ws]);
    const back = await one<{ restored: number; skipped: number }>(me(), "select * from public.trash_restore($1, $2)", [ws, r.item]);
    expect(back).toMatchObject({ restored: 0, skipped: 1 });
  });

  it("delete_company (the API) goes through the Trash too", async () => {
    const co = await idOf("Co 4");
    expect((await one<{ n: number }>(me(), "select public.delete_company($1, false, false) as n", [co])).n).toBe(0);
    expect(await q(me(), "select * from public.trash_list($1)", [ws])).toHaveLength(1);
  });

  it("refuses people outside the team", async () => {
    await expect(q(me(outsider), "select * from public.trash_companies($1, $2::uuid[])", [ws, [await idOf("Co 1")]])).rejects.toThrow(/not found/i);
    await expect(q(me(outsider), "select * from public.trash_list($1)", [ws])).resolves.toHaveLength(0);
  });
});

describe("people", () => {
  it("go to the Trash with their history and come back", async () => {
    const p = (await one<{ id: string }>(svc, "select id from public.contacts where email = 'co5@mail.example'")).id;
    await q(svc, "insert into public.activities (workspace_id, contact_id, kind, title, actor_id) values ($1, $2, 'note', 'Met at a fair', $3)", [ws, p, owner]);
    const deal = (await one<{ id: string }>(svc, "insert into public.deals (workspace_id, title, contact_id) values ($1, 'Fair deal', $2) returning id", [ws, p])).id;
    const r = await one<Put>(me(member), "select * from public.trash_people($1, $2::uuid[])", [ws, [p]]);
    expect(r).toMatchObject({ trashed: 1, label: "Person at Co 5" });
    expect(await count("select 1 from public.contacts where id = $1", [p])).toBe(0);
    expect((await q(me(), "select id from public.contact_search($1)", [ws])).map((x) => x.id)).not.toContain(p);
    // A Member restores their own delete (the toast's Undo).
    await q(me(member), "select * from public.trash_restore($1, $2)", [ws, r.item]);
    expect(await count("select 1 from public.activities where contact_id = $1 and title = 'Met at a fair'", [p])).toBe(1);
    expect((await one<{ contact_id: string }>(svc, "select contact_id from public.deals where id = $1", [deal])).contact_id).toBe(p);
  });

  it("takes everyone the People filters match", async () => {
    const r = await one<Put>(me(), "select * from public.trash_people($1, null, 'co1', '{}'::jsonb, true)", [ws]);
    // "co1" matches co1@ and co10@.
    expect(r.trashed).toBe(2);
    expect(await count("select 1 from public.contacts where workspace_id = $1", [ws])).toBe(8);
  });

  it("contact_ids_matching reads every page", async () => {
    await q(svc, "insert into public.contacts (workspace_id, full_name) select $1, 'Bulk ' || g from generate_series(1, 1200) g", [ws]);
    const ids = (await one<{ ids: string[] }>(me(), "select public.contact_ids_matching($1, 'bulk') as ids", [ws])).ids;
    expect(ids).toHaveLength(1200);
    expect(new Set(ids).size).toBe(1200);
  });
});

describe("people lists", () => {
  it("a person on a people list comes back on it; a people list comes back with its people", async () => {
    const people = (await q<{ id: string }>(svc, "select id from public.contacts where workspace_id = $1 order by full_name limit 2", [ws])).map((r) => r.id);
    const list = (await one<{ list_id: string }>(me(), "select * from public.add_people_to_list($1, 'Founders', $2::uuid[])", [ws, people])).list_id;
    await q(svc, "delete from public.lead_list_people_removals where workspace_id = $1", [ws]);
    const members = () => count("select 1 from public.lead_list_people where list_id = $1", [list]);
    expect(await members()).toBe(2);

    const p = await one<Put>(me(), "select * from public.trash_people($1, $2::uuid[])", [ws, [people[0]]]);
    expect(await members()).toBe(1);
    await q(me(), "select * from public.trash_restore($1, $2)", [ws, p.item]);
    expect(await members()).toBe(2);

    const l = await one<Put>(me(), "select * from public.trash_put($1, 'list', $2::text[])", [ws, [list]]);
    expect(await members()).toBe(0);
    // Its people stay in the leads.
    expect(await count("select 1 from public.contacts where id = any ($1::uuid[])", [people])).toBe(2);
    await q(me(), "select * from public.trash_restore($1, $2)", [ws, l.item]);
    expect(await members()).toBe(2);
    expect((await one<{ entity: string }>(svc, "select entity from public.lead_lists where id = $1", [list])).entity).toBe("people");
  });
});

describe("tasks and logged calls", () => {
  const task = async (who: Who, title: string, o: { contact?: string; company?: string; deal?: string } = {}) =>
    (await one<{ id: string }>(who, "select public.create_task($1, $2, null, null, null, $3, $4, $5) as id", [ws, title, o.contact ?? null, o.company ?? null, o.deal ?? null])).id;
  const call = async (who: Who, at: string, people: string[], company: string | null = null) =>
    (await one<{ r: { id: number } }>(who, "select public.log_interaction($1, 'call', $2, null, 'connected', null, $3, $4, null, null) as r", [ws, at, people, company])).r.id;
  const lastAt = async (table: "contacts" | "companies", id: string) => (await one<{ at: string | null }>(svc, `select last_contacted_at as at from public.${table} where id = $1`, [id])).at;
  const ago = (h: number) => new Date(Date.now() - h * 3_600_000).toISOString();

  it("a task goes to the Trash by its author or an Owner/Admin and comes back", async () => {
    const id = await task(me(member), "Ring back");
    expect((await one<Put>(me(other), "select * from public.trash_put($1, 'task', $2::text[])", [ws, [id]])).trashed).toBe(0);
    const t = await one<Put>(me(member), "select * from public.trash_put($1, 'task', $2::text[])", [ws, [id]]);
    expect(t.label).toBe("Ring back");
    expect(await count("select 1 from public.tasks where id = $1", [id])).toBe(0);
    await q(me(member), "select * from public.trash_restore($1, $2)", [ws, t.item]);
    expect(await count("select 1 from public.tasks where id = $1", [id])).toBe(1);
    // delete_task (the old name) goes to the Trash too.
    await q(me(), "select public.delete_task($1)", [id]);
    expect(await count("select 1 from public.trash_items where workspace_id = $1 and kind = 'task'", [ws])).toBe(1);
  });

  it("a person's, company's or deal's tasks go with it and come back with it", async () => {
    const co = await idOf("Co 2");
    const person = (await one<{ id: string }>(svc, "select id from public.contacts where company_id = $1", [co])).id;
    const deal = (await one<{ id: string }>(svc, "insert into public.deals (workspace_id, title) values ($1, 'Deal T') returning id", [ws])).id;
    const ids = [await task(me(), "About the person", { contact: person }), await task(me(), "About the company", { company: co }), await task(me(), "About the deal", { deal })];
    const tasks = () => count("select 1 from public.tasks where id = any ($1::uuid[])", [ids]);
    const p = await one<Put>(me(), "select * from public.trash_people($1, $2::uuid[])", [ws, [person]]);
    const c = await one<Put>(me(), "select * from public.trash_companies($1, $2::uuid[])", [ws, [co]]);
    const d = await one<Put>(me(), "select * from public.trash_put($1, 'deal', $2::text[])", [ws, [deal]]);
    expect(await tasks()).toBe(0);
    for (const item of [d.item, c.item, p.item]) await q(me(), "select * from public.trash_restore($1, $2)", [ws, item]);
    expect(await tasks()).toBe(3);
  });

  it("a logged call moves Last contacted back when trashed and forward again when restored", async () => {
    const co = await idOf("Co 3");
    const person = (await one<{ id: string }>(svc, "select id from public.contacts where company_id = $1", [co])).id;
    const early = ago(48);
    const late = ago(1);
    await call(me(member), early, [person], co);
    const id = await call(me(member), late, [person], co);
    expect(new Date((await lastAt("contacts", person))!).toISOString()).toBe(late);
    // Only its author or an Owner/Admin; notes aren't calls.
    expect((await one<Put>(me(other), "select * from public.trash_put($1, 'interaction', $2::text[])", [ws, [String(id)]])).trashed).toBe(0);
    const t = await one<Put>(me(member), "select * from public.trash_put($1, 'interaction', $2::text[])", [ws, [String(id)]]);
    expect(t.trashed).toBe(1);
    expect(new Date((await lastAt("contacts", person))!).toISOString()).toBe(early);
    expect(new Date((await lastAt("companies", co))!).toISOString()).toBe(early);
    await q(me(member), "select * from public.trash_restore($1, $2)", [ws, t.item]);
    expect(new Date((await lastAt("contacts", person))!).toISOString()).toBe(late);
    expect(new Date((await lastAt("companies", co))!).toISOString()).toBe(late);
    // delete_interaction goes to the Trash too.
    await q(me(member), "select public.delete_interaction($1)", [id]);
    expect(new Date((await lastAt("contacts", person))!).toISOString()).toBe(early);
    expect(await count("select 1 from public.trash_items where workspace_id = $1 and kind = 'interaction'", [ws])).toBe(1);
  });
});

describe("other kinds", () => {
  it("lists, deals, journeys, pages and form responses come back with what hung off them", async () => {
    const list = (await one<{ id: string }>(svc, "select id from public.lead_lists where workspace_id = $1 and name = 'Picked'", [ws])).id;
    const l = await one<Put>(me(), "select * from public.trash_put($1, 'list', $2::text[])", [ws, [list]]);
    expect(l.label).toBe("Picked");
    expect(await count("select 1 from public.lead_list_members where list_id = $1", [list])).toBe(0);
    await q(me(), "select * from public.trash_restore($1, $2)", [ws, l.item]);
    expect(await count("select 1 from public.lead_list_members where list_id = $1", [list])).toBe(2);

    const deal = (await one<{ id: string }>(svc, "insert into public.deals (workspace_id, title) values ($1, 'Deal A') returning id", [ws])).id;
    await q(svc, "insert into public.activities (workspace_id, deal_id, kind, title) values ($1, $2, 'note', 'On the deal')", [ws, deal]);
    const d = await one<Put>(me(), "select * from public.trash_put($1, 'deal', $2::text[])", [ws, [deal]]);
    expect(await count("select 1 from public.activities where deal_id = $1", [deal])).toBe(0);
    await q(me(), "select * from public.trash_restore($1, $2)", [ws, d.item]);
    expect(await count("select 1 from public.activities where deal_id = $1", [deal])).toBe(1);

    const page = (await one<{ id: string }>(svc, "insert into public.landing_pages (workspace_id, slug, title, template) values ($1, 'offer', 'Spring offer', 'lead') returning id", [ws])).id;
    {
      await q(svc, "insert into public.page_submissions (workspace_id, page_id, fields) values ($1, $2, '{\"email\": \"form@fill.example\"}')", [ws, page]);
      const sub = (await one<{ id: string }>(svc, "select id from public.page_submissions where page_id = $1", [page])).id;
      const s = await one<Put>(me(), "select * from public.trash_put($1, 'form_response', $2::text[])", [ws, [sub]]);
      expect(s.label).toBe("form@fill.example");
      await q(me(), "select * from public.trash_restore($1, $2)", [ws, s.item]);
      const p = await one<Put>(me(), "select * from public.trash_put($1, 'page', $2::text[])", [ws, [page]]);
      expect(p.label).toBe("Spring offer");
      expect(await count("select 1 from public.page_submissions where page_id = $1", [page])).toBe(0);
      await q(me(), "select * from public.trash_restore($1, $2)", [ws, p.item]);
      expect(await count("select 1 from public.page_submissions where page_id = $1", [page])).toBe(1);
    }
  });

  it("notes: only the author or an Owner/Admin", async () => {
    const note = (await one<{ id: string }>(svc, "insert into public.activities (workspace_id, kind, title, actor_id) values ($1, 'note', 'Mine', $2) returning id::text as id", [ws, member])).id;
    expect((await one<Put>(me(other), "select * from public.trash_put($1, 'note', $2::text[])", [ws, [note]])).trashed).toBe(0);
    expect((await one<Put>(me(member), "select * from public.trash_put($1, 'note', $2::text[])", [ws, [note]])).trashed).toBe(1);
  });

  it("refuses kinds it doesn't know and keeps company/person to their own functions", async () => {
    await expect(q(me(), "select * from public.trash_put($1, 'workspace', array['x'])", [ws])).rejects.toThrow(/can't go to the Trash/);
    await expect(q(me(), "select * from public.trash_put($1, 'company', array['x'])", [ws])).rejects.toThrow(/trash_companies/);
  });
});

describe("restore, delete forever and the 30 days", () => {
  it("only an Owner/Admin restores someone else's delete or deletes forever", async () => {
    const r = await one<Put>(me(member), "select * from public.trash_companies($1, $2::uuid[])", [ws, [await idOf("Co 6")]]);
    const seen = await q<{ can_restore: boolean }>(me(other), "select * from public.trash_list($1)", [ws]);
    expect(seen[0]!.can_restore).toBe(false);
    await expect(q(me(other), "select * from public.trash_restore($1, $2)", [ws, r.item])).rejects.toThrow(/Owner or Admin/);
    await expect(q(me(member), "select public.trash_delete_forever($1, $2::uuid[])", [ws, [r.item]])).rejects.toThrow(/Owner or Admin/);
    expect((await one<{ n: number }>(me(), "select public.trash_delete_forever($1, $2::uuid[]) as n", [ws, [r.item]])).n).toBe(1);
    expect(await count("select 1 from public.companies where name = 'Co 6'")).toBe(0);
    expect(await q(me(), "select * from public.trash_list($1)", [ws])).toHaveLength(0);
  });

  it("empties the whole Trash", async () => {
    await one(me(), "select * from public.trash_companies($1, $2::uuid[])", [ws, [await idOf("Co 7")]]);
    await one(me(), "select * from public.trash_companies($1, $2::uuid[])", [ws, [await idOf("Co 8")]]);
    expect((await one<{ n: number }>(me(), "select public.trash_delete_forever($1) as n", [ws])).n).toBe(2);
  });

  it("purges what has been in the Trash for 30 days", async () => {
    const a = await one<Put>(me(), "select * from public.trash_companies($1, $2::uuid[])", [ws, [await idOf("Co 7")]]);
    await one(me(), "select * from public.trash_companies($1, $2::uuid[])", [ws, [await idOf("Co 8")]]);
    await q(svc, "update public.trash_items set deleted_at = now() - interval '31 days' where id = $1", [a.item]);
    await expect(q(me(), "select public.purge_trash()")).rejects.toThrow(/permission/);
    expect((await one<{ n: number }>(svc, "select public.purge_trash() as n")).n).toBe(1);
    expect(await q(me(), "select * from public.trash_list($1)", [ws])).toHaveLength(1);
  });
});

describe("privacy", () => {
  it("erasing someone takes them out of every Trash copy", async () => {
    // A trashed company whose copy names Co 9's person (their activity), and a trashed form response with their email.
    const co = await idOf("Co 9");
    const person = (await one<{ id: string; email: string }>(svc, "select id, email from public.contacts where company_id = $1", [co]));
    await q(svc, "insert into public.activities (workspace_id, company_id, contact_id, kind, title) values ($1, $2, $3, 'note', 'Spoke to them')", [ws, co, person.id]);
    const r = await one<Put>(me(), "select * from public.trash_companies($1, $2::uuid[])", [ws, [co]]);
    expect(await count("select 1 from public.trash_items where id = $1 and strpos(snapshot::text, $2) > 0", [r.item, person.id])).toBe(1);
    await q(me(), "select public.erase_contact($1, false)", [person.id]);
    // The company stays in the Trash; nothing in it names the person.
    expect(await count("select 1 from public.trash_items where id = $1", [r.item])).toBe(1);
    expect(await count("select 1 from public.trash_items where strpos(snapshot::text, $1) > 0 or strpos(links::text, $1) > 0", [person.id])).toBe(0);
    expect(await count("select 1 from public.trash_items where strpos(lower(snapshot::text), $1) > 0", [person.email])).toBe(0);
  });

  it("a trashed person who is erased elsewhere by email leaves the Trash", async () => {
    const p = (await one<{ id: string }>(svc, "select id from public.contacts where email = 'co10@mail.example'")).id;
    const r = await one<Put>(me(), "select * from public.trash_people($1, $2::uuid[])", [ws, [p]]);
    const twin = (await one<{ id: string }>(svc, "insert into public.contacts (workspace_id, full_name, email) values ($1, 'Twin', 'co10@mail.example') returning id", [ws])).id;
    await q(me(), "select public.erase_contact($1, true)", [twin]);
    expect(await count("select 1 from public.trash_items where id = $1", [r.item])).toBe(0);
  });
});
