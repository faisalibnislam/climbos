// Changing an email: blocks put in, moved and taken out, the last 50 steps to go back to, and text between what the server keeps and what the text editor shows. Pure, so it can be tested.
import { PLAIN, type Block, type EmailDoc, type Line, type Look, type Small, type Span } from "@climbos/cloud/letter";

export type Type = Block["type"];
export const newId = () => Math.random().toString(36).slice(2, 12);
const line = (text: string): Line => ({ spans: text ? [{ text }] : [] });
/** A new block. A picture is only made once it's uploaded, because an email can't be saved with a picture that isn't there. */
export function make(type: Exclude<Type, "picture">): Block {
  const id = newId();
  switch (type) {
    case "text": return { id, type, lines: [line("")] };
    case "heading": return { id, type, text: "", size: "large" };
    case "button": return { id, type, text: "", link: "", side: "left" };
    case "line": return { id, type };
    case "space": return { id, type, size: "medium" };
    case "columns": return { id, type, columns: [[{ id: newId(), type: "text", lines: [line("")] }], [{ id: newId(), type: "text", lines: [line("")] }]] };
  }
}

/** A place in the email: in the main list, or in one side of two columns. */
export type Spot = { list: string; at: number };
export const MAIN = "main";
const sideKey = (id: string, n: number) => `${id}:${n}`;
/** Every list with its key, the main one first. */
export const listsOf = (doc: EmailDoc): { key: string; blocks: Block[] }[] => [{ key: MAIN, blocks: doc.blocks }, ...doc.blocks.flatMap((b) => (b.type === "columns" ? b.columns.map((c, n) => ({ key: sideKey(b.id, n), blocks: c as Block[] })) : []))];
export function find(doc: EmailDoc, id: string | null): { block: Block; spot: Spot; count: number } | null {
  if (id) for (const l of listsOf(doc)) { const at = l.blocks.findIndex((b) => b.id === id); if (at >= 0) return { block: l.blocks[at]!, spot: { list: l.key, at }, count: l.blocks.length }; }
  return null;
}
const inList = (doc: EmailDoc, key: string, change: (l: Block[]) => Block[]): EmailDoc => key === MAIN ? { ...doc, blocks: change(doc.blocks) } : { ...doc, blocks: doc.blocks.map((b) => (b.type === "columns" && key.startsWith(`${b.id}:`) ? { ...b, columns: b.columns.map((c, n) => (sideKey(b.id, n) === key ? (change(c) as Small[]) : c)) as [Small[], Small[]] } : b)) };
/** What may stand in a list. A column holds text, pictures and buttons. */
export const fits = (key: string, type: Type) => key === MAIN || type === "text" || type === "picture" || type === "button";
export const insert = (doc: EmailDoc, spot: Spot, block: Block): EmailDoc => (fits(spot.list, block.type) ? inList(doc, spot.list, (l) => [...l.slice(0, spot.at), block, ...l.slice(spot.at)]) : doc);
/** Under the chosen block, or at the end. What doesn't fit in a column goes under the columns. */
export function after(doc: EmailDoc, id: string | null, type: Type): Spot {
  const f = find(doc, id);
  if (!f) return { list: MAIN, at: doc.blocks.length };
  return fits(f.spot.list, type) ? { ...f.spot, at: f.spot.at + 1 } : after(doc, f.spot.list.slice(0, f.spot.list.lastIndexOf(":")), type);
}
export const change = (doc: EmailDoc, id: string, part: object): EmailDoc => { const f = find(doc, id); return f ? inList(doc, f.spot.list, (l) => l.map((b) => (b.id === id ? ({ ...b, ...part } as Block) : b))) : doc; };
export const take = (doc: EmailDoc, id: string): EmailDoc => { const f = find(doc, id); return f ? inList(doc, f.spot.list, (l) => l.filter((b) => b.id !== id)) : doc; };
/** To before what is at `at` now, in its own list. */
export function moveTo(doc: EmailDoc, id: string, at: number): EmailDoc {
  const f = find(doc, id), to = f && Math.max(0, Math.min(f.count - 1, at > f.spot.at ? at - 1 : at));
  return !f || to === f.spot.at ? doc : inList(doc, f.spot.list, (l) => { const rest = l.filter((b) => b.id !== id); return [...rest.slice(0, to!), f.block, ...rest.slice(to!)]; });
}
export const moveBy = (doc: EmailDoc, id: string, by: 1 | -1): EmailDoc => { const f = find(doc, id); return f && f.spot.at + by >= 0 && f.spot.at + by < f.count ? moveTo(doc, id, by > 0 ? f.spot.at + 2 : f.spot.at - 1) : doc; };

// Steps back

export type Past = { back: EmailDoc[]; on: EmailDoc[]; key: string; at: number };
export const START: Past = { back: [], on: [], key: "", at: 0 };
/** Keeps how it was before a change. Typing in one place within a second is one step. */
export const keep = (p: Past, was: EmailDoc, key: string, now: number): Past => (key && key === p.key && now - p.at < 1000 && p.back.length ? { ...p, on: [], at: now } : { back: [...p.back, was].slice(-50), on: [], key, at: now });
export const undo = (p: Past, now: EmailDoc): { doc: EmailDoc; past: Past } | null => (p.back.length ? { doc: p.back.at(-1)!, past: { back: p.back.slice(0, -1), on: [...p.on, now], key: "", at: 0 } } : null);
export const redo = (p: Past, now: EmailDoc): { doc: EmailDoc; past: Past } | null => (p.on.length ? { doc: p.on.at(-1)!, past: { back: [...p.back, now], on: p.on.slice(0, -1), key: "", at: 0 } } : null);

// Text

/** What the text editor works with. */
export type Json = { type?: string; text?: string; attrs?: Record<string, unknown>; marks?: { type: string; attrs?: Record<string, unknown> }[]; content?: Json[] };
export const KEY = /^[A-Za-z][\w.]{0,99}$/;
/** What stands in for an empty field can't hold the signs a field is written with. */
export const tag = (key: string, or = "") => { const o = or.replace(/[{}|\r\n]/g, "").trim(); return `{{${key}${o ? `|${o}` : ""}}}`; };
function pieces(text: string, marks?: Json["marks"]): Json[] {
  const out: Json[] = [], more = marks?.length ? { marks } : {}, plain = (t: string) => t.split("\n").forEach((x, n) => { if (n) out.push({ type: "hardBreak" }); if (x) out.push({ type: "text", text: x, ...more }); });
  let at = 0;
  for (const m of text.matchAll(/\{\{\s*([A-Za-z][\w.]{0,99})\s*(?:\|([^{}]*))?\}\}/g)) { plain(text.slice(at, m.index)); out.push({ type: "field", attrs: { key: m[1]!, or: (m[2] ?? "").trim() }, ...more }); at = m.index + m[0].length; }
  plain(text.slice(at));
  return out;
}
const marksOf = (s: Span) => [...(s.bold ? [{ type: "bold" }] : []), ...(s.italic ? [{ type: "italic" }] : []), ...(s.link ? [{ type: "link", attrs: { href: s.link } }] : [])];
const paragraph = (content: Json[]): Json => ({ type: "paragraph", ...(content.length ? { content } : {}) });
export function toJson(lines: Line[]): Json {
  const out: Json[] = [];
  for (const l of lines.length ? lines : [line("")]) {
    const p = paragraph(l.spans.flatMap((s) => pieces(s.text, marksOf(s))));
    if (!l.list) { out.push(p); continue; }
    const type = l.list === "bullet" ? "bulletList" : "orderedList", last = out.at(-1), one: Json = { type: "listItem", content: [p] };
    if (last?.type === type) last.content!.push(one); else out.push({ type, content: [one] });
  }
  return { type: "doc", content: out };
}
function spansOf(nodes: Json[] = []): Span[] {
  const out: Span[] = [];
  for (const n of nodes) {
    const text = n.type === "text" ? (n.text ?? "") : n.type === "hardBreak" ? "\n" : n.type === "field" ? tag(String(n.attrs?.key ?? ""), String(n.attrs?.or ?? "")) : "", has = (t: string) => n.marks?.find((m) => m.type === t), href = has("link")?.attrs?.href;
    if (!text) continue;
    const s: Span = { text, ...(has("bold") ? { bold: true } : {}), ...(has("italic") ? { italic: true } : {}), ...(typeof href === "string" && href ? { link: href } : {}) }, last = out.at(-1);
    if (last && (n.type === "hardBreak" || (Boolean(last.bold) === Boolean(s.bold) && Boolean(last.italic) === Boolean(s.italic) && last.link === s.link))) last.text += text; else out.push(s);
  }
  return out;
}
export function fromJson(doc: Json): Line[] {
  const out: Line[] = [], walk = (nodes: Json[] = [], list?: Line["list"]) => {
    for (const n of nodes) if (n.type === "paragraph") out.push({ ...(list ? { list } : {}), spans: spansOf(n.content) }); else if (n.type === "bulletList" || n.type === "orderedList") walk(n.content, n.type === "bulletList" ? "bullet" : "number"); else if (n.content) walk(n.content, list);
  };
  walk(doc.content);
  return out.length ? out : [line("")];
}
/** One line without bold or links, such as a heading or the subject. */
export const wordsToJson = (t: string): Json => ({ type: "doc", content: [paragraph(pieces(t.replace(/\s*\n\s*/g, " ")))] });
export const wordsFromJson = (doc: Json): string => (doc.content ?? []).map((p) => spansOf(p.content).map((s) => s.text).join("")).join(" ");

// Starting points

export const LAYOUTS = [
  { id: "letter", title: "Plain letter", note: "Text, as from one person to another" }, { id: "news", title: "News", note: "A heading, a few short stories and a button" },
  { id: "announcement", title: "Announcement", note: "One thing, said large, with one button" }, { id: "empty", title: "Start empty", note: "Add the blocks yourself" },
] as const;
export type Layout = (typeof LAYOUTS)[number]["id"];
const HI: Line = line(`Hi ${tag("firstName", "there")},`);
export function layout(id: Layout, look: Look = PLAIN.look): EmailDoc {
  const text = (...lines: Line[]): Block => ({ id: newId(), type: "text", lines }), big = (t: string, size: "large" | "small" = "large", side?: "center"): Block => ({ id: newId(), type: "heading", text: t, size, ...(side ? { side } : {}) }), button = (side: "left" | "center"): Block => ({ id: newId(), type: "button", text: "Read more", link: "", side });
  const blocks: Block[] = id === "letter" ? [text(HI, line("Write what you want to tell them here."), line("Best wishes,"))]
    : id === "news" ? [big("The headline of your news"), text(HI, line("Say in two sentences what this email is about.")), big("The first story", "small"), text(line("What happened, and why it matters to them.")), { id: newId(), type: "line" }, big("The second story", "small"), text(line("What happened, and why it matters to them.")), button("left")]
      : id === "announcement" ? [{ id: newId(), type: "space", size: "small" }, big("The one thing you want to say", "large", "center"), { ...(text(line("Say in one or two sentences what is new and who it’s for.")) as Extract<Block, { type: "text" }>), side: "center" }, button("center"), { id: newId(), type: "space", size: "small" }] : [];
  return { blocks, look };
}
