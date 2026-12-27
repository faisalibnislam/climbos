"use client";
// The videos, songs and recordings of New test. Each is prepared in this browser as soon as it is added (lib/prepare), and its small clips and stills are sent once that is done.
// All of it goes on while the person looks at other pages of the app, and nothing but the clips and stills ever leaves this computer. What a start sends is made in media-draft.ts.
import { useSyncExternalStore } from "react";
import type { Measured, PreparedFile } from "@climbos/engine/media";
import { youtubeOf } from "@climbos/engine/media";
import { call, Problem } from "@/lib/call";
import type { TeamId } from "@/screens/app";
import type { Heard } from "./mac";
import { clipFile, NO_LINK, stillFile, type MediaKind } from "./media-words";
import { alsoStop } from "./upload-stop";
import { uploadAsset, uploadError, type Job } from "./uploads";
import { emptyFile } from "./empty-file";

/** One small file made of it. `blob` is there until it has been sent, and `asset` is climbOS's name for it from then on. */
type Bit = { name: string; mime: string; size: number; blob?: Blob; asset?: string };
export type Ready = Pick<PreparedFile, "seconds" | "width" | "height" | "clips" | "stills" | "words" | "language"> & { measured: Measured; bits: Bit[]; /** About how many seconds of the file can't be used. */ missing?: number };
export type Tube = { id: string; title: string; by: string; picture?: Blob };
export type Media = {
  /** The file's name. */ name: string; /** One that was here before this page was loaded again, and has to be added anew. */ gone?: string;
  preparing?: { p: number; what: string }; /** Another file is prepared first. */ waits?: true; /** Why it can't be used, in one sentence. */ refused?: string; ready?: Ready;
  /** How much of it has been sent, from 0 to 1, while it is on its way. */ sending?: number; /** There is no connection at the moment. */ lost?: true; /** Why sending stopped. */ failed?: string; /** When the first of it was sent. */ sentAt?: number;
  cover?: Blob; /** The cover is the first still, which nobody chose. */ own?: false; coverRefused?: string;
  asking?: true; tube?: Tube; /** Why the link can't be used. */ linkRefused?: string;
};
const NONE: Media = { name: "" };
const all = new Map<string, Media>(), listeners = new Set<() => void>(), teams = new Map<string, TeamId>();
let changes = 0;
const tell = () => { changes++; listeners.forEach((l) => l()); };
/** Draws whoever uses it again when something of it changes. */
export const useMedia = () => useSyncExternalStore((l) => { listeners.add(l); return () => listeners.delete(l); }, () => changes, () => 0);
export const mediaOf = (key: string | undefined): Media => (key && all.get(key)) || NONE;
export const newMedia = (m: Media = NONE): string => { const key = crypto.randomUUID(); all.set(key, m); return key; };
const patch = (key: string, part: Partial<Media>) => { const old = all.get(key); if (!old) return; const next = { ...old, ...part }; for (const k of Object.keys(next) as (keyof Media)[]) if (next[k] === undefined) delete next[k]; all.set(key, next); tell(); };

/** climbOS throws away what no test took within a day, so what was sent counts for a little less. */
const FRESH = 20 * 60 * 60 * 1000;
export const isStale = (m: Media) => m.sentAt !== undefined && Date.now() - m.sentAt > FRESH;
/** Whether all of it has arrived, and is still there. */
export const isSent = (m: Media) => Boolean(m.ready?.bits.every((b) => b.asset)) && !isStale(m);
/** Whether something would stop if this page were closed. */
export const isBusy = () => [...all.values()].some((m) => m.preparing || m.sending !== undefined);

// ---- Preparing

/** What is going on for each: preparing that can be stopped, and the pieces on their way. */
const work = new Map<string, { stop: AbortController; jobs: Set<Job> }>();
function halt(key: string) { const w = work.get(key); work.delete(key); w?.stop.abort(new DOMException("Stopped", "AbortError")); for (const j of w?.jobs ?? []) { j.cancelled = true; j.request?.abort(); } }
/** Preparing takes all the computer has, so the files take turns. */
let turn: Promise<unknown> = Promise.resolve();

/** What was measured here, with what the Mac heard in its place where it heard something. */
const withMusic = (m: Measured, heard: Heard | null): Measured => { const { bpm, key, sections } = heard?.music ?? {}; return { ...m, ...(bpm ? { bpm } : {}), ...(key ? { key } : {}), ...(sections?.length ? { sections } : {}) }; };

/** Prepares a file somebody added, and sends it once they said that they may test it. It takes the place of any before. */
export function addMedia(team: TeamId, key: string, file: File, kind: MediaKind) {
  halt(key);
  const none = emptyFile(file), { cover, own } = mediaOf(key);
  if (none) { all.set(key, { name: file.name, refused: none, ...(cover && own !== false ? { cover } : {}) }); return tell(); }
  const w = { stop: new AbortController(), jobs: new Set<Job>() }, old = mediaOf(key), mine = () => work.get(key) === w && all.has(key), { signal } = w.stop;
  work.set(key, w); teams.set(key, team);
  all.set(key, { name: file.name, preparing: { p: 0, what: "" }, waits: true, ...(old.cover && old.own !== false ? { cover: old.cover } : {}) }); tell();
  const before = turn, go = async () => {
    await before.catch(() => {});
    if (!mine()) return;
    patch(key, { waits: undefined });
    try {
      const [{ prepareMedia }, { hear, macDoes }] = await Promise.all([import("./prepare/media"), import("./mac")]);
      let shown = -1, saying = "";
      const tell = (p: number, what: string) => { if (mine() && (p - shown >= 0.005 || what !== saying)) { shown = Math.max(p, shown); saying = what; patch(key, { preparing: { p: shown, what } }); } };
      // In the Mac app the last fifth is for listening. What the Mac writes down, nobody is paid for.
      const share = (await macDoes("hear")) ? 0.8 : 1;
      const got = await prepareMedia(file, { kind }, { signal, progress: (p, what) => tell(p * share, what) });
      if (!mine()) return;
      const heard = share < 1 && got.measured.loudness.some((x) => x > 0) ? await hear(kind, got.seconds, got.clips, { signal, progress: (p, what) => tell(share + (1 - share) * p, what) }) : null;
      if (!mine()) return;
      // Three digits of loudness are more than anybody hears, and an hour of them stays small.
      const { seconds, width, height, measured, missing } = got, short = (x: number) => Math.round(x * 1000) / 1000, { cover } = mediaOf(key), first = got.stills[0]?.jpeg;
      const clips = got.clips.map((c, n) => ({ name: clipFile(n, c.mime), from: c.from, to: c.to })), stills = got.stills.map((s, n) => ({ name: stillFile(n), at: s.at }));
      patch(key, {
        preparing: undefined, ...(!cover && first ? { cover: first, own: false as const } : {}),
        ready: { seconds, ...(width && height ? { width, height } : {}), clips, stills, measured: withMusic({ ...measured, loudness: measured.loudness.map(short) }, heard), ...(heard?.speech ? heard.speech : {}), ...(missing ? { missing: missing.seconds } : {}),
          bits: [...got.clips.map((c, n) => ({ name: clips[n]!.name, mime: c.mime, size: c.blob.size, blob: c.blob })), ...got.stills.map((s, n) => ({ name: stills[n]!.name, mime: "image/jpeg", size: s.jpeg.size, blob: s.jpeg }))] },
      });
      void send(key);
    } catch (e) { if (mine()) patch(key, { preparing: undefined, waits: undefined, refused: e instanceof Error && e.message ? e.message : "This file couldn’t be prepared. Try again, or choose another one." }); }
  };
  // One that is stopped lets the next begin at once.
  turn = Promise.race([go(), new Promise<void>((done) => { signal.addEventListener("abort", () => done(), { once: true }); })]);
}
/** Stops whatever is going on for it and takes it away. A cover somebody chose stays. */
export function clearMedia(key: string) { halt(key); const { cover, own } = mediaOf(key); if (all.has(key)) { all.set(key, { name: "", ...(cover && own !== false ? { cover } : {}) }); tell(); } }
export function dropMedia(key: string | undefined) { if (!key || !all.has(key)) return; halt(key); clearTimeout(later.get(key)); all.delete(key); teams.delete(key); tell(); }
export const stopAll = () => { for (const key of [...all.keys()]) dropMedia(key); };
alsoStop(stopAll);

// ---- Sending

let allowed = false;
/** Whether the person has said that they may test what they add. Nothing is sent before, and whatever waits for it goes then. */
export function allowSending(on: boolean) { if (allowed === on) return; allowed = on; if (on) for (const key of all.keys()) void send(key); }
export const maySend = () => allowed;

const isOffline = () => typeof navigator !== "undefined" && navigator.onLine === false;
if (typeof window !== "undefined") window.addEventListener("online", () => { for (const [key, m] of all) if (m.failed) sendAgain(key); });
const back = (signal: AbortSignal) => new Promise<void>((done) => { const over = () => { window.removeEventListener("online", over); done(); }; window.addEventListener("online", over); signal.addEventListener("abort", over, { once: true }); });
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** Two at a time, however many files are being sent. */
let free = 2;
const queue: (() => void)[] = [];
const place = async () => { if (free > 0) free--; else await new Promise<void>((r) => queue.push(r)); }, leave = () => { const next = queue.shift(); if (next) next(); else free++; };
/** Answers that would be the same the next time. */
const isFinal = (e: unknown) => e instanceof Problem && e.code !== "offline" && e.code !== "server";

/** Sends what hasn't been sent of it. Each piece is tried once more, and a lost connection is waited for. */
async function send(key: string) {
  const m = mediaOf(key), w = work.get(key) ?? { stop: new AbortController(), jobs: new Set<Job>() }, team = teams.get(key);
  if (!allowed || !team || !m.ready || m.sending !== undefined || isSent(m)) return;
  work.set(key, w);
  const { signal } = w.stop, bits = m.ready.bits, whole = bits.reduce((n, b) => n + b.size, 0) || 1, gone = new Map(bits.map((b) => [b.name, b.asset ? b.size : 0])), mine = () => work.get(key) === w && all.has(key);
  let shown = 0, wrong: string | undefined;
  const say = (now = false) => { const p = [...gone.values()].reduce((a, b) => a + b, 0) / whole; if (now || p - shown >= 0.01) { shown = p; if (mine()) patch(key, { sending: p }); } };
  patch(key, { failed: undefined }); say(true);
  const one = async (b: Bit) => {
    for (let tries = 0; ;) {
      if (isOffline()) { patch(key, { lost: true }); await back(signal); if (mine()) patch(key, { lost: undefined }); }
      if (!mine()) return;
      const job: Job = { file: new File([b.blob!], b.name, { type: b.mime }), cancelled: false };
      w.jobs.add(job);
      try {
        const asset = await uploadAsset(team, job, b.mime, (share) => { gone.set(b.name, share * b.size); say(); }, true);
        if (asset === null || !mine()) return;
        gone.set(b.name, b.size);
        const now = mediaOf(key);
        // A clip has done its work once it is there. The stills stay, to be shown.
        patch(key, { sentAt: now.sentAt ?? Date.now(), ready: { ...now.ready!, bits: now.ready!.bits.map((x) => (x.name !== b.name ? x : { name: x.name, mime: x.mime, size: x.size, asset, ...(x.mime === "image/jpeg" ? { blob: x.blob } : {}) })) } });
        return;
      } catch (e) {
        gone.set(b.name, 0);
        if (!mine()) return;
        if (isOffline()) continue;
        if (isFinal(e) || tries++) { wrong ??= uploadError(e); return; }
        await pause(800);
      } finally { w.jobs.delete(job); }
    }
  };
  await Promise.all(bits.filter((b) => !b.asset).map(async (b) => { await place(); try { if (mine() && !wrong) await one(b); } finally { leave(); } }));
  if (mine()) patch(key, { sending: undefined, lost: undefined, ...(wrong ? { failed: wrong } : {}) });
}
/** Goes on with what didn't arrive. */
export const sendAgain = (key: string) => { patch(key, { failed: undefined }); void send(key); };

// ---- The cover and the link

/** Reads a picture as the cover or thumbnail. One that can't be used leaves the one there was. */
export async function addCover(key: string, file: File) {
  patch(key, { coverRefused: undefined });
  try { const { readCover } = await import("./first-look"); patch(key, { cover: await readCover(file), own: undefined }); } catch (e) { patch(key, { coverRefused: e instanceof Error ? e.message : "This picture can’t be opened, so try another one." }); }
}
export const removeCover = (key: string) => patch(key, { cover: undefined, own: undefined, coverRefused: undefined });

const later = new Map<string, ReturnType<typeof setTimeout>>();
/** Takes over the link that is typed, and asks what it is once the typing has stopped for a moment. */
export function typeLink(team: TeamId, key: string, link: string, wait = 500) {
  clearTimeout(later.get(key));
  const id = youtubeOf(link);
  if (id && mediaOf(key).tube?.id === id) return patch(key, { linkRefused: undefined, asking: undefined });
  if (!id) return patch(key, { tube: undefined, asking: undefined, linkRefused: link.trim() ? NO_LINK : undefined });
  patch(key, { tube: undefined, linkRefused: undefined, asking: true });
  const timer = setTimeout(() => void (async () => {
    const mine = () => later.get(key) === timer;
    try {
      const v = await call("media.link", { team, link }), picture = v.picture ? await fromData(v.picture) : undefined;
      if (mine()) patch(key, { asking: undefined, tube: { id: v.id, title: v.title, by: v.by, ...(picture ? { picture } : {}) } });
    } catch (e) { if (mine()) patch(key, { asking: undefined, linkRefused: e instanceof Error && e.message ? e.message : "YouTube couldn’t be reached. Try again in a minute." }); }
  })(), wait);
  later.set(key, timer);
}
/** A data: address as a picture, without a request: the page's own rules allow none to such an address. */
async function fromData(data: string): Promise<Blob | undefined> {
  const [, mime, text] = /^data:(image\/[a-z]+);base64,(.+)$/.exec(data) ?? [];
  return mime && text ? new Blob([Uint8Array.from(atob(text), (c) => c.charCodeAt(0))], { type: mime }) : undefined;
}

// ---- What this browser keeps

/** What is kept of it when the page is closed: what climbOS already has. The file itself, its clips and its stills are never kept. */
export type KeptMedia = Omit<Ready, "bits"> & { bits: Omit<Bit, "blob">[]; sentAt: number; /** The cover kept beside it is its first still. */ own?: false };
export const keptOf = (m: Media): KeptMedia | null => (m.ready && m.sentAt !== undefined && isSent(m) ? { ...m.ready, bits: m.ready.bits.map(({ blob: _, ...b }) => b), sentAt: m.sentAt, ...(m.cover && m.own === false ? { own: false as const } : {}) } : null);
/** The same after the page was loaded again. Without what had arrived, only the name is left, and the file has to be added anew. */
export function backFrom(name: string, kept: KeptMedia | undefined, cover?: Blob): Media {
  const with_ = cover ? { cover } : {};
  // Its own first still goes with it.
  if (!kept || Date.now() - kept.sentAt > FRESH) return { name: "", ...(name ? { gone: name } : {}), ...(kept?.own === false ? {} : with_) };
  const { sentAt, own, ...ready } = kept;
  return { name, ready, sentAt, ...with_, ...(cover && own === false ? { own } : {}) };
}
