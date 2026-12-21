// Small readers for email HTML: visible text, links, pictures and the hidden preheader.
import { Parser } from "htmlparser2";

export type Link = { href: string; text: string };
export type Img = { src: string; width?: number; height?: number; alt: string; pixel: boolean };

const BLOCK = new Set(["p", "div", "br", "li", "ul", "ol", "tr", "td", "th", "table", "tbody", "thead", "h1", "h2", "h3", "h4", "h5", "h6", "blockquote", "section", "article", "header", "footer", "hr", "center"]);
const SKIP = new Set(["style", "script", "head", "title", "noscript", "template"]);
const HIDDEN = /(?:^|;)\s*(?:display\s*:\s*none|visibility\s*:\s*hidden|mso-hide\s*:\s*all)\b/i;

const squash = (s: string) => s.replace(/\s+/g, " ").trim();
const hidden = (attrs: Record<string, string>) => "hidden" in attrs || HIDDEN.test(attrs.style ?? "");

// One walk over the HTML. `onText` gets visible text; hidden text goes to `onHidden`.
function walk(html: string, h: { onText?: (t: string) => void; onHidden?: (t: string) => void; open?: (tag: string, a: Record<string, string>) => void; close?: (tag: string) => void }) {
  const stack: { skip: boolean; hide: boolean }[] = [];
  let skipN = 0;
  let hideN = 0;
  let hiddenBuf = "";
  let hiddenDone = false;
  const p = new Parser({
    onopentag(tag, a) {
      const skip = SKIP.has(tag);
      const hide = !skip && hidden(a);
      stack.push({ skip, hide });
      if (skip) skipN++;
      if (hide) hideN++;
      if (!skipN && !hideN && BLOCK.has(tag)) h.onText?.(" ");
      if (!skipN) h.open?.(tag, a);
    },
    ontext(t) {
      if (skipN) return;
      if (hideN) hiddenBuf += t;
      else h.onText?.(t);
    },
    onclosetag(tag) {
      const top = stack.pop();
      if (!top) return;
      if (!top.skip && !skipN) h.close?.(tag);
      if (top.skip) skipN--;
      if (top.hide) {
        hideN--;
        if (!hideN && !hiddenDone && squash(hiddenBuf)) {
          hiddenDone = true;
          h.onHidden?.(squash(hiddenBuf));
        }
        if (!hideN) hiddenBuf = "";
      }
      if (!skipN && !hideN && BLOCK.has(tag)) h.onText?.(" ");
    },
  }, { decodeEntities: true });
  p.write(html);
  p.end();
}

// What a reader sees: no style, script, head or hidden boxes.
export function textOf(html: string): string {
  let out = "";
  walk(html, { onText: (t) => { out += t; } });
  return squash(out);
}

// The first hidden box with words in it: the preheader.
export function preheaderOf(html: string): string {
  let found = "";
  walk(html, { onHidden: (t) => { if (!found) found = t; } });
  return found;
}

const abs = (href: string, base?: string) => {
  if (!base) return href;
  try { return new URL(href, base).href; } catch { return href; }
};

export function linksOf(html: string, base?: string): Link[] {
  const out: Link[] = [];
  let cur: { href: string; text: string } | null = null;
  walk(html, {
    open(tag, a) { if (tag === "a" && a.href?.trim()) cur = { href: abs(a.href.trim(), base), text: "" }; },
    onText(t) { if (cur) cur.text += t; },
    close(tag) { if (tag === "a" && cur) { out.push({ href: cur.href, text: squash(cur.text) }); cur = null; } },
  });
  return out;
}

const WATCH = /(?:^|[/._\-])(?:open|track|pixel|beacon)(?:$|[/._\-])/i;
const size = (v: string | undefined) => { const n = parseInt(v ?? "", 10); return Number.isFinite(n) ? n : undefined; };

export function imagesOf(html: string, base?: string): Img[] {
  const out: Img[] = [];
  walk(html, {
    open(tag, a) {
      if (tag !== "img" || !a.src?.trim()) return;
      const src = abs(a.src.trim(), base);
      const width = size(a.width);
      const height = size(a.height);
      let path = src;
      try { path = new URL(src).pathname; } catch { path = ""; }
      const tiny = width !== undefined && height !== undefined && width <= 2 && height <= 2;
      const img: Img = { src, alt: a.alt ?? "", pixel: tiny || WATCH.test(path) };
      if (width !== undefined) img.width = width;
      if (height !== undefined) img.height = height;
      out.push(img);
    },
  });
  return out;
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
