// One score with its explanation: the number, the plain calculation, and on
// demand the factors, positives, negatives, missing data, source
// reliability, freshness and confidence. Every figure is from the stored
// explanation (packages/leads/src/intel/scores.ts); a missing score says so.

import { Disclosure } from "@/components/ui";
import { NOT_AVAILABLE, PART_LABEL, type Explanation, type ScorePart } from "@/lib/intel";

const HELP: Record<ScorePart | "opportunity", string> = {
  fit: "How well the company matches who you sell to.",
  intent: "Interest in what you sell: signals weighted by relevance to your offers.",
  signal: "How strong and fresh their buying signals are.",
  timing: "How fresh the strongest evidence is, moved by the trend.",
  opportunity: "Fit, intent, signal and timing together, with safeguards.",
};

function List({ title, items, tone = "text-fg-2" }: { title: string; items: string[]; tone?: string }) {
  if (!items.length) return null;
  return (
    <div className="flex flex-col gap-0.5">
      <p className="text-meta font-medium">{title}</p>
      <ul className="flex flex-col gap-0.5">
        {items.map((t, i) => (
          <li key={i} className={`text-meta ${tone}`}>
            {t}
          </li>
        ))}
      </ul>
    </div>
  );
}

export function ScoreExplain({ part, explanation, compact = false }: { part: ScorePart | "opportunity"; explanation: Explanation | null | undefined; compact?: boolean }) {
  const e = explanation ?? null;
  const score = e?.score ?? null;
  return (
    <div className="flex min-w-0 flex-col gap-2 rounded-card border border-line bg-surface p-4">
      <div className="flex items-baseline justify-between gap-2">
        <h3 className="text-ui font-medium">{PART_LABEL[part]}</h3>
        {score !== null ? (
          <p className="flex items-baseline gap-1">
            <span className="figure text-figure">{score}</span>
            <span className="text-meta text-fg-2">of 100</span>
          </p>
        ) : (
          <span className="text-meta text-fg-2">{NOT_AVAILABLE}</span>
        )}
      </div>
      <p className="text-meta text-fg-2">{HELP[part]}</p>
      {e ? <p className="tnum text-meta">{e.calculation}</p> : null}
      {e?.flags.length ? <List title="Safeguards" items={e.flags} tone="text-amber" /> : null}
      {e && !compact ? (
        <Disclosure summary={<span className="text-meta text-fg-2">How this was worked out</span>} panelClassName="flex flex-col gap-2 pt-2">
          {e.factors.length ? (
            <ul className="flex flex-col gap-1">
              {e.factors.map((f) => (
                <li key={f.key} className="flex items-start gap-2 text-meta">
                  <span className="tnum w-14 shrink-0 text-right">
                    {f.points}/{f.max}
                  </span>
                  <span className="min-w-0 text-fg-2">
                    {f.label}
                    {f.detail ? <span className="block text-fg-3">{f.detail}</span> : null}
                  </span>
                </li>
              ))}
            </ul>
          ) : null}
          <List title="Positives" items={e.positives} tone="text-sage" />
          <List title="Negatives" items={e.negatives} tone="text-red" />
          <List title="Missing data" items={e.missing} />
          <p className="text-meta text-fg-2">
            <span className="font-medium text-fg">Sources: </span>
            {e.reliability.label || NOT_AVAILABLE}
          </p>
          <p className="text-meta text-fg-2">
            <span className="font-medium text-fg">Freshness: </span>
            {e.freshness.label || NOT_AVAILABLE}
          </p>
          <p className="text-meta text-fg-2">
            <span className="font-medium text-fg">Confidence: </span>
            {e.confidence !== null ? `${e.confidence_label} (${Math.round(e.confidence * 100)}%)` : NOT_AVAILABLE}
          </p>
        </Disclosure>
      ) : null}
    </div>
  );
}
