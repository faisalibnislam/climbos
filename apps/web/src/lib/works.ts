"use client";
// The texts of New test's novels, scripts and articles. A text is never part of the draft: it is held here while the page is open, and in this browser's own database, so a reload doesn't lose it.
// Nothing here is sent anywhere. What a start sends is made in writing-draft.ts, once the person presses Start.
import { countWords, pieces, workFormOf, type ReadPart, type Section, type WorkPiece } from "@climbos/engine";
import { useSyncExternalStore } from "react";
import type { KeptPictures } from "./ideas";
import type { KeptMedia } from "./media";
import { bytesOf, workTrouble, type WritingType } from "./writing-words";

/** A text that was read. `found` are the parts as climbOS found them, for the way back after the person changed the list. */
export type Ready = { sections: Section[]; found: Section[]; /** Pages of a PDF without words. */ wordless?: number };
export type Work = {
  /** The file's name. Empty for a text that was pasted. */ name: string; /** What was pasted or typed, as it stands in its field. */ typed?: string;
  /** A file is being read, or a change of the typed text: how much of it, from 0 to 1. */ reading?: number; /** Why it can't be used, in one sentence. */ refused?: string; ready?: Ready;
  cover?: Blob; /** Why the last picture couldn't be the cover. */ coverRefused?: string;
};
const NONE: Work = { name: "" };
const works = new Map<string, Work>(), listeners = new Set<() => void>();
/** Which reading of a text is the newest, so one that ends later changes nothing. */
const newest = new Map<string, number>();
let changes = 0;
const tell = () => { changes++; listeners.forEach((l) => l()); };
/** Draws whoever uses it again when a text changes. */
export const useWorks = () => useSyncExternalStore((l) => { listeners.add(l); return () => listeners.delete(l); }, () => changes, () => 0);

export const workOf = (key: string | undefined): Work => (key && works.get(key)) || NONE;
export const newWork = (w: Work = NONE): string => { const key = crypto.randomUUID(); works.set(key, w); return key; };
const patch = (key: string, part: Partial<Work>) => { const old = works.get(key); if (!old) return; works.set(key, { ...old, ...part }); tell(); };
const again = (key: string) => { const n = (newest.get(key) ?? 0) + 1; newest.set(key, n); return () => newest.get(key) === n && works.has(key); };
const UNREAD = "This text couldn’t be read. Try again, or paste it.";

async function read(key: string, given: File | string, type: WritingType, form: string) {
  const mine = again(key);
  patch(key, { reading: 0, refused: undefined, coverRefused: undefined });
  // The page is drawn once before a long text keeps it busy, so the bar is there first.
  await new Promise((go) => setTimeout(go, 30));
  try {
    const { readWork } = await import("./read-work");
    let shown = 0;
    const got = await readWork(given, { form: workFormOf({ type, fields: { form } })!, progress: (share) => { if (mine() && share - shown > 0.01) { shown = share; patch(key, { reading: share }); } } });
    if (mine()) patch(key, { reading: undefined, ready: { sections: got.sections, found: got.sections, ...(got.wordless ? { wordless: got.wordless } : {}) } });
  } catch (e) { if (mine()) patch(key, { reading: undefined, ready: undefined, refused: e instanceof Error && e.message ? e.message : UNREAD }); }
}
/** Reads a file somebody added. It takes the place of any text before. */
export function addWork(key: string, file: File, type: WritingType, form: string) { patch(key, { name: file.name, typed: undefined, ready: undefined }); return read(key, file, type, form); }
const later = new Map<string, ReturnType<typeof setTimeout>>();
/** Takes over what is typed, and reads it once the typing has stopped for a moment. */
export function typeWork(key: string, typed: string, type: WritingType, form: string, wait = 500) {
  clearTimeout(later.get(key));
  again(key);
  if (!typed.trim()) return patch(key, { name: "", typed, ready: undefined, refused: undefined, reading: undefined });
  patch(key, { name: "", typed, refused: undefined, reading: 0 });
  later.set(key, setTimeout(() => void read(key, typed, type, form), wait));
}
/** Takes the text away. The cover stays. */
export function clearWork(key: string) { clearTimeout(later.get(key)); again(key); const { cover } = workOf(key); if (works.has(key)) { works.set(key, { name: "", ...(cover ? { cover } : {}) }); tell(); } }
export function dropWork(key: string | undefined) { if (key && works.delete(key)) { clearTimeout(later.get(key)); newest.delete(key); tell(); } }

/** Reads a picture as the cover. One that can't be used leaves the cover there was. */
export async function addCover(key: string, file: File) {
  patch(key, { coverRefused: undefined });
  try { const { readCover } = await import("./first-look"); patch(key, { cover: await readCover(file) }); } catch (e) { patch(key, { coverRefused: e instanceof Error ? e.message : "This picture can’t be opened, so try another one." }); }
}
export const removeCover = (key: string) => patch(key, { cover: undefined, coverRefused: undefined });

// The list of parts, and what a person may change in it. The words themselves always stay as they are.

const change = (key: string, to: (s: Section[]) => Section[]) => { const r = workOf(key).ready; if (r) patch(key, { ready: { ...r, sections: to(r.sections) } }); };
export const renamePart = (key: string, n: number, title: string) => change(key, (all) => all.map((s, i) => (i === n ? { ...s, title } : s)));
/** Two parts with nothing between them get an empty line, as the steps people read do. */
const glued = (a: string, b: string) => (/\s$/.test(a) || /^\s/.test(b) || !a || !b ? a + b : `${a}\n\n${b}`);
/** Joins a part with the one after it, under the first one's name. */
export const joinPart = (key: string, n: number) => change(key, (all) => (all[n + 1] ? [...all.slice(0, n), { title: all[n]!.title, text: glued(all[n]!.text, all[n + 1]!.text) }, ...all.slice(n + 2)] : all));
/** Where a part can be split: before each paragraph but its first, or before each line in a text without empty lines. */
export function splitsOf(text: string): { at: number; says: string }[] {
  const starts = (re: RegExp) => [...text.matchAll(re)].map((m) => m.index + m[0].length).filter((at) => at > 0 && at < text.trimEnd().length && text.slice(0, at).trim());
  const far = starts(/\n[^\S\n]*\n\s*/g), all = far.length ? far : starts(/\n+/g);
  return all.map((at, i) => ({ at, says: text.slice(at, all[i + 1] ?? text.length).replace(/\s+/g, " ").trim().slice(0, 240) }));
}
const about = new WeakMap<Section, { words: number; splits: boolean }>();
/** How many words a part has, and whether it can be split. Kept, because a list of chapters asks each time it is drawn. */
export function partSaid(s: Section) { let a = about.get(s); if (!a) about.set(s, (a = { words: countWords(s.text), splits: splitsOf(s.text).length > 0 })); return a; }
/** Splits a part before one of its paragraphs. The new part is called by its first line when that is short enough for a heading. */
export const splitPart = (key: string, n: number, at: number) => change(key, (all) => {
  const s = all[n];
  if (!s || at <= 0 || at >= s.text.length) return all;
  const rest = s.text.slice(at), first = rest.trimStart().split("\n")[0]!.replace(/^#+\s*/, "").trim(), title = first && first.length <= 60 && !/[.!?,;:…]$/.test(first) ? first : `${s.title.trim() || `Part ${n + 1}`}, continued`;
  return [...all.slice(0, n), { title: s.title, text: s.text.slice(0, at) }, { title, text: rest }, ...all.slice(n + 1)];
});
/** Back to the parts climbOS found. */
export const findAgain = (key: string) => { const r = workOf(key).ready; if (r) patch(key, { ready: { ...r, sections: r.found } }); };

/** What readers get: the steps, how many words, and why it can't be tested, or null. */
export type Laid = { parts: WorkPiece[]; words: number; why: string | null; /** For the estimate. */ read: ReadPart[] };
const laid = new WeakMap<Section[], Map<string, Laid>>();
/** Lays a text out in the steps people read. Kept, because a book takes a moment and the page asks each time it is drawn. */
export function laidOut(sections: Section[], type: WritingType, form: string): Laid {
  const known = laid.get(sections) ?? new Map<string, Laid>(), old = known.get(form);
  if (old) return old;
  const parts = pieces(sections, workFormOf({ type, fields: { form } })!), now = { parts, ...workTrouble(parts, type, form), read: parts.map((p) => ({ bytes: bytesOf(p.text) })) };
  known.set(form, now); laid.set(sections, known);
  return now;
}

// This browser's own database

/** One version as it is kept: what was typed about it, and its text and cover. */
export type KeptWork = { title: string; fields: Record<string, string>; name: string; typed?: string; ready?: Ready; cover?: Blob; /** What climbOS has already of a film or a recording. The file itself is never kept. */ media?: KeptMedia | null; /** The small pictures of a quick look, an idea or a shelf, and the text typed for it. */ pictures?: KeptPictures; text?: string };
/** A cover is kept as its bytes: Safari’s private windows keep everything but a file. */
type Row = { at: number; works: (Omit<KeptWork, "cover" | "pictures"> & { cover?: ArrayBuffer; pictures?: Record<string, (Omit<KeptPictures[string][number], "blob"> & { bytes: ArrayBuffer })[]> })[] };
const DB = "climbos-works", STORE = "works";
/** A text nobody came back to for this long is thrown away, as climbOS does with those of its tests. */
const KEEP = 30 * 24 * 60 * 60 * 1000;
const asked = <T>(r: IDBRequest<T>) => new Promise<T>((done, no) => { r.onsuccess = () => done(r.result); r.onerror = () => no(r.error ?? new Error("The browser’s database failed.")); });
async function store(mode: IDBTransactionMode): Promise<{ s: IDBObjectStore; done: Promise<void>; close(): void }> {
  const open = indexedDB.open(DB, 1);
  open.onupgradeneeded = () => { open.result.createObjectStore(STORE); };
  const db = await asked(open), t = db.transaction(STORE, mode);
  return { s: t.objectStore(STORE), done: new Promise((ok, no) => { t.oncomplete = () => ok(); t.onerror = t.onabort = () => no(t.error ?? new Error("The browser’s database failed.")); }), close: () => db.close() };
}
/** Whose and which: another person on the same computer, another team and another type never see it. */
export const placeOf = (user: string, team: string, type: string) => `${user}:${team}:${type}`;
/** Keeps the texts of one type of test. Gives false where the browser keeps nothing, such as in a private window. */
export async function keepWorks(place: string, all: KeptWork[]): Promise<boolean> {
  try {
    // Before the database is opened: it closes by itself as soon as something else is waited for.
    const rows = await Promise.all(all.map(async ({ cover, pictures, ...w }) => ({ ...w, ...(cover ? { cover: await cover.arrayBuffer() } : {}), ...(pictures ? { pictures: Object.fromEntries(await Promise.all(Object.entries(pictures).map(async ([k, x]) => [k, await Promise.all(x.map(async ({ blob, ...p }) => ({ ...p, bytes: await blob.arrayBuffer() })))] as const))) } : {}) }))), { s, done, close } = await store("readwrite");
    if (rows.some((w) => w.ready || w.typed || w.cover || w.media !== undefined || w.pictures || w.text !== undefined)) s.put({ at: Date.now(), works: rows } satisfies Row, place); else s.delete(place);
    await done; close();
    return true;
  } catch { return false; }
}
/** The texts kept for one type of test, or null. Old ones of every type are thrown away on the way. */
export async function keptWorks(place: string): Promise<KeptWork[] | null> {
  try {
    const { s, done, close } = await store("readwrite");
    const [keys, rows] = await Promise.all([asked(s.getAllKeys()), asked(s.getAll() as IDBRequest<Row[]>)]), old = Date.now() - KEEP;
    let found: KeptWork[] | null = null;
    keys.forEach((k, i) => { if (!(rows[i]!.at > old)) s.delete(k); else if (k === place) found = rows[i]!.works.map(({ cover, pictures, ...w }) => ({ ...w, ...(cover ? { cover: new Blob([cover], { type: "image/jpeg" }) } : {}), ...(pictures ? { pictures: Object.fromEntries(Object.entries(pictures).map(([k, x]) => [k, x.map(({ bytes, ...p }) => ({ ...p, blob: new Blob([bytes], { type: "image/jpeg" }) }))])) } : {}) })); });
    await done; close();
    return found;
  } catch { return null; }
}
