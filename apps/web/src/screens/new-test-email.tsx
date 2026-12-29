"use client";
// The New test form for a newsletter, a cold email or a press release: its subject line and sender, the email itself (pasted, a file or a link),
// the brand's website and the quick check. An added .eml fills in what is still empty; the server reads the email again when it starts.
import { useState } from "react";
import { cut } from "@climbos/cloud/cut";
import { KINDS, MOMENT_TITLES, MOMENTS, webAddress, type SubjectType } from "@climbos/engine";
import { addressWhy } from "@/lib/subject-lines";
import { refuseFile, typeLook } from "@/lib/test-types";
import { docWhy, hasDocForm } from "@/lib/doc-draft";
import { everydayWhy, hasEverydayForm, usedFiles } from "@/lib/everyday-draft";
import { senderSite } from "@/lib/import";
import { writingWhy } from "@/lib/writing-draft";
import { isWriting } from "@/lib/writing-words";
import { mediaWhy } from "@/lib/media-draft";
import { isMedia } from "@/lib/media-words";
import { ideasWhy } from "@/lib/ideas-draft";
import { isIdeas } from "@/lib/idea-words";
import { hasMoreForm, moreWhy } from "@/lib/more-draft";
import { readEml } from "@/lib/read-eml";
import { ADDRESS, MOST_NAMED, moreTrouble } from "@/lib/more-words";
import { canRetry, mimeOf } from "@/lib/uploads";
import { FileDrop } from "@/ui/file-drop";
import { Card, Field, Icon, Row, Segmented, Switch, TextArea, Tiles, Waiting, type IconName } from "@/ui/kit";
import { draft, type Draft, type DraftSubject } from "./app";
import { FromAccount } from "./from-account";
import { sceneOf, socialWhy } from "@/lib/social-draft";
import { adWhy, isSerp } from "./new-test-ad";
import { PageForm, pageOf, pageWhy } from "./new-test-types";

export { senderSite };
/** Whether readers find this type of test in an inbox. */
export const isInbox = (type: SubjectType) => Boolean(KINDS[type]?.inbox);
/** What an added .eml fills in. */
export type Prefill = { title?: string; preview?: string; fromName?: string; fromAddress?: string };
/** Reads an .eml for its subject line, sender and first words. Anything it can't read gives nothing. */
export async function prefill(bytes: Uint8Array): Promise<Prefill> {
  try {
    const e = await readEml(bytes);
    const found: Prefill = { title: e.subject, preview: e.preview, fromName: e.fromName, fromAddress: e.fromAddress };
    return Object.fromEntries(Object.entries(found).flatMap(([k, v]) => (v?.trim() ? [[k, cut(v.trim(), 200)]] : [])));
  } catch { return {}; }
}
/** The email with what an .eml found, only where nothing is typed yet; and the website from the sender when that is empty too. */
export function filled(s: DraftSubject, found: Prefill, /** The website typed so far, in a whole campaign. Null elsewhere: who sends an email doesn't say which project it belongs to. */ address: string | null): Partial<Draft> {
  const fields = { ...s.fields };
  for (const k of ["preview", "fromName", "fromAddress"] as const) if (found[k] && !fields[k]?.trim()) fields[k] = found[k];
  const site = address !== null && !address.trim() && fields.fromAddress ? senderSite(fields.fromAddress) : "";
  return { subject: { ...s, title: s.title.trim() || !found.title ? s.title : found.title, fields }, ...(site ? { address: site } : {}) };
}

/**
 * The same for the draft as it is once the .eml is read, when the person may be looking at another type: the email put aside is filled in, and
 * the address box, which is the shown form's, stays. Null when nothing was found, or when that email no longer has the file.
 */
export function filledLate(now: Draft, type: DraftSubject["type"], file: Pick<File, "name" | "size">, found: Prefill): Partial<Draft> | null {
  const own = now.subject?.type === type, s = own ? now.subject : now.others?.[type];
  if (!s?.files.some((f) => f.name === file.name && f.size === file.size) || !Object.keys(found).length) return null;
  if (own && pageOf(now)) return filled(s, found, now.campaign ? now.address : null);
  const { subject } = filled(s, found, "-");
  return own ? { subject } : { others: { ...now.others, [type]: subject } };
}

/** Why an email test can't start yet, or null. One thing at a time, in the order the form asks. */
export function emailWhy(d: Draft): string | null {
  const s = pageOf(d);
  if (!s || !isInbox(s.type)) return null;
  const from = s.fields?.fromAddress?.trim() ?? "", link = s.link?.trim() ?? "";
  const early = s.type === "productEmail" ? moreTrouble({ type: s.type, files: [], fields: s.fields ?? {} }) : null;
  if (early) return early;
  if (!s.title.trim()) return "Add the subject line.";
  if (!from) return "Type the address this email is sent from.";
  if (!ADDRESS.test(from)) return addressWhy(s.type);
  if (!s.text.trim() && !s.files.length && !link) return "Paste the email or add an .eml or .html file.";
  if (s.files.some((f) => f.refused)) return "Remove the files that can’t be used.";
  if (s.files.some((f) => f.error)) return "Try the failed uploads again, or remove them.";
  if (link && !webAddress(link)) return "Check the link to the web version.";
  // One email: pasted text, a file or a link, so nobody wonders which of two the readers get.
  if ((s.text.trim() ? 1 : 0) + s.files.length + (link ? 1 : 0) > 1) return "Add one email: an .eml or .html file, pasted text or a link.";
  if (s.files.some((f) => !f.id)) return "Wait for the files to finish uploading.";
  if (d.campaign && !webAddress(d.address)) return "Type the website this is for.";
  return null;
}
/** Why the test being prepared can't start because of its subject, or null. `people` is how many take part: an email's question for an email, an ad's for an ad, a page's for a page. */
export function subjectWhy(d: Draft, people?: number): string | null {
  const s = pageOf(d);
  return !s ? null : hasEverydayForm(s.type) ? everydayWhy(d) : isWriting(s.type) ? writingWhy(d) : isMedia(s.type) ? mediaWhy(d) : isIdeas(s.type) ? ideasWhy(d) : hasMoreForm(s.type) ? moreWhy(d, people) : isInbox(s.type) ? emailWhy(d) : isSerp(s.type) ? adWhy(d) : sceneOf(s.type) ? socialWhy(d) : hasDocForm(s.type) ? docWhy(d) : pageWhy(d);
}

type FormProps = { d: Draft; set: (part: Partial<Draft>) => void; add: (files: File[]) => void; remove: (key: string) => void; retry?: (key: string) => void };
/** The form for the type of test picked: an email's or a page's. */
export function SubjectForm(p: FormProps) {
  const s = pageOf(p.d);
  return s && isInbox(s.type) ? <EmailForm {...p} /> : <PageForm {...p} />;
}

const LIMITS = ".eml or .html, up to 10 MB";
const ACCEPT = [".eml", "message/rfc822", ".html", ".htm", "text/html"];
/** What the reader did just before, for each moment. */
const ARRIVES: Record<(typeof MOMENTS)[number], { note: string; icon: IconName }> = {
  welcome: { note: "They have just signed up", icon: "user-plus" }, receipt: { note: "They have just bought something", icon: "credit-card" }, reset: { note: "They asked for a new password", icon: "key" },
  trial: { note: "It ends in three days", icon: "calendar-clock" }, shipped: { note: "They ordered two days ago", icon: "paper-plane" }, other: { note: "Readers are told nothing first", icon: "envelope" },
};
const FORMATS = [{ id: "text", title: "Paste text" }, { id: "html", title: "Paste HTML" }] as const;
/** A field with its name above it, as forms show them. A click on the name focuses the field; screen readers hear the field's own label, once. */
const Labelled = ({ title, children }: { title: string; children: React.ReactNode }) => <label className="flex min-w-0 flex-col gap-1"><span aria-hidden="true" className="text-ui font-medium">{title}</span>{children}</label>;

/** Such as goes with an email from one person to another. */
const OWN: Partial<Record<SubjectType, { subject: string; from: string; address: string }>> = {
  application: { subject: "Such as Application for Baker", from: "Such as Ann Lee", address: "ann@example.com" }, message: { subject: "Such as About Friday", from: "Such as Ann", address: "ann@example.com" }, invitation: { subject: "Such as Ann turns forty", from: "Such as Ann and Tom", address: "ann@example.com" },
};
/** What an email test shows its readers, which website it belongs to, and the quick check. */
export function EmailForm({ d, set, add, remove, retry }: FormProps) {
  const s = pageOf(d)!, product = s.type === "productEmail", press = s.type === "pressRelease", own = OWN[s.type], mails = own ? usedFiles(s) : s.files, sentFrom = press ? "Sent from" : "From address", fields = s.fields ?? {}, html = fields.format === "html";
  const change = (part: Partial<DraftSubject>) => set({ subject: { ...s, ...part } });
  const field = (k: string, v: string) => change({ fields: { ...fields, [k]: v } });
  // The latest draft, since an .eml is read after the person may have typed more or looked at another type.
  const [reading, setReading] = useState<File[]>([]);
  const fill = async (file: File) => {
    setReading((all) => [...all, file]);
    try {
      const found = await file.arrayBuffer().then((b) => prefill(new Uint8Array(b)), (): Prefill => ({})), part = filledLate(draft.now, s.type, file, found);
      if (part) set(part);
    } finally { setReading((all) => all.filter((f) => f !== file)); }
  };
  const adding = (files: File[]) => {
    const kept = mails.filter((f) => !f.refused).length, eml = files.find((f, n) => mimeOf(f) === "message/rfc822" && refuseFile(f, kept + n, s.type, [], fields) === null);
    add(files);
    if (eml) void fill(eml);
  };
  // The website, from the sender, once the address is typed in full.
  const site = () => { const from = draft.now.subject?.fields?.fromAddress ?? ""; if (draft.now.campaign && !draft.now.address.trim() && ADDRESS.test(from.trim())) set({ address: senderSite(from) }); };
  return (
    <>
      {product && <section className="flex flex-col gap-3">
        <h2 className="text-section-title">When does it arrive?</h2>
        <Tiles<string> label="When does it arrive?" columns={3} value={fields.moment ?? ""} onChange={(moment) => set({ subject: { ...s, fields: { ...fields, moment } }, template: undefined })} options={MOMENTS.map((id) => ({ id, title: MOMENT_TITLES[id], ...ARRIVES[id] }))} />
        <div className="flex flex-col gap-1">
          <Labelled title="Your brand’s name (optional)"><Field label="Your brand’s name" placeholder="Such as Larkfield" maxLength={MOST_NAMED} value={fields.company ?? ""} onChange={(v) => field("company", v)} /></Labelled>
          <p className="text-meta text-fg-2">Readers are told who they signed up with or bought from. Without a name it is the website.</p>
        </div>
      </section>}
      <section className="flex flex-col gap-3">
        <h2 className="text-section-title">{press ? "The release" : "The email"}</h2>
        {!own && <FromAccount key={s.type} type={s.type} set={set} />}
        <Labelled title="Subject line"><Field label="Subject line" placeholder={own ? own.subject : press ? "Such as Larkfield opens its first shop in Leeds" : "Such as Our spring sale starts today"} maxLength={200} height="h-10" value={s.title} onChange={(title) => change({ title })} /></Labelled>
        {!own && <div className="flex flex-col gap-1">
          <Labelled title="Preview text (optional)"><Field label="Preview text" placeholder="Such as Three days only, everything 20% off" maxLength={200} value={fields.preview ?? ""} onChange={(v) => field("preview", v)} /></Labelled>
          <p className="text-meta text-fg-2">The words inboxes show after the subject. Leave empty to use the email’s first words.</p>
        </div>}
        <div className="grid gap-3 sm:grid-cols-2">
          <Labelled title="From name (optional)"><Field label="From name" placeholder={own?.from ?? "Such as Ann at Shop"} maxLength={200} value={fields.fromName ?? ""} onChange={(v) => field("fromName", v)} /></Labelled>
          <Labelled title={sentFrom}><Field label={sentFrom} placeholder={own?.address ?? "news@shop.com"} inputMode="email" maxLength={200} autoCapitalize="none" spellCheck={false} value={fields.fromAddress ?? ""} onChange={(v) => field("fromAddress", v)} onBlur={site} /></Labelled>
        </div>
        <div className="flex flex-col gap-2 pt-1">
          {!own && <Segmented label="What you paste" value={html ? "html" : "text"} options={[...FORMATS]} onChange={(format) => field("format", format)} />}
          <TextArea label={press ? "Paste the release" : "Paste the email"} rows={8} maxLength={100_000} spellCheck={!html} placeholder={html ? "Paste the email’s HTML, from <html> to </html>." : "Paste the email’s text, as readers would see it."} value={s.text} onChange={(text) => change({ text })} />
        </div>
        <FileDrop label="Email file" files={mails.map((f) => ({ key: f.key, name: f.name, mime: f.mime, size: f.size, progress: f.progress, done: Boolean(f.id), error: f.error, retry: Boolean(f.error && !f.refused && retry && canRetry(f.key)) }))} accept={ACCEPT} limits={LIMITS} onAdd={adding} onRemove={remove} onRetry={retry} />
        {/* A large one takes a while, so its bar is there from the start. */}
        {reading.length > 0 && <Waiting now={reading.some((f) => f.size > 1024 * 1024)} text="Reading the email’s subject line and sender" />}
        {!own && <p className="text-meta text-fg-2">{press ? "The email as you would send it to a journalist: an .eml or .html file, or pasted text." : "An .eml file gives the most checks: its headers show DKIM and List-Unsubscribe."}</p>}
        {!own && <Labelled title="Or a link to the web version"><Field label="Link to the web version" inputMode="url" placeholder="Such as shop.com/news/spring" maxLength={2000} autoCapitalize="none" spellCheck={false} value={s.link ?? ""} onChange={(link) => change({ link })} /></Labelled>}
      </section>
    </>
  );
}
