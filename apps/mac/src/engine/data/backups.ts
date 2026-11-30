import { copyFileSync, existsSync, linkSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import type { PGlite } from "@electric-sql/pglite";
import { lit, rows } from "../directory/duck";
import { short, size } from "../directory/import";
import { dirBytes, type DirectoryStore, type Manifest } from "../directory/store";
import type { LocalPg } from "../local-supabase/pg";
import { audit, makeDataTask, Permanent, type DataJobDeps } from "./jobs";
import { recordRun, sourcesRoot } from "./source-rows";
import { allowedSql, loadSuppressions, mergeBackSql, writeAndSwitch } from "./trash";

// Local snapshots of the directory and its data tables (docs/Plan.md 10.20):
// <data>/backups/<stamp>/
//   directory/manifest.json and the people version's Parquet files
//   sources/<dataset>/rows.parquet   each dataset's source rows
//   db/<table>.ndjson                the data tables, one JSON row per line
//   manifest.json                    what's in it
// Parquet files are hard links (a directory version is never changed in
// place, so a snapshot costs almost no disk until the directory moves on);
// they're copied when the disk can't link. Nightly on the sending Mac and on
// demand, keeping the last N. Restoring brings back the whole directory or
// one dataset as a job; erased and suppressed people never come back.
//
// R2: uploadSnapshotToR2() is the hook for copying snapshots to R2 once the
// cloud relay is deployed (Plan 10.20 step 3); until then snapshots stay on
// this Mac.

export const BACKUP_TABLES = [
  "directory_datasets",
  "data_import_runs",
  "data_dataset_meta",
  "data_licences",
  "data_erasure_requests",
  "outreach_platform_suppressions",
  "directory_people",
] as const;

export type BackupManifest = {
  id: string;
  created_at: string;
  kind: "nightly" | "manual";
  by: string | null;
  directory: { version: number; people: string | null; totals: Manifest["totals"]; bytes: number };
  datasets: { id: string; name: string; people: number }[];
  tables: Record<string, number>;
  bytes: number;
  /** Bytes not shared with the live directory (hard links count once). */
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

/** Exports the data tables as NDJSON files. */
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

/** Hook: copy a finished snapshot to R2 (Plan 10.20 step 3, once the cloud relay is deployed). Not wired yet. */
export async function uploadSnapshotToR2(_dir: string): Promise<{ uploaded: boolean; note: string }> {
  // TODO(R2): upload in resumable parts through the relay (apps/relay) once it's deployed; record the object keys in manifest.r2.
  return { uploaded: false, note: "Kept on this Mac. Copies to R2 start once the cloud relay is live." };
}

export type BackupDeps = DataJobDeps & { store: DirectoryStore; dataDir: string };

const stampOf = (d: Date) => d.toISOString().replace(/[:.]/g, "-");

export async function backupSetting(db: PGlite, key: "data_backups_keep" | "data_backups_nightly"): Promise<number | boolean> {
  const v = (await db.query<{ value: unknown }>("select value from public.platform_settings where key = $1", [key])).rows[0]?.value;
  if (key === "data_backups_keep") return Math.max(1, Math.min(100, Number(v ?? 7) || 7));
  return v !== false;
}

/** data_backup: a snapshot now, then keep the last N. */
export function makeBackupTask(deps: BackupDeps) {
  return makeDataTask(deps, "data_backup", async (ctx) => {
    const { store, pg, dataDir } = deps;
    const cp = ctx.checkpoint as { id?: string; created?: string };
    cp.created ??= new Date().toISOString();
    const created = new Date(cp.created);
    cp.id ??= stampOf(created);
    const dir = join(backupsRoot(dataDir), cp.id);
    // A resumed backup starts again (linking is quick).
    rmSync(dir, { recursive: true, force: true });
    mkdirSync(dir, { recursive: true });
    await ctx.save();
    let manifestCopy: Manifest | null = null;
    let datasets: BackupManifest["datasets"] = [];
    // The directory's files and the tables are taken together, so they match.
    await store.withLock(async () => {
      ctx.check();
      const m = store.manifest;
      manifestCopy = JSON.parse(JSON.stringify(m)) as Manifest;
      const files = m.people ? readdirSync(join(store.root, m.people), { recursive: true }).filter((f) => String(f).endsWith(".parquet")).length : 0;
      let done = 0;
      ctx.stage("Copying the directory", `Linking ${files} Parquet files (${size(m.bytes)})`, 5);
      if (m.people) linkTree(join(store.root, m.people), join(dir, "directory", m.people), () => ctx.stage("Copying the directory", `File ${++done} of ${files}`, 5 + (done / Math.max(1, files)) * 40));
      mkdirSync(join(dir, "directory"), { recursive: true });
      writeFileSync(join(dir, "directory", "manifest.json"), JSON.stringify(m, null, 2));
      ctx.check();
      ctx.stage("Copying source rows", "Each dataset's rows as they arrived", 48);
      if (existsSync(sourcesRoot(store))) linkTree(sourcesRoot(store), join(dir, "sources"));
      if (m.people) {
        const c = await store.duck.connect();
        try {
          const counts = await rows<{ id: string; n: number }>(c, `select id, count(*) as n from (select unnest(dataset_ids) as id from ${store.peopleSql()}) group by 1`);
          const names = new Map((await pg.db.query<{ id: string; name: string }>("select id, name from public.directory_datasets")).rows.map((r) => [r.id, r.name]));
          datasets = counts.map((r) => ({ id: String(r.id), name: names.get(String(r.id)) ?? "Deleted dataset", people: r.n }));
        } finally {
          c.closeSync();
        }
      }
      ctx.stage("Exporting the data tables", BACKUP_TABLES.join(", "), 60);
      ctx.result.tables = await exportTables(pg.db, join(dir, "db"));
    });
    ctx.check();
    ctx.stage("Finishing", "Writing the snapshot's manifest", 85);
    const mc = manifestCopy as unknown as Manifest;
    const shared = [join(store.root, "people"), sourcesRoot(store)];
    const manifest: BackupManifest = {
      id: cp.id,
      created_at: created.toISOString(),
      kind: ctx.job.payload.kind === "nightly" ? "nightly" : "manual",
      by: ctx.job.requested_by,
      directory: { version: mc.version, people: mc.people, totals: mc.totals, bytes: mc.bytes },
      datasets,
      tables: ctx.result.tables as Record<string, number>,
      bytes: dirBytes(dir),
      own_bytes: ownBytes(dir, shared),
      r2: await uploadSnapshotToR2(dir),
    };
    writeFileSync(join(dir, "manifest.json.tmp"), JSON.stringify(manifest, null, 2));
    renameSync(join(dir, "manifest.json.tmp"), join(dir, "manifest.json"));
    ctx.stage("Finishing", "Removing old snapshots", 95);
    const keep = (await backupSetting(pg.db, "data_backups_keep")) as number;
    const all = listBackups(dataDir);
    for (const old of all.slice(keep)) rmSync(join(backupsRoot(dataDir), old.id), { recursive: true, force: true });
    ctx.result.kept = Math.min(all.length, keep);
    ctx.result.people = mc.totals.people;
    await audit(pg, ctx.job.requested_by, "admin.data_backup_made", "data_backup", cp.id, { kind: manifest.kind, people: mc.totals.people, bytes: manifest.bytes, own_bytes: manifest.own_bytes });
    return `Snapshot of ${short(mc.totals.people)} people and ${Object.keys(manifest.tables).length} tables (${size(manifest.own_bytes || 1)} of its own). Keeping the last ${keep}.`;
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
  const then = backupRows(deps.dataDir, id, "directory_datasets") as { id: string; name: string; rows_read: number; imported_at: string | null }[];
  const now = (await deps.pg.db.query<{ id: string; name: string; rows_read: number; imported_at: string | null }>("select id, name, rows_read, imported_at::text from public.directory_datasets")).rows;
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
      const [n] = await rows<{ n: number }>(c, `select count(*) as n from ${deps.store.peopleSql()} where list_contains(dataset_ids, ${lit(datasetId)})`);
      out.dataset = { id: datasetId, name: t.name, people_now: n?.n ?? 0, people_then: b.datasets.find((d) => d.id === datasetId)?.people ?? 0 };
    } finally {
      c.closeSync();
    }
  }
  return out;
}

const backupPeople = (dataDir: string, b: BackupManifest) =>
  b.directory.people ? `read_parquet(${lit(join(backupsRoot(dataDir), b.id, "directory", b.directory.people, "**", "*.parquet"))}, hive_partitioning = false, union_by_name = true)` : null;

/** data_backup_restore: the whole directory, or one dataset, back to a snapshot. */
export function makeBackupRestoreTask(deps: BackupDeps) {
  return makeDataTask(deps, "data_backup_restore", async (ctx) => {
    const { store, pg, dataDir } = deps;
    const id = String(ctx.job.payload.backup_id ?? "");
    const datasetId = typeof ctx.job.payload.dataset_id === "string" ? ctx.job.payload.dataset_id : null;
    const b = readBackup(dataDir, id);
    if (!b) throw new Permanent("That snapshot isn't on this Mac any more.");
    const then = backupRows(dataDir, id, "directory_datasets");
    const target = datasetId ? then.find((d) => d.id === datasetId) : null;
    if (datasetId && !target) throw new Permanent("That dataset isn't in this snapshot.");
    const cp = ctx.checkpoint as { phase?: string };
    cp.phase ??= "people";
    const label = target ? String(target.name) : `the whole directory`;
    if (cp.phase === "people") {
      if (!store.manifest.applied_jobs.includes(ctx.job.id)) {
        ctx.stage("Restoring people", store.locked ? "Waiting for another change to the directory to finish" : `Bringing back ${label} as it was ${b.created_at.slice(0, 16).replace("T", " ")}`, 3);
        const c = await store.duck.connect();
        try {
          await loadSuppressions(c, pg);
          await store.withLock(async () => {
            ctx.check();
            await c.run("set preserve_insertion_order = false");
            const saved = backupPeople(dataDir, b);
            let relation: string;
            if (datasetId) {
              const ds = lit(datasetId);
              const base = `(select * replace (list_filter(dataset_ids, x -> x <> ${ds}) as dataset_ids) from ${store.peopleSql()} where dataset_ids <> [${ds}])`;
              const mine = saved ? allowedSql(store, `(select * from ${saved} where list_contains(dataset_ids, ${ds}))`) : `(select * from ${store.peopleSql()} where false)`;
              relation = mergeBackSql(base, mine, datasetId);
            } else relation = saved ? allowedSql(store, saved) : `(select * from ${store.peopleSql()} where false)`;
            await writeAndSwitch(ctx, c, store, relation, { stage: "Restoring people", what: `Writing ${label} as it was`, from: 3, span: 77 });
          });
        } finally {
          c.closeSync();
        }
      }
      cp.phase = "rows";
      await ctx.save();
    }
    ctx.stage("Restoring datasets", "Putting the datasets and their source rows back", 85);
    const keep = datasetId ? [target!] : then;
    await pg.as("service_role", { sub: ctx.job.requested_by ?? undefined }, async (tx) => {
      if (!datasetId) {
        // Datasets added since the snapshot go (their jobs keep their rows).
        const ids = then.map((d) => String(d.id));
        await tx.query("update public.directory_jobs set dataset_id = null, updated_at = now() where dataset_id is not null and not (dataset_id = any($1::uuid[])) and status not in ('queued', 'running') and kind <> 'directory_import'", [ids]);
        await tx.query("delete from public.directory_datasets d where not (d.id = any($1::uuid[])) and not exists (select 1 from public.directory_jobs j where j.dataset_id = d.id and j.status in ('queued', 'running'))", [ids]);
      }
      for (const d of keep) {
        await tx.query(
          `insert into public.directory_datasets select * from jsonb_populate_record(null::public.directory_datasets, $1::jsonb)
           on conflict (id) do update set name = excluded.name, rows_read = excluded.rows_read, rows_imported = excluded.rows_imported, rows_merged = excluded.rows_merged,
             rows_blocked = excluded.rows_blocked, rows_invalid = excluded.rows_invalid, rows_suppressed = excluded.rows_suppressed, status = 'ready', error = null, updated_at = now()`,
          [JSON.stringify({ ...d, status: "ready", error: null, file_path: null })],
        );
      }
    });
    // Source rows as they were.
    const srcBackup = join(backupsRoot(dataDir), id, "sources");
    for (const d of keep) {
      const from = join(srcBackup, String(d.id));
      const to = join(sourcesRoot(store), String(d.id));
      if (!existsSync(from)) continue;
      rmSync(to, { recursive: true, force: true });
      linkTree(from, to);
    }
    if (!datasetId && existsSync(sourcesRoot(store))) {
      const ids = new Set(then.map((d) => String(d.id)));
      for (const f of readdirSync(sourcesRoot(store))) if (!ids.has(f)) rmSync(join(sourcesRoot(store), f), { recursive: true, force: true });
    }
    for (const d of keep)
      await recordRun(pg.db, { datasetId: String(d.id), kind: "restore", jobId: datasetId ? ctx.job.id : null, rowsTotal: Number(d.rows_read ?? 0), counts: { snapshot: 0 }, importedBy: ctx.job.requested_by, startedAt: ctx.job.started_at });
    await audit(pg, ctx.job.requested_by, "admin.data_backup_restored", "data_backup", id, { dataset_id: datasetId, people: store.manifest.totals.people });
    ctx.result.people = store.manifest.totals.people;
    return `Restored ${label} to the snapshot of ${b.created_at.slice(0, 16).replace("T", " ")}: ${short(store.manifest.totals.people)} people in the directory now.`;
  });
}

/** Folder of a backup relative to the data folder (for the Storage tab). */
export const backupPath = (dataDir: string, id: string) => relative(dataDir, join(backupsRoot(dataDir), id));
