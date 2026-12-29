// The lines of a Word file, a deck or a PDF that have a blank such as [Company Name], read in the person's own browser when they add it, so New test can show
// what each reader gets. The test server reads the file again and decides (apps/runner/src/office.ts). Nothing of the file is drawn, run or loaded here.
import { blanksIn, endsLetter, MOST_SHEETS, sheetsOf } from "@climbos/engine";
import { isOle, isPdf, officeInfo } from "@climbos/scenes/office";
import { attr, hidden, inner, kid, nameOf, opened, pdfOf, said, UNSAID, xml, type Zip } from "./read-work";

/** The most lines kept of a file, and the most letters of one: they stay in the form. */
const MOST_LINES = 40, MOST_LETTERS = 500, MOST_BYTES = 25 * 1024 * 1024;
const clean = (s: string) => s.replace(/[ \t]+/g, " ").split("\n").map((l) => l.trim()).join("\n").trim();
/** Every paragraph inside, in order. Word and PowerPoint part a paragraph into runs, also in the middle of a blank, so each is joined first. Words in a box come after their paragraph. */
function paragraphs(e: Element, boxed = false): string[] {
  return inner(e).flatMap((c) => {
    const n = nameOf(c);
    if (n === "p" && !boxed) return [clean(said(c)), ...paragraphs(c, true)];
    if (n === "txbxContent") return paragraphs(c);
    if (["del", "moveFrom", "pPr", "rPr"].includes(n) || (n === "r" && hidden(c)) || kid(c, "trPr", "del")) return [];
    return boxed || !UNSAID.has(n) ? paragraphs(c, boxed) : [];
  });
}
/** The words of the pages people see: about as many as the runner shows. */
async function wordLines(zip: Zip, main: string): Promise<string[]> {
  const body = kid(xml(await zip.bytes(main)) ?? undefined, "body");
  if (!body) throw new Error("No words");
  return sheetsOf(paragraphs(body).filter(Boolean).map((text) => ({ t: "p", text })), true).slice(0, MOST_SHEETS).flatMap((s) => s.blocks.flatMap((b) => ("text" in b ? [b.text] : [])));
}
/** What stands on a slide. Its number, date and footer are left out, as they are in the test. */
const slideLines = (e: Element): string[] => inner(e).flatMap((s) => {
  const own = inner(s).find((c) => nameOf(c).startsWith("nv")), off = attr(kid(own, "cNvPr"), "hidden");
  if (["1", "true"].includes(off) || ["sldNum", "dt", "ftr"].includes(attr(kid(own, "nvPr", "ph"), "type"))) return [];
  return nameOf(s) === "txBody" ? paragraphs(s) : slideLines(s);
});
/** The slides in the order they are shown. A slide has a number of its own and, under the same name, one that leads to it, so the text says which is which. */
const SHOWN = /<(?:[\w.-]+:)?sldId\s[^>]*?[\w.-]+:id\s*=\s*["']([^"']+)["']/g;
async function deckLines(zip: Zip, main: string): Promise<string[]> {
  const order = new TextDecoder().decode((await zip.bytes(main)) ?? new Uint8Array(0)), links = xml(await zip.bytes(main.replace(/([^/]*)$/, "_rels/$1.rels"))), out: string[] = [];
  if (!links) throw new Error("No slides");
  const to = new Map([...links.children].map((r) => [attr(r, "Id"), attr(r, "Target")]));
  let shown = 0;
  for (const [, id] of order.matchAll(SHOWN)) {
    if (shown >= MOST_SHEETS) break;
    const path = to.get(id!) ?? "", slide = path ? xml(await zip.bytes(path.startsWith("/") ? path.slice(1) : `ppt/${path}`)) : null;
    if (slide && ["0", "false"].includes(attr(slide, "show"))) continue;
    shown++;
    const tree = kid(slide ?? undefined, "cSld", "spTree");
    if (tree) out.push(...slideLines(tree));
  }
  return out;
}
/** Whole lines, so a label at the start of one is still told from a blank. A long one is cut around its first blank. */
export function linesWithBlanks(lines: string[]): string[] {
  const found = lines.flatMap((l) => l.split("\n")).flatMap((l, n, all) => {
    const blanks = blanksIn(l);
    if (!blanks.length) return [];
    // "Kind regards" comes along: it says that the name under it is the sender's.
    const over = all.slice(0, n).findLast((x) => x.trim());
    if (l.length <= MOST_LETTERS) return over && endsLetter(over) ? [over, l] : [l];
    const at = Math.max(0, l.indexOf(blanks[0]!.raw) - 200);
    return [`${at ? "…" : ""}${l.slice(at, at + MOST_LETTERS - 2).toWellFormed()}…`];
  });
  return found.slice(0, MOST_LINES);
}
/** The lines with a blank, none when it has none, or null when only the test server can read this file. */
export async function linesOf(file: File): Promise<string[] | null> {
  if (file.size > MOST_BYTES) return null;
  try {
    const bytes = new Uint8Array(await file.arrayBuffer());
    if (isPdf(bytes)) return linesWithBlanks((await pdfOf(bytes)).text.split("\n"));
    const info = isOle(bytes) ? null : officeInfo(bytes);
    return info ? linesWithBlanks(await (info.kind === "docx" ? wordLines : deckLines)(opened(bytes), info.main)) : null;
  } catch { return null; }
}
