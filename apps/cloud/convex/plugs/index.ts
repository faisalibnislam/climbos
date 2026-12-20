import type { Id } from "../_generated/dataModel";
import type { MutationCtx } from "../_generated/server";
import { crmPlug } from "./crm";
import { formsPlug } from "./forms";
import { campaignsPlug } from "./campaigns";
import { automationsPlug } from "./automations";
import { trafficPlug } from "./traffic";
import { partnersPlug } from "./partners";
import { homePlug } from "./home";
import type { Plug } from "./shared";

const shared: Plug["erase"] = [
  async (ctx, team) => { const l = await ctx.db.query("happenings").withIndex("by_team", (q) => q.eq("team", team)).take(300); for (const r of l) await ctx.db.delete(r._id); return l.length; },
  async (ctx, team) => { const l = await ctx.db.query("addresses").withIndex("by_email", (q) => q.eq("team", team)).take(300); for (const r of l) await ctx.db.delete(r._id); return l.length; },
  async (ctx, team) => { const l = [...(await ctx.db.query("crms").withIndex("by_team", (q) => q.eq("team", team)).take(10)), ...(await ctx.db.query("partners").withIndex("by_team", (q) => q.eq("team", team)).take(50)), ...(await ctx.db.query("views").withIndex("by_team", (q) => q.eq("team", team)).take(200))]; for (const r of l) await ctx.db.delete(r._id); return l.length; },
];
export const plugs: Plug[] = [crmPlug, formsPlug, campaignsPlug, automationsPlug, trafficPlug, partnersPlug, homePlug];
/** Deletes the next piece of a deleted team's platform data. False when nothing is left. */
export async function eraseNext(ctx: MutationCtx, team: Id<"teams">) {
  for (const erase of [...plugs.flatMap((p) => p.erase), ...shared]) if (await erase(ctx, team)) return true;
  return false;
}
