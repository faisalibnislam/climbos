"use client";
// The New test page's first choice, the type of test, and the form for a Page test: a title, pasted text, files and the brand's website.
// Files upload as soon as they are added, so Start only waits for the ones still on their way.
import { useEffect } from "react";
import { KINDS, webAddress, type Setup, type SubjectType } from "@climbos/engine";
import { MAX_SIZE, MOST_FILES } from "@climbos/cloud/uploads";
import { call, Problem } from "@/lib/call";
import { notShown, TYPES, typeLook } from "@/lib/test-types";
import { FileDrop } from "@/ui/file-drop";
import { Card, Field, Icon, Row, Switch, TextArea, Tiles } from "@/ui/kit";
import { draft, type Draft, type DraftFile, type DraftSubject, type TeamId } from "./app";

/** Website first, then every other type the engine knows. */
export function TypePicker({ value, onChange }: { value: SubjectType; onChange: (t: SubjectType) => void }) {
  return <Tiles<SubjectType> label="Type of test" value={value} onChange={onChange} options={TYPES} columns={TYPES.length === 3 ? 3 : 2} />;
}

/** The draft with another type of test. A page keeps what was typed while the person looks at Website and comes back. */
export function pickType(d: Draft, type: SubjectType): Draft {
  if (type === "website") return { ...d, subject: undefined };
  const subject: DraftSubject = d.subject?.type === type ? d.subject : { type: type as DraftSubject["type"], title: "", text: "", files: [] };
  // Only a website can be compared with another, or visited signed in.
  return { ...d, subject, kind: d.kind === "competitor" || d.kind === "versions" ? "full" : d.kind, signedIn: false };
}

/** Why a Page test can't start yet, or null. */
export function pageWhy(d: Draft): string | null {
  const s = d.subject;
  if (!s) return null;
  if (s.files.some((f) => f.error)) return "Remove the files that didn’t upload.";
  if (s.files.some((f) => !f.id)) return "Wait for the files to finish uploading.";
  if (!s.text.trim() && !s.files.length) return "Paste some text or add a file.";
  if (!webAddress(d.address)) return "Type the website this is for.";
  return null;
}

/** Why a file can't be added, before it uploads, or null. `count` is how many the test has already. */
export function refuseFile(file: { name: string; size: number; type: string }, count: number, type: SubjectType): string | null {
  if (count >= MOST_FILES) return `A test can have at most ${MOST_FILES} files.`;
  if (!KINDS[type]?.shows(file.type)) return notShown(type);
  if (file.size > MAX_SIZE) return `${file.name} is over 25 MB. Files can be 25 MB at most.`;
  return null;
}

/** What the person typed, or the first file's name, or the first line of the text. */
const titleOf = (s: DraftSubject) => (s.title.trim() || s.files[0]?.name || s.text.trim().split("\n")[0]!.trim() || typeLook(s.type).title).slice(0, 200);
/** The parts of tests.start a Page test adds: the brand's website, the subject, and whether it is a quick check. */
export function subjectStart(d: Draft & { subject: DraftSubject }) {
  const s = d.subject, text = s.text.trim();
  return { url: d.address, quick: d.kind === "quick" || undefined, subject: { type: s.type, title: titleOf(s), ...(text ? { text } : {}), files: s.files.flatMap((f) => (f.id ? [f.id] : [])) } };
}

/** "Test again": the website, or the page with its files and the brand's website. */
export function againOf(s: Setup, host: string): Pick<Draft, "address" | "subject"> {
  if (!s.subject) return { address: s.url, subject: undefined };
  const files = s.subject.files.map((f): DraftFile => ({ key: f.asset, id: f.asset, name: f.name, mime: f.mime, size: f.size, progress: 1 }));
  return { address: `https://${host}`, subject: { type: s.subject.type, title: s.subject.title, text: s.subject.text ?? "", files } };
}

// Uploads keep going while the person looks at other pages. Each change goes into the draft, and the New test page listens.
const listeners = new Set<() => void>(), sending = new Map<string, XMLHttpRequest>();
function patchFiles(change: (files: DraftFile[]) => DraftFile[]) {
  const s = draft.now.subject;
  if (!s) return;
  draft.now = { ...draft.now, subject: { ...s, files: change(s.files) } };
  listeners.forEach((l) => l());
}
const patch = (key: string, part: Partial<DraftFile>) => patchFiles((files) => files.map((f) => (f.key === key ? { ...f, ...part } : f)));
/** Calls back whenever an upload moves on. */
export function useDraftChanges(changed: () => void) {
  useEffect(() => { listeners.add(changed); return () => void listeners.delete(changed); }, [changed]);
}

/** Sends one file: a place to put it, the file itself with its progress, then the cloud keeps it for the team. */
async function send(team: TeamId, key: string, file: File) {
  const where = await call("assets.uploadUrl", { team });
  const stored = await new Promise<string>((done, failed) => {
    const x = new XMLHttpRequest();
    sending.set(key, x);
    x.open("POST", where);
    x.setRequestHeader("content-type", file.type);
    x.upload.onprogress = (e) => { if (e.lengthComputable) patch(key, { progress: e.loaded / e.total }); };
    x.onload = () => { const id = x.status < 300 ? ((JSON.parse(x.responseText || "{}") as { storageId?: string }).storageId) : undefined; if (id) done(id); else failed(new Problem("upload", "The file didn’t arrive. Try again.")); };
    x.onerror = () => failed(new Problem("upload", "The file didn’t arrive. Check the connection and try again."));
    x.onabort = () => failed(new Problem("cancelled", ""));
    x.send(file);
  }).finally(() => sending.delete(key));
  return await call("assets.add", { team, file: stored as never, name: file.name, mime: file.type, size: file.size });
}
/** Adds files to the page: each one is checked, then uploads with its own progress bar. */
export function addFiles(team: TeamId, files: File[]) {
  const s = draft.now.subject;
  if (!s) return;
  let count = s.files.filter((f) => !f.error).length;
  const added = files.map((file): DraftFile & { file: File } => {
    const error = refuseFile(file, count, s.type) ?? undefined;
    if (!error) count++;
    return { key: `${Date.now()}-${Math.random().toString(36).slice(2)}`, name: file.name, mime: file.type, size: file.size, progress: 0, error, file };
  });
  patchFiles((old) => [...old, ...added.map(({ file: _, ...f }) => f)]);
  for (const f of added) if (!f.error) void send(team, f.key, f.file).then((id) => patch(f.key, { id, progress: 1 }), (e: unknown) => { if (!(e instanceof Problem && e.code === "cancelled")) patch(f.key, { error: e instanceof Error && e.message ? e.message : "The file didn’t arrive. Try again." }); });
}
/** Takes a file off the page, and stops it if it is still uploading. */
export function removeFile(key: string) {
  sending.get(key)?.abort();
  patchFiles((files) => files.filter((f) => f.key !== key));
}

const LIMITS = "PDFs and pictures (PNG, JPEG, WebP or GIF), up to 25 MB each and 10 in all";
const ACCEPT = ["application/pdf", "image/png", "image/jpeg", "image/webp", "image/gif"];

/** What a Page test shows its readers, which website it belongs to, and the quick check. */
export function PageForm({ d, set, add, remove }: { d: Draft; set: (part: Partial<Draft>) => void; add: (files: File[]) => void; remove: (key: string) => void }) {
  const s = d.subject!, change = (part: Partial<DraftSubject>) => set({ subject: { ...s, ...part } }), url = webAddress(d.address);
  return (
    <>
      <section className="flex flex-col gap-2">
        <h2 className="text-section-title">What readers see</h2>
        <Field label="Title" placeholder="Title (optional), such as Spring menu" maxLength={200} height="h-10" value={s.title} onChange={(title) => change({ title })} />
        <TextArea label="Paste the text" rows={8} maxLength={100_000} placeholder="Paste the text readers should see. It is shown as plain text." value={s.text} onChange={(text) => change({ text })} />
        <FileDrop label="Files" files={s.files.map((f) => ({ key: f.key, name: f.name, size: f.size, progress: f.progress, done: Boolean(f.id), error: f.error }))} accept={ACCEPT} limits={LIMITS} onAdd={add} onRemove={remove} />
        <p className="text-meta text-fg-2">Paste text, add files, or both. Readers see them in this order, as one page.</p>
      </section>
      <section className="flex flex-col gap-2">
        <h2 className="text-section-title">Which website is this for?</h2>
        <div className="relative"><Icon name="globe" size={15} className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-fg-3" /><Field label="Which website is this for?" inputMode="url" placeholder="example.com" height="h-11" className="!pl-10 text-[15px]" value={d.address} onChange={(address) => set({ address })} autoCapitalize="none" spellCheck={false} /></div>
        <p className="text-meta text-fg-2">{url ? "The report is kept with this website’s other tests." : "The brand the page belongs to. Readers never visit it."}</p>
      </section>
      <Card>
        <Row title="Quick check" note="Three readers and a one-page answer, for a dollar or two"><Switch label="Quick check" on={d.kind === "quick"} onChange={(on) => set({ kind: on ? "quick" : "full", limit: null })} /></Row>
      </Card>
    </>
  );
}
