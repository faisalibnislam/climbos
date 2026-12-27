// What a finished test's simulated people did, as counts. The cloud keeps them beside the numbers people type in after the real thing ran.
import { adSummary, judged } from "./ad.ts";
import { jobRowKey } from "./doc.ts";
import { boardSummary } from "./docActs.ts";
import { inboxSummary } from "./inbox.ts";
import { seriesSummary, shelfSummary } from "./moreActs.ts";
import { bannerSummary, feedSummary, whoDecided } from "./social.ts";
import { kindOf } from "./kinds/index.ts";
import { completed, type Run } from "./types.ts";

/** `people` finished, and each count is how many of them did it. The cloud has the same shape (its `agreement.ts`). */
export type Signals = { people: number; opened?: number; clicked?: number; replied?: number; /** Liked, commented or shared. */ engaged?: number; /** Would do what it asks. For a job post, who started to apply. In a battle, who chose the team's own website. */ acted: number; /** For an ad, a post, banners or a job post: the simulated people a comparison counts, and those of them who did what decides it. */ who?: { counted: string[]; did: string[] }; /** For a job post: a key for what its row in the list showed. Versions with the same one looked the same there. */ row?: string };

/** Counted from the first group's visits as the report counts them, so saving a test again gives the same numbers. */
export function signals(run: Run): Signals {
  const done = completed(run), inbox = inboxSummary(run), ad = adSummary(run), feed = feedSummary(run), article = bannerSummary(run), board = boardSummary(run), who = whoDecided(run), series = seriesSummary(run), shelf = shelfSummary(run);
  return {
    people: done.length, acted: run.setup.battle ? done.filter((v) => run.setup.battle!.sites.some((s) => s.own && s.id === v.chose?.site)).length : board ? board.applied : shelf ? (kindOf(run.setup).type === "appListing" ? shelf.got : shelf.watched) : (feed || kindOf(run.setup).type === "aiAnswer" ? judged(run) : done).filter((v) => v.interview!.intent === "act_now").length,
    ...(inbox ? { opened: inbox.opened, clicked: inbox.clicked, replied: inbox.replied } : {}),
    // Whether a sequence starts well is its first email's to say. A click or a reply counts in any of them.
    ...(series ? { opened: series.emails[0]?.opened ?? 0 } : {}),
    ...(shelf ? { clicked: shelf.opened } : {}),
    ...(ad ? { clicked: ad.clicked } : {}),
    ...(feed ? { clicked: feed.clicked, engaged: feed.engaged } : {}),
    ...(board ? { clicked: board.opened, row: jobRowKey(run.setup.subject!) } : {}),
    ...(article ? { clicked: article.clicked } : {}),
    ...(who ? { who } : {}),
  };
}
