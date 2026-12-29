"use client";
// Customer voice, one result: what to do first, what customers say again and again with their own words, and what is safe to say on a website.
import { BRIEF, briefLines, kindTitle, saidBy, smallPile, THEME_KINDS, VOICE_SOURCES, type VoiceAsk, type VoiceBody, type VoiceQuote } from "@climbos/engine";
import Link from "next/link";
import { useState } from "react";
import { call, refresh, useAct, useData } from "@/lib/call";
import { plural } from "@/lib/format";
import { Button, cx, Icon, Notice, PANEL, Tag, textLink, type IconName } from "@/ui/kit";
import { spends, useApp } from "./app";
import { Caution, type Shown, WorkPage } from "./desk-page";
import { DoFirst, goTo, PART } from "./made-page";
import { useTools } from "./tool-switch";
import { blankVoice, joined, voiceDraft } from "./voice-new";

type Voices = { voices: string[] };
type W = Shown<VoiceAsk, Voices, VoiceBody> & { body: VoiceBody };
const KIND_ICON: Record<VoiceBody["themes"][number]["kind"], IconName> = { loves: "thumbs-up", struggles: "triangle-exclamation", wishes: "lightbulb", doubts: "circle-question", buys: "basket-shopping" };
const sourceOf = (a: VoiceAsk) => VOICE_SOURCES.find((s) => s.id === a.source)?.title ?? "Customers";

export function VoicePage({ id }: { id: string }) {
  const { team } = useApp();
  return (
    <WorkPage<VoiceAsk, Voices, VoiceBody> tool="voice" id={id} kind={(w) => sourceOf(w.ask)} doing={(w) => `Reading ${plural(w.material?.voices.length ?? 0, "voice")}`} sees="They see the whole result with its quotes, without the text you pasted, its cost or your team."
      again={{ title: "Read again", fill: (w) => { voiceDraft.team = team; voiceDraft.now = { ...blankVoice(), source: w.ask.source, text: joined(w.material?.voices ?? []), project: w.r.host }; } }}>
      {(w) => <Result w={w} />}
    </WorkPage>
  );
}
function Result({ w }: { w: W }) {
  const { body: b, material } = w, voices = material?.voices ?? [], small = smallPile(voices.length), [open, setOpen] = useState(false);
  const show = (voice: number) => { setOpen(true); goTo(`voice-${voice}`); };
  return (
    <div className="flex flex-col gap-5">
      <DoFirst v={b}>{b.rests_on.map((n) => <Button key={n} size="small" kind="ghost" onClick={() => goTo(`theme-${n}`)}>From “{b.themes[n - 1]!.title}”</Button>)}</DoFirst>
      {small && <Notice tone="amber" text={small} />}
      {THEME_KINDS.map(({ id, title }) => { const its = b.themes.map((t, i) => ({ t, n: i + 1 })).filter((x) => x.t.kind === id); return its.length > 0 && (
        <section key={id} className={PANEL}><h2 className={cx(PART, "flex items-center gap-2")}><Icon name={KIND_ICON[id]} size={15} className="text-fg-2" />{title}</h2>
          <ul className="divide-y divide-line-2">{its.map(({ t, n }) => <li key={n} id={`theme-${n}`} tabIndex={-1} className="flex flex-col gap-2 py-4 last:pb-0">
            <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1"><h3 className="text-title">{t.title}</h3><Tag text={saidBy(t.voices.length)} /></div>
            <p className="max-w-[76ch] text-pretty">{t.says}</p>
            <div className="flex flex-col items-start gap-1.5">{t.quotes.map((q, i) => <Quote key={i} q={q} show={show} />)}</div>
          </li>)}</ul>
        </section>); })}
      {b.words.length > 0 && <section className={PANEL}><h2 className={PART}>Words they use</h2><p className="text-fg-2">Words like these on your website sound familiar to people who buy.</p>
        <ul className="mt-3 grid gap-x-6 gap-y-2.5 @min-[640px]/page:grid-cols-2">{b.words.map((x) => <li key={x.words}><span dir="auto" className="block font-medium">“{x.words}”</span><span className="block text-pretty text-meta text-fg-2">{x.means}{x.voices.length > 2 && `, in ${x.voices.length} voices`}</span></li>)}</ul></section>}
      {(b.safe.length > 0 || b.unsafe.length > 0) && <div className={cx("grid items-start gap-5", b.safe.length > 0 && b.unsafe.length > 0 && "@min-[820px]/page:grid-cols-2")}>
        {b.safe.length > 0 && <section className={PANEL}><h2 className={PART}>Safe to say</h2><ul className="mt-2.5 flex flex-col gap-3.5">{b.safe.map((s) => <li key={s.line} className="flex gap-2.5"><Icon name="circle-check" size={14} className="mt-[3px] text-sage" /><div className="flex min-w-0 flex-col items-start gap-1.5"><p className="text-pretty font-medium">{s.line}</p><Quote q={s.quote} show={show} /></div></li>)}</ul></section>}
        {b.unsafe.length > 0 && <section className={PANEL}><h2 className={PART}>Not safe to say</h2><ul className="mt-2.5 flex flex-col gap-3.5">{b.unsafe.map((u) => <li key={u.line} className="flex gap-2.5"><Icon name="triangle-exclamation" size={14} className="mt-[3px] text-amber" /><div className="min-w-0"><p className="text-pretty font-medium">{u.line}</p><p className="text-pretty text-fg-2">{u.why}</p></div></li>)}</ul></section>}
      </div>}
      <ForBrief w={w} />
      <section className={PANEL}>
        <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className="flex w-full items-center gap-3 rounded-tiny text-left"><span className="min-w-0 flex-1"><span className={cx(PART, "block")}>What they wrote</span><span className="block text-fg-2">{plural(voices.length, "voice")}, as climbOS read them</span></span><Icon name="chevron-right" size={12} className={cx("text-fg-2 transition-transform duration-150", open && "rotate-90")} /></button>
        {open && <ol aria-label="Voices" tabIndex={0} className="mt-3 max-h-96 divide-y divide-line overflow-y-auto rounded-control border border-line-2 bg-surface">{voices.map((v, i) => <li key={i} id={`voice-${i + 1}`} tabIndex={-1} className="flex gap-3 px-3.5 py-2.5 outline-offset-[-2px]"><span className="w-7 shrink-0 text-right tabular-nums text-fg-2">{i + 1}</span><span dir="auto" className="min-w-0 flex-1 whitespace-pre-line break-words">{v}</span></li>)}</ol>}
      </section>
      <Caution tool="voice" />
    </div>
  );
}
/** Words of a customer, and the way to all that person wrote. */
const Quote = ({ q, show }: { q: VoiceQuote; show: (voice: number) => void }) => <button type="button" onClick={() => show(q.voice)} className="max-w-[76ch] rounded-tiny border-l-2 border-line-3 py-0.5 pl-3 text-left hover:border-leaf"><span dir="auto" className="block text-pretty text-fg">“{q.words}”</span><span className="block text-meta text-fg-2">Voice {q.voice}</span></button>;

/** Lines somebody can put beside the parts of the project's business brief. None goes there by itself, and there each waits until somebody uses it. */
function ForBrief({ w }: { w: W }) {
  const { team, role } = useApp(), critics = useTools().some((t) => t.id === "critics"), host = w.r.host, may = spends(role) && critics, { data } = useData("briefs.get", may && host ? { team, host } : null), { busy, error, act } = useAct(), lines = briefLines(w.body);
  if (!may || !lines.length) return null;
  if (!host) return <p className="text-pretty text-meta text-fg-2">Save a reading in a project, and lines from it can go into the project’s business brief.</p>;
  const title = (part: string) => BRIEF.find((p) => p.id === part)!.title;
  return (
    <section className={PANEL}><h2 className={PART}>For the business brief</h2><p className="text-pretty text-fg-2">A suggestion waits beside the part until somebody uses it. <Link href={`/app/critics/projects/${encodeURIComponent(host)}?tab=brief`} className={textLink}>Open the brief of {w.r.project ?? host}</Link></p>
      {error && <div className="pt-3"><Notice text={error} /></div>}
      <ul className="mt-1.5 divide-y divide-line-2">{lines.map((l) => { const at = data?.brief[l.part], waits = at?.heard?.some((h) => h.text === l.text), there = at?.text.includes(l.text); return (
        <li key={`${l.part}${l.text}`} className="flex flex-wrap items-center gap-x-4 gap-y-2 py-3 last:pb-0"><div className="min-w-0 flex-1 basis-64"><p className="text-pretty">{l.text}</p><p className="text-meta text-fg-2">{title(l.part)}</p></div>
          {there ? <Tag text="In the brief" icon="check" tone="green" /> : waits ? <Tag text="Waiting in the brief" /> : <Button size="small" disabled={busy || !data} aria-label={`Suggest for “${title(l.part)}”: ${l.text}`} onClick={() => void act(async () => { await call("briefs.hear", { team, host, part: l.part, text: l.text, quote: l.quote, work: w.r.uuid }); refresh("briefs.get"); })}>Suggest</Button>}
        </li>); })}</ul>
    </section>
  );
}
