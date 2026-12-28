"use client";
// Everyone whose visit ended the same way, at ?at=N on a report: what they saw last, and the problems they met with their fixes.
import { useEffect, useMemo, useRef, useState } from "react";
import { completed, leaveTone, title, type Finding, type Run, type Visit } from "@climbos/engine";
import { findingsAt, lastWords, leftWords, ledges, pageKey, pageName, reasons, stepTitle, ENDS } from "@/lib/climb";
import { lower, plural } from "@/lib/format";
import { wordsOf } from "@/lib/test-types";
import { Button, Copy, cx, FRAME, Icon, Tag } from "@/ui/kit";
import { severity } from "./problems";
import type { OpenVisit } from "./result-hill";
import { StepPicture } from "./test";
import { Badge } from "./visitors";

const MOST = 6, FIRST = 3;
/** The end an address asks for, or null for the whole report. */
export const stepAsked = (at: string | null): number | null => (at !== null && /^\d$/.test(at) && Number(at) < ENDS ? Number(at) : null);

export function StepPage({ run, id, at, onAt, onBack, watch, onFinding }: { run: Run; id: string; at: number; /** Another end. */ onAt: (n: number) => void; onBack: () => void; watch?: OpenVisit; /** Opens a problem where the report explains it. */ onFinding?: (f: Finding) => void }) {
  const all = useMemo(() => ledges(run), [run]), { people, page: label } = all[at]!, w = wordsOf(run.setup), found = useMemo(() => findingsAt(run, people), [run, people]);
  const [more, setMore] = useState(false), [every, setEvery] = useState(false), shown = more ? people : people.slice(0, MOST);
  const heading = useRef<HTMLHeadingElement>(null);
  // Each reads like a page of its own: its title is said, and it starts at the top.
  useEffect(() => { setMore(false); setEvery(false); heading.current?.focus({ preventScroll: true }); heading.current?.closest("[data-report]")?.scrollTo?.({ top: 0 }); }, [at]);
  const why = reasons(run.setup, people);
  const same = people.filter((v) => pageKey(v.steps.at(-1)!.url) === pageKey(people[0]!.steps.at(-1)!.url)).length === people.length;
  // It is a page only on a website, and only when most of them stopped on it.
  const pages = !label || run.setup.subject || at === ENDS - 1 || (!same && /^\d+ pages$/.test(label)) ? "" : `${people.length === 1 ? "They were" : same ? "They were all" : "Most were"} on “${label}”.`;
  return (
    <div>
      <header className="px-gutter pt-6"><div className={cx("mx-auto w-full", FRAME)}>
        <Button size="large" icon="chevron-left" className="@max-[768px]/page:h-11" onClick={onBack}>Back to the report</Button>
        <h2 ref={heading} tabIndex={-1} className="mt-4 text-balance font-display text-[30px] leading-[1.1] tracking-[-0.015em] outline-none">{stepTitle(run, at, people)}</h2>
        {people.length > 0 && at < ENDS - 1 && <p className="mt-1.5 max-w-[72ch] text-pretty text-fg-2">{pages && `${pages} `}Why they left: {why.map((r) => `${lower(r.why)}${why.length > 1 ? ` (${r.n})` : ""}`).join(", ")}.</p>}
        <nav aria-label="How visits ended" className="mt-4 flex flex-wrap gap-1.5">
          {all.map((l) => <button key={l.n} type="button" aria-current={l.n === at ? "page" : undefined} disabled={!l.people.length} onClick={() => onAt(l.n)} className={cx("h-10 rounded-control border px-3 font-medium disabled:opacity-50 @max-[768px]/page:h-11", l.n === at ? "border-leaf bg-lime-soft text-fg" : "border-line-2 text-fg-2 enabled:hover:bg-hover enabled:hover:text-fg")}>{l.label} <span className="font-normal tabular-nums">{l.people.length}</span></button>)}
        </nav>
      </div></header>
      <div className="px-gutter pb-12 pt-8"><div className={cx("mx-auto flex w-full flex-col gap-10", FRAME)}>
        {people.length > 0 && <section className="flex flex-col gap-3">
          <h2 className="text-title">{at === ENDS - 1 ? "What they said at the end" : "What they saw last"}</h2>
          <ul className="grid gap-3.5 @min-[640px]/page:grid-cols-2 @min-[1024px]/page:grid-cols-3">{shown.map((v) => <Last key={v.id} run={run} id={id} visit={v} watch={watch} />)}</ul>
          {people.length > shown.length && <Button size="large" className="self-start" onClick={() => setMore(true)}>Show all {people.length}</Button>}
        </section>}
        <section className="flex flex-col gap-3">
          <div><h2 className="text-title">{found.length ? `${plural(found.length, "problem")} found here` : "No problems found here"}</h2><p className="text-fg-2">{found.length ? `Met by these ${w.many}, or on the ${run.setup.subject ? "place" : "page"} where they stopped.` : `The report has no problem from these ${w.many}.`}</p></div>
          {(every ? found : found.slice(0, FIRST)).map((f, n) => <Fixing key={f.id} run={run} finding={f} main={n === 0} onOpen={onFinding && (() => onFinding(f))} />)}
          {!every && found.length > FIRST && <Button size="large" className="self-start @max-[768px]/page:h-11" onClick={() => setEvery(true)}>Show all {found.length} problems</Button>}
        </section>
        <Button size="large" icon="chevron-left" className="self-start @max-[768px]/page:h-11" onClick={onBack}>Back to the report</Button>
      </div></div>
    </div>
  );
}

function Last({ run, id, visit: v, watch }: { run: Run; id: string; visit: Visit; watch?: OpenVisit }) {
  const step = v.steps.at(-1)!, said = lastWords(v), phone = v.device === "phone";
  return (
    <li className="flex min-w-0 flex-col overflow-hidden rounded-card border border-line-2 bg-surface">
      <div className="grid h-40 place-items-center overflow-hidden border-b border-line bg-surface-2"><StepPicture run={id} visit={v} step={step} className={phone ? "h-40" : "w-full self-start"} /></div>
      <div className="flex flex-1 flex-col gap-2 p-4">
        <div className="flex items-center gap-2.5"><Badge person={v.persona} size={32} /><div className="min-w-0"><p className="truncate font-semibold">{v.persona.name}</p><p className="truncate text-meta text-fg-2">{v.persona.age}{v.persona.occupation && `, ${lower(v.persona.occupation)}`}</p></div></div>
        {said && <blockquote dir="auto" className="break-words">“{said}”</blockquote>}
        <p className="mt-auto text-meta text-fg-2"><span className={cx("font-medium", leaveTone(v.leaveReason) === "bad" && "text-red")}>{leftWords(run.setup, v).replace(/^l/, "L")}</span> after {plural(v.steps.length, "step")}, on “{pageName(run, step)}”</p>
        {watch && <Button size="large" icon="play" className="self-start @max-[768px]/page:h-11" onClick={() => watch(v.id, v.steps.length - 1)}>Watch the visit</Button>}
      </div>
    </li>
  );
}
function Fixing({ run, finding: f, main, onOpen }: { run: Run; finding: Finding; main: boolean; onOpen?: () => void }) {
  const look = severity[f.severity], w = wordsOf(run.setup);
  return (
    <article className="flex flex-col gap-2 rounded-card border border-line-2 bg-surface p-5">
      <div className="flex flex-wrap items-center gap-2"><Tag text={title("severity", f.severity)} icon={look.icon} tone={look.tone} /><span className="text-meta text-fg-2">{f.visitors.length} of {plural(completed(run).length, w.one)} hit it</span></div>
      <h3 className="text-title">{f.title}</h3><p className="text-fg-2">{f.detail}</p>
      <div className="mt-1 rounded-control bg-lime-soft p-3.5"><p className="font-semibold">Fix ({f.effort} effort)</p><p>{f.recommendation}</p></div>
      <div className="flex flex-wrap gap-2 pt-1 [&>button]:h-10 @max-[768px]/page:[&>button]:h-11"><Copy text={`${f.title}\n\n${f.recommendation}`} label="Copy the fix" kind={main ? "primary" : undefined} />{onOpen && <Button onClick={onOpen}>Open the problem</Button>}</div>
    </article>
  );
}
