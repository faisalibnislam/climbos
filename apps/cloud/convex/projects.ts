// A project is one website, or only a name such as "Job search" (namedRules.ts): every test of it, side 0 of comparisons included. The tests themselves say what a project is;
// a row here only keeps how the team arranges it (pinned, order, folder, archived) and is made when that first changes.
import { cut } from "./cut";
import { getDocumentSize, v } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { internalMutation, internalQuery, type MutationCtx, type QueryCtx } from "./_generated/server";
import { atLeast, caller, member } from "./access";
import { type Budget, budget, some } from "./bodies";
import { forget } from "./outcomes";
import { dropHints } from "./hints";
import { dropNotes, othersNote } from "./insights";
import { fail, normHost } from "./lib";
import { dropBrief, othersBrief } from "./briefs";
import { dropReviews, othersReview } from "./reviews";
import { dropWorks, othersWork } from "./works";
import { dropCopies, othersCopy } from "./copies";
import { MOST_PROJECTS, NO_PROJECTS_LEFT, projectsLeft } from "./named";
import { cleanName, isNamed, MOST_NAME, newKey } from "./namedRules";
import { dropPass, hasPass } from "./passes";
import { dropPanels, forgetMemories, othersPanel } from "./panels";
import { folderOf } from "./folders";
import { openOf, recount } from "./problems";
import { shownPeople } from "./runs";
import { turnOffFor } from "./schedules";
import { isNews, landing, later, type Move, moveOf, newestOther, siteGrades } from "./same";
import { MOST_AUDIENCES } from "./audiences";
import { audience } from "./schema";
import { gradeOf } from "./studies";
import { endIfEmpty } from "./studyEnd";

/** How many of the newest tests the list reads. Older sites with a row are looked up one by one. */
const RECENT = 300;
const MOST = MOST_PROJECTS;
export { normHost as norm };
const graded = (r: Doc<"runs">) => r.status === "finished" && r.score !== undefined && !r.condition;
/** A grade of the website itself. A page's grade stays on its own test in the list, never in the site's grade or trend, and so does a saved copy's. */
const siteGraded = (r: Doc<"runs">) => graded(r) && !r.subject && !r.copy;
/** How the website's grade moved, by the one rule for it. Of an audience test, the group whose grade dropped most speaks, or else the one that moved most, and is named. `tests` is newest first. */
function siteMove(tests: Doc<"runs">[]): (Move & { group: string | null }) | null {
  const newest = siteGrades(tests)[0];
  if (!newest) return null;
  const moves = (newest.study ? tests.filter((r) => r.study === newest.study && siteGraded(r)) : [newest]).flatMap((r) => { const m = moveOf(r, tests); return m ? [{ ...m, group: newest.study ? (r.audience?.name ?? null) : null }] : []; });
  const drops = moves.filter((m) => isNews(m) && m.by < 0);
  return (drops.length ? drops : moves).sort((a, b) => Math.abs(b.by) - Math.abs(a.by))[0] ?? null;
}
/** The newest report when it isn't of the website, as `newestOther` finds it. */
const otherReport = (tests: Doc<"runs">[]) => { const r = newestOther(tests); return r ? { uuid: r.uuid, subject: r.subject!, title: r.title ?? null, name: r.name ?? null, date: r.date, score: graded(r) ? r.score! : null } : null; };

/** What a project's tests are of, for its icon: null once one of them is of its website, else the type of the newest. `tests` is newest first. */
const aboutOf = (tests: Doc<"runs">[]): string | null => (tests.some((r) => !r.subject) ? null : (tests[0]?.subject ?? null));

async function rowsOf(ctx: QueryCtx | MutationCtx, team: Id<"teams">) {
  return await ctx.db.query("projects").withIndex("by_team", (q) => q.eq("team", team)).take(MOST);
}
/** How many new rows the team has room for, counted once for one change of many websites. */
type Rows = { left?: number };
async function rowIfRoom(ctx: MutationCtx, team: Id<"teams">, host: string, rows: Rows = {}) {
  const found = await ctx.db.query("projects").withIndex("by_team_host", (q) => q.eq("team", team).eq("host", host)).unique();
  if (found) return found;
  rows.left ??= await projectsLeft(ctx, team);
  if (rows.left-- <= 0) return null;
  return (await ctx.db.get(await ctx.db.insert("projects", { team, host, updatedAt: Date.now() })))!;
}
const rowOf = async (ctx: MutationCtx, team: Id<"teams">, host: string, rows?: Rows) => (await rowIfRoom(ctx, team, host, rows)) ?? fail("invalid", NO_PROJECTS_LEFT);
/** Keeps the audiences a site was last tested with, so "Test all audiences" starts the same set. A test starts without it when the team has no room for another project. */
export async function remember(ctx: MutationCtx, team: Id<"teams">, host: string, list: { set: string; name: string }[]) {
  const p = await rowIfRoom(ctx, team, normHost(host));
  if (!p) return;
  await ctx.db.patch(p._id, { audiences: list.slice(0, MOST_AUDIENCES).map((a) => ({ set: a.set, name: a.name })), updatedAt: Date.now() });
}
/** The site's own tests, newest first: not the other side of a comparison. */
async function testsOf(ctx: QueryCtx | MutationCtx, team: Id<"teams">, host: string, most: number, room: Budget) {
  const rows = await some(room, ctx.db.query("runs").withIndex("by_team_host", (q) => q.eq("team", team).eq("host", host).eq("deletedAt", undefined)).order("desc"), most);
  return rows.filter((r) => !r.side && !r.asked);
}
/** Whether every test of a site belongs to a competitor watch, so it isn't the team's own. `tests` may be the newest only: then the older ones are asked too. */
async function watchedOnly(ctx: QueryCtx, p: Doc<"projects"> | null | undefined, team: Id<"teams">, host: string, tests: Doc<"runs">[], room: Budget) {
  if (!tests.length || !tests.every((r) => r.watch)) return false;
  const all = await testsOf(ctx, team, host, 200, room);
  return all.length > 0 && all.every((r) => r.watch || leaving(p, r)); // none when there was no room left to read them
}
/** The same for a site some of whose tests aren't at hand. It reads little: a site that is only watched has few tests. */
export async function isCompetitor(ctx: QueryCtx, team: Id<"teams">, host: string, room = budget(300_000)) {
  const site = normHost(host), p = await ctx.db.query("projects").withIndex("by_team_host", (q) => q.eq("team", team).eq("host", site)).unique();
  const all = await testsOf(ctx, team, site, 200, room);
  return all.length > 0 && all.every((r) => r.watch || leaving(p, r));
}
/** A test of a deleted site that is still waiting to be deleted. */
const leaving = (p: Doc<"projects"> | null | undefined, r: Doc<"runs">) => p?.removedAt !== undefined && r._creationTime <= p.removedAt;
const hostsArg = v.array(v.string());
function cleanHosts(hosts: string[]) {
  const out = [...new Set(hosts.map(normHost).filter(Boolean))];
  if (!out.length) fail("invalid", "Choose a website first.");
  if (out.length > 200) fail("invalid", "Choose up to 200 websites at a time.");
  return out;
}

/** `page` is the landing page test of an ad-to-page pair, whose people are the ad's clickers once it began. */
const brief = (r: Doc<"runs">, other: string | null, page?: Doc<"runs">, /** Every side of a pair, and whether the person started all of them. */ sides?: { uuids: string[]; mine: boolean }) => ({
  uuid: r.uuid, pair: r.pair ?? null, other, status: r.status, date: r.date, score: graded(r) ? r.score! : null, kind: r.kind ?? ("full" as const),
  ...shownPeople(r), relation: r.relation ?? null, retest: Boolean(r.retest), condition: r.condition ?? null, battle: r.battle ?? false, siteAs: r.siteAs ?? null, /** On a saved copy of the website. */ copy: Boolean(r.copy), headline: r.headline ?? null,
  study: r.study ?? null, audience: r.audience?.name ?? null, audienceSet: r.audience?.set ?? null, subject: r.subject ?? null, title: r.title ?? null, name: r.name ?? null, short: r.short ?? null, uuids: sides?.uuids ?? [r.uuid], mine: sides?.mine ?? false, page: page ? { status: page.status, done: page.done, visitors: page.visitors } : null,
});

/** The team's project of this name, whatever the size of the letters. */
const byName = (rows: Doc<"projects">[], name: string) => rows.find((p) => p.name !== undefined && p.name.toLowerCase() === name.toLowerCase());
function goodName(typed: string): string {
  const name = cleanName(typed);
  if (!name) fail("invalid", "Type a name for the project.");
  if (name.length > MOST_NAME) fail("invalid", `A project’s name can have ${MOST_NAME} characters.`);
  return name;
}
/** The project a test without a website goes to, by its key or its name. A name nobody used yet makes a new one. */
export const named = internalMutation({
  args: { token: v.string(), team: v.union(v.id("teams"), v.null()), project: v.string() },
  returns: v.object({ host: v.string(), name: v.string() }),
  handler: async (ctx, args) => {
    const { team } = await caller(ctx, args.token, args.team, "runs:write");
    if (isNamed(args.project)) {
      const p = await ctx.db.query("projects").withIndex("by_team_host", (q) => q.eq("team", team._id).eq("host", args.project)).unique();
      if (!p?.name) return fail("not_found", "That project doesn’t exist any more. Choose another.");
      return { host: p.host, name: p.name };
    }
    const name = goodName(args.project), rows = await rowsOf(ctx, team._id), found = byName(rows, name);
    if (found) return { host: found.host, name: found.name! };
    if (rows.length >= MOST) fail("invalid", NO_PROJECTS_LEFT);
    const host = newKey();
    await ctx.db.insert("projects", { team: team._id, host, name, updatedAt: Date.now() });
    return { host, name };
  },
});
export const rename = internalMutation({
  args: { token: v.string(), team: v.id("teams"), host: v.string(), name: v.string() },
  returns: v.null(),
  handler: async (ctx, args) => {
    const { team } = await member(ctx, args.token, args.team);
    if (!isNamed(args.host)) fail("invalid", "A website keeps its address as its name.");
    const name = goodName(args.name), rows = await rowsOf(ctx, team._id), p = rows.find((r) => r.host === args.host && r.name), other = byName(rows, name);
    if (!p) return fail("not_found", "That project doesn’t exist any more.");
    if (other && other._id !== p._id) fail("taken", "Another project has this name.");
    await ctx.db.patch(p._id, { name, updatedAt: Date.now() });
    return null;
  },
});
/** Every project that is only a name, and where the newest tests went: `any` is the last project of all, `types` the last one for each type of test. */
export const names = internalQuery({
  args: { token: v.string(), team: v.union(v.id("teams"), v.null()) },
  returns: v.object({ names: v.array(v.object({ host: v.string(), name: v.string() })), last: v.object({ any: v.union(v.string(), v.null()), types: v.array(v.object({ type: v.string(), host: v.string() })) }) }),
  handler: async (ctx, args) => {
    const { team } = await caller(ctx, args.token, args.team, "runs:read"), rows = await rowsOf(ctx, team._id), meta = new Map(rows.map((p) => [p.host, p]));
    const recent = await some(budget(2_000_000), ctx.db.query("runs").withIndex("by_team_date", (q) => q.eq("team", team._id).eq("deletedAt", undefined)).order("desc"), 100), types = new Map<string, string>();
    let any: string | null = null;
    for (const r of recent) {
      const host = normHost(r.host), p = meta.get(host);
      if (r.side || r.watch || r.asked || leaving(p, r) || (isNamed(host) && !p?.name)) continue;
      any ??= host;
      const type = r.subject ?? "website";
      if (!types.has(type)) types.set(type, host);
    }
    return { names: rows.flatMap((p) => (p.name ? [{ host: p.host, name: p.name }] : [])), last: { any, types: [...types].map(([type, host]) => ({ type, host })) } };
  },
});

export const list = internalQuery({
  args: { token: v.string(), team: v.id("teams") },
  handler: async (ctx, args) => {
    const { team } = await member(ctx, args.token, args.team, "viewer");
    const room = budget(8_000_000);
    const recent = await some(room, ctx.db.query("runs").withIndex("by_team_date", (q) => q.eq("team", team._id).eq("deletedAt", undefined)).order("desc"), RECENT);
    // Older tests of sites with a row are looked up below, so this alone cuts nothing they need. A site without a row can be missing.
    const byUuid = new Map(recent.map((r) => [r.uuid, r]));
    // The other site of a comparison: its first competitor, whichever sides are left.
    const others = new Map(recent.filter((r) => r.pair && r.side).sort((a, b) => b.side! - a.side!).map((r) => [r.pair!, r.host]));
    const pages = new Map(recent.filter((r) => r.pair && r.side && landing(r)).map((r) => [r.pair!, r])), pageOf = (r: Doc<"runs">) => (r.pair ? pages.get(r.pair) : undefined);
    // The step of an ad-to-page test or a campaign that is on now: each waits for the one before, so it counts once that has finished.
    const steps = new Map(recent.filter((r) => r.pair && later(r)).map((r) => [`${r.pair}/${r.side}`, r]));
    const nowOf = (r: Doc<"runs">): Doc<"runs"> => { const after = r.pair && r.status === "finished" ? steps.get(`${r.pair}/${(r.side ?? 0) + 1}`) : undefined; return after ? nowOf(after) : r; };
    const rows = await rowsOf(ctx, team._id), meta = new Map(rows.map((p) => [p.host, p]));
    const byHost = new Map<string, Doc<"runs">[]>();
    for (const r of recent) if (!r.side && !r.asked) { const h = normHost(r.host); if (!leaving(meta.get(h), r)) byHost.set(h, [...(byHost.get(h) ?? []), r]); }
    for (const p of rows) if (!byHost.has(p.host)) { const older = (await testsOf(ctx, team._id, p.host, 12, room)).filter((r) => !leaving(p, r)); if (older.length) byHost.set(p.host, older); }
    const folders = new Set((await ctx.db.query("folders").withIndex("by_team", (q) => q.eq("team", team._id)).take(300)).map((f) => f._id as string));
    // Kept on the project. A website without a row, or with one from before the count was kept, has its own problems counted: none for most.
    const open = new Map<string, number>();
    for (const host of byHost.keys()) open.set(host, meta.get(host)?.open ?? (await openOf(ctx, team._id, host)));
    const next = new Map<string, number>(), watched = new Set<string>();
    for (const s of await ctx.db.query("schedules").withIndex("by_team", (q) => q.eq("team", team._id)).take(300)) if (s.on) { const h = normHost(s.host); next.set(h, Math.min(next.get(h) ?? Infinity, s.nextAt)); if (s.watch) watched.add(h); }
    // When the newest graded test was part of an audience test, the site's grade is that test's combined grade.
    const studied = new Map<string, number | null>(), unread = new Set<string>();
    for (const r of byHost.values()) {
      const g = siteGrades(r)[0];
      if (g?.study && !studied.has(g.study)) { const st = await ctx.db.query("studies").withIndex("by_uuid", (q) => q.eq("uuid", g.study!)).unique(); const its = st && !st.deletedAt ? await gradeOf(ctx, st, room, byUuid) : null; studied.set(g.study, its?.score ?? null); if (its?.cut) unread.add(g.study); }
    }
    const competitors = new Set<string>();
    for (const [host, tests] of byHost) if (await watchedOnly(ctx, meta.get(host), team._id, host, tests, room)) competitors.add(host);
    const out = [...byHost].map(([host, tests]) => {
      const latest = tests[0]!, p = meta.get(host), grades = siteGrades(tests), folder = (p?.folder as string | undefined) ?? tests.find((t) => t.folder)?.folder;
      // Not every audience could be read, so there is no combined grade to show, and one audience's would pass for it.
      const first = grades[0], none = Boolean(first?.study && unread.has(first.study)), combinedGrade = first?.study ? (studied.get(first.study) ?? null) : null;
      return {
        host, /** What a project that is only a name is called; null for a website. */ project: isNamed(host) ? (p?.name ?? "Deleted project") : null, about: aboutOf(tests), /** The team only watches it: a competitor's site. */ competitor: competitors.has(host), /** A competitor watch of it is on. */ watched: watched.has(host), pinned: Boolean(p?.pinned), order: p?.order ?? null, folder: folder && folders.has(folder) ? folder : null,
        /** A new test brings an archived site back. */ archived: p?.archivedAt !== undefined && latest.date <= p.archivedAt,
        latest: brief(latest, latest.pair ? (others.get(latest.pair) ?? null) : null, pageOf(latest)),
        grade: none ? null : (combinedGrade ?? first?.score ?? null), gradeAt: none ? null : (first?.date ?? null), trend: grades.slice(0, 8).map((r) => r.score!).reverse(),
        /** How that grade moved since the test before by the same people, or null. */ move: siteMove(tests), /** The newest report, when it isn't of the website. */ report: otherReport(tests),
        /** The grade is the combined grade of the newest audience test. */ combined: combinedGrade !== null,
        running: tests.some((t) => ["queued", "running"].includes(nowOf(t).status)), tests: tests.length, problems: open.get(host) ?? 0, nextAt: next.get(host) ?? null,
        /** Older tests were too much to read: sites tested only then, and older tests of these, may be missing. On every row, since the answer is a list. */ more: room.more,
      };
    });
    return out.sort((a, b) => b.latest.date - a.latest.date);
  },
});

/** Every test of one site, newest first. */
export const tests = internalQuery({
  args: { token: v.string(), team: v.id("teams"), host: v.string() },
  handler: async (ctx, args) => {
    const { team, user } = await member(ctx, args.token, args.team, "viewer"), host = normHost(args.host);
    const p = await ctx.db.query("projects").withIndex("by_team_host", (q) => q.eq("team", team._id).eq("host", host)).unique();
    const room = budget(6_000_000), beside = budget(6_000_000), rows = (await testsOf(ctx, team._id, host, 200, room)).filter((r) => !leaving(p, r));
    const sides: (Doc<"runs"> | undefined)[] = [], whole: { uuids: string[]; mine: boolean }[] = [];
    for (const r of rows) {
      const all = r.pair ? (await some(beside, ctx.db.query("runs").withIndex("by_pair", (q) => q.eq("pair", r.pair)), 4)).filter((x) => !x.deletedAt) : [];
      sides.push(all.filter((x) => x.side).sort((a, b) => a.side! - b.side!)[0]);
      whole.push({ uuids: [...new Set([r.uuid, ...all.map((x) => x.uuid)])], mine: [r, ...all].every((x) => x.by === user._id) });
    }
    const folder = (p?.folder as string | undefined) ?? rows.find((r) => r.folder)?.folder ?? null;
    // Each saved audience with its newest grade and the trend of its last eight.
    const audiences = (p?.audiences ?? []).map((a) => {
      const own = rows.filter((r) => r.audience?.set === a.set && siteGraded(r));
      return { set: a.set, name: a.name, grade: own[0]?.score ?? null, gradeAt: own[0]?.date ?? null, run: own[0]?.uuid ?? null, trend: own.slice(0, 8).map((r) => r.score!).reverse() };
    });
    return { host, project: isNamed(host) ? (p?.name ?? "Deleted project") : null, about: aboutOf(rows), competitor: rows.length > 0 && rows.every((r) => r.watch), pinned: Boolean(p?.pinned), folder: folder && (await ctx.db.get(folder as Id<"folders">)) ? folder : null, archived: p?.archivedAt !== undefined && (rows[0]?.date ?? 0) <= p.archivedAt, tests: rows.map((r, n) => brief(r, sides[n]?.host ?? null, sides[n] && landing(sides[n]) ? sides[n] : undefined, whole[n])), audiences, move: siteMove(rows), /** There are older tests than these, or the other side of some couldn't be read. */ more: room.more || beside.more };
  },
});

/** Pins, archives or files sites. Filing also files their tests and schedules, so the folder's emails follow. */
export const set = internalMutation({
  args: { token: v.string(), team: v.id("teams"), hosts: hostsArg, pinned: v.optional(v.boolean()), archived: v.optional(v.boolean()), folder: v.optional(v.union(v.string(), v.null())) },
  handler: async (ctx, args) => {
    const { team } = await member(ctx, args.token, args.team), now = Date.now();
    const folder = args.folder ? (await folderOf(ctx, team._id, args.folder))._id : args.folder === null ? null : undefined;
    const schedules = folder === undefined ? [] : await ctx.db.query("schedules").withIndex("by_team", (q) => q.eq("team", team._id)).take(300);
    const piece = newPiece(), room: Rows = {};
    let waits = 0;
    for (const host of cleanHosts(args.hosts)) {
      const p = await rowOf(ctx, team._id, host, room), change: Partial<Doc<"projects">> = { updatedAt: now };
      if (args.pinned !== undefined) change.pinned = args.pinned || undefined;
      if (args.archived !== undefined) change.archivedAt = args.archived ? now : undefined;
      if (folder !== undefined) {
        change.folder = folder ?? undefined;
        const from = await fileTests(ctx, team._id, host, folder, null, piece);
        if (from !== "done") await ctx.scheduler.runAfter(PAUSE * ++waits, internal.projects.fileRest, { team: team._id, host, folder, from });
        for (const s of schedules) if (normHost(s.host) === host) await ctx.db.patch(s._id, { folder: folder ?? undefined });
      }
      await ctx.db.patch(p._id, change);
    }
  },
});

const spot = v.union(v.null(), v.object({ date: v.number(), created: v.number() }));
type Spot = { date: number; created: number } | null;
/** Files a site's tests and the other sides of their comparisons, newest first, until the piece is full. Says after which test to go on, or "done". */
async function fileTests(ctx: MutationCtx, team: Id<"teams">, host: string, folder: Id<"folders"> | null, from: Spot, piece: Piece): Promise<Spot | "done"> {
  let last = from;
  if (isFull(piece)) return last;
  const list = ctx.db.query("runs").withIndex("by_team_host", (q) => q.eq("team", team).eq("host", host).eq("deletedAt", undefined).lte("date", from?.date ?? Number.MAX_SAFE_INTEGER)).order("desc");
  for await (const r of list) {
    if (from && r.date === from.date && r._creationTime >= from.created) continue; // filed already
    if (isFull(piece)) return last;
    last = { date: r.date, created: r._creationTime };
    const both = r.side ? [] : r.pair ? await ctx.db.query("runs").withIndex("by_pair", (q) => q.eq("pair", r.pair)).take(4) : [r];
    if (!both.length) piece.bytes += getDocumentSize(r);
    for (const x of both) {
      piece.bytes += getDocumentSize(x);
      piece.tests++;
      if (x.folder !== (folder ?? undefined)) await ctx.db.patch(x._id, { folder: folder ?? undefined, updatedAt: Date.now() });
    }
  }
  return "done";
}
/** The next piece of filing a site with many large tests. Filed somewhere else since: that filing goes on instead. */
export const fileRest = internalMutation({
  args: { team: v.id("teams"), host: v.string(), folder: v.union(v.id("folders"), v.null()), from: spot },
  returns: v.null(),
  handler: async (ctx, args) => {
    const p = await ctx.db.query("projects").withIndex("by_team_host", (q) => q.eq("team", args.team).eq("host", args.host)).unique();
    if (!p || (p.folder ?? null) !== args.folder) return null;
    const from = await fileTests(ctx, args.team, args.host, args.folder, args.from, newPiece());
    if (from !== "done") await ctx.scheduler.runAfter(PAUSE, internal.projects.fileRest, { ...args, from });
    return null;
  },
});

/** The audiences a site is tested with: add, remove or reorder them. Members and up. */
export const setAudiences = internalMutation({
  args: { token: v.string(), team: v.id("teams"), host: v.string(), audiences: v.array(audience) },
  handler: async (ctx, args) => {
    const { team } = await member(ctx, args.token, args.team), host = normHost(args.host);
    if (!host) fail("invalid", "Choose a website first.");
    if (args.audiences.length > MOST_AUDIENCES) fail("invalid", `A site can have up to ${MOST_AUDIENCES} audiences.`);
    const seen = new Set<string>(), list = args.audiences.filter((a) => a.set.trim() && !seen.has(a.set) && seen.add(a.set)).map((a) => ({ set: a.set.slice(0, 64), name: cut(a.name.trim(), 80) || "Visitors" }));
    await rowOf(ctx, team._id, host);
    await remember(ctx, team._id, host, list);
  },
});

/** The team's own order: the sites as listed, first on top. */
export const reorder = internalMutation({
  args: { token: v.string(), team: v.id("teams"), hosts: hostsArg },
  handler: async (ctx, args) => {
    const { team } = await member(ctx, args.token, args.team), hosts = [...new Set(args.hosts.map(normHost).filter(Boolean))].slice(0, MOST), now = Date.now(), room: Rows = {};
    for (const [n, host] of hosts.entries()) { const p = await rowOf(ctx, team._id, host, room); if (p.order !== n) await ctx.db.patch(p._id, { order: n, updatedAt: now }); }
  },
});

/** One step rewrites at most this many bytes of tests, or this many tests. The comparison that crosses it is still deleted whole. */
const PIECE = 2_000_000, PIECE_TESTS = 100;
/** Wait between two steps, so a website with a lot of large reports never takes the whole backend's writes. */
const PAUSE = 1000;
const isFull = (piece: Piece) => piece.bytes >= PIECE || piece.tests >= PIECE_TESTS;
type Piece = { bytes: number; tests: number; studies: Set<string> };
/** Deletes a site's own tests and every other side of their comparisons, as deleting one test does, until the piece is full. True once none are left. */
async function deleteTests(ctx: MutationCtx, team: Id<"teams">, host: string, before: number, piece: Piece): Promise<boolean> {
  const now = Date.now();
  if (isFull(piece)) return false;
  for (const side of [undefined, 0]) {
    for await (const r of ctx.db.query("runs").withIndex("by_site_side", (q) => q.eq("team", team).eq("host", host).eq("deletedAt", undefined).eq("side", side))) {
      if (r._creationTime > before) continue; // started after the site was deleted
      if (isFull(piece)) return false;
      const both = r.pair ? await ctx.db.query("runs").withIndex("by_pair", (q) => q.eq("pair", r.pair)).take(4) : [r];
      for (const x of both) {
        piece.bytes += getDocumentSize(x);
        if (x.deletedAt) continue;
        await ctx.db.patch(x._id, { deletedAt: now, updatedAt: now, command: "cancel" });
        await forget(ctx, x);
        if (x.panel) await forgetMemories(ctx, [x.uuid]);
        piece.tests++;
      }
      if (r.study) piece.studies.add(r.study);
    }
  }
  return true;
}
const newPiece = (): Piece => ({ bytes: 0, tests: 0, studies: new Set() });

/**
 * Deletes every test of the sites, as deleting one test does, what was followed about them and their panels. Their schedules are turned off.
 * What doesn't fit in one step follows in pieces; until then `removedAt` keeps it out of the lists. Says how many tests went at once.
 */
export const remove = internalMutation({
  args: { token: v.string(), team: v.id("teams"), hosts: hostsArg },
  returns: v.number(),
  handler: async (ctx, args) => {
    const m = await member(ctx, args.token, args.team), { team } = m, now = Date.now(), hosts = cleanHosts(args.hosts), piece = newPiece();
    // Anyone may delete their own tests. Someone else's need the owner or an admin, as for one test.
    if (!atLeast(m.role, "admin")) for (const host of hosts) {
      if ((await othersTest(ctx, team._id, host, m.user._id)) || (await othersReview(ctx, team._id, host, m.user._id)) || (await othersWork(ctx, team._id, host, m.user._id)) || (await othersBrief(ctx, team._id, host, m.user._id)) || (await othersNote(ctx, team._id, host, m.user._id)) || (await othersCopy(ctx, team._id, host, m.user._id)) || /* Only an admin sets one, so only an admin takes it away. */ (await hasPass(ctx, team._id, host))) await member(ctx, args.token, team._id, "admin");
      if (await othersPanel(ctx, team._id, host, m.user._id)) fail("forbidden", "Someone else made this website’s panel. Ask the owner or an admin to delete the website.");
    }
    await turnOffFor(ctx, team._id, hosts);
    const left: string[] = [];
    for (const host of hosts) {
      await dropPanels(ctx, team._id, host, now);
      const done = await deleteTests(ctx, team._id, host, Infinity, piece);
      for (const p of await ctx.db.query("problems").withIndex("by_site", (q) => q.eq("team", team._id).eq("host", host)).take(1000)) await ctx.db.delete(p._id);
      await dropHints(ctx, team._id, host);
      await dropNotes(ctx, team._id, host);
      await dropPass(ctx, team._id, host);
      await dropReviews(ctx, team._id, host, now);
      await dropWorks(ctx, team._id, host, now);
      await dropBrief(ctx, team._id, host);
      await dropCopies(ctx, team._id, host);
      const p = await ctx.db.query("projects").withIndex("by_team_host", (q) => q.eq("team", team._id).eq("host", host)).unique();
      if (p) await ctx.db.delete(p._id);
      if (done) continue;
      left.push(host);
      await ctx.db.insert("projects", { team: team._id, host, removedAt: now, updatedAt: now });
      await ctx.scheduler.runAfter(PAUSE * left.length, internal.projects.removeRest, { team: team._id, host, before: now });
    }
    // Ending a study reads its tests again, so after a full piece each study has a step of its own.
    for (const study of piece.studies) if (left.length) await ctx.scheduler.runAfter(0, internal.projects.endStudy, { study }); else await endIfEmpty(ctx, study);
    return piece.tests;
  },
});
/** Whether someone else, or a program, started one of the site's own tests. Opens no test of the caller's own, however many there are. */
async function othersTest(ctx: QueryCtx, team: Id<"teams">, host: string, me: Id<"users">) {
  for (const side of [undefined, 0]) {
    const own = () => ctx.db.query("runs");
    if (await own().withIndex("by_site_side", (q) => q.eq("team", team).eq("host", host).eq("deletedAt", undefined).eq("side", side).lt("by", me)).first()) return true;
    if (await own().withIndex("by_site_side", (q) => q.eq("team", team).eq("host", host).eq("deletedAt", undefined).eq("side", side).gt("by", me)).first()) return true;
  }
  return false;
}
/** The next piece of a deleted site, until none of its tests from before are left. */
export const removeRest = internalMutation({
  args: { team: v.id("teams"), host: v.string(), before: v.number() },
  returns: v.null(),
  handler: async (ctx, args) => {
    const piece = newPiece(), done = await deleteTests(ctx, args.team, args.host, args.before, piece);
    for (const study of piece.studies) await ctx.scheduler.runAfter(0, internal.projects.endStudy, { study });
    if (!done) { await ctx.scheduler.runAfter(PAUSE, internal.projects.removeRest, args); return null; }
    // A test that finished in between may have noted its problems again.
    for (const p of await ctx.db.query("problems").withIndex("by_site", (q) => q.eq("team", args.team).eq("host", args.host)).take(1000)) if (p.first <= args.before) await ctx.db.delete(p._id);
    const p = await ctx.db.query("projects").withIndex("by_team_host", (q) => q.eq("team", args.team).eq("host", args.host)).unique();
    if (p?.removedAt !== args.before) return null; // deleted again since: that one finishes it
    // What someone set since, such as a pin, stays.
    if ([p.pinned, p.order, p.folder, p.archivedAt, p.audiences].every((x) => x === undefined)) await ctx.db.delete(p._id);
    else await ctx.db.patch(p._id, { removedAt: undefined });
    await recount(ctx, args.team, args.host);
    return null;
  },
});
export const endStudy = internalMutation({
  args: { study: v.string() },
  returns: v.null(),
  handler: async (ctx, { study }) => { await endIfEmpty(ctx, study); return null; },
});
