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

/** Sync and disconnect for one source. `primary` makes Sync the lime action (before the first sync). */
export function SyncControls({ slug, id, canSync = true, primary = false }: { slug: string; id: string; canSync?: boolean; primary?: boolean }) {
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
          <SubmitButton variant={primary ? "primary" : "secondary"} size="sm" pending={syncing} pendingLabel="Syncing…">{primary ? "Sync last 12 months" : "Sync now"}</SubmitButton>
        </form>
      ) : null}
      <form {...remove.form}>
        <input type="hidden" name="slug" value={slug} />
        <input type="hidden" name="id" value={id} />
        <SubmitButton variant="ghost" size="sm" disabled={syncing}>Disconnect</SubmitButton>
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
