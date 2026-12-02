import { rmSync } from "node:fs";
import { join } from "node:path";
import type { LocalPg } from "../local-supabase/pg";
import { lit, rows } from "./duck";
import type { DirectoryStore } from "./store";
import type { WorkingSpace } from "./working-space";

// Removing a dataset that has no people in the Directory (owner, 2026-12-02): a failed or stopped import, or one that
// never got going. There is nothing to rewrite, so it goes at once instead of waiting for a directory_delete job, which
// runs one at a time behind long jobs (the Directory AI clean-up kept deletes "Deleting" for hours). Used by Delete,
// the bulk delete, "Remove failed imports", stopping an import that added no rows, and housekeeping (failed imports
// with no people go after 7 days). Its temporary files go with it (import staging folders on the Directory's folder
// and the working space, the rejects file, its source rows); the file it was imported from is never touched.

export type RemoveDeps = { pg: LocalPg; store: DirectoryStore; workingSpace?: WorkingSpace | null };

/** Failed imports this old (by the dataset's last update) are removed by housekeeping. */
export const FAILED_IMPORT_KEEP_MS = 7 * 24 * 60 * 60 * 1000;

/** Of `ids`, the datasets that have people in the Directory (one scan of the merged people). */
export async function datasetsWithPeople(store: DirectoryStore, ids: string[]): Promise<Set<string>> {
  if (!ids.length || !store.manifest.totals.people) return new Set();
  const list = `[${ids.map(lit).join(", ")}]`;
  const c = await store.duck.connect();
  try {
    const found = await rows<{ ds: string }>(
      c,
      `select distinct ds from (select unnest(dataset_ids) as ds from ${store.peopleSql()} where list_has_any(dataset_ids, ${list})) where list_contains(${list}, ds)`,
    );
    return new Set(found.map((r) => String(r.ds)));
  } finally {
    c.closeSync();
  }
}

type DatasetRow = { id: string; name: string; status: string };

/**
 * Removes the dataset at once when it has no people in the Directory and isn't being imported (`importing: "stop"`
 * lets a just-stopped import through: its task notices and cleans its own staging folder). Returns its name, or null
 * when it has people or is busy (then it needs a directory_delete job).
 */
export async function removeEmptyDataset(
  deps: RemoveDeps,
  id: string,
  opts: {
    by: string | null;
    reason: "delete" | "failed_imports" | "stopped" | "housekeeping";
    people?: Set<string>;
    importing?: "refuse" | "stop";
    /** A just-stopped import job whose task removes its own staging folder when it notices. */
    keepStaging?: string;
  },
): Promise<string | null> {
  const ds = (await deps.pg.db.query<DatasetRow>("select id::text, name, status from public.directory_datasets where id = $1", [id])).rows[0];
  if (!ds) return null;
  const jobs = (await deps.pg.db.query<{ id: string; kind: string; status: string }>("select id::text, kind, status from public.directory_jobs where dataset_id = $1", [id])).rows;
  const activeImport = jobs.some((j) => j.kind === "directory_import" && (j.status === "queued" || j.status === "running"));
  if (activeImport && opts.importing !== "stop") return null;
  // Another job working on its people (an enrich, a re-import): leave it to the delete job.
  if (jobs.some((j) => j.kind !== "directory_import" && j.kind !== "directory_delete" && (j.status === "queued" || j.status === "running"))) return null;
  const people = opts.people ?? (await datasetsWithPeople(deps.store, [id]));
  if (people.has(id)) return null;

  await deps.pg.as("service_role", { sub: opts.by ?? undefined }, async (tx) => {
    // A delete waiting in the queue has nothing left to do; its row goes with the dataset (on delete cascade), like
    // the dataset's old import jobs.
    await tx.query("delete from public.directory_people p where p.dataset_ids = array[$1::uuid]", [id]);
    await tx.query("update public.directory_people p set dataset_ids = array_remove(p.dataset_ids, $1::uuid), updated_at = now() where $1::uuid = any (p.dataset_ids)", [id]);
    await tx.query("delete from public.directory_datasets where id = $1", [id]);
    await tx.query("select public.write_platform_audit(null, 'admin.directory_dataset_deleted', 'directory_dataset', $1, $2::jsonb)", [
      id,
      JSON.stringify({ name: ds.name, people_removed: 0, people_kept: 0, at_once: true, reason: opts.reason, status: ds.status }),
    ]);
  });

  // Temporary files only: never the file it was imported from.
  const roots = [deps.store.root];
  const ws = deps.workingSpace?.view().path;
  if (ws) roots.push(join(ws, "climbos-work"));
  for (const j of jobs) {
    if (j.id === opts.keepStaging || (j.kind === "directory_import" && j.status === "running")) continue;
    for (const root of roots) rmSync(join(root, "imports", j.id), { recursive: true, force: true });
  }
  rmSync(join(deps.store.root, "rejects", `${id}.csv`), { force: true });
  rmSync(join(deps.store.root, "source", `ds=${id}`), { recursive: true, force: true });
  return ds.name;
}

/** Failed datasets with no people in the Directory, optionally only those last updated before `before`. */
export async function failedEmptyDatasets(deps: RemoveDeps, before?: Date): Promise<{ id: string; name: string }[]> {
  const failed = (
    await deps.pg.db.query<{ id: string; name: string }>(
      `select d.id::text, d.name from public.directory_datasets d
        where d.status = 'failed' and ($1::timestamptz is null or d.updated_at < $1)
          and not exists (select 1 from public.directory_jobs j where j.dataset_id = d.id and j.kind = 'directory_import' and j.status in ('queued', 'running'))
        order by d.created_at`,
      [before ?? null],
    )
  ).rows;
  const people = await datasetsWithPeople(deps.store, failed.map((d) => d.id));
  return failed.filter((d) => !people.has(d.id));
}

/** Removes every failed dataset with no people (optionally only older ones); returns the names removed. */
export async function removeFailedImports(deps: RemoveDeps, opts: { by: string | null; reason: "failed_imports" | "housekeeping"; before?: Date }): Promise<string[]> {
  const list = await failedEmptyDatasets(deps, opts.before);
  const none = new Set<string>();
  const removed: string[] = [];
  for (const d of list) {
    const name = await removeEmptyDataset(deps, d.id, { by: opts.by, reason: opts.reason, people: none });
    if (name) removed.push(name);
  }
  return removed;
}
