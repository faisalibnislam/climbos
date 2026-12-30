"use client";
// The Design council, what stands below the points of a review: what became of the one before, what should stay, who disagrees, what each member makes of it, and what nobody checked.
import { shortAddress } from "@climbos/engine";
import { FATE_SAID, keptPoints, leftOutSaid, memberOf, memberShort, notChecked, pointAt, raisedToo, seenSaid, type CouncilCompared, type CouncilFate, type MemberId } from "@climbos/engine/council-parts";
import Link from "next/link";
import type { ReactNode } from "react";
import { plural, when } from "@/lib/format";
import { Button, cx, Icon, PANEL, textLink, type IconName } from "@/ui/kit";
import { spends, useApp } from "./app";
import { Asked } from "./council-ask";
import { Speaker } from "./council-cast";
import { councilHref, type StoredCouncil } from "./council-list";
import { picturesOf } from "./council-pins";
import { Seen, Where, type PointWays } from "./council-points";
import { PART } from "./made-page";

export const Part = ({ title, note, children, action }: { title: string; note?: ReactNode; children: ReactNode; action?: ReactNode }) => <section className={PANEL}><div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2"><div className="min-w-0"><h2 className={PART}>{title}</h2>{note && <p className="mt-0.5 max-w-[76ch] text-pretty text-fg-2">{note}</p>}</div>{action}</div><div className="mt-3.5">{children}</div></section>;
const Lines = ({ all }: { all: readonly string[] }) => <ul className="flex max-w-[76ch] list-disc flex-col gap-1.5 pl-5 marker:text-fg-3">{all.map((x) => <li key={x} className="text-pretty">{x}</li>)}</ul>;
const web = (url: string | undefined) => (url && /^https?:\/\//i.test(url) ? url : null);
/** An address of the material, as a link only when it is one. */
const Out = ({ url }: { url: string }) => (web(url) ? <a href={url} target="_blank" rel="noreferrer nofollow" className={cx(textLink, "break-all")}>{shortAddress(url)}</a> : <span className="break-all">{url}</span>);

const FATES: Record<CouncilFate, { icon: IconName; tone: string }> = { worse: { icon: "circle-exclamation", tone: "text-red" }, same: { icon: "triangle-exclamation", tone: "text-amber" }, partly: { icon: "circle-minus", tone: "text-amber" }, fixed: { icon: "circle-check", tone: "text-sage" }, unclear: { icon: "circle-question", tone: "text-fg-2" } };
/** What became of the review before, the worst first. A point that still holds leads to the one of this review that says so. */
export function CouncilSince({ r, c, go }: { r: StoredCouncil; c: CouncilCompared; go: (ref: string) => void }) {
  const closed = r.follows?.closed ?? 0, fresh = c.fresh.flatMap((ref) => { const p = pointAt(r.takes, ref); return p ? [{ ref, title: p.point.title }] : []; });
  const group = (key: string, name: string, look: { icon: IconName; tone: string }, all: { key: string; title: string; says?: string; to?: string }[]) => all.length > 0 && <div key={key}><h3 className="flex items-center gap-2 font-medium"><Icon name={look.icon} size={13} className={look.tone} />{name}<span className="font-normal tabular-nums text-fg-2">{all.length}</span></h3><ul className="mt-1.5 flex flex-col gap-1.5 pl-[21px]">{all.map((x) => <li key={x.key}>{x.to ? <button type="button" className={cx(textLink, "min-h-6 text-pretty text-left")} onClick={() => go(x.to!)}>{x.title}</button> : <span className="text-pretty">{x.title}</span>}{x.says && <span className="block text-pretty text-meta text-fg-2">{x.says}</span>}</li>)}</ul></div>;
  return (
    <Part title="Since the last review" note={<>Beside {r.follows?.there !== false ? <Link href={councilHref(c.uuid)} className={textLink}>{c.title}</Link> : c.title}, {when(c.date)}.{closed > 0 && ` ${plural(closed, "point")} marked “Not for us” ${closed === 1 ? "wasn’t" : "weren’t"} raised again.`}</>}>
      <div className="grid gap-x-8 gap-y-5 @min-[820px]/page:grid-cols-2">
        {(["worse", "same", "partly", "fixed", "unclear"] as const).map((f) => group(f, FATE_SAID[f], FATES[f], c.points.filter((p) => p.now === f).map((p) => ({ key: p.ref, title: p.title, to: p.same, says: [p.as && f !== "fixed" ? `You marked it ${p.as === "done" ? "Done" : "Later"}.` : "", f === "unclear" ? "" : p.seen].filter(Boolean).join(" ") || undefined }))))}
        {group("fresh", "New", { icon: "plus", tone: "text-fg-2" }, fresh.map((x) => ({ key: x.ref, title: x.title, to: x.ref })))}
      </div>
    </Part>
  );
}
/** What works, with its place on the pictures. */
export function Keeps({ r, show }: { r: StoredCouncil; show: PointWays["show"] }) {
  const all = keptPoints(r.takes);
  return all.length > 0 && <Part title="What works and should stay"><ul className="grid gap-3 @min-[820px]/page:grid-cols-2">{all.map(({ member, ref, point: p, others }) => <li key={ref} className="flex flex-col gap-2.5 rounded-card border border-line-2 bg-surface p-4"><h3 className="flex gap-2.5 text-[15px] font-semibold leading-6"><Icon name="circle-check" size={14} className="mt-[5px] text-sage" /><span className="text-pretty">{p.title}</span></h3><Seen p={p} /><p className="text-pretty"><span className="font-semibold">Leave alone:</span> {p.do}</p><Where r={r} at={ref} show={show} /><div className="mt-auto pt-1"><Speaker id={member} size={28} />{others.length > 0 && <p className="mt-1.5 text-pretty text-meta text-fg-2">{raisedToo({ others }, "Said")}</p>}</div></li>)}</ul></Part>;
}
/** Who disagrees, what the two answered each other, and what was decided. */
export function Discussion({ r }: { r: StoredCouncil }) {
  const v = r.advice!, c = r.clash, isClash = (d: { first: { member: MemberId }; second: { member: MemberId } }) => Boolean(c) && [d.first.member, d.second.member].every((x) => x === c!.first.member || x === c!.second.member);
  // The two who answered each other stand with the disagreement they answered, or alone when the conclusion left it out.
  const talks = [...v.disagreements, ...(c && !v.disagreements.some(isClash) ? [{ ...c, decided: "" }] : [])], answered = talks.findIndex(isClash);
  return (
    <Part title="Where they disagree">
      {talks.length ? <ul className="divide-y divide-line-2">{talks.map((d, i) => <li key={`${d.topic}${i}`} className="flex flex-col gap-3 py-5 first:pt-0 last:pb-0"><h3 className="text-title">{d.topic}</h3>
        <div className="grid gap-3 @min-[640px]/page:grid-cols-2">{[d.first, d.second].map((s) => <div key={s.member} className="flex flex-col gap-2.5 rounded-card border border-line-2 bg-surface p-4"><Speaker id={s.member} /><p className="text-pretty">{s.says}</p>{(i === answered ? r.replies ?? [] : []).filter((x) => x.member === s.member).map((x) => <div key="reply" className="border-t border-line-2 pt-2.5"><p className="font-medium">{memberShort(x.member)} {x.moved ? "changed their mind" : "stands by it"}</p><p className="text-pretty">{x.says}</p></div>)}</div>)}</div>
        {d.decided && <p className="max-w-[76ch] text-pretty"><span className="font-semibold">What the council decided:</span> {d.decided}</p>}</li>)}</ul> : <p className="text-fg-2">None of them wanted something that another spoke against.</p>}
    </Part>
  );
}
/** What each member makes of all of it, and what was asked of them since. */
export function Each({ r, ask }: { r: StoredCouncil; ask: PointWays["ask"] }) {
  const { role } = useApp();
  return <Part title="What each of them makes of it"><ul className="divide-y divide-line-2">{r.takes.map((t) => <li key={t.member} id={`member-${t.member}`} className="flex flex-col gap-2.5 py-4 first:pt-0 last:pb-0"><Speaker id={t.member} size={36}>{spends(role) && <Button size="small" icon="message" onClick={() => ask(t.member, 0)}>Ask {memberShort(t.member)}</Button>}</Speaker><p className="max-w-[72ch] text-pretty">{t.verdict}</p>{t.unsure && <p className="max-w-[72ch] text-pretty text-fg-2"><span className="font-medium">Isn’t sure:</span> {t.unsure}</p>}<Asked r={r} member={t.member} /></li>)}</ul></Part>;
}
/** Everything else, each part only when there is something in it. */
export function Rest({ r }: { r: StoredCouncil }) {
  const v = r.advice!, m = r.material, ask = r.ask, aside = (v.aside ?? []).flatMap((a) => { const p = pointAt(r.takes, a.point); return p ? [`${p.point.title}. ${a.why}`] : []; }), beside = r.takes.flatMap((t) => (t.beside ?? []).map((b) => ({ ...b, member: t.member, url: m.rivals?.find((x) => x.id === b.rival)?.url })));
  return <>
    {beside.length > 0 && <Part title="How others do the same job" note="It shows what others do. Whether it works for them, nobody can tell from here."><ul className="divide-y divide-line-2">{beside.map((b, i) => <li key={i} className="flex flex-col gap-1.5 py-3.5 first:pt-0 last:pb-0"><h3 className="font-semibold">{b.url ? <Out url={b.url} /> : "A rival"}</h3><p className="max-w-[72ch] text-pretty">{b.does}</p><p className="max-w-[72ch] text-pretty"><span className="font-semibold">What could work here:</span> {b.idea}</p></li>)}</ul><div className="mt-3 border-t border-line-2 pt-3"><Speaker id={beside[0]!.member} size={28} /></div></Part>}
    {v.bolder.length > 0 && <Part title="Bolder ideas" note="These would change the design itself, so they stand apart from everything above."><ul className="divide-y divide-line-2">{v.bolder.map((b) => <li key={b.idea} className="flex flex-col gap-1.5 py-3.5 first:pt-0 last:pb-0"><h3 className="max-w-[72ch] text-pretty font-semibold">{b.idea}</h3><p className="max-w-[72ch] text-pretty"><span className="font-medium">What it costs:</span> {b.costs}</p><p className="max-w-[72ch] text-pretty"><span className="font-medium">What could get worse:</span> {b.risk}</p></li>)}</ul></Part>}
    {v.open.length > 0 && <Part title="Still open"><Lines all={v.open} /></Part>}
    {aside.length > 0 && <Part title="Raised and set aside"><Lines all={aside} /></Part>}
    {<Part title="What nobody checked"><Lines all={notChecked(ask, m)} /></Part>}
    <LookedAt r={r} />
  </>;
}
const ENDED = { done: "the guide got to the end", stopped: "the guide stopped where it would have paid, sent or signed up", stuck: "the guide couldn’t get any further", limit: "the guide ran out of steps" } as const;
function LookedAt({ r }: { r: StoredCouncil }) {
  const m = r.material, ask = r.ask, url = "url" in ask ? web(m.url) ?? web(ask.url) : null, walks = (m.walks ?? []).map((w) => `On a ${w.device === "phone" ? "phone" : "computer"}, ${ENDED[w.ended]}.${w.why.trim() ? ` ${w.why.trim()}` : ""}`), pictures = picturesOf(r), steps = (["desktop", "phone"] as const).flatMap((d) => { const n = pictures.filter((s) => s.device === d).length; return n ? [`${plural(n, "step")} on a ${d === "phone" ? "phone" : "computer"}`] : []; }).join(", "), line = (name: string, value: ReactNode) => value && <p className="max-w-[76ch] text-pretty"><span className="font-medium">{name}:</span> {value}</p>;
  return (
    <Part title="What they looked at"><div className="flex flex-col gap-2">
      {url && line("Address", <Out url={url} />)}{ask.kind === "flow" && line("Task", <bdi>{ask.task}</bdi>)}{line("It’s for", ask.about.who && <bdi>{ask.about.who}</bdi>)}{ask.kind !== "flow" && line("They come to", ask.about.task && <bdi>{ask.about.task}</bdi>)}
      {walks.length > 0 && <Lines all={walks} />}
      {line("Pictures", ask.kind === "flow" ? steps : pictures.map((s) => seenSaid(s, pictures)).join("; "))}
      {(m.rivals?.length ?? 0) > 0 && <p><span className="font-medium">Rivals:</span> {m.rivals!.map((x, i) => <span key={x.id}>{i > 0 && ", "}<Out url={x.url} /></span>)}</p>}
      {(m.missed ?? []).map((x) => <p key={x.url} className="max-w-[76ch] text-pretty text-amber">{shortAddress(x.url)} couldn’t be read. {x.why}</p>)}
      {leftOutSaid(r) && <p className="max-w-[76ch] text-pretty">{leftOutSaid(r)}</p>}
      {ask.draft && <p>It was looked at as a draft, so placeholders were no faults.</p>}
      {ask.background && <details><summary className="w-fit cursor-pointer font-medium">Read with the business brief, as it was then</summary><p className="mt-2 max-w-[76ch] whitespace-pre-line text-pretty">{ask.background}</p></details>}
    </div></Part>
  );
}
/** What they hold in common, without counting anybody. */
export const Common = ({ r }: { r: StoredCouncil }) => r.advice!.agree.length > 0 && <Part title="What they hold in common"><ul className="flex flex-col gap-2.5">{r.advice!.agree.map((a) => <li key={a.what} className="flex gap-2.5"><Icon name="circle-check" size={14} className="mt-[3px] text-sage" /><span className="min-w-0"><span className="block max-w-[72ch] text-pretty">{a.what}</span><span className="block text-meta text-fg-2">{a.members.map((x) => memberOf(x)?.title ?? x).join(", ")}</span></span></li>)}</ul></Part>;
