// A test of one website with several audiences: one run per audience, all with the same address and settings, linked by a study.
// Each audience keeps its own report; the web app merges them into the combined report.
import { cut } from "./cut";
import { v } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import { internalMutation, internalQuery, type MutationCtx, type QueryCtx } from "./_generated/server";
import { combined, MOST_AUDIENCES, type Weight } from "./audiences";
import { caller } from "./access";
import { type Budget, budget, some } from "./bodies";
import { folderOf } from "./folders";
import { fail } from "./lib";
import { DOLLAR } from "./money";
import { remember } from "./projects";
import { audience, runKind } from "./schema";
import * as signIns from "./signIns";
import { canBePlayed, needsOf, startedFrom, startRuns } from "./runs";
import { mayPlayOnMac } from "./localMcp";
import { nameOf } from "./named";

const teamArg = v.union(v.id("teams"), v.null());
const weight = v.union(v.literal("equal"), v.literal("visitors"));
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
/** A run counts toward a combined grade only when it is a finished, graded report. */
const graded = (r: Doc<"runs">) => r.status === "finished" && r.score !== undefined && !r.condition;

/** An audience as kept, cut to the lengths a test keeps (see startRuns). */
export const keptAudience = (a: { set: string; name: string }) => ({ set: a.set.slice(0, 64), name: cut(a.name, 80) });
/** One audience's limit: from 10 to 50,000 credits, as one test's. */
export const fineLimit = (n: number) => Number.isFinite(n) && n >= DOLLAR / 10 && n <= 500 * DOLLAR;

export async function findStudy(ctx: QueryCtx | MutationCtx, team: Id<"teams">, uuid: string) {
  const s = await ctx.db.query("studies").withIndex("by_uuid", (q) => q.eq("uuid", uuid)).unique();
  if (!s || s.team !== team || s.deletedAt) fail("not_found", "That audience test doesn’t exist.");
  return s;
}
/** Each audience's test, in the study's order. A deleted one is null. */
async function testsOf(ctx: QueryCtx | MutationCtx, s: Doc<"studies">, room: Budget, known?: Map<string, Doc<"runs">>) {
  const out: (Doc<"runs"> | null)[] = [];
  let cut = false;
  for (const a of s.audiences) {
    if (!known?.has(a.run) && room.left <= 0) cut = true;
    const run = known?.get(a.run) ?? (await some(room, ctx.db.query("runs").withIndex("by_uuid", (q) => q.eq("uuid", a.run)), 1))[0];
    out.push(run && run.team === s.team && !run.deletedAt ? run : null);
  }
  return { tests: out, cut };
}
const brief = (r: Doc<"runs"> | null) => r && ({
  uuid: r.uuid, status: r.status, pause: r.pause ?? null, stage: r.stage ?? null, done: r.done, visitors: r.visitors, date: r.date, score: graded(r) ? r.score! : null, headline: r.headline ?? null, /** On a saved copy of the website. */ copy: Boolean(r.copy), charged: r.charged, chat: r.chat ?? null,
});
/**
 * What the backend knows of a study's grade: every audience's grade, combined as the study is weighted.
 * A test's `done` is what its runner counted with the engine's `completed()` (visits finished with an interview, apps/cloud/host/hosted.ts),
 * the same count the web's `overallOf` weighs, so the sidebar and the report agree.
 */
/** `known` are tests read already, by uuid. `cut` says that some couldn't be read; the grade is null then. */
export async function gradeOf(ctx: QueryCtx | MutationCtx, s: Doc<"studies">, room = budget(12_000_000), known?: Map<string, Doc<"runs">>) {
  const { tests, cut } = await testsOf(ctx, s, room, known), parts = tests.map((r) => ({ score: r && graded(r) ? r.score! : null, visitors: r && graded(r) ? r.done : 0 }));
  return { tests, cut, score: tests.every((r) => r && r.status === "finished") ? combined(parts, s.weight) : null };
}
async function shape(ctx: QueryCtx, s: Doc<"studies">, user?: Doc<"users">, room?: Budget) {
  const { tests, score } = await gradeOf(ctx, s, room), one = tests.find((r) => r !== null);
  return {
    uuid: s.uuid, host: s.host, project: await nameOf(ctx, s.team, s.host), weight: s.weight as Weight, createdAt: s.createdAt, score, mine: Boolean(user && s.by === user._id),
    /** What every audience got, for the words of a page none of whose reports is there yet. */ subject: one?.subject ? { type: one.subject, title: one.title ?? "", form: one.form ?? null } : null,
    matching: s.matching ? (JSON.parse(s.matching) as string[][]) : null, matchingFailed: s.matchingFailed === true,
    audiences: s.audiences.map((a, n) => ({ set: a.set, name: a.name, run: a.run, test: brief(tests[n]!) })),
  };
}

/** One audience test with its audiences and how far each has got. */
export const get = internalQuery({
  args: { token: v.string(), team: teamArg, uuid: v.string() },
  handler: async (ctx, args) => {
    const { team, user } = await caller(ctx, args.token, args.team, "runs:read");
    return await shape(ctx, await findStudy(ctx, team._id, args.uuid), user);
  },
});

/** A website's audience tests, newest first. */
export const ofHost = internalQuery({
  args: { token: v.string(), team: teamArg, host: v.string() },
  handler: async (ctx, args) => {
    const { team, user } = await caller(ctx, args.token, args.team, "runs:read");
    const rows = await ctx.db.query("studies").withIndex("by_team_host", (q) => q.eq("team", team._id).eq("host", args.host.trim().toLowerCase().replace(/^www\./, ""))).order("desc").filter((q) => q.eq(q.field("deletedAt"), undefined)).take(20);
    const room = budget(), out = [];
    // One after another. One whose tests can't all be read is left out with those before it, and `more` on every row says so.
    for (const s of rows) { const one = await shape(ctx, s, user, room); if (room.more) break; out.push(one); }
    return out.map((s) => ({ ...s, more: room.more }));
  },
});

/** Starts one test per audience, all together or not at all. The web server has checked every body against the engine's format. */
export const create = internalMutation({
  args: {
    token: v.string(), team: teamArg, uuid: v.string(), host: v.string(), date: v.number(),
    source: v.union(v.literal("web"), v.literal("api"), v.literal("mcp"), v.literal("chat")),
    signedIn: v.optional(v.boolean()), kind: v.optional(runKind), folder: v.optional(v.string()),
    /** With source "chat": the chat app that plays every audience, one after another, on the person's Mac. */
    chat: v.optional(v.string()),
    /** The test someone pressed Test again on: the first group's of an audience test. */
    again: v.optional(v.string()),
    tests: v.array(v.object({ uuid: v.string(), body: v.string(), visitors: v.number(), limit: v.number(), audience })),
  },
  handler: async (ctx, { token, team: teamId, folder, tests, chat, again, ...args }) => {
    const { team, user, program } = await caller(ctx, token, teamId, "runs:write");
    if (args.source === "chat") { await mayPlayOnMac(ctx, token, user, team, true); if (args.signedIn) fail("invalid", "A chat app never signs in to the website."); }
    if (!UUID.test(args.uuid)) fail("invalid", "That test can’t be read.");
    if (tests.length < 2 || tests.length > MOST_AUDIENCES) fail("invalid", `Choose from 2 to ${MOST_AUDIENCES} audiences.`);
    if (new Set(tests.map((t) => keptAudience(t.audience).set)).size !== tests.length) fail("invalid", "Choose each audience once.");
    if (tests.some((t) => !fineLimit(t.limit))) fail("invalid", "Each audience’s limit must be from 10 to 50,000 credits.");
    if (args.kind === "quick") fail("invalid", "A quick check uses one group of visitors.");
    for (const id of [args.uuid, ...tests.map((t) => t.uuid)]) {
      if ((await ctx.db.query("runs").withIndex("by_uuid", (q) => q.eq("uuid", id)).unique()) || (await ctx.db.query("studies").withIndex("by_uuid", (q) => q.eq("uuid", id)).unique())) fail("taken", "Use a new id.");
    }
    if (new Set(tests.map((t) => t.uuid)).size !== tests.length) fail("taken", "Use a new id.");
    if (args.signedIn && (program || !user || !(await signIns.has(ctx, team._id, user._id, args.host)))) fail("invalid", "Sign in to the website first.");
    const host = args.host.trim().toLowerCase().replace(/^www\./, "").slice(0, 253), into = folder ? (await folderOf(ctx, team._id, folder))._id : undefined;
    if (args.source !== "chat") await canBePlayed(ctx, needsOf(tests.map((t) => t.body)));
    const from: (string | undefined)[] = [];
    for (const t of tests) from.push(await startedFrom(ctx, team._id, again, t.body, keptAudience(t.audience).set));
    await startRuns(ctx, team, user?._id, tests.map((t, n) => ({
      uuid: t.uuid, again: from[n], body: t.body, visitors: t.visitors, limit: t.limit, host, date: args.date, source: args.source, place: args.source === "chat" ? ("mac" as const) : ("cloud" as const), chat: args.source === "chat" ? (chat ?? "Chat app") : undefined, signedIn: args.signedIn, kind: args.kind, folder: into, study: args.uuid, audience: t.audience,
    })));
    const audiences = tests.map((t) => ({ ...keptAudience(t.audience), run: t.uuid }));
    await ctx.db.insert("studies", { team: team._id, uuid: args.uuid, host, audiences, weight: "equal", by: user?._id, createdAt: Date.now() });
    await remember(ctx, team._id, host, audiences);
    return { study: args.uuid, runs: tests.map((t) => t.uuid) };
  },
});

/** Starts a study from the backend itself, for a schedule. Credit and limits are checked as for any test. */
export async function startStudy(ctx: MutationCtx, team: Doc<"teams">, by: Id<"users">, uuid: string, host: string, tests: { uuid: string; body: string; visitors: number; limit: number; audience: { set: string; name: string } }[], extra: { folder?: Id<"folders">; schedule?: Id<"schedules">; kind?: "full" | "quick"; signedIn?: boolean }) {
  const now = Date.now();
  if (tests.length < 2 || tests.length > MOST_AUDIENCES || new Set(tests.map((t) => keptAudience(t.audience).set)).size !== tests.length) fail("invalid", `Choose from 2 to ${MOST_AUDIENCES} different audiences.`);
  if (tests.some((t) => !fineLimit(t.limit))) fail("invalid", "Each audience’s limit must be from 10 to 50,000 credits.");
  await startRuns(ctx, team, by, tests.map((t) => ({ ...t, host, date: now, source: "schedule" as const, place: "cloud" as const, ...extra, study: uuid })));
  const audiences = tests.map((t) => ({ ...keptAudience(t.audience), run: t.uuid }));
  await ctx.db.insert("studies", { team: team._id, uuid, host, audiences, weight: "equal", by, createdAt: now });
}

/** How the combined grade counts each audience. Viewers can switch it on their screen; this keeps it for everyone. */
export const setWeight = internalMutation({
  args: { token: v.string(), team: teamArg, uuid: v.string(), weight },
  handler: async (ctx, args) => {
    const { team } = await caller(ctx, args.token, args.team, "runs:write");
    const s = await findStudy(ctx, team._id, args.uuid);
    if (s.weight !== args.weight) await ctx.db.patch(s._id, { weight: args.weight });
  },
});

/**
 * Before the one matching pass after every audience has finished: says whether to run it, so two people opening the report pay once.
 * "done" when a result is kept, "busy" while someone else's pass may still be going. A pass that was paid for and failed keeps an empty
 * result, so nothing runs it again by itself; `again` is a person's "Try again".
 */
export const claimMatching = internalMutation({
  args: { token: v.string(), team: teamArg, uuid: v.string(), again: v.optional(v.boolean()) },
  handler: async (ctx, args) => {
    const { team } = await caller(ctx, args.token, args.team, "runs:write");
    const s = await findStudy(ctx, team._id, args.uuid), now = Date.now();
    if (s.matching && !(args.again && s.matchingFailed)) return "done" as const;
    if (s.matchingAt && now - s.matchingAt < 10 * 60_000) return "busy" as const;
    const { tests } = await gradeOf(ctx, s);
    if (!tests.every((r) => r === null || ["finished", "failed", "interrupted"].includes(r.status))) fail("invalid", "The audiences are still running.");
    await ctx.db.patch(s._id, { matchingAt: now });
    return "go" as const;
  },
});
/**
 * After a claimed pass failed. Unpaid (Claude never answered): the claim is let go, so the next person can run it.
 * Paid (Claude answered but the answer couldn't be used or kept): an empty result marked failed, so it isn't paid for again unasked.
 */
export const releaseMatching = internalMutation({
  args: { token: v.string(), team: teamArg, uuid: v.string(), paid: v.boolean() },
  handler: async (ctx, args) => {
    const { team } = await caller(ctx, args.token, args.team, "runs:write");
    const s = await findStudy(ctx, team._id, args.uuid);
    if (s.matching && !s.matchingFailed) return; // someone else's pass was kept meanwhile
    await ctx.db.patch(s._id, args.paid ? { matching: "[]", matchingFailed: true, matchingAt: undefined } : { matchingAt: undefined });
  },
});
export const saveMatching = internalMutation({
  args: { token: v.string(), team: teamArg, uuid: v.string(), groups: v.array(v.array(v.string())) },
  handler: async (ctx, args) => {
    const { team } = await caller(ctx, args.token, args.team, "runs:write");
    const s = await findStudy(ctx, team._id, args.uuid);
    const groups = args.groups.slice(0, 200).map((g) => [...new Set(g.map((k) => k.slice(0, 200)))].slice(0, MOST_AUDIENCES * 20)).filter((g) => g.length > 1);
    await ctx.db.patch(s._id, { matching: JSON.stringify(groups), matchingAt: Date.now(), matchingFailed: undefined });
  },
});
