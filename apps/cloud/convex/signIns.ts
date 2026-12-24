// Websites a person signed in to, so that visitors can start from there. What is kept is as good as their password, so it is
// sealed, belongs to one person in one team, is never sent back to a browser, and goes after 90 days.
import { v } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import { internalMutation, internalQuery, type MutationCtx, type QueryCtx } from "./_generated/server";
import { limit, member } from "./access";
import { DAY, fail, HOUR, seal, unseal } from "./lib";
import { isNamed } from "./namedRules";
import { payer } from "./teams";

export const KEPT = 90 * DAY;
const bound = (r: { team: Id<"teams">; user: Id<"users">; host: string }) => `${r.team}:${r.user}:${r.host}`;
const of = (ctx: QueryCtx | MutationCtx, team: Id<"teams">, user: Id<"users">, host: string) =>
  ctx.db.query("signIns").withIndex("by_team_user", (q) => q.eq("team", team).eq("user", user).eq("host", host)).unique();

export const list = internalQuery({
  args: { token: v.string(), team: v.id("teams") },
  handler: async (ctx, args) => {
    const { team, user } = await member(ctx, args.token, args.team, "viewer");
    const rows = await ctx.db.query("signIns").withIndex("by_team_user", (q) => q.eq("team", team._id).eq("user", user._id)).take(100);
    return rows.map((r) => ({ host: r.host, savedAt: r.savedAt }));
  },
});

/** Before a sign-in window opens on a climbOS server: whose it is. A window is a real browser there, so it's for people whose team can start a test. */
export const begin = internalMutation({
  args: { token: v.string(), team: v.id("teams") },
  handler: async (ctx, args) => {
    const { team, user } = await member(ctx, args.token, args.team);
    if ((await payer(ctx, team, user._id)) === "credit" && team.balance <= 0) fail("credit", "This team needs credits before visitors can start signed in.");
    await limit(ctx, `window:${user._id}`, 20, HOUR, "You’ve opened many sign-in windows. Try again in an hour.");
    return user._id as string;
  },
});

export const save = internalMutation({
  args: { token: v.string(), team: v.id("teams"), host: v.string(), state: v.string() },
  handler: async (ctx, args) => {
    const { team, user } = await member(ctx, args.token, args.team), who = { team: team._id, user: user._id, host: args.host };
    if (!args.host || args.host.length > 253 || isNamed(args.host)) fail("invalid", "That isn’t a web address.");
    if (args.state.length > 600_000) fail("invalid", "That website keeps too much data to save a sign-in.");
    const row = await of(ctx, team._id, user._id, args.host), kept = { sealed: await seal(args.state, bound(who)), savedAt: Date.now() };
    if (row) return void (await ctx.db.patch(row._id, kept));
    if ((await ctx.db.query("signIns").withIndex("by_team_user", (q) => q.eq("team", team._id).eq("user", user._id)).take(100)).length >= 100) fail("invalid", "Remove a saved sign-in first. You can keep 100.");
    await ctx.db.insert("signIns", { ...who, ...kept });
  },
});

export const remove = internalMutation({
  args: { token: v.string(), team: v.id("teams"), host: v.string() },
  handler: async (ctx, args) => {
    const { team, user } = await member(ctx, args.token, args.team, "viewer"), row = await of(ctx, team._id, user._id, args.host);
    if (row) await ctx.db.delete(row._id);
  },
});

export const has = async (ctx: MutationCtx, team: Id<"teams">, user: Id<"users">, host: string) => {
  const row = await of(ctx, team, user, host);
  return row !== null && row.savedAt > Date.now() - KEPT;
};
/** For the runner that plays the test. Null when the person has removed it since. */
export async function open(ctx: MutationCtx, run: Doc<"runs">): Promise<string | null> {
  if (!run.signedIn || !run.by || !(await has(ctx, run.team, run.by, run.host))) return null;
  const row = (await of(ctx, run.team, run.by, run.host))!;
  return await unseal(row.sealed, bound(row));
}
export async function forget(ctx: MutationCtx, team: Id<"teams">, user?: Id<"users">) {
  const rows = await ctx.db.query("signIns").withIndex("by_team_user", (q) => (user ? q.eq("team", team).eq("user", user) : q.eq("team", team))).take(user ? 100 : 1000);
  for (const r of rows) await ctx.db.delete(r._id);
  // Chats with the assistant go too: they're about the team's tests.
  const chats = user ? await ctx.db.query("chats").withIndex("by_user_team", (q) => q.eq("user", user).eq("team", team)).take(100) : await ctx.db.query("chats").withIndex("by_team", (q) => q.eq("team", team)).take(1000);
  for (const c of chats) await ctx.db.delete(c._id);
}
