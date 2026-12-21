"use client";
// A Page or email test's files upload as soon as they are added: a place to put each one, the file itself with its progress, then the cloud keeps it for the team.
// Uploads keep going while the person looks at other pages. Each change goes into the draft, and the New test page listens.
import { useEffect } from "react";
import { call } from "@/lib/call";
import { draft, type DraftFile, type DraftSubject, type TeamId } from "@/screens/app";
import { refuseFile } from "@/lib/test-types";
import { mimeOf as mimeByName } from "@climbos/cloud/uploads";

const DIDNT_FINISH = "The upload didn’t finish. Try again.";
/** A file's type: what the browser says, or for an .eml, .html or .htm it gives no real type, what its name says. */
export const mimeOf = (file: File): string => mimeByName(file.name, file.type);
/** A file on its way. Taking it away marks it cancelled, so a step that ends later does nothing. */
export type Job = { file: File; cancelled: boolean; request?: XMLHttpRequest };
const jobs = new Map<string, Job>(), listeners = new Set<() => void>();

/** Changes the files of the subject shown, or with a key, of whichever subject has that file: it may be put aside while another type is shown. */
function patchFiles(change: (files: DraftFile[]) => DraftFile[], key?: string) {
  const { subject, others } = draft.now, has = (s?: DraftSubject) => Boolean(s?.files.some((f) => f.key === key));
  const aside = key === undefined || has(subject) ? undefined : Object.values(others ?? {}).find(has);
  if (aside) draft.now = { ...draft.now, others: { ...others, [aside.type]: { ...aside, files: change(aside.files) } } };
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
 * Gives the cloud's id, or null once the job is cancelled: then nothing more is sent and nothing is kept.
 */
export async function uploadAsset(team: TeamId, job: Job, mime: string, progress: (share: number) => void): Promise<string | null> {
  const where = await call("assets.uploadUrl", { team });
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
  if (stored === null || job.cancelled) return null;
  const id = await call("assets.add", { team, file: stored as never, name: job.file.name, mime, size: job.file.size });
  return job.cancelled ? null : id;
}
/** A failed upload in plain words. */
export const uploadError = (e: unknown) => (e instanceof Error && e.message ? e.message : DIDNT_FINISH);

/** Sends the file of one job. Nothing more happens once it is cancelled: no upload, and nothing kept by the cloud. */
async function send(team: TeamId, key: string, job: Job) {
  try {
    const id = await uploadAsset(team, job, mimeOf(job.file), (progress) => patch(key, { progress }));
    if (id === null) return;
    jobs.delete(key);
    patch(key, { id, progress: 1, error: undefined });
  } catch (e) {
    if (!job.cancelled) patch(key, { error: uploadError(e) });
  }
}

/** Adds files to the page: each one is checked, then uploads with its own progress bar. A refused one stays listed with the reason. */
export function addFiles(team: TeamId, files: File[]) {
  const s = draft.now.subject;
  if (!s) return;
  let count = s.files.filter((f) => !f.refused).length;
  const added = files.map((file) => {
    const error = refuseFile(file, count, s.type) ?? undefined;
    if (!error) count++;
    const row: DraftFile = { key: `${Date.now()}-${Math.random().toString(36).slice(2)}`, name: file.name, mime: mimeOf(file), size: file.size, progress: 0, ...(error ? { error, refused: true } : {}) };
    return { row, file };
  });
  patchFiles((old) => [...old, ...added.map((a) => a.row)]);
  for (const { row, file } of added) if (!row.refused) { const job: Job = { file, cancelled: false }; jobs.set(row.key, job); void send(team, row.key, job); }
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
/** Takes a file off the page, and stops it if it is still uploading. */
export function removeFile(key: string) {
  const job = jobs.get(key);
  if (job) { job.cancelled = true; job.request?.abort(); jobs.delete(key); }
  patchFiles((files) => files.filter((f) => f.key !== key), key);
}
/** Stops every upload, when the page they were for is put away. */
export function stopUploads() {
  for (const job of jobs.values()) { job.cancelled = true; job.request?.abort(); }
  jobs.clear();
}
