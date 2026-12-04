"use client";

// A manual run's result: the sentence, then each record with what was
// updated, skipped as fresh, left out as paid, and what failed and why.

import { useState } from "react";
import { Button } from "@/components/ui";
import { leftOverTarget, type ManualTarget, type OutcomeStatus, type RunResult } from "@/lib/manual-run";

const DOT: Record<OutcomeStatus, string> = {
  updated: "bg-sage",
  unchanged: "bg-line-3",
  fresh: "bg-line-3",
  paid_off: "bg-amber",
  capped: "bg-amber",
  not_set_up: "bg-line-3",
  not_applicable: "bg-line-3",
  failed: "bg-red",
};
const SHOWN = 12;

export function RunSummary({ result, onRunLeftOver }: { result: RunResult; onRunLeftOver?: (target: ManualTarget, count: number) => void }) {
  const [all, setAll] = useState(false);
  const items = result.items ?? [];
  // Only the records that failed or were skipped when the paid estimate ran out; the rest are done.
  const leftOver = onRunLeftOver && !result.cancelled ? leftOverTarget(result) : null;
  const shown = all ? items : items.slice(0, SHOWN);
  return (
    <div className="flex flex-col gap-3">
      <p className="text-ui" role="status">
        {result.message}
      </p>
      {result.paid_note ? <p className="text-meta text-amber">{result.paid_note}</p> : null}
      {result.saved_note ? <p className="text-meta text-fg-2">{result.saved_note}</p> : null}
      {items.length ? (
        <ul className="flex max-h-80 flex-col gap-3 overflow-y-auto rounded-card border border-line p-3" aria-label="Each record">
          {shown.map((i) => (
            <li key={i.ref} className="flex flex-col gap-1">
              <p className="truncate text-ui font-medium">{i.label}</p>
              <ul className="flex flex-col gap-0.5">
                {i.outcomes.map((o, k) => (
                  <li key={`${o.part}-${k}`} className={`flex items-start gap-2 text-meta ${o.status === "failed" ? "text-red" : o.status === "updated" ? "text-fg" : "text-fg-2"}`}>
                    <span aria-hidden="true" className={`mt-1.5 size-1.5 shrink-0 rounded-full ${DOT[o.status]}`} />
                    <span className="min-w-0">{o.text}</span>
                  </li>
                ))}
              </ul>
            </li>
          ))}
        </ul>
      ) : null}
      {items.length > SHOWN && !all ? (
        <button type="button" className="w-fit text-meta text-sage underline-offset-2 hover:underline" onClick={() => setAll(true)}>
          Show all {items.length.toLocaleString("en-GB")}
        </button>
      ) : null}
      {result.items_left_out ? <p className="text-meta text-fg-2">{result.items_left_out.toLocaleString("en-GB")} more aren&apos;t listed here.</p> : null}
      {leftOver ? (
        <Button type="button" size="sm" variant="secondary" className="w-fit" onClick={() => onRunLeftOver!(leftOver.target, leftOver.count)}>
          Run again on the {leftOver.count === 1 ? "one" : leftOver.count.toLocaleString("en-GB")} that didn&apos;t finish
        </Button>
      ) : null}
    </div>
  );
}
