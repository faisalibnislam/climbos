// What traffic adds to the parts everything shares: timed jobs and what goes when a team is deleted. Its public address is on the web server (apps/web/src/app/api/visit), which knows the visitor's country and sees that a script can't send us more than it should.
import { internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import type { MutationCtx } from "../_generated/server";
import type { Plug } from "./shared";

const of = (table: "trafficHits" | "trafficVisitors" | "trafficSessions" | "trafficDays" | "trafficTickets" | "trafficSites" | "reportStates") => async (ctx: MutationCtx, team: Id<"teams">) => { const l = await ctx.db.query(table).withIndex("by_team", (q) => q.eq("team", team)).take(300); for (const r of l) await ctx.db.delete(r._id); return l.length; };
export const trafficPlug: Plug = {
  doors: () => {},
  clocks: (crons) => {
    crons.interval("close visits that are over", { minutes: 5 }, internal.traffic.tick, {});
    crons.interval("count what happened", { minutes: 2 }, internal.reports.count, {});
    crons.daily("erase old visits", { hourUTC: 5, minuteUTC: 0 }, internal.traffic.sweep, {});
  },
  erase: [
    of("trafficSites"), of("trafficHits"), of("trafficSessions"), of("trafficVisitors"), of("trafficDays"), of("trafficTickets"), of("reportStates"),
    async (ctx, team) => { const l = [...(await ctx.db.query("trafficProblems").withIndex("by_host", (q) => q.eq("team", team)).take(100)), ...(await ctx.db.query("reportDeals").withIndex("by_deal", (q) => q.eq("team", team)).take(100)), ...(await ctx.db.query("reportTests").withIndex("by_team", (q) => q.eq("team", team)).take(100))]; for (const r of l) await ctx.db.delete(r._id); return l.length; },
    async (ctx, team) => { const l = await ctx.db.query("reportCounts").withIndex("by_kind", (q) => q.eq("team", team)).take(300); for (const r of l) await ctx.db.delete(r._id); return l.length; },
  ],
};
