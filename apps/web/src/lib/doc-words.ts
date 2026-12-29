// What starting a document test asks for, shared by the server, which refuses with these sentences, and the New test form, which shows them before the start.
import { MOST_AD, MOST_TO } from "./everyday-words";
import { FORMS, graphemes, JOB_HOURS, JOB_WHERE, KINDS, MOST_POINTS, MOST_SHEETS, pointsIn, untimed, words, type SubjectType } from "@climbos/engine";

/** The longest job post, the longest line on who should apply, and the longest thing a reader should remember, in characters. */
export const MOST_JOB_TEXT = 20_000, MOST_WANTED = 300, MOST_POINT = 200;
/** What each document's scene can show, for refusals. */
export const DOC_SHOWS = { deck: "one PDF or PowerPoint file (.pptx)", proposal: "one PDF or Word file (.docx), or pasted text", onePager: "one PDF, Word file (.docx) or picture, or pasted text", cv: "one PDF or Word file (.docx), or pasted text" } as const;
export const DOC_TITLES = { deck: "Deck", proposal: "Proposal", onePager: "One-pager", cv: "CV" } as const;
/** What a quick check may use before it asks, in hundreds of credits. It usually takes about half or less. Decks and proposals take more, and so does a case study or a lead magnet (`form`): readers turn many pages. */
export const quickLimit = (type?: string, form?: string): number => (type === "deck" || type === "proposal" || (type === "onePager" && untimed(form).clock) ? 12 : 6);
/** A document people go through page by page, unlike a job post or a press release. */
export const isPaper = (type: string): type is keyof typeof DOC_SHOWS => Object.hasOwn(DOC_SHOWS, type);

export const NO_TASK = "A document test has no task. Choose blind or motivation.";
export const ONE_FILE = "A document test takes one file.";

/** A document test as asked for. `files` are the ones uploaded, by their type. */
export type DocAsked = { type: string; title?: string; text?: string; link?: string; files: { mime: string }[]; fields: Record<string, string | undefined> };
/** Text with a word in it: spaces and characters nobody sees would play as an empty page. */
const said = (text: string | undefined) => words(text ?? "") > 0;
const listed = (all: readonly string[], typed: string | undefined) => !typed?.trim() || all.includes(typed.trim());

/** Why a deck, proposal, one-pager or job post can't start, by everything that needs no look inside the file, or null when it can. */
export function docTrouble({ type, title, text, link, files, fields }: DocAsked): string | null {
  if (type === "jobPost") {
    if (files.length || link) return "A job post is its text. Leave out files and links.";
    if (!said(title)) return "Type the job’s title.";
    if (!said(text)) return "Paste the job post’s text.";
    if (graphemes(text!.trim()) > MOST_JOB_TEXT) return "The text is over 20,000 characters.";
    if (!said(fields.company)) return "Type the company’s name.";
    if (!listed(JOB_WHERE, fields.where) || !listed(JOB_HOURS, fields.hours)) return "Choose one of the listed options.";
    return graphemes((fields.wanted ?? "").trim()) > MOST_WANTED ? "Describe who should apply in 300 characters or fewer." : null;
  }
  if (!isPaper(type)) return null;
  if (type === "deck") {
    if (!files.length) return "Upload the deck as a PDF or a PowerPoint file.";
    if (text?.trim()) return "A deck is its file. Leave out the text.";
  } else {
    if (files.length && text?.trim()) return "Upload the file or paste the text, not both.";
    if (!files.length && !said(text)) return "Add a file or paste the text.";
  }
  if (link) return "A document test can’t open a link. Leave it out.";
  if (files.length > 1) return ONE_FILE;
  if (files.some((f) => !KINDS[type]!.shows(f.mime))) return `A ${DOC_TITLES[type]} test can show ${DOC_SHOWS[type]}. Upload one of those instead.`;
  if (!listed(FORMS, fields.form)) return "Choose what kind of document it is.";
  if (type === "cv") return graphemes((fields.role ?? "").trim()) > MOST_TO ? "Name the job in 200 characters or fewer." : graphemes((fields.ad ?? "").trim()) > MOST_AD ? "The job ad is over 20,000 characters." : null;
  const points = pointsIn(fields.points ?? "");
  return points.length > MOST_POINTS || points.some((p) => graphemes(p) > MOST_POINT) ? "Give up to three things to remember, each in one line." : null;
}

/** Said before anyone pays when a document may be longer than a test shows. `total` is how many slides or pages it has, or null when that isn't known. */
export function cutNote(type: SubjectType, total: number | null): string | null {
  const what = type === "deck" ? "slides" : "pages";
  if (!isPaper(type) || (total !== null && total <= MOST_SHEETS)) return null;
  return total === null ? `If it has more than ${MOST_SHEETS} ${what}, people see only the first ${MOST_SHEETS}.` : `It has ${total} ${what}. People see only the first ${MOST_SHEETS}.`;
}
