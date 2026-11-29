// Housekeeping tasks from the crontab.

import type { Database } from "../db";
import type { JobContext } from "./context";

/** Hands requests (and directory jobs) recorded while the worker's queue didn't exist yet to the queue. */
export function makeSweepJobRequests(deps: { db: Database }) {
  return async (_payload: unknown, ctx: JobContext) => {
    const n = await deps.db.asService(async (q) => {
      const { rows } = await q.query<{ n: number; d: number }>(
        "select public.dispatch_pending_job_requests(100) as n, public.dispatch_pending_directory_jobs(20) as d",
      );
      return Number(rows[0]?.n ?? 0) + Number(rows[0]?.d ?? 0);
    });
    if (n > 0) ctx.log.info("dispatched pending job requests", { count: n });
  };
}

/** Drops expired cache rows and finished requests older than 30 days. */
export function makeCleanup(deps: { db: Database }) {
  return async (_payload: unknown, ctx: JobContext) => {
    const out = await deps.db.asService(async (q) => {
      const c = await q.query("delete from public.worker_cache where expires_at < now() returning key");
      const r = await q.query(
        "delete from public.job_requests where status in ('done', 'failed') and finished_at < now() - interval '30 days' returning id",
      );
      return { cache: c.rows.length, requests: r.rows.length };
    });
    ctx.log.info("cleanup done", out);
  };
}
