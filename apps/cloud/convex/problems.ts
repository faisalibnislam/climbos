// What each website's tests found, followed from test to test. A test that doesn't see a problem proves little,
// so only a person or a measurement can call it fixed.
import { cut } from "./cut";
import { v } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { internalMutation, internalQuery, type MutationCtx, type QueryCtx } from "./_generated/server";
import { caller, membership } from "./access";
import { bodyOf, budget, spend } from "./bodies";
import { fail, normHost } from "./lib";
import { worstOf } from "./names";
import { sameAudience } from "./same";
import { projectsLeft, withProject } from "./named";

const teamArg = v.union(v.id("teams"), v.null());
type Found = { id: string; title: string; area: string; severity: string; recommendation: string; visitors: string[]; problem?: string; check?: string };
type Body = { id: string; analysis?: { findings: Found[]; earlier?: { title: string; stillPresent: boolean }[] }; audit?: { checks: { id: string; result: string }[] }; setup?: { condition?: string } };

/**
 * Whether a test's findings are followed. Problems are the website's: a page or another subject's findings stay in its own report for now.
 * A watched site isn't the team's to fix, so its problems stay in its reports too.
 */
const follows = (run: Doc<"runs">) => run.kind !== "quick" && !run.relation && !run.subject && !run.watch;
const keyIn = (body: Body, f: Found) => f.problem ?? `${body.id}/${f.id}`;
/** The problem a joined one stands for now, or itself. */
const standsFor = <P extends Doc<"problems">>(p: P | undefined, all: P[]) => (p?.state === "joined" ? (all.find((x) => x.key === p.into) ?? p) : p);
/** The team's problem of this key. For a joined one, the one it was joined to. */
async function problemOf(ctx: QueryCtx | MutationCtx, team: Id<"teams">, key: string) {
  const at = (k: string) => ctx.db.query("problems").withIndex("by_key", (q) => q.eq("team", team).eq("key", k)).unique();
  const p = await at(key), one = p?.state === "joined" && p.into ? await at(p.into) : p;
  return one ?? fail("not_found", "That problem doesn’t exist.");
}
/** What was joined to a problem that goes stands for itself again. */
const apart = (p: Doc<"problems">) => ({ state: p.was ?? ("open" as const), into: undefined, was: undefined });
/** What a problem says of the newest report that shows it. */
const seenIn = (run: Doc<"runs">, f: Found) => ({ title: cut(f.title, 300), area: f.area, severity: f.severity, fix: cut(f.recommendation, 2000), last: run.date, run: run.uuid, finding: f.id, check: f.check, audience: run.audience?.set, copy: run.copy ? true : undefined });
/** A website's open problems, counted. A test follows 500 for each website at most. */
export async function openOf(ctx: QueryCtx | MutationCtx, team: Id<"teams">, host: string): Promise<number> {
  const site = normHost(host), of = async (h: string) => (await ctx.db.query("problems").withIndex("by_state", (q) => q.eq("team", team).eq("state", "open").eq("host", h)).take(1000)).length;
  return (await of(site)) + (await of(`www.${site}`));
}
/**
 * Keeps that number on the website's project, where the list of projects reads it. Call it after anything that opens, closes, joins or deletes a problem.
 * It counts again instead of adding or taking one, so it is right whatever was there before. A website without a row gets one once it has an open problem.
 */
export async function recount(ctx: MutationCtx, team: Id<"teams">, host: string) {
  const site = normHost(host), open = await openOf(ctx, team, site), p = await ctx.db.query("projects").withIndex("by_team_host", (q) => q.eq("team", team).eq("host", site)).unique();
  if (p) { if (p.open !== open) await ctx.db.patch(p._id, { open }); } else if (open && (await projectsLeft(ctx, team)) > 0) await ctx.db.insert("projects", { team, host: site, open, updatedAt: Date.now() });
}
/** Rows one step of the filling looks at: a website can have 500 problems of 7 KB each, and a step counts every one of those it finds. */
const FILLED = { projects: 2, problems: 200 };
/**
 * Counts for every website that is there. Run once after the release that keeps the count, and again whenever a count is in doubt: each website is counted
 * in one step, so nothing that changes meanwhile is lost. First the projects, then the problems of websites that have no row yet.
 * It is done when it says so in the log, and `openLeft` finds none.
 */
export const fillOpen = internalMutation({
  args: { of: v.optional(v.union(v.literal("projects"), v.literal("problems"))), cursor: v.optional(v.union(v.string(), v.null())) },
  returns: v.null(),
  handler: async (ctx, { of = "projects", cursor = null }) => {
    const on = async (next: "projects" | "problems", at: string | null) => { await ctx.scheduler.runAfter(0, internal.problems.fillOpen, { of: next, cursor: at }); };
    if (of === "projects") {
      const page = await ctx.db.query("projects").paginate({ cursor, numItems: FILLED.projects });
      for (const p of page.page) await recount(ctx, p.team, p.host);
      await (page.isDone ? on("problems", null) : on("projects", page.continueCursor));
      return null;
    }
    // In the order of the index, so the problems of one website stand together.
    const page = await ctx.db.query("problems").withIndex("by_site").paginate({ cursor, numItems: FILLED.problems }), seen = new Set<string>();
    for (const p of page.page) {
      const site = normHost(p.host), key = `${p.team} ${site}`;
      if (p.state !== "open" || seen.has(key)) continue;
      seen.add(key);
      if ((await ctx.db.query("projects").withIndex("by_team_host", (q) => q.eq("team", p.team).eq("host", site)).unique())?.open === undefined) await recount(ctx, p.team, site);
    }
    if (!page.isDone) await on("problems", page.continueCursor);
    else console.log("The open problems of every project are counted.");
    return null;
  },
});
/** How many projects have open problems and no count on their row yet, which `fillOpen` brings to 0. Until then the list counts those problems itself. `more`: there were too many rows for one look. */
export const openLeft = internalQuery({
  args: {}, returns: v.object({ left: v.number(), more: v.boolean() }),
  handler: async (ctx) => {
    const room = budget(6_000_000); let left = 0, rows = 0;
    for await (const p of ctx.db.query("projects")) {
      if (room.left <= 0 || rows >= 1500) return { left, more: true };
      spend(room, p);
      if (p.open !== undefined) continue;
      rows++;
      for (const host of [p.host, `www.${p.host}`]) { const one = await ctx.db.query("problems").withIndex("by_state", (q) => q.eq("team", p.team).eq("state", "open").eq("host", host)).first(); spend(room, one); if (one) { left++; break; } }
    }
    return { left, more: false };
  },
});
/** Called once, when a report is finished. */
export async function note(ctx: MutationCtx, run: Doc<"runs">) {
  if (!follows(run)) return;
  let body: Body;
  try { body = JSON.parse(await bodyOf(ctx, run)) as Body; } catch { return; }
  if (!body.analysis || body.setup?.condition) return;
  const known = await ctx.db.query("problems").withIndex("by_site", (q) => q.eq("team", run.team).eq("host", run.host)).take(500), now = new Set<string>();
  for (const f of body.analysis.findings) {
    const own = keyIn(body, f), old = standsFor(known.find((p) => p.key === own), known), key = old?.key ?? own;
    if (now.has(key)) continue;
    now.add(key);
    const seen = { ...seenIn(run, f), missed: 0 };
    // One that was called fixed and is back is open again, and says so.
    // A copy that was made before a problem was fixed shows the website as it was then.
    if (old?.state === "fixed" && run.copy && run.copy.savedAt <= (old.changed ?? 0)) continue;
    if (old) await ctx.db.patch(old._id, { ...seen, times: old.times + 1, state: "open", back: old.state === "fixed" ? true : old.back, ...(old.state === "fixed" ? { by: undefined, how: undefined } : {}) });
    else if (known.length + now.size <= 500) await ctx.db.insert("problems", { team: run.team, host: run.host, key, first: run.date, times: 1, state: "open", ...seen });
  }
  // What isn't seen in a saved copy says nothing about the website.
  if (run.copy) return await recount(ctx, run.team, run.host);
  const gone = new Set(body.analysis.earlier?.filter((e) => !e.stillPresent).map((e) => e.title));
  for (const p of known) {
    if (now.has(p.key) || p.state !== "open" || (run.retest !== undefined && run.retest !== p.key)) continue;
    if (p.check && body.audit?.checks.find((c) => c.id === p.check)?.result === "pass") await ctx.db.patch(p._id, { state: "fixed", how: "measured", changed: run.date });
    // Only a test compared with the same audience's report can say it no longer saw a problem (see same.ts).
    else if (gone.has(p.title) && (sameAudience(p.audience, run.audience?.set) || (p.audience === undefined && !run.study))) await ctx.db.patch(p._id, { missed: p.missed + 1, missedAt: run.date });
  }
  await recount(ctx, run.team, run.host);
}

/** The most open problems a report is compared with, the ones seen last first. */
const KNOWN = 40;
/** What is still open on the website of a test, for the runner that writes its report: other people may have found the same problem, and then it isn't a new one. */
export const known = internalQuery({
  args: { uuid: v.string(), lease: v.string() },
  returns: v.array(v.object({ key: v.string(), title: v.string(), fix: v.string() })),
  handler: async (ctx, args) => {
    const run = await ctx.db.query("runs").withIndex("by_uuid", (q) => q.eq("uuid", args.uuid)).unique();
    if (!run || run.lease !== args.lease) fail("lost_lease", "Another runner has this test.");
    // A retest looks for one problem only, and is told about that one.
    if (!follows(run) || run.retest !== undefined || run.condition || run.asked) return [];
    const open = await ctx.db.query("problems").withIndex("by_state", (q) => q.eq("team", run.team).eq("state", "open").eq("host", run.host)).take(500);
    return open.sort((a, b) => b.last - a.last).slice(0, KNOWN).map((p) => ({ key: p.key, title: p.title, fix: cut(p.fix, 300) }));
  },
});

/** Tests one step looks through for the problems a deleted one leaves. Each report is 0.7 MB at most. */
const LOOKED = 8;
type Left = { team: Id<"teams">; host: string; uuid: string };
/**
 * Call when a test is deleted. Each problem that led to its report leads to the newest other one that saw it, and says what that one said.
 * A problem no report shows any more goes. Old reports are large, so a long history is looked through in steps.
 */
export async function leave(ctx: MutationCtx, { team, host, uuid }: Left, cursor: string | null = null) {
  const left = new Map((await ctx.db.query("problems").withIndex("by_site", (q) => q.eq("team", team).eq("host", host)).take(500)).filter((p) => p.run === uuid).map((p) => [p.key, p]));
  if (!left.size) return;
  const page = await ctx.db.query("runs").withIndex("by_team_host", (q) => q.eq("team", team).eq("host", host).eq("deletedAt", undefined)).order("desc").paginate({ cursor, numItems: LOOKED });
  for (const old of page.page) {
    if (!left.size) return;
    if (old.uuid === uuid || old.status !== "finished" || old.condition || !follows(old)) continue;
    let body: Body;
    try { body = JSON.parse(await bodyOf(ctx, old)) as Body; } catch { continue; }
    for (const f of body.analysis?.findings ?? []) {
      const p = left.get(keyIn(body, f));
      if (!p) continue;
      left.delete(p.key);
      await ctx.db.patch(p._id, { ...seenIn(old, f), first: Math.min(p.first, old.date), times: Math.max(1, p.times - 1) });
    }
  }
  if (!page.isDone) await ctx.scheduler.runAfter(0, internal.problems.leaveRest, { team, host, uuid, cursor: page.continueCursor });
  else if (left.size) {
    const rest = await ctx.db.query("problems").withIndex("by_site", (q) => q.eq("team", team).eq("host", host)).take(500);
    for (const p of left.values()) { await ctx.db.delete(p._id); for (const j of rest) if (j.into === p.key && !left.has(j.key)) await ctx.db.patch(j._id, apart(j)); }
    await recount(ctx, team, host);
  }
}
export const leaveRest = internalMutation({
  args: { team: v.id("teams"), host: v.string(), uuid: v.string(), cursor: v.union(v.string(), v.null()) },
  returns: v.null(),
  handler: async (ctx, { cursor, ...run }) => { await leave(ctx, run, cursor); return null; },
});

/** How many fixes of one report a list shows. */
const FIRST = 3;
/** What one report says to fix first, for a test whose problems aren't followed. Null when its report can't be read. */
export const ofReport = internalQuery({
  args: { token: v.string(), team: teamArg, uuid: v.string() },
  returns: v.union(v.null(), v.object({ total: v.number(), first: v.array(v.object({ id: v.string(), title: v.string(), severity: v.string(), fix: v.string() })) })),
  handler: async (ctx, { token, team: id, uuid }) => {
    const { team } = await caller(ctx, token, id, "runs:read");
    const run = await ctx.db.query("runs").withIndex("by_uuid", (q) => q.eq("uuid", uuid)).unique();
    if (!run || run.team !== team._id || run.deletedAt) fail("not_found", "That report doesn’t exist.");
    try {
      const found = (JSON.parse(await bodyOf(ctx, run)) as Body).analysis?.findings;
      return found ? { total: found.length, first: worstOf(found).slice(0, FIRST).map((f) => ({ id: f.id, title: cut(f.title, 300), severity: f.severity, fix: cut(f.recommendation, 2000) })) } : null;
    } catch { return null; }
  },
});

/** `joined`: the ones someone said are the same. Their tests count for this one, but a test that saw several of them only once. */
const shape = (p: Doc<"problems">, joined: Doc<"problems">[] = []) => ({
  key: p.key, host: p.host, title: p.title, area: p.area, severity: p.severity, fix: p.fix, first: Math.min(p.first, ...joined.map((j) => j.first)), last: p.last, times: p.times + joined.reduce((n, j) => n + j.times, 0) - (joined.length + 1 - new Set([p, ...joined].map((x) => x.run)).size), run: p.run, finding: p.finding, measured: p.check !== undefined, /** The newest report that shows it is of a saved copy. */ copy: p.copy ?? false,
  joined: joined.map((j) => ({ key: j.key, title: j.title, run: j.run, finding: j.finding })),
  state: p.state === "joined" ? ("open" as const) : p.state, how: p.how ?? null, changed: p.changed ?? null, /** Who is fixing it and by when: the end of that day. */ owner: (p.owner as string | undefined) ?? null, due: p.due ?? null, /** It was called fixed once, and a later test saw it again. */ back: p.back ?? false, /** Tests since that looked and didn't see it. */ missed: p.missed, missedAt: p.missedAt ?? null,
});
export const list = internalQuery({
  args: { token: v.string(), team: teamArg, host: v.optional(v.string()) },
  handler: async (ctx, { token, team: id, host }) => {
    const { team } = await caller(ctx, token, id, "runs:read");
    // Open ones first, so a long history of fixed problems can't push one that still needs work off the list.
    const of = (state: "open" | "fixed" | "joined", most: number) => ctx.db.query("problems").withIndex("by_state", (q) => (host === undefined ? q.eq("team", team._id).eq("state", state) : q.eq("team", team._id).eq("state", state).eq("host", host))).take(most);
    const open = await of("open", 1000), rows = [...open, ...(open.length < 1000 ? await of("fixed", 1000 - open.length) : [])];
    const same = new Map<string, Doc<"problems">[]>();
    for (const j of await of("joined", 1000)) if (j.into) same.set(j.into, [...(same.get(j.into) ?? []), j]);
    return await withProject(ctx, team._id, rows.sort((a, b) => b.last - a.last).map((p) => shape(p, same.get(p.key))));
  },
});
export const mark = internalMutation({
  args: { token: v.string(), team: teamArg, key: v.string(), fixed: v.boolean() },
  handler: async (ctx, { token, team: id, key, fixed }) => {
    const { team, user } = await caller(ctx, token, id, "runs:write");
    const p = await problemOf(ctx, team._id, key);
    await ctx.db.patch(p._id, fixed ? { state: "fixed", how: "person", by: user?._id, changed: Date.now(), back: undefined } : { state: "open", how: undefined, by: undefined, changed: Date.now() });
    await recount(ctx, team._id, p.host);
    return (await withProject(ctx, team._id, [shape((await ctx.db.get(p._id))!)]))[0]!;
  },
});

/**
 * Says that a problem is the same as another one on its website. It leaves the list, and `into` stands for both: its tests count there, and a later report that
 * sees either is about that one. Nothing of the two is changed, so `separate` puts it back as it was.
 */
export const join = internalMutation({
  args: { token: v.string(), team: teamArg, key: v.string(), into: v.string() }, returns: v.null(),
  handler: async (ctx, { token, team: id, key, into }) => {
    const { team } = await caller(ctx, token, id, "runs:write"), p = await problemOf(ctx, team._id, key), one = await problemOf(ctx, team._id, into);
    if (p._id === one._id) fail("invalid", "Those are one problem already.");
    if (p.host !== one.host) fail("invalid", "Only problems of the same website can be joined.");
    for (const j of await ctx.db.query("problems").withIndex("by_site", (q) => q.eq("team", team._id).eq("host", p.host)).take(500)) if (j.into === p.key) await ctx.db.patch(j._id, { into: one.key });
    await ctx.db.patch(p._id, { state: "joined", into: one.key, was: p.state === "fixed" ? "fixed" : "open" });
    await recount(ctx, team._id, p.host);
    return null;
  },
});
export const separate = internalMutation({
  args: { token: v.string(), team: teamArg, key: v.string() }, returns: v.null(),
  handler: async (ctx, { token, team: id, key }) => {
    const { team } = await caller(ctx, token, id, "runs:write"), p = await ctx.db.query("problems").withIndex("by_key", (q) => q.eq("team", team._id).eq("key", key)).unique();
    if (!p) fail("not_found", "That problem doesn’t exist.");
    if (p.state === "joined") { await ctx.db.patch(p._id, apart(p)); await recount(ctx, team._id, p.host); }
    return null;
  },
});

const YEAR = 366 * 24 * 60 * 60 * 1000;
/**
 * Gives a problem to a teammate, or to nobody, and sets or clears its due date. Members and above; a viewer can't.
 * A new owner hears about it on the bell, unless they gave it to themselves.
 */
export const assign = internalMutation({
  args: { token: v.string(), team: teamArg, key: v.string(), owner: v.optional(v.union(v.string(), v.null())), due: v.optional(v.union(v.number(), v.null())) },
  handler: async (ctx, { token, team: id, key, owner, due }) => {
    const { team, user } = await caller(ctx, token, id, "runs:write");
    const p = await problemOf(ctx, team._id, key);
    const change: Partial<Doc<"problems">> = {};
    if (owner !== undefined) {
      const to = owner === null ? null : ctx.db.normalizeId("users", owner);
      if (to === undefined || (to !== null && !(await membership(ctx, to, team._id)))) fail("invalid", "Choose someone in the team.");
      change.owner = to ?? undefined;
      change.ownedBy = to ? user?._id : undefined;
      if (to && to !== p.owner && user && to !== user._id) {
        const run = await ctx.db.query("runs").withIndex("by_uuid", (q) => q.eq("uuid", p.run)).unique();
        if (run && !run.deletedAt) await ctx.db.insert("notifications", { user: to, team: team._id, kind: "problem", problem: p.key, run: run._id, by: user._id, at: Date.now() });
      }
    }
    if (due !== undefined) {
      if (due !== null && (!Number.isFinite(due) || due < Date.now() - YEAR || due > Date.now() + YEAR)) fail("invalid", "Choose a date within a year.");
      change.due = due ?? undefined;
    }
    await ctx.db.patch(p._id, change);
    return shape((await ctx.db.get(p._id))!);
  },
});
