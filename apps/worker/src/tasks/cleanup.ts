// Cleanup tasks from the crontab. The SQL lives in
// supabase/migrations/20261129240000_cleanup.sql.

import type { Database } from "../db";
import type { JobContext } from "./context";

/**
 * Fails AI runs stuck in "running" for over 15 minutes and refunds their
 * credits, then fails enrichment runs stuck for over 30 minutes
 * (supabase/migrations/20261129366000_leads_fixes.sql).
 */
export function makeExpireStuckAiRuns(deps: { db: Database }) {
  return async (_payload: unknown, ctx: JobContext) => {
    const n = await deps.db.asService(async (q) => {
      const { rows } = await q.query<{ n: number }>("select public.expire_stuck_ai_runs() as n");
      return Number(rows[0]?.n ?? 0);
    });
    if (n > 0) ctx.log.info("expired stuck AI runs", { count: n });
    const e = await deps.db.asService(async (q) => {
      const { rows } = await q.query<{ n: number }>("select public.expire_stuck_enrichment_runs() as n");
      return Number(rows[0]?.n ?? 0);
    });
    if (e > 0) ctx.log.info("expired stuck enrichment runs", { count: e });
  };
}

type Pruned = { webhook_deliveries: number; webhook_attempts: number; api_rate_counters: number; notifications: number };
const KINDS = ["webhook_deliveries", "webhook_attempts", "api_rate_counters", "notifications"] as const;

/**
 * Deletes old webhook deliveries and attempts, rate-limit windows and read
 * notifications, one short transaction per batch so locks stay brief.
 */
export function makePruneOldRows(deps: { db: Database; batchSize?: number; maxRounds?: number }) {
  const batch = deps.batchSize ?? 5000;
  const maxRounds = deps.maxRounds ?? 50;
  return async (_payload: unknown, ctx: JobContext) => {
    const total: Pruned = { webhook_deliveries: 0, webhook_attempts: 0, api_rate_counters: 0, notifications: 0 };
    let rounds = 0;
    for (;;) {
      rounds++;
      const r = await deps.db.asService(async (q) => {
        const { rows } = await q.query<Pruned>("select * from public.prune_old_rows($1)", [batch]);
        return rows[0];
      });
      if (!r) break;
      for (const k of KINDS) total[k] += Number(r[k] ?? 0);
      // Attempts aren't batched themselves; they go with their deliveries.
      const more = Number(r.webhook_deliveries) >= batch || Number(r.api_rate_counters) >= batch || Number(r.notifications) >= batch;
      if (!more) break;
      if (rounds >= maxRounds) {
        ctx.log.warn("prune stopped early; the rest is left for the next run", { rounds });
        break;
      }
    }
    ctx.log.info("pruned old rows", { ...total, rounds });
  };
}
