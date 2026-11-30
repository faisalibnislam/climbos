import { join } from "node:path";
import type { LocalPg } from "../local-supabase/pg";
import type { RpcOverride } from "../local-supabase/rest";
import { openDuck, type Duck } from "./duck";
import { makeLocalDirectoryImport, type ImportLog, type ImportTask } from "./import";
import { makeLocalDirectoryEnrich, makeLocalDirectoryRebuild, type LocalEnrichDeps } from "./enrich";
import { directoryRpc, macFilePicker } from "./rpc";
import { DirectoryModel } from "./merged";
import { DirectoryStore } from "./store";

// The climbOS Directory in the Mac app: people in Parquet under
// <data>/directory, searched and imported with DuckDB; PGlite keeps the
// datasets, jobs and reveals (docs/Plan.md 10.7, 10.14, 10.17).

/**
 * Local-only schema changes: a file chosen on this computer can be far bigger
 * than the 250 MB a browser upload may be, so the dataset's size check is
 * widened here (the web database keeps its own limit).
 */
export const LOCAL_DIRECTORY_SQL = `
  alter table public.directory_datasets drop constraint if exists directory_datasets_file_bytes_check;
  alter table public.directory_datasets add constraint directory_datasets_file_bytes_check check (file_bytes >= 0);
`;

export type LocalDirectory = {
  duck: Duck;
  store: DirectoryStore;
  model: DirectoryModel;
  rpc: Map<string, RpcOverride>;
  importTask: ImportTask;
  /** The jobs the engine runs for the Directory instead of the web worker's (by task name). */
  tasks: Record<string, ImportTask>;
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
  /** Mailbox checks and web search for enrichment (from the worker's settings). */
  enrich?: Omit<LocalEnrichDeps, "db" | "model">;
}): Promise<LocalDirectory> {
  await opts.pg.db.exec(LOCAL_DIRECTORY_SQL);
  const root = join(opts.dataDir, "directory");
  const duck = await openDuck({ tempDir: join(root, "tmp"), memoryLimit: opts.memoryLimit, threads: opts.threads });
  const store = new DirectoryStore(root, duck);
  const model = await DirectoryModel.open(store, opts.pg.db, opts.log);
  // Change rows made here or received from teammates are folded in as they arrive.
  model.startAutoApply();
  const rpcs = directoryRpc({ pg: opts.pg, store, model, pickFile: opts.pickFile ?? macFilePicker });
  const importTask = makeLocalDirectoryImport({ db: opts.pg.db, store, storageRoot: opts.storageRoot, log: opts.log, model });
  return {
    duck,
    store,
    model,
    rpc: rpcs.rpc,
    importTask,
    tasks: {
      directory_import: importTask,
      directory_enrich: makeLocalDirectoryEnrich({ ...opts.enrich, db: opts.pg.db, model }),
      directory_rebuild: makeLocalDirectoryRebuild({ db: opts.pg.db, model }),
      directory_add_matching: rpcs.addMatchingTask,
    },
    close: async () => {
      await model.stop().catch(() => {});
      await store.settled().catch(() => {});
      duck.close();
    },
  };
}
