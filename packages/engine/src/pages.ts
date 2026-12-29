// What to call a page someone stood on. Most tests of a subject are played on pages climbOS makes up, whose addresses mean nothing to a reader.
import { resultsPage } from "./ad.ts";
import { boardPage, DECK, deckPage, isLarger, PAPER, paperPage, sheetOf } from "./doc.ts";
import { inboxPage, scenePath } from "./inbox.ts";
import { isEverydayType, kindOf } from "./kinds/index.ts";
import { dayOf, inDay, SHELF } from "./more.ts";
import { articlePage, cutText, designPage, feedPage, isPicture, profilePage } from "./post.ts";
import type { Run, Setup, Step, Visit } from "./types.ts";

/** What the page at a path of a sequence was: which email's day, and what an inbox calls the page. */
const seriesPage = (path: string) => { const page = inboxPage(inDay(path)); return inDay(path).startsWith("/earlier/") ? "An earlier email" : page && `Email ${dayOf(path)}: ${page}`; };
/** What the page at a path of an app store's results or a video app's suggestions was. */
function shelfPage(path: string, app: boolean): string | null {
  if (path.startsWith(SHELF.shot)) return `Picture ${path.slice(SHELF.shot.length)}`;
  return { [SHELF.list]: app ? "The results" : "The suggestions", [SHELF.own]: app ? "The app" : "The video", [SHELF.more]: "The whole description", [SHELF.get]: "Pressed Get", [SHELF.watch]: "Kept watching", [SHELF.sound]: "Turned the sound on", [SHELF.save]: "Saved it" }[path] ?? (path.startsWith(SHELF.other) ? `Another ${app ? "app" : "video"}` : null);
}
/** What a made-up page is called in a report, an export and what Claude reads. Null when the address is a real one: a website's, or a design's played from its link. */
export function scenePage(setup: Setup, url: string): string | null {
  const { subject } = setup, kind = kindOf(setup);
  // A part of a book or a song isn't a page: its step has its title.
  if (!subject || kind.live?.(subject) || kind.reads) return null;
  const path = scenePath(url);
  const name = kind.daySteps ? seriesPage(path) : kind.scene === "shelf" ? shelfPage(path, kind.type === "appListing") : kind.inbox ? inboxPage(path) : kind.serp ? resultsPage(path) : kind.scene === "feed" ? feedPage(path) : kind.scene === "profile" ? profilePage(path) : kind.scene === "screens" ? designPage(path)
    : kind.scene === "slides" ? deckPage(path) : kind.scene === "paper" ? paperPage(path) : kind.scene === "board" ? boardPage(path)
    : kind.scene === "article" ? articlePage(path, subject.files.flatMap((f, i) => (isPicture(f.mime) ? [i + 1] : []))) : path === "/" ? (/* What somebody calls the test of a message or a card says nothing of it. */ isEverydayType(kind.type) ? "" : subject.title.trim()) || `The ${kind.noun}` : null;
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
    if (s.part !== undefined) return s.part ? `“${s.pageTitle.replace(/\s+/g, " ").trim() || `Part ${s.part}`}”` : "First look, among others";
    // Each reader has the pieces in another order there, so a page is called by the piece on it.
    const piece = kind.type === "brandVoice" && kind.rotates ? /^Page \d+ of \d+: ([\s\S]+)$/.exec(s.pageTitle)?.[1]?.trim() : undefined;
    if (piece) return `“${cutText(piece, 120)}”`;
    const name = scenePage(setup, s.url), n = name && (kind.inbox || kind.serp) ? OPENED.exec(inDay(scenePath(s.url)))?.[1] : undefined;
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
