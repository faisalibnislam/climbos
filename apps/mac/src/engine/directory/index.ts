import { join } from "node:path";
import type { LocalPg } from "../local-supabase/pg";
import type { RpcOverride } from "../local-supabase/rest";
import { DbConnections } from "./databases";
import { makeLocalDirectoryDelete } from "./delete-job";
import { openDuck, type Duck } from "./duck";
import { makeLocalBulkDecide } from "./bulk";
import { makeLocalBulkUnmerge } from "./unmerge";
import { makeLocalCompanyImport } from "./company-import";
import { makeLocalDirectoryImport, type ImportLog, type ImportTask } from "./import";
import { makeLocalDirectoryEnrich, makeLocalDirectoryRebuild, type LocalEnrichDeps } from "./enrich";
import { DirectoryModel } from "./merged";
import { DIRECTORY_JOB_KINDS_SQL } from "./model";
import { LANES_SQL, laneLoggedAll, rerouteLightJobs } from "./lanes";
import { directoryRpc, macFilePicker, macFolderPicker } from "./rpc";
import { WorkingSpace } from "./working-space";
import { platformSecrets, type SecretStore } from "./secrets";
import type { CleanModels } from "@climbos/leads/directory-clean";
import { makeLocalDirectoryAiClean, queueAiClean, type CleanThrottle } from "./ai-clean/job";
import { queueAiCleanMove } from "./ai-clean/move";
import { DirectoryStore } from "./store";
import { makeLocalPromoteExtras, queuePromoteExtras } from "./promote";
import { boostLog, stepTime } from "../compute/boost";

// The climbOS Directory in the Mac app: people in Parquet under
// <data>/directory, searched and imported with DuckDB; PGlite keeps the
// datasets, jobs and reveals (docs/Plan.md 10.7, 10.14, 10.17).

/**
 * Local-only schema changes (the web database keeps its own rules): a file
 * chosen on this computer can be far bigger than the 250 MB a browser upload
 * may be, so the dataset's size check is widened; deleting a dataset is a
 * job (kind directory_delete, one at a time per dataset); a job's
 * payload may hold a custom database query and a JSON file's column paths;
 * and jobs go on two lanes, quick ones beside one long one (lanes.ts).
 */
export const LOCAL_DIRECTORY_SQL = `
  alter table public.directory_datasets drop constraint if exists directory_datasets_file_bytes_check;
  alter table public.directory_datasets add constraint directory_datasets_file_bytes_check check (file_bytes >= 0);
  ${DIRECTORY_JOB_KINDS_SQL}
  alter table public.directory_jobs drop constraint if exists directory_jobs_payload_check;
  alter table public.directory_jobs add constraint directory_jobs_payload_check check (jsonb_typeof(payload) = 'object' and octet_length(payload::text) <= 64000);
  create unique index if not exists directory_jobs_one_delete on public.directory_jobs (dataset_id)
    where kind = 'directory_delete' and status in ('queued', 'running');
  ${LANES_SQL}
`;

export type LocalDirectory = {
  duck: Duck;
  store: DirectoryStore;
  model: DirectoryModel;
  rpc: Map<string, RpcOverride>;
  importTask: ImportTask;
  /** The directory_delete job (deleting a dataset in the background). */
  deleteTask: ImportTask;
  connections: DbConnections;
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
  /** The system's folder chooser, through the app's shell (the working space for big imports). */
  pickFolder?: () => Promise<string | null>;
  secrets?: SecretStore;
  /** Mailbox checks and web search for enrichment (from the worker's settings). */
  enrich?: Omit<LocalEnrichDeps, "db" | "model">;
  /** The AI clean-up's local models and throttle (ai-clean/job.ts); without them it runs the rules only. */
  aiClean?: {
    models?: () => Promise<CleanModels | null>;
    throttle?: CleanThrottle;
    modelsInstalled?: () => Promise<{ embed: boolean; entities: boolean; llm: boolean } | null>;
    /** Smart search's title store takes the title vectors the pass works out (search/values.ts addEmbedded). */
    shareTitleVectors?: (titles: string[], vectors: number[][]) => Promise<unknown>;
  };
}): Promise<LocalDirectory> {
  await opts.pg.db.exec(LOCAL_DIRECTORY_SQL);
  // Deletes and clean-ups queued before the light lane existed stop waiting behind a long job.
  await rerouteLightJobs(opts.pg.db, opts.log).catch((e: unknown) => opts.log.warn("light lane: waiting jobs not moved", { error: String(e) }));
  const root = join(opts.dataDir, "directory");
  // DuckDB runs in Rust (the app's shell, or climbos-dirhost without it), so heavy imports and rebuilds can't grow
  // the engine; the database closes after each heavy job and its memory goes back to the Mac (duck.ts).
  // The watchdog keeps the last 10 GB free on the Directory's own disk too (the final data is written there).
  const duck = await openDuck({ tempDir: join(root, "tmp"), memoryLimit: opts.memoryLimit, threads: opts.threads, watchDirs: [root] });
  // The working space for big imports, per Mac (working-space.ts).
  const workingSpace = new WorkingSpace(root);
  const store = new DirectoryStore(root, duck);
  const model = await DirectoryModel.open(store, opts.pg.db, opts.log);
  // Change rows made here or received from teammates are folded in as they arrive.
  model.startAutoApply();
  // Job start dates and geo locations an earlier import could only keep as extras are promoted once, in the background.
  if (store.manifest.people) void queuePromoteExtras(opts.pg.db, root).catch((e: unknown) => opts.log.warn("promote extras: not queued", { error: String(e) }));
  // AI clean-up values an older climbOS kept in the database move to files, once, in the background (ai-clean/move.ts).
  void queueAiCleanMove(opts.pg.db).catch((e: unknown) => opts.log.warn("ai clean-up move: not queued", { error: String(e) }));
  // Directories built before stage 2 get their keyword index in the background.
  void model.ensureText().catch((e: unknown) => opts.log.warn("search index build failed", { error: String(e) }));
  // Saved database connections: details in a file, passwords in the Keychain.
  const connections = new DbConnections(join(root, "connections.json"), opts.secrets ?? platformSecrets());
  const rpcs = directoryRpc({ pg: opts.pg, store, model, pickFile: opts.pickFile ?? macFilePicker, pickFolder: opts.pickFolder ?? macFolderPicker, workingSpace, connections, enrich: opts.enrich, modelsInstalled: opts.aiClean?.modelsInstalled });
  // Every finished import queues the AI clean-up of its dataset (it runs after, in the background, with its own bar).
  const importTask = makeLocalDirectoryImport({
    db: opts.pg.db,
    store,
    storageRoot: opts.storageRoot,
    log: opts.log,
    connections,
    model,
    workingSpace,
    onDone: (datasetId) => queueAiClean(opts.pg.db, { dataset_id: datasetId, mode: "run" }),
  });
  const deleteTask = makeLocalDirectoryDelete({ pg: opts.pg, store, log: opts.log });
  // Heavy jobs get the larger memory cap (searches keep the everyday one); afterwards DuckDB closes once nothing else
  // is using it, so its memory goes back to the Mac.
  // Each job's time and limits go to climbOS's log (compute/boost.ts: more threads and memory while the Mac is plugged
  // in and idle).
  const thenRecycle =
    (task: ImportTask, kind = "job"): ImportTask =>
    async (payload, helpers) => {
      const clock = stepTime();
      let ok = false;
      try {
        await duck.heavy(() => task(payload, helpers));
        ok = true;
      } finally {
        boostLog(`[directory] ${kind} ${ok ? "finished" : "stopped"}: ${clock.done("ran")}`);
        duck.recycle();
      }
    };
  return {
    duck,
    store,
    model,
    connections,
    rpc: rpcs.rpc,
    importTask,
    deleteTask,
    // Each logs when it runs on the light lane beside a long job (lanes.ts).
    tasks: laneLoggedAll({
      directory_import: thenRecycle(importTask, "directory_import"),
      directory_delete: thenRecycle(deleteTask, "directory_delete"),
      directory_enrich: thenRecycle(makeLocalDirectoryEnrich({ ...opts.enrich, db: opts.pg.db, model }), "directory_enrich"),
      directory_rebuild: thenRecycle(makeLocalDirectoryRebuild({ db: opts.pg.db, model }), "directory_rebuild"),
      // Kept job start and geo columns promoted into their fields, once (promote.ts).
      directory_promote_extras: thenRecycle(makeLocalPromoteExtras({ db: opts.pg.db, model }), "directory_promote_extras"),
      // A company-only dataset (People Data Labs' free company dataset): download, unpack, read, build companies.
      directory_company_import: thenRecycle(makeLocalCompanyImport({ db: opts.pg.db, store, model, log: opts.log }), "directory_company_import"),
      // A bulk "Merge" or "Not the same" too big to decide in the request (bulk.ts).
      directory_bulk_decide: thenRecycle(makeLocalBulkDecide({ pg: opts.pg, model }), "directory_bulk_decide"),
      // Undo for a big bulk merge from the merge log (unmerge.ts).
      directory_unmerge: thenRecycle(makeLocalBulkUnmerge({ pg: opts.pg, model }), "directory_unmerge"),
      directory_add_matching: rpcs.addMatchingTask,
      // The AI clean-up after each import and on demand (ai-clean/job.ts).
      directory_ai_clean: thenRecycle(makeLocalDirectoryAiClean({ db: opts.pg.db, model, models: opts.aiClean?.models, throttle: opts.aiClean?.throttle, shareTitleVectors: opts.aiClean?.shareTitleVectors, log: opts.log }), "directory_ai_clean"),
      // Enrich on Directory people in Find (enrich-now.ts): updates the Directory record, never the leads.
      directory_enrich_now: rpcs.enrichNowTask,
    }, { db: opts.pg.db, log: opts.log }),
    close: async () => {
      await model.stop().catch(() => {});
      await store.settled().catch(() => {});
      duck.close();
    },
  };
}
