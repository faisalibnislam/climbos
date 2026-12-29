// What the New test form for a novel, a script or an article holds and sends: why a test can't start yet, what its estimate is asked for, and the files a start stores.
import { fnv1a, readMaterial, type Material, type ReadPart, type Subject } from "@climbos/engine";
import { cut } from "@climbos/cloud/cut";
import { MATERIAL, MATERIAL_SIZE } from "@climbos/cloud/uploads";
import type { Draft, DraftSubject, TeamId } from "@/screens/app";
import { everydayFields, OWN_FIELDS } from "./everyday-words";
import { sameVersions } from "./same-versions";
import { LETTERS, versionsOf } from "./social-draft";
import { oneLine } from "./subject-lines";
import { drawLook, lookOf, type Cover } from "./first-look";
import { uploadAsset } from "./uploads";
import { COVER_FILE, formOf, isWriting, MOST_GENRE, MOST_LINE, MOST_TITLE, NO_WORK, WORK_FILE, type WritingType } from "./writing-words";
import { laidOut, workOf, type Laid, type Work } from "./works";

type WritingSubject = DraftSubject & { type: WritingType };
/** One version as it stands in the form. */
export type Version = { s: WritingSubject; form: string; work: Work; laid: Laid | null };
/** The work being prepared and its versions, or nothing when the form shows something else. They share the first one's form and genre. */
export function versionsIn(d: Draft): Version[] {
  const s = d.subject;
  if (!s || !isWriting(d.type) || s.type !== d.type) return [];
  const form = formOf(s);
  return [s, ...versionsOf(d)].map((v) => { const work = workOf(v.work); return { s: v as WritingSubject, form, work, laid: work.ready ? laidOut(work.ready.sections, d.type as WritingType, form) : null }; });
}
/** What is said about a version besides its text, as it is sent. An ad's readers are told nothing first, so its title only names the test. */
function saidOf(s: WritingSubject, first: WritingSubject, form: string) {
  const picked = lookOf(form) !== null, line = picked || form === "speech" ? cut(oneLine(s.fields?.line ?? ""), MOST_LINE) : "", genre = picked && form !== "children" ? cut(oneLine(first.fields?.genre ?? ""), MOST_GENRE) : "";
  return { title: cut(oneLine(s.title), MOST_TITLE), line, genre };
}
/** Whether its readers first meet it among others. */
const looksOf = (v: Version) => lookOf(v.form) !== null && v.s.title.trim() !== "";

/** Why it can't start yet, or null: one thing at a time. Whether the person may test it is asked apart, since their account remembers that. */
export function writingWhy(d: Draft): string | null {
  const all = versionsIn(d);
  for (const [n, { work, laid }] of all.entries()) {
    const why = work.refused ? "Add another file, or paste the text." : work.reading !== undefined ? "Reading the text." : !laid ? NO_WORK : laid.why;
    if (why) return all.length > 1 ? `Version ${LETTERS[n]}: ${why}` : why;
  }
  const seen = all.map((v) => JSON.stringify([saidOf(v.s, all[0]!.s, v.form), v.work.cover?.size, v.laid!.parts.map((p) => [p.title, p.text])]));
  return sameVersions(seen);
}
/** What the server needs to say what this takes: how long the parts are, never a word of them. Null until every version is there. */
export function costAsked(d: Draft): { type: WritingType; form: string; looks: boolean; works: ReadPart[][] } | null {
  const all = versionsIn(d);
  return all.length && all.every((v) => v.laid && !v.laid.why) ? { type: all[0]!.s.type, form: all[0]!.form, looks: all.some(looksOf), works: all.map((v) => v.laid!.read) } : null;
}
/** What fits which readers, in words: never the text itself, which stays here until the start. */
export const wordsAbout = (s: DraftSubject): string[] => { const form = formOf(s), { title, line, genre } = saidOf(s as WritingSubject, s as WritingSubject, form); return [title, line, genre, form]; };

/** The number a team's made-up others are chosen by. */
export const seedOf = (team: string) => fnv1a(team);
/** The file a test is played from. */
export const materialOf = (laid: Laid, first?: Material["first"]): Material => ({ v: 1, unit: "words", length: laid.parts.at(-1)!.to, pieces: laid.parts, ...(first ? { first } : {}) });

type Sent = { type: WritingType; title: string; files: string[]; fields: Record<string, string> };
export type WritingStart = { url: string; quick?: true; subject: Sent; versions?: Sent[] };
/** What was stored for a version, so a start that failed for another reason doesn't send everything again. */
const stored = new Map<string, { work: Work; mark: string; files: string[] }>();
const TOO_LARGE = "This text is over 5 MB, so use a shorter part of it.";
/** Stores one version: its text as one file, the pictures of its first look and its cover. Gives their ids. */
async function store(team: TeamId, v: Version, first: WritingSubject, say: (share: number) => void): Promise<Sent> {
  const { title, line, genre } = saidOf(v.s, first, v.form), mark = JSON.stringify([team, v.form, title, line, genre]), key = v.s.work!, old = stored.get(key), laid = v.laid!;
  const sent = (files: string[]): Sent => ({ type: v.s.type, title, files, fields: { form: v.form, ...(line ? { line } : {}), ...(genre ? { genre } : {}), ...(v.s.type === "speech" ? everydayFields(v.s.fields ?? {}, OWN_FIELDS.speech!, oneLine) : {}), words: String(laid.words) } });
  if (old && old.work === v.work && old.mark === mark) return sent(old.files);
  const cover = v.work.cover ? await createImageBitmap(v.work.cover).catch(() => undefined) : undefined;
  const looks = looksOf(v) ? await drawLook(v.form, { title, line, cover: cover as Cover | undefined }, { genre, seed: seedOf(team) }) : [];
  cover?.close();
  const material = materialOf(laid, looks.length ? { title, ...(line ? { line } : {}), orders: looks.map((l) => ({ picture: l.file.name, place: l.place })) } : undefined), json = JSON.stringify(readMaterial(material));
  const text = new File([json], WORK_FILE, { type: MATERIAL });
  if (text.size > MATERIAL_SIZE) throw new Error(TOO_LARGE);
  const files = [text, ...looks.map((l) => l.file), ...(v.work.cover && lookOf(v.form) ? [new File([v.work.cover], COVER_FILE, { type: "image/jpeg" })] : [])], all = files.reduce((n, f) => n + f.size, 0), gone = files.map(() => 0);
  const ids = await Promise.all(files.map(async (file, i) => (await uploadAsset(team, { file, cancelled: false }, file.type, (share) => { gone[i] = share * file.size; say(gone.reduce((a, b) => a + b, 0) / all); }))!));
  stored.set(key, { work: v.work, mark, files: ids });
  return sent(ids);
}
/** Stores every version and gives the parts of tests.start such a test adds. Only now does anything leave this computer, and the person's own file never does. `say` hears how much has arrived, from 0 to 1. */
export async function sendWorks(team: TeamId, d: Draft, say: (share: number) => void): Promise<WritingStart> {
  const all = versionsIn(d), done = all.map(() => 0), sent: Sent[] = [];
  for (const [n, v] of all.entries()) sent.push(await store(team, v, all[0]!.s, (share) => { done[n] = share; say(done.reduce((a, b) => a + b, 0) / all.length); }));
  const [subject, ...versions] = sent;
  return { url: d.address, quick: d.kind === "quick" || undefined, subject: subject!, ...(versions.length ? { versions } : {}) };
}
/** Forgets what was stored for these texts, once their test has started. */
export const forgetStored = (d: Draft) => { for (const v of versionsIn(d)) if (v.s.work) stored.delete(v.s.work); };

/** "Test again": what was typed about the work. Its text isn't here any more, so the form asks for the new one. */
export const writingAgain = (s: Subject): DraftSubject => { const { form = formOf(s), line, genre, fromName, to } = s.fields; return { type: s.type as WritingType, title: s.title, text: "", files: [], fields: { form, ...(line ? { line } : {}), ...(genre ? { genre } : {}), ...(fromName ? { fromName } : {}), ...(to ? { to } : {}) } }; };
