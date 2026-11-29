"use client";

import { useActionState } from "react";
import { saveLeadSettings } from "@/app/leads-enrich-actions";
import type { FormState } from "@/app/actions";
import { Button, Field, inputClass } from "@/components/ui";

export type LeadSettingsValues = {
  categories: string;
  locations: string;
  tech: string;
  minPeople: string;
  maxPeople: string;
  allowPaid: boolean;
  cap: string;
};

export function LeadSettingsForm({ slug, values, isOwner, paidSpent }: { slug: string; values: LeadSettingsValues; isOwner: boolean; paidSpent: number }) {
  const [state, action, pending] = useActionState<FormState, FormData>(saveLeadSettings, undefined);
  return (
    <form action={action} className="flex max-w-xl flex-col gap-4">
      <input type="hidden" name="slug" value={slug} />
      <Field label="Categories you sell to" hint="Comma separated, for example: dentist, vet, physiotherapist. Empty uses your business profile.">
        <input name="categories" defaultValue={values.categories} className={inputClass} />
      </Field>
      <Field label="Locations" hint="Cities, regions or countries.">
        <input name="locations" defaultValue={values.locations} className={inputClass} />
      </Field>
      <Field label="Tools they use" hint="Website tools you look for, for example: WordPress, Shopify.">
        <input name="tech" defaultValue={values.tech} className={inputClass} />
      </Field>
      <div className="grid grid-cols-2 gap-3">
        <Field label="Smallest team" hint="People listed on their site.">
          <input name="min_people" type="number" min={0} defaultValue={values.minPeople} className={inputClass} />
        </Field>
        <Field label="Biggest team">
          <input name="max_people" type="number" min={0} defaultValue={values.maxPeople} className={inputClass} />
        </Field>
      </div>

      <fieldset className="flex flex-col gap-3 rounded-lg border border-line p-4" disabled={!isOwner}>
        <legend className="px-1 text-[13px] font-medium">Paid email lookups</legend>
        <p className="text-xs text-fg-3">
          Free sources always run first: the company&apos;s website, its email pattern, free checks and a mailbox check. A paid lookup (BetterContact) runs only for people still without a verified email, only in background jobs, and only up to your monthly cap. {isOwner ? "" : "Only owners can change this."}
        </p>
        <label className="flex items-center gap-2 text-[13px]">
          <input type="checkbox" name="allow_paid_lookups" defaultChecked={values.allowPaid} /> Allow paid lookups
        </label>
        <Field label="Monthly cap (credits)" hint={`Used this month: ${paidSpent}.`}>
          <input name="monthly_paid_cap_credits" type="number" min={0} max={100000} defaultValue={values.cap} className={`${inputClass} max-w-32`} />
        </Field>
      </fieldset>

      <div className="flex items-center gap-3">
        <Button type="submit" disabled={pending}>{pending ? "Saving…" : "Save and re-score"}</Button>
        {state?.error ? <span className="text-xs text-red">{state.error}</span> : state?.ok ? <span className="text-xs text-sage">{state.ok}</span> : null}
      </div>
    </form>
  );
}
