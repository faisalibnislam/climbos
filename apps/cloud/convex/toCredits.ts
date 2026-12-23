// Run once, right after credits go live (2026-12): tests and limits of teams that took no credit counted Claude's price. Now every test and limit counts credits.
// Run it with `npx convex run toCredits:begin`. A second run changes nothing.
import { v } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import { internal } from "./_generated/api";
import { internalMutation, type MutationCtx } from "./_generated/server";
import { charge, DOLLAR } from "./money";
import { payer } from "./teams";

/** Twice Claude's price, the servers' part, and room to spare, so nothing pauses that didn't before. */
const raised = (limit: number) => Math.min(500 * DOLLAR, Math.round(limit * 2.5));
const free = async (ctx: MutationCtx, team: Id<"teams">, by: Id<"users"> | undefined) => { const t = await ctx.db.get(team); return Boolean(t && (await payer(ctx, t, by)) !== "credit"); };
const steps = v.union(v.literal("teams"), v.literal("schedules"), v.literal("runs"));

export const begin = internalMutation({
  args: {},
  handler: async (ctx) => {
    const done = await ctx.db.query("limits").withIndex("by_key", (q) => q.eq("key", "once:toCredits")).unique();
    if (done) return "It has run already.";
    // Kept for good, so a second run finds it.
    await ctx.db.insert("limits", { key: "once:toCredits", count: 1, resetsAt: Number.MAX_SAFE_INTEGER });
    await ctx.scheduler.runAfter(0, internal.toCredits.page, { step: "teams", cursor: null, before: Date.now() + 1 });
    return "Started.";
  },
});
export const page = internalMutation({
  args: { step: steps, cursor: v.union(v.string(), v.null()), before: v.number() },
  handler: async (ctx, { step, cursor, before }) => {
    // Runs carry a body of up to a megabyte, so few are read at once.
    const got = await ctx.db.query(step).withIndex("by_creation_time", (q) => q.lte("_creationTime", before)).paginate({ cursor, numItems: step === "runs" ? 5 : 50 });
    for (const row of got.page) {
      if (step === "teams") {
        const t = row as Doc<"teams">;
        if (await free(ctx, t._id, t.owner)) await ctx.db.patch(t._id, { defaults: { ...t.defaults, spendLimit: raised(t.defaults.spendLimit) } });
      } else if (step === "schedules") {
        const s = row as Doc<"schedules">;
        if (await free(ctx, s.team, s.by)) await ctx.db.patch(s._id, { limit: raised(s.limit), ...(s.audiences ? { audiences: s.audiences.map((a) => ({ ...a, limit: raised(a.limit) })) } : {}) });
      } else {
        const r = row as Doc<"runs">, open = r.status === "queued" || r.status === "running" || r.status === "paused";
        if (r.cost && r.charged === r.cost) await ctx.db.patch(r._id, { charged: charge(r.cost), limit: raised(r.limit) });
        else if (open && !r.charged && !r.chat && (await free(ctx, r.team, r.by))) await ctx.db.patch(r._id, { limit: raised(r.limit) });
      }
    }
    const next = !got.isDone ? { step, cursor: got.continueCursor } : step === "teams" ? { step: "schedules" as const, cursor: null } : step === "schedules" ? { step: "runs" as const, cursor: null } : null;
    if (next) await ctx.scheduler.runAfter(0, internal.toCredits.page, { ...next, before });
  },
});
