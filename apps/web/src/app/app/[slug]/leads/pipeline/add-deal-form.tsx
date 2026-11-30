"use client";

import { useState } from "react";
import { createDeal } from "@/app/crm-actions";
import type { FormState } from "@/app/actions";
import { useActionForm, FormMessage } from "@/components/action-form";
import { SubmitButton } from "@/components/submit-button";
import { Combobox, inputClass } from "@/components/ui";
import { IconPlus } from "@/components/icons";

const label = "flex flex-col gap-1 text-xs font-medium text-fg-2";

export function AddDealForm({ slug, companies, symbol }: { slug: string; companies: { id: string; name: string }[]; symbol: string }) {
  const { state, form } = useActionForm<FormState>(createDeal);
  // form.reset() doesn't reach the company picker, so it's remounted after each added deal.
  const [seen, setSeen] = useState(state);
  const [added, setAdded] = useState(0);
  if (state !== seen) {
    setSeen(state);
    if (state?.ok) setAdded((n) => n + 1);
  }
  return (
    <form {...form} aria-label="Add a deal" className="flex flex-wrap items-end gap-2">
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
      <SubmitButton variant="secondary" icon={<IconPlus />}>Add deal</SubmitButton>
      <FormMessage state={state} />
    </form>
  );
}
