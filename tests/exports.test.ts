// Exports follow the page (supabase/migrations/20261226510100_exports.sql): the Leads CSV reads exactly the ticked
// companies or people, or what the page's filters, list or search show; the do-not-contact list stays out; only
// members of the workspace can read. Also: the workspace ZIP's new tables are readable by the team.
import { beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { as, createUser, freshDatabase } from "./db";

let db: PGlite;
let owner: string;
let outsider: string;
let ws: string;

type Who = { userId?: string; role?: "service_role" };
type Row = Record<string, unknown>;
const svc: Who = { role: "service_role" };
const q = async <T = Row>(who: Who, sql: string, params: unknown[] = []) => as(db, who, async (tx) => (await tx.query<T>(sql, params)).rows);
const me = (u = owner): Who => ({ userId: u });
const names = (rows: { name?: string; full_name?: string }[]) => rows.map((r) => r.name ?? r.full_name).sort();
const idOf = async (name: string) => (await q<{ id: string }>(svc, "select id from public.companies where workspace_id = $1 and name = $2", [ws, name]))[0]!.id;

beforeAll(async () => {
  db = await freshDatabase();
  owner = await createUser(db, "o@example.com");
  outsider = await createUser(db, "x@example.com");
  ws = await as(db, { userId: owner }, async (tx) => (await tx.query<{ id: string }>("select public.create_workspace('acme', 'acme') as id")).rows[0]!.id);
  // Co 1..6, even ones in Leeds; one person each, named after the company.
  await q(
    svc,
    `insert into public.companies (workspace_id, name, city) select $1, 'Co ' || g, case when g % 2 = 0 then 'Leeds' else 'York' end from generate_series(1, 6) g`,
    [ws],
  );
  await q(svc, "insert into public.contacts (workspace_id, company_id, full_name, email) select workspace_id, id, 'P ' || name, lower(replace(name, ' ', '')) || '@mail.example' from public.companies where workspace_id = $1", [ws]);
  await q(me(), "select * from public.add_companies_to_list($1, 'Picked', $2::uuid[])", [ws, [await idOf("Co 1"), await idOf("Co 2")]]);
});

describe("companies_export", () => {
  it("reads the ticked companies, the filter's companies, a list's companies, or all", async () => {
    const ticked = await q<{ name: string }>(me(), "select name from public.companies_export($1, null, $2::uuid[])", [ws, [await idOf("Co 3"), await idOf("Co 5")]]);
    expect(names(ticked)).toEqual(["Co 3", "Co 5"]);
    const leeds = await q<{ name: string }>(me(), "select name from public.companies_export($1, $2::jsonb)", [ws, JSON.stringify({ city: "leeds" })]);
    expect(names(leeds)).toEqual(["Co 2", "Co 4", "Co 6"]);
    const list = (await q<{ id: string }>(svc, "select id from public.lead_lists where workspace_id = $1 and name = 'Picked'", [ws]))[0]!.id;
    const members = await q<{ name: string }>(me(), "select name from public.companies_export($1, $2::jsonb)", [ws, JSON.stringify({ list })]);
    expect(names(members)).toEqual(["Co 1", "Co 2"]);
    expect(await q(me(), "select 1 from public.companies_export($1)", [ws])).toHaveLength(6);
  });

  it("refuses someone outside the workspace", async () => {
    await expect(q(me(outsider), "select * from public.companies_export($1)", [ws])).rejects.toThrow(/Workspace not found/);
  });
});

describe("people_export", () => {
  it("reads the ticked people, the search's people, or the people at ticked or filtered companies", async () => {
    const p1 = (await q<{ id: string }>(svc, "select id from public.contacts where full_name = 'P Co 1'"))[0]!.id;
    expect(names(await q<{ full_name: string }>(me(), "select full_name from public.people_export($1, $2::uuid[])", [ws, [p1]]))).toEqual(["P Co 1"]);
    const search = await q<{ full_name: string }>(me(), "select full_name from public.people_export($1, null, 'co 3', '{}'::jsonb, true)", [ws]);
    expect(names(search)).toEqual(["P Co 3"]);
    const atTicked = await q<{ full_name: string }>(me(), "select full_name from public.people_export($1, company_ids => $2::uuid[])", [ws, [await idOf("Co 4")]]);
    expect(names(atTicked)).toEqual(["P Co 4"]);
    const atLeeds = await q<{ full_name: string }>(me(), "select full_name from public.people_export($1, company_f => $2::jsonb)", [ws, JSON.stringify({ city: "leeds" })]);
    expect(names(atLeeds)).toEqual(["P Co 2", "P Co 4", "P Co 6"]);
  });

  it("leaves out the do-not-contact list, by address and by whole domain", async () => {
    expect(await q(me(), "select 1 from public.people_export($1)", [ws])).toHaveLength(6);
    await q(svc, "insert into public.suppressions (workspace_id, value, reason) values ($1, 'co1@mail.example', 'unsubscribed')", [ws]);
    expect(names(await q<{ full_name: string }>(me(), "select full_name from public.people_export($1)", [ws]))).not.toContain("P Co 1");
    await q(svc, "insert into public.suppressions (workspace_id, value, reason) values ($1, 'mail.example', 'unsubscribed')", [ws]);
    expect(await q(me(), "select 1 from public.people_export($1)", [ws])).toHaveLength(0);
    await q(svc, "delete from public.suppressions where workspace_id = $1", [ws]);
  });

  it("refuses someone outside the workspace", async () => {
    await expect(q(me(outsider), "select * from public.people_export($1)", [ws])).rejects.toThrow(/Workspace not found/);
  });
});

describe("the workspace ZIP's new tables", () => {
  it("list members, opportunities, signals and outreach threads and messages are readable by the team", async () => {
    for (const t of ["lead_list_members", "lead_list_people", "opportunities", "company_signals", "outreach_threads", "outreach_messages"]) {
      await expect(q(me(), `select count(*) from public.${t} where workspace_id = $1`, [ws])).resolves.toBeDefined();
    }
    expect(await q(me(), "select 1 from public.lead_list_members where workspace_id = $1", [ws])).toHaveLength(2);
  });
});
