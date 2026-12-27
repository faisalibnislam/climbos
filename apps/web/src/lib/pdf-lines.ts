// The text of a PDF. A PDF only knows where on a page each bit of a line stands, so paragraphs are put together here from the places of the lines,
// and what repeats above and below every page is left out.

/** One line. `x` is where it starts and `end` where it ends, and `y` grows upwards. `tilted` is one written across the page, as a stamp is. */
export type PdfLine = { text: string; x: number; end: number; y: number; size: number; tilted?: true };
type Item = { str?: string; dir?: string; width?: number; transform?: number[]; hasEOL?: boolean };

/** The lines of one page, in the order the file writes them. */
export function linesOn(items: Item[]): PdfLine[] {
  const out: PdfLine[] = [];
  let on: (PdfLine & { rtl: boolean }) | null = null, near = 0;
  const end = () => { const text = on?.text.replace(/\s+/g, " ").trim(); if (on && text) out.push({ ...(on.rtl ? { x: -on.end, end: -on.x } : { x: on.x, end: on.end }), y: on.y, size: on.size, text, ...(on.tilted ? { tilted: true } : {}) }); on = null; };
  for (const { str = "", dir, width = 0, transform: [a = 0, b = 0, , , x = 0, y = 0] = [], hasEOL } of items) {
    const size = Math.hypot(a, b);
    if (str.trim()) {
      // A scanned page can lean, so each bit is held against the one before it and not against the start of the line.
      if (on && Math.abs(y - near) > Math.max(size, on.size) * 0.6) end();
      if (!on) on = { text: "", x, end: x + width, y, size, rtl: dir === "rtl", ...(Math.min(Math.abs(a), Math.abs(b)) > 0.3 * Math.max(Math.abs(a), Math.abs(b)) ? { tilted: true as const } : {}) };
      on.x = Math.min(on.x, x); on.end = Math.max(on.end, x + width); on.size = Math.max(on.size, size); near = y;
    }
    if (on) on.text += str;
    if (hasEOL) end();
  }
  end();
  return out;
}

const share = (all: number[], part: number) => all.sort((a, b) => a - b)[Math.floor(all.length * part)] ?? 0;
const gaps = (down: number[]) => down.slice(1).map((y, i) => down[i]! - y);
const add = (counts: Map<string, number>, key: string) => counts.set(key, (counts.get(key) ?? 0) + 1);
/** Where a scene plays. It can be the same on every page of a script, and it is never a running head. */
const SCENE = /^(?:\d+\w? )?(?:INT|EXT|EST|I\/E)[./ ]/i, HEADING = /(?:^|\W)(?:chapter|ch|scene|part|book|act|day|night|week|letter|canto|episode|section|verse|lesson|step|question)\.? \d+/i;
/**
 * A line that changes only with the page's number, by how far each of its numbers is from the page's own: "Lark / The Van / 12" on page 12 is then the same as "Lark / The Van / 13"
 * on page 13. "Chapter 12" and "Day 12" change like that too when each has a page, so one word and a number isn't enough, unless the word is "page".
 */
function moving(text: string, page: number): string | null {
  const wordy = text.match(/\p{L}+/gu) ?? [];
  if (!/\d/.test(text) || HEADING.test(text) || (wordy.length === 1 && !/^p(?:age|\.)?\W*\d|[/|·•]/i.test(text))) return null;
  return text.toLowerCase().replace(/\d+/g, (n) => `#${Number(n) - page}`);
}
/**
 * Leaves out page numbers and running heads. Pages of a script or a typed book share a grid of lines, so a name or a scene can stand at the same height on every page:
 * a height only counts as a running head's when most of the lines found there come again, and when it is set further apart from the text than its paragraphs are from each other.
 * In doubt a line stays, as a head that comes again does less harm than a speaker who is gone.
 */
function withoutEdges(pages: PdfLine[][]): PdfLine[][] {
  const stamps = new Map<string, number>(), at = (l: PdfLine) => Math.round(l.y);
  for (const lines of pages) for (const t of new Set(lines.filter((l) => l.tilted).map((l) => l.text))) add(stamps, t);
  const heights = pages.map((lines) => [...new Set(lines.map(at))].sort((a, b) => b - a));
  // The gaps inside the text, without the two lines at each end of a page, which may be the heads themselves.
  const usual = share(heights.flatMap((h) => gaps(h.length > 7 ? h.slice(2, -2) : h.slice(1, -1))), 0.9), limit = usual * 1.25;
  const edges = pages.map(() => new Set<number>()), apart = new Map<number, number>(), found = new Map<number, number>(), again = new Map<number, number>(), counts = new Map<string, number>(), bump = (m: Map<number, number>, y: number) => m.set(y, (m.get(y) ?? 0) + 1);
  if (usual) for (const [page, h] of heights.entries()) {
    // One or two lines, and then a wide gap.
    for (const [a, b, c] of [h.slice(0, 3), h.slice(-3).reverse()]) {
      if (c === undefined) continue;
      if (Math.abs(a! - b!) > limit) edges[page]!.add(a!); else if (Math.abs(b! - c) > limit) edges[page]!.add(a!).add(b!);
    }
    for (const y of edges[page]!) bump(apart, y);
  }
  const keys = (l: PdfLine, page: number) => { const move = moving(l.text, page); return SCENE.test(l.text) ? [] : [`${l.text.toLowerCase()}@${at(l)}`, ...(move ? [`${move}@${at(l)}`] : [])]; };
  const comes = (l: PdfLine, page: number) => keys(l, page).some((key) => counts.get(key)! >= (/\p{L}/u.test(l.text) ? 3 : 2));
  const each = (f: (l: PdfLine, page: number) => void) => pages.forEach((lines, page) => { for (const l of lines) if (apart.has(at(l))) f(l, page); });
  each((l, page) => { bump(found, at(l)); for (const key of keys(l, page)) add(counts, key); });
  each((l, page) => { if (comes(l, page)) bump(again, at(l)); });
  const head = (y: number) => (again.get(y) ?? 0) * 2 > found.get(y)! && apart.get(y)! * 2 > found.get(y)!;
  const gone = (l: PdfLine, page: number) => apart.has(at(l)) && head(at(l)) && comes(l, page);
  // The first page often stands a little higher or lower. A head with the page's number in it can be nothing else there either.
  const known = new Set<string>();
  each((l, page) => { const key = moving(l.text, page); if (key && gone(l, page)) known.add(key); });
  return pages.map((lines, page) => lines.filter((l) => (l.tilted ? stamps.get(l.text)! < 3 || stamps.get(l.text)! * 2 <= pages.length : !(gone(l, page) || (edges[page]!.has(at(l)) && known.has(moving(l.text, page) ?? ""))))));
}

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
  // Put together at the end: looking at the end of a growing text for each line would take longer the longer it gets.
  const out: string[] = [];
  let last: PdfLine | null = null, lastPage = 0;
  for (const [page, lines] of kept.entries()) for (const l of lines) {
    if (last) {
      const gap = last.y - l.y, runs = page === lastPage && gap > 0, first = l.text.split(" ")[0]!, letter = (l.end - l.x) / l.text.length;
      // There was room for the next word, so the line ended because its writer ended it.
      const ended = last.end + letter * (first.length + 1) < right.get(column(last.x))!, inward = l.x - last.x;
      const apart = Math.abs(l.size - last.size) > size * 0.15 || (runs ? gap > Math.min(pitch * 1.3, size * 3) || inward > size * 0.7 || (ended && ENDS.test(last.text)) : ended || column(l.x) > margin || (ENDS.test(last.text) && /^[^\p{Ll}]/u.test(l.text)));
      if (apart) out.push("\n\n");
      else if (ended || inward < -4 * size) out.push("\n");
      else if (/\p{L}[-\u00AD\u2010]$/u.test(last.text)) { if (/^\p{Ll}/u.test(l.text)) out.push(out.pop()!.slice(0, -1)); }
      else if (!(NO_SPACES.test(last.text.at(-1)!) && NO_SPACES.test(l.text[0]!))) out.push(" ");
    }
    out.push(l.text);
    last = l; lastPage = page;
  }
  return out.join("");
}
