import { appendFileSync, copyFileSync, existsSync, linkSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { PGlite } from "@electric-sql/pglite";
import { CompanyStore } from "../directory/companies";
import { freeBytes, freeFloor, lit, rows, type Duck } from "../directory/duck";
import { left, short, size } from "../directory/import";
import { NOT_KEPT_FILE, type DirectoryModel } from "../directory/merged";
import { shareStubs } from "../directory/schema";
import { SearchTable } from "../directory/searchtable";
import { DirectoryStore, type Manifest } from "../directory/store";
import type { LocalPg } from "../local-supabase/pg";
import {
  BACKUP_FORMAT,
  BackupDamaged,
  bytesNeeded,
  collectGarbage,
  deviceOf,
  driveBackupRoot,
  durableFiles,
  freezeFile,
  hashFile,
  ingest,
  keptInPlace,
  linkable,
  locationLabel,
  macBackupRoot,
  materialize,
  NotEnoughSpace,
  poolIndex,
  reachableRoots,
  readSnapshotFiles,
  roomChecker,
  SNAPSHOT_ID,
  tableEntry,
  uniqueBytes,
  writeJsonAtomic,
  type FileEntry,
  type LiveFile,
  type TableEntry,
} from "./backup-files";
import { audit, makeDataTask, Permanent, type DataJobContext, type DataJobDeps } from "./jobs";
import { datasetSourceDir, recordRun } from "./runs";
import { allowedWhere, loadSuppressions, putSourceRowsBack } from "./trash";

// Backups of the Directory (docs/Plan.md 10.20; the owner's decisions 2026-12-02, "we need to fix it"):
//
// Every backup holds what a restore needs to bring back every dataset, very large ones imported without their source
// rows included: the Directory's own files (merged people and deltas, source rows where kept, indexes, search table,
// companies, AI clean-up; backup-files.ts durableFiles) and the data tables. A restore of the whole directory puts the
// files back as they were and doesn't rebuild from source rows; one dataset can still be put back from its source rows.
//
// Where: <working space>/climbos-backups/ when a working space is set and can be written (another drive, per Mac),
// else <data>/backups/ on the Mac, saying so in the job's result. Every disk keeps its last 10 GB free; when neither
// has room the backup is skipped with a plain message and Owners and Admins are alerted.
// Incremental: Directory files are shared between snapshots by checksum, so keeping the last N costs one copy of
// each distinct file; pruning removes a shared file only when no kept snapshot uses it (backup-files.ts).
// Verified: every file is checksummed as it's written, and once a week (the sending Mac idle and plugged in, after
// other Directory work) the newest backup is restored into a scratch folder on its own drive and compared (people,
// companies, search rows, each dataset's people, a sample of records), then the scratch copy goes. Admin › Data shows
// the result; a failure alerts Owners and Admins.
//
// Snapshots of format 1 (<data>/backups/<id>/source/ + db/, before 2026-12-02) are still listed and restored: their
// source rows go back and every record is rebuilt (datasets without source rows can't come back from them).
//
// R2: uploadSnapshotToR2() is the hook for copying snapshots to R2 (Plan 10.20 step 3); not built yet.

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

/** Which change rows the backed-up files already hold (a restore applies the rest, made since). */
const LOCAL_TABLES = { directory_applied: "climbos_local.directory_applied" } as const;

export type SnapshotCounts = { people: number; companies: number; search_rows: number; per_dataset: Record<string, number> };

export type BackupManifest = {
  id: string;
  created_at: string;
  kind: "nightly" | "manual";
  by: string | null;
  /** 1: source rows and tables only (before 2026-12-02); 2: the whole Directory's files. */
  format?: 1 | 2;
  directory: { version: number; people: string | null; totals: Manifest["totals"]; bytes: number };
  datasets: { id: string; name: string; people: number; rows: number; source_rows_kept?: boolean }[];
  tables: Record<string, number>;
  /** Everything in the snapshot (its files and tables). */
  bytes: number;
  /** What this snapshot added to the disk (format 2: new shared files and its tables; format 1: not shared with the live files). */
  own_bytes: number;
  r2: { uploaded: boolean; note: string };
  /** Where it is (filled in when listed). */
  location?: { kind: "drive" | "mac"; root: string; label: string; note?: string | null };
  counts?: SnapshotCounts;
  /** A few people's ids and a hash of their main fields, compared by the test restore. */
  sample?: { id: number; h: string }[];
  stats?: { files: number; new_files: number; reused_files: number; written_bytes: number; linked_bytes: number; ms: number };
};

export type TestResult = {
  at: string;
  backup_id: string;
  backup_created_at: string;
  ok: boolean;
  message: string;
  where: string;
  checks: { files: number; bytes: number; people: number; companies: number; datasets: number; sample: number };
  ms: number;
};

export type Notify = (n: { title: string; body: string; link?: string }) => Promise<void>;

const DAY = 86_400_000;
export const TEST_EVERY_MS = 7 * DAY;

/** The Mac's own backup folder (format 1 snapshots live here too). */
export const backupsRoot = macBackupRoot;
const defaultDirectoryRoot = (dataDir: string) => join(dataDir, "directory");

function readManifest(root: string, id: string, kind: "drive" | "mac"): BackupManifest | null {
  const f = join(root, id, "manifest.json");
  if (!existsSync(f)) return null;
  try {
    const m = JSON.parse(readFileSync(f, "utf8")) as BackupManifest;
    m.format ??= 1;
    m.location = { kind, root, label: locationLabel({ root, kind }), note: m.location?.note ?? null };
    return m;
  } catch {
    // Half-written: the backup job redoes it.
    return null;
  }
}

/** Every finished snapshot on this Mac and on the working space drive when it's plugged in, newest first. */
export function listBackups(dataDir: string, directoryRoot = defaultDirectoryRoot(dataDir)): BackupManifest[] {
  const out: BackupManifest[] = [];
  for (const l of reachableRoots(dataDir, directoryRoot)) {
    if (!existsSync(l.root)) continue;
    for (const id of readdirSync(l.root)) {
      if (!SNAPSHOT_ID.test(id)) continue;
      const m = readManifest(l.root, id, l.kind);
      if (m) out.push(m);
    }
  }
  return out.sort((a, b) => b.created_at.localeCompare(a.created_at));
}

export function readBackup(dataDir: string, id: string, directoryRoot = defaultDirectoryRoot(dataDir)): BackupManifest | null {
  if (!SNAPSHOT_ID.test(id)) return null;
  return listBackups(dataDir, directoryRoot).find((b) => b.id === id) ?? null;
}

/** The rows of one table in a backup. */
export function backupRows(root: string, id: string, table: string): Record<string, unknown>[] {
  const f = join(root, id, "db", `${table}.ndjson`);
  if (!existsSync(f)) return [];
  return readFileSync(f, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((l) => JSON.parse(l) as Record<string, unknown>);
}

/** Bytes of files under `dir` whose inode isn't also in `shared` folders (hard links count once). */
export const ownBytes = uniqueBytes;

async function exportTable(db: PGlite, from: string, file: string): Promise<number> {
  const r = await db.query<{ j: string }>(`select row_to_json(t)::text as j from ${from} t`);
  writeFileSync(file, r.rows.map((x) => x.j).join("\n") + (r.rows.length ? "\n" : ""));
  return r.rows.length;
}

const parquetUnder = (dir: string) => (existsSync(dir) ? readdirSync(dir, { recursive: true }).map(String).filter((f) => f.endsWith(".parquet")).map((f) => join(dir, f)) : []);

/** Hook: copy a finished snapshot to R2 (Plan 10.20 step 3). The relay is live at sync.climbos.app, but snapshot upload isn't built yet. */
export async function uploadSnapshotToR2(_dir: string): Promise<{ uploaded: boolean; note: string }> {
  // TODO(R2): upload in resumable parts through the relay (apps/relay); record the object keys in manifest.r2.
  return { uploaded: false, note: "Kept on this Mac and its working space drive only for now." };
}

export type BackupDeps = DataJobDeps & {
  store: DirectoryStore;
  model: DirectoryModel;
  dataDir: string;
  /** A Mac notification beside the bell (the shell's notify; none in tests). */
  notify?: Notify;
  /** Free space of the disk holding a folder (tests simulate small disks). */
  freeBytes?: (dir: string) => number;
  /** Why background work should wait now (the Mac in use or on battery), or null: the weekly test restore yields to it. */
  mayRunBackground?: () => Promise<string | null>;
};

const stampOf = (d: Date) => d.toISOString().replace(/[:.]/g, "-");
const whenText = (iso: string) => iso.slice(0, 16).replace("T", " ");

export async function backupSetting(db: PGlite, key: "data_backups_keep" | "data_backups_nightly"): Promise<number | boolean> {
  const v = (await db.query<{ value: unknown }>("select value from public.platform_settings where key = $1", [key])).rows[0]?.value;
  if (key === "data_backups_keep") return Math.max(1, Math.min(100, Number(v ?? 7) || 7));
  return v !== false;
}

/** A bell notice to every Owner and Admin (in their first workspace), and a Mac notification. */
export async function alertAdmins(pg: LocalPg, title: string, body: string, notify?: Notify): Promise<void> {
  await pg.db
    .query(
      `select public.notify(m.workspace_id, 'data_backup', $1, $2, '/admin/data/backups', 'user', a.user_id)
       from public.team_members a
       join lateral (select workspace_id from public.workspace_members wm where wm.user_id = a.user_id order by wm.created_at limit 1) m on true
       where a.role in ('owner', 'admin') and not public.is_user_suspended(a.user_id)`,
      [title.slice(0, 200), body.slice(0, 1000)],
    )
    .catch(() => {});
  await notify?.({ title, body, link: "/admin/data/backups" }).catch(() => {});
}

// ---------------------------------------------------------------- counts (backup and test restore)

/** The main fields of a person, hashed: the test restore compares a sample of these. */
const SAMPLE_COLUMNS = ["id", "email", "full_name", "title", "company_name", "company_domain", "phone", "linkedin_url", "city", "state", "country", "dataset_ids"];
const SAMPLE_HASH = `md5(concat_ws('|', ${SAMPLE_COLUMNS.map((c) => `coalesce(cast(${c} as varchar), '')`).join(", ")}))`;

/**
 * People, companies, search rows and each dataset's people of a Directory folder (a backup's frozen files, or a
 * restored copy), and a sample of people (by `sampleIds`, or 20 picked at random).
 */
export async function snapshotCounts(duck: Duck, root: string, liveRoot: string, sampleIds?: number[]): Promise<{ counts: SnapshotCounts; sample: { id: number; h: string }[] }> {
  shareStubs(liveRoot, root);
  const store = new DirectoryStore(root, duck);
  const companies = new CompanyStore(join(root, "companies"));
  const search = new SearchTable(join(root, "search"));
  const c = await duck.connect();
  try {
    const people = store.peopleSql();
    const [t] = await rows<{ n: number }>(c, `select count(*) as n from ${people}`);
    const per = await rows<{ ds: string; n: number }>(c, `select ds, count(*) as n from (select unnest(dataset_ids) as ds from ${people}) group by 1`);
    const [co] = companies.manifest.base ? await rows<{ n: number }>(c, `select count(*) as n from ${companies.sql()}`) : [{ n: 0 }];
    const [se] = search.ready ? await rows<{ n: number }>(c, `select count(*) as n from ${search.sql()}`) : [{ n: 0 }];
    const ids =
      sampleIds ?? (store.manifest.people ? (await rows<{ id: number }>(c, `select id from (select id from ${people}) using sample reservoir(20 rows) repeatable (7)`)).map((r) => Number(r.id)) : []);
    const sample = ids.length
      ? (await rows<{ id: number; h: string }>(c, `select id, ${SAMPLE_HASH} as h from ${people} where id in (${ids.map(Number).join(", ")}) order by id`)).map((r) => ({ id: Number(r.id), h: String(r.h) }))
      : [];
    return {
      counts: { people: Number(t?.n ?? 0), companies: Number(co?.n ?? 0), search_rows: Number(se?.n ?? 0), per_dataset: Object.fromEntries(per.map((r) => [String(r.ds), Number(r.n)])) },
      sample,
    };
  } finally {
    c.closeSync();
  }
}

/**
 * Counts a snapshot again from its files (after an erasure scrubbed some of them, privacy.ts), so the test restore
 * compares with what's there: its people, companies and search files are hard-linked (copied on a disk without hard
 * links) into a scratch folder beside it, counted, and the folder goes.
 */
export async function recountSnapshot(duck: Duck, root: string, id: string, liveRoot: string): Promise<void> {
  const f = join(root, id, "manifest.json");
  const s = readSnapshotFiles(root, id);
  if (!s || !existsSync(f)) return;
  const m = JSON.parse(readFileSync(f, "utf8")) as BackupManifest;
  const view = join(root, `.recount-${id}`);
  rmSync(view, { recursive: true, force: true });
  try {
    await materialize(root, s.files.filter((e) => e.path === "manifest.json" || /^(people|delta|companies|search)\//.test(e.path)), view);
    const { counts, sample } = await snapshotCounts(duck, view, liveRoot, (m.sample ?? []).map((x) => x.id));
    m.counts = counts;
    m.sample = sample;
    m.directory.totals = { ...m.directory.totals, people: counts.people };
    m.datasets = m.datasets.map((d) => ({ ...d, people: counts.per_dataset[d.id] ?? 0 }));
    writeJsonAtomic(f, m);
  } finally {
    rmSync(view, { recursive: true, force: true });
  }
}

// ---------------------------------------------------------------- backing up

type Place = { root: string; kind: "drive" | "mac"; note: string | null };

/**
 * Where this backup goes: the working space drive when it's usable and has room for the new files plus its floor, else
 * the Mac; null (with the reason) when neither has room.
 */
export function chooseBackupPlace(o: { dataDir: string; directoryRoot: string; live: LiveFile[]; free?: (dir: string) => number; floor?: number; extra?: number }): {
  place: Place | null;
  why: string | null;
} {
  const free = o.free ?? freeBytes;
  const floor = o.floor ?? freeFloor();
  const drive = driveBackupRoot(o.directoryRoot);
  const mac = macBackupRoot(o.dataDir);
  const short: string[] = [];
  let note: string | null = drive.root && drive.why ? `${drive.why} This backup went to this Mac instead.` : null;
  const tries: Place[] = [...(drive.root && !drive.why ? [{ root: drive.root, kind: "drive" as const, note: null }] : []), { root: mac, kind: "mac", note: null }];
  for (const t of tries) {
    const need = bytesNeeded(t.root, o.live) + (o.extra ?? 64e6);
    const f = free(t.root);
    if (f - need >= floor) return { place: { ...t, note: t.kind === "mac" ? note : null }, why: null };
    const where = t.kind === "drive" ? `the working space drive (${t.root})` : "this Mac";
    short.push(`${where} has ${size(Math.max(0, f))} free and needs about ${size(need)} for this backup plus its last ${size(floor)}`);
    if (t.kind === "drive") note = `The working space drive didn't have room (${size(Math.max(0, f))} free, about ${size(need)} needed plus its last ${size(floor)}). This backup went to this Mac instead.`;
  }
  return { place: null, why: `Not enough disk space for a backup: ${short.join("; ")}.` };
}

/** data_backup: a snapshot of the whole Directory now, then keep the last N. */
export function makeBackupTask(deps: BackupDeps) {
  return makeDataTask(deps, "data_backup", async (ctx) => {
    const t0 = Date.now();
    const { store, pg, dataDir } = deps;
    const free = deps.freeBytes ?? freeBytes;
    const floor = freeFloor();
    const cp = ctx.checkpoint as { id?: string; created?: string };
    cp.created ??= new Date().toISOString();
    const created = new Date(cp.created);
    cp.id ??= stampOf(created);
    const id = cp.id;
    const tmpRoot = join(store.root, "tmp");
    const frozen = join(tmpRoot, `backup-${ctx.job.id}`);
    // Frozen copies of a backup that stopped (hard links: nothing to lose).
    for (const n of existsSync(tmpRoot) ? readdirSync(tmpRoot) : []) if (n.startsWith("backup-")) rmSync(join(tmpRoot, n), { recursive: true, force: true });
    await ctx.save();

    // ------------------------------------------------------------ where it goes
    ctx.stage("Choosing where the backup goes", "Checking the working space drive and this Mac's free space", 1);
    const { place, why } = chooseBackupPlace({ dataDir, directoryRoot: store.root, live: durableFiles(store.root, store.manifest), free, floor });
    if (!place) {
      ctx.result.skipped = true;
      const msg = `Backup skipped. ${why} Free up space, or choose a working space on a drive with more room in Admin › Directory › Settings.`;
      await alertAdmins(pg, "The Directory backup was skipped: not enough disk space", msg, deps.notify);
      await audit(pg, ctx.job.requested_by, "admin.data_backup_skipped", "data_backup", id, { reason: why });
      return msg;
    }
    const root = place.root;
    const snapDir = join(root, id);
    const incoming = join(root, `.incoming-${id}`);
    mkdirSync(root, { recursive: true });
    collectGarbage(root, `.incoming-${id}`);
    rmSync(snapDir, { recursive: true, force: true });
    mkdirSync(join(snapDir, "db"), { recursive: true });

    // ------------------------------------------------------------ freeze: hard links of the Directory's files, taken with the tables
    let mc: Manifest | null = null;
    let files: LiveFile[] = [];
    const tables: Record<string, number> = {};
    const localTables: Record<string, number> = {};
    let datasetRows: { id: string; name: string; rows_imported: number }[] = [];
    rmSync(frozen, { recursive: true, force: true });
    await store.withLock(async () => {
      ctx.check();
      mc = JSON.parse(JSON.stringify(store.manifest)) as Manifest;
      files = durableFiles(store.root, store.manifest);
      let i = 0;
      for (const f of files) {
        freezeFile(f.abs, join(frozen, f.rel), f.rel);
        if (++i % 500 === 0) ctx.stage("Freezing the Directory's files", `${i.toLocaleString("en-GB")} of ${files.length.toLocaleString("en-GB")} files (hard links: nothing is copied yet)`, 2 + (i / files.length) * 3);
      }
      ctx.stage("Exporting the data tables", BACKUP_TABLES.join(", "), 5);
      for (const t of BACKUP_TABLES) tables[t] = await exportTable(pg.db, `public.${t}`, join(snapDir, "db", `${t}.ndjson`));
      for (const [k, from] of Object.entries(LOCAL_TABLES)) localTables[k] = await exportTable(pg.db, from, join(snapDir, "db", `${k}.ndjson`));
      datasetRows = (await pg.db.query<{ id: string; name: string; rows_imported: number }>("select id::text, name, rows_imported from public.directory_datasets order by name")).rows;
    });
    const m = mc as unknown as Manifest;
    const frozenFiles = files.map((f) => ({ ...f, frozen: join(frozen, f.rel) }));

    try {
      // ------------------------------------------------------------ counts, for the test restore
      ctx.check();
      ctx.stage("Counting what's in it", "People, companies, search rows and each dataset's people", 8);
      const { counts, sample } = await snapshotCounts(store.duck, frozen, store.root);
      const datasets: BackupManifest["datasets"] = datasetRows.map((d) => ({
        id: d.id,
        name: d.name,
        people: counts.per_dataset[d.id] ?? 0,
        rows: Number(d.rows_imported ?? 0),
        source_rows_kept: !files.some((f) => f.rel === `source/ds=${d.id}/${NOT_KEPT_FILE}`),
      }));

      // ------------------------------------------------------------ copy what's new, checksummed
      const index = poolIndex(root);
      // A resumed backup reuses what it already copied (done.ndjson in its incoming folder).
      const doneLog = join(incoming, "done.ndjson");
      if (existsSync(doneLog))
        for (const line of readFileSync(doneLog, "utf8").split("\n").filter(Boolean)) {
          try {
            const e = JSON.parse(line) as FileEntry;
            index.byPath.set(e.path, e);
            index.bySha.set(e.sha256, e);
          } catch {
            // A line cut short by a crash.
          }
        }
      mkdirSync(incoming, { recursive: true });
      const sameDisk = deviceOf(root) !== null && deviceOf(root) === deviceOf(frozen);
      const total = frozenFiles.reduce((s, f) => s + f.size, 0);
      const room = roomChecker(root, free, floor);
      let seen = 0;
      let written = 0;
      let linkedBytes = 0;
      let newFiles = 0;
      let reused = 0;
      const tCopy = Date.now();
      const entries: FileEntry[] = [];
      const where = place.kind === "drive" ? "the working space drive" : "this Mac";
      const show = (n: number) => {
        const elapsed = Date.now() - tCopy;
        const remain = seen > 0 && elapsed > 2000 ? (elapsed / seen) * (total - seen) : NaN;
        ctx.stage(
          "Copying new files",
          [
            `${size(seen || 1)} of ${size(total || 1)} checked`,
            `file ${n.toLocaleString("en-GB")} of ${frozenFiles.length.toLocaleString("en-GB")}`,
            written ? `${size(written)} copied to ${where}` : "unchanged files are reused, not copied",
            left(remain),
          ]
            .filter(Boolean)
            .join(" · "),
          10 + (total ? (seen / total) * 80 : 80),
        );
      };
      let n = 0;
      for (const f of frozenFiles) {
        ctx.check();
        n++;
        const r = await ingest(root, f, { index, incoming, sameDisk, room, onBytes: (b) => (seen += b) });
        entries.push(r.entry);
        written += r.written;
        if (r.linked) linkedBytes += r.entry.size;
        if (r.reused) reused++;
        else newFiles++;
        appendFileSync(doneLog, `${JSON.stringify(r.entry)}\n`);
        show(n);
      }

      // ------------------------------------------------------------ the snapshot's manifest
      ctx.stage("Finishing", "Checksumming the tables and writing the snapshot's manifest", 91);
      const tableFiles: Record<string, TableEntry> = {};
      for (const [t, count] of Object.entries({ ...tables, ...localTables })) tableFiles[t] = await tableEntry(join(snapDir, "db", `${t}.ndjson`), count);
      writeJsonAtomic(join(snapDir, "files.json"), { files: entries, tables: tableFiles });
      const tableBytes = Object.values(tableFiles).reduce((s, t) => s + t.size, 0);
      const manifest: BackupManifest = {
        id,
        created_at: created.toISOString(),
        kind: ctx.job.payload.kind === "nightly" ? "nightly" : "manual",
        by: ctx.job.requested_by,
        format: BACKUP_FORMAT,
        directory: { version: m.version, people: m.people, totals: m.totals, bytes: m.bytes },
        datasets,
        tables,
        bytes: total + tableBytes,
        own_bytes: written + tableBytes,
        r2: await uploadSnapshotToR2(snapDir),
        location: { kind: place.kind, root, label: locationLabel(place), note: place.note },
        counts,
        sample,
        stats: { files: entries.length, new_files: newFiles, reused_files: reused, written_bytes: written, linked_bytes: linkedBytes, ms: Date.now() - t0 },
      };
      writeJsonAtomic(join(snapDir, "manifest.json"), manifest);
      rmSync(incoming, { recursive: true, force: true });

      // ------------------------------------------------------------ keep the last N
      ctx.stage("Finishing", "Removing old snapshots and files no kept snapshot uses", 95);
      const keep = (await backupSetting(pg.db, "data_backups_keep")) as number;
      const all = listBackups(dataDir, store.root);
      for (const old of all.slice(keep)) rmSync(join(old.location!.root, old.id), { recursive: true, force: true });
      let freed = 0;
      for (const l of reachableRoots(dataDir, store.root)) if (existsSync(l.root)) freed += collectGarbage(l.root).bytes;
      Object.assign(ctx.result, { kept: Math.min(all.length, keep), people: m.totals.people, where: place.kind, root, written_bytes: written, reused_files: reused, new_files: newFiles, freed_bytes: freed, ms: Date.now() - t0 });
      if (place.note) ctx.result.note = place.note;
      await audit(pg, ctx.job.requested_by, "admin.data_backup_made", "data_backup", id, { kind: manifest.kind, people: m.totals.people, bytes: manifest.bytes, written, where: place.kind });
      const notKept = datasets.filter((d) => d.source_rows_kept === false).length;
      return [
        `Snapshot of ${short(m.totals.people)} people, ${datasets.length} dataset${datasets.length === 1 ? "" : "s"}${notKept ? ` (${notKept} very large, without source rows)` : ""} and ${Object.keys(tables).length} tables on ${where}:`,
        `${size(written || 1)} copied, ${reused.toLocaleString("en-GB")} of ${entries.length.toLocaleString("en-GB")} files shared with earlier backups.`,
        `Keeping the last ${keep}.`,
        place.note ?? "",
      ]
        .filter(Boolean)
        .join(" ");
    } catch (e) {
      if (e instanceof NotEnoughSpace) {
        rmSync(snapDir, { recursive: true, force: true });
        rmSync(incoming, { recursive: true, force: true });
        collectGarbage(root);
        const msg = `Backup stopped: ${e.message} Free up space, or choose a working space on a drive with more room in Admin › Directory › Settings.`;
        await alertAdmins(pg, "The Directory backup stopped: not enough disk space", msg, deps.notify);
        throw new Permanent(msg);
      }
      if (e instanceof BackupDamaged) {
        await alertAdmins(pg, "The Directory backup failed", e.message, deps.notify);
        throw new Permanent(e.message);
      }
      throw e;
    } finally {
      rmSync(frozen, { recursive: true, force: true });
    }
  });
}

// ---------------------------------------------------------------- restoring

export type RestorePreview = {
  backup: { id: string; created_at: string; people: number; format: number; where: string };
  people_now: number;
  people_then: number;
  datasets_back: string[];
  datasets_removed: string[];
  datasets_changed: string[];
  /** Datasets in the backup without source rows (very large files): they come back with the whole directory only. */
  not_kept: string[];
  dataset?: { id: string; name: string; people_now: number; people_then: number };
};

const notKeptIn = (b: BackupManifest) => b.datasets.filter((d) => d.source_rows_kept === false);

/** What restoring a snapshot (or one dataset from it) will change, for the confirmation. */
export async function restorePreview(deps: { pg: LocalPg; store: DirectoryStore; dataDir: string }, id: string, datasetId: string | null): Promise<RestorePreview> {
  const b = readBackup(deps.dataDir, id, deps.store.root);
  if (!b) throw new Permanent("That snapshot isn't on this Mac or its working space drive any more.");
  const root = b.location!.root;
  const then = backupRows(root, id, "directory_datasets") as { id: string; name: string; rows_read: number }[];
  const now = (await deps.pg.db.query<{ id: string; name: string; rows_read: number }>("select id::text, name, rows_read from public.directory_datasets")).rows;
  const nowIds = new Set(now.map((d) => d.id));
  const thenIds = new Set(then.map((d) => d.id));
  const out: RestorePreview = {
    backup: { id: b.id, created_at: b.created_at, people: b.directory.totals.people, format: b.format ?? 1, where: b.location!.label },
    people_now: deps.store.manifest.totals.people,
    people_then: b.directory.totals.people,
    datasets_back: then.filter((d) => !nowIds.has(d.id)).map((d) => d.name),
    datasets_removed: now.filter((d) => !thenIds.has(d.id)).map((d) => d.name),
    datasets_changed: now.filter((d) => thenIds.has(d.id) && then.find((t) => t.id === d.id)!.rows_read !== d.rows_read).map((d) => d.name),
    not_kept: notKeptIn(b).map((d) => d.name),
  };
  if (datasetId) {
    const t = then.find((d) => d.id === datasetId);
    if (!t) throw new Permanent("That dataset isn't in this snapshot.");
    if (notKeptIn(b).some((d) => d.id === datasetId))
      throw new Permanent(`${t.name} kept no source rows (a very large file), so it can't be restored on its own. Restore the whole directory from this backup to bring it back, or import the file again.`);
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

/** Puts the folder set aside back as the Directory (an interrupted or failed restore). Call inside the lock. */
function putAsideBack(root: string, aside: string): void {
  if (!existsSync(aside)) return;
  for (const name of readdirSync(root)) if (!keptInPlace(name)) rmSync(join(root, name), { recursive: true, force: true });
  for (const name of readdirSync(aside)) renameSync(join(aside, name), join(root, name));
  rmSync(aside, { recursive: true, force: true });
}

/**
 * People erased at any time, or suppressed after the backup was taken, who are in the restored files: they're erased
 * again (store.purgeErased: people files, source rows, indexes, search, companies, change rows). Call inside the lock.
 */
async function keepOut(deps: { pg: LocalPg; store: DirectoryStore; model: DirectoryModel }, since: string): Promise<number> {
  const { pg, store, model } = deps;
  if (!store.manifest.people) return 0;
  const hashes = (await pg.db.query<{ h: string }>("select email_hash as h from public.data_erasure_requests")).rows.map((r) => r.h);
  const supp = (await pg.db.query<{ v: string }>("select value as v from public.outreach_platform_suppressions where created_at > $1::timestamptz", [since])).rows.map((r) => r.v);
  if (!hashes.length && !supp.length) return 0;
  const c = await model.connect();
  try {
    await c.run("create or replace temp table ko_h (h varchar primary key)");
    await c.run("create or replace temp table ko_s (v varchar primary key)");
    for (let i = 0; i < hashes.length; i += 2000) await c.run(`insert or ignore into ko_h values ${hashes.slice(i, i + 2000).map((h) => `(${lit(h)})`).join(",")}`);
    for (let i = 0; i < supp.length; i += 2000) await c.run(`insert or ignore into ko_s values ${supp.slice(i, i + 2000).map((v) => `(${lit(v)})`).join(",")}`);
    const ids = (
      await rows<{ id: number }>(
        c,
        `with e as (select id, unnest(list_concat([email], coalesce(other_emails, []))) as em from ${store.peopleSql()})
         select distinct id from e where em is not null and (('sha256:' || sha256(em)) in (select h from ko_h) or em in (select v from ko_s) or split_part(em, '@', 2) in (select v from ko_s))`,
      )
    ).map((r) => Number(r.id));
    if (!ids.length) return 0;
    store.saveManifest({ pending_erase_ids: [...new Set([...(store.manifest.pending_erase_ids ?? []), ...ids])] });
    await store.purgeErased();
    return ids.length;
  } finally {
    c.closeSync();
  }
}

/** The whole Directory's files back from a format 2 snapshot, checked against their checksums. Call outside the lock. */
async function restoreFiles(ctx: DataJobContext, deps: BackupDeps, b: BackupManifest): Promise<{ held: number }> {
  const { store, model } = deps;
  const root = b.location!.root;
  const s = readSnapshotFiles(root, b.id);
  if (!s) throw new Permanent("This backup's file list is missing, so it can't be restored.");
  const free = deps.freeBytes ?? freeBytes;
  const floor = freeFloor();
  const total = s.files.reduce((n, e) => n + e.size, 0);
  const same = deviceOf(root) !== null && deviceOf(root) === deviceOf(store.root);
  const need = same ? s.files.filter((e) => !linkable(e.path)).reduce((n, e) => n + e.size, 0) : total;
  const f = free(store.root);
  if (f - need < floor) throw new Permanent(`Restoring needs about ${size(need)} on this Mac, which has ${size(Math.max(0, f))} free and keeps its last ${size(floor)} free. Free up space, then restore again.`);
  let held = 0;
  await store.withLock(async () => {
    ctx.check();
    const aside = join(store.root, `restore-aside-${ctx.job.id}`);
    // A restore that stopped half way (climbOS quit): the Directory as it was goes back first.
    putAsideBack(store.root, aside);
    const oldText = model.search.textPath();
    mkdirSync(aside, { recursive: true });
    for (const name of readdirSync(store.root)) if (!keptInPlace(name)) renameSync(join(store.root, name), join(aside, name));
    let seen = 0;
    const t0 = Date.now();
    try {
      await materialize(root, s.files, store.root, {
        check: () => ctx.check(),
        room: roomChecker(store.root, free, floor),
        onBytes: (n) => (seen += n),
        onFile: (done, all) => {
          const el = Date.now() - t0;
          ctx.stage(
            "Putting the Directory's files back",
            [`${size(seen || 1)} of ${size(total || 1)}`, `file ${done.toLocaleString("en-GB")} of ${all.toLocaleString("en-GB")}`, "every file checked against its checksum", left(seen > 0 && el > 2000 ? (el / seen) * (total - seen) : NaN)]
              .filter(Boolean)
              .join(" · "),
            10 + (total ? (seen / total) * 70 : 70),
          );
        },
      });
    } catch (e) {
      putAsideBack(store.root, aside);
      await model.reloadFiles(oldText ? [oldText] : []);
      throw e instanceof BackupDamaged || e instanceof NotEnoughSpace ? new Permanent(`${e.message} The Directory was left as it was.`) : e;
    }
    await model.reloadFiles(oldText ? [oldText] : []);
    ctx.stage("Keeping erased people out", "People erased since, or suppressed after the backup, stay out", 82);
    held = await keepOut(deps, b.created_at);
    // The totals as the files are now (an erasure since may have scrubbed the backup's files too: privacy.ts).
    const c = await model.connect();
    try {
      const { max_id: _max, ...totals } = await store.totalsOf(c, store.peopleSql());
      store.saveManifest({ totals });
    } finally {
      c.closeSync();
    }
    rmSync(aside, { recursive: true, force: true });
  });
  return { held };
}

/** Format 1 snapshots: hard-links (or copies) every file under `from` into `to`. */
function linkTreeV1(from: string, to: string): void {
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
  }
}

/** data_backup_restore: the whole directory, or one dataset, back to a snapshot. */
export function makeBackupRestoreTask(deps: BackupDeps) {
  return makeDataTask(deps, "data_backup_restore", async (ctx) => {
    const { store, model, pg, dataDir } = deps;
    const id = String(ctx.job.payload.backup_id ?? "");
    const datasetId = typeof ctx.job.payload.dataset_id === "string" ? ctx.job.payload.dataset_id : null;
    const b = readBackup(dataDir, id, store.root);
    if (!b) throw new Permanent("That snapshot isn't on this Mac or its working space drive any more (is the drive plugged in?).");
    const root = b.location!.root;
    const bdir = join(root, id);
    const v2 = b.format === 2;
    const then = backupRows(root, id, "directory_datasets");
    const target = datasetId ? then.find((d) => d.id === datasetId) : null;
    if (datasetId && !target) throw new Permanent("That dataset isn't in this snapshot.");
    if (datasetId && notKeptIn(b).some((d) => d.id === datasetId))
      throw new Permanent(`${String(target!.name)} kept no source rows (a very large file), so it can't be restored on its own. Restore the whole directory from this backup to bring it back.`);
    const cp = ctx.checkpoint as { phase?: string };
    cp.phase ??= "rows";
    const label = target ? String(target.name) : "the whole directory";
    const when = whenText(b.created_at);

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
      let saved: string[];
      if (v2) {
        const s = readSnapshotFiles(root, id);
        if (!s) throw new Permanent("This backup's file list is missing, so it can't be restored.");
        const mine = s.files.filter((e) => (e.path.startsWith(`source/ds=${datasetId}/`) || e.path.startsWith("source/ds=legacy/")) && e.path.endsWith(".parquet"));
        for (const e of mine) {
          ctx.check();
          if ((await hashFile(join(root, e.obj))) !== e.sha256) throw new Permanent(`${e.path} in the backup doesn't match its checksum: the backup is damaged.`);
        }
        saved = mine.map((e) => join(root, e.obj));
      } else saved = parquetUnder(join(bdir, "source")).filter((f) => f.includes(`ds=${datasetId}`) || f.includes("ds=legacy"));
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

    // ------------------------------------------------------------ the whole directory (format 2): every file back as it was
    if (cp.phase === "people" && !datasetId && v2) {
      ctx.stage("Putting the Directory's files back", store.locked ? "Waiting for another change to the directory to finish" : `From ${b.location!.label}`, 5);
      const r = await restoreFiles(ctx, deps, b);
      ctx.result.rows_held_back = r.held;
      cp.phase = "changes";
      await ctx.save();
    }
    if (cp.phase === "changes") {
      // The backed-up files hold the change rows applied when it was taken; team changes made since are applied now.
      if (existsSync(join(bdir, "db", "directory_applied.ndjson"))) {
        const applied = backupRows(root, id, "directory_applied");
        await pg.db.transaction(async (tx) => {
          await tx.query("delete from climbos_local.directory_applied");
          for (let i = 0; i < applied.length; i += 1000)
            await tx.query(
              `insert into climbos_local.directory_applied (change_id, record_key, resolved)
               select x.change_id, x.record_key, x.resolved from jsonb_to_recordset($1::jsonb) as x(change_id uuid, record_key text, resolved boolean) on conflict (change_id) do nothing`,
              [JSON.stringify(applied.slice(i, i + 1000))],
            );
        });
      }
      ctx.stage("Applying team changes made since", "Edits, merges and separations made after the backup", 88);
      const r = await model.applyPending({ onProgress: (d) => ctx.stage("Applying team changes made since", d, 90) });
      ctx.result.changes_applied = r.applied;
      cp.phase = "finish";
      await ctx.save();
    }

    // ------------------------------------------------------------ the whole directory (format 1): every source row back, every record rebuilt
    if (cp.phase === "people" && !datasetId && !v2) {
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
          if (existsSync(join(bdir, "source"))) linkTreeV1(join(bdir, "source"), live);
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
    const held = Number(ctx.result.rows_held_back ?? 0);
    await audit(pg, ctx.job.requested_by, "admin.data_backup_restored", "data_backup", id, { dataset_id: datasetId, people: store.manifest.totals.people, rows_held_back: held, format: b.format ?? 1 });
    const big = notKeptIn(b).length;
    const every = v2 && !datasetId ? ` Every dataset came back (${then.length}${big ? `, ${big} of them very large, without source rows` : ""}).` : "";
    const out = v2 && !datasetId && held ? ` ${short(held)} ${held === 1 ? "person" : "people"} erased or suppressed since stay out.` : "";
    return `Restored ${label} to the snapshot of ${when}: ${short(store.manifest.totals.people)} people in the directory now.${every}${out}`;
  });
}

// ---------------------------------------------------------------- the weekly test restore

const testFile = (dataDir: string) => join(macBackupRoot(dataDir), "last-test-restore.json");

export function readTestResult(dataDir: string): TestResult | null {
  try {
    return JSON.parse(readFileSync(testFile(dataDir), "utf8")) as TestResult;
  } catch {
    return null;
  }
}

/** A test restore is due when there's a whole-Directory backup and the last test is a week old (or there's none). */
export function testRestoreDue(dataDir: string, directoryRoot: string, now = new Date()): boolean {
  if (!listBackups(dataDir, directoryRoot).some((b) => b.format === 2)) return false;
  const last = readTestResult(dataDir);
  return !last || now.getTime() - Date.parse(last.at) >= TEST_EVERY_MS - 3600_000;
}

class Yield extends Error {}

/** data_backup_test: restores the newest backup into a scratch folder on its own drive, compares, and deletes it. */
export function makeBackupTestTask(deps: BackupDeps) {
  return makeDataTask(deps, "data_backup_test", async (ctx) => {
    const t0 = Date.now();
    const { store, pg, dataDir } = deps;
    const weekly = ctx.job.payload.kind === "weekly";
    const b = listBackups(dataDir, store.root).find((x) => x.format === 2);
    if (!b) return "There's no backup of the whole Directory to test yet.";
    const root = b.location!.root;
    for (const n of readdirSync(root)) if (n.startsWith("test-restore-")) rmSync(join(root, n), { recursive: true, force: true });
    const scratchTop = join(root, `test-restore-${ctx.job.id}`);
    const scratch = join(scratchTop, "directory");
    const where = b.location!.label;
    const checks = { files: 0, bytes: 0, people: 0, companies: 0, datasets: 0, sample: 0 };
    const record = (ok: boolean, message: string) => {
      const r: TestResult = { at: new Date().toISOString(), backup_id: b.id, backup_created_at: b.created_at, ok, message, where, checks, ms: Date.now() - t0 };
      writeJsonAtomic(testFile(dataDir), r);
      ctx.result.ok = ok;
      ctx.result.checks = checks;
    };
    const fail = async (why: string): Promise<never> => {
      record(false, why);
      await alertAdmins(pg, "The weekly test restore of the Directory backup failed", `The backup of ${whenText(b.created_at)} on ${where} didn't restore as it should: ${why}`, deps.notify);
      await audit(pg, ctx.job.requested_by, "admin.data_backup_test_failed", "data_backup", b.id, { reason: why.slice(0, 500) });
      throw new Permanent(`Test restore failed: ${why}`);
    };
    let lastAsk = 0;
    const yieldCheck = async () => {
      if (!weekly || !deps.mayRunBackground || Date.now() - lastAsk < 5000) return;
      lastAsk = Date.now();
      const why = await deps.mayRunBackground().catch(() => null);
      if (why) throw new Yield(why);
    };
    try {
      const s = readSnapshotFiles(root, b.id);
      if (!s || !b.counts) return await fail("its file list or counts are missing.");
      const total = s.files.reduce((n, e) => n + e.size, 0);
      let seen = 0;
      try {
        await materialize(root, s.files, scratch, {
          check: () => ctx.check(),
          room: roomChecker(root, deps.freeBytes ?? freeBytes),
          onBytes: (n) => (seen += n),
          onFile: (done, all) =>
            ctx.stage("Restoring the newest backup into a scratch folder", `${size(seen || 1)} of ${size(total || 1)} · file ${done.toLocaleString("en-GB")} of ${all.toLocaleString("en-GB")} · checking every checksum`, 5 + (total ? (seen / total) * 70 : 70)),
          between: yieldCheck,
        });
      } catch (e) {
        if (e instanceof BackupDamaged) return await fail(e.message);
        if (e instanceof NotEnoughSpace) {
          ctx.result.skipped = true;
          return `Test restore skipped: ${e.message} It tries again next week.`;
        }
        throw e;
      }
      checks.files = s.files.length;
      checks.bytes = total;
      ctx.stage("Checking the tables", "Each table file against its checksum", 78);
      for (const [t, te] of Object.entries(s.tables)) {
        const p = join(root, b.id, "db", `${t}.ndjson`);
        if (!existsSync(p) || (await hashFile(p)) !== te.sha256) return await fail(`its ${t} table doesn't match its checksum.`);
      }
      ctx.stage("Comparing with the backup", "People, companies, search rows, each dataset's people and a sample of records", 85);
      const got = await snapshotCounts(store.duck, scratch, store.root, (b.sample ?? []).map((x) => x.id));
      const want = b.counts;
      checks.people = got.counts.people;
      checks.companies = got.counts.companies;
      checks.datasets = Object.keys(got.counts.per_dataset).length;
      const nf = (n: number) => n.toLocaleString("en-GB");
      if (got.counts.people !== want.people) return await fail(`it has ${nf(got.counts.people)} people; the backup recorded ${nf(want.people)}.`);
      if (got.counts.companies !== want.companies) return await fail(`it has ${nf(got.counts.companies)} companies; the backup recorded ${nf(want.companies)}.`);
      if (got.counts.search_rows !== want.search_rows) return await fail(`its search table has ${nf(got.counts.search_rows)} rows; the backup recorded ${nf(want.search_rows)}.`);
      for (const d of b.datasets) {
        const n = got.counts.per_dataset[d.id] ?? 0;
        if (n !== (want.per_dataset[d.id] ?? 0)) return await fail(`${d.name} has ${nf(n)} people; the backup recorded ${nf(want.per_dataset[d.id] ?? 0)}.`);
      }
      const wantSample = new Map((b.sample ?? []).map((x) => [x.id, x.h]));
      for (const x of got.sample) if (wantSample.get(x.id) !== x.h) return await fail(`person ${x.id} doesn't match the backup.`);
      if (got.sample.length !== wantSample.size) return await fail(`${wantSample.size - got.sample.length} of the sampled people are missing.`);
      checks.sample = got.sample.length;
      const msg = `Test restore OK: the backup of ${whenText(b.created_at)} on ${where} restored ${short(got.counts.people)} people, ${short(got.counts.companies)} companies and ${b.datasets.length} dataset${b.datasets.length === 1 ? "" : "s"} (${nf(s.files.length)} files, ${size(total || 1)}, every checksum right), matching the backup.`;
      record(true, msg);
      await audit(pg, ctx.job.requested_by, "admin.data_backup_tested", "data_backup", b.id, { people: got.counts.people, files: s.files.length, bytes: total });
      return msg;
    } catch (e) {
      if (e instanceof Yield) {
        ctx.result.paused = true;
        return `Test restore paused: ${e.message} It tries again when the Mac is idle and plugged in.`;
      }
      throw e;
    } finally {
      rmSync(scratchTop, { recursive: true, force: true });
    }
  });
}
