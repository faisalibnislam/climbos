"use client";

import { useActionState } from "react";
import type { FormState } from "@/app/actions";
import { addFeedback, buildSegments, importFeedback, type SegmentsState } from "@/app/insights-actions";
import { Button, ErrorText, Field, inputClass, textareaClass } from "@/components/ui";
import { FEEDBACK_SOURCES, SOURCE_LABELS } from "@/lib/insights";
import { useJobForm } from "@/lib/use-job-form";
import { JobProgressPanel } from "@/components/progress";
import { JOB_STAGES } from "@/lib/job-stages";

function Status({ state }: { state: FormState }) {
  if (state?.error) return <ErrorText>{state.error}</ErrorText>;
  if (state?.ok) return <p className="text-xs text-sage" role="status">{state.ok}</p>;
  return null;
}

function SourceSelect({ defaultValue = "review" }: { defaultValue?: string }) {
  return (
    <select name="source" defaultValue={defaultValue} className={inputClass}>
      {FEEDBACK_SOURCES.map((s) => (
        <option key={s} value={s}>{SOURCE_LABELS[s]}</option>
      ))}
    </select>
  );
}

export function AddFeedbackForm({ slug, today }: { slug: string; today: string }) {
  const [state, action, pending] = useActionState<FormState, FormData>(addFeedback, undefined);
  return (
    <form action={action} className="flex flex-col gap-3">
      <input type="hidden" name="slug" value={slug} />
      <div>
        <h2 className="text-[13px] font-medium">Add feedback</h2>
        <p className="text-xs text-fg-3">A review, survey answer, support message or something a customer told you.</p>
      </div>
      <textarea name="text" required maxLength={10000} rows={3} placeholder="“Lovely coffee, but delivery took a week.”" className={textareaClass} aria-label="What the customer said" />
      <div className="grid gap-3 sm:grid-cols-4">
        <Field label="Source"><SourceSelect /></Field>
        <Field label="Rating" hint="1–5, optional">
          <input name="rating" inputMode="decimal" placeholder="4" className={inputClass} />
        </Field>
        <Field label="Date">
          <input type="date" name="date" defaultValue={today} max={today} className={inputClass} />
        </Field>
        <Field label="Customer" hint="Optional">
          <input name="author" maxLength={200} placeholder="Name" className={inputClass} />
        </Field>
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" size="sm" disabled={pending}>{pending ? "Adding…" : "Add feedback"}</Button>
        <Status state={state} />
      </div>
    </form>
  );
}

export function ImportFeedbackForm({ slug }: { slug: string }) {
  const [state, action, pending] = useActionState<FormState, FormData>(importFeedback, undefined);
  return (
    <form action={action} className="flex flex-col gap-3">
      <input type="hidden" name="slug" value={slug} />
      <div>
        <h2 className="text-[13px] font-medium">Import from a spreadsheet</h2>
        <p className="text-xs text-fg-3">
          Paste rows or upload a CSV export of reviews, survey answers or tickets. A header row helps: text (or comment, review), rating, date, source, name, email.
          Importing the same rows twice skips the repeats.
        </p>
      </div>
      <textarea name="csv" rows={4} placeholder={"date,rating,text\n2026-11-20,5,Friendly staff and great coffee\n2026-11-22,2,\"Delivery was late, box was damaged\""} className={`${textareaClass} font-mono text-xs`} aria-label="Rows to import" />
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Or upload a CSV file" hint="Up to 2 MB">
          <input type="file" name="file" accept=".csv,.tsv,.txt,text/csv,text/plain" className="text-xs text-fg-2 file:mr-2 file:h-8 file:rounded-md file:border file:border-line-2 file:bg-surface file:px-3 file:text-[13px] file:text-fg hover:file:bg-surface-2" />
        </Field>
        <Field label="Source for rows without one"><SourceSelect /></Field>
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" variant="secondary" size="sm" disabled={pending}>{pending ? "Importing…" : "Import feedback"}</Button>
        <Status state={state} />
      </div>
    </form>
  );
}

export function BuildSegmentsForm({ slug, id, rebuild }: { slug: string; id: string; rebuild: boolean }) {
  const [built, action, submitting] = useActionState<SegmentsState, FormData>(buildSegments, undefined);
  // With the worker on, the action returns a job request; follow it until the segments are saved.
  const job = useJobForm(built);
  const pending = submitting || job.waiting;
  const state: FormState = built ? { ok: job.ok, error: job.error } : undefined;
  return (
    <form action={action} className="flex flex-wrap items-center gap-3">
      <input type="hidden" name="slug" value={slug} />
      <input type="hidden" name="id" value={id} />
      <Button type="submit" variant={rebuild ? "secondary" : "primary"} size="sm" disabled={pending}>
        {pending ? "Reading orders…" : rebuild ? "Rebuild segments" : "Build segments"}
      </Button>
      {job.waiting ? (
        <div className="basis-full sm:max-w-md">
          <JobProgressPanel job={job.job} title="Building customer segments" stages={JOB_STAGES.commerce_sync} compact />
        </div>
      ) : (
        <Status state={state} />
      )}
    </form>
  );
}
