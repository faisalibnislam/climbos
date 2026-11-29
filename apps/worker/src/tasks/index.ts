// The task list Graphile Worker runs. Each task is built from injected
// dependencies; this file only adapts Graphile's helpers to JobContext.

import type { JobHelpers, TaskList } from "graphile-worker";
import type { Database } from "../db";
import type { Log } from "../log";
import type { JobContext } from "./context";
import { makeGoogleSync } from "./google-sync";
import { makeJourneyTick, type JourneyTickDeps } from "./journey-tick";
import { makeLeadSearch, type LeadSearchDeps } from "./lead-search";
import { makeCleanup, makeSweepJobRequests } from "./maintenance";
import { makeSiteAudit, type SiteAuditDeps } from "./site-audit";

export type TaskDeps = {
  db: Database;
  log: Log;
  leads: Omit<LeadSearchDeps, "db">;
  audits: Omit<SiteAuditDeps, "db">;
  journeys?: JourneyTickDeps;
};

type Handler = (payload: unknown, ctx: JobContext) => Promise<void>;

export function buildHandlers(deps: TaskDeps): Record<string, Handler> {
  const { db } = deps;
  return {
    lead_search: makeLeadSearch({ db, ...deps.leads }),
    site_audit: makeSiteAudit({ db, ...deps.audits }),
    google_sync: makeGoogleSync({ db }),
    journey_tick: makeJourneyTick(deps.journeys),
    sweep_job_requests: makeSweepJobRequests({ db }),
    worker_cleanup: makeCleanup({ db }),
  };
}

export function buildTaskList(deps: TaskDeps): TaskList {
  const list: TaskList = {};
  for (const [name, handler] of Object.entries(buildHandlers(deps))) {
    list[name] = (payload: unknown, helpers: JobHelpers) =>
      handler(payload, {
        log: deps.log.child({ task: name, job_id: helpers.job.id }),
        attempts: helpers.job.attempts,
        maxAttempts: helpers.job.max_attempts,
      });
  }
  return list;
}
