"use client";

// "Refresh now": topics, the four scores and opportunities in the background
// (the rescore job), with the job's progress while it runs.

import { refreshIntelligence } from "@/app/intel-actions";
import { FormMessage, useActionForm } from "@/components/action-form";
import { JobProgressPanel } from "@/components/progress";
import { SubmitButton } from "@/components/submit-button";
import { useJobForm, type JobFormState } from "@/lib/use-job-form";

const STAGES = ["Re-scoring companies", "Updating intelligence"];

export function RefreshNowButton({ slug, company, variant = "secondary", label = "Refresh now" }: { slug: string; company?: string; variant?: "primary" | "secondary"; label?: string }) {
  const { state, pending, form } = useActionForm<JobFormState>(refreshIntelligence);
  const { waiting, ok, error, job } = useJobForm(state);
  const busy = pending || waiting;
  return (
    <div className="flex flex-col items-center gap-2">
      <form {...form} className="flex flex-wrap items-center justify-center gap-2">
        <input type="hidden" name="slug" value={slug} />
        {company ? <input type="hidden" name="company" value={company} /> : null}
        <SubmitButton size="sm" variant={variant} pendingLabel="Refreshing…" pending={busy}>
          {label}
        </SubmitButton>
        <FormMessage state={{ error, ok: busy ? undefined : ok }} />
      </form>
      {waiting ? (
        <div className="w-full sm:w-96">
          <JobProgressPanel job={job} title="Refreshing opportunities" stages={STAGES} compact />
        </div>
      ) : null}
    </div>
  );
}
