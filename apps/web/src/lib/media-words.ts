// What New test and the web server both know of a film, a song or a recording: its forms, what is typed about it, what its files are called, and the sentences that refuse one. No React here.
import { KINDS, MEDIA_FORMS, type MediaForm, type SubjectType } from "@climbos/engine";
import { cut } from "@climbos/cloud/cut";
import type { MediaKind } from "@climbos/engine/media";
import { oneLine } from "./subject-lines";
import { MOST_GENRE, MOST_LINE, MOST_TITLE } from "./writing-words";

export type { MediaForm, MediaKind };
/** Whether a type is something watched or heard. */
export const isMedia = (type?: string): type is MediaKind => type !== undefined && Object.hasOwn(MEDIA_FORMS, type);
/** Its form, or the type's first one when it names none it knows. */
export const mediaForm = (s: { type: SubjectType; fields?: Record<string, string> }): MediaForm => { const all: readonly string[] = MEDIA_FORMS[s.type as MediaKind], f = s.fields?.form; return (f && all.includes(f) ? f : all[0]) as MediaForm; };
/** The kind of test it is in this form. */
export const kindOfMedia = (type: MediaKind, form: string) => { const kind = KINDS[type]!; return kind.as?.({ type, title: "", files: [], fields: { form } }) ?? kind; };
/** What is typed about each form besides its title. The form asks for these in this order, and nothing else is stored. */
export const ASKS: Record<MediaForm, readonly ("line" | "artist" | "show" | "book" | "brand" | "genre")[]> = {
  youtube: ["line", "genre"], short: [], other: ["line"], vocals: ["artist", "genre"], instrumental: ["artist", "genre"], episode: ["show", "line", "genre"], chapter: ["book", "line", "genre"], jingle: ["brand"], voiceover: ["brand"], ad: ["brand"],
};
const MOST: Record<string, number> = { line: MOST_LINE, artist: 80, show: 80, book: MOST_TITLE, brand: 80, genre: MOST_GENRE };
export const mostOf = (field: string) => MOST[field] ?? MOST_LINE;
/** What was typed about it, each on one line and no longer than people are told. Empty ones are left out. */
export const typedOf = (form: MediaForm, fields: Record<string, string> = {}): Record<string, string> => Object.fromEntries(ASKS[form].flatMap((k) => { const v = cut(oneLine(fields[k] ?? ""), mostOf(k)); return v ? [[k, v]] : []; }));
/** What stands on it when people first meet it among others. An audiobook is picked by the name of the book, and a song has whoever plays it under its title. */
export const metAs = (form: MediaForm, title: string, typed: Record<string, string>): { title: string; line: string } => ({ title: form === "chapter" ? typed.book ?? title : title, line: form === "vocals" || form === "instrumental" ? typed.artist ?? "" : form === "episode" ? typed.line ?? typed.show ?? "" : typed.line ?? "" });

/** What its files are called. */
export const PREPARED_FILE = "prepared.json", stillFile = (n: number) => `still-${n + 1}.jpg`, clipFile = (n: number, mime: string) => `clip-${n + 1}.${mime.endsWith("webm") ? "webm" : "mp4"}`;
/** The longest anything may be, in minutes. */
export const MOST_MINUTES = 60;
/** What the person adds, in a word. */
export const thingOf = (type: MediaKind): string => ({ video: "video", song: "song", spoken: "recording", audioAd: "ad" })[type];
export const noMedia = (type: MediaKind) => `Add the ${thingOf(type)} to test.`;
/** Said of an ad without one: at the end people are asked whose it was, and somebody has to know. */
export const NO_BRAND = "Type whose ad it is.";
export const NO_LINK = "Paste the address of a YouTube video, such as youtube.com/watch?v=…", NO_LENGTH = "Type how long the video is.", /** The same to a program, which has no field to look at. */ NO_SECONDS = "Say how long the video is, as a whole number of seconds in fields.seconds.", LONG_LINK = `A test takes up to ${MOST_MINUTES} minutes, so choose a shorter video.`, NOT_NOW = "Video and sound can’t be tested at the moment.", NO_LINKS = "YouTube links can’t be tested at the moment, so add the video file.";
/** A length as people read it, such as 1:05 and 1:02:05. */
export const lengthSaid = (seconds: number) => { const s = Math.round(seconds), h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), two = (n: number) => String(n).padStart(2, "0"); return h ? `${h}:${two(m)}:${two(s % 60)}` : `${m}:${two(s % 60)}`; };
