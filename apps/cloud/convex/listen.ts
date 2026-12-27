// What was written down of films and recordings, one row for each clip, so nobody listens to the same one twice (host/listen.ts does the listening).
// Only `known` can be called from outside. The others hand out Google's key and give credits back.
import { v } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import { internal } from "./_generated/api";
import { internalMutation, internalQuery, type ActionCtx, type MutationCtx, type QueryCtx } from "./_generated/server";
import type { Books } from "../host/listen";
import { caller } from "./access";
import { DAY, fail, MINUTE, unseal } from "./lib";
import { listenOf, SEALED_TO_LISTEN } from "./models";
import { usage } from "./schema";
import { CLIPS } from "./uploads";

/** How long a test may be at a clip before another takes it over: longer than any answer takes. */
const CLAIM = 25 * MINUTE;
/** What somebody made is kept for so long after it was last needed. Testing it again then takes the file. */
const KEPT = 30 * DAY;
/** Rows read in one step: a description may have hundreds of thousands of letters. */
const FEW = 20;

const runOf = (ctx: QueryCtx | MutationCtx, uuid: string) => ctx.db.query("runs").withIndex("by_uuid", (q) => q.eq("uuid", uuid)).unique();
const rowOf = (ctx: QueryCtx | MutationCtx, team: Id<"teams">, key: string) => ctx.db.query("heard").withIndex("by_key", (q) => q.eq("team", team).eq("key", key)).unique();

export const settings = internalQuery({
  args: {}, returns: v.object({ key: v.union(v.string(), v.null()), model: v.string(), links: v.boolean() }),
  handler: async (ctx) => { const s = await ctx.db.query("settings").first(), { model, links } = listenOf(s), key = s?.listen?.key; return { key: key ? await unseal(key.sealed, SEALED_TO_LISTEN) : null, model, links }; },
});

/** Which of these clips were listened to already. Their files are gone, so the web server takes them as they are when they are tested again: it measured them the first time. */
export const known = internalQuery({
  args: { token: v.string(), team: v.id("teams"), ids: v.array(v.string()) }, returns: v.array(v.string()),
  handler: async (ctx, { token, team, ids }) => {
    await caller(ctx, token, team, "runs:write");
    const found: string[] = [];
    for (const id of new Set(ids.slice(0, FEW))) if ((await rowOf(ctx, team, id))?.body !== undefined) found.push(id);
    return found;
  },
});

/** `key` is a clip's file, or a stretch of a link. A test that took it before, on a host that died, has it at once. */
export const take = internalMutation({
  args: { uuid: v.string(), lease: v.string(), key: v.string() }, returns: v.union(v.object({ kept: v.string() }), v.object({ mine: v.boolean() })),
  handler: async (ctx, { uuid, lease, key }) => {
    const run = await runOf(ctx, uuid), now = Date.now();
    if (!run || run.lease !== lease) fail("lost_lease", "Another runner has this test.");
    const row = await rowOf(ctx, run.team, key);
    if (row?.body !== undefined) { await ctx.db.patch(row._id, { at: now }); return { kept: row.body }; }
    if (row && row.run !== run._id && row.until > now) return { mine: false };
    const claim = { run: run._id, until: now + CLAIM, at: now };
    if (row) await ctx.db.patch(row._id, claim); else await ctx.db.insert("heard", { team: run.team, key, ...claim });
    return { mine: true };
  },
});

/**
 * Keeps a description, charges for it and deletes the clip, all or nothing. An answer to a host that was thought dead may come after another's:
 * then the first one counts, and climbOS pays for this one.
 */
export const keep = internalMutation({
  args: { uuid: v.string(), key: v.string(), body: v.string(), ref: v.string(), model: v.string(), usage, lost: v.optional(usage) }, returns: v.null(),
  handler: async (ctx, { uuid, key, body, ref, model, usage: used, lost }) => {
    const run = await runOf(ctx, uuid), row = run && (await rowOf(ctx, run.team, key)), late = !run || row?.body !== undefined;
    const add = (a: typeof used, b?: typeof used) => (b ? { input: a.input + b.input, output: a.output + b.output, cacheRead: a.cacheRead + b.cacheRead, cacheWrite: a.cacheWrite + b.cacheWrite } : a);
    await ctx.runMutation(internal.credits.settle, late ? { ref, model, usage: null, lost: add(used, lost) } : { ref, model, usage: used, ...(lost ? { lost } : {}) });
    if (late) return null;
    const kept = { body, run: run._id, until: 0, at: Date.now() };
    if (row) await ctx.db.patch(row._id, kept); else await ctx.db.insert("heard", { team: run.team, key, ...kept });
    const id = ctx.db.normalizeId("assets", key), clip = id ? await ctx.db.get(id) : null;
    if (clip && clip.team === run.team && CLIPS.includes(clip.mime) && (await ctx.db.system.get(clip.file))) await ctx.storage.delete(clip.file);
    return null;
  },
});

/** Gives up a claim, so whoever waits for it needn't wait until it runs out. */
export const drop = internalMutation({
  args: { uuid: v.string(), key: v.string() }, returns: v.null(),
  handler: async (ctx, { uuid, key }) => {
    const run = await runOf(ctx, uuid), row = run && (await rowOf(ctx, run.team, key));
    if (row && row.body === undefined && row.run === run._id) await ctx.db.delete(row._id);
    return null;
  },
});

/** Every hour: what nobody needed for 30 days. */
export const forget = internalMutation({
  args: {}, returns: v.null(),
  handler: async (ctx) => {
    const old = await ctx.db.query("heard").withIndex("by_time", (q) => q.lt("at", Date.now() - KEPT)).take(FEW);
    for (const row of old) await ctx.db.delete(row._id);
    if (old.length === FEW) await ctx.scheduler.runAfter(0, internal.listen.forget, {});
    return null;
  },
});

/** With an erased test goes what was written down of the links it paid for. Of a file it goes with the file (`forgetClip`), which another test may still use. */
export async function forgetLinks(ctx: MutationCtx, run: Id<"runs">) {
  for (const row of await ctx.db.query("heard").withIndex("by_run", (q) => q.eq("run", run)).take(FEW)) if (!ctx.db.normalizeId("assets", row.key)) await ctx.db.delete(row._id);
}
export async function forgetClip(ctx: MutationCtx, asset: Doc<"assets">) {
  const row = CLIPS.includes(asset.mime) ? await rowOf(ctx, asset.team, asset._id) : null;
  if (row) await ctx.db.delete(row._id);
}

/** These calls, for an action that listens. */
export const books = (ctx: Pick<ActionCtx, "runQuery" | "runMutation">): Books => ({
  settings: () => ctx.runQuery(internal.listen.settings, {}), take: (a) => ctx.runMutation(internal.listen.take, a), keep: (a) => ctx.runMutation(internal.listen.keep, a),
  drop: (a) => ctx.runMutation(internal.listen.drop, a), unheard: (a) => ctx.runMutation(internal.credits.unheard, a),
});
