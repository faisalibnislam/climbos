// Conversations with climbOS's assistant. Each belongs to one person in one team, and only they see it.
import { cut } from "./cut";
import { v } from "convex/values";
import { internalMutation, internalQuery, type MutationCtx, type QueryCtx } from "./_generated/server";
import { member } from "./access";
import { fail } from "./lib";

/** Keeps a person's 50 newest chats. Each is stored as one JSON text, under Convex's size limit. */
const MOST = 50, BIGGEST = 600_000;

async function own(ctx: QueryCtx | MutationCtx, token: string, team: string, id: string) {
  const { user, team: t } = await member(ctx, token, team as never), known = ctx.db.normalizeId("chats", id), chat = known && (await ctx.db.get(known));
  if (!chat || chat.user !== user._id || chat.team !== t._id) fail("not_found", "That chat doesn’t exist.");
  return chat;
}

export const list = internalQuery({
  args: { token: v.string(), team: v.id("teams") },
  handler: async (ctx, args) => {
    const { user, team } = await member(ctx, args.token, args.team);
    const rows = await ctx.db.query("chats").withIndex("by_user_team", (q) => q.eq("user", user._id).eq("team", team._id)).order("desc").take(MOST);
    return rows.map((c) => ({ id: c._id as string, title: c.title, updatedAt: c.updatedAt }));
  },
});
export const get = internalQuery({
  args: { token: v.string(), team: v.id("teams"), id: v.string() },
  handler: async (ctx, args) => {
    const c = await own(ctx, args.token, args.team, args.id);
    return { id: c._id as string, title: c.title, body: c.body, updatedAt: c.updatedAt };
  },
});
/** Makes a chat, or replaces its body. */
export const save = internalMutation({
  args: { token: v.string(), team: v.id("teams"), id: v.optional(v.string()), title: v.string(), body: v.string() },
  handler: async (ctx, args) => {
    if (args.body.length > BIGGEST) fail("invalid", "This chat is too long. Start a new one.");
    const title = cut(args.title.replace(/\s+/g, " ").trim(), 80) || "New chat", now = Date.now();
    if (args.id) { const c = await own(ctx, args.token, args.team, args.id); await ctx.db.patch(c._id, { title, body: args.body, updatedAt: now }); return c._id as string; }
    const { user, team } = await member(ctx, args.token, args.team);
    const rows = await ctx.db.query("chats").withIndex("by_user_team", (q) => q.eq("user", user._id).eq("team", team._id)).order("desc").take(MOST + 5);
    for (const old of rows.slice(MOST - 1)) await ctx.db.delete(old._id);
    return (await ctx.db.insert("chats", { user: user._id, team: team._id, title, body: args.body, updatedAt: now })) as string;
  },
});
/** Takes the waiting proposal out of a chat before it is carried out, so a second tab or a second click can't have it done twice. */
export const take = internalMutation({
  args: { token: v.string(), team: v.id("teams"), id: v.string(), /** The proposal the person answered. */ pending: v.string(), body: v.string() },
  handler: async (ctx, args) => {
    const c = await own(ctx, args.token, args.team, args.id), waiting = (JSON.parse(c.body) as { pending?: { id?: string } | null }).pending;
    if (waiting?.id !== args.pending) fail("taken", "That was answered already. Open the chat again to see it.");
    if (args.body.length > BIGGEST) fail("invalid", "This chat is too long. Start a new one.");
    await ctx.db.patch(c._id, { body: args.body, updatedAt: Date.now() });
  },
});
export const remove = internalMutation({
  args: { token: v.string(), team: v.id("teams"), id: v.string() },
  handler: async (ctx, args) => { const c = await own(ctx, args.token, args.team, args.id); await ctx.db.delete(c._id); },
});
