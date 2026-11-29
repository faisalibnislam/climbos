"use client";

import { useActionState } from "react";
import { disconnectCommerce, syncCommerce, type SyncState } from "@/app/money-actions";
import type { FormState } from "@/app/actions";
import { Button } from "@/components/ui";
import { useJobForm } from "@/lib/use-job-form";

export function SyncControls({ slug, id, canSync = true }: { slug: string; id: string; canSync?: boolean }) {
  const [state, sync, submitting] = useActionState<SyncState, FormData>(syncCommerce, undefined);
  const [removed, remove, removing] = useActionState<FormState, FormData>(disconnectCommerce, undefined);
  // With the worker on, the action returns a job request; follow it until the sync finishes.
  const synced = useJobForm(state);
  const syncing = submitting || synced.waiting;
  return (
    <div className="flex flex-wrap items-center gap-2">
      {canSync ? (
        <form action={sync}>
          <input type="hidden" name="slug" value={slug} />
          <input type="hidden" name="id" value={id} />
          <Button type="submit" disabled={syncing}>{syncing ? "Syncing… this can take a few minutes" : "Sync last 12 months"}</Button>
        </form>
      ) : null}
      <form
        action={remove}
        onSubmit={(e) => {
          if (!confirm("Disconnect this source? climbOS forgets its access. Numbers already synced stay.")) e.preventDefault();
        }}
      >
        <input type="hidden" name="slug" value={slug} />
        <input type="hidden" name="id" value={id} />
        <Button type="submit" variant="ghost" disabled={removing || syncing}>Disconnect</Button>
      </form>
      {synced.ok ? <span role="status" className={synced.waiting ? "text-xs text-fg-3" : "text-xs text-sage"}>{synced.waiting ? `${synced.ok} You can leave this page.` : synced.ok}</span> : null}
      {synced.error ? <span role="alert" className="text-xs text-red">{synced.error}</span> : null}
      {removed?.error ? <span role="alert" className="text-xs text-red">{removed.error}</span> : null}
    </div>
  );
}
