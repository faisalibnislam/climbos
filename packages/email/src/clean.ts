// Cleans an email's HTML so the inbox scene can show it: nothing runs, nothing loads,
// every link goes to the scene, and the email's styles stay inside the message box (.mail).
import postcss, { type ChildNode, type Container, type Root } from "postcss";
import sanitizeHtml from "sanitize-html";
import { Parser } from "htmlparser2";
import { cutOut } from "@climbos/engine/cutOut";
import type { Link } from "./html.ts";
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
const GLOBAL = ["style", "class", "id", "dir", "lang", "title", "align", "valign", "width", "height", "bgcolor", "border", "cellpadding", "cellspacing", "colspan", "rowspan", "color", "face", "size"];
// Tags whose words are never shown, even though the tag itself is dropped.
const NO_TEXT = ["style", "script", "textarea", "option", "noscript", "title", "head", "template", "svg", "math", "iframe", "object", "embed", "select", "button"];

// ---- CSS ----

// Anything that can fetch or run something. Escapes (u\72l) are undone before the check.
const BAD_VALUE = /(?:^|[^\w-])(?:url|src|image|image-set|-webkit-image-set|cross-fade|-webkit-cross-fade|element|paint|expression)\s*\(|@import|javascript:/i;
const BAD_PROP = /^(?:behavior|-moz-binding|binding)$/i;
const noComments = (css: string, by = "") => cutOut(css, /\/\*/g, () => "\\*/", by);
const unescapeCss = (s: string) =>
  noComments(s).replace(/\\([0-9a-f]{1,6})\s?/gi, (_, h: string) => String.fromCodePoint(Math.min(parseInt(h, 16) || 0xfffd, 0x10ffff))).replace(/\\(.)/gs, "$1");

// Every email class and id gets "m-" in front, so an email can't borrow the scene's own styles.
const PREFIX = "m-";
const prefixClasses = (v: string) => v.split(/\s+/).filter(Boolean).map((c) => PREFIX + c).join(" ");
const IDENT = /("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\[[^[\]]*\]|[.#](?:[\w-]|\\.|[^\x00-\x7f])+)/g;
const prefixSelector = (sel: string) => sel.replace(IDENT, (t) => (t[0] === "." || t[0] === "#" ? t[0] + PREFIX + t.slice(1) : t));

// Names used by @keyframes; they get the prefix too, and so do the animations that point at them.
const plainName = (t: string) => unescapeCss(t.trim()).replace(/^(["'])(.*)\1$/s, "$2").trim();
const keyframeNames = (css: string[]) => new Set(css.flatMap((c) => [...c.matchAll(/@(?:-[a-z]+-)?keyframes\s+("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|(?:\\[0-9a-f]{1,6}\s?|\\.|[^\s{\\])+)/gi)].map((m) => plainName(m[1]!)).filter((n) => /^[\w-]+$/.test(n))));
type Names = Set<string>;

// The words a background may hold beside its colour.
const NOT_COLORS = new Set("none repeat repeat-x repeat-y no-repeat space round scroll fixed local center top bottom left right cover contain auto border-box padding-box content-box inherit initial unset revert important".split(" "));
/** The colour of a background that also names a picture. Without it, white words on a dark band would be white on white. Null when there is none, or when anything but a picture is left. */
function colorBehind(v: string): string | null {
  const rest = v.replace(/url\((?:\s*"[^"]*"\s*|\s*'[^']*'\s*|[^"'()]*)\)/gi, " ");
  if (BAD_VALUE.test(rest) || !/^[\w\s#%.,()/!-]*$/.test(rest)) return null;
  const exact = /#[0-9a-f]{3,8}\b|\b(?:rgb|hsl)a?\([\d\s.,%/]*\)/i.exec(rest)?.[0];
  return exact ?? rest.toLowerCase().match(/(?<![\w#%.-])[a-z][a-z-]*(?![\w(-])/g)?.find((w) => !NOT_COLORS.has(w)) ?? null;
}

// A declaration is kept unless it could load or run something. Position is only kept when it is
// plainly static, relative or absolute: anything else (fixed, sticky, var(), env()) becomes static.
function declOk(prop: string, value: string, names: Names): string | null {
  const p = unescapeCss(prop).trim().toLowerCase();
  if (BAD_PROP.test(p)) return null;
  const v = unescapeCss(value);
  if (BAD_VALUE.test(v)) return p === "background" ? colorBehind(v) : null;
  if (p === "position") return /^\s*(?:static|relative|absolute)\s*$/i.test(v) ? value : "static";
  if (/^(?:-webkit-)?animation(?:-name)?$/.test(p)) return value.replace(/"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|(?:[\w-]|\\[0-9a-f]{1,6}\s?|\\.)+/gi, (t) => { const n = plainName(t); return names.has(n) ? PREFIX + n : t; });
  return value;
}

// A selector as compounds with the combinator before each one. Only top-level spaces and > + ~ count;
// brackets, brackets-in-parens, strings and escapes stay inside their compound.
type Step = { comb: "" | " " | ">" | "+" | "~"; text: string };
function steps(sel: string): Step[] {
  const out: Step[] = [];
  let comb: Step["comb"] = "";
  let cur = "";
  let depth = 0;
  let quote = "";
  const flush = () => { if (cur) { out.push({ comb, text: cur }); comb = " "; cur = ""; } };
  for (let i = 0; i < sel.length; i++) {
    const ch = sel[i]!;
    if (ch === "\\") { cur += ch + (sel[++i] ?? ""); continue; }
    if (quote) { cur += ch; if (ch === quote) quote = ""; continue; }
    if (ch === '"' || ch === "'") { quote = ch; cur += ch; continue; }
    if (ch === "(" || ch === "[") depth++;
    else if (ch === ")" || ch === "]") depth = Math.max(0, depth - 1);
    if (!depth && /\s/.test(ch)) { flush(); continue; }
    if (!depth && (ch === ">" || ch === "+" || ch === "~")) {
      flush();
      if ((comb as string) === " " || (comb as string) === "") comb = ch; // a second combinator in a row keeps the first
      continue;
    }
    cur += ch;
  }
  flush();
  return out;
}

// "html body .a" -> ".mail .a", "body:not(.x) > p" -> ".mail:not(.x) > p". Anything that could reach the
// email's neighbours (a leading combinator, or ~ / + right after the html/body/:root part) is dropped.
const ROOT = /^(?:html|body|:root)(?![\w\\-])/i;
function scope(raw: string): string {
  const parts = steps(noComments(raw, " "));
  if (!parts.length || parts[0]!.comb !== "") return "";
  let i = 0;
  let head = "";
  while (i < parts.length && ROOT.test(parts[i]!.text)) {
    head = parts[i]!.text.replace(ROOT, "");
    const next = parts[i + 1]?.comb;
    if (next === "+" || next === "~") return "";
    i++;
  }
  const tail = parts.slice(i).map((p, k) => (k === 0 && !i ? p.text : ` ${p.comb === " " ? "" : p.comb + " "}${p.text}`)).join("");
  if (!i) return `.mail ${tail}`;
  return `.mail${head}${tail}`;
}

function sweep(node: Container, scoped: boolean, names: Names) {
  const kids: ChildNode[] = [];
  node.each((c) => { kids.push(c); });
  const inRule = node.type === "rule";
  for (const c of kids) {
    if (c.type === "decl") {
      const v = declOk(c.prop, c.value, names);
      if (v === null) c.remove();
      else c.value = v;
    } else if (c.type === "rule") {
      if (inRule) { c.remove(); continue; } // nested rules
      if (scoped) {
        const sels = c.selectors.map((x) => scope(prefixSelector(noComments(x, " ")))).filter(Boolean);
        if (!sels.length) { c.remove(); continue; }
        c.selectors = [...new Set(sels)];
      }
      sweep(c, scoped, names);
      if (!c.nodes?.length) c.remove();
    } else if (c.type === "atrule") {
      const name = c.name.toLowerCase();
      if (inRule) { c.remove(); continue; }
      if (name === "media" || name === "supports") sweep(c, scoped, names);
      else if (/keyframes$/.test(name)) {
        const n = plainName(c.params);
        if (!names.has(n)) { c.remove(); continue; }
        c.params = PREFIX + n;
        sweep(c, false, names);
      } else { c.remove(); continue; } // @import, @font-face, @charset, @page, @namespace, ...
      if (!c.nodes?.length) c.remove();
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

function cssOf(raw: string, names: Names): string {
  const text = raw.replace(/<!--|-->/g, "");
  let root: Root;
  try { root = postcss.parse(text); } catch { return ""; }
  sweep(root, true, names);
  // An opening angle bracket can only be inside a string here; this keeps "</style>" from ending the style box.
  return write(root).replace(/</g, "\\3c ");
}

// A style="..." value, cleaned the same way; plain declarations only, "" when it can't be read.
function inlineStyle(style: string, names: Names): string {
  let root: Root;
  try { root = postcss.parse(`a{${style}}`); } catch { return ""; }
  const only = root.nodes.length === 1 ? root.nodes[0] : undefined;
  if (!only || only.type !== "rule") return "";
  sweep(only, false, names);
  return write(only);
}

// ---- HTML ----

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

// What a mail app makes a link of in plain text: a whole address, one that starts with www., an email address, or a name with an ending people use for websites.
const ADDRESS = /https?:\/\/[^\s<>"']+|\bwww\.[^\s<>"']+|\b(?<=(?<![\w.+-])[.+-]*)[\w.+-]+@[\w-]+(?:\.[\w-]+)+|(?<![\w@./-])(?:[a-z\d](?:[a-z\d-]*[a-z\d])?\.)+(?:com|org|net|io|co|ai|app|dev|design|me|studio|agency|shop|store|uk|de|fr|eu|ca|au|in|us|biz|info|example)\b(?:\/[^\s<>"']*)?/gi;
// Plain text as HTML: paragraphs kept, web addresses become links.
function htmlOfText(text: string): string {
  const body = esc(text).replace(ADDRESS, (u) => {
    const tail = /(?<![.,;:!?)\]])[.,;:!?)\]]+$/.exec(u)?.[0] ?? "";
    const url = tail ? u.slice(0, -tail.length) : u;
    return `<a href="${/^https?:/.test(url) ? "" : url.includes("@") ? "mailto:" : "https://"}${url}">${url}</a>${tail}`;
  });
  return `<div style="white-space:pre-wrap">${body}</div>`;
}

// Only a path on the scene itself ("/f/cid/1"), never another host.
const scenePath = (s: string | null): s is string => !!s && /^\/(?!\/)[^\s"'<>\\]*$/.test(s);
const px = (v: string | undefined, d: number, max: number) => {
  const n = /^\s*(\d{1,5})\s*(?:px\s*)?$/.exec(v ?? "");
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

// The text of each <style> that is closed. A parser reads them, so one written inside a comment is left out.
function styleBlocks(html: string): string[] {
  const out: string[] = [];
  let cur: string | null = null;
  const p = new Parser({
    onopentag(tag) { if (tag === "style") cur = ""; },
    ontext(t) { if (cur !== null) cur += t; },
    onclosetag(tag, implied) { if (tag === "style" && cur !== null) { if (!implied) out.push(cur); cur = null; } },
  });
  p.write(html);
  p.end();
  return out;
}

// What a link is called when it is only a picture that says nothing of itself.
function pictureLabel(href: string): string {
  try {
    const u = new URL(href);
    if (/^https?:$/.test(u.protocol) && u.hostname) return `Link to ${u.hostname.replace(/^www\./, "")}`;
    if (u.protocol === "mailto:" && u.pathname) return `Email to ${u.pathname}`;
  } catch { /* not an address */ }
  return "Link";
}

// A blocked picture's size: a percentage stays one, anything else is in pixels.
const size = (v: string | undefined, d: number, max: number) => {
  const n = /^\s*(\d{1,4}(?:\.\d{1,4})?)\s*%\s*$/.exec(v ?? "");
  return n ? `${Math.min(Math.max(Number(n[1]), 1), 100)}%` : `${px(v, d, max)}px`;
};

export function clean(email: Email, o: CleanOptions): Cleaned {
  const source = email.html ?? (email.text ? htmlOfText(email.text) : "");
  if (!source.trim()) return { html: "", css: "", blocked: 0, links: [] };

  const blocks = styleBlocks(source);
  const body = bodyStyle(source);
  const sheets = [body ? `body{${body}}` : "", ...blocks].filter(Boolean);
  const names = keyframeNames(sheets);
  const css = sheets.map((c) => cssOf(c, names)).filter(Boolean).join("\n");

  const links: Link[] = [];
  // Marks the placeholder box so the class rule below leaves its class alone; the email can't guess it.
  const mark = crypto.randomUUID();
  let skip = false;
  // Link text is gathered while the HTML is cleaned, so it always belongs to the link number it sits in.
  const open: (number | null)[] = [];
  let blocked = 0;
  const pictured = new Set<number>();

  const html = sanitizeHtml(source, {
    allowedTags: TAGS,
    allowedAttributes: { "*": GLOBAL, a: ["href", ...GLOBAL], img: ["src", "alt", ...GLOBAL] },
    allowedSchemes: ["http", "https", "mailto"],
    allowedSchemesByTag: { img: [] },
    allowProtocolRelative: false,
    nonTextTags: NO_TEXT,
    onOpenTag: (name) => { if (name === "a") open.push(null); },
    onCloseTag: (name) => { if (name === "a") open.pop(); },
    textFilter: (t) => {
      if (skip) { skip = false; return t; }
      const i = open[open.length - 1];
      if (i != null) links[i - 1]!.text += t.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, "&");
      return t;
    },
    transformTags: {
      "*": (tag, attribs) => {
        if (attribs["data-b"] === mark) { delete attribs["data-b"]; return { tagName: tag, attribs }; }
        if (attribs.class !== undefined) attribs.class = prefixClasses(attribs.class);
        if (attribs.id !== undefined) attribs.id = PREFIX + attribs.id;
        if (attribs.style !== undefined) {
          const s = inlineStyle(attribs.style, names);
          if (s) attribs.style = s;
          else delete attribs.style;
        }
        return { tagName: tag, attribs };
      },
      a: (tag, attribs) => {
        const href = (attribs.href ?? "").trim();
        delete attribs.href;
        if (!href) return { tagName: tag, attribs };
        links.push({ href, text: "" });
        open[open.length - 1] = links.length;
        attribs.href = o.link(links.length);
        return { tagName: tag, attribs };
      },
      img: (tag, attribs) => {
        const src = (attribs.src ?? "").trim();
        // Every address is the caller's to look up, relative ones too (a web version's). Only a scene path it gives back is kept.
        const mine = src && !/^(?:data|javascript|vbscript|blob|file):/i.test(src) ? o.image(src) : null;
        const alt = (attribs.alt ?? "").trim();
        const link = open[open.length - 1];
        if (link != null) pictured.add(link);
        if (link != null && alt) links[link - 1]!.text += ` ${alt} `;
        if (scenePath(mine)) return { tagName: tag, attribs: { ...attribs, src: mine } as Record<string, string> };
        blocked++;
        const w = size(attribs.width, 160, 600);
        const h = size(attribs.height, 60, 2000);
        skip = true;
        return {
          tagName: "span",
          attribs: { "data-b": mark, class: "blocked", style: `display:inline-block;overflow:hidden;width:${w};height:${h}` },
          text: alt ? `Image not shown: ${alt}` : "Image not shown",
        };
      },
    },
  });
  links.forEach((l, i) => {
    l.text = l.text.replace(/\s+/g, " ").trim();
    if (!l.text && pictured.has(i + 1)) l.text = pictureLabel(l.href);
  });
  return { html, css, blocked, links };
}
