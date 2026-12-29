// Blanks in a mass email, a Word file or a deck, such as {{first_name}} or [Company Name]. A sending tool or a person fills them in for each receiver, so a test does the same for each reader.
import { fnv1a } from "./hash.ts";
import type { Persona, Setup, SubjectType } from "./types.ts";

export type BlankKind = "name" | "first" | "last" | "company" | "job" | "city" | "country" | "industry" | /** The name of whoever sends it. */ "sender" | /** Only the person who wrote it knows what goes here. */ "own";
export type Blank = { /** As it is written. */ raw: string; kind: BlankKind; /** What the sending tool puts there when it knows nothing. */ fallback: string | null };
/** What the person's own blanks are filled with: a line for each reader, by blank and reader, or one text for everyone. */
export type Fills = { /** Left as they are, for someone who wants to see what readers make of that. */ off?: boolean; /** The blanks the test has, once it has been drawn. */ found?: Blank[]; each?: Record<string, Record<string, string>>; all?: Record<string, string> };

/** {{x}}, *|X|*, %X%, <<X>>, [X], {x} and Word's own «X», which never has a space in it. A name begins and ends with a letter or a sign, so the space around it is read in one way only and a long stretch of it costs nothing. */
const MARKS = /\{\{\s*([^{}\s](?:[^{}\n]{0,118}?[^{}\s])?)\s*\}\}|\*\|\s*([^|*\s](?:[^|*\n]{0,38}?[^|*\s])?)\s*\|\*|%([A-Z][A-Z0-9_]{2,40}|unsub[a-z_]{2,30})%|<<\s*([A-Za-z][A-Za-z _]{1,40}?)(?:(?<=\S)\s*)?>>|\[([A-Z][^[\]\n]{1,40})\](?!\()|(?<!\{)\{([A-Za-z][A-Za-z_ ]{1,40})\}(?!\})|«([A-Za-zÀ-ÿ][\wÀ-ÿ]{1,40})»/g;
/** {Hi|Hello|Hey}: the tool sends each receiver one of them. */
const SPIN = /(?<![{$])\{([^{}|\n]{1,80}(?:\|[^{}|\n]{0,80}){1,9})\}(?!\})/g;
/** What a tool puts in for itself, such as the link to unsubscribe. The person never types those. */
const TOOLS = /unsub|optout|archive|preference|viewin|webversion|browser|currentyear|^year|^list|^if|^else|^end|^mc|^date|^html|address$|^random$/;
const KNOWN: [BlankKind, RegExp][] = [
  ["first", /^(first|given)(name)?$|^fname$/], ["last", /^(last|family)(name)?$|^(lname|surname)$/],
  ["name", /^((full|contact|recipient|lead|prospect|customer|hiringmanagers?|manager|recruiter)?name|hiringmanager|recruiter)$/],
  ["company", /^(company|client|organi[sz]ation|business|account|employer|firm)(name)?$/], ["job", /^(job)?(title|role|position)$|^occupation$/],
  ["city", /^(city|town|location|region|state)$/], ["country", /^country$/], ["industry", /^(industry|sector)$/],
];
/** Whose a blank is when it says so: {{sender.name}}, {{organization.name}}, [Your Name]. The reader's own things never go there. */
const MINE = /^(sender|organi[sz]ation|org|product|shop|store|brand|agent|signature|from|my|our|your|accountowner|accountexecutive|owner)/;
const letters = (t: string) => t.replace(/[^A-Za-z]/g, "").toLowerCase();
function kindOf(name: string, square = false): BlankKind | null {
  const path = name.split(".").map(letters), key = path.at(-1)!, owner = path.length > 1 ? path.at(-2)! : "", whole = path.join("");
  if (!key || TOOLS.test(key)) return null;
  const mine = MINE.exec(whole)?.[0];
  // "Organization" on its own is the receiver's, as in most templates. With something after it, it is the sender's account.
  if (mine && whole !== mine && whole !== `${mine}name` || mine && owner) return /^(first|full|last)?name$/.test(whole.slice(mine!.length)) && /^(sender|agent|signature|from|my|your|account|owner)/.test(mine!) ? "sender" : "own";
  if (mine && /^(sender|agent|my|your|from|owner)/.test(mine)) return whole === `${mine}name` ? "sender" : "own";
  if (key === "name" && /^(company|account|client|business|employer)$/.test(owner)) return "company";
  const kind = KNOWN.find(([, r]) => r.test(key))?.[0] ?? "own";
  // "For the [Position] role" is the job that is offered or applied for. In {{title}} a tool puts the receiver's own.
  return square && kind === "job" ? "own" : kind;
}
/** Whether only spaces stand before this place on its line. Looks back from there, as a text can hold a hundred thousand blanks. */
function startsLine(text: string, at: number): boolean { while (at > 0 && (text[at - 1] === " " || text[at - 1] === "\t")) at--; return at === 0 || text[at - 1] === "\n"; }
/** The blank a match stands for, or null when it only looks like one. `at` is where it starts in `text`. */
function read(m: RegExpMatchArray, text: string): Blank | null {
  const [raw, braces, bars, percent, arrows, square, single, word] = m;
  const [name = "", ...rest] = (braces ?? bars ?? percent ?? arrows ?? square ?? single ?? word ?? "").split("|"), kind = kindOf(name.trim(), square !== undefined);
  if (!kind) return null;
  // A label at the start of a line, such as "[Case study] How we…", isn't a blank. Nor is a word in braces that no tool would name, or one in «French quotation marks».
  if (kind === "own" && ((square !== undefined && startsLine(text, m.index!)) || ((single ?? word) !== undefined && !/_/.test(name)))) return null;
  const given = rest.join("|").trim().replace(/^default\s*:\s*/i, "").replace(/^(["'])(.*)\1$/, "$2");
  // What Word calls a title is Mr or Ms, which only the sender knows.
  return { raw, kind: word === "Title" ? "own" : kind, fallback: rest.length ? given : null };
}
/** Every blank of a text, once each, in the order they come. */
export function blanksIn(text: string | undefined): Blank[] {
  const found = new Map<string, Blank>();
  for (const m of (text ?? "").matchAll(MARKS)) { const b = read(m, text!); if (b && !found.has(b.raw)) found.set(b.raw, b); }
  return [...found.values()];
}
/** Where each blank of a text stands. */
export const blankPlaces = (text: string): { at: number; raw: string }[] => [...text.matchAll(MARKS)].flatMap((m) => (read(m, text) ? [{ at: m.index, raw: m[0] }] : []));
/** The types whose words a tool or a person would fill in before sending. An ad, a post or a listing is the same for everyone. */
const SENT: readonly SubjectType[] = ["newsletter", "coldEmail", "sequence", "productEmail", "pressRelease", "page", "deck", "proposal", "onePager", "support", "brandVoice", "application", "cv", "message", "invitation"];
export const takesBlanks = (type: string | undefined) => (SENT as readonly (string | undefined)[]).includes(type);
/** Someone to try a text on. */
const ANYONE = { id: "anyone", name: "Ann Lee", occupation: "", country: "" } as Persona;
/** Whether a reader gets other words than the ones typed, so each needs a copy of their own. */
export const varies = (text: string | undefined | null, html = false) => { const t = text ?? ""; return blanksIn(html ? tidy(t) : t).length > 0 || fill(t, ANYONE, { html }) !== t; };
/** The blanks of a text that still need words only the sender has. */
export const unfilled = (text: string | undefined, fills: Fills | undefined, sender?: string): string[] => missing(blanksIn(text), fills, sender).map((b) => b.raw);
export const missing = (blanks: Blank[], fills: Fills | undefined, sender?: string): Blank[] => (fills?.off ? [] : blanks.filter((b) => (b.kind === "own" || (b.kind === "sender" && !sender?.trim())) && b.fallback === null && !fills?.each?.[b.raw] && fills?.all?.[b.raw] === undefined));
/** What a reader is told of their work when the test names their company, or nothing. */
export function workplace(setup: Pick<Setup, "fills">, p: Persona): string {
  if (setup.fills?.off || !setup.fills?.found?.some((b) => b.kind === "company")) return "";
  return `\n- Company: ${p.work?.level === "owner" ? `Your business is called ${companyOf(p)}.` : `The company you work for is called ${companyOf(p)}.`}`;
}
/** Whether a test names the reader's company, so that they are told where they work. */
export const usesCompany = (texts: (string | undefined)[]) => texts.some((t) => blanksIn(t).some((b) => b.kind === "company"));

const START = ["Pellow", "Tams", "Quill", "Bram", "Marl", "Ister", "Cobble", "Wynd", "Thorn", "Hazel", "Larch", "Orrin"], END = ["wick", "ley", "mere", "stead", "croft", "bury", "holme", "by"];
const TRADE: [RegExp, string][] = [[/software|tech|data|it\b/, "Software"], [/retail|shop|commerce/, "Stores"], [/health|medic|care|pharma/, "Health"], [/construct|build|roof|property|real estate/, "Building"], [/food|restaurant|hospitality|hotel/, "Kitchens"], [/financ|bank|insur|account/, "Finance"], [/school|educat|universit/, "Learning"], [/manufactur|engineer|industr/, "Works"], [/market|media|design|agency|advert/, "Studio"], [/logist|transport|travel/, "Transport"]];
/** A made-up company for a reader, always the same one. No real company is ever named. */
export function companyOf(p: Pick<Persona, "id" | "work">): string {
  const n = fnv1a(`company:${p.id}`), trade = TRADE.find(([r]) => r.test((p.work?.industry ?? "").toLowerCase()))?.[1] ?? ["Group", "& Co", "Partners"][n % 3]!;
  return `${START[(n >>> 8) % START.length]}${END[(n >>> 16) % END.length]} ${trade}`;
}
function valueOf(b: Blank, p: Persona, fills: Fills | undefined, sender: string | undefined): string {
  const [first = "", ...others] = p.name.trim().split(/\s+/), theirs = sender?.trim() || undefined;
  const known: Record<Exclude<BlankKind, "own">, string | undefined> = { name: p.name.trim(), first, last: others.at(-1), company: companyOf(p), job: p.occupation, city: p.life?.region || undefined, country: p.country, industry: p.work?.industry, sender: /first/i.test(b.raw) ? theirs?.split(/\s+/)[0] : theirs };
  const typed = fills?.each?.[b.raw]?.[p.id] ?? fills?.all?.[b.raw], own = b.kind === "own" ? typed : (known[b.kind] ?? (b.kind === "sender" ? typed : undefined));
  // Someone whose town isn't known still lives in a country. What only the sender knows stays a blank until someone writes it: an empty place would read as a mistake in the text.
  return own ?? b.fallback ?? (b.kind === "city" ? p.country : (b.kind === "own" || b.kind === "sender") && !fills?.each?.[b.raw] ? b.raw : "");
}
/** What a sending tool puts in for itself. Null when it isn't one of those. */
function byTool(raw: string, url: boolean, p: Persona): string | null {
  const key = letters(raw.replace(/\|.*/s, (rest) => (raw.startsWith("*|") ? rest : "")));
  if (/year/.test(key)) return String(new Date().getFullYear());
  if (/unsub|optout/.test(key)) return url ? "https://example.com/unsubscribe" : "Unsubscribe";
  if (/preference|updateprofile/.test(key)) return url ? "https://example.com/preferences" : "Update your preferences";
  if (/viewin|webversion|browser|archive/.test(key)) return url ? "https://example.com/view" : "View in your browser";
  if (/email(address)?$/.test(key)) return `${letters(p.name.split(/\s+/)[0] ?? "") || "reader"}@example.com`;
  return /address$/.test(key) ? "100 Main Street" : null;
}
/** The marks of a condition in Liquid and in Handlebars: its beginning, what stands in the other case, and its end. */
const LIQUID = /\{%-?\s*(?:(if)\b[^%]*|(els(?:e|if))\b[^%]*|endif\s*-?)%\}/gi, BARS = /\{\{\s*(?:(#if)\b[^{}]*|(else)\b[^{}]*|\/if\s*)\}\}/gi;
/** What stands in the text when every condition is met. Read from mark to mark: one that never ends stays as it is. */
function met(text: string, marks: RegExp): string {
  let out = "", from = 0, open: { at: number; says: number; until: number } | null = null;
  for (const m of text.matchAll(marks)) {
    const after = m.index + m[0].length;
    if (m[1]) open ??= { at: m.index, says: after, until: -1 };
    else if (open && m[2]) { if (open.until < 0) open.until = m.index; }
    else if (open) { out += text.slice(from, open.at) + text.slice(open.says, open.until < 0 ? m.index : open.until); from = after; open = null; }
  }
  return out + text.slice(from);
}
/** Conditions of the usual tools, read as if they were met, and Instantly's {{RANDOM | a | b}} as the choice it is. */
const settled = (t: string) => met(met(t, LIQUID), BARS)
  .replace(/\{%-?\s*unsubscribe[^%]*%\}|<%\s*(?=[\w.]*unsubscribe)[\w.]+\s*%>/gi, "{{unsubscribe}}")
  .replace(/\{\{\s*RANDOM\s*\|([^{}\n]{1,800})\}\}/gi, (_raw, all: string) => `{${all.split("|").map((x) => x.trim()).join("|")}}`);
const escaped = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
/** The text as this reader gets it. `url` when it is an address. */
function plain(text: string, p: Persona, o: { fills?: Fills; sender?: string }, say: (v: string) => string, url = false): string {
  const spun = text.replace(SPIN, (raw, inside: string) => { const all = inside.split("|"); return KNOWN.some(([, r]) => r.test(letters(all[0]!))) ? `{{${inside}}}` /* {first_name|there} is a blank with a fallback */ : all[fnv1a(`${p.id}:${raw}`) % all.length]!; });
  return spun.replace(MARKS, (raw, ...rest) => {
    const at = rest.findIndex((x) => typeof x === "number"), m = Object.assign([raw, ...rest.slice(0, at)], { index: rest[at] as number }) as unknown as RegExpMatchArray, b = read(m, spun);
    if (!b) return (/^\[|^\{[^{]|^«[^_]*$/.test(raw) ? null : byTool(raw, url, p)) ?? raw;
    const v = valueOf(b, p, o.fills, o.sender);
    return v === raw ? raw : say(v);
  });
}
/** What begins a part of a page nobody reads, and a tag or text. */
const UNREAD = /<(style|script|title)\b|<!--/iy, PIECE = /<\/?[a-z][^<>"']*(?:"[^"]*"[^<>"']*|'[^']*'[^<>"']*)*>|[^<]+|</iy;
/** Each piece of a page as `say` says it: a part nobody reads, a tag, or text. The end of a part that has none is looked for once. */
function pieces(html: string, say: (piece: string) => string): string {
  const never = new Set<string>();
  let out = "";
  for (let at = 0; at < html.length;) {
    UNREAD.lastIndex = PIECE.lastIndex = at;
    const open = UNREAD.exec(html), name = open ? (open[1]?.toLowerCase() ?? "--") : "";
    let end = 0;
    if (open && !never.has(name)) { const close = open[1] ? new RegExp(`</${name}\\s*>`, "gi") : /-->/g; close.lastIndex = at + open[0].length; if (close.test(html)) end = close.lastIndex; else never.add(name); }
    if (!end) { PIECE.exec(html); end = PIECE.lastIndex; }
    out += say(html.slice(at, end));
    at = end;
  }
  return out;
}
/** Editors put tags and hard spaces inside braces. They are taken out when what is left is still whole. */
const tidy = (html: string) => html.replace(/\{\{((?:[^{}<>]|<\/?[a-z][^<>{}]*>){1,300})\}\}/gi, (raw, inside: string) => {
  const opened = inside.match(/<[a-z][^<>]*>/gi)?.length ?? 0, closed = inside.match(/<\/[a-z][^<>]*>/gi)?.length ?? 0;
  return opened === closed ? `{{${inside.replace(/<[^<>]*>/g, "").replace(/&nbsp;|\u00a0/g, " ").trim()}}}` : raw;
});
/**
 * A text with its blanks filled in for one reader. With `html`, only words and the values of attributes are touched, and what goes in is escaped,
 * so nobody's name can become part of the page's code. In a link it is encoded.
 */
export function fill(text: string, p: Persona, { html, ...o }: { fills?: Fills; html?: boolean; /** The name of whoever sends it. */ sender?: string } = {}): string {
  if (o.fills?.off || !text) return text;
  if (!html) return plain(settled(text), p, o, (v) => v);
  return pieces(tidy(settled(text)), (piece) => {
    if (/^<(style|script|title)\b|^<!--/i.test(piece)) return piece;
    if (!piece.startsWith("<")) return plain(piece, p, o, escaped);
    return piece.replace(/(?<![\w-])([\w-]+)(\s*=\s*)("[^"]*"|'[^']*')/g, (_, name: string, eq: string, value: string) => `${name}${eq}${plain(value, p, o, /^(href|src|action|srcset|background)$/i.test(name) ? encodeURIComponent : escaped, /^(href|action)$/i.test(name))}`);
  });
}
/** A name that isn't one person's: a role, a team or nobody in particular. */
const NOBODY = /^(you|me|us|all|team|the|info|hello|hi|support|sales|admin|office|contact|customer|subscriber|friend|reader|recipients?|undisclosed)$/i;
/**
 * An email that was sent to one person, such as an .eml or one from Gmail, with that person's name turned into a blank, so each reader is addressed by their own.
 * `to` is the name it was sent to. With `html`, only words are touched.
 */
export function readdress(text: string, to: string | undefined, html = false): string {
  const names = (to ?? "").trim().split(/\s+/), [first = ""] = names;
  if (first.length < 3 || names.length > 4 || names.some((n) => NOBODY.test(n) || !/^\p{Lu}[\p{L}'’.-]*$/u.test(n))) return text;
  const safe = (t: string) => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), whole = (t: string) => new RegExp(`(?<![\\p{L}\\p{N}@.])${safe(t)}(?![\\p{L}\\p{N}@])`, "gu");
  const swap = (t: string) => (names.length > 1 ? t.replace(whole(names.join(" ")), "{{full_name}}") : t).replace(whole(first), "{{first_name}}");
  return html ? pieces(text, (piece) => (piece.startsWith("<") ? piece : swap(piece))) : swap(text);
}
