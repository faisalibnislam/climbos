"use client";
// Which Claude model does which job, and what each costs. Only climbOS staff and the teams they allow see this.
import type { ReactNode } from "react";
import { estimate, estimateJob, jobs, model, models, type ModelUse } from "@climbos/engine";
import { Card, Row, Select } from "@/ui/kit";

const usd = (v: number) => `$${v < 0.1 ? v.toFixed(3) : v.toFixed(2)}`;
const perMillion = (v: number) => `$${v < 1 ? v.toFixed(2) : v}`;

export function ModelJobs({ use, onChange, disabled, note, share, visitors }: { use: ModelUse; onChange: (use: ModelUse) => void; disabled: boolean; note: ReactNode; share: number; visitors: number }) {
  const total = estimate(use, visitors);
  return (
    <Card title="Which model does what" note={note}>
      {jobs.map((j) => (
        <Row key={j.id} title={j.title} note={j.note}>
          <span className="w-16 text-right tabular-nums text-fg-2">{usd(estimateJob(j.id, use, visitors))}</span>
          <Select label={j.title} className="w-50" disabled={disabled} value={use[j.id]} options={models.map((m) => m.id)} title={(id) => model(id).title} onChange={(id) => onChange({ ...use, [j.id]: id })} />
        </Row>
      ))}
      <Row title={`A test with ${visitors} visitors`} note="An estimate, without creating visitors. A long or slow site takes more."><span className="text-right tabular-nums">{usd(total)} at Anthropic{share > 1 && <span className="block text-fg-2">{usd(total * share)} of credit</span>}</span></Row>
    </Card>
  );
}

const cell = "px-4 py-3 text-right tabular-nums align-top";
export function ModelPrices() {
  return (
    <Card title="All the models" note="Anthropic’s prices for a million tokens, checked on December 20, 2026. Older models cost the same or more, so they aren’t offered.">
      <div className="overflow-x-auto"><table className="w-full min-w-160 text-left text-ui">
        <thead><tr className="border-b border-line-2 text-meta text-fg-2"><th className="px-4 py-2.5 font-medium">Model</th>{["Speed", "Input", "Read again", "Output", "10 visits"].map((h) => <th key={h} className="px-4 py-2.5 text-right font-medium">{h}</th>)}</tr></thead>
        <tbody>{models.map((m) => <tr key={m.id} className="border-b border-line last:border-0"><th scope="row" className="px-4 py-3 align-top font-medium">{m.title}<span className="block max-w-84 font-normal text-fg-2">{m.note}</span></th><td className={cell}>{m.speed}</td><td className={cell}>{perMillion(m.input)}</td><td className={cell}>{perMillion(m.cacheRead)}</td><td className={cell}>{perMillion(m.output)}</td><td className={cell}>{usd(estimateJob("visitors", { people: m.id, prepare: m.id, visitors: m.id, report: m.id }, 10))}</td></tr>)}</tbody>
      </table></div>
    </Card>
  );
}
