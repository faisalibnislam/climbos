// What the New test form for a video, a song or a recording holds and sends: why a test can't start yet, what its estimate is asked for, and the last files a start stores.
import { type Material, type Subject } from "@climbos/engine";
import { partsAhead, readPrepared, watchPage, type PreparedFile } from "@climbos/engine/media";
import { cut } from "@climbos/cloud/cut";
import { PREPARED } from "@climbos/cloud/uploads";
import type { Draft, DraftSubject, TeamId } from "@/screens/app";
import { drawLook, lookOf, type Cover } from "./first-look";
import { isMedia, LONG_LINK, mediaForm, metAs, MOST_MINUTES, NO_BRAND, NO_LENGTH, NO_LINK, noMedia, PREPARED_FILE, thingOf, typedOf, type MediaForm, type MediaKind } from "./media-words";
import { isSent, isStale, maySend, mediaOf, type Media } from "./media";
import { sameVersions } from "./same-versions";
import { LETTERS, versionsOf } from "./social-draft";
import { oneLine } from "./subject-lines";
import { uploadAsset } from "./uploads";
import { seedOf } from "./writing-draft";
import { COVER_FILE, MOST_TITLE } from "./writing-words";

type MediaSubject = DraftSubject & { type: MediaKind };
/** One version as it stands in the form. `seconds` is null until it is known. */
export type Version = { s: MediaSubject; form: MediaForm; m: Media; link: boolean; seconds: number | null; title: string; typed: Record<string, string> };
/** Whether the form shows a link in place of a file. Only a video can have one. */
export const byLink = (s: Pick<DraftSubject, "type" | "fields">) => s.type === "video" && s.fields?.from === "link";
/** The length somebody typed for a link, in seconds. Null while there is none. */
export function typedLength(fields: Record<string, string> = {}): number | null {
  const n = (v = "") => (/^\d{1,4}$/.test(v.trim()) ? Number(v) : v.trim() ? NaN : 0), all = n(fields.min) * 60 + n(fields.sec);
  return all > 0 ? all : null;
}
/** What is being prepared and its versions, or nothing when the form shows something else. They share the first one's form and topic. */
export function versionsIn(d: Draft): Version[] {
  const s = d.subject;
  if (!s || !isMedia(d.type) || s.type !== d.type) return [];
  const form = mediaForm(s);
  return [s, ...versionsOf(d)].map((v) => {
    const m = mediaOf(v.work), link = byLink(v), typed = typedOf(form, { ...v.fields, genre: s.fields?.genre ?? "" });
    return { s: v as MediaSubject, form, m, link, seconds: link ? typedLength(v.fields) : m.ready?.seconds ?? null, title: cut(oneLine(v.title), MOST_TITLE) || (link ? m.tube?.title ?? "" : ""), typed };
  });
}
/** Whether its people first meet it among others. */
const looksOf = (v: Version) => lookOf(v.form) !== null && metAs(v.form, v.title, v.typed).title !== "";

function whyOf({ s, m, link, seconds, typed }: Version): string | null {
  const type = s.type, what = thingOf(type);
  if (link) return !s.fields?.link?.trim() ? NO_LINK : m.linkRefused ?? (!m.tube ? "Looking up the video." : seconds === null ? NO_LENGTH : seconds > MOST_MINUTES * 60 ? LONG_LINK : null);
  if (m.refused) return "Choose another file.";
  if (m.preparing) return `Preparing the ${what}.`;
  if (!m.ready) return m.gone ? `Add ${m.gone} again.` : noMedia(type);
  if (isStale(m)) return `Add the ${what} again. Its copy was kept for a day.`;
  if (type === "audioAd" && !typed.brand) return NO_BRAND;
  // Whether they may test it is asked apart, and nothing is sent before.
  if (isSent(m) || !maySend()) return null;
  return m.lost ? "Waiting for the connection." : m.failed ? `Send the ${what} again.` : `Sending the ${what}.`;
}
/** Why it can't start yet, or null: one thing at a time. */
export function mediaWhy(d: Draft): string | null {
  const all = versionsIn(d);
  for (const [n, v] of all.entries()) { const why = whyOf(v); if (why) return all.length > 1 ? `Version ${LETTERS[n]}: ${why}` : why; }
  const seen = all.map((v) => JSON.stringify([v.title, v.typed, v.link ? v.m.tube!.id : /* The same file added twice comes out the same. */ v.m.ready!.bits.map((b) => b.size), v.m.cover?.size]));
  return sameVersions(seen);
}
/** What the server needs to say what this takes: how long it is and how many stills its parts have. Null until every version is there. */
export function mediaCost(d: Draft): { type: MediaKind; form: string; looks: boolean; works: { bytes: number; stills: number }[][]; seconds: number[] } | null {
  const all = versionsIn(d);
  if (!all.length || !all.every((v) => v.seconds !== null && v.seconds >= 1 && v.seconds <= MOST_MINUTES * 60)) return null;
  return { type: all[0]!.s.type, form: all[0]!.form, looks: all.some(looksOf), works: all.map((v) => partsAhead(v.seconds!, v.link ? [] : v.m.ready!.stills.map((x) => x.at), v.link ? {} : v.m.ready!)), seconds: all.map((v) => v.seconds!) };
}
/** What fits which viewers or listeners, in words. */
export const wordsOfMedia = (s: DraftSubject): string[] => { const form = mediaForm(s); return [s.title.trim() || mediaOf(s.work).tube?.title || "", ...Object.values(typedOf(form, s.fields)), form]; };

type Sent = { type: MediaKind; title: string; link?: string; files: string[]; fields: Record<string, string> };
export type MediaStart = { url: string; quick?: true; subject: Sent; versions?: Sent[] };
/** What was stored for a version at its start, so one that failed for another reason doesn't send it again. */
const stored = new Map<string, { m: Media["ready"] | Media["tube"]; cover?: Blob; mark: string; ids: Record<string, string> }>();
/** Stores what is left of one version: what was measured, the pictures of its first look, and its cover. Its clips and stills are there already. */
async function store(team: TeamId, v: Version, say: (share: number) => void): Promise<Sent> {
  const { s, m, form, title, typed, link } = v, ready = link ? null : m.ready!, bits = ready?.bits.map((b) => b.asset!) ?? [], met = metAs(form, title, typed), of = ready ?? m.tube!, own = m.cover ?? (link ? m.tube?.picture : undefined), key = s.work!, mark = JSON.stringify([team, form, met, typed.genre, v.seconds]), old = stored.get(key);
  const sent = (ids: Record<string, string>): Sent => ({ type: s.type, title, ...(link ? { link: watchPage(m.tube!.id) } : {}), files: [ids[PREPARED_FILE], ...bits, ...Object.entries(ids).flatMap(([name, id]) => (name.startsWith("first-") ? [id] : [])), ids[COVER_FILE]].filter((x): x is string => Boolean(x)), fields: { form, ...typed, ...(link ? { seconds: String(v.seconds) } : {}) } });
  if (old && old.m === of && old.cover === own && old.mark === mark) return sent(old.ids);
  const picked = looksOf(v), picture = picked && own ? await createImageBitmap(own).catch(() => undefined) : undefined;
  const looks = picked ? await drawLook(form, { ...met, cover: picture as Cover | undefined }, { genre: typed.genre, seed: seedOf(team) }) : [];
  picture?.close();
  const first: Material["first"] = looks.length ? { title: met.title, ...(met.line ? { line: met.line } : {}), orders: looks.map((l) => ({ picture: l.file.name, place: l.place })) } : undefined;
  const file: PreparedFile = readPrepared({ v: 1, seconds: v.seconds, ...(ready ? { width: ready.width, height: ready.height, clips: ready.clips, stills: ready.stills, measured: ready.measured, words: ready.words, language: ready.language } : { clips: [], stills: [] }), ...(first ? { first } : {}) });
  // A link has nothing to prepare, so without a first look there is nothing to say of it.
  const files = [...(ready || first ? [new File([JSON.stringify(file)], PREPARED_FILE, { type: PREPARED })] : []), ...looks.map((l) => l.file), ...(m.cover && picked ? [new File([m.cover], COVER_FILE, { type: "image/jpeg" })] : [])], all = files.reduce((n, f) => n + f.size, 0) || 1, gone = files.map(() => 0);
  const ids = Object.fromEntries(await Promise.all(files.map(async (f, i) => [f.name, (await uploadAsset(team, { file: f, cancelled: false }, f.type, (share) => { gone[i] = share * f.size; say(gone.reduce((a, b) => a + b, 0) / all); }, true))!] as const)));
  stored.set(key, { m: of, cover: own, mark, ids });
  return sent(ids);
}
/** Stores what is left of every version and gives the parts of tests.start such a test adds. `say` hears how much has arrived, from 0 to 1. */
export async function sendMedia(team: TeamId, d: Draft, say: (share: number) => void): Promise<MediaStart> {
  const all = versionsIn(d), sent: Sent[] = [];
  for (const [n, v] of all.entries()) sent.push(await store(team, v, (share) => say((n + share) / all.length)));
  say(1);
  const [subject, ...versions] = sent;
  return { url: d.address, quick: d.kind === "quick" || undefined, subject: subject!, ...(versions.length ? { versions } : {}) };
}
export const forgetSent = (d: Draft) => { for (const v of versionsIn(d)) if (v.s.work) stored.delete(v.s.work); };

/** "Test again": what was typed about it. The file isn't here any more, so the form asks for the new one; a link is known. */
export function mediaAgain(s: Subject): DraftSubject {
  const form = mediaForm(s), { link, seconds } = s.fields, n = Number(seconds) || 0;
  return { type: s.type as MediaKind, title: s.title, text: "", files: [], fields: { form, ...typedOf(form, s.fields), ...(link ? { from: "link", link, min: String(Math.floor(n / 60)), sec: String(n % 60) } : {}) } };
}
