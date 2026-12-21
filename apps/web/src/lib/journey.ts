// Where an ad-to-page test stands, in plain words. The page about it, its exports and the API all read this.
import { AD_UNFINISHED, NOBODY } from "@climbos/cloud/journeys";
import { NO_CLICK } from "@climbos/engine";
import { plural } from "./format";

export type JourneySide = { side: number; status: string; pause?: string | null; headline: string | null; done: number; visitors: number };
/** `alone`: one of the two tests was deleted. `stopped`: the ad test did its part, but the page's test has no report. */
export type JourneyState = "waiting" | "nobody" | "unfinished" | "playing" | "stopped" | "alone" | "done";
export type JourneyNow = { state: JourneyState; text: string; more?: string };

export const isOver = (s: { status: string }) => ["finished", "failed", "interrupted"].includes(s.status);
const PAUSED: Record<string, string> = { owner: "is paused", limit: "is paused at its spending limit", credit: "is paused because the team is out of credit", month: "is paused because climbOS has reached its limit for this month" };
const paused = (s: JourneySide) => PAUSED[s.pause ?? "owner"] ?? PAUSED.owner!;

/** `clicked` is how many people clicked the ad, or null when its visits aren't here yet. Null without either test. */
export function journeyNow(ad: JourneySide | undefined, page: JourneySide | undefined, clicked: number | null = null): JourneyNow | null {
  if (!ad && !page) return null;
  if (!ad) return { state: "alone", text: "The ad test was deleted, so only the landing page test is left.", more: page!.status === "queued" ? "The page won’t be tested, because nobody can come from the ad." : undefined };
  if (!page) return { state: "alone", text: "The landing page test was deleted, so only the ad test is left." };
  if (!isOver(ad)) {
    // The page's test can end first: someone stopped it, or the ad test was stopped and then went on.
    if (isOver(page)) return { state: "stopped", text: "The landing page test has already stopped, so nobody goes on to the page.", more: ad.status === "paused" ? `The ad test ${paused(ad)}.` : "The ad test goes on by itself." };
    return { state: "waiting", text: "The landing page test starts when the ad test has finished.", more: ad.status === "paused" ? `The ad test ${paused(ad)}. The landing page waits until it continues.` : undefined };
  }
  if (ad.status !== "finished") return { state: "unfinished", text: AD_UNFINISHED };
  if (clicked === 0 || page.headline === NOBODY) return { state: "nobody", text: NOBODY, more: NO_CLICK };
  if (page.status === "finished") return { state: "done", text: "Whoever clicked the ad went on to the landing page." };
  if (page.status === "paused") return { state: "playing", text: `The landing page test ${paused(page)}.`, more: "The people on the page wait where they are until it continues." };
  if (!isOver(page)) return { state: "playing", text: page.status === "queued" ? "The landing page test is waiting for a free spot." : "The people who clicked the ad are trying the landing page.", more: clicked ? `${plural(clicked, "person", "people")} clicked the ad and ${clicked === 1 ? "goes" : "go"} on to the page.` : undefined };
  // It ended for want of an ad test that was finished only afterwards.
  if (page.headline === AD_UNFINISHED) return { state: "stopped", text: "The page wasn’t tested, because the ad test hadn’t finished when its turn came." };
  return { state: "stopped", text: "The landing page test stopped before it had a report.", more: page.headline ?? undefined };
}
