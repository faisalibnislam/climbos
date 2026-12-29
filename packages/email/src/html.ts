// Small readers for email HTML: visible text, links, pictures and the hidden preheader.
import { Parser } from "htmlparser2";

export type Link = { href: string; text: string };
export type Img = { src: string; width?: number; height?: number; alt: string; pixel: boolean; /** No alt at all. An empty one says the picture is decoration. */ bare?: true };

const BLOCK = new Set(["p", "div", "br", "li", "ul", "ol", "tr", "td", "th", "table", "tbody", "thead", "h1", "h2", "h3", "h4", "h5", "h6", "blockquote", "section", "article", "header", "footer", "hr", "center"]);
const SKIP = new Set(["style", "script", "head", "title", "noscript", "template"]);

// Inline style as a name -> value map (lower case, no !important).
function styleOf(style: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const d of style.split(";")) {
    const i = d.indexOf(":");
    if (i > 0) out[d.slice(0, i).trim().toLowerCase()] = d.slice(i + 1).replace(/!important/i, "").trim().toLowerCase();
  }
  return out;
}
const zero = (v: string | undefined) => v !== undefined && v.includes("0") && /^0*(?:\.0*)?[a-z%]*$/.test(v);
// Only a written zero: "inherit" and var() aren't known to hide anything.
const noOpacity = (v: string | undefined) => !!v && Number(v.replace(/%$/, "")) === 0;
// The usual ways a preheader hides: display, size or opacity tricks.
function hiddenStyle(style: string): boolean {
  if (!style) return false;
  const d = styleOf(style);
  return d.display === "none" || d.visibility === "hidden" || d["mso-hide"] === "all" ||
    (zero(d["max-height"]) && d.overflow === "hidden") ||
    noOpacity(d.opacity) || (zero(d.width) && zero(d.height));
}

/**
 * Whether text here has no size, from the font size or the line height. Children take both over, but one that sets its own size shows again, as in emails made with
 * MJML: those wrap every block in `font-size:0`. A size in em or % of nothing is still nothing.
 */
type Size = { font: boolean; line: boolean };
function sizeOf(style: string, above: Size): Size {
  if (!style) return above;
  const d = styleOf(style), font = d["font-size"], line = d["line-height"], both = d.font;
  const own = (v: string, was: boolean) => (zero(v) ? true : /^(?:inherit|unset|var\()|^[\d.]+(?:em|%)/.test(v) ? was : false);
  return {
    font: font !== undefined ? own(font, above.font) : both && /(?:^|\s)(?=[\d.]*[1-9])[\d.]+(?:px|pt|rem)\b/.test(both) ? false : above.font,
    line: line !== undefined ? (zero(line) ? true : /^(?:inherit|unset|var\()/.test(line) ? above.line : false) : both ? false : above.line,
  };
}

const squash = (s: string) => s.replace(/\s+/g, " ").trim();
const hidden = (attrs: Record<string, string>) => "hidden" in attrs || hiddenStyle(attrs.style ?? "");

// One walk over the HTML. `onText` gets visible text; hidden text goes to `onHidden`.
function walk(html: string, h: { onText?: (t: string) => void; onHidden?: (t: string) => void; open?: (tag: string, a: Record<string, string>) => void; close?: (tag: string) => void }) {
  const stack: { skip: boolean; hide: boolean; /** Hidden whatever is set further in. */ gone: boolean; size: Size }[] = [];
  let skipN = 0;
  const out = { skip: false, hide: false, gone: false, size: { font: false, line: false } };
  let hiddenBuf = "";
  let hiddenDone = false;
  const p = new Parser({
    onopentag(tag, a) {
      const skip = SKIP.has(tag);
      const above = stack.at(-1) ?? out, size = sizeOf(a.style ?? "", above.size), gone = above.gone || (!skip && hidden(a)), hide = gone || size.font || size.line;
      stack.push({ skip, hide, gone, size });
      if (skip) skipN++;
      if (!skipN && !hide && BLOCK.has(tag)) h.onText?.(" ");
      if (!skipN) h.open?.(tag, a);
    },
    ontext(t) {
      if (skipN) return;
      if (stack.at(-1)?.hide) hiddenBuf += t;
      else h.onText?.(t);
    },
    onclosetag(tag) {
      const top = stack.pop();
      if (!top) return;
      if (!top.skip && !skipN) h.close?.(tag);
      if (top.skip) skipN--;
      const hide = (stack.at(-1) ?? out).hide;
      if (top.hide && !hide) {
        if (!hiddenDone && squash(hiddenBuf)) {
          hiddenDone = true;
          h.onHidden?.(squash(hiddenBuf));
        }
        hiddenBuf = "";
      }
      if (!skipN && !hide && BLOCK.has(tag)) h.onText?.(" ");
    },
  }, { decodeEntities: true });
  p.write(html);
  p.end();
}

type Scan = { text: string; preheader: string; links: Link[]; images: Img[] };
let last: { html: string; scan: Scan } | null = null;

const WATCH = /(?:^|[/._\-])(?:open|track|pixel|beacon)(?:$|[/._\-])/i;
const size = (v: string | undefined) => { const n = parseInt(v ?? "", 10); return Number.isFinite(n) ? n : undefined; };

// One pass over the HTML gives text, preheader, links and pictures. The last result is kept,
// so the helpers below don't parse the same email again.
function scan(html: string): Scan {
  if (last && last.html === html) return last.scan;
  let text = "";
  let preheader = "";
  const links: Link[] = [];
  const images: Img[] = [];
  let cur: Link | null = null;
  walk(html, {
    onText: (t) => { text += t; if (cur) cur.text += t; },
    onHidden: (t) => { if (!preheader) preheader = t; },
    open(tag, a) {
      if (tag === "a" && a.href?.trim()) cur = { href: a.href.trim(), text: "" };
      if (tag === "img" && a.src?.trim()) {
        const src = a.src.trim();
        const width = size(a.width);
        const height = size(a.height);
        let path = "";
        try { path = new URL(src).pathname; } catch { /* not a web address */ }
        const tiny = width !== undefined && height !== undefined && width <= 2 && height <= 2;
        const img: Img = { src, alt: a.alt ?? "", pixel: tiny || WATCH.test(path), ...(a.alt === undefined ? { bare: true as const } : {}) };
        if (width !== undefined) img.width = width;
        if (height !== undefined) img.height = height;
        images.push(img);
      }
    },
    close(tag) { if (tag === "a" && cur) { links.push({ href: cur.href, text: squash(cur.text) }); cur = null; } },
  });
  const result = { text: squash(text), preheader, links, images };
  last = { html, scan: result };
  return result;
}

// What a reader sees: no style, script, head or hidden boxes.
export const textOf = (html: string): string => scan(html).text;

// A page's title: its first <title> outside a drawing.
export function titleOf(html: string): string {
  let title = "", drawing = 0, state: "before" | "in" | "after" = "before";
  const p = new Parser({
    onopentag(tag) { if (tag === "svg") drawing++; else if (tag === "title" && !drawing && state === "before") state = "in"; },
    ontext(t) { if (state === "in") title += t; },
    onclosetag(tag) { if (tag === "svg") drawing--; else if (tag === "title" && state === "in") state = "after"; },
  }, { decodeEntities: true });
  p.write(html);
  p.end();
  return squash(title);
}

// The first hidden box with words in it: the preheader.
export const preheaderOf = (html: string): string => scan(html).preheader;

const abs = (href: string, base?: string) => {
  if (!base) return href;
  try { return new URL(href, base).href; } catch { return href; }
};

export const linksOf = (html: string, base?: string): Link[] => scan(html).links.map((l) => ({ href: abs(l.href, base), text: l.text }));

export function imagesOf(html: string, base?: string): Img[] {
  return scan(html).images.map((i) => {
    const src = abs(i.src, base);
    let path = "";
    try { path = new URL(src).pathname; } catch { /* not a web address */ }
    return { ...i, src, pixel: i.pixel || WATCH.test(path) };
  });
}

// The line a reader sees beside the subject.
export function previewFrom(html: string | null, text: string | null): string {
  if (html) {
    const pre = preheaderOf(html);
    if (pre) return pre;
    return textOf(html).slice(0, 140).trimEnd();
  }
  return squash(text ?? "").slice(0, 140).trimEnd();
}

// What a page says of itself in its head: its title, its named meta tags (the first of each) and its JSON-LD blocks as text. Nothing in it runs.
export type PageFacts = { title: string; meta: Record<string, string>; data: string[] };
export function pageFacts(html: string): PageFacts {
  const meta: Record<string, string> = Object.create(null) as Record<string, string>, data: string[] = [];
  let open: string | null = null;
  const p = new Parser({
    onopentag(tag, a) {
      if (tag === "script" && /^application\/ld\+json\b/i.test((a.type ?? "").trim())) open = "";
      const name = (a.property ?? a.name ?? "").trim().toLowerCase();
      if (tag === "meta" && name && a.content?.trim() && !(name in meta)) meta[name] = a.content.trim();
    },
    ontext(t) { if (open !== null) open += t; },
    onclosetag(tag) { if (tag === "script" && open !== null) { data.push(open); open = null; } },
  }, { decodeEntities: true });
  p.write(html);
  p.end();
  return { title: titleOf(html), meta, data };
}
