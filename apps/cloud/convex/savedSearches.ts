// Kept searches. Keeping one stores the filters Claude already made of it. When a test finishes, the free candidate
// search runs again on that test alone, and anything new rings the person's bell (and emails them, if they asked).
// Nothing here calls Claude: ranking the matches again is a person's choice on the search page, and is charged then.
import { cut } from "./cut";
import { v } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { internalMutation, internalQuery, type MutationCtx } from "./_generated/server";
import { limit, member, membership } from "./access";
import { fail, MINUTE } from "./lib";
import { button, letter, list as lines, p } from "./letters";
import { send } from "./mail";
import { find, planArgs, type PlanArgs, type Only } from "./search";
import { bodyOf } from "./bodies";
import { testCalled } from "./named";

/** Kept searches per person in a team, links remembered per search, and searches checked after one test. */
const MOST = 20, KNOWN = 500, CHECKED = 100;
const site = () => process.env.SITE_URL ?? "https://climbos.app";
const planOf = (s: Doc<"savedSearches">) => JSON.parse(s.plan) as PlanArgs;
const row = (s: Doc<"savedSearches">) => ({ id: s._id as string, query: s.query, plan: planOf(s), email: s.email, news: s.news ?? 0, lastAt: s.lastAt ?? null, createdAt: s.createdAt });

export const list = internalQuery({
  args: { token: v.string(), team: v.id("teams") },
  handler: async (ctx, args) => {
    const { team, user } = await member(ctx, args.token, args.team, "viewer");
    return (await ctx.db.query("savedSearches").withIndex("by_user", (q) => q.eq("user", user._id).eq("team", team._id)).take(MOST)).sort((a, b) => b.createdAt - a.createdAt).map(row);
  },
});

/** Keeps a search. What it finds today is remembered, so only later matches are news. */
export const save = internalMutation({
  args: { token: v.string(), team: v.id("teams"), query: v.string(), plan: v.object(planArgs), email: v.optional(v.boolean()) },
  handler: async (ctx, args) => {
    const { team, user } = await member(ctx, args.token, args.team, "viewer");
    await limit(ctx, `keepSearch:${user._id}`, 30, 10 * MINUTE, "That’s a lot of searches. Wait a few minutes.");
    const query = cut(args.query.replace(/\s+/g, " ").trim(), 300);
    if (query.length < 2) fail("invalid", "Type what you’re looking for.");
    const mine = await ctx.db.query("savedSearches").withIndex("by_user", (q) => q.eq("user", user._id).eq("team", team._id)).take(MOST);
    const same = mine.find((s) => s.query.toLowerCase() === query.toLowerCase());
    if (same) return same._id as string;
    if (mine.length >= MOST) fail("invalid", `You can keep ${MOST} searches. Remove one first.`);
    const now = (await find(ctx, team._id, args.plan)).items.map((i) => i.href);
    return (await ctx.db.insert("savedSearches", { team: team._id, user: user._id, query, plan: JSON.stringify(args.plan), known: [...new Set(now)].slice(0, KNOWN), email: args.email ?? false, createdAt: Date.now() })) as string;
  },
});

async function mine(ctx: MutationCtx, team: Id<"teams">, user: Id<"users">, id: string) {
  const known = ctx.db.normalizeId("savedSearches", id), s = known && (await ctx.db.get(known));
  if (!s || s.team !== team || s.user !== user) fail("not_found", "That search is gone.");
  return s;
}
export const change = internalMutation({
  args: { token: v.string(), team: v.id("teams"), id: v.string(), email: v.optional(v.boolean()), seen: v.optional(v.boolean()) },
  handler: async (ctx, args) => {
    const { team, user } = await member(ctx, args.token, args.team, "viewer"), s = await mine(ctx, team._id, user._id, args.id);
    await ctx.db.patch(s._id, { ...(args.email !== undefined ? { email: args.email } : {}), ...(args.seen ? { news: 0 } : {}) });
  },
});
export const remove = internalMutation({
  args: { token: v.string(), team: v.id("teams"), id: v.string() },
  handler: async (ctx, args) => {
    const { team, user } = await member(ctx, args.token, args.team, "viewer"), s = await mine(ctx, team._id, user._id, args.id);
    for (const n of await ctx.db.query("notifications").withIndex("by_user", (q) => q.eq("user", user._id).eq("team", team._id)).take(500)) if (n.search === s._id) await ctx.db.delete(n._id);
    await ctx.db.delete(s._id);
  },
});
/** A kept search's matches now, without Claude: the same candidates the search page ranks. */
export const results = internalQuery({
  args: { token: v.string(), team: v.id("teams"), id: v.string() },
  handler: async (ctx, args) => {
    const { team, user } = await member(ctx, args.token, args.team, "viewer"), known = ctx.db.normalizeId("savedSearches", args.id), s = known && (await ctx.db.get(known));
    if (!s || s.team !== team._id || s.user !== user._id) fail("not_found", "That search is gone.");
    const found = await find(ctx, team._id, planOf(s));
    return { ...row(s), items: found.items.slice(0, 60), scanned: found.scanned };
  },
});

/** Called when a test finishes: looks again with every kept search in the team, on that test alone. */
export async function afterFinish(ctx: MutationCtx, run: Doc<"runs">) {
  if (run.deletedAt || run.side) return;
  if (await ctx.db.query("savedSearches").withIndex("by_team", (q) => q.eq("team", run.team)).first()) await ctx.scheduler.runAfter(0, internal.savedSearches.check, { run: run._id });
}
export const check = internalMutation({
  args: { run: v.id("runs") },
  handler: async (ctx, args) => {
    const run = await ctx.db.get(args.run);
    if (!run || run.deletedAt || run.status !== "finished") return;
    const only: Only = { run, body: await bodyOf(ctx, run) };
    for (const s of await ctx.db.query("savedSearches").withIndex("by_team", (q) => q.eq("team", run.team)).take(CHECKED)) {
      const person = await ctx.db.get(s.user);
      if (!person || person.suspended || !(await membership(ctx, s.user, run.team))) continue;
      const fresh = (await find(ctx, run.team, planOf(s), only)).items.filter((i) => !s.known.includes(i.href));
      if (!fresh.length) continue;
      const now = Date.now();
      await ctx.db.patch(s._id, { known: [...fresh.map((i) => i.href), ...s.known].slice(0, KNOWN), news: (s.news ?? 0) + fresh.length, lastAt: now });
      await ctx.db.insert("notifications", { user: s.user, team: run.team, kind: "search", run: run._id, by: s.user, at: now, search: s._id, count: fresh.length });
      // What a competitor's site does wrong isn't mailed: the watch sends a note of its own.
      const own = fresh.filter((i) => !i.competitor), called = await testCalled(ctx, run);
      if (s.email && own.length) await send(ctx, person.email, `New results for “${cut(s.query, 80)}”`, `Your kept search found ${own.length === 1 ? "something new" : `${own.length} new things`} in the ${called} report:\n\n${own.slice(0, 8).map((i) => `- ${i.title}`).join("\n")}\n\nSee them: ${site()}/app/search?saved=${s._id}\n\nTo stop these emails, open the search and turn email off.`, { html: letter({ title: own.length === 1 ? "Your search found something new" : `Your search found ${own.length} new things`, art: "search", peek: own[0]!.title, body: p(`“${cut(s.query, 80)}” has new results in the ${called} report.`) + lines("", own.slice(0, 8).map((i) => ({ text: i.title }))) + button("See them", `${site()}/app/search?saved=${s._id}`), why: "To stop these emails, open the search and turn email off." }) });
    }
  },
});
