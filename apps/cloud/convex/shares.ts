// Links anyone can open. The token is the only key, so it is long and random.
import { v } from "convex/values";
import type { Doc } from "./_generated/dataModel";
import { internalMutation, internalQuery, type QueryCtx } from "./_generated/server";
import { caller } from "./access";
import { fail, randomToken } from "./lib";
import { imageUrl, whole } from "./runs";

const teamArg = v.union(v.id("teams"), v.null());

export const create = internalMutation({
  args: { token: v.string(), team: teamArg, uuid: v.string() },
  handler: async (ctx, args) => {
    const { team, user } = await caller(ctx, args.token, args.team, "runs:write");
    const run = await ctx.db.query("runs").withIndex("by_uuid", (q) => q.eq("uuid", args.uuid)).unique();
    if (!run || run.team !== team._id || run.deletedAt) fail("not_found", "That test doesn’t exist.");
    if (run.status !== "finished") fail("invalid", "Share the report when the test has finished.");
    const old = await ctx.db.query("shares").withIndex("by_run", (q) => q.eq("run", run._id)).first();
    const share = old?.token ?? randomToken(24);
    if (!old) await ctx.db.insert("shares", { team: team._id, run: run._id, token: share, by: user?._id, createdAt: Date.now() });
    return { share, host: team.domain?.verified ? team.domain.host : null };
  },
});
export const remove = internalMutation({
  args: { token: v.string(), team: teamArg, uuid: v.string() },
  handler: async (ctx, args) => {
    const { team } = await caller(ctx, args.token, args.team, "runs:write");
    const run = await ctx.db.query("runs").withIndex("by_uuid", (q) => q.eq("uuid", args.uuid)).unique();
    if (!run || run.team !== team._id) return;
    for (const s of await ctx.db.query("shares").withIndex("by_run", (q) => q.eq("run", run._id)).take(20)) await ctx.db.delete(s._id);
  },
});
export const of = internalQuery({
  args: { token: v.string(), team: teamArg, uuid: v.string() },
  handler: async (ctx, args) => {
    const { team } = await caller(ctx, args.token, args.team, "runs:read");
    const run = await ctx.db.query("runs").withIndex("by_uuid", (q) => q.eq("uuid", args.uuid)).unique();
    if (!run || run.team !== team._id) return null;
    const s = await ctx.db.query("shares").withIndex("by_run", (q) => q.eq("run", run._id)).first();
    return s ? { share: s.token, host: team.domain?.verified ? team.domain.host : null } : null;
  },
});

export async function brandOf(ctx: QueryCtx, team: Doc<"teams">) {
  const b = team.branding;
  return b?.on ? { company: b.company, color: b.color, website: b.website, footer: b.footer, logo: b.logo ? await ctx.storage.getUrl(b.logo) : null } : null;
}
async function open(ctx: QueryCtx, share: string, host: string | null) {
  const s = await ctx.db.query("shares").withIndex("by_token", (q) => q.eq("token", share)).unique();
  const run = s ? await ctx.db.get(s.run) : null, team = s ? await ctx.db.get(s.team) : null;
  // A team's own address shows that team's reports and nobody else's.
  if (!s || !run || run.deletedAt || !team || team.deletedAt || (host && (team.domain?.host !== host || !team.domain.verified))) return null;
  return { run, team };
}
export const view = internalQuery({
  args: { share: v.string(), host: v.union(v.string(), v.null()) },
  handler: async (ctx, args) => {
    const found = await open(ctx, args.share, args.host);
    if (!found) return null;
    // Readers of a link see the report, not what it cost or who runs the team.
    const { charged: _c, limit: _l, source: _s, ...report } = await whole(ctx, found.run);
    return { ...report, brand: await brandOf(ctx, found.team) };
  },
});
export const image = internalQuery({
  args: { share: v.string(), host: v.union(v.string(), v.null()), name: v.string() },
  handler: async (ctx, args) => {
    const found = await open(ctx, args.share, args.host);
    return found ? await imageUrl(ctx, found.run._id, args.name) : null;
  },
});
/** The team's branding, for exports and the API. */
export const brand = internalQuery({
  args: { token: v.string(), team: teamArg },
  handler: async (ctx, args) => await brandOf(ctx, (await caller(ctx, args.token, args.team, "branding:read")).team),
});
/** Whether an address belongs to a team. The web server asks before it answers for a host it doesn't know. */
export const host = internalQuery({
  args: { host: v.string() },
  handler: async (ctx, args) => {
    const rows = await ctx.db.query("teams").withIndex("by_domain", (q) => q.eq("domain.host", args.host)).take(5);
    return rows.some((t) => t.domain?.verified && !t.deletedAt);
  },
});
