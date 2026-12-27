"use client";
// The pictures of New test's quick looks, ideas and shelves. They are made small as soon as they are added and held here while the page is open; lib/works.ts keeps them in this browser's own database with what was typed.
// Nothing here is sent anywhere. What a start sends is made in ideas-draft.ts, once the person presses Start.
import { useSyncExternalStore } from "react";
import type { Picture } from "./picture";

export type Pic = Picture & { key: string; name: string };
/** Where a picture belongs: the thing itself, what is seen of it close up, or a rival by its key. */
export type Place = string;
export type Held = { at: Record<Place, Pic[]>; /** Where one is being opened, and for a PDF how much of it is drawn. */ opening?: { place: Place; share?: number }; /** Why the last one couldn't be used, by place. */ refused?: Record<Place, string> };
const NONE: Held = { at: {} }, all = new Map<string, Held>(), listeners = new Set<() => void>();
let changes = 0;
const tell = () => { changes++; listeners.forEach((l) => l()); };
/** Draws whoever uses it again when a picture comes or goes. */
export const usePictures = () => useSyncExternalStore((l) => { listeners.add(l); return () => listeners.delete(l); }, () => changes, () => 0);
export const picturesOf = (key: string | undefined): Held => (key && all.get(key)) || NONE;
export const newPictures = (h: Held = NONE): string => { const key = crypto.randomUUID(); all.set(key, h); return key; };
const patch = (key: string, part: (h: Held) => Partial<Held>) => { const old = all.get(key); if (!old) return; all.set(key, { ...old, ...part(old) }); tell(); };
export function dropPictures(key: string | undefined) { if (key && all.delete(key)) tell(); }

const newest = new Map<string, number>();
/** Opens what somebody added and puts it in its place, after what is there, or instead of it where only one fits. A file that can't be used leaves everything as it was and says why. */
export async function addPictures(key: string, place: Place, files: File[], { side, most, pdf }: { side: number; most: number; /** Whether a PDF gives its pages. */ pdf?: boolean }) {
  const mark = `${key} ${place}`, turn = (newest.get(mark) ?? 0) + 1, mine = () => newest.get(mark) === turn && all.has(key);
  newest.set(mark, turn);
  const refuse = (why?: string) => patch(key, (h) => { const { [place]: _, ...rest } = h.refused ?? {}; return { refused: why ? { ...rest, [place]: why } : rest }; });
  refuse(); patch(key, () => ({ opening: { place } }));
  try {
    const got: Pic[] = [];
    for (const file of files) {
      const isPdf = file.type === "application/pdf" || /\.pdf$/i.test(file.name);
      if (isPdf && pdf) { const { pdfPictures } = await import("./pdf-pictures"), pages = await pdfPictures(file, { side, most, progress: (share) => { if (mine()) patch(key, () => ({ opening: { place, share } })); } }); got.push(...pages.map((p, i) => ({ ...p, key: crypto.randomUUID(), name: pages.length > 1 ? `${file.name}, page ${i + 1}` : file.name }))); }
      else { const { readPicture } = await import("./picture"); got.push({ ...(await readPicture(file, side)), key: crypto.randomUUID(), name: file.name }); }
    }
    if (!mine()) return;
    patch(key, (h) => { const now = most === 1 ? got : [...(h.at[place] ?? []), ...got]; return { at: { ...h.at, [place]: now.slice(0, most) }, ...(now.length > most ? { refused: { ...h.refused, [place]: most === 1 ? "One picture fits here, so the rest was left out." : `Up to ${most} pictures fit here, so the rest was left out.` } } : {}) }; });
  } catch (e) { if (mine()) refuse(e instanceof Error && e.message ? e.message : "This file can’t be opened, so try another one."); } finally { if (mine()) patch(key, () => ({ opening: undefined })); }
}
export const removePicture = (key: string, place: Place, n: number) => patch(key, (h) => { const { [place]: here = [], ...rest } = h.at, { [place]: _, ...refused } = h.refused ?? {}, left = here.filter((_, i) => i !== n); return { at: left.length ? { ...rest, [place]: left } : rest, refused }; });

/** How they are kept: their bytes and sizes, by place. */
export type KeptPictures = Record<Place, { name: string; blob: Blob; width: number; height: number; dark?: true }[]>;
export const keptOf = (key: string | undefined): KeptPictures | undefined => { const { at } = picturesOf(key), some = Object.entries(at).filter(([, x]) => x.length); return some.length ? Object.fromEntries(some.map(([k, x]) => [k, x.map(({ key: _, ...p }) => p)])) : undefined; };
export const backFrom = (kept: KeptPictures | undefined): Held => ({ at: Object.fromEntries(Object.entries(kept ?? {}).map(([k, x]) => [k, x.map((p) => ({ ...p, key: crypto.randomUUID() }))])) });
