import { copyFileSync, existsSync, linkSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { PGlite } from "@electric-sql/pglite";
import { lit, rows } from "../directory/duck";
import { short, size } from "../directory/import";
import type { DirectoryModel } from "../directory/merged";
import { dirBytes, type DirectoryStore, type Manifest } from "../directory/store";
import type { LocalPg } from "../local-supabase/pg";
import { audit, makeDataTask, Permanent, type DataJobDeps } from "./jobs";
import { datasetSourceDir, recordRun } from "./runs";
import { allowedWhere, loadSuppressions, putSourceRowsBack } from "./trash";

// Local snapshots of the directory (docs/Plan.md 10.20):
// <data>/backups/<stamp>/
//   source/...           every source row (the merged-records layer's files;
//                        merged people, key indexes and companies are rebuilt
//                        from these and the change rows, so they aren't kept)
//   db/<table>.ndjson    the data tables, one JSON row per line
//   manifest.json        what's in it
// Parquet files are hard links (source files are never changed in place, so a
// snapshot costs almost no disk until they change); copied when the disk
// can't link. Nightly on the sending Mac and on demand, keeping the last N.
// Restoring the whole directory puts the source rows back and rebuilds every
// merged record (DirectoryModel.rebuild); restoring one dataset puts its rows
// back and recomputes its people. Erased and suppressed people never come
// back. Change rows (team edits, synced) are kept as they are now.
//
// R2: uploadSnapshotToR2() is the hook for copying snapshots to R2 once the
// cloud relay is deployed (Plan 10.20 step 3); until then they stay here.

export const BACKUP_TABLES = [
  "directory_datasets",
  "data_import_runs",
  "data_dataset_meta",
  "data_licences",
  "data_erasure_requests",
  "outreach_platform_suppressions",
  "directory_people",
  "directory_changes",
] as const;

export type BackupManifest = {
  id: string;
  created_at: string;
  kind: "nightly" | "manual";
  by: string | null;
  directory: { version: number; people: string | null; totals: Manifest["totals"]; bytes: number };
  datasets: { id: string; name: string; people: number; rows: number }[];
  tables: Record<string, number>;
  bytes: number;
  /** Bytes not shared with the live files (hard links count once). */
  own_bytes: number;
  r2: { uploaded: boolean; note: string };
};

export const backupsRoot = (dataDir: string) => join(dataDir, "backups");

export function listBackups(dataDir: string): BackupManifest[] {
  const root = backupsRoot(dataDir);
  if (!existsSync(root)) return [];
  const out: BackupManifest[] = [];
  for (const id of readdirSync(root)) {
    const f = join(root, id, "manifest.json");
    if (!existsSync(f)) continue;
    try {
      out.push(JSON.parse(readFileSync(f, "utf8")) as BackupManifest);
    } catch {
      // Half-written: the backup job redoes it.
    }
  }
  return out.sort((a, b) => b.created_at.localeCompare(a.created_at));
}

export function readBackup(dataDir: string, id: string): BackupManifest | null {
  if (!/^[0-9TZ-]{10,40}$/.test(id)) return null;
  const f = join(backupsRoot(dataDir), id, "manifest.json");
  return existsSync(f) ? (JSON.parse(readFileSync(f, "utf8")) as BackupManifest) : null;
}

/** Hard-links (or copies) every file under `from` into `to`. */
function linkTree(from: string, to: string, onFile?: () => void): void {
  for (const f of readdirSync(from, { recursive: true }).map(String)) {
    const src = join(from, f);
    if (!statSync(src).isFile()) continue;
    const dst = join(to, f);
    mkdirSync(dirname(dst), { recursive: true });
    try {
      linkSync(src, dst);
    } catch {
      copyFileSync(src, dst);
    }
    onFile?.();
  }
}

/** Bytes of files under `dir` whose inode isn't also in `shared` folders (hard links count once). */
export function ownBytes(dir: string, shared: string[]): number {
  const seen = new Set<string>();
  for (const s of shared) {
    if (!existsSync(s)) continue;
    for (const f of readdirSync(s, { recursive: true }).map(String)) {
      try {
        const st = statSync(join(s, f));
        if (st.isFile()) seen.add(`${st.dev}:${st.ino}`);
      } catch {
        // Gone meanwhile.
      }
    }
  }
  let total = 0;
  if (!existsSync(dir)) return 0;
  for (const f of readdirSync(dir, { recursive: true }).map(String)) {
    try {
      const st = statSync(join(dir, f));
      if (st.isFile() && !seen.has(`${st.dev}:${st.ino}`)) {
        seen.add(`${st.dev}:${st.ino}`);
        total += st.size;
      }
    } catch {
      // Gone meanwhile.
    }
  }
  return total;
}

async function exportTables(db: PGlite, dir: string): Promise<Record<string, number>> {
  mkdirSync(dir, { recursive: true });
  const counts: Record<string, number> = {};
  for (const t of BACKUP_TABLES) {
    const r = await db.query<{ j: string }>(`select row_to_json(t)::text as j from public.${t} t`);
    writeFileSync(join(dir, `${t}.ndjson`), r.rows.map((x) => x.j).join("\n") + (r.rows.length ? "\n" : ""));
    counts[t] = r.rows.length;
  }
  return counts;
}

/** The rows of one table in a backup. */
export function backupRows(dataDir: string, id: string, table: (typeof BACKUP_TABLES)[number]): Record<string, unknown>[] {
  const f = join(backupsRoot(dataDir), id, "db", `${table}.ndjson`);
  if (!existsSync(f)) return [];
  return readFileSync(f, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((l) => JSON.parse(l) as Record<string, unknown>);
}

const parquetUnder = (dir: string) => (existsSync(dir) ? readdirSync(dir, { recursive: true }).map(String).filter((f) => f.endsWith(".parquet")).map((f) => join(dir, f)) : []);

/** Hook: copy a finished snapshot to R2 (Plan 10.20 step 3, once the cloud relay is deployed). Not wired yet. */
export async function uploadSnapshotToR2(_dir: string): Promise<{ uploaded: boolean; note: string }> {
  // TODO(R2): upload in resumable parts through the relay (apps/relay) once it's deployed; record the object keys in manifest.r2.
  return { uploaded: false, note: "Kept on this Mac. Copies to R2 start once the cloud relay is live." };
}

export type BackupDeps = DataJobDeps & { store: DirectoryStore; model: DirectoryModel; dataDir: string };

const stampOf = (d: Date) => d.toISOString().replace(/[:.]/g, "-");

export async function backupSetting(db: PGlite, key: "data_backups_keep" | "data_backups_nightly"): Promise<number | boolean> {
  const v = (await db.query<{ value: unknown }>("select value from public.platform_settings where key = $1", [key])).rows[0]?.value;
  if (key === "data_backups_keep") return Math.max(1, Math.min(100, Number(v ?? 7) || 7));
  return v !== false;
}

/** data_backup: a snapshot now, then keep the last N. */
export function makeBackupTask(deps: BackupDeps) {
  return makeDataTask(deps, "data_backup", async (ctx) => {
    const { store, model, pg, dataDir } = deps;
    const cp = ctx.checkpoint as { id?: string; created?: string };
    cp.created ??= new Date().toISOString();
    const created = new Date(cp.created);
    cp.id ??= stampOf(created);
    const dir = join(backupsRoot(dataDir), cp.id);
    // A resumed backup starts again (linking is quick).
    rmSync(dir, { recursive: true, force: true });
    mkdirSync(dir, { recursive: true });
    await ctx.save();
    let mc: Manifest | null = null;
    let datasets: BackupManifest["datasets"] = [];
    // The source rows and the tables are taken together, so they match.
    await store.withLock(async () => {
      ctx.check();
      mc = JSON.parse(JSON.stringify(store.manifest)) as Manifest;
      const files = parquetUnder(model.sourceRoot).length;
      let done = 0;
      ctx.stage("Copying source rows", `Linking ${files} Parquet files`, 5);
      linkTree(model.sourceRoot, join(dir, "source"), () => ctx.stage("Copying source rows", `File ${++done} of ${files}`, 5 + (done / Math.max(1, files)) * 45));
      mkdirSync(join(dir, "directory"), { recursive: true });
      writeFileSync(join(dir, "directory", "manifest.json"), JSON.stringify(store.manifest, null, 2));
      ctx.check();
      if (files) {
        const c = await store.duck.connect();
        try {
          const counts = await rows<{ id: string; people: number; rows: number }>(c, `select dataset_id as id, count(distinct person_id) as people, count(*) as rows from ${model.sourcesSql()} group by 1`);
          const names = new Map((await pg.db.query<{ id: string; name: string }>("select id::text, name from public.directory_datasets")).rows.map((r) => [r.id, r.name]));
          datasets = counts.filter((r) => names.has(String(r.id))).map((r) => ({ id: String(r.id), name: names.get(String(r.id))!, people: r.people, rows: r.rows }));
        } finally {
          c.closeSync();
        }
      }
      ctx.stage("Exporting the data tables", BACKUP_TABLES.join(", "), 60);
      ctx.result.tables = await exportTables(pg.db, join(dir, "db"));
    });
    ctx.check();
    ctx.stage("Finishing", "Writing the snapshot's manifest", 85);
    const m = mc as unknown as Manifest;
    const manifest: BackupManifest = {
      id: cp.id,
      created_at: created.toISOString(),
      kind: ctx.job.payload.kind === "nightly" ? "nightly" : "manual",
      by: ctx.job.requested_by,
      directory: { version: m.version, people: m.people, totals: m.totals, bytes: m.bytes },
      datasets,
      tables: ctx.result.tables as Record<string, number>,
      bytes: dirBytes(dir),
      own_bytes: ownBytes(dir, [model.sourceRoot]),
      r2: await uploadSnapshotToR2(dir),
    };
    writeFileSync(join(dir, "manifest.json.tmp"), JSON.stringify(manifest, null, 2));
    renameSync(join(dir, "manifest.json.tmp"), join(dir, "manifest.json"));
    ctx.stage("Finishing", "Removing old snapshots", 95);
    const keep = (await backupSetting(pg.db, "data_backups_keep")) as number;
    const all = listBackups(dataDir);
    for (const old of all.slice(keep)) rmSync(join(backupsRoot(dataDir), old.id), { recursive: true, force: true });
    ctx.result.kept = Math.min(all.length, keep);
    ctx.result.people = m.totals.people;
    await audit(pg, ctx.job.requested_by, "admin.data_backup_made", "data_backup", cp.id, { kind: manifest.kind, people: m.totals.people, bytes: manifest.bytes, own_bytes: manifest.own_bytes });
    return `Snapshot of ${short(m.totals.people)} people and ${Object.keys(manifest.tables).length} tables (${size(manifest.own_bytes || 1)} of its own). Keeping the last ${keep}.`;
  });
}

export type RestorePreview = {
  backup: { id: string; created_at: string; people: number };
  people_now: number;
  people_then: number;
  datasets_back: string[];
  datasets_removed: string[];
  datasets_changed: string[];
  dataset?: { id: string; name: string; people_now: number; people_then: number };
};

/** What restoring a snapshot (or one dataset from it) will change, for the confirmation. */
export async function restorePreview(deps: { pg: LocalPg; store: DirectoryStore; dataDir: string }, id: string, datasetId: string | null): Promise<RestorePreview> {
  const b = readBackup(deps.dataDir, id);
  if (!b) throw new Permanent("That snapshot isn't on this Mac any more.");
  const then = backupRows(deps.dataDir, id, "directory_datasets") as { id: string; name: string; rows_read: number }[];
  const now = (await deps.pg.db.query<{ id: string; name: string; rows_read: number }>("select id::text, name, rows_read from public.directory_datasets")).rows;
  const nowIds = new Set(now.map((d) => d.id));
  const thenIds = new Set(then.map((d) => d.id));
  const out: RestorePreview = {
    backup: { id: b.id, created_at: b.created_at, people: b.directory.totals.people },
    people_now: deps.store.manifest.totals.people,
    people_then: b.directory.totals.people,
    datasets_back: then.filter((d) => !nowIds.has(d.id)).map((d) => d.name),
    datasets_removed: now.filter((d) => !thenIds.has(d.id)).map((d) => d.name),
    datasets_changed: now.filter((d) => thenIds.has(d.id) && then.find((t) => t.id === d.id)!.rows_read !== d.rows_read).map((d) => d.name),
  };
  if (datasetId) {
    const t = then.find((d) => d.id === datasetId);
    if (!t) throw new Permanent("That dataset isn't in this snapshot.");
    const c = await deps.store.duck.connect();
    try {
      const [n] = await rows<{ n: number }>(c, `select count(*) as n from ${deps.store.visibleSql()} where list_contains(dataset_ids, ${lit(datasetId)})`);
      out.dataset = { id: datasetId, name: t.name, people_now: n?.n ?? 0, people_then: b.datasets.find((d) => d.id === datasetId)?.people ?? 0 };
    } finally {
      c.closeSync();
    }
  }
  return out;
}

/** data_backup_restore: the whole directory, or one dataset, back to a snapshot. */
export function makeBackupRestoreTask(deps: BackupDeps) {
  return makeDataTask(deps, "data_backup_restore", async (ctx) => {
    const { store, model, pg, dataDir } = deps;
    const id = String(ctx.job.payload.backup_id ?? "");
    const datasetId = typeof ctx.job.payload.dataset_id === "string" ? ctx.job.payload.dataset_id : null;
    const b = readBackup(dataDir, id);
    if (!b) throw new Permanent("That snapshot isn't on this Mac any more.");
    const bdir = join(backupsRoot(dataDir), id);
    const then = backupRows(dataDir, id, "directory_datasets");
    const target = datasetId ? then.find((d) => d.id === datasetId) : null;
    if (datasetId && !target) throw new Permanent("That dataset isn't in this snapshot.");
    const cp = ctx.checkpoint as { phase?: string };
    cp.phase ??= "rows";
    const label = target ? String(target.name) : "the whole directory";
    const when = b.created_at.slice(0, 16).replace("T", " ");

    // ------------------------------------------------------------ the datasets' database rows
    if (cp.phase === "rows") {
      ctx.stage("Restoring datasets", `Putting ${label} back as it was ${when}`, 2);
      const keep = datasetId ? [target!] : then;
      await pg.as("service_role", { sub: ctx.job.requested_by ?? undefined }, async (tx) => {
        if (!datasetId) {
          // Datasets imported since the snapshot go (their import jobs with them; other jobs keep their rows).
          const ids = then.map((d) => String(d.id));
          await tx.query(
            "update public.directory_jobs set dataset_id = null, updated_at = now() where dataset_id is not null and not (dataset_id = any($1::uuid[])) and status not in ('queued', 'running') and kind <> 'directory_import'",
            [ids],
          );
          await tx.query("update public.directory_jobs set dataset_id = null where id = $1", [ctx.job.id]);
          await tx.query("delete from public.directory_datasets d where not (d.id = any($1::uuid[])) and not exists (select 1 from public.directory_jobs j where j.dataset_id = d.id and j.status in ('queued', 'running'))", [ids]);
        }
        for (const d of keep)
          await tx.query(
            `insert into public.directory_datasets select * from jsonb_populate_record(null::public.directory_datasets, $1::jsonb)
             on conflict (id) do update set name = excluded.name, rows_read = excluded.rows_read, rows_imported = excluded.rows_imported, rows_merged = excluded.rows_merged,
               rows_blocked = excluded.rows_blocked, rows_invalid = excluded.rows_invalid, rows_suppressed = excluded.rows_suppressed, status = 'ready', error = null, updated_at = now()`,
            [JSON.stringify({ ...d, status: "ready", error: null, file_path: null })],
          );
      });
      cp.phase = "people";
      await ctx.save();
    }

    // ------------------------------------------------------------ one dataset: its rows back, its people recomputed
    if (cp.phase === "people" && datasetId) {
      ctx.stage("Restoring people", store.locked ? "Waiting for another change to the directory to finish" : `Putting back the rows of ${label}`, 10);
      const c = await model.connect();
      try {
        await store.withLock(async () => {
          ctx.check();
          const own = datasetSourceDir(model, datasetId);
          const oldFiles = parquetUnder(own);
          const oldIds = oldFiles.length
            ? (await rows<{ id: number }>(c, `select distinct person_id as id from read_parquet([${oldFiles.map(lit).join(", ")}], union_by_name = true) where person_id is not null`)).map((r) => Number(r.id))
            : [];
          rmSync(own, { recursive: true, force: true });
          const saved = parquetUnder(join(bdir, "source")).filter((f) => f.includes(`ds=${datasetId}`) || f.includes("ds=legacy"));
          const r = await putSourceRowsBack(ctx, c, deps, { datasetId, files: saved, tag: `restore-${ctx.job.id}`, stage: "Restoring people", from: 10, span: 60 });
          // People who had rows of this dataset and have none now go (or lose its values).
          const back = new Set((await rows<{ id: number }>(c, `select distinct person_id as id from ${model.sourcesSql()} where dataset_id = ${lit(datasetId)}`)).map((x) => Number(x.id)));
          const stale = oldIds.filter((i) => !back.has(i));
          for (let i = 0; i < stale.length; i += 50_000) await model.recompute(c, stale.slice(i, i + 50_000));
          ctx.result.people = r.people;
          ctx.result.rows_held_back = r.held;
        });
      } finally {
        c.closeSync();
      }
      cp.phase = "finish";
      await ctx.save();
    }

    // ------------------------------------------------------------ the whole directory: every source row back, every record rebuilt
    if (cp.phase === "people" && !datasetId) {
      ctx.stage("Restoring people", store.locked ? "Waiting for another change to the directory to finish" : "Putting every source row back", 5);
      const c = await model.connect();
      try {
        await loadSuppressions(c, pg);
        await store.withLock(async () => {
          ctx.check();
          const live = model.sourceRoot;
          const aside = `${live}.before-${ctx.job.id}`;
          rmSync(aside, { recursive: true, force: true });
          if (existsSync(live)) renameSync(live, aside);
          mkdirSync(live, { recursive: true });
          if (existsSync(join(bdir, "source"))) linkTree(join(bdir, "source"), live);
          // Rows of people erased or suppressed since stay out (a new file replaces a linked one, so the snapshot keeps its own).
          let held = 0;
          for (const f of parquetUnder(live)) {
            const [n] = await rows<{ n: number }>(c, `select count(*) as n from read_parquet(${lit(f)}) s where not ${allowedWhere(store, "s")}`);
            if (!n!.n) continue;
            held += n!.n;
            await c.run(`copy (select * from read_parquet(${lit(f)}) s where ${allowedWhere(store, "s")}) to ${lit(`${f}.tmp`)} (format parquet, compression zstd, row_group_size 100000)`);
            rmSync(f, { force: true });
            renameSync(`${f}.tmp`, f);
          }
          rmSync(aside, { recursive: true, force: true });
          ctx.result.rows_held_back = held;
        });
      } finally {
        c.closeSync();
      }
      cp.phase = "rebuild";
      await ctx.save();
    }
    if (cp.phase === "rebuild") {
      const r = await model.rebuild({ onProgress: (stage, detail, percent) => ctx.stage(stage, detail, 10 + percent * 0.85), shouldStop: ctx.halt, every: ctx.every });
      ctx.result.people = r.people;
      cp.phase = "finish";
      await ctx.save();
    }

    ctx.stage("Finishing", "Recording the restore", 97);
    const keep = datasetId ? [target!] : then;
    for (const d of keep)
      await recordRun(pg.db, { datasetId: String(d.id), kind: "restore", jobId: datasetId ? ctx.job.id : null, rowsTotal: Number(d.rows_read ?? 0), counts: {}, importedBy: ctx.job.requested_by, startedAt: ctx.job.started_at });
    await audit(pg, ctx.job.requested_by, "admin.data_backup_restored", "data_backup", id, { dataset_id: datasetId, people: store.manifest.totals.people, rows_held_back: ctx.result.rows_held_back ?? 0 });
    return `Restored ${label} to the snapshot of ${when}: ${short(store.manifest.totals.people)} people in the directory now.`;
  });
}
