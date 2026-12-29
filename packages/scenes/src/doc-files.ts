// What the runner hands a scene for a document, read back with the same distrust as the file it came from.
import { cutText, fitDoc, KINDS, MOST_SHEETS, readDoc, sayDoc, textDoc, visible, words, type Doc, type DocBlock, type DocFacts, type DocSheet, type Subject } from "@climbos/engine";
import type { SceneFile } from "./index.ts";
import { PAGE_PICTURE } from "./page.ts";
import { shown } from "./picture.ts";

export { visible };

type PageText = { text: string; smallest: number | null };
const MOST_PAGE_TEXT = 4000, MOST_LINE = 60;
/** Stands where a picture that can't be shown was, and where a chart or a drawing was that a PowerPoint or Word file holds as numbers and lines, not as a picture. */
export const NOT_SHOWN = "Picture not shown", NO_CHART = "Chart not shown", NO_DRAWING = "Drawing not shown";
const GAPS: readonly string[] = [NOT_SHOWN, NO_CHART, NO_DRAWING];
/** Whether a block only says that something isn't shown. */
export const isGap = (b: DocBlock): boolean => b.t === "p" && GAPS.includes(b.text);
/** A character can be many units long, so a text is held to this many before its characters are counted. */
const MOST_UNITS = MOST_PAGE_TEXT * 10;
const cut = (text: string) => cutText(text.slice(0, MOST_UNITS).toWellFormed(), MOST_PAGE_TEXT);

function json(files: SceneFile[], from: string, name: string): unknown {
  const file = files.find((f) => f.name === name && f.from === from);
  if (!file) return null;
  try { return JSON.parse(new TextDecoder().decode(file.bytes)); } catch { return null; }
}

/** The words and pictures of a PowerPoint or Word file, each text as `say` says it when one reader gets their own. A picture that didn't come or can't be shown says so in its place. Null when there is nothing to show. */
export function docOf(files: SceneFile[], from: string, say?: (text: string) => string): Doc | null {
  const held = fitDoc(json(files, from, "doc.json"));
  if (!held) return null;
  const doc = say ? sayDoc(held, say) : held;
  let hidden = doc.hidden;
  const there = (block: DocBlock): DocBlock => {
    if (block.t !== "pic" || files.some((f) => f.name === block.name && f.from === from && shown(f))) return block;
    // The runner names them so. They have a count of their own.
    if (/^chart-/.test(block.name)) return { t: "p", text: NO_CHART };
    if (/^drawing-/.test(block.name)) return { t: "p", text: NO_DRAWING };
    hidden++;
    return { t: "p", text: NOT_SHOWN };
  };
  const sheets = doc.sheets.map((s) => ({ ...s, blocks: s.blocks.map(there) }));
  return { ...doc, sheets, hidden };
}

/** The words on each drawn page of a PDF, or none when they aren't what the runner writes. */
export function textsOf(files: SceneFile[], from: string): PageText[] {
  const given = json(files, from, "text.json");
  if (!Array.isArray(given)) return [];
  const isText = (v: unknown): v is PageText => { const t = v as PageText | null; return typeof t?.text === "string" && (t.smallest === null || Number.isFinite(t.smallest)); };
  return given.every(isText) ? given.slice(0, MOST_SHEETS).map(({ text, smallest }) => ({ text: cut(text), smallest })) : [];
}

/** What a PDF's page is called: its first line with words. */
export const firstLine = (text: string): string => cutText(text.split("\n").map((l) => l.replace(/\s+/g, " ").trim()).find(Boolean) ?? "", MOST_LINE).trimEnd();

/** Which page of a PDF a drawn picture is, from its name. */
export const pageNo = (f: SceneFile) => Number(/^page-(\d+)\.png$/.exec(f.name)?.[1]);
const wordsIn = (b: DocBlock) => (b.t === "pic" || isGap(b) ? [] : b.t === "table" ? b.rows.map((r) => r.filter(Boolean).join(" ")) : [b.text]);
function sheetFacts({ title, blocks }: DocSheet): DocFacts["sheets"][number] {
  const text = blocks.flatMap(wordsIn).join("\n");
  return { title, words: words(text), text: cut(text), smallest: null };
}

/** What the free checks read of a document. Null when nobody could see any of it, and for a subject that is no document. `say` as in docOf. */
export function docFacts(subject: Subject, files: SceneFile[], say?: (text: string) => string): DocFacts | null {
  const kind = KINDS[subject.type]?.scene;
  if (kind !== "slides" && kind !== "paper") return null;
  const { file, drawn } = readDoc(subject);
  if (!file || !drawn) {
    const doc = file ? docOf(files, file.name, say) : textDoc(subject.text ?? "");
    return doc?.sheets.some((s) => visible(s.title) || s.blocks.some((b) => b.t === "pic" || wordsIn(b).some(visible))) ? { drawn: false, total: doc.total, shown: doc.sheets.length, scanned: false, embedded: doc.embedded, hidden: doc.hidden, ...(doc.lost ? { lost: doc.lost } : {}), ...(doc.trimmed ? { trimmed: true as const } : {}), ...(doc.unread ? { unread: doc.unread } : {}), ...(doc.edges ? { edges: doc.edges } : {}), sheets: doc.sheets.map(sheetFacts) } : null;
  }
  const facts = (total: number, sheets: DocFacts["sheets"], scanned: boolean): DocFacts => ({ drawn: true, total, shown: sheets.length, scanned, embedded: 0, hidden: 0, sheets });
  // An uploaded picture has no words behind it, like a scanned page.
  if (file.mime !== "application/pdf") return files.some((f) => f.name === file.name && f.from === undefined && shown(f, PAGE_PICTURE)) ? facts(1, [{ title: "", words: 0, text: "", smallest: null }], true) : null;
  const pages = files.filter((f) => f.from === file.name && pageNo(f) > 0), texts = textsOf(files, file.name);
  const drew = (p: SceneFile) => !p.late && p.bytes.length > 0 && pageNo(p) <= MOST_SHEETS, last = Math.max(0, ...pages.filter(drew).map(pageNo));
  // A page that wasn't drawn keeps its place, so the ones after it keep their numbers. Nobody saw it, so it isn't one without a title.
  const sheets = pages.filter((p) => pageNo(p) <= last).sort((a, b) => pageNo(a) - pageNo(b)).map((p) => {
    if (!drew(p)) return { title: "Not drawn", words: 0, text: "", smallest: null };
    const { text, smallest } = texts[pageNo(p) - 1] ?? { text: "", smallest: null };
    return { title: firstLine(text), words: words(text), text, smallest };
  });
  return sheets.length ? { ...facts(pages.length, sheets, texts.length > 0 && sheets.reduce((sum, s) => sum + s.words, 0) < 20), shown: pages.filter(drew).length } : null;
}
