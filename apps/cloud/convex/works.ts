// What the desk tools made (packages/engine/src/desk-parts.ts): Customer voice, Copy desk and Search check. One table for all of them, since they differ only in what is asked and drawn, which the web server and the engine know.
// None of them reads a visitor test. It follows the ways of reviews.ts.
import { DESK, deskOf, type WorkTool } from "@climbos/engine/desk-parts";
import { v } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { internalMutation, internalQuery, type MutationCtx, type QueryCtx } from "./_generated/server";
import { atLeast, limit, member, type Role } from "./access";
import { endJob, halt as haltFor, jobDone, jobFor } from "./chatHeld";
import { full } from "./bodies";
import { forgetHeard } from "./briefs";
import { doorsOf } from "./doors";
import { fail, HOUR, MINUTE, normHost, randomToken, text } from "./lib";
import { macPerson } from "./localMcp";
import { calledAll, calledIn, mustExist } from "./named";
import { isNamed } from "./namedRules";
import { mayDelete, needs, someone, teamOrNone } from "./reviews";
import { hasRoom } from "./runs";
import { workTool } from "./schema";
import { accessSaid, isOver, opens, renewed, saidAccess } from "./linkRules";
import { brandOf } from "./shares";

type Ctx = QueryCtx | MutationCtx;
type Work = Doc<"works">;
type Team = Id<"teams"> | null;
/** How long whoever runs one has it to themselves: longer than the web server may work on one request. */
const HELD = 6 * MINUTE;
/** What may be stored of what was asked, of what was read, of a result and of what somebody chose in it, in letters. How many a team may start in an hour, with all tools together, and how many a list shows. */
const MOST_ASK = 60_000, MOST_BODY = 200_000, MOST_CHOICES = 20_000, AN_HOUR = 60, LISTED = 200, /** The most a team keeps. */ MOST_KEPT = 3000;
/** How many runs a team may begin in an hour, further tries included. One that stops costs nothing, but it keeps the page reader busy that all teams share. */
const RUNS = 120;
/** How long a start may wait to be taken up. It takes a second or two. */
const TAKEN_BY = 2 * MINUTE;

const which = { token: v.string(), team: teamOrNone, uuid: v.string() };
type Which = { token: string; team: Team; uuid: string };
async function mayUse(ctx: Ctx, team: Doc<"teams">, tool: WorkTool) { if (!(await doorsOf(ctx, team))[tool]) fail("forbidden", `${deskOf(tool).title} isn’t open for this team yet.`); }
/** A result of the team, whether or not it still has the tool. */
export async function owned(ctx: Ctx, args: Which, least: Role = "member", scope = needs(least)) {
  const m = await someone(ctx, args.token, args.team, least, scope), w = await ctx.db.query("works").withIndex("by_uuid", (q) => q.eq("uuid", args.uuid)).unique();
  if (!w || w.team !== m.team._id) return fail("not_found", "That result doesn’t exist.");
  return { ...m, w };
}
/** The same of a team that has the tool. */
async function found(ctx: Ctx, args: Which, least: Role = "member", scope = needs(least)) { const f = await owned(ctx, args, least, scope); await mayUse(ctx, f.team, f.w.tool); return f; }
/** The result, for whoever is running it now. */
async function held(ctx: MutationCtx, args: Which & { hold: string }) {
  const f = await found(ctx, args);
  if (f.w.status !== "working" || f.w.hold?.id !== args.hold) fail("gone", "This is being run by someone else now.");
  return f;
}
/** "ask", "material", "body" and "choices": what a list never reads. */
type Key = "ask" | "material" | "body" | "choices";
const parts = (ctx: Ctx, work: Id<"works">) => ctx.db.query("workParts").withIndex("by_work", (q) => q.eq("work", work)).take(10);
async function put(ctx: MutationCtx, work: Id<"works">, key: Key, body: string) {
  if (body.length > MOST_BODY) fail("invalid", "That is too long to be kept.");
  const old = await ctx.db.query("workParts").withIndex("by_work", (q) => q.eq("work", work).eq("key", key)).unique();
  if (old) await ctx.db.patch(old._id, { body }); else await ctx.db.insert("workParts", { work, key, body });
}
/** One whose run never began, or ended without a word, such as when the server stopped, can be taken up again. */
const statusOf = (w: Work) => ((w.status === "working" && (w.hold?.until ?? 0) <= Date.now()) || (w.status === "new" && w.createdAt + TAKEN_BY < Date.now()) ? "stopped" as const : w.status);
const appName = (chat: string) => chat.trim().slice(0, 40) || "Chat app";
const named = (title: string) => text(title.replace(/\s+/g, " "), "The name", 120);

/** `material` is what the tool reads, when it is there from the start. A tool that reads a website keeps it later (`keepMaterial`). */
export const create = internalMutation({
  args: { ...which, tool: workTool, title: v.string(), ask: v.string(), material: v.optional(v.string()), host: v.optional(v.string()), /** The chat app that is to do it. */ chat: v.optional(v.string()) }, returns: v.null(),
  handler: async (ctx, args) => {
    const { team, user } = await someone(ctx, args.token, args.team, "member", "runs:write"), no = () => fail("invalid", "That can’t be started.");
    await mayUse(ctx, team, args.tool);
    const old = await ctx.db.query("works").withIndex("by_uuid", (q) => q.eq("uuid", args.uuid)).unique();
    if (old) { if (old.team !== team._id || old.tool !== args.tool) no(); return null; }
    if (!/^[\w-]{16,64}$/.test(args.uuid) || args.ask.length > MOST_ASK) no();
    if (args.host !== undefined) { if (!args.host || args.host.length > 253) no(); await mustExist(ctx, team._id, args.host); }
    await limit(ctx, `works:${team._id}`, AN_HOUR, HOUR, `This team has started ${AN_HOUR} of these in the last hour. Try again later.`);
    if (await full(ctx.db.query("works").withIndex("by_team", (q) => q.eq("team", team._id)), MOST_KEPT)) fail("invalid", "A team can keep 3,000 results of these tools. Delete some you don’t need first.");
    const work = await ctx.db.insert("works", { team: team._id, uuid: args.uuid, tool: args.tool, title: named(args.title), status: "new", by: user?._id, createdAt: Date.now(), ...(args.host ? { host: args.host } : {}), ...(args.chat ? { chat: appName(args.chat) } : {}) });
    await put(ctx, work, "ask", args.ask);
    if (args.material !== undefined) await put(ctx, work, "material", args.material);
    return null;
  },
});
/** Takes it for one run. False when someone is running it or it is done. A team that can't pay hears so before anything is done.
 * With `chat` a chat app does it, for no credit: only someone in the Mac app who may use one. What a chat app was doing goes on for credits only with `credit`, when somebody chose that. */
export const claim = internalMutation({
  args: { ...which, hold: v.string(), chat: v.optional(v.string()), credit: v.optional(v.boolean()) }, returns: v.boolean(),
  handler: async (ctx, args) => {
    const { w, team, user } = await found(ctx, args);
    if (w.status === "done" || statusOf(w) === "working") return false;
    if (args.chat) await macPerson(ctx, args.token, team._id);
    else { if (w.chat && !args.credit) fail("invalid", `${w.chat} was doing this. Choose who does it now.`); await hasRoom(ctx, team, user?._id, 0); }
    await limit(ctx, `works:claim:${team._id}`, RUNS, HOUR, `This team has started or retried these ${RUNS} times in the last hour. Try again later.`);
    await ctx.db.patch(w._id, { status: "working", hold: { id: args.hold, until: Date.now() + HELD }, error: undefined, chat: args.chat ? appName(args.chat) : undefined, job: undefined });
    return true;
  },
});
/** What was read for it, so that another try doesn't read it again. */
export const keepMaterial = internalMutation({ args: { ...which, hold: v.string(), material: v.string() }, returns: v.null(), handler: async (ctx, args) => { const { w } = await held(ctx, args); await put(ctx, w._id, "material", args.material); return null; } });
/** The result, which ends it. `first` is what the list says of it, and `chat` the chat app that gave it. The same job may bring it twice. */
export const finish = internalMutation({
  args: { ...which, hold: v.string(), body: v.string(), first: v.string(), chat: v.optional(v.string()) }, returns: v.null(),
  handler: async (ctx, args) => { const f = await found(ctx, args); if (f.w.status === "done" && f.w.job === args.hold) return null; const { w } = await held(ctx, args); await put(ctx, w._id, "body", args.body); await ctx.db.patch(w._id, { status: "done", first: args.first.slice(0, 300), hold: undefined, error: undefined, doneAt: Date.now(), ...(args.chat ? { chat: appName(args.chat) } : {}) }); await jobDone(ctx, args.hold); return null; },
});
export const stop = internalMutation({ args: { ...which, hold: v.string(), error: v.string() }, returns: v.null(), handler: async (ctx, args) => { const { w } = await held(ctx, args); await ctx.db.patch(w._id, { status: "stopped", error: args.error.slice(0, 400), hold: undefined }); return null; } });
/** Says why one couldn't begin, such as a team without credit. */
export const refuse = internalMutation({ args: { ...which, error: v.string() }, returns: v.null(), handler: async (ctx, args) => { const { w } = await found(ctx, args); if (["new", "stopped"].includes(statusOf(w))) await ctx.db.patch(w._id, { status: "stopped", hold: undefined, error: args.error.slice(0, 400) }); return null; } });
/** Stops one that waits for a chat app. */
export const halt = internalMutation({ args: which, returns: v.null(), handler: async (ctx, args) => { const f = await owned(ctx, args); await haltFor(ctx, f, f.w); return null; } });
/** Keeps what somebody chose in a finished result, such as which changes of a text to take. */
export const choose = internalMutation({
  args: { ...which, choices: v.string() }, returns: v.null(),
  handler: async (ctx, args) => {
    const { w } = await found(ctx, args);
    if (w.status !== "done" || args.choices.length > MOST_CHOICES) fail("invalid", "That can’t be kept.");
    await put(ctx, w._id, "choices", args.choices);
    return null;
  },
});

/** What a result holds, for the page of it. */
async function whole(ctx: Ctx, w: Work) {
  const all = await parts(ctx, w._id), of = (key: Key) => all.find((p) => p.key === key)?.body ?? null;
  return { tool: w.tool, title: w.title, createdAt: w.createdAt, /** The chat app that does it or did, or null for climbOS's own Claude. */ chat: w.chat ?? null, ask: of("ask") ?? "{}", material: of("material"), body: of("body"), choices: of("choices") };
}
export const get = internalQuery({
  args: which,
  handler: async (ctx, args) => {
    const f = await found(ctx, args, "viewer"), { w, team } = f, by = w.by ? await ctx.db.get(w.by) : null;
    return { ...(await whole(ctx, w)), uuid: w.uuid, host: w.host ?? null, project: w.host ? await calledIn(ctx, team._id, w.host) : null, status: statusOf(w), error: w.error ?? null, /** What it waits for while a chat app does it. */ job: await jobFor(ctx, f, w), by: by?.name || by?.email || null, share: w.share ? { share: w.share, host: team.domain?.verified ? team.domain.host : null, access: accessSaid(w.access) } : null, mayDelete: mayDelete(f, w.by) };
  },
});
export const list = internalQuery({
  args: { token: v.string(), team: teamOrNone, tool: workTool },
  handler: async (ctx, args) => {
    const m = await someone(ctx, args.token, args.team, "viewer", "runs:read"), { team } = m;
    await mayUse(ctx, team, args.tool);
    const rows = await ctx.db.query("works").withIndex("by_tool", (q) => q.eq("team", team._id).eq("tool", args.tool)).order("desc").take(LISTED + 1), called = await calledAll(ctx, team._id, rows.flatMap((w) => w.host ?? [])), people = new Map<string, string>();
    for (const w of rows) if (w.by && !people.has(w.by)) { const u = await ctx.db.get(w.by); people.set(w.by, u?.name || u?.email || ""); }
    return { more: rows.length > LISTED, works: rows.slice(0, LISTED).map((w) => ({ uuid: w.uuid, tool: w.tool, title: w.title, host: w.host ?? null, project: w.host ? called(w.host) : null, status: statusOf(w), chat: w.chat ?? null, first: w.first ?? null, by: (w.by && people.get(w.by)) || null, createdAt: w.createdAt, mayDelete: mayDelete(m, w.by) })) };
  },
});

export const rename = internalMutation({ args: { ...which, title: v.string() }, returns: v.null(), handler: async (ctx, args) => { const { w } = await found(ctx, args); await ctx.db.patch(w._id, { title: named(args.title) }); return null; } });
/** Even when the tool is closed for the team again: what it made is still its own to delete. */
export const remove = internalMutation({
  args: which, returns: v.null(),
  handler: async (ctx, args) => { const f = await owned(ctx, args); if (!mayDelete(f, f.w.by)) fail("forbidden", "Someone else made this. Ask the owner or an admin to delete it."); await erase(ctx, f.w); return null; },
});
/** Deletes what one tool made for a project. Its tests, its reviews and what other tools made stay, and so does the project while it has any of them. */
export const removeSite = internalMutation({
  args: { token: v.string(), team: v.id("teams"), tool: workTool, host: v.string() }, returns: v.null(),
  handler: async (ctx, args) => {
    const { team, user, role } = await member(ctx, args.token, args.team), host = normHost(args.host);
    if (!atLeast(role, "admin") && (await othersWork(ctx, team._id, host, user._id, [args.tool]))) fail("forbidden", "Someone else worked on this too. Ask the owner or an admin to delete it.");
    await dropWorks(ctx, team._id, host, Date.now(), args.tool);
    if (!isNamed(host)) return null;
    for (const { id } of DESK) if (id !== args.tool && (await ctx.db.query("works").withIndex("by_site_tool", (q) => q.eq("team", team._id).eq("host", host).eq("tool", id)).first())) return null;
    const left = (await ctx.db.query("runs").withIndex("by_team_host", (q) => q.eq("team", team._id).eq("host", host).eq("deletedAt", undefined)).first()) ?? (await ctx.db.query("reviews").withIndex("by_site", (q) => q.eq("team", team._id).eq("host", host)).first()) ?? (await ctx.db.query("briefs").withIndex("by_team_host", (q) => q.eq("team", team._id).eq("host", host)).first());
    const p = left ? null : await ctx.db.query("projects").withIndex("by_team_host", (q) => q.eq("team", team._id).eq("host", host)).unique();
    if (p) await ctx.db.delete(p._id);
    return null;
  },
});
/** Turns the link of a finished one on or off. Viewers may share, as they may a report. */
export const share = internalMutation({
  args: { ...which, on: v.boolean() }, returns: v.object({ share: v.union(v.string(), v.null()), host: v.union(v.string(), v.null()), access: saidAccess }),
  handler: async (ctx, args) => {
    // Turning a link off works for a team that no longer has the tool.
    const { w, team } = args.on ? await found(ctx, args, "viewer", "runs:write") : await owned(ctx, args, "viewer", "runs:write"), host = team.domain?.verified ? team.domain.host : null;
    if (args.on && w.status !== "done") fail("invalid", "Share it when it is done.");
    // One whose last day is over gets a new address and keeps its password. One that is turned off forgets both.
    const over = isOver(w.access), token = args.on ? (over ? undefined : w.share) ?? randomToken(24) : undefined;
    const access = !token ? undefined : over ? renewed(w.access) : w.access;
    if (token !== w.share) await ctx.db.patch(w._id, { share: token, sharedAt: token ? Date.now() : undefined, access });
    return { share: token ?? null, host, access: accessSaid(access) };
  },
});
/** A link works for as long as it is on, whether or not the team still has the tool: somebody may have been sent it. */
export async function opened(ctx: Ctx, share: string, host: string | null) {
  const w = await ctx.db.query("works").withIndex("by_share", (q) => q.eq("share", share)).unique(), team = w ? await ctx.db.get(w.team) : null;
  return w && w.status === "done" && !isOver(w.access) && team && !team.deletedAt && (!host || (team.domain?.host === host && team.domain.verified)) ? { w, team } : null;
}
export const view = internalQuery({
  args: { share: v.string(), host: v.union(v.string(), v.null()), pass: v.optional(v.string()) },
  handler: async (ctx, args) => {
    const f = await opened(ctx, args.share, args.host), brand = f && (await brandOf(ctx, f.team));
    if (!f) return null;
    if (!(await opens(args.share, f.w.access, args.pass))) return { locked: true as const, brand };
    return { ...(await whole(ctx, f.w)), brand, download: f.w.access?.download === true };
  },
});

// Erasing

/** With the lines of it that still wait beside the project’s business brief. */
async function erase(ctx: MutationCtx, w: Work) { await endJob(ctx, w); for (const p of await parts(ctx, w._id)) await ctx.db.delete(p._id); if (w.tool === "voice" && w.host) await forgetHeard(ctx, w.team, w.host, w.uuid); await ctx.db.delete(w._id); }
/** How many one step erases. */
const PIECE = 20;
/** Erases the next of a deleted team's. True once none are left. */
export async function eraseWorks(ctx: MutationCtx, team: Id<"teams">): Promise<boolean> {
  const some = await ctx.db.query("works").withIndex("by_team", (q) => q.eq("team", team)).take(PIECE);
  for (const w of some) await erase(ctx, w);
  return some.length < PIECE;
}
/** Whether someone else, or a program, made one for this project, with any of these tools. The index finds it, however many there are. */
export async function othersWork(ctx: QueryCtx, team: Id<"teams">, host: string, me: Id<"users">, tools: readonly WorkTool[] = DESK.map((d) => d.id)) {
  for (const tool of tools) {
    if (await ctx.db.query("works").withIndex("by_site_by", (q) => q.eq("team", team).eq("host", host).eq("tool", tool).lt("by", me)).first()) return true;
    if (await ctx.db.query("works").withIndex("by_site_by", (q) => q.eq("team", team).eq("host", host).eq("tool", tool).gt("by", me)).first()) return true;
  }
  return false;
}
/** Erases a project's from before then, all of them or one tool's: some now, and the rest in steps of their own. */
export async function dropWorks(ctx: MutationCtx, team: Id<"teams">, host: string, before: number, tool?: WorkTool) {
  const its = ctx.db.query("works"), some = await (tool ? its.withIndex("by_site_tool", (q) => q.eq("team", team).eq("host", host).eq("tool", tool).lte("createdAt", before)) : its.withIndex("by_site", (q) => q.eq("team", team).eq("host", host).lte("createdAt", before))).take(PIECE);
  for (const w of some) await erase(ctx, w);
  if (some.length === PIECE) await ctx.scheduler.runAfter(0, internal.works.eraseSite, { team, host, before, ...(tool ? { tool } : {}) });
}
export const eraseSite = internalMutation({ args: { team: v.id("teams"), host: v.string(), before: v.number(), tool: v.optional(workTool) }, returns: v.null(), handler: async (ctx, args) => { await dropWorks(ctx, args.team, args.host, args.before, args.tool); return null; } });
