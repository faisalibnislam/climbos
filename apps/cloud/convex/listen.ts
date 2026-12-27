// What was written down of films and recordings, one row for each clip, so nobody listens to the same one twice (host/listen.ts does the listening).
// Only `known` can be called from outside. The others hand out Google's key and give credits back.
import { v } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import { internal } from "./_generated/api";
import { internalMutation, internalQuery, type ActionCtx, type MutationCtx, type QueryCtx } from "./_generated/server";
import type { MediaKind } from "@climbos/engine/media";
import type { Books } from "../host/listen";
import { caller } from "./access";
import { DAY, fail, MINUTE, unseal } from "./lib";
import { listenOf, SEALED_TO_LISTEN } from "./models";
import { CLIP, clipsOf, CREDIT, saysCredits, setAside } from "./money";
import { usage } from "./schema";
import { payer } from "./teams";
import { CLIPS } from "./uploads";

/** How long a test may be at a clip before another takes it over: longer than any answer takes. */
const CLAIM = 25 * MINUTE;
/** What somebody made is kept for so long after it was last needed. Testing it again then takes the file. */
const KEPT = 30 * DAY;
/** How often one test asks Google about one clip, on however many hosts, before it gives up. */
const MOST_TRIES = 3;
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

/** Books a request that never got an answer. The team pays nothing for it, but Google may well bill it, so the month's limit has to see it. */
async function unanswered(ctx: MutationCtx, row: Doc<"heard"> | null) {
  if (row?.asked) await ctx.runMutation(internal.credits.settle, { ref: row.asked.ref, model: row.asked.model, usage: null, lost: row.asked.guess });
}
/** Frees what was set aside for listening by whoever isn't coming back, with what it had asked. */
export async function freeHold(ctx: MutationCtx, hold: Doc<"holds">) {
  const rows = hold.run ? await ctx.db.query("heard").withIndex("by_run", (q) => q.eq("run", hold.run!)).take(FEW) : [], row = rows.find((r) => r.asked?.ref === hold.ref);
  if (!row) return void (await ctx.runMutation(internal.credits.settle, { ref: hold.ref, model: "", usage: null }));
  await unanswered(ctx, row);
  await ctx.db.patch(row._id, { asked: undefined });
}
/** When a host takes a test over: the one before it may have died with money set aside, which the test needs now. */
export const fresh = internalMutation({
  args: { uuid: v.string(), lease: v.string() }, returns: v.null(),
  handler: async (ctx, { uuid, lease }) => {
    const run = await runOf(ctx, uuid);
    if (!run || run.lease !== lease) fail("lost_lease", "Another runner has this test.");
    for (const h of await ctx.db.query("holds").withIndex("by_run", (q) => q.eq("run", run._id)).take(200)) if (h.job === "listen") await freeHold(ctx, h);
    return null;
  },
});

/** `key` is a clip's file, or a stretch of a link. A test that took it before, on a host that died, has it at once. */
export const take = internalMutation({
  args: { uuid: v.string(), lease: v.string(), key: v.string() }, returns: v.union(v.object({ kept: v.string() }), v.object({ no: v.string() }), v.object({ mine: v.boolean() })),
  handler: async (ctx, { uuid, lease, key }) => {
    const run = await runOf(ctx, uuid), now = Date.now();
    if (!run || run.lease !== lease) fail("lost_lease", "Another runner has this test.");
    const row = await rowOf(ctx, run.team, key);
    if (row?.body !== undefined) { await ctx.db.patch(row._id, { at: now }); return { kept: row.body }; }
    if (row?.no && row.no.until > now) return { no: row.no.why };
    if (row && row.run !== run._id && row.until > now) return { mine: false };
    const claim = { run: run._id, until: now + CLAIM, at: now };
    // Another test has all of its own tries.
    if (row && row.run !== run._id) { await unanswered(ctx, row); await ctx.db.patch(row._id, { ...claim, tries: undefined, asked: undefined, no: undefined }); }
    else if (row) await ctx.db.patch(row._id, { ...claim, no: undefined }); else await ctx.db.insert("heard", { team: run.team, key, ...claim });
    return { mine: true };
  },
});

/** Written down before each try, so one whose host dies with it counts and is booked too. */
export const begin = internalMutation({
  args: { uuid: v.string(), lease: v.string(), key: v.string(), ref: v.string(), model: v.string(), guess: usage }, returns: v.boolean(),
  handler: async (ctx, { uuid, lease, key, ref, model, guess }) => {
    const run = await runOf(ctx, uuid);
    if (!run || run.lease !== lease) fail("lost_lease", "Another runner has this test.");
    const row = await rowOf(ctx, run.team, key), tries = row?.tries ?? 0, now = Date.now();
    if (!row || row.run !== run._id || tries >= MOST_TRIES) return false;
    await ctx.db.patch(row._id, { tries: tries + 1, asked: { ref, model, guess }, until: now + CLAIM, at: now });
    return true;
  },
});

/**
 * Keeps a description, charges for it and deletes the clip, all or nothing. Only the last try counts: what a host asked that was thought dead is in the books
 * already, and climbOS paid for it.
 */
export const keep = internalMutation({
  args: { uuid: v.string(), key: v.string(), body: v.string(), ref: v.string(), model: v.string(), usage, lost: v.optional(usage) }, returns: v.null(),
  handler: async (ctx, { uuid, key, body, ref, model, usage: used, lost }) => {
    const run = await runOf(ctx, uuid), row = run && (await rowOf(ctx, run.team, key)), late = !run || !row || row.body !== undefined || row.asked?.ref !== ref;
    const add = (a: typeof used, b?: typeof used) => (b ? { input: a.input + b.input, output: a.output + b.output, cacheRead: a.cacheRead + b.cacheRead, cacheWrite: a.cacheWrite + b.cacheWrite } : a);
    await ctx.runMutation(internal.credits.settle, late ? { ref, model, usage: null, lost: add(used, lost) } : { ref, model, usage: used, ...(lost ? { lost } : {}) });
    if (late) return null;
    await ctx.db.patch(row._id, { body, run: run._id, until: 0, at: Date.now(), tries: undefined, asked: undefined, no: undefined });
    const id = ctx.db.normalizeId("assets", key), clip = id ? await ctx.db.get(id) : null;
    if (clip && clip.team === run.team && CLIPS.includes(clip.mime) && (await ctx.db.system.get(clip.file))) await ctx.storage.delete(clip.file);
    return null;
  },
});

/** Gives up a claim, so whoever waits for it needn't wait until it runs out. The tries of a test that goes on elsewhere stay counted. `no` is for a clip nobody can listen to, for the next `ms`. */
export const drop = internalMutation({
  args: { uuid: v.string(), key: v.string(), no: v.optional(v.object({ why: v.string(), ms: v.number() })) }, returns: v.null(),
  handler: async (ctx, { uuid, key, no }) => {
    const run = await runOf(ctx, uuid), row = run && (await rowOf(ctx, run.team, key));
    if (!row || row.body !== undefined || row.run !== run._id) return null;
    if (no) await ctx.db.patch(row._id, { until: 0, asked: undefined, tries: undefined, no: { why: no.why, until: Date.now() + no.ms } });
    else if (row.tries || row.no) await ctx.db.patch(row._id, { until: 0, asked: undefined }); else await ctx.db.delete(row._id);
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

type Told = { type?: unknown; files?: { asset?: unknown; mime?: unknown }[]; fields?: { link?: unknown; seconds?: unknown } };
/**
 * Refuses tests that would have to wait at once. Listening sets money aside for all clips before the first, and that is more than it takes in the end: so
 * the team needs that much free, and each test a limit of that much. One film for several groups is listened to once. What was listened to before needs nothing.
 */
export async function roomToListen(ctx: QueryCtx | MutationCtx, team: Doc<"teams">, user: Id<"users"> | undefined, tests: { body: string; limit: number }[]) {
  const seen = new Set<string>();
  let need = 0;
  for (const t of tests) {
    let s: Told = {};
    try { s = (JSON.parse(t.body) as { setup?: { subject?: Told } }).setup?.subject ?? {}; } catch { /* Told by whoever reads the body for good. */ }
    const kind = (["video", "song", "spoken", "audioAd"] as const).find((k) => k === s.type) satisfies MediaKind | undefined, seconds = Math.min(3600, Number(s.fields?.seconds)), id = /[?&]v=([\w-]{11})(?:&|$)/.exec(String(s.fields?.link ?? ""))?.[1];
    if (!kind || !(seconds >= 1)) continue;
    const keys = id ? Array.from({ length: clipsOf(seconds) }, (_, n) => `youtube:${id}:${n * CLIP}-${Math.min(seconds, (n + 1) * CLIP)}`) : (s.files ?? []).flatMap((f) => (CLIPS.includes(String(f.mime)) ? [String(f.asset)] : []));
    if (keys.length && (await Promise.all(keys.map((k) => rowOf(ctx, team._id, k)))).every((row) => row?.body !== undefined)) continue;
    const aside = setAside(seconds, kind, { model: listenOf(await ctx.db.query("settings").first()).model });
    if (t.limit < aside) fail("invalid", `Listening to this sets aside up to ${whole(aside)} until it is done, so give the test a limit of at least that.`);
    if (!seen.has(keys.join())) need += aside;
    seen.add(keys.join());
  }
  if (need && team.balance - team.held < need && (await payer(ctx, team, user, false)) === "credit") fail("credit", `Listening to this sets aside up to ${whole(need)} until it is done, and the team has ${Math.max(0, Math.floor((team.balance - team.held) / CREDIT)).toLocaleString("en-US")} free. What it doesn’t take comes back. Add credits first.`);
}
/** In whole credits, rounded up: nobody should fall short of it by a part of one. */
const whole = (micro: number) => saysCredits(Math.ceil(micro / CREDIT) * CREDIT);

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
  drop: (a) => ctx.runMutation(internal.listen.drop, a), fresh: (a) => ctx.runMutation(internal.listen.fresh, a), begin: (a) => ctx.runMutation(internal.listen.begin, a), unheard: (a) => ctx.runMutation(internal.credits.unheard, a),
});
