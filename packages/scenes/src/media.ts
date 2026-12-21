// What may be shown of an uploaded picture or video, and what is said in it. Everything here reads files nobody has checked:
// a video's length and size come from its own header, walked box by box without copying, and captions are cut down to plain words.
import { MOST_FRAMES, MOST_VIDEO_SECONDS } from "@climbos/engine";
import type { SceneFile } from "./index.ts";
import { shown } from "./picture.ts";

export const VIDEO_MIMES = ["video/mp4", "video/quicktime"];

/** The kinds of MP4 and MOV read, as the file names itself in its first box. */
const BRANDS = new Set(["isom", "iso2", "iso4", "iso5", "iso6", "mp41", "mp42", "avc1", "M4V ", "qt  ", "MSNV"]);
/** The most boxes read in one file, and the least and most pixels a side of a video may have. */
const MOST_BOXES = 10_000, LEAST_SIDE = 16, MOST_SIDE = 4096;
const UNKNOWN = 0xffffffff;

/** A box: its type, and where what is inside it starts and ends. */
type Box = { type: string; from: number; to: number };
/** `turned` is how the player shows the picture: as stored or on its head (false), a quarter turn (true), or some way we can't tell (null). */
type Track = { width: number; height: number; turned: boolean | null; kind: string };

const be32 = (b: Uint8Array, at: number) => ((b[at]! << 24) | (b[at + 1]! << 16) | (b[at + 2]! << 8) | b[at + 3]!) >>> 0;
const type4 = (b: Uint8Array, at: number) => String.fromCharCode(b[at]!, b[at + 1]!, b[at + 2]!, b[at + 3]!);

/** The boxes side by side between two places, or null when one lies about its size or the file has too many. Only the outermost last box may leave its size out. */
function boxes(b: Uint8Array, from: number, to: number, left: { boxes: number }, outermost = false): Box[] | null {
  const out: Box[] = [];
  let at = from;
  // Fewer than 8 bytes at the end are too few to be a box, and players pass over them.
  while (to - at >= 8) {
    if (left.boxes-- <= 0) return null;
    let size = be32(b, at), head = 8;
    if (size === 1) {
      if (to - at < 16) return null;
      size = be32(b, at + 8) * 2 ** 32 + be32(b, at + 12); head = 16;
    } else if (size === 0 && outermost) size = to - at;
    if (size < head || size > to - at) return null;
    out.push({ type: type4(b, at + 4), from: at + head, to: at + size });
    at += size;
  }
  return out;
}

/** The one box of a type. None or several gives null: a file with two headers could tell us one story and the player another. */
function only(list: Box[] | null, type: string): Box | null {
  const found = list?.filter((x) => x.type === type) ?? [];
  return found.length === 1 ? found[0]! : null;
}

/** The length in seconds, from the movie header. */
function secondsOf(b: Uint8Array, at: Box): number | null {
  const version = b[at.from]!, long = version === 1;
  if (at.to - at.from < (long ? 32 : 20) || version > 1) return null;
  const scale = be32(b, at.from + (long ? 20 : 12)), high = long ? be32(b, at.from + 24) : 0, low = be32(b, at.from + (long ? 28 : 16));
  if (scale === 0 || (low === UNKNOWN && (!long || high === UNKNOWN))) return null;
  const seconds = (high * 2 ** 32 + low) / scale;
  return seconds > 0 ? seconds : null;
}

/** What a track holds, and the size it is drawn at. */
function trackOf(b: Uint8Array, at: Box, left: { boxes: number }): Track | null {
  const parts = boxes(b, at.from, at.to, left), head = only(parts, "tkhd"), media = only(parts, "mdia");
  const handler = media && only(boxes(b, media.from, media.to, left), "hdlr");
  if (!head || !handler || handler.to - handler.from < 12) return null;
  const version = b[head.from]!, size = version === 1 ? 88 : 76;
  if (head.to - head.from < size + 8 || version > 1) return null;
  // The table before the size says how the picture is turned: [a, b, 0, c, d, 0, …]. Upright has only a and d, a quarter turn only b and c.
  const set = (n: number) => be32(b, head.from + size - 36 + n * 4) !== 0, across = [set(0), set(4)], over = [set(1), set(3)];
  const turned = across.every(Boolean) && !over.some(Boolean) ? false : over.every(Boolean) && !across.some(Boolean) ? true : null;
  return { width: be32(b, head.from + size) / 65536, height: be32(b, head.from + size + 4) / 65536, turned, kind: type4(b, handler.from + 8) };
}

/**
 * A video's length, size and whether it has sound, from its own header. Null when it isn't an MP4 or MOV, is cut off, contradicts itself, has no picture,
 * or has a size or length that can't be shown. The width and height are as stored: a phone's upright video may be stored lying down.
 */
export function videoInfo(bytes: Uint8Array): { seconds: number; width: number; height: number; audio: boolean } | null {
  const found = read(bytes);
  return found && { seconds: found.seconds, width: Math.round(found.picture.width), height: Math.round(found.picture.height), audio: found.audio };
}

/** A video's size the way it is shown, with a phone's quarter turn applied. Null when `videoInfo` refuses the file, or when its turn can't be read. */
export function videoSize(bytes: Uint8Array): { width: number; height: number } | null {
  const picture = read(bytes)?.picture;
  if (!picture || picture.turned === null) return null;
  const width = Math.round(picture.width), height = Math.round(picture.height);
  return picture.turned ? { width: height, height: width } : { width, height };
}

function read(bytes: Uint8Array): { seconds: number; picture: Track; audio: boolean } | null {
  if (bytes.length < 16 || type4(bytes, 4) !== "ftyp" || be32(bytes, 0) < 16 || !BRANDS.has(type4(bytes, 8))) return null;
  const left = { boxes: MOST_BOXES }, all = boxes(bytes, 0, bytes.length, left, true), movie = only(all, "moov");
  // The pictures and sound themselves are in "mdat". Without any, there is nothing to play.
  if (!all?.some((x) => x.type === "mdat" && x.to > x.from)) return null;
  const parts = movie && boxes(bytes, movie.from, movie.to, left), head = only(parts, "mvhd"), seconds = head && secondsOf(bytes, head);
  if (!parts || seconds === null) return null;
  let picture: Track | null = null, audio = false;
  for (const part of parts.filter((x) => x.type === "trak")) {
    const track = trackOf(bytes, part, left);
    if (!track) return null;
    if (track.kind === "soun") audio = true;
    if (track.kind !== "vide") continue;
    // Every picture track has to be of a size that can be shown, since the player chooses which one it plays.
    if (Math.min(track.width, track.height) < LEAST_SIDE || Math.max(track.width, track.height) > MOST_SIDE) return null;
    picture ??= track;
  }
  return picture && { seconds, picture, audio };
}

/** Why a video can't be tested, when it is too long. The half second is for clips cut to a minute that run a few frames over. */
export function videoRefusal(info: { seconds: number }): string | null {
  if (info.seconds <= MOST_VIDEO_SECONDS + 0.5) return null;
  const all = Math.round(info.seconds);
  return `The video is ${Math.floor(all / 60)}:${String(all % 60).padStart(2, "0")} long. A video can be ${MOST_VIDEO_SECONDS} seconds at most.`;
}

/** The seconds a video's still frames are taken at: every second for the first three, then every three. */
export function frameTimes(seconds: number): number[] {
  const out = [0];
  for (let at = 1; at < seconds && out.length < MOST_FRAMES; at += at < 3 ? 1 : 3) out.push(at);
  return out;
}

/** Words shown or said from one second to another. */
export type Cue = { from: number; to: number; text: string };

/** The most cues and the most characters in each, and the most of a captions file that is read. */
const MOST_CUES = 200, MOST_WORDS = 200, MOST_TEXT = 1_000_000;

// Characters nobody sees: controls, text direction marks, zero-width characters, tags, private and broken ones.
// Kept are line breaks, the joiners inside an emoji or a word of a script that needs them, and the mark that gives an emoji its colours.
const JOINED = "\\p{Script=Arabic}\\p{Script=Devanagari}\\p{Script=Bengali}\\p{Script=Gurmukhi}\\p{Script=Gujarati}\\p{Script=Oriya}\\p{Script=Tamil}\\p{Script=Telugu}\\p{Script=Kannada}\\p{Script=Malayalam}\\p{Script=Sinhala}";
const HIDDEN = new RegExp(`([\\t\\n\\r]|(?<=[\\p{ExtPict}\\p{EMod}\\uFE0F])\\u200D(?=\\p{ExtPict})|(?<=[${JOINED}])[\\u200C\\u200D](?=[${JOINED}])|(?<=\\p{Emoji})\\uFE0F)|[\\p{Cc}\\p{Cs}\\p{Co}\\p{DI}\\uFFF9-\\uFFFB]`, "gu");
const visible = (text: string) => text.replace(HIDDEN, (_, kept?: string) => kept ?? "");

const NAMED: Record<string, string> = { "&amp;": "&", "&lt;": "<", "&gt;": ">", "&nbsp;": " ", "&lrm;": "", "&rlm;": "" };
/** Whether a "<" followed by this opens a tag. A heart (<3) and a sum (2 < 5) don't; a time inside a cue (<00:01.000>) does. */
const opens = (after: string) => /^(?:[a-z/!?>]|\d+:)/i.test(after);

/** Text without its tags. One pass: each ">" takes away the nearest "<" that opens a tag, so taking a tag out never leaves another behind. */
function untagged(text: string): string {
  const open: number[] = [];
  const out: string[] = [];
  for (const c of text) {
    if (c === ">") {
      let at: number | undefined;
      while ((at = open.pop()) !== undefined && !opens(out.slice(at + 1, at + 8).join("") + (at + 1 === out.length ? ">" : ""))) { /* not a tag: it stays as text */ }
      if (at !== undefined) { out.length = at; continue; }
    }
    if (c === "<") open.push(out.length);
    out.push(c);
  }
  // A tag that never closes loses its "<", and its words stay.
  return out.join("").replace(/(?<!<)<+(?=[a-z/!?])/gi, "");
}

const letters = new Intl.Segmenter("en", { granularity: "grapheme" });
/** The start of a text, never cut inside an emoji or an accented letter. */
function cut(text: string): string {
  if (text.length <= MOST_WORDS) return text;
  let out = "";
  for (const { segment } of letters.segment(text.slice(0, MOST_WORDS * 2))) {
    if (out.length + segment.length > MOST_WORDS) break;
    out += segment;
  }
  return out.trimEnd();
}

/** Plain words: no tags, no positions, no hidden characters, on one line. */
const plain = (text: string) => cut(untagged(visible(text).replace(/&(?:amp|lt|gt|nbsp|lrm|rlm);/g, (m) => NAMED[m]!).replace(/\{\\[^{}]*\}/g, "").replace(/\s+/g, " ")).replace(/ {2,}/g, " ").trim());

/** The cues that can be shown, in order and within the limits. */
function tidy(cues: Cue[], seconds = Infinity): Cue[] {
  const out: Cue[] = [];
  for (const c of cues.filter((c) => c.from < seconds && c.to > c.from).sort((a, b) => a.from - b.from)) {
    if (out.length === MOST_CUES) break;
    const text = plain(c.text);
    if (text) out.push({ from: c.from, to: c.to, text });
  }
  return out;
}

const STAMP = "(?:(\\d{1,3}):)?([0-5]?\\d):([0-5]?\\d)(?:[.,](\\d{1,3}))?";
const TIMES = new RegExp(`^${STAMP}[ \\t]*-->[ \\t]*${STAMP}(?:\\s.*)?$`);
const at = (h: string | undefined, m: string | undefined, s: string | undefined, part = "0") => Number(h ?? 0) * 3600 + Number(m) * 60 + Number(s) + Number(part.padEnd(3, "0")) / 1000;
const NUMBER = /^\d+$/;

/**
 * Captions from an SRT or WebVTT file, or from plain lines, which are spread evenly over the video. What comes out is words only:
 * tags, links, positions, notes and hidden characters are gone. Never throws, whatever the file holds.
 */
export function cuesOf(text: string, seconds: number): Cue[] {
  if (!(seconds > 0)) return [];
  const lines = visible(text.slice(0, MOST_TEXT)).split(/\r\n|\n|\r/).map((l) => l.trim()), web = /^WEBVTT(?:\s|$)/.test(lines[0] ?? "");
  if (web) lines.shift();
  const cues: { from: number; to: number; lines: string[] }[] = [], loose: string[] = [];
  let cue: string[] | null = null, skip = false, fresh = true;
  for (const line of lines) {
    if (!line) { cue = null; skip = false; fresh = true; continue; }
    // In WebVTT, a note or a style runs to the next empty line.
    if (web && fresh && /^(?:NOTE|STYLE|REGION)(?:\s|$)/.test(line)) skip = true;
    fresh = false;
    if (skip) continue;
    if (line.includes("-->")) {
      // The number of a cue sits on the line before its times.
      for (const before of [cue, loose]) if (before && NUMBER.test(before.at(-1) ?? "")) before.pop();
      const t = TIMES.exec(line);
      cue = null;
      if (t) { cue = []; cues.push({ from: at(t[1], t[2], t[3], t[4]), to: at(t[5], t[6], t[7], t[8]), lines: cue }); }
      continue;
    }
    cue?.push(line);
    loose.push(line);
  }
  if (cues.length) return tidy(cues.map((c) => ({ from: c.from, to: c.to, text: c.lines.join(" ") })), seconds);
  if (!Number.isFinite(seconds)) return [];
  const said: string[] = [];
  for (const line of loose) { const words = plain(line); if (words) said.push(words); if (said.length === MOST_CUES) break; }
  return said.map((words, i) => ({ from: (i * seconds) / said.length, to: ((i + 1) * seconds) / said.length, text: words }));
}

/** What the captions say at any time in a stretch of the video. */
export const cueAt = (cues: Cue[], from: number, to: number): string => cues.filter((c) => c.from < to && c.to > from).map((c) => c.text).join(" ");

/** A video's still frames, in order. One that isn't a picture is left out. */
export const framesOf = (files: SceneFile[], video: string): SceneFile[] =>
  files.filter((f) => f.from === video && f.at !== undefined && !f.late && shown(f)).sort((a, b) => a.at! - b.at!);

const isCue = (c: unknown): c is Cue => {
  const { from, to, text } = (c ?? {}) as Partial<Cue>;
  return Number.isFinite(from) && Number.isFinite(to) && typeof text === "string";
};
/** What is said in a video, as the runner wrote it out. Nothing when that can't be read. */
export function speechOf(files: SceneFile[], video: string): Cue[] {
  const file = files.find((f) => f.from === video && f.name === "speech.json" && f.mime === "application/json" && !f.late);
  if (!file || file.bytes.length > MOST_TEXT) return [];
  try {
    const cues: unknown = JSON.parse(new TextDecoder().decode(file.bytes));
    return Array.isArray(cues) && cues.every(isCue) ? tidy(cues) : [];
  } catch { return []; }
}
