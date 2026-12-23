// Blanks in a mass email, such as {{first_name}} or [Company Name]. A sending tool fills them in for each receiver, so a test does the same for each reader.
import { fnv1a } from "./hash.ts";
import type { Persona, Setup, SubjectType } from "./types.ts";

export type BlankKind = "name" | "first" | "last" | "company" | "job" | "city" | "country" | "industry" | /** Only the person who wrote it knows what goes here. */ "own";
export type Blank = { /** As it is written. */ raw: string; kind: BlankKind; /** What the sending tool puts there when it knows nothing. */ fallback: string | null };
/** What the person's own blanks are filled with: a line for each reader, by blank and reader, or one text for everyone. */
export type Fills = { /** Left as they are, for someone who wants to see what readers make of that. */ off?: boolean; /** The blanks the test has, once it has been drawn. */ found?: Blank[]; each?: Record<string, Record<string, string>>; all?: Record<string, string> };

/** {{x}}, *|X|*, %X%, <<X>>, [X] and {x}. */
const MARKS = /\{\{\s*([^{}\n]{1,120}?)\s*\}\}|\*\|\s*([^|*\n]{1,40}?)\s*\|\*|%([A-Z][A-Z0-9_]{2,40})%|<<\s*([A-Za-z][A-Za-z _]{1,40}?)\s*>>|\[([A-Z][^[\]\n]{1,40})\](?!\()|(?<!\{)\{([A-Za-z][A-Za-z_ ]{1,40})\}(?!\})/g;
/** {Hi|Hello|Hey}: the tool sends each receiver one of them. */
const SPIN = /(?<![{$])\{([^{}|\n]{1,80}(?:\|[^{}|\n]{0,80}){1,9})\}(?!\})/g;
/** What a tool puts in for itself, such as the link to unsubscribe. Those stay as they are. */
const TOOLS = /unsub|optout|archive|preference|viewin|webversion|browser|currentyear|^list|^if|^else|^end|^mc|^date|^html|address$/;
const KNOWN: [BlankKind, RegExp][] = [
  ["first", /^(first|given)(name)?$|^fname$/], ["last", /^(last|family)(name)?$|^(lname|surname)$/],
  ["name", /^((full|contact|recipient|lead|prospect|customer|hiringmanagers?|manager|recruiter)?name|hiringmanager|recruiter)$/],
  ["company", /^(company|organi[sz]ation|business|account|employer|firm)(name)?$/], ["job", /^(job)?(title|role|position)$|^occupation$/],
  ["city", /^(city|town|location|region|state)$/], ["country", /^country$/], ["industry", /^(industry|sector)$/],
];
function kindOf(name: string): BlankKind | null {
  const key = name.split(".").at(-1)!.replace(/[^A-Za-z]/g, "").toLowerCase();
  if (!key || TOOLS.test(key)) return null;
  return KNOWN.find(([, r]) => r.test(key))?.[0] ?? "own"; // "your name" is the sender's, so it is the person's own too
}
/** The blank a match stands for, or null when it only looks like one. `at` is where it starts in `text`. */
function read(m: RegExpMatchArray, text: string): Blank | null {
  const [raw, braces, bars, percent, arrows, square, single] = m;
  const [name = "", ...rest] = (braces ?? bars ?? percent ?? arrows ?? square ?? single ?? "").split("|"), kind = kindOf(name.trim());
  if (!kind) return null;
  // A label at the start of a line, such as "[Case study] How we…", isn't a blank. Nor is a word in braces that no tool would name.
  if (kind === "own" && ((square !== undefined && /(^|\n)[ \t]*$/.test(text.slice(0, m.index))) || (single !== undefined && !/_/.test(name)))) return null;
  const given = rest.join("|").trim().replace(/^default\s*:\s*/i, "").replace(/^(["'])(.*)\1$/, "$2");
  return { raw, kind, fallback: rest.length ? given : null };
}
/** Every blank of a text, once each, in the order they come. */
export function blanksIn(text: string | undefined): Blank[] {
  const found = new Map<string, Blank>();
  for (const m of (text ?? "").matchAll(MARKS)) { const b = read(m, text!); if (b && !found.has(b.raw)) found.set(b.raw, b); }
  return [...found.values()];
}
/** The types whose words a tool or a person would fill in before sending. An ad, a post or a listing is the same for everyone. */
const SENT: readonly SubjectType[] = ["newsletter", "coldEmail", "sequence", "productEmail", "pressRelease", "page", "proposal", "onePager", "support", "brandVoice"];
export const takesBlanks = (type: string | undefined) => (SENT as readonly (string | undefined)[]).includes(type);
/** Whether readers would get different words, so each needs a copy of their own. */
export const varies = (text: string | undefined | null, html = false) => { const t = html ? tidy(text ?? "") : (text ?? ""); return blanksIn(t).length > 0 || (!html && SPIN.test(t) && ((SPIN.lastIndex = 0), true)) || (html && spinsIn(t)); };
/** In a page, braces with bars are only looked for in its words: styles and scripts have their own. */
const spinsIn = (html: string) => { const words = html.replace(PIECES, (p) => (p.startsWith("<") ? " " : p)); SPIN.lastIndex = 0; const yes = SPIN.test(words); SPIN.lastIndex = 0; return yes; };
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
function valueOf(b: Blank, p: Persona, fills: Fills | undefined): string {
  const [first = "", ...others] = p.name.trim().split(/\s+/);
  const known: Record<Exclude<BlankKind, "own">, string | undefined> = { name: p.name.trim(), first, last: others.at(-1), company: companyOf(p), job: p.occupation, city: p.life?.region || undefined, country: p.country, industry: p.work?.industry };
  const own = b.kind === "own" ? (fills?.each?.[b.raw]?.[p.id] ?? fills?.all?.[b.raw]) : known[b.kind];
  // Someone whose town isn't known still lives in a country. Otherwise a blank stays empty, as it would when sent.
  return own ?? b.fallback ?? (b.kind === "city" ? p.country : "");
}
const escaped = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
/** The text as this reader gets it. */
function plain(text: string, p: Persona, fills: Fills | undefined, say: (v: string) => string): string {
  const spun = text.replace(SPIN, (raw, inside: string) => { const all = inside.split("|"); return kindOf(all[0]!) !== "own" && KNOWN.some(([, r]) => r.test(all[0]!.replace(/[^A-Za-z]/g, "").toLowerCase())) ? `{{${inside}}}` /* {first_name|there} is a blank with a fallback */ : all[fnv1a(`${p.id}:${raw}`) % all.length]!; });
  return spun.replace(MARKS, (raw, ...rest) => { const at = rest.findIndex((x) => typeof x === "number"), m = Object.assign([raw, ...rest.slice(0, at)], { index: rest[at] as number }) as unknown as RegExpMatchArray, b = read(m, spun); return b ? say(valueOf(b, p, fills)) : raw; });
}
/** Parts of a page nobody reads, a tag, or text. */
const PIECES = /<(style|script|title)\b[\s\S]*?<\/\1\s*>|<!--[\s\S]*?-->|<\/?[a-z][^<>"']*(?:"[^"]*"[^<>"']*|'[^']*'[^<>"']*)*>|[^<]+|</gi;
/** Editors put tags and hard spaces inside braces. They are taken out when what is left is still whole. */
const tidy = (html: string) => html.replace(/\{\{((?:[^{}<>]|<\/?[a-z][^<>{}]*>){1,300})\}\}/gi, (raw, inside: string) => {
  const opened = inside.match(/<[a-z][^<>]*>/gi)?.length ?? 0, closed = inside.match(/<\/[a-z][^<>]*>/gi)?.length ?? 0;
  return opened === closed ? `{{${inside.replace(/<[^<>]*>/g, "").replace(/&nbsp;|\u00a0/g, " ").trim()}}}` : raw;
});
/**
 * A text with its blanks filled in for one reader. With `html`, only words and the values of attributes are touched, and what goes in is escaped,
 * so nobody's name can become part of the page's code. In a link it is encoded.
 */
export function fill(text: string, p: Persona, { fills, html }: { fills?: Fills; html?: boolean } = {}): string {
  if (fills?.off || !text) return text;
  if (!html) return plain(text, p, fills, (v) => v);
  return tidy(text).replace(PIECES, (piece) => {
    if (/^<(style|script|title)\b|^<!--/i.test(piece)) return piece;
    if (!piece.startsWith("<")) return plain(piece, p, fills, escaped);
    return piece.replace(/([\w-]+)(\s*=\s*)("[^"]*"|'[^']*')/g, (_, name: string, eq: string, value: string) => `${name}${eq}${plain(value, p, fills, /^(href|src|action|srcset|background)$/i.test(name) ? encodeURIComponent : escaped)}`);
  });
}
