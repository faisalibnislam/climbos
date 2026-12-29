// What people do with a finished test: ask a visitor, read it in another language. The web server makes the calls to Claude; here the answers are kept.
import { cut } from "./cut";
import { v } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import { internalMutation, internalQuery, type MutationCtx, type QueryCtx } from "./_generated/server";
import { caller, type Scope } from "./access";
import { fail, MINUTE, text as clean } from "./lib";
import { fitsText } from "./sizes";

/** Most questions to the whole group per report. */
export const MOST_ROUNDS = 20;
/** A held round that was neither kept nor let go (the server stopped mid-way) stops counting after this. */
const HELD = 30 * MINUTE;
const batchOk = (b: string) => /^[\w-]{8,64}$/.test(b);

const which = { token: v.string(), team: v.union(v.id("teams"), v.null()), uuid: v.string() };
async function finished(ctx: QueryCtx | MutationCtx, args: { token: string; team: Id<"teams"> | null; uuid: string }, scope: Scope) {
  const who = await caller(ctx, args.token, args.team, scope);
  const run = await ctx.db.query("runs").withIndex("by_uuid", (q) => q.eq("uuid", args.uuid)).unique();
  if (!run || run.team !== who.team._id || run.deletedAt) fail("not_found", "That test doesn’t exist.");
  return { ...who, run };
}

export const questions = internalQuery({
  args: which,
  handler: async (ctx, args) => {
    const { run } = await finished(ctx, args, "runs:read");
    return (await ctx.db.query("questions").withIndex("by_run", (q) => q.eq("run", run._id)).take(1000)).map((q) => ({ id: q._id as string, visit: q.visit, question: q.question, answer: q.answer, at: q.at, batch: q.batch ?? null }));
  },
});
export const answered = internalMutation({
  args: { ...which, visit: v.string(), question: v.string(), answer: v.string() },
  handler: async (ctx, args) => {
    const { run, user } = await finished(ctx, args, "runs:write");
    if (!/^V\d\d$/.test(args.visit)) fail("invalid", "That visitor isn’t in this test.");
    await ctx.db.insert("questions", { run: run._id, visit: args.visit, question: clean(args.question, "The question", 500), answer: cut(args.answer, 4000), by: user?._id, at: Date.now() });
  },
});

/** The rounds a report has had or holds: kept ones, ones held in the last half hour, and older answers kept before rounds were held. */
async function roundsOf(ctx: QueryCtx | MutationCtx, run: Id<"runs">, except?: string) {
  const now = Date.now(), held = (await ctx.db.query("askRounds").withIndex("by_run", (q) => q.eq("run", run)).take(200)).filter((r) => r.batch !== except);
  const counted = new Set(held.filter((r) => r.kept || r.at > now - HELD).map((r) => r.batch)), known = new Set(held.map((r) => r.batch));
  for (const q of await ctx.db.query("questions").withIndex("by_run", (q) => q.eq("run", run)).take(2000)) if (q.batch && q.batch !== except && !known.has(q.batch)) counted.add(q.batch);
  return counted.size;
}
const full = () => fail("invalid", `This report has had ${MOST_ROUNDS} questions to everyone, the most it can take.`);
const roundOf = async (ctx: QueryCtx | MutationCtx, run: Id<"runs">, batch: string): Promise<Doc<"askRounds"> | null> => await ctx.db.query("askRounds").withIndex("by_run", (q) => q.eq("run", run).eq("batch", batch)).unique();

/** Holds a round before Claude is asked, refusing once the report has had its rounds. Two at once can't both take the last one. */
export const holdRound = internalMutation({
  args: { ...which, batch: v.string() },
  handler: async (ctx, args) => {
    const { run, user } = await finished(ctx, args, "runs:write");
    if (!batchOk(args.batch)) fail("invalid", "That round can’t be held.");
    if (await roundOf(ctx, run._id, args.batch)) fail("invalid", "That round is already held.");
    if ((await roundsOf(ctx, run._id)) >= MOST_ROUNDS) full();
    await ctx.db.insert("askRounds", { run: run._id, batch: args.batch, kept: false, by: user?._id, at: Date.now() });
  },
});
/** Lets a held round go when nothing was spent on it. A kept round stays. */
export const releaseRound = internalMutation({
  args: { ...which, batch: v.string() },
  handler: async (ctx, args) => {
    const { run } = await finished(ctx, args, "runs:write"), r = await roundOf(ctx, run._id, args.batch);
    if (r && !r.kept) await ctx.db.delete(r._id);
  },
});

/**
 * One question put to the whole group: every answer under one batch, so they show together. Answers go into the round
 * held for them; without one, a round is taken here under the same limit. Sending the same batch again keeps only the
 * answers not kept yet, so a retry never takes another round. A bad answer is left out; the rest are kept.
 */
export const answeredMany = internalMutation({
  args: { ...which, question: v.string(), batch: v.string(), answers: v.array(v.object({ visit: v.string(), answer: v.string() })) },
  handler: async (ctx, args) => {
    const { run, user } = await finished(ctx, args, "runs:write"), question = clean(args.question, "The question", 500), at = Date.now();
    if (args.answers.length > 200 || !batchOk(args.batch)) fail("invalid", "Those answers can’t be kept.");
    const good = args.answers.filter((a) => /^V\d\d$/.test(a.visit));
    if (!good.length) fail("invalid", "That visitor isn’t in this test.");
    const round = await roundOf(ctx, run._id, args.batch);
    // A round held long ago stopped counting: it may only be kept if there is still room for it.
    if (!round || (!round.kept && round.at <= at - HELD)) { if ((await roundsOf(ctx, run._id, args.batch)) >= MOST_ROUNDS) full(); }
    if (round) await ctx.db.patch(round._id, { kept: true });
    else await ctx.db.insert("askRounds", { run: run._id, batch: args.batch, kept: true, by: user?._id, at });
    const already = new Set((await ctx.db.query("questions").withIndex("by_run", (q) => q.eq("run", run._id)).take(2000)).filter((q) => q.batch === args.batch).map((q) => q.visit));
    for (const a of good) {
      if (already.has(a.visit)) continue;
      already.add(a.visit);
      await ctx.db.insert("questions", { run: run._id, visit: a.visit, question, answer: cut(a.answer, 4000), by: user?._id, at, batch: args.batch });
    }
  },
});

export async function textOf(ctx: QueryCtx, run: Id<"runs">, key: string) {
  return (await ctx.db.query("texts").withIndex("by_run", (q) => q.eq("run", run).eq("key", key)).unique())?.body ?? null;
}
export const text = internalQuery({ args: { ...which, key: v.string() }, handler: async (ctx, args) => await textOf(ctx, (await finished(ctx, args, "runs:read")).run._id, args.key) });
export const keep = internalMutation({
  args: { ...which, key: v.string(), body: v.string() },
  handler: async (ctx, args) => {
    const { run } = await finished(ctx, args, "runs:write");
    if (!fitsText(args.body) || !/^[a-z]+(:[a-zA-Z-]{2,10})?$/.test(args.key)) fail("invalid", "That text can’t be kept.");
    const old = await ctx.db.query("texts").withIndex("by_run", (q) => q.eq("run", run._id).eq("key", args.key)).unique();
    if (old) await ctx.db.patch(old._id, { body: args.body, at: Date.now() });
    else await ctx.db.insert("texts", { run: run._id, key: args.key, body: args.body, at: Date.now() });
  },
});
/** The languages this report has been translated to. */
export const languages = internalQuery({
  args: which,
  handler: async (ctx, args) => {
    const { run } = await finished(ctx, args, "runs:read");
    return (await ctx.db.query("texts").withIndex("by_run", (q) => q.eq("run", run._id).gte("key", "language:").lt("key", "language;")).take(50)).map((t) => t.key.slice(9));
  },
});
