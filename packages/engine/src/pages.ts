// What to call a page someone stood on. Most tests of a subject are played on pages climbOS makes up, whose addresses mean nothing to a reader.
import { resultsPage } from "./ad.ts";
import { boardPage, deckPage, paperPage } from "./doc.ts";
import { inboxPage, scenePath } from "./inbox.ts";
import { kindOf } from "./kinds/index.ts";
import { articlePage, designPage, feedPage, isPicture, profilePage } from "./post.ts";
import type { Run, Setup, Step } from "./types.ts";

/** What a made-up page is called in a report, an export and what Claude reads. Null when the address is a real one: a website's, or a design's played from its link. */
export function scenePage(setup: Setup, url: string): string | null {
  const { subject } = setup, kind = kindOf(setup);
  if (!subject || kind.live?.(subject)) return null;
  const path = scenePath(url);
  const name = kind.inbox ? inboxPage(path) : kind.serp ? resultsPage(path) : kind.scene === "feed" ? feedPage(path) : kind.scene === "profile" ? profilePage(path) : kind.scene === "screens" ? designPage(path)
    : kind.scene === "slides" ? deckPage(path) : kind.scene === "paper" ? paperPage(path) : kind.scene === "board" ? boardPage(path)
    : kind.scene === "article" ? articlePage(path, subject.files.flatMap((f, i) => (isPicture(f.mime) ? [i + 1] : []))) : path === "/" ? subject.title.trim() || `The ${kind.noun}` : null;
  return name ?? "Another page";
}
/** A step's page on one line: what a made-up page is called, or else the page's title or address. */
export const stepPage = (run: Pick<Run, "setup">, s: Pick<Step, "url" | "pageTitle">) => scenePage(run.setup, s.url) ?? (s.pageTitle || s.url);
