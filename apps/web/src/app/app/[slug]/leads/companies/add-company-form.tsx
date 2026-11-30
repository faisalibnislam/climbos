"use client";

import { useActionState, useEffect, useRef } from "react";
import { addCompany } from "@/app/leads-actions";
import type { FormState } from "@/app/actions";
import { Button, inputClass } from "@/components/ui";
import { IconPlus } from "@/components/icons";

const label = "flex min-w-40 flex-1 flex-col gap-1 text-xs font-medium text-fg-2 sm:max-w-56";

export function AddCompanyForm({ slug }: { slug: string }) {
  const [state, action, pending] = useActionState<FormState, FormData>(addCompany, undefined);
  const form = useRef<HTMLFormElement>(null);
  useEffect(() => {
    if (state?.ok) form.current?.reset();
  }, [state]);
  return (
    <form ref={form} action={action} aria-label="Add a company" className="flex flex-wrap items-end gap-2">
      <input type="hidden" name="slug" value={slug} />
      <label className={label}>
        Company name
        <input name="name" required maxLength={200} placeholder="e.g. Smile Dental" className={inputClass} />
      </label>
      <label className={label}>
        <span>Website <span className="font-normal text-fg-3">(optional)</span></span>
        <input name="website" placeholder="website.com" className={inputClass} />
      </label>
      <Button type="submit" variant="secondary" disabled={pending}><IconPlus /> {pending ? "Adding…" : "Add company"}</Button>
      {state?.error ? <span role="alert" className="text-xs text-red">{state.error}</span> : state?.ok ? <span role="status" className="text-xs text-sage">Added.</span> : null}
    </form>
  );
}
