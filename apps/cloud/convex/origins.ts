// Which ad or email a test was filled from, so its real numbers can be fetched later. Never on the test itself: no report, export or share reads it.
import { v } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { internalMutation, internalQuery, type MutationCtx, type QueryCtx } from "./_generated/server";
import { atLeast, member } from "./access";
import { alive, available } from "./connections";
import { fail } from "./lib";
import { origin } from "./providers";

const args = { token: v.string(), team: v.id("teams"), uuid: v.string() };
/** Rows deleted in one step. The rest follow. */
export const AT_ONCE = 500;

async function runOf(ctx: QueryCtx, team: Id<"teams">, uuid: string): Promise<Doc<"runs">> {
  const run = await ctx.db.query("runs").withIndex("by_uuid", (q) => q.eq("uuid", uuid)).unique();
  return run && run.team === team && !run.deletedAt ? run : fail("not_found", "That report doesn’t exist.");
}
const ofRun = (ctx: QueryCtx, run: Id<"runs">) => ctx.db.query("origins").withIndex("by_run", (q) => q.eq("run", run)).first();
/** Whether a person in the team could ask through this connection now, as `use` in connections.ts decides it. */
const usable = async (ctx: QueryCtx, row: Doc<"connections"> | null, team: Id<"teams">, user: Id<"users">) => row !== null && row.team === team && (row.provider !== "gmail" || row.user === user) && alive(row) && (await available(ctx, row.provider));

/** Written when a test starts from an import. The connection must be one the person could use, or it is as if it weren't there: the answer never tells of a colleague's mailbox. */
export const remember = internalMutation({
  args: { ...args, origin }, returns: v.null(),
  handler: async (ctx, a) => {
    const { team, user } = await member(ctx, a.token, a.team), run = await runOf(ctx, team._id, a.uuid), { provider, account, via, item } = a.origin;
    const connection = ctx.db.normalizeId("connections", a.origin.connection), row = connection && (await ctx.db.get(connection));
    if (!connection || row?.provider !== provider || !(await usable(ctx, row, team._id, user._id))) return fail("not_found", "That connection isn’t available.");
    // Every provider writes its ids like this. Meta may leave an ad's account out.
    if (![account || "-", via ?? "-", item].every((x) => /^[\w.@=+-]{1,200}$/.test(x))) fail("invalid", "That isn’t an ad or an email climbOS can read.");
    await forgetOrigins(ctx, { run: run._id });
    await ctx.db.insert("origins", { team: team._id, run: run._id, provider, connection, account, ...(via === undefined ? {} : { via }), item, by: user._id, at: Date.now() });
    return null;
  },
});

/** Where a test came from, for fetching its numbers. The ids are there only for someone who can use them. Null when there is nothing the person may know of. */
export const of = internalQuery({
  args, returns: v.union(v.null(), v.object({ ...origin.fields, usable: v.boolean() })),
  handler: async (ctx, a) => {
    const { team, user, role } = await member(ctx, a.token, a.team, "viewer"), run = await runOf(ctx, team._id, a.uuid);
    // A Viewer is told nothing of connected accounts.
    if (role === "viewer") return null;
    const o = await ofRun(ctx, run._id), row = o && (await ctx.db.get(o.connection));
    if (!o || !row || (row.provider === "gmail" && row.user !== user._id && !atLeast(role, "admin"))) return null;
    if (!(await usable(ctx, row, team._id, user._id))) return { provider: o.provider, connection: "", account: "", item: "", usable: false };
    return { provider: o.provider, connection: o.connection, account: o.account, ...(o.via === undefined ? {} : { via: o.via }), item: o.item, usable: true };
  },
});

type Whose = { run: Id<"runs"> } | { connection: Id<"connections"> } | { team: Id<"teams"> };
/** Forgets where tests came from, when a test, a connection or a team goes. */
export async function forgetOrigins(ctx: MutationCtx, whose: Whose): Promise<void> {
  const all = ctx.db.query("origins"), rows = await ("run" in whose ? all.withIndex("by_run", (q) => q.eq("run", whose.run)) : "connection" in whose ? all.withIndex("by_connection", (q) => q.eq("connection", whose.connection)) : all.withIndex("by_team", (q) => q.eq("team", whose.team))).take(AT_ONCE);
  for (const o of rows) await ctx.db.delete(o._id);
  if (rows.length === AT_ONCE) await ctx.scheduler.runAfter(0, internal.origins.rest, { whose });
}
export const rest = internalMutation({
  args: { whose: v.union(v.object({ run: v.id("runs") }), v.object({ connection: v.id("connections") }), v.object({ team: v.id("teams") })) }, returns: v.null(),
  handler: async (ctx, { whose }) => { await forgetOrigins(ctx, whose); return null; },
});
