// The text of a PDF. A PDF only knows where on a page each bit of a line stands, so paragraphs are put together here from the places of the lines,
// and what repeats above and below every page is left out.
import { numberOf } from "@climbos/engine";

/** One line. `x` is where it starts and `end` where it ends, and `y` grows upwards. `tilted` is one written across the page, as a stamp is. `beside` is a number that stands far to the left or right of the rest, and where the line would start and end without it. */
export type PdfLine = { text: string; x: number; end: number; y: number; size: number; tilted?: true; beside?: Beside[] };
type Beside = { text: string; left: boolean; column: number; x: number; end: number };
/** A page's number may have a full stop or lines around it. */
const NUMBER = /^[^\p{L}\p{N}]{0,3}\d{1,4}[^\p{L}\p{N}]{0,3}$/u;
type Item = { str?: string; dir?: string; width?: number; transform?: number[]; hasEOL?: boolean };

/** The lines of one page, in the order the file writes them. */
export function linesOn(items: Item[]): PdfLine[] {
  const out: PdfLine[] = [];
  type Bit = { text: string; x: number; end: number };
  let on: (PdfLine & { rtl: boolean; first: Bit; second?: Bit; before?: Bit; last: Bit }) | null = null, near = 0;
  const end = () => {
    const text = on?.text.replace(/\s+/g, " ").trim();
    if (on && text) {
      const { first, second, before, last, rtl, x, end, y, size, tilted } = on, beside: Beside[] = [];
      if (!rtl && second && NUMBER.test(first.text) && second.x - first.end > size) beside.push({ text: first.text, left: true, column: first.x, x: second.x, end });
      if (!rtl && before && NUMBER.test(last.text) && last.x - before.end > size) beside.push({ text: last.text, left: false, column: last.end, x, end: before.end });
      out.push({ ...(rtl ? { x: -end, end: -x } : { x, end }), y, size, text, ...(tilted ? { tilted } : {}), ...(beside.length ? { beside } : {}) });
    }
    on = null;
  };
  for (const { str = "", dir, width = 0, transform: [a = 0, b = 0, , , x = 0, y = 0] = [], hasEOL } of items) {
    const size = Math.hypot(a, b);
    if (str.trim()) {
      const bit = { text: str.trim(), x, end: x + width };
      // A scanned page can lean, so each bit is held against the one before it and not against the start of the line.
      if (on && Math.abs(y - near) > Math.max(size, on.size) * 0.6) end();
      if (!on) on = { text: "", x, end: x + width, y, size, rtl: dir === "rtl", first: bit, last: bit, ...(Math.min(Math.abs(a), Math.abs(b)) > 0.3 * Math.max(Math.abs(a), Math.abs(b)) ? { tilted: true as const } : {}) };
      else { on.second ??= bit; on.before = on.last; on.last = bit; }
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
const add = <K>(counts: Map<K, number>, key: K) => counts.set(key, (counts.get(key) ?? 0) + 1);
const at = (l: PdfLine) => Math.round(l.y), heightsOf = (lines: PdfLine[]) => [...new Set(lines.map(at))].sort((a, b) => b - a);
/** Left and right pages often have heads of their own, so what comes again is looked for on all pages, and on each side alone. */
const SIDES = [() => true, (page: number) => page % 2 === 0, (page: number) => page % 2 === 1];
/** Where a scene plays. It can be the same on every page of a script, and it is never a running head. */
const SCENE = /^(?:\d+\w? )?(?:INT|EXT|EST|I\/E)[./ ]/i, CONTINUED = /^(?:\d+\w?\.?\s+)?\(?CONTINUED\)?:?(?:\s+\(\d+\))?(?:\s+\d+\w?\.?)?$/;
const HEADINGS = /(?:^|[^\p{L}\p{N}])(chapter|ch|scene|part|book|act|day|night|week|letter|canto|episode|section|verse|lesson|step|question)\.? (\d+|[a-z]+(?:-[a-z]+)?)(?![\p{L}\p{N}])/giu;
/** The chapter, or part or day, that a line names, such as "chapter 3" for "CHAPTER THREE", or null. */
function headingOf(text: string): string | null {
  if (text.length > 100) return null;
  const named = [...text.matchAll(HEADINGS)].flatMap(([, kind, n]) => { const no = numberOf(n!); return no === null ? [] : [`${kind!.toLowerCase().replace(/^ch$/, "chapter")} ${no}`]; });
  return named.at(-1) ?? null;
}
/**
 * A line that changes only with the page's number, by how far each of its numbers is from the page's own: "Lark / The Van / 12" on page 12 is then the same as "Lark / The Van / 13"
 * on page 13. "Chapter 12" and "Day 12" change like that too when each has a page, so one word and a number isn't enough, unless the word is "page".
 */
function moving(text: string, page: number): string | null {
  const wordy = text.match(/\p{L}+/gu) ?? [];
  if (!/\d/.test(text) || headingOf(text) || (wordy.length === 1 && !/^p(?:age|\.)?\W*\d|[/|·•]/i.test(text))) return null;
  return text.toLowerCase().replace(/\d+/g, (n) => `#${Number(n) - page}`);
}
/** The pages without their own numbers, and without what a script writes where a scene goes on over the page. Both go however near the text they stand. */
function withoutNumbers(pages: PdfLine[][]): PdfLine[][] {
  const off = (text: string, page: number) => Number(/\d+/.exec(text)![0]) - page;
  // A number beside the first or last line is the page's when most pages have one there that rises with them.
  const taken = new Set<Beside>();
  for (const side of SIDES) {
    const counts = new Map<string, number>(), key = (b: Beside, page: number) => `${off(b.text, page)}@${b.left}@${Math.round(b.column)}`;
    const each = (f: (b: Beside, page: number) => void) => pages.forEach((lines, page) => { if (!side(page)) return; const h = heightsOf(lines); for (const l of lines) if (l.beside && (at(l) === h[0] || at(l) === h.at(-1))) for (const b of l.beside) f(b, page); });
    each((b, page) => add(counts, key(b, page)));
    const most = pages.filter((_, page) => side(page)).length / 2;
    each((b, page) => { const n = counts.get(key(b, page))!; if (n > 2 && n > most) taken.add(b); });
  }
  const bare = (l: PdfLine): PdfLine => (l.beside ?? []).filter((b) => taken.has(b)).reduce((on, b) => ({ ...on, ...(b.left ? { x: b.x } : { end: b.end }), text: (b.left ? on.text.slice(b.text.length) : on.text.slice(0, -b.text.length)).trim() }), l);
  const ends = (lines: PdfLine[]) => { const h = heightsOf(lines); return new Set([...h.slice(0, 2), ...h.slice(-2)]); };
  const cleared = pages.map((lines) => lines.map(bare)), own = new Map<number, number>();
  const alone = (lines: PdfLine[]) => { const near = ends(lines); return lines.filter((l) => near.has(at(l)) && NUMBER.test(l.text)); };
  cleared.forEach((lines, page) => { for (const n of new Set(alone(lines).map((l) => off(l.text, page)))) add(own, n); });
  return cleared.map((lines, page) => {
    const gone = new Set(alone(lines).filter((l) => own.get(off(l.text, page))! > 2)), left = lines.filter((l) => !gone.has(l)), near = ends(left);
    return left.filter((l) => !(near.has(at(l)) && CONTINUED.test(l.text)));
  });
}
/**
 * Leaves out page numbers and running heads. Pages of a script or a typed book share a grid of lines, so a name or a scene can stand at the same height on every page:
 * a height only counts as a running head's when most of the lines found there come again, and when it is set further apart from the text than its paragraphs are from each other.
 * In doubt a line stays, as a head that comes again does less harm than a speaker who is gone.
 */
function withoutEdges(given: PdfLine[][]): PdfLine[][] {
  const stamps = new Map<string, number>();
  for (const lines of given) for (const t of new Set(lines.filter((l) => l.tilted).map((l) => l.text))) add(stamps, t);
  const pages = withoutNumbers(given.map((lines) => lines.filter((l) => !l.tilted || stamps.get(l.text)! < 3 || stamps.get(l.text)! * 2 <= given.length)));
  const heights = pages.map(heightsOf);
  // The gaps inside the text, without the two lines at each end of a page, which may be the heads themselves.
  const usual = share(heights.flatMap((h) => gaps(h.length > 7 ? h.slice(2, -2) : h.slice(1, -1))), 0.9), limit = usual * 1.25;
  if (!usual) return pages;
  const edges = heights.map((h) => {
    const out = new Set<number>();
    // One or two lines, and then a wide gap.
    for (const [a, b, c] of [h.slice(0, 3), h.slice(-3).reverse()]) {
      if (c === undefined) continue;
      if (Math.abs(a! - b!) > limit) out.add(a!); else if (Math.abs(b! - c) > limit) out.add(a!).add(b!);
    }
    return out;
  });
  // A real heading doesn't name the chapter the text is in already. One that does is a head, even where a chapter has only a page or two with one.
  const headings = new Map<PdfLine, string>(), repeats = new Set<PdfLine>(), next = new Set<PdfLine>();
  let last: PdfLine | undefined;
  for (const l of pages.flat()) {
    const h = headingOf(l.text);
    if (!h) continue;
    headings.set(l, h);
    if (last && headings.get(last) === h) { repeats.add(l); next.add(last); }
    last = l;
  }
  const gone = new Set<PdfLine>(), known = new Set<string>();
  for (const side of SIDES) {
    const apart = new Map<number, number>(), found = new Map<number, number>(), again = new Map<number, number>(), counts = new Map<string, number>();
    edges.forEach((ys, page) => { if (side(page)) for (const y of ys) add(apart, y); });
    const keys = (l: PdfLine, page: number) => { const move = moving(l.text, page); return SCENE.test(l.text) || headings.has(l) ? [] : [`${l.text.toLowerCase()}@${at(l)}`, ...(move ? [`${move}@${at(l)}`] : [])]; };
    const comes = (l: PdfLine, page: number) => repeats.has(l) || next.has(l) || keys(l, page).some((key) => counts.get(key)! >= (/\p{L}/u.test(l.text) ? 3 : 2));
    const each = (f: (l: PdfLine, page: number) => void) => pages.forEach((lines, page) => { if (side(page)) for (const l of lines) if (apart.has(at(l))) f(l, page); });
    each((l, page) => { add(found, at(l)); for (const key of keys(l, page)) add(counts, key); });
    each((l, page) => { if (comes(l, page)) add(again, at(l)); });
    each((l, page) => {
      const y = at(l);
      if (!((again.get(y) ?? 0) * 2 > found.get(y)! && apart.get(y)! * 2 > found.get(y)! && comes(l, page))) return;
      // The first line to name a chapter stays, as it may be the only one that does.
      if (headings.has(l) && !repeats.has(l)) return;
      gone.add(l);
      const key = moving(l.text, page);
      if (key) known.add(key);
    });
  }
  // The first page often stands a little higher or lower. A head with the page's number in it can be nothing else there either.
  return pages.map((lines, page) => lines.filter((l) => !(gone.has(l) || (edges[page]!.has(at(l)) && known.has(moving(l.text, page) ?? "")))));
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
