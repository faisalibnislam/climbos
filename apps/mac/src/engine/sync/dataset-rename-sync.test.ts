import { join } from "node:path";
import type { PGlite } from "@electric-sql/pglite";
import { afterAll, describe, expect, it } from "vitest";
import { openLocalPg, type LocalPg } from "../local-supabase/pg";
import { applyChanges, changesSince, installSync, myVector } from "./store";

// Renaming a Directory dataset on one Mac (Admin › Directory, climbos_directory_rename_dataset) reaches the team's
// other Macs: directory_datasets is a synced table, and everything that shows a dataset reads its name by id, so
// the other Mac's jobs list shows the new name too.

const MIGRATIONS = join(__dirname, "..", "..", "..", "..", "..", "supabase", "migrations");
const open: LocalPg[] = [];

afterAll(async () => {
  for (const pg of open) await pg.close();
});

async function pull(from: PGlite, to: PGlite): Promise<void> {
  for (;;) {
    const { changes, more } = await changesSince(from, await myVector(to), 500);
    await applyChanges(to, changes);
    if (!more) return;
  }
}

describe("dataset rename and team sync", () => {
  it("a dataset renamed on Mac A has its new name on Mac B, in its jobs too", async () => {
    const pa = await openLocalPg(null, MIGRATIONS);
    const pb = await openLocalPg(null, MIGRATIONS);
    open.push(pa, pb);
    const [a, b] = [pa.db, pb.db];
    const boss = (await a.query<{ id: string }>("insert into auth.users (email, raw_user_meta_data) values ('boss@example.com', '{}') returning id")).rows[0]!.id;
    await a.query("insert into public.platform_admins (user_id, role, added_by) values ($1, 'owner', $1)", [boss]);
    const ds = (
      await a.query<{ id: string }>("insert into public.directory_datasets (name, filename, status, created_by) values ('93M-US-apollo.io-Personal-csv-2018', 'apollo.csv', 'importing', $1) returning id", [boss])
    ).rows[0]!.id;
    await a.query("insert into public.directory_jobs (kind, dataset_id, requested_by, payload, progress) values ('directory_import', $1, $2, '{}'::jsonb, '{}'::jsonb)", [ds, boss]);
    await installSync(a, "mac-a");
    await installSync(b, "mac-b");
    await pull(a, b);

    // What the rename does (rpc.ts renameDataset), then the next sync.
    await a.query("update public.directory_datasets set name = 'Apollo US personal 2018', updated_at = now() where id = $1", [ds]);
    await pull(a, b);
    expect((await b.query("select tbl, error from climbos_sync.failed where tbl = 'public.directory_datasets'")).rows).toEqual([]);
    expect((await b.query<{ name: string }>("select name from public.directory_datasets where id = $1", [ds])).rows[0]!.name).toBe("Apollo US personal 2018");
    const claims = { sub: boss, email: "boss@example.com" };
    const overview = await pb.as("authenticated", claims, async (tx) => (await tx.query<{ v: { jobs: { dataset_name: string }[] } }>("select public.admin_directory_overview() as v")).rows[0]!.v);
    expect(overview.jobs.map((j) => j.dataset_name)).toEqual(["Apollo US personal 2018"]);
  }, 120_000);
});
