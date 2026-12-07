// What each background job needs, and where it runs today (docs/mac-architecture-plan.md stage 5,
// step 3, and docs/local-compute-plan.md "The work network"). Every job is a claimable unit:
// a runner claims only the kinds it can run (JobRunnerCore `claimable`), so a Mac without the
// local models or the Directory never takes those, and a job done twice changes nothing (each
// task writes by key: upserts, job keys, content hashes). Runs honour their cancel signal: a run
// that hasn't stopped a second after it is cancelled is let go and its job handed back
// (jobs-core.ts), so a Mac can stop working the moment its person comes back.
//
// No Node APIs: the background window and the engine share it.
//
// native/1.5 (Phase 3b-2): kinds ported to Rust are listed in src-tauri/src/tasks/mod.rs TASKS and registered with the
// Rust runner (src-tauri/src/api/jobs.rs); on native Postgres the window's runner leaves them alone (bg_config rustJobs).

export type Needs = {
  /** Reaches the internet (any outside request). */
  network: boolean;
  /** Sends or reads email over SMTP/IMAP (managed pool, seeds): through the shell's Rust in the window (mail.rs). */
  mail?: boolean;
  /** A local model it can't run without (e5, Qwen); tasks that only use one when it's there don't list it. */
  model?: "e5" | "qwen" | "any";
  /** The Directory's DuckDB, Parquet and search index (the shell, through the engine today). */
  directory?: boolean;
  /** The hidden page reader for pages that build themselves. */
  pageReader?: boolean;
  /** May spend a paid provider's credits (Serper, Hunter, DataForSEO…); never scheduled, only asked for. */
  paid?: boolean;
  /** Must run on the one Mac holding the sending lease (sending email, pulls that ack a shared queue). */
  single?: boolean;
  /** A typical run, for scheduling and the progress bar. */
  expectedMs: number;
};

/**
 * Where a kind runs in the window runtime: "window" (the background window's own task list,
 * src/window/worker-tasks.ts) or "engine" (still the Node task host, with the reason).
 */
export type Placement = { runsIn: "window" } | { runsIn: "engine"; why: string };

type Entry = Needs & Placement;

const W = { runsIn: "window" } as const;
const engine = (why: string) => ({ runsIn: "engine", why }) as const;

const DIRECTORY = "the Directory's and Admin › Data's TypeScript uses node:fs and the shell's stdio (stage 5 step 4)";

export const TASK_NEEDS: Record<string, Entry> = {
  // Housekeeping (database only).
  sweep_job_requests: { network: false, expectedMs: 200, ...W },
  worker_cleanup: { network: false, expectedMs: 500, ...W },
  expire_stuck_ai_runs: { network: false, expectedMs: 200, ...W },
  prune_old_rows: { network: false, expectedMs: 2_000, ...W },
  refresh_plan_credits: { network: false, expectedMs: 500, ...W },
  intent_engagement: { network: false, expectedMs: 2_000, ...W },
  intel_alerts: { network: false, expectedMs: 1_000, ...W },
  playbook_schedules: { network: false, expectedMs: 500, ...W },
  task_reminders: { network: false, expectedMs: 200, single: true, ...W },
  leads_import: { network: false, expectedMs: 5_000, ...W },
  // Outside requests through the shell (HTTP plugin, DNS and pinned fetch in Rust).
  funding_search: { network: true, expectedMs: 60_000, ...W },
  site_audit: { network: true, expectedMs: 45_000, ...W },
  google_sync: { network: true, expectedMs: 20_000, ...W },
  // The daily Search Console and GA4 pass (src-tauri/src/tasks/google_sync), on the Mac holding the lease.
  google_sync_daily: { network: true, expectedMs: 60_000, single: true, ...W },
  journey_tick: { network: true, expectedMs: 5_000, single: true, ...W },
  deliver_webhooks: { network: true, expectedMs: 5_000, single: true, ...W },
  deliver_notification_emails: { network: true, expectedMs: 5_000, single: true, ...W },
  alert_digest: { network: true, expectedMs: 5_000, single: true, ...W },
  commerce_sync: { network: true, expectedMs: 60_000, ...W },
  livoform_import: { network: true, expectedMs: 30_000, ...W },
  openoutreach_sync: { network: true, expectedMs: 30_000, ...W },
  ads_launch: { network: true, expectedMs: 30_000, single: true, ...W },
  ads_sync: { network: true, expectedMs: 60_000, ...W },
  ads_guard: { network: true, expectedMs: 30_000, single: true, ...W },
  tender_watch: { network: true, expectedMs: 120_000, ...W },
  mention_watch: { network: true, paid: true, expectedMs: 120_000, ...W },
  digital_estimates: { network: true, paid: true, expectedMs: 60_000, ...W },
  // 1.1.02: free news (GDELT, Google Alerts) and public job boards (Remote OK, USAJOBS), daily.
  news_watch: { network: true, expectedMs: 120_000, ...W },
  job_board_watch: { network: true, expectedMs: 120_000, ...W },
  // Step 4: the page reader, the local models and DuckDB through the shell (bg_shell, window/services.ts).
  lead_search: { network: true, paid: true, expectedMs: 90_000, ...W },
  enrich_company: { network: true, pageReader: true, paid: true, expectedMs: 30_000, ...W },
  bulk_enrich: { network: true, pageReader: true, paid: true, expectedMs: 600_000, ...W },
  watch_signals: { network: true, pageReader: true, expectedMs: 300_000, ...W },
  intent_watch: { network: true, expectedMs: 300_000, ...W },
  rescore_companies: { network: false, expectedMs: 60_000, ...W },
  intel_refresh: { network: false, expectedMs: 60_000, ...W },
  intent_daily: { network: true, expectedMs: 120_000, ...W },
  topic_refresh: { network: false, model: "e5", expectedMs: 60_000, ...W },
  topic_rebuild: { network: false, model: "e5", expectedMs: 600_000, ...W },
  playbook_run: { network: true, paid: true, expectedMs: 300_000, ...W },
  // Stage 5: website events and outreach unsubscribes from the relay; Admin › Websites' endpoints answer in the window too.
  site_events_pull: { network: true, single: true, expectedMs: 5_000, ...W },
  site_prune: { network: false, expectedMs: 2_000, ...W },
  outreach_unsubscribes_pull: { network: true, single: true, expectedMs: 5_000, ...W },
  // Demo requests from climbos.app through the relay (G38): Rust only (src-tauri/src/tasks/demo_requests.rs).
  demo_requests_pull: { network: true, single: true, expectedMs: 5_000, ...W },
  // Published landing pages' form responses and partner-link clicks from the relay (G34, G35): Rust only (src-tauri/src/tasks/pages_live.rs).
  pages_forms_pull: { network: true, single: true, expectedMs: 5_000, ...W },
  // Stage 5: each site's TLS certificate through the shell's Rust (net_tls.rs, @climbos/platform/tls).
  infra_check: { network: true, expectedMs: 120_000, ...W },
  // Manual Enrich and Check buying intent (main 1.1.03): the enrichment and intent steps above, one company at a time.
  enrich_now: { network: true, pageReader: true, paid: true, expectedMs: 60_000, ...W },
  intent_check_now: { network: true, pageReader: true, expectedMs: 60_000, ...W },
  // Stage 5: the outreach engine (apps/worker/src/tasks/outreach.ts). Own Gmail and Outlook mailboxes over their HTTP
  // APIs; IMAP/SMTP mailboxes (seeds, the managed pool) through the shell's Rust (src-tauri/src/mail.rs); mail read and
  // written with @climbos/platform/mail. Sends and syncs run on the Mac holding the sending lease.
  outreach_tick: { network: true, single: true, expectedMs: 10_000, ...W },
  outreach_send: { network: true, mail: true, single: true, expectedMs: 15_000, ...W },
  outreach_sync: { network: true, mail: true, single: true, expectedMs: 30_000, ...W },
  outreach_health: { network: true, expectedMs: 30_000, ...W },
  outreach_managed_check: { network: true, mail: true, expectedMs: 60_000, ...W },
  outreach_warmup_tick: { network: true, single: true, expectedMs: 10_000, ...W },
  outreach_warmup_send: { network: true, mail: true, single: true, expectedMs: 15_000, ...W },
  outreach_seeds: { network: true, mail: true, single: true, expectedMs: 60_000, ...W },
  outreach_dmarc: { network: true, mail: true, expectedMs: 60_000, ...W },
  outreach_domains_daily: { network: true, expectedMs: 60_000, ...W },
  outreach_domain_check: { network: true, expectedMs: 30_000, ...W },
  outreach_placement_test: { network: true, mail: true, single: true, expectedMs: 120_000, ...W },
  // A campaign's test send to yourself (competitor idea 6): Rust only (src-tauri/src/tasks/outreach/send.rs send_test).
  outreach_test_send: { network: true, mail: true, single: true, expectedMs: 30_000, ...W },
  outreach_personalise: { network: true, expectedMs: 30_000, ...W },
  // Click tracking and calendar read (G10, G11): Rust only (src-tauri/src/tasks/outreach_clicks.rs, outreach/calendar.rs).
  outreach_clicks_pull: { network: true, single: true, expectedMs: 5_000, ...W },
  outreach_calendar: { network: true, single: true, expectedMs: 30_000, ...W },
  // Company profiles from websites and job posts into needs (main's feat/ai-profiles): the Mac's models through the window's own provider (window/services.ts setProfileModels); rules only without them.
  company_profile: { network: true, expectedMs: 60_000, ...W },
  // Profile relevance (main): suggestions for the business profile and the re-rank after it changes, with the Mac's
  // models through the window's router (rules and e5 only without them); the re-rank waits while background work is paused.
  profile_suggest: { network: true, expectedMs: 60_000, ...W },
  profile_rerank: { network: false, expectedMs: 120_000, ...W },
  // Scheduled social posts: Rust only (src-tauri/src/tasks/social, Bluesky's OAuth session included); the window builds
  // no task for it (RUST_ONLY_KINDS), since its worker deps have no social settings and would only dry-run.
  publish_due_posts: { network: true, single: true, expectedMs: 60_000, ...W },
  // Still in the Node task host.
  directory_import: { network: false, directory: true, expectedMs: 600_000, ...engine(DIRECTORY) },
  directory_enrich: { network: true, directory: true, expectedMs: 600_000, ...engine(DIRECTORY) },
  // main 1.1.03: the Directory's AI clean-up, bulk Merge/Not the same, Enrich on Directory people (the Directory stays in the engine).
  directory_ai_clean: { network: false, directory: true, expectedMs: 600_000, ...engine(DIRECTORY) },
  directory_bulk_decide: { network: false, directory: true, expectedMs: 120_000, ...engine(DIRECTORY) },
  directory_unmerge: { network: false, directory: true, expectedMs: 120_000, ...engine(DIRECTORY) },
  directory_enrich_now: { network: true, directory: true, expectedMs: 60_000, ...engine(DIRECTORY) },
};

/** Kinds the window's runtime builds itself (they need its team and sending lease: window/runtime.ts), not windowTasks. */
export const WINDOW_RUNTIME_KINDS = ["site_events_pull", "site_prune", "outreach_unsubscribes_pull"];

/** Window kinds only the Rust runner takes: the window's task list leaves them out. */
export const RUST_ONLY_KINDS = ["publish_due_posts", "outreach_test_send", "demo_requests_pull", "outreach_clicks_pull", "outreach_calendar", "pages_forms_pull"];

/** The kinds this list says the window runs. */
export const WINDOW_TASK_KINDS = Object.entries(TASK_NEEDS)
  .filter(([, e]) => e.runsIn === "window")
  .map(([k]) => k);

/** A Mac's abilities, as the shell reports them (docs/local-compute-plan.md "Mac capabilities"). */
export type Capabilities = { network: boolean; mail: boolean; models: ("e5" | "qwen")[]; directory: boolean; pageReader: boolean; holdsLease: boolean };

/** Whether a Mac with `caps` can take a job of this kind (unknown kinds: yes, as before). */
export function canRun(kind: string, caps: Capabilities): boolean {
  const n = TASK_NEEDS[kind];
  if (!n) return true;
  if (n.network && !caps.network) return false;
  if (n.mail && !caps.mail) return false;
  if (n.model === "any" && caps.models.length === 0) return false;
  if ((n.model === "e5" || n.model === "qwen") && !caps.models.includes(n.model)) return false;
  if (n.directory && !caps.directory) return false;
  if (n.pageReader && !caps.pageReader) return false;
  if (n.single && !caps.holdsLease) return false;
  return true;
}
