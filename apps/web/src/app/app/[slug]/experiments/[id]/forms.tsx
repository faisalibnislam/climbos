"use client";

import { useActionState } from "react";
import type { FormState } from "@/app/actions";
import { importResultsCsv, recordResults, stopExperiment } from "@/app/experiment-actions";
import { Button, Card, DatePicker, ErrorText, Field, inputClass, Select, textareaClass } from "@/components/ui";
import type { Variation } from "../format";

function Status({ state }: { state: FormState }) {
  if (state?.error) return <ErrorText>{state.error}</ErrorText>;
  if (state?.ok) return <p className="text-xs text-sage" role="status">{state.ok}</p>;
  return null;
}

export function RecordDayForm({ slug, id, variations, kind, unit, today }: { slug: string; id: string; variations: Variation[]; kind: "proportion" | "mean"; unit: string; today: string }) {
  const [state, action, pending] = useActionState<FormState, FormData>(recordResults, undefined);
  return (
    <Card className="p-4">
      <form action={action} className="flex flex-col gap-3">
        <input type="hidden" name="slug" value={slug} />
        <input type="hidden" name="id" value={id} />
        <div className="flex items-end justify-between gap-3">
          <div>
            <h3 className="text-[13px] font-medium">Record a day</h3>
            <p className="text-xs text-fg-3">New {unit} that day. Saving the same day again replaces it.</p>
          </div>
          <DatePicker name="day" defaultValue={today} max={today} required className="w-40" aria-label="Day" />
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-[13px]">
            <thead>
              <tr className="text-left text-xs text-fg-3">
                <th className="py-1 pr-2 font-medium">Version</th>
                <th className="py-1 pr-2 font-medium capitalize">{unit}</th>
                {kind === "proportion" ? (
                  <th className="py-1 font-medium">Converted</th>
                ) : (
                  <>
                    <th className="py-1 pr-2 font-medium">Average</th>
                    <th className="py-1 font-medium">Std. dev.</th>
                  </>
                )}
              </tr>
            </thead>
            <tbody>
              {variations.map((v) => (
                <tr key={v.key}>
                  <td className="max-w-40 truncate py-1 pr-2">{v.name}</td>
                  <td className="py-1 pr-2"><input name={`units_${v.key}`} inputMode="numeric" className={`${inputClass} h-8 w-24`} aria-label={`${v.name} ${unit}`} /></td>
                  {kind === "proportion" ? (
                    <td className="py-1"><input name={`conversions_${v.key}`} inputMode="numeric" className={`${inputClass} h-8 w-24`} aria-label={`${v.name} converted`} /></td>
                  ) : (
                    <>
                      <td className="py-1 pr-2"><input name={`average_${v.key}`} inputMode="decimal" className={`${inputClass} h-8 w-24`} aria-label={`${v.name} average`} /></td>
                      <td className="py-1"><input name={`sd_${v.key}`} inputMode="decimal" className={`${inputClass} h-8 w-24`} aria-label={`${v.name} standard deviation`} /></td>
                    </>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className="flex items-center gap-3">
          <Button type="submit" variant="secondary" size="sm" disabled={pending}>{pending ? "Saving…" : "Save day"}</Button>
          <Status state={state} />
        </div>
      </form>
    </Card>
  );
}

export function CsvForm({ slug, id, kind }: { slug: string; id: string; kind: "proportion" | "mean" }) {
  const [state, action, pending] = useActionState<FormState, FormData>(importResultsCsv, undefined);
  const example = kind === "proportion" ? "date,variation,units,conversions\n2026-11-20,control,312,9\n2026-11-20,v1,305,14" : "date,variation,units,conversions,sum,sum_squares\n2026-11-20,control,312,0,12480,620000";
  return (
    <Card className="p-4">
      <form action={action} className="flex flex-col gap-3">
        <input type="hidden" name="slug" value={slug} />
        <input type="hidden" name="id" value={id} />
        <div>
          <h3 className="text-[13px] font-medium">Paste from a spreadsheet</h3>
          <p className="text-xs text-fg-3">One row per day and version: date, version (name or key), units, conversions{kind === "mean" ? ", sum, sum of squares" : ""}. Commas or tabs.</p>
        </div>
        <textarea name="csv" required placeholder={example} className={`${textareaClass} font-mono text-xs`} rows={5} />
        <div className="flex items-center gap-3">
          <Button type="submit" variant="secondary" size="sm" disabled={pending}>{pending ? "Importing…" : "Import rows"}</Button>
          <Status state={state} />
        </div>
      </form>
    </Card>
  );
}

export function StopForm({ slug, id, running, suggested }: { slug: string; id: string; running: boolean; suggested: string | null }) {
  const [state, action, pending] = useActionState<FormState, FormData>(stopExperiment, undefined);
  return (
    <Card className="p-4">
      <form action={action} className="flex flex-col gap-3">
        <input type="hidden" name="slug" value={slug} />
        <input type="hidden" name="id" value={id} />
        <div>
          <h3 className="text-[13px] font-medium">{running ? "Stop and decide" : "Revise the decision"}</h3>
          <p className="text-xs text-fg-3">The reasoning goes into the learning ledger, and the strategist reads it when planning what to try next.</p>
        </div>
        <Field label="Decision">
          <Select
            name="decision"
            aria-label="Decision"
            defaultValue={suggested ?? "inconclusive"}
            options={[
              { value: "ship", label: "Ship the change" },
              { value: "keep_control", label: "Keep the current version" },
              { value: "iterate", label: "Try another version" },
              { value: "inconclusive", label: "Inconclusive" },
            ]}
          />
        </Field>
        <Field label="Why">
          <textarea name="reasoning" required minLength={10} maxLength={4000} placeholder="What the numbers showed, and anything else that mattered." className={textareaClass} />
        </Field>
        <div className="flex items-center gap-3">
          <Button type="submit" variant={running ? "dark" : "secondary"} size="sm" disabled={pending}>{pending ? "Saving…" : running ? "Stop experiment" : "Save decision"}</Button>
          <Status state={state} />
        </div>
      </form>
    </Card>
  );
}
