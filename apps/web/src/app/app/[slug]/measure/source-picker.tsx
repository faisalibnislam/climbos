"use client";

import { useActionState } from "react";
import { chooseSources, syncGoogle } from "@/app/measure-actions";
import type { FormState } from "@/app/actions";
import { Button, inputClass } from "@/components/ui";

type Settings = { searchConsoleSites?: string[]; analyticsProperties?: { id: string; name: string }[]; searchConsoleSite?: string | null; analyticsProperty?: string | null };

export function SourcePicker({ slug, conn }: { slug: string; conn: { id: string; settings: Record<string, unknown> } }) {
  const s = conn.settings as Settings;
  const [saved, save, saving] = useActionState<FormState, FormData>(chooseSources, undefined);
  const [synced, sync, syncing] = useActionState<FormState, FormData>(syncGoogle, undefined);
  return (
    <div className="flex w-full flex-col gap-2 border-t border-line pt-3">
      <form action={save} className="flex flex-wrap items-center gap-2">
        <input type="hidden" name="slug" value={slug} />
        <input type="hidden" name="id" value={conn.id} />
        <input type="hidden" name="settings" value={JSON.stringify({ searchConsoleSites: s.searchConsoleSites, analyticsProperties: s.analyticsProperties })} />
        {/* key remounts the select after a save, since React resets forms after an action */}
        <select key={`site-${s.searchConsoleSite ?? ""}-${saved?.ok ?? ""}`} name="site" defaultValue={s.searchConsoleSite ?? ""} className={`${inputClass} max-w-64`}>
          <option value="">Search Console site…</option>
          {(s.searchConsoleSites ?? []).map((x) => <option key={x} value={x}>{x.replace("sc-domain:", "")}</option>)}
        </select>
        <select key={`prop-${s.analyticsProperty ?? ""}-${saved?.ok ?? ""}`} name="property" defaultValue={s.analyticsProperty ?? ""} className={`${inputClass} max-w-64`}>
          <option value="">Analytics property…</option>
          {(s.analyticsProperties ?? []).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
        </select>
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
    </div>
  );
}
