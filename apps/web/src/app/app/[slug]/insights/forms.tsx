"use client";

import { useState } from "react";
import type { FormState } from "@/app/actions";
import { addFeedback, buildSegments, importFeedback, type SegmentsState } from "@/app/insights-actions";
import { FormMessage, useActionForm } from "@/components/action-form";
import { SubmitButton } from "@/components/submit-button";
import { DatePicker, Disclosure, Field, FileDrop, InfoTip, Select, Tabs, inputClass, textareaClass } from "@/components/ui";
import { FEEDBACK_SOURCES, SOURCE_LABELS } from "@/lib/insights";
import { useJobForm } from "@/lib/use-job-form";
import { JobProgressPanel } from "@/components/progress";
import { JOB_STAGES } from "@/lib/job-stages";

function SourceSelect({ defaultValue = "review", "aria-label": ariaLabel }: { defaultValue?: string; "aria-label"?: string }) {
  return <Select name="source" defaultValue={defaultValue} aria-label={ariaLabel} options={FEEDBACK_SOURCES.map((s) => ({ value: s, label: SOURCE_LABELS[s] }))} />;
}

/** "Add one" and "Import many" as two tabs of one card, so neither form is squeezed into half the width. */
export function FeedbackInput({ slug, today, timeZone }: { slug: string; today: string; timeZone?: string }) {
  return (
    <Tabs
      label="Add feedback"
      tabs={[
        { value: "one", label: "Add one", content: <AddFeedbackForm slug={slug} today={today} timeZone={timeZone} /> },
        { value: "many", label: "Import many", content: <ImportFeedbackForm slug={slug} /> },
      ]}
    />
  );
}

export function AddFeedbackForm({ slug, today, timeZone }: { slug: string; today: string; timeZone?: string }) {
  const { state, form } = useActionForm<FormState>(addFeedback);
  return (
    <form {...form} className="@container flex flex-col gap-3">
      <input type="hidden" name="slug" value={slug} />
      <Field label="What the customer said" hint="A review, survey answer, support message or something said in person.">
        <textarea name="text" required maxLength={10000} rows={3} placeholder="“Lovely coffee, but delivery took a week.”" className={textareaClass} />
      </Field>
      <div className="grid gap-3 @md:grid-cols-2 @4xl:grid-cols-4">
        <Field label="Source"><SourceSelect /></Field>
        <Field label="Rating" hint="1–5, optional">
          <input name="rating" inputMode="decimal" placeholder="4" className={inputClass} />
        </Field>
        <Field label="Date">
          <DatePicker name="date" defaultValue={today} max={today} timeZone={timeZone} clearable={false} />
        </Field>
        <Field label="Customer" hint="Optional">
          <input name="author" maxLength={200} placeholder="Name" className={inputClass} />
        </Field>
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <SubmitButton>Add feedback</SubmitButton>
        <FormMessage state={state} />
      </div>
    </form>
  );
}

export function ImportFeedbackForm({ slug }: { slug: string }) {
  // Forget the chosen file once an import goes through.
  const [fileKey, setFileKey] = useState(0);
  const { state, form } = useActionForm<FormState>(importFeedback, {
    onResult: (s) => {
      if (s?.ok) setFileKey((k) => k + 1);
    },
  });
  return (
    <form {...form} className="@container flex flex-col gap-3">
      <input type="hidden" name="slug" value={slug} />
      <p className="flex items-center gap-1.5 text-meta text-fg-2">
        Upload a CSV of reviews, survey answers or tickets. Rows already added are skipped.
        <InfoTip label="Which columns?">A header row helps: text (or comment, review), rating, date, source, name, email.</InfoTip>
      </p>
      <FileDrop
        key={fileKey}
        name="file"
        accept=".csv,.tsv,.txt,text/csv,text/plain"
        maxSize={2 * 1024 * 1024}
        typeHint="CSV"
        label="Drop a CSV file here"
        hint="CSV, TSV or text, up to 2 MB"
      />
      <Disclosure summary={<span className="text-ui text-fg-2">Paste rows instead</span>} panelClassName="pt-2">
        <textarea
          name="csv"
          rows={5}
          placeholder={"date,rating,text\n2026-11-20,5,Friendly staff and great coffee\n2026-11-22,2,\"Delivery was late, box was damaged\""}
          className={`${textareaClass} font-mono text-code`}
          aria-label="Rows to import"
        />
      </Disclosure>
      <div className="flex flex-wrap items-end gap-3">
        <Field label="Source for rows without one" className="w-full @md:w-56">
          <SourceSelect />
        </Field>
        <SubmitButton variant="secondary">Import feedback</SubmitButton>
        <FormMessage state={state} />
      </div>
    </form>
  );
}

export function BuildSegmentsForm({ slug, id, rebuild }: { slug: string; id: string; rebuild: boolean }) {
  const { state: built, pending: submitting, form } = useActionForm<SegmentsState>(buildSegments);
  // With the worker on, the action returns a job request; follow it until the segments are saved.
  const job = useJobForm(built);
  const pending = submitting || job.waiting;
  const state: FormState = built ? { ok: job.ok, error: job.error } : undefined;
  return (
    <form {...form} className="flex flex-wrap items-center gap-3">
      <input type="hidden" name="slug" value={slug} />
      <input type="hidden" name="id" value={id} />
      <SubmitButton variant={rebuild ? "secondary" : "primary"} size="sm" pending={pending} pendingLabel="Reading orders…">
        {rebuild ? "Rebuild segments" : "Build segments"}
      </SubmitButton>
      {job.waiting ? (
        <div className="basis-full sm:max-w-md">
          <JobProgressPanel job={job.job} title="Building customer segments" stages={JOB_STAGES.commerce_sync} compact />
        </div>
      ) : (
        <FormMessage state={state} />
      )}
    </form>
  );
}
