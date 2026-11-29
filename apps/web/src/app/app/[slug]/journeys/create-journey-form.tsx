"use client";

import { useActionState, useEffect, useRef, useState } from "react";
import { createJourney } from "@/app/journey-actions";
import type { FormState } from "@/app/actions";
import { Button, Card, inputClass } from "@/components/ui";
import { IconPlus } from "@/components/icons";
import { TEMPLATE_CHOICES } from "@/lib/journey-templates";

export function CreateJourneyForm({ slug }: { slug: string }) {
  const [state, action, pending] = useActionState<FormState, FormData>(createJourney, undefined);
  const [kind, setKind] = useState<string>("welcome");
  const tz = useRef<HTMLInputElement>(null);
  // The browser's time zone, filled in after hydration so server and client agree.
  useEffect(() => {
    if (tz.current) tz.current.value = Intl.DateTimeFormat().resolvedOptions().timeZone;
  }, []);
  const hint = TEMPLATE_CHOICES.find((t) => t.kind === kind)?.hint;
  return (
    <Card className="p-4">
      <form action={action} className="flex flex-col gap-2">
        <input type="hidden" name="slug" value={slug} />
        <input ref={tz} type="hidden" name="timezone" defaultValue="" />
        <div className="flex flex-wrap items-end gap-2">
          <select name="kind" value={kind} onChange={(e) => setKind(e.target.value)} className={`${inputClass} max-w-48`} aria-label="Start from">
            {TEMPLATE_CHOICES.map((t) => (
              <option key={t.kind} value={t.kind}>{t.label}</option>
            ))}
          </select>
          <input name="name" placeholder="Name (optional)" className={`${inputClass} max-w-64`} />
          <Button type="submit" variant="secondary" disabled={pending}><IconPlus /> New journey</Button>
          {state?.error ? <span className="text-xs text-red">{state.error}</span> : null}
        </div>
        {hint ? <p className="text-xs text-fg-3">{hint}</p> : null}
      </form>
    </Card>
  );
}
