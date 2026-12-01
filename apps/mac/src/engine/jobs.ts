import type { PGlite } from "@electric-sql/pglite";
import { reportError } from "./error-tracking";
import { JobRunnerCore, type JobLog, type JobRunnerOptions, type Task } from "./jobs-core";

// Background jobs in the Node engine: jobs-core.ts, with jobs that used up
// their attempts sent to error tracking (Sentry).

export { cronMatches, JOBS_SCHEMA, parseCrontab, type JobLog, type JobRunnerOptions, type Task } from "./jobs-core";

export class JobRunner extends JobRunnerCore {
  constructor(db: PGlite, tasks: Record<string, Task>, log: JobLog, opts: JobRunnerOptions = {}) {
    super(db, tasks, log, { onGaveUp: reportError, ...opts });
  }
}
