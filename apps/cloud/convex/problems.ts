// What each website's tests found, followed from test to test. A test that doesn't see a problem proves little,
// so only a person or a measurement can call it fixed.
import { cut } from "./cut";
import { v } from "convex/values";
import type { Doc } from "./_generated/dataModel";
import { internalMutation, internalQuery, type MutationCtx } from "./_generated/server";
import { caller, membership } from "./access";
import { bodyOf } from "./bodies";
import { fail } from "./lib";
import { sameAudience } from "./same";

const teamArg = v.union(v.id("teams"), v.null());
type Found = { id: string; title: string; area: string; severity: string; recommendation: string; visitors: string[]; problem?: string; check?: string };
type Body = { id: string; analysis?: { findings: Found[]; earlier?: { title: string; stillPresent: boolean }[] }; audit?: { checks: { id: string; result: string }[] }; setup?: { condition?: string } };

/** Called once, when a report is finished. */
export async function note(ctx: MutationCtx, run: Doc<"runs">) {
  // Problems are the website's. A page or another subject's findings stay in its own report for now.
  // A watched site isn't the team's to fix, so its problems stay in its reports too.
  if (run.kind === "quick" || run.relation || run.subject || run.watch) return;
  let body: Body;
  try { body = JSON.parse(await bodyOf(ctx, run)) as Body; } catch { return; }
  if (!body.analysis || body.setup?.condition) return;
  const known = await ctx.db.query("problems").withIndex("by_site", (q) => q.eq("team", run.team).eq("host", run.host)).take(500), now = new Set<string>();
  for (const f of body.analysis.findings) {
    const key = f.problem ?? `${body.id}/${f.id}`, old = known.find((p) => p.key === key);
    if (now.has(key)) continue;
    now.add(key);
    const seen = { title: cut(f.title, 300), area: f.area, severity: f.severity, fix: cut(f.recommendation, 2000), last: run.date, run: run.uuid, finding: f.id, check: f.check, missed: 0, audience: run.audience?.set };
    // One that was called fixed and is back is open again, and says so.
    if (old) await ctx.db.patch(old._id, { ...seen, times: old.times + 1, state: "open", back: old.state === "fixed" ? true : old.back, ...(old.state === "fixed" ? { by: undefined, how: undefined } : {}) });
    else if (known.length + now.size <= 500) await ctx.db.insert("problems", { team: run.team, host: run.host, key, first: run.date, times: 1, state: "open", ...seen });
  }
  const gone = new Set(body.analysis.earlier?.filter((e) => !e.stillPresent).map((e) => e.title));
  for (const p of known) {
    if (now.has(p.key) || p.state === "fixed" || (run.retest !== undefined && run.retest !== p.key)) continue;
    if (p.check && body.audit?.checks.find((c) => c.id === p.check)?.result === "pass") await ctx.db.patch(p._id, { state: "fixed", how: "measured", changed: run.date });
    // Only a test compared with the same audience's report can say it no longer saw a problem (see same.ts).
    else if (gone.has(p.title) && (sameAudience(p.audience, run.audience?.set) || (p.audience === undefined && !run.study))) await ctx.db.patch(p._id, { missed: p.missed + 1, missedAt: run.date });
  }
}

const shape = (p: Doc<"problems">) => ({
  key: p.key, host: p.host, title: p.title, area: p.area, severity: p.severity, fix: p.fix, first: p.first, last: p.last, times: p.times, run: p.run, finding: p.finding, measured: p.check !== undefined,
  state: p.state, how: p.how ?? null, changed: p.changed ?? null, /** Who is fixing it and by when: the end of that day. */ owner: (p.owner as string | undefined) ?? null, due: p.due ?? null, /** It was called fixed once, and a later test saw it again. */ back: p.back ?? false, /** Tests since that looked and didn't see it. */ missed: p.missed, missedAt: p.missedAt ?? null,
});
export const list = internalQuery({
  args: { token: v.string(), team: teamArg, host: v.optional(v.string()) },
  handler: async (ctx, { token, team: id, host }) => {
    const { team } = await caller(ctx, token, id, "runs:read");
    // Open ones first, so a long history of fixed problems can't push one that still needs work off the list.
    const of = (state: "open" | "fixed", most: number) => ctx.db.query("problems").withIndex("by_state", (q) => (host === undefined ? q.eq("team", team._id).eq("state", state) : q.eq("team", team._id).eq("state", state).eq("host", host))).take(most);
    const open = await of("open", 1000), rows = [...open, ...(open.length < 1000 ? await of("fixed", 1000 - open.length) : [])];
    return rows.sort((a, b) => b.last - a.last).map(shape);
  },
});
export const mark = internalMutation({
  args: { token: v.string(), team: teamArg, key: v.string(), fixed: v.boolean() },
  handler: async (ctx, { token, team: id, key, fixed }) => {
    const { team, user } = await caller(ctx, token, id, "runs:write");
    const p = await ctx.db.query("problems").withIndex("by_key", (q) => q.eq("team", team._id).eq("key", key)).unique();
    if (!p) fail("not_found", "That problem doesn’t exist.");
    await ctx.db.patch(p._id, fixed ? { state: "fixed", how: "person", by: user?._id, changed: Date.now(), back: undefined } : { state: "open", how: undefined, by: undefined, changed: Date.now() });
    return shape((await ctx.db.get(p._id))!);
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
    const p = await ctx.db.query("problems").withIndex("by_key", (q) => q.eq("team", team._id).eq("key", key)).unique();
    if (!p) fail("not_found", "That problem doesn’t exist.");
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
