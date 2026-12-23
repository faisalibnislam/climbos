"use client";
// The New test form for a search ad: the search, the ad's words with a counter for each line, the website it is for, and whether
// the people who click go on to its landing page. Lengths are counted by the engine's own rule, so the form and the free checks agree.
import { AD_LIMITS, adLength, hostOf, KINDS, linesOf, webAddress, type SubjectType } from "@climbos/engine";
import { charCount, oneLine } from "@/lib/subject-lines";
import { applyTemplate, templatesFor } from "@/lib/templates";
import { Card, cx, Field, Icon, Notice, Row, Switch, TextArea, Tiles, Waiting } from "@/ui/kit";
import { draft, type Draft, type DraftSubject } from "./app";
import { FromAccount } from "./from-account";
import { inCampaign } from "./new-test-parts";
import { pageOf } from "./new-test-types";

/** Whether people meet this type of test on a results page. */
export const isSerp = (type: SubjectType) => Boolean(KINDS[type]?.serp);
/** Whether the people who click go on to the landing page. `here`: This Mac or a chat app plays the ad, and then they can't. */
export const testsLanding = (d: Draft, here: boolean) => { const s = pageOf(d); return Boolean(s && isSerp(s.type) && d.landing && !here); };
/** Past this, a paste went wrong and the server refuses it (ad-start.ts). Anything shorter is tested, and the free checks say what Google allows. */
const TOO_LONG = { headline: 90, description: 180 } as const;
/** The longest search term the form takes. A longer one is kept as pasted, and Start says why it waits. */
const MOST_TERM = 80;

/** Why a search ad test can't start yet, or null: the server's own sentences (`checkedAd`) that need no network, in the same order, and the form's own limit on the search term. */
export function adWhy(d: Draft): string | null {
  const s = pageOf(d);
  if (!s || !isSerp(s.type)) return null;
  const list = (name: string) => linesOf(s.fields?.[name] ?? ""), headlines = list("headlines"), descriptions = list("descriptions");
  const term = charCount(oneLine(s.title));
  if (!term) return "Type the search term.";
  if (term > MOST_TERM) return `Keep the search term to ${MOST_TERM} characters. It has ${term}.`;
  if (headlines.length < AD_LIMITS.headlines[0]) return `Add at least ${AD_LIMITS.headlines[0]} headlines, one per line.`;
  if (headlines.length > AD_LIMITS.headlines[1]) return `An ad can have at most ${AD_LIMITS.headlines[1]} headlines.`;
  if (descriptions.length < AD_LIMITS.descriptions[0]) return `Add at least ${AD_LIMITS.descriptions[0]} descriptions, one per line.`;
  if (descriptions.length > AD_LIMITS.descriptions[1]) return `An ad can have at most ${AD_LIMITS.descriptions[1]} descriptions.`;
  if (list("sitelinks").length > AD_LIMITS.sitelinks) return `An ad can have at most ${AD_LIMITS.sitelinks} sitelinks.`;
  for (const [name, all, part] of [["Headline", headlines, "headline"], ["Description", descriptions, "description"]] as const) {
    const n = all.findIndex((t) => adLength(t) > TOO_LONG[part]);
    if (n >= 0) return `${name} ${n + 1} is over ${TOO_LONG[part]} characters. Google allows ${AD_LIMITS[part]}.`;
  }
  const opens = webAddress(s.fields?.finalUrl ?? ""), site = webAddress(d.address);
  if (!opens) return "Type the address the ad opens.";
  if (!site) return "Type the website this is for.";
  const brand = hostOf(site), host = hostOf(opens);
  return host === brand || host.endsWith(`.${brand}`) ? null : `The ad’s address must be on ${brand} or one of its subdomains.`;
}

/** A field with its name above it. A click on the name focuses the field; screen readers hear the field's own label, once. */
export const Labelled = ({ title, count, children }: { title: string; count?: React.ReactNode; children: React.ReactNode }) => (
  <label className="flex min-w-0 flex-col gap-1"><span aria-hidden="true" className="flex items-baseline justify-between gap-3"><span className="text-ui font-medium">{title}</span>{count}</span>{children}</label>
);
/** How long a text is, as Google counts it, next to how long it may be. */
const Count = ({ text, limit, measure = adLength }: { text: string; limit: number; measure?: (t: string) => number }) => { const n = measure(text); return <span className={cx("shrink-0 text-meta tabular-nums", n > limit ? "font-medium text-red" : "text-fg-2")}>{n}/{limit}</span>; };
/** A one-line field with its length once something is typed. It is never cut off: the free checks say what is too long. */
function Counted({ title, label = title, value, limit, onChange, placeholder }: { title: string; label?: string; value: string; limit: number; onChange: (v: string) => void; placeholder?: string }) {
  const text = oneLine(value);
  return <Labelled title={title} count={text && <Count text={text} limit={limit} />}><Field label={label} placeholder={placeholder} maxLength={200} value={value} onChange={onChange} /></Labelled>;
}

/** One item per line, however the list was pasted. The box keeps what was typed; under it each item shows how long it is, and how many there are. */
export function LinesField({ label, value, onChange, limit, most, note, title = label, rows = 4, placeholder, measure }: { label: string; value: string; onChange: (v: string) => void; limit: number; most: number; note?: string; title?: string; rows?: number; placeholder?: string; /** How a line is measured, when it isn’t as Google does. */ measure?: (t: string) => number }) {
  const lines = linesOf(value), shown = lines.slice(0, most + 5);
  return (
    <div className="flex flex-col gap-1.5">
      <Labelled title={title}><TextArea label={label} rows={rows} placeholder={placeholder} value={value} onChange={onChange} /></Labelled>
      <div className="flex items-baseline justify-between gap-4 text-meta text-fg-2"><p className="min-w-0">{note}</p><span className={cx("shrink-0 tabular-nums", lines.length > most && "font-medium text-red")}>{lines.length} of {most}</span></div>
      {shown.length > 0 && <ol aria-label={`Length of each line in ${label}`} className="flex flex-col gap-0.5">
        {shown.map((text, n) => <li key={n} className="flex items-baseline justify-between gap-4 text-meta"><span dir="auto" className="min-w-0 truncate text-fg-2">{text}</span><Count text={text} limit={limit} measure={measure} /></li>)}
      </ol>}
      {lines.length > shown.length && <p className="text-meta text-fg-2">And {lines.length - shown.length} more</p>}
    </div>
  );
}

/** A start on its way, with what is happening, or why it was refused. */
export function StartState({ busy, error, chat, doing, className }: { busy: boolean; error: string | null; /** A chat app plays the test, so nothing is written first. */ chat: boolean; /** What is happening, when it isn’t a results page being written. */ doing?: string; className?: string }) {
  if (busy) return <Waiting className={className} text={doing ? doing : chat ? "Starting the test" : "Writing the results page. This can take half a minute."} />;
  return error ? <div className={className}><Notice text={error} /></div> : null;
}

/** What a search ad test shows its searchers, which website it belongs to, the landing page test and the quick check. */
export function AdForm({ d, set, here = false, chat = false, landing }: { d: Draft; set: (part: Partial<Draft>) => void; /** This Mac or a chat app plays it. */ here?: boolean; /** It is a chat app that plays it. */ chat?: boolean; /** Whether starting now also tests the landing page (`testsLanding`). */ landing: boolean }) {
  const s = pageOf(d)!, fields = s.fields ?? {}, url = webAddress(d.address), /* A whole campaign has one website, and no template, landing page switch or quick check. */ part = inCampaign(d);
  const change = (part: Partial<DraftSubject>) => set({ subject: { ...s, ...part } }), field = (k: string) => (v: string) => change({ fields: { ...fields, [k]: v } });
  // Asked for, by hand or by a template, but This Mac is chosen: say what to do about it.
  const landingNote = d.landing && !landing ? (here ? `To test the landing page too, choose ${chat ? "climbOS" : "climbOS servers"} under When and where in step 3.` : "Turn this on to use climbOS servers and one group.") : "Optional. After the ad test, only the people who clicked go on to the page. Runs on climbOS servers.";
  // The website, from the address the ad opens, once that is typed in full.
  const site = () => { const opens = webAddress(draft.now.subject?.fields?.finalUrl ?? ""); if (opens && !draft.now.address.trim()) set({ address: `https://${hostOf(opens)}` }); };
  const templates = templatesFor(s.type), picked = templates.find((t) => t.id === d.template);
  // A template only sets who searches and how; the ad and the website stay as typed.
  const start = (id: string) => { const t = templates.find((x) => x.id === id); if (t) { const { set: group, sets, count, devices, kind, limit, confirm, landing, template } = applyTemplate(d, t); set({ set: group, sets, count, devices, kind, limit, confirm, landing, template }); } };
  return (
    <>
      {!part && <section className="flex flex-col gap-2">
        <h2 className="text-section-title">Start from a template</h2>
        <p className="text-meta text-fg-2">Sets who searches and how. Your ad stays as typed.</p>
        <Tiles<string> label="Start from a template" value={picked?.id ?? ""} onChange={start} options={templates.map((t) => ({ id: t.id, title: t.title, note: t.note, icon: t.quick ? "bolt" : "rectangle-ad" }))} />
      </section>}
      <section className="flex flex-col gap-2">
        <h2 className="text-section-title">The search</h2>
        <Field label="Search term" placeholder="Such as emergency plumber" height="h-10" value={s.title} onChange={(title) => change({ title })} />
        <p className="text-meta text-fg-2">What people type before they see your ad.</p>
      </section>
      <section className="flex flex-col gap-4">
        <h2 className="text-section-title">The ad</h2>
        <FromAccount type={s.type} set={set} />
        <LinesField label="Headlines" rows={5} limit={AD_LIMITS.headline} most={AD_LIMITS.headlines[1]} note="3 to 15, one per line. Each searcher sees two or three of them." value={fields.headlines ?? ""} onChange={field("headlines")} />
        <LinesField label="Descriptions" limit={AD_LIMITS.description} most={AD_LIMITS.descriptions[1]} note="2 to 4, one per line." value={fields.descriptions ?? ""} onChange={field("descriptions")} />
        <Labelled title="Address the ad opens"><Field label="Address the ad opens" inputMode="url" placeholder="Such as shop.com/offers" maxLength={2000} autoCapitalize="none" spellCheck={false} value={fields.finalUrl ?? ""} onChange={field("finalUrl")} onBlur={site} /></Labelled>
        <div className="grid gap-3 sm:grid-cols-2">
          <Counted title="Display path (optional)" label="Display path, first part" placeholder="Such as repairs" limit={AD_LIMITS.path} value={fields.path1 ?? ""} onChange={field("path1")} />
          <Counted title="Second part (optional)" label="Display path, second part" placeholder="Such as today" limit={AD_LIMITS.path} value={fields.path2 ?? ""} onChange={field("path2")} />
        </div>
        <Counted title="Business name (optional)" label="Business name" placeholder="The website’s name if left empty" limit={AD_LIMITS.business} value={fields.business ?? ""} onChange={field("business")} />
        <LinesField label="Sitelinks" title="Sitelinks (optional)" rows={3} limit={AD_LIMITS.sitelink} most={AD_LIMITS.sitelinks} note="Extra links under the ad, one per line." value={fields.sitelinks ?? ""} onChange={field("sitelinks")} />
      </section>
      {!part && <section className="flex flex-col gap-2">
        <h2 className="text-section-title">Which website is this for?</h2>
        <div className="relative"><Icon name="globe" size={15} className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-fg-3" /><Field label="Which website is this for?" inputMode="url" placeholder="example.com" height="h-11" className="!pl-10 text-[15px]" value={d.address} onChange={(address) => set({ address })} autoCapitalize="none" spellCheck={false} /></div>
        <p className="text-meta text-fg-2">{url ? "The report is kept with this website’s other tests." : "The brand the ad is for. Its address must be on this website."}</p>
      </section>}
      {!part && <Card>
        {/* The landing page test plays on climbOS servers, so choosing it leaves This Mac behind. */}
        <Row title="Then test the landing page" note={landingNote}><Switch label="Then test the landing page" on={landing} disabled={here} onChange={(on) => set({ landing: on, ...(on ? { place: "cloud" as const } : {}) })} /></Row>
        <Row title="Quick check" note="Three searchers and a one-page answer, usually under 200 credits"><Switch label="Quick check" on={d.kind === "quick"} onChange={(on) => set({ kind: on ? "quick" : "full", limit: null })} /></Row>
      </Card>}
    </>
  );
}
