import { readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { findLeftovers, type JobInfo } from "../directory/disk";
import { readParallelism, short, size } from "../directory/import";
import { dirBytes, type DirectoryStore } from "../directory/store";
import { backupUse } from "./backup-files";
import { exportsRoot } from "./exports";
import { audit, makeDataTask, Permanent, type DataJobDeps } from "./jobs";
import type { LocalPg } from "../local-supabase/pg";
import type { DirectoryModel } from "../directory/merged";
import { trashRoot, writeAndSwitch } from "./trash";

// Admin › Data › Storage (docs/Plan.md 10.20): disk used per layer on this
// Mac, compaction (rewrites the directory's current version into fresh,
// sorted files) and clearing temporary files.

export type Layer = { key: string; label: string; bytes: number; path: string; note?: string };

export function layers(store: DirectoryStore, model: DirectoryModel, dataDir: string, pgDir: string | null): Layer[] {
  const root = store.root;
  const people = join(root, "people");
  const backups = backupUse(dataDir, root);
  const where = backups.roots.map((r) => (r.kind === "drive" ? "the working space drive" : "this Mac")).join(" and ");
  return [
    { key: "directory", label: "Merged people (Parquet)", bytes: dirBytes(people) + dirBytes(join(root, "delta")), path: people },
    { key: "sources", label: "Source rows", bytes: dirBytes(model.sourceRoot), path: model.sourceRoot },
    { key: "indexes", label: "Key indexes", bytes: dirBytes(join(root, "index")), path: join(root, "index") },
    { key: "companies", label: "Merged companies", bytes: dirBytes(join(root, "companies")), path: join(root, "companies") },
    { key: "staging", label: "Staging and temporary files", bytes: dirBytes(join(root, "imports")) + dirBytes(join(root, "tmp")), path: join(root, "imports") },
    { key: "trash", label: "Trash", bytes: dirBytes(trashRoot(store)), path: trashRoot(store) },
    {
      key: "backups",
      label: "Backups",
      bytes: backups.bytes,
      path: backups.roots[0]?.root ?? backups.next.root,
      note: [
        backups.snapshots ? `${backups.snapshots} kept${where ? ` on ${where}` : ""}; files they share are counted once, and hard links to the live files not at all.` : "None yet.",
        backups.note ?? "",
      ]
        .filter(Boolean)
        .join(" "),
    },
    { key: "rejects", label: "Rejects files", bytes: dirBytes(join(root, "rejects")), path: join(root, "rejects") },
    { key: "exports", label: "Exports", bytes: dirBytes(exportsRoot(dataDir)), path: exportsRoot(dataDir) },
    { key: "database", label: "Database (PGlite)", bytes: pgDir ? dirBytes(pgDir) : 0, path: pgDir ?? "" },
  ];
}

export function parquetFiles(dir: string): number {
  try {
    return readdirSync(dir, { recursive: true }).filter((f) => String(f).endsWith(".parquet")).length;
  } catch {
    return 0;
  }
}

export type StorageDeps = DataJobDeps & { store: DirectoryStore; model: DirectoryModel; dataDir: string };

/** Jobs that change the people files: compaction waits for none of them, it refuses to start. */
const BUSY_KINDS = ["directory_import", "directory_enrich", "directory_rebuild", "directory_delete", "directory_company_import", "directory_bulk_decide", "directory_unmerge", "data_reimport", "data_reclean", "data_trash", "data_restore", "data_backup_restore"];
const BUSY_WORDS: Record<string, string> = {
  directory_import: "An import",
  data_reimport: "An import",
  data_reclean: "A re-clean",
  directory_enrich: "An enrichment",
  directory_rebuild: "A rebuild",
  directory_delete: "A dataset deletion",
  directory_company_import: "A company import",
  directory_bulk_decide: "A bulk merge",
  directory_unmerge: "An undo of a merge",
  data_trash: "Moving a dataset to the trash",
  data_restore: "A restore",
  data_backup_restore: "A backup restore",
};

/** Why compaction can't start now (an import, enrichment or rebuild is running), or null. */
export async function compactBlocked(pg: LocalPg, except?: string): Promise<string | null> {
  const r = await pg.db.query<{ kind: string }>(
    "select kind from public.directory_jobs where kind = any($1::text[]) and status in ('queued', 'running') and id::text <> coalesce($2, '') order by created_at limit 1",
    [BUSY_KINDS, except ?? null],
  );
  const k = r.rows[0]?.kind;
  return k ? `${BUSY_WORDS[k] ?? "Another Directory job"} is running. Compact the Directory when it has finished.` : null;
}

/** The people data on disk: the current version and its deltas. */
const peopleBytes = (store: DirectoryStore) => (store.manifest.people ? dirBytes(join(store.root, store.manifest.people)) : 0) + dirBytes(join(store.root, "delta"));

/**
 * data_compact: rewrites the current people (version plus deltas, without erased people) into fresh files and
 * switches to them; the old version and its deltas go, which gives back the space deletes, erasures and merges
 * left. The same partitioned, streamed Parquet write as an import (store.writeVersion), under the heavy memory cap
 * with the import's thread rule; a job stopped by quitting starts its write again, and one that already switched
 * doesn't write twice.
 */
export function makeCompactTask(deps: StorageDeps) {
  return makeDataTask(deps, "data_compact", async (ctx) => {
    const { store } = deps;
    if (!store.manifest.people) return "The directory is empty: nothing to compact.";
    const blocked = await compactBlocked(deps.pg, ctx.job.id);
    if (blocked) throw new Permanent(blocked);
    const cp = ctx.checkpoint as { files_before?: number; bytes_before?: number };
    cp.files_before ??= parquetFiles(join(store.root, store.manifest.people));
    cp.bytes_before ??= peopleBytes(store);
    await ctx.save();
    const c = await store.duck.connect();
    // A thread ceiling set inside the lock (duck.ts limitThreads), released when the rewrite ends.
    const limit: { release?: () => Promise<void> } = {};
    try {
      ctx.stage("Compacting", store.locked ? "Waiting for another change to the directory to finish" : `Rewriting ${short(store.manifest.totals.people)} people`, 2);
      await store.withLock(async () => {
        if (store.manifest.applied_jobs.includes(ctx.job.id)) return;
        ctx.check();
        await c.run("set preserve_insertion_order = false");
        const par = readParallelism(store.duck.memoryLimit, store.duck.threads);
        if (par.threads < store.duck.threads) limit.release = await store.duck.limitThreads(par.threads);
        await writeAndSwitch(ctx, c, store, store.visibleSql(), { stage: "Compacting", what: `Rewriting ${short(store.manifest.totals.people)} people into fresh files`, from: 2, span: 95 });
      });
    } finally {
      await limit.release?.();
      c.closeSync();
    }
    const after = { files: store.manifest.people ? parquetFiles(join(store.root, store.manifest.people)) : 0, bytes: peopleBytes(store) };
    Object.assign(ctx.result, { files_before: cp.files_before, files_after: after.files, bytes_before: cp.bytes_before, bytes_after: after.bytes, bytes_freed: Math.max(0, cp.bytes_before - after.bytes) });
    await audit(deps.pg, ctx.job.requested_by, "admin.data_compacted", "data_storage", null, ctx.result);
    return `People data went from ${size(cp.bytes_before || 1)} to ${size(after.bytes || 1)} (${cp.files_before} files became ${after.files}).`;
  });
}

/**
 * data_clear_temp ("Clean up leftovers"): staging folders of imports that finished, failed or were stopped, spill
 * folders of an engine that has quit, old people versions and work files a crash or a failed import left, copies
 * an interrupted restore left (directory/disk.ts findLeftovers). A queued or running job's files are never touched.
 */
export function makeClearTempTask(deps: StorageDeps) {
  return makeDataTask(deps, "data_clear_temp", async (ctx) => {
    const { store, pg } = deps;
    ctx.stage("Clearing leftovers", "Finding files no job needs", 5);
    // This job is running itself: it doesn't count as another job using the folder.
    const jobs = (await pg.db.query<JobInfo>("select id::text, kind, dataset_id::text, status from public.directory_jobs where id <> $1", [ctx.job.id])).rows;
    const found = findLeftovers(store.root, { jobs, currentPeople: store.manifest.people });
    let freed = 0;
    let done = 0;
    for (const l of found) {
      ctx.check();
      ctx.stage("Clearing leftovers", `${done + 1} of ${found.length}: ${size(l.bytes || 1)}${l.kind === "import" ? " of import staging files" : l.kind === "spill" ? " of spill files" : l.kind === "version" ? " of an old people version" : " of work files"}`, 10 + (done / Math.max(1, found.length)) * 85);
      rmSync(l.path, { recursive: true, force: true });
      freed += l.bytes;
      done++;
    }
    ctx.result.bytes = freed;
    ctx.result.items = found.length;
    await audit(pg, ctx.job.requested_by, "admin.data_temp_cleared", "data_storage", null, { bytes: freed, items: found.length });
    return freed ? `Freed ${size(freed)}.` : "There were no leftovers to clear.";
  });
}
