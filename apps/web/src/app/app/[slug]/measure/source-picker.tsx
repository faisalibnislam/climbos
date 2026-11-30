"use client";

import { useMemo, useState } from "react";
import { chooseSources, disconnectGoogle, syncGoogle } from "@/app/measure-actions";
import type { FormState } from "@/app/actions";
import { FormMessage, useActionForm } from "@/components/action-form";
import { SubmitButton } from "@/components/submit-button";
import { Checkbox, Disclosure, Select } from "@/components/ui";

type Settings = { searchConsoleSites?: string[]; analyticsProperties?: { id: string; name: string }[]; searchConsoleSite?: string | null; analyticsProperty?: string | null };

export function SourcePicker({ slug, conn }: { slug: string; conn: { id: string; settings: Record<string, unknown> } }) {
  const s = conn.settings as Settings;
  // The choices stay as picked after a save (they are what was saved).
  const save = useActionForm<FormState>(chooseSources, { resetOnSuccess: false });
  const sync = useActionForm<FormState>(syncGoogle);
  const [deleteData, setDeleteData] = useState(false);
  const confirmDisconnect = useMemo(
    () => ({
      title: "Disconnect Google?",
      body: deleteData
        ? "climbOS will revoke its access and stop syncing, and delete the numbers synced from Google. This can't be undone."
        : "climbOS will revoke its access and stop syncing. Numbers already synced stay.",
      confirmLabel: "Disconnect",
      destructive: true,
    }),
    [deleteData],
  );
  const disconnect = useActionForm<FormState>(disconnectGoogle, { confirm: confirmDisconnect });
  return (
    <div className="flex w-full flex-col gap-2 border-t border-line pt-3">
      <form {...save.form} className="flex flex-wrap items-end gap-2">
        <input type="hidden" name="slug" value={slug} />
        <input type="hidden" name="id" value={conn.id} />
        <label className="flex w-full flex-col gap-1 text-xs font-medium text-fg-2 sm:w-64">
          Website (from Search Console)
          <Select
            name="site"
            defaultValue={s.searchConsoleSite ?? ""}
            placeholder="Choose your website"
            options={(s.searchConsoleSites ?? []).map((x) => ({ value: x, label: x.replace("sc-domain:", "").replace(/^https?:\/\//, "").replace(/\/$/, "") }))}
          />
        </label>
        <label className="flex w-full flex-col gap-1 text-xs font-medium text-fg-2 sm:w-64">
          Analytics property
          <Select
            name="property"
            defaultValue={s.analyticsProperty ?? ""}
            placeholder="Choose a property"
            options={(s.analyticsProperties ?? []).map((p) => ({ value: p.id, label: p.name }))}
          />
        </label>
        <SubmitButton variant="secondary">Save</SubmitButton>
        <FormMessage state={save.error ? save.state : undefined} />
      </form>
      <form {...sync.form} className="flex items-center gap-2">
        <input type="hidden" name="slug" value={slug} />
        <input type="hidden" name="id" value={conn.id} />
        <SubmitButton pendingLabel="Syncing…">Sync last 90 days</SubmitButton>
        <FormMessage state={sync.state} />
      </form>
      <Disclosure className="text-xs text-fg-3" summary="Disconnect Google…" summaryClassName="w-fit! hover:text-fg-2">
        <form {...disconnect.form} className="mt-2 flex flex-wrap items-center gap-3">
          <input type="hidden" name="slug" value={slug} />
          <input type="hidden" name="id" value={conn.id} />
          <label className="flex items-center gap-1.5">
            <Checkbox name="delete_data" onCheckedChange={setDeleteData} /> Also delete the numbers synced from Google
          </label>
          <SubmitButton variant="danger" size="sm">Disconnect</SubmitButton>
          <FormMessage state={disconnect.error ? disconnect.state : undefined} />
        </form>
      </Disclosure>
    </div>
  );
}
