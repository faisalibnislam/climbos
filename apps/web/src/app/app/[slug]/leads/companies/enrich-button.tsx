"use client";

import { rescoreAll } from "@/app/leads-enrich-actions";
import { useActionForm, FormMessage } from "@/components/action-form";
import { SubmitButton } from "@/components/submit-button";
import { useJobForm, type JobFormState } from "@/lib/use-job-form";
import { JobProgressPanel } from "@/components/progress";
import { JOB_STAGES } from "@/lib/job-stages";

/** "Re-score companies": a button that follows the background job, then refreshes the scores. */
export function RescoreButton({ slug, variant = "secondary" }: { slug: string; variant?: "primary" | "secondary" }) {
  const { state, pending, form } = useActionForm<JobFormState>(rescoreAll);
  const { waiting, ok, error, job } = useJobForm(state);
  const busy = pending || waiting;
  return (
    <div className="flex flex-col gap-2">
      <form {...form} className="flex flex-wrap items-center gap-2">
        <input type="hidden" name="slug" value={slug} />
        <SubmitButton size="sm" variant={variant} pendingLabel="Re-scoring…" pending={busy}>
          Re-score companies
        </SubmitButton>
        <FormMessage state={{ error, ok: busy ? undefined : ok }} />
      </form>
      {waiting ? (
        <div className="w-full sm:w-96">
          <JobProgressPanel job={job} title="Re-scoring companies" stages={JOB_STAGES.rescore_companies} compact />
        </div>
      ) : null}
    </div>
  );
}
