import { kindOf, type Asked, type Device, type Kind, type OtherItem, type Shown, type Subject } from "@climbos/engine";
import type { Email } from "@climbos/email";
import { articleScene } from "./article.ts";
import { boardScene } from "./board.ts";
import { feedScene } from "./feed.ts";
import { inboxScene } from "./inbox.ts";
import { messageScene } from "./message.ts";
import { pageScene } from "./page.ts";
import { paperScene } from "./paper.ts";
import { typed } from "./picture.ts";
import { profileScene } from "./profile.ts";
import { resultsScene } from "./results.ts";
import { screensScene } from "./screens.ts";
import { seriesScene } from "./series.ts";
import { sheetsFor } from "./sheets.ts";
import { shelfScene } from "./shelf.ts";
import { slidesScene } from "./slides.ts";

export { escape } from "./html.ts";
export { bankBoard, boardOf, fitBoard } from "./board-bank.ts";
export { docFacts, docOf, firstLine, textsOf } from "./doc-files.ts";
export { HIDDEN_SLIDE, isOle, isPdf, MOST_PACKED_PICTURE, MOST_PART, MOST_PARTS, MOST_UNPACKED, officeInfo, officeRefusal, SLIDE, wanted, zipParts, type OfficeInfo, type ZipPart } from "./office.ts";
export { feedBank, feedPosition } from "./feed.ts";
export { DRAWINGS, lendPhotos } from "./feed-art.ts";
export { fillers, type Filler } from "./fillers.ts";
export { cueAt, cuesOf, framesOf, frameTimes, speechOf, videoInfo, videoRefusal, videoSize, VIDEO_MIMES, type Cue } from "./media.ts";
export { PAGE_PICTURE, PAGE_PIXELS, PAGE_WIDTHS, pageChecks } from "./page.ts";
export { PICTURE, pictureSize, shown, typed, type PictureLimit } from "./picture.ts";
export { choicesScene } from "./choices.ts";
export { articleScene, boardScene, feedScene, paperScene, profileScene, screensScene, slidesScene };
export { INBOX_OTHERS } from "@climbos/engine";
export { bankResults, fitResults, namesBrand, REAL_BRANDS, type Organic, type OtherAd, type Own, type Results } from "./results-bank.ts";
export { resultsFor, resultsScene } from "./results.ts";
export * from "./shelf.ts";
export * from "./shelf-bank.ts";
export * from "./series.ts";
export * from "./sheets.ts";
export * from "./saved.ts";

// The private host the runner serves scenes on.
export const SCENE_HOST = "scene.climbos.invalid";
// The address a typed test is played on.
export const SCENE_URL = `https://${SCENE_HOST}/`;

// `from` is the subject file a rendered PDF page came from (name "page-N.png").
// `late` marks a page or file the time ran out for: it has no bytes, and the scene says so.
// `at` is the second a video's still frame was taken (name "frame-N.jpg", `from` the video's name). What is said in it is "speech.json", `from` the video too, holding cues.
// A document adds, `from` its own name: for a PDF its words as "text.json", and for a PowerPoint or Word file its words as "doc.json" and its pictures as "pic-N.<ext>" (doc-files.ts).
export type SceneFile = { name: string; mime: string; bytes: Uint8Array; from?: string; late?: boolean; at?: number };
// html is the page; files are what it asks for, keyed by path under /f/ (PDF pages) and /f/i/ (uploaded pictures).
// An inbox scene also has its other pages here (/email, /email/reply, /other/1, …) and its pictures under /f/cid/ and /f/r/.
// A results page has the pages its clicks end on (/ad/own, /ad/2, /result/5, /search).
// A feed has the pages its acts end on (FEED in the engine), the tested post's pictures under /f/i/, its video's stills under /f/v/ and the made-up posts' drawings under /f/b/.
// `read` is the page the audit reads and pictures (/email in an inbox); `email` is the email under test.
// `after` draws it again for someone who has been on these pages: an email that was opened is read, and one that was deleted is gone.
// `copy` is there in a saved copy of a website: what its pages are called by the website itself, where one of its addresses is found, and the page shown for any other.
// `message` picks out the email itself on that page (its header and body), so the audit's text leaves out the mail app's own words.
export type Scene = { html: string; files: Map<string, SceneFile>; read?: string; message?: string; email?: Email; after?: (seen: ReadonlySet<string>) => Scene; copy?: { /** The most pixels that the pictures of one of its pages have together. More of them are never served. */ most?: number; to(url: string): string | null; at(href: string): { url: string; absent?: true }; none: SceneFile } };

/** What a scene needs to know beyond the subject and its files. `place` is the tested post's or item's row for this reader (boardPlace in the engine), and `others` what stands around it on a shelf. `emails` are a sequence's, in order. `turn` is which support exchange this reader gets (exchangeFor), and `asked` what the assistant answered them. */
export type SceneOptions = { place?: number; others?: OtherItem[]; emails?: Email[]; turn?: number; asked?: Asked; /** The day of the test, such as 2027-03-08. An inbox is dated by it. */ day?: string; /** The words of a PowerPoint or Word file as this reader gets them, with its blanks filled in. */ say?: (text: string) => string };

/** `turn` is which of the test's people is looking, counted from 0, and `place` the tested job post's row, from 1. `say` is in SceneOptions. */
const DRAWN: Record<Exclude<NonNullable<Kind["scene"]>, "shelf">, (subject: Subject, files: SceneFile[], device: Device, turn: number, place: number, say?: SceneOptions["say"]) => Scene> = {
  feed: feedScene, article: articleScene, profile: profileScene, screens: screensScene,
  slides: (subject, files, device, _turn, _place, say) => slidesScene(subject, files, device, say),
  paper: (subject, files, device, _turn, _place, say) => paperScene(subject, files, device, undefined, say),
  board: (subject, _files, device, _turn, place) => boardScene(subject, device, place),
};

// `shown` is the ad's words this searcher is given (adShown in the engine): the scene can't work them out, as they depend on the whole setup.
export function scene(subject: Subject, given: SceneFile[], device: Device, email?: Email, shown?: Shown, o?: SceneOptions): Scene {
  // Every scene serves a picture under the type its bytes are, not the one its name claims.
  const files = given.map(typed);
  // A message and an invitation are met in more ways than one, which their fields say.
  const kind = kindOf({ subject }), own = kind.scene;
  if (kind.serp) return resultsScene(subject, device, shown);
  if (own === "shelf") return shelfScene(subject, files, device, o?.place ?? 1, o?.others);
  if (subject.type === "sequence") return seriesScene(subject, files, device, o?.emails ?? [], o?.day);
  if (own === "paper" && (kind?.rotates || subject.type === "brandVoice")) return paperScene(subject, files, device, sheetsFor(subject, o));
  if (own) return DRAWN[own](subject, files, device, shown?.turn ?? 0, o?.place ?? 1, o?.say);
  const inbox = kind?.inbox;
  if (subject.type === "message" && !inbox) return messageScene(subject);
  return inbox ? inboxScene(subject, files, device, email ?? plain(subject), inbox, { day: o?.day }) : pageScene(subject, files, device);
}

// The email when none was read from a file: the subject's title and text.
function plain(subject: Subject): Email {
  const text = subject.text ?? "";
  return {
    subject: subject.title, preview: subject.fields.preview ?? "", fromName: subject.fields.fromName ?? "", fromAddress: subject.fields.fromAddress ?? "", replyTo: null,
    html: null, text, source: "text", parts: { html: false, text: true }, dkim: [], listUnsubscribe: null, listUnsubscribePost: null, authResults: [], inline: [],
    size: new TextEncoder().encode(text).length, droppedInline: 0, htmlCut: false,
  };
}
