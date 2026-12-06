// Leads › People's "Select all N matching" for lists and runs (supabase/migrations/20261226700000_people_all_matching.sql)
// and an owner for imports (20261226700100_import_owner.sql): the server works out who matches the page's search and
// filters, Remove from list takes only the list's people as one Undo batch, a run on everyone matching becomes
// contact_ids capped at 5,000, and an import's owner goes on what it creates (never over an owner already set).
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { as, createUser, freshDatabase, joinTeam } from "./db";

let db: PGlite;
let owner: string;
let member: string;
let outsider: string;
let ws: string;

const svc = async <T = Record<string, unknown>>(sql: string, params: unknown[] = []) => as(db, { role: "service_role" }, async (tx) => (await tx.query<T>(sql, params)).rows);
const run = async <T = Record<string, unknown>>(userId: string, sql: string, params: unknown[] = []) => as(db, { userId }, async (tx) => (await tx.query<T>(sql, params)).rows);
const one = async <T = Record<string, unknown>>(userId: string, sql: string, params: unknown[] = []) => (await run<T>(userId, sql, params))[0]!;
const person = async (name: string) => (await svc<{ id: string }>("select id from public.contacts where workspace_id = $1 and full_name = $2", [ws, name]))[0]!.id;
const onList = async (list: string) =>
  (await svc<{ full_name: string }>("select p.full_name from public.lead_list_people m join public.contacts p on p.id = m.contact_id where m.list_id = $1 order by 1", [list])).map((r) => r.full_name);

beforeAll(async () => {
  db = await freshDatabase();
  owner = await createUser(db, "owner@acme.test", "Olive Owner");
  member = await createUser(db, "member@acme.test", "Mo Member");
  outsider = await createUser(db, "x@elsewhere.test");
  ws = (await one<{ id: string }>(owner, "select public.create_workspace('Acme', 'acme') as id")).id;
  await joinTeam(db, owner, "owner");
  await joinTeam(db, member, "member");
  await svc("insert into public.workspace_members (workspace_id, user_id, role) values ($1, $2, 'editor') on conflict do nothing", [ws, member]);
});

beforeEach(async () => {
  await svc("delete from public.job_requests where workspace_id = $1", [ws]);
  await svc("delete from public.lead_lists where workspace_id = $1", [ws]);
  await svc("delete from public.contacts where workspace_id = $1", [ws]);
  await svc("delete from public.companies where workspace_id = $1", [ws]);
  await svc(
    `insert into public.contacts (workspace_id, full_name, email, role) values
       ($1, 'Ada Founder', 'ada@a.test', 'Founder'), ($1, 'Ben Founder', 'ben@b.test', 'Founder'),
       ($1, 'Cat Sales', 'cat@c.test', 'Sales manager'), ($1, 'Dan Founder', 'dan@d.test', 'Founder')`,
    [ws],
  );
});

describe("People: all matching for lists", () => {
  it("adds everyone the search and filters match, not just a page, and makes the list", async () => {
    const r = await one<{ list_id: string; added: string; total: string }>(owner, "select * from public.add_matching_people_to_list($1, 'Founders', $2, $3::jsonb)", [ws, null, JSON.stringify({ roles: ["founder"] })]);
    expect([Number(r.added), Number(r.total)]).toEqual([3, 3]);
    expect(await onList(r.list_id)).toEqual(["Ada Founder", "Ben Founder", "Dan Founder"]);
    // Again with a search: already there.
    const again = await one<{ added: string; total: string }>(owner, "select * from public.add_matching_people_to_list($1, 'Founders', 'ada', '{}'::jsonb)", [ws]);
    expect([Number(again.added), Number(again.total)]).toEqual([0, 1]);
    await expect(run(owner, "select * from public.add_matching_people_to_list($1, 'Nobody', 'zzz', '{}'::jsonb)", [ws])).rejects.toThrow(/Nobody matches/);
    await expect(run(outsider, "select * from public.add_matching_people_to_list($1, 'X', null, '{}'::jsonb)", [ws])).rejects.toThrow(/Workspace not found/);
  });

  it("takes out only the list's people that match, as one batch Undo puts back", async () => {
    const list = (await one<{ list_id: string }>(owner, "select * from public.add_people_to_list($1, 'Mixed', $2::uuid[])", [ws, [await person("Ada Founder"), await person("Cat Sales"), await person("Ben Founder")]])).list_id;
    // The filters say founders (Dan too), but Dan isn't on the list: he can't come out of it.
    const r = await one<{ removed: string; batch: string; list_name: string }>(owner, "select * from public.remove_matching_people_from_list($1, $2, null, $3::jsonb)", [ws, list, JSON.stringify({ roles: ["founder"], saved_list: list })]);
    expect([Number(r.removed), r.list_name]).toEqual([2, "Mixed"]);
    expect(await onList(list)).toEqual(["Cat Sales"]);
    // A different saved_list in the filters can't widen it: the function pins the list.
    const other = (await one<{ list_id: string }>(owner, "select * from public.add_people_to_list($1, 'Other', $2::uuid[])", [ws, [await person("Dan Founder")]])).list_id;
    await expect(run(owner, "select * from public.remove_matching_people_from_list($1, $2, null, $3::jsonb)", [ws, list, JSON.stringify({ roles: ["founder"], saved_list: other })])).rejects.toThrow(/Nobody matches/);
    expect(await onList(other)).toEqual(["Dan Founder"]);
    expect(Number((await one<{ n: string }>(owner, "select public.undo_people_list_removal($1, $2) as n", [ws, r.batch])).n)).toBe(2);
    expect(await onList(list)).toEqual(["Ada Founder", "Ben Founder", "Cat Sales"]);
    await expect(run(owner, "select * from public.remove_matching_people_from_list($1, gen_random_uuid(), null, '{}'::jsonb)", [ws])).rejects.toThrow(/List not found/);
  });
});

describe("People: Enrich and Check buying intent on all matching", () => {
  it("turns the page's search and filters into the people's ids before queueing", async () => {
    const id = (await one<{ id: string }>(owner, "select public.start_manual_run($1, 'enrich_now', $2::jsonb) as id", [ws, JSON.stringify({ people_filter: { q: null, f: { roles: ["founder"] } }, force: true })])).id;
    const p = (await svc<{ payload: { contact_ids: string[]; people_filter?: unknown; force: boolean } }>("select payload from public.job_requests where id = $1", [id]))[0]!.payload;
    expect(p.people_filter).toBeUndefined();
    expect(p.force).toBe(true);
    expect(new Set(p.contact_ids)).toEqual(new Set([await person("Ada Founder"), await person("Ben Founder"), await person("Dan Founder")]));
    await expect(run(owner, "select public.start_manual_run($1, 'enrich_now', $2::jsonb)", [ws, JSON.stringify({ people_filter: { q: "zzz", f: {} } })])).rejects.toThrow(/Nobody matches/);
    // Ticked ids still stop at 150.
    await expect(run(owner, "select public.start_manual_run($1, 'enrich_now', $2::jsonb)", [ws, JSON.stringify({ contact_ids: Array.from({ length: 151 }, () => crypto.randomUUID()) })])).rejects.toThrow(/at most 150/);
  });

  it("refuses more than 5,000 matching, as the engine does", async () => {
    await svc("insert into public.contacts (workspace_id, full_name, role) select $1, 'Bulk ' || g, 'Founder' from generate_series(1, 5000) g", [ws]);
    await expect(run(owner, "select public.start_manual_run($1, 'intent_check_now', $2::jsonb)", [ws, JSON.stringify({ people_filter: { f: { roles: ["founder"] } } })])).rejects.toThrow(/up to 5,000 at a time/);
  });
});

describe("Imports: an owner", () => {
  const importPeople = (who: string, rows: unknown[], ownerId: string | null) =>
    one<{ r: { added: number } }>(who, "select public.import_leads_with_owner($1, 'people', $2::jsonb, 'business', false, 'p.csv', '{}'::jsonb, null, '[]'::jsonb, null, $3) as r", [ws, JSON.stringify(rows), ownerId]).then((x) => x.r);
  const ownerOf = async (table: "companies" | "contacts", col: string, value: string) =>
    (await svc<{ assignee: string | null }>(`select assignee from public.${table} where workspace_id = $1 and ${col} = $2`, [ws, value]))[0]?.assignee ?? null;

  it("sets the owner on what it creates and on linked companies with none, never over an owner", async () => {
    await svc("insert into public.companies (workspace_id, name, domain, assignee) values ($1, 'Kept Ltd', 'kept.test', $2), ($1, 'Bare Ltd', 'bare.test', null)", [ws, owner]);
    await svc("insert into public.contacts (workspace_id, full_name, email, assignee) values ($1, 'Old Hand', 'old@kept.test', null)", [ws]);
    const r = await importPeople(member, [
      { full_name: 'New One', email: 'new@new.test', company: 'New Co', company_domain: 'new.test' },
      { full_name: 'Kept Two', email: 'two@kept.test', company: 'Kept Ltd', company_domain: 'kept.test' },
      { full_name: 'Bare Three', email: 'three@bare.test', company: 'Bare Ltd', company_domain: 'bare.test' },
      { full_name: 'Old Hand', email: 'old@kept.test', company: 'Kept Ltd', company_domain: 'kept.test' },
    ], member);
    expect(r.added).toBe(3);
    expect(await ownerOf("contacts", "email", "new@new.test")).toBe(member);
    expect(await ownerOf("contacts", "email", "two@kept.test")).toBe(member);
    expect(await ownerOf("companies", "domain", "new.test")).toBe(member);
    // A company it only matched: keeps its owner, or gets this one when it had none.
    expect(await ownerOf("companies", "domain", "kept.test")).toBe(owner);
    expect(await ownerOf("companies", "domain", "bare.test")).toBe(member);
    // Someone already in the leads is skipped, so untouched.
    expect(await ownerOf("contacts", "email", "old@kept.test")).toBeNull();
    // New rows carry no "owner changed" history line; the matched company does.
    const history = async (domain: string) =>
      Number((await svc<{ n: string }>("select count(*) as n from public.activities where workspace_id = $1 and kind = 'owner.changed' and company_id = (select id from public.companies where workspace_id = $1 and domain = $2)", [ws, domain]))[0]!.n);
    expect(await history("new.test")).toBe(0);
    expect(await history("bare.test")).toBe(1);
  });

  it("leaves the owner empty by default, and refuses someone off the team", async () => {
    await importPeople(owner, [{ full_name: 'Nobody Owns', email: 'n@none.test', company: 'None Co', company_domain: 'none.test' }], null);
    expect(await ownerOf("contacts", "email", "n@none.test")).toBeNull();
    expect(await ownerOf("companies", "domain", "none.test")).toBeNull();
    await expect(importPeople(owner, [{ full_name: 'X', email: 'x@x.test' }], outsider)).rejects.toThrow(/someone on the team/);
    // Nothing leaks into later inserts in the same session.
    await svc("insert into public.companies (workspace_id, name, domain, source) values ($1, 'Later', 'later.test', '{\"kind\":\"csv\"}')", [ws]);
    expect(await ownerOf("companies", "domain", "later.test")).toBeNull();
  });

  it("companies imports and the engine's batches carry it too", async () => {
    await one(owner, "select public.import_leads_with_owner($1, 'companies', $2::jsonb, 'business', false, 'c.csv', '{}'::jsonb, null, '[]'::jsonb, null, $3)", [ws, JSON.stringify([{ name: 'Acme Widgets', domain: 'widgets.test' }]), owner]);
    expect(await ownerOf("companies", "domain", "widgets.test")).toBe(owner);
    const batch = (await one<{ id: string }>(owner, "insert into public.lead_import_batches (workspace_id, kind, contact_kind, data, owner) values ($1, 'companies', 'business', $2::jsonb, $3) returning id", [ws, JSON.stringify([{ name: 'Batch Co', domain: 'batch.test' }]), member])).id;
    await one(owner, "select public.import_lead_batch($1, $2) as r", [ws, batch]);
    expect(await ownerOf("companies", "domain", "batch.test")).toBe(member);
  });
});
