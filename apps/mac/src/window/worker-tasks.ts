import { auditSite, pageSpeed } from "@climbos/seo";
import { OSM_ATTRIBUTION } from "@climbos/leads";
import { readConfig } from "../../../worker/src/config";
import type { Database } from "../../../worker/src/db";
import { makeRunDue } from "../../../worker/src/journeys";
import type { Log } from "../../../worker/src/log";
import type { JobContext } from "../../../worker/src/tasks/context";
import { buildCoreHandlers } from "../../../worker/src/tasks/handlers";
import type { Task } from "../engine/jobs-core";
import { WINDOW_TASK_KINDS } from "../engine/task-needs";

// The worker's own tasks (apps/worker/src/tasks) running in the background window
// (docs/mac-architecture-plan.md stage 5, step 3): every kind task-needs.ts places in
// the window, built from the same code the Fly worker and the 1.1 engine run, with the
// @climbos/platform shims for Node's crypto, zlib and DNS and the shell's HTTP plugin
// for outside requests. The other kinds still run in the engine (its `job.run`), with
// the reason next to each in task-needs.ts.

export type WorkerEnv = Record<string, string | undefined>;

type WorkerTask = (payload: unknown, ctx: JobContext) => Promise<unknown>;

/** A Log over the window's console lines (the app's log). */
export function windowLog(write: (line: string) => void, task: string): Log {
  const line = (level: string) => (msg: string, meta?: Record<string, unknown>) => write(`${level} ${task}: ${msg}${meta ? ` ${JSON.stringify(meta)}` : ""}`);
  const log = { debug: () => {}, info: line("info"), warn: line("warn"), error: line("error"), child: () => log };
  return log as unknown as Log;
}

/** A worker task as the job runner's Task: JobContext from the runner's helpers, the cancel signal included. */
export function asTask(name: string, task: WorkerTask, write: (line: string) => void): Task {
  return (payload, helpers) => {
    const h = helpers as { job: { attempts: number; max_attempts: number }; abortSignal?: AbortSignal };
    return task(payload, { log: windowLog(write, name), attempts: h.job.attempts, maxAttempts: h.job.max_attempts, ...(h.abortSignal ? { signal: h.abortSignal } : {}) });
  };
}

/**
 * The window's share of the worker's task list. `env` is what the engine's worker reads
 * (settings, keys, APP_URL); deps that read it are built here, so call again when it changes.
 */
export function windowWorkerTasks(db: Database, env: WorkerEnv, write: (line: string) => void, kinds: readonly string[] = WINDOW_TASK_KINDS): Record<string, Task> {
  const config = readConfig({ DATABASE_URL: "postgres://localhost/climbos-window", ...env } as NodeJS.ProcessEnv);
  const log = windowLog(write, "worker");
  const handlers = buildCoreHandlers({
    db,
    log,
    // Lead search runs in the engine (Overture on the shell's DuckDB); this is never called here.
    leads: { find: async () => Promise.reject(new Error("Lead search runs in the engine.")), attribution: OSM_ATTRIBUTION },
    audits: {
      audit: (url, onPage) => auditSite(url, { maxPages: 30, timeBudgetMs: 40_000, onPage }),
      speed: (url) => pageSpeed(url, { strategy: "mobile", apiKey: config.pagespeedApiKey }),
    },
    journeys: config.journeys ? { runDue: makeRunDue(config.journeys, log) } : {},
    // Social posts and the Directory stay in the engine; their deps aren't built here.
    directory: { files: null },
  });
  const out: Record<string, Task> = {};
  for (const kind of kinds) {
    const h = handlers[kind];
    if (h) out[kind] = asTask(kind, h, write);
  }
  return out;
}
