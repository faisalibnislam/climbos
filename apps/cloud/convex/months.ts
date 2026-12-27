// What climbOS's own Anthropic key spends in a calendar month, in micro-dollars.
// Every request to Claude counts here twice, when it starts and when it ends. If they all wrote one row, many tests at once would wait for each other, so each adds to one of a few
// rows by chance, and once a minute those go into the month's total. A request that read them all would wait as well, so with room to spare it trusts the total of the last minute.
import type { MutationCtx, QueryCtx } from "./_generated/server";
import { DOLLAR } from "./money";

type Ctx = QueryCtx | MutationCtx;
export const SLOTS = 8;
export const monthNow = () => new Date().toISOString().slice(0, 7);
/** Google's books beside Claude's, so that neither limit stops the other. */
export const listeningNow = () => `${monthNow()}:listening`;
/** What of Google's is only a guess, for requests that got no answer. */
export const guessedIn = (listening: string) => listening.replace(":listening", ":guessed");
const total = (ctx: Ctx, month: string) => ctx.db.query("months").withIndex("by_month", (q) => q.eq("month", month)).unique();
const parts = (ctx: Ctx, month: string) => ctx.db.query("monthParts").withIndex("by_month", (q) => q.eq("month", month)).take(SLOTS);

/** To the last request, or null when nothing was spent. */
export async function spentIn(ctx: Ctx, month: string) {
  const [row, since] = [await total(ctx, month), await parts(ctx, month)];
  if (!row && !since.length) return null;
  return { cost: since.reduce((n, p) => n + p.cost, row?.cost ?? 0), held: Math.max(0, since.reduce((n, p) => n + p.held, row?.held ?? 0)) };
}
/** Whether the last minute's total is far enough below `most` that what came since can't matter: a fifth of it, and more than climbOS could spend in a minute. */
export async function roomy(ctx: Ctx, month: string, most: number) {
  const row = await total(ctx, month);
  return row !== null && most - row.cost - row.held > Math.max(20 * DOLLAR, most / 5);
}
export async function addTo(ctx: MutationCtx, month: string, cost: number, held: number) {
  const slot = Math.floor(Math.random() * SLOTS), row = await ctx.db.query("monthParts").withIndex("by_month", (q) => q.eq("month", month).eq("slot", slot)).unique();
  // A part may hold less than nothing: a request can start in one and end in another.
  if (row) await ctx.db.patch(row._id, { cost: row.cost + cost, held: row.held + held }); else await ctx.db.insert("monthParts", { month, slot, cost, held });
}
/** Puts what came since into the totals. A request of last month can still end in this one, so every month with something new is added up. */
export async function addUp(ctx: MutationCtx) {
  for (const month of new Set((await ctx.db.query("monthParts").take(4 * SLOTS)).map((p) => p.month))) {
    const row = await total(ctx, month), sum = (await spentIn(ctx, month))!;
    if (row) await ctx.db.patch(row._id, sum); else await ctx.db.insert("months", { month, ...sum });
    for (const p of await parts(ctx, month)) await ctx.db.delete(p._id);
  }
}
