// The Mac app's local MCP server: a chat app on the person's Mac (Claude Desktop, ChatGPT, Claude Code) does climbOS's AI work
// on their own plan. Who may use it, the jobs it picks up, and what Spending shows for them. Nothing here ever calls Claude:
// a job is finished only by an answer the chat app submitted, checked by the web server against the same schema as the API path.
import { v } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import { internalMutation, internalQuery, type MutationCtx, type QueryCtx } from "./_generated/server";
import { atLeast, isPlatformOwner, limit, membership, note, person, provedStaff, staff, type Role } from "./access";
import { fail, MINUTE } from "./lib";

type Ctx = QueryCtx | MutationCtx;
const teamArg = v.union(v.id("teams"), v.null());
const kind = v.union(v.literal("visitors"), v.literal("describe"), v.literal("ask"), v.literal("askAll"), v.literal("search"), v.literal("match"), v.literal("assistant"));
/** A chat app that took a job and went quiet for this long lets another take it over. The job itself never times out. */
export const CLAIM = 30 * MINUTE;
const NO_ACCESS = "Local MCP isn’t on for you in this team. climbOS staff can turn it on.";

// Who may use it

/** The platform owner, and teams the platform owner owns, have local MCP unless staff turned it off. */
async function teamDefault(ctx: Ctx, team: Doc<"teams">) {
  if (team.localMcp !== undefined) return team.localMcp;
  const owner = await ctx.db.get(team.owner);
  return Boolean(owner && isPlatformOwner(owner.email));
}
/** The Mac app in this team: staff always; others when staff switched it on for the team or for them. */
export function macAppIn(user: Doc<"users">, team: Doc<"teams">, m: Doc<"members"> | null) {
  return user.staff || Boolean(m && (m.macApp ?? team.macApp));
}
/** The Mac app anywhere: the Mac app's sign-in asks this. */
export async function hasMacApp(ctx: Ctx, user: Doc<"users">) {
  if (user.staff) return true;
  for (const m of await ctx.db.query("members").withIndex("by_user", (q) => q.eq("user", user._id)).take(100)) {
    const team = await ctx.db.get(m.team);
    if (team && !team.deletedAt && macAppIn(user, team, m)) return true;
  }
  return false;
}
/** Local MCP for this person in this team. It also needs the Mac app. */
export async function localMcpIn(ctx: Ctx, user: Doc<"users">, team: Doc<"teams">, m: Doc<"members"> | null) {
  if (!m || !macAppIn(user, team, m)) return false;
  if (m.localMcp !== undefined) return m.localMcp;
  return isPlatformOwner(user.email) || (await teamDefault(ctx, team));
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

/** Whether local MCP shows here at all, and the chat app last seen. Never fails, so the page can simply hide it. */
export const status = internalQuery({
  args: { token: v.string(), team: teamArg },
  handler: async (ctx, args) => {
    const off = { on: false as const };
    if (!args.team) return off;
    const found = await person(ctx, args.token).catch(() => null);
    if (!found || found.session.client !== "mac") return off;
    const team = await ctx.db.get(args.team), m = await membership(ctx, found.user._id, args.team);
    if (!team || team.deletedAt || !m || !(await localMcpIn(ctx, found.user, team, m))) return off;
    const open = await ctx.db.query("chatJobs").withIndex("by_by", (q) => q.eq("by", found.user._id).eq("team", args.team!).eq("status", "waiting")).take(50);
    const tests = (await waitingTests(ctx, found.user._id, args.team)).length;
    return { on: true as const, canStart: atLeast(m.role, "member"), seen: found.user.chatSeen ?? null, waiting: open.length + tests };
  },
});

/** The team's jobs: open ones and the latest done. Everyone in the team with access may read them. */
export const list = internalQuery({
  args: { token: v.string(), team: teamArg },
  handler: async (ctx, args) => {
    const { team } = await macPerson(ctx, args.token, args.team, "viewer");
    return (await ctx.db.query("chatJobs").withIndex("by_team", (q) => q.eq("team", team._id)).order("desc").take(40)).map(shown);
  },
});
export const get = internalQuery({
  args: { token: v.string(), team: teamArg, uuid: v.string() },
  handler: async (ctx, args) => {
    const { team } = await macPerson(ctx, args.token, args.team, "viewer");
    const j = await jobOf(ctx, team._id, args.uuid);
    return { ...shown(j), input: j.input, answers: j.answers };
  },
});

// The jobs themselves

/** Queues work for the chat app. The web server then sets its first question with `save`. */
export const create = internalMutation({
  args: { token: v.string(), team: teamArg, kind, label: v.string(), app: v.string(), input: v.string(), steps: v.number() },
  handler: async (ctx, args) => {
    const { team, user } = await macPerson(ctx, args.token, args.team);
    if (args.input.length > 400_000) fail("invalid", "That is too much to hand to a chat app at once.");
    await limit(ctx, `chatJobs:${team._id}:${user._id}`, 120, 60 * MINUTE, "That is a lot of work at once. Let the chat app catch up first.");
    const now = Date.now(), uuid = crypto.randomUUID();
    await ctx.db.insert("chatJobs", {
      team: team._id, by: user._id, uuid, kind: args.kind, label: args.label.slice(0, 160), app: args.app.trim().slice(0, 40) || "Chat app", status: "waiting",
      input: args.input, answers: "{}", step: 0, steps: Math.max(1, Math.min(200, Math.round(args.steps))), createdAt: now, updatedAt: now,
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
    if (j.status === "done" || j.status === "failed" || j.status === "cancelled") fail("invalid", j.status === "cancelled" ? "This job was cancelled in climbOS." : "This job is finished already.");
    if ([args.answers, args.question ?? "", args.result ?? ""].some((x) => x.length > 600_000)) fail("invalid", "That answer is too long.");
    const done = args.result !== undefined, failed = !done && args.error !== undefined;
    await ctx.db.patch(j._id, {
      answers: args.answers, step: Math.max(0, Math.round(args.step)), steps: Math.max(j.steps, Math.round(args.step) + (done ? 0 : 1)),
      question: done || failed ? undefined : args.question, result: args.result, error: args.error?.slice(0, 500),
      status: done ? "done" : failed ? "failed" : j.status === "working" ? "working" : "waiting", ...(args.app ? { app: args.app.slice(0, 40) } : {}), updatedAt: Date.now(),
    });
    return shown((await ctx.db.get(j._id))!);
  },
});

/** Chat tests of this person in this team that wait for a chat app: new, or given back when it went quiet. */
async function waitingTests(ctx: Ctx, user: Id<"users">, team: Id<"teams">) {
  const out: Doc<"runs">[] = [];
  for (const status of ["queued", "running", "paused"] as const) {
    for (const r of await ctx.db.query("runs").withIndex("by_team_status", (q) => q.eq("team", team).eq("place", "mac").eq("status", status)).take(100)) {
      if (r.source !== "chat" || r.by !== user || r.deletedAt || r.pause === "owner" || (r.lease && (r.leaseUntil ?? 0) > Date.now())) continue;
      out.push(r);
    }
  }
  return out.sort((a, b) => a.date - b.date);
}

/**
 * What the chat app should do next: a test to play (the Mac app then takes it), or the oldest open job, which it now holds.
 * A job held by a chat app that went quiet is handed out again; nothing ever moves to the paid API.
 */
export const next = internalMutation({
  args: { token: v.string(), team: teamArg, app: v.string() },
  handler: async (ctx, args) => {
    const { team, user } = await macPerson(ctx, args.token, args.team), now = Date.now(), app = args.app.trim().slice(0, 40) || "Chat app";
    await seenBy(ctx, user, app);
    const test = (await waitingTests(ctx, user._id, team._id))[0];
    if (test) return { test: test.uuid, host: test.host };
    for (const status of ["working", "waiting"] as const) {
      for (const j of await ctx.db.query("chatJobs").withIndex("by_by", (q) => q.eq("by", user._id).eq("team", team._id).eq("status", status)).take(50)) {
        if (!j.question) continue;
        await ctx.db.patch(j._id, { status: "working", app, claimedUntil: now + CLAIM, updatedAt: now });
        return { job: shown((await ctx.db.get(j._id))!) };
      }
    }
    return { none: true as const };
  },
});

/** Stops a job that waits or runs. Its owner, or the team's admins. */
export const cancel = internalMutation({
  args: { token: v.string(), team: teamArg, uuid: v.string() },
  handler: async (ctx, args) => {
    const { team, user, role } = await macPerson(ctx, args.token, args.team);
    const j = await jobOf(ctx, team._id, args.uuid);
    if (j.by !== user._id && !atLeast(role, "admin")) fail("forbidden", "Only the person who started this job, or an admin, can cancel it.");
    if (j.status === "waiting" || j.status === "working") await ctx.db.patch(j._id, { status: "cancelled", question: undefined, updatedAt: Date.now() });
    return shown((await ctx.db.get(j._id))!);
  },
});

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

export type ChatLine = { id: string; kind: "test" | "visitors" | "questions" | "search" | "assistant"; label: string; by: Id<"users">; at: number; chat: string; run: string | null };
const LINE_KIND: Record<Doc<"chatJobs">["kind"], ChatLine["kind"]> = { visitors: "visitors", describe: "visitors", ask: "questions", askAll: "questions", search: "search", match: "test", assistant: "assistant" };
/** Work chat apps finished for the team: no credit, shown as $0 so the team sees what happened. */
export async function chatLines(ctx: QueryCtx, team: Id<"teams">, from: number, to: number): Promise<ChatLine[]> {
  const jobs = await ctx.db.query("chatJobs").withIndex("by_team", (q) => q.eq("team", team).gte("createdAt", from).lt("createdAt", to)).take(2000);
  return jobs.filter((j) => j.status === "done").map((j) => ({ id: j.uuid, kind: LINE_KIND[j.kind], label: j.label, by: j.by, at: j.createdAt, chat: j.app, run: null }));
}

// Staff switches

/** A team's two switches and each person's override, for the Admin console. */
export const adminOf = internalQuery({
  args: { token: v.string(), team: v.id("teams") },
  handler: async (ctx, args) => {
    await staff(ctx, args.token);
    const team = await ctx.db.get(args.team);
    if (!team || team.deletedAt) fail("not_found", "That team doesn’t exist.");
    const people = [];
    for (const m of await ctx.db.query("members").withIndex("by_team", (q) => q.eq("team", team._id)).take(200)) {
      const u = await ctx.db.get(m.user);
      if (!u) continue;
      people.push({ id: u._id, email: u.email, name: u.name, role: m.role, staff: u.staff, localMcp: m.localMcp ?? null, macApp: m.macApp ?? null, has: { localMcp: await localMcpIn(ctx, u, team, m), macApp: macAppIn(u, team, m) } });
    }
    return { localMcp: team.localMcp ?? null, macApp: team.macApp ?? null, localMcpDefault: await teamDefault(ctx, { ...team, localMcp: undefined }), people };
  },
});

/** Turns local MCP or the Mac app on or off for a team, or for one person in it (null: back to the team's switch). Needs a fresh authenticator code. */
export const adminSet = internalMutation({
  args: { token: v.string(), team: v.id("teams"), user: v.optional(v.id("users")), what: v.union(v.literal("localMcp"), v.literal("macApp")), on: v.union(v.boolean(), v.null()) },
  handler: async (ctx, args) => {
    const me = await provedStaff(ctx, args.token), team = await ctx.db.get(args.team);
    if (!team || team.deletedAt) fail("not_found", "That team doesn’t exist.");
    const name = args.what === "localMcp" ? "local MCP" : "the Mac app", value = args.on === null ? undefined : args.on, state = args.on === null ? "back to the team’s setting" : args.on ? "on" : "off";
    if (args.user) {
      const m = await membership(ctx, args.user, team._id);
      if (!m) fail("not_found", "That person isn’t in this team.");
      await ctx.db.patch(m._id, { [args.what]: value });
      await note(ctx, `climbOS staff (${me.user.email}) set ${name} ${state} for a person`, { team: team._id, user: args.user });
      if (args.what === "macApp" && args.on === false) await endMacSessions(ctx, args.user);
    } else {
      await ctx.db.patch(team._id, { [args.what]: value });
      await note(ctx, `climbOS staff (${me.user.email}) set ${name} ${state} for the team`, { team: team._id });
    }
  },
});
/** Someone who lost the Mac app everywhere is signed out of it at once. */
async function endMacSessions(ctx: MutationCtx, id: Id<"users">) {
  const user = await ctx.db.get(id);
  if (!user || (await hasMacApp(ctx, user))) return;
  for (const s of await ctx.db.query("sessions").withIndex("by_user", (q) => q.eq("user", id)).take(200)) if (s.client === "mac") await ctx.db.delete(s._id);
}

/** A test that a chat app plays: the Mac app and local MCP must both be on. Used where tests start and where the Mac takes one. */
export async function mayPlayOnMac(ctx: Ctx, user: Doc<"users"> | undefined, team: Doc<"teams">, chat: boolean) {
  if (!user) fail("forbidden", "Only a person can play a test on a Mac.");
  const m = await membership(ctx, user._id, team._id);
  if (!macAppIn(user, team, m)) fail("forbidden", "The Mac app isn’t on for you in this team.");
  if (chat && !(await localMcpIn(ctx, user, team, m))) fail("forbidden", NO_ACCESS);
}
