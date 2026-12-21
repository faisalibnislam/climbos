"use client";
// The New test page's first choice, the type of test, and the form for a Page test: a title, pasted text, files and the brand's website.
// Files upload as soon as they are added (lib/uploads.ts), so Start only waits for the ones still on their way.
import { webAddress, type Setup, type SubjectType } from "@climbos/engine";
import { refuseFile, TYPES, typeLook } from "@/lib/test-types";
import { canRetry, stopUploads } from "@/lib/uploads";
import { FileDrop } from "@/ui/file-drop";
import { Card, Field, Icon, Row, Switch, TextArea, Tiles } from "@/ui/kit";
import type { Draft, DraftFile, DraftSubject } from "./app";

export { refuseFile };

/** What the Mac app says of itself. `pages` is set only by builds whose helper plays Page tests. */
export type MacInfo = { version?: string; pages?: boolean } | null | undefined;
/** Whether the Mac app plays Page tests, on this Mac or with a chat app. Only its own word counts: missing, older or still asking is no. */
export const macPlaysPages = (info: MacInfo) => info?.pages === true;
/** Whether This Mac and the chat app are offered: always for a website, for a page only by a Mac app that plays pages. */
export const offersMac = (page: boolean, info: MacInfo) => !page || macPlaysPages(info);
/** A Page test in the Mac app waits to start until the app has said whether it plays pages. In a browser `info` is null at once. */
export const waitsForMac = (page: boolean, info: MacInfo) => page && info === undefined;

/** Website first, then every other type the engine knows. */
export function TypePicker({ value, onChange }: { value: SubjectType; onChange: (t: SubjectType) => void }) {
  return <Tiles<SubjectType> label="Type of test" value={value} onChange={onChange} options={TYPES} columns={TYPES.length === 3 ? 3 : 2} />;
}

/** The page being prepared, when the form shows one. A draft with no type is a website test. */
export const pageOf = (d: Draft): DraftSubject | undefined => (d.type && d.type !== "website" && d.subject?.type === d.type ? d.subject : undefined);

/** The draft with another type of test. A page keeps what was typed while the person looks at Website and comes back. */
export function pickType(d: Draft, type: SubjectType): Draft {
  if (type === "website") return { ...d, type: "website" };
  const subject: DraftSubject = d.subject?.type === type ? d.subject : { type: type as DraftSubject["type"], title: "", text: "", files: [] };
  // Only a website can be compared with another, or visited signed in.
  return { ...d, type, subject, kind: d.kind === "competitor" || d.kind === "versions" ? "full" : d.kind, signedIn: false };
}

/** A link that asks to compare two versions opens the Website form; a page left from before is put away. */
export function fromLink(d: Draft, live: string, preview: string): Draft {
  if (d.subject) stopUploads();
  return { ...d, type: "website", subject: undefined, kind: "versions", address: live.slice(0, 2000), other: preview.slice(0, 2000), more: [] };
}

/** The form after a test starts. After a page it goes back to Website with that project's website kept; the page is done with. */
export function afterStart(d: Draft): Draft {
  const reset = { other: "", more: [], task: "", repeat: "once" as const };
  return pageOf(d) ? { ...d, ...reset, type: "website", subject: undefined } : { ...d, ...reset, address: "" };
}

/** Why a Page test can't start yet, or null. */
export function pageWhy(d: Draft): string | null {
  const s = pageOf(d);
  if (!s) return null;
  if (s.files.some((f) => f.refused)) return "Remove the files that can’t be used.";
  if (s.files.some((f) => f.error)) return "Try the failed uploads again, or remove them.";
  if (s.files.some((f) => !f.id)) return "Wait for the files to finish uploading.";
  if (!s.text.trim() && !s.files.length) return "Paste some text or add a file.";
  if (!webAddress(d.address)) return "Type the website this is for.";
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
export function againOf(s: Setup, host: string): Pick<Draft, "address" | "type" | "subject"> {
  if (!s.subject) return { address: s.url, type: undefined, subject: undefined };
  const files = s.subject.files.map((f): DraftFile => ({ key: f.asset, id: f.asset, name: f.name, mime: f.mime, size: f.size, progress: 1 }));
  return { address: `https://${host}`, type: s.subject.type, subject: { type: s.subject.type, title: s.subject.title, text: s.subject.text ?? "", files } };
}

const LIMITS = "PDFs and pictures (PNG, JPEG, WebP or GIF), up to 25 MB each and 10 in all";
const ACCEPT = ["application/pdf", "image/png", "image/jpeg", "image/webp", "image/gif"];

/** What a Page test shows its readers, which website it belongs to, and the quick check. */
export function PageForm({ d, set, add, remove, retry }: { d: Draft; set: (part: Partial<Draft>) => void; add: (files: File[]) => void; remove: (key: string) => void; retry?: (key: string) => void }) {
  const s = pageOf(d)!, change = (part: Partial<DraftSubject>) => set({ subject: { ...s, ...part } }), url = webAddress(d.address);
  return (
    <>
      <section className="flex flex-col gap-2">
        <h2 className="text-section-title">What readers see</h2>
        <Field label="Title" placeholder="Title (optional), such as Spring menu" maxLength={200} height="h-10" value={s.title} onChange={(title) => change({ title })} />
        <TextArea label="Paste the text" rows={8} maxLength={100_000} placeholder="Paste the text readers should see. It is shown as plain text." value={s.text} onChange={(text) => change({ text })} />
        <FileDrop label="Files" files={s.files.map((f) => ({ key: f.key, name: f.name, mime: f.mime, size: f.size, progress: f.progress, done: Boolean(f.id), error: f.error, retry: Boolean(f.error && !f.refused && retry && canRetry(f.key)) }))} accept={ACCEPT} limits={LIMITS} onAdd={add} onRemove={remove} onRetry={retry} />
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
