// What crm adds to the parts everything shares: public addresses, timed jobs and what goes when a team is deleted.
import { internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import type { MutationCtx } from "../_generated/server";
import { door } from "../crmSync";
import type { Plug } from "./shared";

const of = (table: "crmHeard" | "crmKeys" | "crmGroups" | "crmIn" | "importMade") => async (ctx: MutationCtx, team: Id<"teams">) => { const l = await ctx.db.query(table).withIndex("by_team", (q) => q.eq("team", team)).take(300); for (const r of l) await ctx.db.delete(r._id); return l.length; };
export const crmPlug: Plug = {
  doors: (http) => { http.route({ pathPrefix: "/in/crm/", method: "POST", handler: door }); },
  clocks: (crons) => {
    crons.interval("keep up with the CRM", { minutes: 5 }, internal.crmSync.tick, {});
    crons.interval("carry on with imports", { minutes: 5 }, internal.imports.tick, {});
    crons.daily("erase old import rows", { hourUTC: 4, minuteUTC: 30 }, internal.imports.eraseOld, {});
  },
  erase: [
    of("crmHeard"), of("crmKeys"), of("crmGroups"), of("crmIn"), of("importMade"),
    async (ctx, team) => { const l = await ctx.db.query("importRows").withIndex("by_record", (q) => q.eq("team", team)).take(100); for (const r of l) await ctx.db.delete(r._id); return l.length; },
    async (ctx, team) => {
      const l = [...(await ctx.db.query("crmWrites").withIndex("by_record", (q) => q.eq("team", team)).take(100)), ...(await ctx.db.query("crmLooks").withIndex("by_team", (q) => q.eq("team", team)).take(50)), ...(await ctx.db.query("crmApart").withIndex("by_pair", (q) => q.eq("team", team)).take(100)), ...(await ctx.db.query("imports").withIndex("by_team", (q) => q.eq("team", team)).take(50))];
      for (const r of l) await ctx.db.delete(r._id);
      return l.length;
    },
  ],
};
