import { join } from "node:path";
import type { PGlite } from "@electric-sql/pglite";
import { afterAll, describe, expect, it } from "vitest";
import { openLocalPg, type LocalPg } from "../local-supabase/pg";
import { applyChanges, changesSince, installSync, myVector } from "./store";

// Undo for merges across the team's Macs (migration 20261220120000_merge_undo.sql): a merge made on one Mac
// is undone on another, and the undo comes back like any other change. Every row change of a public table
// with a primary key travels (store.ts), so the merge log's snapshot reaches the other Mac, and the undo's
// rows (the records, their links and the log entry) come back.

const MIGRATIONS = join(__dirname, "..", "..", "..", "..", "..", "supabase", "migrations");
const open: LocalPg[] = [];

afterAll(async () => {
  for (const pg of open) await pg.close();
});

/**
 * Changes that couldn't be applied, for the tables a merge and its undo write. (Activities and the audit log have
 * "generated always" identity ids, which sync doesn't carry between Macs today: each Mac keeps its own.)
 */
const failed = async (db: PGlite) =>
  (
    await db.query(
      "select tbl, error from climbos_sync.failed where tbl in ('public.companies', 'public.contacts', 'public.merge_log', 'public.workspaces', 'public.lead_list_members')",
    )
  ).rows;

async function pull(from: PGlite, to: PGlite): Promise<void> {
  for (;;) {
    const { changes, more } = await changesSince(from, await myVector(to), 500);
    await applyChanges(to, changes);
    if (!more) return;
  }
}

describe("merge undo and team sync", () => {
  it("a merge made on Mac A is undone on Mac B, and Mac A gets the undo", async () => {
    const pa = await openLocalPg(null, MIGRATIONS);
    const pb = await openLocalPg(null, MIGRATIONS);
    open.push(pa, pb);
    const [a, b] = [pa.db, pb.db];
    const boss = (await a.query<{ id: string }>("insert into auth.users (email, raw_user_meta_data) values ('boss@example.com', '{}') returning id")).rows[0]!.id;
    const claims = { sub: boss, email: "boss@example.com" };
    const ws = await pa.as("authenticated", claims, async (tx) => (await tx.query<{ id: string }>("select public.create_workspace('Synced', 'synced') as id")).rows[0]!.id);
    const add = async (sql: string, params: unknown[]) => (await a.query<{ id: string }>(sql, params)).rows[0]!.id;
    const keep = await add("insert into public.companies (workspace_id, name) values ($1, 'Sync Keep') returning id", [ws]);
    const other = await add("insert into public.companies (workspace_id, name, domain) values ($1, 'Sync Other', 'sync-other.com') returning id", [ws]);
    const person = await add("insert into public.contacts (workspace_id, full_name, company_id) values ($1, 'Sync Person', $2) returning id", [ws, other]);
    await installSync(a, "mac-a");
    await installSync(b, "mac-b");
    await pull(a, b);
    expect(await failed(b)).toEqual([]);

    await pa.as("authenticated", claims, (tx) => tx.query("select public.merge_companies($1, $2::uuid[])", [keep, [other]]));
    await pull(a, b);
    expect((await b.query("select 1 from public.companies where id = $1", [other])).rows).toEqual([]);
    const log = (await b.query<{ id: string }>("select id from public.merge_log where keep_id = $1", [keep])).rows[0]!.id;

    // Undone on Mac B, as the same person.
    const r = await pb.as("authenticated", claims, async (tx) => (await tx.query<{ r: { restored: number } }>("select public.undo_merge($1) as r", [log])).rows[0]!.r);
    expect(r.restored).toBe(1);
    await pull(b, a);
    expect(await failed(a)).toEqual([]);
    const onA = (await a.query<{ name: string; domain: string | null }>("select name, domain from public.companies where workspace_id = $1 order by name", [ws])).rows;
    expect(onA).toEqual([
      { name: "Sync Keep", domain: null },
      { name: "Sync Other", domain: "sync-other.com" },
    ]);
    expect((await a.query<{ company_id: string }>("select company_id from public.contacts where id = $1", [person])).rows[0]!.company_id).toBe(other);
    const entry = (await a.query<{ undone_by: string; snapshot: unknown }>("select undone_by, snapshot from public.merge_log where id = $1", [log])).rows[0]!;
    expect(entry).toEqual({ undone_by: boss, snapshot: null });
  }, 120_000);
});
