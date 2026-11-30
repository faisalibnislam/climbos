"use client";

import { useActionState, useState } from "react";
import type { FormState } from "@/app/actions";
import { createCampaign, setWorkspaceOutreachPaused } from "@/app/outreach-campaign-actions";
import { Button, ErrorText, Switch, inputClass } from "@/components/ui";
import { SaveStatus, useAutosave } from "@/components/autosave";

/** "New campaign": a name, then straight into writing the emails. */
export function NewCampaignForm({ slug, primary = false }: { slug: string; primary?: boolean }) {
  const [state, action, pending] = useActionState<FormState, FormData>(createCampaign, undefined);
  const [name, setName] = useState("");
  return (
    <form action={action} className="flex flex-col gap-2">
      <input type="hidden" name="slug" value={slug} />
      <div className="flex flex-wrap items-center gap-2">
        <input
          name="name"
          value={name}
          onChange={(e) => setName(e.target.value)}
          maxLength={120}
          placeholder="Campaign name, e.g. Leeds dentists"
          aria-label="Campaign name"
          className={`${inputClass} w-64 max-w-full`}
        />
        <Button type="submit" variant={primary ? "primary" : "secondary"} disabled={pending}>
          {pending ? "Starting…" : "New campaign"}
        </Button>
      </div>
      <ErrorText>{state?.error}</ErrorText>
    </form>
  );
}

/** Pause every campaign's sending at once (owners). Saves straight away. */
export function PauseAllSwitch({ slug, paused }: { slug: string; paused: boolean }) {
  const [on, setOn] = useState(paused);
  const auto = useAutosave<boolean>({
    initial: paused,
    delay: 0,
    save: async (v) => {
      const r = await setWorkspaceOutreachPaused(slug, v);
      return r.ok ? { ok: true } : { error: r.error };
    },
  });
  return (
    <div className="flex items-center gap-2">
      <Switch
        checked={on}
        onCheckedChange={(v) => {
          setOn(v);
          void auto.commit(v);
        }}
        label="Pause all outreach"
      />
      <SaveStatus state={auto.state} onRetry={() => void auto.retry()} />
    </div>
  );
}
