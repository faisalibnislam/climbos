"use client";
// The New test page's first choice, the type of test, and the form for a Page test: a title, pasted text, files and the brand's website.
// The form for newsletters and cold emails is in new-test-email.tsx, the one for search ads in new-test-ad.tsx.
// Files upload as soon as they are added (lib/uploads.ts), so Start only waits for the ones still on their way.
import { cut } from "@climbos/cloud/cut";
import { builtIn, hostOf, isDocument, isMore, KINDS, linesOf, startable, webAddress, type Persona, type Run, type Setup, type SubjectType } from "@climbos/engine";
import { useRef, useState, type ReactNode } from "react";
import { sceneOf, socialAgain, socialStart, type SocialStart } from "@/lib/social-draft";
import { refuseFile, TYPE_GROUPS, typeLook } from "@/lib/test-types";
import { hasMoreForm, moreAgain, moreStart } from "@/lib/more-draft";
import { docAgain, docStart, hasDocForm } from "@/lib/doc-draft";
import { canRetry, stopUploads } from "@/lib/uploads";
import { FileDrop } from "@/ui/file-drop";
import { Button, Card, cx, Field, Icon, Row, Switch, TextArea, tileStep } from "@/ui/kit";
import { blank, type Draft, type DraftFile, type DraftSubject, EVERYDAY } from "./app";

export { refuseFile };

/**
 * What the Mac app says of itself. `pages` is set only by builds whose helper plays Page tests, `emails` by those that play newsletters
 * and cold emails, `ads` by those that play search ads, `social` by those that play social ads, posts, banners, profiles and prototypes, `docs` by those that play the document tests,
 * `more` by those that play sequences, product emails, app listings, videos, AI answers, brand voices, support replies and translated pages,
 * `screenReader` by those that play people who use a screen reader, `confirm` by those that play the second group that confirms findings.
 */
export type MacInfo = { version?: string; pages?: boolean; emails?: boolean; ads?: boolean; social?: boolean; docs?: boolean; more?: boolean; screenReader?: boolean; confirm?: boolean; panels?: boolean } | null | undefined;
/** Whether the Mac app plays Page tests, on this Mac or with a chat app. Only its own word counts: missing, older or still asking is no. */
export const macPlaysPages = (info: MacInfo) => info?.pages === true;
/** Whether the Mac app plays newsletter and cold email tests, in the same way. */
export const macPlaysEmails = (info: MacInfo) => info?.emails === true;
/** Whether the Mac app plays search ad tests, in the same way. */
export const macPlaysAds = (info: MacInfo) => info?.ads === true;
/** Whether the Mac app plays social ad, social post, banner, profile and prototype tests, in the same way. */
export const macPlaysSocial = (info: MacInfo) => info?.social === true;
/** Whether the Mac app plays deck, proposal, one-pager, press release and job post tests, in the same way. */
export const macPlaysDocs = (info: MacInfo) => info?.docs === true;
/** Whether the Mac app plays the types of phase 6 and translated pages, in the same way. */
export const macPlaysMore = (info: MacInfo) => info?.more === true;
/** Why the Mac app can't play these people, or null: an older one shows someone who uses a screen reader the page as a picture. */
export const macUnheard = (info: MacInfo, people: Persona[]) => (info?.screenReader !== true && people.some((p) => p.need === "screenReader") ? "Update the climbOS app to play people who use a screen reader here." : null);
/** What the Mac app said it plays, as every way to start a test on it passes on. The server refuses what is missing. */
export const macSays = (info: MacInfo) => ({ macPages: macPlaysPages(info), macEmails: macPlaysEmails(info), macAds: macPlaysAds(info), macSocial: macPlaysSocial(info), macDocs: macPlaysDocs(info), macScreenReader: info?.screenReader === true, ...(macPlaysMore(info) ? { macMore: true } : {}) });
/** Whether the Mac app plays the second group that confirms a test's findings. 1.7.2 and older ignore it. */
export const macPlaysConfirm = (info: MacInfo) => info?.confirm === true;
/** Whether the Mac app said its helper plays panel tests. */
export const macPlaysPanels = (info: MacInfo) => info?.panels === true;
/** Whether Confirm findings is offered: on climbOS servers always, on This Mac only when the Mac app says it plays it. */
export const offersConfirm = (here: boolean, info: MacInfo) => !here || macPlaysConfirm(info);
/** Whether the Mac app plays this type of test: a website always, anything else only when it says so, and anything newer not yet. */
export function macPlays(type: SubjectType, info: MacInfo): boolean {
  if (type === "website") return true;
  if (type === "page") return macPlaysPages(info);
  // Before the scenes and the inbox: these and a document have one of those too.
  if (isMore(type)) return macPlaysMore(info);
  if (isDocument(type)) return macPlaysDocs(info);
  if (KINDS[type]?.serp) return macPlaysAds(info);
  if (sceneOf(type)) return macPlaysSocial(info);
  return KINDS[type]?.inbox ? macPlaysEmails(info) : false;
}
/** Whether This Mac and the chat app are offered for this type of test. */
export const offersMac = (type: SubjectType, info: MacInfo) => macPlays(type, info);
/** A test of anything but a website waits in the Mac app until the app has said what it plays. In a browser `info` is null at once. */
export const waitsForMac = (type: SubjectType, info: MacInfo) => type !== "website" && info === undefined;

function TypeTile({ type, on, first, onChange, move, take }: { type: SubjectType; on: boolean; /** None is chosen, so the keyboard starts here. */ first: boolean; onChange: (t: SubjectType) => void; move: (by: number) => void; take: (e: HTMLButtonElement | null) => void }) {
  const t = typeLook(type);
  return (
    <button ref={take} type="button" role="radio" aria-checked={on} tabIndex={on || first ? 0 : -1} onClick={() => onChange(type)}
      onKeyDown={(e) => { const by = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1 }[e.key]; if (by) { e.preventDefault(); move(by); } }}
      className={cx("flex min-w-0 items-start gap-2.5 rounded-card border px-3 py-2 text-left transition-[border-color,background-color,box-shadow] duration-150", on ? "border-leaf bg-lime-soft/40 shadow-[0_0_0_1px_var(--leaf)]" : "border-line-2 bg-surface hover:border-line-3 hover:bg-surface-2")}>
      <Icon name={t.icon} size={14} className={cx("mt-[3px]", on ? "text-sage" : "text-fg-2")} />
      <span className="min-w-0"><span className="block font-medium text-fg">{t.title}</span><span className="block text-meta text-fg-2">{t.short ?? t.note}</span></span>
    </button>
  );
}

/** Every type in groups, each group a row with its name beside it. One radio group: the arrow keys go through all of them. */
export function TypePicker({ value, onChange }: { /** Null when none is chosen, as while a whole campaign is shown. */ value: SubjectType | null; onChange: (t: SubjectType) => void }) {
  const refs = useRef(new Map<SubjectType, HTMLButtonElement | null>()), all = TYPE_GROUPS.flatMap((g) => g.types.map((t) => t.id));
  const move = (by: number) => { const to = all[tileStep(value ? all.indexOf(value) : -1, by, all.length)]!; onChange(to); refs.current.get(to)?.focus(); };
  return (
    <div role="radiogroup" aria-label="Type of test" className="flex flex-col gap-3 sm:gap-2">
      {TYPE_GROUPS.map((g) => (
        <div key={g.title} role="group" aria-label={g.title} className="flex flex-col gap-1.5 sm:flex-row sm:gap-3">
          <p aria-hidden className="shrink-0 text-meta text-fg-2 sm:w-20 sm:pt-2.5">{g.title}</p>
          <div className="grid min-w-0 flex-1 grid-cols-2 gap-2 sm:grid-cols-3">
            {g.types.map((t) => {
              const on = t.id === value;
              return (
                <TypeTile key={t.id} type={t.id} on={on} first={!value && t.id === all[0]} onChange={onChange} move={move} take={(e) => { refs.current.set(t.id, e); }} />
              );
            })}
          </div>
        </div>
      ))}
    </div>
  );
}

/** What the person opened on New test, kept while they move around the app. Null until they choose. */
export const opened: { types: boolean; options: boolean | null; people: boolean } = { types: false, options: null, people: false };
/** What most people test. The rest are one click away. */
export const COMMON: readonly SubjectType[] = ["website", "page", "newsletter", "searchAd", "socialAd", "deck"];
/** The common types with the one in use, so the form's first question isn't a wall of choices. `children` is what comes after all of them. */
export function TypeChooser({ value, onChange, children }: { value: SubjectType | null; onChange: (t: SubjectType) => void; children?: ReactNode }) {
  const [all, setAll] = useState(opened.types), refs = useRef(new Map<SubjectType, HTMLButtonElement | null>());
  const few = value && !COMMON.includes(value) ? [value, ...COMMON.slice(0, 5)] : COMMON, count = TYPE_GROUPS.reduce((n, g) => n + g.types.length, 0);
  const move = (by: number) => { const to = few[tileStep(value ? few.indexOf(value) : -1, by, few.length)]!; onChange(to); refs.current.get(to)?.focus(); };
  const more = <Button size="small" kind="ghost" type="button" className="self-start" aria-expanded={all} onClick={() => setAll((opened.types = !all))}>{all ? "Show fewer types" : `Show all ${count} types`}</Button>;
  if (all) return <><TypePicker value={value} onChange={onChange} />{children}{more}</>;
  return (
    <>
      <div role="radiogroup" aria-label="Type of test" className="grid grid-cols-2 gap-2 sm:grid-cols-3">
        {few.map((id) => <TypeTile key={id} type={id} on={id === value} first={!value && id === few[0]} onChange={onChange} move={move} take={(e) => { refs.current.set(id, e); }} />)}
      </div>
      {!value && children}
      {more}
    </>
  );
}

/** The page being prepared, when the form shows one. A draft with no type is a website test. */
export const pageOf = (d: Draft): DraftSubject | undefined => (d.type && d.type !== "website" && d.subject?.type === d.type ? d.subject : undefined);

/** The draft with another type of test. Each type keeps what was typed for it while the person looks at the others and comes back. */
export function pickType(d: Draft, type: SubjectType): Draft {
  if (type === "website") return { ...d, type: "website", campaign: undefined, again: undefined };
  const id = type as DraftSubject["type"], kept = d.subject && d.subject.type !== id ? { ...d.others, [d.subject.type]: d.subject } : { ...d.others };
  const subject: DraftSubject = d.subject?.type === id ? d.subject : (kept[id] ?? { type: id, title: "", text: "", files: [] });
  delete kept[id];
  // Three people are too few for the exchanges of a support test, and an AI answer test has no quick check to switch off.
  const whole = id === "aiAnswer" || id === "support";
  // Only a website can be compared with another, or visited signed in.
  return { ...d, campaign: undefined, type, subject, again: d.type === type ? d.again : undefined, others: Object.keys(kept).length ? kept : undefined, kind: whole || d.kind === "competitor" || d.kind === "versions" ? "full" : d.kind, signedIn: false };
}

/** A link that asks to compare two versions opens the Website form; whatever was typed for other types is cleared. */
export function fromLink(d: Draft, live: string, preview: string): Draft {
  if (d.subject || d.others || d.versions) stopUploads();
  return { ...d, type: "website", campaign: undefined, again: undefined, subject: undefined, others: undefined, versions: undefined, kind: "versions", address: live.slice(0, 2000), other: preview.slice(0, 2000), more: [] };
}

/** The form after a test starts. Starting can take half a minute, so another type may be shown by then: the one that was started is cleared, and the one shown stays as it is. */
export function afterStart(d: Draft, started: SubjectType = d.type ?? "website"): Draft {
  if ((d.type ?? "website") === started) return cleared(d);
  if (started === "website") return { ...d, other: "", more: [], task: "", translated: undefined };
  const { [started as DraftSubject["type"]]: _, ...others } = d.others ?? {};
  return { ...d, subject: d.subject?.type === started ? undefined : d.subject, others: Object.keys(others).length ? others : undefined, landing: KINDS[started]?.serp ? undefined : d.landing, ...(d.versions ? { versions: d.versions.filter((v) => v.type !== started) } : {}) };
}
/** After a test of something typed it goes back to Website with that project's website kept. What was typed and uploaded for the other types stays. */
function cleared(d: Draft): Draft {
  // A watch’s link asked for one test, and a translation is one website’s.
  const reset = { other: "", more: [], task: "", repeat: "once" as const, watch: undefined, again: undefined };
  const started = pageOf(d);
  // The landing page choice is the search ad's. Added versions go with the test they were for.
  const versions = started && d.versions?.filter((v) => v.type !== started.type);
  return started ? { ...d, ...reset, type: "website", subject: undefined, landing: KINDS[started.type]?.serp ? undefined : d.landing, ...(d.versions ? { versions } : {}) } : { ...d, ...reset, address: "", translated: undefined };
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
const titleOf = (s: DraftSubject) => cut(s.title.trim() || s.files[0]?.name || s.text.trim().split("\n")[0]!.trim() || typeLook(s.type).title, 200);
/** An email's other parts as typed, without blanks. Pasted text says whether it is plain text or HTML. */
function fieldsOf(s: DraftSubject, text: string): Record<string, string> {
  const kept = Object.entries(s.fields ?? {}).flatMap(([k, v]) => (k === "format" || !v.trim() ? [] : [[k, v.trim()] as const]));
  return { ...Object.fromEntries(kept), ...(text ? { format: s.fields?.format === "html" ? "html" : "text" } : {}) };
}
/** A search ad's parts as typed, without blanks; a list is sent as clean lines. */
const AD_LISTS = ["headlines", "descriptions", "sitelinks"];
const adFieldsOf = (s: DraftSubject): Record<string, string> => Object.fromEntries(Object.entries(s.fields ?? {}).map(([k, v]) => [k, AD_LISTS.includes(k) ? linesOf(v).join("\n") : v.trim()] as const).filter(([, v]) => v));
/** What climbOS added to a search ad when it started. The person typed the rest. */
const AD_ADDED = ["results", "resultsOf", "landing", "landingTitle", "landingText", "brand"];

/** The draft a watch’s own page asks for in its link: the type of test and the watched website. The same draft when the link names nothing usable. */
export function fromWatch(d: Draft, q: { watch: string | null; type: string | null; site: string | null }): Draft {
  const site = webAddress(q.site ?? "");
  if (!q.watch || !site || !q.type || !startable(q.type)) return d;
  return { ...pickType(d, q.type), address: q.site!, watch: { id: q.watch, host: hostOf(site) } };
}

type SubjectStart = Partial<Pick<SocialStart, "devices" | "mode" | "task" | "versions">> & { url: string; quick?: true; landing?: true; subject: { type: DraftSubject["type"]; title: string; text?: string; link?: string; files: string[]; fields?: Record<string, string> } };
/**
 * The parts of tests.start a test of something else adds: the brand's website, the subject, and whether it is a quick check.
 * An email is named by its subject line and sends its sender, preview text and link too. A search ad is named by its search term.
 */
export function subjectStart(d: Draft & { subject: DraftSubject }): SubjectStart {
  const s = d.subject, text = s.text.trim(), files = s.files.flatMap((f) => (f.id ? [f.id] : []));
  if (hasMoreForm(s.type)) return moreStart(d);
  if (KINDS[s.type]?.inbox) {
    const typed = s.link?.trim(), link = typed && (webAddress(typed) ?? typed);
    return { url: d.address, quick: d.kind === "quick" || undefined, subject: { type: s.type, title: cut(s.title.trim(), 200), ...(text ? { text } : {}), ...(link ? { link } : {}), files, fields: fieldsOf(s, text) } };
  }
  if (sceneOf(s.type)) return socialStart(d);
  if (hasDocForm(s.type)) return docStart(d);
  if (KINDS[s.type]?.serp) return { url: d.address, quick: d.kind === "quick" || undefined, landing: d.landing || undefined, subject: { type: s.type, title: cut(s.title.trim(), 200), files: [], fields: adFieldsOf(s) } };
  return { url: d.address, quick: d.kind === "quick" || undefined, subject: { type: s.type, title: titleOf(s), ...(text ? { text } : {}), files, /* A name nobody typed only names the test. Readers never see it. */ ...(s.title.trim() ? {} : { fields: { named: "no" } }) } };
}

/**
 * "Test again": the website, or the subject with its files and the brand's website. An email keeps its fields and link;
 * pictures fetched from it are left out, and so is the page its link was read from: both are fetched anew when it starts.
 * A search ad keeps what was typed and names the earlier test (`uuid`), so searchers meet it among the same other results.
 */
export function againOf(s: Setup, host: string, uuid?: string): Pick<Draft, "address" | "type" | "subject" | "translated"> {
  if (!s.subject) return { address: s.url, type: undefined, subject: undefined, ...(s.translated ? { translated: { language: s.translated.language, from: s.translated.from ?? "" } } : {}) };
  if (hasMoreForm(s.subject.type)) return { address: `https://${host}`, type: s.subject.type, subject: moreAgain(s.subject, uuid) };
  if (KINDS[s.subject.type]?.serp) {
    const typed = Object.fromEntries(Object.entries(s.subject.fields).filter(([k]) => !AD_ADDED.includes(k)));
    return { address: `https://${host}`, type: s.subject.type, subject: { type: s.subject.type, title: s.subject.title, text: "", files: [], fields: { ...typed, ...(uuid ? { resultsOf: uuid } : {}) } } };
  }
  if (sceneOf(s.subject.type)) return { address: `https://${host}`, type: s.subject.type, subject: socialAgain({ subject: s.subject, mode: s.mode, task: s.task }) };
  if (hasDocForm(s.subject.type)) return { address: `https://${host}`, type: s.subject.type, subject: docAgain(s.subject, uuid) };
  // A page's link was read into its files when it started, and the Page form has no link: its files stay as they are.
  const email = KINDS[s.subject.type]?.inbox, link = email ? s.subject.link : undefined, { brand: _brand, ...rest } = s.subject.fields, /* A product email says who it is from in a field of its own. */ fields = !email ? undefined : s.subject.type === "productEmail" ? rest : s.subject.fields;
  const files = s.subject.files.filter((f) => !email || (!f.source && !link)).map((f): DraftFile => ({ key: f.asset, id: f.asset, name: f.name, mime: f.mime, size: f.size, progress: 1 }));
  return { address: `https://${host}`, type: s.subject.type, subject: { type: s.subject.type, title: s.subject.fields.named === "no" ? "" : s.subject.title, text: s.subject.text ?? "", files, ...(link ? { link } : {}), ...(fields && Object.keys(fields).length ? { fields } : {}) } };
}

/** The whole draft of "Test again": the same type, content, people and settings as a test there is. */
export function againDraft(run: Pick<Run, "setup">, info: { uuid: string; host: string; relation: string | null; side: number; place: "cloud" | "mac" }): Draft {
  const s = run.setup, landing = info.relation === "adToPage" && !info.side;
  return { ...blank(), kind: s.quick ? "quick" : "full", ownLanguage: s.ownLanguage === true, ...againOf(s, info.host, info.uuid), ...(s.subject ? { again: info.uuid } : {}), mode: s.mode, task: s.task, devices: s.devices, ...(s.remembers ? { panel: "again" } : {}), set: (s.remembers ? undefined : s.audience?.set) ?? builtIn.find((b) => b.people.some((p) => p.id === s.personas[0]?.id))?.id ?? EVERYDAY, sets: [], count: s.personas.length, /* An ad and its landing page shared one limit, half each. */ limit: landing ? Math.min(500, s.spendLimit * 2) : s.spendLimit, ...(landing ? { landing } : {}), signedIn: s.signedIn, place: info.place, goalPage: s.goal?.page ?? "", goalText: s.goal?.text ?? "", condition: s.condition ?? "" };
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
        <TextArea label="Paste the text" rows={8} maxLength={100_000} placeholder="Paste the text readers should see." value={s.text} onChange={(text) => change({ text })} />
        <FileDrop label="Files" files={s.files.map((f) => ({ key: f.key, name: f.name, mime: f.mime, size: f.size, progress: f.progress, done: Boolean(f.id), looking: f.looking, error: f.error, retry: Boolean(f.error && !f.refused && retry && canRetry(f.key)) }))} accept={ACCEPT} limits={LIMITS} onAdd={add} onRemove={remove} onRetry={retry} />
        <p className="text-meta text-fg-2">Paste text, add files, or both. Readers see them in this order, as one page. Start a line with # for a heading.</p>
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
