// Real results people add to a report, and how often the simulated readers pointed the same way.
// Rates are kept and listed beside the readers' grade. They are never turned into a forecast.
import { v } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import { internalMutation, internalQuery, type QueryCtx } from "./_generated/server";
import { atLeast, member } from "./access";
import { fail } from "./lib";

const measure = v.union(v.literal("openRate"), v.literal("clickRate"), v.literal("replyRate"), v.literal("conversionRate"), v.literal("winner"), v.literal("other"));
const NOTE_LENGTH = 300, MOST = 50, MOST_PAIRS = 1000;
/** Fewer compared tests than this say too little to show a score. */
export const LEAST_PAIRS = 5;

async function runOf(ctx: QueryCtx, team: Id<"teams">, uuid: string) {
  const run = await ctx.db.query("runs").withIndex("by_uuid", (q) => q.eq("uuid", uuid)).unique();
  if (!run || run.team !== team || run.deletedAt) fail("not_found", "That report doesn’t exist.");
  return run;
}
const shape = (o: Doc<"outcomes">) => ({ id: o._id as string, measure: o.measure, value: o.value ?? null, winnerSide: o.winnerSide ?? null, note: o.note, at: o.at, by: o.by });

/** Members and up add what really happened. */
export const add = internalMutation({
  args: { token: v.string(), team: v.id("teams"), uuid: v.string(), measure, value: v.optional(v.number()), winnerSide: v.optional(v.number()), note: v.string() },
  returns: v.id("outcomes"),
  handler: async (ctx, args) => {
    const { team, user } = await member(ctx, args.token, args.team), run = await runOf(ctx, team._id, args.uuid), note = args.note.trim().replace(/\s+/g, " ");
    if (note.length > NOTE_LENGTH) fail("invalid", `Keep the note under ${NOTE_LENGTH} characters.`);
    const rate = args.measure.endsWith("Rate");
    if (rate && (args.value === undefined || !Number.isFinite(args.value) || args.value < 0 || args.value > 100)) fail("invalid", "Give the rate as a number from 0 to 100.");
    if (args.measure === "other" && !note) fail("invalid", "Say what happened.");
    if (args.measure === "winner") {
      if (!run.pair) fail("invalid", "Only a comparison has a winner.");
      const sides = await ctx.db.query("runs").withIndex("by_pair", (q) => q.eq("pair", run.pair)).take(4);
      if (args.winnerSide === undefined || !sides.some((s) => s.side === args.winnerSide)) fail("invalid", "Choose which side won.");
    }
    if ((await ctx.db.query("outcomes").withIndex("by_run", (q) => q.eq("run", run._id)).take(MOST)).length >= MOST) fail("invalid", `A report keeps up to ${MOST} results. Remove an old one first.`);
    return await ctx.db.insert("outcomes", { team: team._id, run: run._id, measure: args.measure, ...(rate ? { value: args.value } : {}), ...(args.measure === "winner" ? { winnerSide: args.winnerSide } : {}), note, by: user._id, at: Date.now() });
  },
});

/** Whoever added a result, or an admin, takes it away. */
export const remove = internalMutation({
  args: { token: v.string(), team: v.id("teams"), id: v.string() },
  returns: v.null(),
  handler: async (ctx, args) => {
    const { team, user, role } = await member(ctx, args.token, args.team), id = ctx.db.normalizeId("outcomes", args.id), row = id && (await ctx.db.get(id));
    if (!row || row.team !== team._id) fail("not_found", "That result is gone.");
    if (row.by !== user._id && !atLeast(role, "admin")) fail("forbidden", "Only whoever added it, or an admin, can remove a result.");
    await ctx.db.delete(row._id);
    return null;
  },
});

/** A report's real results, with the grade the readers gave it beside them. Anyone in the team reads. */
export const forRun = internalQuery({
  args: { token: v.string(), team: v.id("teams"), uuid: v.string() },
  handler: async (ctx, args) => {
    const { team } = await member(ctx, args.token, args.team, "viewer"), run = await runOf(ctx, team._id, args.uuid);
    const rows = await ctx.db.query("outcomes").withIndex("by_run", (q) => q.eq("run", run._id)).take(MOST);
    return { outcomes: rows.map(shape), grade: run.score ?? null, pair: run.pair ?? null, side: run.side ?? null };
  },
});

/** How often the readers' preferred side was the side that really won. Null until there are enough compared tests. */
export const score = internalQuery({
  args: { token: v.string(), team: v.id("teams") },
  returns: v.union(v.null(), v.object({ pairs: v.number(), agreed: v.number() })),
  handler: async (ctx, args) => {
    await member(ctx, args.token, args.team, "viewer");
    const rows = (await ctx.db.query("outcomes").withIndex("by_team", (q) => q.eq("team", args.team)).take(MOST_PAIRS * 2)).filter((o) => o.measure === "winner" && o.winnerSide !== undefined);
    // Each compared test counts once: its latest winner.
    const latest = new Map<string, Doc<"outcomes">>(), grades = new Map<string, { side: number; score: number }[]>();
    for (const o of rows) {
      const run = await ctx.db.get(o.run);
      if (!run?.pair || run.deletedAt || run.team !== args.team) continue;
      const prior = latest.get(run.pair);
      if (!prior || prior.at <= o.at) latest.set(run.pair, o);
      if (!grades.has(run.pair)) {
        const sides = (await ctx.db.query("runs").withIndex("by_pair", (q) => q.eq("pair", run.pair)).take(4)).filter((s) => !s.deletedAt && s.team === args.team && s.side !== undefined && s.score !== undefined);
        grades.set(run.pair, sides.map((s) => ({ side: s.side!, score: s.score! })));
      }
    }
    let pairs = 0, agreed = 0;
    for (const [pair, o] of latest) {
      const sides = grades.get(pair) ?? [];
      if (sides.length !== 2 || sides[0]!.score === sides[1]!.score) continue; // no grades, or no preference
      pairs++;
      if (sides.reduce((a, b) => (b.score > a.score ? b : a)).side === o.winnerSide) agreed++;
    }
    return pairs < LEAST_PAIRS ? null : { pairs, agreed };
  },
});
