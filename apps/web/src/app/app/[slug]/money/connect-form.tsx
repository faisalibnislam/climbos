"use client";

import { disconnectCommerce, syncCommerce, type SyncState } from "@/app/money-actions";
import type { FormState } from "@/app/actions";
import { FormMessage, useActionForm } from "@/components/action-form";
import { SubmitButton } from "@/components/submit-button";
import type { ConfirmOptions } from "@/components/ui";
import { useJobForm } from "@/lib/use-job-form";
import { JobProgressPanel } from "@/components/progress";
import { JOB_STAGES } from "@/lib/job-stages";

const DISCONNECT: ConfirmOptions = {
  title: "Disconnect this source?",
  body: "climbOS forgets its access. Numbers already synced stay.",
  confirmLabel: "Disconnect",
  destructive: true,
};

export function SyncControls({ slug, id, canSync = true }: { slug: string; id: string; canSync?: boolean }) {
  const { state, pending: submitting, form } = useActionForm<SyncState>(syncCommerce);
  const remove = useActionForm<FormState>(disconnectCommerce, { confirm: DISCONNECT });
  // With the worker on, the action returns a job request; follow it until the sync finishes.
  const synced = useJobForm(state);
  const syncing = submitting || synced.waiting;
  return (
    <div className="flex flex-wrap items-center gap-2">
      {canSync ? (
        <form {...form}>
          <input type="hidden" name="slug" value={slug} />
          <input type="hidden" name="id" value={id} />
          <SubmitButton pending={syncing} pendingLabel="Syncing…">Sync last 12 months</SubmitButton>
        </form>
      ) : null}
      <form {...remove.form}>
        <input type="hidden" name="slug" value={slug} />
        <input type="hidden" name="id" value={id} />
        <SubmitButton variant="ghost" disabled={syncing}>Disconnect</SubmitButton>
      </form>
      {synced.waiting ? (
        <div className="basis-full sm:max-w-md">
          <JobProgressPanel job={synced.job} title="Syncing your store" stages={JOB_STAGES.commerce_sync} />
        </div>
      ) : (
        <FormMessage state={synced} />
      )}
      <FormMessage state={remove.error ? remove.state : undefined} />
    </div>
  );
}
