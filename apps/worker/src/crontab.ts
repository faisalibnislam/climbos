// Periodic jobs (Graphile Worker crontab format: minute hour day month weekday task ?options).
// max=1 stops a backlog of the same task piling up if the worker was down.

export const CRONTAB = [
  "* * * * * journey_tick ?max=1",
  "* * * * * publish_due_posts ?max=1",
  "*/5 * * * * sweep_job_requests ?max=1",
  "* * * * * deliver_webhooks ?max=1",
  "17 3 * * * worker_cleanup ?max=1",
  "*/5 * * * * expire_stuck_ai_runs ?max=1",
  "47 3 * * * prune_old_rows ?max=1",
  "41 2 * * * refresh_plan_credits ?max=1",
  "*/5 * * * * ads_launch ?max=1",
  "*/10 * * * * ads_guard ?max=1",
  "23 * * * * ads_sync ?max=1",
  "*/10 * * * * openoutreach_sync ?max=1",
].join("\n");
