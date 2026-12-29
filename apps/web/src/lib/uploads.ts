"use client";
// A Page or email test's files upload as soon as they are added: a place to put each one, the file itself with its progress, then the cloud keeps it for the team.
// Uploads keep going while the person looks at other pages. Each change goes into the draft, and the New test page listens.
export { stopUploads } from "./upload-stop";
import { DOCX, PDF, PPTX, takesBlanks } from "@climbos/engine";
import { look, looks } from "@/lib/look";
import { whenStopped } from "./upload-stop";
import { useEffect } from "react";
import { call } from "@/lib/call";
import { draft, type DraftFile, type DraftSubject, type TeamId } from "@/screens/app";
import { hasDocForm } from "@/lib/doc-draft";
import { versionsOf, withVersion } from "@/lib/social-draft";
import { refuseFile } from "@/lib/test-types";
import { mimeOf as mimeByName } from "@climbos/cloud/uploads";

const DIDNT_FINISH = "The upload didn’t finish. Try again.";
/** A file's type: what the browser says, or for an .eml, .html or .htm it gives no real type, what its name says. */
export const mimeOf = (file: File): string => mimeByName(file.name, file.type);
/** A file on its way. Taking it away marks it cancelled, so a step that ends later does nothing. */
export type Job = { file: File; cancelled: boolean; request?: XMLHttpRequest };
const jobs = new Map<string, Job>(), listeners = new Set<() => void>();

/** Changes the files of the subject shown, or with a key, of whichever subject has that file: it may be put aside while another type is shown, or be an added version. */
function patchFiles(change: (files: DraftFile[]) => DraftFile[], key?: string) {
  const { subject, others } = draft.now, has = (s?: DraftSubject) => Boolean(s?.files.some((f) => f.key === key));
  const aside = key === undefined || has(subject) ? undefined : Object.values(others ?? {}).find(has);
  if (aside) draft.now = { ...draft.now, others: { ...others, [aside.type]: { ...aside, files: change(aside.files) } } };
  else if (key !== undefined && !has(subject) && draft.now.versions?.some(has)) draft.now = { ...draft.now, versions: draft.now.versions.map((v) => (has(v) ? { ...v, files: change(v.files) } : v)) };
  else if (subject) draft.now = { ...draft.now, subject: { ...subject, files: change(subject.files) } };
  else return;
  listeners.forEach((l) => l());
}
const patch = (key: string, part: Partial<DraftFile>) => patchFiles((files) => files.map((f) => (f.key === key ? { ...f, ...part } : f)), key);

/** Calls back whenever an upload moves on. */
export function useDraftChanges(changed: () => void) {
  useEffect(() => { listeners.add(changed); return () => void listeners.delete(changed); }, [changed]);
}

/**
 * One file to the cloud: a place to put it, the file itself with its progress, then the cloud keeps it for the team.
 * Gives the cloud's id, or null once the job is cancelled: then nothing more is sent, and a file that had already arrived is removed by the daily clean-up.
 */
export async function uploadAsset(team: TeamId, job: Job, mime: string, progress: (share: number) => void, /** One of the many small files made of a film or a recording. */ pieces?: true): Promise<string | null> {
  const where = await call("assets.uploadUrl", { team, ...(pieces ? { pieces } : {}) });
  if (job.cancelled) return null;
  const stored = await new Promise<string | null>((done, failed) => {
    const x = new XMLHttpRequest();
    job.request = x;
    x.open("POST", where);
    x.setRequestHeader("content-type", mime);
    x.upload.onprogress = (e) => { if (e.lengthComputable && !job.cancelled) progress(e.loaded / e.total); };
    x.onload = () => {
      let id: unknown;
      try { id = x.status < 300 ? (JSON.parse(x.responseText) as { storageId?: unknown }).storageId : undefined; } catch { id = undefined; }
      if (typeof id === "string" && id) done(id); else failed(new Error(DIDNT_FINISH));
    };
    x.onerror = () => failed(new Error("The file didn’t arrive. Check the connection and try again."));
    x.onabort = () => done(null);
    x.send(job.file);
  });
  if (stored === null) return null;
  // Cancelled once the bytes had arrived: the cloud is told all the same, so its daily clean-up finds the file and removes it.
  const id = await call("assets.add", { team, file: stored as never, name: job.file.name, mime, size: job.file.size });
  return job.cancelled ? null : id;
}
/** A failed upload in plain words. */
export const uploadError = (e: unknown) => (e instanceof Error && e.message ? e.message : DIDNT_FINISH);

/** Sends the file of one job. Nothing more is shown once it is cancelled. */
async function send(team: TeamId, key: string, job: Job) {
  try {
    // The form is drawn again only when the bar has moved by a hundredth, so a large video never keeps the page busy.
    let drawn = 0;
    const id = await uploadAsset(team, job, mimeOf(job.file), (progress) => { if (progress >= 1 || progress - drawn >= 0.01) { drawn = progress; patch(key, { progress }); } });
    if (id === null) return;
    jobs.delete(key);
    patch(key, { id, progress: 1, error: undefined });
  } catch (e) {
    if (!job.cancelled) patch(key, { error: uploadError(e) });
  }
}

/** Whether a file can have blanks that New test lists. An email's own file is read by its form. */
const hasBlanks = (type: DraftSubject["type"], mime: string) => hasDocForm(type) && takesBlanks(type) && [DOCX, PPTX, PDF].includes(mime);
/** Finds the blanks of a file while it uploads. A file whose blanks can't be read here is left to the test server. */
async function findBlanks(key: string, file: File) {
  const lines = await import("./file-lines").then(({ linesOf }) => linesOf(file)).catch(() => null);
  patch(key, { lines, reading: undefined });
}
/** Looks at a file first when its type asks for it, then sends it. */
async function begin(team: TeamId, key: string, job: Job, type: DraftSubject["type"], mime: string, replaces = false) {
  if (looks(type, mime)) {
    const seen = await look(job.file, type);
    if (job.cancelled) return;
    if (seen.refused) { jobs.delete(key); return patch(key, { looking: undefined, error: seen.refused, refused: true }); }
    if (replaces) useAsPicture(key);
    patch(key, { looking: undefined, ...(seen.pixels ? { pixels: seen.pixels } : {}), ...(seen.note ? { note: seen.note } : {}), ...(seen.subject === undefined ? {} : { subject: seen.subject, from: seen.from ?? "" }) });
  }
  await send(team, key, job);
}
/** Changes the profile, shown or put aside. */
function patchProfile(change: (s: DraftSubject) => DraftSubject) {
  const { subject, others } = draft.now;
  if (subject?.type === "profile") draft.now = { ...draft.now, subject: change(subject) };
  else if (others?.profile) draft.now = { ...draft.now, others: { ...others, profile: change(others.profile) } };
  listeners.forEach((l) => l());
}
/** Makes this file the profile's picture, and takes the one before it away. */
function useAsPicture(key: string) {
  const profile = draft.now.subject?.type === "profile" ? draft.now.subject : draft.now.others?.profile, last = profile?.fields?.avatar;
  if (last && last !== key) removeFile(last);
  patchProfile((s) => ({ ...s, fields: { ...s.fields, avatar: key } }));
}
/** Where added files go: the subject shown, one of its added versions (from 0), a profile's picture, which takes one file and replaces the last once it is known to be a picture, or a listing's icon, which has a place of its own beside the screenshots. */
export type Into = { version?: number; avatar?: true; icon?: true };

/** Adds files to the page: each one is checked, then uploads with its own progress bar. A refused one stays listed with the reason. */
export function addFiles(team: TeamId, given: File[], into: Into = {}) {
  const shown = draft.now.subject, n = into.version, s = n === undefined ? shown : versionsOf(draft.now)[n];
  if (!s) return;
  const picture = s.type === "profile" ? s.fields?.avatar : undefined;
  const good = into.avatar === true && s.files.some((f) => f.key === picture && !f.refused);
  // One tried before, and refused or still being read, gives way. The picture in use stays until the new one is known to be good.
  if (into.avatar) s.files.filter((f) => f.own && !(good && f.key === picture)).forEach((f) => removeFile(f.key));
  if (into.icon) s.files.filter((f) => f.icon && f.error).forEach((f) => removeFile(f.key));
  // A profile's picture has its own place, so it doesn't count among the posts.
  const kept = s.files.filter((f) => !f.refused && !f.own && f.key !== picture && Boolean(f.icon) === Boolean(into.icon)).map((f) => f.mime), files = into.avatar || into.icon ? given.slice(0, 1) : given;
  // An icon has a place kept for it among a listing's files.
  const beside = s.type === "appListing" && !into.icon ? 1 : 0;
  const added = files.map((file) => {
    const mime = mimeOf(file), error = into.icon && kept.length ? "A listing has one icon. Remove the other one first." : (refuseFile(file, into.avatar ? 0 : kept.length + beside, s.type, kept, s.fields) ?? undefined);
    if (!error) kept.push(mime);
    const row: DraftFile = { key: `${Date.now()}-${Math.random().toString(36).slice(2)}`, name: file.name, mime, size: file.size, progress: 0, ...(into.avatar ? { own: true as const } : {}), ...(into.icon ? { icon: true as const } : {}), ...(error ? { error, refused: true } : looks(s.type, mime) ? { looking: true } : hasBlanks(s.type, mime) ? { reading: true as const } : {}) };
    return { row, file };
  });
  const rows = added.map((a) => a.row);
  if (n === undefined) patchFiles((old) => [...old, ...rows]);
  else { draft.now = { ...draft.now, versions: withVersion(draft.now, s.type, n, (v) => ({ ...v, files: [...v.files, ...rows] })) }; listeners.forEach((l) => l()); }
  if (into.avatar && rows[0] && !good) useAsPicture(rows[0].key);
  for (const { row, file } of added) if (!row.refused) { const job: Job = { file, cancelled: false }; jobs.set(row.key, job); void begin(team, row.key, job, s.type, row.mime, good); if (row.reading) void findBlanks(row.key, file); }
}
/** Takes an added version away, and stops what it was still uploading. */
export function dropVersion(n: number) {
  const v = versionsOf(draft.now)[n];
  if (!v) return;
  v.files.forEach((f) => stop(f.key));
  draft.now = { ...draft.now, versions: withVersion(draft.now, v.type, n, () => null) };
  listeners.forEach((l) => l());
}
/** Tries a failed upload again. */
export function retryFile(team: TeamId, key: string) {
  const old = jobs.get(key);
  if (!old) return;
  const job: Job = { file: old.file, cancelled: false };
  jobs.set(key, job);
  patch(key, { progress: 0, error: undefined });
  void send(team, key, job);
}
/** Whether a failed upload can be tried again in this window. */
export const canRetry = (key: string) => jobs.has(key);
function stop(key: string) {
  const job = jobs.get(key);
  if (job) { job.cancelled = true; job.request?.abort(); jobs.delete(key); }
}
/** Takes a file off the page, and stops it if it is still uploading. */
export function removeFile(key: string) {
  stop(key);
  patchFiles((files) => files.filter((f) => f.key !== key), key);
}
/** Stops every upload, when the page they were for is put away. */
function stopAll() {
  for (const job of jobs.values()) { job.cancelled = true; job.request?.abort(); }
  jobs.clear();
}
whenStopped(stopAll);
