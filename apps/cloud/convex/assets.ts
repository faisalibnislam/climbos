// Files people upload for a test (a PDF, a picture). Only the web server calls these, for a person, an API key or a connected app.
// A file is read back by the runner through `runs.asset`, never through a public link.
import { cut } from "./cut";
import { v } from "convex/values";
import { internal } from "./_generated/api";
import { internalMutation, internalQuery } from "./_generated/server";
import { caller, member } from "./access";
import { DAY, fail } from "./lib";
import { DOCS, EMAILS, FETCHED_MIMES, MAX_SIZE, MIMES, mimeOf, NOTES, UNKNOWN } from "./uploads";

export { MAX_SIZE, MIMES };
/** What the web server reads itself before a test starts. */
const READ_AT_START = [...EMAILS, ...DOCS, ...FETCHED_MIMES, "video/mp4", "video/quicktime"];

/** A place to send one file. Whoever may start a test: members and up, or a key or app with runs:write. */
export const uploadUrl = internalMutation({
  args: { token: v.string(), team: v.id("teams") },
  returns: v.string(),
  handler: async (ctx, args) => { await caller(ctx, args.token, args.team, "runs:write"); return await ctx.storage.generateUploadUrl(); },
});

/** Keeps an uploaded file for the team. It joins its test when the test starts. */
export const add = internalMutation({
  args: { token: v.string(), team: v.id("teams"), file: v.id("_storage"), name: v.string(), mime: v.string(), size: v.number() },
  returns: v.id("assets"),
  handler: async (ctx, args) => {
    // A key's upload is kept as the team owner's.
    const { team, user } = await caller(ctx, args.token, args.team, "runs:write");
    const stored = await ctx.db.system.get(args.file);
    const refuse = async (code: string, message: string): Promise<never> => { if (stored) await ctx.storage.delete(args.file); return fail(code, message); };
    if (!stored) fail("not_found", "That file didn’t arrive. Try again.");
    if (args.size > MAX_SIZE || stored.size > MAX_SIZE) await refuse("too_big", "Files can be 25 MB at most.");
    // An email file often arrives with no type or as octet-stream: its name says what it is.
    const mime = mimeOf(args.name, args.mime), sent = stored.contentType;
    if (sent && sent !== mime && !(UNKNOWN.includes(sent) && mimeOf(args.name, sent) === mime)) await refuse("invalid", "That file isn’t the kind it says it is.");
    if (!MIMES.includes(mime)) await refuse("invalid", "climbOS can’t read that kind of file.");
    return await ctx.db.insert("assets", { team: args.team, file: args.file, name: cut(args.name, 200), mime, size: stored.size, by: user?._id ?? team.owner, at: Date.now(), linked: false });
  },
});

/**
 * What the team's own uploads are called, for the ids asked about. An id of another team, or one that is gone, is left out.
 * Read while starting a test, so it asks what starting does.
 */
export const info = internalQuery({
  args: { token: v.string(), team: v.id("teams"), ids: v.array(v.string()) },
  returns: v.array(v.object({ id: v.string(), name: v.string(), mime: v.string(), size: v.number() })),
  handler: async (ctx, args) => {
    await caller(ctx, args.token, args.team, "runs:write");
    const found = [];
    for (const raw of new Set(args.ids.slice(0, 10))) {
      const id = ctx.db.normalizeId("assets", raw), row = id ? await ctx.db.get(id) : null;
      if (row && row.team === args.team) found.push({ id: row._id as string, name: row.name, mime: row.mime, size: row.size });
    }
    return found;
  },
});

/**
 * Links to the team's own email files (.eml or HTML), documents (PDF, PowerPoint, Word), pictures and videos, for the web server to read once when a test starts:
 * an email for its words, a document to see that it is one, a picture or a video for its size.
 * Whoever may start a test asks. Any other file, or another team's, is left out.
 */
export const sources = internalQuery({
  args: { token: v.string(), team: v.id("teams"), ids: v.array(v.string()) },
  returns: v.array(v.object({ id: v.string(), mime: v.string(), url: v.string() })),
  handler: async (ctx, args) => {
    await caller(ctx, args.token, args.team, "runs:write");
    const found = [];
    for (const raw of new Set(args.ids.slice(0, 10))) {
      const id = ctx.db.normalizeId("assets", raw), row = id ? await ctx.db.get(id) : null;
      if (!row || row.team !== args.team || !READ_AT_START.includes(row.mime)) continue;
      const url = await ctx.storage.getUrl(row.file);
      if (url) found.push({ id: row._id as string, mime: row.mime, url });
    }
    return found;
  },
});

/** Customer notes someone uploaded for Create visitors, for the web server to read once. Only their own files no test uses, and only text, CSV or PDF. */
export const evidence = internalQuery({
  args: { token: v.string(), team: v.id("teams"), ids: v.array(v.string()) },
  returns: v.array(v.object({ id: v.string(), name: v.string(), mime: v.string(), url: v.string() })),
  handler: async (ctx, args) => {
    const { user } = await member(ctx, args.token, args.team);
    const found = [];
    for (const raw of new Set(args.ids.slice(0, 10))) {
      const id = ctx.db.normalizeId("assets", raw), row = id ? await ctx.db.get(id) : null;
      if (!row || row.team !== args.team || row.by !== user._id || row.linked || !NOTES.includes(row.mime)) continue;
      const url = await ctx.storage.getUrl(row.file);
      if (url) found.push({ id: row._id as string, name: row.name, mime: row.mime, url });
    }
    return found;
  },
});

/** Deletes customer notes right after they were read. Only the caller's own notes files (text, CSV or PDF) that no test uses. Says how many went. */
export const drop = internalMutation({
  args: { token: v.string(), team: v.id("teams"), ids: v.array(v.string()) },
  returns: v.number(),
  handler: async (ctx, args) => {
    const { user } = await member(ctx, args.token, args.team);
    let gone = 0;
    for (const raw of new Set(args.ids.slice(0, 10))) {
      const id = ctx.db.normalizeId("assets", raw), row = id ? await ctx.db.get(id) : null;
      if (!row || row.team !== args.team || row.by !== user._id || row.linked || !NOTES.includes(row.mime)) continue;
      await ctx.storage.delete(row.file);
      await ctx.db.delete(row._id);
      gone++;
    }
    return gone;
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
