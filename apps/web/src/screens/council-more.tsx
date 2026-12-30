"use client";
// The Design council, what stands around the points of a review: what became of the one before, what should stay, who disagrees, what each member makes of it, and at the end, closed, what the review is made of.
import { fateLines, full, shortAddress, VERDICT_MEANS, worthKnowing, type FateLine } from "@climbos/engine";
import { COUNCIL_NOTE, COUNCIL_SIMULATED, FATE_SAID, keptPoints, memberOf, memberShort, notChecked, pointAt, seenSaid, VERDICT_SAID, type CouncilCompared, type MemberId } from "@climbos/engine/council-parts";
import Link from "next/link";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { plural, when } from "@/lib/format";
import { Button, cx, Icon, textLink, type IconName } from "@/ui/kit";
import { spends, useApp } from "./app";
import { Asked } from "./council-ask";
import { Faces, MemberFace, Speaker } from "./council-cast";
import { councilHref, type StoredCouncil } from "./council-list";
import { picturesOf } from "./council-pins";
import { Spot, type PointWays } from "./council-points";
import { PART } from "./made-page";

export const Part = ({ title, note, children }: { title: string; note?: ReactNode; children: ReactNode }) => <section className="rounded-card bg-surface-2 p-4"><div className="flex flex-wrap items-baseline gap-x-3"><h2 className={PART}>{title}</h2>{note && <p className="min-w-0 text-pretty text-meta text-fg-2">{note}</p>}</div><div className="mt-2.5">{children}</div></section>;
const Lines = ({ all }: { all: readonly string[] }) => <ul className="flex max-w-[90ch] list-disc flex-col gap-1 pl-5 marker:text-fg-3">{all.map((x) => <li key={x} className="text-pretty">{x}</li>)}</ul>;
const web = (url: string | undefined) => (url && /^https?:\/\//i.test(url) ? url : null);
/** An address of the material, as a link only when it is one. */
const Out = ({ url }: { url: string }) => (web(url) ? <a href={url} target="_blank" rel="noreferrer nofollow" className={cx(textLink, "break-all")}>{shortAddress(url)}</a> : <span className="break-all">{url}</span>);

/** The verdict and what to do first, with the two things that hold for all that follows: nobody real is speaking, and what is missing. */
export function VerdictBand({ r }: { r: StoredCouncil }) {
  const v = r.advice!, know = worthKnowing(r);
  return (
    <div className="flex flex-col gap-2">
      <section aria-labelledby="first" className="grid gap-x-8 gap-y-3 rounded-card bg-lime-soft px-5 py-4 @min-[820px]/page:grid-cols-[220px_minmax(0,1fr)]">
        <p className="text-pretty text-fg-2"><span className="block text-[18px] font-semibold leading-6 text-fg">{VERDICT_SAID[v.verdict]}</span>{VERDICT_MEANS[v.verdict]}</p>
        <div><h2 id="first" className="font-medium text-sage">Do this first</h2><p className="max-w-[48ch] text-balance text-[22px] font-semibold leading-7 tracking-[-0.01em]">{v.do_first}</p><p className="mt-1 max-w-[84ch] text-pretty">{v.why}</p></div>
      </section>
      <p className="px-1 text-pretty text-meta text-fg-2">{COUNCIL_NOTE}</p>
      {know.length > 0 && <ul aria-label="Good to know" className="flex flex-col gap-0.5 px-1 text-amber">{know.map((x) => <li key={x} className="flex gap-2"><Icon name="triangle-exclamation" size={13} className="mt-[3px]" /><span className="min-w-0 text-pretty">{x}</span></li>)}</ul>}
    </div>
  );
}

const FATES: Record<FateLine["fate"], { name: string; icon: IconName; tone: string }> = { worse: { name: FATE_SAID.worse, icon: "circle-exclamation", tone: "text-red" }, same: { name: FATE_SAID.same, icon: "triangle-exclamation", tone: "text-amber" }, partly: { name: FATE_SAID.partly, icon: "circle-minus", tone: "text-amber" }, fixed: { name: FATE_SAID.fixed, icon: "circle-check", tone: "text-sage" }, unclear: { name: FATE_SAID.unclear, icon: "circle-question", tone: "text-fg-2" }, new: { name: "New", icon: "plus", tone: "text-fg-2" } };
/** What became of the review before, a line for each point, the worst first. One that still holds leads to the point of this review that says so. */
export function CouncilSince({ r, c, go }: { r: StoredCouncil; c: CouncilCompared; go: (ref: string) => void }) {
  const closed = r.follows?.closed ?? 0;
  return (
    <Part title="Since the last review" note={<>{r.follows?.there !== false ? <Link href={councilHref(c.uuid)} className={textLink}>{c.title}</Link> : c.title}, {when(c.date)}.{closed > 0 && ` ${plural(closed, "point")} marked “Not for us” ${closed === 1 ? "wasn’t" : "weren’t"} raised again.`}</>}>
      <ul className="flex flex-col gap-1 @max-[640px]/page:gap-2">{fateLines(c, r.takes).map((f) => <li key={f.key} className="grid grid-cols-[116px_minmax(0,1fr)] gap-x-3"><span className="flex items-center gap-2 self-start"><Icon name={FATES[f.fate].icon} size={13} className={FATES[f.fate].tone} />{FATES[f.fate].name}</span><span className="text-pretty">{f.ref ? <button type="button" className={cx(textLink, "text-left font-medium")} onClick={() => go(f.ref!)}>{f.title}</button> : <span className="font-medium">{f.title}</span>}{f.says && <> <span className="text-fg-2">{f.says}</span></>}</span></li>)}</ul>
    </Part>
  );
}
/** What works, a row for each thing: what it is, what to leave alone, where it is and who said so. */
export function Keeps({ r, show }: { r: StoredCouncil; show: PointWays["show"] }) {
  const all = keptPoints(r.takes);
  return all.length > 0 && <section aria-labelledby="keeps" className="flex min-w-0 flex-col gap-2.5"><h2 id="keeps" className={PART}>What works and should stay</h2><ul className="divide-y divide-line-2 rounded-card border border-line-2 bg-surface">{all.map(({ member, ref, point: p, others }) => <li key={ref} className="flex items-start gap-3 px-4 py-2.5"><Icon name="circle-check" size={14} className="mx-[5px] mt-[3px] text-sage" /><p className="min-w-0 flex-1 text-pretty"><span className="font-semibold">{full(p.title)}</span> <span className="text-fg-2">{p.do}</span></p><Spot r={r} at={ref} show={show} /><Faces ids={[member, ...others]} /></li>)}</ul></section>;
}
/** Who disagrees, what the two answered each other, and what was decided. Nothing when nobody did. */
export function Discussion({ r }: { r: StoredCouncil }) {
  const v = r.advice!, c = r.clash, isClash = (d: { first: { member: MemberId }; second: { member: MemberId } }) => Boolean(c) && [d.first.member, d.second.member].every((x) => x === c!.first.member || x === c!.second.member);
  // The two who answered each other stand with the disagreement they answered, or alone when the conclusion left it out.
  const talks = [...v.disagreements, ...(c && !v.disagreements.some(isClash) ? [{ ...c, decided: "" }] : [])], answered = talks.findIndex(isClash);
  return talks.length > 0 && (
    <Part title="Where they disagree"><ul className="divide-y divide-line-2">{talks.map((d, i) => <li key={`${d.topic}${i}`} className="flex flex-col gap-2.5 py-3.5 first:pt-0 last:pb-0"><h3 className="font-semibold">{d.topic}</h3>
      <div className="grid gap-2.5 @min-[640px]/page:grid-cols-2">{[d.first, d.second].map((s) => <div key={s.member} className="flex flex-col gap-1.5 rounded-control border border-line-2 bg-surface px-3.5 py-3"><Speaker id={s.member} size={28} /><p className="text-pretty">{s.says}</p>{(i === answered ? r.replies ?? [] : []).filter((x) => x.member === s.member).map((x) => <p key="reply" className="text-pretty text-fg-2"><span className="font-medium text-fg">{memberShort(x.member)} {x.moved ? "changed their mind" : "stands by it"}:</span> {x.says}</p>)}</div>)}</div>
      {d.decided && <p className="max-w-[96ch] text-pretty"><span className="font-semibold">What the council decided:</span> {d.decided}</p>}</li>)}</ul></Part>
  );
}
/** One member: the verdict in a line or two. What they aren't sure of, and what was asked of them since, comes when they are opened. */
function Voice({ r, t, ask }: { r: StoredCouncil; t: StoredCouncil["takes"][number]; ask: PointWays["ask"] }) {
  const { role } = useApp(), id = useId(), m = memberOf(t.member), its = r.questions.filter((q) => q.member === t.member), more = Boolean(t.unsure) || its.length > 0, [open, setOpen] = useState(() => its.some((q) => q.answer === null)), known = useRef(its.length), short = memberShort(t.member);
  // Whoever has just asked something finds it open.
  useEffect(() => { if (its.length > known.current) setOpen(true); known.current = its.length; }, [its.length]);
  const head = <span className="min-w-0 flex-1"><span className="block font-medium leading-5">{m?.name}</span><span className="block text-pretty text-meta text-fg-2">{m?.title} · {COUNCIL_SIMULATED}</span></span>;
  return (
    <li id={`member-${t.member}`} data-speaks={t.member} className="flex min-w-0 flex-col gap-1.5">
      <div className="flex items-center gap-2.5"><MemberFace id={t.member} size={32} />{head}{spends(role) && <Button size="small" kind="ghost" icon="message" onClick={() => ask(t.member, 0)}>Ask {short}</Button>}</div>
      <p className="max-w-[72ch] text-pretty">{t.verdict}</p>
      {more && <button type="button" aria-expanded={open} aria-controls={id} aria-label={`${its.length ? `${plural(its.length, "answer")} from ${short}` : `What ${short} isn’t sure of`}`} onClick={() => setOpen(!open)} className={cx(textLink, "-mx-1 inline-flex min-h-6 w-fit items-center gap-1.5 px-1 text-meta")}><Icon name="chevron-right" size={9} className={cx("transition-transform duration-150", open && "rotate-90")} />{[...(its.length ? [plural(its.length, "answer")] : []), ...(t.unsure ? [its.length ? "what they aren’t sure of" : "What they aren’t sure of"] : [])].join(" and ")}</button>}
      {open && <div id={id} className="flex flex-col gap-3">{t.unsure && <p className="max-w-[72ch] text-pretty text-fg-2"><span className="font-medium">Isn’t sure:</span> {t.unsure}</p>}<Asked r={r} member={t.member} /></div>}
    </li>
  );
}
export const Each = ({ r, ask }: { r: StoredCouncil; ask: PointWays["ask"] }) => <Part title="What each of them makes of it"><ul className="grid gap-x-8 gap-y-4 @min-[760px]/page:grid-cols-2">{r.takes.map((t) => <Voice key={t.member} r={r} t={t} ask={ask} />)}</ul></Part>;
/** How rivals do it, and ideas that would change the design. Each only when there is something in it. */
export function Besides({ r }: { r: StoredCouncil }) {
  const v = r.advice!, beside = r.takes.flatMap((t) => (t.beside ?? []).map((b) => ({ ...b, member: t.member, url: r.material.rivals?.find((x) => x.id === b.rival)?.url }))), rows = "flex flex-col gap-2.5";
  return (beside.length > 0 || v.bolder.length > 0) && <div className={cx("grid gap-5", beside.length > 0 && v.bolder.length > 0 && "@min-[820px]/page:grid-cols-2")}>
    {beside.length > 0 && <Part title="How others do the same job" note="Whether it works for them, nobody can tell from here."><ul className={rows}>{beside.map((b, i) => <li key={i} className="flex items-start gap-3"><Faces ids={[b.member]} /><p className="min-w-0 max-w-[96ch] flex-1 text-pretty"><span className="font-semibold">{b.url ? <Out url={b.url} /> : "A rival"}</span> {full(b.does)} <span className="font-medium">What could work here:</span> {b.idea}</p></li>)}</ul></Part>}
    {v.bolder.length > 0 && <Part title="Bolder ideas" note="These would change the design itself, so they stand apart."><ul className={rows}>{v.bolder.map((b) => <li key={b.idea} className="max-w-[96ch] text-pretty"><span className="font-semibold">{full(b.idea)}</span> <span className="font-medium">What it costs:</span> {full(b.costs)} <span className="font-medium">What could get worse:</span> {full(b.risk)}</li>)}</ul></Part>}
  </div>;
}
const ENDED = { done: "the guide got to the end", stopped: "the guide stopped where it would have paid, sent or signed up", stuck: "the guide couldn’t get any further", limit: "the guide ran out of steps" } as const;
/** What the review is made of, closed at the end: what is still open, what was set aside, what nobody checked and what they looked at. What nobody may miss of it stands under the verdict. */
export function About({ r }: { r: StoredCouncil }) {
  const [open, setOpen] = useState(false), id = useId(), v = r.advice!, m = r.material, ask = r.ask, aside = (v.aside ?? []).flatMap((a) => { const p = pointAt(r.takes, a.point); return p ? [`${p.point.title}. ${a.why}`] : []; });
  const url = "url" in ask ? web(m.url) ?? web(ask.url) : null, walks = (m.walks ?? []).map((w) => `On a ${w.device === "phone" ? "phone" : "computer"}, ${ENDED[w.ended]}.${w.why.trim() ? ` ${w.why.trim()}` : ""}`), pictures = picturesOf(r), steps = (["desktop", "phone"] as const).flatMap((d) => { const n = pictures.filter((s) => s.device === d).length; return n ? [`${plural(n, "step")} on a ${d === "phone" ? "phone" : "computer"}`] : []; }).join(", "), line = (name: string, value: ReactNode) => value && <p className="max-w-[90ch] text-pretty"><span className="font-medium">{name}:</span> {value}</p>;
  const part = (title: string, inside: ReactNode) => <div className="flex flex-col gap-1.5"><h3 className="font-semibold">{title}</h3>{inside}</div>;
  return (
    <section aria-label="About this review" className="rounded-card border border-line-2 bg-surface">
      <h2><button type="button" aria-expanded={open} aria-controls={id} onClick={() => setOpen(!open)} className="flex w-full items-center gap-3 rounded-card px-4 py-2.5 text-left hover:bg-surface-2"><span className="min-w-0 flex-1"><span className="block font-medium">About this review</span><span className="block text-meta font-normal text-fg-2">What is still open, what nobody checked and what they looked at</span></span><Icon name="chevron-right" size={12} className={cx("text-fg-2 transition-transform duration-150", open && "rotate-90")} /></button></h2>
      {open && <div id={id} className="grid gap-x-8 gap-y-5 border-t border-line-2 p-4 @min-[820px]/page:grid-cols-2">
        {v.open.length > 0 && part("Still open", <Lines all={v.open} />)}
        {aside.length > 0 && part("Raised and set aside", <Lines all={aside} />)}
        {part("What nobody checked", <Lines all={notChecked(ask, m)} />)}
        {part("What they looked at", <div className="flex flex-col gap-1">
          {url && line("Address", <Out url={url} />)}{ask.kind === "flow" && line("Task", <bdi>{ask.task}</bdi>)}{line("It’s for", ask.about.who && <bdi>{ask.about.who}</bdi>)}{ask.kind !== "flow" && line("They come to", ask.about.task && <bdi>{ask.about.task}</bdi>)}
          {walks.length > 0 && <Lines all={walks} />}{line("Pictures", ask.kind === "flow" ? steps : pictures.map((s) => seenSaid(s, pictures)).join("; "))}
          {(m.rivals?.length ?? 0) > 0 && <p><span className="font-medium">Rivals:</span> {m.rivals!.map((x, i) => <span key={x.id}>{i > 0 && ", "}<Out url={x.url} /></span>)}</p>}
          {ask.draft && <p>It was looked at as a draft, so placeholders were no faults.</p>}
          {ask.background && <details><summary className="w-fit cursor-pointer font-medium">Read with the business brief, as it was then</summary><p className="mt-2 max-w-[76ch] whitespace-pre-line text-pretty">{ask.background}</p></details>}
        </div>)}
      </div>}
    </section>
  );
}
