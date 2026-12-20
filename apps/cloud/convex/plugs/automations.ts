// What automations add to the parts everything shares: the address other apps send to, their clocks, and what goes when a team is deleted.
import { internal } from "../_generated/api";
import { door } from "../automationClock";
import type { Plug } from "./shared";

export const automationsPlug: Plug = {
  doors: (http) => { http.route({ pathPrefix: "/in/automation/", method: "POST", handler: door }); },
  clocks: (crons) => {
    crons.interval("wake automations that were cut off", { minutes: 5 }, internal.automationRuns.tick, {});
    crons.interval("start automations by the clock", { minutes: 5 }, internal.automationClock.due, {});
    crons.daily("erase old automation runs", { hourUTC: 4, minuteUTC: 30 }, internal.automationRuns.sweep, {});
  },
  erase: [
    async (ctx, team) => { const l = await ctx.db.query("automations").withIndex("by_team", (q) => q.eq("team", team)).take(100); for (const r of l) await ctx.db.delete(r._id); return l.length; },
    // Up to 400 KB each.
    async (ctx, team) => { const l = await ctx.db.query("automationGraphs").withIndex("by_team", (q) => q.eq("team", team)).take(10); for (const r of l) await ctx.db.delete(r._id); return l.length; },
    async (ctx, team) => { const l = await ctx.db.query("automationRuns").withIndex("by_team", (q) => q.eq("team", team)).take(200); for (const r of l) await ctx.db.delete(r._id); return l.length; },
    async (ctx, team) => { const l = await ctx.db.query("automationSteps").withIndex("by_team", (q) => q.eq("team", team)).take(300); for (const r of l) await ctx.db.delete(r._id); return l.length; },
    async (ctx, team) => { const l = await ctx.db.query("automationSeen").withIndex("by_team_who", (q) => q.eq("team", team)).take(300); for (const r of l) await ctx.db.delete(r._id); return l.length; },
    async (ctx, team) => { const l = await ctx.db.query("automationDays").withIndex("by_team", (q) => q.eq("team", team)).take(300); for (const r of l) await ctx.db.delete(r._id); return l.length; },
    async (ctx, team) => { const l = await ctx.db.query("automationCounts").withIndex("by_team", (q) => q.eq("team", team)).take(300); for (const r of l) await ctx.db.delete(r._id); return l.length; },
  ],
};
