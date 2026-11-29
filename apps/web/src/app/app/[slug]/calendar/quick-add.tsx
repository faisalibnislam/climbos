"use client";

import { useActionState, useState } from "react";
import { createContent } from "@/app/content-actions";
import type { FormState } from "@/app/actions";
import { Button, Card, inputClass } from "@/components/ui";
import { IconPlus } from "@/components/icons";
import { CHANNELS, KINDS } from "@/lib/content";

/** Add an idea (no date) or a draft on a day, without dragging anything. */
export function QuickAdd({ slug, day }: { slug: string; day?: string }) {
  const [state, dispatch, pending] = useActionState<FormState, FormData>(createContent, undefined);
  const [kind, setKind] = useState("social");

  // The browser turns the local date and time into an instant.
  const action = (fd: FormData) => {
    const d = String(fd.get("day") ?? "");
    if (d) fd.set("scheduled_at", new Date(`${d}T${String(fd.get("time") ?? "") || "09:00"}`).toISOString());
    dispatch(fd);
  };

  return (
    <Card className="p-4">
      <form id="quick-add" action={action} className="flex flex-col gap-2.5">
        <input type="hidden" name="slug" value={slug} />
        <div className="flex flex-wrap items-end gap-2">
          <input name="title" required maxLength={200} placeholder="What's it about?" aria-label="Title" className={`${inputClass} min-w-56 flex-1 basis-56`} autoFocus={!!day} />
          <select name="kind" value={kind} onChange={(e) => setKind(e.target.value)} className={`${inputClass} max-w-40`} aria-label="Kind">
            {KINDS.map((k) => (
              <option key={k.value} value={k.value}>{k.label}</option>
            ))}
          </select>
          <input name="day" type="date" defaultValue={day ?? ""} aria-label="Day (leave empty for an idea)" className={`${inputClass} max-w-40`} />
          <input name="time" type="time" defaultValue="09:00" aria-label="Time" className={`${inputClass} max-w-28`} />
          <Button type="submit" variant="secondary" disabled={pending}>
            <IconPlus /> Add
          </Button>
        </div>
        {kind === "social" ? (
          <fieldset className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <legend className="sr-only">Channels</legend>
            {CHANNELS.map((c) => (
              <label key={c.value} className="flex items-center gap-1.5 text-[13px] text-fg-2">
                <input type="checkbox" name="channels" value={c.value} className="accent-[var(--leaf)]" />
                {c.label}
              </label>
            ))}
          </fieldset>
        ) : null}
        <p className="text-xs text-fg-3">
          {state?.error ? <span role="alert" className="text-red">{state.error}</span> : state?.ok ? <span className="text-sage">{state.ok}</span> : "Leave the day empty to save it as an idea."}
        </p>
      </form>
    </Card>
  );
}
