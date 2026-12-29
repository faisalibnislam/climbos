"use client";
// The Overview's view past this one test: the site's grade over time with what the team changed on it, and how it stands against the team's other sites.
import Link from "next/link";
import { useLayoutEffect, useRef, useState } from "react";
import { byParts, gradeScale, benchmark, kindOf, letter, scorecard, type Run } from "@climbos/engine";
import { useData } from "@/lib/call";
import { useWords } from "@/lib/test-types";
import { day } from "@/lib/format";
import { Button, cx, PANEL } from "@/ui/kit";
import { spends, useApp } from "./app";
import { NoteList, NoteSheet, type Note } from "./compare-extra";
import type { Stored } from "./test";
import { called } from "@/lib/called";

function Block({ heading, note, action, children }: { heading: string; note: string; action?: React.ReactNode; children: React.ReactNode }) {
  return <section className={cx(PANEL, "flex min-w-0 flex-col gap-4")}><div className="flex flex-wrap items-end justify-between gap-2"><div className="min-w-0"><h2 className="text-[18px] font-semibold leading-6 tracking-[-0.01em]">{heading}</h2><p className="text-meta text-fg-2">{note}</p></div>{action}</div>{children}</section>;
}

/** Shown under the five-line summary of a graded test. */
export function SiteContext({ run, info }: { run: Run; info: Stored }) {
  const { team, role } = useApp(), { data } = useData("insights.site", { team, host: info.host, audience: info.audience?.set ?? undefined, subject: info.subject ?? undefined, of: info.subject || run.setup.siteAs ? info.uuid : undefined, scale: gradeScale(run) }), [marking, setMarking] = useState(false), card = scorecard(run), ad = Boolean(kindOf(run.setup).serp);
  if (!data || !card) return null;
  const history = data.history.some((h) => h.uuid === info.uuid) ? data.history : [...data.history, { uuid: info.uuid, date: info.date, score: card.overall, audience: info.audience?.name ?? null }].sort((a, b) => a.date - b.date);
  return (
    <div className="flex flex-col gap-4">
      <Block heading="Grade over time" note={info.subject ? "This test and the ones it was started again from, with the changes your team marked." : info.audience ? `Tests of ${called(info)} with ${info.audience.name}, and older ones without an audience.` : `${data.more ? "The newest full tests" : "Every full test"} of ${info.host}, with the changes your team marked.`} action={spends(role) && <Button size="small" icon="plus" onClick={() => setMarking(true)}>Mark a change</Button>}>
        {history.length > 1 ? <Trend points={history} notes={data.notes} current={info.uuid} /> : <p className="text-fg-2">{info.subject ? "The grade over time appears when you press Test again and test a new version." : "The grade over time appears after the next test of this website."}</p>}
        {data.rescaled && <p className="text-meta text-fg-2">Tests from before or after a change in how visitors judge or how grades are worked out aren’t shown, because the numbers don’t compare.</p>}
        {data.more && <p className="text-meta text-fg-2">There are older tests that aren’t shown.</p>}
        {data.notes.length > 0 && <NoteList numbered notes={[...data.notes].sort((a, b) => a.at - b.at)} />}
      </Block>
      {/* A novel isn’t measured against a website, nor one story against another. */}
      {!byParts(run) && <Benchmarks host={called(info)} grade={card.overall} others={data.others} cut={data.othersMore} ad={ad} />}
      {marking && <NoteSheet host={info.host} onClose={() => setMarking(false)} />}
    </div>
  );
}

type Point = { uuid: string; date: number; score: number };
/** One axis: grade from the lowest band shown to 100. Dates are spaced by time, so a long gap looks long. */
function Trend({ points, notes, current }: { points: Point[]; notes: Note[]; current: string }) {
  const box = useRef<HTMLElement>(null), [W, setW] = useState(720);
  useLayoutEffect(() => { const el = box.current!, fit = () => setW(Math.max(260, Math.min(720, el.clientWidth - 24))), seen = new ResizeObserver(fit); fit(); seen.observe(el); return () => seen.disconnect(); }, []);
  const w = useWords(), H = 210, left = 34, right = 16, top = 26, bottom = 30, low = Math.max(0, Math.min(60, Math.floor((Math.min(...points.map((p) => p.score)) - 5) / 10) * 10));
  const sorted = [...notes].sort((a, b) => a.at - b.at), first = Math.min(points[0]!.date, ...sorted.map((n) => n.at)), last = Math.max(points.at(-1)!.date, ...sorted.map((n) => n.at)), span = Math.max(1, last - first);
  const x = (t: number) => left + ((t - first) / span) * (W - left - right), y = (g: number) => top + (1 - (g - low) / (100 - low)) * (H - top - bottom);
  const lines = [low, ...[60, 70, 80, 90].filter((g) => g > low), 100];
  return (
    <figure ref={box} className="m-0 rounded-card border border-line-2 p-3">
      <svg viewBox={`0 0 ${W} ${H}`} className="h-auto w-full overflow-visible" role="group" aria-label={`Grades, oldest first: ${points.map((p) => `${Math.round(p.score)} on ${day(p.date)}`).join(", ")}`} style={{ fontVariantNumeric: "tabular-nums" }}>
        {lines.map((g) => <g key={g} className="text-fg-3"><line x1={left} x2={W - right} y1={y(g)} y2={y(g)} stroke="currentColor" strokeOpacity={0.25} /><text x={left - 6} y={y(g) + 4} textAnchor="end" fontSize={11} fill="currentColor">{g}</text></g>)}
        {sorted.map((n, i) => <g key={n.id} className="text-fg-2"><line x1={x(n.at)} x2={x(n.at)} y1={top - 6} y2={H - bottom} stroke="currentColor" strokeDasharray="3 3" strokeOpacity={0.6} /><circle cx={x(n.at)} cy={top - 14} r={8} fill="currentColor" fillOpacity={0.15} /><text x={x(n.at)} y={top - 10} textAnchor="middle" fontSize={10.5} fontWeight={600} fill="currentColor">{i + 1}</text><title>{`${day(n.at)}: ${n.text}`}</title></g>)}
        <polyline points={points.map((p) => `${x(p.date)},${y(p.score)}`).join(" ")} fill="none" strokeWidth={2} className="stroke-leaf" />
        {points.map((p) => { const me = p.uuid === current; return (
          <a key={p.uuid} href={`/app/tests/${p.uuid}`} aria-label={`${Math.round(p.score)} on ${day(p.date)}${me ? ", this test" : ""}`}>
            <circle cx={x(p.date)} cy={y(p.score)} r={12} fill="transparent" />
            <circle cx={x(p.date)} cy={y(p.score)} r={me ? 6 : 4} strokeWidth={me ? 3 : 2} className={me ? "fill-surface stroke-leaf" : "fill-leaf stroke-surface"} />
            <text x={x(p.date)} y={y(p.score) - 10} textAnchor="middle" fontSize={11.5} fontWeight={me ? 700 : 500} className="fill-fg">{Math.round(p.score)}</text>
            {me && <text x={x(p.date)} y={H - bottom + 26} textAnchor="middle" fontSize={11} className="fill-fg-2">This test</text>}
          </a>
        ); })}
        <text x={left} y={H - bottom + 14} fontSize={11} className="fill-fg-3">{day(first)}</text>
        <text x={W - right} y={H - bottom + 14} textAnchor="end" fontSize={11} className="fill-fg-3">{day(last)}</text>
      </svg>
      <figcaption className="pt-1 text-meta text-fg-2">Out of 100. Grades from simulated {w.many} move a few points between tests even when nothing changed.{notes.length ? " Numbered lines are changes your team marked." : ""}</figcaption>
    </figure>
  );
}

const MOST = 8;
export function Benchmarks({ host, grade, others, cut, ad }: { host: string; grade: number; others: { host: string; grade: number }[]; /** Older tests weren't read. */ cut: boolean; /** The grades are of search ads. */ ad?: boolean }) {
  const w = useWords(), b = benchmark(grade, others), rows = [...b.others.map((o) => ({ ...o, me: false })), { host, grade, me: true }].sort((x, y) => y.grade - x.grade);
  const shown = rows.slice(0, MOST), all = shown.some((r) => r.me) ? shown : [...shown.slice(0, MOST - 1), rows.find((r) => r.me)!];
  const gap = b.median === null ? 0 : Math.round(grade) - Math.round(b.median), ordinal = new Intl.PluralRules("en", { type: "ordinal" }), suffix = { one: "st", two: "nd", few: "rd", other: "th" } as Record<string, string>;
  return (
    <Block heading={ad ? "Against your other search ads" : "Against your other sites"} note={`The newest ${ad ? "search ad " : ""}grade of each ${ad ? "business" : "website"} your team has tested. Different ${w.many} or settings move a grade, so read it as a guide.`}>
      {!b.others.length ? <p className="text-fg-2">{ad ? "Test a search ad for another business and its grade shows here beside this one." : "Test another website and its grade shows here beside this one."}</p> : <>
        <p>This {ad ? "ad" : "site"} is <b className="tabular-nums">{b.rank}{suffix[ordinal.select(b.rank)]}</b> of {rows.length}{b.median !== null && <>, {gap === 0 ? "level with" : <><b className="tabular-nums">{Math.abs(gap)}</b> points {gap > 0 ? "above" : "below"}</>} the middle of your other {ad ? "ads" : "sites"} (<span className="tabular-nums">{Math.round(b.median)}</span>)</>}.</p>
        <ul className="flex flex-col gap-1.5" aria-label={ad ? "Grades of your search ads" : "Grades of your sites"}>
          {all.map((r) => <li key={r.host} className={cx("grid grid-cols-[minmax(0,200px)_minmax(0,1fr)_64px] items-center gap-3", r.me && "font-semibold")}>
            <span className="truncate">{r.host}{r.me && <span className="font-normal text-fg-2"> · this test</span>}</span>
            <span className="h-2 overflow-hidden rounded-full bg-press"><span className={cx("block h-full rounded-full", r.me ? "bg-leaf" : "bg-line-3")} style={{ width: `${Math.max(1, r.grade)}%` }} /></span>
            <span className="text-right tabular-nums">{Math.round(r.grade)} <span className="font-normal text-fg-2">{letter(r.grade)}</span></span>
          </li>)}
        </ul>
        {rows.length > all.length && <p className="text-meta text-fg-2">{rows.length - all.length} more on the <Link href="/app/projects?view=dashboard" className="underline underline-offset-2">dashboard</Link>.</p>}
      </>}
      {cut && <p className="text-meta text-fg-2">Some older tests aren’t counted here, so {ad ? "an ad" : "a website"} may be missing.</p>}
    </Block>
  );
}
