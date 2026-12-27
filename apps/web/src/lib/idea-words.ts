// What New test and the web server both know of a quick look, an idea or a price list, and a shelf: their forms, what is typed about each, the sentences that refuse one, and what their parts are for the estimate. No React here.
import { countWords, IDEA_FORMS, ideaChecks, ideaMaterial, KINDS, LOOK_FORMS, lookMaterial, MOST_ADDED, MOST_STILLS, PRICE_PER, READING, SHELF_FORMS, shelfMaterial, type IdeaForm, type LookForm, type Persona, type ReadPart, type ShelfForm, type Subject, type SubjectType } from "@climbos/engine";
import { cut } from "@climbos/cloud/cut";
import { CURRENCIES } from "./currencies";
import { oneLine } from "./subject-lines";
import { bytesOf } from "./writing-words";

const FORMS = { look: LOOK_FORMS, idea: IDEA_FORMS, shelf: SHELF_FORMS } as const;
export type IdeaKind = keyof typeof FORMS;
export type AnyForm = LookForm | IdeaForm | ShelfForm;
/** Whether a type is one of them. */
export const isIdeas = (type?: string): type is IdeaKind => type !== undefined && Object.hasOwn(FORMS, type);
export const formsOf = (type: IdeaKind): readonly AnyForm[] => FORMS[type];
/** Its form, or the type's first one when it names none it knows. */
export const ideasForm = (s: { type: SubjectType; fields?: Record<string, string> }): AnyForm => { const all = FORMS[s.type as IdeaKind] as readonly AnyForm[]; return all.find((f) => f === s.fields?.form) ?? all[0]!; };
/** The kind of test it is in this form. */
export const kindOfIdeas = (type: IdeaKind, form: string) => { const kind = KINDS[type]!; return kind.as?.({ type, title: "", files: [], fields: { form } }) ?? kind; };
/** A name and a slogan are words. Of a logo, a poster and a screen people get a picture. */
export const isTyped = (form: string) => form === "name" || form === "slogan";
/** Whether versions of it can be compared: listings and local businesses stand among others that would have to change with them. */
export const versionsIn = (type: string, form: string) => isIdeas(type) && form !== "listing" && form !== "local";

/** The longest of each, as people are told them. */
export const MOST_WORDS = 1000, MOST_WHAT = 60, MOST_ABOUT = 80, MOST_PRICE = 40, MOST_SHELF_LINE = 80, MOST_CLOSE_TEXT = 4000, MOST_NAME = 100, MOST_SLOGAN = 200, MOST_PLANS = 12_000, MOST_IDEA_PICTURES = MOST_STILLS;
/** The longest side of the picture of a quick look, of an idea or a page of prices, and of what stands on a shelf. */
export const LOOK_SIDE = 640, IDEA_SIDE = 1200, SHELF_SIDE = 900;
/** The size of a drawn shelf, and of one thing close up. */
export const SHELF = { width: 1200, height: 960 }, CLOSE = { width: 720, height: 720 };
export const ALL_BLIND = (group: string) => `Everyone in “${group}” is blind, and there is only a picture. Choose another group.`;
/** Whoever writes people a reason to come knows what is tested, and it finds its way in: into what they need, or into the hour they hear an ad in. So these types' people are given none, and nobody pays for any. */
export const noReason = (type?: string): boolean => isIdeas(type) || type === "audioAd";
/** Said where quick checks are offered elsewhere. */
export const NO_QUICK = "A test like this counts answers, so it takes a full test.";

/** What is known of one before it starts, on the page and on the server alike. `pictures` is how many of its own it has. */
export type Given = { type: IdeaKind; title: string; text: string; pictures: number; fields: Record<string, string> };
export type Rival = { name: string; price?: string; rating?: string; line?: string; place?: string; text?: string };
const RIVAL = { name: MOST_NAME, price: MOST_PRICE, rating: 10, line: 120, place: MOST_PRICE, text: MOST_CLOSE_TEXT } as const;
/** The rivals somebody typed, with only what a shelf knows. Whatever can't be read is no rival. */
export function rivalsIn(json: string | undefined): Rival[] {
  let all: unknown;
  try { all = JSON.parse(json || "[]"); } catch { return []; }
  return (Array.isArray(all) ? all : []).flatMap((r: unknown) => (r && typeof r === "object" ? [Object.fromEntries(Object.entries(RIVAL).flatMap(([k, most]) => { const v = (r as Record<string, unknown>)[k], t = typeof v !== "string" ? "" : cut(k === "text" ? v.trim() : oneLine(v), most); return t || k === "name" ? [[k, t]] : []; })) as Rival] : []));
}

/** What each form asks besides its title and its text, with the most letters of each. Nothing else is stored. */
function asksOf(form: AnyForm): Record<string, number> {
  if (isTyped(form)) return { what: 120 };
  if ((LOOK_FORMS as readonly string[]).includes(form)) return { what: 120, name: MOST_NAME };
  if (form === "idea" || form === "pricing") return { about: MOST_ABOUT, what: 120, currency: 3, per: 5 };
  return { what: MOST_WHAT, price: MOST_PRICE, ...(form === "packaging" ? {} : { rating: 10 }), line: MOST_SHELF_LINE, ...(form === "local" ? { place: MOST_PRICE } : {}) };
}
/** The money prices are asked in when nobody says: the one that stands in the text, or dollars, as in the form. A mixed group seldom gives five answers in one of its own. */
export const usualMoney = (text: string): string => ([["€", "EUR"], ["£", "GBP"], ["₹", "INR"]] as const).find(([sign]) => text.includes(sign))?.[1] ?? "USD";
/** What is stored of what was typed: on one line each, and only what this form asks. */
export function fieldsSent({ type, fields }: Pick<Given, "type" | "fields">): Record<string, string> {
  const form = ideasForm({ type, fields }), typed = Object.entries(asksOf(form)).flatMap(([k, most]) => { const v = cut(oneLine(fields[k] ?? ""), most); return v ? [[k, k === "currency" ? v.toUpperCase() : v] as const] : []; }), rivals = type === "shelf" ? rivalsIn(fields.rivals) : [];
  return { form, ...Object.fromEntries(typed), ...(rivals.length ? { rivals: JSON.stringify(rivals) } : {}) };
}

const THING: Partial<Record<AnyForm, string>> = { logo: "logo", name: "name", slogan: "slogan", poster: "poster", screen: "first screen" };
const list = (all: readonly string[]) => `${all.slice(0, -1).join(", ")} or ${all.at(-1)}`;
const same = (t: string) => t.toLowerCase().replace(/\s+/g, " ").trim();
/** Why it can't be tested yet, in one sentence, or null. Asked while it is typed, and again by the server when it starts. */
export function ideaTrouble({ type, title, text, pictures, fields }: Given): string | null {
  const forms = formsOf(type), has = (k: string) => Boolean(fields[k]?.trim()), words = text.trim();
  if (fields.form !== undefined && !forms.includes(fields.form as AnyForm)) return `form: use ${list(forms)}.`;
  const form = ideasForm({ type, fields });
  if (type === "look") {
    if (isTyped(form)) { const most = form === "name" ? MOST_NAME : MOST_SLOGAN; if (!words) return `Type the ${form}.`; if (words.length > most) return `The ${form} is over ${most} characters.`; }
    else if (pictures !== 1) return pictures ? "Add one picture." : `Add a picture of the ${THING[form]}.`;
    // Without it nobody could say who guessed right.
    return has("what") ? null : "Say what it is really for.";
  }
  if (type === "idea") {
    const plans = form === "pricing", n = countWords(words);
    if (!plans && !has("about")) return "Say what part of life it is about.";
    if (!words && !pictures) return plans ? "Type the plans, or add pictures of them." : "Write the idea down, or add pictures of it.";
    if (pictures > MOST_IDEA_PICTURES) return `Add up to ${MOST_IDEA_PICTURES} pictures.`;
    if (n > MOST_WORDS) return `This is ${n.toLocaleString("en-US")} words. A test takes up to ${MOST_WORDS.toLocaleString("en-US")}, so use a shorter version.`;
    if (words.length > MOST_PLANS) return "This text is too long, so use a shorter version.";
    if (!words && !has("what")) return plans ? "Say in one line what is sold." : "Say in one line what it is.";
    if (has("currency") && !CURRENCIES.includes(fields.currency!.trim().toUpperCase())) return "Choose a currency from the list.";
    return has("per") && !(PRICE_PER as readonly string[]).includes(fields.per!.trim()) ? "Say what the price is for: once, a month, a year or one use." : null;
  }
  if (!title.trim()) return "Type the name of what you test.";
  if (!has("what")) return "Say what people are looking for.";
  const stars = (t: string | undefined) => !t?.trim() || form === "packaging" || /^[1-5](?:[.,]\d+)?$/.test(t.trim()) && Number(t.trim().replace(",", ".")) <= 5, rivals = rivalsIn(fields.rivals);
  if (!stars(fields.rating) || !rivals.every((r) => stars(r.rating))) return "The stars go from 1 to 5.";
  if (rivals.length > MOST_ADDED) return `Add up to ${MOST_ADDED} rivals.`;
  if (rivals.some((r) => !r.name)) return "Type the name of every rival.";
  return new Set([title, ...rivals.map((r) => r.name)].map(same)).size <= rivals.length ? "Give every rival a name of its own." : words.length > MOST_CLOSE_TEXT ? `The text is over ${MOST_CLOSE_TEXT.toLocaleString("en-US")} characters.` : null;
}

/** Whether there is nothing but a picture, so nobody who is blind could say anything about it. A shelf is told in words as well. */
export const onlySeen = (g: Pick<Given, "type" | "text" | "fields">): boolean => (g.type === "look" ? !isTyped(ideasForm(g)) : g.type === "idea" && !g.text.trim());
/** The people of a group who can take part, so the next one takes the place of whoever can't. */
export const sees = <P extends Pick<Persona, "need">>(g: Pick<Given, "type" | "text" | "fields">, people: P[]): P[] => (onlySeen(g) ? people.filter((p) => p.need !== "screenReader") : people);
/** The engine's own check of the words people hear first: what gives the idea away. Null when nothing does, or nothing was typed. */
export function aboutTold({ title, text, fields }: Pick<Given, "title" | "text" | "fields">): string | null {
  const about = fields.about?.trim();
  if (!about) return null;
  const c = ideaChecks({ type: "idea", title, text, files: [], fields: { form: "idea", about } }).find((x) => x.id === "idea.about");
  return c?.result === "warning" ? c.detail : null;
}

/** A picture as so many bytes of text, which is what the estimate counts in: Claude takes a token for each 28 by 28 pixels. */
export const pictureBytes = (width: number, height: number) => Math.ceil(Math.ceil(width / 28) * Math.ceil(height / 28) * READING.bytes);
/** How many things somebody picks up, on average, with a picture each. One and a half is a guess. */
const PICKS = 1.5;
/** Each step of the test for the estimate: its words, its pictures, and what only some of the people get, such as a shelf in their own order. */
export function partsOf(subject: Subject, own: { width: number; height: number }[]): ReadPart[] {
  const names = own.map((_, i) => `p${i}`), drawn = pictureBytes(SHELF.width, SHELF.height), close = pictureBytes(CLOSE.width, CLOSE.height), mean = (all: number[]) => (all.length ? all.reduce((a, b) => a + b, 0) / all.length : 0);
  const material = subject.type === "look" ? lookMaterial(subject, names) : subject.type === "idea" ? ideaMaterial(subject, names) : shelfMaterial(subject);
  return material.pieces.map((p) => {
    const alone = Math.ceil((p.byPlace ? mean(p.byPlace.map((x) => bytesOf(x.note))) + drawn : 0) + (p.byPick ? PICKS * (mean(Object.values(p.byPick).map((x) => bytesOf(x.note))) + close) : 0));
    return { bytes: bytesOf(p.text) + (p.stills ?? []).reduce((n, name) => { const { width, height } = own[names.indexOf(name)]!; return n + pictureBytes(width, height); }, 0), ...(alone ? { own: alone } : {}) };
  });
}
