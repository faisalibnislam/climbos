// Whether a drawing may be drawn. The program that draws SVG can't be stopped once it has begun, and a file of a few kilobytes can keep it busy for minutes or take gigabytes:
// with a picture packed inside, a filter, or shapes that use shapes that use shapes. So the file is read first, and what an ordinary logo doesn't have is refused.
import "server-only";

/** What one may cost, in about a thousandth of a second each (measured 2026-12-30), drawn 1200 pixels wide. An ordinary logo is far below 1000. */
const MOST = 5000, /** How deep shapes may lie in each other: each half-transparent one takes a whole picture's memory. */ DEEP = 32, WORDS = 2000, SHEET = 200_000;
/** Pictures are unpacked at their full size, filters look at every pixel many times, patterns and markers draw their content again and again, and an include brings in a file nobody has read. */
const NEVER = /^(image|filter|fe.*|pattern|marker|include)$/;

/** One mark of the file: a comment, unread text, an instruction, or a tag. In a tag no value may hold "<", as in any proper file, so each is read once and no file takes long. */
const TAG = /<(\/?)([^\s<>/"'=!?]+)((?:[^<>"']|"[^"<]*"|'[^'<]*')*)>/y;
type Node = { tag: string; sets: [string, string][]; kids: Node[]; /** Letters of its line, and of its words. */ path: number; words: number };
class Heavy extends Error {}
const no = (): never => { throw new Heavy(); };

/** Letters written as numbers, which could spell anything. Names for them can't be made up, since a file that makes some is refused. */
const spelled = (s: string) => s.replace(/&(?:#(\d{1,7})|#x([\da-f]{1,6})|(amp|lt|gt|quot|apos));/gi, (_, d?: string, h?: string, n?: string) => { if (n) return { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" }[n.toLowerCase()]!; const c = d ? Number(d) : parseInt(h!, 16); return c > 0x10ffff ? no() : String.fromCodePoint(c); });
/** A filter in a style can be a blur without any element for it. A backslash could hide the word. */
function plainStyle(css: string) {
  if (css.includes("\\") || /@import/i.test(css) || /(?:^|[^\w-])filter\s*:(?!\s*none\s*(?:[;}!]|$))/i.test(css) || leaves(css)) no();
  return css;
}
function withoutNotes(css: string) {
  let out = "", at = 0;
  for (;;) { const open = css.indexOf("/*", at); if (open < 0) return out + css.slice(at); const shut = css.indexOf("*/", open + 2); if (shut < 0) return no(); out += css.slice(at, open); at = shut + 2; }
}
/** Whether an address leads out of the drawing. The drawing program opens such a file, also one packed into the address itself, and nobody would have read it. */
const leaves = (s: string) => [...s.matchAll(/url\(([\s"']*)/gi)].some((m) => s[m.index + m[0].length] !== "#");
/** The ids something is drawn with: a clip path, a mask, a gradient or a shape used again. */
const refs = (s: string) => [...s.matchAll(/url\(\s*["']?\s*#([^"')\s]*)/gi)].map((m) => m[1]!);

/** Reads the marks one after the other. What isn't in order is refused: the drawing program might make something else of it. */
function read(text: string): { root: Node; css: string } {
  const top: Node = { tag: "", sets: [], kids: [], path: 0, words: 0 }, open = [top];
  let css = "", words = 0, many = 0, at = 0;
  const tells = (s: string) => { if (open.at(-1)!.tag === "style") { css += s; if (css.length > SHEET) no(); } else if (open.some((n) => n.tag === "text")) { open.at(-1)!.words += s.length; if ((words += s.length) > WORDS) no(); } };
  for (;;) {
    const next = text.indexOf("<", at);
    if (next > at || next < 0) { const s = text.slice(at, next < 0 ? undefined : next); if (s.trim()) tells(spelled(s)); }
    if (next < 0) break;
    const until = (end: string, from: number) => { const n = text.indexOf(end, from); return n < 0 ? no() : n; };
    if (text.startsWith("<!--", next)) { at = until("-->", next + 4) + 3; continue; }
    if (text.startsWith("<![CDATA[", next)) { const n = until("]]>", next + 9); tells(text.slice(next + 9, n)); at = n + 3; continue; }
    if (text.startsWith("<?", next)) {
      const n = until("?>", next), said = text.slice(next, n);
      // An instruction can name a style sheet. The first line may name an encoding, and only one that spells tags as they stand here.
      if (!/^<\?xml\s/.test(said) || !/^(?:utf-8|us-ascii|iso-8859-1)$/i.test(/encoding\s*=\s*["']([^"']*)/.exec(said)?.[1] ?? "utf-8")) no();
      at = n + 2; continue;
    }
    if (text.startsWith("<!", next)) { const n = until(">", next), said = text.slice(next, n); if (!/^<!doctype\s/i.test(said) || said.includes("[")) no(); at = n + 1; continue; }
    TAG.lastIndex = next;
    const m = TAG.exec(text) ?? no(), tag = m[2]!.replace(/^.*:/, "").toLowerCase();
    at = TAG.lastIndex;
    if (m[1]) { if (open.length < 2 || open.pop()!.tag !== tag) no(); continue; }
    if (NEVER.test(tag) || ++many > MOST) no();
    const node: Node = { tag, sets: [], kids: [], path: 0, words: 0 };
    for (const [, name, a, b] of m[3]!.matchAll(/([^\s=/"']+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) {
      const key = name!.toLowerCase(), value = (a ?? b)!;
      if (key === "xml:base" || (/^(?:.*:)?href$/.test(key) && tag !== "a" && !spelled(value).trim().startsWith("#")) || leaves(spelled(value))) no();
      if (key === "d" || key === "points") node.path += value.length;
      else if (/^(?:id|class|style|filter|mask|clip-path|fill|stroke|stroke-dasharray|opacity|mix-blend-mode|isolation|href|.*:href)$/.test(key)) node.sets.push([key.replace(/^.*:/, ""), spelled(value)]);
    }
    open.at(-1)!.kids.push(node);
    if (!m[3]!.endsWith("/") && open.push(node) > DEEP + 1) no();
  }
  if (open.length > 1 || top.kids.length !== 1) no();
  return { root: top.kids[0]!, css: plainStyle(withoutNotes(css)) };
}

/** Adds up what drawing takes, with everything counted as often as it is drawn. */
function weigh(root: Node, css: string) {
  const byId = new Map<string, Node[]>(), done = new Map<Node, { cost: number; deep: number }>(), now = new Set<Node>();
  // A bracket inside quotes would end a rule too early here.
  if (/["'][^"'{}]*[{}]/.test(css.replace(/["'][^"'{}]*["']/g, ""))) no();
  const rules = [...css.matchAll(/([^{}]*)\{([^{}]*)\}/g)].flatMap(([, who, what]) => { const to = refs(what!); return to.length ? [{ who: who!.toLowerCase(), to }] : []; }), dashes = /stroke-dasharray/i.test(css), blends = /blend/i.test(css);
  const list = (n: Node) => { for (const [k, x] of n.sets) if (k === "id") byId.set(x, [...(byId.get(x) ?? []), n]); n.kids.forEach(list); };
  list(root);
  const of = (n: Node): { cost: number; deep: number } => {
    const known = done.get(n); if (known) return known;
    if (now.has(n) || now.size > 4 * DEEP) no();
    now.add(n);
    const names = [n.tag, "*", ":", "["], used: string[] = [];
    let cost = blends ? 7 : 1, deep = 0, dashed = dashes;
    for (const [k, x] of n.sets) {
      if (k === "id") names.push(x.toLowerCase()); else if (k === "class") names.push(...x.toLowerCase().split(/\s+/).filter(Boolean));
      else if (k === "style") plainStyle(withoutNotes(x)); else if (k === "filter" && !/^\s*(?:none\s*)?$/i.test(x)) no();
      if (k === "href") { if (x.trim().startsWith("#")) used.push(x.trim().slice(1)); } else if (k !== "id" && k !== "class") used.push(...refs(x));
      if (/dasharray/i.test(k + x)) dashed = true;
      const how = k + (k === "style" ? x : "");
      if (/blend/i.test(how)) cost += 6; else if (/opacity|isolation/i.test(how)) cost += 1;
    }
    // Which rule meets which shape is only guessed at, and rather once too often.
    for (const r of rules) if (names.some((x) => r.who.includes(x))) used.push(...r.to);
    // Finding where a line crosses itself takes the square of its length.
    cost += 0.55 * (n.path / 1000) ** 2 * (dashed ? 8 : 1) + 0.05 * n.words + (dashed ? 12 : 0);
    const add = (x: Node, extra: number) => { const its = of(x); cost += its.cost + extra; deep = Math.max(deep, its.deep); if (cost > MOST) no(); };
    for (const id of used) { if (id.includes("%")) no(); for (const x of byId.get(id) ?? []) add(x, x.tag === "clippath" || n.tag === "use" ? 1 : 6); }
    for (const x of n.kids) add(x, 0);
    if (++deep > DEEP || cost > MOST) no();
    now.delete(n); done.set(n, { cost, deep });
    return done.get(n)!;
  };
  of(root);
}

/** "fine" to draw, "heavy" when it is a drawing that could blow up or can't be read for sure, "other" when it isn't one. */
export function drawing(raw: Buffer): "fine" | "heavy" | "other" {
  const text = (() => { try { return new TextDecoder("utf-8", { fatal: true }).decode(raw); } catch { return null; } })();
  // Another encoding could hide every tag from this reading.
  if (text === null || text.includes("\0")) return raw.includes("<svg") || raw.includes(Buffer.from("svg", "utf16le")) ? "heavy" : "other";
  if (!/<(?:[^\s<>/:]+:)?svg[\s>/]/.test(text)) return "other";
  try { const { root, css } = read(text); if (root.tag !== "svg") return "other"; weigh(root, css); return "fine"; }
  catch (e) { if (e instanceof Heavy) return "heavy"; throw e; }
}
