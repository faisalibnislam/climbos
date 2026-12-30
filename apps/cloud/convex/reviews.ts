// Reviews by the marketing critics (packages/engine/src/critics.ts). A tool of its own: a review never reads a visitor test. The web server runs one and keeps each answer here as it comes.
// The Design council keeps its reviews in the same tables (council.ts). What both do the same stands here and is told which of the two it is for, and neither ever finds a review of the other.
import { type CouncilAdvice, listedTakes } from "@climbos/engine/council-parts";
import { askFits, beforeOf, changesIn, MOST_ASKED_CRITIC, MOST_NOTE, MOST_QUESTIONS, openOf, OWN_ID, tallyOf, type Before, type OwnCritic, type PointMarks, REVIEW_MOST, REVIEW_PICTURES, REVIEW_SHOT, REVIEW_SHOTS } from "@climbos/engine/review-parts";
import { type Infer, v } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { internalMutation, internalQuery, type MutationCtx, type QueryCtx } from "./_generated/server";
import { atLeast, caller, FINISH, limit, member, membership, type Role, type Scope } from "./access";
import { budget, full, spend } from "./bodies";
import { dropBrief, othersBrief } from "./briefs";
import { eraseTalk } from "./comments";
import { endJob, halt as haltFor, jobDone, jobFor, type Question } from "./chatHeld";
import { doorsOf } from "./doors";
import { fail, HOUR, MINUTE, normHost, randomToken, text } from "./lib";
import { macPerson } from "./localMcp";
import { calledAll, calledIn, mustExist } from "./named";
import { isNamed } from "./namedRules";
import { reviewIn } from "./councilRules";
import { bodyOf, type Part, read } from "./reviewRules";
import { hasRoom } from "./runs";
import { reviewKind } from "./schema";
import { accessSaid, isOver, opens, renewed, saidAccess } from "./linkRules";
import { brandOf } from "./shares";

type Ctx = QueryCtx | MutationCtx;
export type Review = Doc<"reviews">;
/** Whose review it is. A row without a word about it is the critics'. */
export type Panel = "critics" | "council";
export const panelOf = (r: Pick<Review, "panel">): Panel => r.panel ?? "critics";
/** How it stands in the index. */
export const rowsOf = (p: Panel) => (p === "critics" ? undefined : p);
/** How long whoever runs a review has it to themselves: longer than the web server may work on one request. */
export const HELD = 6 * MINUTE;
/** The most critics at one review and the fewest, as in the engine. */
const MOST = 6, LEAST = 2;
/** What may be stored of what was asked and of one answer, in letters, and how many reviews a team may start in an hour. A list shows this many. */
const MOST_ASK = 60_000, MOST_BODY = 200_000, AN_HOUR = 60, LISTED = 200, /** The most a team keeps. */ MOST_KEPT = 3000;
/** How many runs a team may begin in an hour, further tries included. One that stops costs nothing, but it keeps the page reader busy that all teams share. */
const RUNS = 120;
/** What each of the two says. */
const SAYS = {
  critics: { closed: "Marketing critics isn’t open for this team yet.", many: `This team has started or retried reviews ${RUNS} times in the last hour. Try again later.`, first: "Ask the critics when the review is done.", none: "That critic isn’t at this review." },
  council: { closed: "The Design council isn’t open for this team yet.", many: `This team has started or retried design reviews ${RUNS} times in the last hour. Try again later.`, first: "Ask the council when the review is done.", none: "That member isn’t at this review." },
} satisfies Record<Panel, Record<string, string>>;
export const CLOSED = SAYS.critics.closed;
/** Refuses a team that doesn't have the tool. */
export async function mayUse(ctx: Ctx, team: Doc<"teams">, panel: Panel) { if (!(await doorsOf(ctx, team))[panel]) fail("forbidden", SAYS[panel].closed); }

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
export async function within(ctx: Ctx, token: string, team: Team, least: Role = "member", scope = needs(least), panel: Panel = "critics") {
  const m = await enters(ctx, token, team, least, scope, panel);
  await mayUse(ctx, m.team, panel);
  return m;
}
/** The council is for people: programs have no way to it yet, so whoever asks is signed in and says which team. */
async function enters(ctx: Ctx, token: string, team: Team, least: Role, scope: Scope, panel: Panel): Promise<Awaited<ReturnType<typeof someone>>> { return panel === "critics" ? await someone(ctx, token, team, least, scope) : team ? await member(ctx, token, team, least) : fail("invalid", "Choose a team."); }
/** Whether this one may delete what `by` made: their own, or anything for an admin. */
export const mayDelete = (m: { user?: Doc<"users">; role: Role }, by: Id<"users"> | undefined) => atLeast(m.role, "admin") || (by !== undefined && by === m.user?._id);
export const teamOrNone = v.union(v.id("teams"), v.null());
const which = { token: v.string(), team: teamOrNone, uuid: v.string() };
type Which = { token: string; team: Team; uuid: string };
export const byUuid = (ctx: Ctx, uuid: string) => ctx.db.query("reviews").withIndex("by_uuid", (q) => q.eq("uuid", uuid)).unique();
async function theirs(ctx: Ctx, team: Doc<"teams">, uuid: string, panel: Panel): Promise<Review> { const r = await byUuid(ctx, uuid); return r && r.team === team._id && panelOf(r) === panel ? r : fail("not_found", "That review doesn’t exist."); }
export async function found(ctx: Ctx, args: Which, least: Role = "member", scope = needs(least), panel: Panel = "critics") { const m = await within(ctx, args.token, args.team, least, scope, panel); return { ...m, r: await theirs(ctx, m.team, args.uuid, panel) }; }
/** A review of the team, whether or not it still has the tool. */
export async function owned(ctx: Ctx, args: Which, least: Role = "member", scope = needs(least), panel: Panel = "critics") { const m = await enters(ctx, args.token, args.team, least, scope, panel); return { ...m, r: await theirs(ctx, m.team, args.uuid, panel) }; }
/** Done, with something still to come after the advice. */
export const goesOn = (r: Review) => r.status === "done" && Boolean(r.left?.length);
/** The review, for whoever is running it now. */
export async function held(ctx: MutationCtx, args: Which & { hold: string }, panel: Panel = "critics") {
  const f = await found(ctx, args, "member", "runs:write", panel);
  if ((f.r.status !== "working" && !goesOn(f.r)) || f.r.hold?.id !== args.hold) fail("gone", "This review is being run by someone else now.");
  return f;
}
/** More than a review can have: what was asked, the material, ten answers, the advice and what came after it. And more than its pictures. */
const PARTS = 40, SHOTS = 60;
export const parts = (ctx: Ctx, review: Id<"reviews">) => ctx.db.query("reviewParts").withIndex("by_review", (q) => q.eq("review", review)).take(PARTS);
export const shots = (ctx: Ctx, review: Id<"reviews">) => ctx.db.query("reviewShots").withIndex("by_review", (q) => q.eq("review", review)).take(SHOTS);
export async function dropShot(ctx: MutationCtx, s: Doc<"reviewShots">) { await ctx.storage.delete(s.file); await ctx.db.delete(s._id); }
const partOf = (ctx: Ctx, review: Id<"reviews">, key: string) => ctx.db.query("reviewParts").withIndex("by_review", (q) => q.eq("review", review).eq("key", key)).unique();
export async function put(ctx: MutationCtx, review: Id<"reviews">, key: string, body: string) {
  if (body.length > MOST_BODY) fail("invalid", "That answer can’t be kept.");
  const old = await partOf(ctx, review, key);
  if (old) await ctx.db.patch(old._id, { body }); else await ctx.db.insert("reviewParts", { review, key, body });
  return !old;
}
const appName = (chat: string) => chat.trim().slice(0, 40) || "Chat app";
/** Adds whose AI gave a part to those who had one before. Nobody is named while it is only climbOS's own Claude. `said` is the chat app that gave it, when the job did. */
function madeNow(r: Review, hold: string, said?: string): Partial<Review> {
  const chat = r.job === hold ? appName(said ?? r.chat ?? "") : null, all = r.made ?? (chat && r.answered ? ["climbOS"] : []), who = chat ?? "climbOS";
  return { ...(chat ? { chat } : {}), ...((chat || r.made) && !all.includes(who) ? { made: [...all, who] } : {}) };
}
/** How long a start may wait to be taken up. It takes a second or two. */
const TAKEN_BY = 2 * MINUTE;
/** One whose run never began, or ended without a word, such as when the server stopped, can be taken up again. */
export const statusOf = (r: Review) => ((r.status === "working" && (r.hold?.until ?? 0) <= Date.now()) || (r.status === "new" && r.createdAt + TAKEN_BY < Date.now()) ? "stopped" as const : r.status);
/** Whether what comes after the advice is being worked on, or stopped before it was all there. Null for a review that lacks nothing, such as every older one. */
export const moreOf = (r: Review) => (goesOn(r) ? ((r.hold?.until ?? 0) > Date.now() ? "working" as const : "stopped" as const) : null);
/** What the backend itself reads of the parts of a review. A review's own words are the engine's to understand. */
type Kept = { critic: string; points?: { kind?: string; title?: string; do?: string; quote?: string; where?: string; effort?: string }[] };
export const takesIn = (r: Review, all: Part[]) => r.seats.flatMap((c) => { const t = read<Kept | null>(bodyOf(all, `take:${c}`), null); return t ? [{ ...t, critic: c }] : []; });
/** The same as a team has it in front of it. With the critics every point stands alone. The council says which ones say the same as another, and which it set aside. */
export const listedIn = (r: Review, all: Part[]) => (r.panel ? listedTakes(takesIn(r, all), read<CouncilAdvice | null>(bodyOf(all, "advice"), null)) : takesIn(r, all));
export const marksIn = (all: Part[]) => read<PointMarks>(bodyOf(all, "marks"), {});
/** Adds to what is known of a critic over all teams. Numbers alone: nothing says whose review it was. Critics that teams made count together, and the council isn't counted. */
type Counted = "given" | "done" | "later" | "no" | "up" | "down";
async function count(ctx: MutationCtx, r: Review, critic: string, more: Partial<Record<Counted, number>>) {
  if (r.panel) return;
  const changes = (Object.entries(more) as [Counted, number][]).filter(([, n]) => n !== 0);
  if (!changes.length) return;
  const id = OWN_ID.test(critic) ? "own" : critic, row = (await ctx.db.query("criticCounts").withIndex("by_critic", (q) => q.eq("critic", id)).unique()) ?? null, none = { given: 0, done: 0, later: 0, no: 0, up: 0, down: 0 }, next = { ...none, ...(row ? { given: row.given, done: row.done, later: row.later, no: row.no, up: row.up, down: row.down } : {}) };
  for (const [k, n] of changes) next[k] = Math.max(0, next[k] + n);
  if (row) await ctx.db.patch(row._id, next); else await ctx.db.insert("criticCounts", { critic: id, ...next });
}
/** Counts what each critic of a review asked to change, once: when it is done, or for an older one when somebody first settles or rates a point of it. */
async function given(ctx: MutationCtx, r: Review, takes: Kept[]) { for (const t of takes) await count(ctx, r, t.critic, { given: changesIn([t]).length }); }
const seatsOk = (s: string[]) => s.length >= LEAST && s.length <= MOST && new Set(s).size === s.length && s.every((c) => /^[a-z]{3,20}$/.test(c));

/** The team's own uploads that a new review takes: pictures that nothing else uses. */
export async function picturesOf(ctx: MutationCtx, team: Id<"teams">, ids: Id<"assets">[]) {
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
  args: { ...which, title: v.string(), kind: reviewKind, ask: v.string(), seats: v.array(v.string()), host: v.optional(v.string()), /** What a review of pictures looks at. They were uploaded like a test's files, and belong to the review from here on. */ pictures: v.optional(v.array(v.id("assets"))), /** The finished review it comes after. One that is gone by now is passed over: this one then stands alone. */ follows: v.optional(v.string()), /** The chat app that is to do it. */ chat: v.optional(v.string()) }, returns: v.null(),
  handler: async (ctx, args) => {
    const { team, user } = await within(ctx, args.token, args.team), old = await byUuid(ctx, args.uuid);
    if (old) { if (old.team !== team._id || old.panel) fail("invalid", "That review can’t be started."); return null; }
    if (!/^[\w-]{16,64}$/.test(args.uuid) || !seatsOk(args.seats) || args.ask.length > MOST_ASK || !askFits(args.ask)) fail("invalid", "That review can’t be started.");
    const pictures = args.pictures ?? [];
    if (pictures.length !== (args.kind === "picture" ? (JSON.parse(args.ask) as { count?: number }).count : 0)) fail("invalid", "That review can’t be started.");
    const files = await picturesOf(ctx, team._id, pictures);
    if (args.host !== undefined) { if (args.host.length > 253) fail("invalid", "That review can’t be started."); await mustExist(ctx, team._id, args.host); }
    await limit(ctx, `reviews:${team._id}`, AN_HOUR, HOUR, `This team has started ${AN_HOUR} reviews in the last hour. Try again later.`);
    const own = (JSON.parse(args.ask) as { own?: OwnCritic[] }).own?.map(({ id, name, title, color }) => ({ id, name, title, color }));
    if (args.seats.some((s) => OWN_ID.test(s) && !own?.some((c) => c.id === s))) fail("invalid", "That review can’t be started.");
    if (await full(ctx.db.query("reviews").withIndex("by_panel", (q) => q.eq("team", team._id).eq("panel", undefined)), MOST_KEPT)) fail("invalid", "A team can keep 3,000 reviews. Delete some you don’t need first.");
    const review = await ctx.db.insert("reviews", { team: team._id, uuid: args.uuid, title: titled(args.title), kind: args.kind, seats: args.seats, status: "new", answered: 0, by: user?._id, createdAt: Date.now(), ...(args.host ? { host: args.host } : {}), ...(own?.length ? { own } : {}), ...(args.chat ? { chat: appName(args.chat) } : {}) });
    await ctx.db.insert("reviewParts", { review, key: "ask", body: args.ask });
    const was = args.follows === undefined ? null : await byUuid(ctx, args.follows);
    if (was && was.team === team._id && !was.panel && was.status === "done") {
      const all = await parts(ctx, was._id);
      await ctx.db.insert("reviewParts", { review, key: "before", body: JSON.stringify(beforeOf({ uuid: was.uuid, title: was.title, date: was.createdAt, kind: was.kind, takes: takesIn(was, all), material: read(bodyOf(all, "material"), {}), marks: marksIn(all), before: read<Before | null>(bodyOf(all, "before"), null) })) });
    }
    // As they were sent, until the web server has drawn from them what critics see.
    for (const [n, a] of files.entries()) { await ctx.db.insert("reviewShots", { review, name: `U${n + 1}`, file: a.file }); await ctx.db.delete(a._id); }
    return null;
  },
});
/** Takes the review for one run. False when someone is running it or it is done. A team that can't pay hears so before anything is done.
 * With `chat` a chat app does it, for no credit: only someone in the Mac app who may use one. What a chat app was doing goes on for credits only with `credit`, when somebody chose that. `more` says what else changes with it. */
export async function claimed(ctx: MutationCtx, args: Which & { hold: string; chat?: string; credit?: boolean }, panel: Panel, more: (r: Review) => Promise<Partial<Review>> = async () => ({})): Promise<boolean> {
  const { r, team, user } = await found(ctx, args, "member", "runs:write", panel), now = Date.now();
  if (r.status === "done" ? moreOf(r) !== "stopped" : statusOf(r) === "working") return false;
  if (args.chat) await macPerson(ctx, args.token, team._id);
  else { if (r.chat && !args.credit) fail("invalid", `${r.chat} was doing this. Choose who does it now.`); await hasRoom(ctx, team, user?._id, 0); }
  await limit(ctx, `${panel === "critics" ? "reviews" : panel}:claim:${team._id}`, RUNS, HOUR, SAYS[panel].many);
  // One that is done stays done while the rest is asked for.
  await ctx.db.patch(r._id, { ...(r.status === "done" ? {} : { status: "working" as const }), hold: { id: args.hold, until: now + HELD }, error: undefined, chat: args.chat ? appName(args.chat) : undefined, job: undefined, ...(await more(r)) });
  return true;
}
export const claim = internalMutation({ args: { ...which, hold: v.string(), chat: v.optional(v.string()), credit: v.optional(v.boolean()) }, returns: v.boolean(), handler: async (ctx, args) => await claimed(ctx, args, "critics") });
export const uploadUrl = internalMutation({ args: { ...which, hold: v.string() }, returns: v.string(), handler: async (ctx, args) => { await held(ctx, args); return await ctx.storage.generateUploadUrl(); } });
/** What the critics are given: the words of every page, and their screens. Read again, the old ones go, and so do the pictures as they were sent. */
export const keepPage = internalMutation({
  args: { ...which, hold: v.string(), material: v.string(), shots: v.array(v.object({ name: v.string(), file: v.id("_storage") })) }, returns: v.null(),
  handler: async (ctx, args) => {
    const { r } = await held(ctx, args);
    if (args.shots.length > REVIEW_SHOTS || args.shots.some((s) => !REVIEW_SHOT.test(s.name))) fail("invalid", "Those screens can’t be kept.");
    for (const s of await shots(ctx, r._id)) await dropShot(ctx, s);
    for (const s of args.shots) await ctx.db.insert("reviewShots", { review: r._id, ...s });
    await put(ctx, r._id, "material", args.material);
    return null;
  },
});
export const keepTake = internalMutation({
  args: { ...which, hold: v.string(), critic: v.string(), body: v.string(), chat: v.optional(v.string()) }, returns: v.null(),
  handler: async (ctx, args) => {
    const { r } = await held(ctx, args);
    if (!r.seats.includes(args.critic)) fail("invalid", "That critic isn’t at this review.");
    if (await put(ctx, r._id, `take:${args.critic}`, args.body)) await ctx.db.patch(r._id, { answered: r.answered + 1, ...madeNow(r, args.hold, args.chat) });
    return null;
  },
});
/** What may come after the advice. */
const LATER = /^(?:compared|reply:[0-3]:[a-z]{3,20})$/;
/** The chair's advice. The review is done with it. `first` is what the list says of it, and `left` what is asked for after it by the same run, which keeps its hold until then. */
export const keepAdvice = internalMutation({
  args: { ...which, hold: v.string(), body: v.string(), first: v.string(), left: v.optional(v.array(v.string())), chat: v.optional(v.string()) }, returns: v.null(),
  handler: async (ctx, args) => {
    const { r } = await held(ctx, args), left = args.left ?? [];
    if (r.status === "done" || left.length > 8 || left.some((k) => !LATER.test(k))) fail("invalid", "That advice can’t be kept.");
    await put(ctx, r._id, "advice", args.body);
    const takes = takesIn(r, await parts(ctx, r._id));
    await given(ctx, r, takes);
    await ctx.db.patch(r._id, { status: "done", first: args.first.slice(0, 300), hold: left.length ? r.hold : undefined, error: undefined, doneAt: Date.now(), left: left.length ? left : undefined, points: tallyOf(takes, {}), ...madeNow(r, args.hold, args.chat) });
    if (!left.length) await jobDone(ctx, args.hold);
    return null;
  },
});
/** One part that comes after the advice. The last of them ends the run. */
export const keepMore = internalMutation({
  args: { ...which, hold: v.string(), key: v.string(), body: v.string(), chat: v.optional(v.string()) }, returns: v.null(),
  handler: async (ctx, args) => {
    const { r } = await held(ctx, args), left = (r.left ?? []).filter((k) => k !== args.key);
    if (r.status !== "done" || !r.left?.includes(args.key)) fail("invalid", "That can’t be kept with this review.");
    await put(ctx, r._id, args.key, args.body);
    await ctx.db.patch(r._id, { ...madeNow(r, args.hold, args.chat), ...(left.length ? { left } : { left: undefined, hold: undefined, error: undefined }) });
    if (!left.length) await jobDone(ctx, args.hold);
    return null;
  },
});
/** Ends a run that couldn't go on. A review that has its advice stays done. */
export const stopped = async (ctx: MutationCtx, r: Review, error: string) => { await ctx.db.patch(r._id, { ...(r.status === "done" ? {} : { status: "stopped" as const }), error: error.slice(0, 400), hold: undefined }); };
export const stop = internalMutation({ args: { ...which, hold: v.string(), error: v.string() }, returns: v.null(), handler: async (ctx, args) => { await stopped(ctx, (await held(ctx, args)).r, args.error); return null; } });
/** Stops a review that waits for a chat app, or with `id` one question of it. */
export const halt = internalMutation({ args: { ...which, id: v.optional(v.string()) }, returns: v.null(), handler: async (ctx, args) => { const f = await owned(ctx, args); await haltFor(ctx, f, args.id === undefined ? f.r : questionsIn(await parts(ctx, f.r._id)).find((q) => q.id === args.id && q.answer === undefined) ?? null); return null; } });
/** Says why a review couldn't begin, such as a team without credit. */
export async function refused(ctx: MutationCtx, args: Which & { error: string }, panel: Panel) { const { r } = await found(ctx, args, "member", "runs:write", panel); if (["new", "stopped"].includes(statusOf(r))) await ctx.db.patch(r._id, { status: "stopped", hold: undefined, error: args.error.slice(0, 400) }); else if (moreOf(r) === "stopped") await ctx.db.patch(r._id, { error: args.error.slice(0, 400) }); return null; }
export const refuse = internalMutation({ args: { ...which, error: v.string() }, returns: v.null(), handler: async (ctx, args) => await refused(ctx, args, "critics") });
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

export const markAs = v.union(v.literal("done"), v.literal("later"), v.literal("no"), v.null());
type Marked = { critic: string; point: number; as: Infer<typeof markAs>; note?: string };
/** Settles a point, or opens it again with null. A note stays with the mark until another is written. */
export async function marked(ctx: MutationCtx, args: Which & Marked, panel: Panel) {
  const { r, user } = await found(ctx, args, "member", "runs:write", panel), all = await parts(ctx, r._id), takes = takesIn(r, all), ref = `${args.critic} ${args.point}`, { [ref]: old, ...rest } = marksIn(all), note = args.note === undefined ? old?.note : args.note.replace(/\r\n?/g, "\n").trim();
  if (r.status !== "done") fail("invalid", "Mark points when the review is done.");
  if (!changesIn(takes).some((x) => x.ref === ref)) fail("not_found", "That point isn’t in this review, or it is one to keep.");
  if (note && note.length > MOST_NOTE) fail("invalid", `Keep the note to ${MOST_NOTE} letters.`);
  const marks: PointMarks = args.as === null ? rest : { ...rest, [ref]: { as: args.as, ...(note ? { note } : {}), ...(user ? { by: user._id } : {}), at: Date.now() } }, points = tallyOf(listedIn(r, all), marks);
  await put(ctx, r._id, "marks", JSON.stringify(marks));
  if (!r.points) await given(ctx, r, takes);
  if (old?.as !== (args.as ?? undefined)) await count(ctx, r, args.critic, { ...(old ? { [old.as]: -1 } : {}), ...(args.as ? { [args.as]: 1 } : {}) });
  await ctx.db.patch(r._id, { points });
  return points;
}
export const tally = v.object({ of: v.number(), done: v.number(), later: v.number(), no: v.number() });
export const mark = internalMutation({ args: { ...which, critic: v.string(), point: v.number(), as: markAs, note: v.optional(v.string()) }, returns: tally, handler: async (ctx, args) => await marked(ctx, args, "critics") });
type Useful = Record<string, Record<string, 1 | -1>>;
/** Says that a point was useful or wasn't, or takes it back with null. One answer for each person, viewers too, and never from a program: it is about what somebody thought. */
export async function rated(ctx: MutationCtx, args: Which & { critic: string; point: number; useful: boolean | null }, panel: Panel) {
  const { r, user } = await found(ctx, args, "viewer", "runs:write", panel), all = await parts(ctx, r._id), takes = takesIn(r, all), ref = `${args.critic} ${args.point}`, votes = read<Useful>(bodyOf(all, "useful"), {});
  if (!user) return fail("forbidden", "Only a person can say whether a point was useful.");
  if (r.status !== "done" || !takes.find((t) => t.critic === args.critic)?.points?.[args.point - 1]) fail("not_found", "That point isn’t in this review.");
  const { [user._id]: old, ...others } = votes[ref] ?? {}, now = args.useful === null ? undefined : args.useful ? 1 as const : -1 as const;
  if (old === now) return null;
  await put(ctx, r._id, "useful", JSON.stringify({ ...votes, [ref]: now === undefined ? others : { ...others, [user._id]: now } } satisfies Useful));
  if (!r.points) { await given(ctx, r, takes); await ctx.db.patch(r._id, { points: tallyOf(listedIn(r, all), marksIn(all)) }); }
  await count(ctx, r, args.critic, { up: (now === 1 ? 1 : 0) - (old === 1 ? 1 : 0), down: (now === -1 ? 1 : 0) - (old === -1 ? 1 : 0) });
  return null;
}
export const rate = internalMutation({ args: { ...which, critic: v.string(), point: v.number(), useful: v.union(v.boolean(), v.null()) }, returns: v.null(), handler: async (ctx, args) => await rated(ctx, args, "critics") });
/** What one person said of the points of a review. */
export const usefulTo = (all: Part[], user: Doc<"users"> | undefined): Record<string, boolean> => Object.fromEntries(Object.entries(read<Useful>(bodyOf(all, "useful"), {})).flatMap(([ref, v]) => { const mine = user && v[user._id]; return mine ? [[ref, mine === 1]] : []; }));

export const questionsIn = (all: Part[]) => read<Question[]>(bodyOf(all, "questions"), []).filter((q) => q.answer !== undefined || (q.hold?.until ?? q.until ?? 0) > Date.now());
/** How long an answer may take: longer than the web server waits for one. */
const ANSWER = 3 * MINUTE;
type Asked = { id: string; critic: string; point?: number; question: string; chat?: string; hold?: string };
export const askedSaid = v.object({ state: v.union(v.literal("ask"), v.literal("wait"), v.literal("done")), answer: v.union(v.string(), v.null()) });
/** Takes a question up, or says that this one is being answered or has its answer. `id` is the asker's own, so that a second press asks nothing twice. */
export async function askedOf(ctx: MutationCtx, args: Which & Asked, panel: Panel) {
  const { r, team, user } = await found(ctx, args, "member", "runs:write", panel), all = await parts(ctx, r._id), before = questionsIn(all), same = before.find((q) => q.id === args.id), question = args.question.replace(/\r\n?/g, "\n").trim();
  if (same) return { state: same.answer === undefined ? "wait" as const : "done" as const, answer: same.answer ?? null };
  if (r.status !== "done") fail("invalid", SAYS[panel].first);
  const take = takesIn(r, all).find((t) => t.critic === args.critic);
  if (!take) return fail("not_found", SAYS[panel].none);
  if (args.point !== undefined && !take.points?.[args.point - 1]) fail("not_found", "That point isn’t in this review.");
  if (!/^[\w-]{16,64}$/.test(args.id) || !question) fail("invalid", "Type a question.");
  if (question.length > MOST_ASKED_CRITIC) fail("invalid", `Keep the question under ${MOST_ASKED_CRITIC} characters.`);
  if (before.length >= MOST_QUESTIONS) fail("invalid", `This review has had its ${MOST_QUESTIONS} questions. Review it again to go on.`);
  if (args.chat) await macPerson(ctx, args.token, team._id); else await hasRoom(ctx, team, user?._id, 0);
  await put(ctx, r._id, "questions", JSON.stringify([...before, { id: args.id, critic: args.critic, ...(args.point === undefined ? {} : { point: args.point }), question, ...(user ? { by: user._id } : {}), at: Date.now(), ...(args.chat && args.hold ? { chat: appName(args.chat), hold: { id: args.hold, until: Date.now() + ANSWER } } : { until: Date.now() + ANSWER }) } satisfies Question]));
  return { state: "ask" as const, answer: null };
}
export const ask = internalMutation({
  args: { ...which, id: v.string(), critic: v.string(), point: v.optional(v.number()), question: v.string(), /** The chat app that is to answer, for no credit, and the hold of whoever hands it over. */ chat: v.optional(v.string()), hold: v.optional(v.string()) }, returns: askedSaid,
  handler: async (ctx, args) => await askedOf(ctx, args, "critics"),
});
/** Keeps an answer, or without one takes the question back so that it can be asked again and doesn't count. */
export async function answered(ctx: MutationCtx, args: Which & { id: string; answer: string | null; hold?: string; chat?: string }, panel: Panel) {
  const { r } = await found(ctx, args, "member", "runs:write", panel), all = read<Question[]>(bodyOf(await parts(ctx, r._id), "questions"), []);
  if (!all.some((q) => q.id === args.id && q.answer === undefined && q.hold?.id === args.hold)) return null;
  if (args.answer !== null && args.answer.length > 4000) fail("invalid", "That answer can’t be kept.");
  await put(ctx, r._id, "questions", JSON.stringify(all.flatMap((q) => (q.id !== args.id ? [q] : args.answer === null ? [] : [{ ...q, answer: args.answer, until: undefined, hold: undefined, job: undefined, ...(args.chat ? { chat: appName(args.chat) } : {}) }]))));
  if (args.hold && args.answer !== null) await jobDone(ctx, args.hold);
  return null;
}
export const answer = internalMutation({ args: { ...which, id: v.string(), answer: v.union(v.string(), v.null()), /** Of whoever answers for a chat app, and which one it was. */ hold: v.optional(v.string()), chat: v.optional(v.string()) }, returns: v.null(), handler: async (ctx, args) => await answered(ctx, args, "critics") });

/** What a review holds, for the page of it. Anybody with its link gets this, so nothing of the team's own talk about it is here. */
async function whole(ctx: Ctx, r: Review, all: Part[]) {
  const of = (key: string) => bodyOf(all, key);
  return { title: r.title, kind: r.kind as Infer<typeof reviewKind>, createdAt: r.createdAt, seats: r.seats, ask: of("ask") ?? "{}", material: of("material"), advice: of("advice"), compared: of("compared"), /** Whose AI had a part in it, or null when that was only climbOS's own Claude. */ made: r.made ?? null, replies: all.flatMap((p) => (p.key.startsWith("reply:") ? [p.body] : [])), takes: r.seats.flatMap((c) => { const body = of(`take:${c}`); return body === null ? [] : [{ critic: c, body }]; }), shots: (await shots(ctx, r._id)).map((s) => s.name) };
}
export const get = internalQuery({
  args: which,
  handler: async (ctx, args) => {
    const f = await found(ctx, args, "viewer"), { r, team } = f, by = r.by ? await ctx.db.get(r.by) : null, all = await parts(ctx, r._id), questions = questionsIn(all), names = await namesOf(ctx, [...Object.values(marksIn(all)), ...questions].map((m) => m.by)), before = read<Before | null>(bodyOf(all, "before"), null);
    return { ...(await whole(ctx, r, all)), /** The review it follows, and whether that is still there. */ follows: before && { uuid: before.uuid, title: before.title, date: before.date, closed: before.closed.length, there: await stillThere(ctx, team._id, before.uuid) }, before: bodyOf(all, "before"), /** What still has to come after the advice, and whether somebody is at it. */ left: r.left ?? [], more: moreOf(r),
      marks: Object.fromEntries(Object.entries(marksIn(all)).map(([ref, { by: who, ...m }]) => [ref, { ...m, by: (who && names.get(who)) || null }])),
      /** What this person said of its points. */ useful: usefulTo(all, f.user),
      /** What was asked of the critics, the oldest first. One without an answer is being answered. */ questions: await Promise.all(questions.map(async (q) => ({ chat: q.chat ?? null, job: await jobFor(ctx, f, q), id: q.id, critic: q.critic, point: q.point ?? null, question: q.question, answer: q.answer ?? null, by: (q.by && names.get(q.by)) || null, at: q.at }))), uuid: r.uuid, /** The chat app that does it now or did it last, and what it waits for while one does it. */ chat: r.chat ?? null, job: await jobFor(ctx, f, r), own: r.own ?? [], points: r.points ?? null, host: r.host ?? null, project: r.host ? await calledIn(ctx, team._id, r.host) : null, status: statusOf(r), error: r.error ?? null, by: by?.name || by?.email || null, share: linkIn(r, team), mayDelete: mayDelete(f, r.by) };
  },
});
export const stillThere = async (ctx: Ctx, team: Id<"teams">, uuid: string) => (await byUuid(ctx, uuid))?.team === team;
/** What these people are called, by id. Somebody whose account is gone isn't in it. */
export async function namesOf(ctx: Ctx, ids: readonly (string | undefined)[]) {
  const names = new Map<string, string>();
  for (const id of new Set(ids)) { const known = id && ctx.db.normalizeId("users", id), u = known ? await ctx.db.get(known) : null; if (u) names.set(id!, u.name || u.email); }
  return names;
}
export const list = internalQuery({
  args: { token: v.string(), team: teamOrNone },
  handler: async (ctx, args) => {
    const m = await within(ctx, args.token, args.team, "viewer"), { team } = m, rows = await ctx.db.query("reviews").withIndex("by_panel", (q) => q.eq("team", team._id).eq("panel", undefined)).order("desc").take(LISTED + 1);
    const called = await calledAll(ctx, team._id, rows.flatMap((r) => r.host ?? [])), people = await namesOf(ctx, rows.map((r) => r.by));
    return { more: rows.length > LISTED, reviews: rows.slice(0, LISTED).map((r) => ({ uuid: r.uuid, title: r.title, kind: r.kind as Infer<typeof reviewKind>, host: r.host ?? null, project: r.host ? called(r.host) : null, status: statusOf(r), seats: r.seats, /** Those of the team's own among them. */ own: r.own ?? [], answered: r.answered, chat: r.chat ?? null, first: r.first ?? null, /** Null for a review from before marks that nobody has marked. */ points: r.points ?? null, by: (r.by && people.get(r.by)) || null, createdAt: r.createdAt, mayDelete: mayDelete(m, r.by) })) };
  },
});
/** The parts that say what a review asks for: never the pages it read. */
const toldOf = async (ctx: Ctx, r: Review) => (await Promise.all([...r.seats.map((c) => `take:${c}`), "advice", "marks"].map((key) => partOf(ctx, r._id, key)))).flatMap((p) => p ?? []);
/** The most projects whose newest review is looked at for what is still to do, and those whose points are read for one answer. */
const TODO_SITES = 100, TODO_READ = 40;
/** What is open in the newest finished review of each project, the newest review first. An older review of the same project isn't asked: the newer one looked again. `most` is how many points the caller shows; past them only the numbers are given. */
export const todo = internalQuery({
  args: { token: v.string(), team: teamOrNone, most: v.optional(v.number()) },
  handler: async (ctx, args) => {
    const { team } = await within(ctx, args.token, args.team, "viewer"), newest: Review[] = [];
    // From one project to the next by the index, so that the reviews between them are never read.
    let last = "", sites = 0;
    for (; sites < TODO_SITES; sites++) {
      const next = await ctx.db.query("reviews").withIndex("by_site_done", (q) => q.eq("team", team._id).eq("panel", undefined).gt("host", last)).first();
      if (!next?.host) break;
      last = next.host;
      const r = await ctx.db.query("reviews").withIndex("by_site_done", (q) => q.eq("team", team._id).eq("panel", undefined).eq("host", last).gt("doneAt", 0)).order("desc").first();
      if (r) newest.push(r);
    }
    newest.sort((a, b) => b.doneAt! - a.doneAt!);
    const called = await calledAll(ctx, team._id, newest.map((r) => r.host!)), projects = [];
    let open = 0, given = 0, looked = 0, more = sites >= TODO_SITES;
    // A part can have 0.6 MB, since what counts is its letters, so what is read ends with the bytes too.
    const room = budget();
    for (const r of newest) {
      if (r.points && !openOf(r.points) && !r.points.later) continue;
      // A review from before marks is counted from its answers.
      const known = r.points, reads = looked < TODO_READ && room.left > 0 && (!known || args.most === undefined || given < args.most);
      if (!known && !reads) { more = true; continue; }
      const all = reads ? await toldOf(ctx, r) : [], takes = reads ? takesIn(r, all) : [], marks = marksIn(all), tally = known ?? tallyOf(takes, marks);
      if (reads) { looked++; spend(room, ...all); }
      if (!openOf(tally) && !tally.later) continue;
      const rests = read<{ rests_on?: string[] }>(bodyOf(all, "advice"), {}).rests_on ?? [], rank = (ref: string) => { const at = rests.indexOf(ref); return at < 0 ? rests.length : at; };
      // What the advice rests on comes first, then the critics in the order they sat.
      const points = changesIn(takes).filter((x) => marks[x.ref]?.as === "later" || !marks[x.ref]).sort((a, b) => rank(a.ref) - rank(b.ref)).map((x) => ({ critic: x.critic, point: x.n, title: x.point.title ?? "", effort: x.point.effort ?? null, later: marks[x.ref]?.as === "later" }));
      open += openOf(tally); given += points.filter((p) => !p.later).length;
      projects.push({ host: r.host!, name: called(r.host!), uuid: r.uuid, title: r.title, first: r.first ?? null, doneAt: r.doneAt!, open: openOf(tally), later: tally.later, own: r.own ?? [], points });
    }
    return { open, projects, /** There are more projects than were looked at. */ more };
  },
});
export const image = internalQuery({
  args: { ...which, name: v.string() },
  handler: async (ctx, args) => { const { r } = await found(ctx, args, "viewer"); return await fileOf(ctx, r, args.name); },
});
export async function fileOf(ctx: QueryCtx, r: Review, name: string) { const s = await ctx.db.query("reviewShots").withIndex("by_name", (q) => q.eq("review", r._id).eq("name", name)).first(); return s ? await ctx.storage.getUrl(s.file) : null; }

export async function renamed(ctx: MutationCtx, args: Which & { title: string }, panel: Panel) { const { r } = await found(ctx, args, "member", "runs:write", panel); await ctx.db.patch(r._id, { title: titled(args.title) }); return null; }
export const titled = (title: string) => text(title.replace(/\s+/g, " "), "The name", 120);
export const rename = internalMutation({ args: { ...which, title: v.string() }, returns: v.null(), handler: async (ctx, args) => await renamed(ctx, args, "critics") });
/** Even when the tool is closed for the team again: what it made is still its own to delete. */
export async function removed(ctx: MutationCtx, args: Which, panel: Panel) { const f = await owned(ctx, args, "member", "runs:write", panel), { r } = f; if (!mayDelete(f, r.by)) fail("forbidden", "Someone else made this review. Ask the owner or an admin to delete it."); await erase(ctx, r); return null; }
export const remove = internalMutation({ args: which, returns: v.null(), handler: async (ctx, args) => await removed(ctx, args, "critics") });
/** Deletes the critics' reviews of a project and its business brief. Its visitor tests, its design reviews and what the desk tools made stay, and so does the project while it has any. */
export const removeSite = internalMutation({
  args: { token: v.string(), team: v.id("teams"), host: v.string() }, returns: v.null(),
  handler: async (ctx, args) => {
    const { team, user, role } = await member(ctx, args.token, args.team), host = normHost(args.host);
    if (!atLeast(role, "admin") && ((await othersReview(ctx, team._id, host, user._id, "critics")) || (await othersBrief(ctx, team._id, host, user._id)))) fail("forbidden", "Someone else worked on this too. Ask the owner or an admin to delete it.");
    await dropReviews(ctx, team._id, host, Date.now(), "critics"); await dropBrief(ctx, team._id, host);
    if (isNamed(host) && !(await ctx.db.query("runs").withIndex("by_team_host", (q) => q.eq("team", team._id).eq("host", host).eq("deletedAt", undefined)).first()) && !(await ctx.db.query("reviews").withIndex("by_panel_site", (q) => q.eq("team", team._id).eq("panel", "council").eq("host", host)).first()) && !(await ctx.db.query("works").withIndex("by_site", (q) => q.eq("team", team._id).eq("host", host)).first())) { const p = await ctx.db.query("projects").withIndex("by_team_host", (q) => q.eq("team", team._id).eq("host", host)).unique(); if (p) await ctx.db.delete(p._id); }
    return null;
  },
});
/** Turns the link of a finished review on or off. Viewers may share, as they may a report. */
export async function shared(ctx: MutationCtx, args: Which & { on: boolean }, panel: Panel) {
  // Turning a link off works for a team that no longer has the tool.
  const { r, team } = await (args.on ? found : owned)(ctx, args, "viewer", "runs:write", panel), host = team.domain?.verified ? team.domain.host : null;
  if (args.on && r.status !== "done") fail("invalid", "Share the review when it is done.");
  // One whose last day is over gets a new address and keeps its password. One that is turned off forgets both.
  const over = isOver(r.access), token = args.on ? (over ? undefined : r.share) ?? randomToken(24) : undefined;
  const access = !token ? undefined : over ? renewed(r.access) : r.access;
  if (token !== r.share) await ctx.db.patch(r._id, { share: token, sharedAt: token ? Date.now() : undefined, access });
  return { share: token ?? null, host, access: accessSaid(access) };
}
export const sharedSaid = v.object({ share: v.union(v.string(), v.null()), host: v.union(v.string(), v.null()), access: saidAccess });
export const share = internalMutation({ args: { ...which, on: v.boolean() }, returns: sharedSaid, handler: async (ctx, args) => await shared(ctx, args, "critics") });
/** What the page of a review is told of its link, or null while it has none. */
export const linkIn = (r: Review, team: Doc<"teams">) => (r.share ? { share: r.share, host: team.domain?.verified ? team.domain.host : null, access: accessSaid(r.access) } : null);
/** A link works for as long as it is on, whether or not the team still has the tool: somebody may have been sent it. */
export async function opened(ctx: QueryCtx, share: string, host: string | null) {
  const r = await ctx.db.query("reviews").withIndex("by_share", (q) => q.eq("share", share)).unique(), team = r ? await ctx.db.get(r.team) : null;
  return r && r.status === "done" && !isOver(r.access) && team && !team.deletedAt && (!host || (team.domain?.host === host && team.domain.verified)) ? { r, team } : null;
}
const link = { share: v.string(), host: v.union(v.string(), v.null()), pass: v.optional(v.string()) };
export const view = internalQuery({
  args: link,
  handler: async (ctx, args) => {
    const f = await opened(ctx, args.share, args.host), brand = f && (await brandOf(ctx, f.team));
    if (!f) return null;
    if (!(await opens(args.share, f.r.access, args.pass))) return { locked: true as const, brand };
    const all = await parts(ctx, f.r._id), download = f.r.access?.download === true;
    if (f.r.panel) return { panel: f.r.panel, title: f.r.title, review: reviewIn(f.r, all), shots: (await shots(ctx, f.r._id)).map((s) => s.name), brand, download };
    return { ...(await whole(ctx, f.r, all)), brand, download };
  },
});
/** A link shows the owner's own screens. A rival's stays with the team. */
export const sharedImage = internalQuery({ args: { ...link, name: v.string() }, handler: async (ctx, args) => { if (!args.name.startsWith("S")) return null; const f = await opened(ctx, args.share, args.host); return f && (await opens(args.share, f.r.access, args.pass)) ? await fileOf(ctx, f.r, args.name) : null; } });

// Erasing

async function erase(ctx: MutationCtx, r: Review) {
  for (const s of await shots(ctx, r._id)) await dropShot(ctx, s);
  await endJob(ctx, r);
  for (const p of await parts(ctx, r._id)) { if (p.key === "questions") for (const q of questionsIn([p])) await endJob(ctx, q); await ctx.db.delete(p._id); }
  await eraseTalk(ctx, r._id);
  await ctx.db.delete(r._id);
}
/** Reviews one step erases: each has fewer than PARTS parts, 12 screens, or up to 40 pictures with what stands on them for the council, and what the team said about it (`REVIEW_COMMENTS`), and a step may read 16 MB. */
const PIECE = 3;
/** Erases the next of a deleted team's reviews, and with the last of them the critics it made. True once none are left. */
export async function eraseTeam(ctx: MutationCtx, team: Id<"teams">): Promise<boolean> {
  const some = await ctx.db.query("reviews").withIndex("by_team", (q) => q.eq("team", team)).take(PIECE);
  for (const r of some) await erase(ctx, r);
  if (some.length < PIECE) for (const c of await ctx.db.query("ownCritics").withIndex("by_team", (q) => q.eq("team", team)).take(100)) await ctx.db.delete(c._id);
  return some.length < PIECE;
}
/** Whether someone else, or a program, made a review of this project. The index finds it, however many there are. */
export const othersReview = async (ctx: QueryCtx, team: Id<"teams">, host: string, me: Id<"users">, /** Only the critics', or without it the council's too. */ only?: "critics") => Boolean(only ? ((await ctx.db.query("reviews").withIndex("by_panel_by", (q) => q.eq("team", team).eq("panel", undefined).eq("host", host).lt("by", me)).first()) ?? (await ctx.db.query("reviews").withIndex("by_panel_by", (q) => q.eq("team", team).eq("panel", undefined).eq("host", host).gt("by", me)).first())) : (await ctx.db.query("reviews").withIndex("by_site_by", (q) => q.eq("team", team).eq("host", host).lt("by", me)).first()) ?? (await ctx.db.query("reviews").withIndex("by_site_by", (q) => q.eq("team", team).eq("host", host).gt("by", me)).first()));
/** Erases a deleted project's reviews, those from before it was deleted: some now, and the rest in steps of their own. */
export async function dropReviews(ctx: MutationCtx, team: Id<"teams">, host: string, before: number, /** Only the critics', or without it the council's too. */ only?: "critics") {
  const some = await (only ? ctx.db.query("reviews").withIndex("by_panel_site", (q) => q.eq("team", team).eq("panel", undefined).eq("host", host).lte("createdAt", before)) : ctx.db.query("reviews").withIndex("by_site", (q) => q.eq("team", team).eq("host", host).lte("createdAt", before))).take(PIECE);
  for (const r of some) await erase(ctx, r);
  if (some.length === PIECE) await ctx.scheduler.runAfter(0, internal.reviews.eraseSite, { team, host, before, ...(only ? { only } : {}) });
}
export const eraseSite = internalMutation({ args: { team: v.id("teams"), host: v.string(), before: v.number(), only: v.optional(v.literal("critics")) }, returns: v.null(), handler: async (ctx, args) => { await dropReviews(ctx, args.team, args.host, args.before, args.only); return null; } });
