"use client";

import Link from "next/link";
import { useActionState, useState } from "react";
import { dismissDuplicates, mergeDuplicates } from "@/app/duplicates-actions";
import type { FormState } from "@/app/actions";
import { Button, ErrorText, Pill } from "@/components/ui";

export type DuplicateRecord = {
  id: string;
  title: string;
  href: string;
  /** One value per label in `labels`, empty when the record has none. */
  values: string[];
};

/**
 * One group of likely duplicates, side by side. An editor picks the record to
 * keep (the most complete, oldest one is picked to start with), then merges the
 * rest into it after confirming here, or says they aren't duplicates.
 */
export function DuplicateGroup({
  slug,
  kind,
  reasons,
  confidence,
  labels,
  records,
  defaultKeep,
  canEdit,
}: {
  slug: string;
  kind: "companies" | "people";
  reasons: string[];
  confidence: number;
  labels: string[];
  records: DuplicateRecord[];
  defaultKeep: string;
  canEdit: boolean;
}) {
  const [keep, setKeep] = useState(defaultKeep);
  const [confirming, setConfirming] = useState(false);
  const [merged, merge, merging] = useActionState<FormState, FormData>(mergeDuplicates, undefined);
  const [dismissed, dismiss, dismissing] = useActionState<FormState, FormData>(dismissDuplicates, undefined);
  const keeper = records.find((r) => r.id === keep) ?? records[0]!;
  const others = records.length - 1;
  const noun = kind === "companies" ? (others === 1 ? "company" : "companies") : others === 1 ? "person" : "people";
  const busy = merging || dismissing;
  const hidden = (
    <>
      <input type="hidden" name="slug" value={slug} />
      <input type="hidden" name="kind" value={kind} />
      {records.map((r) => <input key={r.id} type="hidden" name="id" value={r.id} />)}
    </>
  );

  return (
    <section className="rounded-lg border border-line bg-surface" aria-label={`Possible duplicates: ${records.map((r) => r.title).join(", ")}`}>
      <div className="flex flex-wrap items-center gap-2 border-b border-line px-4 py-2.5">
        {reasons.map((r) => <Pill key={r} tone="info">{r}</Pill>)}
        <span className="text-xs text-fg-3">{confidence >= 0.9 ? "Very likely the same" : confidence >= 0.75 ? "Likely the same" : "Possibly the same"}</span>
      </div>

      <div className="overflow-x-auto">
        <table className="w-full text-[13px]" style={{ minWidth: `${160 + records.length * 200}px` }}>
          <thead>
            <tr className="border-b border-line text-left align-top">
              <th className="w-36 px-4 py-2 text-xs font-medium text-fg-3">{canEdit ? "Keep" : ""}</th>
              {records.map((r) => (
                <th key={r.id} className={`px-4 py-2 font-medium ${r.id === keep && canEdit ? "bg-sage-soft" : ""}`}>
                  <label className="flex items-start gap-2">
                    {canEdit ? (
                      <input
                        type="radio"
                        name={`keep-${records[0]!.id}`}
                        checked={r.id === keep}
                        onChange={() => {
                          setKeep(r.id);
                          setConfirming(false);
                        }}
                        className="mt-0.5"
                        aria-label={`Keep ${r.title}`}
                      />
                    ) : null}
                    <Link href={r.href} className="hover:underline [overflow-wrap:anywhere]">{r.title}</Link>
                  </label>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {labels.map((label, i) => {
              const differ = new Set(records.map((r) => r.values[i] ?? "").filter(Boolean)).size > 1;
              return (
                <tr key={label} className="border-b border-line last:border-0 align-top">
                  <th scope="row" className="px-4 py-1.5 text-left text-xs font-normal text-fg-3">{label}</th>
                  {records.map((r) => (
                    <td key={r.id} className={`px-4 py-1.5 [overflow-wrap:anywhere] ${r.id === keep && canEdit ? "bg-sage-soft/60" : ""} ${differ ? "text-fg" : "text-fg-2"}`}>
                      {r.values[i] || <span className="text-fg-3">–</span>}
                    </td>
                  ))}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      {canEdit ? (
        <div className="flex flex-col gap-2 border-t border-line px-4 py-3">
          {confirming ? (
            <form action={merge} className="flex flex-col gap-2 rounded-md bg-amber-soft px-3 py-2.5" aria-live="polite">
              {hidden}
              <input type="hidden" name="keep" value={keep} />
              <p className="text-[13px] text-fg">
                Merge {others} {noun} into <strong className="font-medium">{keeper.title}</strong>? Their{" "}
                {kind === "companies" ? "people, deals, notes, enrichment history and list entries" : "deals, notes, consent records, messages and journeys"} move
                to it, its empty fields are filled from them, and then they&apos;re deleted. This can&apos;t be undone.
              </p>
              <div className="flex flex-wrap gap-2">
                <Button type="submit" size="sm" disabled={busy}>{merging ? "Merging…" : "Yes, merge"}</Button>
                <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={() => setConfirming(false)}>Cancel</Button>
              </div>
            </form>
          ) : (
            <div className="flex flex-wrap items-center gap-2">
              <Button type="button" size="sm" disabled={busy} onClick={() => setConfirming(true)}>Merge into {keeper.title.length > 40 ? `${keeper.title.slice(0, 40)}…` : keeper.title}</Button>
              <form action={dismiss}>
                {hidden}
                <Button type="submit" size="sm" variant="secondary" disabled={busy}>{dismissing ? "Saving…" : "Not duplicates"}</Button>
              </form>
            </div>
          )}
          <ErrorText>{merged?.error ?? dismissed?.error}</ErrorText>
          {merged?.ok || dismissed?.ok ? <p role="status" className="text-xs text-sage">{merged?.ok ?? dismissed?.ok}</p> : null}
        </div>
      ) : null}
    </section>
  );
}
