// Profile pictures of people. Anyone changes their own; a team's owner and admins change anyone's in that team.
// The web server checks and redraws each picture as a 256-pixel WebP before it is stored. Only that server calls these.
import { v } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import { internalMutation, internalQuery, type MutationCtx, type QueryCtx } from "./_generated/server";
import { atLeast, member, membership, note, person } from "./access";
import { fail } from "./lib";

/** Where the browser finds the picture. The route checks who asks; `v` changes with the picture, so it may be kept. */
export const pictureOf = (u: Doc<"users">) => (u.picture ? `/api/pictures/${u._id}?v=${u.picture.slice(-10)}` : null);

/** Whoever may change this person's picture: they themselves, or an owner or admin of a team they are in. */
async function mayChange(ctx: QueryCtx | MutationCtx, token: string, team: Id<"teams"> | undefined, user: Id<"users">) {
  const found = await person(ctx, token);
  if (found.user._id === user) return found;
  if (!team) fail("forbidden", "You can only change your own picture.");
  const admin = await member(ctx, token, team, "admin"), them = await membership(ctx, user, team);
  if (!them) fail("not_found", "That person isn’t in the team.");
  if (admin.role !== "owner" && atLeast(them.role, admin.role)) fail("forbidden", "Only the team’s owner can change an admin’s picture.");
  return admin;
}

const target = { token: v.string(), team: v.optional(v.id("teams")), user: v.id("users") };

export const uploadUrl = internalMutation({
  args: target,
  handler: async (ctx, args) => { await mayChange(ctx, args.token, args.team, args.user); return await ctx.storage.generateUploadUrl(); },
});

/** Sets or removes the picture. The old file is deleted. */
export const set = internalMutation({
  args: { ...target, picture: v.union(v.id("_storage"), v.null()) },
  handler: async (ctx, args) => {
    const me = await mayChange(ctx, args.token, args.team, args.user), them = await ctx.db.get(args.user);
    if (!them) fail("not_found", "That person doesn’t exist.");
    if (args.picture) {
      const file = await ctx.db.system.get(args.picture);
      if (!file || (file.contentType !== undefined && file.contentType !== "image/webp") || file.size > 200_000) fail("invalid", "Use a PNG, JPEG or WebP picture.");
    }
    if (them.picture && them.picture !== args.picture) await ctx.storage.delete(them.picture);
    await ctx.db.patch(them._id, { picture: args.picture ?? undefined });
    if (me.user._id !== them._id) await note(ctx, `${args.picture ? "Changed" : "Removed"} the profile picture of ${them.email}`, { team: args.team, user: me.user._id });
  },
});

/** The file behind a picture, for someone who shares a team with the person, or for climbOS staff. */
export const file = internalQuery({
  args: { token: v.string(), user: v.id("users") },
  handler: async (ctx, args) => {
    const { user: me } = await person(ctx, args.token), them = await ctx.db.get(args.user);
    if (!them?.picture) return null;
    if (me._id !== them._id && !me.staff && !(await together(ctx, me._id, them._id))) return null;
    return await ctx.storage.getUrl(them.picture);
  },
});
async function together(ctx: QueryCtx, a: Id<"users">, b: Id<"users">) {
  for (const m of await ctx.db.query("members").withIndex("by_user", (q) => q.eq("user", a)).take(100)) if (await membership(ctx, b, m.team)) return true;
  return false;
}

// The team's own picture. Owners and admins change it. Teammates see it in the sidebar and team menu.
export const teamUploadUrl = internalMutation({
  args: { token: v.string(), team: v.id("teams") },
  handler: async (ctx, args) => { await member(ctx, args.token, args.team, "admin"); return await ctx.storage.generateUploadUrl(); },
});

/** Sets or removes the team's picture. The old file is deleted. */
export const setTeam = internalMutation({
  args: { token: v.string(), team: v.id("teams"), picture: v.union(v.id("_storage"), v.null()) },
  handler: async (ctx, args) => {
    const me = await member(ctx, args.token, args.team, "admin"), team = await ctx.db.get(args.team);
    if (!team || team.deletedAt) fail("not_found", "That team doesn’t exist.");
    if (args.picture) {
      const file = await ctx.db.system.get(args.picture);
      if (!file || (file.contentType !== undefined && file.contentType !== "image/webp") || file.size > 200_000) fail("invalid", "Use a PNG, JPEG or WebP picture.");
    }
    if (team.picture && team.picture !== args.picture) await ctx.storage.delete(team.picture);
    await ctx.db.patch(team._id, { picture: args.picture ?? undefined, updatedAt: Date.now() });
    await note(ctx, `${args.picture ? "Changed" : "Removed"} the team picture`, { team: team._id, user: me.user._id });
  },
});

/** The address of what stands for a team in the app: its picture, else its white-label logo, else nothing (initials). */
export async function teamFace(ctx: QueryCtx | MutationCtx, team: Doc<"teams">) {
  const id = team.picture ?? team.branding?.logo;
  return id ? await ctx.storage.getUrl(id) : null;
}
