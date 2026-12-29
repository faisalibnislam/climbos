// What a report's Overview and Compare need beyond the test itself: the site's grade over time, what the team changed on it and when,
// and how its grade stands against the team's other sites. Anyone in the team reads; members and above write notes.
import { v } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import { internalMutation, internalQuery, type MutationCtx, type QueryCtx } from "./_generated/server";
import { atLeast, member } from "./access";
import { budget, some } from "./bodies";
import { fail } from "./lib";
import { norm } from "./projects";
import { counted, sameScale, sameSubject } from "./same";
import { calledAll } from "./named";

const MOST_NOTES = 200;
const NOTE_LENGTH = 200;
/** Grades a site's line shows. With more, the answer says there are older ones. */
const MOST_HISTORY = 40;

/**
 * The site's graded full tests, oldest first. With an audience, that audience's tests and those from before audiences were recorded.
 * Only the website's own: a test of it as a portfolio or a fundraiser stands with those like it. With `subject`, such as "page", it is the line of tests that led to `of`, each started again from the one before.
 */
export async function historyOf(ctx: QueryCtx, team: Id<"teams">, host: string, audience?: string, subject?: string, room = budget(6_000_000), of?: string, /** Only grades on this scale. */ scale?: number) {
  const rows = await some(room, ctx.db.query("runs").withIndex("by_team_host", (q) => q.eq("team", team).eq("host", host).eq("deletedAt", undefined)).order("desc"), 200);
  const line = new Set<string>();
  for (let at = subject ? rows.find((r) => r.uuid === of) : undefined; at && !line.has(at.uuid); at = rows.find((r) => r.uuid === at!.again)) line.add(at.uuid);
  const found = rows.filter((r) => counted(r) && sameSubject(r.subject, subject) && (subject ? line.has(r.uuid) : (r.siteAs ?? null) === (rows.find((x) => x.uuid === of)?.siteAs ?? null) && !r.copy === !rows.find((x) => x.uuid === of)?.copy) && (!audience || !r.audience || r.audience.set === audience));
  const on = scale === undefined ? found : found.filter((r) => sameScale(r, { scale }));
  if (on.length > MOST_HISTORY) room.more = true;
  return { rescaled: on.length < found.length, points: on.slice(0, MOST_HISTORY).reverse()
    .map((r) => ({ uuid: r.uuid, date: r.date, score: r.score!, audience: r.audience?.name ?? null })) };
}
/** The newest grade of each of the team's other sites, from tests of the same subject. A competitor it watches isn't one of them. */
export async function othersOf(ctx: QueryCtx, team: Id<"teams">, host: string, subject?: string, room = budget(6_000_000), scale?: number) {
  const recent = await some(room, ctx.db.query("runs").withIndex("by_team_date", (q) => q.eq("team", team).eq("deletedAt", undefined)).order("desc"), 300), seen = new Map<string, number>();
  for (const r of recent) { const h = norm(r.host); if (h !== host && !r.watch && !r.asked && !r.siteAs && !r.copy && counted(r) && sameSubject(r.subject, subject) && (scale === undefined || sameScale(r, { scale })) && !seen.has(h)) seen.set(h, r.score!); }
  const called = await calledAll(ctx, team, seen.keys());
  return [...seen].map(([h, grade]) => ({ host: called(h), grade }));
}
async function notesOf(ctx: QueryCtx, team: Id<"teams">, host: string, user: Id<"users">) {
  const rows = await ctx.db.query("notes").withIndex("by_team_host", (q) => q.eq("team", team).eq("host", host)).take(MOST_NOTES);
  return await Promise.all(rows.map(async (n) => ({ id: n._id, at: n.at, text: n.text, by: n.by ? ((await ctx.db.get(n.by))?.name ?? "") : "", mine: n.by === user })));
}

export const site = internalQuery({
  args: { token: v.string(), team: v.id("teams"), host: v.string(), audience: v.optional(v.string()), /** A page or other subject's type; the website when left out. */ subject: v.optional(v.string()), /** With `subject`: the test whose earlier versions are asked for. */ of: v.optional(v.string()), /** The scale of the report they stand beside (`scale` of a test). Without it, all of them. */ scale: v.optional(v.number()) },
  handler: async (ctx, args) => {
    const { team, user } = await member(ctx, args.token, args.team, "viewer"), host = norm(args.host);
    const own = budget(6_000_000), all = budget(6_000_000);
    const line = await historyOf(ctx, team._id, host, args.audience, args.subject, own, args.of, args.scale);
    return { history: line.points, /** Some full tests were graded on the other scale and aren't among them. */ rescaled: line.rescaled, notes: await notesOf(ctx, team._id, host, user._id), others: await othersOf(ctx, team._id, host, args.subject, all, args.scale), /** There are older tests of this site, or of the others, than these come from. */ more: own.more, othersMore: all.more };
  },
});

export const addNote = internalMutation({
  args: { token: v.string(), team: v.id("teams"), host: v.string(), at: v.number(), text: v.string() },
  handler: async (ctx, args) => {
    const { team, user } = await member(ctx, args.token, args.team), host = norm(args.host), text = args.text.trim().replace(/\s+/g, " ");
    if (!host || host.length > 253) fail("invalid", "Choose a website first.");
    if (!text) fail("invalid", "Say what changed.");
    if (text.length > NOTE_LENGTH) fail("invalid", `Keep it under ${NOTE_LENGTH} characters.`);
    if (!Number.isFinite(args.at) || args.at > Date.now() + 86_400_000 || args.at < Date.UTC(2000, 0, 1)) fail("invalid", "Choose a date up to today.");
    if ((await ctx.db.query("notes").withIndex("by_team_host", (q) => q.eq("team", team._id).eq("host", host)).take(MOST_NOTES)).length >= MOST_NOTES) fail("invalid", `A website keeps up to ${MOST_NOTES} notes. Remove an old one first.`);
    return await ctx.db.insert("notes", { team: team._id, host, at: args.at, text, by: user._id, createdAt: Date.now() });
  },
});

/** They go with the website when it is deleted. */
export async function dropNotes(ctx: MutationCtx, team: Id<"teams">, host: string) { for (const n of await ctx.db.query("notes").withIndex("by_team_host", (q) => q.eq("team", team).eq("host", host)).take(MOST_NOTES)) await ctx.db.delete(n._id); }
/** Whether someone else wrote one about this website. */
export const othersNote = async (ctx: QueryCtx, team: Id<"teams">, host: string, me: Id<"users">) => (await ctx.db.query("notes").withIndex("by_team_host", (q) => q.eq("team", team).eq("host", host)).take(MOST_NOTES)).some((n) => n.by !== me);
/** Its author or an admin removes a note. */
export const removeNote = internalMutation({
  args: { token: v.string(), team: v.id("teams"), id: v.string() },
  handler: async (ctx, args) => {
    const { team, user, role } = await member(ctx, args.token, args.team), id = ctx.db.normalizeId("notes", args.id), note = id && (await ctx.db.get(id));
    if (!note || note.team !== team._id) fail("not_found", "That note is gone.");
    if (note.by !== user._id && !atLeast(role, "admin")) fail("forbidden", "Only whoever wrote it, or an admin, can remove a note.");
    await ctx.db.delete(note._id);
  },
});
