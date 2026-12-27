"use client";
// Files of customer notes for Create visitors. Each uploads as soon as it is added, with its own progress.
// None is left behind: a file taken away, or every file when the sheet closes unused, is deleted in the cloud at once.
// After Claude read them the web server has deleted them already, so the list only empties.
import { useEffect, useReducer, useRef } from "react";
import { call } from "@/lib/call";
import type { TeamId } from "@/screens/app";
import type { DropFile } from "@/ui/file-drop";
import { type Job, uploadAsset, uploadError } from "./uploads";
import { emptyFile } from "./empty-file";

/** At most this many files, as on the server. */
export const MOST_NOTE_FILES = 10;
const MAX_SIZE = 25 * 1024 * 1024;
export const NOTE_TYPES = [".txt", ".csv", ".pdf", "text/plain", "text/csv", "application/pdf"];
/** A file's type from its name: browsers give a CSV several types, or none. */
const mimeOf = (name: string) => ({ txt: "text/plain", csv: "text/csv", pdf: "application/pdf" })[name.toLowerCase().split(".").at(-1) ?? ""] ?? null;

export type NoteFile = DropFile & { id?: string };

export function noteFiles(team: TeamId, changed: () => void) {
  let list: NoteFile[] = [];
  const jobs = new Map<string, Job>();
  const set = (next: NoteFile[]) => { list = next; changed(); };
  const patch = (key: string, part: Partial<NoteFile>) => set(list.map((f) => (f.key === key ? { ...f, ...part } : f)));
  const drop = (ids: string[]) => { if (ids.length) void call("assets.drop", { team, ids }).catch(() => undefined); };
  const stop = (key: string) => { const job = jobs.get(key); if (job) { job.cancelled = true; job.request?.abort(); jobs.delete(key); } };

  async function send(key: string, job: Job, mime: string) {
    try {
      const id = await uploadAsset(team, job, mime, (progress) => patch(key, { progress }));
      if (id === null) return;
      if (!list.some((f) => f.key === key)) return drop([id]); // taken away while the cloud kept it
      jobs.delete(key);
      patch(key, { id, progress: 1, done: true, error: undefined, retry: undefined });
    } catch (e) {
      if (!job.cancelled) patch(key, { error: uploadError(e), retry: true });
    }
  }
  return {
    files: () => list,
    /** The uploaded files' ids, for Create visitors. */
    ids: () => list.flatMap((f) => (f.id ? [f.id] : [])),
    /** Every file is up and none was refused. */
    ready: () => list.every((f) => f.id),
    add(files: File[]) {
      let count = list.filter((f) => !f.error || f.retry).length;
      const added = files.map((file) => {
        const mime = mimeOf(file.name);
        const error = !mime ? "climbOS reads customer notes from .txt, .csv and .pdf files." : count >= MOST_NOTE_FILES ? `Add at most ${MOST_NOTE_FILES} files of notes.` : file.size > MAX_SIZE ? `${file.name} is over 25 MB. Files can be 25 MB at most.` : emptyFile(file) ?? undefined;
        if (!error) count++;
        return { file, mime: mime ?? file.type, row: { key: `${Date.now()}-${Math.random().toString(36).slice(2)}`, name: file.name, mime: mime ?? file.type, size: file.size, progress: 0, done: false, ...(error ? { error } : {}) } as NoteFile };
      });
      set([...list, ...added.map((a) => a.row)]);
      for (const { row, file, mime } of added) if (!row.error) { const job: Job = { file, cancelled: false }; jobs.set(row.key, job); void send(row.key, job, mime); }
    },
    retry(key: string) {
      const old = jobs.get(key), row = list.find((f) => f.key === key);
      if (!old || !row) return;
      const job: Job = { file: old.file, cancelled: false };
      jobs.set(key, job);
      patch(key, { progress: 0, error: undefined, retry: undefined });
      void send(key, job, row.mime);
    },
    /** Takes a file away, and deletes it in the cloud if it got there. */
    remove(key: string) {
      stop(key);
      drop(list.filter((f) => f.key === key && f.id).map((f) => f.id!));
      set(list.filter((f) => f.key !== key));
    },
    /** The sheet closed unused: every upload stops and every uploaded file is deleted. */
    forget() {
      for (const key of [...jobs.keys()]) stop(key);
      drop(list.flatMap((f) => (f.id ? [f.id] : [])));
      set([]);
    },
    /** Claude read them, and the server deleted them. */
    used() { for (const key of [...jobs.keys()]) stop(key); set([]); },
  };
}

/** The files of one Create visitors sheet. They are deleted when the sheet goes away unused. */
export function useNoteFiles(team: TeamId) {
  const [, redraw] = useReducer((n: number) => n + 1, 0), notes = useRef<ReturnType<typeof noteFiles>>(null);
  notes.current ??= noteFiles(team, redraw);
  useEffect(() => { const n = notes.current!; return () => n.forget(); }, []);
  return notes.current;
}
