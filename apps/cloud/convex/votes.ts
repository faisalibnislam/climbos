// "Was this useful?" on a finding. Anyone in the team votes, Viewers too. Only the finding's area and the counts are ever used elsewhere.
import { v } from "convex/values";
import type { Id } from "./_generated/dataModel";
import { internalMutation, internalQuery, type MutationCtx, type QueryCtx } from "./_generated/server";
import { member } from "./access";
import { bodyOf } from "./bodies";
import { DAY, fail } from "./lib";

type Body = { analysis?: { findings?: { id: string; area: string }[]; unsure?: { id: string; area: string }[] } };
const MOST = 500;
const ENOUGH = 5, SPAN = 180 * DAY, AREAS = 9;
/** What a team found useful, by finding area: the newest 500 votes of the last 180 days, areas with 5 or more votes, most votes first. Counts only. */
export type Leaning = { area: string; useful: number; notUseful: number };

/** Vote, change the vote, or take it back (null). One row per person and finding. */
export const set = internalMutation({
  args: { token: v.string(), team: v.id("teams"), uuid: v.string(), finding: v.string(), useful: v.union(v.boolean(), v.null()) },
  returns: v.null(),
  handler: async (ctx, args) => {
    const { team, user } = await member(ctx, args.token, args.team, "viewer");
    const run = await ctx.db.query("runs").withIndex("by_uuid", (q) => q.eq("uuid", args.uuid)).unique();
    if (!run || run.team !== team._id || run.deletedAt) fail("not_found", "That report doesn’t exist.");
    let body: Body = {};
    try { body = JSON.parse(await bodyOf(ctx, run)) as Body; } catch { /* a report that can't be read has no findings */ }
    const found = [...(body.analysis?.findings ?? []), ...(body.analysis?.unsure ?? [])].find((f) => f.id === args.finding);
    if (!found) fail("not_found", "That finding isn’t in this report.");
    const old = await ctx.db.query("findingVotes").withIndex("by_run", (q) => q.eq("run", run._id).eq("by", user._id).eq("finding", args.finding)).unique();
    if (args.useful === null) { if (old) await ctx.db.delete(old._id); return null; }
    if (old) await ctx.db.patch(old._id, { useful: args.useful, area: found.area, at: Date.now() });
    else await ctx.db.insert("findingVotes", { team: team._id, run: run._id, finding: args.finding, area: found.area, useful: args.useful, by: user._id, at: Date.now() });
    return null;
  },
});

/** The caller's own votes on a report, by finding. */
export const mine = internalQuery({
  args: { token: v.string(), team: v.id("teams"), uuid: v.string() },
  returns: v.record(v.string(), v.boolean()),
  handler: async (ctx, args) => {
    const { team, user } = await member(ctx, args.token, args.team, "viewer");
    const run = await ctx.db.query("runs").withIndex("by_uuid", (q) => q.eq("uuid", args.uuid)).unique();
    if (!run || run.team !== team._id || run.deletedAt) fail("not_found", "That report doesn’t exist.");
    const rows = await ctx.db.query("findingVotes").withIndex("by_run", (q) => q.eq("run", run._id).eq("by", user._id)).take(MOST);
    return Object.fromEntries(rows.map((r) => [r.finding, r.useful]));
  },
});

/** The areas this team has voted on enough for the report writer to hear. No names and no finding text. */
export async function leaningsOf(ctx: QueryCtx | MutationCtx, team: Id<"teams">): Promise<Leaning[]> {
  const rows = await ctx.db.query("findingVotes").withIndex("by_team", (q) => q.eq("team", team).gte("at", Date.now() - SPAN)).order("desc").take(MOST);
  const by = new Map<string, Leaning>(), voters = new Map<string, Set<string>>();
  for (const r of rows) {
    (voters.get(r.area) ?? voters.set(r.area, new Set()).get(r.area)!).add(r.by);
    const l = by.get(r.area) ?? { area: r.area, useful: 0, notUseful: 0 };
    if (r.useful) l.useful++; else l.notUseful++;
    by.set(r.area, l);
  }
  // One person alone can't set a team's leaning, unless the team is one person.
  const people = (await ctx.db.query("members").withIndex("by_team", (q) => q.eq("team", team)).take(2)).length, need = people >= 2 ? 2 : 1;
  return [...by.values()].filter((l) => l.useful + l.notUseful >= ENOUGH && voters.get(l.area)!.size >= need).sort((a, b) => b.useful + b.notUseful - (a.useful + a.notUseful) || a.area.localeCompare(b.area)).slice(0, AREAS);
}
