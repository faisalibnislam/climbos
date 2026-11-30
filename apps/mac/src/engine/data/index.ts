import type { PGlite } from "@electric-sql/pglite";
import type { LocalDirectory } from "../directory";
import type { ImportHooks, ImportLog, ImportTask } from "../directory/import";
import type { DirectoryStore } from "../directory/store";
import type { LocalPg } from "../local-supabase/pg";
import type { RpcOverride } from "../local-supabase/rest";
import { makeBackupRestoreTask, makeBackupTask } from "./backups";
import { makeExportTask } from "./exports";
import { HOUSEKEEPING_CRON, makeHousekeepingTask } from "./housekeeping";
import { makeRecleanTask, makeReimportTask } from "./imports";
import type { DataJobKind } from "./jobs";
import { makeLicenceRemoveTask, makeRetentionTask } from "./privacy";
import { dataRpcOverrides, erasureOverrides, type DataRpcDeps } from "./rpc";
import { sourceRowHooks } from "./source-rows";
import { makeClearTempTask, makeCompactTask } from "./storage";
import { makeEmptyTrashTask, makeRestoreTask, makeTrashTask } from "./trash";

// Admin › Data in the Mac app (docs/Plan.md 10.20): Overview, Imports,
// Privacy, Backups and Storage over the local Directory. The website has
// none of this; the web UI shows it only with CLIMBOS_LOCAL.
//
//   permissions.ts  who may manage data (the one place roles are mapped)
//   source-rows.ts  each dataset's rows as they arrived (import hooks)
//   diff.ts         re-import by row hash, re-clean
//   trash.ts        30-day trash with restore
//   backups.ts      local snapshots and restores (R2 hook)
//   exports.ts      filtered exports
//   privacy.ts      erasure across layers, licences, retention
//   storage.ts      disk per layer, compaction, temporary files
//   housekeeping.ts the hourly scheduled work (sending Mac only)
//   rpc.ts          the climbos_data_* calls

export { HOUSEKEEPING_CRON };

/** The import hooks to pass to openLocalDirectory (keeps each dataset's source rows). */
export const dataImportHooks = (db: PGlite) => (store: DirectoryStore): ImportHooks => sourceRowHooks(db, store);

export type LocalData = {
  rpc: Map<string, RpcOverride>;
  tasks: Record<DataJobKind | "data_housekeeping", ImportTask | (() => Promise<void>)>;
  crontab: string[];
};

export function openLocalData(opts: {
  pg: LocalPg;
  directory: LocalDirectory;
  dataDir: string;
  pgDir?: string | null;
  log: ImportLog;
  downloadsDir?: string;
  reveal?: (path: string) => void;
  deviceName?: () => string;
  progressEveryMs?: number;
  chunkBytes?: number;
}): LocalData {
  const { pg, directory, dataDir } = opts;
  const store = directory.store;
  const base = { pg, log: opts.log, progressEveryMs: opts.progressEveryMs };
  const rpcDeps: DataRpcDeps = { pg, store, dataDir, pgDir: opts.pgDir, connections: directory.connections, downloadsDir: opts.downloadsDir, reveal: opts.reveal, deviceName: opts.deviceName };
  const rpc = dataRpcOverrides(rpcDeps);
  const originalErase = directory.rpc.get("admin_directory_erase");
  if (originalErase) for (const [k, v] of erasureOverrides(rpcDeps, originalErase)) rpc.set(k, v);
  const tasks = {
    data_reimport: makeReimportTask({ ...base, store, connections: directory.connections, chunkBytes: opts.chunkBytes }),
    data_reclean: makeRecleanTask({ ...base, store, connections: directory.connections }),
    data_trash: makeTrashTask({ ...base, store }),
    data_restore: makeRestoreTask({ ...base, store }),
    data_empty_trash: makeEmptyTrashTask({ ...base, store }),
    data_backup: makeBackupTask({ ...base, store, dataDir }),
    data_backup_restore: makeBackupRestoreTask({ ...base, store, dataDir }),
    data_export: makeExportTask({ ...base, store, dataDir }),
    data_compact: makeCompactTask({ ...base, store, dataDir }),
    data_clear_temp: makeClearTempTask({ ...base, store, dataDir }),
    data_licence_remove: makeLicenceRemoveTask({ ...base, store }),
    data_retention: makeRetentionTask({ ...base, store }),
    data_housekeeping: makeHousekeepingTask({ pg, store, dataDir }),
  };
  return { rpc, tasks, crontab: [HOUSEKEEPING_CRON] };
}
