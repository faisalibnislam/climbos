// The business brief of a project (packages/engine/src/brief-parts.ts): what the owner says about the business, for the marketing critics. Simulated visitors never read it.
import { BRIEF, briefTold, DRAFTED, dropHeard, type Brief, type BriefId, type Draft, hearPart, mergeDraft, MOST_BESIDE, MOST_PART, settleHeard as settled, settlePart, typedPart } from "@climbos/engine/brief-parts";
import { v } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import { internalMutation, internalQuery, type MutationCtx, type QueryCtx } from "./_generated/server";
import { limit, type Role } from "./access";
import { endJob, halt as haltFor, jobDone, jobFor } from "./chatHeld";
import { full } from "./bodies";
import { fail, HOUR, MINUTE, normHost } from "./lib";
import { macPerson } from "./localMcp";
import { calledAll, mustExist } from "./named";
import { isNamed } from "./namedRules";
import { teamOrNone, within } from "./reviews";
import { hasRoom } from "./runs";

type Ctx = QueryCtx | MutationCtx;
/** How long whoever drafts has it to themselves: longer than the web server may work on one request, so nobody pays for a second draft while the first is being written. */
const HELD = 6 * MINUTE;
/** The most briefs a team can have. The sidebar reads them all. */
const MOST = 300;
/** How many drafts a team may start in an hour. One that fails costs nothing, but it keeps the page reader busy that all teams share. */
const AN_HOUR = 30;
const where = { token: v.string(), team: teamOrNone, host: v.string() }, part = v.string();
const rowOf = (ctx: Ctx, team: Id<"teams">, host: string) => ctx.db.query("briefs").withIndex("by_team_host", (q) => q.eq("team", team).eq("host", host)).unique();
const known = (id: string): BriefId => BRIEF.find((p) => p.id === id)?.id ?? fail("invalid", "That part doesn’t exist.");
const readOf = (row: Doc<"briefs"> | null): Brief => (row ? (JSON.parse(row.body) as Brief) : {});
const drafting = (row: Doc<"briefs"> | null) => (row?.hold?.until ?? 0) > Date.now();

/** A project of a team that has the tool, and its brief if it has one. */
async function found(ctx: Ctx, args: { token: string; team: Id<"teams"> | null; host: string }, least: Role = "member") {
  const m = await within(ctx, args.token, args.team, least), host = normHost(args.host);
  if (host.length > 253 || !(isNamed(host) || /^[^\s\/~]+$/.test(host))) fail("invalid", "Choose a project first.");
  await mustExist(ctx, m.team._id, host);
  return { ...m, host, row: await rowOf(ctx, m.team._id, host) };
}
async function put(ctx: MutationCtx, f: Awaited<ReturnType<typeof found>>, more: Partial<Doc<"briefs">>) {
  if (f.row) return void (await ctx.db.patch(f.row._id, more));
  if (await full(ctx.db.query("briefs").withIndex("by_team_host", (q) => q.eq("team", f.team._id)), MOST)) fail("invalid", `A team can have ${MOST} business briefs. Delete a project you don’t need first.`);
  await ctx.db.insert("briefs", { team: f.team._id, host: f.host, body: "{}", by: f.user?._id, updatedAt: Date.now(), ...more });
}

export const get = internalQuery({
  args: where,
  handler: async (ctx, args) => {
    const f = await found(ctx, args, "viewer"), { host, row } = f, by = row?.by ? await ctx.db.get(row.by) : null;
    return { brief: readOf(row), updatedAt: row?.updatedAt ?? null, by: by?.name || by?.email || null, drafting: drafting(row), /** The chat app that drafts it or drafted it last, and the job it has now, or null. */ chat: row?.chat ?? null, job: await jobFor(ctx, f, row), /** Why the last draft failed. */ error: row?.error ?? null, /** The website has been read for it, so an empty part is one it says nothing about. */ drafted: row?.draftedAt !== undefined, /** There is a website to read. */ website: !isNamed(host) };
  },
});
/** The team's projects that have a brief, for the sidebar. */
export const list = internalQuery({
  args: { token: v.string(), team: teamOrNone },
  handler: async (ctx, args) => {
    const { team } = await within(ctx, args.token, args.team, "viewer"), rows = (await ctx.db.query("briefs").withIndex("by_team_host", (q) => q.eq("team", team._id)).take(MOST)).filter((r) => briefTold(readOf(r)) !== ""), called = await calledAll(ctx, team._id, rows.map((r) => r.host));
    return rows.map((r) => ({ host: r.host, name: called(r.host) }));
  },
});
/** What somebody typed into one part. The other parts stay as they are now, whatever that person's page still shows. */
export const type = internalMutation({
  args: { ...where, part, text: v.string() }, returns: v.null(),
  handler: async (ctx, args) => {
    const f = await found(ctx, args), id = known(args.part), old = readOf(f.row);
    if (args.text.trim().length > MOST_PART) fail("invalid", `Keep each part to ${MOST_PART} letters.`);
    const next = typedPart(old, id, args.text);
    if (next !== old) await put(ctx, f, { body: JSON.stringify(next), by: f.user?._id, updatedAt: Date.now() });
    return null;
  },
});
export const settle = internalMutation({
  args: { ...where, part, use: v.boolean() }, returns: v.null(),
  handler: async (ctx, args) => {
    const f = await found(ctx, args), old = readOf(f.row), next = settlePart(old, known(args.part), args.use);
    if (next !== old) await put(ctx, f, { body: JSON.stringify(next), by: f.user?._id, updatedAt: Date.now() });
    return null;
  },
});
/** Puts a line of what customers said beside a part, out of a finished result of Customer voice for the same project. The part itself stays as it is. */
export const hear = internalMutation({
  args: { ...where, part, text: v.string(), quote: v.string(), work: v.string() }, returns: v.null(),
  handler: async (ctx, args) => {
    const f = await found(ctx, args), id = known(args.part), old = readOf(f.row), line = args.text.trim(), from = await ctx.db.query("works").withIndex("by_uuid", (q) => q.eq("uuid", args.work)).unique();
    if (!from || from.team !== f.team._id) return fail("not_found", "That result doesn’t exist.");
    if (from.tool !== "voice" || from.status !== "done" || from.host !== f.host || !DRAFTED.some((p) => p.id === id) || !line || line.length > MOST_PART || args.quote.length > 500) fail("invalid", "That line can’t go into this brief.");
    const next = hearPart(old, id, { text: line, quote: args.quote, work: args.work });
    if (next === old) return null;
    if (next[id]!.heard!.length > MOST_BESIDE) fail("invalid", "Use or ignore the lines that wait beside this part first.");
    await put(ctx, f, { body: JSON.stringify(next) });
    return null;
  },
});
/** Adds such a line below the part's own words, or lets it go. */
export const settleHeard = internalMutation({
  args: { ...where, part, text: v.string(), use: v.boolean() }, returns: v.null(),
  handler: async (ctx, args) => {
    const f = await found(ctx, args), id = known(args.part), old = readOf(f.row), next = settled(old, id, args.text, args.use);
    if (next === old) return null;
    if (args.use && next[id]!.text.length > MOST_PART) fail("invalid", `Together that is more than ${MOST_PART} letters. Shorten the part first.`);
    await put(ctx, f, { body: JSON.stringify(next), ...(args.use ? { by: f.user?._id, updatedAt: Date.now() } : {}) });
    return null;
  },
});
/** Takes the brief for one draft. False while somebody else drafts it. With `chat` a chat app writes it, for no credit: only for someone in the Mac app who may use one. */
export const begin = internalMutation({
  args: { ...where, hold: v.string(), chat: v.optional(v.string()) }, returns: v.boolean(),
  handler: async (ctx, args) => {
    const f = await found(ctx, args);
    if (isNamed(f.host)) fail("invalid", "This project has no website to read. Fill the brief in yourself.");
    if (drafting(f.row)) return false;
    if (args.chat) await macPerson(ctx, args.token, f.team._id); else await hasRoom(ctx, f.team, f.user?._id, 0);
    await limit(ctx, `drafts:${f.team._id}`, AN_HOUR, HOUR, `This team has started ${AN_HOUR} drafts in the last hour. Try again later.`);
    await put(ctx, f, { hold: { id: args.hold, until: Date.now() + HELD }, error: undefined, chat: args.chat?.trim().slice(0, 40) || undefined, job: undefined });
    return true;
  },
});
/** What the website says, over what is there now: somebody may have typed since it was begun. */
export const keep = internalMutation({
  args: { ...where, hold: v.string(), draft: v.string() }, returns: v.null(),
  handler: async (ctx, args) => {
    const f = await found(ctx, args);
    // The same job may bring it twice, and somebody may have typed since the first time.
    if (f.row && !f.row.hold && f.row.job === args.hold) return null;
    if (f.row?.hold?.id !== args.hold) fail("gone", "Somebody else is drafting this brief now.");
    if (args.draft.length > 50_000) fail("invalid", "That draft can’t be kept.");
    await put(ctx, f, { body: JSON.stringify(mergeDraft(readOf(f.row), JSON.parse(args.draft) as Draft)), hold: undefined, draftedAt: Date.now(), by: f.user?._id, updatedAt: Date.now() });
    await jobDone(ctx, args.hold);
    return null;
  },
});
export const release = internalMutation({ args: { ...where, hold: v.string(), error: v.optional(v.string()) }, returns: v.null(), handler: async (ctx, args) => { const f = await found(ctx, args); if (f.row?.hold?.id === args.hold) await ctx.db.patch(f.row._id, { hold: undefined, error: args.error?.slice(0, 400) }); return null; } });
/** Stops a draft that waits for a chat app. */
export const halt = internalMutation({ args: where, returns: v.null(), handler: async (ctx, args) => { const f = await found(ctx, args); await haltFor(ctx, f, f.row); return null; } });
/** Whether someone else wrote last in this project's brief. */
export const othersBrief = async (ctx: QueryCtx, team: Id<"teams">, host: string, me: Id<"users">) => { const row = await rowOf(ctx, team, host); return row !== null && row.by !== me && briefTold(readOf(row)) !== ""; };
/** Takes out the lines that wait from a result of Customer voice that is deleted: they are customers’ words. */
export async function forgetHeard(ctx: MutationCtx, team: Id<"teams">, host: string, work: string) { const row = await rowOf(ctx, team, host), old = readOf(row), next = dropHeard(old, work); if (row && next !== old) await ctx.db.patch(row._id, { body: JSON.stringify(next) }); }
export async function dropBrief(ctx: MutationCtx, team: Id<"teams">, host: string) { const row = await rowOf(ctx, team, host); if (!row) return; await endJob(ctx, row); await ctx.db.delete(row._id); }
