import type { PGlite } from "@electric-sql/pglite";
import type { Database, Queryable } from "../../../worker/src/db";
import { makeCleanup, makeSweepJobRequests } from "../../../worker/src/tasks/maintenance";
import type { Task } from "../engine/jobs-core";
import { installWorkerGlobals } from "./node-globals";
import { asTask } from "./task-wrap";

export type WorkerEnv = Record<string, string | undefined>;

// Jobs the background window runs itself, from the worker's own task code
// (apps/worker/src/tasks): the two housekeeping tasks since stage 3 and, since
// stage 5, every kind engine/task-needs.ts places in the window
// (worker-tasks.ts). The rest still runs in the Node engine (asked by the
// window, see runtime.ts registerEngineJobs), with the reason in task-needs.ts.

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

export type WindowTaskOptions = {
  /** What the worker reads from its environment (the engine sends it with its tasks; keys from this window otherwise). */
  env?: WorkerEnv;
  /** The worker's tasks here (default); false keeps only the two housekeeping tasks (CLIMBOS_WINDOW_TASKS=engine). */
  worker?: boolean;
  /** The page reader, the local models and DuckDB through the shell (shell-services.ts, built once by runtime.ts). */
  services?: () => Promise<import("./worker-tasks").ShellServices | null>;
  /** The outreach engine's unsubscribe links (the team's relay), from runtime.ts's outreachLinks. */
  unsubscribeLinks?: () => import("../../../worker/src/outreach/deps").PublicLinks | null;
};

/** The window's tasks. The worker's share loads here, on first use, after Node's globals are in (node-globals.ts). */
export async function windowTasks(db: PGlite, write: (line: string) => void, opts: WindowTaskOptions = {}): Promise<Record<string, Task>> {
  const database = windowDatabase(db);
  const base: Record<string, Task> = {
    sweep_job_requests: asTask("sweep_job_requests", makeSweepJobRequests({ db: database }), write),
    worker_cleanup: asTask("worker_cleanup", makeCleanup({ db: database }), write),
  };
  if (opts.worker === false) return base;
  installWorkerGlobals();
  const { windowWorkerTasks } = await import("./worker-tasks");
  const services = (await opts.services?.()) ?? null;
  return { ...windowWorkerTasks(database, opts.env ?? {}, write, undefined, services, opts.unsubscribeLinks ?? null), ...base };
}
