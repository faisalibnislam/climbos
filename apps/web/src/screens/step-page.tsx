"use client";
// One step of the hill, at ?at=N on a report: who stopped there, what they saw last, and the problems found there with their fixes.
import { useEffect, useMemo, useRef, useState } from "react";
import { completed, leaveTone, title, type Finding, type Run, type Visit } from "@climbos/engine";
import { faces, findingsAt, lastWords, leftWords, ledges, pageKey, pageName, reasons, stepTitle, TERRACES } from "@/lib/climb";
import { lower, plural } from "@/lib/format";
import { wordsOf } from "@/lib/test-types";
import { hillButton, hillLight, HillScene, HillText } from "@/ui/hill";
import { Button, Copy, cx, Icon, Tag } from "@/ui/kit";
import { severity } from "./problems";
import { arrows, Face, first, More, type OpenVisit } from "./result-hill";
import { StepPicture } from "./test";
import { Badge } from "./visitors";

const TOP = [0.78], MOST = 6, FIRST = 3;
/** The terrace an address asks for, or null for the whole hill. */
export const stepAsked = (at: string | null): number | null => (at !== null && /^\d$/.test(at) && Number(at) < TERRACES ? Number(at) : null);

export function StepPage({ run, id, at, onAt, onBack, watch, onFinding }: { run: Run; id: string; at: number; /** Another step. */ onAt: (n: number) => void; onBack: () => void; watch?: OpenVisit; /** Opens a problem where the report explains it. */ onFinding?: (f: Finding) => void }) {
  const all = useMemo(() => ledges(run), [run]), { people, page: label } = all[at]!, w = wordsOf(run.setup), found = useMemo(() => findingsAt(run, people), [run, people]);
  const taken = all.filter((l) => l.people.length), before = taken.filter((l) => l.n < at).at(-1), after = taken.find((l) => l.n > at), [more, setMore] = useState(false), [every, setEvery] = useState(false), shown = more ? people : people.slice(0, MOST);
  const heading = useRef<HTMLHeadingElement>(null), list = useRef<HTMLDivElement>(null);
  // Each step reads like a page of its own: its title is said, and it starts at the top.
  useEffect(() => { setMore(false); setEvery(false); heading.current?.focus({ preventScroll: true }); heading.current?.closest("[data-report]")?.scrollTo?.({ top: 0 }); }, [at]);
  const person = (v: Visit) => { const go = () => list.current?.querySelector(`[data-card="${v.id}"]`)?.scrollIntoView({ block: "center" }); if (people.indexOf(v) >= MOST && !more) { setMore(true); requestAnimationFrame(go); } else go(); };
  const stand = faces([people], () => 6)[0]!, talk = people.length <= 3, why = reasons(run.setup, people);
  const same = people.filter((v) => pageKey(v.steps.at(-1)!.url) === pageKey(people[0]!.steps.at(-1)!.url)).length === people.length;
  // The label is a page only on a website's hill, and only when most of them stopped on it.
  const pages = !label || run.setup.subject || at === TERRACES - 1 || (!same && /^\d+ pages$/.test(label)) ? "" : `${people.length === 1 ? "They were" : same ? "They were all" : "Most were"} on “${label}”.`;
  return (
    <div>
      <HillScene flow low label={stepTitle(at, people)} tops={TOP} words={<>
        <button type="button" onClick={onBack} className={cx(hillButton, hillLight, "mb-5 !px-4")}><Icon name="chevron-left" size={12} />Back to the whole hill</button>
        <h2 ref={heading} tabIndex={-1} className="text-balance font-display text-[32px] leading-[1.08] tracking-[-0.02em] outline-none @min-[700px]:text-[42px]">{stepTitle(at, people)}</h2>
        {people.length > 0 && <HillText>{pages && `${pages} `}{at < TERRACES - 1 && `Why they left: ${why.map((r) => `${lower(r.why)}${why.length > 1 ? ` (${r.n})` : ""}`).join(", ")}.`}</HillText>}
        <nav aria-label="Steps of the hill" className="mt-4 flex flex-wrap gap-2">
          <button type="button" disabled={!before} onClick={() => onAt(before!.n)} className={cx(hillButton, hillLight, "!px-4 disabled:opacity-45")}><Icon name="chevron-left" size={12} />Previous step</button>
          <button type="button" disabled={!after} onClick={() => onAt(after!.n)} className={cx(hillButton, hillLight, "!px-4 disabled:opacity-45")}>Next step<Icon name="chevron-right" size={12} /></button>
        </nav>
      </>}>
        <div role="toolbar" aria-label={`${w.Many} who stopped here`} onKeyDown={(e) => arrows(e)} className="absolute inset-x-0 mx-auto hidden max-w-[1320px] -translate-y-full items-end justify-center gap-4 px-gutter pb-2 @min-[700px]:flex @min-[1180px]:pl-[620px]" style={{ top: `${TOP[0]! * 100}%` }}>
          {stand.shown.map((v, n) => (
            <div key={v.id} className="flex min-w-0 max-w-[290px] flex-col items-center gap-2">
              {talk && lastWords(v) && <p dir="auto" className="hidden rounded-panel bg-white px-3 py-2 text-[#171f13] shadow-[0_6px_18px_rgb(23_31_19/0.14)] @min-[1180px]:line-clamp-4">“{lastWords(v)}”</p>}
              <Face visit={v} label={`${v.persona.name}, ${leftWords(run.setup, v)}`} tab={n ? -1 : 0} onClick={() => person(v)} />
              <span aria-hidden className="max-w-full truncate rounded-chip bg-white px-2 py-0.5 text-meta font-medium text-[#171f13]">{first(v)}</span>
            </div>
          ))}
          {stand.more > 0 && <div className="pb-7"><More n={stand.more} label={`${stand.more} more in the list below`} tab={-1} onClick={() => { setMore(true); list.current?.scrollIntoView({ block: "start" }); }} /></div>}
        </div>
      </HillScene>
      <div ref={list} className="mx-auto flex w-full max-w-[1080px] flex-col gap-10 px-gutter pb-12 pt-8">
        {people.length > 0 && <section className="flex flex-col gap-3">
          <h2 className="text-title">{at === TERRACES - 1 ? "What they said at the end" : "What they saw last"}</h2>
          <ul className="grid gap-3.5 @min-[640px]/page:grid-cols-2 @min-[1024px]/page:grid-cols-3">{shown.map((v) => <Last key={v.id} run={run} id={id} visit={v} watch={watch} />)}</ul>
          {people.length > shown.length && <Button size="large" className="self-start" onClick={() => setMore(true)}>Show all {people.length}</Button>}
        </section>}
        <section className="flex flex-col gap-3">
          <div><h2 className="text-title">{found.length ? `${plural(found.length, "problem")} found here` : "No problems found here"}</h2><p className="text-fg-2">{found.length ? `Met by these ${w.many}, or on the ${run.setup.subject ? "place" : "page"} where they stopped.` : `The report has no problem from these ${w.many}.`}</p></div>
          {(every ? found : found.slice(0, FIRST)).map((f, n) => <Fixing key={f.id} run={run} finding={f} main={n === 0} onOpen={onFinding && (() => onFinding(f))} />)}
          {!every && found.length > FIRST && <Button size="large" className="self-start @max-[768px]/page:h-11" onClick={() => setEvery(true)}>Show all {found.length} problems</Button>}
        </section>
        <Button size="large" icon="chevron-left" className="self-start @max-[768px]/page:h-11" onClick={onBack}>Back to the whole hill</Button>
      </div>
    </div>
  );
}

function Last({ run, id, visit: v, watch }: { run: Run; id: string; visit: Visit; watch?: OpenVisit }) {
  const step = v.steps.at(-1)!, said = lastWords(v), phone = v.device === "phone";
  return (
    <li data-card={v.id} className="flex min-w-0 flex-col overflow-hidden rounded-card border border-line-2 bg-surface">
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
