"use client";
// The pictures of a review by the marketing critics or the Design council. Each uploads as soon as it is added, like a test's files, and goes on while the person looks at other pages. The form keeps the list and hears of every change.
import { REVIEW_MOST, REVIEW_PICTURES } from "@climbos/engine";
import type { TeamId } from "@/screens/app";
import { look } from "./look";
import { alsoStop } from "./upload-stop";
import { mimeOf, uploadAsset, uploadError, type Job } from "./uploads";

export type Pic = { key: string; name: string; mime: string; size: number; /** 0 to 1. */ progress: number; /** The cloud's own, once it is there. */ id?: string; error?: string; /** It can't be used, so trying again wouldn't help. */ refused?: true; looking?: true };
/** Changes the form's list, whatever it is by then. */
export type Change = (to: (now: Pic[]) => Pic[]) => void;
const jobs = new Map<string, Job>();
const NUMBERS = ["No", "One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight", "Nine", "Ten"];
const refusal = (f: File, mime: string, kept: number, most: number) => (!REVIEW_PICTURES.includes(mime) && !/hei[cf]/i.test(`${mime} ${f.name}`) ? "Use a PNG, JPEG or WebP picture." : f.size > REVIEW_MOST.picture ? "A picture can be 10 MB at most." : kept >= most ? `${NUMBERS[most]} pictures are the most.` : null);

async function send(team: TeamId, key: string, job: Job, change: Change) {
  const patch = (part: Partial<Pic>) => change((now) => now.map((p) => (p.key === key ? { ...p, ...part } : p)));
  try {
    let drawn = 0;
    const id = await uploadAsset(team, job, mimeOf(job.file), (progress) => { if (progress >= 1 || progress - drawn >= 0.01) { drawn = progress; patch({ progress }); } });
    if (id === null) return;
    jobs.delete(key); patch({ id, progress: 1, error: undefined });
  } catch (e) { if (!job.cancelled) patch({ error: uploadError(e) }); }
}
/** Adds files. A refused one stays listed with the reason until it is taken away. */
export function addPictures(team: TeamId, files: readonly File[], now: readonly Pic[], change: Change, most: number = REVIEW_MOST.pictures, /** The kinds this place takes, to say so of one that can't be opened, in place of all that climbOS shows. */ kinds?: string) {
  let kept = now.filter((p) => !p.refused).length;
  const added = files.map((file) => {
    const mime = mimeOf(file), error = refusal(file, mime, kept, most);
    if (!error) kept++;
    return { file, pic: { key: `${Date.now()}-${Math.random().toString(36).slice(2)}`, name: file.name, mime, size: file.size, progress: 0, ...(error ? { error, refused: true as const } : { looking: true as const }) } satisfies Pic as Pic };
  });
  change((all) => [...all, ...added.map((a) => a.pic)]);
  for (const { file, pic } of added) if (!pic.refused) void (async () => {
    const job: Job = { file, cancelled: false }; jobs.set(pic.key, job);
    // The same look a test's pictures get: one that can't be opened or is far too large is said before anyone waits for it.
    const seen = await look(file, "socialAd");
    if (job.cancelled) return;
    if (seen.refused) { jobs.delete(pic.key); return change((all) => all.map((p) => (p.key === pic.key ? { ...p, looking: undefined, error: kinds ? seen.refused!.replace("PNG, JPEG, WebP or GIF", kinds) : seen.refused, refused: true } : p))); }
    change((all) => all.map((p) => (p.key === pic.key ? { ...p, looking: undefined } : p)));
    await send(team, pic.key, job, change);
  })();
}
export function retryPicture(team: TeamId, key: string, change: Change) {
  const old = jobs.get(key);
  if (!old) return;
  const job: Job = { file: old.file, cancelled: false };
  jobs.set(key, job); change((all) => all.map((p) => (p.key === key ? { ...p, progress: 0, error: undefined } : p)));
  void send(team, key, job, change);
}
const stop = (key: string) => { const job = jobs.get(key); if (job) { job.cancelled = true; job.request?.abort(); jobs.delete(key); } };
export function removePicture(key: string, change: Change) { stop(key); change((all) => all.filter((p) => p.key !== key)); }
alsoStop(() => { for (const key of [...jobs.keys()]) stop(key); });
