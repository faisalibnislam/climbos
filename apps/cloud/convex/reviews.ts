// Reviews by the marketing critics (packages/engine/src/critics.ts). A tool of its own: a review never reads a visitor test. The web server runs one and keeps each answer here as it comes.
import { askFits, REVIEW_MOST, REVIEW_PICTURES, REVIEW_SHOT, REVIEW_SHOTS } from "@climbos/engine/review-parts";
import { v } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { internalMutation, internalQuery, type MutationCtx, type QueryCtx } from "./_generated/server";
import { atLeast, caller, FINISH, limit, member, membership, type Role, type Scope } from "./access";
import { dropBrief, othersBrief } from "./briefs";
import { doorsOf } from "./doors";
import { fail, HOUR, MINUTE, normHost, randomToken, text } from "./lib";
import { calledAll, calledIn, mustExist } from "./named";
import { isNamed } from "./namedRules";
import { hasRoom } from "./runs";
import { reviewKind } from "./schema";
import { brandOf } from "./shares";

type Ctx = QueryCtx | MutationCtx;
type Review = Doc<"reviews">;
/** How long whoever runs a review has it to themselves: longer than the web server may work on one request. */
const HELD = 6 * MINUTE;
/** The most critics at one review and the fewest, as in the engine. */
const MOST = 6, LEAST = 2;
/** What may be stored of what was asked and of one answer, in letters, and how many reviews a team may start in an hour. A list shows this many. */
const MOST_ASK = 60_000, MOST_BODY = 200_000, AN_HOUR = 60, LISTED = 200;
export const CLOSED = "Marketing critics isn’t open for this team yet.";

type Team = Id<"teams"> | null;
/** A person, an API key or a connected app of a team, and the role it has here. A key is made by an admin and can do as much. A program sends no team: its token has one. */
export async function someone(ctx: Ctx, token: string, team: Team, least: Role, scope: Scope): Promise<{ team: Doc<"teams">; user?: Doc<"users">; role: Role }> {
  if (token.startsWith("cos_rq_")) fail("forbidden", "An audit request can’t do this.");
  if (token.startsWith("cos_")) {
    const c = await caller(ctx, token, team, scope, least, FINISH);
    return { team: c.team, user: c.user, role: c.user ? (await membership(ctx, c.user._id, c.team._id))!.role : "admin" };
  }
  if (!team) return fail("invalid", "Choose a team.");
  return await member(ctx, token, team, least);
}
export const needs = (least: Role): Scope => (least === "viewer" ? "runs:read" : "runs:write");
/** Someone of a team that has the tool. */
export async function within(ctx: Ctx, token: string, team: Team, least: Role = "member", scope = needs(least)) {
  const m = await someone(ctx, token, team, least, scope);
  if (!(await doorsOf(ctx, m.team)).critics) fail("forbidden", CLOSED);
  return m;
}
/** Whether this one may delete what `by` made: their own, or anything for an admin. */
export const mayDelete = (m: { user?: Doc<"users">; role: Role }, by: Id<"users"> | undefined) => atLeast(m.role, "admin") || (by !== undefined && by === m.user?._id);
export const teamOrNone = v.union(v.id("teams"), v.null());
const which = { token: v.string(), team: teamOrNone, uuid: v.string() };
async function found(ctx: Ctx, args: { token: string; team: Team; uuid: string }, least: Role = "member", scope = needs(least)) {
  const m = await within(ctx, args.token, args.team, least, scope), r = await ctx.db.query("reviews").withIndex("by_uuid", (q) => q.eq("uuid", args.uuid)).unique();
  if (!r || r.team !== m.team._id) fail("not_found", "That review doesn’t exist.");
  return { ...m, r };
}
/** A review of the team, whether or not it still has the tool. */
async function owned(ctx: Ctx, args: { token: string; team: Team; uuid: string }, least: Role = "member", scope = needs(least)) {
  const m = await someone(ctx, args.token, args.team, least, scope), r = await ctx.db.query("reviews").withIndex("by_uuid", (q) => q.eq("uuid", args.uuid)).unique();
  if (!r || r.team !== m.team._id) fail("not_found", "That review doesn’t exist.");
  return { ...m, r };
}
/** The review, for whoever is running it now. */
async function held(ctx: MutationCtx, args: { token: string; team: Team; uuid: string; hold: string }) {
  const f = await found(ctx, args);
  if (f.r.status !== "working" || f.r.hold?.id !== args.hold) fail("gone", "This review is being run by someone else now.");
  return f;
}
const parts = (ctx: Ctx, review: Id<"reviews">) => ctx.db.query("reviewParts").withIndex("by_review", (q) => q.eq("review", review)).take(20);
const shots = (ctx: Ctx, review: Id<"reviews">) => ctx.db.query("reviewShots").withIndex("by_review", (q) => q.eq("review", review)).take(20);
async function put(ctx: MutationCtx, review: Id<"reviews">, key: string, body: string) {
  if (body.length > MOST_BODY) fail("invalid", "That answer can’t be kept.");
  const old = await ctx.db.query("reviewParts").withIndex("by_review", (q) => q.eq("review", review).eq("key", key)).unique();
  if (old) await ctx.db.patch(old._id, { body }); else await ctx.db.insert("reviewParts", { review, key, body });
  return !old;
}
/** How long a start may wait to be taken up. It takes a second or two. */
const TAKEN_BY = 2 * MINUTE;
/** One whose run never began, or ended without a word, such as when the server stopped, can be taken up again. */
const statusOf = (r: Review) => ((r.status === "working" && (r.hold?.until ?? 0) <= Date.now()) || (r.status === "new" && r.createdAt + TAKEN_BY < Date.now()) ? "stopped" as const : r.status);
const seatsOk = (s: string[]) => s.length >= LEAST && s.length <= MOST && new Set(s).size === s.length && s.every((c) => /^[a-z]{3,20}$/.test(c));

/** The team's own uploads that a new review takes: pictures that nothing else uses. */
async function picturesOf(ctx: MutationCtx, team: Id<"teams">, ids: Id<"assets">[]) {
  if (new Set(ids).size !== ids.length) fail("invalid", "Add each picture once.");
  return await Promise.all(ids.map(async (id) => {
    const a = await ctx.db.get(id);
    if (!a || a.team !== team) return fail("not_found", "A picture isn’t there any more. Add it again.");
    if (a.linked) fail("invalid", "That picture is used by a test.");
    if (!REVIEW_PICTURES.includes(a.mime)) fail("invalid", "Use PNG, JPEG or WebP pictures.");
    if (a.size > REVIEW_MOST.picture) fail("too_big", "A picture can be 10 MB at most.");
    return a;
  }));
}
export const create = internalMutation({
  args: { ...which, title: v.string(), kind: reviewKind, ask: v.string(), seats: v.array(v.string()), host: v.optional(v.string()), /** What a review of pictures looks at. They were uploaded like a test's files, and belong to the review from here on. */ pictures: v.optional(v.array(v.id("assets"))) }, returns: v.null(),
  handler: async (ctx, args) => {
    const { team, user } = await within(ctx, args.token, args.team), old = await ctx.db.query("reviews").withIndex("by_uuid", (q) => q.eq("uuid", args.uuid)).unique();
    if (old) { if (old.team !== team._id) fail("invalid", "That review can’t be started."); return null; }
    if (!/^[\w-]{16,64}$/.test(args.uuid) || !seatsOk(args.seats) || args.ask.length > MOST_ASK || !askFits(args.ask)) fail("invalid", "That review can’t be started.");
    const pictures = args.pictures ?? [];
    if (pictures.length !== (args.kind === "picture" ? (JSON.parse(args.ask) as { count?: number }).count : 0)) fail("invalid", "That review can’t be started.");
    const files = await picturesOf(ctx, team._id, pictures);
    if (args.host !== undefined) { if (args.host.length > 253) fail("invalid", "That review can’t be started."); await mustExist(ctx, team._id, args.host); }
    await limit(ctx, `reviews:${team._id}`, AN_HOUR, HOUR, `This team has started ${AN_HOUR} reviews in the last hour. Try again later.`);
    const review = await ctx.db.insert("reviews", { team: team._id, uuid: args.uuid, title: text(args.title.replace(/\s+/g, " "), "The name", 120), kind: args.kind, seats: args.seats, status: "new", answered: 0, by: user?._id, createdAt: Date.now(), ...(args.host ? { host: args.host } : {}) });
    await ctx.db.insert("reviewParts", { review, key: "ask", body: args.ask });
    // As they were sent, until the web server has drawn from them what critics see.
    for (const [n, a] of files.entries()) { await ctx.db.insert("reviewShots", { review, name: `U${n + 1}`, file: a.file }); await ctx.db.delete(a._id); }
    return null;
  },
});
/** Takes the review for one run. False when someone is running it or it is done. A team that can't pay hears so before anything is done. */
export const claim = internalMutation({
  args: { ...which, hold: v.string() }, returns: v.boolean(),
  handler: async (ctx, args) => {
    const { r, team, user } = await found(ctx, args), now = Date.now();
    if (r.status === "done" || statusOf(r) === "working") return false;
    await hasRoom(ctx, team, user?._id, 0);
    await ctx.db.patch(r._id, { status: "working", hold: { id: args.hold, until: now + HELD }, error: undefined });
    return true;
  },
});
export const uploadUrl = internalMutation({ args: { ...which, hold: v.string() }, returns: v.string(), handler: async (ctx, args) => { await held(ctx, args); return await ctx.storage.generateUploadUrl(); } });
/** What the critics are given: the words of every page, and their screens. Read again, the old ones go, and so do the pictures as they were sent. */
export const keepPage = internalMutation({
  args: { ...which, hold: v.string(), material: v.string(), shots: v.array(v.object({ name: v.string(), file: v.id("_storage") })) }, returns: v.null(),
  handler: async (ctx, args) => {
    const { r } = await held(ctx, args);
    if (args.shots.length > REVIEW_SHOTS || args.shots.some((s) => !REVIEW_SHOT.test(s.name))) fail("invalid", "Those screens can’t be kept.");
    for (const s of await shots(ctx, r._id)) { await ctx.storage.delete(s.file); await ctx.db.delete(s._id); }
    for (const s of args.shots) await ctx.db.insert("reviewShots", { review: r._id, ...s });
    await put(ctx, r._id, "material", args.material);
    return null;
  },
});
export const keepTake = internalMutation({
  args: { ...which, hold: v.string(), critic: v.string(), body: v.string() }, returns: v.null(),
  handler: async (ctx, args) => {
    const { r } = await held(ctx, args);
    if (!r.seats.includes(args.critic)) fail("invalid", "That critic isn’t at this review.");
    if (await put(ctx, r._id, `take:${args.critic}`, args.body)) await ctx.db.patch(r._id, { answered: r.answered + 1 });
    return null;
  },
});
/** The chair's advice, which ends the review. `first` is what the list says of it. */
export const keepAdvice = internalMutation({
  args: { ...which, hold: v.string(), body: v.string(), first: v.string() }, returns: v.null(),
  handler: async (ctx, args) => { const { r } = await held(ctx, args); await put(ctx, r._id, "advice", args.body); await ctx.db.patch(r._id, { status: "done", first: args.first.slice(0, 300), hold: undefined, error: undefined, doneAt: Date.now() }); return null; },
});
export const stop = internalMutation({ args: { ...which, hold: v.string(), error: v.string() }, returns: v.null(), handler: async (ctx, args) => { const { r } = await held(ctx, args); await ctx.db.patch(r._id, { status: "stopped", error: args.error.slice(0, 400), hold: undefined }); return null; } });
/** Says why a review couldn't begin, such as a team without credit. */
export const refuse = internalMutation({ args: { ...which, error: v.string() }, returns: v.null(), handler: async (ctx, args) => { const { r } = await found(ctx, args); if (["new", "stopped"].includes(statusOf(r))) await ctx.db.patch(r._id, { status: "stopped", hold: undefined, error: args.error.slice(0, 400) }); return null; } });
/** Goes on with only those who have answered. */
export const without = internalMutation({
  args: which, returns: v.null(),
  handler: async (ctx, args) => {
    const { r } = await found(ctx, args), have = new Set((await parts(ctx, r._id)).flatMap((p) => (p.key.startsWith("take:") ? [p.key.slice(5)] : []))), seats = r.seats.filter((s) => have.has(s));
    if (statusOf(r) !== "stopped" || seats.length < LEAST) fail("invalid", "At least two critics have to answer first.");
    await ctx.db.patch(r._id, { seats });
    return null;
  },
});

/** What a review holds, for the page of it. */
async function whole(ctx: Ctx, r: Review) {
  const all = await parts(ctx, r._id), of = (key: string) => all.find((p) => p.key === key)?.body ?? null;
  return { title: r.title, kind: r.kind, createdAt: r.createdAt, seats: r.seats, ask: of("ask") ?? "{}", material: of("material"), advice: of("advice"), takes: r.seats.flatMap((c) => { const body = of(`take:${c}`); return body === null ? [] : [{ critic: c, body }]; }), shots: (await shots(ctx, r._id)).map((s) => s.name) };
}
export const get = internalQuery({
  args: which,
  handler: async (ctx, args) => {
    const f = await found(ctx, args, "viewer"), { r, team } = f, by = r.by ? await ctx.db.get(r.by) : null;
    return { ...(await whole(ctx, r)), uuid: r.uuid, host: r.host ?? null, project: r.host ? await calledIn(ctx, team._id, r.host) : null, status: statusOf(r), error: r.error ?? null, by: by?.name || by?.email || null, share: r.share ? { share: r.share, host: team.domain?.verified ? team.domain.host : null } : null, mayDelete: mayDelete(f, r.by) };
  },
});
export const list = internalQuery({
  args: { token: v.string(), team: teamOrNone },
  handler: async (ctx, args) => {
    const m = await within(ctx, args.token, args.team, "viewer"), { team } = m, rows = await ctx.db.query("reviews").withIndex("by_team", (q) => q.eq("team", team._id)).order("desc").take(LISTED + 1);
    const called = await calledAll(ctx, team._id, rows.flatMap((r) => r.host ?? [])), people = new Map<string, string>();
    for (const r of rows) if (r.by && !people.has(r.by)) { const u = await ctx.db.get(r.by); people.set(r.by, u?.name || u?.email || ""); }
    return { more: rows.length > LISTED, reviews: rows.slice(0, LISTED).map((r) => ({ uuid: r.uuid, title: r.title, kind: r.kind, host: r.host ?? null, project: r.host ? called(r.host) : null, status: statusOf(r), seats: r.seats, answered: r.answered, first: r.first ?? null, by: (r.by && people.get(r.by)) || null, createdAt: r.createdAt, mayDelete: mayDelete(m, r.by) })) };
  },
});
export const image = internalQuery({
  args: { ...which, name: v.string() },
  handler: async (ctx, args) => { const { r } = await found(ctx, args, "viewer"); return await fileOf(ctx, r, args.name); },
});
async function fileOf(ctx: QueryCtx, r: Review, name: string) { const s = (await shots(ctx, r._id)).find((x) => x.name === name); return s ? await ctx.storage.getUrl(s.file) : null; }

export const rename = internalMutation({ args: { ...which, title: v.string() }, returns: v.null(), handler: async (ctx, args) => { const { r } = await found(ctx, args); await ctx.db.patch(r._id, { title: text(args.title.replace(/\s+/g, " "), "The name", 120) }); return null; } });
/** Even when the tool is closed for the team again: what it made is still its own to delete. */
export const remove = internalMutation({
  args: which, returns: v.null(),
  handler: async (ctx, args) => { const f = await owned(ctx, args), { r } = f; if (!mayDelete(f, r.by)) fail("forbidden", "Someone else made this review. Ask the owner or an admin to delete it."); await erase(ctx, r); return null; },
});
/** Deletes a project's reviews and its business brief. Its visitor tests and what the desk tools made stay, and so does the project while it has any. */
export const removeSite = internalMutation({
  args: { token: v.string(), team: v.id("teams"), host: v.string() }, returns: v.null(),
  handler: async (ctx, args) => {
    const { team, user, role } = await member(ctx, args.token, args.team), host = normHost(args.host);
    if (!atLeast(role, "admin") && ((await othersReview(ctx, team._id, host, user._id)) || (await othersBrief(ctx, team._id, host, user._id)))) fail("forbidden", "Someone else worked on this too. Ask the owner or an admin to delete it.");
    await dropReviews(ctx, team._id, host, Date.now()); await dropBrief(ctx, team._id, host);
    if (isNamed(host) && !(await ctx.db.query("runs").withIndex("by_team_host", (q) => q.eq("team", team._id).eq("host", host).eq("deletedAt", undefined)).first()) && !(await ctx.db.query("works").withIndex("by_site", (q) => q.eq("team", team._id).eq("host", host)).first())) { const p = await ctx.db.query("projects").withIndex("by_team_host", (q) => q.eq("team", team._id).eq("host", host)).unique(); if (p) await ctx.db.delete(p._id); }
    return null;
  },
});
/** Turns the link of a finished review on or off. Viewers may share, as they may a report. */
export const share = internalMutation({
  args: { ...which, on: v.boolean() }, returns: v.object({ share: v.union(v.string(), v.null()), host: v.union(v.string(), v.null()) }),
  handler: async (ctx, args) => {
    // Turning a link off works for a team that no longer has the tool.
    const { r, team } = args.on ? await found(ctx, args, "viewer", "runs:write") : await owned(ctx, args, "viewer", "runs:write"), host = team.domain?.verified ? team.domain.host : null;
    if (args.on && r.status !== "done") fail("invalid", "Share the review when it is done.");
    const token = args.on ? r.share ?? randomToken(24) : undefined;
    if (token !== r.share) await ctx.db.patch(r._id, { share: token, sharedAt: token ? Date.now() : undefined });
    return { share: token ?? null, host };
  },
});
/** A link works for as long as it is on, whether or not the team still has the tool: somebody may have been sent it. */
async function opened(ctx: QueryCtx, share: string, host: string | null) {
  const r = await ctx.db.query("reviews").withIndex("by_share", (q) => q.eq("share", share)).unique(), team = r ? await ctx.db.get(r.team) : null;
  return r && r.status === "done" && team && !team.deletedAt && (!host || (team.domain?.host === host && team.domain.verified)) ? { r, team } : null;
}
const link = { share: v.string(), host: v.union(v.string(), v.null()) };
export const view = internalQuery({ args: link, handler: async (ctx, args) => { const f = await opened(ctx, args.share, args.host); return f && { ...(await whole(ctx, f.r)), brand: await brandOf(ctx, f.team) }; } });
/** A link shows the owner's own screens. A rival's stays with the team. */
export const sharedImage = internalQuery({ args: { ...link, name: v.string() }, handler: async (ctx, args) => { if (!args.name.startsWith("S")) return null; const f = await opened(ctx, args.share, args.host); return f && (await fileOf(ctx, f.r, args.name)); } });

// Erasing

async function erase(ctx: MutationCtx, r: Review) {
  for (const s of await shots(ctx, r._id)) { await ctx.storage.delete(s.file); await ctx.db.delete(s._id); }
  for (const p of await parts(ctx, r._id)) await ctx.db.delete(p._id);
  await ctx.db.delete(r._id);
}
/** Reviews one step erases: each has 9 parts and 12 screens at most. */
const PIECE = 8;
/** Erases the next of a deleted team's reviews. True once none are left. */
export async function eraseTeam(ctx: MutationCtx, team: Id<"teams">): Promise<boolean> {
  const some = await ctx.db.query("reviews").withIndex("by_team", (q) => q.eq("team", team)).take(PIECE);
  for (const r of some) await erase(ctx, r);
  return some.length < PIECE;
}
/** Whether someone else made a review of this project. */
export const othersReview = async (ctx: QueryCtx, team: Id<"teams">, host: string, me: Id<"users">) => (await ctx.db.query("reviews").withIndex("by_site", (q) => q.eq("team", team).eq("host", host)).take(500)).some((r) => r.by !== me);
/** Erases a deleted project's reviews, those from before it was deleted: some now, and the rest in steps of their own. */
export async function dropReviews(ctx: MutationCtx, team: Id<"teams">, host: string, before: number) {
  const some = await ctx.db.query("reviews").withIndex("by_site", (q) => q.eq("team", team).eq("host", host).lte("createdAt", before)).take(PIECE);
  for (const r of some) await erase(ctx, r);
  if (some.length === PIECE) await ctx.scheduler.runAfter(0, internal.reviews.eraseSite, { team, host, before });
}
export const eraseSite = internalMutation({ args: { team: v.id("teams"), host: v.string(), before: v.number() }, returns: v.null(), handler: async (ctx, args) => { await dropReviews(ctx, args.team, args.host, args.before); return null; } });
