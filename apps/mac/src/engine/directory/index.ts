import { join } from "node:path";
import type { LocalPg } from "../local-supabase/pg";
import type { RpcOverride } from "../local-supabase/rest";
import { DbConnections } from "./databases";
import { makeLocalDirectoryDelete } from "./delete-job";
import { openDuck, type Duck } from "./duck";
import { makeLocalDirectoryImport, type ImportHooks, type ImportLog, type ImportTask } from "./import";
import { directoryRpcOverrides, macFilePicker } from "./rpc";
import { platformSecrets, type SecretStore } from "./secrets";
import { DirectoryStore } from "./store";

// The climbOS Directory in the Mac app: people in Parquet under
// <data>/directory, searched and imported with DuckDB; PGlite keeps the
// datasets, jobs and reveals (docs/Plan.md 10.7, 10.14, 10.17).

/**
 * Local-only schema changes (the web database keeps its own rules): a file
 * chosen on this computer can be far bigger than the 250 MB a browser upload
 * may be, so the dataset's size check is widened; deleting a dataset is a
 * job (kind directory_delete, one at a time per dataset); Admin › Data's
 * jobs are data_* kinds (data/jobs.ts); and a job's
 * payload may hold a custom database query and a JSON file's column paths.
 */
export const LOCAL_DIRECTORY_SQL = `
  alter table public.directory_datasets drop constraint if exists directory_datasets_file_bytes_check;
  alter table public.directory_datasets add constraint directory_datasets_file_bytes_check check (file_bytes >= 0);
  alter table public.directory_jobs drop constraint if exists directory_jobs_kind_check;
  alter table public.directory_jobs add constraint directory_jobs_kind_check check (kind in ('directory_import', 'directory_enrich', 'directory_delete') or kind ~ '^data_[a-z_]{1,40}$');
  alter table public.directory_jobs drop constraint if exists directory_jobs_payload_check;
  alter table public.directory_jobs add constraint directory_jobs_payload_check check (jsonb_typeof(payload) = 'object' and octet_length(payload::text) <= 64000);
  create unique index if not exists directory_jobs_one_delete on public.directory_jobs (dataset_id)
    where kind = 'directory_delete' and status in ('queued', 'running');
`;

export type LocalDirectory = {
  duck: Duck;
  store: DirectoryStore;
  rpc: Map<string, RpcOverride>;
  importTask: ImportTask;
  /** The directory_delete job (deleting a dataset in the background). */
  deleteTask: ImportTask;
  connections: DbConnections;
  close(): Promise<void>;
};

export async function openLocalDirectory(opts: {
  dataDir: string;
  pg: LocalPg;
  storageRoot: string;
  log: ImportLog;
  memoryLimit?: string;
  threads?: number;
  pickFile?: () => Promise<string | null>;
  secrets?: SecretStore;
  /** Extra import steps (Admin › Data keeps each dataset's source rows). */
  importHooks?: (store: DirectoryStore) => ImportHooks;
}): Promise<LocalDirectory> {
  await opts.pg.db.exec(LOCAL_DIRECTORY_SQL);
  const root = join(opts.dataDir, "directory");
  const duck = await openDuck({ tempDir: join(root, "tmp"), memoryLimit: opts.memoryLimit, threads: opts.threads });
  const store = new DirectoryStore(root, duck);
  // Saved database connections: details in a file, passwords in the Keychain.
  const connections = new DbConnections(join(root, "connections.json"), opts.secrets ?? platformSecrets());
  return {
    duck,
    store,
    connections,
    rpc: directoryRpcOverrides({ pg: opts.pg, store, pickFile: opts.pickFile ?? macFilePicker, connections }),
    importTask: makeLocalDirectoryImport({ db: opts.pg.db, store, storageRoot: opts.storageRoot, log: opts.log, connections, hooks: opts.importHooks?.(store) }),
    deleteTask: makeLocalDirectoryDelete({ pg: opts.pg, store, log: opts.log }),
    close: async () => {
      await store.settled().catch(() => {});
      duck.close();
    },
  };
}
