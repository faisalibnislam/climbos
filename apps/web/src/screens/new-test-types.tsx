"use client";
// The New test page's first choice, the type of test, and the form for a Page test: a title, pasted text, files and the brand's website.
// The form for newsletters and cold emails is in new-test-email.tsx, the one for search ads in new-test-ad.tsx.
// Files upload as soon as they are added (lib/uploads.ts), so Start only waits for the ones still on their way.
import { cut } from "@climbos/cloud/cut";
import { builtIn, hostOf, isDocument, isEverydayType, isMore, KINDS, linesOf, startable, webAddress, type Persona, type Run, type Setup, type SubjectType } from "@climbos/engine";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { sceneOf, socialAgain, socialStart, type SocialStart } from "@/lib/social-draft";
import { refuseFile, TYPE_TABS, typeLook } from "@/lib/test-types";
import { hasMoreForm, moreAgain, moreStart } from "@/lib/more-draft";
import { docAgain, docStart, hasDocForm } from "@/lib/doc-draft";
import { canRetry, stopUploads } from "@/lib/uploads";
import { writingAgain } from "@/lib/writing-draft";
import { isWriting } from "@/lib/writing-words";
import { mediaAgain } from "@/lib/media-draft";
import { isMedia } from "@/lib/media-words";
import { ideasAgain } from "@/lib/ideas-draft";
import { isIdeas } from "@/lib/idea-words";
import { battleAgain } from "@/lib/battle-form";
import { startIn } from "@/lib/home";
import { everydayAgain, everydayStart, hasEverydayForm, visitAgain } from "@/lib/everyday-draft";
import { usualReaders } from "@/lib/readers";
import { FileDrop } from "@/ui/file-drop";
import { Button, Card, cx, Field, Icon, Row, Switch, TextArea, tileStep } from "@/ui/kit";
import { blank, type Draft, type DraftFile, type DraftSubject, EVERYDAY } from "./app";
import { TypeSearch } from "./type-search";

export { refuseFile };
export { pickType } from "@/lib/pick-type";
export * from "@/lib/mac-says";
import { pickType } from "@/lib/pick-type";
import { macPlaysAds, macPlaysDocs, macPlaysEmails, macPlaysEveryday, macPlaysMore, macPlaysPages, macPlaysReads, macPlaysSocial, type MacInfo } from "@/lib/mac-says";

/** Whether everyone goes through it part by part: writing, video and sound, quick looks, ideas and shelves. */
export const metByPart = (type: SubjectType) => KINDS[type as Exclude<SubjectType, "website">]?.reads !== undefined;
/** Whether the Mac app plays this type of test: a website always, anything else only when it says so, and anything newer not yet. */
export function macPlays(type: SubjectType, info: MacInfo): boolean {
  if (type === "website") return true;
  if (isEverydayType(type)) return macPlaysEveryday(info);
  if (metByPart(type)) return macPlaysReads(info);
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

/** What the person opened on New test, kept while they move around the app. Null until they choose. */
export const opened: { tab: string | null; options: boolean | null; people: boolean; templates: boolean } = { tab: null, options: null, people: false, templates: false };
const WITH_CAMPAIGN = "Ads and social";
/** The tab a type is found under. The common ones stay where people see them first. */
export const tabOf = (type: SubjectType) => TYPE_TABS.find((g) => g.types.some((t) => t.id === type))!.title;
/**
 * What do you want to test? One group of types at a time, so the page's first question isn't a wall of choices. The arrow keys go through the tabs, and through the types of one tab.
 * `children` is the whole campaign, which stands with the ads, and `websites` a Competitor battle, which stands with the websites.
 */
export function TypeChooser({ value, onChange, children, websites, start = WITH_CAMPAIGN }: { /** Null when none is chosen, as while a whole campaign is shown. */ value: SubjectType | null; onChange: (t: SubjectType) => void; children?: ReactNode; websites?: ReactNode; /** The tab that opens while none is chosen. */ start?: string }) {
  const [tab, setTab] = useState(() => (opened.tab && TYPE_TABS.some((g) => g.title === opened.tab) ? opened.tab : value ? tabOf(value) : start)), id = useId();
  // Another type was chosen elsewhere, such as from an import: its tab opens.
  const [seen, setSeen] = useState(value), here = TYPE_TABS.find((g) => g.title === tab)!;
  if (value !== seen) { setSeen(value); if (value && !here.types.some((t) => t.id === value)) setTab((opened.tab = tabOf(value))); }
  const tabs = useRef(new Map<string, HTMLButtonElement | null>()), refs = useRef(new Map<SubjectType, HTMLButtonElement | null>()), all = here.types.map((t) => t.id), shown = value !== null && all.includes(value);
  const open = (title: string) => setTab((opened.tab = title));
  const turn = (by: number) => { const to = TYPE_TABS[tileStep(TYPE_TABS.findIndex((g) => g.title === tab), by, TYPE_TABS.length)]!.title; open(to); tabs.current.get(to)?.focus(); };
  const move = (by: number) => { const to = all[tileStep(shown ? all.indexOf(value) : -1, by, all.length)]!; onChange(to); refs.current.get(to)?.focus(); };
  // What the search found is chosen, and shown where it stands. The keyboard goes with it.
  const [picked, setPicked] = useState<SubjectType | null>(null), found = (t: SubjectType) => { onChange(t); if (!all.includes(t)) open(tabOf(t)); setPicked(t); };
  useEffect(() => { if (picked) { refs.current.get(picked)?.focus(); setPicked(null); } }, [picked]);
  return (
    <div className="flex flex-col gap-2.5"><TypeSearch value={value} onPick={found} battle={websites} campaign={children}>
      <div role="tablist" aria-label="Kinds of things to test" className="flex flex-wrap gap-1">
        {TYPE_TABS.map((g) => (
          <button key={g.title} ref={(e) => { tabs.current.set(g.title, e); }} type="button" role="tab" id={`${id}-${g.title}`} aria-selected={g.title === tab} aria-controls={`${id}-types`} tabIndex={g.title === tab ? 0 : -1} onClick={() => open(g.title)}
            onKeyDown={(e) => { const by = { ArrowRight: 1, ArrowLeft: -1 }[e.key]; if (by) { e.preventDefault(); turn(by); } }}
            className={cx("h-9 rounded-control px-3 font-medium", g.title === tab ? "bg-fg text-surface" : "text-fg-2 hover:bg-hover hover:text-fg")}>{g.title}</button>
        ))}
      </div>
      <div role="tabpanel" id={`${id}-types`} aria-labelledby={`${id}-${tab}`} className="flex flex-col gap-2">
        <div role="radiogroup" aria-label="Type of test" className="grid grid-cols-2 gap-2 sm:grid-cols-3">
          {here.types.map((t) => <TypeTile key={t.id} type={t.id} on={t.id === value} first={!shown && t.id === all[0]} onChange={onChange} move={move} take={(e) => { refs.current.set(t.id, e); }} />)}
        </div>
        {tab === WITH_CAMPAIGN && children}{tab === "Websites" && websites}
      </div>
    </TypeSearch></div>
  );
}

/** The page being prepared, when the form shows one. A draft with no type is a website test. */
export const pageOf = (d: Draft): DraftSubject | undefined => (d.type && d.type !== "website" && d.subject?.type === d.type ? d.subject : undefined);

/** A link that asks to compare two versions opens the Website form; whatever was typed for other types is cleared. */
export function fromLink(d: Draft, live: string, preview: string): Draft {
  if (d.subject || d.others || d.versions) stopUploads();
  return { ...d, type: "website", campaign: undefined, battling: undefined, again: undefined, subject: undefined, others: undefined, versions: undefined, kind: "versions", address: live.slice(0, 2000), other: preview.slice(0, 2000), more: [] };
}

/** The form after a test starts. Starting can take half a minute, so another type may be shown by then: the one that was started is cleared, and the one shown stays as it is. */
export function afterStart(d: Draft, started: SubjectType = d.type ?? "website"): Draft {
  // Where it played, and who answered, was chosen for that test.
  d = { ...d, place: undefined, by: undefined };
  if ((d.type ?? "website") === started) return cleared(d);
  if (started === "website") return { ...d, other: "", more: [], task: "", translated: undefined };
  const { [started as DraftSubject["type"]]: _, ...others } = d.others ?? {};
  return { ...d, subject: d.subject?.type === started ? undefined : d.subject, others: Object.keys(others).length ? others : undefined, landing: KINDS[started]?.serp ? undefined : d.landing, ...(d.versions ? { versions: d.versions.filter((v) => v.type !== started) } : {}) };
}
/** After a test of something typed it goes back to Website with that project's website kept. What was typed and uploaded for the other types stays. */
function cleared(d: Draft): Draft {
  // A watch’s link asked for one test, and a translation is one website’s.
  const reset = { project: undefined, blanks: undefined, other: "", more: [], task: "", repeat: "once" as const, watch: undefined, again: undefined };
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
const AD_ADDED = ["results", "resultsOf", "landing", "landingTitle", "landingText", "brand", "stoodIn"];

/** The draft a watch’s own page asks for in its link: the type of test and the watched website. The same draft when the link names nothing usable. */
export function fromWatch(d: Draft, q: { watch: string | null; type: string | null; site: string | null }): Draft {
  const site = webAddress(q.site ?? "");
  if (!q.watch || !site || !q.type || !startable(q.type)) return d;
  return { ...pickType(d, q.type), project: hostOf(site), address: q.site!, watch: { id: q.watch, host: hostOf(site) } };
}

type SubjectStart = Partial<Pick<SocialStart, "devices" | "mode" | "task" | "versions">> & { url: string; quick?: true; landing?: true; subject: { type: DraftSubject["type"]; title: string; text?: string; link?: string; files: string[]; fields?: Record<string, string> } };
/**
 * The parts of tests.start a test of something else adds: the brand's website, the subject, and whether it is a quick check.
 * An email is named by its subject line and sends its sender, preview text and link too. A search ad is named by its search term.
 */
export function subjectStart(d: Draft & { subject: DraftSubject }): SubjectStart {
  const s = d.subject, text = s.text.trim(), files = s.files.flatMap((f) => (f.id ? [f.id] : []));
  if (hasEverydayForm(s.type)) return everydayStart(d);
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
export function againOf(s: Setup, host: string, uuid?: string): Pick<Draft, "address" | "project" | "type" | "subject" | "translated" | "battle" | "battling"> {
  if (s.battle) return battleAgain(s);
  const visit = visitAgain(s);
  if (visit) return { ...startIn(host), ...visit };
  if (!s.subject) return { address: s.url, type: undefined, subject: undefined, ...(s.translated ? { translated: { language: s.translated.language, from: s.translated.from ?? "" } } : {}) };
  if (hasEverydayForm(s.subject.type)) return { ...startIn(host), type: s.subject.type, subject: everydayAgain(s.subject) };
  if (isWriting(s.subject.type)) return { ...startIn(host), type: s.subject.type, subject: writingAgain(s.subject) };
  if (isMedia(s.subject.type)) return { ...startIn(host), type: s.subject.type, subject: mediaAgain(s.subject) };
  if (isIdeas(s.subject.type)) return { ...startIn(host), type: s.subject.type, subject: ideasAgain(s.subject) };
  if (hasMoreForm(s.subject.type)) return { ...startIn(host), type: s.subject.type, subject: moreAgain(s.subject, uuid) };
  if (KINDS[s.subject.type]?.serp) {
    const typed = Object.fromEntries(Object.entries(s.subject.fields).filter(([k]) => !AD_ADDED.includes(k)));
    return { ...startIn(host), type: s.subject.type, subject: { type: s.subject.type, title: s.subject.title, text: "", files: [], fields: { ...typed, ...(uuid ? { resultsOf: uuid } : {}) } } };
  }
  if (sceneOf(s.subject.type)) return { ...startIn(host), type: s.subject.type, subject: socialAgain({ subject: s.subject, mode: s.mode, task: s.task }) };
  if (hasDocForm(s.subject.type)) return { ...startIn(host), type: s.subject.type, subject: docAgain(s.subject, uuid) };
  // A page's link was read into its files when it started, and the Page form has no link: its files stay as they are.
  const email = KINDS[s.subject.type]?.inbox, link = email ? s.subject.link : undefined, { brand: _brand, ...rest } = s.subject.fields, /* A product email says who it is from in a field of its own. */ fields = !email ? undefined : s.subject.type === "productEmail" ? rest : s.subject.fields;
  const files = s.subject.files.filter((f) => !email || (!f.source && !link)).map((f): DraftFile => ({ key: f.asset, id: f.asset, name: f.name, mime: f.mime, size: f.size, progress: 1 }));
  return { ...startIn(host), type: s.subject.type, subject: { type: s.subject.type, title: s.subject.fields.named === "no" ? "" : s.subject.title, text: s.subject.text ?? "", files, ...(link ? { link } : {}), ...(fields && Object.keys(fields).length ? { fields } : {}) } };
}

/** The whole draft of "Test again": the same type, content, people and settings as a test there is. */
export function againDraft(run: Pick<Run, "setup">, info: { uuid: string; host: string; relation: string | null; side: number; place: "cloud" | "mac"; filesGone?: number | null }): Draft {
  // What was deleted has to be added again.
  const s = info.filesGone && run.setup.subject ? { ...run.setup, subject: { ...run.setup.subject, files: [] } } : run.setup, landing = info.relation === "adToPage" && !info.side;
  return { ...blank(), kind: s.quick ? "quick" : "full", ownLanguage: s.ownLanguage === true, ...againOf(s, info.host, info.uuid), ...(s.subject ? { again: info.uuid } : {}), mode: s.mode, task: s.task, devices: s.devices, ...(s.remembers ? { panel: "again" } : {}), set: (s.remembers ? undefined : s.audience?.set) ?? builtIn.find((b) => b.people.some((p) => p.id === s.personas[0]?.id))?.id ?? EVERYDAY, sets: [], count: s.personas.length, /* An ad and its landing page shared one limit, half each. */ limit: landing ? Math.min(500, s.spendLimit * 2) : s.spendLimit, ...(landing ? { landing } : {}), signedIn: s.signedIn, ...(info.place === "mac" ? { place: "mac" as const } : {}), goalPage: s.goal?.page ?? "", goalText: s.goal?.text ?? "", condition: s.condition ?? "", ...(s.ready ? { ready: s.ready } : {}), ...(s.copy ? { copy: s.copy.ends ? { ends: true } : {} } : {}) };
}

const LIMITS = "PDFs and pictures (PNG, JPEG, WebP or GIF), up to 25 MB each and 10 in all";
const ACCEPT = ["application/pdf", "image/png", "image/jpeg", "image/webp", "image/gif"];

/** What a Page test shows its readers, which website it belongs to, and the quick check. */
export function PageForm({ d, set, add, remove, retry }: { d: Draft; set: (part: Partial<Draft>) => void; add: (files: File[]) => void; remove: (key: string) => void; retry?: (key: string) => void }) {
  const s = pageOf(d)!, change = (part: Partial<DraftSubject>) => set({ subject: { ...s, ...part } });
  return (
    <>
      <section className="flex flex-col gap-2">
        <h2 className="text-section-title">What readers see</h2>
        <Field label="Title" placeholder="Title (optional), such as Spring menu" maxLength={200} height="h-10" value={s.title} onChange={(title) => change({ title })} />
        <TextArea label="Paste the text" rows={8} maxLength={100_000} placeholder="Paste the text readers should see." value={s.text} onChange={(text) => change({ text })} />
        <FileDrop label="Files" files={s.files.map((f) => ({ key: f.key, name: f.name, mime: f.mime, size: f.size, progress: f.progress, done: Boolean(f.id), looking: f.looking, error: f.error, retry: Boolean(f.error && !f.refused && retry && canRetry(f.key)) }))} accept={ACCEPT} limits={LIMITS} onAdd={add} onRemove={remove} onRetry={retry} />
        <p className="text-meta text-fg-2">Paste text, add files, or both. Readers see them in this order, as one page. Start a line with # for a heading.</p>
      </section>
    </>
  );
}
