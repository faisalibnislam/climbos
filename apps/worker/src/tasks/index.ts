// The task list Graphile Worker runs. Each task is built from injected
// dependencies; this file only adapts Graphile's helpers to JobContext.

import type { JobHelpers, TaskList } from "graphile-worker";
import type { Database } from "../db";
import type { Log } from "../log";
import { makeAdsGuard, makeAdsLaunch, makeAdsSync, type AdsDeps } from "./ads";
import { makeRefreshPlanCredits } from "./billing";
import type { JobContext } from "./context";
import { makeDeliverWebhooks } from "./deliver-webhooks";
import { makeBulkEnrich } from "./bulk-enrich";
import { enrichDepsFromEnv, makeEnrichCompany, type EnrichDeps } from "./enrich-company";
import { makeGoogleSync } from "./google-sync";
import { makeJourneyTick, type JourneyTickDeps } from "./journey-tick";
import { makeLeadSearch, type LeadSearchDeps } from "./lead-search";
import { makeOpenOutreachSync } from "./openoutreach-sync";
import { makePublishDuePosts, type PublishPostsDeps } from "./publish-posts";
import { makeCleanup, makeSweepJobRequests } from "./maintenance";
import { makeSiteAudit, type SiteAuditDeps } from "./site-audit";

export type TaskDeps = {
  db: Database;
  log: Log;
  leads: Omit<LeadSearchDeps, "db">;
  audits: Omit<SiteAuditDeps, "db">;
  journeys?: JourneyTickDeps;
  social?: Omit<PublishPostsDeps, "db">;
  /** Lead enrichment; defaults to REACHER_* and BETTERCONTACT_* from the environment. */
  enrich?: Omit<EnrichDeps, "db">;
  /** Private URL of OpenOutreach (unset: the sync task explains it isn't set up). */
  openOutreachUrl?: string;
  /** Ads tasks; default to CONNECTIONS_KEY, GOOGLE_ADS_DEVELOPER_TOKEN and GOOGLE_CLIENT_* from the environment (dry run without them). */
  ads?: Omit<AdsDeps, "db">;
};

type Handler = (payload: unknown, ctx: JobContext) => Promise<void>;

export function buildHandlers(deps: TaskDeps): Record<string, Handler> {
  const { db } = deps;
  return {
    lead_search: makeLeadSearch({ db, ...deps.leads }),
    site_audit: makeSiteAudit({ db, ...deps.audits }),
    google_sync: makeGoogleSync({ db }),
    journey_tick: makeJourneyTick(deps.journeys),
    publish_due_posts: makePublishDuePosts({ db, fetch: (url, init) => fetch(url, init) as never, ...deps.social }),
    sweep_job_requests: makeSweepJobRequests({ db }),
    worker_cleanup: makeCleanup({ db }),
    deliver_webhooks: makeDeliverWebhooks({ db }),
    refresh_plan_credits: makeRefreshPlanCredits({ db }),
    enrich_company: makeEnrichCompany({ db, ...(deps.enrich ?? enrichDepsFromEnv()) }),
    bulk_enrich: makeBulkEnrich({ db, ...(deps.enrich ?? enrichDepsFromEnv()) }),
    openoutreach_sync: makeOpenOutreachSync({ db, baseUrl: deps.openOutreachUrl ?? process.env.OPENOUTREACH_URL?.trim() }),
    ads_launch: makeAdsLaunch({ db, ...deps.ads }),
    ads_sync: makeAdsSync({ db, ...deps.ads }),
    ads_guard: makeAdsGuard({ db, ...deps.ads }),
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
