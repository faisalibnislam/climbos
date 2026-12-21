// What people do with a finished test: ask a visitor, read it in another language. The web server makes the calls to Claude; here the answers are kept.
import { v } from "convex/values";
import type { Id } from "./_generated/dataModel";
import { internalMutation, internalQuery, type MutationCtx, type QueryCtx } from "./_generated/server";
import { caller, type Scope } from "./access";
import { fail, text as clean } from "./lib";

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
    await ctx.db.insert("questions", { run: run._id, visit: args.visit, question: clean(args.question, "The question", 500), answer: args.answer.slice(0, 4000), by: user?._id, at: Date.now() });
  },
});

/** One question put to the whole group: every answer under one batch, so they show together. */
export const answeredMany = internalMutation({
  args: { ...which, question: v.string(), batch: v.string(), answers: v.array(v.object({ visit: v.string(), answer: v.string() })) },
  handler: async (ctx, args) => {
    const { run, user } = await finished(ctx, args, "runs:write"), question = clean(args.question, "The question", 500), at = Date.now();
    if (args.answers.length > 200 || !/^[\w-]{8,64}$/.test(args.batch)) fail("invalid", "Those answers can’t be kept.");
    for (const a of args.answers) {
      if (!/^V\d\d$/.test(a.visit)) fail("invalid", "That visitor isn’t in this test.");
      await ctx.db.insert("questions", { run: run._id, visit: a.visit, question, answer: a.answer.slice(0, 4000), by: user?._id, at, batch: args.batch });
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
    if (args.body.length > 900_000 || !/^[a-z]+(:[a-zA-Z-]{2,10})?$/.test(args.key)) fail("invalid", "That text can’t be kept.");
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
