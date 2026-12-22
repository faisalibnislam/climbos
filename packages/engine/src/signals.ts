// What a finished test's simulated people did, as counts. The cloud keeps them beside the numbers people type in after the real thing ran.
import { adSummary, judged } from "./ad.ts";
import { jobRowKey } from "./doc.ts";
import { boardSummary } from "./docActs.ts";
import { inboxSummary } from "./inbox.ts";
import { bannerSummary, feedSummary, whoDecided } from "./social.ts";
import { completed, type Run } from "./types.ts";

/** `people` finished, and each count is how many of them did it. The cloud has the same shape (its `agreement.ts`). */
export type Signals = { people: number; opened?: number; clicked?: number; replied?: number; /** Liked, commented or shared. */ engaged?: number; /** Would do what it asks. For a job post, who started to apply. */ acted: number; /** For an ad, a post, banners or a job post: the simulated people a comparison counts, and those of them who did what decides it. */ who?: { counted: string[]; did: string[] }; /** For a job post: a key for what its row in the list showed. Versions with the same one looked the same there. */ row?: string };

/** Counted from the first group's visits as the report counts them, so saving a test again gives the same numbers. */
export function signals(run: Run): Signals {
  const done = completed(run), inbox = inboxSummary(run), ad = adSummary(run), feed = feedSummary(run), article = bannerSummary(run), board = boardSummary(run), who = whoDecided(run);
  return {
    people: done.length, acted: board ? board.applied : (feed ? judged(run) : done).filter((v) => v.interview!.intent === "act_now").length,
    ...(inbox ? { opened: inbox.opened, clicked: inbox.clicked, replied: inbox.replied } : {}),
    ...(ad ? { clicked: ad.clicked } : {}),
    ...(feed ? { clicked: feed.clicked, engaged: feed.engaged } : {}),
    ...(board ? { clicked: board.opened, row: jobRowKey(run.setup.subject!) } : {}),
    ...(article ? { clicked: article.clicked } : {}),
    ...(who ? { who } : {}),
  };
}
