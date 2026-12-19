import { v } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { internalMutation, internalQuery, type MutationCtx, type QueryCtx } from "./_generated/server";
import { caller, limit, member, type Scope } from "./access";
import { announce } from "./hooks";
import { DAY, fail, MINUTE, randomToken, text } from "./lib";
import { DOLLAR } from "./money";
import { command, pauseReason, runStatus } from "./schema";
import * as signIns from "./signIns";
import { eraseRun } from "./teams";

const teamArg = v.union(v.id("teams"), v.null());
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const BODY = 700_000; // Convex documents hold 1 MB
const LEASE = 60_000;
/** Cloud tests one team may have going at once. The rest wait in line. */
const AT_ONCE = 2;

async function find(ctx: QueryCtx | MutationCtx, token: string, teamId: Id<"teams"> | null, uuid: string, scope: Scope) {
  const who = await caller(ctx, token, teamId, scope);
  const run = await ctx.db.query("runs").withIndex("by_uuid", (q) => q.eq("uuid", uuid)).unique();
  if (!run || run.team !== who.team._id || run.deletedAt) fail("not_found", "That test doesn’t exist.");
  return { ...who, run };
}

const summary = (r: Doc<"runs">) => ({
  uuid: r.uuid, host: r.host, status: r.status, pause: r.pause ?? null, stage: r.stage ?? null, place: r.place, source: r.source, date: r.date,
  score: r.score ?? null, headline: r.headline ?? null, visitors: r.visitors, done: r.done, charged: r.charged, limit: r.limit, updatedAt: r.updatedAt,
});

export const list = internalQuery({
  args: { token: v.string(), team: teamArg, before: v.optional(v.number()), limit: v.optional(v.number()) },
  handler: async (ctx, args) => {
    const { team } = await caller(ctx, args.token, args.team, "runs:read");
    const rows = await ctx.db.query("runs").withIndex("by_team_date", (q) => q.eq("team", team._id).eq("deletedAt", undefined).lt("date", args.before ?? Number.MAX_SAFE_INTEGER))
      .order("desc").take(Math.min(200, Math.max(1, args.limit ?? 100)));
    return rows.map(summary);
  },
});

/** One test. With `since`, only the visits that changed after it. */
export const get = internalQuery({
  args: { token: v.string(), team: teamArg, uuid: v.string(), since: v.optional(v.number()) },
  handler: async (ctx, args) => {
    const { run, user } = await find(ctx, args.token, args.team, args.uuid, "runs:read");
    return { ...(await whole(ctx, run, args.since)), mine: Boolean(user && run.by === user._id) };
  },
});
export async function whole(ctx: QueryCtx, run: Doc<"runs">, since = 0) {
  const visits = await ctx.db.query("visits").withIndex("by_run", (q) => q.eq("run", run._id)).take(60);
  return { ...summary(run), body: run.body, visits: visits.filter((x) => x.updatedAt > since).map((x) => ({ visit: x.visit, body: x.body })) };
}

export const image = internalQuery({
  args: { token: v.string(), team: teamArg, uuid: v.string(), name: v.string() },
  handler: async (ctx, args) => {
    const { run } = await find(ctx, args.token, args.team, args.uuid, "runs:read");
    return await imageUrl(ctx, run._id, args.name);
  },
});
export async function imageUrl(ctx: QueryCtx, run: Id<"runs">, name: string) {
  const row = await ctx.db.query("images").withIndex("by_run", (q) => q.eq("run", run).eq("name", name)).unique();
  return row ? await ctx.storage.getUrl(row.file) : null;
}

/**
 * Starts a test. A cloud test waits for a runner; a Mac test is recorded here and run on the Mac.
 * The web server has checked `body` against the engine's format.
 */
export const create = internalMutation({
  args: {
    token: v.string(), team: teamArg, uuid: v.string(), body: v.string(), host: v.string(), visitors: v.number(), limit: v.number(), date: v.number(),
    source: v.union(v.literal("web"), v.literal("mac"), v.literal("api"), v.literal("mcp"), v.literal("chat")),
    place: v.union(v.literal("cloud"), v.literal("mac")), key: v.optional(v.string()), signedIn: v.optional(v.boolean()),
  },
  handler: async (ctx, args) => {
    const { team, user, program } = await caller(ctx, args.token, args.team, "runs:write");
    if (args.place === "mac" && !user?.staff) fail("forbidden", "The Mac app is only for climbOS admins.");
    if (args.key) {
      const key = text(args.key, "The Idempotency-Key", 200);
      const old = await ctx.db.query("idempotency").withIndex("by_team_key", (q) => q.eq("team", team._id).eq("key", key)).unique();
      const run = old ? await ctx.db.get(old.run) : null;
      if (run) return summary(run);
    }
    if (!UUID.test(args.uuid) || args.body.length > BODY || args.visitors < 1 || args.visitors > 50) fail("invalid", "That test can’t be read.");
    const same = await ctx.db.query("runs").withIndex("by_uuid", (q) => q.eq("uuid", args.uuid)).unique();
    if (same) { if (same.team === team._id && !same.deletedAt) return summary(same); fail("taken", "Use a new id."); }
    // Programs never act in someone's account. Only the person who signed in can send visitors there.
    if (args.signedIn && (program || !user || (args.place === "cloud" && !(await signIns.has(ctx, team._id, user._id, args.host))))) fail("invalid", "Sign in to the website first.");
    if (args.place === "cloud") {
      const own = team.customKey;
      if (!own && team.balance - team.held <= 0) fail("credit", "This team is out of credit. Add a credit pack first.");
      await limit(ctx, `runs:${team._id}`, 100, DAY, "This team has started 100 tests today. Try again tomorrow.");
      const waiting = await ctx.db.query("runs").withIndex("by_team_status", (q) => q.eq("team", team._id).eq("place", "cloud").eq("status", "queued")).take(20);
      if (waiting.length >= 20) fail("slow_down", "20 tests are waiting already. Let some finish first.");
    }
    const now = Date.now();
    const id = await ctx.db.insert("runs", {
      team: team._id, uuid: args.uuid, by: user?._id, source: args.source, place: args.place, host: args.host.slice(0, 253), status: args.place === "cloud" ? "queued" : "running",
      body: args.body, signedIn: args.signedIn || undefined, visitors: args.visitors, done: 0, charged: 0, held: 0, limit: Math.min(500 * DOLLAR, Math.max(DOLLAR / 10, Math.round(args.limit))),
      attempts: 0, date: Math.min(args.date, now), updatedAt: now,
    });
    if (args.key) await ctx.db.insert("idempotency", { team: team._id, key: args.key.trim(), run: id, at: now });
    return summary((await ctx.db.get(id))!);
  },
});

/** Pause, resume, finish now or stop. A runner picks it up at its next check; without one it takes effect here. */
export const control = internalMutation({
  args: { token: v.string(), team: teamArg, uuid: v.string(), command, limit: v.optional(v.number()) },
  handler: async (ctx, args) => {
    const { run } = await find(ctx, args.token, args.team, args.uuid, "runs:write");
    if (run.place !== "cloud") fail("invalid", "This test runs on a Mac. Control it there.");
    const change: Partial<Doc<"runs">> = { updatedAt: Date.now() };
    if (args.limit !== undefined) change.limit = Math.min(500 * DOLLAR, Math.max(run.charged, Math.round(args.limit)));
    const live = run.lease && (run.leaseUntil ?? 0) > Date.now();
    const over = ["finished", "failed", "interrupted"].includes(run.status);
    if (over) {
      // Finishing a stopped test writes its report from the visitors who got through.
      if (args.command !== "finish" || run.status !== "interrupted" || run.done === 0) return summary(run);
      Object.assign(change, { status: "queued", command: "finish", pause: undefined, attempts: 0 });
    } else if (live) change.command = args.command;
    else if (args.command === "pause") Object.assign(change, { status: "paused", pause: "owner" });
    else if (args.command === "cancel") Object.assign(change, { status: run.done ? "interrupted" : "failed", pause: undefined });
    else Object.assign(change, { status: "queued", pause: undefined, command: args.command === "finish" ? "finish" : undefined });
    await ctx.db.patch(run._id, change);
    return summary((await ctx.db.get(run._id))!);
  },
});

export const remove = internalMutation({
  args: { token: v.string(), team: teamArg, uuid: v.string() },
  handler: async (ctx, args) => {
    const { run, team, user, program } = await find(ctx, args.token, args.team, args.uuid, "runs:write");
    if (!program && run.by !== user?._id) await member(ctx, args.token, team._id, "admin");
    const now = Date.now();
    await ctx.db.patch(run._id, { deletedAt: now, updatedAt: now, command: "cancel" });
  },
});
export const eraseDeleted = internalMutation({
  args: {},
  handler: async (ctx) => {
    const run = await ctx.db.query("runs").withIndex("by_deleted", (q) => q.gt("deletedAt", 0).lt("deletedAt", Date.now() - 30 * DAY)).first();
    if (!run) return;
    await eraseRun(ctx, run);
    await ctx.scheduler.runAfter(0, internal.runs.eraseDeleted, {});
  },
});

// Writing a test's progress: the Mac app for its own tests, a runner for tests in the cloud.

const progress = {
  uuid: v.string(),
  by: v.union(v.object({ token: v.string(), team: v.id("teams") }), v.object({ lease: v.string() })),
};
async function writer(ctx: MutationCtx, args: { uuid: string; by: { token: string; team: Id<"teams"> } | { lease: string } }) {
  if ("token" in args.by) {
    const { run, user } = await find(ctx, args.by.token, args.by.team, args.uuid, "runs:write");
    if (run.place !== "mac" || run.by !== user?._id) fail("forbidden", "Only the Mac that started this test can change it.");
    return run;
  }
  const run = await ctx.db.query("runs").withIndex("by_uuid", (q) => q.eq("uuid", args.uuid)).unique();
  if (!run || run.lease !== args.by.lease) fail("lost_lease", "Another runner has this test.");
  return run;
}

export const save = internalMutation({
  args: {
    ...progress,
    body: v.optional(v.string()), status: v.optional(runStatus), stage: v.optional(v.string()), pause: v.optional(v.union(pauseReason, v.null())),
    /** Raised on the Mac that plays the test. Cloud tests are raised with `control`. */
    limit: v.optional(v.number()),
    done: v.optional(v.number()), score: v.optional(v.number()), headline: v.optional(v.string()),
    visits: v.array(v.object({ visit: v.string(), body: v.string() })),
  },
  handler: async (ctx, args) => {
    const run = await writer(ctx, args);
    const now = Date.now();
    if ((args.body?.length ?? 0) > BODY || args.visits.some((x) => x.body.length > BODY || !/^V\d\d$/.test(x.visit))) fail("invalid", "That test can’t be read.");
    for (const x of args.visits) {
      const old = await ctx.db.query("visits").withIndex("by_run", (q) => q.eq("run", run._id).eq("visit", x.visit)).unique();
      if (old) await ctx.db.patch(old._id, { body: x.body, updatedAt: now });
      else await ctx.db.insert("visits", { run: run._id, visit: x.visit, body: x.body, updatedAt: now });
    }
    const change: Partial<Doc<"runs">> = { updatedAt: now };
    if (args.body !== undefined) change.body = args.body;
    if (args.stage !== undefined) change.stage = args.stage.slice(0, 200);
    if (args.pause !== undefined) change.pause = args.pause ?? undefined;
    if (args.limit !== undefined && "token" in args.by) change.limit = Math.min(500 * DOLLAR, Math.max(run.charged, Math.round(args.limit)));
    if (args.done !== undefined) change.done = args.done;
    if (args.score !== undefined) change.score = args.score;
    if (args.headline !== undefined) change.headline = args.headline.slice(0, 300);
    if (args.status !== undefined) change.status = args.status;
    const over = args.status && ["finished", "failed", "interrupted"].includes(args.status);
    if (over) Object.assign(change, { lease: undefined, leaseUntil: undefined, command: undefined, pause: undefined, stage: undefined });
    await ctx.db.patch(run._id, change);
    if (args.status && args.status !== run.status && !run.deletedAt) {
      const event = args.status === "finished" ? "run.finished" : args.status === "paused" ? "run.paused" : args.status === "failed" || args.status === "interrupted" ? "run.failed" : null;
      if (event) await announce(ctx, run.team, event, { ...summary({ ...run, ...change }), id: run.uuid });
    }
    return { updatedAt: now, deleted: Boolean(run.deletedAt) };
  },
});

export const uploadUrl = internalMutation({
  args: progress,
  handler: async (ctx, args) => { await writer(ctx, args); return await ctx.storage.generateUploadUrl(); },
});
export const addImage = internalMutation({
  args: { ...progress, name: v.string(), file: v.id("_storage") },
  handler: async (ctx, args) => {
    const run = await writer(ctx, args);
    const file = await ctx.db.system.get(args.file);
    if (!file || file.size > 3_000_000 || !/^(V\d\d-\d\d|home-(desktop|phone))\.jpg$/.test(args.name)) { if (file) await ctx.storage.delete(args.file); fail("invalid", "That picture can’t be kept."); }
    const old = await ctx.db.query("images").withIndex("by_run", (q) => q.eq("run", run._id).eq("name", args.name)).unique();
    if (old) { await ctx.storage.delete(old.file); await ctx.db.patch(old._id, { file: args.file }); }
    else await ctx.db.insert("images", { run: run._id, name: args.name, file: args.file });
  },
});

// Runners

/** Hands the oldest waiting test to a runner, or one whose runner went silent. */
export const claim = internalMutation({
  args: {},
  handler: async (ctx) => {
    const now = Date.now();
    const busy = await ctx.db.query("runs").withIndex("by_status", (q) => q.eq("place", "cloud").eq("status", "running")).take(200);
    const paused = await ctx.db.query("runs").withIndex("by_status", (q) => q.eq("place", "cloud").eq("status", "paused")).take(200);
    const lost = [...busy, ...paused].filter((r) => r.lease && (r.leaseUntil ?? 0) < now);
    const queued = await ctx.db.query("runs").withIndex("by_status", (q) => q.eq("place", "cloud").eq("status", "queued")).take(100);
    for (const run of [...lost, ...queued]) {
      if (run.deletedAt) { await ctx.db.patch(run._id, { status: "failed", lease: undefined }); continue; }
      if (run.status === "paused") { await ctx.db.patch(run._id, { lease: undefined, leaseUntil: undefined }); continue; } // waits for its owner, not for a runner
      if (run.attempts >= 4) {
        await ctx.db.patch(run._id, { status: run.done ? "interrupted" : "failed", lease: undefined, updatedAt: now });
        continue;
      }
      if (run.status === "queued" && busy.filter((b) => b.team === run.team).length >= AT_ONCE) continue;
      const lease = randomToken(16);
      await ctx.db.patch(run._id, { status: "running", lease, leaseUntil: now + LEASE, attempts: run.attempts + 1, updatedAt: now });
      const previous = await previousReport(ctx, run);
      return { lease, ...(await whole(ctx, run)), command: run.command ?? null, previous, signIn: await signIns.open(ctx, run) };
    }
    return null;
  },
});

/** The last finished report on the same website, to compare with. */
async function previousReport(ctx: MutationCtx | QueryCtx, run: Doc<"runs">) {
  const earlier = await ctx.db.query("runs").withIndex("by_team_date", (q) => q.eq("team", run.team).eq("deletedAt", undefined).lt("date", run.date)).order("desc").take(100);
  const match = earlier.find((r) => r.host === run.host && r.status === "finished");
  return match ? { uuid: match.uuid, body: match.body } : null;
}

/** Says the runner is alive and collects what the person asked for. */
export const beat = internalMutation({
  args: { uuid: v.string(), lease: v.string() },
  handler: async (ctx, args) => {
    const run = await writer(ctx, { uuid: args.uuid, by: { lease: args.lease } });
    await ctx.db.patch(run._id, { leaseUntil: Date.now() + LEASE, command: undefined });
    return { command: run.deletedAt ? ("cancel" as const) : (run.command ?? null), limit: run.limit, charged: run.charged };
  },
});

/** Gives a test back, such as when the server restarts. The next runner goes on from the visitors who finished. */
export const letGo = internalMutation({
  args: { uuid: v.string(), lease: v.string(), paused: v.boolean() },
  handler: async (ctx, args) => {
    const run = await writer(ctx, { uuid: args.uuid, by: { lease: args.lease } });
    await ctx.db.patch(run._id, { lease: undefined, leaseUntil: undefined, status: args.paused ? "paused" : "queued", attempts: Math.max(0, run.attempts - 1), updatedAt: Date.now() });
  },
});

// Visitor sets

export const sets = internalQuery({
  args: { token: v.string(), team: teamArg },
  handler: async (ctx, args) => {
    const { team } = await caller(ctx, args.token, args.team, "runs:read");
    const rows = await ctx.db.query("visitorSets").withIndex("by_team", (q) => q.eq("team", team._id)).take(300);
    return rows.filter((s) => !s.deletedAt).map((s) => ({ id: s.setId, name: s.name, people: s.people, count: s.count, updatedAt: s.updatedAt }));
  },
});
export const saveSet = internalMutation({
  args: { token: v.string(), team: v.id("teams"), id: v.string(), name: v.string(), people: v.union(v.string(), v.null()), count: v.number() },
  handler: async (ctx, args) => {
    const { team } = await member(ctx, args.token, args.team);
    if (!/^[\w-]{1,64}$/.test(args.id) || (args.people?.length ?? 0) > BODY) fail("invalid", "Those visitors can’t be read.");
    const old = await ctx.db.query("visitorSets").withIndex("by_team_set", (q) => q.eq("team", team._id).eq("setId", args.id)).unique();
    const now = Date.now();
    const row = { name: text(args.name, "The name", 80), people: args.people ?? "[]", count: args.count, updatedAt: now, deletedAt: args.people === null ? now : undefined };
    if (old) return void (await ctx.db.patch(old._id, row));
    if (args.people === null) return;
    const all = await ctx.db.query("visitorSets").withIndex("by_team", (q) => q.eq("team", team._id)).take(300);
    if (all.filter((s) => !s.deletedAt).length >= 100) fail("invalid", "A team can keep 100 visitor sets. Delete one first.");
    await ctx.db.insert("visitorSets", { team: team._id, setId: args.id, ...row });
  },
});

/** What changed in the team since the last sync. Clients ask again from `now`, less a little overlap. */
export const changes = internalQuery({
  args: { token: v.string(), team: v.id("teams"), since: v.number() },
  handler: async (ctx, args) => {
    const { team } = await member(ctx, args.token, args.team);
    const now = Date.now(), from = Math.max(0, args.since - MINUTE / 6);
    const runs = await ctx.db.query("runs").withIndex("by_team_updated", (q) => q.eq("team", team._id).gt("updatedAt", from)).take(100);
    const sets = await ctx.db.query("visitorSets").withIndex("by_team", (q) => q.eq("team", team._id).gt("updatedAt", from)).take(300);
    const more = runs.length === 100;
    return {
      now: more ? runs[99]!.updatedAt : now, more,
      runs: runs.map((r) => ({ ...summary(r), deleted: Boolean(r.deletedAt) })),
      sets: sets.map((s) => ({ id: s.setId, name: s.name, people: s.people, deleted: Boolean(s.deletedAt) })),
      team: team.updatedAt > from ? { name: team.name, defaults: team.defaults } : null,
    };
  },
});
