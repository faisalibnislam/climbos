import type { Log } from "../../../worker/src/log";
import type { JobContext } from "../../../worker/src/tasks/context";
import type { Task } from "../engine/jobs-core";

// The worker's tasks as the job runner's Tasks, in the background window (tasks.ts, worker-tasks.ts).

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
