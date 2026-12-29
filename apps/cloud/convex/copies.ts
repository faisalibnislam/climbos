// Saved copies of websites, made by the Mac app from somebody's own network and gone through by simulated visitors (packages/engine/src/saved.ts). A copy is one file, opened by climbOS's runners and Mac apps alone:
// nobody can download it or be sent it. A website has one at a time, for 30 days. A newer one takes its place, and what still plays the old one plays it to the end.
import { v } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { internalMutation, internalQuery, type MutationCtx, type QueryCtx } from "./_generated/server";
import { limit, member, person } from "./access";
import { cut } from "./cut";
import { DAY, fail, HOUR, normHost } from "./lib";
import { mayPlayOnMac } from "./localMcp";

type Ctx = QueryCtx | MutationCtx;
/** How long one is kept, as the privacy page says of files. A test that is still going may have it a week longer. */
export const KEEP_COPY = 30 * DAY;
const LONGER = 7 * DAY, /** With the list of its files, over the 60 MB its pages may take (MOST_COPY_BYTES in the engine). */ MOST_SIZE = 68_000_000, LEAST = 3, MOST = 25, AN_HOUR = 20, /** The most websites a team has a copy of at one time. */ MOST_SITES = 30, PIECE = 20, ROUND = 100;
export const NO_COPY = "That saved copy isn’t there any more. Save the website again, then start the test.";
const ONLY_THERE = "A copy of a website is saved in the climbOS Mac app.";

const hostOf = (url: string): string | null => { try { const u = new URL(url); return /^https?:$/.test(u.protocol) ? normHost(u.hostname) : null; } catch { return null; } };
/** A person in the Mac app who may start tests. Never a program: a key can't have seen the website. */
async function onMac(ctx: Ctx, token: string, id: Id<"teams">) {
  if (token.startsWith("cos_") || (await person(ctx, token)).session.client !== "mac") fail("forbidden", ONLY_THERE);
  const m = await member(ctx, token, id);
  await mayPlayOnMac(ctx, token, m.user, m.team, false);
  return m;
}
const live = (r: Doc<"runs">) => !r.deletedAt && ["queued", "running", "paused"].includes(r.status);
/** Whether a test that isn't over still needs it. */
async function needed(ctx: Ctx, id: Id<"copies">): Promise<boolean> {
  for (const status of ["running", "queued", "paused"] as const) for await (const r of ctx.db.query("runs").withIndex("by_copy", (q) => q.eq("copy.id", id).eq("status", status))) if (live(r)) return true;
  return false;
}
async function erase(ctx: MutationCtx, c: Doc<"copies">) { if (await ctx.db.system.get(c.file)) await ctx.storage.delete(c.file); await ctx.db.delete(c._id); }
/** The website's copy for a test that starts now. */
async function current(ctx: Ctx, team: Id<"teams">, host: string) { const c = await ctx.db.query("copies").withIndex("by_site", (q) => q.eq("team", team).eq("host", normHost(host)).eq("replaced", undefined)).first(); return c && c.until > Date.now() ? c : null; }
/** Refuses the copy of one more website when the team has as many as it may. A website that has one may be saved again. Goes from website to website, so what else is kept of each isn't read. */
async function room(ctx: Ctx, team: Id<"teams">, host: string | null) {
  if (host && (await current(ctx, team, host))) return;
  let n = 0, last = "";
  for (;;) {
    const c = await ctx.db.query("copies").withIndex("by_site", (q) => q.eq("team", team).gt("host", last)).first();
    if (!c) return;
    // The one in use comes first of a website's.
    if (!c.replaced && c.until > Date.now() && ++n >= MOST_SITES) fail("invalid", `This team has saved copies of ${MOST_SITES} websites, which is the most at one time. Delete one you don’t need any more, or wait: each goes after 30 days.`);
    last = c.host;
  }
}
/** Whether somebody else saved a copy of this website. */
export const othersCopy = async (ctx: QueryCtx, team: Id<"teams">, host: string, me: Id<"users">) => (await ctx.db.query("copies").withIndex("by_site", (q) => q.eq("team", team).eq("host", host)).take(PIECE)).some((c) => c.by !== me);
/** The copy a new test names, when it is this website's own and still the one in use. */
export async function copyFor(ctx: Ctx, team: Id<"teams">, host: string, id: unknown): Promise<{ id: Id<"copies">; savedAt: number; pages: number }> {
  const key = typeof id === "string" ? ctx.db.normalizeId("copies", id) : null, c = key ? await ctx.db.get(key) : null;
  if (!c || c.team !== team || c.host !== normHost(host) || c.replaced || c.until <= Date.now()) return fail("invalid", NO_COPY);
  return { id: c._id, savedAt: c.at, pages: c.pages.length };
}

/** A place to send one. */
export const uploadUrl = internalMutation({
  args: { token: v.string(), team: v.id("teams"), /** The website it is of. */ url: v.optional(v.string()) }, returns: v.string(),
  handler: async (ctx, args) => {
    const { team } = await onMac(ctx, args.token, args.team);
    await room(ctx, team._id, args.url ? hostOf(args.url) : null);
    await limit(ctx, `copies:${team._id}`, AN_HOUR, HOUR, `This team has saved ${AN_HOUR} copies of websites in the last hour. Try again later.`);
    return await ctx.storage.generateUploadUrl();
  },
});
/** Keeps what was sent as the website's copy, in place of the one it has. */
export const add = internalMutation({
  args: { token: v.string(), team: v.id("teams"), file: v.id("_storage"), /** The first page. */ url: v.string(), at: v.number(), pages: v.array(v.object({ url: v.string(), title: v.string() })), /** The website asked for proof of a person before it was done. */ asked: v.boolean() },
  returns: v.id("copies"),
  handler: async (ctx, args) => {
    const { team, user } = await onMac(ctx, args.token, args.team), stored = await ctx.db.system.get(args.file), host = hostOf(args.url), now = Date.now();
    if (!stored) return fail("not_found", "The saved copy didn’t arrive. Try again.");
    // The file of one that is refused goes with the round for files that nothing names (sweepFiles).
    if (stored.size > MOST_SIZE || !host || args.pages.length < LEAST || args.pages.length > MOST || args.pages.some((p) => hostOf(p.url) !== host || p.url.length > 4000)) return fail("invalid", "That saved copy can’t be kept. Save the website again.");
    await room(ctx, team._id, host);
    const old = await ctx.db.query("copies").withIndex("by_site", (q) => q.eq("team", team._id).eq("host", host)).take(PIECE);
    for (const c of old) if (await needed(ctx, c._id)) await ctx.db.patch(c._id, { replaced: c.replaced ?? now }); else await erase(ctx, c);
    return await ctx.db.insert("copies", { team: team._id, host, url: args.url, file: args.file, size: stored.size, at: Math.min(args.at, now), pages: args.pages.map((p) => ({ url: p.url, title: cut(p.title, 200) })), by: user._id, until: now + KEEP_COPY, ...(args.asked ? { asked: true } : {}) });
  },
});
/** The copy a website has now, for New test. Null without one. */
export const ofHost = internalQuery({
  args: { token: v.string(), team: v.id("teams"), host: v.string() },
  returns: v.union(v.null(), v.object({ id: v.id("copies"), url: v.string(), at: v.number(), until: v.number(), pages: v.number(), list: v.array(v.object({ url: v.string(), title: v.string() })), asked: v.boolean() })),
  handler: async (ctx, args) => {
    const { team } = await member(ctx, args.token, args.team, "viewer"), c = await current(ctx, team._id, args.host);
    return c && { id: c._id, url: c.url, at: c.at, until: c.until, pages: c.pages.length, list: c.pages, asked: c.asked ?? false };
  },
});
/** Deletes a website's copy now. A test that plays it has it to its end. */
export const remove = internalMutation({
  args: { token: v.string(), team: v.id("teams"), id: v.id("copies") }, returns: v.null(),
  handler: async (ctx, args) => {
    const { team } = await member(ctx, args.token, args.team), c = await ctx.db.get(args.id);
    if (!c || c.team !== team._id) return fail("not_found", "That saved copy doesn’t exist.");
    if (await needed(ctx, c._id)) await ctx.db.patch(c._id, { replaced: c.replaced ?? Date.now() }); else await erase(ctx, c);
    return null;
  },
});

/** Every day: copies that are too old or were replaced, but for those a test still plays. */
export const sweep = internalMutation({
  args: {}, returns: v.null(),
  handler: async (ctx) => {
    const now = Date.now(), all = [...await ctx.db.query("copies").withIndex("by_until", (q) => q.lte("until", now)).take(ROUND), ...await ctx.db.query("copies").withIndex("by_replaced", (q) => q.gt("replaced", 0)).take(ROUND)];
    let gone = 0;
    for (const c of new Map(all.map((c) => [c._id, c])).values()) if (c.until + LONGER <= now || !(await needed(ctx, c._id))) { await erase(ctx, c); gone++; }
    if (gone && all.length >= ROUND) await ctx.scheduler.runAfter(0, internal.copies.sweep, {});
    return null;
  },
});
/** With a project everything made of it goes, and so do its tests. */
export async function dropCopies(ctx: MutationCtx, team: Id<"teams">, host: string) { for (const c of await ctx.db.query("copies").withIndex("by_site", (q) => q.eq("team", team).eq("host", host)).take(PIECE)) await erase(ctx, c); }
/** Erases some of a team's copies. True while there were any. */
export async function eraseCopies(ctx: MutationCtx, team: Id<"teams">): Promise<boolean> { const some = await ctx.db.query("copies").withIndex("by_site", (q) => q.eq("team", team)).take(PIECE); for (const c of some) await erase(ctx, c); return some.length > 0; }
