// What a deck, a proposal, a one-pager and a job post are made of: their limits, the paths their scenes use, a file's words as blocks, and what a stored subject holds.
// It never imports kinds/index.ts, so the kinds, their checks, the scenes and the server can all read it.
import { blankPlaces } from "./blanks.ts";
import { fnv1a } from "./hash.ts";
import { jobIn } from "./jobTitle.ts";
import { cutText, cutWords, isPicture, visible } from "./post.ts";
import type { Setup, Subject, SubjectFile, SubjectType } from "./types.ts";

export const PPTX = "application/vnd.openxmlformats-officedocument.presentationml.presentation", DOCX = "application/vnd.openxmlformats-officedocument.wordprocessingml.document", PDF = "application/pdf";
/** A file shown as its words and pictures, without its design. */
export const isOffice = (mime: string): boolean => mime === PPTX || mime === DOCX;

export const MOST_SHEETS = 30, MOST_BLOCKS = 60, MOST_BLOCK_TEXT = 2000, MOST_ROWS = 40, MOST_CELLS = 8, MOST_DOC_PICTURES = 40, MOST_DOC_WORDS = 20_000, MOST_EDGE_TEXT = 4000;
/** The words on one page of pasted text, or of a Word file. */
export const PAGE_WORDS = 450;
/** The most actions of a half-minute skim and of a visit to a deck, the other posts on a job site, and the places the tested one can take among them. */
export const GLANCE_STEPS = 6, DECK_STEPS = 45, BOARD_OTHERS = 7, BOARD_PLACES = 5;
/** Once a page has this many words, a heading starts the next one. */
const HEADING_WORDS = 250;
const MOST_TITLE = 60, MOST_SHEET_TITLE = 200;
/** The most things a sender may hope people remember. */
export const MOST_POINTS = 3;

/** The scenes' paths. A scene draws them and the engine counts them. */
export const DECK = { first: "/", slide: "/s/", all: "/all", end: "/end" } as const;
export const PAPER = { first: "/", page: "/p/", contents: "/contents" } as const;
export const BOARD = { list: "/", own: "/job/own", apply: "/job/own/apply", save: "/job/own/save", company: "/job/own/company", other: "/job/" } as const;
/** The slide or page a path shows, from 1, or null when it shows neither. */
const SHEET = /^(?:\/([sp])\/([1-9]\d*))?(\/larger(?:\/[1-9]\d*)?)?$/;
/** Someone who opens a page larger, in one part or several, is still on that page. */
export function sheetOf(path: string): number | null {
  const m = path === "/" ? null : SHEET.exec(path);
  return path === "/" ? 1 : m && Number(m[2] ?? 1);
}
export const isLarger = (path: string): boolean => Boolean(SHEET.exec(path)?.[3]);
const sheetName = (word: string, path: string, other: string): string | null => { const n = path.startsWith(other) ? null : sheetOf(path); return n ? `${word} ${n}${isLarger(path) ? ", larger" : ""}` : null; };

/** What the page at a path was, in the words a report uses. Null for a path the scene doesn't have. */
export const deckPage = (path: string): string | null => sheetName("Slide", path, PAPER.page) ?? (path === DECK.all ? "The slide list" : path === DECK.end ? "After the last slide" : null);
export const paperPage = (path: string): string | null => sheetName("Page", path, DECK.slide) ?? (path === PAPER.contents ? "The contents list" : null);
export function boardPage(path: string): string | null {
  if (/^\/job\/[1-9]\d*(?:\/|$)/.test(path)) return "Another job post";
  return { [BOARD.list]: "The job site", [BOARD.own]: "Opened the post", [BOARD.apply]: "Started to apply", [BOARD.save]: "Saved it", [BOARD.company]: "Opened the company’s page" }[path] ?? null;
}

/** A paragraph can hold line breaks. A picture is named by its file among the scene's. */
export type DocBlock = { t: "h"; text: string; level: 1 | 2 | 3 } | { t: "p"; text: string } | { t: "li"; text: string } | { t: "table"; rows: string[][] } | { t: "pic"; name: string; alt: string };
export type DocSheet = { title: string; blocks: DocBlock[] };
/** `total` is how many sheets the file has, `embedded` how many files inside it weren't opened, `hidden` how many pictures aren't shown. `trimmed` is set when some of a page didn't fit. `unread` is which slides couldn't be read, from 1: they are empty. `edges` is what a Word file's page headers and footers say, which nobody is shown. `lost` is how many charts, and drawings such as arrows, a PowerPoint or Word file has that can't be read from it. */
export type Doc = { sheets: DocSheet[]; total: number; embedded: number; hidden: number; lost?: { charts: number; drawings: number }; trimmed?: true; unread?: number[]; edges?: string };

const segments = new Intl.Segmenter("en", { granularity: "word" });
export function words(text: string): number {
  let n = 0;
  for (const s of segments.segment(text)) if (s.isWordLike) n++;
  return n;
}
/** The text up to its nth word. */
function firstWords(text: string, n: number): string {
  let left = n;
  for (const s of segments.segment(text)) if (s.isWordLike && left-- <= 0) return text.slice(0, s.index).trimEnd();
  return text;
}

// Everything but tabs and line breaks.
// eslint-disable-next-line no-control-regex
const plain = (s: string) => s.replace(/\r\n?/g, "\n").replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F]/g, "");
const record = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const whole = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v > 0 ? Math.floor(v) : 0);

/** Text read from an uploaded file, held to the limits above. Anything of another shape is dropped. Null when there is no sheet at all. */
export function fitDoc(raw: unknown): Doc | null {
  const given = record(raw);
  if (!Array.isArray(given.sheets)) return null;
  let left = MOST_DOC_WORDS, pictures = MOST_DOC_PICTURES, hidden = whole(given.hidden), trimmed = given.trimmed === true;
  /** The words that still fit, or "" when there is none. */
  const text = (v: unknown, most = MOST_BLOCK_TEXT) => {
    if (typeof v !== "string") return "";
    const all = plain(v), cut = cutText(all, most), n = words(cut), kept = left <= 0 ? "" : n > left ? firstWords(cut, left) : cut;
    if (n > left || (cut !== all && visible(all.slice(cut.length)))) trimmed = true;
    if (left <= 0) return "";
    left -= n;
    return kept;
  };
  const block = (v: unknown): DocBlock[] => {
    const b = record(v);
    if (b.t === "pic") {
      if (typeof b.name !== "string" || !b.name) return [];
      if (pictures-- <= 0) { hidden++; trimmed = true; return []; }
      return [{ t: "pic", name: b.name, alt: typeof b.alt === "string" ? cutText(plain(b.alt), MOST_BLOCK_TEXT) : "" }];
    }
    if (b.t === "table") {
      const all = (Array.isArray(b.rows) ? b.rows : []).filter((r): r is unknown[] => Array.isArray(r));
      if ([...all.slice(MOST_ROWS).flat(), ...all.flatMap((r) => r.slice(MOST_CELLS))].some((c) => typeof c === "string" && visible(plain(c)))) trimmed = true;
      const rows = all.slice(0, MOST_ROWS).map((r) => r.slice(0, MOST_CELLS).map((c) => text(c)));
      return rows.some((r) => r.some(Boolean)) ? [{ t: "table", rows }] : [];
    }
    if (b.t !== "h" && b.t !== "p" && b.t !== "li") return [];
    const said = text(b.text);
    if (!said.trim()) return [];
    return [b.t === "h" ? { t: "h", text: said, level: b.level === 1 || b.level === 2 ? b.level : 3 } : { t: b.t, text: said }];
  };
  const held = (blocks: DocBlock[]) => { if (blocks.length > MOST_BLOCKS) trimmed = true; return blocks.slice(0, MOST_BLOCKS); };
  const all = given.sheets.filter((s) => s && typeof s === "object" && !Array.isArray(s)) as Record<string, unknown>[];
  const edges = typeof given.edges === "string" ? cutText(plain(given.edges), MOST_EDGE_TEXT).trim() : "";
  const sheets = all.slice(0, MOST_SHEETS).map((s) => ({ title: typeof s.title === "string" ? cutText(plain(s.title), MOST_SHEET_TITLE) : "", blocks: held((Array.isArray(s.blocks) ? s.blocks : []).flatMap(block)) }));
  const unread = (Array.isArray(given.unread) ? given.unread : []).filter((n): n is number => Number.isInteger(n) && n > 0 && n <= sheets.length);
  const gone = record(given.lost), lost = { charts: whole(gone.charts), drawings: whole(gone.drawings) };
  return sheets.length ? { sheets, total: Math.max(whole(given.total), given.sheets.length), embedded: whole(given.embedded), hidden, ...(lost.charts || lost.drawings ? { lost } : {}), ...(trimmed ? { trimmed } : {}), ...(unread.length ? { unread } : {}), ...(edges ? { edges } : {}) } : null;
}

const letters = new Intl.Segmenter("en", { granularity: "grapheme" });
/** A piece of text with no place to break it, in lengths a block can hold. */
function lengths(piece: string): string[] {
  if (piece.length <= MOST_BLOCK_TEXT) return [piece];
  const out: string[] = [];
  let at = "";
  for (const { segment } of letters.segment(piece)) {
    if (at && at.length + segment.length > MOST_BLOCK_TEXT) { out.push(at); at = ""; }
    at += segment;
  }
  return [...out, at];
}
/** What a sheet is called: its first heading, or the start of its first words. */
function titled(blocks: DocBlock[]): string {
  const heading = blocks.find((b) => b.t === "h");
  if (heading) return cutText(heading.text, MOST_SHEET_TITLE);
  for (const b of blocks) {
    const said = (b.t === "table" ? b.rows.flat().find((c) => c.trim()) ?? "" : b.t === "pic" ? b.alt : b.text).replace(/\s+/g, " ").trim();
    if (said) return cutText(said, MOST_TITLE).trimEnd();
  }
  return "";
}
type Piece = { segment: string; count: number };
/** The words of a text and what stands between them. With `whole`, a blank such as [Company Name] is one piece. */
function* piecesOf(text: string, whole: boolean): Generator<Piece> {
  let at = 0;
  const some = function* (part: string): Generator<Piece> { for (const s of segments.segment(part)) yield { segment: s.segment, count: s.isWordLike ? 1 : 0 }; };
  for (const b of whole ? blankPlaces(text) : []) { yield* some(text.slice(at, b.at)); yield { segment: b.raw, count: Math.max(1, words(b.raw)) }; at = b.at + b.raw.length; }
  yield* some(at ? text.slice(at) : text);
}
/** Blocks parted into pages: a new one at a heading once the page has 250 words, and at PAGE_WORDS in any case. Only a table longer than a page stays whole. `whole` keeps a blank on one page, for a file whose blanks are filled in after its pages are known. */
export function sheetsOf(blocks: DocBlock[], whole = false): DocSheet[] {
  const out: DocSheet[] = [];
  let on: DocBlock[] = [], n = 0;
  const turn = () => { if (on.length) out.push({ title: titled(on), blocks: on }); on = []; n = 0; };
  const put = (b: DocBlock, count: number) => { if (on.length >= MOST_BLOCKS) turn(); on.push(b); n += count; };
  for (const b of blocks) {
    if (b.t === "pic") { put(b, 0); continue; }
    if (b.t !== "p" && b.t !== "li") {
      const count = b.t === "h" ? words(b.text) : b.rows.reduce((sum, r) => sum + r.reduce((m, c) => m + words(c), 0), 0);
      if ((b.t === "h" && n >= HEADING_WORDS) || n + count > PAGE_WORDS) turn();
      put(b, count);
      continue;
    }
    // A long paragraph runs on over the page, and is never read twice, however long it is.
    let part = "", count = 0;
    const end = () => { const said = part.trim(); if (said) put({ t: b.t, text: said }, count); part = ""; count = 0; };
    for (const s of piecesOf(b.text, whole)) {
      if (s.count && n + count >= PAGE_WORDS) { end(); turn(); }
      for (const piece of lengths(s.segment)) {
        if (part.length + piece.length > MOST_BLOCK_TEXT) end();
        part += piece;
      }
      count += s.count;
    }
    end();
  }
  turn();
  return out;
}
/** Everything a file says to its readers, a line for each of its texts. What stands in its page headers and footers isn't shown, so it isn't here. */
export const docSays = (doc: Doc): string => doc.sheets.flatMap((s) => [s.title === titled(s.blocks) ? "" : s.title, ...s.blocks.flatMap((b) => (b.t === "table" ? b.rows.flat() : [b.t === "pic" ? b.alt : b.text]))]).filter(Boolean).join("\n");
/** A file with each of its texts said again, such as with its blanks filled in for one reader. Its pages stay as they were parted, so a page has the same number for everyone. A longer text is never cut. */
export function sayDoc(doc: Doc, say: (text: string) => string): Doc {
  return { ...doc, sheets: doc.sheets.map((s) => {
    const blocks = s.blocks.map((b): DocBlock => (b.t === "table" ? { ...b, rows: b.rows.map((r) => r.map(say)) } : b.t === "pic" ? { ...b, alt: say(b.alt) } : { ...b, text: say(b.text) }));
    // A page is mostly called by the start of its own words, which can end in the middle of a blank.
    return { title: s.title === titled(s.blocks) ? titled(blocks) : say(s.title), blocks };
  }) };
}
/** The blocks of a pasted text: "# " starts a heading, "- " a list item, and an empty line parts paragraphs. */
export function textBlocks(text: string): DocBlock[] {
  const blocks: DocBlock[] = [], lines: string[] = [];
  const end = () => { if (lines.length) blocks.push({ t: "p", text: lines.join("\n") }); lines.length = 0; };
  for (const raw of plain(text).split("\n")) {
    const line = raw.trim(), heading = /^(#{1,3})\s+(.+)$/.exec(line), item = /^[-*•]\s+(.+)$/.exec(line);
    if (heading) { end(); blocks.push({ t: "h", text: cutText(heading[2]!, MOST_BLOCK_TEXT), level: heading[1]!.length as 1 | 2 | 3 }); }
    else if (item) { end(); blocks.push({ t: "li", text: item[1]! }); }
    else if (line) lines.push(line);
    else end();
  }
  end();
  return blocks;
}
/** Pasted text as pages. */
export function textDoc(text: string): Doc {
  const sheets = sheetsOf(textBlocks(text));
  return { sheets: sheets.slice(0, MOST_SHEETS), total: sheets.length, embedded: 0, hidden: 0 };
}

/** What the free checks read. `drawn` is a PDF or a picture, shown as designed. `smallest` is the smallest text's height as a share of the page's, for a PDF. A sheet's `text` is 4,000 characters at most. `trimmed` is set when pages were shown shortened. `edges` is the text of a Word file's page headers and footers. */
export type DocFacts = { drawn: boolean; total: number; shown: number; scanned: boolean; embedded: number; hidden: number; lost?: Doc["lost"]; trimmed?: true; unread?: number[]; edges?: string; sheets: { title: string; words: number; text: string; smallest: number | null }[] };

/** The files each document can be. */
export function showsDoc(type: SubjectType, mime: string): boolean {
  if (type === "deck") return mime === PDF || mime === PPTX;
  return (type === "proposal" || type === "onePager" || type === "cv") && (mime === PDF || mime === DOCX || (type === "onePager" && isPicture(mime)));
}
export const FORMS = ["onePager", "caseStudy", "leadMagnet"] as const;
export type DocForm = (typeof FORMS)[number];
export const FORM_TITLES: Record<DocForm, string> = { onePager: "One-pager", caseStudy: "Case study", leadMagnet: "Lead magnet" };

/** The mark a start puts on a case study or a lead magnet, which people read for as long as it holds them. Only a one-pager is skimmed against a clock. Tests from before the mark all had one. */
export const untimed = (form: string | undefined): Record<string, string> => (form === "caseStudy" || form === "leadMagnet" ? { clock: "none" } : {});

/** What a sender hopes people remember, one thing a line, as typed: a list's marks are left out. */
export const pointsIn = (typed: string): string[] => typed.split(/\r\n|\n|\r/).map((l) => l.trim().replace(/^[-*•]\s+/, "").trim()).filter(Boolean);
const fieldOf = (subject: Subject) => (name: string) => (subject.fields[name] ?? "").trim();
const oneOf = <T extends string>(all: readonly T[], typed: string): T | "" => all.find((x) => x === typed) ?? "";

/** A deck, a proposal or a one-pager. `drawn` is whether people see its design. */
export function readDoc(subject: Subject): { file: SubjectFile | null; drawn: boolean; form: DocForm; sender: string; points: string[]; seed: string } {
  const field = fieldOf(subject), file = subject.files.find((f) => showsDoc(subject.type, f.mime)) ?? null;
  return {
    file, drawn: file !== null && !isOffice(file.mime), form: oneOf(FORMS, field("form")) || "onePager", sender: field("sender").replace(/\s+/g, " "),
    points: pointsIn(field("points")).slice(0, MOST_POINTS), seed: field("seed"),
  };
}

export const JOB_WHERE = ["site", "hybrid", "remote"] as const, JOB_HOURS = ["full", "part", "contract"] as const;
/** `term` is what people searched for, or the job in the title when nobody said, and `wanted` is who the employer hopes to hear from, told only to the report's writer. */
export type JobAd = { title: string; company: string; place: string; pay: string; where: (typeof JOB_WHERE)[number] | ""; hours: (typeof JOB_HOURS)[number] | ""; text: string; term: string; wanted: string; seed: string };
export function readJob(subject: Subject): JobAd {
  const field = fieldOf(subject), title = subject.title.trim();
  return { title, company: field("company"), place: field("place"), pay: field("pay"), where: oneOf(JOB_WHERE, field("where")), hours: oneOf(JOB_HOURS, field("hours")), text: (subject.text ?? "").trim(), term: field("term") || jobIn(title, field("company"), field("place")) || title, wanted: field("wanted"), seed: field("seed") };
}
const JOB_LEAD = 150;
/** The start of a post's own words, which is what the list shows of every post. */
export function jobLead(text: string, most = JOB_LEAD): string {
  const blocks = textDoc(text).sheets.flatMap((s) => s.blocks), said = blocks.flatMap((b) => (b.t === "p" || b.t === "li" ? [b.text] : []));
  return cutWords((said.length ? said : blocks.flatMap((b) => ("text" in b ? [b.text] : []))).join(" ").replace(/\s+/g, " ").trim(), most);
}
/** The line that says where a job is, and whether it can be done from home. */
export const placeLine = (p: Pick<JobAd, "place" | "where">): string => [p.place, p.where === "remote" && !/remote/i.test(p.place) ? "Remote" : p.where === "hybrid" && !/hybrid/i.test(p.place) ? "Hybrid" : ""].filter(visible).join(" · ");
/** What the list shows of the tested post besides its summary. */
export const jobFace = (job: JobAd) => ({ title: visible(job.title) ? job.title : "Job without a title", company: visible(job.company) ? job.company : "Company not named", place: placeLine(job), pay: visible(job.pay) ? job.pay : "" });
/**
 * What the tested post's row in the list shows, to tell whether two versions look the same there. The list can cut a summary a few characters
 * shorter, so that it isn't the longest, and a difference in its last word doesn't count.
 */
export function jobRow(subject: Subject): string[] {
  const job = readJob(subject), { title, company, place, pay } = jobFace(job);
  return [title, company, place, pay, jobLead(job.text, JOB_LEAD - 10)].map((s) => s.replace(/\s+/g, " ").trim());
}
/** The same as a short key, for the cloud. */
export const jobRowKey = (subject: Subject): string => fnv1a(JSON.stringify(jobRow(subject))).toString(36);
/** Another post on the job site. */
export type OtherJob = { title: string; company: string; place: string; pay: string; where: JobAd["where"]; summary: string; body: string };

/** The tested post's place in the list for one reader, from 1. Places are shared out evenly, and the second group goes on after the first. */
export function boardPlace(setup: Setup, reader: string): number {
  const i = [...setup.personas, ...(setup.confirm?.personas ?? [])].findIndex((p) => p.id === reader);
  return i < 0 ? 1 : 1 + ((fnv1a(`place:${setup.subject?.fields.seed ?? ""}`) + i) % BOARD_PLACES);
}
