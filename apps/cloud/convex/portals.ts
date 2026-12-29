// A client portal: one page per folder that lists every report in it with a share link. Like a shared report, the
// token is the only key: it is long and random, and turning the portal off deletes it. Turning a report's own link
// off takes it off the portal too.
import { v } from "convex/values";
import type { Id } from "./_generated/dataModel";
import { internalMutation, internalQuery, type MutationCtx, type QueryCtx } from "./_generated/server";
import { budget, spend } from "./bodies";
import { member, note } from "./access";
import { fail, randomToken } from "./lib";
import { brandOf } from "./shares";
import { calledIn } from "./named";
import { outside } from "./names";

/** Reports a portal lists, newest first. */
const LISTED = 100;

async function folderIn(ctx: QueryCtx | MutationCtx, team: Id<"teams">, id: string) {
  const known = ctx.db.normalizeId("folders", id), f = known && (await ctx.db.get(known));
  if (!f || f.team !== team) fail("not_found", "That folder is gone.");
  return f;
}

/** The folder's portal, if it has one. */
export const of = internalQuery({
  args: { token: v.string(), team: v.id("teams"), folder: v.string() },
  handler: async (ctx, args) => {
    const { team } = await member(ctx, args.token, args.team, "viewer"), f = await folderIn(ctx, team._id, args.folder);
    const p = await ctx.db.query("portals").withIndex("by_folder", (q) => q.eq("folder", f._id)).first();
    return p ? { portal: p.token, host: team.domain?.verified ? team.domain.host : null, createdAt: p.createdAt } : null;
  },
});
export const create = internalMutation({
  args: { token: v.string(), team: v.id("teams"), folder: v.string() },
  handler: async (ctx, args) => {
    const { team, user } = await member(ctx, args.token, args.team, "member"), f = await folderIn(ctx, team._id, args.folder);
    const old = await ctx.db.query("portals").withIndex("by_folder", (q) => q.eq("folder", f._id)).first();
    const portal = old?.token ?? randomToken(24);
    if (!old) {
      await ctx.db.insert("portals", { team: team._id, folder: f._id, token: portal, by: user._id, createdAt: Date.now() });
      await note(ctx, `Opened a client page for ${f.name}`, { team: team._id, user: user._id });
    }
    return { portal, host: team.domain?.verified ? team.domain.host : null };
  },
});
/** Turns the page off. The old link stops working at once; a new one is different. */
export const revoke = internalMutation({
  args: { token: v.string(), team: v.id("teams"), folder: v.string() },
  handler: async (ctx, args) => {
    const { team, user } = await member(ctx, args.token, args.team, "member"), f = await folderIn(ctx, team._id, args.folder);
    for (const p of await ctx.db.query("portals").withIndex("by_folder", (q) => q.eq("folder", f._id)).take(10)) await ctx.db.delete(p._id);
    await note(ctx, `Turned off the client page for ${f.name}`, { team: team._id, user: user._id });
  },
});

/** The public page: the folder's name, the team's branding, and its shared reports. Nothing about cost or people. */
export const view = internalQuery({
  args: { portal: v.string(), host: v.union(v.string(), v.null()) },
  handler: async (ctx, args) => {
    const p = await ctx.db.query("portals").withIndex("by_token", (q) => q.eq("token", args.portal)).unique();
    const [team, folder] = p ? [await ctx.db.get(p.team), await ctx.db.get(p.folder)] : [null, null];
    // A team's own address shows that team's pages and nobody else's.
    if (!p || !team || team.deletedAt || !folder || folder.team !== team._id || (args.host && (team.domain?.host !== args.host || !team.domain.verified))) return null;
    // Newest first, however many tests the folder has: the page lists the latest shared reports.
    const reports = [];
    const room = budget(12_000_000);
    let looked = 0;
    for await (const r of ctx.db.query("runs").withIndex("by_folder", (q) => q.eq("folder", folder._id)).order("desc")) {
      if (reports.length >= LISTED || ++looked > 1000 || room.left <= 0) { room.more = true; break; }
      spend(room, r);
      if (r.deletedAt || r.team !== team._id || r.status !== "finished") continue;
      const s = (await ctx.db.query("shares").withIndex("by_run", (q) => q.eq("run", r._id)).take(20)).find((x) => !x.study);
      if (s) reports.push({ share: s.token, host: await calledIn(ctx, r.team, r.host), date: r.date, score: r.condition ? null : (r.score ?? null), headline: (await outside(ctx, r)).headline ?? "", quick: r.kind === "quick", /** On a saved copy of the website. */ copy: Boolean(r.copy), audience: r.audience?.name ?? null });
    }
    return { folder: folder.name, brand: await brandOf(ctx, team), reports, /** The folder has older tests that weren't looked at. */ more: room.more };
  },
});
