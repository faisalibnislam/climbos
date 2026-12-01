// Periodic jobs (Graphile Worker crontab format: minute hour day month weekday task ?options).
//
// What the options mean in graphile-worker 0.18:
// - `max=1` is maxAttempts=1: a cron run that fails isn't retried (the next
//   tick runs it again). It does NOT stop two runs overlapping.
// - `queue=<name>` puts the job on a named queue. Jobs on one queue run one
//   at a time, in order, so a slow run is never overlapped by the next tick
//   or by a run the database queued. Every family that sends, spends or
//   claims rows has its own queue, and the SQL functions that queue the same
//   tasks use the same names (see QUEUES and
//   supabase/migrations/20261129300000_worker_safety.sql).
// - `jobKey` with `jobKeyMode=preserve_run_at` keeps at most one waiting run
//   per task, so ticks don't pile up a backlog behind a slow run.
//
// ads_guard has its own queue so a pause never waits behind a slow launch
// or sync; launch and guard coordinate through the database instead.

/** Queue names, shared with the SQL side. */
export const QUEUES = {
  ads: "ads",
  adsGuard: "ads_guard",
  publish: "publish",
  outreach: "outreach",
  webhooks: "webhooks",
  notifications: "notifications",
  journeys: "journeys",
  maintenance: "maintenance",
  /** The weekly signal watch (website changes, job boards): long and polite, so on its own queue. */
  signals: "signals",
  /** Buying intent: hourly engagement and the daily rescoring, learning, AI match and notifications. */
  intent: "intent",
  /** Open tenders, daily: four public sources read once for every workspace (see tasks/tender-watch.ts). */
  tenders: "tenders",
  /** Reddit and LinkedIn mentions, daily within each workspace's search cap (see tasks/mention-watch.ts). */
  mentions: "mentions",
  /** SEC EDGAR Form D searches (funding_search) for every workspace, one at a time: the SEC allows 10 requests a second per client. */
  sec: "sec",
  /** climbOS Directory imports and enrichment, one at a time (dispatch_directory_job). */
  directory: "directory",
  /** The outreach engine's scheduler and checks. Sends and syncs run on one queue per mailbox (outreach_mb:<id>). */
  outreachTick: "outreach_tick",
  outreachChecks: "outreach_checks",
  /** Free news (1.1.02): GDELT for watched companies and monitored topics, and Google Alerts feeds (see tasks/news-watch.ts). */
  news: "news",
  /** Public job boards (1.1.02): Remote OK and USAJOBS postings as hiring signals (see tasks/job-board-watch.ts). */
  jobs: "jobs",
  /** Topic groups and look-alikes from the local e5 model (Mac only; see tasks/topics.ts): one run at a time. */
  topics: "topics",
  /** One enrichment queue per workspace (the paid budget is per workspace). */
  enrich: (workspaceId: string) => `enrich:${workspaceId}`,
} as const;

const line = (schedule: string, task: string, queue: string) =>
  `${schedule} ${task} ?max=1&queue=${queue}&jobKey=cron_${task}&jobKeyMode=preserve_run_at`;

export const CRONTAB = [
  line("* * * * *", "journey_tick", QUEUES.journeys),
  line("* * * * *", "publish_due_posts", QUEUES.publish),
  line("*/5 * * * *", "sweep_job_requests", QUEUES.maintenance),
  line("* * * * *", "deliver_webhooks", QUEUES.webhooks),
  line("* * * * *", "deliver_notification_emails", QUEUES.notifications),
  line("17 3 * * *", "worker_cleanup", QUEUES.maintenance),
  line("*/5 * * * *", "expire_stuck_ai_runs", QUEUES.maintenance),
  line("47 3 * * *", "prune_old_rows", QUEUES.maintenance),
  line("41 2 * * *", "refresh_plan_credits", QUEUES.maintenance),
  line("*/5 * * * *", "ads_launch", QUEUES.ads),
  line("*/10 * * * *", "ads_guard", QUEUES.adsGuard),
  line("23 * * * *", "ads_sync", QUEUES.ads),
  // Legacy batches (made before the outreach engine) and managed sending (off) still go through here.
  line("*/10 * * * *", "openoutreach_sync", QUEUES.outreach),
  line("* * * * *", "outreach_tick", QUEUES.outreachTick),
  line("*/30 * * * *", "outreach_health", QUEUES.outreachChecks),
  line("*/5 * * * *", "outreach_warmup_tick", QUEUES.outreachTick),
  line("*/2 * * * *", "outreach_seeds", QUEUES.outreachChecks),
  line("13 * * * *", "outreach_dmarc", QUEUES.outreachChecks),
  line("37 5 * * *", "outreach_domains_daily", QUEUES.outreachChecks),
  // Daily 04:29 UTC; each company rests for its workspace's monitoring frequency (weekly unless the rules say
  // daily or monthly; public.monitor_interval), so most days pick up only the companies that are due.
  line("29 4 * * *", "watch_signals", QUEUES.signals),
  // Daily 05:29 UTC, after the site watch: registers and news, by the same monitoring rules (see tasks/intent-watch.ts).
  line("29 5 * * *", "intent_watch", QUEUES.signals),
  // Buying intent: new engagement every hour; decay, learning, AI match and notifications daily (see tasks/intent-daily.ts).
  line("11 * * * *", "intent_engagement", QUEUES.intent),
  line("37 6 * * *", "intent_daily", QUEUES.intent),
  // Intelligence: topics, the four scores and opportunities for companies with new evidence (see tasks/intel.ts).
  line("41 * * * *", "intel_refresh", QUEUES.intent),
  // Intelligence step 2: open tenders (after the US and EU overnight publications) and mentions, daily.
  line("7 7 * * *", "tender_watch", QUEUES.tenders),
  line("43 7 * * *", "mention_watch", QUEUES.mentions),
  // Intelligence step 4: alerts from new evidence, scores and tender matches, after each intel_refresh (see tasks/alerts.ts);
  // each person's daily digest at their hour (checked hourly).
  line("51 * * * *", "intel_alerts", QUEUES.intent),
  line("5 * * * *", "alert_digest", QUEUES.notifications),
  // Intelligence step 5: DataForSEO traffic, keyword and backlink estimates, weekly, within the monthly spend cap (off without a key).
  line("19 8 * * 2", "digital_estimates", QUEUES.signals),
  // 1.1.02: free news (GDELT, Google Alerts) and public job boards, daily, each on its own queue.
  line("13 9 * * *", "news_watch", QUEUES.news),
  line("31 9 * * *", "job_board_watch", QUEUES.jobs),
  // Topic groups and look-alikes: new and changed companies embedded, grouped, compared with the example customers (Mac only).
  line("47 * * * *", "topic_refresh", QUEUES.topics),
  // Make it happen: weekly repeats that are due, and runs that stopped reporting.
  line("*/15 * * * *", "playbook_schedules", QUEUES.maintenance),
].join("\n");
