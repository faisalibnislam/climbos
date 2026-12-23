"use client";
// Which Claude model does which job. The platform owner also sees what each costs; a team that may choose its own doesn't.
import type { ReactNode } from "react";
import { estimate, estimateJob, inTest, jobs, likelyVisit, model, models, type Job, type ModelUse } from "@climbos/engine";
import { About } from "@/lib/format";
import { siteCost } from "@/lib/more-cost";
import { Card, Pad, Row, Select, Tip } from "@/ui/kit";

const usd = (v: number) => `$${v > 0 && v < 0.001 ? "0.001" : v < 0.1 ? v.toFixed(3) : v.toFixed(2)}`;
const perMillion = (v: number) => `$${v < 1 ? v.toFixed(2) : v}`;
export const allOn = (id: string) => Object.fromEntries(jobs.map((j) => [j.id, id])) as ModelUse;

const haiku = "claude-haiku-5-5", sonnet = "claude-sonnet-5-6", opus = "claude-opus-5-6";
/** Starting points. Every job can be changed after. */
const PRESETS: { title: string; note: string; use: ModelUse }[] = [
  { title: "Lowest cost", note: "Haiku plays the visitors. Expect it to miss more.", use: { ...allOn(haiku), prepare: sonnet, report: sonnet, check: sonnet } },
  { title: "Balanced", note: "Sonnet plays the visitors, and Opus writes the report.", use: { ...allOn(sonnet), people: haiku, situations: haiku, report: opus } },
  { title: "Recommended", note: "Opus where judgement matters, and cheaper models for the rest.", use: { ...allOn(opus), people: haiku, situations: haiku, prepare: sonnet, questions: sonnet, translate: sonnet } },
];
const sameUse = (a: ModelUse, b: ModelUse) => jobs.every((j) => a[j.id] === b[j.id]);

const deck = likelyVisit({ subject: { type: "deck" } });
type Spent = Partial<Record<string, { cost: number; calls: number }>>;
export function ModelJobs({ use, onChange, disabled, note, amounts, visitors, spent }: { use: ModelUse; onChange: (use: ModelUse) => void; disabled: boolean; note: ReactNode; /** Whether to show what each costs at Anthropic. For the platform owner. */ amounts?: boolean; visitors: number; /** What each job really cost in 30 days, in micro-dollars. */ spent?: Spent }) {
  const cost = (dollars: number, units: number) => <span className="text-right tabular-nums">{amounts ? <>{usd(dollars)} at Anthropic<span className="block text-fg-2">{About(units)}</span></> : About(units)}</span>, rows = (list: Job[]) => list.map((id) => {
    const j = jobs.find((x) => x.id === id)!, was = spent?.[id];
    return (
      <Row key={id} title={j.title} note={<>{j.note} <span className="whitespace-nowrap">{j.suits}.</span></>}>
        {spent && (was ? <Tip text={`${was.calls.toLocaleString()} ${was.calls === 1 ? "request" : "requests"}`}><span tabIndex={0} className="w-20 text-right tabular-nums text-fg-2">{usd(was.cost / 1e6)}</span></Tip> : <span className="w-20 text-right tabular-nums text-fg-2">–</span>)}
        {amounts && <span className="w-16 text-right tabular-nums">{usd(estimateJob(id, use, visitors))}</span>}
        <Select label={j.title} className="w-44" disabled={disabled} value={use[id]} options={models.map((m) => m.id)} title={(x) => model(x).title} onChange={(x) => onChange({ ...use, [id]: x })} />
      </Row>
    );
  });
  const head = amounts && <div className="flex items-center justify-end gap-2 px-4 py-2 text-meta text-fg-2">{spent && <span className="w-20 text-right">Last 30 days</span>}<span className="w-16 text-right">Estimate</span><span className="w-44" /></div>;
  return (
    <>
      <Card title="Which model does what" note={note}>
        <Pad className="flex flex-col gap-2 sm:flex-row">
          {PRESETS.map((p) => { const on = sameUse(p.use, use); return <button key={p.title} type="button" aria-pressed={on} disabled={disabled} onClick={() => onChange(p.use)} className={`flex flex-1 flex-col gap-0.5 rounded-control border p-3 text-left disabled:opacity-45 ${on ? "border-leaf bg-lime-soft" : "border-line-2 hover:border-line-3 hover:bg-surface-2"}`}><span className="flex justify-between gap-2 font-medium">{p.title}{amounts && <span className="tabular-nums">{usd(estimate(p.use, visitors))}</span>}</span><span className="text-meta text-fg-2">{p.note}</span></button>; })}
        </Pad>
        {head}
        {rows(inTest)}
        <Row title={`A website test with ${visitors} visitors`} note="An estimate. A long or slow site takes more.">{cost(estimate(use, visitors), siteCost(use, visitors))}</Row>
        <Row title={`A deck or proposal test with ${visitors} readers`} note="Turning a page is quick, so readers take more steps.">{cost(estimate(use, visitors, deck), siteCost(use, visitors, deck))}</Row>
      </Card>
      <Card title="Before and after a test" note={amounts ? "Estimates are for ten new visitors, one question and one translated report." : "Writing visitors, answering questions and translating reports."}>{rows(jobs.map((j) => j.id).filter((id) => !inTest.includes(id)))}</Card>
    </>
  );
}

const cell = "px-4 py-3 text-right tabular-nums align-top";
export function ModelPrices() {
  return (
    <Card title="All the models" note="Anthropic’s prices for a million tokens, checked on December 24, 2026. A new model can notice other things, so compare grades within one model. Older ones than these cost the same or more and aren’t offered.">
      <div className="overflow-x-auto"><table className="w-full min-w-160 text-left text-ui">
        <thead><tr className="border-b border-line-2 text-meta text-fg-2"><th className="px-4 py-2.5 font-medium">Model</th>{["Speed", "Input", "Read again", "Output", "10 visits"].map((h) => <th key={h} className="px-4 py-2.5 text-right font-medium">{h}</th>)}</tr></thead>
        <tbody>{models.map((m) => <tr key={m.id} className="border-b border-line last:border-0"><th scope="row" className="px-4 py-3 align-top font-medium">{m.title}<span className="block max-w-84 font-normal text-fg-2">{m.note}</span></th><td className={cell}>{m.speed}</td><td className={cell}>{perMillion(m.input)}</td><td className={cell}>{perMillion(m.cacheRead)}</td><td className={cell}>{perMillion(m.output)}</td><td className={cell}>{usd(estimateJob("visitors", allOn(m.id), 10))}</td></tr>)}</tbody>
      </table></div>
    </Card>
  );
}
