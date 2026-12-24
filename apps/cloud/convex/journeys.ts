// An ad-to-page test: side 0 is a search ad, side 1 its landing page. The page waits until the ad side says who clicked.
// A campaign: side 0 is a search ad or a social ad, side 1 its landing page, side 2 an email sequence, which waits until the page side says who went on.
// Only types come from Convex here, so the web app reads the sentences too.
import type { Doc } from "./_generated/dataModel";
import type { QueryCtx } from "./_generated/server";

/** Where someone is after clicking the ad under test, in a results page and in a feed alike. */
export const AD_CLICK = "/ad/own";
/** What the page side says when it ends without being played. */
export const NOBODY = "Nobody clicked the ad, so nobody reached the page.";
export const AD_UNFINISHED = "The ad test didn’t finish, so the page wasn’t tested.";
/** And when it ends partly played. */
export const AD_DELETED = "The ad test was deleted, so the page test stopped early.";
export const PAGE_LOST = "The page test broke off four times, so it was stopped. Start it again to test the page.";
/** The same for a campaign’s emails. */
export const NOBODY_SIGNED = "Nobody signed up on the page, so nobody got the emails.";
/** The emails, when the page was never reached. */
export const NOBODY_CAME = "Nobody clicked the ad, so nobody got the emails.";
export const PAGE_UNFINISHED = "The page test didn’t finish, so the emails weren’t tested.";
export const PAGE_DELETED = "The page test was deleted, so the email test stopped early.";
export const EMAILS_LOST = "The email test broke off four times, so it was stopped. Start it again to test the emails.";
/** The most visits one test stores: 50 people and 3 who confirm. */
const MOST_VISITS = 53;

type Stored = { status?: object | null; interview?: unknown; reachedAt?: number | null; steps?: { url?: unknown; stoppedAt?: unknown }[] } | null;
const onAd = (url: unknown) => { try { const path = new URL(String(url)).pathname; return path === AD_CLICK || (path.startsWith(`${AD_CLICK}/`) && !path.startsWith(`${AD_CLICK}/site/`)); } catch { return false; } };
/** How many people clicked the ad. Someone counts once they finished and answered the questions, as in the engine's `isComplete`. */
export function clickers(visits: { body: string }[]): number {
  return visits.filter(({ body }) => {
    try {
      const v = JSON.parse(body) as Stored;
      return Boolean(v?.status && "finished" in v.status && v.interview != null && v.steps?.some((s) => onAd(s.url)));
    } catch { return false; }
  }).length;
}

/** How many people went on from a campaign's landing page: they reached its goal, pressed its final button or said they would act now. The engine's `wentOn` counts the same. */
export function wentOn(visits: { body: string }[]): number {
  return visits.filter(({ body }) => {
    try {
      const v = JSON.parse(body) as Stored;
      return Boolean(v?.status && "finished" in v.status && v.interview != null && (v.reachedAt != null || v.steps?.some((s) => s.stoppedAt != null) || (v.interview as { intent?: unknown }).intent === "act_now"));
    } catch { return false; }
  }).length;
}

/** Whether a test is a later step, which waits for the people who go on from the side before it: a landing page, or a campaign's emails. */
export const waits = (run: Pick<Doc<"runs">, "relation" | "side">) => (run.relation === "adToPage" && run.side === 1) || (run.relation === "campaign" && (run.side ?? 0) >= 1);
/** What a later step says when it ends without being played, or partly played. */
export const endingsOf = (run: Pick<Doc<"runs">, "side">) => (run.side === 2 ? { nobody: NOBODY_SIGNED, unfinished: PAGE_UNFINISHED, deleted: PAGE_DELETED, lost: EMAILS_LOST } : { nobody: NOBODY, unfinished: AD_UNFINISHED, deleted: AD_DELETED, lost: PAGE_LOST });

/**
 * What the side before means for a later step now: keep waiting, end, or see who went on. Null for every other test.
 * The first side is looked up by the pair's id, which is its own uuid; the page of a campaign among its pair. `saw` is told of every row read.
 */
export async function stageBefore(ctx: Pick<QueryCtx, "db">, run: Doc<"runs">, saw: (row: Doc<"runs">) => void = () => {}): Promise<null | { says: "wait" | "end"; before: Doc<"runs"> | null } | { says: "play"; before: Doc<"runs"> }> {
  if (!waits(run)) return null;
  let before: Doc<"runs"> | null = null;
  if (run.pair && run.side === 1) {
    before = await ctx.db.query("runs").withIndex("by_uuid", (q) => q.eq("uuid", run.pair!)).unique();
    if (before) saw(before);
  } else if (run.pair) for await (const r of ctx.db.query("runs").withIndex("by_pair", (q) => q.eq("pair", run.pair))) {
    saw(r);
    if (r.side === run.side! - 1) { before = r; break; }
  }
  // A deleted test can still say it is queued or running, so this comes before its status.
  if (!before || before.deletedAt || before.team !== run.team) return { says: "end", before };
  if (["queued", "running", "paused"].includes(before.status)) return { says: "wait", before };
  return { says: before.status === "finished" ? "play" : "end", before };
}
/** The same for a landing page: what its ad side means for it. Null for every other test, a campaign's emails too. */
export async function adSide(ctx: Pick<QueryCtx, "db">, run: Doc<"runs">): Promise<null | { says: "wait" | "end"; ad: Doc<"runs"> | null } | { says: "play"; ad: Doc<"runs"> }> {
  const first = run.side === 1 ? await stageBefore(ctx, run) : null;
  return first && (first.says === "play" ? { says: "play", ad: first.before } : { says: first.says, ad: first.before });
}
const visitsOf = async (ctx: Pick<QueryCtx, "db">, run: Doc<"runs">) => (await ctx.db.query("visits").withIndex("by_run", (q) => q.eq("run", run._id)).take(MOST_VISITS)).map((x) => x.body);
const asRows = (visits: string[]) => visits.map((body) => ({ body }));
/** The finished ad side's report (`body`) and visits, and how many of its people clicked. */
export async function whoClicked(ctx: Pick<QueryCtx, "db">, ad: Doc<"runs">, body: string): Promise<{ ad: { body: string; visits: string[] }; clicked: number }> {
  const visits = await visitsOf(ctx, ad);
  return { ad: { body, visits }, clicked: clickers(asRows(visits)) };
}
/** The same for a campaign's finished landing page: how many of its people went on to the emails. */
export async function whoWentOn(ctx: Pick<QueryCtx, "db">, page: Doc<"runs">, body: string): Promise<{ page: { body: string; visits: string[] }; went: number }> {
  const visits = await visitsOf(ctx, page);
  return { page: { body, visits }, went: wentOn(asRows(visits)) };
}
