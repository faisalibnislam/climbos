// The Mac app's local MCP server: a chat app on the person's Mac (Claude Desktop, ChatGPT, Claude Code) does climbOS's AI work
// on their own plan. Who may use it, the jobs it picks up, and what Spending shows for them. Nothing here ever calls Claude:
// a job is finished only by an answer the chat app submitted, checked by the web server against the same schema as the API path.
import { budget, some } from "./bodies";
import { cut } from "./cut";
import { v } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import { internalMutation, internalQuery, type MutationCtx, type QueryCtx } from "./_generated/server";
import { atLeast, isPlatformOwner, limit, membership, note, onlyOwner, person, platformOwner, type Role } from "./access";
import { fail, MINUTE } from "./lib";
import { internal } from "./_generated/api";
import { calledIn } from "./named";
import { WAITING } from "./listen";
import { macTooOld } from "./reads";
import { emptied, handTo, letGo, type Holds } from "./chatHeld";
import { heldBy } from "./schema";

type Ctx = QueryCtx | MutationCtx;
const teamArg = v.union(v.id("teams"), v.null());
const kind = v.union(v.literal("visitors"), v.literal("describe"), v.literal("ask"), v.literal("askAll"), v.literal("search"), v.literal("match"), v.literal("assistant"), v.literal("suggest"), v.literal("translate"), v.literal("rewrite"), v.literal("work"), v.literal("brief"), v.literal("review"), v.literal("asked"));
/** A chat app that took a job and went quiet for this long lets another take it over. The job itself never times out. */
export const CLAIM = 30 * MINUTE;
/** An answer being worked through holds its question this long, so the same answer sent twice counts once. */
export const ANSWERING = 5 * MINUTE;
/** The most people the Admin console lists for one team at once. */
export const MOST_PEOPLE = 1000;
const NO_ACCESS = "Local MCP isn’t on for you in this team.";

// Who may use it

/** A team of the platform owner's: the only ones with the Mac app and local MCP. */
export async function ownersTeam(ctx: Ctx, team: Doc<"teams">) {
  const owner = await ctx.db.get(team.owner);
  return Boolean(owner && isPlatformOwner(owner.email));
}
const teamHas = (team: Doc<"teams">) => team.localMcp !== false;
/** The Mac app in this team: the platform owner, and the people of the owner's own teams. */
export async function macAppIn(ctx: Ctx, user: Doc<"users">, team: Doc<"teams">, m: Doc<"members"> | null) {
  return (user.staff && isPlatformOwner(user.email)) || Boolean(m && (await ownersTeam(ctx, team)));
}
/** The Mac app anywhere: the Mac app's sign-in asks this, and so does every call from it. */
export async function hasMacApp(ctx: Ctx, user: Doc<"users">) {
  if (user.staff && isPlatformOwner(user.email)) return true;
  for (const m of await ctx.db.query("members").withIndex("by_user", (q) => q.eq("user", user._id)).take(100)) {
    const team = await ctx.db.get(m.team);
    if (team && !team.deletedAt && (await macAppIn(ctx, user, team, m))) return true;
  }
  return false;
}
/** Local MCP for this person in this team. It also needs the Mac app. */
export async function localMcpIn(ctx: Ctx, user: Doc<"users">, team: Doc<"teams">, m: Doc<"members"> | null) {
  if (!m || !(await macAppIn(ctx, user, team, m)) || !(await ownersTeam(ctx, team))) return false;
  return m.localMcp ?? teamHas(team);
}

/** Someone in the Mac app, in this team, with local MCP on. Viewers may read; starting work needs `least`. */
export async function macPerson(ctx: Ctx, token: string, teamId: Id<"teams"> | null, least: Role = "member") {
  const found = await person(ctx, token);
  if (found.session.client !== "mac") fail("forbidden", "Local MCP works only in the climbOS Mac app.");
  if (!teamId) fail("invalid", "Choose a team.");
  const team = await ctx.db.get(teamId), m = await membership(ctx, found.user._id, teamId);
  if (!team || team.deletedAt || !m) fail("not_found", "That team doesn’t exist, or you aren’t in it.");
  if (!(await localMcpIn(ctx, found.user, team, m))) fail("forbidden", NO_ACCESS);
  if (!atLeast(m.role, least)) fail("forbidden", "Viewers can read reports but can’t start work. Ask an admin to make you a member.");
  return { ...found, team, role: m.role };
}

// What the page and the chat app see

const shown = (j: Doc<"chatJobs">) => ({
  uuid: j.uuid, kind: j.kind, label: j.label, app: j.app, status: j.status, step: j.step, steps: j.steps,
  question: j.question ?? null, result: j.result ?? null, error: j.error ?? null, createdAt: j.createdAt, updatedAt: j.updatedAt,
});
async function jobOf(ctx: Ctx, team: Id<"teams">, uuid: string) {
  const j = await ctx.db.query("chatJobs").withIndex("by_uuid", (q) => q.eq("uuid", uuid)).unique();
  if (!j || j.team !== team) fail("not_found", "That job doesn’t exist.");
  return j;
}

/** Whether local MCP shows here at all, and the chat app last seen. `mac` says whether this person's Mac may play this team's tests. Never fails, so the page can simply hide it. */
export const status = internalQuery({
  args: { token: v.string(), team: teamArg },
  handler: async (ctx, args) => {
    const off = { on: false as const, mac: false };
    if (!args.team) return off;
    const found = await person(ctx, args.token).catch(() => null);
    if (!found || found.session.client !== "mac") return off;
    const team = await ctx.db.get(args.team), m = await membership(ctx, found.user._id, args.team);
    if (!team || team.deletedAt || !m) return off;
    if (!(await localMcpIn(ctx, found.user, team, m))) return { ...off, mac: await macAppIn(ctx, found.user, team, m) };
    const open = await ctx.db.query("chatJobs").withIndex("by_by", (q) => q.eq("by", found.user._id).eq("team", args.team!).eq("status", "waiting")).take(50);
    const tests = (await waitingTests(ctx, found.user._id, args.team)).length;
    return { on: true as const, mac: true, canStart: atLeast(m.role, "member"), seen: found.user.chatSeen ?? null, waiting: open.length + tests };
  },
});

/** The team's jobs: open ones and the latest done. Everyone in the team with access may read them. */
export const list = internalQuery({
  args: { token: v.string(), team: teamArg },
  handler: async (ctx, args) => {
    const { team, user } = await macPerson(ctx, args.token, args.team, "viewer");
    return (await ctx.db.query("chatJobs").withIndex("by_team", (q) => q.eq("team", team._id)).order("desc").take(40)).map((j) => shownTo(j, user._id));
  },
});
/** The open question can hold customer notes or a report's text: only the person whose job it is sees it, and what the job holds. */
const shownTo = (j: Doc<"chatJobs">, user: Id<"users">) => (j.by === user ? shown(j) : { ...shown(j), question: null });
export const get = internalQuery({
  args: { token: v.string(), team: teamArg, uuid: v.string() },
  handler: async (ctx, args) => {
    const { team, user } = await macPerson(ctx, args.token, args.team, "viewer");
    const j = await jobOf(ctx, team._id, args.uuid);
    return j.by === user._id ? { ...shown(j), input: j.input, answers: j.answers } : { ...shownTo(j, user._id), input: "{}", answers: "{}" };
  },
});

// The jobs themselves

/** Queues work for the chat app. The web server then sets its first question with `save`. */
export const create = internalMutation({
  args: { token: v.string(), team: teamArg, kind, label: v.string(), app: v.string(), input: v.string(), steps: v.number(), /** What waits for it, and the hold of whoever took that. */ holds: v.optional(v.object({ ...heldBy.fields, hold: v.string() })) },
  handler: async (ctx, args) => {
    const { team, user } = await macPerson(ctx, args.token, args.team);
    if ((["work", "brief", "review", "asked"].includes(args.kind) ? args.kind : undefined) !== args.holds?.what) fail("invalid", "That can’t be handed to a chat app.");
    if (args.input.length > 400_000) fail("invalid", "That is too much to hand to a chat app at once.");
    await limit(ctx, `chatJobs:${team._id}:${user._id}`, 120, 60 * MINUTE, "That is a lot of work at once. Let the chat app catch up first.");
    const now = Date.now(), uuid = crypto.randomUUID(), { hold, ...holds } = args.holds ?? {}, act = args.holds && (await handTo(ctx, team._id, args.holds, hold!, uuid));
    await ctx.db.insert("chatJobs", {
      team: team._id, by: user._id, uuid, kind: args.kind, label: cut(args.label, 160), app: args.app.trim().slice(0, 40) || "Chat app", status: "waiting",
      input: args.input, answers: "{}", step: 0, steps: Math.max(1, Math.min(200, Math.round(args.steps))), createdAt: now, updatedAt: now, ...(act ? { holds: holds as Holds, act } : {}),
      ...(holdsNotes(args.input) ? { notesUntil: now + NOTES_KEPT } : {}),
    });
    return uuid;
  },
});

/**
 * Keeps what the web server worked out after an answer: the answers so far, then the next question, or the result.
 * Only the person whose job it is, from the Mac app. A finished or cancelled job doesn't change again.
 */
export const save = internalMutation({
  args: {
    token: v.string(), team: teamArg, uuid: v.string(), answers: v.string(), step: v.number(), app: v.optional(v.string()),
    question: v.optional(v.string()), result: v.optional(v.string()), error: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const { team, user } = await macPerson(ctx, args.token, args.team);
    const j = await jobOf(ctx, team._id, args.uuid);
    if (j.by !== user._id) fail("forbidden", "Only the person who started this job can answer it.");
    // What waited for it got its result before this was said, and that ended the job.
    if (j.holds && j.status === "done" && args.result !== undefined) return shown(j);
    if (j.status === "done" || j.status === "failed" || j.status === "cancelled") fail("invalid", j.status === "cancelled" ? "This job was cancelled in climbOS." : "This job is finished already.");
    if ([args.answers, args.question ?? "", args.result ?? ""].some((x) => x.length > 600_000)) fail("invalid", "That answer is too long.");
    if (heavy(j.input, args.answers, args.question ?? "", args.result ?? "")) fail("invalid", "That answer is too long.");
    const done = args.result !== undefined, failed = !done && args.error !== undefined;
    await ctx.db.patch(j._id, {
      ...(done || failed ? { input: forgetNotes(j.input), notesUntil: undefined } : {}),
      answers: args.answers, step: Math.max(0, Math.round(args.step)), steps: Math.max(j.steps, Math.round(args.step) + (done ? 0 : 1)),
      question: done || failed ? undefined : args.question, result: args.result, error: args.error?.slice(0, 500),
      ...(done || failed ? emptied(j) : {}),
      status: done ? "done" : failed ? "failed" : j.status === "working" ? "working" : "waiting", ...(args.app ? { app: args.app.slice(0, 40) } : {}), updatedAt: Date.now(),
      answering: undefined, ...(j.status === "working" && !done && !failed ? { claimedUntil: Date.now() + CLAIM } : {}),
    });
    if (failed) await letGo(ctx, j, args.error);
    return shown((await ctx.db.get(j._id))!);
  },
});
/** One row holds a megabyte, and a letter of Chinese or Arabic is two or three bytes. */
const heavy = (...all: string[]) => all.reduce((n, x) => n + new TextEncoder().encode(x).length, 0) > 950_000;

/**
 * Before the web server works through a chat app's answer: holds the open question, so the same answer sent twice, or by two
 * chat apps at once, counts once. Only the person whose job it is. `save` lets go; a hold left by a crash ends by itself.
 */
export const hold = internalMutation({
  args: { token: v.string(), team: teamArg, uuid: v.string(), step: v.number() },
  handler: async (ctx, args) => {
    const { team, user } = await macPerson(ctx, args.token, args.team), now = Date.now();
    const j = await jobOf(ctx, team._id, args.uuid);
    if (j.by !== user._id) fail("forbidden", "Only the person who started this job can answer it.");
    if (j.status !== "waiting" && j.status !== "working") fail("invalid", j.status === "cancelled" ? "This job was cancelled in climbOS." : "This job is finished already.");
    if (!j.question || j.step !== args.step) fail("taken", "That question was answered already. Call next_job.");
    if ((j.answering ?? 0) > now) fail("taken", "An answer to this question is being worked through already. Call next_job in a moment.");
    await ctx.db.patch(j._id, { answering: now + ANSWERING, status: "working", updatedAt: now });
    return { question: j.question, answers: j.answers, input: j.input };
  },
});

/** Chat tests of this person in this team that wait for a chat app: new, or given back when it went quiet. */
const waitingTests = (ctx: Ctx, user: Id<"users">, team: Id<"teams">) => waitingOnMac(ctx, user, team, true);
/**
 * Tests of this person in this team that nobody plays and that a Mac may go on with, the oldest first: for a chat app, or for the app's own Claude.
 * Not those that wait for their owner, and no version before the one it follows is done.
 */
export async function waitingOnMac(ctx: Ctx, user: Id<"users">, team: Id<"teams">, chat: boolean) {
  const out: Doc<"runs">[] = [], room = budget();
  for (const status of ["queued", "running", "paused"] as const) {
    for (const r of await some(room, ctx.db.query("runs").withIndex("by_team_status", (q) => q.eq("team", team).eq("place", "mac").eq("status", status)), 100)) {
      // Without a chat app a pause is somebody's to end, but for one: when Google can't be reached, the test goes on by itself.
      if ((r.source === "chat") !== chat || r.by !== user || r.deletedAt || (r.pause === "owner" && r.stage !== WAITING) || (!chat && r.pause && r.stage !== WAITING) || (r.lease && (r.leaseUntil ?? 0) > Date.now())) continue;
      if (r.pair && r.side && (await ctx.db.query("runs").withIndex("by_pair", (q) => q.eq("pair", r.pair)).take(4)).some((x) => (x.side ?? 0) < r.side! && !x.deletedAt && ["queued", "running", "paused"].includes(x.status))) continue;
      out.push(r);
    }
  }
  return out.sort((a, b) => a.date - b.date || (a.side ?? 0) - (b.side ?? 0));
}

/** Names and addresses that only somebody's own computer or network reaches, as the engine's `isPrivate` knows them (a test compares the two). */
export function privateHost(host: string) {
  const h = host.toLowerCase().replace(/^(\[.*\]|[^:]*):\d+$/, "$1").replace(/\.$/, "");
  return h === "localhost" || /\.(localhost|local|internal|home|lan|test)$/.test(h) || h.includes(":") || /^(0|10|127|169\.254|192\.168|172\.(1[6-9]|2\d|3[01]))\.[\d.]+$/.test(h);
}
/** What only the Mac that had a test may have for it: the person's sign-in, which never leaves that Mac, or its network. Null when any Mac can play it: whatever was made ready for a test is in the cloud before it starts. */
export const onlyThere = (r: Pick<Doc<"runs">, "signedIn" | "near" | "subject" | "host">) => (r.signedIn ? ("signIn" as const) : r.near || (!r.subject && privateHost(r.host)) ? ("network" as const) : null);
/** When a test was last really played on a Mac, or somebody last did something to it. A Mac that took it and was refused by its app doesn't count. */
export const lastPlayed = (r: Pick<Doc<"runs">, "taking" | "leaseUntil" | "updatedAt">) => Math.max(r.taking ? r.taking.until : (r.leaseUntil ?? 0), r.updatedAt);

/**
 * What the chat app should do next: a test to play (the Mac app then takes it), or the oldest open job, which it now holds.
 * A job held by a chat app that went quiet is handed out again; nothing ever moves to the paid API.
 */
export const next = internalMutation({
  args: { token: v.string(), team: teamArg, app: v.string(), /** Which Mac it runs on, and what the app there plays beyond what 1.7.9 did. An older app says neither. */ mac: v.optional(v.string()), plays: v.optional(v.array(v.string())) },
  handler: async (ctx, args) => {
    const { team, user } = await macPerson(ctx, args.token, args.team), now = Date.now(), app = args.app.trim().slice(0, 40) || "Chat app";
    await seenBy(ctx, user, app);
    const tests = await waitingTests(ctx, user._id, team._id), test = tests.find((r) => { if (macTooOld(r, args.plays)) return false; const whose = r.mac ?? r.taking?.mac; return !onlyThere(r) || !whose || whose === args.mac; });
    if (test) return { test: test.uuid, host: await calledIn(ctx, team._id, test.host) };
    for (const status of ["working", "waiting"] as const) {
      for (const j of await ctx.db.query("chatJobs").withIndex("by_by", (q) => q.eq("by", user._id).eq("team", team._id).eq("status", status)).take(50)) {
        // Another chat app holds it until it goes quiet; the same app asking again gets it back.
        if (!j.question || (j.status === "working" && j.app !== app && (j.claimedUntil ?? 0) > now)) continue;
        await ctx.db.patch(j._id, { status: "working", app, claimedUntil: now + CLAIM, updatedAt: now });
        return { job: shown((await ctx.db.get(j._id))!) };
      }
    }
    // Otherwise the person would wait for a test that this app never takes.
    const old = tests.map((r) => macTooOld(r, args.plays)).find((why) => why !== null);
    // Nor would they know why another Mac has nothing to do while a test of its neighbour's network waits.
    const away = tests.find((r) => onlyThere(r) && !macTooOld(r, args.plays));
    return { none: true as const, ...(old ? { old } : {}), ...(!old && away ? { there: `The test of ${await calledIn(ctx, team._id, away.host)} can be played by only the Mac it was started on.` } : {}) };
  },
});

/** Stops a job that waits or runs. Its owner, or the team's admins. */
export const cancel = internalMutation({
  args: { token: v.string(), team: teamArg, uuid: v.string() },
  handler: async (ctx, args) => {
    const { team, user, role } = await macPerson(ctx, args.token, args.team);
    const j = await jobOf(ctx, team._id, args.uuid);
    if (j.by !== user._id && !atLeast(role, "admin")) fail("forbidden", "Only the person who started this job, or an admin, can cancel it.");
    if (j.status === "waiting" || j.status === "working") {
      await ctx.db.patch(j._id, { status: "cancelled", input: forgetNotes(j.input), notesUntil: undefined, question: undefined, answering: undefined, updatedAt: Date.now(), ...emptied(j) });
      await letGo(ctx, j);
      if (j.kind === "match") await releaseMatching(ctx, team._id, j.input);
    }
    return shown((await ctx.db.get(j._id))!);
  },
});

/** How long a chat app has to finish a visitors job before its customer notes are deleted. */
const NOTES_KEPT = 120 * MINUTE;
const holdsNotes = (input: string) => { try { return typeof (JSON.parse(input) as { evidence?: unknown }).evidence === "string"; } catch { return false; } };

/** Hourly: a visitors job still holding customer notes after 2 hours fails, and the notes and its open question go. */
export const forgetOldNotes = internalMutation({
  args: {},
  returns: v.null(),
  handler: async (ctx) => {
    const now = Date.now(), old = await ctx.db.query("chatJobs").withIndex("by_notes", (q) => q.gt("notesUntil", 0).lt("notesUntil", now)).take(200);
    for (const j of old) {
      const open = j.status === "waiting" || j.status === "working";
      await ctx.db.patch(j._id, {
        input: forgetNotes(j.input), notesUntil: undefined, question: undefined, answering: undefined, updatedAt: now,
        ...(open ? { status: "failed" as const, error: "No chat app finished this within 2 hours, so its customer notes were deleted. Start it again." } : {}),
      });
    }
    if (old.length === 200) await ctx.scheduler.runAfter(0, internal.localMcp.forgetOldNotes, {});
    return null;
  },
});

/** Customer notes a visitors job wrote from are needed only while it runs. Its one-line `basedOn` stays. */
function forgetNotes(input: string): string {
  try {
    const { evidence, ...rest } = JSON.parse(input) as Record<string, unknown>;
    return evidence === undefined ? input : JSON.stringify(rest);
  } catch { return input; }
}

/** A matching job that stops lets go of the audience test's claim, so "Try again" can start another pass. A kept result stays. */
async function releaseMatching(ctx: MutationCtx, team: Id<"teams">, input: string) {
  let study: unknown;
  try { study = (JSON.parse(input) as { study?: unknown }).study; } catch { return; }
  if (typeof study !== "string") return;
  const s = await ctx.db.query("studies").withIndex("by_uuid", (q) => q.eq("uuid", study)).unique();
  if (!s || s.team !== team || (s.matching && !s.matchingFailed)) return;
  await ctx.db.patch(s._id, { matchingAt: undefined });
}

async function seenBy(ctx: MutationCtx, user: Doc<"users">, app: string) {
  const at = Date.now();
  if (user.chatSeen?.app === app && at - user.chatSeen.at < 30_000) return;
  await ctx.db.patch(user._id, { chatSeen: { app, at } });
}
/** A chat app spoke to the Mac app: Settings shows it as connected. */
export const seen = internalMutation({
  args: { token: v.string(), team: teamArg, app: v.string() },
  handler: async (ctx, args) => {
    const { user } = await macPerson(ctx, args.token, args.team, "viewer");
    await seenBy(ctx, user, args.app.trim().slice(0, 40) || "Chat app");
  },
});

// Spending

export type ChatLine = { id: string; kind: "test" | "visitors" | "questions" | "search" | "assistant" | "translate" | "rewrite" | NonNullable<Doc<"chatJobs">["act"]>; label: string; by: Id<"users">; at: number; chat: string; run: string | null };
const LINE_KIND: Partial<Record<Doc<"chatJobs">["kind"], ChatLine["kind"]>> = { visitors: "visitors", describe: "visitors", ask: "questions", askAll: "questions", search: "search", match: "test", assistant: "assistant", suggest: "visitors", translate: "translate", rewrite: "rewrite" };
/** Work chat apps finished for the team: no credit, shown as $0 so the team sees what happened. */
export async function chatLines(ctx: QueryCtx, team: Id<"teams">, from: number, to: number): Promise<ChatLine[]> {
  const jobs = await ctx.db.query("chatJobs").withIndex("by_team", (q) => q.eq("team", team).gte("createdAt", from).lt("createdAt", to)).take(2000);
  return jobs.filter((j) => j.status === "done").map((j) => ({ id: j.uuid, kind: j.act ?? LINE_KIND[j.kind] ?? "test", label: j.label, by: j.by, at: j.createdAt, chat: j.app, run: null }));
}

// Staff switches

const NOT_THEIRS = "The Mac app and local MCP are only for the platform owner’s own teams.";
/** Local MCP in one of the owner's teams, and each person's own switch, for the Admin console. */
export const adminOf = internalQuery({
  /** How many people to list, oldest members first: the console asks for more as it is paged down. */
  args: { token: v.string(), team: v.id("teams"), limit: v.optional(v.number()) },
  handler: async (ctx, args) => {
    await onlyOwner(ctx, args.token);
    const team = await ctx.db.get(args.team);
    if (!team || team.deletedAt) fail("not_found", "That team doesn’t exist.");
    if (!(await ownersTeam(ctx, team))) fail("invalid", NOT_THEIRS);
    const most = Math.max(1, Math.min(MOST_PEOPLE, Math.round(args.limit ?? 100))), people = [];
    const members = await ctx.db.query("members").withIndex("by_team", (q) => q.eq("team", team._id)).take(most + 1);
    for (const m of members.slice(0, most)) {
      const u = await ctx.db.get(m.user);
      if (u) people.push({ id: u._id, email: u.email, name: u.name, role: m.role, localMcp: m.localMcp ?? null, /** Whether they have it now. */ has: m.localMcp ?? teamHas(team) });
    }
    return { localMcp: teamHas(team), people, more: members.length > most };
  },
});

/** Turns local MCP on or off for one of the owner's teams, or for one person in it (null: back to the team's switch). Needs a fresh authenticator code. */
export const adminSet = internalMutation({
  args: { token: v.string(), team: v.id("teams"), user: v.optional(v.id("users")), on: v.union(v.boolean(), v.null()) },
  handler: async (ctx, args) => {
    const me = await platformOwner(ctx, args.token), team = await ctx.db.get(args.team);
    if (!team || team.deletedAt) fail("not_found", "That team doesn’t exist.");
    if (!(await ownersTeam(ctx, team))) fail("invalid", NOT_THEIRS);
    const value = args.on === null ? undefined : args.on, state = args.on === null ? "back to the team’s setting" : args.on ? "on" : "off";
    if (args.user) {
      const m = await membership(ctx, args.user, team._id);
      if (!m) fail("not_found", "That person isn’t in this team.");
      await ctx.db.patch(m._id, { localMcp: value });
      await note(ctx, `climbOS staff (${me.user.email}) set local MCP ${state} for a person`, { team: team._id, user: args.user });
    } else {
      await ctx.db.patch(team._id, { localMcp: value });
      await note(ctx, `climbOS staff (${me.user.email}) set local MCP ${state} for the team`, { team: team._id });
    }
  },
});

/**
 * A test that a chat app plays: the Mac app and local MCP must both be on, and a chat test is started and taken only from a
 * session the Mac app signed in (never a browser, an API key or a connected app). Used where tests start and where the Mac takes one.
 */
export async function mayPlayOnMac(ctx: Ctx, token: string, user: Doc<"users"> | undefined, team: Doc<"teams">, chat: boolean) {
  if (!user) fail("forbidden", "Only a person can play a test on a Mac.");
  if (chat && (token.startsWith("cos_") || (await person(ctx, token)).session.client !== "mac")) fail("forbidden", "A chat app plays tests only from the climbOS Mac app.");
  const m = await membership(ctx, user._id, team._id);
  if (!(await macAppIn(ctx, user, team, m))) fail("forbidden", "The Mac app isn’t on for you in this team.");
  if (chat && !(await localMcpIn(ctx, user, team, m))) fail("forbidden", NO_ACCESS);
}
