"use client";
// What the forms for social ads, posts, banners, profiles and prototypes share: the templates, the file drop, the website, the quick check and the versions.
import { KINDS, webAddress } from "@climbos/engine";
import { quickLimit } from "@/lib/doc-words";
import { LETTERS, MOST_VERSIONS, opensPage, sizeName, versionsOf, withVersion } from "@/lib/social-draft";
import { applyTemplate, templatesFor } from "@/lib/templates";
import { typeLook } from "@/lib/test-types";
import { canRetry, dropVersion, type Into } from "@/lib/uploads";
import { isWriting } from "@/lib/writing-words";
import { isMedia } from "@/lib/media-words";
import { ideasForm, isIdeas, isTyped } from "@/lib/idea-words";
import { dropPictures } from "@/lib/ideas";
import { dropMedia } from "@/lib/media";
import { dropWork } from "@/lib/works";
import { FileDrop } from "@/ui/file-drop";
import { Button, Card, cx, Field, Icon, IconButton, Pad, Row, Switch, Tiles } from "@/ui/kit";
import { draft, type Draft, type DraftFile, type DraftSubject } from "./app";
import { useState } from "react";
import { Disclosure } from "./new-test-steps";
import { opened, pageOf } from "./new-test-types";

export type FormProps = { d: Draft; set: (part: Partial<Draft>) => void; add: (files: File[], into?: Into) => void; remove: (key: string) => void; retry?: (key: string) => void };
/** Whether a form is part of a whole campaign (new-test-campaign.tsx). Such a form has no templates, website, versions or quick check of its own. */
export const inCampaign = (d: Draft) => d.campaign !== undefined;
export const PICTURES = ["image/png", "image/jpeg", "image/webp", "image/gif"], VIDEOS = ["video/mp4", "video/quicktime", ".mp4", ".mov"];
export const NO_HEIC = "Save HEIC photos as JPEG first.";

/** Changes to the subject shown. They start from the newest draft, since an upload may have moved on after the form was drawn. */
export function edits({ d, set }: Pick<FormProps, "d" | "set">) {
  const drawn = pageOf(d)!, now = () => { const s = pageOf(draft.now); return s?.type === drawn.type ? s : drawn; };
  const change = (part: Partial<DraftSubject>) => set({ subject: { ...now(), ...part } });
  /** `more` goes along in the same change, such as putting away the template mark. */
  const field = (k: string, v: string, more: Partial<Draft> = {}) => { const s = now(); set({ subject: { ...s, fields: { ...s.fields, [k]: v } }, ...more }); };
  return { change, field };
}

/** The upload rows of a form, with what the file drop shows for each. */
export function Files({ label, files, accept, limits, onAdd, remove, retry, sizes, one }: { label: string; files: DraftFile[]; accept: string[]; limits: string; onAdd: (files: File[]) => void; remove: (key: string) => void; retry?: (key: string) => void; /** Says what each banner's size is called. */ sizes?: boolean; one?: boolean }) {
  return <FileDrop label={label} one={one} accept={accept} limits={limits} onAdd={onAdd} onRemove={remove} onRetry={retry}
    files={files.map((f) => ({ key: f.key, name: f.name, mime: f.mime, size: f.size, progress: f.progress, done: Boolean(f.id), looking: f.looking, error: f.error, note: sizes && f.pixels ? sizeName(f.pixels) : f.note, retry: Boolean(f.error && !f.refused && retry && canRetry(f.key)) }))} />;
}

/** Ready-made choices of who takes part and how, in one closed row under what is tested. */
export function Templates({ d, set }: Pick<FormProps, "d" | "set">) {
  const s = pageOf(d)!, all = templatesFor(s.type), picked = all.find((t) => t.id === d.template), [open, setOpen] = useState(opened.templates);
  // A template sets who takes part, how, and the feed. The words, the files, the project and a spending limit stay.
  const start = (id: string) => {
    const t = all.find((x) => x.id === id), now = pageOf(draft.now) ? draft.now : d;
    if (t) { const { set: group, sets, count, devices, kind, limit, confirm, landing, template, subject } = applyTemplate(now, t); set({ set: group, sets, count, devices, kind, limit, confirm, landing, template, subject }); }
  };
  return !all.length || inCampaign(d) ? null : (
    <section aria-label="Templates" className="flex flex-col gap-2">
      <Disclosure title="Start from a template" note={picked ? `Chosen: ${picked.title}` : "Sets who takes part and how. What you added stays."} open={open} onToggle={() => setOpen((opened.templates = !open))} />
      {open && <Tiles<string> label="Start from a template" value={picked?.id ?? ""} onChange={start} options={all.map((t) => ({ id: t.id, title: t.title, note: t.note, icon: t.quick ? "bolt" : typeLook(s.type).icon }))} />}
    </section>
  );
}

/** The address an ad or a set of banners opens. It fills in the website while that is empty. */
export function OpensField({ d, set, title }: Pick<FormProps, "d" | "set"> & { title: string }) {
  const { field } = edits({ d, set }), value = pageOf(d)!.fields?.finalUrl ?? "";
  const site = () => { const opens = webAddress(value); if (opens && d.campaign && !d.address.trim()) set({ address: new URL(opens).origin }); };
  return <Field label={title} inputMode="url" placeholder="Such as shop.com/offers" maxLength={2000} autoCapitalize="none" spellCheck={false} value={value} onChange={(v) => field("finalUrl", v)} onBlur={site} />;
}

export function Website({ d, set, note }: Pick<FormProps, "d" | "set"> & { /** Said until an address is typed. */ note: string }) {
  return inCampaign(d) ? null : (
    <section className="flex flex-col gap-2">
      <h2 className="text-section-title">Which website is this for?</h2>
      <div className="relative"><Icon name="globe" size={15} className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-fg-3" /><Field label="Which website is this for?" inputMode="url" placeholder="example.com" height="h-11" className="!pl-10 text-[15px]" value={d.address} onChange={(address) => set({ address })} autoCapitalize="none" spellCheck={false} /></div>
      <p className="text-meta text-fg-2">{webAddress(d.address) ? "The report is kept with this website’s other tests." : note}{!webAddress(d.address) && opensPage(pageOf(d)!.type) ? " Its address must be on this website." : ""}</p>
    </section>
  );
}

/** How thorough a test of something typed is. An AI answer and a support test are always whole, and so is whatever is only counted. */
export const canBeQuick = (type: string) => type !== "aiAnswer" && type !== "support" && !isIdeas(type);
export function HowThorough({ d, set }: Pick<FormProps, "d" | "set">) {
  const s = pageOf(d)!, { readers } = KINDS[s.type]!;
  return (
    <section data-at="thorough" className="flex flex-col gap-2"><h2 className="text-section-title">How thorough?</h2>
      <Tiles<"full" | "quick"> label="How thorough?" value={d.kind === "quick" ? "quick" : "full"} onChange={(kind) => set({ kind, limit: null })} options={[
        { id: "full", title: "Full test", note: isWriting(s.type) || isMedia(s.type) ? "A graded report on where people stay and where they stop" : "A graded report with problems and replays", icon: "users" },
        { id: "quick", title: "Quick check", note: isWriting(s.type) || isMedia(s.type) ? `Three ${readers} and a one-page answer` : `Three ${readers} and a one-page answer, usually ${quickLimit(s.type, s.fields?.form) > 6 ? "a few hundred credits" : "under 200 credits"}`, icon: "bolt" }]} />
    </section>
  );
}

/** Up to two more versions, each with its own text and files. `children` draws one version's fields. */
export function Versions({ d, set, note, children }: Pick<FormProps, "d" | "set"> & { note: string; children: (v: DraftSubject, n: number, change: (part: Partial<DraftSubject>) => void) => React.ReactNode }) {
  const type = pageOf(d)!.type, more = versionsOf(d);
  const latest = () => (pageOf(draft.now)?.type === type ? draft.now : d);
  // A copy of the first one, so only what differs has to change. Files still on their way stay with the first.
  const add = () => {
    if (isWriting(type)) { const now = latest(), s = pageOf(now)!; return set({ versions: [...(now.versions ?? []), { type, title: s.title, text: "", files: [], fields: s.fields?.line ? { line: s.fields.line } : {} }], place: "cloud" }); }
    // What is said about it is the same until it is changed. The file, or the link, is what differs.
    if (isMedia(type)) { const now = latest(), s = pageOf(now)!, { line, artist, show, book, brand } = s.fields ?? {}; return set({ versions: [...(now.versions ?? []), { type, title: s.title, text: "", files: [], fields: Object.fromEntries(Object.entries({ line, artist, show, book, brand }).filter((x): x is [string, string] => Boolean(x[1]))) }], place: "cloud" }); }
    // A package keeps its name and price: only what differs is typed. A look or an idea is something else each time.
    if (isIdeas(type)) { const now = latest(), s = pageOf(now)!, { price, line } = s.fields ?? {}; return set({ versions: [...(now.versions ?? []), { type, title: type === "look" ? "" : s.title, text: type === "look" && isTyped(ideasForm(s)) ? "" : s.text, files: [], fields: type === "shelf" ? Object.fromEntries(Object.entries({ price, line }).filter((x): x is [string, string] => Boolean(x[1]))) : {} }], place: "cloud" }); }
    const now = latest(), s = pageOf(now)!, { headline = "", button = "", captions = "", speech = "" } = s.fields ?? {};
    const files = s.files.filter((f) => f.id).map((f) => ({ ...f, key: `${f.key}-${LETTERS[more.length + 1]}-${Math.random().toString(36).slice(2)}` }));
    set({ versions: [...(now.versions ?? []), { type, /* A video’s title is part of what is compared, and the video itself is shared. */ title: type === "youtube" ? s.title : "", text: s.text, files: type === "youtube" ? files.filter((f) => !f.mime.startsWith("video/")) : files, fields: { headline, button, captions, speech } }], place: "cloud" });
  };
  return inCampaign(d) ? null : (
    <Card title="Compare versions" note={more.length > 0 && "Compared on climbOS servers, with one group and without Confirm findings."}>
      {more.map((v, n) => (
        <Pad key={n} className="flex flex-col gap-4">
          <div className="flex items-center justify-between gap-3"><h3 className="font-medium">Version {LETTERS[n + 1]}</h3><IconButton name="xmark" kind="ghost" title={`Remove version ${LETTERS[n + 1]}`} className="!h-7 !w-7" onClick={() => { dropWork(v.work); dropMedia(v.work); dropPictures(v.work); dropVersion(n); }} /></div>
          {children(v, n, (part) => set({ versions: withVersion(latest(), type, n, (x) => ({ ...x, ...part, ...(part.fields ? { fields: { ...x.fields, ...part.fields } } : {}) })) }))}
        </Pad>
      ))}
      <Row title={more.length ? `${more.length + 1} versions, up to ${MOST_VERSIONS}` : "Test another version beside this one"} note={note}>{more.length + 1 < MOST_VERSIONS && <Button icon="plus" onClick={add}>Add a version</Button>}</Row>
    </Card>
  );
}
/** A text's length beside how much of it is shown or allowed. */
export const Count = ({ n, of, over }: { n: number; of: number; over?: boolean }) => <span className={cx("shrink-0 text-meta tabular-nums", over ? "font-medium text-red" : "text-fg-2")}>{n.toLocaleString("en-US")}/{of.toLocaleString("en-US")}</span>;
