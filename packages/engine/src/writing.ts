// Novels, stories, scripts and articles as the pieces people read them in: how many words there are, where the chapters or scenes start, and how much one step holds.
// It runs in the person's own browser while they add the work, so it uses nothing but the language itself.
// No word is ever lost: the pieces put back together are the text, letter for letter.
import type { Piece } from "./material.ts";
import { cutWords, visible } from "./post.ts";

export type WorkForm = "novel" | "story" | "script" | "videoScript" | "article";
/** A chapter, a scene or whatever else the text is parted into. Its text holds its heading too. */
export type Section = { title: string; text: string };
/** A heading: where its line starts and ends in the text, and how deep it is, 1 for the highest. A prologue and its like are 0: they stand beside the chapters, however deep those are. */
export type Mark = { at: number; end: number; title: string; level: number };

/** The most words of a work, and of one step. */
export const MOST_WORDS = 150_000, MOST_IN_PIECE = 4000;
/** The same in letters, as a computer counts them. Ordinary writing stays far below both; they are for a text with almost no spaces, whose few words would make one huge step. */
export const MOST_LETTERS = 1_500_000, MOST_LETTERS_IN_PIECE = 30_000;
/** The most words of an article or a short story, which has 24 steps at most. */
const MOST_SHORT = 90_000;
const STEPS: Record<WorkForm, number> = { article: 24, story: 24, script: 45, videoScript: 45, novel: 45 };
/** About how many words a step of an article has, a step of a script and of a video script, and the first page of a novel. */
const ARTICLE_STEP = 400, SCRIPT_STEP = 1500, VIDEO_STEP = 400, FIRST_PAGE = 300;
/** The steps of a novel in which no chapters are joined, as long as the book fits. */
const ALONE = 10;
/** From this many words on, what stands before the first heading is a part of its own. */
const FEW = 30;
const OPENING = "Opening", CONTENTS = "Contents", WHOLE = "The whole text";

/** How much of a text is looked at at once: a little over this many letters. Firefox takes four times as long for twice as much Chinese, so a novel in one go would take minutes. */
const STRETCH = 2000;
// Languages that write no spaces, where words are looked up and two next to each other are two.
const UNSPACED = /[\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}\p{sc=Thai}\p{sc=Lao}\p{sc=Khmer}\p{sc=Myanmar}]$/u, IN_WORD = /[\p{L}\p{N}\p{M}]$/u;
/** Where a stretch ends: after a line, else before a word that follows a space, else after a mark that ends a sentence. Only a text with none of those is cut anywhere, though never inside a character. */
function stretch(text: string, from: number): number {
  const least = from + STRETCH, most = least + STRETCH;
  if (most >= text.length) return text.length;
  const part = text.slice(least, most), line = part.indexOf("\n");
  if (line >= 0) return least + line + 1;
  const at = /\s(?=[\p{L}\p{N}])/u.exec(part) ?? /[。！？，、；：](?=[\p{L}\p{N}])/u.exec(part);
  if (at) return least + at.index + 1;
  let to = most;
  while (to > least && /^[\uDC00-\uDFFF\u200D\p{M}]/u.test(text.slice(to, to + 2))) to--;
  return to;
}
const byWord = new Intl.Segmenter("en", { granularity: "word" });
let known = { text: "", starts: [] as number[] };
/** Where each word of a text starts. The last long text is remembered, as it is counted, parted and laid out one after the other. */
function wordStarts(text: string): number[] {
  if (known.text === text) return known.starts;
  const starts: number[] = [];
  for (let from = 0, to = 0; from < text.length; from = to) {
    to = stretch(text, from);
    // A word longer than a stretch goes on in the next one, and isn't counted again.
    const end = text.slice(Math.max(0, from - 2), from), on = IN_WORD.test(end) && !UNSPACED.test(end);
    for (const s of byWord.segment(text.slice(from, to))) if (s.isWordLike && !(on && s.index === 0)) starts.push(from + s.index);
  }
  if (text.length > STRETCH) known = { text, starts };
  return starts;
}
/** The words of a text in any language, also in one that writes no spaces. */
export const countWords = (text: string): number => wordStarts(text).length;
const isScript = (form: WorkForm) => form === "script" || form === "videoScript", isBook = (form: WorkForm) => form === "novel" || form === "story";

/** Why a work of so many words, and letters, is too long for its form, in one sentence, or null when it fits. */
export function tooLong(count: number, form: WorkForm, letters = 0): string | null {
  if (letters > MOST_LETTERS) return `This text has over ${MOST_LETTERS.toLocaleString("en-US")} letters, which is more than a test takes, so use a shorter part of it.`;
  const most = form === "story" || form === "article" ? MOST_SHORT : MOST_WORDS, n = (v: number) => v.toLocaleString("en-US"), round = Math.round(count / 1000) * 1000;
  if (count <= most) return null;
  const about = `has about ${n(round > most ? round : count)} words`;
  if (form === "story" && count <= MOST_WORDS) return `This story ${about}, so choose Novel, which takes up to ${n(MOST_WORDS)}.`;
  return `This ${form === "article" ? "article" : form === "story" ? "story" : "text"} ${about} and a test takes up to ${n(most)}, so use a shorter part of it.`;
}

// ---- Headings

const ONES = "one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen".split(" "), TENS = "twenty thirty forty fifty sixty seventy eighty ninety".split(" ");
const FIRSTS = "first second third fourth fifth sixth seventh eighth ninth tenth eleventh twelfth thirteenth fourteenth fifteenth sixteenth seventeenth eighteenth nineteenth twentieth".split(" ");
const NAMED = [...FIRSTS, ...TENS.map((t) => `${t}(?:[- ](?:${ONES.slice(0, 9).join("|")}))?`), ...[...ONES].sort((a, b) => b.length - a.length)].join("|");
const NUMBER = `(?:\\d{1,4}|[ivxlcdm]{1,9}|(?:the )?(?:${NAMED}))(?![\\p{L}\\p{N}])`;
/** The number something is written as, in digits, Roman numerals or English words, or null. */
export function numberOf(s: string): number | null {
  const t = s.toLowerCase().replace(/^the /, "");
  if (/^\d+$/.test(t)) return Number(t);
  const one = ONES.indexOf(t), first = FIRSTS.indexOf(t), [ten, unit] = t.split(/[- ]/), tens = TENS.indexOf(ten!);
  if (one >= 0 || first >= 0) return Math.max(one, first) + 1;
  if (tens >= 0) return (tens + 2) * 10 + (unit ? ONES.indexOf(unit) + 1 : 0);
  if (!/^m*(?:cm|cd|d?c{0,3})(?:xc|xl|l?x{0,3})(?:ix|iv|v?i{0,3})$/.test(t) || !t) return null;
  const worth: Record<string, number> = { i: 1, v: 5, x: 10, l: 50, c: 100, d: 500, m: 1000 }, n = [...t].map((c) => worth[c]!);
  return n.reduce((sum, v, i) => sum + (v < (n[i + 1] ?? 0) ? -v : v), 0);
}
const PART = new RegExp(`^(?:part|book|volume|act|section) ${NUMBER}(.*)$`, "iu"), CHAPTER = new RegExp(`^(?:chapter|ch\\.) ?${NUMBER}(.*)$`, "iu"), SCENE = new RegExp(`^(?:scene|sequence|episode|segment|part) ${NUMBER}(.*)$`, "iu");
// Chapters in some other languages. What follows is a number in digits or in words nobody lists here, so the line must be short and no sentence.
const ABROAD = /^(?:(?:chapitre|cap[ií]tulo|capitolo|kapitel|kapittel|hoofdstuk|rozdział|глава|розділ|bölüm|অধ্যায়|অধ্যায়|পরিচ্ছেদ|अध्याय|الفصل|فصل|باب|פרק) \S.*|第 ?[\d０-９〇零一二三四五六七八九十百千两兩]+ ?[章回节節卷部话話幕](?: ?\S.*)?)$/iu;
const APART = /^(?:prologue|epilogue|preface|foreword|introduction|afterword|interlude|intermission|coda|postscript|appendix|dedication|epigraph|acknowledge?ments|copyright|contents|table of contents|author[’']s note|a note from the author|about the author)$/i;
const BEATS = /^(?:cold open|teaser|tag|prologue|epilogue|intro|introduction|hook|outro|ending|conclusion|call to action|cta|sponsor|ad break|segment|main (?:part|content))$/i;
/** A first chapter, by its number: a list of contents has one too, before the story's own. */
const FIRST = new RegExp(`^(?:chapter|ch\\.)? ?(${NUMBER})`, "iu"), FIRST_ABROAD = /^(?:\P{Nd}*[1١۱१১１](?!\p{Nd})|第 ?一 ?[章回节節卷部话話幕])/u;
const isFirst = (title: string) => { const m = FIRST.exec(title); return m && (/^ch/i.test(title) || /^(?:$|[.):])/.test(title.slice(m[0].length))) ? numberOf(m[1]!) === 1 : ABROAD.test(title) && FIRST_ABROAD.test(title); };
/** What stands before a story really starts. */
const FRONT = /^(?:cover|title ?page|half ?title|also by\b.*|copyright.*|dedication|epigraph|(?:table of )?contents)$/i;
const SLUG = /^(?:\d{1,4}[a-z]?[.)]? )?((?:INT|EXT|EST|I\/E)[./ ].*\p{L}.*)$/u, SLUG_ANY = /^(?:\d{1,4}[a-z]?[.)]? )?((?:int|ext|est|i\/e)(?:\.?\/(?:int|ext))?[./] ?\p{L}.*)$/iu;
/** A name in capitals on a line of its own: what comes under it is said by someone. */
const isCue = (l: Line | undefined) => l !== undefined && l.text.length <= 40 && /^[^\p{Ll}]*\p{Lu}[^\p{Ll}]*$/u.test(l.text) && !/[.!?:]$/.test(l.text);
/** Whether what follows a number is a title, and not the rest of a sentence. "Part two of the plan was simple." starts like a heading. */
const titleAfter = (rest: string) => !rest || (/^ ?[.:)\]—–-]/.test(rest) || (/^ [\p{Lu}\p{Lo}\p{N}“"‘'(]/u.test(rest) && !/[.!?,;]$/.test(rest))) && rest.split(" ").length <= 14;

type Line = { at: number; end: number; text: string; apart: boolean; next: boolean };
/** The lines with something on them. `apart` and `next` say whether an empty line stands before and after one. */
function linesOf(text: string): Line[] {
  const out: Line[] = [];
  let empty = true, at = 0;
  for (const m of text.matchAll(/([^\r\n]*)(\r\n|\r|\n|$)/g)) {
    const said = m[1]!.trim();
    at = m.index;
    if (!said) { empty = true; if (out.length) out.at(-1)!.next = true; if (!m[2]) break; continue; }
    out.push({ at, end: at + m[1]!.length, text: said, apart: empty, next: !m[2] });
    empty = false;
    if (!m[2]) break;
  }
  return out;
}
/** A heading's words, without the marks around them. */
const bare = (s: string) => s.replace(/!?\[([^\][]{0,200})\]\([^()]{0,500}\)/g, "$1").replace(/[*_`~]{1,3}(?=\S)|(?<=\S)[*_`~]{1,3}/g, "").replace(/\s+/g, " ").trim();
const LONGEST = 120;

/** What a line heads in a book, a script or an article, or null. `cue` says whether the line above it is the name of someone who speaks. */
function headed({ text: line, apart }: Line, cue: boolean, form: WorkForm): Omit<Mark, "at" | "end"> | null {
  const md = /^(#{1,6})\s+(\S.*)$/.exec(line);
  if (md) { const title = bare(md[2]!.replace(/\s+#+$/, "")); return title ? { title, level: md[1]!.length } : null; }
  const t = bare(line);
  if (isScript(form)) {
    // A scene in capitals is one anywhere. Anything that could as well be said by someone needs an empty line above it, and nobody's name above that.
    const own = apart && !cue, slug = SLUG.exec(t) ?? (own ? SLUG_ANY.exec(t) : null), forced = own ? /^\.(?=\p{L})(.+)$/u.exec(t) : null, part = PART.exec(t), scene = SCENE.exec(t);
    // A scene's number stands on both sides, and Fountain writes it between #.
    if (slug || forced) return { title: (slug ?? forced)![1]!.replace(/\s*#[^#]*#$/, "").replace(slug && /^\d/.test(t) ? /\s+\d{1,4}[a-z]?[.)]?$/i : /$^/, ""), level: 2 };
    const plain = own || !/\p{Ll}/u.test(t);
    if (plain && part && titleAfter(part[1]!)) return { title: t, level: 1 };
    if (plain && scene && titleAfter(scene[1]!)) return { title: t, level: 2 };
    const beat = own || /^\[.*\]|:$/.test(t) ? /^\[?([^\][():]+?)\]? ?:?( \([^()]*\))?:?$/.exec(t) : null;
    return beat && BEATS.test(beat[1]!) ? { title: `${beat[1]}${beat[2] ?? ""}`, level: 1 } : null;
  }
  if (!isBook(form)) return null;
  const part = PART.exec(t), chapter = CHAPTER.exec(t);
  if (part && titleAfter(part[1]!)) return { title: t, level: 1 };
  if (APART.test(t.replace(/[.:]$/, ""))) return { title: t, level: 0 };
  if ((chapter && titleAfter(chapter[1]!)) || (ABROAD.test(t) && t.split(" ").length <= 12 && !/[.!?,;。！？，।؟]$/.test(t))) return { title: t, level: 2 };
  return null;
}

/** Chapters that are only a number, or a number and a title. They count only when they follow on from 1, and when they aren't the page numbers of a text copied from a PDF. */
function numbered(lines: Line[], marks: Mark[]): Mark[] {
  const parts = marks.filter((m) => m.level === 1).map((m) => m.at), found: Mark[] = [];
  let last = 0, part = 0, broke = 0, before: Line | undefined, open = false;
  for (const l of lines) {
    // A sentence that goes on after the number was only parted by the end of a page.
    if (open && /^[\p{Ll}\p{Lo}]/u.test(l.text)) broke++;
    open = false;
    if (part < parts.length && l.at >= parts[part]!) { part++; last = 0; }
    const m = l.text.length > LONGEST ? null : /^[-–—*_ ]{0,4}(\d{1,3}|[ivxlc]{1,8}|[a-z]+(?:[- ][a-z]+)?)[.)]?[-–—*_ ]{0,4}$/i.exec(l.text) ?? (l.apart && l.next && !/[.!?,;]$/.test(l.text) ? /^(\d{1,3}|[IVXLC]{1,8})[.)] ["“‘']?[\p{Lu}\p{Lo}\p{N}]/u.exec(l.text) : null);
    const n = m && numberOf(m[1]!);
    // The numbers start again after a list of contents, and in books that count the scenes of each chapter.
    if (n && (n === last + 1 || (n === 1 && last > 1))) {
      last = n;
      open = found.length > 0 && before !== undefined && !/[.!?…:"”’»*。！？।؟]$/.test(before.text);
      found.push({ at: l.at, end: l.end, title: bare(l.text), level: 3 });
    }
    before = l;
  }
  return found.length < 2 || broke * 3 > found.length - 1 ? [] : found;
}

/** The parts of a text whose headings are known. */
export function sectionsAt(text: string, given: Mark[], form: WorkForm): Section[] {
  if (!visible(text)) return [];
  // A title that goes on and on is a paragraph someone made a heading, and only its start is shown.
  let marks = given.map((m) => ({ ...m, title: m.title.slice(0, LONGEST * 4), level: Math.min(m.level, 9) })).filter((m) => m.title.trim()).sort((a, b) => a.at - b.at).filter((m, i, all) => !i || m.at > all[i - 1]!.at);
  if (!isScript(form) && marks.some((m) => m.level > 0)) {
    // The highest level that parts the work, and one deeper while that only gives "Part One" and "Part Two", or parts nobody reads in one sitting.
    const levels = [...new Set(marks.map((m) => m.level))].filter(Boolean).sort((a, b) => a - b), upTo = (l: number) => marks.filter((m) => m.level <= l);
    let on = levels.findIndex((l) => marks.filter((m) => m.level === l).length > 1);
    if (on < 0) on = levels.length - 1;
    const count = on < levels.length - 1 ? countWords(text) : 0;
    while (on < levels.length - 1 && (marks.every((m) => m.level !== levels[on] || PART.test(bare(m.title))) || count / upTo(levels[on]!).length > MOST_IN_PIECE)) on++;
    marks = upTo(levels[on]!);
  }
  if (!marks.length) return [{ title: WHOLE, text }];
  let parts = marks.map((m, i) => ({ title: cutWords(m.title.replace(/\s+/g, " ").trim(), LONGEST), at: m.at, head: m.end, end: marks[i + 1]?.at ?? text.length, bare: !/[\p{L}]/u.test(text.slice(m.end, marks[i + 1]?.at ?? text.length)) }));
  // A few words above the first chapter, such as the book's title, are read with it.
  if (countWords(text.slice(0, parts[0]!.at)) >= FEW) parts.unshift({ title: OPENING, at: 0, head: 0, end: parts[0]!.at, bare: false });
  parts[0]!.at = 0;
  if (isBook(form)) {
    // A list of contents can have its titles on lines of their own, so its chapters look like very short ones. What gives it away is that the numbers start again after it.
    const counted = parts.some((p) => PART.test(p.title)) ? (t: string) => /^\S+ (?:1|i|one|the first)(?![\p{L}\p{N}])/iu.test(t) && PART.test(t) : isFirst, short = (p: (typeof parts)[number]) => p.end - p.head <= LONGEST;
    const first = parts.findIndex((p) => counted(p.title)), again = first < 0 ? -1 : parts.findIndex((p, i) => i > first && counted(p.title));
    let to = first, from = first;
    while (to < again && short(parts[to]!)) to++;
    while (from > 0 && APART.test(parts[from - 1]!.title) && short(parts[from - 1]!)) from--;
    if (to - first > 1) parts = [...parts.slice(0, from), { title: CONTENTS, at: parts[from]!.at, head: parts[from]!.head, end: parts[to - 1]!.end, bare: false }, ...parts.slice(to)];
  }
  // Headings with nothing under them: a few are "Part One" and its first chapter, and many are a list of contents.
  const out: Section[] = [];
  for (let i = 0; i < parts.length; i++) {
    let to = i;
    while (to < parts.length && parts[to]!.bare) to++;
    const list = isBook(form) && to - i >= 4, last = to === parts.length;
    if (list) { out.push({ title: CONTENTS, text: text.slice(parts[i]!.at, parts[to - 1]!.end) }); i = to - 1; continue; }
    if (last) { for (const p of parts.slice(i)) out.push({ title: p.title, text: text.slice(p.at, p.end) }); break; }
    // A long row of scenes without a word is named after its first and last.
    const names = parts.slice(i, to + 1).map((p) => p.title);
    out.push({ title: cutWords((names.length > 4 ? [names[0]!, names.at(-1)!] : names).join(", "), LONGEST), text: text.slice(parts[i]!.at, parts[to]!.end) });
    i = to;
  }
  return out;
}

const BREAK = /^(?:(?:[*•·⁂~#=_—–-] ?){3,}|[#⁂§❦❧~*])$/;
/** The chapters, scenes or headed parts of a text, in order. A text without any is one part, and one without a word is none. */
export function sections(text: string, form: WorkForm): Section[] {
  const lines = linesOf(text), marks: Mark[] = [];
  let fenced = false, marked = false;
  for (const [i, l] of lines.entries()) {
    if (/^(?:```|~~~)/.test(l.text)) fenced = !fenced;
    if (fenced || l.text.length > LONGEST * 2) continue;
    // Markdown can also draw a line of = under a heading.
    if (/^={3,}$/.test(l.text) && i && !l.apart && lines[i - 1]!.apart && lines[i - 1]!.text.length <= LONGEST) { marks.push({ at: lines[i - 1]!.at, end: l.end, title: bare(lines[i - 1]!.text), level: 1 }); continue; }
    const head = headed(l, !marked && isCue(lines[i - 1]), form);
    marked = head !== null;
    if (head) marks.push({ at: l.at, end: l.end, ...head });
  }
  if (isBook(form)) for (const m of numbered(lines, marks)) marks.push(m);
  if (marks.length || !isBook(form)) return sectionsAt(text, marks, form);
  const out: Section[] = [];
  // `worded` says whether anything but breaks stands since the last cut, so nothing is looked at twice.
  let from = 0, worded = false;
  const put = (to: number) => { if (worded) out.push({ title: `Scene ${out.length + 1}`, text: text.slice(from, to) }); else if (out.length) out.at(-1)!.text += text.slice(from, to); else return; from = to; worded = false; };
  for (const l of lines) if (BREAK.test(l.text)) put(/^[^\S\r\n]*(?:\r\n|\r|\n)?/.exec(text.slice(l.end, l.end + 200))![0].length + l.end); else worded ||= visible(l.text);
  put(text.length);
  return out.length > 1 ? out : visible(text) ? [{ title: WHOLE, text }] : [];
}

// ---- Steps

/** About how many letters one place of the finer measure stands for, so that 4,000 of them are under 30,000 letters. */
const FINE = 7.4;
/** A finer measure than words, for a text whose words are too long to go by. A word counts as one, or as many as it has times that number of letters. Each place is where a word starts, or inside one of over 200 letters between two whole characters. */
function fineStarts(text: string, words: number[]): number[] {
  const starts: number[] = [], clusters = new Intl.Segmenter("en", { granularity: "grapheme" });
  let sum = 0;
  const put = (at: number, weight: number) => { sum += weight; while (starts.length < sum) starts.push(at); };
  for (let i = -1; i < words.length; i++) {
    const from = i < 0 ? 0 : words[i]!, to = words[i + 1] ?? text.length, long = to - from;
    if (!long) continue;
    // A little over one for each word, so rounding never lets 4,001 of them through.
    const weight = Math.max(i < 0 ? 0 : 1.0005, long / FINE);
    if (long <= 200) { put(from, weight); continue; }
    for (const { index, segment } of clusters.segment(text.slice(from, to))) {
      // A character with over a hundred marks on it was made to be long, so it isn't kept whole.
      let at = from + index;
      for (const c of segment.length > 100 ? segment : [segment]) { put(at, (weight * c.length) / long); at += c.length; }
    }
  }
  return starts;
}
/** Knows how many of these places stand before any other in a text, and where the nth is. */
function ruler(text: string, starts: number[]) {
  const before = (at: number) => { let lo = 0, hi = starts.length; while (lo < hi) { const mid = (lo + hi) >> 1; if (starts[mid]! < at) lo = mid + 1; else hi = mid; } return lo; };
  return { before, start: (n: number) => (n >= starts.length ? text.length : starts[Math.max(0, n)]!), total: starts.length };
}
type Ruler = ReturnType<typeof ruler>;
const NEWLINE = "(?:\\r\\n|\\r(?!\\n)|\\n)";
const PARAGRAPH = new RegExp(`${NEWLINE}(?:[^\\S\\r\\n]*${NEWLINE})+`, "g"), SENTENCE_LINE = new RegExp(`[.!?…:"”’»。！？।؟][^\\S\\r\\n]*${NEWLINE}`, "g"), ANY_LINE = new RegExp(NEWLINE, "g");

/**
 * Where to turn the page: as near to the word `aim` as it goes, after `lo` words at least and `hi` at most, all counted from the start of the text.
 * Best before a heading, then where a paragraph ends, then where a sentence does. Only a text with none of those is parted between two words.
 */
function turn(text: string, r: Ruler, aim: number, lo: number, hi: number, heads: number[]): number {
  const from = r.start(lo - 1) + 1, to = r.start(hi), part = text.slice(from, to);
  const near = (all: number[]) => { let best: number | undefined, off = Infinity; for (const at of all) { const by = at < from || at > to ? Infinity : Math.abs(r.before(at) - aim); if (by < off) { best = at; off = by; } } return best; };
  /** How many headings stand before a place. They are in order, and there can be very many. */
  const passed = (at: number) => { let a = 0, b = heads.length; while (a < b) { const mid = (a + b) >> 1; if (heads[mid]! < at) a = mid + 1; else b = mid; } return a; };
  /** A heading stays with what it heads. */
  const loose = (at: number) => { const h = heads[passed(at) - 1]; return h === undefined || r.before(at) - r.before(h) >= Math.min(20, lo); };
  const after = (re: RegExp) => near([...part.matchAll(re)].map((m) => from + m.index + m[0].length).filter(loose));
  return near(heads.slice(passed(from), passed(to + 1))) ?? after(PARAGRAPH) ?? after(SENTENCE_LINE)
    ?? near([...new Intl.Segmenter("en", { granularity: "sentence" }).segment(part)].map((s) => from + s.index).slice(1).filter(loose)) ?? after(ANY_LINE) ?? r.start(aim);
}
/** Parts a stretch into `n` steps of about the same length, none over the most one may have. Gives where each ends. */
function parted(text: string, r: Ruler, from: number, to: number, n: number, heads: number[] = []): number[] {
  const out: number[] = [], end = r.before(to), inside = heads.filter((h) => h > from && h < to);
  let at = r.before(from);
  for (let left = Math.min(n, end - at); left > 1; left--) {
    const each = (end - at) / left, aim = Math.round(at + each);
    const lo = Math.max(at + 1, Math.ceil(at + each * 0.75), end - MOST_IN_PIECE * (left - 1)), hi = Math.min(at + MOST_IN_PIECE, Math.floor(at + each * 1.25), end - left + 1);
    const cut = turn(text, r, aim, Math.min(lo, aim), Math.max(hi, aim), inside);
    out.push(cut);
    at = r.before(cut);
  }
  return [...out, to];
}
/** Joins neighbours as long as they stay within `most` words together. */
function packed(ends: number[], from: number, r: Ruler, most: number): number[] {
  const out: number[] = [];
  let start = r.before(from);
  for (const [i, end] of ends.entries()) {
    const next = ends[i + 1];
    if (next === undefined || r.before(next) - start > most) { out.push(end); start = r.before(end); }
  }
  return out;
}
/** Joins neighbours until there are `n` at most, and no more of them than that takes. Null when that can't be done with whole ones. */
function fitted(ends: number[], from: number, r: Ruler, n: number, least = 0): number[] | null {
  if (packed(ends, from, r, least).length <= n) return packed(ends, from, r, least);
  if (packed(ends, from, r, MOST_IN_PIECE).length > n) return null;
  let lo = least, hi = MOST_IN_PIECE;
  while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (packed(ends, from, r, mid).length <= n) hi = mid; else lo = mid; }
  return packed(ends, from, r, hi);
}
const enough = (count: number) => Math.ceil(count / MOST_IN_PIECE);

/** Where each step of a novel ends: a first page, the rest of its chapter, then a chapter each. */
function novelEnds(text: string, r: Ruler, given: Section[], heads: number[]): number[] {
  const bounds = [...heads, text.length], size = (i: number) => r.before(bounds[i + 1]!) - r.before(bounds[i]!);
  // A title page and a list of contents go with the first page, which holds the first words of the story itself.
  let first = 0;
  while (first < given.length - 1 && ((given[first]!.title === OPENING && size(first) < 100) || FRONT.test(given[first]!.title)) && r.before(bounds[first + 1]!) < MOST_IN_PIECE - FIRST_PAGE) first++;
  const base = r.before(bounds[first]!), units: number[] = [];
  if (size(first) > FIRST_PAGE) units.push(turn(text, r, base + FIRST_PAGE, base + FIRST_PAGE * 0.75, base + FIRST_PAGE, []));
  for (let i = first; i < given.length; i++) units.push(...parted(text, r, units.at(-1) ?? 0, bounds[i + 1]!, i === first && !units.length ? 1 : Math.max(1, enough(r.before(bounds[i + 1]!) - r.before(units.at(-1) ?? 0)))));
  const most = Math.max(STEPS.novel, enough(r.total) + 1);
  if (units.length <= most) return units;
  // Chapters stay whole when that is enough. When it isn't, the rest of the book is parted by its length, first after the tenth step and else sooner.
  const whole = fitted(units.slice(ALONE), units[ALONE - 1]!, r, most - ALONE);
  if (whole) return [...units.slice(0, ALONE), ...whole];
  for (let kept = ALONE; ; kept--) {
    const from = units[kept - 1]!;
    if (kept === 1 || enough(r.total - r.before(from)) <= most - kept) return [...units.slice(0, kept), ...parted(text, r, from, text.length, most - kept, heads)];
  }
}
/** Where each step of a script ends: whole scenes, joined up to about 1,500 words. */
function scriptEnds(text: string, r: Ruler, heads: number[]): number[] {
  const units = heads.flatMap((from, i) => { const to = heads[i + 1] ?? text.length, n = r.before(to) - r.before(from); return parted(text, r, from, to, n > SCRIPT_STEP * 1.5 ? Math.max(Math.round(n / SCRIPT_STEP), enough(n)) : 1); });
  const most = Math.max(STEPS.script, enough(r.total));
  return fitted(units, 0, r, most, SCRIPT_STEP) ?? parted(text, r, 0, text.length, most, heads);
}
/**
 * Where each step of a video script ends. People decide in the first seconds whether they go on, so the opening is a step of its own, and the next goes on to about
 * 200 words. A short ad is read in three or four steps. After that come whole scenes, joined up to about 400 words, and to more in a script that would need over 45 steps.
 */
function videoEnds(text: string, r: Ruler, heads: number[]): number[] {
  if (r.total < 60) return [text.length];
  const first = turn(text, r, 50, 30, 75, heads), rest = r.total - r.before(first);
  if (r.total <= 270) return [first, ...parted(text, r, first, text.length, Math.max(1, Math.min(3, Math.round(rest / 50))), heads)];
  const second = turn(text, r, 200, 150, 250, heads), bounds = [second, ...heads.filter((h) => h > second), text.length];
  const units = bounds.slice(1).flatMap((to, i) => { const n = r.before(to) - r.before(bounds[i]!); return parted(text, r, bounds[i]!, to, n > VIDEO_STEP * 1.5 ? Math.max(Math.round(n / VIDEO_STEP), enough(n)) : 1); });
  const most = Math.max(STEPS.videoScript, enough(r.total) + 2) - 2;
  return [first, second, ...(fitted(units, second, r, most, VIDEO_STEP) ?? parted(text, r, second, text.length, most, heads))];
}
/** Where each step of an article or a short story ends: its first lines, then about 400 words each. */
function articleEnds(text: string, r: Ruler, heads: number[]): number[] {
  if (r.total <= 150) return [text.length];
  const first = turn(text, r, 80, 40, 150, []), rest = r.total - r.before(first);
  return [first, ...parted(text, r, first, text.length, Math.max(1, Math.min(Math.round(rest / ARTICLE_STEP), STEPS.article - 1), enough(rest)), heads)];
}

/** Names climbOS gives a part that has none. */
const isOurs = (title: string) => [WHOLE, OPENING, CONTENTS].includes(title) || /^(?:Scene|Part) \d+$/.test(title);
/**
 * The steps people read a work in. No step has over 4,000 words or 30,000 letters. An article or a story has 24 at most, anything else 45, unless the work is longer than
 * `tooLong` allows: then there are more steps, because leaving words out would be worse.
 */
export function pieces(given: Section[], form: WorkForm): Piece[] {
  let at = 0, last = "";
  const heads: number[] = [], kept: Section[] = [], bits: string[] = [], put = (s: string) => { bits.push(s); at += s.length; last = s.at(-1)!; };
  for (const s of given) {
    if (!s.text) continue;
    // Parts a person typed or cut themselves may have nothing between them.
    if (last && !/\s/.test(last) && !/\s/.test(s.text[0]!)) put("\n\n");
    heads.push(at); kept.push(s);
    put(s.text);
  }
  const text = bits.join("");
  if (!visible(text)) return [];
  const starts = wordStarts(text), words = ruler(text, starts);
  if (words.total === 0) return [];
  const parts = (by: Ruler) => (form === "novel" ? novelEnds(text, by, kept, heads) : form === "videoScript" ? videoEnds(text, by, heads) : isScript(form) ? scriptEnds(text, by, heads) : articleEnds(text, by, heads));
  let r = words, all = parts(r);
  // Only a text with a step of too many letters is measured the finer way, so every other keeps the steps its words give.
  if (all.some((to, i) => to - (all[i - 1] ?? 0) > MOST_LETTERS_IN_PIECE)) all = parts(r = ruler(text, fineStarts(text, starts)));
  // A part without a word, such as a line of stars, is no step of its own.
  const ends = all.reduce<number[]>((out, to) => { if (r.before(to) > r.before(out.at(-1) ?? 0)) out.push(to); else if (out.length) out[out.length - 1] = to; return out; }, []);
  const steps = ends.map((to, i) => ({ at: ends[i - 1] ?? 0, to }));
  // Which steps show each part, to number the pieces of one that is parted.
  const shown = kept.map(() => [] as number[]), holds: number[][] = [];
  let on = 0;
  for (const [i, { at, to }] of steps.entries()) {
    const here: number[] = [];
    while (on + 1 < heads.length && heads[on + 1]! <= at) on++;
    for (let s = on; s < heads.length && heads[s]! < to; s++) if (r.before(Math.min(to, heads[s + 1] ?? text.length)) > r.before(Math.max(at, heads[s]!))) { here.push(s); shown[s]!.push(i); }
    holds.push(here);
  }
  const named = (s: number, step: number) => { const all = shown[s]!, no = all.indexOf(step) + 1; return kept.length === 1 ? `Part ${no}` : all.length === 1 ? cutWords(kept[s]!.title.trim() || `Part ${s + 1}`, 80) : `${cutWords(kept[s]!.title.trim() || `Part ${s + 1}`, 70)}, part ${no}`; };
  return steps.map(({ at, to }, i) => {
    const here = holds[i]!, one = here[0] ?? on, last = here.at(-1) ?? on;
    let title = one === last ? named(one, i) : `${named(one, i)} to ${named(last, i)}`;
    if (i === 0 && form === "novel") title = "First page";
    else if (i === 0 && form === "videoScript") title = steps.length > 1 ? OPENING : title;
    else if (i === 0 && !isScript(form)) title = form === "article" ? "Headline and first lines" : "First lines";
    else if (i === 1 && form === "novel" && here.length === 1 && kept.length > 1 && shown[one]!.length === 2 && shown[one]![0] === 0) title = `Rest of ${cutWords(kept[one]!.title, 70)}`;
    // Whoever wrote it has called it nothing, or the name stands in the text already: then nobody is told one.
    const body = text.slice(at, to), flat = body.replace(/\s+/g, " "), told = here.filter((s) => heads[s]! >= at).map((s) => kept[s]!.title.trim()).filter((t) => t && !isOurs(t) && !flat.includes(t.replace(/\s+/g, " "))).join(", ");
    return { title, ...(told === title ? {} : { told }), from: words.before(at), to: words.before(to), text: body };
  });
}
