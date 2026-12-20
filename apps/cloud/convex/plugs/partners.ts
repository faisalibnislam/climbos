// What the connections to other products add to the parts everything shares: where they send news, when we ask for it, and what goes when a team is deleted.
import { internal } from "../_generated/api";
import { PRODUCTS, type Product } from "../partner/http";
import { door } from "../partners";
import type { Plug } from "./shared";

export const partnersPlug: Plug = {
  doors: (http) => { for (const p of Object.keys(PRODUCTS) as Product[]) http.route({ pathPrefix: `/in/${p}/`, method: "POST", handler: door(p) }); },
  clocks: (crons) => { crons.interval("ask other products for news", { minutes: 5 }, internal.partners.tick, {}); },
  erase: [
    async (ctx, team) => { const l = await ctx.db.query("posts").withIndex("by_team", (q) => q.eq("team", team)).take(100); for (const r of l) await ctx.db.delete(r._id); return l.length; },
    async (ctx, team) => { const l = await ctx.db.query("invoices").withIndex("by_team", (q) => q.eq("team", team)).take(300); for (const r of l) await ctx.db.delete(r._id); return l.length; },
    async (ctx, team) => { const l = await ctx.db.query("partnerStates").withIndex("by_team", (q) => q.eq("team", team)).take(50); for (const r of l) await ctx.db.delete(r._id); return l.length; },
  ],
};
