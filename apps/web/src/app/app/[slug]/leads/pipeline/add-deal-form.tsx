"use client";

import { useActionState } from "react";
import { addDeal } from "@/app/leads-actions";
import type { FormState } from "@/app/actions";
import { Button, inputClass } from "@/components/ui";
import { IconPlus } from "@/components/icons";

export function AddDealForm({ slug, companies }: { slug: string; companies: { id: string; name: string }[] }) {
  const [state, action, pending] = useActionState<FormState, FormData>(addDeal, undefined);
  return (
    <form action={action} className="flex flex-wrap items-center gap-2">
      <input type="hidden" name="slug" value={slug} />
      <input name="title" required placeholder="Deal, e.g. Website redesign" className={`${inputClass} max-w-64`} />
      <input name="value" inputMode="decimal" placeholder="Value (£)" className={`${inputClass} max-w-28`} />
      <select name="company_id" className={`${inputClass} max-w-56`} defaultValue="">
        <option value="">No company</option>
        {companies.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
      </select>
      <Button type="submit" variant="secondary" disabled={pending}><IconPlus /> Add deal</Button>
      {state?.error ? <span className="text-xs text-red">{state.error}</span> : null}
    </form>
  );
}
