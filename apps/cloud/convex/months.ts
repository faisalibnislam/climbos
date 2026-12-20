// What climbOS's own Anthropic key spends in a calendar month, in micro-dollars.
import type { MutationCtx, QueryCtx } from "./_generated/server";

export const monthNow = () => new Date().toISOString().slice(0, 7);
export const spentIn = async (ctx: QueryCtx | MutationCtx, month: string) => await ctx.db.query("months").withIndex("by_month", (q) => q.eq("month", month)).unique();

export async function addTo(ctx: MutationCtx, month: string, cost: number, held: number) {
  const row = await spentIn(ctx, month);
  if (row) await ctx.db.patch(row._id, { cost: row.cost + cost, held: Math.max(0, row.held + held) });
  else await ctx.db.insert("months", { month, cost, held: Math.max(0, held) });
}
