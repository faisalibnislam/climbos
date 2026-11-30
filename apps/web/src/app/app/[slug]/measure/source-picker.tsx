"use client";

import { useActionState, useMemo, useState } from "react";
import { chooseSources, disconnectGoogle, syncGoogle } from "@/app/measure-actions";
import type { FormState } from "@/app/actions";
import { Button, Checkbox, Disclosure, Select, useConfirmSubmit } from "@/components/ui";

type Settings = { searchConsoleSites?: string[]; analyticsProperties?: { id: string; name: string }[]; searchConsoleSite?: string | null; analyticsProperty?: string | null };

export function SourcePicker({ slug, conn }: { slug: string; conn: { id: string; settings: Record<string, unknown> } }) {
  const s = conn.settings as Settings;
  const [saved, save, saving] = useActionState<FormState, FormData>(chooseSources, undefined);
  const [synced, sync, syncing] = useActionState<FormState, FormData>(syncGoogle, undefined);
  const [disconnected, disconnect, disconnecting] = useActionState<FormState, FormData>(disconnectGoogle, undefined);
  const [deleteData, setDeleteData] = useState(false);
  const confirmDisconnect = useConfirmSubmit(
    useMemo(
      () => ({
        title: "Disconnect Google?",
        body: deleteData
          ? "climbOS will revoke its access and stop syncing, and delete the numbers synced from Google. This can't be undone."
          : "climbOS will revoke its access and stop syncing. Numbers already synced stay.",
        confirmLabel: "Disconnect",
        destructive: true,
      }),
      [deleteData],
    ),
  );
  return (
    <div className="flex w-full flex-col gap-2 border-t border-line pt-3">
      <form action={save} className="flex flex-wrap items-end gap-2">
        <input type="hidden" name="slug" value={slug} />
        <input type="hidden" name="id" value={conn.id} />
        {/* key remounts the select after a save, since React resets forms after an action */}
        <label className="flex w-full flex-col gap-1 text-xs font-medium text-fg-2 sm:w-64">
          Website (from Search Console)
          <Select
            key={`site-${s.searchConsoleSite ?? ""}-${saved?.ok ?? ""}`}
            name="site"
            defaultValue={s.searchConsoleSite ?? ""}
            placeholder="Choose your website"
            options={(s.searchConsoleSites ?? []).map((x) => ({ value: x, label: x.replace("sc-domain:", "").replace(/^https?:\/\//, "").replace(/\/$/, "") }))}
          />
        </label>
        <label className="flex w-full flex-col gap-1 text-xs font-medium text-fg-2 sm:w-64">
          Analytics property
          <Select
            key={`prop-${s.analyticsProperty ?? ""}-${saved?.ok ?? ""}`}
            name="property"
            defaultValue={s.analyticsProperty ?? ""}
            placeholder="Choose a property"
            options={(s.analyticsProperties ?? []).map((p) => ({ value: p.id, label: p.name }))}
          />
        </label>
        <Button type="submit" variant="secondary" disabled={saving}>Save</Button>
        {saved?.error ? <span className="text-xs text-red">{saved.error}</span> : null}
      </form>
      <form action={sync} className="flex items-center gap-2">
        <input type="hidden" name="slug" value={slug} />
        <input type="hidden" name="id" value={conn.id} />
        <Button type="submit" disabled={syncing}>{syncing ? "Syncing…" : "Sync last 90 days"}</Button>
        {synced?.ok ? <span className="text-xs text-sage">{synced.ok}</span> : null}
        {synced?.error ? <span className="text-xs text-red">{synced.error}</span> : null}
      </form>
      <Disclosure className="text-xs text-fg-3" summary="Disconnect Google…" summaryClassName="w-fit! hover:text-fg-2">
        <form action={disconnect} onSubmit={confirmDisconnect} className="mt-2 flex flex-wrap items-center gap-3">
          <input type="hidden" name="slug" value={slug} />
          <input type="hidden" name="id" value={conn.id} />
          <label className="flex items-center gap-1.5">
            <Checkbox name="delete_data" onCheckedChange={setDeleteData} /> Also delete the numbers synced from Google
          </label>
          <Button type="submit" variant="danger" size="sm" disabled={disconnecting}>{disconnecting ? "Disconnecting…" : "Disconnect"}</Button>
          {disconnected?.error ? <span className="text-red">{disconnected.error}</span> : null}
        </form>
      </Disclosure>
    </div>
  );
}
