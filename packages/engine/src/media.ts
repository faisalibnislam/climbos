// A film, a song or a recording as a list of parts. Nobody here hears or sees it: a listening service wrote down its moments, and the browser that
// prepared the file took the stills and measured the sound. What that service wrote is somebody else's text, so it only ever becomes material.
import { MOST_STILLS, named, readLook, type Material, type Piece } from "./material.ts";
import { textSize } from "./prices.ts";

export type MediaKind = "video" | "song" | "spoken" | "audioAd";
/**
 * A stretch of it, in seconds. `said` is word for word, lyrics too. `seen` is all that is on the screen, with any words shown there, such as captions,
 * and nothing that can only be heard: it is what someone with their sound off gets. `heard` is music, voices and other sounds.
 */
export type Moment = { from: number; to: number; said: string; seen: string; heard: string; energy: 1 | 2 | 3 | 4 | 5; change: string };
/** `loudness` has a number for each second, from 0 for silence to 1 for as loud as it gets, and is empty when there is no sound at all. `quiet` is every longer silence, from and to. A Mac also hears the `key`, such as "A minor", and the `sections` of the music. */
export type Measured = { loudness: number[]; quiet: [number, number][]; bpm: number | null; key?: string; sections?: [number, number][] };
/** Whether it was measured and nothing was heard. Of a link nobody knows. */
export const isSoundless = (m?: Pick<Measured, "loudness">): boolean => m?.loudness.every((x) => x === 0) ?? false;
/** A few words that a Mac wrote down, with their times in seconds from the start of the whole. */
export type Spoken = { from: number; to: number; text: string };

/** Up to here a film counts as short, and up to `BRIEF` it is over in a moment. */
const SHORT = 180, BRIEF = 60;
/** A cut this soon after a step begins is where it really begins. The stills are taken by the same rule. */
const NEAR = 0.5;
/** Nobody is asked about less than this at the end. It belongs to the step before. */
const CRUMB = 2;

/** From and to of every step, in seconds, without gaps. People decide in the first moments, so those get steps of their own. */
export function stepsFor(seconds: number, cuts: number[]): [number, number][] {
  const evenly = (from: number, parts: number) => Array.from({ length: Math.max(1, Math.round(parts)) }, (_, i, all = Math.max(1, Math.round(parts))) => from + ((seconds - from) * i) / all);
  // Ten seconds are long in a film of a minute and nothing in one of an hour. Each step is an answer from everyone, so a long film gets few more than a song.
  const plan = seconds <= BRIEF ? [3, ...Array.from({ length: 5 }, (_, i) => 8 + i * 10)] : seconds <= SHORT ? [3, 8, ...evenly(20, (seconds - 20) / 20)] : [5, 15, ...evenly(30, Math.min((seconds - 30) / 30, 10 + (seconds - 30) / 510))];
  const starts = [0, ...plan.map((s) => cuts.filter((c) => c >= s && c <= s + NEAR).sort((a, b) => a - b)[0] ?? s).filter((s) => seconds - s >= CRUMB)];
  return starts.map((from, i) => [from, starts[i + 1] ?? seconds]);
}

/** A time as people read it, such as 1:05. */
export const clock = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;
/** On one line, so nothing in it can pass for a line of ours. */
const line = (s: string) => s.trim().replace(/\s*[\n\r\u2028\u2029]\s*/g, " / ").replace(/\s+/g, " ");
const segments = new Intl.Segmenter("en", { granularity: "word" });
/** The words between two shares of a text, as if they were spoken evenly. Stretches that meet share an edge, so no word is lost or said twice. */
function between(text: string, from: number, to: number): string {
  const starts = [...segments.segment(text)].flatMap((s) => (s.isWordLike ? [s.index] : [])), edge = (share: number) => (share <= 0 ? 0 : share >= 1 ? text.length : starts[Math.round(share * starts.length)] ?? text.length);
  return text.slice(edge(from), edge(to)).trim();
}
const overlap = (a: readonly [number, number], b: readonly [number, number]) => Math.min(a[1], b[1]) - Math.max(a[0], b[0]);

type Stretch = { m: Moment; first: boolean; said: string };
/** What of each moment falls in each step. Its description comes where it begins; its words come only as far as they have been said by then. */
function spread(moments: Moment[], steps: [number, number][]): Stretch[][] {
  const out: Stretch[][] = steps.map(() => []);
  for (const m of moments) {
    // Times are written to the second at best, so a blink of a moment at the edge of a step isn't in that step.
    const least = Math.min(NEAR, (m.to - m.from) / 2), at = steps.flatMap((s, n) => { const o = overlap(s, [m.from, m.to]); return o > 0 && o >= least ? [n] : []; });
    if (!at.length) at.push(Math.max(0, steps.findLastIndex(([from]) => m.from >= from)));
    const from = Math.max(m.from, steps[at[0]!]![0]), long = Math.min(m.to, steps[at.at(-1)!]![1]) - from, said = line(m.said);
    for (const n of at) out[n]!.push({ m, first: n === at[0], said: at.length > 1 ? between(said, n === at[0] ? 0 : (steps[n]![0] - from) / long, n === at.at(-1) ? 1 : (steps[n]![1] - from) / long) : said });
  }
  return out;
}

/** Words with their own times, each in the step and the stretch it is said in. What falls where nothing is described comes back apart, one text for each step. */
function lay(words: Spoken[], pieces: Stretch[][], steps: [number, number][]): string[] {
  const loose = steps.map((): string[] => []), into = new Map<Stretch, string[]>();
  for (const w of words) {
    // The middle decides, since times at an edge are a little off.
    const mid = (w.from + w.to) / 2, n = Math.max(0, steps.findLastIndex(([from]) => mid >= from)), here = pieces[n]!, s = here.findLast((x) => mid >= x.m.from) ?? here[0];
    if (s) into.set(s, [...(into.get(s) ?? []), line(w.text)]); else loose[n]!.push(line(w.text));
  }
  for (const s of pieces.flat()) s.said = (into.get(s) ?? []).join(" ");
  return loose.map((x) => x.join(" "));
}

/** At most as many as a part may have, spread over it, with the first and the last. */
const some = <T>(all: T[]): T[] => (all.length <= MOST_STILLS ? all : Array.from({ length: MOST_STILLS }, (_, i) => all[Math.round((i * (all.length - 1)) / (MOST_STILLS - 1))]!));

/**
 * The parts visitors meet. `text` is what is seen and said, `heard` what is heard, and `silent`, in anything with a picture, what is left with the sound off.
 * `measured` is missing for a link, which nobody could measure. Where it is there it is believed over what the listening service wrote.
 * So are `words`, which a Mac wrote down.
 */
export function mediaMaterial(moments: Moment[], p: { seconds: number; measured?: Measured; stills: { at: number; name: string }[]; words?: Spoken[] }, first?: Material["first"]): Material {
  const { seconds, measured } = p, stills = [...p.stills].sort((a, b) => a.at - b.at), steps = stepsFor(seconds, stills.map((s) => s.at));
  if (measured?.loudness.some((x) => !(x >= 0 && x <= 1))) throw new RangeError("Loudness has to be a number from 0 to 1 for each second.");
  // A service that is asked for words finds some in a film without sound too.
  const mute = isSoundless(measured), watched = stills.length > 0 || moments.some((m) => m.seen.trim());
  const parts = spread(moments, steps), loose = p.words ? lay(p.words, parts, steps) : [];
  const pieces = parts.map((all, n): Piece => {
    const [from, to] = steps[n]!, last = n === steps.length - 1, shown = some(stills.filter((s) => s.at >= from && (last || s.at < to)).map((s) => s.name));
    const part = measured?.loudness.slice(Math.floor(from), Math.ceil(to)) ?? [], loud = part.length ? Math.round((part.reduce((a, b) => a + b, 0) / part.length) * 100) / 100 : null;
    const seen = (s: Stretch) => (s.m.seen.trim() ? [`${s.first ? "On" : "Still on"} screen: ${line(s.m.seen)}`] : []);
    const text = [...all.flatMap((s) => [...seen(s), ...(!mute && s.said ? [`Words: “${s.said}”`] : [])]), ...(!mute && loose[n] ? [`Words: “${loose[n]}”`] : [])].join("\n"), silent = all.flatMap(seen).join("\n");
    const heard = mute ? (n ? "" : "It has no sound.") : [
      ...all.flatMap(({ m, first }) => (first ? [line(m.heard), m.change.trim() && `What changes: ${line(m.change)}`] : m.heard.trim() ? [`Still: ${line(m.heard)}`] : [])),
      ...level(all.map((s) => s.m), [from, to], measured),
      !n && measured?.bpm ? `Tempo: ${Math.round(measured.bpm)} beats a minute.` : "",
      !n && measured?.key ? `Key: ${measured.key}.` : "",
      ...(measured?.sections ?? []).flatMap(([at]) => (at >= 1 && at >= from && (last || at < to) ? [`A new section of the music begins at ${clock(at)}.`] : [])),
    ].filter(Boolean).join("\n");
    return { title: `${clock(from)} to ${clock(to)}`, from, to, text: text || heard || shown.length ? text : "Nothing new is described here.", ...(heard ? { heard } : {}), ...(watched ? { silent: silent || (shown.length ? "" : "Nothing new is described on the screen.") } : {}), ...(shown.length ? { stills: shown } : {}), ...(loud === null || mute ? {} : { loud }) };
  });
  return { v: 1, unit: "seconds", length: seconds, ...(mute ? { soundless: true as const } : {}), pieces, ...(first ? { first } : {}) };
}

/** How strong a part is, and where it is silent. What was measured is called loudness and not energy, since a calm voice can be recorded loud. */
function level(moments: Moment[], [from, to]: [number, number], measured?: Measured): string[] {
  const quiet = (measured?.quiet ?? []).map(([a, b]): [number, number] => [Math.max(a, from), Math.min(b, to)]).filter(([a, b]) => b - a >= 1);
  if (quiet.reduce((sum, [a, b]) => sum + b - a, 0) >= (to - from) * 0.95) return ["Silence all the way through."];
  const part = measured?.loudness.slice(Math.floor(from), Math.ceil(to)) ?? [], loud = part.length ? 1 + Math.round((part.reduce((a, b) => a + b, 0) / part.length) * 4) : null;
  const shares = moments.map((m) => Math.max(0.1, overlap([m.from, m.to], [from, to]))), all = shares.reduce((a, b) => a + b, 0), energy = all ? Math.round(moments.reduce((sum, m, i) => sum + m.energy * shares[i]!, 0) / all) : null;
  return [energy !== null && (loud === null || Math.abs(energy - loud) < 2) ? `Energy: ${energy} of 5.` : loud !== null ? `Loudness, as measured: ${loud} of 5.` : "", ...quiet.map(([a, b]) => `Silent from ${clock(a)} to ${clock(b)}.`)];
}

const TEXTS = ["said", "seen", "heard", "change"] as const;
/**
 * Why these moments can't be used, or null. They have to be in order and cover the whole length. Times come rounded to seconds, so one second too far is
 * fine. A gap may be a twentieth of the length, but no more than 10 seconds; 2 seconds always pass, or no short ad would.
 */
export function checkMoments(m: Moment[], seconds: number): string | null {
  if (!Array.isArray(m) || !m.length) return "There are no moments.";
  const ROUNDED = 1, most = Math.min(10, Math.max(2, seconds * 0.05)), gap = (from: number, to: number) => (to - from > most ? `Nothing is described from ${clock(from)} to ${clock(to)}.` : null);
  let end = 0;
  for (const [i, x] of m.entries()) {
    const n = `Moment ${i + 1}`;
    if (!x || !(Number.isFinite(x.from) && x.from >= 0 && Number.isFinite(x.to)) || TEXTS.some((t) => typeof x[t] !== "string") || ![1, 2, 3, 4, 5].includes(x.energy)) return `${n} is broken.`;
    if (x.to < x.from) return `${n} ends before it starts.`;
    if (x.to > seconds + ROUNDED) return `${n} runs past the end.`;
    if (x.from < end - ROUNDED) return `${n} starts before the one it follows has ended.`;
    const missing = gap(end, x.from);
    if (missing) return missing;
    end = Math.max(end, x.to);
  }
  return gap(end, seconds);
}

// What the browser that prepared a file stores of it, beside its clips and stills

/** The longest film or recording, the longest clip of one, both in seconds, and the most clips and stills one has. */
export const LONGEST = 3600, LONGEST_CLIP = 600, MOST_CLIPS = 6, MOST_STILLS_OF_ALL = 120;
/** The most pieces of words, their letters each and together, and the most sections: more than anybody says in an hour. */
const MOST_SPOKEN = 6000, MOST_LETTERS = 400, MOST_LETTERS_OF_ALL = 200_000, MOST_SECTIONS = 500;
/**
 * What is in the file called prepared.json. `clips` cover it from 0 to `seconds` without a gap, but for less than a second at the end. A link has no clips, no stills
 * and nothing measured, and such a file only for its first look. `first` goes into the material as it is.
 * `words` and their `language` are there when a Mac wrote them down. Then nobody is paid for that.
 */
export type PreparedFile = { v: 1; seconds: number; width?: number; height?: number; clips: { name: string; from: number; to: number }[]; stills: { name: string; at: number }[]; measured?: Measured; words?: Spoken[]; language?: string; first?: Material["first"] };

/** Reads it. It was made in somebody's browser, so it is checked like a stranger's file, and what climbOS doesn't know is dropped. Throws with a plain reason. */
export function readPrepared(json: unknown): PreparedFile {
  const no = (why: string): never => { throw new Error(`This file can’t be read: ${why}`); };
  type Value = Record<string, unknown>;
  const object = (v: unknown): v is Value => typeof v === "object" && v !== null && !Array.isArray(v), within = (v: unknown, from: number, to: number): v is number => typeof v === "number" && v >= from && v <= to;
  if (!object(json) || !("v" in json)) return no("it isn’t a file climbOS made.");
  if (json.v !== 1) return no("it was made by a newer version of climbOS.");
  const { seconds, width, height, clips, stills, measured, words, language, first } = json;
  if (!within(seconds, 1, LONGEST)) return no(`it isn’t between a second and ${LONGEST / 60} minutes long.`);
  const side = (v: unknown) => within(v, 1, 100_000);
  if ((width != null || height != null) && !(side(width) && side(height))) return no("its picture has no size.");
  const apart = (all: { name: string }[]) => new Set(all.map((x) => x.name)).size === all.length;
  if (!Array.isArray(clips) || !clips.every((c: unknown): c is PreparedFile["clips"][number] => object(c) && named(c.name) && within(c.from, 0, LONGEST) && within(c.to, 0, LONGEST)) || clips.length > MOST_CLIPS || !apart(clips)) return no("its clips are broken.");
  // A clip begins where the one before it ends. Times were rounded on the way here.
  const SAME = 0.05, fits = clips.every((c, n) => Math.abs(c.from - (clips[n - 1]?.to ?? 0)) <= SAME && c.to - c.from <= LONGEST_CLIP + SAME && c.to > c.from), end = clips.at(-1)?.to ?? 0;
  if (clips.length && (!fits || end > seconds + SAME || seconds - end >= 1)) return no("its clips don’t cover all of it.");
  if (!Array.isArray(stills) || !stills.every((s: unknown, n): s is PreparedFile["stills"][number] => object(s) && named(s.name) && within(s.at, n ? (stills[n - 1] as { at: number }).at : 0, seconds)) || stills.length > MOST_STILLS_OF_ALL || !apart(stills)) return no("its stills are broken.");
  if (clips.length ? measured == null : measured != null || stills.length > 0) return no(clips.length ? "nothing about its sound was measured." : "its clips are missing.");
  if (words != null) {
    const all = Array.isArray(words) ? (words as unknown[]) : [];
    if (!clips.length || !all.length || all.length > MOST_SPOKEN || !all.every((w, n): w is Spoken => object(w) && typeof w.text === "string" && w.text.trim() !== "" && w.text.length <= MOST_LETTERS && within(w.from, n ? (all[n - 1] as Spoken).from : 0, seconds) && within(w.to, w.from, seconds + 1))
      || all.reduce((n: number, w) => n + (w as Spoken).text.length, 0) > MOST_LETTERS_OF_ALL || (language != null && !(typeof language === "string" && /^[A-Za-z]{2,3}(-[A-Za-z\d]{2,8}){0,3}$/.test(language)))) return no("the words in it are broken.");
  }
  const sound = (): Measured => {
    const { loudness, quiet, bpm, key, sections } = object(measured) ? measured : ({} as Value), bad = "what was measured about its sound is broken.";
    if (!Array.isArray(loudness) || !loudness.every((x) => within(x, 0, 1)) || (loudness.length > 0 && Math.abs(loudness.length - seconds) > 1.5)) return no(bad);
    if (!Array.isArray(quiet) || !quiet.every((q: unknown) => Array.isArray(q) && q.length === 2 && within(q[0], 0, seconds) && within(q[1], q[0], seconds + 1))) return no(bad);
    if (key != null && !(typeof key === "string" && /^[A-G]( sharp| flat)? (major|minor)$/.test(key))) return no(bad);
    if (sections != null && !(Array.isArray(sections) && sections.length <= MOST_SECTIONS && sections.every((q: unknown) => Array.isArray(q) && q.length === 2 && within(q[0], 0, seconds) && within(q[1], q[0], seconds + 1)))) return no(bad);
    const pairs = (all: unknown) => (all as [number, number][]).map((q): [number, number] => [q[0], q[1]]);
    return { loudness: loudness as number[], quiet: pairs(quiet), bpm: bpm === null || within(bpm, 20, 400) ? bpm : no(bad), ...(key != null ? { key: key as string } : {}), ...(sections != null ? { sections: pairs(sections) } : {}) };
  };
  return {
    v: 1, seconds, ...(side(width) ? { width: width as number, height: height as number } : {}), clips: clips.map(({ name, from, to }) => ({ name, from, to })), stills: stills.map(({ name, at }) => ({ name, at })),
    ...(measured == null ? {} : { measured: sound() }), ...(words == null ? {} : { words: (words as Spoken[]).map(({ from, to, text }) => ({ from, to, text })), ...(language != null ? { language: language as string } : {}) }), ...(first == null ? {} : { first: readLook(first, no) }),
  };
}

/** What a second of it takes to write down, and what each part is given besides, in bytes: somebody who talks says about 15 letters a second, and the rest says what is seen and heard. A guess for the estimate, until real tests have been played. */
const SAID = 18, DESCRIBED = 420;
/** The parts people will meet, before anybody has listened: how long the text of each will be, about, and how many stills it shows. */
export const partsAhead = (seconds: number, stills: number[], /** What its file holds already. People are told that too, so it counts where it is more than the guess: a file made by hand can hold more than anybody says in the time. */ given: Pick<PreparedFile, "words" | "measured"> = {}): { bytes: number; stills: number }[] => {
  const steps = stepsFor(seconds, stills);
  const known = given.words || given.measured ? mediaMaterial([{ from: 0, to: seconds, said: "", seen: "", heard: "", energy: 3, change: "" }], { seconds, stills: stills.map((at) => ({ at, name: "still" })), ...given }).pieces.map((p) => textSize(p.text) + textSize(p.heard ?? "")) : [];
  return steps.map(([from, to], n) => ({ bytes: Math.round(DESCRIBED + Math.max((to - from) * SAID, known[n] ?? 0)), stills: Math.min(MOST_STILLS, stills.filter((s) => s >= from && (n === steps.length - 1 || s < to)).length) }));
};

// YouTube

/** The id of the video a YouTube address leads to, or null: a page to watch it on, a short address, a short or a live one. */
export function youtubeOf(link: string): string | null {
  const typed = link.trim();
  let url: URL;
  try { url = new URL(/^[a-z][a-z\d+.-]*:/i.test(typed) ? typed : `https://${typed}`); } catch { return null; }
  if (!/^https?:$/.test(url.protocol) || url.username || url.password || url.port) return null;
  const host = url.hostname.toLowerCase(), path = url.pathname.replace(/\/$/, "");
  const id = host === "youtu.be" ? path.slice(1) : !/^(?:(?:www|m|music)\.)?youtube\.com$/.test(host) ? "" : path === "/watch" ? url.searchParams.get("v") ?? "" : /^\/(?:shorts|live)\/([^/]+)$/.exec(path)?.[1] ?? "";
  return /^[\w-]{11}$/.test(id) ? id : null;
}
/** The one address climbOS keeps of it, so the same video is never two. */
export const watchPage = (id: string) => `https://www.youtube.com/watch?v=${id}`;
