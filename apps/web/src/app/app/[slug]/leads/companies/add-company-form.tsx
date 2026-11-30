"use client";

import { addCompany } from "@/app/leads-actions";
import type { FormState } from "@/app/actions";
import { useActionForm, FormMessage } from "@/components/action-form";
import { SubmitButton } from "@/components/submit-button";
import { inputClass } from "@/components/ui";
import { IconPlus } from "@/components/icons";

const label = "flex min-w-40 flex-1 flex-col gap-1 text-xs font-medium text-fg-2 sm:max-w-56";

export function AddCompanyForm({ slug }: { slug: string }) {
  const { state, form } = useActionForm<FormState>(addCompany);
  return (
    <form {...form} aria-label="Add a company" className="flex flex-wrap items-end gap-2">
      <input type="hidden" name="slug" value={slug} />
      <label className={label}>
        Company name
        <input name="name" required maxLength={200} placeholder="e.g. Smile Dental" className={inputClass} />
      </label>
      <label className={label}>
        <span>Website <span className="font-normal text-fg-2">(optional)</span></span>
        <input name="website" placeholder="website.com" className={inputClass} />
      </label>
      <SubmitButton variant="secondary" icon={<IconPlus />}>Add company</SubmitButton>
      <FormMessage state={state?.ok ? { ...state, ok: "Added." } : state} />
    </form>
  );
}
