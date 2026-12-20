import { cronJobs } from "convex/server";
import { internal } from "./_generated/api";
import { internalMutation } from "./_generated/server";
import { DAY } from "./lib";
import { KEPT } from "./signIns";
import { dropLostMacs } from "./runs";
import { plugs } from "./plugs";

const crons = cronJobs();
crons.interval("free expired holds", { minutes: 2 }, internal.credits.expireHolds, {});
crons.interval("start scheduled tests", { minutes: 5 }, internal.schedules.tick, {});
crons.interval("do standing instructions", { minutes: 5 }, internal.standing.tick, {});
crons.interval("take back email checks", { minutes: 1 }, internal.emails.reclaim, {});
crons.daily("erase old email lists", { hourUTC: 4, minuteUTC: 0 }, internal.emails.eraseOld, {});
crons.daily("check the books", { hourUTC: 2, minuteUTC: 0 }, internal.credits.reconcile, {});
crons.daily("erase deleted tests", { hourUTC: 3, minuteUTC: 0 }, internal.runs.eraseDeleted, {});
crons.daily("erase deleted teams", { hourUTC: 3, minuteUTC: 30 }, internal.teams.purge, {});
crons.interval("sweep", { hours: 1 }, internal.crons.sweep, {});
for (const p of plugs) p.clocks(crons);
export default crons;

/** Removes rows that have outlived their use. */
export const sweep = internalMutation({
  args: {},
  handler: async (ctx) => {
    const now = Date.now();
    const old = [
      ...(await ctx.db.query("emailCodes").withIndex("by_expiry", (q) => q.lt("expiresAt", now)).take(500)),
      ...(await ctx.db.query("sessions").withIndex("by_expiry", (q) => q.lt("expiresAt", now)).take(500)),
      ...(await ctx.db.query("limits").withIndex("by_reset", (q) => q.lt("resetsAt", now)).take(500)),
      ...(await ctx.db.query("oauthGrants").withIndex("by_expiry", (q) => q.lt("expiresAt", now)).take(500)),
      ...(await ctx.db.query("idempotency").withIndex("by_time", (q) => q.lt("at", now - 2 * DAY)).take(500)),
      ...(await ctx.db.query("deliveries").withIndex("by_time", (q) => q.lt("at", now - 30 * DAY)).take(500)),
      ...(await ctx.db.query("audit").withIndex("by_time", (q) => q.lt("at", now - 400 * DAY)).take(500)),
      ...(await ctx.db.query("signIns").withIndex("by_time", (q) => q.lt("savedAt", now - KEPT)).take(500)),
    ];
    for (const row of old) await ctx.db.delete(row._id);
    await dropLostMacs(ctx);
  },
});
