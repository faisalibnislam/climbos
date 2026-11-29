// Periodic jobs (Graphile Worker crontab format: minute hour day month weekday task ?options).
// max=1 stops a backlog of the same task piling up if the worker was down.

export const CRONTAB = [
  "* * * * * journey_tick ?max=1",
  "*/5 * * * * sweep_job_requests ?max=1",
  "17 3 * * * worker_cleanup ?max=1",
].join("\n");
