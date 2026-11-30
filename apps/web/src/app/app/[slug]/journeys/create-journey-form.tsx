"use client";

import { useEffect, useRef, useState } from "react";
import { createJourney } from "@/app/journey-actions";
import type { FormState } from "@/app/actions";
import { FormMessage, useActionForm } from "@/components/action-form";
import { SubmitButton } from "@/components/submit-button";
import { Card, inputClass, Select } from "@/components/ui";
import { IconPlus } from "@/components/icons";
import { TEMPLATE_CHOICES } from "@/lib/journey-templates";

export function CreateJourneyForm({ slug }: { slug: string }) {
  const { state, form } = useActionForm<FormState>(createJourney);
  const [kind, setKind] = useState<string>("welcome");
  const tz = useRef<HTMLInputElement>(null);
  // The browser's time zone, filled in after hydration so server and client agree.
  useEffect(() => {
    if (tz.current) tz.current.value = Intl.DateTimeFormat().resolvedOptions().timeZone;
  }, []);
  const hint = TEMPLATE_CHOICES.find((t) => t.kind === kind)?.hint;
  return (
    <Card className="p-4">
      <form {...form} className="flex flex-col gap-2">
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
            <span className="text-xs font-medium text-fg-2">Name <span className="font-normal text-fg-2">(optional)</span></span>
            <input name="name" placeholder="e.g. New customer welcome" className={inputClass} />
          </label>
          <SubmitButton variant="secondary" icon={<IconPlus />}>New journey</SubmitButton>
          <FormMessage state={state} />
        </div>
        {hint ? <p className="text-xs text-fg-2">{hint}</p> : null}
      </form>
    </Card>
  );
}
