import { KINDS, type Device, type Shown, type Subject } from "@climbos/engine";
import type { Email } from "@climbos/email";
import { inboxScene } from "./inbox.ts";
import { pageScene } from "./page.ts";
import { resultsScene } from "./results.ts";

export { escape } from "./html.ts";
export { fillers, type Filler } from "./fillers.ts";
export { INBOX_OTHERS } from "@climbos/engine";
export { bankResults, fitResults, namesBrand, REAL_BRANDS, type Organic, type OtherAd, type Own, type Results } from "./results-bank.ts";
export { resultsFor, resultsScene } from "./results.ts";

// The private host the runner serves scenes on.
export const SCENE_HOST = "scene.climbos.invalid";
// The address a typed test is played on.
export const SCENE_URL = `https://${SCENE_HOST}/`;

// `from` is the subject file a rendered PDF page came from (name "page-N.png").
// `late` marks a page or file the time ran out for: it has no bytes, and the scene says so.
export type SceneFile = { name: string; mime: string; bytes: Uint8Array; from?: string; late?: boolean };
// html is the page; files are what it asks for, keyed by path under /f/ (PDF pages) and /f/i/ (uploaded pictures).
// An inbox scene also has its other pages here (/email, /email/reply, /other/1, …) and its pictures under /f/cid/ and /f/r/.
// A results page has the pages its clicks end on (/ad/own, /ad/2, /result/5, /search).
// `read` is the page the audit reads and pictures (/email in an inbox); `email` is the email under test.
// `message` picks out the email itself on that page (its header and body), so the audit's text leaves out the mail app's own words.
export type Scene = { html: string; files: Map<string, SceneFile>; read?: string; message?: string; email?: Email };

// `shown` is the ad's words this searcher is given (adShown in the engine): the scene can't work them out, as they depend on the whole setup.
export function scene(subject: Subject, files: SceneFile[], device: Device, email?: Email, shown?: Shown): Scene {
  if (KINDS[subject.type]?.serp) return resultsScene(subject, device, shown);
  const inbox = KINDS[subject.type]?.inbox;
  return inbox ? inboxScene(subject, files, device, email ?? plain(subject), inbox) : pageScene(subject, files, device);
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
