// What home adds to the parts everything shares: timed jobs and what goes when a team is deleted.
import { internal } from "../_generated/api";
import type { Plug } from "./shared";

export const homePlug: Plug = {
  doors: () => {}, clocks: (crons) => { crons.daily("erase old answers for Home", { hourUTC: 5, minuteUTC: 15 }, internal.home.sweep, {}); },
  erase: [async (ctx, team) => { const l = [...(await ctx.db.query("homeLooks").withIndex("by_user", (q) => q.eq("team", team)).take(200)), ...(await ctx.db.query("homes").withIndex("by_team", (q) => q.eq("team", team)).take(10))]; for (const r of l) await ctx.db.delete(r._id); return l.length; }],
};
