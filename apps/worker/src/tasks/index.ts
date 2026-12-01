// The task list Graphile Worker runs. Each task is built from injected
// dependencies; this file only adapts Graphile's helpers to JobContext.

import type { JobHelpers, TaskList } from "graphile-worker";
import type { Database } from "../db";
import type { Log } from "../log";
import { makeAdsGuard, makeAdsLaunch, makeAdsSync, type AdsDeps } from "./ads";
import { makeRefreshPlanCredits } from "./billing";
import type { JobContext } from "./context";
import { makeDeliverWebhooks } from "./deliver-webhooks";
import { makeDeliverNotificationEmails, notificationEmailDepsFromEnv, type NotificationEmailDeps } from "./notification-emails";
import { directoryEnrichDepsFromEnv, makeDirectoryEnrich, makeDirectoryImport, type DirectoryEnrichDeps, type DirectoryFiles } from "./directory";
import { makeBulkEnrich } from "./bulk-enrich";
import { commerceDepsFromEnv, makeCommerceSync, type CommerceSyncDeps } from "./commerce-sync";
import { makeExpireStuckAiRuns, makePruneOldRows } from "./cleanup";
import { enrichDepsFromEnv, makeEnrichCompany, type EnrichDeps } from "./enrich-company";
import { fundingDepsFromEnv, makeFundingSearch, type FundingSearchDeps } from "./funding-search";
import { makeGoogleSync } from "./google-sync";
import { makeJourneyTick, type JourneyTickDeps } from "./journey-tick";
import { makeLeadSearch, type LeadSearchDeps } from "./lead-search";
import { makeLeadsImport } from "./leads-import";
import { livoformDepsFromEnv, makeLivoformImport, type LivoformImportDeps } from "./livoform-import";
import { makeOpenOutreachSync, type OpenOutreachDeps } from "./openoutreach-sync";
import { makeOutreachTasks, outreachDepsFromEnv, type OutreachTaskDeps } from "./outreach";
import { makePlaybookRun, makePlaybookSchedules, type PlaybookRunDeps } from "./playbook-run";
import { makePublishDuePosts, type PublishPostsDeps } from "./publish-posts";
import { makeRescoreCompanies } from "./rescore";
import { makeCleanup, makeSweepJobRequests } from "./maintenance";
import { makeSiteAudit, type SiteAuditDeps } from "./site-audit";
import { makeWatchSignals, type WatchDeps } from "./watch-signals";
import { intentWatchDepsFromEnv, makeIntentWatch, type IntentWatchDeps } from "./intent-watch";
import { makeIntentDaily, makeIntentEngagement, type IntentDailyDeps } from "./intent-daily";
import { makeIntelDailyStep, makeIntelRefresh, type IntelDeps } from "./intel";
import { makeTopicRebuild, makeTopicRefresh, type TopicsDeps } from "./topics";
import { makeInfraCheck } from "./infra-check";
import { makeCompanyProfile } from "./company-profile";
import { makeTenderWatch, type TenderWatchDeps } from "./tender-watch";
import { makeMentionWatch, type MentionWatchDeps } from "./mention-watch";
import { alertDigestDepsFromEnv, makeAlertDigest, makeIntelAlerts, type AlertDigestDeps } from "./alerts";
import { makeDigitalEstimates, type DigitalEstimatesDeps } from "./digital-estimates";
import { trackSourceRun } from "./source-runs";
import { makeNewsWatch } from "./news-watch";
import { makeJobBoardWatch } from "./job-board-watch";
import { makeProfileRerank } from "./business-profile-rerank";
import { makeProfileSuggest, type ProfileSuggestDeps } from "./business-profile-suggest";
import { makeEnrichNow, makeIntentCheckNow, type ManualRunDeps } from "./manual-run";

export type TaskDeps = {
  db: Database;
  log: Log;
  leads: Omit<LeadSearchDeps, "db">;
  /** Recently funded companies (SEC Form D); defaults to SEC_USER_AGENT from the environment. */
  funding?: Omit<FundingSearchDeps, "db">;
  audits: Omit<SiteAuditDeps, "db">;
  journeys?: JourneyTickDeps;
  social?: Omit<PublishPostsDeps, "db">;
  /** Lead enrichment; defaults to REACHER_* and BETTERCONTACT_* from the environment. */
  enrich?: Omit<EnrichDeps, "db">;
  /** OpenOutreach bridge sync; the bridge URL and token come from each workspace's sealed connection. */
  openOutreach?: Omit<OpenOutreachDeps, "db">;
  /** Ads tasks; default to CONNECTIONS_KEY, GOOGLE_ADS_DEVELOPER_TOKEN and GOOGLE_CLIENT_* from the environment (dry run without them). */
  ads?: Omit<AdsDeps, "db">;
  /** Store syncs and segments; default to CONNECTIONS_KEY, SHOPIFY_API_* and STRIPE_* from the environment. */
  commerce?: Omit<CommerceSyncDeps, "db">;
  /** Livoform imports; default to CONNECTIONS_KEY, LIVOFORM_* and APP_URL from the environment. */
  livoform?: Omit<LivoformImportDeps, "db">;
  /** The weekly signal watch; defaults to reading the live sites and job boards. */
  watch?: Omit<WatchDeps, "db">;
  /** The weekly register and news watch for buying intent; defaults to SEC_USER_AGENT and the Companies House key. */
  intentWatch?: Omit<IntentWatchDeps, "db">;
  /** The intelligence engine (topics, the four scores, opportunities): the Mac's local models when on. */
  intel?: Omit<IntelDeps, "db">;
  /** The daily intent pass (decay, learning, AI match, notifications). */
  intentDaily?: Omit<IntentDailyDeps, "db">;
  /** climbOS Directory: the uploads bucket (needs SUPABASE_URL and SUPABASE_SECRET_KEY), and enrichment (REACHER_* by default). */
  directory?: { files?: DirectoryFiles | null; enrich?: Omit<DirectoryEnrichDeps, "db"> };
  /** Make it happen runs; default to the database-backed services, the lead search above and APP_URL. */
  playbooks?: Omit<PlaybookRunDeps, "db">;
  /** The outreach engine (mailboxes, campaigns, Unibox, warm-up, deliverability); defaults to REACHER_*, DNS and the shared AI runner. */
  outreach?: OutreachTaskDeps;
  /** Open tenders (SAM.gov with the admin's key, TED, Find a Tender, Contracts Finder), daily. */
  tenders?: Omit<TenderWatchDeps, "db">;
  /** Reddit and LinkedIn mentions through web search, daily within each workspace's cap. */
  mentions?: Omit<MentionWatchDeps, "db">;
  /** Notification emails; default to RESEND_API_KEY, NOTIFICATIONS_FROM_EMAIL and APP_URL (off without them). */
  notificationEmails?: Omit<NotificationEmailDeps, "db">;
  /** The daily alert digest; the same sender as notification emails by default. */
  alertDigest?: Omit<AlertDigestDeps, "db">;
  /** DataForSEO estimates for the Digital presence tab (off without the admin's key). */
  digitalEstimates?: Omit<DigitalEstimatesDeps, "db">;
  /** Topic groups and look-alikes: the Mac's e5, its neighbour search and Qwen names (nothing elsewhere). */
  topics?: Omit<TopicsDeps, "db">;
  /** Business profile suggestions: this Mac's local models (and feat/ai-profiles' extractor when it lands). */
  businessProfile?: Omit<ProfileSuggestDeps, "db">;
  /** True while this Mac's background work is paused (Admin › Devices); the re-rank waits. */
  computePaused?: () => Promise<boolean>;
  /** Manual Enrich and Check buying intent runs (enrich_now, intent_check_now): overrides for tests; the rest comes from enrich, watch, intentWatch and intel above. */
  manual?: Partial<Omit<ManualRunDeps, "db" | "enrich">>;
};

type Handler = (payload: unknown, ctx: JobContext) => Promise<void>;

export function buildHandlers(deps: TaskDeps): Record<string, Handler> {
  const { db } = deps;
  return {
    lead_search: makeLeadSearch({ db, ...deps.leads }),
    funding_search: makeFundingSearch({ db, ...(deps.funding ?? fundingDepsFromEnv()) }),
    site_audit: makeSiteAudit({ db, ...deps.audits }),
    google_sync: makeGoogleSync({ db }),
    journey_tick: makeJourneyTick(deps.journeys),
    publish_due_posts: makePublishDuePosts({ db, fetch: (url, init) => fetch(url, init) as never, ...deps.social }),
    sweep_job_requests: makeSweepJobRequests({ db }),
    worker_cleanup: makeCleanup({ db }),
    expire_stuck_ai_runs: makeExpireStuckAiRuns({ db }),
    prune_old_rows: makePruneOldRows({ db }),
    deliver_webhooks: makeDeliverWebhooks({ db }),
    deliver_notification_emails: makeDeliverNotificationEmails({ db, ...(deps.notificationEmails ?? notificationEmailDepsFromEnv()) }),
    refresh_plan_credits: makeRefreshPlanCredits({ db }),
    enrich_company: makeEnrichCompany({ db, ...(deps.enrich ?? enrichDepsFromEnv()) }),
    bulk_enrich: makeBulkEnrich({ db, ...(deps.enrich ?? enrichDepsFromEnv()) }),
    leads_import: makeLeadsImport({ db }),
    rescore_companies: makeRescoreCompanies({ db, intel: { db, ...deps.intel } }),
    commerce_sync: makeCommerceSync({ db, ...(deps.commerce ?? commerceDepsFromEnv()) }),
    livoform_import: makeLivoformImport({ db, ...(deps.livoform ?? livoformDepsFromEnv()) }),
    openoutreach_sync: makeOpenOutreachSync({ db, ...deps.openOutreach }),
    ads_launch: makeAdsLaunch({ db, ...deps.ads }),
    ads_sync: makeAdsSync({ db, ...deps.ads }),
    ads_guard: makeAdsGuard({ db, ...deps.ads }),
    watch_signals: makeWatchSignals({ db, ...deps.watch }),
    intent_watch: trackSourceRun(db, "intent_watch", makeIntentWatch({ db, ...(deps.intentWatch ?? intentWatchDepsFromEnv()) })),
    intent_engagement: makeIntentEngagement({ db }),
    intel_refresh: makeIntelRefresh({ db, ...deps.intel }),
    tender_watch: trackSourceRun(db, "tender_watch", makeTenderWatch({ db, ...deps.tenders })),
    mention_watch: trackSourceRun(db, "mention_watch", makeMentionWatch({ db, ...deps.mentions })),
    intel_alerts: makeIntelAlerts({ db }),
    alert_digest: makeAlertDigest({ db, ...(deps.alertDigest ?? deps.notificationEmails ?? alertDigestDepsFromEnv()) }),
    digital_estimates: trackSourceRun(db, "digital_estimates", makeDigitalEstimates({ db, ...deps.digitalEstimates })),
    news_watch: trackSourceRun(db, "news_watch", makeNewsWatch({ db })),
    job_board_watch: trackSourceRun(db, "job_board_watch", makeJobBoardWatch({ db })),
    topic_refresh: makeTopicRefresh({ db, ...deps.topics }),
    topic_rebuild: makeTopicRebuild({ db, ...deps.topics }),
    infra_check: makeInfraCheck({ db }),
    profile_suggest: makeProfileSuggest({ db, ...deps.businessProfile }),
    profile_rerank: makeProfileRerank({ db, intel: { ...deps.intel }, ...(deps.computePaused ? { paused: deps.computePaused } : {}) }),
    company_profile: makeCompanyProfile({ db }),
    intent_daily: makeIntentDaily({
      db,
      ...deps.intentDaily,
      steps: deps.intentDaily?.steps ?? [
        // Opportunities (scores, candidates and the capped AI explanations) supersede intent_match's "Likely need".
        { name: "opportunities", run: async (ws, ctx) => void (await makeIntelDailyStep({ db, ...deps.intel })(ws, ctx)) },
        { name: "digest", run: async (ws) => void (await db.asService((q) => q.query("select public.intent_weekly_digest($1)", [ws]))) },
      ],
    }),
    directory_import: makeDirectoryImport({ db, files: deps.directory?.files ?? null }),
    playbook_run: makePlaybookRun({
      db,
      ...(deps.playbooks ?? {}),
      serviceDeps: deps.playbooks?.serviceDeps ?? {
        leads: deps.leads,
        enrich: deps.enrich ?? enrichDepsFromEnv(),
        appUrl: process.env.APP_URL?.trim() || "https://climbos.app",
        pages: { commerce: deps.commerce ?? commerceDepsFromEnv() },
      },
    }),
    playbook_schedules: makePlaybookSchedules({ db }),
    enrich_now: makeEnrichNow({ db, enrich: deps.enrich ?? enrichDepsFromEnv(), watch: deps.watch, intel: deps.intel, intentWatch: deps.intentWatch ?? intentWatchDepsFromEnv(), ...deps.manual }),
    intent_check_now: makeIntentCheckNow({ db, enrich: deps.enrich ?? enrichDepsFromEnv(), watch: deps.watch, intel: deps.intel, intentWatch: deps.intentWatch ?? intentWatchDepsFromEnv(), ...deps.manual }),
    directory_enrich: makeDirectoryEnrich({ db, ...(deps.directory?.enrich ?? directoryEnrichDepsFromEnv()) }),
    ...makeOutreachTasks(db, deps.outreach ?? outreachDepsFromEnv(db)),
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
        signal: helpers.abortSignal,
      });
  }
  return list;
}
