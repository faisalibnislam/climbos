// The task list Graphile Worker runs. Each task is built from injected
// dependencies (handlers.ts, plus the outreach engine here); this file only
// adapts Graphile's helpers to JobContext.

import type { JobHelpers, TaskList } from "graphile-worker";
import { buildCoreHandlers, type Handler, type TaskDeps } from "./handlers";
import { makeOutreachTasks, outreachDepsFromEnv } from "./outreach";

export { buildCoreHandlers, type Handler, type TaskDeps } from "./handlers";

export function buildHandlers(deps: TaskDeps): Record<string, Handler> {
  return { ...buildCoreHandlers(deps), ...makeOutreachTasks(deps.db, deps.outreach ?? outreachDepsFromEnv(deps.db)) };
}

export function buildTaskList(deps: TaskDeps): TaskList {
  const list: TaskList = {};
  for (const [name, handler] of Object.entries(buildHandlers(deps))) {
    list[name] = (payload: unknown, helpers: JobHelpers) =>
      handler(payload, {
        log: deps.log.child({ task: name, job_id: helpers.job.id }),
        attempts: helpers.job.attempts,
        maxAttempts: helpers.job.max_attempts,
        signal: helpers.abortSignal,
      });
  }
  return list;
}
