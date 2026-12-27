// What happened on each day, added up as it happens, so Admin never has to read every person, test or request.
// A day is several rows, and each thing is added to one of them by chance: many teams at once then don't wait for the same row.
import { v } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { internalMutation, type MutationCtx, type QueryCtx } from "./_generated/server";
import { DAY } from "./lib";
import { SERVER } from "./money";

const SLOTS = 8, /** What happened before there were totals. */ BEFORE = 99;
export const dayOf = (at: number) => new Date(at).toISOString().slice(0, 10);
const COUNTS = ["people", "teams", "tests", "orders", "paid", "refunded", "sold", "used", "cost", "server", "free", "calls"] as const;
type Count = (typeof COUNTS)[number];
export type Adds = Partial<Record<Count, number>> & { /** Which work a request was. */ job?: string };
const NONE = Object.fromEntries(COUNTS.map((k) => [k, 0])) as Record<Count, number>;

export async function tally(ctx: MutationCtx, add: Adds, at = Date.now(), slot = Math.floor(Math.random() * SLOTS)) {
  const day = dayOf(at), row = await ctx.db.query("days").withIndex("by_day", (q) => q.eq("day", day).eq("slot", slot)).unique(), was = row ?? NONE;
  const jobs = { ...row?.jobs }, next = Object.fromEntries(COUNTS.map((k) => [k, was[k] + (add[k] ?? 0)])) as Record<Count, number>;
  if (add.job) jobs[add.job] = { cost: (jobs[add.job]?.cost ?? 0) + (add.cost ?? 0), calls: (jobs[add.job]?.calls ?? 0) + (add.calls ?? 0) };
  if (row) await ctx.db.patch(row._id, { ...next, jobs }); else await ctx.db.insert("days", { day, slot, ...next, jobs });
}

/** A request to Claude: in the day's totals, and in what its team used that day and that month. */
export async function tallyCall(ctx: MutationCtx, u: Pick<Doc<"usage">, "team" | "cost" | "charge" | "customKey" | "house" | "lost" | "job" | "mac">) {
  // On a team's own key it costs climbOS nothing, and takes no credits.
  if (u.customKey) return;
  await tally(ctx, { used: u.charge, cost: u.cost, server: u.mac ? 0 : SERVER, free: u.house || u.lost ? u.cost : 0, calls: 1, job: u.job ?? "other" });
  const today = dayOf(Date.now());
  for (const period of [today, today.slice(0, 7)]) {
    const row = await ctx.db.query("spends").withIndex("by_team", (q) => q.eq("team", u.team).eq("period", period)).unique();
    if (row) await ctx.db.patch(row._id, { used: row.used + u.charge, cost: row.cost + u.cost, calls: row.calls + 1 });
    else await ctx.db.insert("spends", { team: u.team, period, used: u.charge, cost: u.cost, calls: 1 });
  }
}

/** Credits of a request that are given back: from then on climbOS paid for it. What it cost stays. */
export async function untally(ctx: MutationCtx, u: Pick<Doc<"usage">, "team" | "cost" | "charge" | "house" | "at">) {
  const day = dayOf(u.at);
  await tally(ctx, { used: -u.charge, free: u.house ? 0 : u.cost }, u.at);
  for (const period of [day, day.slice(0, 7)]) { const row = await spentBy(ctx, u.team, period); if (row) await ctx.db.patch(row._id, { used: row.used - u.charge }); }
}

/** Everything from `from` until before `to`, both days such as 2026-12-24. */
export async function between(ctx: QueryCtx | MutationCtx, from: string, to: string) {
  const sum = { ...NONE }, jobs: Record<string, { cost: number; calls: number }> = {};
  for (const r of await ctx.db.query("days").withIndex("by_day", (q) => q.gte("day", from).lt("day", to)).take(400 * (SLOTS + 1))) {
    for (const k of COUNTS) sum[k] += r[k];
    for (const [job, j] of Object.entries(r.jobs)) { const all = (jobs[job] ??= { cost: 0, calls: 0 }); all.cost += j.cost; all.calls += j.calls; }
  }
  return { ...sum, jobs };
}
export const spentBy = (ctx: QueryCtx | MutationCtx, team: Id<"teams">, period: string) => ctx.db.query("spends").withIndex("by_team", (q) => q.eq("team", team).eq("period", period)).unique();

const stage = v.union(v.literal("users"), v.literal("teams"), v.literal("runs"), v.literal("orders"), v.literal("usage"));
const ORDER = ["users", "teams", "runs", "orders", "usage"] as const, PAGE = { users: 500, teams: 500, runs: 200, orders: 500, usage: 1000 };
/** What of an order had gone back by then, in cents. The ledger's refs say how much in all, each time. */
async function refundedBy(ctx: MutationCtx, order: string, before: number) {
  const start = `polar:${order}:refund:`, rows = await ctx.db.query("ledger").withIndex("by_ref", (q) => q.gte("ref", start).lt("ref", `${start}\uffff`)).take(100);
  return Math.max(0, ...rows.filter((r) => r._creationTime < before).map((r) => Number(r.ref.slice(start.length)) || 0));
}
/**
 * Adds what happened before the totals began. Run by hand after the release that brings them: `npx convex run days:fill`.
 * Safe to run again: it starts by throwing away what it added the last time, and counts nothing the totals have seen themselves.
 */
export const fill = internalMutation({
  args: { stage: v.optional(stage), cursor: v.optional(v.union(v.string(), v.null())), before: v.optional(v.number()) },
  handler: async (ctx, args) => {
    let before = args.before;
    if (before === undefined) {
      const rows = await ctx.db.query("days").take(4000);
      for (const r of rows) if (r.slot === BEFORE) await ctx.db.delete(r._id);
      before = Math.min(Date.now(), ...rows.filter((r) => r.slot !== BEFORE).map((r) => r._creationTime));
    }
    const at = args.stage ?? "users", page = await ctx.db.query(at).paginate({ cursor: args.cursor ?? null, numItems: PAGE[at] }), days = new Map<string, Adds[]>();
    for (const row of page.page as (Doc<"users"> | Doc<"teams"> | Doc<"runs"> | Doc<"orders"> | Doc<"usage">)[]) {
      if (row._creationTime >= before) continue;
      const x = row as Doc<"usage"> & Doc<"orders"> & { createdAt?: number; date?: number }, when = x.createdAt ?? x.date ?? x.at;
      if (at === "usage" && x.customKey) continue;
      const add: Adds = at === "users" ? { people: 1 } : at === "teams" ? { teams: 1 } : at === "runs" ? { tests: 1 }
        : at === "orders" ? { orders: 1, paid: x.paid, refunded: await refundedBy(ctx, x.order, before), sold: x.credit }
        : { used: x.charge, cost: x.cost, server: x.mac ? 0 : SERVER, free: x.house || x.lost ? x.cost : 0, calls: 1, job: x.job ?? "other" };
      days.set(dayOf(when), [...(days.get(dayOf(when)) ?? []), add]);
    }
    // One write for each day and job of the page.
    for (const [day, adds] of days) {
      const byJob = new Map<string, Adds>();
      for (const a of adds) { const sum = byJob.get(a.job ?? "") ?? (a.job ? { job: a.job } : {}); for (const k of COUNTS) if (a[k]) sum[k] = (sum[k] ?? 0) + a[k]!; byJob.set(a.job ?? "", sum); }
      for (const a of byJob.values()) await tally(ctx, a, Date.parse(`${day}T12:00:00Z`), BEFORE);
    }
    const next = page.isDone ? ORDER[ORDER.indexOf(at) + 1] : at;
    if (next) await ctx.scheduler.runAfter(0, internal.days.fill, { stage: next, cursor: page.isDone ? null : page.continueCursor, before });
  },
});
/** The days a list of `n` days covers, and the `n` before them. The last one is today. */
export function spans(n: number) {
  const today = Date.now(), at = (ago: number) => dayOf(today - ago * DAY);
  return { now: [at(n - 1), at(-1)] as const, before: [at(2 * n - 1), at(n - 1)] as const };
}
