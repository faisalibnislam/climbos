"use client";

// Check now on the Infrastructure tab: queues the infra_check job (the home
// page, the TLS certificate, the http:// redirect) and follows it with the
// progress panel; the tab reloads when it finishes.

import { useEffect } from "react";
import { useRouter } from "next/navigation";
import { checkInfra } from "@/app/tech-actions";
import { FormMessage, useActionForm } from "@/components/action-form";
import { JobProgressPanel } from "@/components/progress";
import { SubmitButton } from "@/components/submit-button";
import { JOB_STAGES } from "@/lib/job-stages";
import { useJobForm, type JobFormState } from "@/lib/use-job-form";

export function InfraCheckButton({ slug, companyId, label }: { slug: string; companyId: string; label: string }) {
  const router = useRouter();
  const { state, pending, form } = useActionForm<JobFormState>(checkInfra);
  const { waiting, ok, error, job } = useJobForm(state);
  const busy = pending || waiting;
  const finished = !!state?.requestId && !waiting && !error;
  useEffect(() => {
    if (finished) router.refresh();
  }, [finished, router]);
  return (
    <div className="flex flex-col items-end gap-2">
      <form {...form} className="flex flex-wrap items-center gap-2">
        <input type="hidden" name="slug" value={slug} />
        <input type="hidden" name="company_id" value={companyId} />
        <SubmitButton size="sm" variant="secondary" pendingLabel="Checking…" pending={busy}>
          {label}
        </SubmitButton>
        <FormMessage state={{ error, ok: busy ? undefined : ok }} />
      </form>
      {waiting ? (
        <div className="w-full sm:w-96">
          <JobProgressPanel job={job} title="Checking their website's infrastructure" stages={JOB_STAGES.infra_check} compact />
        </div>
      ) : null}
    </div>
  );
}
