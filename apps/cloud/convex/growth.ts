// The growth agent's ideas: changes to a website, each followed until a test has looked whether it worked, and drafts of segments, emails and automations (see growthPlan.ts).
// The web server asks Claude for the ideas; people decide, and only a test says how it went.
import { v } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import { internalMutation, internalQuery, type MutationCtx, type QueryCtx } from "./_generated/server";
import { caller } from "./access";
import { measuredOf } from "./growthPlan";
import type { Draft } from "./growthPlan";
import { fail, text } from "./lib";

const teamArg = v.union(v.id("teams"), v.null());
const idea = v.object({ problem: v.string(), title: v.string(), why: v.string(), change: v.string(), before: v.string(), after: v.string(), expect: v.string(), hit: v.number(), of: v.number() });

async function shape(ctx: QueryCtx, m: Doc<"moves">, sent?: Doc<"campaigns">[]) {
  const followed = m.kind && m.made ? await measuredOf(ctx, m, sent ?? []) : null;
  const check = m.check ? await ctx.db.query("runs").withIndex("by_uuid", (q) => q.eq("uuid", m.check!)).unique() : null;
  // A check that broke off says nothing, so the idea is back where it was.
  const broke = m.state === "measuring" && (!check || Boolean(check.deletedAt) || check.status === "failed" || check.status === "interrupted");
  return {
    id: m._id as string, kind: m.kind ?? ("website" as const), source: m.source ?? null, draft: m.draft ? (JSON.parse(m.draft) as Draft) : null, /** What was made from it, while it is there. */ made: followed && !followed.gone ? m.made! : null, /** It was made and deleted since. */ gone: followed?.gone ?? false, numbers: followed?.numbers ?? null,
    host: m.host, problem: m.problem, run: m.run, title: m.title, why: m.why, change: m.change, before: m.before, after: m.after, expect: m.expect, hit: m.hit, of: m.of,
    state: followed?.state ?? (broke ? ("approved" as const) : m.state), result: m.result ?? null, check: check && !check.deletedAt ? check.uuid : null, /** The last check didn't finish. */ broke, progress: m.state === "measuring" && check ? { done: check.done, of: check.visitors, paused: check.status === "paused" } : null, at: m.at, changed: m.changed,
  };
}
export const list = internalQuery({
  args: { token: v.string(), team: teamArg, host: v.optional(v.string()) },
  handler: async (ctx, { token, team: id, host }) => {
    const { team } = await caller(ctx, token, id, "runs:read"), crm = await caller(ctx, token, id, "crm:read").then(() => true, () => false);
    const rows = await ctx.db.query("moves").withIndex("by_site", (q) => (host === undefined ? q.eq("team", team._id) : q.eq("team", team._id).eq("host", host))).order("desc").take(300);
    // A key that may only read tests doesn't see drafts for the CRM.
    const mine = rows.filter((m) => crm || !m.kind), sent = mine.some((m) => m.made) ? await ctx.db.query("campaigns").withIndex("by_team", (q) => q.eq("team", team._id)).order("desc").take(200) : [];
    return await Promise.all(mine.map((m) => shape(ctx, m, sent)));
  },
});

/** Puts new ideas in place of the ones nobody has decided about. */
export const suggest = internalMutation({
  args: { token: v.string(), team: teamArg, host: v.string(), run: v.string(), ideas: v.array(idea) },
  handler: async (ctx, args) => {
    const { team } = await caller(ctx, args.token, args.team, "runs:write"), now = Date.now();
    if (args.ideas.length > 5) fail("invalid", "That is too many ideas at once.");
    const old = await ctx.db.query("moves").withIndex("by_site", (q) => q.eq("team", team._id).eq("host", args.host)).take(300);
    for (const m of old) if (m.state === "suggested") await ctx.db.delete(m._id);
    const busy = new Set(old.filter((m) => m.state === "approved" || m.state === "measuring").map((m) => m.problem));
    // The oldest finished ones make room, so a site never holds more than it can show.
    const over = old.filter((m) => m.state === "done" || m.state === "dismissed").sort((a, b) => a.changed - b.changed).slice(0, Math.max(0, old.length - 100));
    for (const m of over) await ctx.db.delete(m._id);
    for (const i of args.ideas) {
      const known = await ctx.db.query("problems").withIndex("by_key", (q) => q.eq("team", team._id).eq("key", i.problem)).unique();
      if (!known || known.host !== args.host || busy.has(i.problem)) continue;
      busy.add(i.problem);
      await ctx.db.insert("moves", { ...i, team: team._id, host: args.host, run: args.run, title: text(i.title, "The title", 200), why: i.why.slice(0, 2000), change: i.change.slice(0, 4000), before: i.before.slice(0, 1000), after: i.after.slice(0, 1000), expect: i.expect.slice(0, 1000), state: "suggested", at: now, changed: now });
    }
  },
});

async function own(ctx: MutationCtx, token: string, team: Id<"teams"> | null, id: string) {
  const who = await caller(ctx, token, team, "runs:write"), key = ctx.db.normalizeId("moves", id), m = key && (await ctx.db.get(key));
  if (!m || m.team !== who.team._id) fail("not_found", "That idea doesn’t exist any more.");
  if (m.kind) await caller(ctx, token, team, "crm:write");
  return { m, by: who.user?._id };
}
export const decide = internalMutation({
  args: { token: v.string(), team: teamArg, id: v.string(), to: v.union(v.literal("approved"), v.literal("dismissed"), v.literal("suggested")), /** The person's own words for the change. */ change: v.optional(v.string()), after: v.optional(v.string()) },
  handler: async (ctx, args) => {
    const { m, by } = await own(ctx, args.token, args.team, args.id);
    if (m.kind && args.to === "approved") fail("invalid", "Make the draft instead. That is the yes for this kind of idea.");
    if (m.kind && m.made && !(await measuredOf(ctx, m, [])).gone) fail("invalid", "This idea was made already. Change or delete what it made instead.");
    if (m.state === "measuring" && !(await shape(ctx, m)).broke) fail("invalid", "A test is measuring this now. Wait for it, or end the test first.");
    await ctx.db.patch(m._id, {
      state: args.to, by, changed: Date.now(), result: undefined, check: undefined, ...(m.kind ? { made: undefined, making: undefined } : {}),
      ...(args.change !== undefined ? { change: text(args.change, "The change", 4000) } : {}), ...(args.after !== undefined ? { after: args.after.trim().slice(0, 1000) } : {}),
    });
    return await shape(ctx, (await ctx.db.get(m._id))!);
  },
});
/** The change is live and this test looks at it. */
export const measuring = internalMutation({
  args: { token: v.string(), team: teamArg, id: v.string(), check: v.string() },
  handler: async (ctx, args) => {
    const { m, by } = await own(ctx, args.token, args.team, args.id), run = await ctx.db.query("runs").withIndex("by_uuid", (q) => q.eq("uuid", args.check)).unique();
    if (!run || run.team !== m.team || run.retest !== m.problem) fail("invalid", "That test doesn’t look at this problem.");
    await ctx.db.patch(m._id, { state: "measuring", check: args.check, by, changed: Date.now(), result: undefined });
  },
});

/** Called once when a test is finished, after its problems were noted. */
export async function note(ctx: MutationCtx, run: Doc<"runs">) {
  if (!run.retest) return;
  for (const m of await ctx.db.query("moves").withIndex("by_check", (q) => q.eq("check", run.uuid)).take(20)) {
    const p = await ctx.db.query("problems").withIndex("by_key", (q) => q.eq("team", m.team).eq("key", m.problem)).unique();
    const result = p && p.last === run.date && p.run === run.uuid ? "still" : p?.state === "fixed" && p.how === "measured" ? "fixed" : "unseen";
    await ctx.db.patch(m._id, { state: "done", result, changed: Date.now() });
  }
}
