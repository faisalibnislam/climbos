// An audience test ends with its last test: once every audience's test is deleted, the study is deleted too,
// so lists, the site's grade and its combined link no longer show it. Kept apart from studies.ts, which teams.ts can't import.
// Its discussion belongs to the study, not to one test: the threads sit on its first remaining test, and move on when that test goes.
import type { Doc } from "./_generated/dataModel";
import type { MutationCtx, QueryCtx } from "./_generated/server";
import { MOST_AUDIENCES } from "./audiences";

/** The test a study's threads sit on: its first remaining test, in the study's order. */
export async function hostOf(ctx: QueryCtx | MutationCtx, s: Doc<"studies">) {
  const rows = (await ctx.db.query("runs").withIndex("by_study", (q) => q.eq("study", s.uuid)).take(MOST_AUDIENCES * 2)).filter((r) => !r.deletedAt);
  return s.audiences.map((a) => rows.find((r) => r.uuid === a.run)).find((r) => r) ?? rows[0] ?? null;
}

/**
 * Moves every thread of a live study, with its comments and news, onto the study's first remaining test.
 * Two threads on the same spot (made while an earlier test was gone) become one. Does nothing once the study has ended.
 */
export async function keepStudyTalk(ctx: MutationCtx, study: string | undefined) {
  if (!study) return;
  const s = await ctx.db.query("studies").withIndex("by_uuid", (q) => q.eq("uuid", study)).unique();
  if (!s || s.deletedAt) return;
  const host = await hostOf(ctx, s);
  if (!host) return;
  const threads = await ctx.db.query("threads").withIndex("by_study", (q) => q.eq("study", study)).take(500);
  const kept = new Map<string, Doc<"threads">>();
  for (const t of threads) if (t.run === host._id && t.spot !== "text" && !kept.has(t.spot)) kept.set(t.spot, t);
  for (const t of threads) {
    if (t.run === host._id) continue;
    const into = t.spot === "text" ? undefined : kept.get(t.spot), target = into?._id ?? t._id;
    for (const c of await ctx.db.query("comments").withIndex("by_thread", (q) => q.eq("thread", t._id)).take(2000)) await ctx.db.patch(c._id, { run: host._id, thread: target });
    for (const n of await ctx.db.query("notifications").withIndex("by_thread", (q) => q.eq("thread", t._id)).take(2000)) await ctx.db.patch(n._id, { run: host._id, thread: target });
    if (into) {
      await ctx.db.patch(into._id, { updatedAt: Math.max(into.updatedAt, t.updatedAt), createdAt: Math.min(into.createdAt, t.createdAt) });
      await ctx.db.delete(t._id);
    } else {
      await ctx.db.patch(t._id, { run: host._id });
      if (t.spot !== "text") kept.set(t.spot, { ...t, run: host._id });
    }
  }
}

/** Call after a test of a study was deleted, and before one is erased. */
export async function endIfEmpty(ctx: MutationCtx, study: string | undefined) {
  if (!study) return;
  const s = await ctx.db.query("studies").withIndex("by_uuid", (q) => q.eq("uuid", study)).unique();
  if (!s || s.deletedAt) return;
  const left = (await ctx.db.query("runs").withIndex("by_study", (q) => q.eq("study", study)).take(MOST_AUDIENCES * 2)).filter((r) => !r.deletedAt);
  if (left.length) return await keepStudyTalk(ctx, study);
  // The study ends here. Its threads stay on its last tests and go when those are erased.
  await ctx.db.patch(s._id, { deletedAt: Date.now() });
  for (const x of await ctx.db.query("shares").withIndex("by_study", (q) => q.eq("study", study)).take(20)) await ctx.db.delete(x._id);
}
