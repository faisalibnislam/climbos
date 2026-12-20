// An email as blocks, and what mail programs get from it: plain old HTML and plain text. Pure, so the editor can draw the same thing.
// Text may hold fields of the person, written {{firstName|there}}: the key, then what to say when it's empty. Company fields start with "company.".

export type Side = "left" | "center" | "right";
export type Span = { text: string; bold?: boolean; italic?: boolean; link?: string };
export type Line = { list?: "bullet" | "number"; spans: Span[] };
type Text = { type: "text"; lines: Line[]; side?: Side };
/** `file` is the id `campaigns.addPicture` answered. */
type Picture = { type: "picture"; file: string; alt: string; link?: string };
type Button = { type: "button"; text: string; link: string; side?: Side };
export type Small = (Text | Picture | Button) & { id: string };
export type Block = Small | ({ id: string } & ({ type: "heading"; text: string; size: "large" | "small"; side?: Side } | { type: "line" } | { type: "space"; size: "small" | "medium" | "large" } | { type: "columns"; columns: [Small[], Small[]] }));
export type Look = { logo: boolean; /** Colours, such as #4b7f0f. */ button: string; link: string; type: "sans" | "serif" };
export type EmailDoc = { blocks: Block[]; look: Look; /** The sentence above the postal address. */ foot?: string };
export const PLAIN: EmailDoc = { blocks: [], look: { logo: true, button: "#4b7f0f", link: "#3d6a0c", type: "sans" } };
export const MOST_BLOCKS = 200, MOST_SIZE = 200_000;

/** What came in, with only what we know in it. Null when it isn't an email. A link may still be half typed; `goodLink` decides when it's used. */
export function docOf(raw: unknown): EmailDoc | null {
  type Any = Record<string, unknown>;
  const no = (): never => { throw new Error("no"); }, obj = (x: unknown): Any => (x && typeof x === "object" && !Array.isArray(x) ? (x as Any) : no()), list = (x: unknown, most: number): unknown[] => (Array.isArray(x) && x.length <= most ? x : no());
  const str = (x: unknown, most: number): string => (typeof x === "string" && x.length <= most ? x : no()), one = <T extends string>(x: unknown, of: readonly T[]): T => (of.includes(x as T) ? (x as T) : no()), color = (x: unknown) => (/^#[0-9a-f]{6}$/i.test(str(x, 7)) ? (x as string).toLowerCase() : no());
  const side = (x: Any) => (x.side === undefined ? {} : { side: one(x.side, ["left", "center", "right"] as const) }), link = (x: Any) => (x.link === undefined || x.link === "" ? {} : { link: str(x.link, 2000) });
  let n = 0;
  const block = (r: unknown, small: boolean): Block => {
    const b = obj(r), id = str(b.id, 40);
    if (++n > MOST_BLOCKS) no();
    if (b.type === "text") return { id, type: "text", ...side(b), lines: list(b.lines, 500).map((l) => { const x = obj(l); return { ...(x.list === undefined ? {} : { list: one(x.list, ["bullet", "number"] as const) }), spans: list(x.spans, 200).map((s) => { const y = obj(s); return { text: str(y.text, 20_000), ...(y.bold === true ? { bold: true } : {}), ...(y.italic === true ? { italic: true } : {}), ...link(y) }; }) }; }) };
    if (b.type === "picture") return { id, type: "picture", file: str(b.file, 64), alt: str(b.alt, 500), ...link(b) };
    if (b.type === "button") return { id, type: "button", text: str(b.text, 200), link: str(b.link, 2000), ...side(b) };
    if (small) return no();
    if (b.type === "heading") return { id, type: "heading", text: str(b.text, 500), size: one(b.size, ["large", "small"] as const), ...side(b) };
    if (b.type === "line") return { id, type: "line" };
    if (b.type === "space") return { id, type: "space", size: one(b.size, ["small", "medium", "large"] as const) };
    if (b.type === "columns") { const [x, y, ...more] = list(b.columns, 2); if (more.length || !x || !y) no(); return { id, type: "columns", columns: [list(x, 20).map((s) => block(s, true) as Small), list(y, 20).map((s) => block(s, true) as Small)] }; }
    return no();
  };
  try {
    const d = obj(raw), l = obj(d.look), doc: EmailDoc = { blocks: list(d.blocks, MOST_BLOCKS).map((b) => block(b, false)), look: { logo: l.logo === true, button: color(l.button), link: color(l.link), type: one(l.type, ["sans", "serif"] as const) }, ...(d.foot === undefined || d.foot === "" ? {} : { foot: str(d.foot, 500) }) };
    return JSON.stringify(doc).length <= MOST_SIZE ? doc : null;
  } catch { return null; }
}

/** The address a link leads to, or null when it can't be used. Only web pages and email addresses. */
export function goodLink(s: string | undefined): string | null {
  const t = (s ?? "").trim();
  if (!t || t.includes("{{") || /[\s\u0000-\u001f\\]/.test(t)) return null;
  try {
    const u = new URL(/^[\w-]+(\.[\w-]+)+([/?#:]|$)/.test(t) && !/^(https?|mailto):/i.test(t) ? `https://${t}` : t);
    if (u.protocol === "mailto:") return /^[^\s@?]+@[^\s@?]+\.[^\s@?]+$/.test(decodeURIComponent(u.pathname)) ? u.href : null;
    return (u.protocol === "https:" || u.protocol === "http:") && !u.username && !u.password && u.hostname.includes(".") ? u.href : null;
  } catch { return null; }
}

const flat = (blocks: Block[]): Exclude<Block, { type: "columns" }>[] => blocks.flatMap((b) => (b.type === "columns" ? b.columns.flat() : [b]));
const linksIn = (b: Block) => (b.type === "text" ? b.lines.flatMap((l) => l.spans.flatMap((s) => (s.link ? [s.link] : []))) : b.type === "picture" ? (b.link ? [b.link] : []) : b.type === "button" ? [b.link] : []);
/** Every web page the email leads to, once each, in reading order. A click is counted by its place here. */
export const linksOf = (doc: EmailDoc) => [...new Set(flat(doc.blocks).flatMap(linksIn).map(goodLink).filter((l) => l !== null && !l.startsWith("mailto:")))] as string[];
export const filesOf = (doc: EmailDoc) => [...new Set(flat(doc.blocks).flatMap((b) => (b.type === "picture" ? [b.file] : [])))];
const FIELD = /\{\{\s*([A-Za-z][\w.]{0,99})\s*(?:\|([^{}]*))?\}\}/g;
const wordsIn = (doc: EmailDoc) => [...flat(doc.blocks).flatMap((b) => (b.type === "text" ? b.lines.flatMap((l) => l.spans.map((s) => s.text)) : b.type === "heading" || b.type === "button" ? [b.text] : [])), doc.foot ?? ""];
/** The fields used, and whether each place says what to write when it's empty. */
export function fieldsIn(...texts: string[]) { const out = new Map<string, { or: string; bare: boolean }>(); for (const t of texts) for (const m of t.matchAll(FIELD)) { const or = (m[2] ?? "").trim(), old = out.get(m[1]!); out.set(m[1]!, { or: old?.or || or, bare: Boolean(old?.bare) || !or }); } return out; }
export const fieldsOf = (doc: EmailDoc, subject: string, preview: string) => fieldsIn(subject, preview, ...wordsIn(doc));

export type Problem = { block: string | null; /** It can't go out like this. */ stops: boolean; text: string };
export function problemsOf(doc: EmailDoc): Problem[] {
  const out: Problem[] = [], all = flat(doc.blocks), says = all.some((b) => (b.type === "text" && b.lines.some((l) => l.spans.some((s) => s.text.trim()))) || b.type === "picture" || ((b.type === "heading" || b.type === "button") && b.text.trim()));
  if (!says) return [{ block: null, stops: true, text: "The email is empty." }];
  for (const b of all) {
    if (b.type === "button" && !b.text.trim()) out.push({ block: b.id, stops: true, text: "A button has no words." });
    if (b.type === "button" && !goodLink(b.link)) out.push({ block: b.id, stops: true, text: b.text.trim() ? `The button “${b.text.trim()}” goes nowhere.` : "A button goes nowhere." });
    else if (b.type !== "button" && linksIn(b).some((l) => !goodLink(l))) out.push({ block: b.id, stops: true, text: `A link can’t be used: ${linksIn(b).find((l) => !goodLink(l))!.slice(0, 100)}` });
    if (b.type === "picture" && !b.alt.trim()) out.push({ block: b.id, stops: false, text: "A picture has no description for people who can’t see it." });
  }
  if (wordsIn(doc).some((t) => t.replace(FIELD, "").includes("{{"))) out.push({ block: null, stops: true, text: "A field isn’t written right. Insert it again." });
  return out;
}

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
export type Fields = Record<string, string>;
/** Puts the person's values in. What a value says is only ever text: it isn't read for more fields. */
export const fill = (t: string, values: Fields) => t.replace(FIELD, (_, k: string, or?: string) => (Object.hasOwn(values, k) ? values[k]! : "").replace(/[\p{Cc}\p{Zl}\p{Zp}]+/gu, " ").trim().slice(0, 300) || (or ?? "").trim());
/** For a header: one line, whatever is in it. */
export const oneLine = (t: string, values: Fields) => fill(t, values).replace(/[\p{Cc}\p{Zl}\p{Zp}]+/gu, " ").trim().slice(0, 300);

export type Around = { values: Fields; /** The address of each picture by its file. */ pictures: Record<string, string>; logo: string | null; company: string; postal: string; unsubscribe: string; preferences: string; /** Where link `n` of linksOf goes instead. */ track?: (n: number) => string };
export function render(doc: EmailDoc, subject: string, preview: string, o: Around): { html: string; text: string } {
  const links = linksOf(doc), { look } = doc, font = look.type === "serif" ? "Georgia,'Times New Roman',serif" : "-apple-system,'Segoe UI',Roboto,Helvetica,Arial,sans-serif";
  const to = (l: string | undefined) => { const g = goodLink(l); return g === null ? null : o.track && !g.startsWith("mailto:") ? o.track(links.indexOf(g)) : g; };
  const say = (t: string) => esc(fill(t, o.values)).replace(/\r?\n/g, "<br>"), at = (s?: Side) => `text-align:${s ?? "left"}`, plain = (t: string) => fill(t, o.values);
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(look.button.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)) as [number, number, number], ink = 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.4 ? "#111111" : "#ffffff";
  const spans = (l: Line) => l.spans.map((s) => { let h = say(s.text); if (s.bold) h = `<strong>${h}</strong>`; if (s.italic) h = `<em>${h}</em>`; const a = to(s.link); return a ? `<a href="${esc(a)}" style="color:${look.link};text-decoration:underline">${h}</a>` : h; }).join("") || "&nbsp;";
  const one = (x: Block): string => {
    switch (x.type) {
      case "text": {
        let out = "", open = "";
        for (const l of x.lines) {
          const tag = l.list === "bullet" ? "ul" : l.list === "number" ? "ol" : "";
          if (tag !== open) out += `${open ? `</${open}>` : ""}${tag ? `<${tag} style="margin:0 0 12px;padding:0 0 0 24px">` : ""}`;
          open = tag;
          out += tag ? `<li style="margin:0 0 4px">${spans(l)}</li>` : `<p style="margin:0 0 12px">${spans(l)}</p>`;
        }
        return `<div style="font-size:16px;line-height:1.55;${at(x.side)}">${out}${open ? `</${open}>` : ""}</div>`;
      }
      case "heading": { const [tag, size] = x.size === "large" ? ["h1", 26] : ["h2", 19]; return `<${tag} style="margin:8px 0 12px;font-size:${size}px;line-height:1.25;font-weight:700;${at(x.side)}">${say(x.text)}</${tag}>`; }
      case "picture": { const src = o.pictures[x.file], a = to(x.link); if (!src) return ""; const img = `<img src="${esc(src)}" alt="${esc(plain(x.alt))}" width="100%" style="display:block;width:100%;max-width:100%;height:auto;border:0;border-radius:6px">`; return `<div style="margin:0 0 16px">${a ? `<a href="${esc(a)}">${img}</a>` : img}</div>`; }
      case "button": { const a = to(x.link); return a ? `<div style="margin:8px 0 20px;${at(x.side)}"><a href="${esc(a)}" style="display:inline-block;padding:12px 22px;border-radius:8px;background:${look.button};color:${ink};font-size:16px;font-weight:600;text-decoration:none">${say(x.text)}</a></div>` : ""; }
      case "line": return `<hr style="border:0;border-top:1px solid #dddddd;margin:16px 0 24px">`;
      case "space": { const h = { small: 12, medium: 28, large: 56 }[x.size]; return `<div style="height:${h}px;line-height:${h}px;font-size:1px">&nbsp;</div>`; }
      case "columns": return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr>${x.columns.map((c, i) => `<td class="col" width="50%" valign="top" style="width:50%;vertical-align:top;padding:0 ${i ? "0 0 10px" : "10px 0 0"}">${c.map(one).join("")}</td>`).join("")}</tr></table>`;
    }
  };
  const write = (x: Block): string => {
    switch (x.type) {
      case "text": { let n = 0; return x.lines.map((l) => { n = l.list === "number" ? n + 1 : 0; return `${l.list === "bullet" ? "- " : l.list === "number" ? `${n}. ` : ""}${l.spans.map((s) => { const a = to(s.link), t = plain(s.text); return a && a !== t ? `${t} (${a})` : t; }).join("")}`; }).join("\n"); }
      case "heading": return plain(x.text).toUpperCase();
      case "picture": { const a = to(x.link); return [x.alt.trim() && `[${plain(x.alt)}]`, a].filter(Boolean).join(" "); }
      case "button": { const a = to(x.link); return a ? `${plain(x.text)}: ${a}` : ""; }
      case "line": return "---";
      case "space": return "";
      case "columns": return x.columns.flat().map(write).filter(Boolean).join("\n\n");
    }
  };
  const foot = doc.foot ? plain(doc.foot) : `You get this because you agreed to email from ${o.company}.`, title = oneLine(subject, o.values), first = oneLine(preview, o.values);
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light"><title>${esc(title)}</title><style>@media (max-width:480px){.col{display:block!important;width:100%!important;padding:0!important}}</style></head><body style="margin:0;padding:0;background:#f4f4f2">${first ? `<div style="display:none;max-height:0;overflow:hidden">${esc(first)}${"&#847;&zwnj;&nbsp;".repeat(40)}</div>` : ""}<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:#f4f4f2"><tr><td align="center" style="padding:24px 12px"><table role="presentation" width="600" cellpadding="0" cellspacing="0" border="0" style="width:100%;max-width:600px;background:#ffffff;border-radius:8px"><tr><td style="padding:32px 32px 16px;font-family:${font};color:#1c1c1a">${look.logo && o.logo ? `<div style="margin:0 0 24px"><img src="${esc(o.logo)}" alt="${esc(o.company)}" height="36" style="display:block;height:36px;width:auto;border:0"></div>` : ""}${doc.blocks.map(one).join("")}</td></tr><tr><td style="padding:16px 32px 28px;font-family:${font};font-size:13px;line-height:1.5;color:#666660;border-top:1px solid #e6e6e2">${esc(foot)}<br>${esc(o.company)}, ${esc(o.postal).replace(/\r?\n/g, ", ")}<br><a href="${esc(o.unsubscribe)}" style="color:#666660">Unsubscribe</a> &middot; <a href="${esc(o.preferences)}" style="color:#666660">Choose what you get</a></td></tr></table></td></tr></table></body></html>`;
  return { html, text: `${doc.blocks.map(write).filter(Boolean).join("\n\n")}\n\n---\n${foot}\n${o.company}, ${o.postal.replace(/\r?\n/g, ", ")}\nUnsubscribe: ${o.unsubscribe}\nChoose what you get: ${o.preferences}\n` };
}
