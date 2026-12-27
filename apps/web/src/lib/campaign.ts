// Where a whole campaign stands, in plain words: the ad, the page it opens and the emails that follow. Its page and its export read this. No React here: the server imports it.
import { NOBODY, NOBODY_CAME, NOBODY_SIGNED } from "@climbos/cloud/journeys";
import { asideNote, noClicks, noSignups, type Campaign, type Run } from "@climbos/engine";
import { isOver, type JourneySide } from "./journey";

export type CampaignSide = JourneySide & { charged?: number; cost?: number | null };
/** `nobody`: people stopped before the end, which is the finding. `stopped`: a part ended without a report. `alone`: one was deleted. */
export type CampaignState = "playing" | "nobody" | "stopped" | "alone" | "done";
/** What each part is called in a sentence. */
const CALLED = ["ad", "page", "email"] as const;
export const PART_NAMES = ["The ad", "The landing page", "The emails"] as const;
const PAUSED: Record<string, string> = { limit: "is paused at its limit", credit: "is paused because the team doesn’t have enough credits left", month: "is paused because climbOS has reached its limit for this month" };
const FREE = "Nothing was charged for this part.";
/** It ended without a report, and not because nobody came. */
const broke = (s: CampaignSide) => isOver(s) && s.status !== "finished" && ![NOBODY, NOBODY_CAME, NOBODY_SIGNED].includes(s.headline ?? "");

/** What one part is doing, and whether its progress bar shows. `before` is the part it waits for. */
export function partNow(sides: (CampaignSide | null)[], n: number): { text: string; going: boolean } {
  const s = sides[n], before = n ? sides[n - 1] : null, so = s ? `${s.done} of ${s.visitors} people done` : "";
  if (!s) return { text: "This test was deleted.", going: false };
  if (s.status === "finished") return { text: "The report is ready.", going: false };
  if (isOver(s)) {
    const free = !s.done && !s.charged && !s.cost;
    return { text: [s.headline ?? "It ended without a report.", free && FREE].filter(Boolean).join(" "), going: false };
  }
  if (s.status === "paused") return { text: s.done ? `Paused with ${so}` : "Paused before anyone started", going: s.done > 0 };
  if (s.status === "queued") return s.done ? { text: `Waiting for a free spot with ${so}`, going: true } : { text: before && !isOver(before) ? `Waiting for the ${CALLED[n - 1]} test to finish` : "Waiting for a free spot", going: false };
  return { text: s.done >= s.visitors && s.visitors > 0 ? "Writing the report" : s.done ? so : "Getting ready", going: true };
}

/** Where the whole campaign stands. `c` holds its numbers once the ad's report (`seen`) is read. Null without any part. */
export function campaignNow(sides: [CampaignSide | null, CampaignSide | null, CampaignSide | null], c: Campaign | null, seen: Run | null = null): { state: CampaignState; text: string; more?: string } | null {
  const [ad, page, emails] = sides;
  if (!ad && !page && !emails) return null;
  const gone = sides.findIndex((s) => !s);
  if (gone >= 0) return { state: "alone", text: `The ${CALLED[gone]} test was deleted, so this campaign isn’t whole any more.`, more: "The other tests are still here." };
  const at = sides.findIndex((s) => !isOver(s!)), paused = sides.findIndex((s) => s!.status === "paused");
  // Where people stopped is the result, whether or not the parts after it have ended yet.
  if (ad!.status === "finished" && c?.aside && c.aside === c.clicked) return { state: "nobody", text: "Nobody went on to the page.", more: asideNote(c)! };
  if (ad!.status === "finished" && (c?.clicked === 0 || page!.headline === NOBODY)) return { state: "nobody", text: "Nobody clicked the ad.", more: noClicks(seen) };
  if (page!.status === "finished" && ((c && c.arrived > 0 && c.signed === 0) || emails!.headline === NOBODY_SIGNED)) return { state: "nobody", text: "Nobody signed up on the page.", more: noSignups(seen, c?.arrived ?? null) };
  const stop = sides.findIndex((s) => broke(s!));
  if (stop >= 0 && (at < 0 || stop < at)) return { state: "stopped", text: stop === 0 ? "The ad test didn’t finish, so nobody went on to the page." : `The ${CALLED[stop]} test stopped before it had a report.` };
  if (at < 0) return { state: "done", text: "The campaign was played from the ad to the last email." };
  if (paused >= 0) return { state: "playing", text: `The ${CALLED[paused]} test ${PAUSED[sides[paused]!.pause ?? ""] ?? "is paused"}.`, more: paused < 2 ? "What comes after it waits until it continues." : undefined };
  const DOING = ["People are meeting the ad.", "The people who clicked are on the page.", "The people who signed up are getting the emails."];
  return { state: "playing", text: sides[at]!.status === "queued" && !sides[at]!.done ? `The ${CALLED[at]} test is waiting for a free spot.` : DOING[at]!, more: "You can close this page. It goes on by itself." };
}
/** Why the page or the emails ended without a report, for the file. Nothing about a part that nobody reached. */
export function brokenParts(c: Campaign | null, page: CampaignSide, emails: CampaignSide): { page?: string; emails?: string } {
  const says = (s: CampaignSide, n: 1 | 2) => [`The ${CALLED[n]} test stopped before it had a report.`, s.headline].filter(Boolean).join(" ");
  return { ...(c?.clicked && broke(page) ? { page: says(page, 1) } : {}), ...(c?.signed && broke(emails) ? { emails: says(emails, 2) } : {}) };
}
