// What was written down of films and recordings, one row for each clip, so nobody listens to the same one twice (host/listen.ts does the listening).
// Only `known` can be called from outside. The others hand out Google's key and give credits back.
import { v } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import { internal } from "./_generated/api";
import { internalMutation, internalQuery, type ActionCtx, type MutationCtx, type QueryCtx } from "./_generated/server";
import type { MediaKind } from "@climbos/engine/media";
import type { Books } from "../host/listen";
import { caller } from "./access";
import { settleHold } from "./credits";
import { raise } from "./alerts";
import { bodyOf } from "./bodies";
import { dayOf } from "./days";
import { DAY, fail, MINUTE, unseal } from "./lib";
import { listenOf, SEALED_TO_LISTEN } from "./models";
import { CLIP, clipsOf, CREDIT, saysCredits, setAside } from "./money";
import { MEDIA } from "./reads";
import { heardOver, usage } from "./schema";
import { payer } from "./teams";
import { CLIPS } from "./uploads";
import { wakeFor } from "./wake";

/** How long a test may be at a clip before another takes it over: longer than any answer takes. */
const CLAIM = 25 * MINUTE;
/** What somebody made is kept for so long after it was last needed. Testing it again then takes the file. */
const KEPT = 30 * DAY;
/** How often one test asks Google about one clip, on however many hosts, before it gives up. */
const MOST_TRIES = 3;
/** Rows read in one step: a description may have hundreds of thousands of letters. */
const FEW = 20;

/** How many requests in a row, of all tests, may stay without an answer before nobody asks for a while, how long that is, and how long the one that then tries for all may take. */
const MISSES = 5, REST = 10 * MINUTE, PROBE = 6 * MINUTE;
/** In place of a clip: the test that is to try for all was called and hasn't asked yet. */
const CALLED = "called";
/** How long a request has to run before it may well be billed without an answer. The same as in host/gemini.ts. */
const COUNTS = 5000;
/** The engine's LISTEN_PAUSE, which a test compares: the engine is too big to load with every function. */
export const WAITING = "climbOS can’t listen to anything right now, so the test waits. It goes on by itself.";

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
  if (row?.asked) await settleHold(ctx, { ref: row.asked.ref, model: row.asked.model, usage: null, ...(Date.now() - (row.asked.at ?? 0) >= COUNTS ? { guessed: row.asked.guess } : {}) });
}

// Google out of reach, for all tests together

/** Google answered, whatever it said. After an outage everybody who waited goes on. */
async function reached(ctx: MutationCtx) {
  const o = await ctx.db.query("outages").first();
  if (!o) return;
  await ctx.db.delete(o._id);
  if (o.until) await ctx.scheduler.runAfter(0, internal.listen.goOn, {});
}
/** A request got no answer. After a few in a row nobody asks for a while, and when the one that tried for all got none either, for as long again. */
async function missed(ctx: MutationCtx, run: Id<"runs">, key: string) {
  const o = await ctx.db.query("outages").first(), misses = (o?.misses ?? 0) + 1, probed = o?.probe?.run === run && o.probe.key === key;
  // What was still on its way when the rest began says nothing new.
  if (o?.until && !probed) return;
  const next = { misses, probe: undefined, ...(probed || misses >= MISSES ? { until: Date.now() + REST } : {}) };
  if (o) await ctx.db.patch(o._id, next); else await ctx.db.insert("outages", next);
}
/** Google doesn't take climbOS's key, or has no more for it today. That is nobody's test's fault, so all of them wait at once, and the owner hears of it, once a day. */
async function denied(ctx: MutationCtx, why: "key" | "quota") {
  const o = await ctx.db.query("outages").first(), next = { misses: MISSES, probe: undefined, until: Date.now() + REST };
  if (o) await ctx.db.patch(o._id, next); else await ctx.db.insert("outages", next);
  const key = why === "key", rest = "Tests of videos and recordings wait, and climbOS tries again every ten minutes. All other tests go on.";
  await raise(ctx, { kind: "listening", key: `listening:${why}:${dayOf(Date.now())}`, mail: key ? "Google doesn’t take climbOS’s key" : "Google’s quota for today is used up",
    text: key ? `Google refuses climbOS’s key for listening, or its account has a problem with paying. ${rest} Check the account at Google, or save another key in Admin.` : `Google has no more requests for climbOS’s key today. ${rest} A higher quota can be asked for at Google.` });
}
/** Ends the rest, such as when there is a new key: the next test tries for all. */
export async function tryAgain(ctx: MutationCtx) {
  const o = await ctx.db.query("outages").first();
  if (o?.until) await ctx.db.patch(o._id, { until: Date.now() - 1, probe: undefined });
}
/** Tests that wait for Google. One read of an index, which is empty nearly always. */
const waiting = (ctx: MutationCtx) => ctx.db.query("runs").withIndex("by_stage", (q) => q.eq("status", "paused").eq("stage", WAITING));
/** Asked every minute (wake.ts), so nobody waits for ever, whatever became of the test that tried for all. */
export async function anybodyWaits(ctx: MutationCtx) { if (await waiting(ctx).first()) await ctx.scheduler.runAfter(0, internal.listen.goOn, {}); }
/** Lets tests go on that wait for Google: all of them when it is back, and one while nobody knows, to try for all. That one's place is kept for as long as a try may take. */
export const goOn = internalMutation({
  args: {}, returns: v.null(),
  handler: async (ctx) => {
    const o = await ctx.db.query("outages").first(), now = Date.now(), most = o?.until ? 1 : FEW;
    if (o?.until && (o.until > now || (o.probe && o.probe.until > now))) return null;
    // What its team pressed meanwhile counts for more than going on.
    const next = await waiting(ctx).filter((q) => q.and(/* One on a Mac that is asleep goes on when that Mac is back. */ q.or(q.eq(q.field("place"), "cloud"), q.gt(q.field("leaseUntil"), now)), q.eq(q.field("deletedAt"), undefined), q.eq(q.field("command"), undefined))).take(most);
    for (const r of next) {
      // An action that still holds it hears of it with its next beat.
      if (r.lease && (r.leaseUntil ?? 0) > now) await ctx.db.patch(r._id, { command: "resume", updatedAt: now });
      else await ctx.db.patch(r._id, { status: "queued", pause: undefined, stage: undefined, updatedAt: now });
    }
    const cold = next.filter((r) => !(r.lease && (r.leaseUntil ?? 0) > now));
    if (cold.length) await wakeFor(ctx, cold.map((r) => r.subject));
    if (o?.until && next[0]) await ctx.db.patch(o._id, { probe: { run: next[0]._id, key: CALLED, until: now + PROBE } });
    if (!o?.until && next.length === most) await ctx.scheduler.runAfter(0, internal.listen.goOn, {});
    return null;
  },
});
/** Frees what was set aside for listening by whoever isn't coming back, with what it had asked. */
export async function freeHold(ctx: MutationCtx, hold: Doc<"holds">) {
  const rows = hold.run ? await ctx.db.query("heard").withIndex("by_run", (q) => q.eq("run", hold.run!)).take(FEW) : [], row = rows.find((r) => r.asked?.ref === hold.ref);
  if (!row) return void (await settleHold(ctx, { ref: hold.ref, model: "", usage: null }));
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
  args: { uuid: v.string(), lease: v.string(), key: v.string(), /** What listening to all of it sets aside, in the books' units. */ needs: v.optional(v.number()) }, returns: v.union(v.object({ kept: v.string() }), v.object({ no: v.string() }), v.object({ mine: v.boolean() })),
  handler: async (ctx, { uuid, lease, key, needs }) => {
    const run = await runOf(ctx, uuid), now = Date.now();
    if (!run || run.lease !== lease) fail("lost_lease", "Another runner has this test.");
    const row = await rowOf(ctx, run.team, key);
    if (row?.body !== undefined) { await ctx.db.patch(row._id, { at: now }); return { kept: row.body }; }
    if (row?.no && row.no.until > now) return { no: row.no.why };
    if (row && row.run !== run._id && row.until > now) return { mine: false };
    // Groups that share a limit: the one whose share has room for it listens for all, and the others wait for that one.
    if (run.study && needs !== undefined && run.limit < needs && row?.run !== run._id) {
      const others = await ctx.db.query("runs").withIndex("by_study", (q) => q.eq("study", run.study)).take(FEW);
      if (others.some((r) => r.team === run.team && !r.deletedAt && ["queued", "running", "paused"].includes(r.status) && r.limit >= needs)) return { mine: false };
    }
    const claim = { run: run._id, until: now + CLAIM, at: now };
    // Another test has all of its own tries.
    if (row && row.run !== run._id) { await unanswered(ctx, row); await ctx.db.patch(row._id, { ...claim, tries: undefined, asked: undefined, no: undefined }); }
    else if (row) await ctx.db.patch(row._id, { ...claim, no: undefined }); else await ctx.db.insert("heard", { team: run.team, key, ...claim });
    return { mine: true };
  },
});

/**
 * Written down before each try, so one whose host dies with it counts and is booked too. "never" when the test has had all of its tries. While Google is out of
 * reach only one test asks, for all: "wait" for the others, and "soon" for the other clips of that one.
 */
export const begin = internalMutation({
  args: { uuid: v.string(), lease: v.string(), key: v.string(), ref: v.string(), model: v.string(), guess: usage }, returns: v.union(v.literal("go"), v.literal("never"), v.literal("soon"), v.literal("wait")),
  handler: async (ctx, { uuid, lease, key, ref, model, guess }) => {
    const run = await runOf(ctx, uuid);
    if (!run || run.lease !== lease) fail("lost_lease", "Another runner has this test.");
    const row = await rowOf(ctx, run.team, key), tries = row?.tries ?? 0, now = Date.now();
    if (!row || row.run !== run._id || tries >= MOST_TRIES) return "never";
    const o = await ctx.db.query("outages").first();
    if (o?.until) {
      if (o.until > now) return "wait";
      if (o.probe && o.probe.until > now && !(o.probe.run === run._id && o.probe.key === CALLED)) return o.probe.run === run._id ? "soon" : "wait";
      await ctx.db.patch(o._id, { probe: { run: run._id, key, until: now + PROBE } });
    }
    await ctx.db.patch(row._id, { tries: tries + 1, asked: { ref, model, guess, at: now }, until: now + CLAIM, at: now });
    return "go";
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
    await settleHold(ctx, late ? { ref, model, usage: null, lost: add(used, lost) } : { ref, model, usage: used, ...(lost ? { lost } : {}) });
    await reached(ctx);
    if (late) return null;
    await ctx.db.patch(row._id, { body, run: run._id, until: 0, at: Date.now(), tries: undefined, asked: undefined, no: undefined });
    const id = ctx.db.normalizeId("assets", key), clip = id ? await ctx.db.get(id) : null;
    if (clip && clip.team === run.team && CLIPS.includes(clip.mime) && (await ctx.db.system.get(clip.file))) await ctx.storage.delete(clip.file);
    return null;
  },
});

/**
 * Gives up a claim, so whoever waits for it needn't wait until it runs out. The tries of a test that goes on elsewhere stay counted. `no` is for a clip nobody can
 * listen to, for the next `ms`. `google` says whether Google answered at all, or why it doesn't take climbOS's requests, and `free` that the try never got there, so it doesn't count.
 */
export const drop = internalMutation({
  args: { uuid: v.string(), key: v.string(), no: v.optional(v.object({ why: v.string(), ms: v.number() })), google: v.optional(v.union(v.literal("reached"), v.literal("missed"), v.literal("key"), v.literal("quota"))), free: v.optional(v.boolean()) }, returns: v.null(),
  handler: async (ctx, { uuid, key, no, google, free }) => {
    const run = await runOf(ctx, uuid), row = run && (await rowOf(ctx, run.team, key));
    if (google === "reached") await reached(ctx);
    else if (google === "key" || google === "quota") await denied(ctx, google);
    else if (run && google === "missed") await missed(ctx, run._id, key);
    // Stopped while it tried for all: the next one may.
    else if (run) { const o = await ctx.db.query("outages").first(); if (o?.probe?.run === run._id && o.probe.key === key) await ctx.db.patch(o._id, { probe: undefined }); }
    if (!row || row.body !== undefined || row.run !== run._id) return null;
    if (no) await ctx.db.patch(row._id, { until: 0, asked: undefined, tries: undefined, no: { why: no.why, until: Date.now() + no.ms } });
    else if ((row.tries ?? 0) > (free ? 1 : 0) || row.no) await ctx.db.patch(row._id, { until: 0, asked: undefined, tries: Math.max(0, (row.tries ?? 0) - (free ? 1 : 0)) }); else await ctx.db.delete(row._id);
    return null;
  },
});

/**
 * Settles a request that the team itself broke off. It pays for that, but not when Google was the one that left it waiting: while requests go without an
 * answer, of whichever test, or when it had left this very clip without one before.
 */
export const cut = internalMutation({
  args: { uuid: v.string(), key: v.string(), ref: v.string(), model: v.string(), guess: usage, lost: v.optional(usage) }, returns: v.null(),
  handler: async (ctx, { uuid, key, ref, model, guess, lost }) => {
    const run = await runOf(ctx, uuid), row = run && (await rowOf(ctx, run.team, key)), google = (await ctx.db.query("outages").first()) !== null || (row?.tries ?? 1) > 1;
    await settleHold(ctx, { ref, model, usage: null, ...(lost ? { lost } : {}), [google ? "guessed" : "cut"]: guess });
    return null;
  },
});

// For a test on a Mac. Its helper asks with the test's lease until it has what was written down, and `play.hear` listens here meanwhile, whether the Mac stays awake or not.

/** How long whoever listens for a Mac may be silent before it counts as gone. It says every ten seconds that it is there. */
const SILENT = MINUTE;
const mine = async (ctx: QueryCtx | MutationCtx, { uuid, lease }: { uuid: string; lease: string }) => { const run = await runOf(ctx, uuid); if (!run || run.lease !== lease) fail("lost_lease", "Another runner has this test."); return run; };
/**
 * What was written down of a Mac test's film, or how far it is. The `first` time somebody asks, or when whoever listened is gone, listening begins. While another
 * lease's is still at it, that one is waited for: what Google is answering is paid for and kept.
 */
export const wanted = internalMutation({
  args: { uuid: v.string(), lease: v.string(), first: v.boolean() },
  returns: v.union(v.object({ said: v.union(v.string(), v.null()) }), v.object({ kept: v.array(v.object({ key: v.string(), body: v.string() })) }), v.object({ why: v.string(), needs: heardOver.fields.needs, busy: v.optional(v.boolean()), ours: v.optional(v.boolean()) })),
  handler: async (ctx, { uuid, lease, first }) => {
    const run = await mine(ctx, { uuid, lease }), now = Date.now(), h = run.hearing;
    if (run.place !== "mac" || !MEDIA.includes(run.subject ?? "")) fail("invalid", "climbOS listens for a Mac only to a film or a recording.");
    if (h && !h.over && h.until > now) return { said: h.said ?? null };
    if (h?.over?.keys) {
      const rows = await Promise.all(h.over.keys.map((key) => rowOf(ctx, run.team, key)));
      if (rows.every((row) => row?.body !== undefined)) return { kept: rows.map((row) => ({ key: row!.key, body: row!.body! })) };
    } else if (h?.over && !first && h.lease === lease) { const { why = "", needs, busy, ours } = h.over; return { why, ...(needs ? { needs } : {}), ...(busy ? { busy } : {}), ...(ours ? { ours } : {}) }; }
    await ctx.db.patch(run._id, { hearing: { lease, until: now + SILENT } });
    await ctx.scheduler.runAfter(0, internal.play.hear, { uuid, lease });
    return { said: null };
  },
});
/** What such a test is about, as JSON: all that listening needs of it. */
export const workOf = internalQuery({
  args: { uuid: v.string(), lease: v.string() }, returns: v.string(),
  handler: async (ctx, a) => { const { setup } = JSON.parse(await bodyOf(ctx, await mine(ctx, a))) as { setup: { subject: unknown } }; return JSON.stringify({ setup: { subject: setup.subject } }); },
});
/** Whoever listens for a Mac is still there. "lost" when that Mac gave the test back, and "stopped" when its owner ended it. */
export const stands = internalMutation({
  args: { uuid: v.string(), lease: v.string(), said: v.optional(v.string()) }, returns: v.union(v.literal("go"), v.literal("lost"), v.literal("stopped")),
  handler: async (ctx, { uuid, lease, said }) => {
    const run = await runOf(ctx, uuid);
    if (!run || run.deletedAt || ["finished", "failed", "interrupted"].includes(run.status)) return "stopped";
    if (run.hearing?.lease === lease && !run.hearing.over) await ctx.db.patch(run._id, { hearing: { lease, until: Date.now() + SILENT, ...(said ? { said: said.slice(0, 200) } : {}) } });
    return run.lease === lease ? "go" : "lost";
  },
});
/** Whoever listened for a Mac is done. Without `over` it left in the middle, and the next to ask begins again after what is written down. */
export const ended = internalMutation({
  args: { uuid: v.string(), lease: v.string(), over: v.optional(heardOver) }, returns: v.null(),
  handler: async (ctx, { uuid, lease, over }) => {
    const run = await runOf(ctx, uuid);
    if (run?.hearing?.lease === lease) await ctx.db.patch(run._id, { hearing: over ? { lease, until: 0, over } : undefined });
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
 * the team needs that much free, and the test a limit of that much. One film for several groups is listened to once, by one that has the room. What was listened to before needs nothing.
 */
export async function roomToListen(ctx: QueryCtx | MutationCtx, team: Doc<"teams">, user: Id<"users"> | undefined, tests: { body: string; limit: number }[]) {
  const films = new Map<string, { aside: number; limits: number[] }>();
  for (const t of tests) {
    let s: Told = {};
    try { s = (JSON.parse(t.body) as { setup?: { subject?: Told } }).setup?.subject ?? {}; } catch { /* Told by whoever reads the body for good. */ }
    const kind = (["video", "song", "spoken", "audioAd"] as const).find((k) => k === s.type) satisfies MediaKind | undefined, seconds = Math.min(3600, Number(s.fields?.seconds)), id = /[?&]v=([\w-]{11})(?:&|$)/.exec(String(s.fields?.link ?? ""))?.[1];
    if (!kind || !(seconds >= 1)) continue;
    const keys = id ? Array.from({ length: clipsOf(seconds) }, (_, n) => `youtube:${id}:${n * CLIP}-${Math.min(seconds, (n + 1) * CLIP)}`) : (s.files ?? []).flatMap((f) => (CLIPS.includes(String(f.mime)) ? [String(f.asset)] : []));
    if (keys.length && (await Promise.all(keys.map((k) => rowOf(ctx, team._id, k)))).every((row) => row?.body !== undefined)) continue;
    const aside = setAside(seconds, kind, { model: listenOf(await ctx.db.query("settings").first()).model });
    films.set(keys.join(), { aside, limits: [...(films.get(keys.join())?.limits ?? []), t.limit] });
  }
  for (const { aside, limits } of films.values()) if (Math.max(...limits) < aside) fail("invalid", `Listening to this sets aside up to ${whole(aside)} until it is done, ${limits.length > 1 ? "and no group’s share of the limit has room for that. Raise the limit, so that one group gets as much." : "so give the test a limit of at least that."}`);
  const need = [...films.values()].reduce((n, f) => n + f.aside, 0);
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
  drop: (a) => ctx.runMutation(internal.listen.drop, a), fresh: (a) => ctx.runMutation(internal.listen.fresh, a), begin: (a) => ctx.runMutation(internal.listen.begin, a), cut: (a) => ctx.runMutation(internal.listen.cut, a), unheard: (a) => ctx.runMutation(internal.credits.unheard, a),
});
