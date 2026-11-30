"use client";

import { useActionState, useEffect, useRef, useState } from "react";
import { createDeal } from "@/app/crm-actions";
import type { FormState } from "@/app/actions";
import { Button, Combobox, inputClass } from "@/components/ui";
import { IconPlus } from "@/components/icons";

const label = "flex flex-col gap-1 text-xs font-medium text-fg-2";

export function AddDealForm({ slug, companies, symbol }: { slug: string; companies: { id: string; name: string }[]; symbol: string }) {
  const [state, action, pending] = useActionState<FormState, FormData>(createDeal, undefined);
  const form = useRef<HTMLFormElement>(null);
  useEffect(() => {
    if (state?.ok) form.current?.reset();
  }, [state]);
  // form.reset() doesn't reach the company picker, so it's remounted after each added deal.
  const [seen, setSeen] = useState(state);
  const [added, setAdded] = useState(0);
  if (state !== seen) {
    setSeen(state);
    if (state?.ok) setAdded((n) => n + 1);
  }
  return (
    <form ref={form} action={action} aria-label="Add a deal" className="flex flex-wrap items-end gap-2">
      <input type="hidden" name="slug" value={slug} />
      <label className={`${label} min-w-48 flex-1 sm:max-w-64`}>
        Deal name
        <input name="title" required maxLength={200} placeholder="e.g. Website redesign" className={inputClass} />
      </label>
      <label className={`${label} w-28`}>
        Value ({symbol})
        <input name="value" inputMode="decimal" placeholder="0" className={inputClass} />
      </label>
      <label className={`${label} min-w-40 flex-1 sm:max-w-56`}>
        Company
        <Combobox
          key={added}
          name="company_id"
          defaultValue=""
          placeholder="No company"
          clearable
          options={companies.map((c) => ({ value: c.id, label: c.name }))}
        />
      </label>
      <Button type="submit" variant="secondary" disabled={pending} className="h-9"><IconPlus /> {pending ? "Adding…" : "Add deal"}</Button>
      {state?.error ? <span role="alert" className="text-xs text-red">{state.error}</span> : state?.ok ? <span role="status" className="text-xs text-sage">{state.ok}</span> : null}
    </form>
  );
}
