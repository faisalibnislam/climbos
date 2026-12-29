// A novel, a script or an article, read from its file in the person's own browser: the file itself is never sent anywhere.
// It comes from someone nobody knows, so it is only ever data. Zips are unpacked part by part with limits, XML and web pages are read as documents that
// belong to no page, nothing in them runs, and nothing they name is loaded.
import { countWords, MOST_LETTERS, sections, sectionsAt, tooLong, type Mark, type Section, type WorkForm } from "@climbos/engine";
import { isOle, isPdf, MOST_PART, MOST_UNPACKED, officeInfo, zipParts, type ZipPart } from "@climbos/scenes/office";
import { emptyFile } from "./empty-file";

/** `wordless` is how many pages of a PDF have no words on them, such as pictures, when there are any: nobody reads those, so the person should know. */
export type Work = { text: string; sections: Section[]; wordless?: number };
/** `form` is what the person says it is; without it a text with scenes is a script and any other a book. `progress` is told how much of a long file is read, from 0 to 1. */
export type ReadOptions = { form?: WorkForm; progress?: (share: number) => void };

const MOST_BYTES = 25 * 1024 * 1024;
// Each says what is wrong and what to do, and is shown as it is.
const LARGE = "This file is over 25 MB, so save it without its pictures or paste the text.", BIG = "This file is too large inside to open safely, so save it as a PDF or paste the text.";
const DAMAGED = "This file is damaged or didn’t arrive whole, so save it again and add the new copy.", LOCKED = "This file has a password, so save it without one and add it again.";
const UNKNOWN = "This kind of file can’t be read here, so use Word, PDF, EPUB, Final Draft, Fountain, Markdown or plain text.", OLD = "This is an older kind of Word file, so save it as .docx or PDF and add that.";
const SCAN = "This PDF is a scan without any text in it, so add the Word file or paste the text.", PROTECTED = "This book is copy-protected, so add the author’s own file or paste the text.";
const NOTHING = "There are no words in this file, so choose another one or paste the text.", NO_TEXT = "There are no words in this text yet, so paste the work or add its file.";
const UNLETTERED = "The letters of this PDF couldn’t be loaded, so check your connection and add it again.";
const GARBLED = "The letters of this PDF can’t be read, so add the Word file or paste the text.", MISSING = "Part of this book is missing from its file, so save it again or paste the text.";
/** Said as soon as a file has given more letters than any work may have, before the rest is read. */
const LONG = tooLong(0, "novel", MOST_LETTERS + 1)!;
/** A refusal the person reads. Anything else that goes wrong while reading means a damaged file. */
class Refused extends Error {}
const refuse = (why: string): never => { throw new Refused(why); };

// ---- Text and its parts

/** Text as everyone sees it: one kind of line end, and none of the marks that can't be seen but would split a word or fool a count. */
const tidy = (s: string) => s.replace(/\r\n?|\u0085|\u2028/g, "\n").replace(/[\f\u2029]/g, "\n\n")
  // eslint-disable-next-line no-control-regex
  .replace(/[\u0000-\u0008\u000B\u000E-\u001F\u007F-\u009F\u00AD\uFEFF]/g, "").replace(/\n{4,}/g, "\n\n\n").toWellFormed();
const trimmed = (s: string) => s.replace(/^(?:[^\S\n]*\n)+/, "").trimEnd();
/** One paragraph. `near` puts it right under the one before, as a script does with who speaks. `head` is a heading's depth, and `named` a part's name from the file's own list, for a part that starts here. */
type Par = { text: string; near?: boolean; head?: number; named?: { title: string; level: number } };

const SCENE_LINE = /^[^\S\n]*(?:\d+[A-Z]?\.?\s+)?(?:INT|EXT|INT\.?\/EXT|EXT\.?\/INT|I\/E)[. ]\s*\S/gm;
const formOf = (text: string): WorkForm => ((text.match(SCENE_LINE)?.length ?? 0) > 1 ? "script" : "novel");
function done(text: string, form?: WorkForm, marks?: Mark[][]): Work {
  if (text.length > MOST_LETTERS) refuse(LONG);
  const count = countWords(text), why = tooLong(count, "novel");
  if (why) refuse(why);
  if (!count) refuse(NOTHING);
  const as = form ?? formOf(text), own = marks?.find((m) => m.length > 1), found = sections(text, as);
  if (!own) return { text, sections: found };
  const given = sectionsAt(text, own, as);
  // Scripts in Word often have a heading for the title and one for each act, and their scenes as plain lines.
  return { text, sections: (as === "script" || as === "videoScript") && found.length > given.length ? found : given };
}
/** Paragraphs as one text. The parts a file names itself come first, and its headings when it names none. */
function joined(pars: Par[], form?: WorkForm): Work {
  let text = "";
  const named: Mark[] = [], heads: Mark[] = [];
  for (const p of pars) {
    const said = tidy(p.text).trim();
    if (!said) continue;
    if (text) text += p.near ? "\n" : "\n\n";
    const at = text.length, end = at + said.length;
    text += said;
    if (p.head) heads.push({ at, end, title: said, level: p.head });
    if (p.named) named.push({ at, end: p.head || said.toLowerCase() === p.named.title.toLowerCase() ? end : at, ...p.named });
    if (text.length > MOST_LETTERS) refuse(LONG);
  }
  return done(text, form, [named, heads]);
}

/** The letters of a file, whatever they are saved as. Old text files are in Windows' own Western letters. */
function decode(b: Uint8Array): string {
  const wide = b[0] === 0xff && b[1] === 0xfe ? "utf-16le" : b[0] === 0xfe && b[1] === 0xff ? "utf-16be" : null;
  if (wide) return new TextDecoder(wide).decode(b);
  try { return new TextDecoder("utf-8", { fatal: true }).decode(b); } catch { /* not UTF-8 */ }
  let odd = 0;
  for (const byte of b) if (byte > 0x7f) odd++;
  // Another alphabet saved the old way would come out as nonsense.
  return odd > b.length * 0.2 ? refuse(UNKNOWN) : new TextDecoder("windows-1252").decode(b);
}

// ---- Zips and XML

/** The parts of a zip, unpacked one at a time. All of them together may not grow past what one file may hold. */
export function opened(file: Uint8Array) {
  const list = zipParts(file) ?? refuse(DAMAGED);
  // The directory can lie, so what comes out is counted too.
  if (list.reduce((sum, p) => sum + p.size, 0) > MOST_UNPACKED) refuse(BIG);
  const parts = new Map<string, ZipPart>(list.map((p) => [p.name, p])), folded = new Map(list.map((p) => [p.name.normalize().toLowerCase(), p]));
  let left = MOST_UNPACKED;
  const bytes = async (name: string): Promise<Uint8Array | null> => {
    // Some programs write a name with other capitals, or its accents apart, in the zip and in the list of what is in it.
    const p = parts.get(name) ?? folded.get(name.normalize().toLowerCase());
    if (!p) return null;
    if (p.locked) refuse(LOCKED);
    const raw = file.subarray(p.at, p.at + p.packed), most = Math.min(left, MOST_PART);
    if (p.size > most || (p.method === 0 && raw.length > most)) refuse(BIG);
    if (p.method === 0) { left -= raw.length; return raw; }
    if (p.method !== 8) return refuse(DAMAGED);
    // The packed bytes go in a little at a time, as Safari unpacks each piece whole.
    let from = 0, n = 0;
    const pieces = new ReadableStream<Uint8Array<ArrayBuffer>>({ pull(c) { if (from >= raw.length) return c.close(); c.enqueue(raw.slice(from, from += 4096)); } }, { highWaterMark: 0 });
    const reader = pieces.pipeThrough(new DecompressionStream("deflate-raw")).getReader(), chunks: Uint8Array[] = [];
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      n += value.length;
      if (n > most) { reader.cancel().catch(() => {}); refuse(BIG); }
      chunks.push(value);
    }
    left -= n;
    const out = new Uint8Array(n);
    let to = 0;
    for (const c of chunks) { out.set(c, to); to += c.length; }
    return out;
  };
  return { parts, bytes };
}
export type Zip = ReturnType<typeof opened>;
/** An XML document that belongs to no page, or null when it can't be read. One that defines words of its own is never parsed: a few letters of it can stand for gigabytes. */
export function xml(bytes: Uint8Array | string | null): Element | null {
  if (!bytes) return null;
  let text = (typeof bytes === "string" ? bytes : decode(bytes)).replace(/^\uFEFF/, "");
  // The one a file may start with only says what kind it is.
  const type = text.search(/<!DOCTYPE/i), after = type < 0 ? null : /^[^>[]*>/.exec(text.slice(type, type + 1000));
  if (after) text = text.slice(0, type) + text.slice(type + after[0].length);
  if (/<!(?:DOCTYPE|ENTITY)/i.test(text)) return null;
  const doc = new DOMParser().parseFromString(text, "application/xml");
  return doc.getElementsByTagName("parsererror").length ? null : doc.documentElement;
}
/** A name without the letters its file puts in front of it, which differ from writer to writer. */
export const nameOf = (e: Element) => e.localName.replace(/^.*:/, "");
export const attr = (e: Element | undefined, name: string) => { for (const a of e?.attributes ?? []) if (a.name.replace(/^.*:/, "") === name) return a.value; return ""; };
const all = (e: Element, name: string): Element[] => [...e.getElementsByTagName("*")].filter((c) => nameOf(c) === name);

// ---- Word

// What Word draws two ways is read once, the newer way.
export const inner = (e: Element): Element[] => [...e.children].flatMap((c) => { if (nameOf(c) !== "AlternateContent") return [c]; const one = [...c.children].find((x) => nameOf(x) === "Choice") ?? c.children[0]; return one ? inner(one) : []; });
export const kid = (e: Element | undefined, ...path: string[]) => path.reduce<Element | undefined>((at, name) => at && inner(at).find((c) => nameOf(c) === name), e);
/** Text that was deleted, moved away, hidden or is only a code isn't on the page. A box of text is read after its paragraph. */
export const UNSAID = new Set(["pPr", "rPr", "del", "moveFrom", "delText", "instrText", "delInstrText", "rt", "drawing", "pict", "object", "footnoteRef", "endnoteRef", "sectPr", "sdtPr", "sdtEndPr", "tblPr", "tblGrid", "trPr", "tcPr"]);
export const hidden = (r: Element) => { const v = kid(r, "rPr", "vanish"); return Boolean(v) && !["0", "false", "off"].includes(attr(v, "val")); };
/** A symbol is written as a number in a font. One that only means something in that font is shown as a dot. */
function symbol(e: Element): string {
  const code = parseInt(attr(e, "char"), 16);
  return !(code >= 0x20 && code <= 0x10ffff) || (code >= 0xd800 && code <= 0xdfff) ? "" : code >= 0xe000 && code <= 0xf8ff ? "•" : String.fromCodePoint(code);
}
export function said(e: Element): string {
  let s = "";
  for (const c of inner(e)) {
    const n = nameOf(c);
    if (UNSAID.has(n) || (n === "r" && hidden(c))) continue;
    s += n === "t" ? c.textContent ?? "" : n === "tab" || n === "ptab" ? " " : n === "sym" ? symbol(c) : n === "br" || n === "cr" ? "\n" : n === "noBreakHyphen" ? "-" : said(c);
  }
  return s;
}
const roman = (n: number) => { let left = n, s = ""; for (const [v, r] of [[1000, "M"], [900, "CM"], [500, "D"], [400, "CD"], [100, "C"], [90, "XC"], [50, "L"], [40, "XL"], [10, "X"], [9, "IX"], [5, "V"], [4, "IV"], [1, "I"]] as const) while (left >= v) { s += r; left -= v; } return s; };
const ONES = "Zero One Two Three Four Five Six Seven Eight Nine Ten Eleven Twelve Thirteen Fourteen Fifteen Sixteen Seventeen Eighteen Nineteen Twenty".split(" ");
/** A number the way Word's own list writes it. */
function numeral(n: number, how: string): string {
  if (n > 3999 || n < 1) return String(n);
  if (/Roman$/.test(how)) return how === "lowerRoman" ? roman(n).toLowerCase() : roman(n);
  if (/Letter$/.test(how)) { const s = String.fromCharCode(65 + ((n - 1) % 26)).repeat(Math.min(5, Math.ceil(n / 26))); return how === "lowerLetter" ? s.toLowerCase() : s; }
  return how === "cardinalText" ? ONES[n] ?? String(n) : String(n);
}
/** What Word writes in front of a paragraph in a list, which isn't in the paragraph itself. Many books have "Chapter 1" only there. */
function numbering(root: Element | null) {
  type Level = { start: number; how: string; text: string };
  const kids = (e: Element, name: string) => inner(e).filter((c) => nameOf(c) === name), levels = new Map<string, Map<number, Level>>(), lists = new Map<string, { base: string; again: Map<number, number> }>(), counts = new Map<string, (number | undefined)[]>();
  const val = (e: Element, name: string) => attr(kid(e, name), "val");
  for (const a of root ? kids(root, "abstractNum") : []) levels.set(attr(a, "abstractNumId"), new Map(kids(a, "lvl").map((l) => [Number(attr(l, "ilvl")), { start: Number(val(l, "start") || 1), how: val(l, "numFmt"), text: val(l, "lvlText") }])));
  for (const n of root ? kids(root, "num") : []) lists.set(attr(n, "numId"), { base: val(n, "abstractNumId"), again: new Map(kids(n, "lvlOverride").flatMap((o) => (kid(o, "startOverride") ? [[Number(attr(o, "ilvl")), Number(val(o, "startOverride"))] as const] : []))) });
  return (id: string, at: number): string => {
    const list = lists.get(id), own = list && levels.get(list.base), level = own?.get(at);
    if (!list || !level || at < 0 || at > 8) return "";
    const now = counts.get(list.base) ?? [], again = list.again.get(at);
    counts.set(list.base, now);
    // A list that starts again does so once, where it is first used.
    if (again !== undefined) { now[at] = again; list.again.delete(at); } else now[at] = (now[at] ?? level.start - 1) + 1;
    now.length = at + 1;
    if (level.how === "bullet") return "•";
    return level.how === "none" ? "" : level.text.slice(0, 100).replace(/%([1-9])/g, (_, n: string) => { const l = own!.get(Number(n) - 1); return numeral(now[Number(n) - 1] ?? l?.start ?? 1, l?.how ?? ""); }).trim();
  };
}
async function wordPars(zip: Zip, main: string): Promise<Par[]> {
  const body = kid(xml(await zip.bytes(main)) ?? refuse(DAMAGED), "body"), sheet = [...zip.parts.keys()].find((n) => /^word\/styles\d*\.xml$/.test(n)), styles = sheet ? xml(await zip.bytes(sheet)) : null;
  const label = numbering(xml(await zip.bytes("word/numbering.xml"))), notes = new Map<string, string>();
  for (const kind of ["footnote", "endnote"]) { const root = xml(await zip.bytes(`word/${kind}s.xml`)); for (const n of root?.children ?? []) if (nameOf(n) === kind) notes.set(kind + attr(n, "id"), inner(n).map(said).join("\n")); }
  const looks = new Map([...(styles?.children ?? [])].filter((s) => nameOf(s) === "style").map((s) => [attr(s, "styleId"), { name: attr(kid(s, "name"), "val"), based: attr(kid(s, "basedOn"), "val"), list: kid(s, "pPr", "numPr") }]));
  // A heading is known by its style's name, which Word writes in English whatever language it speaks, or by the style that one is based on. So is a list of contents, which nobody reads.
  const look = (id: string) => {
    for (let i = 0; id && i < 10; i++) {
      const s = looks.get(id), name = s?.name ?? id, head = /^heading\s*(\d)/i.exec(name) ?? /^heading\s*(\d)/i.exec(id);
      if (head) return Number(head[1]) || 1;
      if (/^toc\s*(?:\d|heading)/i.test(name)) return -1;
      id = s?.based ?? "";
    }
    return 0;
  };
  /** The number a paragraph has, from itself or from its style. */
  const numbered = (p: Element, style: string) => {
    let list = kid(p, "pPr", "numPr");
    for (let i = 0, id = style; !list && id && i < 10; i++) { const s = looks.get(id); list = s?.list; id = s?.based ?? ""; }
    const id = attr(kid(list, "numId"), "val");
    return id && id !== "0" ? label(id, Number(attr(kid(list, "ilvl"), "val") || 0)) : "";
  };
  const out: Par[] = [], clean = (s: string) => s.replace(/[ \t]+/g, " ").split("\n").map((l) => l.trim()).join("\n");
  const boxes = (e: Element) => { for (const c of inner(e)) { const n = nameOf(c); if (n === "txbxContent") flow(c); else if (!["del", "moveFrom", "pPr", "rPr"].includes(n) && !(n === "r" && hidden(c))) boxes(c); } };
  const flow = (e: Element) => {
    for (const c of inner(e)) {
      if (nameOf(c) !== "p") { if (!UNSAID.has(nameOf(c)) && !kid(c, "trPr", "del")) flow(c); continue; }
      const style = attr(kid(c, "pPr", "pStyle"), "val"), level = look(style);
      if (level < 0) continue;
      const own = clean(said(c)), number = own.trim() || level ? numbered(c, style) : "";
      out.push({ text: number ? `${number} ${own}` : own, ...(level ? { head: level } : {}) });
      boxes(c);
      // A note at the foot of the page is read right after the paragraph that points to it.
      for (const kind of ["footnote", "endnote"]) for (const r of notes.size ? all(c, `${kind}Reference`) : []) { const note = notes.get(kind + attr(r, "id")); if (note) out.push({ text: clean(note) }); }
    }
  };
  if (body) flow(body);
  return out;
}

// ---- EPUB

/** The part a link in a book leads to, or null for one that leads out of it. */
function inside(from: string, href: string): string | null {
  let to = href.replace(/[?#].*$/s, "");
  if (/^(?:[a-z][\w+.-]*:|\/\/)/i.test(to)) return null;
  try { to = decodeURIComponent(to); } catch { return null; }
  const path: string[] = [];
  for (const bit of (to.startsWith("/") ? to : to ? from.slice(0, from.lastIndexOf("/") + 1) + to : from).split("/")) { if (bit === "..") path.pop(); else if (bit && bit !== ".") path.push(bit); }
  return path.join("/");
}
const VOID = /^(?:area|base|br|col|embed|hr|img|input|link|meta|source|track|wbr)$/i;
/** A page of a book as a document that belongs to no page. It is read as HTML, which knows every named letter and forgives mistakes; but HTML takes <title/> for one that never ends. */
const pageOf = (bytes: Uint8Array): HTMLElement => new DOMParser().parseFromString(decode(bytes).replace(/<([a-z][\w:.-]*)(?![\w:.-])([^<>]*)\/>/gi, (tag, name: string, rest: string) => (VOID.test(name) ? tag : `<${name}${rest}></${name}>`)), "text/html").body;
/** What is no text of the page, or says a thing a second time. */
const UNREAD = new Set("script style noscript template desc metadata defs annotation annotation-xml iframe object embed audio video canvas select textarea head title link meta base rt rp".split(" "));
const BLOCKS = new Set("address article aside blockquote body center dd details div dl dt fieldset figcaption figure footer form h1 h2 h3 h4 h5 h6 header hr li main nav ol p pre section summary table tbody td text tfoot th thead tr ul".split(" "));
type Name = { title: string; level: number; frag: string };

/** A page's paragraphs. A name from the list of contents goes to the first words after the place it points to. */
function pagePars(body: HTMLElement, names: Name[]): Par[] {
  const out: Par[] = [], waiting = new Map(names.map((n) => [n.frag, n]));
  // `gap` says whether the line ends in a space. Asking the line itself would take longer the longer it gets.
  let line = "", gap = false, next: Name | undefined = waiting.get("");
  const end = (head = 0) => {
    const text = line.split("\n").map((l) => l.trim()).join("\n").trim();
    line = ""; gap = false;
    if (!text) return;
    out.push({ text, ...(head ? { head } : {}), ...(next ? { named: { title: next.title, level: next.level } } : {}) });
    next = undefined;
  };
  const walk = (e: Element) => {
    for (const c of e.childNodes) {
      if (c.nodeType === 3) { const text = (c.nodeValue ?? "").replace(/[ \t\r\n\f]+/g, " "), more = gap && text.startsWith(" ") ? text.slice(1) : text; if (more) { line += more; gap = more.endsWith(" "); } continue; }
      if (c.nodeType !== 1) continue;
      const tag = c as Element, n = tag.localName, own = waiting.get(tag.id) ?? waiting.get(tag.getAttribute("name") ?? "");
      if (UNREAD.has(n) || tag.hasAttribute("hidden")) continue;
      const block = BLOCKS.has(n);
      if (block) end();
      if (own?.frag) { if (!block) end(); next = own; waiting.delete(own.frag); }
      if (n === "br") { line += "\n"; gap = true; }
      // A chapter's first letter is often drawn, and only its name says which it is.
      else if (n === "img") { const letter = tag.getAttribute("alt") ?? ""; if (/^\p{L}{1,2}$/u.test(letter)) { line += letter; gap = false; } }
      else if (n === "hr") line = "* * *";
      else walk(tag);
      if (block) end(Number(/^h([1-6])$/.exec(n)?.[1] ?? 0));
    }
  };
  walk(body);
  end();
  // A place that isn't on the page is the page itself.
  const lost = [...waiting.values()].find((n) => n.frag);
  if (lost && out[0] && !out.some((p) => p.named)) out[0].named = { title: lost.title, level: lost.level };
  return out;
}
/** The book's own list of contents, by the part each name leads to. */
async function contents(zip: Zip, opf: string, items: Map<string, Element>, spine: Element | undefined): Promise<Map<string, Name[]>> {
  const out = new Map<string, Name[]>();
  const add = (from: string, href: string, title: string, level: number) => { const to = inside(from, href); if (!to || !title.trim()) return; const own = out.get(to) ?? []; own.push({ title: title.replace(/\s+/g, " ").trim(), level, frag: /#(.*)$/s.exec(href)?.[1] ?? "" }); out.set(to, own); };
  const page = [...items.values()].find((i) => attr(i, "properties").split(/\s+/).includes("nav")), older = items.get(attr(spine, "toc")) ?? [...items.values()].find((i) => attr(i, "media-type") === "application/x-dtbncx+xml");
  const nav = page && inside(opf, attr(page, "href")), ncx = older && inside(opf, attr(older, "href"));
  const bytes = nav ? await zip.bytes(nav) : null;
  if (nav && bytes) {
    const lists = all(pageOf(bytes), "nav"), list = lists.find((n) => attr(n, "type") === "toc") ?? lists[0];
    const walk = (e: Element, level: number) => { for (const c of e.children) { if (nameOf(c) === "a") add(nav, attr(c, "href"), c.textContent ?? "", level); else walk(c, level + (nameOf(c) === "ol" ? 1 : 0)); } };
    if (list) walk(list, 0);
  }
  if (!out.size && ncx) {
    const walk = (e: Element, level: number) => { for (const c of e.children) if (nameOf(c) === "navPoint") { add(ncx, attr(kid(c, "content"), "src"), kid(c, "navLabel", "text")?.textContent ?? "", level); walk(c, level + 1); } else if (nameOf(c) === "navMap") walk(c, level); };
    const root = xml(await zip.bytes(ncx));
    if (root) walk(root, 1);
  }
  return out;
}
/** Fonts may be scrambled so nobody takes them out of a book. Anything else that is means the book itself is locked. */
const FONTS = new Set(["http://www.idpf.org/2008/embedding", "http://ns.adobe.com/pdf/enc#RC"]);
async function bookPars(zip: Zip, progress?: (share: number) => void): Promise<Par[]> {
  if (zip.parts.has("META-INF/encryption.xml")) { const locks = xml(await zip.bytes("META-INF/encryption.xml")); if (!locks || all(locks, "EncryptionMethod").some((m) => !FONTS.has(attr(m, "Algorithm")))) refuse(PROTECTED); }
  const box = xml(await zip.bytes("META-INF/container.xml")), opf = attr(box ? all(box, "rootfile")[0] : undefined, "full-path"), root = xml(await zip.bytes(opf)) ?? refuse(DAMAGED);
  const items = new Map(all(root, "item").map((i) => [attr(i, "id"), i])), spine = kid(root, "spine"), names = await contents(zip, opf, items, spine);
  const pages = (spine ? all(spine, "itemref") : []).flatMap((r) => { if (attr(r, "linear") === "no") return []; const i = items.get(attr(r, "idref")); return !i ? [null] : /^image\//i.test(attr(i, "media-type")) || attr(i, "properties").split(/\s+/).includes("nav") ? [] : [inside(opf, attr(i, "href"))]; });
  const out: Par[] = [];
  let letters = 0;
  for (const [i, path] of [...new Set(pages)].entries()) {
    const bytes = path ? await zip.bytes(path) : null;
    // A book without one of its chapters would be judged as if it were whole.
    if (!path || !bytes) return refuse(MISSING);
    // One at a time without a pause would freeze the page.
    await new Promise((next) => setTimeout(next));
    const pars = pagePars(pageOf(bytes), names.get(path) ?? []);
    for (const p of pars) { out.push(p); letters += p.text.length; }
    if (letters > MOST_LETTERS) refuse(LONG);
    progress?.((i + 1) / pages.length);
  }
  return out;
}

// ---- Final Draft and Fountain

function draftPars(text: string): Par[] {
  const root = xml(text) ?? refuse(DAMAGED), out: Par[] = [];
  const walk = (e: Element) => {
    for (const p of e.children) {
      if (nameOf(p) !== "Paragraph") continue;
      const type = attr(p, "Type"), two = kid(p, "DualDialogue");
      if (two) { walk(two); continue; }
      // Notes stand inside a paragraph as paragraphs of their own, so only its own words are taken.
      const line = [...p.children].filter((t) => nameOf(t) === "Text").map((t) => t.textContent ?? "").join("");
      out.push({ text: line, near: type === "Dialogue" || type === "Parenthetical", ...(type === "Scene Heading" ? { head: 2 } : type === "New Act" ? { head: 1 } : {}) });
    }
  };
  const content = kid(root, "Content");
  if (content) walk(content);
  return out;
}
/** A text without what stands between two marks, the marks included. One that is never closed stays, and with `near` so does one that would reach over an empty line. */
function without(text: string, open: string, close: string, near = false): string {
  const out: string[] = [];
  let from = 0, end = 0, gap = -1;
  for (let at = text.indexOf(open); at >= 0; at = text.indexOf(open, at)) {
    // Each of these only ever moves on, so a text full of open marks is gone through once.
    if (end < at + open.length) end = text.indexOf(close, at + open.length);
    if (end < 0) break;
    if (near && gap < at) { gap = text.indexOf("\n\n", at); if (gap < 0) gap = Infinity; }
    if (near && gap < end) { at = gap; continue; }
    out.push(text.slice(from, at));
    from = at = end + close.length;
  }
  return out.join("") + text.slice(from);
}
const KEY = /^[\p{L}][\p{L}\p{N} _-]{0,40}:/u, TITLE_KEY = /^(?:title|credit|authors?|written by|source|contact|copyright|draft(?: date)?|date|notes?|revision|format|episode)\s*:/i;
/** A Fountain script without its title page, which has the writer's address, and without what its writer only wrote for themselves: notes, cut scenes and summaries. */
function printed(text: string): string {
  const lines = trimmed(text).split("\n");
  // The page is keys with their values, on the same line or indented under it, up to the first empty line. "FADE IN:" looks like a key too, so the first must be one a title page has.
  if (TITLE_KEY.test(lines[0]!)) { let to = 0; while (to < lines.length && (KEY.test(lines[to]!) || (to > 0 && /^(?:\t| {2,})\s*\S/.test(lines[to]!)))) to++; if (to === lines.length || !lines[to]!.trim()) lines.splice(0, to); }
  return without(without(lines.join("\n"), "/*", "*/"), "[[", "]]", true).split("\n").filter((l) => !/^=(?!=)/.test(l)).map((l) => l.trimEnd()).join("\n").replace(/\n{3,}/g, "\n\n");
}
/** A Markdown text without the settings between two lines of --- at its top, which are for the program that publishes it. A line of --- can also start a story, so everything between must look like settings. */
function unset(text: string): string {
  const lines = trimmed(text).split("\n");
  if (lines[0]!.trimEnd() !== "---" || !/^[\p{L}"'][^:]{0,60}:(?:\s|$)/u.test(lines[1] ?? "")) return text;
  const end = lines.findIndex((l, i) => i > 0 && /^(?:---|\.\.\.)\s*$/.test(l));
  return end < 0 || !lines.slice(1, end).every((l) => /^(?:$|#|\s|- |[\p{L}"'][^:]{0,60}:(?:\s|$))/u.test(l)) ? text : lines.slice(end + 1).join("\n");
}

// ---- PDF

/** Stands for a worker that didn't load, or broke: the page then reads the file itself. */
class NoWorker extends Error {}
/** Where the web app keeps pdf.js's character maps (public/pdfjs/cmaps, the same as in the installed pdfjs-dist, which a test checks). */
const MAPS = "/pdfjs/cmaps/";
/** The text of a PDF, read by pdf.js, which is only loaded when someone adds one. */
async function pdfWork(bytes: Uint8Array, worker: Worker | null, progress?: (share: number) => void): Promise<{ text: string; wordless: number }> {
  const lib = await import("pdfjs-dist/legacy/build/pdf.mjs"), { linesOn, pdfText } = await import("./pdf-lines");
  // Without a worker of its own pdf.js looks for one here before it tries to load it.
  // @ts-expect-error pdf.js ships no types for its worker.
  if (!worker) (globalThis as { pdfjsWorker?: unknown }).pdfjsWorker ??= await import("pdfjs-dist/legacy/build/pdf.worker.mjs");
  const broke = new Promise<never>((_, no) => { worker?.addEventListener("error", () => no(new NoWorker())); });
  broke.catch(() => {});
  const own = worker ? new lib.PDFWorker({ port: worker as never }) : undefined;
  // An older Chinese, Japanese or Korean PDF only names the list that says which letter each of its numbers is. pdf.js asks for it here, and no other PDF makes it ask.
  // Fonts are never asked for: the words don't need them. A list that doesn't come would leave words out unsaid, so it is remembered.
  let missed = false;
  class Maps {
    async fetch({ kind, filename }: { kind: string; filename: string }): Promise<Uint8Array> {
      if (kind !== "cMapUrl" || !/^[\w-]+\.bcmap$/.test(filename)) throw new Error("Not needed for the words");
      const r = await fetch(new URL(MAPS + filename, location.origin).href).catch(() => null);
      if (!r?.ok) { missed = true; throw new Error("The character map didn’t come"); }
      return new Uint8Array(await r.arrayBuffer());
    }
  }
  // The bytes are handed over for good, so a copy goes: the page may have to read them after all.
  const task = lib.getDocument({ data: bytes.slice(), ...(own ? { worker: own } : {}), cMapUrl: MAPS, cMapPacked: true, BinaryDataFactory: Maps, useWorkerFetch: false, useSystemFonts: false, disableFontFace: true, enableXfa: false, verbosity: 0 });
  const read = async () => {
    const doc = await task.promise, pages = [];
    let letters = 0, odd = 0, wordless = 0;
    for (let n = 1; n <= doc.numPages; n++) {
      const page = await doc.getPage(n), lines = linesOn((await page.getTextContent()).items as Parameters<typeof linesOn>[0]);
      page.cleanup();
      pages.push(lines);
      if (!lines.some((l) => /\p{L}/u.test(l.text))) wordless++;
      // A font can leave out which letter each of its shapes is. What comes then means nothing to anyone, and part of it would vanish as marks nobody sees.
      // eslint-disable-next-line no-control-regex
      for (const l of lines) { letters += l.text.length; odd += l.text.match(/[\u0000-\u0008\u000E-\u001F\u007F-\u009F\uE000-\uF8FF\uFFFD]/g)?.length ?? 0; }
      // Running heads are still among them, so the exact count comes at the end.
      if (letters > 2 * MOST_LETTERS) refuse(LONG);
      progress?.(n / doc.numPages);
    }
    if (missed) refuse(UNLETTERED);
    if (odd > letters * 0.05) refuse(GARBLED);
    // A page number or a scanner's own name on each page is no text.
    const text = pdfText(pages);
    return countWords(text) < 5 * pages.length ? refuse(SCAN) : { text, wordless };
  };
  try { return await Promise.race([read(), broke]); } catch (e) {
    if ((e as Error)?.name === "PasswordException") refuse(LOCKED);
    throw e;
  } finally {
    // One that broke never says it is done.
    void task.destroy().catch(() => {});
    if (worker) setTimeout(() => { own?.destroy(); worker.terminate(); }, 100);
  }
}
export async function pdfOf(bytes: Uint8Array, progress?: (share: number) => void): Promise<{ text: string; wordless: number }> {
  let worker: Worker | null = null;
  try { worker = new Worker(new URL("./pdf.worker.ts", import.meta.url), { type: "module" }); } catch { /* read by the page itself */ }
  try { return await pdfWork(bytes, worker, progress); } catch (e) { if (!(e instanceof NoWorker)) throw e; }
  return await pdfWork(bytes, null, progress);
}

/** The words of a work and the parts they are in. Fails with one plain sentence that says what to do, to be shown as it is. Whether an article or a story is too long for its own kind is for `tooLong` to say. */
export async function readWork(work: File | string, { form, progress }: ReadOptions = {}): Promise<Work> {
  if (typeof work === "string") {
    const text = work.length > MOST_BYTES ? refuse(LONG) : trimmed(tidy(work));
    return countWords(text.slice(0, 100_000)) || countWords(text) ? done(text, form) : refuse(NO_TEXT);
  }
  const none = emptyFile(work);
  if (none) refuse(none);
  if (work.size > MOST_BYTES) refuse(LARGE);
  try {
    const bytes = new Uint8Array(await work.arrayBuffer()), name = work.name.toLowerCase();
    if (isPdf(bytes)) { const { text, wordless } = await pdfOf(bytes, progress); return { ...done(trimmed(tidy(text)), form), ...(wordless ? { wordless } : {}) }; }
    if (isOle(bytes)) return refuse(new TextDecoder("utf-16le").decode(bytes).includes("EncryptedPackage") ? LOCKED : OLD);
    if (bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 3 && bytes[3] === 4) {
      const zip = opened(bytes), info = officeInfo(bytes);
      if (info?.kind === "docx") return joined(await wordPars(zip, info.main), form);
      return zip.parts.has("META-INF/container.xml") ? joined(await bookPars(zip, progress), form) : refuse(UNKNOWN);
    }
    const text = decode(bytes);
    if (name.endsWith(".fdx") || /<FinalDraft[\s>]/.test(text.slice(0, 1000))) return joined(draftPars(text), form ?? "script");
    // A picture, a web page or a file of another writer opens as text too, but as text nobody wrote.
    if (text.includes("\0") || /^\uFEFF?\s*(?:\{\\rtf|<!doctype html|<html|<\?xml|%PDF-)/i.test(text)) refuse(UNKNOWN);
    const plain = trimmed(tidy(text));
    if (plain.length > MOST_LETTERS) refuse(LONG);
    if (/\.(?:fountain|spmd)$/.test(name)) return done(trimmed(printed(plain)), form ?? "script");
    return done(/\.(?:md|markdown|mdown)$/.test(name) ? trimmed(unset(plain)) : plain, form);
  } catch (e) {
    throw e instanceof Refused ? e : new Refused(DAMAGED, { cause: e });
  }
}
