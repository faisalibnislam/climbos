// A project is one website: every test of it, side 0 of comparisons included. The tests themselves say what a project is;
// a row here only keeps how the team arranges it (pinned, order, folder, archived) and is made when that first changes.
import { v } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import { internalMutation, internalQuery, type MutationCtx, type QueryCtx } from "./_generated/server";
import { member } from "./access";
import { forget } from "./outcomes";
import { fail, normHost } from "./lib";
import { dropPanels, forgetMemories } from "./panels";
import { folderOf } from "./folders";
import { shownPeople } from "./runs";
import { landing } from "./same";
import { MOST_AUDIENCES } from "./audiences";
import { audience } from "./schema";
import { gradeOf } from "./studies";
import { endIfEmpty } from "./studyEnd";

/** How many of the newest tests the list reads. Older sites with a row are looked up one by one. */
const RECENT = 300;
const MOST = 1000;
export { normHost as norm };
const graded = (r: Doc<"runs">) => r.status === "finished" && r.score !== undefined && !r.condition;
/** A grade of the website itself. A page's grade stays on its own test in the list, never in the site's grade or trend. */
const siteGraded = (r: Doc<"runs">) => graded(r) && !r.subject;

async function rowsOf(ctx: QueryCtx | MutationCtx, team: Id<"teams">) {
  return await ctx.db.query("projects").withIndex("by_team", (q) => q.eq("team", team)).take(MOST);
}
async function rowOf(ctx: MutationCtx, team: Id<"teams">, host: string) {
  const found = await ctx.db.query("projects").withIndex("by_team_host", (q) => q.eq("team", team).eq("host", host)).unique();
  if (found) return found;
  return (await ctx.db.get(await ctx.db.insert("projects", { team, host, updatedAt: Date.now() })))!;
}
/** Keeps the audiences a site was last tested with, so "Test all audiences" starts the same set. */
export async function remember(ctx: MutationCtx, team: Id<"teams">, host: string, list: { set: string; name: string }[]) {
  const p = await rowOf(ctx, team, normHost(host));
  await ctx.db.patch(p._id, { audiences: list.slice(0, MOST_AUDIENCES).map((a) => ({ set: a.set, name: a.name })), updatedAt: Date.now() });
}
/** The site's own tests, newest first: not the other side of a comparison. */
async function testsOf(ctx: QueryCtx | MutationCtx, team: Id<"teams">, host: string, most: number) {
  const rows = await ctx.db.query("runs").withIndex("by_team_host", (q) => q.eq("team", team).eq("host", host).eq("deletedAt", undefined)).order("desc").take(most);
  return rows.filter((r) => !r.side);
}
const hostsArg = v.array(v.string());
function cleanHosts(hosts: string[]) {
  const out = [...new Set(hosts.map(normHost).filter(Boolean))];
  if (!out.length) fail("invalid", "Choose a website first.");
  if (out.length > 200) fail("invalid", "Choose up to 200 websites at a time.");
  return out;
}

/** `page` is the landing page test of an ad-to-page pair, whose people are the ad's clickers once it began. */
const brief = (r: Doc<"runs">, other: string | null, page?: Doc<"runs">) => ({
  uuid: r.uuid, pair: r.pair ?? null, other, status: r.status, date: r.date, score: graded(r) ? r.score! : null, kind: r.kind ?? ("full" as const),
  ...shownPeople(r), relation: r.relation ?? null, retest: Boolean(r.retest), condition: r.condition ?? null, headline: r.headline ?? null,
  study: r.study ?? null, audience: r.audience?.name ?? null, subject: r.subject ?? null, title: r.title ?? null, page: page ? { status: page.status, done: page.done, visitors: page.visitors } : null,
});

export const list = internalQuery({
  args: { token: v.string(), team: v.id("teams") },
  handler: async (ctx, args) => {
    const { team } = await member(ctx, args.token, args.team, "viewer");
    const recent = await ctx.db.query("runs").withIndex("by_team_date", (q) => q.eq("team", team._id).eq("deletedAt", undefined)).order("desc").take(RECENT);
    // The other site of a comparison: its first competitor, whichever sides are left.
    const others = new Map(recent.filter((r) => r.pair && r.side).sort((a, b) => b.side! - a.side!).map((r) => [r.pair!, r.host]));
    const pages = new Map(recent.filter((r) => r.pair && r.side && landing(r)).map((r) => [r.pair!, r])), pageOf = (r: Doc<"runs">) => (r.pair ? pages.get(r.pair) : undefined);
    const byHost = new Map<string, Doc<"runs">[]>();
    for (const r of recent) if (!r.side) { const h = normHost(r.host); byHost.set(h, [...(byHost.get(h) ?? []), r]); }
    const rows = await rowsOf(ctx, team._id), meta = new Map(rows.map((p) => [p.host, p]));
    for (const p of rows) if (!byHost.has(p.host)) { const older = await testsOf(ctx, team._id, p.host, 12); if (older.length) byHost.set(p.host, older); }
    const folders = new Set((await ctx.db.query("folders").withIndex("by_team", (q) => q.eq("team", team._id)).take(300)).map((f) => f._id as string));
    const open = new Map<string, number>();
    for (const p of await ctx.db.query("problems").withIndex("by_site", (q) => q.eq("team", team._id)).take(4000)) if (p.state === "open") open.set(normHost(p.host), (open.get(normHost(p.host)) ?? 0) + 1);
    const next = new Map<string, number>();
    for (const s of await ctx.db.query("schedules").withIndex("by_team", (q) => q.eq("team", team._id)).take(300)) if (s.on) { const h = normHost(s.host); next.set(h, Math.min(next.get(h) ?? Infinity, s.nextAt)); }
    // When the newest graded test was part of an audience test, the site's grade is that test's combined grade.
    const studied = new Map<string, number | null>();
    for (const r of byHost.values()) {
      const g = r.find(siteGraded);
      if (g?.study && !studied.has(g.study)) { const st = await ctx.db.query("studies").withIndex("by_uuid", (q) => q.eq("uuid", g.study!)).unique(); studied.set(g.study, st && !st.deletedAt ? (await gradeOf(ctx, st)).score : null); }
    }
    const out = [...byHost].map(([host, tests]) => {
      const latest = tests[0]!, p = meta.get(host), grades = tests.filter(siteGraded), folder = (p?.folder as string | undefined) ?? tests.find((t) => t.folder)?.folder;
      const first = grades[0], combinedGrade = first?.study ? (studied.get(first.study) ?? null) : null;
      return {
        host, pinned: Boolean(p?.pinned), order: p?.order ?? null, folder: folder && folders.has(folder) ? folder : null,
        /** A new test brings an archived site back. */ archived: p?.archivedAt !== undefined && latest.date <= p.archivedAt,
        latest: brief(latest, latest.pair ? (others.get(latest.pair) ?? null) : null, pageOf(latest)),
        grade: combinedGrade ?? grades[0]?.score ?? null, gradeAt: grades[0]?.date ?? null, trend: grades.slice(0, 8).map((r) => r.score!).reverse(),
        /** The grade is the combined grade of the newest audience test. */ combined: combinedGrade !== null,
        /** A landing page waits for its ad test, so it counts once that has finished. */
        running: tests.some((t) => ["queued", "running"].includes((t.status === "finished" ? (pageOf(t) ?? t) : t).status)), tests: tests.length, problems: open.get(host) ?? 0, nextAt: next.get(host) ?? null,
      };
    });
    return out.sort((a, b) => b.latest.date - a.latest.date);
  },
});

/** Every test of one site, newest first. */
export const tests = internalQuery({
  args: { token: v.string(), team: v.id("teams"), host: v.string() },
  handler: async (ctx, args) => {
    const { team } = await member(ctx, args.token, args.team, "viewer"), host = normHost(args.host);
    const rows = await testsOf(ctx, team._id, host, 200);
    const p = await ctx.db.query("projects").withIndex("by_team_host", (q) => q.eq("team", team._id).eq("host", host)).unique();
    const sides = await Promise.all(rows.map(async (r) => (r.pair ? (await ctx.db.query("runs").withIndex("by_pair", (q) => q.eq("pair", r.pair)).take(4)).filter((x) => x.side && !x.deletedAt).sort((a, b) => a.side! - b.side!)[0] : undefined)));
    const folder = (p?.folder as string | undefined) ?? rows.find((r) => r.folder)?.folder ?? null;
    // Each saved audience with its newest grade and the trend of its last eight.
    const audiences = (p?.audiences ?? []).map((a) => {
      const own = rows.filter((r) => r.audience?.set === a.set && siteGraded(r));
      return { set: a.set, name: a.name, grade: own[0]?.score ?? null, gradeAt: own[0]?.date ?? null, run: own[0]?.uuid ?? null, trend: own.slice(0, 8).map((r) => r.score!).reverse() };
    });
    return { host, pinned: Boolean(p?.pinned), folder: folder && (await ctx.db.get(folder as Id<"folders">)) ? folder : null, archived: p?.archivedAt !== undefined && (rows[0]?.date ?? 0) <= p.archivedAt, tests: rows.map((r, n) => brief(r, sides[n]?.host ?? null, sides[n] && landing(sides[n]) ? sides[n] : undefined)), audiences };
  },
});

/** Pins, archives or files sites. Filing also files their tests and schedules, so the folder's emails follow. */
export const set = internalMutation({
  args: { token: v.string(), team: v.id("teams"), hosts: hostsArg, pinned: v.optional(v.boolean()), archived: v.optional(v.boolean()), folder: v.optional(v.union(v.string(), v.null())) },
  handler: async (ctx, args) => {
    const { team } = await member(ctx, args.token, args.team), now = Date.now();
    const folder = args.folder ? (await folderOf(ctx, team._id, args.folder))._id : args.folder === null ? null : undefined;
    const schedules = folder === undefined ? [] : await ctx.db.query("schedules").withIndex("by_team", (q) => q.eq("team", team._id)).take(300);
    for (const host of cleanHosts(args.hosts)) {
      const p = await rowOf(ctx, team._id, host), change: Partial<Doc<"projects">> = { updatedAt: now };
      if (args.pinned !== undefined) change.pinned = args.pinned || undefined;
      if (args.archived !== undefined) change.archivedAt = args.archived ? now : undefined;
      if (folder !== undefined) {
        change.folder = folder ?? undefined;
        for (const r of await testsOf(ctx, team._id, host, 300)) {
          const both = r.pair ? await ctx.db.query("runs").withIndex("by_pair", (q) => q.eq("pair", r.pair)).take(4) : [r];
          for (const x of both) if (x.folder !== (folder ?? undefined)) await ctx.db.patch(x._id, { folder: folder ?? undefined, updatedAt: now });
        }
        for (const s of schedules) if (normHost(s.host) === host) await ctx.db.patch(s._id, { folder: folder ?? undefined });
      }
      await ctx.db.patch(p._id, change);
    }
  },
});

/** The audiences a site is tested with: add, remove or reorder them. Members and up. */
export const setAudiences = internalMutation({
  args: { token: v.string(), team: v.id("teams"), host: v.string(), audiences: v.array(audience) },
  handler: async (ctx, args) => {
    const { team } = await member(ctx, args.token, args.team), host = normHost(args.host);
    if (!host) fail("invalid", "Choose a website first.");
    if (args.audiences.length > MOST_AUDIENCES) fail("invalid", `A site can have up to ${MOST_AUDIENCES} audiences.`);
    const seen = new Set<string>(), list = args.audiences.filter((a) => a.set.trim() && !seen.has(a.set) && seen.add(a.set)).map((a) => ({ set: a.set.slice(0, 64), name: a.name.trim().slice(0, 80) || "Visitors" }));
    await remember(ctx, team._id, host, list);
  },
});

/** The team's own order: the sites as listed, first on top. */
export const reorder = internalMutation({
  args: { token: v.string(), team: v.id("teams"), hosts: hostsArg },
  handler: async (ctx, args) => {
    const { team } = await member(ctx, args.token, args.team), hosts = [...new Set(args.hosts.map(normHost).filter(Boolean))].slice(0, MOST), now = Date.now();
    for (const [n, host] of hosts.entries()) { const p = await rowOf(ctx, team._id, host); if (p.order !== n) await ctx.db.patch(p._id, { order: n, updatedAt: now }); }
  },
});

/** Deletes every test of the sites, as deleting one test does, what was followed about them and their panels. Schedules stay. */
export const remove = internalMutation({
  args: { token: v.string(), team: v.id("teams"), hosts: hostsArg },
  handler: async (ctx, args) => {
    const m = await member(ctx, args.token, args.team), { team } = m, now = Date.now(), hosts = cleanHosts(args.hosts);
    const all = (await Promise.all(hosts.map((h) => testsOf(ctx, team._id, h, 500)))).flat();
    // Anyone may delete their own tests. Someone else's need the owner or an admin, as for one test.
    if (all.some((r) => r.by !== m.user._id)) await member(ctx, args.token, team._id, "admin");
    let count = 0;
    for (const r of all) {
      const both = r.pair ? await ctx.db.query("runs").withIndex("by_pair", (q) => q.eq("pair", r.pair)).take(4) : [r];
      for (const x of both) if (!x.deletedAt) { await ctx.db.patch(x._id, { deletedAt: now, updatedAt: now, command: "cancel" }); await forget(ctx, x); count += 1; }
    }
    await forgetMemories(ctx, all.filter((r) => r.panel).map((r) => r.uuid));
    for (const study of new Set(all.map((r) => r.study))) await endIfEmpty(ctx, study);
    for (const host of hosts) {
      for (const p of await ctx.db.query("problems").withIndex("by_site", (q) => q.eq("team", team._id).eq("host", host)).take(1000)) await ctx.db.delete(p._id);
      await dropPanels(ctx, team._id, host, now);
      const p = await ctx.db.query("projects").withIndex("by_team_host", (q) => q.eq("team", team._id).eq("host", host)).unique();
      if (p) await ctx.db.delete(p._id);
    }
    return count;
  },
});
