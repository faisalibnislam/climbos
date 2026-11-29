"use client";

import { useActionState } from "react";
import type { FormState } from "@/app/actions";
import { disconnectLivoform, importLivoform, type LivoformImportState } from "@/app/polish-actions";
import { Button } from "@/components/ui";
import { useJobForm } from "@/lib/use-job-form";
import { JobProgressPanel } from "@/components/progress";
import { JOB_STAGES } from "@/lib/job-stages";

function Message({ state }: { state: FormState }) {
  if (state?.error) return <span role="alert" className="text-xs text-red">{state.error}</span>;
  if (state?.ok) return <span role="status" className="text-xs text-sage">{state.ok}</span>;
  return null;
}

export function LivoformImport({ slug }: { slug: string }) {
  const [imported, action, submitting] = useActionState<LivoformImportState, FormData>(importLivoform, undefined);
  const [dState, disconnect, dPending] = useActionState<FormState, FormData>(disconnectLivoform, undefined);
  // With the worker on, the action returns a job request; follow it until the import finishes.
  const job = useJobForm(imported);
  const pending = submitting || job.waiting;
  const state: FormState = imported ? { ok: job.ok, error: job.error } : undefined;
  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex flex-wrap items-center gap-2">
        <form action={action}>
          <input type="hidden" name="slug" value={slug} />
          <Button type="submit" variant="secondary" size="sm" disabled={pending}>{pending ? "Importing…" : "Import new responses"}</Button>
        </form>
        <form action={disconnect}>
          <input type="hidden" name="slug" value={slug} />
          <Button type="submit" variant="ghost" size="sm" disabled={dPending}>Disconnect</Button>
        </form>
      </div>
      {job.waiting ? (
        <div className="sm:max-w-md">
          <JobProgressPanel job={job.job} title="Importing Livoform responses" stages={JOB_STAGES.livoform_import} compact />
        </div>
      ) : (
        <Message state={state ?? dState} />
      )}
    </div>
  );
}
