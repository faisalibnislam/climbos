// The door of a shared link: setting its password, last day and downloads, letting people in, and keeping the PDFs that were made for them.
import { v } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { internalAction, internalMutation, internalQuery, type MutationCtx, type QueryCtx } from "./_generated/server";
import { caller, limit, member } from "./access";
import { checkPassword, DAY, fail, hashPassword, HOUR, netOf } from "./lib";
import { type Access, accessSaid, lastDay, opens, passFor, saidAccess, tidied } from "./linkRules";
import * as portals from "./portals";
import * as reviews from "./reviews";
import * as shares from "./shares";
import * as works from "./works";

/** The fewest and the most letters of a password. Ten tries an hour are few, so a short one that isn't a common word holds. */
const LEAST = 6, MOST = 100;
/** Wrong passwords an hour from one visitor and for one link as a whole, and PDFs an hour made for one. One visitor who guesses keeps nobody else out. */
const TRIES = 10, ALL_TRIES = 60, FILES = 10;
/** How long a finished PDF is kept, so the next person needn't wait for it. */
const KEPT = DAY;

type Row = Doc<"shares"> | Doc<"portals"> | Doc<"reviews"> | Doc<"works">;
const teamArg = v.union(v.id("teams"), v.null());
const which = { token: v.string(), team: teamArg, kind: v.union(v.literal("report"), v.literal("study"), v.literal("review"), /** A review by the Design council. */ v.literal("council"), v.literal("work"), v.literal("folder")), /** The uuid of the test, study, review or result, or the folder's id. */ id: v.string() };
type Which = { token: string; team: Id<"teams"> | null; kind: "report" | "study" | "review" | "council" | "work" | "folder"; id: string };

/** The link of one of the team's things, for someone who may share it: whoever may turn a link off may also change who gets in. */
async function mine(ctx: QueryCtx | MutationCtx, a: Which): Promise<Row> {
  if (a.kind === "folder") {
    if (!a.team) return fail("invalid", "Choose a team.");
    const { team } = await member(ctx, a.token, a.team, "member"), f = await portals.folderIn(ctx, team._id, a.id);
    return (await ctx.db.query("portals").withIndex("by_folder", (q) => q.eq("folder", f._id)).first()) ?? fail("not_found", "Turn the client page on first.");
  }
  if (a.kind === "review" || a.kind === "council") { const { r } = await reviews.owned(ctx, { ...a, uuid: a.id }, "viewer", "runs:write", a.kind === "council" ? "council" : "critics"); return r.share ? r : fail("not_found", "Share the review first."); }
  if (a.kind === "work") { const { w } = await works.owned(ctx, { ...a, uuid: a.id }, "viewer", "runs:write"); return w.share ? w : fail("not_found", "Share it first."); }
  const { team } = await caller(ctx, a.token, a.team, "runs:write", "viewer");
  if (a.kind === "study") return (await ctx.db.query("shares").withIndex("by_study", (q) => q.eq("study", a.id)).take(20)).find((s) => s.team === team._id) ?? fail("not_found", "Share the report first.");
  const run = await ctx.db.query("runs").withIndex("by_uuid", (q) => q.eq("uuid", a.id)).unique();
  if (!run || run.team !== team._id || run.deletedAt) return fail("not_found", "That test doesn’t exist.");
  return (await ctx.db.query("shares").withIndex("by_run", (q) => q.eq("run", run._id)).take(20)).find((s) => !s.study) ?? fail("not_found", "Share the report first.");
}
/** Asked before a password is hashed, which takes a moment, so nobody can keep the backend busy with things that aren't theirs. */
export const mayChange = internalQuery({ args: which, returns: v.null(), handler: async (ctx, args) => { await mine(ctx, args); return null; } });
/** Changes only what is given. Null takes the password or the last day away. */
export const setAccess = internalAction({
  args: { ...which, password: v.optional(v.union(v.string(), v.null())), last: v.optional(v.union(v.object({ day: v.string(), zone: v.string() }), v.null())), download: v.optional(v.boolean()) }, returns: saidAccess,
  handler: async (ctx, { password, ...args }): Promise<ReturnType<typeof accessSaid>> => {
    let lock: string | null | undefined = password === null ? null : undefined;
    if (typeof password === "string") {
      const typed = password.trim();
      if (typed.length < LEAST) fail("invalid", `Use at least ${LEAST} characters.`);
      if (typed.length > MOST) fail("invalid", `Use at most ${MOST} characters.`);
      await ctx.runQuery(internal.links.mayChange, { token: args.token, team: args.team, kind: args.kind, id: args.id });
      lock = await hashPassword(typed);
    }
    return await ctx.runMutation(internal.links.keepAccess, { ...args, ...(lock === undefined ? {} : { lock }) });
  },
});
export const keepAccess = internalMutation({
  args: { ...which, lock: v.optional(v.union(v.string(), v.null())), last: v.optional(v.union(v.object({ day: v.string(), zone: v.string() }), v.null())), download: v.optional(v.boolean()) }, returns: saidAccess,
  handler: async (ctx, args) => {
    const row = await mine(ctx, args), access: Access = { ...row.access };
    if (args.lock !== undefined) {
      access.lock = args.lock ?? undefined;
      // Guesses at the old password say nothing about a new one, and the client who gets it shouldn't have to wait for an hour.
      const key = triesAt(row);
      for (const tried of await ctx.db.query("limits").withIndex("by_key", (q) => q.gte("key", key).lt("key", `${key};`)).take(ALL_TRIES + 1)) await ctx.db.delete(tried._id);
    }
    if (args.last !== undefined) access.last = args.last ? lastDay(args.last) : undefined;
    if (args.download !== undefined) access.download = args.download;
    const next = tidied(access);
    await ctx.db.patch(row._id, { access: next });
    return accessSaid(next);
  },
});

/** Whatever a link opens, as long as it works at this address. A client page is asked for by name, so that its password is of no use at a single link's address. */
async function opened(ctx: QueryCtx | MutationCtx, share: string, host: string | null, client = false): Promise<{ row: Row; token: string } | null> {
  const row = client ? (await portals.opened(ctx, share, host))?.p : ((await shares.open(ctx, share, host))?.s ?? (await reviews.opened(ctx, share, host))?.r ?? (await works.opened(ctx, share, host))?.w);
  return row ? { row, token: share } : null;
}
const triesAt = (row: Row) => `link-pass:${row._id}`;
const link = { share: v.string(), host: v.union(v.string(), v.null()) };
/** Counts a try before the password is looked at, so many at once can't slip through together. */
export const knock = internalMutation({
  args: { ...link, client: v.optional(v.boolean()), ip: v.optional(v.string()) }, returns: v.union(v.object({ lock: v.string(), keys: v.array(v.string()) }), v.object({ why: v.union(v.literal("gone"), v.literal("open"), v.literal("many")) })),
  handler: async (ctx, args) => {
    const found = await opened(ctx, args.share, args.host, args.client);
    if (!found) return { why: "gone" as const };
    if (found.row.access?.lock === undefined) return { why: "open" as const };
    const all = triesAt(found.row), one = `${all}:${netOf(args.ip ?? "unknown")}`;
    try { await limit(ctx, one, TRIES, HOUR); await limit(ctx, all, ALL_TRIES, HOUR); } catch { return { why: "many" as const }; }
    return { lock: found.row.access.lock, keys: [one, all] };
  },
});
/** Gives the try back: only wrong passwords count, or a client's whole team couldn't open its report in one hour. */
export const letIn = internalMutation({ args: { keys: v.array(v.string()) }, returns: v.null(), handler: async (ctx, { keys }) => { for (const key of keys) { const row = await ctx.db.query("limits").withIndex("by_key", (q) => q.eq("key", key)).unique(); if (row && row.count > 0) await ctx.db.patch(row._id, { count: row.count - 1 }); } return null; } });
/** Checks a password. What it gives back opens this one link for twelve hours, or until the password changes. */
export const enter = internalAction({
  args: { ...link, password: v.string(), client: v.optional(v.boolean()), /** The visitor's address, as the web server knows it. */ ip: v.optional(v.string()) }, returns: v.union(v.object({ ok: v.literal(true), pass: v.string() }), v.object({ ok: v.literal(false), why: v.union(v.literal("gone"), v.literal("open"), v.literal("many"), v.literal("wrong")) })),
  handler: async (ctx, { password, ...args }): Promise<{ ok: true; pass: string } | { ok: false; why: "gone" | "open" | "many" | "wrong" }> => {
    const door: { lock: string; keys: string[] } | { why: "gone" | "open" | "many" } = await ctx.runMutation(internal.links.knock, args);
    if ("why" in door) return { ok: false, why: door.why };
    if (!(await checkPassword(password.slice(0, 4 * MOST).trim(), door.lock))) return { ok: false, why: "wrong" };
    await ctx.runMutation(internal.links.letIn, { keys: door.keys });
    return { ok: true, pass: await passFor(args.share, door.lock) };
  },
});

// PDFs. Making one keeps the runner busy and anybody with the link can ask, so it is made a few times an hour at most and then kept.

const mayHave = { ...link, pass: v.optional(v.string()) };
async function allowed(ctx: QueryCtx | MutationCtx, a: { share: string; host: string | null; pass?: string }) {
  const found = await opened(ctx, a.share, a.host);
  return found?.row.access?.download === true && (await opens(a.share, found.row.access, a.pass)) ? found.row : null;
}
/** `hash` stands for all the file says and how it looks, so one made before a change is never handed out after it. */
const kept = (ctx: QueryCtx | MutationCtx, share: string, hash: string) => ctx.db.query("linkFiles").withIndex("by_link", (q) => q.eq("link", share).eq("hash", hash)).first();
/** Where the finished PDF is. Null when the link gives out none; no address when it has to be made first. */
export const file = internalQuery({
  args: { ...mayHave, hash: v.string() }, returns: v.union(v.null(), v.object({ url: v.union(v.string(), v.null()) })),
  handler: async (ctx, args) => { if (!(await allowed(ctx, args))) return null; const f = await kept(ctx, args.share, args.hash); return { url: f && f.until > Date.now() ? await ctx.storage.getUrl(f.file) : null }; },
});
/** Before one is made. Gives the address to put it at. */
export const makeFile = internalMutation({
  args: mayHave, returns: v.string(),
  handler: async (ctx, args) => {
    const row = await allowed(ctx, args);
    if (!row) return fail("not_found", "This link has no files.");
    await limit(ctx, `link-file:${row._id}`, FILES, HOUR, "This PDF was asked for many times. Try again in an hour.");
    return await ctx.storage.generateUploadUrl();
  },
});
export const keepFile = internalMutation({
  args: { ...mayHave, hash: v.string(), file: v.id("_storage") }, returns: v.null(),
  handler: async (ctx, args) => {
    const row = await allowed(ctx, args), old = row && (await kept(ctx, args.share, args.hash));
    // The link was changed while it was made, or somebody else was faster.
    if (!row || (old && old.until > Date.now())) { await ctx.storage.delete(args.file); return null; }
    if (old) { await ctx.storage.delete(old.file); await ctx.db.delete(old._id); }
    await ctx.db.insert("linkFiles", { team: row.team, link: args.share, hash: args.hash, file: args.file, until: Date.now() + KEPT });
    return null;
  },
});
/** Deletes the ones that were kept long enough. */
export const forgetFiles = internalMutation({
  args: {}, returns: v.null(),
  handler: async (ctx) => {
    const old = await ctx.db.query("linkFiles").withIndex("by_until", (q) => q.lte("until", Date.now())).take(200);
    for (const f of old) { await ctx.storage.delete(f.file); await ctx.db.delete(f._id); }
    if (old.length === 200) await ctx.scheduler.runAfter(0, internal.links.forgetFiles, {});
    return null;
  },
});
