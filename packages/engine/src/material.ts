// What a test without a browser is made of: a book, a script, a song or a video as a list of parts, in order.
import { cutUnits } from "./post.ts";

/** One part of what is watched, heard or read. `from` and `to` are seconds for media and words for writing. */
export type Piece = { title: string; /** What its readers are told it is called, where that isn't the title. A name climbOS made up, such as “First lines”, is for the report alone: readers took it for the work's own. Empty when they are told nothing. */ told?: string; from: number; to: number; text: string; /** What is heard while it plays, written down. */ heard?: string; /** What someone with their sound off gets in place of `text` and `heard`. Either every part has it or none has. */ silent?: string; /** Names of still pictures, in order. */ stills?: string[];
  /** How loud it is on average, from 0 to 1, as it was measured. For the report alone: nobody is told this number. */ loud?: number;
  /** Shown at its own step only, as a glance is. Nothing of it is in any later request, so all that stays is what the person said of it. */ once?: true;
  /** Which of its kind's own questions it is answered with, see `Kind.reads.turns`. Such a part may have nothing to show. */ ask?: string;
  /** What is added for whom, such as the same shelf in another order. Someone gets the one at their place in the group, counted round, as at the first look. */ byPlace?: { stills: string[]; note: string }[];
  /** What is added for someone who picked these at an earlier part, by what they gave as `picked` in their answers. `none` is for whoever picked nothing. */ byPick?: Record<string, { stills: string[]; note: string }> };
/** `first`: pictures of the title and cover among made-up others, one for each order, and the place the tested one has in it, counted from 1. */
export type Material = { v: 1; unit: "seconds" | "words"; length: number; language?: string; /** Its words were refused, so what is said or sung in it is only described. */ wordless?: true; /** A film or a recording without any sound, as it was measured. Nobody missed any. */ soundless?: true; pieces: Piece[]; first?: { title: string; line?: string; orders: { picture: string; place: number }[] } };

/** The most things one person can pick, which their part has to have room for. */
export const MOST_PICKED = 3;
/** The most still pictures one part may have. */
export const MOST_STILLS = 6;

/** What a part is called to those who read it. */
export const toldAs = (p: Pick<Piece, "title" | "told">): string => (p.told ?? p.title).trim();
/** The most letters of a part's title that people are told. */
export const MOST_PART_TITLE = 120;
/** A written work with nothing in it but titles, places and words. Its file was made in somebody's browser, and anything else in it would be read to people without ever being counted. */
export const onlyWritten = (m: Material): Material => ({ ...m, pieces: m.pieces.map(({ title, told, from, to, text }) => { const short = (t: string) => cutUnits(t.replace(/\s+/g, " ").trim(), MOST_PART_TITLE); return { title: short(title), ...(told === undefined ? {} : { told: short(told) }), from, to, text }; }) });

type Value = Record<string, unknown>;
const object = (v: unknown): v is Value => typeof v === "object" && v !== null && !Array.isArray(v);
const words = (v: unknown): v is string => typeof v === "string" && v.trim() !== "";
const amount = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v) && v >= 0;
/** The name of a stored picture. Never an address or a path: a file somebody made decides nothing about where climbOS looks. */
export const named = (v: unknown): v is string => typeof v === "string" && /^[\w-][\w.-]{0,119}$/.test(v);

/** Reads the pictures of a first look, or says through `no` that they are broken. */
export function readLook(first: unknown, no: (why: string) => never): NonNullable<Material["first"]> {
  if (!object(first) || !words(first.title) || !Array.isArray(first.orders) || !first.orders.length) return no("its first look is broken.");
  const orders = first.orders.map((o: unknown) => (object(o) && named(o.picture) && Number.isInteger(o.place) && (o.place as number) > 0 ? { picture: o.picture, place: o.place as number } : no("its first look is broken.")));
  return { title: first.title, ...(words(first.line) ? { line: first.line } : {}), orders };
}

/**
 * Reads a stored material file. It was made in somebody's browser, so it is checked like a stranger's file, and what climbOS doesn't know is dropped.
 * Throws with a plain reason.
 */
export function readMaterial(json: unknown): Material {
  const no = (why: string): never => { throw new Error(`This work can’t be read: ${why}`); };
  if (!object(json) || !("v" in json)) return no("it isn’t a file climbOS made.");
  if (json.v !== 1) return no("it was made by a newer version of climbOS.");
  const { unit, length, language, pieces, first } = json;
  if (unit !== "seconds" && unit !== "words") return no("it isn’t measured in seconds or words.");
  if (!amount(length) || length === 0) return no("it has no length.");
  if (!Array.isArray(pieces) || !pieces.length) return no("there is nothing in it.");
  let before = 0;
  const parts = pieces.map((p: unknown, i): Piece => {
    const n = `Part ${i + 1}`;
    if (!object(p) || typeof p.title !== "string" || typeof p.text !== "string") return no(`${n} is broken.`);
    if (!amount(p.from) || !amount(p.to) || p.to < p.from) return no(`${n} doesn’t say where it starts and ends.`);
    if (p.from < before) return no(`${n} comes before the part it follows.`);
    before = p.from;
    const stills = p.stills ?? [];
    if (!Array.isArray(stills) || !stills.every(named)) return no(`${n} has a picture climbOS can’t use.`);
    if (stills.length > MOST_STILLS) return no(`${n} has more than ${MOST_STILLS} pictures.`);
    if (p.ask != null && !(typeof p.ask === "string" && /^[A-Za-z][\w-]{0,39}$/.test(p.ask))) return no(`${n} asks something climbOS doesn’t know.`);
    const extra = (o: unknown): { stills: string[]; note: string } => (object(o) && Array.isArray(o.stills) && o.stills.every(named) && typeof o.note === "string" ? { stills: o.stills as string[], note: o.note } : no(`${n} is broken for some.`));
    const something = words(p.text) || words(p.heard) || stills.length > 0, places = p.byPlace == null ? null : Array.isArray(p.byPlace) && p.byPlace.length ? p.byPlace.map(extra) : no(`${n} is broken for some.`);
    if (places?.some((o) => stills.length + o.stills.length > MOST_STILLS)) return no(`${n} has more than ${MOST_STILLS} pictures.`);
    const picks = p.byPick == null ? null : object(p.byPick) && Object.keys(p.byPick).every((k) => /^[\w-]{1,40}$/.test(k)) && Object.hasOwn(p.byPick, "none") ? Object.fromEntries(Object.entries(p.byPick).map(([k, o]) => [k, extra(o)])) : no(`${n} is broken for some.`);
    if (picks && stills.length + (places ? Math.max(...places.map((o) => o.stills.length)) : 0) + Object.values(picks).map((o) => o.stills.length).sort((a, b) => b - a).slice(0, MOST_PICKED).reduce((a, b) => a + b, 0) > MOST_STILLS) return no(`${n} has more than ${MOST_STILLS} pictures.`);
    if (!something && !places && picks && Object.values(picks).some((o) => !words(o.note) && !o.stills.length)) return no(`${n} is empty for some.`);
    if (!something && places?.some((o) => !words(o.note) && !o.stills.length)) return no(`${n} is empty for some.`);
    if (!something && !places && !picks && p.ask == null) return no(`${n} is empty.`);
    return { title: p.title, ...(typeof p.told === "string" && p.told !== p.title ? { told: p.told } : {}), from: p.from, to: p.to, text: p.text, ...(words(p.heard) ? { heard: p.heard } : {}), ...(typeof p.silent === "string" ? { silent: p.silent } : {}), ...(stills.length ? { stills } : {}), ...(amount(p.loud) && p.loud <= 1 ? { loud: p.loud } : {}),
      ...(p.once === true ? { once: true as const } : {}), ...(p.ask != null ? { ask: p.ask as string } : {}), ...(places ? { byPlace: places } : {}), ...(picks ? { byPick: picks } : {}) };
  });
  // Or somebody without sound would get the words of the others.
  const loud = parts.findIndex((p) => p.silent === undefined);
  if (loud >= 0 && parts.some((p) => p.silent !== undefined)) return no(`Part ${loud + 1} doesn’t say what is left of it without sound.`);
  return { v: 1, unit, length, ...(words(language) ? { language } : {}), pieces: parts, ...(first == null ? {} : { first: readLook(first, no) }) };
}
