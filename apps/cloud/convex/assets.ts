// Files people upload for a test (a PDF, a picture). Only the web server calls these.
// A file is read back by the runner through `runs.asset`, never through a public link.
import { v } from "convex/values";
import { internal } from "./_generated/api";
import { internalMutation } from "./_generated/server";
import { member } from "./access";
import { DAY, fail } from "./lib";

export const MAX_SIZE = 25 * 1024 * 1024;
export const MIMES = ["application/pdf", "image/png", "image/jpeg", "image/webp", "image/gif", "video/mp4", "video/quicktime", "message/rfc822", "text/html", "text/plain"];

/** A place to send one file. Members and up, like starting a test. */
export const uploadUrl = internalMutation({
  args: { token: v.string(), team: v.id("teams") },
  returns: v.string(),
  handler: async (ctx, args) => { await member(ctx, args.token, args.team); return await ctx.storage.generateUploadUrl(); },
});

/** Keeps an uploaded file for the team. It joins its test when the test starts. */
export const add = internalMutation({
  args: { token: v.string(), team: v.id("teams"), file: v.id("_storage"), name: v.string(), mime: v.string(), size: v.number() },
  returns: v.id("assets"),
  handler: async (ctx, args) => {
    const { user } = await member(ctx, args.token, args.team);
    const stored = await ctx.db.system.get(args.file);
    const refuse = async (code: string, message: string): Promise<never> => { if (stored) await ctx.storage.delete(args.file); return fail(code, message); };
    if (!stored) fail("not_found", "That file didn’t arrive. Try again.");
    if (args.size > MAX_SIZE || stored.size > MAX_SIZE) await refuse("too_big", "Files can be 25 MB at most.");
    if (stored.contentType && stored.contentType !== args.mime) await refuse("invalid", "That file isn’t the kind it says it is.");
    if (!MIMES.includes(args.mime)) await refuse("invalid", "climbOS can’t read that kind of file.");
    return await ctx.db.insert("assets", { team: args.team, file: args.file, name: args.name.slice(0, 200), mime: args.mime, size: stored.size, by: user._id, at: Date.now(), linked: false });
  },
});

/** Removes uploads no test took within a day. */
export const sweep = internalMutation({
  args: {},
  returns: v.null(),
  handler: async (ctx) => {
    const old = await ctx.db.query("assets").withIndex("by_linked_at", (q) => q.eq("linked", false).lt("at", Date.now() - DAY)).take(500);
    for (const a of old) { await ctx.storage.delete(a.file); await ctx.db.delete(a._id); }
    if (old.length === 500) await ctx.scheduler.runAfter(0, internal.assets.sweep, {});
    return null;
  },
});
