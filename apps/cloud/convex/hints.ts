// Suggested audiences for New test: what was suggested for a website or project, and the team's own line about its customers.
import { v } from "convex/values";
import type { Id } from "./_generated/dataModel";
import { internalMutation, internalQuery, type MutationCtx, type QueryCtx } from "./_generated/server";
import { member } from "./access";
import { budget, some } from "./bodies";
import { fail } from "./lib";
import { norm } from "./projects";
import { sameSubject } from "./same";

const ABOUT = 300, BODY = 8000, MARK = 100;
const rowOf = (ctx: QueryCtx, team: Id<"teams">, host: string, type: string) => ctx.db.query("hints").withIndex("by_team_host", (q) => q.eq("team", team).eq("host", host).eq("type", type)).unique();
const where = { token: v.string(), team: v.id("teams"), host: v.string(), type: v.string() };
const placeOf = (args: { host: string; type: string }) => { const host = norm(args.host); if (!host || host.length > 253 || !/^[a-zA-Z]{1,40}$/.test(args.type)) fail("invalid", "Choose a website first."); return host; };

/** What is known already, and which groups have tested it: how often, and when last. */
export const get = internalQuery({
  args: where,
  handler: async (ctx, args) => {
    const { team } = await member(ctx, args.token, args.team), host = placeOf(args), row = await rowOf(ctx, team._id, host, args.type);
    const runs = await some(budget(3_000_000), ctx.db.query("runs").withIndex("by_team_host", (q) => q.eq("team", team._id).eq("host", host).eq("deletedAt", undefined)).order("desc"), 100), tested: Record<string, { times: number; last: number }> = {};
    for (const r of runs) if (r.status === "finished" && r.audience && !r.side && !r.asked && sameSubject(r.subject, args.type === "website" ? null : args.type)) { const t = (tested[r.audience.set] ??= { times: 0, last: r.date }); t.times++; }
    return { about: row?.about ?? "", body: row?.body ?? null, mark: row?.mark ?? null, tested };
  },
});

/** Keeps a suggestion, the team's line, or both. An empty line clears it. */
export const keep = internalMutation({
  args: { ...where, about: v.optional(v.string()), body: v.optional(v.string()), mark: v.optional(v.string()) },
  handler: async (ctx, args) => {
    const { team } = await member(ctx, args.token, args.team), host = placeOf(args), about = args.about?.trim().replace(/\s+/g, " ");
    if (about !== undefined && about.length > ABOUT) fail("invalid", `Keep it under ${ABOUT} characters.`);
    if ((args.body?.length ?? 0) > BODY || (args.mark?.length ?? 0) > MARK) fail("invalid", "That suggestion is too long to keep.");
    const row = await rowOf(ctx, team._id, host, args.type), change = { ...(about === undefined ? {} : { about: about || undefined }), ...(args.body === undefined ? {} : { body: args.body }), ...(args.mark === undefined ? {} : { mark: args.mark }), updatedAt: Date.now() };
    if (row) await ctx.db.patch(row._id, change); else await ctx.db.insert("hints", { team: team._id, host, type: args.type, ...change });
  },
});

/** Goes with the website when it is deleted. */
export async function dropHints(ctx: MutationCtx, team: Id<"teams">, host: string) {
  for (const h of await ctx.db.query("hints").withIndex("by_team_host", (q) => q.eq("team", team).eq("host", host)).take(50)) await ctx.db.delete(h._id);
}
