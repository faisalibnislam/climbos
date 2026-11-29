"use client";

import { useActionState } from "react";
import { saveFilterList } from "@/app/leads-enrich-actions";
import type { FormState } from "@/app/actions";
import { Button, inputClass } from "@/components/ui";

/** Saves the filters currently applied as a named list (a segment that updates itself). */
export function SaveListForm({ slug, filters }: { slug: string; filters: Record<string, string> }) {
  const [state, action, pending] = useActionState<FormState, FormData>(saveFilterList, undefined);
  return (
    <form action={action} className="flex items-center gap-2">
      <input type="hidden" name="slug" value={slug} />
      {Object.entries(filters).map(([k, v]) => (
        <input key={k} type="hidden" name={k} value={v} />
      ))}
      <input name="name" required placeholder="Save these filters as…" aria-label="List name" className={`${inputClass} h-8 max-w-48`} />
      <Button size="sm" variant="secondary" type="submit" disabled={pending}>Save list</Button>
      {state?.error ? <span className="text-xs text-red">{state.error}</span> : state?.ok ? <span className="text-xs text-sage">{state.ok}</span> : null}
    </form>
  );
}
