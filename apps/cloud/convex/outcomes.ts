// Real results people add to a report, and how often the simulated readers pointed the same way.
// Rates are kept and listed beside the readers' grade. They are never turned into a forecast.
import { v } from "convex/values";
import { internal } from "./_generated/api";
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
    return await ctx.db.insert("outcomes", { team: team._id, run: run._id, measure: args.measure, ...(rate ? { value: args.value } : {}), ...(args.measure === "winner" ? { winnerSide: args.winnerSide, pair: run.pair } : {}), note, by: user._id, at: Date.now() });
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
  returns: v.object({
    outcomes: v.array(v.object({ id: v.string(), measure, value: v.union(v.number(), v.null()), winnerSide: v.union(v.number(), v.null()), note: v.string(), at: v.number(), by: v.id("users"), mine: v.boolean() })),
    grade: v.union(v.number(), v.null()), pair: v.union(v.string(), v.null()), side: v.union(v.number(), v.null()),
    /** An admin may remove anyone's result; others only their own. */ canRemoveAny: v.boolean(),
  }),
  handler: async (ctx, args) => {
    const { team, user, role } = await member(ctx, args.token, args.team, "viewer"), run = await runOf(ctx, team._id, args.uuid);
    const rows = await ctx.db.query("outcomes").withIndex("by_run", (q) => q.eq("run", run._id)).take(MOST);
    return { outcomes: rows.map((o) => ({ ...shape(o), mine: o.by === user._id })), grade: run.score ?? null, pair: run.pair ?? null, side: run.side ?? null, canRemoveAny: atLeast(role, "admin") };
  },
});

/** How often the readers' preferred side was the side that really won. Null until there are enough compared tests. */
export const score = internalQuery({
  args: { token: v.string(), team: v.id("teams") },
  returns: v.union(v.null(), v.object({ pairs: v.number(), agreed: v.number() })),
  handler: async (ctx, args) => {
    await member(ctx, args.token, args.team, "viewer");
    // Newest winners first. Each compared test counts once, by its newest winner.
    const rows = (await ctx.db.query("outcomes").withIndex("by_team_measure", (q) => q.eq("team", args.team).eq("measure", "winner")).order("desc").take(MOST_PAIRS)).filter((o) => o.winnerSide !== undefined);
    // The pair is stored on the outcome. Only older rows without it load their run.
    const latest = new Map<string, number>();
    for (const o of rows) {
      const pair = o.pair ?? (await ctx.db.get(o.run))?.pair;
      if (pair && !latest.has(pair)) latest.set(pair, o.winnerSide!);
    }
    const pairs = [...latest.keys()], sides = await Promise.all(pairs.map((pair) => ctx.db.query("runs").withIndex("by_pair", (q) => q.eq("pair", pair)).take(4)));
    let counted = 0, agreed = 0;
    pairs.forEach((pair, n) => {
      const graded = sides[n]!.filter((s) => !s.deletedAt && s.team === args.team && s.side !== undefined && s.score !== undefined);
      if (graded.length !== 2 || graded[0]!.score === graded[1]!.score) return; // no grades, or no preference
      counted++;
      if (graded.reduce((a, b) => (b.score! > a.score! ? b : a)).side === latest.get(pair)) agreed++;
    });
    return counted < LEAST_PAIRS ? null : { pairs: counted, agreed };
  },
});

const PAIR_PAGE = 20;
/**
 * One-off: older winner results get the `pair` of their run, so the score stops loading runs. Safe to run again.
 * On production: `npx convex run outcomes:pairs '{"cursor":null,"size":20}' --prod`
 */
export const pairs = internalMutation({
  args: { cursor: v.union(v.string(), v.null()), size: v.optional(v.number()) },
  handler: async (ctx, { cursor, size }) => {
    try {
      // Each row loads its run, whose body can be 700 KB, so pages are small.
      const page = await ctx.db.query("outcomes").paginate({ cursor, numItems: size ?? PAIR_PAGE });
      for (const o of page.page) {
        if (o.measure !== "winner" || o.pair !== undefined) continue;
        const pair = (await ctx.db.get(o.run))?.pair;
        if (pair) await ctx.db.patch(o._id, { pair });
      }
      if (!page.isDone) await ctx.scheduler.runAfter(0, internal.outcomes.pairs, { cursor: page.continueCursor, size });
    } catch (e) {
      console.error(`outcomes:pairs stopped at cursor ${JSON.stringify(cursor)}. Resume with: npx convex run outcomes:pairs '{"cursor":${JSON.stringify(cursor)},"size":1}' --prod`, e);
      throw e;
    }
  },
});
