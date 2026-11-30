import { existsSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { short, size } from "../directory/import";
import { dirBytes, type DirectoryStore } from "../directory/store";
import { backupsRoot, ownBytes } from "./backups";
import { exportsRoot } from "./exports";
import { audit, makeDataTask, type DataJobDeps } from "./jobs";
import type { DirectoryModel } from "../directory/merged";
import { trashRoot, writeAndSwitch } from "./trash";

// Admin › Data › Storage (docs/Plan.md 10.20): disk used per layer on this
// Mac, compaction (rewrites the directory's current version into fresh,
// sorted files) and clearing temporary files.

export type Layer = { key: string; label: string; bytes: number; path: string; note?: string };

export function layers(store: DirectoryStore, model: DirectoryModel, dataDir: string, pgDir: string | null): Layer[] {
  const root = store.root;
  const people = join(root, "people");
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
      bytes: ownBytes(backupsRoot(dataDir), [model.sourceRoot]),
      path: backupsRoot(dataDir),
      note: "Only what isn't shared with the live files (snapshots link unchanged files).",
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

/** data_compact: rewrites the current version (merging small files, dropping space left by erasures). */
export function makeCompactTask(deps: StorageDeps) {
  return makeDataTask(deps, "data_compact", async (ctx) => {
    const { store } = deps;
    if (!store.manifest.people) return "The directory is empty: nothing to compact.";
    const before = { files: parquetFiles(join(store.root, store.manifest.people)), bytes: store.manifest.bytes };
    const c = await store.duck.connect();
    try {
      ctx.stage("Compacting", store.locked ? "Waiting for another change to the directory to finish" : `Rewriting ${short(store.manifest.totals.people)} people`, 2);
      await store.withLock(async () => {
        if (store.manifest.applied_jobs.includes(ctx.job.id)) return;
        ctx.check();
        await c.run("set preserve_insertion_order = false");
        await writeAndSwitch(ctx, c, store, store.visibleSql(), { stage: "Compacting", what: `Rewriting ${short(store.manifest.totals.people)} people into fresh files`, from: 2, span: 95 });
      });
    } finally {
      c.closeSync();
    }
    const after = { files: store.manifest.people ? parquetFiles(join(store.root, store.manifest.people)) : 0, bytes: store.manifest.bytes };
    Object.assign(ctx.result, { files_before: before.files, files_after: after.files, bytes_before: before.bytes, bytes_after: after.bytes });
    await audit(deps.pg, ctx.job.requested_by, "admin.data_compacted", "data_storage", null, ctx.result);
    return `${before.files} files (${size(before.bytes || 1)}) became ${after.files} (${size(after.bytes || 1)}).`;
  });
}

/** data_clear_temp: work folders of finished jobs, DuckDB's spill files, old versions left by a crash, orphaned source rows. */
export function makeClearTempTask(deps: StorageDeps) {
  return makeDataTask(deps, "data_clear_temp", async (ctx) => {
    const { store, pg } = deps;
    const root = store.root;
    let freed = 0;
    const drop = (p: string) => {
      freed += dirBytes(p);
      rmSync(p, { recursive: true, force: true });
    };
    ctx.stage("Clearing temporary files", "Work folders of finished jobs", 10);
    const active = new Set((await pg.db.query<{ id: string }>("select id from public.directory_jobs where status in ('queued', 'running')")).rows.map((r) => r.id));
    for (const f of existsSync(join(root, "imports")) ? readdirSync(join(root, "imports")) : []) if (!active.has(f) && f !== ctx.job.id) drop(join(root, "imports", f));
    ctx.stage("Clearing temporary files", "DuckDB's temporary files", 35);
    // Imports and other directory jobs run one at a time on this queue, so nothing is spilling now.
    for (const f of existsSync(join(root, "tmp")) ? readdirSync(join(root, "tmp")) : []) drop(join(root, "tmp", f));
    ctx.stage("Clearing temporary files", "Directory versions no search reads", 60);
    const current = store.manifest.people?.split("/").pop();
    for (const v of existsSync(join(root, "people")) ? readdirSync(join(root, "people")) : []) if (v !== current) drop(join(root, "people", v));
    ctx.stage("Clearing temporary files", "Copies left by an interrupted restore", 80);
    for (const f of existsSync(root) ? readdirSync(root) : []) if (/^source\.before-/.test(f)) drop(join(root, f));
    ctx.result.bytes = freed;
    await audit(pg, ctx.job.requested_by, "admin.data_temp_cleared", "data_storage", null, { bytes: freed });
    return freed ? `Freed ${size(freed)}.` : "There were no temporary files to clear.";
  });
}
