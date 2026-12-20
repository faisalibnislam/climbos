// Social posts from Influaincer. We keep a short-lived copy to show; writing, approving and publishing happen there.
import { v } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc } from "./_generated/dataModel";
import { internalAction, internalMutation, internalQuery, type MutationCtx, type QueryCtx } from "./_generated/server";
import { caller, limit } from "./access";
import { happen } from "./happenings";
import { checkUrl } from "./hooks";
import { DAY, fail, HOUR, text } from "./lib";
import { PartnerError } from "./partner/http";
import * as influaincer from "./partner/influaincer";
import type { Account, Post, Result } from "./partner/influaincer";
import { enter, hurry, job, linkOf, stateOf, told } from "./partners";

const who = { token: v.string(), team: v.id("teams") }, reader = { token: v.string(), team: v.union(v.id("teams"), v.null()) };
const orNull = v.union(v.number(), v.null());
const post = v.object({
  id: v.string(), idea: v.string(), status: v.string(), at: orNull, notes: v.array(v.string()),
  versions: v.array(v.object({ id: v.string(), network: v.string(), status: v.string(), text: v.string(), link: v.optional(v.string()), at: orNull, publishedAt: orNull, problem: v.optional(v.string()) })),
});
const result = v.object({ id: v.string(), network: v.string(), seen: orNull, reach: orNull, engagement: orNull, clicks: orNull });
const BACK = 30 * DAY, AHEAD = 90 * DAY;

/** 30 days back and 90 ahead, a page at a time. Results are read for a few posts each time, so a small plan's limit is never used up. */
export const sync = internalAction({
  args: { team: v.id("teams"), cursor: v.optional(v.string()), began: v.optional(v.number()) },
  handler: async (ctx, a): Promise<null> => {
    await job(ctx, a.team, "influaincer", async (door) => {
      const began = a.began ?? Date.now();
      if (!a.cursor) await ctx.runMutation(internal.social.keepAccounts, { team: a.team, accounts: JSON.stringify(await influaincer.accounts(door)) });
      const page = await influaincer.posts(door, { from: began - BACK, to: began + AHEAD, cursor: a.cursor });
      await ctx.runMutation(internal.social.keep, { team: a.team, list: page.items, began });
      if (page.next) return void (await ctx.scheduler.runAfter(1000, internal.social.sync, { team: a.team, cursor: page.next, began }));
      const due: string[] = await ctx.runMutation(internal.social.finish, { team: a.team, began });
      for (const id of due) {
        const list = await influaincer.results(door, id).catch((e) => { if (e instanceof PartnerError && (e.code === "missing" || e.code === "busy")) return null; throw e; });
        if (list) await ctx.runMutation(internal.social.keepResults, { team: a.team, post: id, list });
      }
    });
    return null;
  },
});
export const keepAccounts = internalMutation({ args: { team: v.id("teams"), accounts: v.string() }, handler: async (ctx, a) => { const l = await linkOf(ctx, a.team, "influaincer"), s = l && (await stateOf(ctx, l._id)); if (s) await ctx.db.patch(s._id, { accounts: a.accounts }); } });
const of = async (ctx: QueryCtx | MutationCtx, team: Doc<"teams">["_id"], id: string) => await ctx.db.query("posts").withIndex("by_post", (q) => q.eq("team", team).eq("post", id)).unique();
export const keep = internalMutation({
  args: { team: v.id("teams"), list: v.array(post), began: v.number() },
  handler: async (ctx, a) => {
    const l = await linkOf(ctx, a.team, "influaincer");
    if (!l) return;
    for (const p of a.list) {
      const old = await of(ctx, a.team, p.id), row = { status: p.status, at: p.at ?? 0, body: JSON.stringify(p), readAt: Math.max(a.began, old?.readAt ?? 0) };
      if (old) await ctx.db.patch(old._id, row); else await ctx.db.insert("posts", { team: a.team, post: p.id, ...row });
      // Only what went out since we were connected is news.
      for (const x of p.versions) if (x.status === "published" && x.publishedAt && x.publishedAt >= l.createdAt) await happen(ctx, a.team, { kind: "post.published", title: `Published on ${x.network}: ${p.idea}`, key: `post:${x.id}`, about: p.id, at: x.publishedAt, data: { post: p.id, network: x.network, ...(x.link ? { link: x.link } : {}) } });
    }
  },
});
/** Throws away what Influaincer no longer has, or what is too old to show, and answers which posts need their numbers read again. */
export const finish = internalMutation({
  args: { team: v.id("teams"), began: v.number() },
  handler: async (ctx, a) => {
    for (const p of await ctx.db.query("posts").withIndex("by_read", (q) => q.eq("team", a.team).lt("readAt", a.began)).take(300)) await ctx.db.delete(p._id);
    const l = await linkOf(ctx, a.team, "influaincer"), s = l && (await stateOf(ctx, l._id));
    if (s) await ctx.db.patch(s._id, { readAt: Date.now() });
    const recent = await ctx.db.query("posts").withIndex("by_team", (q) => q.eq("team", a.team).gte("at", a.began - BACK).lte("at", Date.now())).order("desc").take(200);
    return recent.filter((p) => (JSON.parse(p.body) as Post).versions.some((x) => x.status === "published") && (p.resultsAt ?? 0) < Date.now() - 6 * HOUR).sort((x, y) => (x.resultsAt ?? 0) - (y.resultsAt ?? 0)).slice(0, 10).map((p) => p.post);
  },
});
/** After disconnecting. The posts themselves are in Influaincer. */
export const clear = internalMutation({ args: { team: v.id("teams") }, handler: async (ctx, { team }) => { if (await linkOf(ctx, team, "influaincer")) return; const l = await ctx.db.query("posts").withIndex("by_team", (q) => q.eq("team", team)).take(100); for (const p of l) await ctx.db.delete(p._id); if (l.length === 100) await ctx.scheduler.runAfter(0, internal.social.clear, { team }); } });
export const keepResults = internalMutation({ args: { team: v.id("teams"), post: v.string(), list: v.array(result) }, handler: async (ctx, a) => { const p = await of(ctx, a.team, a.post); if (p) await ctx.db.patch(p._id, { results: JSON.stringify(a.list), resultsAt: Date.now() }); } });

const shown = (p: Doc<"posts">) => ({ ...(JSON.parse(p.body) as Post), results: p.results ? (JSON.parse(p.results) as Result[]) : [], resultsAt: p.resultsAt ?? null });
export const accounts = internalQuery({
  args: reader,
  handler: async (ctx, a) => { const { team } = await caller(ctx, a.token, a.team, "crm:read"), l = await linkOf(ctx, team._id, "influaincer"), s = l && (await stateOf(ctx, l._id)); return { connected: Boolean(l), accounts: JSON.parse(s?.accounts ?? "[]") as Account[], readAt: s?.readAt ?? null }; },
});
/** Posts planned between two moments, from 30 days back to 90 ahead. A number that is null wasn't given by the network. */
export const list = internalQuery({
  args: { ...reader, from: v.optional(v.number()), to: v.optional(v.number()), status: v.optional(v.string()) },
  handler: async (ctx, a) => {
    const { team } = await caller(ctx, a.token, a.team, "crm:read"), l = await ctx.db.query("posts").withIndex("by_team", (q) => q.eq("team", team._id).gte("at", a.from ?? 0).lte("at", a.to ?? Number.MAX_SAFE_INTEGER)).take(501);
    return { items: l.slice(0, 500).filter((p) => !a.status || p.status === a.status).map(shown), more: l.length > 500 };
  },
});

/** Puts a post in Influaincer's approval queue. Someone approves it there before it goes out: its API can't approve what came in through it. */
export const plan = internalAction({
  args: { ...who, idea: v.string(), /** The next free time when left out. */ at: v.optional(v.number()), versions: v.array(v.object({ network: v.string(), text: v.string(), hashtags: v.optional(v.array(v.string())) })), picture: v.optional(v.string()) },
  handler: async (ctx, a): Promise<Post> => {
    const { team, door } = await enter(ctx, a, "influaincer", "write"), idea = text(a.idea, "What the post is about", 1000), now = Date.now();
    if (!a.versions.length || a.versions.length > 20) fail("invalid", "Choose at least one network.");
    if (new Set(a.versions.map((x) => x.network)).size !== a.versions.length) fail("invalid", "Write one text for each network.");
    if (a.at !== undefined && (a.at < now + 2 * 60_000 || a.at > now + 400 * DAY)) fail("invalid", "Choose a time from a few minutes from now to 400 days ahead.");
    const versions = a.versions.map((x) => ({ network: text(x.network, "The network", 40), text: text(x.text, "The text", 10_000), ...(x.hashtags?.length ? { hashtags: x.hashtags.slice(0, 30).map((h) => h.replace(/^#/, "").trim().slice(0, 100)).filter(Boolean) } : {}) }));
    await ctx.runMutation(internal.social.planning, { team });
    const p = await influaincer.plan(door, { idea, at: a.at, versions, ...(a.picture ? { picture: checkUrl(a.picture) } : {}) }).catch((e) => {
      if (e instanceof PartnerError && (e.code === "offline" || e.code === "server")) fail("partner_offline", "Influaincer didn’t answer, so the post may be there already. Look there before you try again.");
      return told<Post>(Promise.reject(e));
    });
    await ctx.runMutation(internal.social.keep, { team, list: [p], began: now });
    return p;
  },
});
export const planning = internalMutation({ args: { team: v.id("teams") }, handler: async (ctx, { team }) => { await limit(ctx, `social:${team}`, 60, HOUR); const l = await linkOf(ctx, team, "influaincer"); if (l) await hurry(ctx, l._id); } });
