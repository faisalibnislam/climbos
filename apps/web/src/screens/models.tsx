"use client";
// Which Claude model does which job. The platform owner also sees what each costs; a team that may choose its own doesn't.
import type { ReactNode } from "react";
import { inTest, jobs, likelyVisit, model, models, type Job, type ModelUse } from "@climbos/engine";
import type { Figures } from "@/lib/costs";
import { About } from "@/lib/format";
import { siteCost, type Costs } from "@/lib/more-cost";
import { PRESETS, RECOMMENDED } from "@/lib/presets";
import { Card, Pad, Row, Select, Tip } from "@/ui/kit";

const usd = (v: number) => `$${v > 0 && v < 0.001 ? "0.001" : v < 0.1 ? v.toFixed(3) : v.toFixed(2)}`;
const perMillion = (v: number) => `$${v < 1 ? v.toFixed(2) : v}`;
const sameUse = (a: ModelUse, b: ModelUse) => jobs.every((j) => a[j.id] === b[j.id]);

const deck = likelyVisit({ subject: { type: "deck" } });
type Spent = Partial<Record<string, { cost: number; calls: number }>>;
export function ModelJobs({ use, onChange, disabled, note, costs, amounts, visitors, spent }: { use: ModelUse; onChange: (use: ModelUse) => void; disabled: boolean; note: ReactNode; /** What tests take with these models. Missing while it is worked out. */ costs?: Costs; /** What each costs at Anthropic. For the platform owner. */ amounts?: Figures | null; visitors: number; /** What each job really cost in 30 days, in micro-dollars. */ spent?: Spent }) {
  const cost = (dollars: number | undefined, units: number | undefined) => units === undefined ? <span className="text-fg-2">…</span> : <span className="text-right tabular-nums">{dollars !== undefined ? <>{usd(dollars)} at Anthropic<span className="block text-fg-2">{About(units)}</span></> : About(units)}</span>, rows = (list: Job[]) => list.map((id) => {
    const j = jobs.find((x) => x.id === id)!, was = spent?.[id];
    return (
      <Row key={id} end title={j.title} note={<>{j.note} <span className="whitespace-nowrap">{model(RECOMMENDED[id]).title.replace("Claude ", "")} is recommended.</span></>}>
        {spent && (was ? <Tip text={`${was.calls.toLocaleString()} ${was.calls === 1 ? "request" : "requests"}`}><span tabIndex={0} className="w-20 text-right tabular-nums text-fg-2">{usd(was.cost / 1e6)}</span></Tip> : <span className="w-20 text-right tabular-nums text-fg-2">–</span>)}
        {amounts !== undefined && <span className="w-16 text-right tabular-nums">{amounts ? usd(amounts.jobs[id]) : "…"}</span>}
        <Select label={j.title} className="w-44" disabled={disabled} value={use[id]} best={RECOMMENDED[id]} options={models.map((m) => m.id)} title={(x) => model(x).title} onChange={(x) => onChange({ ...use, [id]: x })} />
      </Row>
    );
  });
  const head = amounts !== undefined && <div className="flex items-center justify-end gap-2 px-4 py-2 text-meta text-fg-2">{spent && <span className="w-20 text-right">Last 30 days</span>}<span className="w-16 text-right">Estimate</span><span className="w-44" /></div>;
  return (
    <>
      <Card title="Which model does what" note={note}>
        <Pad className="grid gap-2 @md/page:grid-cols-2 @4xl/page:grid-cols-4">
          {PRESETS.map((p, n) => { const on = sameUse(p.use, use); return <button key={p.title} type="button" aria-pressed={on} disabled={disabled} onClick={() => onChange(p.use)} className={`flex flex-col gap-0.5 rounded-control border p-3 text-left disabled:opacity-45 ${on ? "border-leaf bg-lime-soft" : "border-line-2 hover:border-line-3 hover:bg-surface-2"}`}><span className="flex justify-between gap-2 font-medium">{p.title}{amounts && <span className="tabular-nums">{usd(amounts.presets[n]!)}</span>}</span><span className="text-meta text-fg-2">{p.note}</span></button>; })}
        </Pad>
        {head}
        {rows(inTest)}
        <Row title={`A website test with ${visitors} visitors`} note="An estimate. A long or slow site takes more.">{cost(amounts?.site, costs && siteCost(costs, visitors))}</Row>
        <Row title={`A deck or proposal test with ${visitors} readers`} note="Turning a page is quick, so readers take more steps.">{cost(amounts?.deck, costs && siteCost(costs, visitors, deck))}</Row>
      </Card>
      <Card title="Before and after a test" note={amounts !== undefined ? "Estimates are for ten new visitors, one question and one translated report." : "Writing visitors, answering questions and translating reports."}>{rows(jobs.map((j) => j.id).filter((id) => !inTest.includes(id)))}</Card>
    </>
  );
}

const cell = "px-4 py-3 text-right tabular-nums align-top";
export function ModelPrices({ prices }: { prices: Figures["models"] }) {
  return (
    <Card title="All the models" note="Anthropic’s prices for a million tokens, checked on December 24, 2026. A new model can notice other things, so compare grades within one model. Older ones than these cost the same or more and aren’t offered.">
      <div tabIndex={0} role="group" aria-label="Table" className="overflow-x-auto"><table className="w-full min-w-160 text-left text-ui">
        <thead><tr className="border-b border-line-2 text-meta text-fg-2"><th className="px-4 py-2.5 font-medium">Model</th>{["Speed", "Input", "Read again", "Output", "10 visits"].map((h) => <th key={h} className="px-4 py-2.5 text-right font-medium">{h}</th>)}</tr></thead>
        <tbody>{models.flatMap((m) => { const c = prices.find((x) => x.id === m.id); return c ? [{ ...m, ...c }] : []; }).map((m) => <tr key={m.id} className="border-b border-line last:border-0"><th scope="row" className="px-4 py-3 align-top font-medium">{m.title}<span className="block max-w-84 font-normal text-fg-2">{m.note}</span></th><td className={cell}>{m.speed}</td><td className={cell}>{perMillion(m.input)}</td><td className={cell}>{perMillion(m.cacheRead)}</td><td className={cell}>{perMillion(m.output)}</td><td className={cell}>{usd(m.visits)}</td></tr>)}</tbody>
      </table></div>
    </Card>
  );
}
