//! The background window's job kinds, in Rust (docs/native-rust-plan.md section 3, Phase 3b-2).
//!
//! Each kind here is a port of the worker task the background window runs today (apps/worker/src/tasks/*), with the
//! same SQL, the same outside requests, the same logging and the same rules (approvals, rate limits, budgets). The
//! job runner (graphile_worker.local_jobs: claims, queues, retries, the crontab) calls them through [`register_all`].
//!
//! Moving a kind from the window to Rust: its Rust task is written and tested against a temporary native cluster
//! (`db::testing::TempCluster`), with parity fixtures where it ports pure TypeScript logic (`tasks/fixtures/*.json`,
//! checked by both sides), and then listed in [`TASKS`]. [`register`] hands every listed kind and its cron line to the
//! Rust job runner (api/jobs.rs); the runner claims only registered kinds and tells the window's runner to leave them
//! alone (bg_config `rustJobs`), so no kind is run by both.

use std::collections::HashMap;
use std::future::Future;
use std::pin::Pin;
use std::sync::{Arc, OnceLock, RwLock};

use serde_json::Value;

pub mod crypto;
pub mod alert_digest;
pub mod db;
pub mod http;
pub mod pages;

pub mod housekeeping;
pub mod journeys;
pub mod messaging;
pub mod notification_emails;
pub mod outreach_tick;
pub mod outreach_clicks;
pub mod outreach_unsubscribes;
// Demo requests from climbos.app through the team's relay (G38).
pub mod demo_requests;
// Landing pages on the web and partner links through the relay (G34, G35).
pub mod pages_live;
// The outreach engine's sending side (native-outreach).
pub mod outreach;
pub mod webhooks;

// --- native-jobs2: the remaining window kinds (not outreach).
#[cfg(feature = "app")]
pub mod intel_alerts;
pub mod js;
pub mod request;
#[cfg(feature = "app")]
pub mod requested;
// Search Console and GA4 (docs/gaps-2026-12.md G33).
#[cfg(feature = "app")]
pub mod google_sync;
#[cfg(feature = "app")]
pub mod site_events;
#[cfg(feature = "app")]
pub mod site_rules;
// --- native-intel
#[cfg(feature = "app")]
pub mod intel;
// --- end native-intel
// --- end native-jobs2

// --- native-misc: ads, topics and profiles, the rest of the window's kinds.
pub mod ads;
#[cfg(feature = "app")]
pub mod openoutreach;
pub mod commerce;
// --- end native-misc

// --- native-misc2: Livoform, the site audit, social posts and playbooks.
#[cfg(feature = "app")]
pub mod livoform;
// --- native-misc2 site_audit
#[cfg(feature = "app")]
pub mod site_audit;
// --- end native-misc2 site_audit
// --- end native-misc2
// --- native-misc2 social
pub mod social;
// --- end native-misc2 social
// --- native-runs: "Make it happen" runs (@climbos/runs, apps/worker/src/tasks/playbook-run.ts).
#[cfg(feature = "app")]
pub mod runs;
// --- end native-runs
// --- native-enrich: enrichment, contact finding, email checks and company profiles.
#[cfg(feature = "app")]
pub mod leads;
#[cfg(feature = "app")]
pub mod enrich_sources;
#[cfg(feature = "app")]
pub mod profiles;
// --- native-enrich-core
pub mod enrich;
// --- end native-enrich-core
// --- native-enrich-manual
#[cfg(feature = "app")]
pub mod manual;
// --- end native-enrich-manual
// --- end native-enrich

#[cfg(test)]
pub(crate) mod testkit;

use db::Db;
use http::Http;

// ---------------------------------------------------------------- errors

/// Why a run failed. The runner stores the message as the job's `last_error` and retries with its back-off.
#[derive(Debug, Clone, PartialEq)]
pub struct TaskError(pub String);

impl std::fmt::Display for TaskError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.0)
    }
}

impl std::error::Error for TaskError {}

impl From<crate::db::DbError> for TaskError {
    fn from(e: crate::db::DbError) -> Self {
        TaskError(e.message.clone())
    }
}

impl From<String> for TaskError {
    fn from(s: String) -> Self {
        TaskError(s)
    }
}

impl From<&str> for TaskError {
    fn from(s: &str) -> Self {
        TaskError(s.to_string())
    }
}

pub type TaskResult = Result<(), TaskError>;

// ---------------------------------------------------------------- what a run sees

/// The job being run (graphile_worker.local_jobs' row), as the TypeScript runner gives it to a task.
#[derive(Debug, Clone, Default)]
pub struct JobInfo {
    pub id: String,
    pub kind: String,
    pub queue: Option<String>,
    pub key: Option<String>,
    /// 1 on the first run.
    pub attempts: i32,
    pub max_attempts: i32,
}

/// Set when the run should stop (climbOS closing, or its Mac needed back): the runner's [`Abort`]. Tasks check it
/// between side-effecting steps, never in the middle of one, exactly where the TypeScript tasks check
/// `ctx.signal.aborted`.
///
/// [`Abort`]: crate::api::jobs::Abort
#[derive(Clone, Default)]
pub struct Cancel(pub crate::api::jobs::Abort);

impl Cancel {
    pub fn cancel(&self) {
        self.0.abort()
    }
    pub fn is_cancelled(&self) -> bool {
        self.0.is_aborted()
    }
}

/// Where a run's log lines go. The window writes `[jobs] info <kind>: <message> <meta JSON>` (window/task-wrap.ts
/// windowLog); the Rust tasks write the same lines.
pub type LogSink = Arc<dyn Fn(&str) + Send + Sync>;

#[derive(Clone)]
pub struct TaskLog {
    kind: String,
    sink: LogSink,
}

impl TaskLog {
    pub fn new(kind: &str, sink: LogSink) -> Self {
        TaskLog { kind: kind.to_string(), sink }
    }
    /// Lines to stderr, which the app's log file takes (logfile.rs).
    pub fn stderr(kind: &str) -> Self {
        Self::new(kind, Arc::new(|line: &str| eprintln!("[jobs] {line}")))
    }
    fn line(&self, level: &str, msg: &str, meta: Option<Value>) {
        let meta = meta.map(|m| format!(" {m}")).unwrap_or_default();
        (self.sink)(&format!("{level} {}: {msg}{meta}", self.kind));
    }
    pub fn info(&self, msg: &str, meta: Option<Value>) {
        self.line("info", msg, meta)
    }
    pub fn warn(&self, msg: &str, meta: Option<Value>) {
        self.line("warn", msg, meta)
    }
    pub fn error(&self, msg: &str, meta: Option<Value>) {
        self.line("error", msg, meta)
    }
}

/// The settings and keys the worker reads from its environment (`process.env` in the window: CONNECTIONS_KEY,
/// UNSUBSCRIBE_SECRET, APP_URL, RESEND_API_KEY…). The window hands its copy over with `tasks_set_env`.
#[derive(Debug, Clone, Default)]
pub struct Env(pub HashMap<String, String>);

impl Env {
    /// The value, trimmed, or None when unset or blank (the worker's `env.X?.trim() || undefined`).
    pub fn get(&self, key: &str) -> Option<String> {
        self.0.get(key).map(|v| v.trim().to_string()).filter(|v| !v.is_empty())
    }
}

/// Everything a run gets.
#[derive(Clone)]
pub struct TaskCtx {
    pub db: Db,
    pub log: TaskLog,
    pub cancel: Cancel,
    pub job: JobInfo,
    pub env: Arc<Env>,
    pub http: Arc<dyn Http>,
    /// The app's page reader for pages scripts build (pages.rs); None reads plain pages only.
    pub pages: Option<Arc<dyn pages::PageReader>>,
}

impl TaskCtx {
    /// True when the run should stop before its next side effect (the worker's `stopping(ctx)`).
    pub fn stopping(&self) -> bool {
        self.cancel.is_cancelled()
    }
}

pub type TaskFuture = Pin<Box<dyn Future<Output = TaskResult> + Send>>;
pub type TaskFn = fn(TaskCtx, Value) -> TaskFuture;

// ---------------------------------------------------------------- the kinds

/// The kinds Rust runs, with their tasks. A kind is listed only once its task is tested.
pub const TASKS: &[(&str, TaskFn)] = &[
    // Housekeeping (database only): apps/worker/src/tasks/{maintenance,cleanup,billing}.ts.
    ("sweep_job_requests", housekeeping::sweep_job_requests),
    ("worker_cleanup", housekeeping::worker_cleanup),
    ("expire_stuck_ai_runs", housekeeping::expire_stuck_ai_runs),
    ("prune_old_rows", housekeeping::prune_old_rows),
    ("refresh_plan_credits", housekeeping::refresh_plan_credits),
    ("playbook_schedules", housekeeping::playbook_schedules),
    ("intent_engagement", housekeeping::intent_engagement),
    // Website events past their retention (apps/mac/src/engine/site/index.ts).
    ("site_prune", housekeeping::site_prune),
    // Task reminders (supabase/migrations/20261226500300_tasks_and_logged_calls.sql): due tasks to the bell.
    ("task_reminders", housekeeping::task_reminders),
    // Sends: journeys (@climbos/journeys with @climbos/messaging), webhooks (@climbos/webhooks), notification emails.
    ("journey_tick", journeys::journey_tick),
    // --- native-intel-B
    // "Check now" on a company's Infrastructure tab (apps/worker/src/tasks/infra-check.ts): robots.txt, the home page,
    // the TLS certificate and the http:// redirect, then the signals.
    #[cfg(feature = "app")]
    ("infra_check", intel::infra::infra_check),
    // Recently funded US companies from SEC EDGAR Form D filings (apps/worker/src/tasks/funding-search.ts), cached 12 hours.
    #[cfg(feature = "app")]
    ("funding_search", intel::form_d::funding_search),
    // DataForSEO's traffic, keyword and backlink estimates, weekly, paid from the team's budget
    // (apps/worker/src/tasks/digital-estimates.ts inside trackSourceRun).
    #[cfg(feature = "app")]
    ("digital_estimates", intel::digital::digital_estimates),
    // --- end native-intel-B
    ("deliver_webhooks", webhooks::deliver_webhooks),
    // --- native-intel-A
    // The watches (apps/worker/src/tasks/*-watch.ts, each inside its source run record): free news (GDELT for
    // watched companies and monitored topics, the team's Google Alerts feeds).
    #[cfg(feature = "app")]
    ("news_watch", intel::news::news_watch),
    // Public job boards (Remote OK, USAJOBS) as hiring signals, with the postings' needs.
    #[cfg(feature = "app")]
    ("job_board_watch", intel::boards::job_board_watch),
    // Open tenders from SAM.gov (the admin's key), TED, Find a Tender and Contracts Finder, matched to every workspace.
    #[cfg(feature = "app")]
    ("tender_watch", intel::tenders::tender_watch),
    // Reddit and LinkedIn mentions through web search, within each workspace's daily and monthly search caps.
    #[cfg(feature = "app")]
    ("mention_watch", intel::mentions::mention_watch),
    // --- end native-intel-A
    ("deliver_notification_emails", notification_emails::deliver_notification_emails),
    ("alert_digest", alert_digest::alert_digest),
    // The outreach engine's scheduler (apps/worker/src/outreach/engine.ts runOutreachTick): queues, never sends.
    ("outreach_tick", outreach_tick::outreach_tick),
    // Unsubscribes from the team's relay (apps/mac/src/engine/outreach-links.ts), with native-sync's team.
    ("outreach_unsubscribes_pull", outreach_unsubscribes::outreach_unsubscribes_pull),
    // Demo requests from climbos.app's landing page through the team's relay (G38): into Admin › Demo requests.
    ("demo_requests_pull", demo_requests::demo_requests_pull),
    // Clicks on tracked outreach links from the team's relay (gap G10), pulled the same way.
    ("outreach_clicks_pull", outreach_clicks::outreach_clicks_pull),
    // Published landing pages' form responses and views, and partner-link clicks, from the team's relay (G34, G35).
    ("pages_forms_pull", pages_live::pages_forms_pull),
    // --- native-jobs2
    // First-party website intent from the team's relay (apps/worker/src/tasks/site-intent.ts), with native-sync's team.
    #[cfg(feature = "app")]
    ("site_events_pull", site_events::site_events_pull),
    // Job requests (apps/worker/src/tasks/context.ts runRequest): CSV imports.
    #[cfg(feature = "app")]
    ("leads_import", requested::leads_import),
    // Google's Search Console and GA4: "Sync now" on Measure, and the daily pass (G33).
    #[cfg(feature = "app")]
    ("google_sync", google_sync::google_sync),
    #[cfg(feature = "app")]
    ("google_sync_daily", google_sync::google_sync_daily),
    // Alerts from new evidence, scores and tender matches (apps/worker/src/tasks/alerts.ts, @climbos/leads intel alerts).
    #[cfg(feature = "app")]
    ("intel_alerts", intel_alerts::intel_alerts),
    // --- end native-jobs2
    // --- native-intel
    // The intelligence engine (apps/worker/src/tasks/intel.ts with @climbos/leads intel and the fit score): topics,
    // the four scores and opportunities, hourly; the daily intent pass with decay, learned weights and the capped AI
    // explanations; a person's re-score.
    #[cfg(feature = "app")]
    ("intel_refresh", intel::engine::intel_refresh),
    #[cfg(feature = "app")]
    ("intent_daily", intel::engine::intent_daily),
    #[cfg(feature = "app")]
    ("rescore_companies", intel::engine::rescore_companies),
    // --- end native-intel
    // --- native-topics
    // Companies grouped by topic and look-alikes (apps/worker/src/tasks/topics.ts): hourly for new and changed
    // companies, and Regroup now.
    #[cfg(feature = "app")]
    ("topic_refresh", intel::topic_task::topic_refresh),
    #[cfg(feature = "app")]
    ("topic_rebuild", intel::topic_task::topic_rebuild),
    // The re-rank after a business profile change (apps/worker/src/tasks/business-profile-rerank.ts): fit, signal
    // relevance, scores and opportunities, only the stages the change affects.
    #[cfg(feature = "app")]
    ("profile_rerank", intel::rerank::profile_rerank),
    // --- end native-topics
    // --- native-intel2
    // The daily site and job-board watch (apps/worker/src/tasks/watch-signals.ts): page changes, hiring, tools,
    // infrastructure and job posts' needs for the companies people work on.
    #[cfg(feature = "app")]
    ("watch_signals", intel::snapshot::watch_signals),
    // Buying signals from public registers, the news and the free public sources (apps/worker/src/tasks/intent-watch.ts).
    #[cfg(feature = "app")]
    ("intent_watch", intel::intent_watch::intent_watch),
    // --- end native-intel2
    // The outreach engine's sends (apps/worker/src/outreach/engine.ts sendNext; native-outreach): one email at most per
    // run, only for campaigns whose approval still matches.
    ("outreach_send", outreach::send::outreach_send),
    // Sending-domain DNS and blocklists, and climbOS's pool mailboxes' sign-ins (deliverability.ts, managed.ts).
    ("outreach_domains_daily", outreach::check::outreach_domains_daily),
    // "Meeting booked" from the team's calendars (gap G11): mailboxes signed in with read-only calendar access.
    ("outreach_calendar", outreach::calendar::outreach_calendar),
    ("outreach_managed_check", outreach::check::outreach_managed_check),
    ("outreach_domain_check", outreach::check::outreach_domain_check),
    // --- native-misc
    // Ads (apps/worker/src/tasks/ads.ts with @climbos/ads): launches only what an owner approved, the guard pauses.
    ("ads_launch", ads::ads_launch),
    ("ads_guard", ads::ads_guard),
    ("ads_sync", ads::ads_sync),
    // The old outreach batches: the OpenOutreach bridge and own Gmail/Outlook (apps/worker/src/tasks/openoutreach-sync.ts).
    #[cfg(feature = "app")]
    ("openoutreach_sync", openoutreach::openoutreach_sync),
    // Store syncs and "Build segments" (apps/worker/src/tasks/commerce-sync.ts with @climbos/commerce, @climbos/insights).
    #[cfg(feature = "app")]
    ("commerce_sync", commerce::commerce_sync),
    // --- end native-misc
    // --- native-outreach2: reading mail and warm-up (inbound.ts, warmup.ts).
    ("outreach_sync", outreach::inbound::outreach_sync),
    ("outreach_warmup_tick", outreach::warmup::outreach_warmup_tick),
    ("outreach_warmup_send", outreach::warmup::outreach_warmup_send),
    // Seeds, placement tests, DMARC reports and AI first lines (deliverability.ts, tasks/outreach.ts personalise).
    ("outreach_seeds", outreach::deliver::outreach_seeds),
    ("outreach_dmarc", outreach::deliver::outreach_dmarc),
    ("outreach_placement_test", outreach::deliver::outreach_placement_test),
    // A campaign's test send to yourself (competitor idea 6).
    ("outreach_test_send", outreach::send::outreach_test_send),
    ("outreach_personalise", outreach::deliver::outreach_personalise),
    // Mailbox health, automatic pauses, A/B winners and the pool's warm-up stages (engine.ts, managed.ts).
    ("outreach_health", outreach::health::outreach_health),
    // --- end native-outreach2
    // --- native-misc2
    // "Import new responses" (apps/worker/src/tasks/livoform-import.ts with @climbos/insights/livoform and its scoring).
    #[cfg(feature = "app")]
    ("livoform_import", livoform::livoform_import),
    // --- native-misc2 site_audit
    // "Check my site" (apps/worker/src/tasks/site-audit.ts with @climbos/seo auditSite, pageSpeed and @climbos/plan).
    #[cfg(feature = "app")]
    ("site_audit", site_audit::site_audit),
    // --- end native-misc2 site_audit
    // --- end native-misc2
    // --- native-misc2 social
    // Scheduled social posts (apps/worker/src/tasks/publish-posts.ts with @climbos/social; Bluesky's OAuth session in Rust).
    ("publish_due_posts", social::publish_due_posts),
    // --- native-enrich-profiles
    #[cfg(feature = "app")]
    ("company_profile", profiles::company_profile),
    #[cfg(feature = "app")]
    ("profile_suggest", profiles::profile_suggest),
    // --- end native-enrich-profiles
    // --- native-enrich-core
    #[cfg(feature = "app")]
    ("enrich_company", enrich::enrich_company),
    #[cfg(feature = "app")]
    ("bulk_enrich", enrich::bulk_enrich),
    // --- end native-enrich-core
    // --- native-enrich-leadsearch
    #[cfg(feature = "app")]
    ("lead_search", enrich_sources::lead_search::lead_search),
    // --- end native-enrich-leadsearch
    // --- native-enrich-manual
    #[cfg(feature = "app")]
    ("enrich_now", manual::enrich_now),
    #[cfg(feature = "app")]
    ("intent_check_now", manual::intent_check_now),
    // --- end native-enrich-manual
    // --- end native-misc2 social
    // --- native-runs
    // "Make it happen" runs (apps/worker/src/tasks/playbook-run.ts with @climbos/runs): every recipe and action, lead
    // search and enrichment through the Directory, AI from the run's reserved credits; sends only through Approvals.
    #[cfg(feature = "app")]
    ("playbook_run", runs::playbook_run),
    // --- end native-runs
];

/// The kinds in [`TASKS`].
pub fn kinds() -> Vec<&'static str> {
    TASKS.iter().map(|(k, _)| *k).collect()
}

/// The task for a kind.
pub fn task(kind: &str) -> Option<TaskFn> {
    TASKS.iter().find(|(k, _)| *k == kind).map(|(_, f)| *f)
}

/// Adds every kind in [`TASKS`] and its cron line to the Rust job runner (api/mod.rs `register_all`).
pub fn register(_r: &mut crate::api::Router) {
    for (kind, f) in TASKS {
        let f = *f;
        crate::api::jobs::register_task(kind, move |job: crate::api::jobs::Job| async move {
            let payload = job.payload.clone();
            f(ctx_for(job), payload).await.map_err(|e| e.0)
        });
    }
    for line in CRONTAB {
        crate::api::jobs::register_cron(line);
    }
}

/// A run's context from the runner's job: its database, stop signal and row, the window's environment and the app's
/// HTTP client.
pub fn ctx_for(job: crate::api::jobs::Job) -> TaskCtx {
    let info = JobInfo { id: job.id.to_string(), kind: job.kind.clone(), queue: job.queue.clone(), key: job.key.clone(), attempts: job.attempts, max_attempts: job.max_attempts };
    TaskCtx { db: Db::new(job.db.clone()), log: TaskLog::stderr(&job.kind), cancel: Cancel(job.abort.clone()), job: info, env: env(), http: http::app_client(), pages: pages::page_reader() }
}

/// The crontab lines of the kinds in [`TASKS`], exactly as apps/worker/src/crontab.ts writes them. Both runners queue
/// them only on the Mac holding the sending lease, with the same job keys, so a tick queued by both is one job
/// (add_job's `preserve_run_at`).
pub const CRONTAB: &[&str] = &[
    "* * * * * journey_tick ?max=1&queue=journeys&jobKey=cron_journey_tick&jobKeyMode=preserve_run_at",
    // --- native-intel-A
    "13 9 * * * news_watch ?max=1&queue=news&jobKey=cron_news_watch&jobKeyMode=preserve_run_at",
    "31 9 * * * job_board_watch ?max=1&queue=jobs&jobKey=cron_job_board_watch&jobKeyMode=preserve_run_at",
    "7 7 * * * tender_watch ?max=1&queue=tenders&jobKey=cron_tender_watch&jobKeyMode=preserve_run_at",
    "43 7 * * * mention_watch ?max=1&queue=mentions&jobKey=cron_mention_watch&jobKeyMode=preserve_run_at",
    // --- end native-intel-A
    "*/5 * * * * sweep_job_requests ?max=1&queue=maintenance&jobKey=cron_sweep_job_requests&jobKeyMode=preserve_run_at",
    // --- native-intel-B
    "19 8 * * 2 digital_estimates ?max=1&queue=signals&jobKey=cron_digital_estimates&jobKeyMode=preserve_run_at",
    // --- end native-intel-B
    "* * * * * deliver_webhooks ?max=1&queue=webhooks&jobKey=cron_deliver_webhooks&jobKeyMode=preserve_run_at",
    "* * * * * deliver_notification_emails ?max=1&queue=notifications&jobKey=cron_deliver_notification_emails&jobKeyMode=preserve_run_at",
    "* * * * * task_reminders ?max=1&queue=notifications&jobKey=cron_task_reminders&jobKeyMode=preserve_run_at",
    "5 * * * * alert_digest ?max=1&queue=notifications&jobKey=cron_alert_digest&jobKeyMode=preserve_run_at",
    "17 3 * * * worker_cleanup ?max=1&queue=maintenance&jobKey=cron_worker_cleanup&jobKeyMode=preserve_run_at",
    "*/5 * * * * expire_stuck_ai_runs ?max=1&queue=maintenance&jobKey=cron_expire_stuck_ai_runs&jobKeyMode=preserve_run_at",
    "47 3 * * * prune_old_rows ?max=1&queue=maintenance&jobKey=cron_prune_old_rows&jobKeyMode=preserve_run_at",
    "41 2 * * * refresh_plan_credits ?max=1&queue=maintenance&jobKey=cron_refresh_plan_credits&jobKeyMode=preserve_run_at",
    "11 * * * * intent_engagement ?max=1&queue=intent&jobKey=cron_intent_engagement&jobKeyMode=preserve_run_at",
    "51 * * * * intel_alerts ?max=1&queue=intent&jobKey=cron_intel_alerts&jobKeyMode=preserve_run_at",
    // --- native-intel
    "37 6 * * * intent_daily ?max=1&queue=intent&jobKey=cron_intent_daily&jobKeyMode=preserve_run_at",
    "41 * * * * intel_refresh ?max=1&queue=intent&jobKey=cron_intel_refresh&jobKeyMode=preserve_run_at",
    // --- end native-intel
    // --- native-topics
    "47 * * * * topic_refresh ?max=1&queue=topics&jobKey=cron_topic_refresh&jobKeyMode=preserve_run_at",
    // --- end native-topics
    // --- native-intel2
    "29 4 * * * watch_signals ?max=1&queue=signals&jobKey=cron_watch_signals&jobKeyMode=preserve_run_at",
    "29 5 * * * intent_watch ?max=1&queue=signals&jobKey=cron_intent_watch&jobKeyMode=preserve_run_at",
    // --- end native-intel2
    "* * * * * outreach_tick ?max=1&queue=outreach_tick&jobKey=cron_outreach_tick&jobKeyMode=preserve_run_at",
    "37 5 * * * outreach_domains_daily ?max=1&queue=outreach_checks&jobKey=cron_outreach_domains_daily&jobKeyMode=preserve_run_at",
    "*/15 * * * * outreach_calendar ?max=1&queue=outreach_checks&jobKey=cron_outreach_calendar&jobKeyMode=preserve_run_at",
    // --- native-outreach2
    "*/5 * * * * outreach_warmup_tick ?max=1&queue=outreach_tick&jobKey=cron_outreach_warmup_tick&jobKeyMode=preserve_run_at",
    "*/2 * * * * outreach_seeds ?max=1&queue=outreach_checks&jobKey=cron_outreach_seeds&jobKeyMode=preserve_run_at",
    "13 * * * * outreach_dmarc ?max=1&queue=outreach_checks&jobKey=cron_outreach_dmarc&jobKeyMode=preserve_run_at",
    "*/30 * * * * outreach_health ?max=1&queue=outreach_checks&jobKey=cron_outreach_health&jobKeyMode=preserve_run_at",
    // --- end native-outreach2
    // apps/mac/src/engine/outreach-links.ts OUTREACH_LINKS_CRONTAB.
    "*/5 * * * * outreach_unsubscribes_pull ?max=1&queue=outreach_checks&jobKey=cron_outreach_unsubscribes_pull&jobKeyMode=preserve_run_at",
    // Demo requests (G38), on the Mac holding the sending lease like the other relay queues.
    "*/5 * * * * demo_requests_pull ?max=1&queue=maintenance&jobKey=cron_demo_requests_pull&jobKeyMode=preserve_run_at",
    "*/5 * * * * outreach_clicks_pull ?max=1&queue=outreach_checks&jobKey=cron_outreach_clicks_pull&jobKeyMode=preserve_run_at",
    // Rust only (tasks/pages_live.rs): published pages' form responses and partner-link clicks.
    "*/2 * * * * pages_forms_pull ?max=1&queue=outreach_checks&jobKey=cron_pages_forms_pull&jobKeyMode=preserve_run_at",
    // apps/mac/src/engine/site/index.ts SITE_CRONTAB.
    "*/5 * * * * site_events_pull ?max=1&queue=intent&jobKey=cron_site_events_pull&jobKeyMode=preserve_run_at",
    "31 3 * * * site_prune ?max=1&queue=maintenance&jobKey=cron_site_prune&jobKeyMode=preserve_run_at",
    // Google's Search Console and GA4, once a day (G33).
    "17 6 * * * google_sync_daily ?max=1&queue=google&jobKey=cron_google_sync_daily&jobKeyMode=preserve_run_at",
    "*/15 * * * * playbook_schedules ?max=1&queue=maintenance&jobKey=cron_playbook_schedules&jobKeyMode=preserve_run_at",
    // --- native-misc
    "*/5 * * * * ads_launch ?max=1&queue=ads&jobKey=cron_ads_launch&jobKeyMode=preserve_run_at",
    "*/10 * * * * ads_guard ?max=1&queue=ads_guard&jobKey=cron_ads_guard&jobKeyMode=preserve_run_at",
    "23 * * * * ads_sync ?max=1&queue=ads&jobKey=cron_ads_sync&jobKeyMode=preserve_run_at",
    "*/10 * * * * openoutreach_sync ?max=1&queue=outreach&jobKey=cron_openoutreach_sync&jobKeyMode=preserve_run_at",
    // --- end native-misc
    // --- native-misc2 social
    "* * * * * publish_due_posts ?max=1&queue=publish&jobKey=cron_publish_due_posts&jobKeyMode=preserve_run_at",
    // --- end native-misc2 social
];

// ---------------------------------------------------------------- the worker environment

/// Set by tests (and checks) to stand in for the app's environment.
static ENV: OnceLock<RwLock<Option<Arc<Env>>>> = OnceLock::new();

fn env_cell() -> &'static RwLock<Option<Arc<Env>>> {
    ENV.get_or_init(|| RwLock::new(None))
}

/// The worker environment the tasks read: what 1.2's Node engine gave the worker (window-main.ts `serveJobs`: its
/// process environment, the app's keys, the internal Supabase address and the worker settings) with the team's shared
/// connections key over this Mac's own (window/runtime.ts `workerEnv`).
pub fn env() -> Arc<Env> {
    if let Some(e) = env_cell().read().unwrap_or_else(|e| e.into_inner()).clone() {
        return e;
    }
    let data_dir = crate::api::ctx().map(|c| c.data_dir.clone());
    let team = crate::runtime::get().and_then(|rt| rt.team()).map(|t| t.connections_key);
    Arc::new(Env(app_env(std::env::vars(), data_dir.as_deref(), team)))
}

/// See [`env`]. `vars` is the process environment.
pub fn app_env(vars: impl Iterator<Item = (String, String)>, data_dir: Option<&std::path::Path>, team_connections_key: Option<String>) -> HashMap<String, String> {
    let mut m: HashMap<String, String> = vars.collect();
    // The app's own address for Supabase-style calls (static-ui.ts ENGINE_INTERNAL_URL), as APP_URL too.
    let internal = "http://engine.climbos.internal".to_string();
    m.insert("SUPABASE_URL".into(), internal.clone());
    m.insert("APP_URL".into(), internal);
    m.insert("DATABASE_URL".into(), "postgres://localhost/climbos-local".into());
    m.insert("WORKER_CONCURRENCY".into(), "4".into());
    m.insert("CLIMBOS_RENDER".into(), "off".into());
    if let Some(dir) = data_dir {
        if let Some(k) = crate::api::secrets::local_keys(dir) {
            m.insert("SUPABASE_SECRET_KEY".into(), k.secret_key);
            m.insert("CONNECTIONS_KEY".into(), k.connections_key);
            m.insert("UNSUBSCRIBE_SECRET".into(), k.unsubscribe_secret);
        }
        m.insert("CLIMBOS_DATA_DIR".into(), dir.display().to_string());
    }
    if let Some(k) = team_connections_key.filter(|k| !k.is_empty()) {
        m.insert("CONNECTIONS_KEY".into(), k);
    }
    m
}

/// Tests: the environment the tasks read instead of the app's.
pub fn set_env(values: HashMap<String, String>) {
    *env_cell().write().unwrap_or_else(|e| e.into_inner()) = Some(Arc::new(Env(values)));
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_worker_environment_is_the_engines_with_the_teams_connections_key() {
        let dir = std::env::temp_dir().join(format!("climbos-task-env-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("local-keys.json"), r#"{"secretKey":"sb_secret_x","storageSecret":"s","connectionsKey":"mine","unsubscribeSecret":"u"}"#).unwrap();
        let vars = vec![("RESEND_API_KEY".to_string(), "re_x".to_string()), ("APP_URL".to_string(), "https://elsewhere".to_string())];
        let env = app_env(vars.clone().into_iter(), Some(&dir), None);
        assert_eq!(env["RESEND_API_KEY"], "re_x");
        assert_eq!(env["APP_URL"], "http://engine.climbos.internal");
        assert_eq!(env["SUPABASE_URL"], "http://engine.climbos.internal");
        assert_eq!(env["SUPABASE_SECRET_KEY"], "sb_secret_x");
        assert_eq!(env["CONNECTIONS_KEY"], "mine");
        assert_eq!(env["UNSUBSCRIBE_SECRET"], "u");
        assert_eq!(env["CLIMBOS_DATA_DIR"], dir.display().to_string());
        assert_eq!(env["WORKER_CONCURRENCY"], "4");
        // The team's shared key wins, so connections other Macs sealed open here.
        assert_eq!(app_env(vars.into_iter(), Some(&dir), Some("team".into()))["CONNECTIONS_KEY"], "team");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn every_kind_has_one_task_and_its_window_cron_line() {
        let ks = kinds();
        let mut sorted = ks.clone();
        sorted.sort();
        sorted.dedup();
        assert_eq!(sorted.len(), ks.len(), "a kind is listed twice");
        // Each cron line here is word for word the worker's (apps/worker/src/crontab.ts), and every Rust kind that the
        // worker schedules has its line here.
        let ts = std::fs::read_to_string(concat!(env!("CARGO_MANIFEST_DIR"), "/../../worker/src/crontab.ts")).unwrap();
        let queues = [
            ("QUEUES.journeys", "journeys"),
            ("QUEUES.maintenance", "maintenance"),
            ("QUEUES.webhooks", "webhooks"),
            ("QUEUES.notifications", "notifications"),
            ("QUEUES.intent", "intent"),
            ("QUEUES.outreachTick", "outreach_tick"),
            ("QUEUES.outreachChecks", "outreach_checks"),
            // native-misc
            ("QUEUES.ads", "ads"),
            ("QUEUES.adsGuard", "ads_guard"),
            ("QUEUES.topics", "topics"),
            ("QUEUES.outreach", "outreach"),
            ("QUEUES.publish", "publish"),
            // --- native-intel-A
            ("QUEUES.news", "news"),
            ("QUEUES.jobs", "jobs"),
            ("QUEUES.tenders", "tenders"),
            ("QUEUES.mentions", "mentions"),
            // --- end native-intel-A
            // --- native-intel-B
            ("QUEUES.signals", "signals"),
            // --- end native-intel-B
        ];
        let line_re = regex::Regex::new(r#"line\("([^"]+)", "([a-z_]+)", (QUEUES\.[a-zA-Z]+)\)"#).unwrap();
        for c in line_re.captures_iter(&ts) {
            let (sched, task, q) = (&c[1], &c[2], &c[3]);
            if !ks.contains(&task) {
                continue;
            }
            let queue = queues.iter().find(|(k, _)| *k == q).map(|(_, v)| *v).unwrap_or_else(|| panic!("queue {q}"));
            let want = format!("{sched} {task} ?max=1&queue={queue}&jobKey=cron_{task}&jobKeyMode=preserve_run_at");
            assert!(CRONTAB.contains(&want.as_str()), "missing or different cron line: {want}");
        }
        // The window's own lines (website events), word for word.
        let site = std::fs::read_to_string(concat!(env!("CARGO_MANIFEST_DIR"), "/../src/engine/site/index.ts")).unwrap()
            + &std::fs::read_to_string(concat!(env!("CARGO_MANIFEST_DIR"), "/../src/engine/outreach-links.ts")).unwrap();
        for l in regex::Regex::new(r#""([^"]+ ([a-z_]+) \?max=[^"]+)""#).unwrap().captures_iter(&site) {
            if ks.contains(&&l[2]) {
                assert!(CRONTAB.contains(&&l[1]), "missing or different cron line: {}", &l[1]);
            }
        }
        for l in CRONTAB {
            let task = l.split_whitespace().nth(5).unwrap();
            assert!(ks.contains(&task), "cron line for a kind Rust doesn't run: {task}");
        }
    }

    #[test]
    fn every_rust_kind_is_one_the_window_runs() {
        // apps/mac/src/engine/task-needs.ts places each kind; Rust takes over only the window's kinds.
        let ts = std::fs::read_to_string(concat!(env!("CARGO_MANIFEST_DIR"), "/../src/engine/task-needs.ts")).unwrap();
        let re = regex::Regex::new(r"(?m)^\s+([a-z_]+): \{[^\n]*\.\.\.W \},").unwrap();
        let window: Vec<String> = re.captures_iter(&ts).map(|c| c[1].to_string()).collect();
        assert!(window.len() > 50, "task-needs.ts changed shape: {window:?}");
        for k in kinds() {
            assert!(window.iter().any(|w| w == k), "{k} isn't a window kind in task-needs.ts");
        }
    }

    #[test]
    fn register_adds_every_kind_and_cron_line_to_the_runner() {
        let mut r = crate::api::Router::new();
        register(&mut r);
        let reg = crate::api::jobs::registry();
        for k in kinds() {
            assert!(reg.tasks.contains_key(k), "{k} not registered");
        }
        for l in CRONTAB {
            assert!(reg.crontab.iter().any(|c| c == l), "cron line not registered: {l}");
        }
    }
}
