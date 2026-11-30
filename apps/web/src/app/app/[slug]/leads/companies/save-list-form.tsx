"use client";

import { saveFilterList } from "@/app/leads-enrich-actions";
import type { FormState } from "@/app/actions";
import { useActionForm, FormMessage } from "@/components/action-form";
import { SubmitButton } from "@/components/submit-button";
import { inputClass } from "@/components/ui";

/** Saves the filters currently applied as a named list (a segment that updates itself). */
export function SaveListForm({ slug, filters }: { slug: string; filters: Record<string, string> }) {
  const { state, form } = useActionForm<FormState>(saveFilterList);
  return (
    <form {...form} className="flex items-center gap-2">
      <input type="hidden" name="slug" value={slug} />
      {Object.entries(filters).map(([k, v]) => (
        <input key={k} type="hidden" name={k} value={v} />
      ))}
      <input name="name" required placeholder="Save these filters as…" aria-label="List name" className={`${inputClass} h-8 max-w-48`} />
      <SubmitButton size="sm" variant="secondary">Save list</SubmitButton>
      <FormMessage state={state} />
    </form>
  );
}
