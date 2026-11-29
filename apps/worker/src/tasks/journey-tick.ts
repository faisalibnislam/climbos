// journey_tick: runs every minute from the crontab. It will send the journey
// steps that are due (email, SMS, WhatsApp), within quiet hours and the send
// guard, through the journey send runner.
//
// TODO(worker): wire the runner (apps/web/src/lib/journey-runner.ts, being
// built separately) once it is a shared module, by passing `runDue` from
// main.ts. Until then this tick does nothing.

import type { JobContext } from "./context";

export type JourneyTickDeps = {
  /** Sends what is due at `now`. Returns how many messages went out. */
  runDue?: (now: Date) => Promise<{ sent: number } | void>;
  now?: () => Date;
};

export function makeJourneyTick(deps: JourneyTickDeps = {}) {
  return async (_payload: unknown, ctx: JobContext) => {
    if (!deps.runDue) {
      ctx.log.debug("journey runner not wired yet");
      return;
    }
    const out = await deps.runDue(deps.now?.() ?? new Date());
    if (out && out.sent > 0) ctx.log.info("journey messages sent", { sent: out.sent });
  };
}
