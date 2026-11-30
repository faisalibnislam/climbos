"use client";

import { useActionState, useState } from "react";
import { createPage } from "@/app/page-actions";
import type { FormState } from "@/app/actions";
import { Button, Card, Radio, RadioGroup, inputClass } from "@/components/ui";
import { IconPlus } from "@/components/icons";
import { PAGE_TEMPLATES } from "@/lib/landing-templates";

export function CreatePageForm({ slug }: { slug: string }) {
  const [state, action, pending] = useActionState<FormState, FormData>(createPage, undefined);
  const [template, setTemplate] = useState<string>(PAGE_TEMPLATES[0].key);
  return (
    <Card className="p-4">
      <form action={action} className="flex flex-col gap-3">
        <input type="hidden" name="slug" value={slug} />
        <input type="hidden" name="template" value={template} />
        <fieldset>
          <legend className="mb-2 text-[13px] font-medium">Start from</legend>
          <RadioGroup name="template_choice" value={template} onValueChange={setTemplate}>
          <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
          {PAGE_TEMPLATES.map((t) => (
            <label
              key={t.key}
              className={`flex cursor-pointer flex-col gap-1 rounded-md border p-3 hover:border-line-3 has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-leaf/40 ${
                template === t.key ? "border-leaf bg-lime-soft/40" : "border-line-2 bg-surface"
              }`}
            >
              <span className="flex items-center gap-2 text-[13px] font-medium">
                <Radio value={t.key} className="sr-only" />
                <span aria-hidden="true" className="size-3 rounded-full ring-1 ring-black/10" style={{ background: t.theme }} />
                {t.label}
              </span>
              <span className="text-xs text-fg-3">{t.hint}</span>
            </label>
          ))}
          </div>
          </RadioGroup>
        </fieldset>
        <div className="flex flex-wrap items-center gap-2">
          <input name="title" placeholder="Page name" maxLength={120} className={`${inputClass} max-w-64`} aria-label="Page name" />
          <input name="page_slug" placeholder="Address, e.g. spring-offer (optional)" maxLength={60} className={`${inputClass} max-w-72`} aria-label="Page address" />
          <Button type="submit" variant="secondary" disabled={pending}>
            <IconPlus /> {pending ? "Creating…" : "New page"}
          </Button>
          {state?.error ? <span role="alert" className="text-xs text-red">{state.error}</span> : null}
        </div>
      </form>
    </Card>
  );
}
