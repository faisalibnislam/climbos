"use client";

import { useActionState } from "react";
import { disconnectCommerce, syncCommerce, type SyncState } from "@/app/money-actions";
import type { FormState } from "@/app/actions";
import { Button, useConfirmSubmit, type ConfirmOptions } from "@/components/ui";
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
  const [state, sync, submitting] = useActionState<SyncState, FormData>(syncCommerce, undefined);
  const [removed, remove, removing] = useActionState<FormState, FormData>(disconnectCommerce, undefined);
  // With the worker on, the action returns a job request; follow it until the sync finishes.
  const synced = useJobForm(state);
  const syncing = submitting || synced.waiting;
  const confirmDisconnect = useConfirmSubmit(DISCONNECT);
  return (
    <div className="flex flex-wrap items-center gap-2">
      {canSync ? (
        <form action={sync}>
          <input type="hidden" name="slug" value={slug} />
          <input type="hidden" name="id" value={id} />
          <Button type="submit" disabled={syncing}>{syncing ? "Syncing…" : "Sync last 12 months"}</Button>
        </form>
      ) : null}
      <form action={remove} onSubmit={confirmDisconnect}>
        <input type="hidden" name="slug" value={slug} />
        <input type="hidden" name="id" value={id} />
        <Button type="submit" variant="ghost" disabled={removing || syncing}>Disconnect</Button>
      </form>
      {synced.waiting ? (
        <div className="basis-full sm:max-w-md">
          <JobProgressPanel job={synced.job} title="Syncing your store" stages={JOB_STAGES.commerce_sync} />
        </div>
      ) : synced.ok ? (
        <span role="status" className="text-xs text-sage">{synced.ok}</span>
      ) : null}
      {synced.error ? <span role="alert" className="text-xs text-red">{synced.error}</span> : null}
      {removed?.error ? <span role="alert" className="text-xs text-red">{removed.error}</span> : null}
    </div>
  );
}
