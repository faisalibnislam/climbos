"use client";

import { useActionState } from "react";
import { disconnectCommerce, syncCommerce } from "@/app/money-actions";
import type { FormState } from "@/app/actions";
import { Button } from "@/components/ui";

export function SyncControls({ slug, id, canSync = true }: { slug: string; id: string; canSync?: boolean }) {
  const [synced, sync, syncing] = useActionState<FormState, FormData>(syncCommerce, undefined);
  const [removed, remove, removing] = useActionState<FormState, FormData>(disconnectCommerce, undefined);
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
      {synced?.ok ? <span className="text-xs text-sage">{synced.ok}</span> : null}
      {synced?.error ? <span role="alert" className="text-xs text-red">{synced.error}</span> : null}
      {removed?.error ? <span role="alert" className="text-xs text-red">{removed.error}</span> : null}
    </div>
  );
}
