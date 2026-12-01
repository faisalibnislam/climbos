"use client";

// Refresh profile on the Company data tab: queues the company_profile job and
// follows it with the progress panel, with Cancel while it runs; the tab
// reloads when it finishes.

import { useEffect, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { cancelProfile, refreshProfile } from "@/app/profile-actions";
import { FormMessage, useActionForm } from "@/components/action-form";
import { JobProgressPanel } from "@/components/progress";
import { SubmitButton } from "@/components/submit-button";
import { Button } from "@/components/ui";
import { JOB_STAGES } from "@/lib/job-stages";
import { useJobForm, type JobFormState } from "@/lib/use-job-form";

export function ProfileRefreshButton({ slug, companyId, label }: { slug: string; companyId: string; label: string }) {
  const router = useRouter();
  const { state, pending, form } = useActionForm<JobFormState>(refreshProfile);
  const { waiting, ok, error, job } = useJobForm(state);
  const [cancelling, startCancel] = useTransition();
  const [cancelError, setCancelError] = useState<string | undefined>();
  const busy = pending || waiting;
  const finished = !!state?.requestId && !waiting && !error;
  useEffect(() => {
    if (finished) router.refresh();
  }, [finished, router]);
  const cancel = () =>
    startCancel(async () => {
      const r = await cancelProfile(state?.requestId ?? "");
      setCancelError(r.error);
    });
  return (
    <div className="flex flex-col items-end gap-2">
      <form {...form} className="flex flex-wrap items-center gap-2">
        <input type="hidden" name="slug" value={slug} />
        <input type="hidden" name="company_id" value={companyId} />
        <SubmitButton size="sm" variant="secondary" pendingLabel="Reading…" pending={busy}>
          {label}
        </SubmitButton>
        {waiting ? (
          <Button type="button" size="sm" variant="ghost" pending={cancelling} onClick={cancel}>
            Cancel
          </Button>
        ) : null}
        <FormMessage state={{ error: error ?? cancelError, ok: busy ? undefined : ok }} />
      </form>
      {waiting ? (
        <div className="w-full sm:w-96">
          <JobProgressPanel job={job} title="Reading their website for a profile" stages={JOB_STAGES.company_profile} compact />
        </div>
      ) : null}
    </div>
  );
}
