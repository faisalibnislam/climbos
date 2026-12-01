import type { PGlite } from "@electric-sql/pglite";
import type { Database, Queryable } from "../../../worker/src/db";
import type { Log } from "../../../worker/src/log";
import type { JobContext } from "../../../worker/src/tasks/context";
import { makeCleanup, makeSweepJobRequests } from "../../../worker/src/tasks/maintenance";
import type { Task } from "../engine/jobs-core";

// Jobs the background window runs itself, from the worker's own task code
// (apps/worker/src/tasks). These need only the database. The rest of the
// worker's task list still runs in the Node engine (asked by the window, see
// runtime.ts registerEngineJobs) until stage 4 and 5 move it here
// (docs/mac-architecture-plan.md).

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The worker's Database (apps/worker/src/db.ts createDatabase) over the window's PGlite. */
export function windowDatabase(db: PGlite): Database {
  const transact = <T>(fn: (q: Queryable) => Promise<T>) => db.transaction((tx) => fn({ query: (text, params) => tx.query(text, params) } as Queryable));
  return {
    asService: (fn) =>
      transact(async (q) => {
        await q.query("set local role service_role");
        return fn(q);
      }),
    asUser: (userId, fn) => {
      if (!UUID.test(userId)) return Promise.reject(new Error("asUser needs a user id"));
      return transact(async (q) => {
        await q.query("set local role authenticated");
        await q.query(
          "select set_config('request.jwt.claim.sub', $1, true), set_config('request.jwt.claim.role', 'authenticated', true), set_config('request.jwt.claims', $2, true)",
          [userId, JSON.stringify({ sub: userId, role: "authenticated" })],
        );
        return fn(q);
      });
    },
  };
}

type WorkerTask = (payload: unknown, ctx: JobContext) => Promise<unknown>;

export function windowTasks(db: PGlite, write: (line: string) => void): Record<string, Task> {
  const database = windowDatabase(db);
  const logFor = (task: string): Log => {
    const line = (level: string) => (msg: string, meta?: Record<string, unknown>) => write(`${level} ${task}: ${msg}${meta ? ` ${JSON.stringify(meta)}` : ""}`);
    return { debug: () => {}, info: line("info"), warn: line("warn"), error: line("error"), child: () => logFor(task) } as unknown as Log;
  };
  const wrap = (name: string, task: WorkerTask): Task => (payload, helpers) => {
    const h = helpers as { job: { attempts: number; max_attempts: number }; abortSignal?: AbortSignal };
    return task(payload, { log: logFor(name), attempts: h.job.attempts, maxAttempts: h.job.max_attempts, ...(h.abortSignal ? { signal: h.abortSignal } : {}) });
  };
  return {
    sweep_job_requests: wrap("sweep_job_requests", makeSweepJobRequests({ db: database })),
    worker_cleanup: wrap("worker_cleanup", makeCleanup({ db: database })),
  };
}
