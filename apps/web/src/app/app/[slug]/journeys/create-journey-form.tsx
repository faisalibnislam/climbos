"use client";

import { useActionState, useEffect, useRef, useState } from "react";
import { createJourney } from "@/app/journey-actions";
import type { FormState } from "@/app/actions";
import { Button, Card, inputClass, Select } from "@/components/ui";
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
          <label className="flex flex-col gap-1">
            <span className="text-xs font-medium text-fg-2">Start from</span>
            <Select
              name="kind"
              aria-label="Start from"
              value={kind}
              onValueChange={setKind}
              className="w-48 max-w-full"
              options={TEMPLATE_CHOICES.map((t) => ({ value: t.kind, label: t.label }))}
            />
          </label>
          <label className="flex min-w-0 flex-1 basis-48 flex-col gap-1 sm:max-w-64">
            <span className="text-xs font-medium text-fg-2">Name <span className="font-normal text-fg-3">(optional)</span></span>
            <input name="name" placeholder="e.g. New customer welcome" className={inputClass} />
          </label>
          <Button type="submit" variant="secondary" disabled={pending}><IconPlus /> New journey</Button>
          {state?.error ? <span role="alert" className="text-xs text-red">{state.error}</span> : null}
        </div>
        {hint ? <p className="text-xs text-fg-3">{hint}</p> : null}
      </form>
    </Card>
  );
}
