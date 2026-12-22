// Wakes the runner, which switches itself off when there is nothing to do. Any request starts it; this one also resets its wait.
import { internal } from "./_generated/api";
import { internalAction, internalMutation, type MutationCtx } from "./_generated/server";
import { DAY, env, HOUR, MINUTE } from "./lib";
import { runnersQuietSince } from "./runs";

/** A test that has waited this long waits for something else, such as its owner or the test before it, so the runner looks in once an hour. */
const FRESH = 30 * MINUTE;
/** `canBePlayed` refuses some tests after a day without a word from a runner, so it looks in before that. */
const QUIET = DAY - 4 * HOUR;

/** Asks the runner to look at the line now. Does nothing without RUNNER_URL, where the runner is always on. */
export async function wakeRunner(ctx: MutationCtx) {
  if (process.env.RUNNER_URL) await ctx.scheduler.runAfter(0, internal.wake.call, {});
}

export const call = internalAction({
  args: {},
  handler: async () => {
    try {
      const r = await fetch(`${env("RUNNER_URL").replace(/\/+$/, "")}/wake`, { method: "POST", headers: { authorization: `Bearer ${env("RUNNER_SECRET")}` }, signal: AbortSignal.timeout(60_000) });
      if (!r.ok) console.error("wake", r.status);
    } catch (e) { console.error("wake", e instanceof Error ? e.message : e); } // `tick` asks again within a minute
  },
});

/** Every minute: wakes the runner while a cloud test waits for one, or was lost by one that broke off. */
export const tick = internalMutation({
  args: {},
  handler: async (ctx) => {
    const now = Date.now(), hourly = new Date(now).getUTCMinutes() === 0;
    const cloud = (status: "queued" | "running") => ctx.db.query("runs").withIndex("by_status", (q) => q.eq("place", "cloud").eq("status", status)).order("desc").take(20);
    const waits = (await cloud("queued")).some((r) => hourly || r.updatedAt > now - FRESH);
    if (waits || (await cloud("running")).some((r) => (r.leaseUntil ?? 0) < now) || (hourly && (await runnersQuietSince(ctx)) < now - QUIET)) await wakeRunner(ctx);
  },
});
