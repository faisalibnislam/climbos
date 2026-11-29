"use client";

import { useActionState } from "react";
import { addCompany } from "@/app/leads-actions";
import type { FormState } from "@/app/actions";
import { Button, inputClass } from "@/components/ui";
import { IconPlus } from "@/components/icons";

export function AddCompanyForm({ slug }: { slug: string }) {
  const [state, action, pending] = useActionState<FormState, FormData>(addCompany, undefined);
  return (
    <form action={action} className="flex flex-wrap items-center gap-2">
      <input type="hidden" name="slug" value={slug} />
      <input name="name" required placeholder="Company name" className={`${inputClass} max-w-56`} />
      <input name="website" placeholder="website.com (optional)" className={`${inputClass} max-w-56`} />
      <Button type="submit" variant="secondary" disabled={pending}><IconPlus /> Add company</Button>
      {state?.error ? <span className="text-xs text-red">{state.error}</span> : null}
    </form>
  );
}
