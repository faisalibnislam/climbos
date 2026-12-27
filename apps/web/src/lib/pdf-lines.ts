// The text of a PDF. A PDF only knows where on a page each bit of a line stands, so paragraphs are put together here from the places of the lines,
// and what repeats above and below every page is left out.

/** One line. `x` is where it starts and `end` where it ends, and `y` grows upwards. */
export type PdfLine = { text: string; x: number; end: number; y: number; size: number };
type Item = { str?: string; dir?: string; width?: number; transform?: number[]; hasEOL?: boolean };

/** The lines of one page, in the order the file writes them. */
export function linesOn(items: Item[]): PdfLine[] {
  const out: PdfLine[] = [];
  let on: (PdfLine & { rtl: boolean }) | null = null;
  const end = () => { const text = on?.text.replace(/\s+/g, " ").trim(); if (on && text) out.push({ ...(on.rtl ? { x: -on.end, end: -on.x } : { x: on.x, end: on.end }), y: on.y, size: on.size, text }); on = null; };
  for (const { str = "", dir, width = 0, transform: [a = 0, b = 0, , , x = 0, y = 0] = [], hasEOL } of items) {
    // A stamp across the page isn't part of the text.
    if (Math.abs(a) > 0.1 && Math.abs(b) > 0.1) continue;
    const size = Math.hypot(a, b);
    if (str.trim()) {
      if (on && Math.abs(y - on.y) > Math.max(size, on.size) * 0.6) end();
      if (!on) on = { text: "", x, end: x + width, y, size, rtl: dir === "rtl" };
      on.x = Math.min(on.x, x); on.end = Math.max(on.end, x + width); on.size = Math.max(on.size, size);
    }
    if (on) on.text += str;
    if (hasEOL) end();
  }
  end();
  return out;
}

/** Leaves out page numbers and what stands at the same height above or below at least three pages. A title or a chapter's own heading stands somewhere else, so it stays. */
function withoutEdges(pages: PdfLine[][]): PdfLine[][] {
  const edges = pages.map((lines) => { const down = [...lines].sort((a, b) => b.y - a.y); return new Set([...down.slice(0, 2), ...down.slice(-2)]); });
  // Each number is also counted as how far it is from the page's own, so "The Van 12" on page 12 is the same as "The Van 13" on page 13, and "Chapter 2" is never the same as "Chapter 3".
  const keys = (l: PdfLine, page: number) => { const at = `@${Math.round(l.y)}`, low = l.text.toLowerCase(); return [`${low}${at}`, ...(/\d/.test(low) ? [`${low.replace(/\d+/g, (n) => `#${Number(n) - page}`)}${at}`] : [])]; };
  const counts = new Map<string, number>();
  edges.forEach((lines, page) => { for (const l of lines) for (const key of keys(l, page)) counts.set(key, (counts.get(key) ?? 0) + 1); });
  return pages.map((lines, page) => lines.filter((l) => !edges[page]!.has(l) || !keys(l, page).some((key) => counts.get(key)! >= (/\p{L}/u.test(l.text) ? 3 : 2))));
}

const share = (all: number[], part: number) => all.sort((a, b) => a - b)[Math.floor(all.length * part)] ?? 0;
const ENDS = /[.!?…:。！？।؟][”’"'»)\]]*$/, NO_SPACES = /[\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}，。、！？：；「」『』（）]/u;

/** The pages' lines as text, with an empty line between paragraphs. */
export function pdfText(pages: PdfLine[][]): string {
  const kept = withoutEdges(pages), all = kept.flat();
  if (!all.length) return "";
  const size = share(all.map((l) => l.size), 0.5), column = (x: number) => Math.round(x / size);
  // How far apart two lines of one paragraph are: in a script half the lines have an empty one above them, so it is among the smaller gaps. And where the lines that start at one place end at most.
  const pitch = share(kept.flatMap((lines) => lines.slice(1).map((l, i) => lines[i]!.y - l.y).filter((gap) => gap > 0 && gap < size * 4)), 0.25) || size * 1.2;
  const right = new Map<number, number>(), starts = new Map<number, number>();
  for (const l of all) { const c = column(l.x); right.set(c, Math.max(right.get(c) ?? -Infinity, l.end)); starts.set(c, (starts.get(c) ?? 0) + 1); }
  const margin = [...starts].sort((a, b) => b[1] - a[1])[0]![0];
  let text = "", last: PdfLine | null = null, lastPage = 0;
  for (const [page, lines] of kept.entries()) for (const l of lines) {
    if (last) {
      const gap = last.y - l.y, runs = page === lastPage && gap > 0, first = l.text.split(" ")[0]!, letter = (l.end - l.x) / l.text.length;
      // There was room for the next word, so the line ended because its writer ended it.
      const ended = last.end + letter * (first.length + 1) < right.get(column(last.x))!, inward = l.x - last.x;
      const apart = Math.abs(l.size - last.size) > size * 0.15 || (runs ? gap > Math.min(pitch * 1.3, size * 3) || inward > size * 0.7 || (ended && ENDS.test(last.text)) : ended || column(l.x) > margin || (ENDS.test(last.text) && /^[^\p{Ll}]/u.test(l.text)));
      if (apart) text += "\n\n";
      else if (ended || inward < -4 * size) text += "\n";
      else if (/\p{L}[-\u00AD\u2010]$/u.test(text)) { if (/^\p{Ll}/u.test(l.text)) text = text.slice(0, -1); }
      else if (!(NO_SPACES.test(text.at(-1)!) && NO_SPACES.test(l.text[0]!))) text += " ";
    }
    text += l.text;
    last = l; lastPage = page;
  }
  return text;
}
