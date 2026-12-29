import { cronJobs } from "convex/server";
import { internal } from "./_generated/api";
import { internalMutation } from "./_generated/server";
import { DAY } from "./lib";
import { KEPT } from "./signIns";
import { KEPT as ASKED } from "./requests";
import { dropLostMacs } from "./runs";

const crons = cronJobs();
crons.interval("free expired holds", { minutes: 2 }, internal.credits.expireHolds, {});
crons.cron("start waiting tests", "* * * * *", internal.wake.tick, {});
crons.interval("add up what the month cost", { minutes: 1 }, internal.models.addUpMonth, {});
crons.interval("start scheduled tests", { minutes: 5 }, internal.schedules.tick, {});
crons.daily("check the books", { hourUTC: 2, minuteUTC: 0 }, internal.credits.reconcile, {});
crons.daily("erase deleted tests", { hourUTC: 3, minuteUTC: 0 }, internal.runs.eraseDeleted, {});
crons.daily("erase deleted teams", { hourUTC: 3, minuteUTC: 30 }, internal.teams.purge, {});
crons.daily("delete the files of tests 30 days after their end", { hourUTC: 3, minuteUTC: 45 }, internal.workFiles.round, {});
crons.daily("delete saved copies of websites after 30 days", { hourUTC: 3, minuteUTC: 50 }, internal.copies.sweep, {});
crons.daily("remove unused uploads", { hourUTC: 4, minuteUTC: 0 }, internal.assets.sweep, {});
crons.daily("remove files left behind", { hourUTC: 4, minuteUTC: 15 }, internal.assets.sweepFiles, {});
crons.daily("tend connections", { hourUTC: 4, minuteUTC: 30 }, internal.connections.tend, {});
crons.interval("finish disconnecting", { minutes: 30 }, internal.connections.tidy, {});
crons.daily("forget who asked for audits", { hourUTC: 4, minuteUTC: 45 }, internal.intake.forgetOld, {});
crons.interval("remove files of audit requests nobody made", { hours: 1 }, internal.askFiles.sweep, {});
crons.daily("say which site access ends soon", { hourUTC: 9, minuteUTC: 0 }, internal.passes.warn, {});
crons.daily("look after the sending addresses of teams", { hourUTC: 5, minuteUTC: 0 }, internal.senders.daily, {});
crons.interval("delete PDFs made for shared links", { hours: 1 }, internal.links.forgetFiles, {});
crons.interval("sweep", { hours: 1 }, internal.crons.sweep, {});
crons.interval("forget customer notes chat apps never used", { hours: 1 }, internal.localMcp.forgetOldNotes, {});
crons.weekly("weekly digest", { dayOfWeek: "monday", hourUTC: 8, minuteUTC: 0 }, internal.digest.weekly, {});
crons.interval("top-ups that had to wait", { minutes: 20 }, internal.topUp.look, {});
crons.interval("teams that spend unusually fast", { hours: 1 }, internal.alerts.look, {});
crons.interval("forget what films and recordings said", { hours: 1 }, internal.listen.forget, {});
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
      ...(await ctx.db.query("requests").withIndex("by_time", (q) => q.lt("createdAt", now - ASKED)).take(500)),
      ...(await ctx.db.query("connectStarts").withIndex("by_expiry", (q) => q.lt("expiresAt", now)).take(500)),
    ];
    for (const row of old) await ctx.db.delete(row._id);
    // A full batch means there may be more.
    if (old.length >= 500) await ctx.scheduler.runAfter(0, internal.crons.sweep, {});
    await dropLostMacs(ctx);
  },
});
