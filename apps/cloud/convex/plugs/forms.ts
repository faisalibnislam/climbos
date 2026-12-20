// What forms adds to the parts everything shares: what goes when a team is deleted. Its doors and its clock are with the connections, in partners.ts.
import type { Plug } from "./shared";

export const formsPlug: Plug = {
  doors: () => {}, clocks: () => {},
  erase: [
    // Answers can be long, so fewer at a time.
    async (ctx, team) => { const l = await ctx.db.query("answers").withIndex("by_team", (q) => q.eq("team", team)).take(40); for (const r of l) await ctx.db.delete(r._id); return l.length; },
    async (ctx, team) => { const l = await ctx.db.query("forms").withIndex("by_team", (q) => q.eq("team", team)).take(100); for (const r of l) await ctx.db.delete(r._id); return l.length; },
    async (ctx, team) => { const l = await ctx.db.query("meetings").withIndex("by_start", (q) => q.eq("team", team)).take(300); for (const r of l) await ctx.db.delete(r._id); return l.length; },
  ],
};
