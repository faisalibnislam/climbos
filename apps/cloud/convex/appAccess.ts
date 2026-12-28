// What an app got with Connect and Allow for audit requests: whether that access still works, and how it ends. Its connection (`intakes`) stays when it does.
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import type { MutationCtx, QueryCtx } from "./_generated/server";
import { atLeast, membership } from "./access";

type Ctx = QueryCtx | MutationCtx;

/** The newest refresh token of a connection that can still be used, whoever it belongs to. */
async function newest(ctx: Ctx, intake: Id<"intakes">) {
  for await (const g of ctx.db.query("oauthGrants").withIndex("by_intake", (q) => q.eq("intake", intake)).order("desc")) if (g.kind === "refresh" && !g.used && g.expiresAt > Date.now()) return g;
  return null;
}
/** The access an app has to its connection now, or null once it ended, ran out, or its person may no longer give it. */
export async function accessOf(ctx: Ctx, intake: Doc<"intakes">) {
  const g = intake.app ? await newest(ctx, intake._id) : null, user = g && (await ctx.db.get(g.user)), m = g && (await membership(ctx, g.user, g.team));
  return g && user && !user.suspended && m && atLeast(m.role, "admin") ? g : null;
}
/** Whether a connection can hand in requests: with its key, or with the access of its app. */
export const connected = async (ctx: Ctx, intake: Doc<"intakes">) => Boolean(intake.key ? await ctx.db.get(intake.key) : await accessOf(ctx, intake));

/** The webhook a connection set for itself. */
export const hookOf = (ctx: Ctx, intake: Id<"intakes">) => ctx.db.query("webhooks").withIndex("by_intake", (q) => q.eq("intake", intake)).first();
export async function dropHook(ctx: MutationCtx, intake: Id<"intakes">) {
  const w = await hookOf(ctx, intake);
  if (w) await ctx.db.delete(w._id);
}

/** Ends every token of one approval. For audit requests the connection's own webhook goes too, unless a newer approval is using it. */
export async function revoke(ctx: MutationCtx, family: string) {
  // Newest first: the tokens that work now go at once, and what is left of a long connection right after.
  const some = await ctx.db.query("oauthGrants").withIndex("by_family", (q) => q.eq("family", family)).order("desc").take(500), intake = some.find((g) => g.intake)?.intake;
  for (const g of some) await ctx.db.delete(g._id);
  if (some.length === 500) await ctx.scheduler.runAfter(0, internal.keys.revokeRest, { family });
  if (intake && !(await newest(ctx, intake))) await dropHook(ctx, intake);
}
/** Ends all access an app has to a connection, and the webhook with it. */
export async function endAccess(ctx: MutationCtx, intake: Id<"intakes">) {
  const families = new Set((await ctx.db.query("oauthGrants").withIndex("by_intake", (q) => q.eq("intake", intake)).order("desc").take(500)).map((g) => g.family));
  for (const family of families) await revoke(ctx, family);
  await dropHook(ctx, intake);
}
/** Someone is no longer an admin of the team, so the apps they let hand in audit requests stop. */
export async function endAccessBy(ctx: MutationCtx, team: Id<"teams">, user: Id<"users">) {
  for (const x of await ctx.db.query("intakes").withIndex("by_team", (q) => q.eq("team", team)).take(100)) if (x.app && (await newest(ctx, x._id))?.user === user) await endAccess(ctx, x._id);
}
