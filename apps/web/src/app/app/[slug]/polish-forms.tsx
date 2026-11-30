"use client";

import type { FormState } from "@/app/actions";
import { disconnectLivoform, importLivoform, type LivoformImportState } from "@/app/polish-actions";
import { FormMessage, useActionForm } from "@/components/action-form";
import { SubmitButton } from "@/components/submit-button";
import { useJobForm } from "@/lib/use-job-form";
import { JobProgressPanel } from "@/components/progress";
import { JOB_STAGES } from "@/lib/job-stages";

export function LivoformImport({ slug }: { slug: string }) {
  const { state: imported, pending: submitting, form } = useActionForm<LivoformImportState>(importLivoform);
  const disconnect = useActionForm<FormState>(disconnectLivoform);
  // With the worker on, the action returns a job request; follow it until the import finishes.
  const job = useJobForm(imported);
  const pending = submitting || job.waiting;
  const state: FormState = imported ? { ok: job.ok, error: job.error } : undefined;
  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex flex-wrap items-center gap-2">
        <form {...form}>
          <input type="hidden" name="slug" value={slug} />
          <SubmitButton variant="secondary" size="sm" pending={pending} pendingLabel="Importing…">Import new responses</SubmitButton>
        </form>
        <form {...disconnect.form}>
          <input type="hidden" name="slug" value={slug} />
          <SubmitButton variant="ghost" size="sm">Disconnect</SubmitButton>
        </form>
      </div>
      {job.waiting ? (
        <div className="sm:max-w-md">
          <JobProgressPanel job={job.job} title="Importing Livoform responses" stages={JOB_STAGES.livoform_import} compact />
        </div>
      ) : (
        <FormMessage state={state ?? disconnect.state} />
      )}
    </div>
  );
}
