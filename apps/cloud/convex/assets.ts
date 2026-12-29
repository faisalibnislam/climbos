// Files people upload for a test (a PDF, a picture). Only the web server calls these, for a person, an API key or a connected app.
// A file is read back by the runner through `runs.asset`, never through a public link.
import { cut } from "./cut";
import { v } from "convex/values";
import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { internalMutation, internalQuery, type MutationCtx } from "./_generated/server";
import { caller, limit, member, person } from "./access";
import { DAY, fail, HOUR } from "./lib";
import { CLIPS, DOCS, EMAILS, FETCHED_MIMES, MATERIAL, MATERIAL_SIZE, MAX_SIZE, MIMES, mimeOf, MOST_MEDIA_FILES, NOTES, PREPARED, PREPARED_SIZE, UNKNOWN } from "./uploads";

export { MAX_SIZE, MIMES };
/** What the web server reads itself before a test starts. */
const READ_AT_START = [...EMAILS, ...DOCS, ...FETCHED_MIMES, "video/quicktime", MATERIAL, PREPARED, ...CLIPS];
/** The most files one question may name. An hour of film has more than any other test. */
const ASKED = MOST_MEDIA_FILES;
const CONFIRM = "Confirm first that you may test this work.", CONFIRM_THERE = "Before a chat app or another program may send a text, confirm once in climbOS, in New test, that you may test the works you add.", MANY = "That’s a lot of files in an hour. Wait a while, then go on.";

/** What a team may have uploaded that no test uses yet, until the daily round removes it. A film is 134 files and about 130 MB. What visitors of its website sent has limits of its own (askFiles.ts). */
const WAITING = { files: 1000, size: 5_000_000_000 }, WAITS = "Your team added many files that no test uses yet. Start those tests first, or wait a day.";
/** A place to send one file. Whoever may start a test: members and up, or a key or app with runs:write. */
export const uploadUrl = internalMutation({
  args: { token: v.string(), team: v.id("teams"), /** It is for one of the many small files made of a film or a recording, which have a limit of their own. */ pieces: v.optional(v.boolean()) },
  returns: v.string(),
  handler: async (ctx, args) => {
    const { team, user } = await caller(ctx, args.token, args.team, "runs:write");
    if (args.pieces && user && !user.mayTest) fail("invalid", CONFIRM);
    let size = 0, files = 0;
    for await (const a of ctx.db.query("assets").withIndex("by_team_linked", (q) => q.eq("team", team._id).eq("linked", false).eq("asked", undefined))) if (++files >= WAITING.files || (size += a.size) >= WAITING.size) fail("slow_down", WAITS);
    if (args.pieces) await limit(ctx, `pieces:${team._id}`, 1500, HOUR, MANY); else await limit(ctx, `upload:${team._id}`, 200, HOUR, MANY);
    return await ctx.storage.generateUploadUrl();
  },
});

/** Keeps an uploaded file for the team. It joins its test when the test starts. */
export const add = internalMutation({
  args: { token: v.string(), team: v.id("teams"), file: v.id("_storage"), name: v.string(), mime: v.string(), size: v.number() },
  returns: v.id("assets"),
  handler: async (ctx, args) => {
    // A key's upload is kept as the team owner's.
    const { team, user, program } = await caller(ctx, args.token, args.team, "runs:write");
    const stored = await ctx.db.system.get(args.file);
    const refuse = async (code: string, message: string): Promise<never> => { if (stored) await ctx.storage.delete(args.file); return fail(code, message); };
    if (!stored) fail("not_found", "That file didn’t arrive. Try again.");
    if (args.size > MAX_SIZE || stored.size > MAX_SIZE) await refuse("too_big", "Files can be 25 MB at most.");
    // An email file often arrives with no type or as octet-stream: its name says what it is.
    const mime = mimeOf(args.name, args.mime), sent = stored.contentType;
    if (sent && sent !== mime && !(UNKNOWN.includes(sent) && mimeOf(args.name, sent) === mime)) await refuse("invalid", "That file isn’t the kind it says it is.");
    if (!MIMES.includes(mime)) await refuse("invalid", "climbOS can’t read that kind of file.");
    if (mime === MATERIAL && stored.size > MATERIAL_SIZE) await refuse("too_big", "This text is over 5 MB, so use a shorter part of it.");
    if (mime === PREPARED && stored.size > PREPARED_SIZE) await refuse("too_big", "This file is too long to prepare, so add a shorter part of it.");
    // Asked here too, so no work arrives before the person has answered. A key acts for a team, and nobody asks it.
    if ((mime === MATERIAL || mime === PREPARED) && user && !user.mayTest) await refuse("invalid", program ? CONFIRM_THERE : CONFIRM);
    return await ctx.db.insert("assets", { team: args.team, file: args.file, name: cut(args.name, 200), mime, size: stored.size, by: user?._id ?? team.owner, at: Date.now(), linked: false });
  },
});

/** Whether this person has said that they may test the works they add. Asked once, before their first one is sent. */
export const mayTest = internalQuery({ args: { token: v.string() }, returns: v.object({ on: v.boolean() }), handler: async (ctx, args) => ({ on: Boolean((await person(ctx, args.token)).user.mayTest) }) });
export const setMayTest = internalMutation({
  args: { token: v.string(), on: v.boolean() },
  returns: v.null(),
  handler: async (ctx, args) => {
    const { user } = await person(ctx, args.token);
    await ctx.db.patch(user._id, { mayTest: args.on ? Date.now() : undefined });
    return null;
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
    for (const raw of new Set(args.ids.slice(0, ASKED))) {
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
    for (const raw of new Set(args.ids.slice(0, ASKED))) {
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

/** How old a stored file is before it can be one that was left behind, and how many days of files each day's round looks at. */
const LEFT = 7 * DAY, ROUND = 7 * DAY, LOOK = 100;
/**
 * Whether anything still names a stored file. These are all the places in the schema that can hold one, which a test checks: a test, a version, a
 * schedule or a shared report names an upload by its row in `assets`, never by its file.
 */
async function named(ctx: MutationCtx, file: Id<"_storage">): Promise<boolean> {
  return Boolean(
    (await ctx.db.query("assets").withIndex("by_file", (q) => q.eq("file", file)).first())
    ?? (await ctx.db.query("images").withIndex("by_file", (q) => q.eq("file", file)).first())
    ?? (await ctx.db.query("reviewShots").withIndex("by_file", (q) => q.eq("file", file)).first())
    ?? (await ctx.db.query("copies").withIndex("by_file", (q) => q.eq("file", file)).first())
    ?? (await ctx.db.query("linkFiles").withIndex("by_file", (q) => q.eq("file", file)).first())
    ?? (await ctx.db.query("users").withIndex("by_picture", (q) => q.eq("picture", file)).first())
    ?? (await ctx.db.query("teams").withIndex("by_picture", (q) => q.eq("picture", file)).first())
    ?? (await ctx.db.query("teams").withIndex("by_logo", (q) => q.eq("branding.logo", file)).first())
    ?? (await ctx.db.query("teams").withIndex("by_wide_dark", (q) => q.eq("branding.pictures.wideDark", file)).first())
    ?? (await ctx.db.query("teams").withIndex("by_square", (q) => q.eq("branding.pictures.square", file)).first())
    ?? (await ctx.db.query("teams").withIndex("by_square_dark", (q) => q.eq("branding.pictures.squareDark", file)).first())
    ?? (await ctx.db.query("teams").withIndex("by_banner", (q) => q.eq("branding.pictures.banner", file)).first())
    ?? (await ctx.db.query("teams").withIndex("by_icon", (q) => q.eq("branding.pictures.icon", file)).first())
    ?? (await ctx.db.query("teams").withIndex("by_preview", (q) => q.eq("branding.pictures.preview", file)).first())
    ?? (await ctx.db.query("teams").withIndex("by_heading_font", (q) => q.eq("branding.fonts.heading.file", file)).first())
    ?? (await ctx.db.query("teams").withIndex("by_text_font", (q) => q.eq("branding.fonts.text.file", file)).first()),
  );
}
/**
 * Removes stored files that nothing names, such as an upload that was sent and never added. Each day looks at the files that turned a week
 * old in the last seven days, so a missed round is made up for. `from` 0 looks at every older one, once.
 */
export const sweepFiles = internalMutation({
  args: { from: v.optional(v.number()), until: v.optional(v.number()) },
  returns: v.null(),
  handler: async (ctx, args) => {
    const until = Math.min(args.until ?? Infinity, Date.now() - LEFT), from = args.from ?? until - ROUND;
    const files = await ctx.db.system.query("_storage").withIndex("by_creation_time", (q) => q.gt("_creationTime", from).lt("_creationTime", until)).take(LOOK);
    for (const f of files) if (!(await named(ctx, f._id))) await ctx.storage.delete(f._id);
    if (files.length === LOOK) await ctx.scheduler.runAfter(0, internal.assets.sweepFiles, { from: files.at(-1)!._creationTime, until });
    return null;
  },
});
