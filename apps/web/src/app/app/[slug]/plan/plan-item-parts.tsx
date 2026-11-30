// Pieces shared by the plan list and the plan item page.

import { Pill, Tooltip } from "@/components/ui";
import type { HowToOutput } from "@/app/ai-actions";
import { AiButton, type AiMode } from "../ai-button";

export type Evidence = { kind: string; ref: string; detail: string; pages?: string[] };
export type Item = {
  id: string; audit_id: string; key: string; module: string; title: string; why: string; steps: string[]; evidence: Evidence[];
  effort: "low" | "medium" | "high"; impact: { metric: string; low: number; high: number; unit: string };
  confidence: "low" | "medium" | "high"; cost_credits: number; status: "suggested" | "accepted" | "dismissed" | "done"; rank: number;
  needs_approval?: boolean;
};

/** The plan_items columns the pages read (never select("*")). */
export const PLAN_ITEM_COLUMNS = "id, audit_id, key, module, title, why, steps, evidence, effort, impact, confidence, cost_credits, status, rank, needs_approval";

export const effortLabel = { low: "Quick", medium: "Some work", high: "Big job" };
export const confidenceLabel = { low: "Less sure", medium: "Fairly sure", high: "Very likely" };
export const fmt = (n: number, unit: string) => (unit === "%" ? `${n}%` : `${n.toLocaleString("en-GB")}`);
/** "Up to 0.8% more visits from search": the top of the likely range, in words. */
export const impactText = (it: Pick<Item, "impact">) => `Up to ${fmt(it.impact.high, it.impact.unit)} more ${it.impact.metric}`;

/** Effort and confidence as tags, after the impact line. */
export function PlanTags({ item }: { item: Pick<Item, "effort" | "confidence"> }) {
  return (
    <>
      <Pill>{effortLabel[item.effort]}</Pill>
      <Pill tone={item.confidence === "high" ? "good" : "neutral"}>{confidenceLabel[item.confidence]}</Pill>
    </>
  );
}

/** The AI "How do I do this?" steps when written, otherwise the button that writes them. */
export function HowTo({ slug, item, howTo, mode, canEdit }: { slug: string; item: Pick<Item, "id">; howTo: HowToOutput | undefined; mode: AiMode; canEdit: boolean }) {
  if (howTo) {
    return (
      <div className="flex flex-col gap-1.5 rounded-chip bg-surface-2 p-3">
        <p className="text-ui font-medium">How to do it</p>
        <ol className="list-decimal pl-4 text-ui text-fg-2">{howTo.steps.map((s, i) => <li key={i}>{s}</li>)}</ol>
        <p className="text-meta text-fg-2">Written by AI from this item and its evidence only. Check before acting.</p>
      </div>
    );
  }
  // While AI is off the page shows one "coming soon" note, not one per item.
  return canEdit && mode !== "off" ? <AiButton slug={slug} feature="plan_howto" mode={mode} fields={{ item: item.id }} pendingLabel="Writing steps…" /> : null;
}

/** Evidence as compact chips (page lists in the tooltip). */
export function EvidenceChips({ evidence }: { evidence: Evidence[] }) {
  return (
    <div className="flex flex-wrap gap-1.5">
      {evidence.map((e, i) => (
        <Tooltip key={i} content={e.pages?.length ? <span className="whitespace-pre-line">{e.pages.slice(0, 10).join("\n")}</span> : null}>
          <span className="rounded-chip border border-line bg-surface-2 px-2 py-0.5 text-meta text-fg-2">{e.detail}</span>
        </Tooltip>
      ))}
    </div>
  );
}
