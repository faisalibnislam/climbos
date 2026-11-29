// journey_tick: runs every minute from the crontab. It sends the journey
// steps that are due, within quiet hours and the send guard, through the
// journey send runner (@climbos/journeys, wired in ../journeys.ts). Without
// SUPABASE_URL, SUPABASE_SECRET_KEY, UNSUBSCRIBE_SECRET and APP_URL there is
// no runner and the tick does nothing.

import type { JobContext } from "./context";

export type JourneyTickDeps = {
  /** Sends what is due at `now`, stopping early once `signal` fires. Returns how many messages went out. */
  runDue?: (now: Date, signal?: AbortSignal) => Promise<{ sent: number } | void>;
  now?: () => Date;
};

export function makeJourneyTick(deps: JourneyTickDeps = {}) {
  return async (_payload: unknown, ctx: JobContext) => {
    if (!deps.runDue) {
      ctx.log.debug("journey runner not configured");
      return;
    }
    const out = await deps.runDue(deps.now?.() ?? new Date(), ctx.signal);
    if (out && out.sent > 0) ctx.log.info("journey messages sent", { sent: out.sent });
  };
}
