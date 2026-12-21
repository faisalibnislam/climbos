// An audience test ends with its last test: once every audience's test is deleted, the study is deleted too,
// so lists, the site's grade and its combined link no longer show it. Kept apart from studies.ts, which teams.ts can't import.
import type { MutationCtx } from "./_generated/server";
import { MOST_AUDIENCES } from "./audiences";

/** Call after a test of a study was deleted or erased. */
export async function endIfEmpty(ctx: MutationCtx, study: string | undefined) {
  if (!study) return;
  const s = await ctx.db.query("studies").withIndex("by_uuid", (q) => q.eq("uuid", study)).unique();
  if (!s || s.deletedAt) return;
  const left = (await ctx.db.query("runs").withIndex("by_study", (q) => q.eq("study", study)).take(MOST_AUDIENCES * 2)).filter((r) => !r.deletedAt);
  if (left.length) return;
  await ctx.db.patch(s._id, { deletedAt: Date.now() });
  for (const x of await ctx.db.query("shares").withIndex("by_study", (q) => q.eq("study", study)).take(20)) await ctx.db.delete(x._id);
}
