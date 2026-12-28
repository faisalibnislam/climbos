// What a list calls a test: the name a person gave it, else its worst problem in a few words. The report's own headline is a whole sentence, too long for a list.
import { v } from "convex/values";
import { internal } from "./_generated/api";
import { internalMutation, type MutationCtx, type QueryCtx } from "./_generated/server";
import type { Doc } from "./_generated/dataModel";
import { bodyOf } from "./bodies";
import { cut } from "./cut";

/** The most characters of a name. */
export const NAME = 80;
/** One line, without the spaces around and between its words that say nothing. */
export const tidyName = (s: string) => cut(s.replace(/\s+/g, " ").trim(), NAME).trim();
const RANK = ["critical", "high", "medium", "low"];
const rank = (s?: string) => { const n = RANK.indexOf(s ?? ""); return n < 0 ? RANK.length : n; };
/** A report's problems, the worst first, and of those the one most people hit. */
export const worstOf = <T extends { severity?: string; visitors?: unknown[] }>(found: T[]): T[] => [...found].sort((a, b) => rank(a.severity) - rank(b.severity) || (b.visitors?.length ?? 0) - (a.visitors?.length ?? 0));
/** A finished report's worst problem, the one most people hit first. Undefined without one, or when the report can't be read. */
export function shortOf(body: string): string | undefined {
  try {
    const found = (JSON.parse(body) as { analysis?: { findings?: { title?: unknown; severity?: string; visitors?: unknown[] }[] } }).analysis?.findings ?? [];
    const worst = worstOf(found.filter((f) => typeof f.title === "string" && f.title.trim()))[0];
    return worst ? tidyName(worst.title as string) : undefined;
  } catch { return undefined; }
}
/** The most problems a short result names. */
const MOST_TOP = 3;
/** A finished report in a few numbers, for programs that list tests: how many problems of each kind, and the worst by name. Undefined without a report, or when it can't be read. */
export function foundOf(body: string): Doc<"runs">["found"] {
  try {
    const found = (JSON.parse(body) as { analysis?: { findings?: { title?: unknown; severity?: string; visitors?: unknown[] }[] } }).analysis?.findings;
    if (!found) return undefined;
    const many = (kind: string) => found.filter((f) => f.severity === kind).length;
    return {
      critical: many("critical"), high: many("high"), medium: many("medium"), low: many("low"),
      top: worstOf(found.filter((f) => typeof f.title === "string" && f.title.trim() && rank(f.severity) < RANK.length)).slice(0, MOST_TOP).map((f) => ({ title: tidyName(f.title as string), severity: f.severity as Severity })),
    };
  } catch { return undefined; }
}
type Severity = NonNullable<Doc<"runs">["found"]>["top"][number]["severity"];
/** What lists say of a report that has just been written. */
export const listedNow = async (ctx: MutationCtx, run: Doc<"runs">, body?: string) => { try { const b = body ?? (await bodyOf(ctx, run)); return { short: shortOf(b), found: foundOf(b) }; } catch { return { short: undefined, found: undefined }; } };

/**
 * The words of a report as they may leave the team beside its link: in a client's email, on a client page, in a webhook. None of a shelf with real rivals, nor of a battle whose link hides its competitors' names:
 * they can name those businesses, and only the report itself is cleaned of them. Why a test failed names nobody.
 */
export async function outside(ctx: QueryCtx, run: Doc<"runs">): Promise<{ headline: string | null; short: string | null }> {
  const hides = run.status === "finished" && (run.rivals || (run.battle && (await ctx.db.query("shares").withIndex("by_run", (q) => q.eq("run", run._id)).take(20)).some((s) => !s.study && s.hidesNames)));
  return hides ? { headline: null, short: null } : { headline: run.headline ?? null, short: run.short ?? null };
}

/** Gives the reports from before their short names. Run once by hand; it can run again. */
export const shorten = internalMutation({
  args: { cursor: v.union(v.string(), v.null()), size: v.optional(v.number()) },
  handler: async (ctx, { cursor, size }) => {
    // A report can be 0.7 MB and more, and one function may read 16.
    const page = await ctx.db.query("runs").paginate({ cursor, numItems: size ?? 5 });
    for (const run of page.page) if (run.status === "finished" && !run.deletedAt && run.short === undefined) { const { short } = await listedNow(ctx, run); if (short) await ctx.db.patch(run._id, { short }); }
    if (!page.isDone) await ctx.scheduler.runAfter(0, internal.names.shorten, { cursor: page.continueCursor, size });
  },
});
