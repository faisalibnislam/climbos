// Cleans an email's HTML so the inbox scene can show it: nothing runs, nothing loads,
// every link goes to the scene, and the email's styles stay inside the message box (.mail).
import postcss, { type ChildNode, type Container, type Root } from "postcss";
import sanitizeHtml from "sanitize-html";
import { Parser } from "htmlparser2";
import { linksOf, type Link } from "./html.ts";
import type { Email } from "./parse.ts";

export type CleanOptions = {
  // Address of a picture the scene may show (a /f/... path), or null when it isn't available.
  image(src: string): string | null;
  // Where the n-th link in the email goes (n starts at 1).
  link(n: number): string;
};
export type Cleaned = { html: string; css: string; blocked: number; links: Link[] };

const TAGS = [
  "a", "abbr", "b", "blockquote", "br", "caption", "center", "cite", "code", "col", "colgroup", "dd", "div", "dl", "dt", "em", "font",
  "h1", "h2", "h3", "h4", "h5", "h6", "hr", "i", "img", "li", "ol", "p", "pre", "s", "small", "span", "strike", "strong", "sub", "sup",
  "table", "tbody", "td", "tfoot", "th", "thead", "tr", "u", "ul", "section", "article", "header", "footer", "main", "nav", "aside",
  "figure", "figcaption",
];
const GLOBAL = ["style", "class", "dir", "lang", "title", "align", "valign", "width", "height", "bgcolor", "border", "cellpadding", "cellspacing", "colspan", "rowspan", "color", "face", "size"];
// Tags whose words are never shown, even though the tag itself is dropped.
const NO_TEXT = ["style", "script", "textarea", "option", "noscript", "title", "head", "template", "svg", "math", "iframe", "object", "embed", "select", "button"];

// ---- CSS ----

// Anything that can fetch or run something. Escapes (u\72l) are undone before the check.
const BAD_VALUE = /(?:^|[^\w-])(?:url|src|image|image-set|-webkit-image-set|cross-fade|-webkit-cross-fade|element|paint|expression)\s*\(|@import|javascript:|binding/i;
const BAD_PROP = /^(?:behavior|-moz-binding|binding)$/i;
const unescapeCss = (s: string) =>
  s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\\([0-9a-f]{1,6})\s?/gi, (_, h: string) => String.fromCodePoint(Math.min(parseInt(h, 16) || 0xfffd, 0x10ffff))).replace(/\\(.)/gs, "$1");

// A declaration is kept unless it could load or run something. Fixed and sticky boxes become static.
function declOk(prop: string, value: string): string | null {
  if (BAD_PROP.test(unescapeCss(prop).trim())) return null;
  const v = unescapeCss(value);
  if (BAD_VALUE.test(v)) return null;
  if (unescapeCss(prop).trim().toLowerCase() === "position" && /^\s*(?:fixed|sticky|-webkit-sticky)\b/i.test(v)) return "static";
  return value;
}

// "html body .a" -> ".mail .a", "body" -> ".mail"
const ROOTS = /^(?:(?:html|body|:root)(?![\w-])\s*(?:[>+~]\s*)?)+/i;
function scope(sel: string): string {
  const s = sel.trim();
  if (!s) return "";
  const m = ROOTS.exec(s);
  if (!m) return `.mail ${s}`;
  const rest = s.slice(m[0].length).trim();
  if (!rest) return ".mail";
  if (/^[.#[:]/.test(rest) && !/\s$/.test(m[0])) return `.mail${rest}`;
  const comb = /([>+~])\s*$/.exec(m[0])?.[1];
  return comb ? `.mail ${comb} ${rest}` : `.mail ${rest}`;
}

function sweep(node: Container, scoped: boolean) {
  const kids: ChildNode[] = [];
  node.each((c) => { kids.push(c); });
  for (const c of kids) {
    if (c.type === "decl") {
      const v = declOk(c.prop, c.value);
      if (v === null) c.remove();
      else c.value = v;
    } else if (c.type === "rule") {
      if (scoped) {
        const sels = c.selectors.map(scope).filter(Boolean);
        if (!sels.length) { c.remove(); continue; }
        c.selectors = [...new Set(sels)];
      }
      sweep(c, scoped);
      if (!c.nodes?.length) c.remove();
    } else if (c.type === "atrule") {
      const name = c.name.toLowerCase();
      if (name === "media" || name === "supports") sweep(c, scoped);
      else if (/keyframes$/.test(name)) sweep(c, false);
      else { c.remove(); continue; }
      if (!c.nodes?.length) c.remove(); // @import, @font-face, @charset, @page, @namespace, ...
    } else c.remove(); // comments
  }
}

// Compact CSS text: `.mail .a{color:red}`.
function write(node: Container): string {
  let out = "";
  node.each((c) => {
    if (c.type === "decl") out += `${out && !out.endsWith("}") && !out.endsWith("{") ? ";" : ""}${c.prop}:${c.value.trim()}${c.important ? " !important" : ""}`;
    else if (c.type === "rule") out += `${c.selectors.join(",")}{${write(c)}}`;
    else if (c.type === "atrule") out += `@${c.name} ${c.params}{${write(c)}}`;
  });
  return out;
}

function cssOf(raw: string): string {
  const text = raw.replace(/<!--|-->/g, "");
  let root: Root;
  try { root = postcss.parse(text); } catch { return ""; }
  sweep(root, true);
  // An opening angle bracket can only be inside a string here; this keeps "</style>" from ending the style box.
  return write(root).replace(/</g, "\\3c ");
}

// A style="..." value, cleaned the same way; "" when it can't be read as plain declarations.
function inlineStyle(style: string): string {
  let root: Root;
  try { root = postcss.parse(`a{${style}}`); } catch { return ""; }
  const only = root.nodes.length === 1 ? root.nodes[0] : undefined;
  if (!only || only.type !== "rule") return "";
  sweep(only, false);
  return write(only);
}

// ---- HTML ----

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

// Plain text as HTML: paragraphs kept, web addresses become links.
function htmlOfText(text: string): string {
  const body = esc(text).replace(/https?:\/\/[^\s<>"']+/g, (u) => {
    const tail = /[.,;:!?)\]]+$/.exec(u)?.[0] ?? "";
    const url = tail ? u.slice(0, -tail.length) : u;
    return `<a href="${url}">${url}</a>${tail}`;
  });
  return `<div style="white-space:pre-wrap">${body}</div>`;
}

// Only a path on the scene itself ("/f/cid/1"), never another host.
const scenePath = (s: string | null): s is string => !!s && /^\/(?!\/)[^\s"'<>\\]*$/.test(s);
const px = (v: string | undefined, d: number, max: number) => {
  const n = /^\s*(\d{1,5})\s*(?:px)?\s*$/.exec(v ?? "");
  return n ? Math.min(Math.max(parseInt(n[1]!, 10), 1), max) : d;
};

// The style and background colour on <body>; they belong to the message box.
function bodyStyle(html: string): string {
  let out = "";
  const p = new Parser({
    onopentag(tag, a) {
      if (tag !== "body" || out) return;
      const bg = a.bgcolor && /^#?[\w]{3,20}$/.test(a.bgcolor) ? `background-color:${a.bgcolor}` : "";
      out = [bg, a.style ?? ""].filter(Boolean).join(";");
    },
  });
  p.write(html);
  p.end();
  return out;
}

export function clean(email: Email, o: CleanOptions): Cleaned {
  const source = email.html ?? (email.text ? htmlOfText(email.text) : "");
  if (!source.trim()) return { html: "", css: "", blocked: 0, links: [] };

  const blocks = [...source.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style\s*>/gi)].map((m) => m[1]!);
  const body = bodyStyle(source);
  const css = [body ? `body{${body}}` : "", ...blocks].filter(Boolean).map(cssOf).filter(Boolean).join("\n");

  const text = linksOf(source);
  const links: Link[] = [];
  let blocked = 0;

  const html = sanitizeHtml(source, {
    allowedTags: TAGS,
    allowedAttributes: { "*": GLOBAL, a: ["href", ...GLOBAL], img: ["src", "alt", ...GLOBAL] },
    allowedSchemes: ["http", "https", "mailto"],
    allowedSchemesByTag: { img: [] },
    allowProtocolRelative: false,
    nonTextTags: NO_TEXT,
    transformTags: {
      "*": (tag, attribs) => {
        if (attribs.style !== undefined) {
          const s = inlineStyle(attribs.style);
          if (s) attribs.style = s;
          else delete attribs.style;
        }
        return { tagName: tag, attribs };
      },
      a: (tag, attribs) => {
        const href = (attribs.href ?? "").trim();
        delete attribs.href;
        if (!href) return { tagName: tag, attribs };
        links.push({ href, text: text[links.length]?.text ?? "" });
        attribs.href = o.link(links.length);
        return { tagName: tag, attribs };
      },
      img: (tag, attribs) => {
        const src = (attribs.src ?? "").trim();
        const mine = src && (/^cid:/i.test(src) || /^https?:\/\//i.test(src)) ? o.image(src) : null;
        if (scenePath(mine)) return { tagName: tag, attribs: { ...attribs, src: mine } as Record<string, string> };
        blocked++;
        const w = px(attribs.width, 160, 600);
        const h = px(attribs.height, 60, 2000);
        const alt = (attribs.alt ?? "").trim();
        return {
          tagName: "span",
          attribs: { class: "blocked", style: `display:inline-block;overflow:hidden;width:${w}px;height:${h}px` },
          text: alt ? `Image not shown: ${alt}` : "Image not shown",
        };
      },
    },
  });
  return { html, css, blocked, links };
}
