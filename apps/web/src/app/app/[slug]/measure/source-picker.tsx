"use client";

import { useActionState } from "react";
import { chooseSources, disconnectGoogle, syncGoogle } from "@/app/measure-actions";
import type { FormState } from "@/app/actions";
import { Button, inputClass } from "@/components/ui";

type Settings = { searchConsoleSites?: string[]; analyticsProperties?: { id: string; name: string }[]; searchConsoleSite?: string | null; analyticsProperty?: string | null };

export function SourcePicker({ slug, conn }: { slug: string; conn: { id: string; settings: Record<string, unknown> } }) {
  const s = conn.settings as Settings;
  const [saved, save, saving] = useActionState<FormState, FormData>(chooseSources, undefined);
  const [synced, sync, syncing] = useActionState<FormState, FormData>(syncGoogle, undefined);
  const [disconnected, disconnect, disconnecting] = useActionState<FormState, FormData>(disconnectGoogle, undefined);
  return (
    <div className="flex w-full flex-col gap-2 border-t border-line pt-3">
      <form action={save} className="flex flex-wrap items-end gap-2">
        <input type="hidden" name="slug" value={slug} />
        <input type="hidden" name="id" value={conn.id} />
        {/* key remounts the select after a save, since React resets forms after an action */}
        <label className="flex w-full flex-col gap-1 text-xs font-medium text-fg-2 sm:w-64">
          Website (from Search Console)
          <select key={`site-${s.searchConsoleSite ?? ""}-${saved?.ok ?? ""}`} name="site" defaultValue={s.searchConsoleSite ?? ""} className={inputClass}>
            <option value="">Choose your website</option>
            {(s.searchConsoleSites ?? []).map((x) => <option key={x} value={x}>{x.replace("sc-domain:", "").replace(/^https?:\/\//, "").replace(/\/$/, "")}</option>)}
          </select>
        </label>
        <label className="flex w-full flex-col gap-1 text-xs font-medium text-fg-2 sm:w-64">
          Analytics property
          <select key={`prop-${s.analyticsProperty ?? ""}-${saved?.ok ?? ""}`} name="property" defaultValue={s.analyticsProperty ?? ""} className={inputClass}>
            <option value="">Choose a property</option>
            {(s.analyticsProperties ?? []).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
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
      <details className="group text-xs text-fg-3">
        <summary className="w-fit cursor-pointer select-none hover:text-fg-2">Disconnect Google…</summary>
        <form
          action={disconnect}
          onSubmit={(e) => {
            if (!confirm("Disconnect Google? climbOS will revoke its access and stop syncing.")) e.preventDefault();
          }}
          className="mt-2 flex flex-wrap items-center gap-3"
        >
          <input type="hidden" name="slug" value={slug} />
          <input type="hidden" name="id" value={conn.id} />
          <label className="flex items-center gap-1.5">
            <input type="checkbox" name="delete_data" /> Also delete the numbers synced from Google
          </label>
          <Button type="submit" variant="danger" size="sm" disabled={disconnecting}>{disconnecting ? "Disconnecting…" : "Disconnect"}</Button>
          {disconnected?.error ? <span className="text-red">{disconnected.error}</span> : null}
        </form>
      </details>
    </div>
  );
}
