// Reviews by the Design council (packages/engine/src/council.ts). A tool of its own on the tables of the marketing critics: rows with `panel: "council"`, which no list, count or email of the critics shows, and the other way round. What both do the same stands in reviews.ts.
// The web server opens or walks what is reviewed, asks the members and keeps each answer here as it comes. A long one is handed from one of its requests to the next.
import { type CouncilAdvice, type CouncilAsk, type CouncilBefore, type CouncilMaterial, type CouncilReview, councilBefore, councilFits, LEAST_MEMBERS, listedTakes, type MemberId, memberOf, memberShort, missingFrom, MOST_MEMBERS, type Seen, type Thing } from "@climbos/engine/council-parts";
import { tallyOf } from "@climbos/engine/review-parts";
import { type Infer, v } from "convex/values";
import type { Doc } from "./_generated/dataModel";
import { internalMutation, internalQuery, type MutationCtx } from "./_generated/server";
import { atLeast, limit, membership } from "./access";
import { full } from "./bodies";
import { fail, HOUR } from "./lib";
import { calledAll, calledIn, mustExist } from "./named";
import { tellReview } from "./ready";
import { reviewIn, walkedIn } from "./councilRules";
import { answered, askedOf, askedSaid, byUuid, claimed, dropShot, fileOf, found, goesOn, HELD, held, linkIn, listedIn, markAs, marked, marksIn, mayDelete, moreOf, namesOf, parts, picturesOf, put, questionsIn, rated, refused, removed, renamed, type Review, shared, sharedSaid, shots, statusOf, stillThere, stopped, takesIn, tally, titled, usefulTo, within } from "./reviews";
import { bodyOf, type Part, read } from "./reviewRules";
import { councilKind } from "./schema";

/** What may be stored of what was asked, in letters, how many reviews a team may start in an hour and keep, and how many a list gives at once. */
const MOST_ASK = 60_000, AN_HOUR = 30, MOST_KEPT = 1000, LISTED = 50;
/** The names of the pictures: S1 and so on for the design itself, R1 to R3 for a rival's page. U1 to U10, as somebody sent them, are gone before anybody looks. How many there can be, and the most letters of what stands on one. */
const SHOT = /^(?:S[1-9]\d?|R[1-3])$/, MOST_SHOTS = 40, MOST_THINGS = 200_000;
/** What all pictures of a review may have together, in bytes. */
const ALL_PICTURES = 40 * 1024 * 1024;
const which = { token: v.string(), team: v.id("teams"), uuid: v.string() }, run = { ...which, hold: v.string() };
const device = v.union(v.literal("desktop"), v.literal("phone")), picture = v.object({ name: v.string(), file: v.id("_storage"), /** What stands on it, as JSON. */ things: v.optional(v.string()) });
type Device = Infer<typeof device>;
const membersOk = (all: readonly string[]) => all.length >= LEAST_MEMBERS && all.length <= MOST_MEMBERS && new Set(all).size === all.length && all.every((m) => memberOf(m));
const isMember = (r: Review, m: string) => { if (!r.seats.includes(m)) fail("invalid", "That member isn’t at this review."); };

// What is being done

export type Step = "opening" | "walking" | "judging" | "replying" | "concluding";
export type Now = { step: Step; device?: Device; /** How far it is, of how many. */ at?: number; of?: number; /** Whoever is at it. */ member?: MemberId[]; words: string };
const names = (all: readonly string[]) => { const said = all.map(memberShort); return said.length > 3 ? `${said.slice(0, 2).join(", ")} and ${said.length - 2} others` : said.length > 1 ? `${said.slice(0, -1).join(", ")} and ${said.at(-1)}` : said[0] ?? ""; };
const ON: Record<Device, string> = { desktop: "a computer", phone: "a phone" };
/** What is being done, told from what is there already, so that nobody has to say it. */
function nowOf(r: Review, all: Part[], review: CouncilReview): Now | null {
  if (moreOf(r) === "working") return { step: "concluding", words: "Checking what became of the earlier points" };
  if (!["new", "working"].includes(statusOf(r))) return null;
  const { ask, takes, clash, replies } = review;
  if (bodyOf(all, "material") === null) {
    const walks = walkedIn(all).map((w) => w.walk.device), left = (["desktop", "phone"] as const).filter((d) => !walks.includes(d));
    if (ask.kind === "flow" && left.length) return { step: "walking", ...(left.length < 2 ? { device: left[0]! } : {}), at: walks.length, of: 2, words: left.length < 2 ? `The ${walks[0] === "phone" ? "phone" : "computer"} is through. Still walking on ${ON[left[0]!]}` : "Walking through it on a computer and a phone" };
    const rivals = ask.rivals?.length ? " and the rivals’ pages" : "";
    return { step: "opening", ...(ask.kind === "prototype" ? { device: ask.device } : {}), words: ask.kind === "flow" ? "Opening the rivals’ pages" : ask.kind === "pictures" ? `Preparing the pictures${rivals}` : ask.kind === "prototype" ? `Opening the prototype on ${ON[ask.device]}${rivals}` : `Opening the page on a computer and a phone${rivals}` };
  }
  const sit = r.without ? review.members.filter((m) => takes.some((t) => t.member === m)) : review.members.filter((m) => !r.away?.includes(m)), left = sit.filter((m) => !takes.some((t) => t.member === m));
  // One goes first, and the others follow together. Whoever failed is left behind once the rest go on.
  if (clash === undefined && left.length) { const all = takes.length > 0 || Boolean(r.away?.length), at = all ? left : left.slice(0, 1); return { step: "judging", member: at, at: takes.length, of: sit.length, words: all ? `${names(at)} ${at.length > 1 ? "are" : "is"} looking at it` : `${names(at)} looks at it first` }; }
  if (clash === undefined) return { step: "replying", words: "Looking for where they disagree" };
  const speak = clash ? [clash.first.member, clash.second.member].filter((m) => !replies?.some((x) => x.member === m)) : [];
  return speak.length ? { step: "replying", member: speak, words: speak.length > 1 ? `${names(speak)} answer each other` : `${names(speak)} is still answering` } : { step: "concluding", words: "The council decides what to do first" };
}

// Starting and running one

export const create = internalMutation({
  args: { ...which, title: v.string(), kind: councilKind, ask: v.string(), members: v.array(v.string()), host: v.optional(v.string()), /** They were uploaded like a test's files, and belong to the review from here on. */ pictures: v.optional(v.array(v.id("assets"))), /** The finished review it comes after. One that is gone by now is passed over. */ follows: v.optional(v.string()) }, returns: v.null(),
  handler: async (ctx, args) => {
    const { team, user } = await within(ctx, args.token, args.team, "member", "runs:write", "council"), old = await byUuid(ctx, args.uuid), no = () => fail("invalid", "That review can’t be started.");
    if (old) { if (old.team !== team._id || !old.panel) no(); return null; }
    if (!/^[\w-]{16,64}$/.test(args.uuid) || !membersOk(args.members) || args.ask.length > MOST_ASK || !councilFits(args.ask)) no();
    const ask = JSON.parse(args.ask) as CouncilAsk, pictures = args.pictures ?? [];
    if (ask.kind !== args.kind || pictures.length !== (ask.kind === "pictures" ? ask.count : 0)) no();
    const files = await picturesOf(ctx, team._id, pictures);
    if (files.reduce((n, f) => n + f.size, 0) > ALL_PICTURES) fail("too_big", "All pictures together can be 40 MB at most.");
    if (args.host !== undefined) { if (args.host.length > 253) no(); await mustExist(ctx, team._id, args.host); }
    await limit(ctx, `council:start:${team._id}`, AN_HOUR, HOUR, `This team has started ${AN_HOUR} design reviews in the last hour. Try again later.`);
    if (await full(ctx.db.query("reviews").withIndex("by_panel", (q) => q.eq("team", team._id).eq("panel", "council")), MOST_KEPT)) fail("invalid", `A team can keep ${MOST_KEPT.toLocaleString("en-US")} design reviews. Delete some you don’t need first.`);
    const review = await ctx.db.insert("reviews", { team: team._id, uuid: args.uuid, title: titled(args.title), kind: args.kind, panel: "council", seats: args.members, status: "new", answered: 0, by: user?._id, createdAt: Date.now(), ...(args.host ? { host: args.host } : {}) });
    await ctx.db.insert("reviewParts", { review, key: "ask", body: args.ask });
    const was = args.follows === undefined ? null : await byUuid(ctx, args.follows);
    if (was && was.team === team._id && was.panel && was.status === "done") { const all = await parts(ctx, was._id); await ctx.db.insert("reviewParts", { review, key: "before", body: JSON.stringify(told(was, all)) }); }
    for (const [n, a] of files.entries()) { await ctx.db.insert("reviewShots", { review, name: `U${n + 1}`, file: a.file }); await ctx.db.delete(a._id); }
    return null;
  },
});
const before = (all: Part[]) => read<CouncilBefore | null>(bodyOf(all, "before"), null);
/** What the next review is told of this one. */
const told = (r: Review, all: Part[]): CouncilBefore => councilBefore({ ...reviewIn(r, all), uuid: r.uuid, marks: marksIn(all), before: before(all) });
/** Takes the review for one run, as with the critics. `without` ends it with those who have answered; without that word it asks whoever is missing. */
export const claim = internalMutation({
  args: { ...run, without: v.optional(v.boolean()) }, returns: v.boolean(),
  handler: async (ctx, args) => await claimed(ctx, args, "council", async (r) => {
    if (r.status === "done") return { began: Date.now() };
    if (args.without && takesIn(r, await parts(ctx, r._id)).length < LEAST_MEMBERS) fail("invalid", "At least three members have to answer first.");
    return { began: Date.now(), without: args.without ? true : undefined, away: undefined };
  }),
});
/** Hands a run on to a request of its own, since one alone may not work as long as a flow takes. Whoever had it can keep nothing more. */
export const onward = internalMutation({ args: { ...run, next: v.string() }, returns: v.null(), handler: async (ctx, args) => { const { r } = await held(ctx, args, "council"); await ctx.db.patch(r._id, { hold: { id: args.next, until: Date.now() + HELD } }); return null; } });
/** Whether this run still has the review: not when somebody stopped or deleted it. */
export const running = internalQuery({ args: run, returns: v.boolean(), handler: async (ctx, args) => { const { team } = await within(ctx, args.token, args.team, "member", "runs:write", "council"), r = await byUuid(ctx, args.uuid); return r?.team === team._id && r.hold?.id === args.hold && (r.status === "working" || goesOn(r)); } });
export const uploadUrl = internalMutation({ args: run, returns: v.string(), handler: async (ctx, args) => { await held(ctx, args, "council"); return await ctx.storage.generateUploadUrl(); } });
/** Keeps pictures, each in place of one with its name. */
async function keepShots(ctx: MutationCtx, r: Review, given: Infer<typeof picture>[], old: Doc<"reviewShots">[]) {
  if (new Set(given.map((s) => s.name)).size !== given.length || old.filter((o) => !given.some((s) => s.name === o.name)).length + given.length > MOST_SHOTS || given.some((s) => !SHOT.test(s.name) || (s.things?.length ?? 0) > MOST_THINGS)) fail("invalid", "Those pictures can’t be kept.");
  for (const o of old) if (given.some((s) => s.name === o.name)) await dropShot(ctx, o);
  for (const s of given) await ctx.db.insert("reviewShots", { review: r._id, ...s });
}
/** One way through a flow, as soon as it is there. Another try then walks only the other one. */
export const keepWalk = internalMutation({
  args: { ...run, device, body: v.string(), shots: v.array(picture) }, returns: v.null(),
  handler: async (ctx, args) => { const { r } = await held(ctx, args, "council"); if (r.kind !== "flow") fail("invalid", "This review has no flow."); await keepShots(ctx, r, args.shots, await shots(ctx, r._id)); await put(ctx, r._id, `walk:${args.device}`, args.body); return null; },
});
/** All that the members are given. The pictures from before go, and so do those that were sent. A flow keeps the ones of its way. */
export const keepMaterial = internalMutation({
  args: { ...run, material: v.string(), shots: v.array(picture) }, returns: v.null(),
  handler: async (ctx, args) => {
    const { r } = await held(ctx, args, "council"), old = await shots(ctx, r._id), stay = r.kind === "flow" ? old : [];
    await keepShots(ctx, r, args.shots, stay);
    for (const s of old) if (!stay.includes(s)) await dropShot(ctx, s);
    await put(ctx, r._id, "material", args.material);
    for (const p of await parts(ctx, r._id)) if (p.key.startsWith("walk:")) await ctx.db.delete(p._id);
    return null;
  },
});
export const keepTake = internalMutation({ args: { ...run, member: v.string(), body: v.string() }, returns: v.null(), handler: async (ctx, args) => { const { r } = await held(ctx, args, "council"); isMember(r, args.member); if (await put(ctx, r._id, `take:${args.member}`, args.body)) await ctx.db.patch(r._id, { answered: r.answered + 1 }); return null; } });
/** Somebody didn't answer in time. Nobody waits for them again before somebody tries the review once more, whichever request it is in by then. */
export const leave = internalMutation({ args: { ...run, member: v.string() }, returns: v.null(), handler: async (ctx, args) => { const { r } = await held(ctx, args, "council"); isMember(r, args.member); await ctx.db.patch(r._id, { away: [...new Set([...(r.away ?? []), args.member])] }); return null; } });
/** The two who disagree most, or `null` as JSON when nobody does. */
export const keepClash = internalMutation({ args: { ...run, body: v.string() }, returns: v.null(), handler: async (ctx, args) => { const { r } = await held(ctx, args, "council"); await put(ctx, r._id, "clash", args.body); return null; } });
export const keepReply = internalMutation({ args: { ...run, member: v.string(), body: v.string() }, returns: v.null(), handler: async (ctx, args) => { const { r } = await held(ctx, args, "council"); isMember(r, args.member); await put(ctx, r._id, `reply:${args.member}`, args.body); return null; } });
/** The conclusion. The review is done with it. `left` is what the same run asks for after it, and keeps its hold for. */
export const keepAdvice = internalMutation({
  args: { ...run, body: v.string(), first: v.string(), verdict: v.string(), left: v.optional(v.array(v.literal("compared"))) }, returns: v.null(),
  handler: async (ctx, args) => {
    const { r } = await held(ctx, args, "council"), left = args.left?.length ? args.left : undefined;
    if (r.status === "done") fail("invalid", "That advice can’t be kept.");
    await put(ctx, r._id, "advice", args.body);
    const next: Partial<Review> = { status: "done", first: args.first.slice(0, 300), verdict: args.verdict.slice(0, 20), hold: left ? r.hold : undefined, error: undefined, doneAt: Date.now(), left, points: tallyOf(listedTakes(takesIn(r, await parts(ctx, r._id)), read<CouncilAdvice | null>(args.body, null)), {}) };
    await ctx.db.patch(r._id, next);
    await tellReview(ctx, { ...r, ...next } as Review);
    return null;
  },
});
/** What comes after the conclusion: what became of the points of the review before. */
export const keepMore = internalMutation({ args: { ...run, key: v.literal("compared"), body: v.string() }, returns: v.null(), handler: async (ctx, args) => { const { r } = await held(ctx, args, "council"); if (!r.left?.includes(args.key)) fail("invalid", "That can’t be kept with this review."); await put(ctx, r._id, args.key, args.body); await ctx.db.patch(r._id, { left: undefined, hold: undefined, error: undefined }); return null; } });
/** Ends a run that couldn't go on. One that has its conclusion stays done. */
export const broke = internalMutation({ args: { ...run, error: v.string() }, returns: v.null(), handler: async (ctx, args) => { const { r } = await held(ctx, args, "council"); await stopped(ctx, r, args.error); if (r.status !== "done") await tellReview(ctx, { ...r, status: "stopped", error: args.error }); return null; } });
export const refuse = internalMutation({ args: { ...which, error: v.string() }, returns: v.null(), handler: async (ctx, args) => await refused(ctx, args, "council") });
const mayStop = (m: Parameters<typeof mayDelete>[0], r: Review) => atLeast(m.role, "member") && mayDelete(m, r.by);
/** Somebody stops it. What was said is kept, what is being asked for is paid as far as it got, and one that isn't running is left as it is. */
export const stop = internalMutation({
  args: which, returns: v.null(),
  handler: async (ctx, args) => {
    const f = await found(ctx, args, "member", "runs:write", "council"), { r, user } = f;
    if (!mayStop(f, r)) fail("forbidden", "Only the person who started this, or an admin, can stop it.");
    if (["new", "working"].includes(statusOf(r)) || moreOf(r) === "working") await stopped(ctx, r, `Stopped by ${user?.name || user?.email || "someone in the team"}. What was said so far is kept.`);
    return null;
  },
});

// A finished one

/** Settles a point, opens it again with null, or gives it to somebody in the team, who hears of it. Whatever isn't sent stays. */
export const mark = internalMutation({
  args: { ...which, member: v.string(), point: v.number(), as: v.optional(markAs), note: v.optional(v.string()), /** A person of the team, or null for nobody. */ owner: v.optional(v.union(v.string(), v.null())) }, returns: tally,
  handler: async (ctx, { member, as, owner, ...args }) => {
    const { r, team, user } = await found(ctx, args, "member", "runs:write", "council"), all = await parts(ctx, r._id), ref = `${member} ${args.point}`, takes = takesIn(r, all), point = takes.find((t) => t.critic === member)?.points?.[args.point - 1], old = marksIn(all)[ref]?.as;
    if (as === undefined && owner === undefined && (args.note === undefined || !old)) fail("invalid", "Say how the point is settled, or whose it is.");
    if (owner !== undefined) {
      if (r.status !== "done" || point?.kind !== "change") fail("not_found", "That point isn’t in this review, or it is one to keep.");
      const to = owner === null ? null : ctx.db.normalizeId("users", owner), { [ref]: had, ...rest } = read<Record<string, string>>(bodyOf(all, "owners"), {});
      if (owner !== null && (!to || !(await membership(ctx, to, team._id)))) fail("invalid", "Choose someone in the team.");
      await put(ctx, r._id, "owners", JSON.stringify(to ? { ...rest, [ref]: to } : rest));
      if (to && to !== had && to !== user?._id && user) await ctx.db.insert("notifications", { user: to, team: team._id, kind: "point", review: r._id, problem: ref, by: user._id, at: Date.now() });
    }
    return as === undefined && args.note === undefined ? r.points ?? tallyOf(listedIn(r, all), marksIn(all)) : await marked(ctx, { ...args, critic: member, as: as === undefined ? old! : as }, "council");
  },
});
/** Whether a point helped, from each person once. */
export const useful = internalMutation({ args: { ...which, member: v.string(), point: v.number(), useful: v.union(v.boolean(), v.null()) }, returns: v.null(), handler: async (ctx, { member, ...args }) => await rated(ctx, { ...args, critic: member }, "council") });
/** Takes a question to a member up, and keeps their answer. */
export const question = internalMutation({ args: { ...which, id: v.string(), member: v.string(), point: v.optional(v.number()), question: v.string() }, returns: askedSaid, handler: async (ctx, { member, ...args }) => await askedOf(ctx, { ...args, critic: member }, "council") });
export const answer = internalMutation({ args: { ...which, id: v.string(), answer: v.union(v.string(), v.null()) }, returns: v.null(), handler: async (ctx, args) => await answered(ctx, args, "council") });

export const get = internalQuery({
  args: { ...which, /** What stands on each picture too, which is much and only of use to whoever asks the members. */ things: v.optional(v.boolean()) },
  handler: async (ctx, args) => {
    const f = await found(ctx, args, "viewer", "runs:read", "council"), { r, team, user } = f, all = await parts(ctx, r._id), review = reviewIn(r, all), files = await shots(ctx, r._id), was = before(all), asked = questionsIn(all), owners = read<Record<string, string>>(bodyOf(all, "owners"), {}), marks = marksIn(all), people = await namesOf(ctx, [r.by, ...Object.values(marks).map((m) => m.by), ...asked.map((q) => q.by), ...Object.values(owners)]), named = (id: string | undefined) => (id && people.get(id)) || null;
    if (args.things) { const on = new Map(files.map((s) => [s.name, s.things])); review.material.shots = review.material.shots.map((s) => { const things = read<Thing[] | null>(on.get(s.id), null); return things ? { ...s, things } : s; }); }
    return {
      uuid: r.uuid, title: r.title, kind: r.kind as Infer<typeof councilKind>, status: statusOf(r), error: r.error ?? null, /** What is being done while it runs, or null. */ now: nowOf(r, all, review), /** All of it as the engine reads it: what was asked, the material, the answers and the conclusion. */ review,
      /** The names of the pictures that are there: S1 and so on, and R1 to R3 for the rivals'. */ shots: files.filter((s) => SHOT.test(s.name)).map((s) => s.name), /** Whether all that the members look at is there. */ read: bodyOf(all, "material") !== null, /** The devices a flow was walked on, until then. */ walked: walkedIn(all).map((w) => w.walk.device),
      /** Whoever sat and hasn't answered. */ missing: missingFrom(review), /** Those of them who didn't answer in time. */ away: (r.away ?? []) as MemberId[], /** It ends with those who answered. */ without: r.without === true, /** What still has to come after the conclusion, and whether somebody is at it. */ left: r.left ?? [], more: moreOf(r),
      /** The review it follows, and what this one was told of it. */ follows: was && { uuid: was.uuid, title: was.title, date: was.date, closed: was.closed.filter((c) => !c.same).length, there: await stillThere(ctx, team._id, was.uuid) }, before: was,
      points: r.points ?? null, marks: Object.fromEntries(Object.entries(marks).map(([ref, { by, ...m }]) => [ref, { ...m, by: named(by) }])), /** Whose each point is. Somebody whose account is gone has none. */ owners: Object.fromEntries(Object.entries(owners).flatMap(([ref, id]) => { const name = named(id); return name ? [[ref, { id, name }]] : []; })) as Record<string, { id: string; name: string }>, /** What this person said of its points. */ useful: usefulTo(all, user),
      /** What was asked of the members, the oldest first. One without an answer is being answered. */ questions: asked.map((q) => ({ id: q.id, member: q.critic as MemberId, point: q.point ?? null, question: q.question, answer: q.answer ?? null, by: named(q.by), at: q.at })),
      host: r.host ?? null, project: r.host ? await calledIn(ctx, team._id, r.host) : null, by: named(r.by), createdAt: r.createdAt, doneAt: r.doneAt ?? null, share: linkIn(r, team), mayDelete: mayDelete(f, r.by), mayStop: mayStop(f, r),
    };
  },
});
/** The newest first, fifty at a time. `cursor` is what the answer before gave. */
export const list = internalQuery({
  args: { token: v.string(), team: v.id("teams"), host: v.optional(v.string()), cursor: v.optional(v.union(v.string(), v.null())) },
  handler: async (ctx, args) => {
    const m = await within(ctx, args.token, args.team, "viewer", "runs:read", "council"), { team } = m, of = ctx.db.query("reviews"), rows = args.host === undefined ? of.withIndex("by_panel", (q) => q.eq("team", team._id).eq("panel", "council")) : of.withIndex("by_panel_site", (q) => q.eq("team", team._id).eq("panel", "council").eq("host", args.host));
    const page = await rows.order("desc").paginate({ cursor: args.cursor ?? null, numItems: LISTED }), called = await calledAll(ctx, team._id, page.page.flatMap((r) => r.host ?? [])), people = await namesOf(ctx, page.page.map((r) => r.by));
    return { cursor: page.isDone ? null : page.continueCursor, reviews: page.page.map((r) => ({ uuid: r.uuid, title: r.title, kind: r.kind as Infer<typeof councilKind>, host: r.host ?? null, project: r.host ? called(r.host) : null, status: statusOf(r), members: r.seats as MemberId[], answered: r.answered, verdict: (r.verdict ?? null) as NonNullable<CouncilReview["advice"]>["verdict"] | null, first: r.first ?? null, points: r.points ?? null, by: (r.by && people.get(r.by)) || null, createdAt: r.createdAt, doneAt: r.doneAt ?? null, mayDelete: mayDelete(m, r.by) })) };
  },
});
/** What the form needs to review the same thing again: what was asked, who sat, and the points of this one that aren't closed. Pictures have to be added anew. */
export const next = internalQuery({
  args: which,
  handler: async (ctx, args) => {
    const { r, team } = await found(ctx, args, "viewer", "runs:read", "council"), all = await parts(ctx, r._id), { ask, members } = reviewIn(r, all), { closed: _, ...asked } = ask, was = told(r, all);
    if (r.status !== "done") fail("invalid", "Review it again when this one is done.");
    // A brief is read anew. What somebody typed as background themselves stays.
    const { brief, ...rest } = asked as typeof asked & { brief?: boolean };
    if (brief) delete rest.background;
    return { /** Send it along as `follows`. */ follows: r.uuid, title: r.title, ask: rest as CouncilAsk, members, host: r.host ?? null, project: r.host ? await calledIn(ctx, team._id, r.host) : null, points: was.points, /** How many points aren't raised again, since they are “Not for us”. */ closed: was.closed.filter((c) => !c.same).length };
  },
});
/** Where a picture is stored. The web server fetches it for whoever may see it. */
export const image = internalQuery({ args: { ...which, name: v.string() }, handler: async (ctx, args) => await fileOf(ctx, (await found(ctx, args, "viewer", "runs:read", "council")).r, args.name) });
export const rename = internalMutation({ args: { ...which, title: v.string() }, returns: v.null(), handler: async (ctx, args) => await renamed(ctx, args, "council") });
export const remove = internalMutation({ args: which, returns: v.null(), handler: async (ctx, args) => await removed(ctx, args, "council") });
export const share = internalMutation({ args: { ...which, on: v.boolean() }, returns: sharedSaid, handler: async (ctx, args) => await shared(ctx, args, "council") });
