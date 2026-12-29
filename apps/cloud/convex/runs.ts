import { cut } from "./cut";
import { getDocumentSize, v } from "convex/values";
import { gradeDropped } from "./channels";
import { afterFinish as searchesAfter } from "./savedSearches";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { internalMutation, internalQuery, type MutationCtx, type QueryCtx } from "./_generated/server";
import { soundSignals } from "./agreement";
import { leaningsOf } from "./votes";
import { bodyOf, budget, changeBody, eraseBody, full, keepBody, some } from "./bodies";
import { atLeast, caller, isPlatformOwner, limit, member, membership, person, type Scope } from "./access";
import { folderOf } from "./folders";
import { post, selling } from "./credits";
import { announce } from "./hooks";
import { endingsOf, NOBODY, NOBODY_CAME, stageBefore, waits, whoClicked, whoWentOn } from "./journeys";
import { forget } from "./outcomes";
import { DAY, fail, MINUTE, normHost, randomToken, text } from "./lib";
import { calledAll, calledIn, mustExist, nameOf, needsAddress, testCalled } from "./named";
import { isNamed } from "./namedRules";
import { liveViewFor, runningLow } from "./models";
import { CREDIT, DOLLAR } from "./money";
import { checkPanel, forgetMemories, keepMemories } from "./panels";
import { outside, listedNow, tidyName } from "./names";
import * as problems from "./problems";
import { climbosFault, OUR_SIDE, tellBroken, tellPerson } from "./ready";
import { isCompetitor } from "./projects";
import { alone, byWatch, earlierOf, sameSubject } from "./same";
import { endIfEmpty } from "./studyEnd";
import { tellAfter } from "./schedules";
import { MOST_AUDIENCES } from "./audiences";
import { copyFor } from "./copies";
import { audience, command, memory, pauseReason, relation, runKind, runStatus, signals } from "./schema";
import { open as passOf } from "./passes";
import * as signIns from "./signIns";
import { eraseRun, payer } from "./teams";
import { noteAfter } from "./watches";
import { roomToListen } from "./listen";
import { lastPlayed, macAppIn, mayPlayOnMac, onlyThere, waitingOnMac } from "./localMcp";
import { fitsTraffic, sameMix } from "./trafficRules";
import { CLIPS, EMAILS as EMAIL_MIMES, FETCHED_MIMES, FETCHED_SIZE, MATERIAL, MOST_ASKERS, MOST_CLIP, MOST_FETCHED, MOST_FILES, MOST_MEDIA_FILES, MOST_PICTURE, MOST_SHELF_FILES, OFFICE, PREPARED, SERIES } from "./uploads";
import { fitsText, MOST_BODY } from "./sizes";
import { languages } from "@climbos/engine/languages";
import { isRead, macTooOld, MEDIA, READS, WORKS } from "./reads";
import { wakeFor } from "./wake";
import { eraseFiles, untilGone } from "./workFiles";
import { checked, over as askOver } from "./intake";
import { tally } from "./days";
import { brokeAgain } from "./alerts";

const teamArg = v.union(v.id("teams"), v.null());
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const BODY = MOST_BODY;
/** Bytes, as Convex counts them: a character of Chinese or Japanese text is three. */
const tooBig = (body: string) => body.length > BODY || new TextEncoder().encode(body).byteLength > BODY;
const LEASE = 60_000;
/** Cloud tests one team may have going at once. The rest wait in line. */
const AT_ONCE = 2;

async function find(ctx: QueryCtx | MutationCtx, token: string, teamId: Id<"teams"> | null, uuid: string, scope: Scope) {
  const who = await caller(ctx, token, teamId, scope);
  const run = await ctx.db.query("runs").withIndex("by_uuid", (q) => q.eq("uuid", uuid)).unique();
  if (!run || run.team !== who.team._id || run.deletedAt) fail("not_found", "That test doesn’t exist.");
  return { ...who, run };
}

/** How many people a list says a test has, and how many finished: the first group's, as its report counts them. */
export function shownPeople(r: Pick<Doc<"runs">, "visitors" | "done" | "second">) {
  const visitors = r.visitors - (r.second ?? 0);
  return { visitors, done: Math.min(r.done, visitors) };
}
/** People in a body's second group, or undefined without one. `fitsPeople` has checked it already. */
function secondOf(body: string): number | undefined {
  try { const n = (JSON.parse(body) as { setup?: { confirm?: { personas?: unknown[] } } }).setup?.confirm?.personas?.length; return n || undefined; } catch { return undefined; }
}

const summary = (r: Doc<"runs">) => ({
  uuid: r.uuid, host: r.host, status: r.status, pause: r.pause ?? null, stage: r.stage ?? null, place: r.place, source: r.source, date: r.date,
  score: r.score ?? null, scale: r.scale ?? 1, headline: r.headline ?? null, ...shownPeople(r), charged: r.charged, limit: r.limit, updatedAt: r.updatedAt,
  kind: r.kind ?? "full" as const, folder: r.folder ?? null, schedule: r.schedule ?? null, watch: r.watch ?? null, pair: r.pair ?? null, side: r.side ?? 0, relation: r.relation ?? null, retest: r.retest ?? null, retestOf: r.retestOf ?? null, again: r.again ?? null, condition: r.condition ?? null, battle: r.battle ?? false, siteAs: r.siteAs ?? null, copy: r.copy ? { savedAt: r.copy.savedAt, pages: r.copy.pages } : null,
  study: r.study ?? null, audience: r.audience ?? null, chat: r.chat ?? null, subject: r.subject ?? null, title: r.title ?? null, name: r.name ?? null, short: r.short ?? null,
});

/** Where a webhook says the test belongs: a website's address, or null and the name of the project that is only a name. */
async function saidOf(ctx: QueryCtx, r: Doc<"runs">) { const project = await nameOf(ctx, r.team, r.host); return { host: project ? null : r.host, project }; }
/** A test as the calls that change it answer. */
const summed = async (ctx: QueryCtx, r: Doc<"runs">) => ({ ...summary(r), ...resultOf(r), project: await nameOf(ctx, r.team, r.host) });
/** What a webhook says of a test, in the API's words for credits. */
const told = async (ctx: QueryCtx, r: Doc<"runs">) => { const { charged, limit, copy, ...rest } = summary(r); return { ...rest, copy: copyTold(copy), ...(await outside(ctx, r)), id: r.uuid, credits_used: Math.ceil(charged / CREDIT), credits_limit: Math.round(limit / CREDIT) }; };

/** Of a test on a saved copy: when it was made and how many pages it has, as programs read it. */
export const copyTold = (c: { savedAt: number; pages: number } | null) => c && { saved_at: new Date(c.savedAt).toISOString(), pages: c.pages };

/** When its report was ready and what it found, in short. Not in `summary`: a webhook sends that, and these titles can name a rival (`outside` in names.ts). */
const resultOf = (r: Doc<"runs">) => ({ finishedAt: r.finishedAt ?? null, found: r.found ?? null });
/** What Anthropic charged, for the platform owner alone, and whether climbOS paid. */
const costOf = (r: Doc<"runs">, who: { user?: Doc<"users">; program: boolean }) => ({ cost: !who.program && who.user && isPlatformOwner(who.user.email) ? (r.cost ?? 0) : null, house: Boolean(r.house) });

export const list = internalQuery({
  args: { token: v.string(), team: teamArg, before: v.optional(v.number()), limit: v.optional(v.number()),
    /** Only tests whose report was ready at this time or later, the last one first. `before` is then such a time too. */ finishedSince: v.optional(v.number()) },
  handler: async (ctx, args) => {
    const who = await caller(ctx, args.token, args.team, "runs:read"), { team } = who, before = args.before ?? Number.MAX_SAFE_INTEGER, since = args.finishedSince;
    const most = Math.min(200, Math.max(1, args.limit ?? 100)), room = budget();
    const rows = await some(room, since === undefined
      ? ctx.db.query("runs").withIndex("by_team_date", (q) => q.eq("team", team._id).eq("deletedAt", undefined).lt("date", before)).order("desc")
      : ctx.db.query("runs").withIndex("by_team_finished", (q) => q.eq("team", team._id).eq("deletedAt", undefined).gte("finishedAt", since).lt("finishedAt", before)).order("desc"), most);
    // Fewer than were asked for, though there are older ones: `before` reads on from the last. On every row, since the answer is a list.
    const more = room.more && rows.length < most;
    const called = await calledAll(ctx, team._id, rows.map((r) => r.host));
    return rows.map((r) => ({ ...summary(r), project: isNamed(r.host) ? called(r.host) : null, ...resultOf(r), ...costOf(r, who), more }));
  },
});

/** One test. With `since`, only the visits that changed after it. */
export const get = internalQuery({
  args: { token: v.string(), team: teamArg, uuid: v.string(), since: v.optional(v.number()) },
  handler: async (ctx, args) => {
    const { run, user, program } = await find(ctx, args.token, args.team, args.uuid, "runs:read");
    return { ...(await whole(ctx, run, args.since)), ...costOf(run, { user, program }), /** When what was sent for it is deleted, and since when it is. */ filesUntil: run.filesUntil ?? null, filesGone: run.filesGone ?? null, mine: Boolean(user && run.by === user._id), /** Of the person's own test on a Mac: which Mac had it last, and what only that Mac may have for it. */ ...(user && run.by === user._id && run.place === "mac" ? { mac: run.mac ?? null, only: onlyThere(run) } : { mac: null, only: null }), /** Its site is a competitor's: the team only watches it. */ competitor: Boolean(run.watch) && (await isCompetitor(ctx, run.team, run.host)), /** Show each visitor step by step while it runs. */ detail: await liveViewFor(ctx, user), /** Something is playing it right now. */ held: Boolean(run.lease && (run.leaseUntil ?? 0) > Date.now()) };
  },
});
/** The place of a test that waits for a free spot on climbOS's servers, or null when it doesn't. `more` when the line was too long to read to its end. */
export const line = internalQuery({
  args: { token: v.string(), team: teamArg, uuid: v.string() },
  handler: async (ctx, args) => {
    const { run, team } = await find(ctx, args.token, args.team, args.uuid, "runs:read");
    if (run.status !== "queued" || run.place !== "cloud") return null;
    const b = budget(2_000_000), going = await some(b, ctx.db.query("runs").withIndex("by_team_status", (q) => q.eq("team", team._id).eq("place", "cloud").eq("status", "running")), AT_ONCE);
    const ahead = await some(b, ctx.db.query("runs").withIndex("by_status", (q) => q.eq("place", "cloud").eq("status", "queued").lt("date", run.date)), 100), teams = new Map<Id<"teams">, number>();
    // A step after an ad or a page waits for that first. Another team's tests past its own limit wait too, so they don't hold this one up.
    for (const r of ahead) if (!r.deletedAt && isRead(r.subject) === isRead(run.subject) && !((r.relation === "adToPage" || r.relation === "campaign") && r.side)) teams.set(r.team, (teams.get(r.team) ?? 0) + 1);
    return { before: [...teams].reduce((n, [id, tests]) => n + (id === team._id ? tests : Math.min(tests, AT_ONCE)), 0), /** The team has as many tests going as it may. */ full: going.length >= AT_ONCE, more: b.more };
  },
});
/** The id of the report a test is compared with: the one its runner was given, whatever else the team has tested since. Null without one. */
export const previous = internalQuery({
  args: { token: v.string(), team: teamArg, uuid: v.string() },
  returns: v.union(v.string(), v.null()),
  handler: async (ctx, args): Promise<string | null> => {
    const { run } = await find(ctx, args.token, args.team, args.uuid, "runs:read");
    return alone(run) ? null : ((await earlier(ctx, run, { read: 0 }))?.uuid ?? null);
  },
});
export async function whole(ctx: QueryCtx, run: Doc<"runs">, since = 0) {
  const visits = await ctx.db.query("visits").withIndex("by_run", (q) => q.eq("run", run._id)).take(60);
  return { ...(await summed(ctx, run)), body: await bodyOf(ctx, run), visits: visits.filter((x) => x.updatedAt > since).map((x) => ({ visit: x.visit, body: x.body })) };
}

export const image = internalQuery({
  args: { token: v.string(), team: teamArg, uuid: v.string(), name: v.string() },
  handler: async (ctx, args) => {
    const { run } = await find(ctx, args.token, args.team, args.uuid, "runs:read");
    return await imageUrl(ctx, run._id, args.name);
  },
});
/** A picture of a test, for the runner that is playing it. */
export const picture = internalQuery({
  args: { uuid: v.string(), lease: v.string(), name: v.string() },
  handler: async (ctx, args) => {
    const run = await ctx.db.query("runs").withIndex("by_uuid", (q) => q.eq("uuid", args.uuid)).unique();
    if (!run || run.lease !== args.lease) fail("lost_lease", "Another runner has this test.");
    return await imageUrl(ctx, run._id, args.name);
  },
});
/** An uploaded file of a test, for the runner that is playing it. Only files the test's own subject names, and only from its own team. */
export const asset = internalQuery({
  args: { uuid: v.string(), lease: v.string(), asset: v.string() },
  returns: v.union(v.string(), v.null()),
  handler: async (ctx, args) => {
    const run = await ctx.db.query("runs").withIndex("by_uuid", (q) => q.eq("uuid", args.uuid)).unique();
    if (!run || run.lease !== args.lease) fail("lost_lease", "Another runner has this test.");
    if (!subjectAssets(await bodyOf(ctx, run)).includes(args.asset)) return null;
    const id = ctx.db.normalizeId("assets", args.asset), row = id ? await ctx.db.get(id) : null;
    if (!row || row.team !== run.team) return null;
    return await ctx.storage.getUrl(row.file);
  },
});
/** The saved copy a test is played on, for whoever plays it: the only way to its file. Null once it is deleted. */
export const copy = internalQuery({
  args: { uuid: v.string(), lease: v.string() }, returns: v.union(v.string(), v.null()),
  handler: async (ctx, args) => {
    const run = await ctx.db.query("runs").withIndex("by_uuid", (q) => q.eq("uuid", args.uuid)).unique();
    if (!run || run.lease !== args.lease) fail("lost_lease", "Another runner has this test.");
    const row = run.copy ? await ctx.db.get(run.copy.id) : null;
    return row && row.team === run.team ? await ctx.storage.getUrl(row.file) : null;
  },
});
/** The uploaded files a stored test's subject names, with an id each. */
function subjectFiles(body: string): { asset: string; source?: unknown; mime?: unknown }[] {
  try {
    const files = (JSON.parse(body) as { setup?: { subject?: { files?: { asset?: unknown; source?: unknown; mime?: unknown }[] } } }).setup?.subject?.files;
    return Array.isArray(files) ? files.flatMap((f) => (typeof f?.asset === "string" ? [{ asset: f.asset, source: f.source, mime: f.mime }] : [])) : [];
  } catch { return []; }
}
const uniqueAssets = (files: { asset: string }[]) => [...new Set(files.map((f) => f.asset))];
/** The ids of the uploaded files a stored test's subject names: its own and the pictures fetched from an email. */
export const subjectAssets = (body: string): string[] => uniqueAssets(subjectFiles(body));
/** The files someone added themselves: those without a `source`. */
export const ownFiles = (body: string): string[] => uniqueAssets(subjectFiles(body).filter((f) => f.source == null));
/** The pictures the web server fetched from an email's own links: those with a `source`. */
export const fetchedFiles = (body: string): string[] => uniqueAssets(subjectFiles(body).filter((f) => f.source != null));
/** The kinds of test that are an email: their pictures are fetched by the web server. */
const EMAILS = ["newsletter", "coldEmail", "pressRelease", "sequence", "productEmail", "application", "message", "invitation"];
/** Whether a body is an email. A message on a phone and an invitation on a card are not, though they are of a kind that can be one. */
const isMail = (body: string): boolean => { const type = subjectType(body) ?? "", form = formIn(body); return EMAILS.includes(type) && (type !== "message" || form === "email") && (type !== "invitation" || form !== "card"); };
/** The kinds of test about one document. */
const DOCUMENTS = ["deck", "proposal", "onePager", "cv"];
/** The kinds of test whose versions may be compared three at a time: "Fix and test again" tries two new subject lines, headlines or texts beside the first. A video and an app listing are compared by hand. */
const THREE_VERSIONS = ["newsletter", "coldEmail", "pressRelease", "application", "message", "invitation", "searchAd", "socialAd", "socialPost", "banner", "youtube", "appListing", ...WORKS, ...MEDIA];
/** The kinds of test whose versions are all of that kind. */
const ONE_KIND = [...THREE_VERSIONS, "sequence", "productEmail", "aiAnswer", "brandVoice", "support"];
/** The kinds of test that can show a video. */
const PLAYS_VIDEO = ["socialAd", "socialPost", "youtube"];
/** The kinds of test that are only words: they show no file at all. */
const ONLY_WORDS = ["searchAd", "jobPost", "aiAnswer", "brandVoice", "support"];
/** What kind of file an email test's own email is, from its upload: "" for pasted text. */
async function emailFormat(ctx: MutationCtx, team: Id<"teams">, body: string): Promise<string> {
  const own = subjectFiles(body).filter((f) => f.source == null);
  return (await Promise.all(own.map(async (f) => {
    const id = ctx.db.normalizeId("assets", f.asset), row = id ? await ctx.db.get(id) : null;
    return row && row.team === team ? row.mime : String(f.mime ?? "");
  }))).join();
}
/** Whether a body is a website test: it reads, and names no subject at all. */
function isWebsite(body: string): boolean {
  try { const { setup } = JSON.parse(body) as { setup?: { subject?: unknown } }; return Boolean(setup) && setup!.subject === undefined; } catch { return false; }
}
/** What the website of a body is to whoever opens it: a portfolio, or a page that raises money. */
function siteAsIn(body: string): string | undefined {
  try { const s = (JSON.parse(body) as { setup?: { siteAs?: unknown } }).setup?.siteAs; return typeof s === "string" && s ? s.slice(0, 40) : undefined; } catch { return undefined; }
}
function subjectType(body: string): string | undefined {
  try { const t = (JSON.parse(body) as { setup?: { subject?: { type?: unknown } } }).setup?.subject?.type; return typeof t === "string" ? t.slice(0, 40) : undefined; } catch { return undefined; }
}
/** Whether somebody put rivals of their own on a shelf, as the engine's `rivalNames` reads them. Made-up ones belong to nobody. */
function hasRivals(body: string): boolean {
  try { const s = (JSON.parse(body) as { setup?: { subject?: { type?: unknown; fields?: { rivals?: string } } } }).setup?.subject, all: unknown = s?.type === "shelf" ? JSON.parse(s.fields?.rivals ?? "null") : null; return Array.isArray(all) && all.some((r: { name?: unknown } | null) => typeof r?.name === "string" && r.name.trim() !== ""); } catch { return false; }
}
/** Whether what is watched or heard is given as a link, which nothing was prepared of. */
const linkIn = (body: string): unknown => { try { return (JSON.parse(body) as { setup?: { subject?: { fields?: { link?: unknown } } } }).setup?.subject?.fields?.link; } catch { return undefined; } };
const hasLink = (body: string) => typeof linkIn(body) === "string";
/** The YouTube film such a test is about, by its id there: what was written down of it is kept under that (listen.ts). */
const filmOf = (body: string) => (MEDIA.includes(subjectType(body) ?? "") ? /[?&]v=([\w-]{11})(?:&|$)/.exec(String(linkIn(body) ?? ""))?.[1] : undefined);
/** What a subject test is called, read from its body. Only used when a test starts and by the `titles` backfill; lists read the `title` field. */
export function subjectTitle(r: { subject?: string; body: string }): string | null {
  if (!r.subject) return null;
  try { const t = (JSON.parse(r.body) as { setup?: { subject?: { title?: unknown } } }).setup?.subject?.title; return typeof t === "string" ? cut(t, 200) : null; } catch { return null; }
}
/** Whether a test is of a translation, visits politely (robots.txt first), or lets buyers choose between the team's website and its competitors. */
function has(body: string, what: "translated" | "polite" | "battle" | "copy"): boolean {
  try { return Boolean((JSON.parse(body) as { setup?: Record<string, unknown> }).setup?.[what]); } catch { return false; }
}
/** What runners learned to play after they were first put to work. A test that needs one of these isn't started while no runner says it can, since it would wait in line for good. */
const LEARNED = ["sequence", "productEmail", "appListing", "youtube", "aiAnswer", "brandVoice", "support", "translated", "polite", "battle", "application", "cv", "portfolio", "message", "fundraiser", "invitation", "copy"];
const NOT_YET = "climbOS servers can’t play this type of test yet, so nothing was started or charged.";
/** One row in `limits`: when a runner last said it plays each of LEARNED, as JSON in `page`. */
const RUNNERS = "runners";
const runnersRow = (ctx: QueryCtx | MutationCtx) => ctx.db.query("limits").withIndex("by_key", (q) => q.eq("key", RUNNERS)).unique();
const lastSaid = (page: string | undefined): Record<string, number> => { try { return JSON.parse(page ?? "{}") as Record<string, number>; } catch { return {}; } };
/** Notes what a runner that asks for work can play. Runners ask every few seconds, so it is written once an hour at most. */
/** When every kind in LEARNED was last heard of. */
export const runnersQuietSince = async (ctx: MutationCtx) => { const at = lastSaid((await runnersRow(ctx))?.page); return Math.min(...LEARNED.map((k) => at[k] ?? 0)); };
async function hear(ctx: MutationCtx, kinds: string[]) {
  const said = LEARNED.filter((k) => kinds.includes(k)), now = Date.now();
  if (!said.length) return;
  const row = await runnersRow(ctx), at = lastSaid(row?.page);
  if (said.every((k) => (at[k] ?? 0) > now - 60 * MINUTE)) return;
  const next = { key: RUNNERS, count: 0, resetsAt: now + DAY, page: JSON.stringify({ ...at, ...Object.fromEntries(said.map((k) => [k, now])) }) };
  if (row) await ctx.db.patch(row._id, next); else await ctx.db.insert("limits", next);
}
/** Refuses a cloud test that no runner has said it can play within the last day. */
export async function canBePlayed(ctx: QueryCtx | MutationCtx, needs: string[]) {
  const asked = needs.filter((k) => LEARNED.includes(k));
  if (!asked.length) return;
  const at = lastSaid((await runnersRow(ctx))?.page);
  if (asked.some((k) => (at[k] ?? 0) < Date.now() - DAY)) fail("invalid", NOT_YET);
}
/** Which of LEARNED a test in line needs. The same as `needsOf` finds in a body, with the page and the emails of a campaign, which only a runner that knows sequences plays. */
const neededBy = (run: Doc<"runs">) => LEARNED.filter((k) => k === (run.subject ?? "") || k === run.siteAs || (k === "polite" && (byWatch(run) || run.polite)) || (k === "translated" && run.translated) || (k === "battle" && run.battle) || (k === "copy" && run.copy) || (k === "sequence" && run.relation === "campaign" && Boolean(run.side)));
/** What these tests need a runner to play. */
export const needsOf = (bodies: string[]): string[] => bodies.flatMap((b) => [subjectType(b) ?? siteAsIn(b) ?? "", ...(["translated", "polite", "battle", "copy"] as const).filter((k) => has(b, k))]);
const formIn = (body: string): string | undefined => { try { const f = (JSON.parse(body) as { setup?: { subject?: { fields?: { form?: unknown } } } }).setup?.subject?.fields?.form; return typeof f === "string" && f ? f.slice(0, 40) : undefined; } catch { return undefined; } };
/** What a list and an email call a test by: its title, which may be empty, and its form. */
const titleOf = (body: string) => { const title = subjectTitle({ subject: subjectType(body), body }), form = formIn(body); return { ...(title === null ? {} : { title }), ...(form ? { form } : {}) }; };
export async function imageUrl(ctx: QueryCtx, run: Id<"runs">, name: string) {
  const row = await ctx.db.query("images").withIndex("by_run", (q) => q.eq("run", run).eq("name", name)).unique();
  if (row) return await ctx.storage.getUrl(row.file);
  // A still, a first look or a shelf is a file somebody added, so it isn't stored a second time. It goes by its name or its id.
  if (!isRead((await ctx.db.get(run))?.subject)) return null;
  for (const { asset } of await ctx.db.query("runAssets").withIndex("by_run", (q) => q.eq("run", run)).take(200)) {
    const file = await ctx.db.get(asset);
    if (file && (file.name === name || file._id === name) && file.mime.startsWith("image/") && file.size <= MOST_PICTURE) return await ctx.storage.getUrl(file.file);
  }
  return null;
}

type New = {
  uuid: string; body: string; host: string; visitors: number; limit: number; date: number; source: Doc<"runs">["source"]; place: "cloud" | "mac"; signedIn?: boolean;
  kind?: "quick" | "full"; folder?: Id<"folders">; schedule?: Id<"schedules">; pair?: string; side?: number; relation?: Doc<"runs">["relation"]; retest?: string; retestOf?: string; condition?: string; /** Settled by `startedFrom`. */ again?: string;
  study?: string; audience?: { set: string; name: string }; chat?: string; panel?: Id<"panels">;
  /** The id of a competitor watch of the same team. */ watch?: string; /** For a watch: its home page reads differently from last time. */ wording?: boolean;
};
/** The most people in a test's first group, and in a second group that confirms the findings. */
const MOST_PEOPLE = 50, MOST_CONFIRM = 3, /** Of a battle: fewer choose nothing worth reading, and more would keep a competitor's website busy for hours. */ LEAST_BUYERS = 3, MOST_BUYERS = 25;
/**
 * Whether `visitors` fits what a stored test names. Without a second group it is 50 at most, as always.
 * With one, the body must name both groups, the second of 3 at most, and `visitors` counts them both. A battle has 3 to 25 buyers, all of them named, and no second group.
 */
function fitsPeople(body: string, visitors: number): boolean {
  let setup: { personas?: unknown; battle?: unknown; confirm?: { personas?: unknown } } | undefined;
  try { setup = (JSON.parse(body) as { setup?: typeof setup }).setup; } catch { return false; }
  if (setup?.battle) return !setup.confirm && Array.isArray(setup.personas) && setup.personas.length === visitors && visitors >= LEAST_BUYERS && visitors <= MOST_BUYERS;
  if (!setup?.confirm) return visitors >= 1 && visitors <= MOST_PEOPLE;
  const first = setup.personas, second = setup.confirm.personas;
  if (!Array.isArray(first) || !Array.isArray(second) || !first.length || !second.length) return false;
  return first.length <= MOST_PEOPLE && second.length <= MOST_CONFIRM && visitors === first.length + second.length;
}
const COPY_ALONE = "A saved copy is tested by itself: without a second website, a sign-in or a schedule.";
/** The id of the saved copy a test says it is played on. */
const copyIn = (body: string): unknown => { try { return (JSON.parse(body) as { setup?: { copy?: { id?: unknown } } }).setup?.copy?.id; } catch { return undefined; } };
/** The most tests one team may have waiting, and start in a day. */
const MOST_WAITING = 20, MOST_A_DAY = 100, TOO_MANY_TODAY = "This team has started 100 tests today. Try again tomorrow.";
/** Refuses when the team can't pay, climbOS's month is spent or too many of the team's tests are waiting. Changes nothing. */
export async function hasRoom(ctx: QueryCtx | MutationCtx, team: Doc<"teams">, user: Id<"users"> | undefined, tests: number) {
  const pays = await payer(ctx, team, user);
  if (pays === "credit" && team.balance - team.held <= 0) fail("credit", selling() ? "This team has no credits left. Its owner can buy more in Settings, under Credits." : "This team has no credits left. Ask climbOS for more.");
  if (pays !== "key") {
    if (await runningLow(ctx)) fail("month", "climbOS can’t start new tests for the moment. Tests that are running go on. Try again later.");
  }
  const waiting: Doc<"runs">[] = [];
  let looked = 0;
  for await (const r of ctx.db.query("runs").withIndex("by_team_status", (q) => q.eq("team", team._id).eq("place", "cloud").eq("status", "queued"))) {
    // A competitor watch's test may wait a day for its runner, which mustn't keep the team from starting its own.
    if (!byWatch(r)) waiting.push(r);
    if (waiting.length >= MOST_WAITING || ++looked >= 100) break;
  }
  if (waiting.length + tests <= MOST_WAITING) return;
  // A landing page waits for its ad side, which can sit paused, so letting others finish wouldn't help.
  const held = waiting.filter(waits), pages = held.length;
  if (held.some((r) => r.relation === "campaign")) fail("slow_down", `20 tests are waiting already, and ${pages} of them ${pages === 1 ? "waits for an ad or page test before it" : "wait for an ad or page test before them"}. Finish or stop those tests first.`);
  fail("slow_down", pages ? `20 tests are waiting already, and ${pages} of them ${pages === 1 ? "is a landing page that waits for its" : "are landing pages that wait for their"} ad test. Finish or stop ${pages === 1 ? "that ad test" : "those ad tests"} first.` : "20 tests are waiting already. Let some finish first.");
}
/** Puts tests in line once the team's credit and limits have been checked: one, or a pair that starts together or not at all. */
export async function startRuns(ctx: MutationCtx, team: Doc<"teams">, user: Id<"users"> | undefined, news: New[]) {
  for (const r of news) if (!UUID.test(r.uuid) || tooBig(r.body) || !fitsPeople(r.body, r.visitors) || !r.host) fail("invalid", "That test can’t be read.");
  for (const r of news) if (!subjectType(r.body)) needsAddress(r.host, "A website test");
  for (const host of new Set(news.map((r) => r.host))) await mustExist(ctx, team._id, host);
  for (const r of news) if (DOCUMENTS.includes(subjectType(r.body) ?? "") && subjectFiles(r.body).length > 1) fail("invalid", "A document test takes one file.");
  for (const r of news) { const type = subjectType(r.body) ?? "", most = type === "shelf" ? MOST_SHELF_FILES : MEDIA.includes(type) ? MOST_MEDIA_FILES : MOST_FILES; if (ownFiles(r.body).length > most) fail("invalid", `A test can have at most ${most} files.`); }
  for (const r of news) if (fetchedFiles(r.body).length > MOST_FETCHED) fail("invalid", `A test can have at most ${MOST_FETCHED} pictures from the email.`);
  for (const r of news) if (fetchedFiles(r.body).length && !isMail(r.body)) fail("invalid", "Only an email test can use pictures fetched from an email.");
  for (const r of news) if (subjectType(r.body) === "aiAnswer") {
    if (r.visitors > MOST_ASKERS) fail("invalid", `An AI answer test takes up to ${MOST_ASKERS} people, because each question is a paid search.`);
    if (r.source === "chat" || r.chat !== undefined) fail("invalid", "An AI answer test can’t be played by a chat app.");
  }
  // A fetched picture is only ever a small picture, so own files can't pass as fetched ones.
  for (const r of news) for (const a of fetchedFiles(r.body)) {
    const asset = ctx.db.normalizeId("assets", a), row = asset ? await ctx.db.get(asset) : null;
    if (row && row.team === team._id && (!FETCHED_MIMES.includes(row.mime) || row.size > FETCHED_SIZE)) fail("invalid", "Pictures from an email must be PNG, JPEG, GIF or WebP, 2 MB at most.");
  }
  // What a file is comes from its upload, not from what the test says it is.
  for (const r of news) {
    const files = subjectFiles(r.body), type = subjectType(r.body) ?? "";
    const media = MEDIA.includes(type);
    let videos = 0, emails = 0, works = 0, prepared = 0, clips = 0, unseen = false;
    for (const a of uniqueAssets(files)) {
      const asset = ctx.db.normalizeId("assets", a), row = asset ? await ctx.db.get(asset) : null;
      const named = files.filter((f) => f.asset === a), mime = row && row.team === team._id ? row.mime : named[0]!.mime;
      if (typeof mime === "string" && EMAIL_MIMES.includes(mime)) emails += named.filter((f) => f.source == null).length;
      if (mime === MATERIAL) works += named.length;
      if (mime === PREPARED) prepared += named.length;
      if (typeof mime === "string" && CLIPS.includes(mime)) {
        clips += named.length;
        if (!media && mime.endsWith("/webm")) fail("invalid", "Only a test of video or sound can use this file.");
        if (media && row && row.size > MOST_CLIP) fail("invalid", "A clip can be 16 MB at most.");
      }
      if (row && row.team === team._id && OFFICE.includes(row.mime) && !DOCUMENTS.includes(type)) fail("invalid", "Only a deck, proposal, one-pager or CV can use a PowerPoint or Word file.");
      // The pictures of an email are fetched from it, and have a source.
      if (row && row.team === team._id && row.mime.startsWith("image/") && (ONLY_WORDS.includes(type) || (isMail(r.body) && named.some((f) => f.source == null)))) unseen = true;
      if (row && row.team === team._id && row.mime.startsWith("video/")) videos += named.length;
    }
    if (works && !WORKS.includes(type)) fail("invalid", "Only a test of writing can use this file.");
    if (WORKS.includes(type) && works !== 1) fail("invalid", "A test of writing takes one text.");
    if (prepared && !media) fail("invalid", "Only a test of video or sound can use this file.");
    if (media && (hasLink(r.body) ? clips > 0 || prepared > 1 : !clips || prepared !== 1)) fail("invalid", "Add the video or recording to test.");
    if (media && type !== "video" && videos) fail("invalid", "A test of sound can’t use a video.");
    if (type === "sequence" && (emails < SERIES.least || emails > SERIES.most)) fail("invalid", `A sequence has ${SERIES.least} to ${SERIES.most} emails.`);
    if (unseen) fail("invalid", "This kind of test can’t show an uploaded picture.");
    if (videos && !media && !PLAYS_VIDEO.includes(type)) fail("invalid", "Only a social ad, a social post or a video test can show a video.");
    if (videos > 1 && !media) fail("invalid", "A test can show one video.");
    // The files of such a test are deleted 30 days after it, or when somebody asks, and a page that was open since then still names them.
    if (isRead(type)) for (const a of uniqueAssets(files)) { const id = ctx.db.normalizeId("assets", a), row = id ? await ctx.db.get(id) : null; if (!row || row.team !== team._id) fail("invalid", "The files of that test were deleted, so add the file again."); }
  }
  for (const r of news) if (r.audience) r.audience = { set: r.audience.set.slice(0, 64), name: cut(r.audience.name, 80) };
  for (const r of news) if (r.chat !== undefined) r.chat = r.chat.trim().slice(0, 40) || "Chat app";
  const watches = new Map<string, Id<"schedules">>();
  for (const r of news) if (r.watch !== undefined) {
    const id = ctx.db.normalizeId("schedules", r.watch), row = id ? await ctx.db.get(id) : null;
    if (!row?.watch || row.team !== team._id) fail("invalid", "That watch doesn’t exist.");
    // Of a comparison, only the side that tests the watched site.
    if (news.length === 1 || normHost(r.host) === normHost(row.host)) watches.set(r.uuid, row._id);
  }
  if (news.some((r) => r.watch !== undefined) && !watches.size) fail("invalid", "Neither test is of the website that is watched.");
  // It is looked up here and not taken from the test, whose words come from outside.
  const copies = new Map<string, Awaited<ReturnType<typeof copyFor>>>();
  for (const r of news) if (has(r.body, "copy")) {
    if (r.relation || r.signedIn || r.watch !== undefined || r.schedule || subjectType(r.body) || (["translated", "polite", "battle"] as const).some((k) => has(r.body, k)) || siteAsIn(r.body)) fail("invalid", COPY_ALONE);
    copies.set(r.uuid, await copyFor(ctx, team._id, r.host, copyIn(r.body)));
  }
  if (news[0]!.place === "cloud" || news[0]!.source !== "chat") {
    await hasRoom(ctx, team, user, news.length);
    await roomToListen(ctx, team, user, news);
    for (const _ of news) await limit(ctx, `runs:${team._id}`, MOST_A_DAY, DAY, TOO_MANY_TODAY);
  } else {
    // A chat app costs nothing. It can't hear, so listening to a film is climbOS's, on credits.
    await roomToListen(ctx, team, user, news);
  }
  const now = Date.now(), ids: Id<"runs">[] = [];
  for (const { date, limit: most, signedIn, body, watch: _, ...r } of news) ids.push(await ctx.db.insert("runs", {
    ...r, watch: watches.get(r.uuid), subject: subjectType(body), translated: has(body, "translated") || undefined, polite: has(body, "polite") || undefined, battle: has(body, "battle") || undefined, siteAs: siteAsIn(body), copy: copies.get(r.uuid), link: filmOf(body), ...titleOf(body), second: secondOf(body), team: team._id, by: user, host: r.host.slice(0, 253), status: "queued", kind: r.kind === "quick" ? "quick" : undefined,
    signedIn: signedIn || undefined, ...(hasRivals(body) ? { rivals: true } : {}), done: 0, charged: 0, held: 0, limit: Math.min(500 * DOLLAR, Math.max(DOLLAR / 10, Math.round(most))), attempts: 0, date: Math.min(date, now), updatedAt: now,
  }));
  await tally(ctx, { tests: ids.length });
  for (const [n, id] of ids.entries()) await keepBody(ctx, id, news[n]!.body);
  // Uploaded files join every test that names them, so the daily clean-up keeps them.
  for (const [n, id] of ids.entries()) for (const a of new Set(subjectAssets(news[n]!.body))) {
    const asset = ctx.db.normalizeId("assets", a), row = asset ? await ctx.db.get(asset) : null;
    if (row && row.team === team._id) { await ctx.db.insert("runAssets", { run: id, asset: row._id }); if (!row.linked) await ctx.db.patch(row._id, { linked: true }); }
  }
  await wakeFor(ctx, news.filter((r) => r.place === "cloud").map((r) => subjectType(r.body)));
  return (await ctx.db.get(ids[0]!))!;
}

/**
 * The finished test that a new one of the same type is compared with, from the test someone pressed Test again on. A website's tests find theirs by
 * themselves, so nothing is kept for them, nor for a test that is gone, is another team's or is of something else.
 */
export async function startedFrom(ctx: MutationCtx, team: Id<"teams">, from: string | undefined, body: string, set?: string): Promise<string | undefined> {
  const subject = subjectType(body);
  if (!from || !subject) return undefined;
  let old = await ctx.db.query("runs").withIndex("by_uuid", (q) => q.eq("uuid", from)).unique();
  // An audience test names its first group's test. Each group follows its own.
  if (old?.study && set && old.audience?.set !== set) old = (await ctx.db.query("runs").withIndex("by_study", (q) => q.eq("study", old!.study)).take(MOST_AUDIENCES)).find((r) => r.audience?.set === set) ?? old;
  if (!old || old.team !== team || old.deletedAt || !sameSubject(old.subject, subject)) return undefined;
  // One that never got a report leads on to the test it came from itself.
  return old.status === "finished" ? old.uuid : old.again;
}

/**
 * Starts a test. A cloud test waits for a runner; a Mac test waits for the Mac app of the person who started it.
 * The web server has checked `body` against the engine's format.
 */
export const create = internalMutation({
  args: {
    token: v.string(), team: teamArg, uuid: v.string(), body: v.string(), host: v.string(), visitors: v.number(), limit: v.number(), date: v.number(),
    source: v.union(v.literal("web"), v.literal("mac"), v.literal("api"), v.literal("mcp"), v.literal("chat")),
    place: v.union(v.literal("cloud"), v.literal("mac")), key: v.optional(v.string()), signedIn: v.optional(v.boolean()), kind: v.optional(runKind), folder: v.optional(v.string()), condition: v.optional(v.string()), retest: v.optional(v.string()), retestOf: v.optional(v.string()),
    /** The test someone pressed Test again on, kept for a test that isn't of a website. */
    again: v.optional(v.string()),
    /** The visitor group it uses. */
    audience: v.optional(audience),
    /** The chat app that plays it on the person's Mac, with source "chat". */
    chat: v.optional(v.string()),
    /** The website's panel, whose people play it. Never in a comparison. */
    panel: v.optional(v.id("panels")),
    /** The competitor watch it is added to by hand. */
    watch: v.optional(v.string()),
    /** The other side of a comparison, started with it. `limit` is its own spending limit; without one it has the first side's. */
    other: v.optional(v.object({ uuid: v.string(), body: v.string(), host: v.string(), relation, limit: v.optional(v.number()) })),
    /** Up to two more competitors, as sides 2 and 3; a third version as side 2, for the kinds in THREE_VERSIONS; or a campaign's emails as side 2. */
    more: v.optional(v.array(v.object({ uuid: v.string(), body: v.string(), host: v.string(), limit: v.optional(v.number()) }))),
  },
  handler: async (ctx, { token, team: teamId, key: given, folder, other, more = [], again: from, ...args }) => {
    const { team, user, program } = await caller(ctx, token, teamId, "runs:write");
    if (other?.relation === "adToPage" && (more.length || args.place !== "cloud" || subjectType(args.body) !== "searchAd" || !isWebsite(other.body))) fail("invalid", "An ad-to-page test is a search ad and its landing page, played on climbOS servers.");
    const campaign = other?.relation === "campaign";
    if (campaign && (more.length !== 1 || args.place !== "cloud" || !["searchAd", "socialAd"].includes(subjectType(args.body) ?? "") || !isWebsite(other.body) || subjectType(more[0]!.body) !== "sequence")) fail("invalid", "A campaign is an ad, its landing page and an email sequence, played on climbOS servers.");
    if (args.place === "mac") await mayPlayOnMac(ctx, token, user, team, args.source === "chat");
    if (args.source === "chat" && (args.place !== "mac" || args.signedIn)) fail("invalid", args.signedIn ? "A chat app never signs in to the website." : "A chat app plays tests only on a Mac.");
    const key = given ? text(given, "The Idempotency-Key", 200) : null;
    if (key) {
      const old = await ctx.db.query("idempotency").withIndex("by_team_key", (q) => q.eq("team", team._id).eq("key", key)).unique();
      const run = old ? await ctx.db.get(old.run) : null;
      if (run) return await summed(ctx, run);
    }
    const same = await ctx.db.query("runs").withIndex("by_uuid", (q) => q.eq("uuid", args.uuid)).unique();
    if (same) { if (same.team === team._id && !same.deletedAt) return await summed(ctx, same); fail("taken", "Use a new id."); }
    if ([args.body, ...(other ? [other.body] : []), ...more.map((m) => m.body)].some((b) => has(b, "battle"))) {
      if (other || args.panel) fail("invalid", args.panel ? "A battle’s buyers come from a group. A panel can’t play it." : "A battle is one test. It can’t be compared with another.");
      if (args.signedIn || args.source === "chat") fail("invalid", args.signedIn ? "Nobody is signed in in a battle: buyers would see whose website it is." : "A chat app can’t play a battle. Run it on climbOS servers, or on this Mac with climbOS’s own Claude.");
    }
    const competitors = other?.relation === "competitor" && more.length <= 2;
    if (args.panel) await checkPanel(ctx, args.panel, team._id, args.host, Boolean(other));
    // Three versions of one email, ad, post or banner: the same kind on every side, so a newsletter is never set against a cold email.
    const kind = subjectType(args.body) ?? "";
    const threeVersions = other?.relation === "versions" && more.length === 1 && THREE_VERSIONS.includes(kind) && [other.body, more[0]!.body].every((b) => subjectType(b) === kind);
    if (more.length && !competitors && !threeVersions && !campaign) fail("invalid", "Compare with up to three competitors.");
    // Two versions too: when any side is one of those kinds, every side is the same kind.
    const kinds = other?.relation === "versions" ? [args.body, other.body, ...more.map((m) => m.body)].map((b) => subjectType(b) ?? "") : [];
    if (kinds.some((k) => ONE_KIND.includes(k)) && kinds.some((k) => k !== kinds[0])) fail("invalid", "Each version must be the same kind of test.");
    // Fix and test again changes an email's words, never what it is: a .eml file beside pasted text would be two different emails.
    if (kinds.length && EMAILS.includes(kind)) {
      const formats = await Promise.all([args.body, other!.body, ...more.map((m) => m.body)].map((b) => emailFormat(ctx, team._id, b)));
      if (formats.some((f) => f !== formats[0])) fail("invalid", "Each version must be the same type of file.");
    }
    const extra = [...(other ? [other.uuid] : []), ...more.map((m) => m.uuid)];
    if (new Set([args.uuid, ...extra]).size !== extra.length + 1) fail("taken", "Use a new id.");
    for (const u of extra) if (await ctx.db.query("runs").withIndex("by_uuid", (q) => q.eq("uuid", u)).unique()) fail("taken", "Use a new id.");
    // Programs never act in someone's account. Only the person who signed in can send visitors there.
    if (args.signedIn && (other || program || !user || (args.place === "cloud" && !(await signIns.has(ctx, team._id, user._id, args.host))))) fail("invalid", "Sign in to the website first.");
    const first: New = { ...args, chat: args.source === "chat" ? (args.chat ?? "Chat app") : undefined, folder: folder ? (await folderOf(ctx, team._id, folder))._id : undefined };
    const needs = needsOf([args.body, ...(other ? [other.body] : []), ...more.map((m) => m.body)]);
    if (args.place === "cloud") await canBePlayed(ctx, needs);
    // Versions are compared with each other, and a campaign is read as one. An ad that sends its people on is still an ad.
    const again = other && other.relation !== "adToPage" ? undefined : await startedFrom(ctx, team._id, from, args.body, args.audience?.set);
    const run = await startRuns(ctx, team, user?._id, other
      ? [{ ...first, again, pair: args.uuid, side: 0, relation: other.relation }, { ...first, uuid: other.uuid, body: other.body, host: other.host, limit: other.limit ?? args.limit, pair: args.uuid, side: 1, relation: other.relation },
        ...more.map((m, n) => ({ ...first, uuid: m.uuid, body: m.body, host: m.host, limit: m.limit ?? args.limit, pair: args.uuid, side: n + 2, relation: other.relation }))] : [{ ...first, again }]);
    if (key) await ctx.db.insert("idempotency", { team: team._id, key, run: run._id, at: Date.now() });
    return await summed(ctx, run);
  },
});

/** The longest a start holds its place, so one that crashed doesn't keep it. */
const MOST_HOLD = 5 * MINUTE;
/** Where a start's lock and the page it paid for are kept. The team comes from the caller, so no team reaches another's. */
const startKey = (what: "starting" | "page", team: Id<"teams">, once: string) => `${what}:${team}:${once.slice(0, 64)}`;
/**
 * Asked before a start pays for something of its own, such as a search ad's results page: refuses what `create` would refuse the team
 * for, so nobody pays for a test that can't start. `once` stands for this very start: a second one while it holds its place is refused, so a
 * double click or a program that tries again doesn't pay twice. `page` is one an earlier try of this start paid for, to use again.
 * `go` is false when the key's test exists already; `create` then answers with it.
 */
export const ready = internalMutation({
  args: {
    token: v.string(), team: teamArg, host: v.string(), tests: v.number(), place: v.union(v.literal("cloud"), v.literal("mac")),
    signedIn: v.optional(v.boolean()), key: v.optional(v.string()), once: v.string(),
    /** A random text of this very try, which `release` has to know. */
    mark: v.optional(v.string()),
    /** For how many seconds the place is held unless `release` comes first: up to five minutes, and two when it isn't given. */
    hold: v.optional(v.number()),
    /** What it needs a runner to play, such as "appListing". Left out by a start that needs nothing new. */
    needs: v.optional(v.array(v.string())),
  },
  returns: v.object({ go: v.boolean(), page: v.union(v.string(), v.null()) }),
  handler: async (ctx, args) => {
    const { team, user, program } = await caller(ctx, args.token, args.team, "runs:write");
    if (args.place === "mac") await mayPlayOnMac(ctx, args.token, user, team, false);
    const key = args.key ? text(args.key, "The Idempotency-Key", 200) : null;
    if (key) {
      const old = await ctx.db.query("idempotency").withIndex("by_team_key", (q) => q.eq("team", team._id).eq("key", key)).unique();
      if (old && (await ctx.db.get(old.run))) return { go: false, page: null };
    }
    if (args.signedIn && (program || !user || (args.place === "cloud" && !(await signIns.has(ctx, team._id, user._id, args.host))))) fail("invalid", "Sign in to the website first.");
    if (args.place === "cloud") await canBePlayed(ctx, args.needs ?? []);
    await hasRoom(ctx, team, user?._id, args.tests);
    const today = await ctx.db.query("limits").withIndex("by_key", (q) => q.eq("key", `runs:${team._id}`)).unique();
    if (today && today.resetsAt > Date.now() && today.count + args.tests > MOST_A_DAY) fail("slow_down", TOO_MANY_TODAY);
    const starting = startKey("starting", team._id, args.once);
    const hold = args.hold !== undefined && args.hold > 0 ? Math.min(args.hold * 1000, MOST_HOLD) : 2 * MINUTE;
    await limit(ctx, starting, 1, hold, "This test is already starting. Look for it in your tests, or try again in two minutes.");
    const place = await ctx.db.query("limits").withIndex("by_key", (q) => q.eq("key", starting)).unique();
    if (place) await ctx.db.patch(place._id, { mark: args.mark?.slice(0, 64) });
    const kept = await ctx.db.query("limits").withIndex("by_key", (q) => q.eq("key", startKey("page", team._id, args.once))).unique();
    return { go: true, page: kept && kept.resetsAt > Date.now() ? (kept.page ?? null) : null };
  },
});
/** The longest text kept: a search ad's results page, or the other posts of a job post test, which can be 25,000. */
const MOST_PAGE = 40_000;
/** Keeps the page a start has just paid for, for half an hour, so the same start tried again doesn't pay for another. */
export const keepPage = internalMutation({
  args: { token: v.string(), team: teamArg, once: v.string(), page: v.string() },
  returns: v.null(),
  handler: async (ctx, args) => {
    const { team } = await caller(ctx, args.token, args.team, "runs:write");
    if (args.page.length > MOST_PAGE) fail("invalid", "That results page is too long to keep.");
    const key = startKey("page", team._id, args.once), row = await ctx.db.query("limits").withIndex("by_key", (q) => q.eq("key", key)).unique();
    const kept = { count: 0, resetsAt: Date.now() + 30 * MINUTE, page: args.page };
    if (row) await ctx.db.patch(row._id, kept); else await ctx.db.insert("limits", { key, ...kept });
    return null;
  },
});
/** Lets a start that made no test be tried again at once. Its page stays. Only the try that took the place gives it back: one that hung past its time can't free a later one's. */
export const release = internalMutation({
  args: { token: v.string(), team: teamArg, once: v.string(), mark: v.optional(v.string()) },
  returns: v.null(),
  handler: async (ctx, args) => {
    const { team } = await caller(ctx, args.token, args.team, "runs:write");
    const row = await ctx.db.query("limits").withIndex("by_key", (q) => q.eq("key", startKey("starting", team._id, args.once))).unique();
    if (row && row.mark === args.mark?.slice(0, 64)) await ctx.db.delete(row._id);
    return null;
  },
});

/** Every test of a comparison, the team's own first: two, or up to four with more competitors. */
export const pair = internalQuery({
  args: { token: v.string(), team: teamArg, pair: v.string() },
  handler: async (ctx, args) => {
    const { team, user } = await caller(ctx, args.token, args.team, "runs:read");
    const rows = (await ctx.db.query("runs").withIndex("by_pair", (q) => q.eq("pair", args.pair)).take(4)).filter((r) => r.team === team._id && !r.deletedAt).sort((a, b) => (a.side ?? 0) - (b.side ?? 0));
    if (!rows.length) fail("not_found", "That comparison doesn’t exist.");
    return await Promise.all(rows.map(async (r) => ({ ...(await whole(ctx, r)), mine: user !== undefined && r.by === user._id, /** Its counts were kept, so an email comparison goes by opens. */ counted: r.signals !== undefined })));
  },
});

/** Puts a test in a folder, or takes it out. */
export const file = internalMutation({
  args: { token: v.string(), team: teamArg, uuid: v.string(), folder: v.union(v.string(), v.null()) },
  handler: async (ctx, args) => {
    const { run, team } = await find(ctx, args.token, args.team, args.uuid, "runs:write"), folder = args.folder ? (await folderOf(ctx, team._id, args.folder))._id : undefined;
    const both = run.pair ? await ctx.db.query("runs").withIndex("by_pair", (q) => q.eq("pair", run.pair)).take(4) : [run];
    for (const r of both) await ctx.db.patch(r._id, { folder, updatedAt: Date.now() });
  },
});

/** Gives a Mac test to the Mac app of the person who started it: a new one, or one whose Mac went to sleep. */
export const take = internalMutation({
  args: { token: v.string(), team: teamArg, uuid: v.string(), /** Which Mac asks, and what its app plays beyond what 1.7.9 did. An older app says neither. */ mac: v.optional(v.string()), plays: v.optional(v.array(v.string())) },
  handler: async (ctx, args) => {
    const { run, user, team } = await find(ctx, args.token, args.team, args.uuid, "runs:write"), now = Date.now();
    if (run.relation === "adToPage") fail("invalid", "An ad-to-page test plays on climbOS servers.");
    if (run.relation === "campaign") fail("invalid", "A campaign plays on climbOS servers.");
    if (run.place !== "mac" || !user || run.by !== user._id) fail("forbidden", "Only the person who started this test can play it on their Mac.");
    await mayPlayOnMac(ctx, args.token, user, team, run.source === "chat");
    if (!["queued", "running", "paused"].includes(run.status) || (run.lease && (run.leaseUntil ?? 0) > now)) fail("invalid", "This test isn’t waiting for a Mac.");
    const old = macTooOld(run, args.plays);
    if (old) fail("invalid", old);
    // Versions play one after another, and everybody comes for the same reason as in the first.
    const situations = run.side ? await reasons(ctx, run, { read: 0 }) : null;
    if (situations === "wait") fail("invalid", "The version before this one plays first.");
    // Its app may still refuse it, so it isn't this Mac's before the first word from there.
    await ctx.db.patch(run._id, { taking: { ...(args.mac ? { mac: args.mac.slice(0, 64) } : {}), until: run.taking?.until ?? run.leaseUntil ?? 0 } });
    return await hand(ctx, run, situations);
  },
});

/** The first word from a Mac that took a test says that it really plays there. Only now is it that Mac's, and the versions after it follow. What there is to change on the test itself. */
async function begun(ctx: MutationCtx, run: Doc<"runs">): Promise<Partial<Doc<"runs">>> {
  if (!run.taking) return {};
  const { mac } = run.taking;
  if (mac && run.pair) for (const r of await ctx.db.query("runs").withIndex("by_pair", (q) => q.eq("pair", run.pair)).take(4)) if (r._id !== run._id && r.place === "mac" && !r.mac) await ctx.db.patch(r._id, { mac });
  return { taking: undefined, updatedAt: Date.now(), ...(mac ? { mac } : {}) };
}
/** The Mac that plays a test found its website at an address of its own or of its network. */
export const near = internalMutation({
  args: { uuid: v.string(), lease: v.string() }, returns: v.null(),
  handler: async (ctx, args) => { const run = await writer(ctx, { uuid: args.uuid, by: { lease: args.lease } }); await ctx.db.patch(run._id, { ...(await begun(ctx, run)), near: true }); return null; },
});

/**
 * What the Mac app goes on with when it opens or wakes: the oldest of this person's tests that waits for a Mac. For a day after it stopped that is only the Mac that had it, and for good when no other can have what it needs (`onlyThere`).
 * One that no Mac has said is theirs, as an app from before that never does, is somebody's all the same for that day.
 * Null while this Mac plays one. `chat` is a test that waits for a chat app, which nobody can call for them, so they are only told.
 */
export const forMac = internalQuery({
  args: { token: v.string(), team: teamArg, mac: v.string(), plays: v.optional(v.array(v.string())) },
  returns: v.object({ next: v.union(v.object({ uuid: v.string(), what: v.string() }), v.null()), chat: v.union(v.object({ uuid: v.string(), what: v.string(), app: v.string() }), v.null()) }),
  handler: async (ctx, args) => {
    const none = { next: null, chat: null };
    if (args.token.startsWith("cos_") || !args.team) return none;
    const found = await person(ctx, args.token), team = await ctx.db.get(args.team), m = await membership(ctx, found.user._id, args.team), now = Date.now();
    if (found.session.client !== "mac" || !team || team.deletedAt || !(await macAppIn(ctx, found.user, team, m))) return none;
    const going = await some(budget(), ctx.db.query("runs").withIndex("by_team_status", (q) => q.eq("team", team._id).eq("place", "mac").eq("status", "running")), 100);
    if (going.some((r) => r.mac === args.mac && r.lease && (r.leaseUntil ?? 0) > now)) return none;
    const called = async (r: Doc<"runs">) => r.name ?? (await testCalled(ctx, r, "your"));
    const next = (await waitingOnMac(ctx, found.user._id, team._id, false)).find((r) => { if (macTooOld(r, args.plays)) return false; return (r.mac ?? r.taking?.mac) === args.mac || (!onlyThere(r) && lastPlayed(r) < now - DAY); });
    const chat = (await waitingOnMac(ctx, found.user._id, team._id, true))[0];
    return { next: next ? { uuid: next.uuid, what: await called(next) } : null, chat: chat ? { uuid: chat.uuid, what: await called(chat), app: chat.chat ?? "Chat app" } : null };
  },
});

/** Pause, resume, finish now or stop. A runner picks it up at its next check; without one it takes effect here. */
export const control = internalMutation({
  args: { token: v.string(), team: teamArg, uuid: v.string(), command, limit: v.optional(v.number()) },
  handler: async (ctx, args) => {
    const { run, team, program, user } = await find(ctx, args.token, args.team, args.uuid, "runs:write");
    // Letting a test spend more than its limit is for the team's owner and admins, also through an app a person connected.
    if (args.limit !== undefined && args.limit > run.limit) {
      if (!program) await member(ctx, args.token, team._id, "admin");
      else if (user) { const m = await membership(ctx, user._id, team._id); if (!m || !atLeast(m.role, "admin")) fail("forbidden", "Only the team’s owner or an admin can let a test spend more."); }
    }
    const change: Partial<Doc<"runs">> = { updatedAt: Date.now() };
    if (args.limit !== undefined) change.limit = Math.min(500 * DOLLAR, Math.max(run.charged, Math.round(args.limit)));
    const live = run.lease && (run.leaseUntil ?? 0) > Date.now();
    const over = ["finished", "failed", "interrupted"].includes(run.status);
    if (over) {
      // Finishing a stopped test writes its report from the visitors who got through.
      if (args.command !== "finish" || run.status !== "interrupted" || run.done === 0) return await summed(ctx, run);
      Object.assign(change, { status: "queued", command: "finish", pause: undefined, attempts: 0, filesUntil: undefined });
    } else if (live) change.command = args.command;
    else if (args.command === "pause") Object.assign(change, { status: "paused", pause: "owner" });
    else if (args.command === "cancel") Object.assign(change, { status: run.done ? "interrupted" : "failed", pause: undefined, ...(await untilGone(ctx, run)) });
    else Object.assign(change, { status: "queued", pause: undefined, command: args.command === "finish" ? "finish" : undefined });
    await ctx.db.patch(run._id, change);
    if (change.status === "queued" && run.place === "cloud") await wakeFor(ctx, [run.subject]);
    if (!over && args.command === "cancel") { await freeMonth(ctx, run); if (change.status) await tellPerson(ctx, { ...run, ...change }); }
    return await summed(ctx, (await ctx.db.get(run._id))!);
  },
});

/** A test this caller may delete, or its files. Deleting someone else's is for the owner and admins, also through an app a person connected. A team's own key acts for the team. */
async function deletable(ctx: MutationCtx, args: { token: string; team: Id<"teams"> | null; uuid: string }, what: string) {
  const { run, team, user } = await find(ctx, args.token, args.team, args.uuid, "runs:write");
  if (user && run.by !== user._id) {
    const m = await membership(ctx, user._id, team._id);
    if (!m || !atLeast(m.role, "admin")) fail("forbidden", `Only the owner or an admin can delete ${what}.`);
  }
  return run;
}
/** Deletes at once what was sent for a test, which would go 30 days after its end. The report stays. */
export const deleteFiles = internalMutation({
  args: { token: v.string(), team: teamArg, uuid: v.string() }, returns: v.null(),
  handler: async (ctx, args) => {
    const run = await deletable(ctx, args, "the files of someone else’s test");
    if (!isRead(run.subject)) fail("invalid", "This test keeps no files of that kind.");
    if (!["finished", "failed", "interrupted"].includes(run.status)) fail("invalid", "This test is still going. Stop it first, or wait until it is done.");
    await eraseFiles(ctx, run);
    return null;
  },
});
export const remove = internalMutation({
  args: { token: v.string(), team: teamArg, uuid: v.string() },
  handler: async (ctx, args) => {
    const run = await deletable(ctx, args, "someone else’s test");
    const now = Date.now();
    await ctx.db.patch(run._id, { deletedAt: now, updatedAt: now, command: "cancel" });
    if (["queued", "running", "paused"].includes(run.status)) await freeMonth(ctx, run);
    await forget(ctx, run);
    await problems.leave(ctx, run);
    await forgetMemories(ctx, [run.uuid]);
    await endIfEmpty(ctx, run.study);
  },
});
/** Calls a test something. An empty name gives it back the one it had by itself. */
export const rename = internalMutation({
  args: { token: v.string(), team: teamArg, uuid: v.string(), name: v.string() },
  handler: async (ctx, args) => {
    const { run } = await find(ctx, args.token, args.team, args.uuid, "runs:write");
    await ctx.db.patch(run._id, { name: tidyName(args.name) || undefined });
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

// Writing a test's progress. Whoever holds the lease plays the test: a runner in the cloud, or the Mac app.

const progress = { uuid: v.string(), by: v.object({ lease: v.string() }) };
async function writer(ctx: MutationCtx, args: { uuid: string; by: { lease: string } }) {
  const run = await ctx.db.query("runs").withIndex("by_uuid", (q) => q.eq("uuid", args.uuid)).unique();
  if (!run || run.lease !== args.by.lease) fail("lost_lease", "Another runner has this test.");
  return run;
}

/** How far a test's time may lag behind its visits, in milliseconds. Less than the overlap the report page asks for. */
const FRESH = 1500;
export const save = internalMutation({
  args: {
    ...progress,
    body: v.optional(v.string()), status: v.optional(runStatus), stage: v.optional(v.string()), pause: v.optional(v.union(pauseReason, v.null())),
    done: v.optional(v.number()), score: v.optional(v.number()), scale: v.optional(v.number()), headline: v.optional(v.string()),
    signals: v.optional(signals), model: v.optional(v.string()),
    /** With the save that ends it: what ended it was climbOS's own fault. A runner from before 2026-12-30 only says so in words. */ ours: v.optional(v.boolean()),
    /** With the save that ends it: the pictures its report shows, which stay when its files go. */
    shown: v.optional(v.array(v.string())),
    /** For a panel: what each person who finished remembers, with the finished report. */
    memories: v.optional(v.array(memory)),
    visits: v.array(v.object({ visit: v.string(), body: v.string() })),
  },
  handler: async (ctx, args) => {
    const run = await writer(ctx, args);
    const now = Date.now();
    if (tooBig(args.body ?? "") || args.visits.some((x) => tooBig(x.body) || !/^V\d\d$/.test(x.visit))) fail("invalid", "That test can’t be read.");
    for (const x of args.visits) {
      const old = await ctx.db.query("visits").withIndex("by_run", (q) => q.eq("run", run._id).eq("visit", x.visit)).unique();
      if (old) await ctx.db.patch(old._id, { body: x.body, updatedAt: now });
      else await ctx.db.insert("visits", { run: run._id, visit: x.visit, body: x.body, updatedAt: now });
    }
    const change: Partial<Doc<"runs">> = { ...(await begun(ctx, run)), updatedAt: now };
    // Ended by something of climbOS's own, without a report: the team gets its credit back, and the test says so. A person's Stop never gives anything back.
    const broke = args.status !== undefined && ["failed", "interrupted"].includes(args.status) && run.place === "cloud" && run.command !== "cancel" && !run.deletedAt && (args.ours === true || climbosFault(args.headline));
    const money = broke ? ((await giveBack(ctx, run, { read: 0 })) ? ` ${BACK}` : run.charged ? "" : " It cost nothing.") : "";
    if (args.body !== undefined) { await keepBody(ctx, run._id, money ? sayMore(args.body, money) : args.body); change.body = undefined; }
    if (run.command === "finish" && !run.pause && args.body?.includes('"ending":true')) change.command = undefined; // the next runner reads it there
    if (args.stage !== undefined) change.stage = args.stage.slice(0, 200);
    if (args.pause !== undefined) change.pause = args.pause ?? undefined;
    if (args.done !== undefined) change.done = args.done;
    if (args.score !== undefined) { change.score = args.score; change.scale = args.scale; }
    if (args.headline !== undefined) change.headline = cut(args.headline, 300 - money.length) + money;
    if (args.status === "finished") Object.assign(change, await listedNow(ctx, run, args.body), run.status === "finished" && run.finishedAt ? {} : { finishedAt: now });
    // Counts that can't be right are left out. They never cost a finished test its report.
    if (args.signals !== undefined && soundSignals(args.signals)) change.signals = args.signals;
    if (args.model !== undefined) change.model = args.model.slice(0, 80);
    if (args.status !== undefined) change.status = args.status;
    const over = args.status && ["finished", "failed", "interrupted"].includes(args.status);
    if (over) Object.assign(change, { lease: undefined, leaseUntil: undefined, command: undefined, pause: undefined, stage: undefined, hearing: undefined, ...(await untilGone(ctx, run, now)) });
    if (over && isRead(run.subject) && args.shown) change.shown = args.shown.slice(0, 200).map((n) => n.slice(0, 200));
    // Every visitor saves every step, and every request to Claude counts on this same row. When only visits changed, its time may lag a moment:
    // whoever follows the test asks for a few seconds more than that anyway.
    if (Object.keys(change).length > 1 || now - run.updatedAt >= FRESH) await ctx.db.patch(run._id, change);
    if (args.status === "failed" && run.status !== "failed" && !run.deletedAt) await brokeAgain(ctx, { ...run, ...change });
    // A team's places are for both lines, and the runner may be asleep while a website waits for the one that is free now. For an action, `tick` looks every minute.
    if (over && isRead(run.subject)) await wakeFor(ctx, (await some(budget(2_000_000), ctx.db.query("runs").withIndex("by_team_status", (q) => q.eq("team", run.team).eq("place", "cloud").eq("status", "queued")), MOST_WAITING)).map((r) => r.subject).filter((s) => !isRead(s)));
    if (over && args.memories) await keepMemories(ctx, run, args.memories);
    if (run.asked && !run.deletedAt) {
      const now = { ...run, ...change };
      if (args.body?.includes('"audit":')) await checked(ctx, now, args.body);
      // Nobody is there to raise a limit: the report is written from the visitors who are done.
      if (args.pause === "limit" && run.pause !== "limit") await ctx.db.patch(run._id, { command: "finish" });
      if (over && args.status !== run.status) await askOver(ctx, now);
    }
    if (args.status && args.status !== run.status && !run.deletedAt && !run.asked) {
      const event = args.status === "finished" ? "run.finished" : args.status === "paused" ? "run.paused" : args.status === "failed" || args.status === "interrupted" ? "run.failed" : null;
      if (event) await announce(ctx, run.team, event, { ...(await told(ctx, { ...run, ...change })), ...(await saidOf(ctx, run)) });
      if (event === "run.finished") await problems.note(ctx, { ...run, ...change });
      if (event && event !== "run.finished") await noteAfter(ctx, { ...run, ...change });
      if (event === "run.finished") await tellAfter(ctx, { ...run, ...change });
      if (event === "run.finished") { await gradeDropped(ctx, { ...run, ...change }); await searchesAfter(ctx, { ...run, ...change }); }
      await tellPerson(ctx, { ...run, ...change });
      if (broke) await tellBroken(ctx, { ...run, ...change }, OUR_SIDE + money);
    }
    return { updatedAt: now, deleted: Boolean(run.deletedAt) };
  },
});

/** Texts of the report in the language it was asked for in, from whoever plays the test. Kept as a translation a person asked for is, so a teammate can read it too. */
export const keepWords = internalMutation({
  args: { ...progress, key: v.string(), body: v.string() }, returns: v.null(),
  handler: async (ctx, { key, body, ...args }) => {
    const run = await writer(ctx, args);
    const [kind, language, ...more] = key.split(":");
    if (!fitsText(body) || !["language", "checks"].includes(kind!) || !languages.some((l) => l.id === language) || more.length) fail("invalid", "That text can’t be kept.");
    const old = await ctx.db.query("texts").withIndex("by_run", (q) => q.eq("run", run._id).eq("key", key)).unique();
    if (old) await ctx.db.patch(old._id, { body, at: Date.now() }); else await ctx.db.insert("texts", { run: run._id, key, body, at: Date.now() });
    return null;
  },
});
/** A stored test whose reason for ending says one thing more. */
function sayMore(body: string, more: string): string {
  try { const run = JSON.parse(body) as { failure?: string }; return run.failure ? JSON.stringify({ ...run, failure: run.failure + more }) : body; } catch { return body; }
}

export const uploadUrl = internalMutation({
  args: progress,
  handler: async (ctx, args) => { await writer(ctx, args); return await ctx.storage.generateUploadUrl(); },
});
export const addImage = internalMutation({
  args: { ...progress, name: v.string(), file: v.id("_storage") },
  handler: async (ctx, args) => {
    const run = await writer(ctx, args);
    const file = await ctx.db.system.get(args.file);
    if (!file || file.size > MOST_PICTURE || !/^([VC]\d\d-\d\d|home-(desktop|phone))\.jpg$/.test(args.name)) { if (file) await ctx.storage.delete(args.file); fail("invalid", "That picture can’t be kept."); }
    const old = await ctx.db.query("images").withIndex("by_run", (q) => q.eq("run", run._id).eq("name", args.name)).unique();
    if (old) { await ctx.storage.delete(old.file); await ctx.db.patch(old._id, { file: args.file }); }
    else await ctx.db.insert("images", { run: run._id, name: args.name, file: args.file });
  },
});

// Runners

/**
 * What one claim has read, in bytes. Convex stops a function that reads 16 MiB, and a claim that is stopped gives no runner any test.
 * A test left out for now stays in line and comes up again once there is room. So everything a claim reads shares one budget, and each part ends once the claim has read this much in all. The last row of a part goes
 * over by 0.7 MB at most. The rest, up to about 14 MB, is for the test that is handed out: its own visits and those of the side before it are never cut.
 */
type Spent = { read: number };
const READ = { running: 2_000_000, paused: 3_000_000, line: 8_000_000, earlier: 12_000_000 };
/** The most waiting tests one claim looks at. */
const MOST_LOOK = 500;
const count = (spent: Spent, ...docs: (Parameters<typeof getDocumentSize>[0] | null)[]) => { for (const d of docs) if (d) spent.read += getDocumentSize(d); };
const hidden = (what: string, after: number, spent: Spent) => console.warn(`A claim left out ${what} after ${after}: it had read ${(spent.read / 1e6).toFixed(1)} MB.`);
/** The same for the line, which every claim reads again: said once an hour for as long as it stays blocked. */
async function hiddenInLine(ctx: MutationCtx, what: string, after: number, spent: Spent) {
  const key = `said:${what}`, now = Date.now(), row = await ctx.db.query("limits").withIndex("by_key", (q) => q.eq("key", key)).first();
  if (row && row.resetsAt > now) return;
  hidden(what, after, spent);
  if (row) await ctx.db.patch(row._id, { resetsAt: now + 60 * MINUTE }); else await ctx.db.insert("limits", { key, count: 1, resetsAt: now + 60 * MINUTE });
}
/** Rows read one by one until the claim has read `most` bytes in all, or has seen `rows` of them. Says so when that leaves some out. */
async function* within(query: AsyncIterable<Doc<"runs">>, spent: Spent, most: number, say: (after: number) => unknown, rows = Infinity) {
  let n = 0;
  for await (const run of query) {
    const full = n >= rows || spent.read > most;
    count(spent, run);
    if (full) { await say(n); return; }
    n++;
    yield run;
  }
}

/** The side before a later step: its report and visits, which say who went on. */
type Side = { body: string; visits: string[] };
/** `ad` is for the landing page of an ad-to-page test: the ad side. `before` is the same for a campaign: the ad for its page, the page for its emails. Never both. */
async function hand(ctx: MutationCtx, run: Doc<"runs">, situations: Record<string, string> | null = null, { ad = null, before = null }: { ad?: Side | null; before?: Side | null } = {}, spent: Spent = { read: 0 }) {
  const lease = randomToken(16), now = Date.now();
  await ctx.db.patch(run._id, { status: "running", lease, leaseUntil: now + LEASE, attempts: run.attempts + 1, /* A Mac may still refuse it: `begun` says when it plays. */ ...(run.place === "mac" ? {} : { updatedAt: now }) });
  // The test itself comes first. The report to compare it with gets what is left.
  const test = await whole(ctx, run);
  count(spent, { body: test.body }, ...test.visits);
  // What a person signed in to on their Mac stays there, so a Mac test gets nothing from here.
  return { lease, ...test, command: run.command ?? null, previous: await previousReport(ctx, run, spent), signIn: run.place === "cloud" ? await signIns.open(ctx, run) : null, /** What lets climbOS in at the team's own website. A Mac asks for it with its lease (`passes.leased`), since what this returns goes by way of the app's window. */ pass: run.place === "cloud" ? await passOf(ctx, run) : null, situations, ad, before, leanings: await leaningsOf(ctx, run.team) };
}

/** Lost tests first, then the line, read one by one so a claim stops at the first test it can hand out. */
async function* inLine(ctx: MutationCtx, lost: Doc<"runs">[], spent: Spent) {
  for (const [n, run] of lost.entries()) { if (spent.read > READ.line) { await hiddenInLine(ctx, "lost tests", n, spent); return; } yield run; }
  yield* within(ctx.db.query("runs").withIndex("by_status", (q) => q.eq("place", "cloud").eq("status", "queued")), spent, READ.line, (n) => hiddenInLine(ctx, "waiting tests", n, spent), MOST_LOOK);
}

/** Said when a test was started and then no runner that can play it was left. */
const KEPT_BREAKING = "This test stopped: the server playing it broke off several times. Try again, or contact climbOS support.";
const NO_LONGER = "climbOS servers can’t play this type of test any more, so it ended before it was done.", BACK = "The credits it had used are back.";
/**
 * Gives a team back what a test has cost its credit and it hasn't had back yet. The calls stay on the books. A test that ends like this a second time, such
 * as a stopped one whose report was asked for, gets back what it cost since. False when there is nothing to give, as with the team's own key.
 */
async function giveBack(ctx: MutationCtx, run: Doc<"runs">, spent: Spent): Promise<boolean> {
  const ref = `unplayed:${run.uuid}`, note = `A test of ${await calledIn(ctx, run.team, run.host)} that couldn’t be played`;
  const wrote = await writtenFor(ctx, run, spent), written = wrote !== null && (await post(ctx, { team: run.team, ref: `unwritten:${wrote.ref}`, kind: "refund", amount: wrote.charge, note }));
  if (!run.charged) return written;
  let paid = 0, had = 0;
  for await (const u of ctx.db.query("usage").withIndex("by_run", (q) => q.eq("run", run._id))) { count(spent, u); paid += u.charge; }
  // ";" comes right after ":", so these are the test's own refunds: the first, and any later ones, named by what had been paid by then.
  for await (const e of ctx.db.query("ledger").withIndex("by_ref", (q) => q.gte("ref", ref).lt("ref", `${ref};`))) { count(spent, e); had += e.amount; }
  return (paid > had && (await post(ctx, { team: run.team, ref: had ? `${ref}:${paid}` : ref, kind: "refund", amount: paid - had, note }))) || written;
}
/** The kinds of test whose start has something written on the team's credit: a results page, the other job posts, or the other apps or videos. */
const WRITTEN = ["searchAd", "jobPost", "appListing", "youtube"];
/** How long before its test such a call can have been paid. A start holds its place no longer than this. */
const WROTE = 5 * MINUTE;
/**
 * The writing call paid for when this test started. The call doesn't say which start it was for, so it counts only when there is no doubt: the only
 * one this person paid for just before, with no other start of theirs around it that could have used it. Tests started together share it, so it
 * comes back with the last of them that ends unplayed, and not at all when one was played.
 */
async function writtenFor(ctx: MutationCtx, run: Doc<"runs">, spent: Spent): Promise<Doc<"usage"> | null> {
  if (!WRITTEN.includes(run.subject ?? "") || run.schedule || run.place !== "cloud") return null;
  const at = run._creationTime, calls: Doc<"usage">[] = [];
  let seen = 0;
  for await (const u of ctx.db.query("usage").withIndex("by_team_run", (q) => q.eq("team", run.team).eq("run", undefined).gte("at", at - WROTE).lte("at", at))) {
    count(spent, u);
    if (++seen > 200) return null;
    if (u.kind === "results" && u.by === run.by) calls.push(u);
  }
  const [call] = calls;
  if (!call || calls.length > 1 || !call.charge) return null;
  const together = (r: Doc<"runs">) => (run.pair !== undefined && r.pair === run.pair) || (run.study !== undefined && r.study === run.study);
  const near = async (deleted: boolean) => {
    // A deleted one can't be found by its date, so the newest hundred are looked through.
    const rows = deleted ? ctx.db.query("runs").withIndex("by_team_date", (q) => q.eq("team", run.team).gt("deletedAt", at - WROTE)) : ctx.db.query("runs").withIndex("by_team_date", (q) => q.eq("team", run.team).eq("deletedAt", undefined).gte("date", at - 2 * WROTE).lte("date", at + 2 * WROTE));
    let n = 0;
    for await (const r of rows) {
      count(spent, r);
      if (++n > 100 || spent.read > READ.earlier) return false;
      if (r._id === run._id || r.by !== run.by || !WRITTEN.includes(r.subject ?? "") || Math.abs(r._creationTime - at) > WROTE) continue;
      if (!together(r) || r.status !== "failed" || r.done) return false;
    }
    return true;
  };
  return (await near(false)) && (await near(true)) ? call : null;
}
const DAY_IN_LINE = "No climbOS server that keeps to other websites’ rules was free for a day, so this test ";
/** What a runner that doesn't say what it can play can play: every kind from before runners said so. */
const FIRST_KINDS = ["website", "page", "newsletter", "coldEmail", "searchAd"];
/**
 * Hands the oldest waiting test to a runner, or one whose runner went silent. `kinds` is what this runner can play: the types of test,
 * "website" for one without a type, and "panel" for tests played by a panel. A campaign's page needs a runner that also plays "sequence": an older one
 * doesn't know who sent its visitors. A competitor watch's test, or any other polite one, needs one that says "polite": an older one would visit without asking robots.txt.
 * It waits a day for that, then ends. So does any test that needs something no runner has said it plays for a day, such as after going back to an older runner. A translated page needs one that says "translated", and a battle one that says "battle": an older one would test either as any other page. Any other test stays in line for a runner that can.
 */
export const claim = internalMutation({
  args: { kinds: v.optional(v.array(v.string())) },
  handler: async (ctx, args) => { await hear(ctx, args.kinds ?? []); return await nextIn(ctx, new Set(args.kinds ?? FIRST_KINDS), null); },
});
/** The same for an action here, which plays what is met part by part and nothing else. Null while `most` of them are being played: counted by their leases, so one that died is off the count within a minute. */
export const claimHere = internalMutation({
  args: { most: v.number() },
  handler: async (ctx, { most }) => await nextIn(ctx, new Set([...READS, "panel"]), most),
});
/** The next test of a line: the actions' own when `here` says how many of those may play at once, else the runner's. Neither touches a test of the other. */
async function nextIn(ctx: MutationCtx, kinds: Set<string>, here: number | null) {
  const mine = (run: Doc<"runs">) => isRead(run.subject) === (here !== null), plays = (run: Doc<"runs">) => kinds.has(run.subject ?? "website") && (!run.panel || kinds.has("panel")) && (run.relation !== "campaign" || !run.side || kinds.has("sequence")) && (!(byWatch(run) || run.polite) || kinds.has("polite")) && (!run.translated || kinds.has("translated")) && (!run.battle || kinds.has("battle")) && (!run.siteAs || kinds.has(run.siteAs)) && (!run.copy || kinds.has("copy"));
  const now = Date.now(), spent: Spent = { read: 0 }, MOST = 200;
  const all = async (status: "running" | "paused") => {
    const rows: Doc<"runs">[] = [];
    for await (const run of within(ctx.db.query("runs").withIndex("by_status", (q) => q.eq("place", "cloud").eq("status", status)), spent, READ[status], (n) => hiddenInLine(ctx, `${status} tests`, n, spent), MOST)) rows.push(run);
    return rows;
  };
  const busy = await all("running"), allBusy = busy.length < MOST && spent.read <= READ.running, paused = await all("paused");
  if (here !== null && [...busy, ...paused].filter((r) => mine(r) && r.lease && (r.leaseUntil ?? 0) >= now).length >= here) return null;
  const lost = [...busy, ...paused].filter((r) => mine(r) && r.lease && (r.leaseUntil ?? 0) < now);
  // Sides known to be unfinished, so the step after one of them waits without another read. A side is in line before the step after it.
  const step = (run: Doc<"runs">, back = 0) => `${run.pair}/${(run.side ?? 0) - back}`;
  const open = new Set([...busy, ...paused].filter((r) => r.pair && !r.deletedAt).map((r) => step(r)));
  /** Whether no runner has said within a day that it plays what a test needs. */
  let said: Record<string, number> | null = null, low: boolean | undefined;
  const unheard = async (run: Doc<"runs">) => { const needs = neededBy(run); if (!needs.length) return false; said ??= lastSaid((await runnersRow(ctx))?.page); return needs.some((k) => (said![k] ?? 0) < now - DAY); };
  // The step after a side that ends here ends in the same claim.
  const end = async (run: Doc<"runs">, why: string) => { await endPage(ctx, run, why, spent); open.delete(step(run)); };
  // When `busy` may have left some out, a team below its limit there is asked about once by itself.
  const full = new Map<Id<"teams">, boolean>();
  const atLimit = async (team: Id<"teams">) => {
    if (busy.filter((b) => b.team === team).length >= AT_ONCE) return true;
    if (allBusy) return false;
    if (!full.has(team)) {
      const own = await ctx.db.query("runs").withIndex("by_team_status", (q) => q.eq("team", team).eq("place", "cloud").eq("status", "running")).take(AT_ONCE);
      count(spent, ...own);
      full.set(team, own.length >= AT_ONCE);
    }
    return full.get(team)!;
  };
  for await (const run of inLine(ctx, lost, spent)) {
    if (!mine(run)) continue;
    if (run.deletedAt) { await ctx.db.patch(run._id, { status: "failed", lease: undefined }); continue; }
    if (run.status === "paused") { await ctx.db.patch(run._id, { lease: undefined, leaseUntil: undefined }); continue; } // waits for its owner, not for a runner
    if (run.attempts >= 4) {
      await letDown(ctx, run, KEPT_BREAKING, spent);
      open.delete(step(run));
      continue;
    }
    if (run.status === "queued" && run.pair) open.add(step(run));
    // The last part of Claude's budget is for tests that have begun. One that hasn't stays in line, unless the team's own key pays.
    if (run.status === "queued" && !run.attempts && (low ??= await runningLow(ctx))) { const team = await ctx.db.get(run.team); if (team && (await payer(ctx, team, run.by)) !== "key") continue; }
    if (!plays(run)) {
      // A lost one waits in line again, so it doesn't hold one of its team's places until a runner that can play it comes.
      if (run.status === "running") {
        await ctx.db.patch(run._id, { status: "queued", lease: undefined, leaseUntil: undefined, updatedAt: now });
        busy.splice(busy.indexOf(run), 1);
      } else if (run.updatedAt < now - DAY && (byWatch(run) || (await unheard(run)))) {
        const back = await giveBack(ctx, run, spent), free = !run.charged && !run.done;
        await end(run, byWatch(run) ? DAY_IN_LINE + (free ? "didn’t start. It cost nothing." : back ? `stopped. ${BACK}` : "stopped.") : NO_LONGER + (back ? ` ${BACK}` : free ? " It cost nothing." : ""));
        if (!byWatch(run)) await tellBroken(ctx, (await ctx.db.get(run._id))!, NO_LONGER + (back ? ` ${BACK}` : free ? " It cost nothing." : ""));
        await noteAfter(ctx, run);
      }
      continue;
    }
    // A landing page waits for its ad side, and a campaign's emails for its page. Each ends with the side before even while its team is at its limit.
    if (waits(run) && run.pair && open.has(step(run, 1))) continue;
    const first = await stageBefore(ctx, run, (row) => count(spent, row));
    if (first?.says === "wait") continue;
    if (first?.says === "end") { const { deleted, unfinished } = endingsOf(run); await end(run, run.done ? deleted : /* A page nobody reached didn’t fail. */ run.side === 2 && first.before?.headline === NOBODY ? NOBODY_CAME : unfinished); continue; }
    if (run.status === "queued" && (await atLimit(run.team))) continue;
    if (first?.says === "play") {
      // A lost page asks again, so its next runner gets the same people.
      const body = await bodyOf(ctx, first.before), { side, went } = run.side === 2
        ? await whoWentOn(ctx, first.before, body).then((x) => ({ side: x.page, went: x.went }))
        : await whoClicked(ctx, first.before, body).then((x) => ({ side: x.ad, went: x.clicked }));
      for (const body of [side.body, ...side.visits]) count(spent, { body });
      if (!went) { await end(run, endingsOf(run).nobody); continue; }
      const people = { visitors: went, second: undefined };
      await ctx.db.patch(run._id, people);
      return await hand(ctx, { ...run, ...people }, null, run.relation === "campaign" ? { before: side } : { ad: side }, spent);
    }
    const situations = (run.side ?? 0) >= 1 ? await reasons(ctx, run, spent) : null;
    if (situations === "wait") continue;
    return await hand(ctx, run, situations, {}, spent);
  }
  return null;
}

/** Ends a test that climbOS's own server let down, and says `why`. Nobody else is to blame, so the team gets back what it cost. */
async function letDown(ctx: MutationCtx, run: Doc<"runs">, why: string, spent: Spent) {
  const back = await giveBack(ctx, run, spent), money = back ? ` ${BACK}` : run.charged || run.done || waits(run) ? "" : " It cost nothing.";
  const said = (waits(run) ? endingsOf(run).lost : why) + money + (!waits(run) && run.done ? " You can still finish the report from the visitors who got through." : "");
  await endPage(ctx, run, said, spent);
  const ended = (await ctx.db.get(run._id))!;
  await tellBroken(ctx, ended, said);
  if (waits(run)) return;
  if (ended.asked) await askOver(ctx, ended);
  else await announce(ctx, run.team, "run.failed", { ...(await told(ctx, ended)), ...(await saidOf(ctx, run)) });
  await noteAfter(ctx, ended);
}

/**
 * Ends a watch's test that waited too long, or a landing page or a campaign's emails that nobody will play, or play on, and says why. No webhook is told: the side before has said what happened. Its person gets the email about the whole test (ready.ts).
 * One that had begun counts as stopped. What a lost runner had set aside comes back when its call settles or its hold runs out, never sooner: the call may still be answered.
 */
async function endPage(ctx: MutationCtx, run: Doc<"runs">, why: string, spent: Spent) {
  const status = run.done ? ("interrupted" as const) : ("failed" as const);
  const body = await changeBody(ctx, run, (old) => JSON.stringify({ ...(JSON.parse(old) as object), status, failure: why }));
  count(spent, { body }, { body });
  await ctx.db.patch(run._id, {
    status, body: undefined, headline: why,
    lease: undefined, leaseUntil: undefined, command: undefined, pause: undefined, stage: undefined, updatedAt: Date.now(), ...(await untilGone(ctx, run)),
  });
  spent.read += await tellPerson(ctx, { ...run, status, pause: undefined, stage: undefined });
}

/**
 * Takes a competitor watch's tests that nobody has begun out of line: those one watch started, or a person's in a team. They held and cost nothing.
 * One that was begun goes on to its end within its limit, also when it waits for its next runner.
 */
export async function cancelWaiting(ctx: MutationCtx, team: Id<"teams">, whose: { watch: Id<"schedules"> } | { by: Id<"users"> }, why: string) {
  const found: Doc<"runs">[] = [];
  let looked = 0;
  for await (const r of ctx.db.query("runs").withIndex("by_team_status", (q) => q.eq("team", team).eq("place", "cloud").eq("status", "queued"))) {
    if (byWatch(r) && !r.deletedAt && !r.attempts && !r.done && ("watch" in whose ? r.watch === whose.watch : r.by === whose.by)) found.push(r);
    if (++looked >= 200) break;
  }
  for (const r of found) await endPage(ctx, r, `${why} before this test started, so it was cancelled. It cost nothing.`, { read: 0 });
  for (const r of found) await freeMonth(ctx, r);
}
/**
 * After someone cancels a watch's own test, that month has had none. Nothing starts by itself, or each cancelled test would bring the next one:
 * `lastAt` 0 lets the month's test start when someone turns the watch on again, and `looked` ends the turn, whose second look may still be to come.
 */
async function freeMonth(ctx: MutationCtx, run: Doc<"runs">) {
  const s = run.watch && run.schedule === run.watch ? await ctx.db.get(run.watch) : null;
  if (s?.watch && s.lastAt && run.date >= s.lastAt) await ctx.db.patch(s._id, { lastAt: 0, watch: { ...s.watch, looked: Date.now() } });
}
export const TURNED_OFF = "The watch was turned off";

/** The last finished report of the same kind on the same website, to compare with. */
async function previousReport(ctx: MutationCtx | QueryCtx, run: Doc<"runs">, spent: Spent) {
  if (alone(run)) return null; // before a hundred reports are read for nothing
  const match = await earlier(ctx, run, spent);
  if (!match) return null;
  const kept = await bodyOf(ctx, match);
  if (!run.retest) return { uuid: match.uuid, body: kept };
  // A retest looks for one problem, so it is told about that one only.
  const body = JSON.parse(kept) as { id: string; analysis?: { findings: { id: string; problem?: string }[] } };
  if (body.analysis) body.analysis.findings = body.analysis.findings.filter((f) => (f.problem ?? `${body.id}/${f.id}`) === run.retest);
  return { uuid: match.uuid, body: JSON.stringify(body) };
}

/** Follows `earlierOf` one report at a time, newest first, over the website's newest 100. */
async function earlier(ctx: MutationCtx | QueryCtx, run: Doc<"runs">, spent: Spent) {
  if (run.retestOf) {
    const old = await ctx.db.query("runs").withIndex("by_uuid", (q) => q.eq("uuid", run.retestOf!)).unique();
    count(spent, old);
    return old && old.team === run.team && !old.deletedAt ? earlierOf(run, [old]) : undefined;
  }
  if (run.subject) {
    const old = run.again ? await ctx.db.query("runs").withIndex("by_uuid", (q) => q.eq("uuid", run.again!)).unique() : null;
    count(spent, old);
    return old && old.team === run.team && !old.deletedAt ? earlierOf(run, [old]) : undefined;
  }
  let match: Doc<"runs"> | undefined, seen = 0;
  const list = byWatch(run) ? ctx.db.query("runs").withIndex("by_schedule", (q) => q.eq("schedule", run.schedule).lt("date", run.date)).order("desc") : ctx.db.query("runs").withIndex("by_team_host", (q) => q.eq("team", run.team).eq("host", run.host).eq("deletedAt", undefined).lt("date", run.date)).order("desc");
  for await (const old of within(list, spent, READ.earlier, (n) => hidden("earlier reports", n, spent))) {
    if (!old.deletedAt && earlierOf(run, [old])) {
      match ??= old;
      // An older report by the same audience is better than a newer one from before audiences were recorded.
      if (!run.audience || old.audience) return old;
    }
    if (++seen >= 100) break;
  }
  return match;
}

/** In a comparison, visitors need the same reason to visit on every side. The other sides take the first's, and wait until they are written. */
async function reasons(ctx: MutationCtx, run: Doc<"runs">, spent: Spent): Promise<Record<string, string> | "wait" | null> {
  const body = await bodyOf(ctx, run);
  if (run.body === undefined) count(spent, { body }); // else it came with its row
  if ((JSON.parse(body) as { setup?: { mode?: string } }).setup?.mode !== "motivation") return null;
  let first: Doc<"runs"> | undefined;
  for await (const r of ctx.db.query("runs").withIndex("by_pair", (q) => q.eq("pair", run.pair))) { count(spent, r); if (!r.side) { first = r; break; } }
  if (!first || first.deletedAt) return null;
  const found: Record<string, string> = {};
  for (const x of await ctx.db.query("visits").withIndex("by_run", (q) => q.eq("run", first._id)).take(60)) { count(spent, x); const s = (JSON.parse(x.body) as { situation?: string }).situation; if (s) found[x.visit] = s; }
  if (Object.keys(found).length >= run.visitors) return found;
  return ["queued", "running", "paused"].includes(first.status) ? "wait" : null;
}

/** Says the runner is alive and collects what the person asked for. */
export const beat = internalMutation({
  args: { uuid: v.string(), lease: v.string() },
  handler: async (ctx, args) => {
    const run = await writer(ctx, { uuid: args.uuid, by: { lease: args.lease } });
    // "finish" stays until the test's own body says that it is ending (see save), so it isn't lost with a runner that goes away. A runner from before that never says so, and is told each time,
    // which changes nothing for it. A paused test is told once, because "finish" also resumes.
    const again = run.command === "finish" && !run.pause;
    await ctx.db.patch(run._id, { ...(await begun(ctx, run)), leaseUntil: Date.now() + LEASE, command: again ? "finish" : undefined });
    return { command: run.deletedAt ? ("cancel" as const) : (run.command ?? null), limit: run.limit, charged: run.charged };
  },
});

/** Gives a test back, such as when the server restarts. The next runner goes on from the visitors who finished. */
export const letGo = internalMutation({
  args: { uuid: v.string(), lease: v.string(), paused: v.boolean() },
  handler: async (ctx, args) => {
    const run = await writer(ctx, { uuid: args.uuid, by: { lease: args.lease } });
    // What its owner asked for since the last beat is for the next host: a test left paused would never hear of it.
    const paused = args.paused && (!run.command || run.command === "pause");
    await ctx.db.patch(run._id, { lease: undefined, leaseUntil: undefined, status: paused ? "paused" : "queued", ...(paused ? { command: undefined } : {}), attempts: Math.max(0, run.attempts - 1), /* A Mac that was busy gives it back without having played it. */ ...(run.taking ? {} : { updatedAt: Date.now() }) });
  },
});

const BROKE_OFF = "This test stopped: the part of climbOS’s server that played it broke off.";
/**
 * The runner says that the process which played a test died. Whatever killed it could kill the next one too, so the test ends here, as climbOS's own fault. The lease shows that nobody
 * else has it by now, and ends with this, so it is never paid back twice. One that waited for its owner goes on waiting, and one its owner stopped is ended by the next runner, as if this one had been switched off.
 */
export const broke = internalMutation({
  args: { uuid: v.string(), lease: v.string() }, returns: v.null(),
  handler: async (ctx, args) => {
    const run = await writer(ctx, { uuid: args.uuid, by: { lease: args.lease } }), paused = run.status === "paused";
    if (paused || run.deletedAt || run.command === "cancel") await ctx.db.patch(run._id, { lease: undefined, leaseUntil: undefined, status: paused ? "paused" : "queued", updatedAt: Date.now() });
    else await letDown(ctx, run, BROKE_OFF, { read: 0 });
    return null;
  },
});

/** How long a test waits for its Mac, which goes on with it by itself. */
const FOR_A_MAC = 7 * DAY, LOST_MAC = "This test waited 7 days for its Mac, so it ended.";
/** A Mac that went to sleep or broke off never said so. Its test waits for a week, then counts as stopped. */
export async function dropLostMacs(ctx: MutationCtx) {
  const before = Date.now() - FOR_A_MAC;
  for (const status of ["running", "queued"] as const) for (const run of await some(budget(4_000_000), ctx.db.query("runs").withIndex("by_status", (q) => q.eq("place", "mac").eq("status", status)), 200)) {
    // A chat app's test waits for the chat app as long as it takes. It never moves to the paid API.
    if (run.source === "chat") continue;
    if (lastPlayed(run) >= before || (run.leaseUntil ?? 0) >= Date.now()) continue;
    const status = run.done ? ("interrupted" as const) : ("failed" as const);
    await changeBody(ctx, run, (old) => JSON.stringify({ ...(JSON.parse(old) as object), status, failure: LOST_MAC }));
    await ctx.db.patch(run._id, { status, body: undefined, headline: LOST_MAC, lease: undefined, leaseUntil: undefined, updatedAt: Date.now(), ...(await untilGone(ctx, run)) });
  }
}

// Visitor sets

export const sets = internalQuery({
  args: { token: v.string(), team: teamArg },
  handler: async (ctx, args) => {
    const { team } = await caller(ctx, args.token, args.team, "runs:read");
    const rows = await ctx.db.query("visitorSets").withIndex("by_team_live", (q) => q.eq("team", team._id).eq("deletedAt", undefined)).take(300);
    return rows.map((s) => ({ id: s.setId, name: s.name, about: s.about ?? "", people: s.people, count: s.count, updatedAt: s.updatedAt, hidden: s.hidden ?? false, basedOn: s.basedOn ?? "", /** Its team's real traffic, as `fitsTraffic` checks it. */ traffic: s.traffic ?? "" }));
  },
});
/** People one group holds, as the app says and as a test takes. */
const MOST_IN_GROUP = 50;
const peopleIn = (json: string): number => { try { const list: unknown = JSON.parse(json); return Array.isArray(list) ? list.length : 0; } catch { return 0; } };
export const saveSet = internalMutation({
  args: { token: v.string(), team: v.id("teams"), id: v.string(), name: v.string(), about: v.optional(v.string()), people: v.union(v.string(), v.null()), count: v.number(), hidden: v.optional(v.boolean()), basedOn: v.optional(v.string()), traffic: v.optional(v.string()), /** Only when the team has no such group: one that is there stays as it is. */ onlyNew: v.optional(v.boolean()) },
  handler: async (ctx, args) => {
    const { team } = await member(ctx, args.token, args.team);
    if (args.basedOn !== undefined && (args.basedOn.length > 200 || /[\r\n]/.test(args.basedOn))) fail("invalid", "What a group was based on is one line of at most 200 characters.");
    // An empty one clears it: the people changed, so they no longer match.
    if (args.traffic && !fitsTraffic(args.traffic)) fail("invalid", "That traffic summary can’t be read.");
    if (!/^[\w-]{1,64}$/.test(args.id) || (args.people?.length ?? 0) > BODY) fail("invalid", "Those visitors can’t be read.");
    const old = await ctx.db.query("visitorSets").withIndex("by_team_set", (q) => q.eq("team", team._id).eq("setId", args.id)).unique();
    if (args.onlyNew && old && !old.deletedAt) return;
    const held = args.people === null ? 0 : peopleIn(args.people);
    // One from before this limit stays, and may lose people.
    if (held > MOST_IN_GROUP && held > (old ? peopleIn(old.people) : 0)) fail("invalid", `A group holds up to ${MOST_IN_GROUP} people.`);
    if (args.people !== null && (!old || old.deletedAt) && (await full(ctx.db.query("visitorSets").withIndex("by_team_live", (q) => q.eq("team", team._id).eq("deletedAt", undefined)), 100))) fail("invalid", "A team can keep 100 visitor groups. Delete one first.");
    const now = Date.now();
    if (args.about !== undefined && args.about.length > 200) fail("invalid", "Keep the description to 200 characters.");
    // Other people, countries or devices no longer match the traffic, whoever saves them and whatever an old tab still says.
    const unlike = args.traffic === "" || (args.traffic === undefined && !!old?.traffic && args.people !== null && !sameMix(old.people, args.people)), line = args.basedOn?.trim();
    // A deleted or restored group forgets its description too.
    const row = { name: text(args.name, "The name", 80), about: args.people === null ? undefined : (args.about?.trim() ?? (old?.deletedAt ? undefined : old?.about)), people: args.people ?? "[]", count: args.count, updatedAt: now, deletedAt: args.people === null ? now : undefined, hidden: args.people !== null && args.hidden ? true : undefined,
      // The line about a match goes with the match.
      basedOn: args.people === null ? undefined : (line && !(unlike && old?.traffic && line === old.basedOn) ? line : old?.deletedAt || (unlike && old?.traffic) ? undefined : old?.basedOn),
      // Kept by a later save, until the people come from something else.
      traffic: args.people === null || unlike ? undefined : (args.traffic ?? (old?.deletedAt || (line && line !== old?.basedOn) ? undefined : old?.traffic)) };
    if (old) return void (await ctx.db.patch(old._id, row));
    if (args.people === null) return;
    await ctx.db.insert("visitorSets", { team: team._id, setId: args.id, ...row });
  },
});

const TITLE_PAGE = 5;
/**
 * One-off: gives older subject tests the `title` that lists now read, by opening each body once.
 * A body that doesn't parse, or has no title, is left as it is. Safe to run again.
 * On production: `npx convex run runs:titles '{"cursor":null,"size":5}' --prod`
 */
export const titles = internalMutation({
  args: { cursor: v.union(v.string(), v.null()), size: v.optional(v.number()) },
  handler: async (ctx, { cursor, size }) => {
    try {
      // Small pages: a body can be 700 KB and one function may read about 16 MB.
      const page = await ctx.db.query("runs").paginate({ cursor, numItems: size ?? TITLE_PAGE });
      for (const r of page.page) {
        if (!r.subject || r.title !== undefined) continue;
        const title = subjectTitle({ subject: r.subject, body: await bodyOf(ctx, r) });
        if (title !== null) await ctx.db.patch(r._id, { title });
      }
      if (!page.isDone) await ctx.scheduler.runAfter(0, internal.runs.titles, { cursor: page.continueCursor, size });
    } catch (e) {
      console.error(`runs:titles stopped at cursor ${JSON.stringify(cursor)}. Resume with: npx convex run runs:titles '{"cursor":${JSON.stringify(cursor)},"size":1}' --prod`, e);
      throw e;
    }
  },
});

/**
 * One-off, and never needed for anything to work: moves the reports of older tests to rows of their own, so lists of old tests are whole
 * again. Safe to run again, while tests run. `back` puts them back on the tests: only before going back to code from before 2026-12-22.
 * On production: `npx convex run runs:apart '{"cursor":null}' --prod`
 */
export const apart = internalMutation({
  args: { cursor: v.union(v.string(), v.null()), back: v.optional(v.boolean()), /** Tests without a report on the pages before this one: how many, and the first 20 by uuid. */ lost: v.optional(v.number()), names: v.optional(v.array(v.string())) },
  returns: v.null(),
  handler: async (ctx, { cursor, back, lost = 0, names = [] }) => {
    // Two at a time: each can be 0.7 MB, and moving one writes it twice.
    const page = await ctx.db.query("runs").paginate({ cursor, numItems: 2 });
    for (const r of page.page) {
      if (r.body !== undefined) { if (!back) { await keepBody(ctx, r._id, r.body); await ctx.db.patch(r._id, { body: undefined }); } continue; }
      const row = await ctx.db.query("bodies").withIndex("by_run", (q) => q.eq("run", r._id)).first();
      // One without a report stays as it is, for a person to look at. An empty report in its place would hide the loss.
      if (!row) { lost++; if (names.length < 20) names = [...names, r.uuid]; }
      else if (back) { await ctx.db.patch(r._id, { body: row.body }); await ctx.db.delete(row._id); }
    }
    if (!page.isDone) await ctx.scheduler.runAfter(200, internal.runs.apart, { cursor: page.continueCursor, back, lost, names });
    else if (lost) console.warn(`Done, but ${lost} ${lost === 1 ? "test has" : "tests have"} no report: ${names.join(", ")}${lost > names.length ? " and more (see reportCheck:all)" : ""}`);
    else console.log("Done: every report was moved.");
    return null;
  },
});
