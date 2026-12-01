import { parseDocument } from "htmlparser2";
import type { ChildNode } from "domhandler";

// A page's readable text for the local models: one line per block, navigation,
// header, footer and forms left out, image alt text kept (some team pages put
// the name only there), long repeated blurbs dropped.

const BLOCK = new Set(["p", "div", "section", "article", "li", "ul", "ol", "tr", "td", "th", "br", "header", "footer", "main", "aside", "figure", "figcaption", "blockquote", "dd", "dt", "h1", "h2", "h3", "h4", "h5", "h6", "a", "span", "strong", "b", "em", "small", "label", "button"]);
const SKIP = new Set(["script", "style", "noscript", "svg", "template", "head", "nav", "header", "footer", "form", "select", "iframe"]);

export type PageText = {
  lines: string[];
  /** Text of h1-h6 and strong/b elements, in order (where team pages put names). */
  headings: string[];
};

export function pageText(html: string): PageText {
  const doc = parseDocument(html);
  const lines: string[] = [];
  const headings: string[] = [];
  let line = "";
  const flush = () => {
    const t = line.replace(/\s+/g, " ").trim();
    if (t) lines.push(t);
    line = "";
  };
  const textOf = (n: ChildNode): string => (n.type === "text" ? n.data : "children" in n ? (n.children as ChildNode[]).map(textOf).join(" ") : "");
  const walk = (n: ChildNode) => {
    if (n.type === "text") {
      line += n.data.replace(/&nbsp;/g, " ");
      return;
    }
    if (n.type !== "tag") {
      if ("children" in n) for (const c of n.children as ChildNode[]) walk(c);
      return;
    }
    if (SKIP.has(n.name)) return;
    if (/^h[1-6]$/.test(n.name) || n.name === "strong" || n.name === "b") {
      const h = textOf(n).replace(/\s+/g, " ").trim();
      if (h) headings.push(h);
    }
    const block = BLOCK.has(n.name);
    if (block) flush();
    if (n.name === "img" && n.attribs.alt?.trim()) {
      flush();
      line = `[image: ${n.attribs.alt.trim()}]`;
      flush();
    }
    for (const c of n.children) walk(c);
    if (block) flush();
  };
  for (const c of doc.children) walk(c);
  flush();
  const seen = new Set<string>();
  const kept = lines.filter((l, i) => l !== lines[i - 1] && (l.length < 80 || (seen.has(l) ? false : (seen.add(l), true))));
  return { lines: kept, headings };
}

/** The page's text joined by newlines, cut at `max` characters on a line boundary. */
export function joinedText(t: PageText, max = 20_000): string {
  let out = "";
  for (const l of t.lines) {
    if (out.length + l.length + 1 > max) break;
    out += (out ? "\n" : "") + l;
  }
  return out;
}
