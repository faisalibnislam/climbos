// A thing among its rivals: on a shop's shelf, on a results page, or in a list of local businesses. What stands there, in which order, and what a report counts.
// Which one is tested is known here and to the report. Nobody who shops is told: not in the note, not by the letter, not by a price that stands apart.
import shared from "../shared/onShelf.json" with { type: "json" };
import { answersOf, said, texts } from "./looks.ts";
import type { Material } from "./material.ts";
import { amountOf } from "./pay.ts";
import { unseen } from "./post.ts";
import { completed, type OwnAnswers, type Run, type Subject } from "./types.ts";

/** Where the thing stands, as `fields.form` says it. The first is used when that is missing. */
export const SHELF_FORMS = ["packaging", "listing", "local"] as const;
export type ShelfForm = (typeof SHELF_FORMS)[number];
export const shelfForm = (subject: Pick<Subject, "fields">): ShelfForm => SHELF_FORMS.find((f) => f === subject.fields.form) ?? "packaging";
/** `id` is its letter. `line` is the short line under its name, `place` how far away it is, `text` what is seen of it close up. `own` is the tested one, and `real` a rival somebody added. */
export type OnShelf = { id: string; name: string; price?: string; rating?: string; line?: string; place?: string; text?: string; own?: true; real?: true };
export type Shelf = { form: ShelfForm; /** What people are after, such as "oat drink". */ what: string; things: OnShelf[] };
/** The most rivals beside the tested one, and so the letters there are. */
export const MOST_ADDED = 5;
export const LETTERS = ["A", "B", "C", "D", "E", "F"] as const;

type MadeUp = { name: string; /** Its name before what it is, where that differs: “Plainday Services” and “Plainday Plumbing”. */ short?: string; price: number; rating?: number; place?: number; line: string; text: string };
/** Somebody's words on one line of ours, short, and unable to close the quotes around them. */
const clean = (t: unknown, most = 80) => (typeof t === "string" ? [...unseen(t.replace(/[“”"„«»]/g, "")).trim()].slice(0, most).join("").trim() : "");
const FIGURE = /\d(?:[\d.,'’ \u00a0\u202f]*\d)?/;
/**
 * A figure as each rival has it, written the way the tested one's is: £2.49 becomes £1.79 and £3.59. They lie on both sides of it, all of them differ,
 * and none is the same. Null when there is no figure in it: then nobody shows one, because what only one of them has would tell it apart.
 */
function around(own: string, shares: number[]): string[] | null {
  const figure = FIGURE.exec(own)?.[0], value = figure ? amountOf(figure) : 0;
  if (!figure || !(value > 0)) return null;
  const part = /[.,](\d{1,2})$/.exec(figure), digits = part ? part[1]!.length : 0, unit = 10 ** digits, whole = Math.round(value * unit), step = digits === 2 || whole >= 20 ? 10 : 1, last = whole % step;
  const near = (x: number) => Math.round((x - last) / step) * step + last, order = shares.map((share, i) => ({ share, i })), out = new Map<number, number>();
  let up = whole, down = whole;
  for (const { share, i } of order.filter((o) => o.share > 1).sort((a, b) => a.share - b.share)) { up = Math.max(near(whole * share), up + step); out.set(i, up); }
  for (const { share, i } of order.filter((o) => o.share <= 1).sort((a, b) => b.share - a.share)) { down = Math.max(1, Math.min(near(whole * share), down - step)); out.set(i, down); }
  const point = part ? figure.at(-digits - 1)! : "", between = /^\d{1,3}(\D)\d{3}(?:\D|$)/.exec(figure)?.[1] ?? "";
  return shares.map((_, i) => { const n = out.get(i)!, ones = String(Math.floor(n / unit)).replace(/\B(?=(?:\d{3})+$)/g, between); return own.replace(FIGURE, `${ones}${digits ? `${point}${String(n % unit).padStart(digits, "0")}` : ""}`); });
}
/** Stars from 1 to 5 with one figure after the point, or nothing. */
const stars = (t: string | undefined) => { const n = Number(/[1-5](?:[.,]\d)?/.exec(t ?? "")?.[0].replace(",", ".")); return n >= 1 && n <= 5 ? n : null; };

/** The rivals somebody added. They come from their browser as text, so they are read like a stranger's file: what can't be read isn't there. */
function added(subject: Subject): OnShelf[] {
  let all: unknown;
  try { all = JSON.parse(subject.fields.rivals ?? "null"); } catch { return []; }
  return (Array.isArray(all) ? all : []).flatMap((r: Record<string, unknown> | null) => {
    const name = r && typeof r === "object" ? clean(r.name) : "", rating = stars(typeof r?.rating === "string" ? r.rating : undefined), rest = { price: clean(r?.price, 40), line: clean(r?.line, 120), place: clean(r?.place, 40), text: typeof r?.text === "string" ? r.text.trim().slice(0, 4000) : "" };
    return name ? [{ id: "", name, ...(rating ? { rating: rating.toFixed(1) } : {}), ...Object.fromEntries(Object.entries(rest).filter(([, v]) => v)), real: true as const }] : [];
  }).slice(0, MOST_ADDED);
}
/** The names of the rivals somebody added. Outside the team they are left out, see `onShelf`. */
export const rivalNames = (subject: Subject): string[] => added(subject).map((r) => r.name);

/** Words that say nothing of what a thing is. */
const LITTLE = new Set(["a", "an", "the", "of", "for", "with", "and", "or", "in", "on", "to", "near", "me", "my", "new", "good", "best"]);
const wordsOf = (t: string) => t.match(/[\p{L}\p{M}\p{N}]+/gu) ?? [];
/** Whether two words name the same thing: “stand” and “stands”, “plumber” and “plumbing”. */
function akin(a: string, b: string): boolean {
  let same = 0;
  while (same < a.length && a[same] === b[same]) same++;
  return a === b || (same >= 4 && same >= Math.max(a.length, b.length) * 0.6);
}
/**
 * The words with which a name or a line of the tested one says what the thing is, as they are written there: “laptop stand” in “Fold-flat laptop stand”.
 * Empty when it doesn't say it. Its rivals then say it with the same words in the same place, or shoppers would find only one that is what they came for.
 */
function saysWhat(t: string, what: string): string {
  const at = t.toLowerCase().indexOf(what.toLowerCase());
  // Where words aren't set apart by spaces, all of it is one word.
  if (what && at >= 0) return tidy(t, t.slice(at, at + what.length));
  const sought = wordsOf(what.toLowerCase()).filter((w) => w.length > 1 && !LITTLE.has(w));
  return tidy(t, wordsOf(t).filter((w) => sought.some((s) => akin(w.toLowerCase(), s))).join(" "));
}
/** A capital that is only there because the name begins with it goes, when the next word has none. */
const tidy = (t: string, said: string) => (said.includes(" ") && t.startsWith(said.split(" ")[0]!) && !/^\p{Lu}/u.test(said.split(" ")[1]!) ? lower(said) : said);
const lower = (t: string) => t.charAt(0).toLowerCase() + t.slice(1), upper = (t: string) => t.charAt(0).toUpperCase() + t.slice(1);
const ARTICLE = /^(?:an?|the|some)\s+/i;

/** Everything that stands there, read from the test alone, so it is the same each time. With rivals of its own a test has no made-up ones. */
export function readShelf(subject: Subject): Shelf {
  const form = shelfForm(subject), name = clean(subject.fields.name) || clean(subject.title);
  if (!name) throw new Error("The thing on the shelf has no name.");
  const real = added(subject).filter((r) => r.name.toLowerCase() !== name.toLowerCase()), made = (shared[form] as MadeUp[]).filter((r) => !r.name.toLowerCase().startsWith(name.toLowerCase()));
  // A shop's shelf has no stars on it, and only a business is somewhere.
  const price = clean(subject.fields.price, 40), prices = real.length ? null : around(price, made.map((r) => r.price)), star = form === "packaging" ? null : stars(subject.fields.rating), place = form === "local" ? clean(subject.fields.place, 40) : "", places = real.length ? null : around(place, made.map((r) => r.place ?? 1.5)), line = clean(subject.fields.line, 120), text = subject.text?.trim();
  const what = clean(subject.fields.what, 60), thing = what.replace(ARTICLE, ""), inName = saysWhat(name, thing), inLine = saysWhat(line, thing);
  const own: OnShelf = { id: "", name, ...(price && (real.length || prices) ? { price } : {}), ...(star ? { rating: star.toFixed(1) } : {}), ...(line ? { line } : {}), ...(place && (real.length || places) ? { place } : {}), ...(text ? { text } : {}), own: true };
  const others: OnShelf[] = real.length ? real.map((r) => { const { rating, place: far, ...rest } = r; return { ...rest, ...(rating && form !== "packaging" ? { rating } : {}), ...(far && form === "local" ? { place: far } : {}) }; })
    : made.map((r, i) => ({ id: "", name: inName ? `${r.short ?? r.name} ${inName}` : r.name, ...(prices ? { price: prices[i]! } : {}), ...(star ? { rating: Math.min(4.9, Math.max(3, star + (r.rating ?? 0))).toFixed(1) } : {}), ...(line ? { line: inLine ? `${upper(inLine)}, ${lower(r.line)}` : r.line } : {}), ...(places ? { place: places[i]! } : {}), text: r.text }));
  const key = (t: OnShelf) => t.name.toLowerCase();
  return { form, what, things: [own, ...others].sort((a, b) => (key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0)).map((t, i) => ({ ...t, id: LETTERS[i]! })) };
}

/** How many orders there are. The pictures are drawn in these too, and a visitor gets the one at their place in the group. */
const ORDERS = 6;
/** The things in six orders, by their place in the list. With six of them each stands at every place once, and beside each other one once on each side. */
export function shelfOrders(n: number): number[][] {
  const zigzag = Array.from({ length: n }, (_, i) => (i % 2 ? (i + 1) / 2 : (n - i / 2) % n));
  return Array.from({ length: ORDERS }, (_, r) => zigzag.map((x) => (x + r) % n));
}

const seen = (t: OnShelf) => [`“${t.name}”`, t.price, t.rating && `${t.rating} of 5 stars`, t.place, t.line && `“${t.line}”`].filter(Boolean).join(", ");
const WHERE: Record<ShelfForm, string> = { packaging: "What stands on the shelf, from left to right and from the top down", listing: "What came up, from left to right and from the top down", local: "What came up, from the top down" };
/** The most pictures of one thing close up: a front and a back. Three things at once are the most anybody picks up, and a part holds six. */
export const MOST_CLOSE = 2;
/**
 * The whole shelf in each visitor's own order, then what they picked up, then the choice. `orders` are the stored pictures of the shelf, one for each of
 * `shelfOrders`, and `closer` those of single things, by letter. Without pictures it is told in words, which everybody gets anyway.
 */
export function shelfMaterial(subject: Subject, pictures: { orders?: string[]; closer?: Record<string, string[]> } = {}): Material {
  const { form, things } = readShelf(subject), { orders = [], closer = {} } = pictures;
  if (orders.length && orders.length !== ORDERS) throw new Error(`A shelf needs ${ORDERS} pictures, one for each order.`);
  const byPlace = shelfOrders(things.length).map((order, i) => ({ stills: orders[i] ? [orders[i]!] : [], note: `${WHERE[form]}:\n${order.map((n) => `${things[n]!.id}: ${seen(things[n]!)}`).join("\n")}` }));
  const byPick = Object.fromEntries([...things.map((t) => [t.id, { stills: (closer[t.id] ?? []).slice(0, MOST_CLOSE), note: `${t.id} close up: ${seen(t)}${t.text ? `\n${t.text}` : "\nThere is nothing more to read on it."}` }] as const), ["none", { stills: [], note: "This person picked nothing up." }] as const]);
  return { v: 1, unit: "words", length: 3, pieces: [
    { title: "The whole shelf", from: 0, to: 1, text: "", byPlace, ask: "shelf" }, { title: "Close up", from: 1, to: 2, text: "", byPick, ask: "closer" }, { title: "The choice", from: 2, to: 3, text: "", ask: "choose" },
  ] };
}

type Said = { visitor: string; said: string }[];
/** Everybody is named by their visit. `clear` and `trust` are averages from 1 to 5 of those who picked it up, or null. `why.for` and `why.against` are about the tested one. */
export type ShelfCount = {
  of: number; things: { id: string; name: string; own: boolean; noticed: string[]; picked: string[]; chosen: string[]; clear: number | null; trust: number | null }[]; nothing: string[];
  why: { for: Said; against: Said; nothing: Said; others: { thing: string; visitor: string; said: string }[] }; missing: Said;
};
const rows = (x: OwnAnswers[string] | undefined) => (Array.isArray(x) ? x.filter((y): y is Record<string, string | number | boolean> => typeof y === "object" && y !== null) : []);
/** What people did at the shelf. Null for any other test. `where` "shared" leaves out the names of real rivals: a report that leaves the team says nothing about another business. */
export function onShelf(run: Run, where: "team" | "shared" = "team"): ShelfCount | null {
  const { subject } = run.setup;
  if (subject?.type !== "shelf") return null;
  const { things } = readShelf(subject), known = new Set(things.map((t) => t.id)), me = things.find((t) => t.own)!.id;
  const all = completed(run).map((v) => { const a = answersOf(v), chosen = said(a.chosen); return { id: v.id, first: said(a.first), picked: [...new Set(texts(a.picked))], looked: rows(a.looked), /** Empty for a letter nobody has: that is no choice, and not choosing nothing either. */ chosen: known.has(chosen) ? chosen : !chosen || chosen === "none" ? null : "", why: said(a.why), not: rows(a.why_not), missing: texts(a.missing) }; });
  const mean = (id: string, field: string) => { const n = all.flatMap((x) => x.looked.filter((l) => l.thing === id).map((l) => Number(l[field]))).filter((x) => x >= 1 && x <= 5); return n.length ? Math.round((n.reduce((a, b) => a + b, 0) / n.length) * 10) / 10 : null; };
  const one = (visitor: string, words: unknown): Said => { const s = typeof words === "string" ? words.trim() : ""; return s ? [{ visitor, said: s }] : []; }, about = (x: (typeof all)[number], field: string) => x.looked.filter((l) => l.thing === me).flatMap((l) => one(x.id, l[field]));
  return {
    of: all.length,
    things: things.map((t) => ({ id: t.id, name: t.real && where === "shared" ? `Rival ${t.id}` : t.name, own: Boolean(t.own), noticed: all.filter((x) => x.first === t.id).map((x) => x.id), picked: all.filter((x) => x.picked.includes(t.id)).map((x) => x.id), chosen: all.filter((x) => x.chosen === t.id).map((x) => x.id), clear: mean(t.id, "clear"), trust: mean(t.id, "trust") })),
    nothing: all.filter((x) => x.chosen === null).map((x) => x.id),
    why: {
      for: all.flatMap((x) => [...(x.chosen === me ? one(x.id, x.why) : []), ...about(x, "for")]), against: all.flatMap((x) => [...about(x, "against"), ...x.not.filter((n) => n.thing === me).flatMap((n) => one(x.id, n.reason))]),
      nothing: all.flatMap((x) => (x.chosen === null ? one(x.id, x.why) : [])), others: all.flatMap((x) => (x.chosen && x.chosen !== me ? one(x.id, x.why).map((w) => ({ thing: x.chosen!, ...w })) : [])),
    },
    missing: all.flatMap((x) => x.missing.flatMap((m) => one(x.id, m))),
  };
}
