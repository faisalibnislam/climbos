// Daily plan-credit refresh. Polar's webhooks grant each period's plan credits
// as it starts; this catches anything a webhook missed and grants plans staff
// set without a subscription (supabase/migrations/20261129170000_billing.sql).

import type { Database } from "../db";
import type { JobContext } from "./context";

export function makeRefreshPlanCredits(deps: { db: Database }) {
  return async (_payload: unknown, ctx: JobContext) => {
    const n = await deps.db.asService(async (q) => {
      const { rows } = await q.query<{ n: number }>("select public.refresh_plan_credits() as n");
      return Number(rows[0]?.n ?? 0);
    });
    ctx.log.info("plan credits refreshed", { workspaces: n });
  };
}
