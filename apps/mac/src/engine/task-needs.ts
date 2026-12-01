// What each background job needs, and where it runs today (docs/mac-architecture-plan.md stage 5,
// step 3, and docs/local-compute-plan.md "The work network"). Every job is a claimable unit:
// a runner claims only the kinds it can run (JobRunnerCore `claimable`), so a Mac without the
// local models or the Directory never takes those, and a job done twice changes nothing (each
// task writes by key: upserts, job keys, content hashes). Runs honour their cancel signal: a run
// that hasn't stopped a second after it is cancelled is let go and its job handed back
// (jobs-core.ts), so a Mac can stop working the moment its person comes back.
//
// No Node APIs: the background window and the engine share it.

export type Needs = {
  /** Reaches the internet (any outside request). */
  network: boolean;
  /** Sends or reads email over SMTP/IMAP (managed pool, seeds): raw TCP the window doesn't have yet. */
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

const PAGE_READER = "the page reader and the local models are reached through the engine's stdio";
const MODELS = "the local models (e5, Qwen) are reached through the engine's stdio, and their download bookkeeping uses node:fs";
const MAIL = "IMAP and SMTP (imapflow, nodemailer) need raw TCP and TLS, and inbound mail is parsed with mailparser on Node streams";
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
  leads_import: { network: false, expectedMs: 5_000, ...W },
  // Outside requests through the shell (HTTP plugin, DNS and pinned fetch in Rust).
  funding_search: { network: true, expectedMs: 60_000, ...W },
  site_audit: { network: true, expectedMs: 45_000, ...W },
  google_sync: { network: true, expectedMs: 20_000, ...W },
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
  // Still in the Node task host.
  lead_search: { network: true, paid: true, expectedMs: 90_000, ...engine("Overture runs on the shell's DuckDB, reached through the engine's stdio") },
  enrich_company: { network: true, pageReader: true, paid: true, expectedMs: 30_000, ...engine(`${PAGE_READER}; the rank file is read with node:fs streams`) },
  bulk_enrich: { network: true, pageReader: true, paid: true, expectedMs: 600_000, ...engine(`${PAGE_READER}; the rank file is read with node:fs streams`) },
  watch_signals: { network: true, pageReader: true, expectedMs: 300_000, ...engine(PAGE_READER) },
  intent_watch: { network: true, expectedMs: 300_000, ...engine(MODELS) },
  rescore_companies: { network: false, expectedMs: 60_000, ...engine(MODELS) },
  intel_refresh: { network: false, expectedMs: 60_000, ...engine(MODELS) },
  intent_daily: { network: true, expectedMs: 120_000, ...engine(MODELS) },
  topic_refresh: { network: false, model: "e5", expectedMs: 60_000, ...engine(MODELS) },
  topic_rebuild: { network: false, model: "e5", expectedMs: 600_000, ...engine(MODELS) },
  playbook_run: { network: true, paid: true, expectedMs: 300_000, ...engine("it runs lead search and enrichment, which are still in the engine") },
  publish_due_posts: { network: true, single: true, expectedMs: 60_000, ...engine("Bluesky signs in with @atproto/oauth-client-node, and media comes from Storage through the engine's local server") },
  directory_import: { network: false, directory: true, expectedMs: 600_000, ...engine(DIRECTORY) },
  directory_enrich: { network: true, directory: true, expectedMs: 600_000, ...engine(DIRECTORY) },
  infra_check: { network: true, expectedMs: 120_000, ...engine("it reads each site's TLS certificate with node:tls (raw TLS the window doesn't have)") },
  site_events_pull: { network: true, single: true, expectedMs: 5_000, ...engine("Admin › Websites' Check now runs the same pull in the engine; two pullers would race until those endpoints move (step 5)") },
  site_prune: { network: false, expectedMs: 2_000, ...engine("kept with site_events_pull") },
  outreach_unsubscribes_pull: { network: true, single: true, expectedMs: 5_000, ...engine("its module shares the outreach engine's mail libraries") },
};

/** The outreach engine's kinds (apps/worker/src/tasks/outreach.ts): all in the engine for now. */
export const OUTREACH_ENGINE_REASON = MAIL;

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
