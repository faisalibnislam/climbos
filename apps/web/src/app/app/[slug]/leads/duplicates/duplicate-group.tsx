"use client";

import Link from "next/link";
import { useState } from "react";
import { dismissDuplicates, mergeDuplicates } from "@/app/duplicates-actions";
import type { FormState } from "@/app/actions";
import { useActionForm } from "@/components/action-form";
import { SubmitButton } from "@/components/submit-button";
import { Button, ContextOnlyMenu, ErrorText, MenuItem, MenuLink, MenuSeparator, Pill, Radio, RadioGroup } from "@/components/ui";
import { UNDO_NOTE } from "@/lib/merge-log";
import { CopyValue } from "@/components/ui/copy-value";

/** Rows whose values are web pages (Leads › Duplicates' labels). */
const OPENABLE = new Set(["Website", "LinkedIn"]);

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
  const { state: merged, pending: merging, form: mergeForm } = useActionForm<FormState>(mergeDuplicates);
  const { state: dismissed, pending: dismissing, form: dismissForm, formRef: dismissRef } = useActionForm<FormState>(dismissDuplicates);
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

  const table = (
    <div className="overflow-x-auto">
      <table className="w-full text-ui" style={{ minWidth: `${160 + records.length * 200}px` }}>
        <thead>
          <tr className="border-b border-line text-left align-top">
            <th className="w-36 px-4 py-2 text-meta font-medium text-fg-2">{canEdit ? "Keep" : ""}</th>
            {records.map((r) => (
              <th key={r.id} className={`px-4 py-2 font-medium ${r.id === keep && canEdit ? "bg-sage-soft" : ""}`}>
                <label className="flex items-start gap-2">
                  {canEdit ? (
                    <Radio value={r.id} className="mt-0.5" aria-label={`Keep ${r.title}`} />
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
                <th scope="row" className="px-4 py-1.5 text-left text-meta font-normal text-fg-2">{label}</th>
                {records.map((r) => (
                  <td key={r.id} className={`px-4 py-1.5 [overflow-wrap:anywhere] ${r.id === keep && canEdit ? "bg-sage-soft/60" : ""} ${differ ? "text-fg" : "text-fg-2"}`}>
                    {r.values[i] ? (
                      // Copy on every value; ↗ opens a website or LinkedIn profile in the browser.
                      <CopyValue value={r.values[i]} label={label.toLowerCase()} open={OPENABLE.has(label) ? r.values[i] : null}>
                        <span className="min-w-0">{r.values[i]}</span>
                      </CopyValue>
                    ) : (
                      <span className="text-fg-3">–</span>
                    )}
                  </td>
                ))}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );

  return (
    <section data-context-row="" className="rounded-card border border-line bg-surface" aria-label={`Possible duplicates: ${records.map((r) => r.title).join(", ")}`}>
      {/* The Mac app's right-click on the group: open a record, pick the one to keep, Merge or Not duplicates. */}
      <ContextOnlyMenu kind="row" label="Actions for these duplicates">
        {records.map((r) => (
          <MenuLink key={r.id} href={r.href}>
            Open {r.title}
          </MenuLink>
        ))}
        {canEdit ? (
          <>
            <MenuSeparator />
            {records
              .filter((r) => r.id !== keep)
              .map((r) => (
                <MenuItem
                  key={r.id}
                  onClick={() => {
                    setKeep(r.id);
                    setConfirming(false);
                  }}
                >
                  Keep {r.title} instead
                </MenuItem>
              ))}
            <MenuItem disabled={busy} onClick={() => setConfirming(true)}>
              Merge into {keeper.title}…
            </MenuItem>
            <MenuItem disabled={busy} onClick={() => dismissRef.current?.requestSubmit()}>
              Not duplicates
            </MenuItem>
          </>
        ) : null}
      </ContextOnlyMenu>
      <div className="flex flex-wrap items-center gap-2 border-b border-line px-4 py-2.5">
        {reasons.map((r) => <Pill key={r} tone="info">{r}</Pill>)}
        <span className="text-meta text-fg-2">{confidence >= 0.9 ? "Very likely the same" : confidence >= 0.75 ? "Likely the same" : "Possibly the same"}</span>
      </div>

      {canEdit ? (
        <RadioGroup
          value={keep}
          onValueChange={(v) => {
            setKeep(v);
            setConfirming(false);
          }}
          aria-label="Record to keep"
        >
          {table}
        </RadioGroup>
      ) : (
        table
      )}

      {canEdit ? (
        <div className="flex flex-col gap-2 border-t border-line px-4 py-3">
          {confirming ? (
            <form {...mergeForm} className="flex flex-col gap-2 rounded-chip bg-amber-soft px-3 py-2.5" aria-live="polite">
              {hidden}
              <input type="hidden" name="keep" value={keep} />
              <p className="text-ui text-fg">
                Merge {others} {noun} into <strong className="font-medium">{keeper.title}</strong>? Their{" "}
                {kind === "companies" ? "people, deals, notes, signals, enrichment history and list entries" : "deals, notes, consent records, conversations, website visits and journeys"} move
                to it, its empty fields are filled from them, and then they&apos;re deleted. {UNDO_NOTE}
              </p>
              <div className="flex flex-wrap gap-2">
                <SubmitButton size="sm" variant="destructive" disabled={busy}>Yes, merge</SubmitButton>
                <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={() => setConfirming(false)}>Cancel</Button>
              </div>
            </form>
          ) : (
            <div className="flex flex-wrap items-center gap-2">
              <Button type="button" size="sm" disabled={busy} onClick={() => setConfirming(true)}>Merge into {keeper.title.length > 40 ? `${keeper.title.slice(0, 40)}…` : keeper.title}</Button>
              <form {...dismissForm}>
                {hidden}
                <SubmitButton size="sm" variant="secondary" disabled={busy}>Not duplicates</SubmitButton>
              </form>
            </div>
          )}
          <ErrorText>{merged?.error ?? dismissed?.error}</ErrorText>
          {merged?.ok || dismissed?.ok ? <p role="status" className="text-meta text-sage">{merged?.ok ?? dismissed?.ok}</p> : null}
        </div>
      ) : null}
    </section>
  );
}
