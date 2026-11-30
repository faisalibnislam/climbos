// Pieces shared by the plan list and the plan item page.

import { setPlanItemStatus } from "@/app/audit-actions";
import { Button, Pill, Tooltip } from "@/components/ui";
import { IconCheck } from "@/components/icons";
import type { HowToOutput } from "@/app/ai-actions";
import { AiButton, type AiMode } from "../ai-button";

export type Evidence = { kind: string; ref: string; detail: string; pages?: string[] };
export type Item = {
  id: string; audit_id: string; key: string; module: string; title: string; why: string; steps: string[]; evidence: Evidence[];
  effort: "low" | "medium" | "high"; impact: { metric: string; low: number; high: number; unit: string };
  confidence: "low" | "medium" | "high"; cost_credits: number; status: "suggested" | "accepted" | "dismissed" | "done"; rank: number;
  needs_approval?: boolean;
};

export const effortLabel = { low: "Quick", medium: "Some work", high: "Big job" };
export const fmt = (n: number, unit: string) => (unit === "%" ? `${n}%` : `${n.toLocaleString("en-GB")}`);
export const impactText = (it: Pick<Item, "impact">) => `${it.impact.metric}: +${fmt(it.impact.low, it.impact.unit)}–${fmt(it.impact.high, it.impact.unit)}`;

export function StatusPill({ status }: { status: Item["status"] }) {
  if (status === "accepted") return <Pill tone="good">On the list</Pill>;
  if (status === "done") return <Pill tone="good">Done</Pill>;
  if (status === "dismissed") return <Pill>Not now</Pill>;
  return null;
}

export function StatusButton({ id, status, label, primary }: { id: string; status: string; label: string; primary?: boolean }) {
  return (
    <form action={setPlanItemStatus}>
      <input type="hidden" name="id" value={id} />
      <input type="hidden" name="status" value={status} />
      <Button size="sm" variant={primary ? "primary" : "secondary"} type="submit">
        {primary ? <IconCheck /> : null} {label}
      </Button>
    </form>
  );
}

/** Add to list / mark done, and not now / restore. */
export function StatusActions({ item }: { item: Pick<Item, "id" | "status"> }) {
  return (
    <div className="flex gap-1.5">
      {item.status !== "accepted" ? <StatusButton id={item.id} status="accepted" label="Add to my list" primary /> : <StatusButton id={item.id} status="done" label="Mark done" primary />}
      {item.status !== "dismissed" ? <StatusButton id={item.id} status="dismissed" label="Not now" /> : <StatusButton id={item.id} status="suggested" label="Restore" />}
    </div>
  );
}

/** The AI "How do I do this?" steps when written, otherwise the button that writes them. */
export function HowTo({ slug, item, howTo, mode, canEdit }: { slug: string; item: Pick<Item, "id">; howTo: HowToOutput | undefined; mode: AiMode; canEdit: boolean }) {
  if (howTo) {
    return (
      <div className="flex flex-col gap-1.5 rounded-md border border-line bg-surface-2 p-3">
        <p className="text-xs font-medium">How to do it</p>
        <ol className="list-decimal pl-4 text-[13px] text-fg-2">{howTo.steps.map((s, i) => <li key={i}>{s}</li>)}</ol>
        <p className="text-[11px] text-fg-3">Written by AI from this item and its evidence only. Check before acting.</p>
      </div>
    );
  }
  return canEdit ? <AiButton slug={slug} feature="plan_howto" mode={mode} fields={{ item: item.id }} pendingLabel="Writing steps…" /> : null;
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
