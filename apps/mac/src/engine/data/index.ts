import type { LocalDirectory } from "../directory";
import type { ImportLog, ImportTask } from "../directory/import";
import { laneLoggedAll } from "../directory/lanes";
import type { LocalPg } from "../local-supabase/pg";
import type { RpcOverride } from "../local-supabase/rest";
import { makeBackupRestoreTask, makeBackupTask, makeBackupTestTask, type Notify } from "./backups";
import { makeExportTask } from "./exports";
import { HOUSEKEEPING_CRON, makeHousekeepingTask } from "./housekeeping";
import { makeRecleanTask, makeReimportTask } from "./imports";
import type { DataJobKind } from "./jobs";
import { makeLicenceRemoveTask, makeRetentionTask } from "./privacy";
import { dataRpcOverrides, erasureOverrides, type DataRpcDeps } from "./rpc";
import { syncRuns } from "./runs";
import { makeClearTempTask, makeCompactTask } from "./storage";
import { makeEmptyTrashTask, makeRestoreTask, makeTrashTask } from "./trash";

// Admin › Data in the Mac app (docs/Plan.md 10.20): Overview, Imports,
// Privacy, Backups and Storage over the local Directory. The website has
// none of this; the web UI shows it only with CLIMBOS_LOCAL.
//
//   permissions.ts  who may manage data (the one place roles are mapped)
//   runs.ts         each dataset's import history (data_import_runs), row hashes
//   diff.ts         re-import by row hash, re-clean, on the merged-records
//                   layer (directory/merged.ts): added rows through the
//                   Directory's import, removed rows recomputed
//   trash.ts        30-day trash with restore
//   backups.ts      backups of the whole Directory, restores, the weekly test restore (R2 hook)
//   backup-files.ts their files: shared by checksum, on the working space drive or this Mac
//   exports.ts      filtered exports
//   privacy.ts      erasure across layers, licences, retention
//   storage.ts      disk per layer, compaction, temporary files
//   housekeeping.ts the hourly scheduled work (sending Mac only)
//   rpc.ts          the climbos_data_* calls

export { HOUSEKEEPING_CRON };

export type LocalData = {
  rpc: Map<string, RpcOverride>;
  tasks: Record<DataJobKind | "data_housekeeping", ImportTask | (() => Promise<void>)>;
  crontab: string[];
  close(): void;
};

/**
 * Lets directory_jobs hold Admin › Data's data_* kinds: the Directory's own
 * kind check (directory/index.ts) widened, whatever kinds it lists now.
 */
export async function installDataSql(pg: LocalPg): Promise<void> {
  const def = (
    await pg.db.query<{ d: string }>(
      "select pg_get_constraintdef(oid) as d from pg_constraint where conrelid = 'public.directory_jobs'::regclass and conname = 'directory_jobs_kind_check'",
    )
  ).rows[0]?.d;
  if (!def || def.includes("data_")) return;
  const expr = def.replace(/^CHECK\s*/i, "");
  await pg.db.exec(`
    alter table public.directory_jobs drop constraint directory_jobs_kind_check;
    alter table public.directory_jobs add constraint directory_jobs_kind_check check (${expr} or kind ~ '^data_[a-z_]{1,40}$');
  `);
}

/**
 * Background work's rule for the weekly test restore: the Mac untouched for 3 minutes and on mains power, from the
 * shell's idle monitor (compute/capability.ts). Without the shell it can't tell, and lets the work run.
 */
export function idleAndPluggedIn(live: () => Promise<{ reading: { power: string; hidIdleMs: number | null } } | null | undefined>): () => Promise<string | null> {
  return async () => {
    const s = await live().catch(() => null);
    if (!s) return null;
    if (s.reading.power === "battery") return "The Mac is on battery.";
    if (typeof s.reading.hidIdleMs === "number" && s.reading.hidIdleMs < 180_000) return "Someone is using the Mac.";
    return null;
  };
}

export async function openLocalData(opts: {
  pg: LocalPg;
  directory: LocalDirectory;
  dataDir: string;
  pgDir?: string | null;
  log: ImportLog;
  downloadsDir?: string;
  reveal?: (path: string) => void;
  deviceName?: () => string | Promise<string>;
  progressEveryMs?: number;
  chunkBytes?: number;
  /** How often finished imports are recorded (0: never on a timer, tests). */
  syncEveryMs?: number;
  /** A Mac notification beside the bell (backup alerts); the shell's notify. */
  notify?: Notify;
  /** Why background work should wait now (the Mac in use or on battery), or null; the weekly test restore waits for it. */
  mayRunBackground?: () => Promise<string | null>;
  /** Free space of the disk holding a folder (tests simulate small disks). */
  freeBytes?: (dir: string) => number;
}): Promise<LocalData> {
  const { pg, directory, dataDir } = opts;
  await installDataSql(pg);
  const store = directory.store;
  const model = directory.model;
  const base = { pg, log: opts.log, progressEveryMs: opts.progressEveryMs };
  const rpcDeps: DataRpcDeps = { pg, store, model, dataDir, pgDir: opts.pgDir, connections: directory.connections, downloadsDir: opts.downloadsDir, reveal: opts.reveal, deviceName: opts.deviceName };
  const rpc = dataRpcOverrides(rpcDeps);
  const originalErase = directory.rpc.get("admin_directory_erase");
  if (originalErase) for (const [k, v] of erasureOverrides(rpcDeps, originalErase)) rpc.set(k, v);
  const compactTask = makeCompactTask({ ...base, store, model, dataDir });
  const backupDeps = { ...base, store, model, dataDir, notify: opts.notify, mayRunBackground: opts.mayRunBackground, freeBytes: opts.freeBytes };
  // Restores and test restores read and rewrite the whole Directory: the heavy memory cap, like an import; DuckDB's
  // memory goes back afterwards.
  const heavy =
    (task: ImportTask): ImportTask =>
    async (payload, helpers) => {
      try {
        await directory.duck.heavy(() => task(payload, helpers));
      } finally {
        directory.duck.recycle();
      }
    };
  // Each logs when it runs on the light lane beside a long job (directory/lanes.ts).
  const tasks = laneLoggedAll({
    data_reimport: makeReimportTask({ ...base, store, model, importTask: directory.importTask, connections: directory.connections, chunkBytes: opts.chunkBytes }),
    data_reclean: makeRecleanTask({ ...base, store, model, importTask: directory.importTask, connections: directory.connections, chunkBytes: opts.chunkBytes }),
    data_trash: makeTrashTask({ ...base, store, model }),
    data_restore: makeRestoreTask({ ...base, store, model }),
    data_empty_trash: makeEmptyTrashTask({ ...base, store, model }),
    data_backup: makeBackupTask(backupDeps),
    data_backup_restore: heavy(makeBackupRestoreTask(backupDeps)),
    data_backup_test: heavy(makeBackupTestTask(backupDeps)),
    data_export: makeExportTask({ ...base, store, dataDir }),
    // Compaction rewrites every person: the heavy memory cap, like an import; DuckDB's memory goes back afterwards.
    data_compact: async (payload: unknown, helpers: Parameters<ReturnType<typeof makeCompactTask>>[1]) => {
      try {
        await directory.duck.heavy(() => compactTask(payload, helpers));
      } finally {
        directory.duck.recycle();
      }
    },
    data_clear_temp: makeClearTempTask({ ...base, store, model, dataDir }),
    data_licence_remove: makeLicenceRemoveTask({ ...base, store }),
    data_retention: makeRetentionTask({ ...base, store }),
    data_housekeeping: makeHousekeepingTask({ pg, store, dataDir, mayRunBackground: opts.mayRunBackground }),
  }, { db: pg.db, log: opts.log });
  // Admin › Directory's imports get their history row (with the file's fingerprint) within seconds of finishing.
  const timer = opts.syncEveryMs === 0 ? null : setInterval(() => void syncRuns(pg.db, store).catch(() => {}), opts.syncEveryMs ?? 5000);
  timer?.unref?.();
  return { rpc, tasks, crontab: [HOUSEKEEPING_CRON], close: () => timer && clearInterval(timer) };
}
