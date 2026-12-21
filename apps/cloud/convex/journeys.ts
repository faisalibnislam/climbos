// An ad-to-page test: side 0 is a search ad, side 1 its landing page. The page waits until the ad side says who clicked.
// Only types come from Convex here, so the web app reads the sentences too.
import type { Doc } from "./_generated/dataModel";
import type { QueryCtx } from "./_generated/server";

/** Where a searcher is after clicking the ad under test. */
export const AD_CLICK = "/ad/own";
/** What the page side says when it ends without being played. */
export const NOBODY = "Nobody clicked the ad, so nobody reached the page.";
export const AD_UNFINISHED = "The ad test didn’t finish, so the page wasn’t tested.";
/** The most visits one test stores: 50 people and 3 who confirm. */
const MOST_VISITS = 53;

type Stored = { status?: object | null; interview?: unknown; steps?: { url?: unknown }[] } | null;
const onAd = (url: unknown) => { try { const path = new URL(String(url)).pathname; return path === AD_CLICK || path.startsWith(`${AD_CLICK}/`); } catch { return false; } };
/** How many people clicked the ad. Someone counts once they finished and answered the questions, as in the engine's `isComplete`. */
export function clickers(visits: { body: string }[]): number {
  return visits.filter(({ body }) => {
    try {
      const v = JSON.parse(body) as Stored;
      return Boolean(v?.status && "finished" in v.status && v.interview != null && v.steps?.some((s) => onAd(s.url)));
    } catch { return false; }
  }).length;
}

/**
 * What a page side does now: wait for its ad side, end with a sentence, or play for the people who clicked.
 * Null for every other test. An ad side is looked up by the pair's id, which is its own uuid.
 */
export async function journey(ctx: Pick<QueryCtx, "db">, run: Doc<"runs">): Promise<null | "wait" | { end: string } | { ad: { body: string; visits: string[] }; clicked: number }> {
  if (run.relation !== "adToPage" || run.side !== 1) return null;
  const ad = run.pair ? await ctx.db.query("runs").withIndex("by_uuid", (q) => q.eq("uuid", run.pair!)).unique() : null;
  // A deleted test can still say it is queued or running, so this comes before its status.
  if (!ad || ad.deletedAt || ad.team !== run.team) return { end: AD_UNFINISHED };
  if (["queued", "running", "paused"].includes(ad.status)) return "wait";
  if (ad.status !== "finished") return { end: AD_UNFINISHED };
  const visits = await ctx.db.query("visits").withIndex("by_run", (q) => q.eq("run", ad._id)).take(MOST_VISITS), clicked = clickers(visits);
  return clicked ? { ad: { body: ad.body, visits: visits.map((x) => x.body) }, clicked } : { end: NOBODY };
}
