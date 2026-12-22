// What to call a page someone stood on. Most tests of a subject are played on pages climbOS makes up, whose addresses mean nothing to a reader.
import { resultsPage } from "./ad.ts";
import { boardPage, DECK, deckPage, isLarger, PAPER, paperPage, sheetOf } from "./doc.ts";
import { inboxPage, scenePath } from "./inbox.ts";
import { kindOf } from "./kinds/index.ts";
import { articlePage, cutText, designPage, feedPage, isPicture, profilePage } from "./post.ts";
import type { Run, Setup, Step, Visit } from "./types.ts";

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
/** Where a page stands in a deck's or a document's own order: by number, a larger view after its page, then the list, then the page after the last. Null for every other test, whose pages go by how many were there. */
export function fileOrder(setup: Setup, url: string): number | null {
  const { scene } = kindOf(setup), path = scenePath(url);
  if ((scene !== "slides" && scene !== "paper") || scenePage(setup, url) === null) return null;
  const n = sheetOf(path);
  return n !== null ? n + (isLarger(path) ? 0.5 : 0) : path === DECK.all || path === PAPER.contents ? 1e6 : path === DECK.end ? 2e6 : 3e6;
}
const OPENED = /^\/(?:email\/link|email\/unsubscribe|other|ad\/own\/site|ad|result)\/(\d+)/;
/** For whoever reads the visit to write about it: the same names, and in an inbox or on a results page which link, email or result it was, by the words clicked or else its number. */
export function pageTold(setup: Setup, v: Visit): (s: Step) => string | null {
  const kind = kindOf(setup);
  return (s) => {
    const name = scenePage(setup, s.url), n = name && (kind.inbox || kind.serp) ? OPENED.exec(scenePath(s.url))?.[1] : undefined;
    if (!n) return name;
    // Someone may have stayed there for a few steps: the click that opened it is before the first of them.
    let at = v.steps.findIndex((x) => x.index === s.index);
    while (at > 0 && v.steps[at - 1]!.url === s.url) at--;
    const by = at > 0 ? v.steps[at - 1]!.act : undefined, words = by?.action === "click" ? by.target.replace(/\s+/g, " ").trim() : "";
    return words ? `${name}: “${cutText(words, 120)}”` : `${name}, number ${n}`;
  };
}
/** A step's page on one line: what a made-up page is called, or else the page's title or address. */
export const stepPage = (run: Pick<Run, "setup">, s: Pick<Step, "url" | "pageTitle">) => scenePage(run.setup, s.url) ?? (s.pageTitle || s.url);
