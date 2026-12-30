// Comments on reports: threads on a finding, a visitor's step, highlighted text, or the report as a whole. And on reviews by the marketing critics: on a point, or the review as a whole.
// Everyone in the team takes part, Viewers too: talking isn't spending. Shared links never see any of it.
import { v } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import { internalMutation, internalQuery, type MutationCtx, type QueryCtx } from "./_generated/server";
import { budget, spend } from "./bodies";
import { atLeast, limit, member, membership } from "./access";
import { fail, MINUTE } from "./lib";
import { button, letter, p, quote } from "./letters";
import { send } from "./mail";
import { pictureOf } from "./pictures";
import { commentAnchor } from "./schema";
import { read as partOf } from "./reviewRules";
import { findStudy } from "./studies";
import { hostOf } from "./studyEnd";
import { tellChannels } from "./channels";
import { cut } from "./cut";
import { mayUse, panelOf } from "./reviews";
import { testCalled, withProject } from "./named";

type Ctx = QueryCtx | MutationCtx;
type Anchor = Doc<"threads">["anchor"];
/** The longest comment, in characters. */
export const LONGEST = 4000;
const THREADS = 300, COMMENTS = 2000, MENTIONS = 20, BELL = 40;
/** A review holds fewer, so that it can be erased in one step with what it says. */
const REVIEW_THREADS = 100, REVIEW_COMMENTS = 300;
const site = () => process.env.SITE_URL ?? "https://climbos.app";

/** A comment as it is kept: no control characters but line breaks and tabs, no more than LONGEST characters. */
export function cleanBody(body: string) {
  // eslint-disable-next-line no-control-regex
  const kept = body.replace(/\r\n?/g, "\n").replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, "").replace(/\n{4,}/g, "\n\n\n").trim();
  if (!kept) fail("invalid", "Write something first.");
  if (kept.length > LONGEST) fail("invalid", `Keep a comment under ${LONGEST.toLocaleString("en")} characters.`);
  return kept;
}
const short = (s: string | undefined, most: number) => (s ?? "").replace(/\s+/g, " ").trim().slice(0, most);

/** Checks where a thread goes, and gives the spot it shares with others there. */
export function placeOf(a: Anchor): { anchor: Anchor; spot: string } {
  if (a.kind === "report") return { anchor: { kind: "report" }, spot: "report" };
  if (a.kind === "finding") {
    const key = short(a.key, 100);
    if (!key) fail("invalid", "Choose a problem.");
    return { anchor: { kind: "finding", key }, spot: `finding:${key}` };
  }
  if (a.kind === "point") {
    const key = short(a.key, 40);
    if (!/^[a-z]{2,20} [1-9]\d?$/.test(key)) fail("invalid", "Choose a point.");
    return { anchor: { kind: "point", key }, spot: `point:${key}` };
  }
  if (a.kind === "step") {
    const visit = short(a.visit, 40), step = a.step ?? -1;
    if (!visit || !Number.isInteger(step) || step < 0 || step > 10_000) fail("invalid", "Choose a step.");
    return { anchor: { kind: "step", visit, step }, spot: `step:${visit}:${step}` };
  }
  const quote = short(a.quote, 500), tab = short(a.tab, 30);
  if (quote.length < 2) fail("invalid", "Highlight some text first.");
  return { anchor: { kind: "text", quote, ...(tab ? { tab } : {}) }, spot: "text" };
}

async function runOf(ctx: Ctx, team: Id<"teams">, uuid: string) {
  const run = await ctx.db.query("runs").withIndex("by_uuid", (q) => q.eq("uuid", uuid)).unique();
  if (!run || run.team !== team || run.deletedAt) fail("not_found", "That report doesn’t exist.");
  return run;
}
/** What a thread is on: a report, or a review by the marketing critics or the Design council. */
type Place = { run: Doc<"runs">; review: null } | { run: null; review: Doc<"reviews"> };
/** Where a thread lives: one report, the combined report of an audience test, which keeps its threads on its first remaining test, or a review while the team has the tool it is of. */
async function placeIn(ctx: Ctx, team: Doc<"teams">, args: { uuid: string; study?: string; review?: boolean }): Promise<Place & { study: string | null }> {
  if (args.review) {
    const review = await ctx.db.query("reviews").withIndex("by_uuid", (q) => q.eq("uuid", args.uuid)).unique(), ours = review?.team === team._id;
    await mayUse(ctx, team, ours ? panelOf(review) : "critics");
    if (!ours) return fail("not_found", "That review doesn’t exist.");
    return { run: null, review, study: null };
  }
  if (!args.study) return { run: await runOf(ctx, team._id, args.uuid), review: null, study: null };
  const study = await findStudy(ctx, team._id, args.study), run = await hostOf(ctx, study);
  if (!run) return fail("not_found", "That audience test has no reports left.");
  return { run, review: null, study: study.uuid };
}
/** The page a thread opens on. */
const pathOf = (t: Pick<Doc<"threads">, "_id" | "study">, on: Place) => `/app/${on.review ? `${panelOf(on.review)}/reviews/${on.review.uuid}` : t.study ? `studies/${t.study}` : `tests/${on.run.uuid}`}?thread=${t._id}`;
const linkOf = (t: Pick<Doc<"threads">, "_id" | "study">, on: Place) => `${site()}${pathOf(t, on)}`;
/** The ids of what a thread is on, for its rows. */
const idsOf = (on: Place) => (on.review ? { review: on.review._id } : { run: on.run._id });
/** The threads and the comments there, and how many it can hold. */
const holds = (on: Place) => (on.review ? { threads: REVIEW_THREADS, comments: REVIEW_COMMENTS, what: "review" } : { threads: THREADS, comments: COMMENTS, what: "report" });
const saidOn = (ctx: Ctx, on: Place) => (on.review ? ctx.db.query("comments").withIndex("by_review", (q) => q.eq("review", on.review._id)) : ctx.db.query("comments").withIndex("by_run", (q) => q.eq("run", on.run._id)));
/** Refuses once more comments than a report or a review can hold. */
async function fits(ctx: Ctx, on: Place) { const h = holds(on); if ((await saidOn(ctx, on).take(h.comments)).length >= h.comments) fail("invalid", `This ${h.what} has as many comments as it can hold.`); }
/** A thread and what it is on. A study's thread is the study's: it lasts while the study does, whichever of its tests is gone. */
async function threadOf(ctx: Ctx, team: Doc<"teams">, id: string): Promise<{ thread: Doc<"threads">; on: Place }> {
  const known = ctx.db.normalizeId("threads", id), t = known && (await ctx.db.get(known));
  if (!t || t.team !== team._id) return fail("not_found", "That comment is gone.");
  const on = await placeOfThread(ctx, t);
  if (on?.review) await mayUse(ctx, team, panelOf(on.review));
  if (!on) return fail("not_found", "That comment is gone.");
  return { thread: t, on };
}
/** The review or the live report a thread belongs to, or null: a study's first remaining test, or the thread's own test. */
async function placeOfThread(ctx: Ctx, t: Doc<"threads">): Promise<Place | null> {
  if (t.review) { const review = await ctx.db.get(t.review); return review ? { run: null, review } : null; }
  const run = await reportOf(ctx, t);
  return run ? { run, review: null } : null;
}
async function reportOf(ctx: Ctx, t: Doc<"threads">) {
  if (t.study) {
    const s = await ctx.db.query("studies").withIndex("by_uuid", (q) => q.eq("uuid", t.study!)).unique();
    return s && s.team === t.team && !s.deletedAt ? await hostOf(ctx, s) : null;
  }
  const run = t.run ? await ctx.db.get(t.run) : null;
  return run && !run.deletedAt ? run : null;
}
/** Only people in the team can be mentioned or given a thread. */
async function teammates(ctx: Ctx, team: Id<"teams">, ids: string[]) {
  const out: Id<"users">[] = [];
  for (const id of [...new Set(ids)].slice(0, MENTIONS)) {
    const user = ctx.db.normalizeId("users", id);
    if (user && (await membership(ctx, user, team))) out.push(user);
  }
  return out;
}

/** Tells people: the bell for everyone named, and an email for each mention. Never the person who wrote it. */
async function tell(ctx: MutationCtx, t: Doc<"threads">, on: Place, by: Doc<"users">, body: string, mentioned: Id<"users">[], kind: "reply" | "first") {
  const now = Date.now(), told = new Set<string>([by._id]);
  const ring = async (user: Id<"users">, what: "mention" | "reply" | "assigned") => {
    if (told.has(user)) return false;
    told.add(user);
    await ctx.db.insert("notifications", { user, team: t.team, kind: what, thread: t._id, ...idsOf(on), by: by._id, at: now });
    return true;
  };
  if (mentioned.length) await limit(ctx, `mention:${by._id}`, 40, 10 * MINUTE, "That’s a lot of mentions. Wait a few minutes.");
  const about = !mentioned.length ? "" : on.review ? `the review “${cut(on.review.title, 80)}”` : `the ${await testCalled(ctx, on.run)} report`;
  for (const user of mentioned) {
    if (!(await ring(user, "mention"))) continue;
    const to = await ctx.db.get(user);
    if (to && !to.suspended) await send(ctx, to.email, `${by.name || "A teammate"} mentioned you on ${about}`, `${by.name || "A teammate"} wrote:\n\n${short(body, 600)}\n\nOpen the comment: ${linkOf(t, on)}`, { html: letter({ title: `${by.name || "A teammate"} mentioned you`, art: "words", peek: short(body, 120), body: p(`On ${about}:`) + quote(by.name || "A teammate", short(body, 600)) + button("Open the comment", linkOf(t, on)) }) });
  }
  if (mentioned.length) {
    const names = (await Promise.all(mentioned.map((m) => ctx.db.get(m)))).flatMap((u) => (u ? [u.name || u.email.split("@")[0]!] : []));
    await tellChannels(ctx, t.team, "mention", { title: `${by.name || "A teammate"} mentioned ${names.join(", ")} on ${about}`, text: short(body, 300), link: linkOf(t, on) });
  }
  if (kind === "first") return;
  // A reply rings for everyone already in the thread, and whoever it's assigned to.
  const earlier = await ctx.db.query("comments").withIndex("by_thread", (q) => q.eq("thread", t._id)).take(200);
  for (const user of [t.createdBy, ...(t.assignee ? [t.assignee] : []), ...earlier.filter((c) => !c.deletedAt).map((c) => c.by)]) if (await membership(ctx, user, t.team)) await ring(user, "reply");
}

/** Every thread on a report, with its comments and the people who can be mentioned. */
export const of = internalQuery({
  args: { token: v.string(), team: v.id("teams"), uuid: v.string(), /** The combined report of this audience test instead. */ study: v.optional(v.string()), /** `uuid` is a review by the marketing critics. */ review: v.optional(v.boolean()) },
  handler: async (ctx, args) => {
    const { team, user, role } = await member(ctx, args.token, args.team, "viewer"), { study, ...on } = await placeIn(ctx, team, args);
    const threads = on.review ? (await ctx.db.query("threads").withIndex("by_review", (q) => q.eq("review", on.review._id)).take(REVIEW_THREADS)).sort((a, b) => b.updatedAt - a.updatedAt)
      : study ? await ctx.db.query("threads").withIndex("by_study", (q) => q.eq("study", study)).order("desc").take(THREADS)
      : (await ctx.db.query("threads").withIndex("by_run", (q) => q.eq("run", on.run._id)).order("desc").take(THREADS)).filter((t) => !t.study);
    // A study's comments are read thread by thread: they belong to the study, whichever test they were written on.
    const comments = study ? (await Promise.all(threads.map((t) => ctx.db.query("comments").withIndex("by_thread", (q) => q.eq("thread", t._id)).take(COMMENTS)))).flat().slice(0, COMMENTS)
      : await saidOn(ctx, on).take(COMMENTS);
    const people = await Promise.all((await ctx.db.query("members").withIndex("by_team", (q) => q.eq("team", team._id)).take(200)).map(async (m) => {
      const u = await ctx.db.get(m.user);
      return u && { id: u._id as string, name: u.name || u.email.split("@")[0]!, picture: pictureOf(u) };
    }));
    const byThread = new Map<string, Doc<"comments">[]>();
    for (const c of comments) byThread.set(c.thread, [...(byThread.get(c.thread) ?? []), c]);
    return {
      me: user._id as string, manages: atLeast(role, "admin"), people: people.filter((p) => p !== null),
      threads: threads.map((t) => ({
        id: t._id as string, anchor: t.anchor, resolvedAt: t.resolvedAt ?? null, resolvedBy: (t.resolvedBy ?? null) as string | null, assignee: (t.assignee ?? null) as string | null, done: Boolean(t.done),
        createdBy: t.createdBy as string, createdAt: t.createdAt, updatedAt: t.updatedAt,
        comments: (byThread.get(t._id) ?? []).map((c) => ({ id: c._id as string, by: c.by as string, body: c.deletedAt ? "" : c.body, mentions: c.deletedAt ? [] : (c.mentions as string[]), createdAt: c.createdAt, editedAt: c.editedAt ?? null, deleted: Boolean(c.deletedAt) })),
      })),
    };
  },
});

/** Starts a thread, or adds to the one already there for a problem, a step or the report. */
export const start = internalMutation({
  args: { token: v.string(), team: v.id("teams"), uuid: v.string(), anchor: commentAnchor, body: v.string(), mentions: v.array(v.string()), study: v.optional(v.string()), review: v.optional(v.boolean()) },
  handler: async (ctx, args) => {
    const { team, user } = await member(ctx, args.token, args.team, "viewer"), { study, ...on } = await placeIn(ctx, team, args);
    if ((args.anchor.kind === "point") !== Boolean(on.review) && args.anchor.kind !== "report") fail("invalid", "Choose what the comment is about.");
    await limit(ctx, `comment:${user._id}`, 60, 10 * MINUTE, "That’s a lot of comments. Wait a few minutes.");
    const body = cleanBody(args.body), mentions = await teammates(ctx, team._id, args.mentions), placed = placeOf(args.anchor), anchor = placed.anchor, spot = study && placed.spot !== "text" ? `study:${placed.spot}` : placed.spot, now = Date.now();
    // A study's spots are the study's: one thread each, whichever of its tests it sits on.
    const there = spot === "text" ? null : on.review ? await ctx.db.query("threads").withIndex("by_review", (q) => q.eq("review", on.review._id).eq("spot", spot)).first() : study ? await ctx.db.query("threads").withIndex("by_study_spot", (q) => q.eq("study", study).eq("spot", spot)).first()
      : await ctx.db.query("threads").withIndex("by_spot", (q) => q.eq("run", on.run._id).eq("spot", spot)).first();
    const most = holds(on), count = on.review ? ctx.db.query("threads").withIndex("by_review", (q) => q.eq("review", on.review._id)) : study ? ctx.db.query("threads").withIndex("by_study", (q) => q.eq("study", study)) : ctx.db.query("threads").withIndex("by_run", (q) => q.eq("run", on.run._id));
    if (!there && (await count.take(most.threads)).length >= most.threads) fail("invalid", `A ${most.what} can have ${most.threads} threads.`);
    if (there || on.review) await fits(ctx, on);
    const id = there?._id ?? (await ctx.db.insert("threads", { team: team._id, ...idsOf(on), spot, anchor, createdBy: user._id, createdAt: now, updatedAt: now, ...(study ? { study } : {}) }));
    if (there) await ctx.db.patch(id, { updatedAt: now });
    await ctx.db.insert("comments", { thread: id, team: team._id, ...idsOf(on), by: user._id, body, mentions, createdAt: now });
    await tell(ctx, (await ctx.db.get(id))!, on, user, body, mentions, there ? "reply" : "first");
    return id as string;
  },
});

export const reply = internalMutation({
  args: { token: v.string(), team: v.id("teams"), thread: v.string(), body: v.string(), mentions: v.array(v.string()) },
  handler: async (ctx, args) => {
    const { team, user } = await member(ctx, args.token, args.team, "viewer"), { thread, on } = await threadOf(ctx, team, args.thread);
    await limit(ctx, `comment:${user._id}`, 60, 10 * MINUTE, "That’s a lot of comments. Wait a few minutes.");
    await fits(ctx, on);
    const body = cleanBody(args.body), mentions = await teammates(ctx, team._id, args.mentions), now = Date.now();
    const id = await ctx.db.insert("comments", { thread: thread._id, team: team._id, ...idsOf(on), by: user._id, body, mentions, createdAt: now });
    await ctx.db.patch(thread._id, { updatedAt: now });
    await tell(ctx, thread, on, user, body, mentions, "reply");
    return id as string;
  },
});

async function commentOf(ctx: MutationCtx, team: Id<"teams">, id: string) {
  const known = ctx.db.normalizeId("comments", id), c = known && (await ctx.db.get(known));
  if (!c || c.team !== team || c.deletedAt) fail("not_found", "That comment is gone.");
  return c;
}

/** Only the person who wrote it changes a comment. New mentions are told; earlier ones aren't told again. */
export const edit = internalMutation({
  args: { token: v.string(), team: v.id("teams"), comment: v.string(), body: v.string(), mentions: v.array(v.string()) },
  handler: async (ctx, args) => {
    const { team, user } = await member(ctx, args.token, args.team, "viewer"), c = await commentOf(ctx, team._id, args.comment);
    if (c.by !== user._id) fail("forbidden", "Only the person who wrote a comment can change it.");
    await limit(ctx, `comment:${user._id}`, 60, 10 * MINUTE, "That’s a lot of changes. Wait a few minutes.");
    const body = cleanBody(args.body), mentions = await teammates(ctx, team._id, args.mentions), added = mentions.filter((m) => !c.mentions.includes(m));
    await ctx.db.patch(c._id, { body, mentions, editedAt: Date.now() });
    const { thread, on } = await threadOf(ctx, team, c.thread);
    if (added.length) await tell(ctx, thread, on, user, body, added, "first");
  },
});

/** The writer, or the team's Owner or an Admin. A thread with nothing left in it goes too. */
export const remove = internalMutation({
  args: { token: v.string(), team: v.id("teams"), comment: v.string() },
  handler: async (ctx, args) => {
    const { team, user, role } = await member(ctx, args.token, args.team, "viewer"), c = await commentOf(ctx, team._id, args.comment);
    if (c.by !== user._id && !atLeast(role, "admin")) fail("forbidden", "Only the writer, the owner or an admin can delete a comment.");
    await ctx.db.patch(c._id, { body: "", mentions: [], deletedAt: Date.now() });
    const rest: Doc<"comments">[] = [];
    for await (const x of ctx.db.query("comments").withIndex("by_thread", (q) => q.eq("thread", c.thread))) if (x.deletedAt) rest.push(x); else return { thread: true };
    for (const x of rest) await ctx.db.delete(x._id);
    for (const n of await ctx.db.query("notifications").withIndex("by_thread", (q) => q.eq("thread", c.thread)).take(500)) await ctx.db.delete(n._id);
    await ctx.db.delete(c.thread);
    return { thread: false };
  },
});

/** Anyone in the team resolves or opens a thread again. */
export const resolve = internalMutation({
  args: { token: v.string(), team: v.id("teams"), thread: v.string(), resolved: v.boolean() },
  handler: async (ctx, args) => {
    const { team, user } = await member(ctx, args.token, args.team, "viewer"), { thread } = await threadOf(ctx, team, args.thread);
    await ctx.db.patch(thread._id, args.resolved ? { resolvedAt: Date.now(), resolvedBy: user._id } : { resolvedAt: undefined, resolvedBy: undefined });
  },
});

/** Gives a thread to a teammate, or to nobody, and marks it done or not. The new assignee hears about it. */
export const assign = internalMutation({
  args: { token: v.string(), team: v.id("teams"), thread: v.string(), assignee: v.optional(v.union(v.string(), v.null())), done: v.optional(v.boolean()) },
  handler: async (ctx, args) => {
    const { team, user } = await member(ctx, args.token, args.team, "viewer"), { thread, on } = await threadOf(ctx, team, args.thread);
    if (args.assignee !== undefined) {
      const to = args.assignee === null ? null : (await teammates(ctx, team._id, [args.assignee]))[0];
      if (to === undefined) fail("invalid", "Choose someone in the team.");
      await ctx.db.patch(thread._id, { assignee: to ?? undefined, done: false });
      if (to && to !== thread.assignee && to !== user._id) await ctx.db.insert("notifications", { user: to, team: team._id, kind: "assigned", thread: thread._id, ...idsOf(on), by: user._id, at: Date.now() });
    }
    if (args.done !== undefined) {
      if (!(args.assignee !== undefined ? args.assignee : thread.assignee)) fail("invalid", "Give it to someone first.");
      await ctx.db.patch(thread._id, { done: args.done });
    }
  },
});

/** The bell: the latest news for this person in this team, and how many are unread. */
export const inbox = internalQuery({
  args: { token: v.string(), team: v.id("teams") },
  handler: async (ctx, args) => {
    const { team, user } = await member(ctx, args.token, args.team, "viewer");
    const unread = (await ctx.db.query("notifications").withIndex("by_unread", (q) => q.eq("user", user._id).eq("team", team._id).eq("readAt", undefined)).take(100)).length;
    const rows = await ctx.db.query("notifications").withIndex("by_user", (q) => q.eq("user", user._id).eq("team", team._id)).order("desc").take(BELL);
    const room = budget(), runs = new Map<string, Doc<"runs"> | null>();
    /** Much of the news is about the same few tests, so each is read once. */
    const once = async (key: string, read: () => Promise<Doc<"runs"> | null>) => { if (!runs.has(key)) { const run = await read(); spend(room, run); runs.set(key, run); } return runs.get(key)!; };
    const show = async (n: Doc<"notifications">) => {
      const own = n.run ? await once(n.run, () => ctx.db.get(n.run!)) : null, by = await ctx.db.get(n.by), who = by ? { name: by.name || by.email.split("@")[0]!, picture: pictureOf(by) } : { name: "Someone", picture: null };
      // News on a study's thread lasts as long as the study, whichever of its tests is gone.
      const onThread = n.kind !== "search" && n.kind !== "problem" && n.thread ? await ctx.db.get(n.thread) : null;
      const last = async (t: Doc<"threads">) => (await ctx.db.query("comments").withIndex("by_thread", (q) => q.eq("thread", t._id).lte("createdAt", n.at)).order("desc").take(5)).find((c) => !c.deletedAt);
      if (onThread?.review) {
        const review = await ctx.db.get(onThread.review);
        spend(room, review);
        return review && { id: n._id as string, kind: n.kind, at: n.at, read: Boolean(n.readAt), uuid: review.uuid, host: review.host ?? "", /** The review it is on, which needn't have a project. */ review: review.title, thread: onThread._id as string, anchor: onThread.anchor, study: null, search: null, count: 0, by: who, text: short((await last(onThread))?.body, 160), href: pathOf(onThread, { run: null, review }) };
      }
      // News of a design review itself: it is through, or one of its points is this person's.
      if (n.kind === "reviewed" || n.kind === "point") {
        const review = n.review ? await ctx.db.get(n.review) : null, [who_, nth] = (n.problem ?? "").split(" "), part = review && n.kind === "point" ? await ctx.db.query("reviewParts").withIndex("by_review", (q) => q.eq("review", review._id).eq("key", `take:${who_}`)).unique() : null;
        spend(room, review, part);
        return review && { ...(n.kind === "reviewed" && review.status !== "done" ? { stopped: true as const } : {}), id: n._id as string, kind: n.kind, at: n.at, read: Boolean(n.readAt), uuid: review.uuid, host: review.host ?? "", review: review.title, thread: "", anchor: n.kind === "point" ? { kind: "point" as const, key: n.problem } : { kind: "report" as const }, study: null, search: null, count: 0, by: who, text: short(n.kind === "point" ? partOf<{ points?: { title?: string }[] }>(part?.body, {}).points?.[Number(nth) - 1]?.title : review.status === "done" ? review.first : review.error, 160), href: `/app/${panelOf(review)}/reviews/${review.uuid}` };
      }
      const run = onThread?.study ? await once(onThread.study, () => reportOf(ctx, onThread)) : own && !own.deletedAt ? own : null;
      if (!run) return null;
      if (n.kind === "search") {
        // News from a kept search: the search may have been deleted since.
        const kept = n.search ? await ctx.db.get(n.search) : null;
        return { id: n._id as string, kind: n.kind, at: n.at, read: Boolean(n.readAt), uuid: run.uuid, host: run.host, review: null, thread: "", anchor: { kind: "report" as const }, study: null, search: kept ? { id: kept._id as string, query: kept.query } : null, count: n.count ?? 1, by: who, text: kept ? `“${short(kept.query, 120)}”` : "A kept search", href: kept ? `/app/search?saved=${kept._id}` : `/app/tests/${run.uuid}` };
      }
      // A problem given to this person: it opens on its report.
      if (n.kind === "problem") {
        const p = n.problem === undefined ? null : await ctx.db.query("problems").withIndex("by_key", (q) => q.eq("team", team._id).eq("key", n.problem!)).unique();
        if (!p) return null;
        return { id: n._id as string, kind: n.kind, at: n.at, read: Boolean(n.readAt), uuid: p.run, host: p.host, review: null, thread: "", anchor: { kind: "finding" as const, key: p.finding }, study: null, search: null, count: 0, by: who, text: short(p.title, 160), href: `/app/tests/${p.run}?tab=findings#${encodeURIComponent(p.finding)}` };
      }
      const thread = onThread;
      if (!thread) return null;
      return {
        id: n._id as string, kind: n.kind, at: n.at, read: Boolean(n.readAt), uuid: run.uuid, host: run.host, review: null, thread: thread._id as string, anchor: thread.anchor, study: thread.study ?? null, search: null, count: 0,
        by: who, text: short((await last(thread))?.body, 160), href: pathOf(thread, { run, review: null }),
      };
    };
    const items = [];
    for (const n of rows) { if (room.left <= 0) { room.more = true; break; } items.push(await show(n)); }
    return { unread, items: await withProject(ctx, team._id, items.filter((x) => x !== null)), /** There is older news that isn't here. */ more: room.more };
  },
});

/** Marks some news read, or all of it. */
export const read = internalMutation({
  args: { token: v.string(), team: v.id("teams"), ids: v.optional(v.array(v.string())), thread: v.optional(v.string()) },
  handler: async (ctx, args) => {
    const { team, user } = await member(ctx, args.token, args.team, "viewer"), now = Date.now();
    const unread = await ctx.db.query("notifications").withIndex("by_unread", (q) => q.eq("user", user._id).eq("team", team._id).eq("readAt", undefined)).take(500);
    // Only what was named: a search's or a problem's news has no thread, and must not match a missing one.
    const named = (n: Doc<"notifications">) => (args.ids ? args.ids.includes(n._id) : false) || (args.thread !== undefined && n.thread !== undefined && n.thread === args.thread);
    for (const n of unread) if ((!args.ids && !args.thread) || named(n)) await ctx.db.patch(n._id, { readAt: now });
  },
});

/** Erases what a team said about a review, with the news of it. */
export async function eraseTalk(ctx: MutationCtx, review: Id<"reviews">) {
  for (const t of await ctx.db.query("threads").withIndex("by_review", (q) => q.eq("review", review)).take(REVIEW_THREADS)) {
    for (const n of await ctx.db.query("notifications").withIndex("by_thread", (q) => q.eq("thread", t._id)).take(1000)) await ctx.db.delete(n._id);
    await ctx.db.delete(t._id);
  }
  for (const c of await ctx.db.query("comments").withIndex("by_review", (q) => q.eq("review", review)).take(REVIEW_COMMENTS)) await ctx.db.delete(c._id);
  for (const n of await ctx.db.query("notifications").withIndex("by_review", (q) => q.eq("review", review)).take(1000)) await ctx.db.delete(n._id);
}
/** Someone left the team: their bell there goes. */
export async function forgetBell(ctx: MutationCtx, team: Id<"teams">, user: Id<"users">) {
  for (const n of await ctx.db.query("notifications").withIndex("by_user", (q) => q.eq("user", user).eq("team", team)).take(1000)) await ctx.db.delete(n._id);
}
