"use client";

import { useActionState } from "react";
import { saveBusinessProfile, type FormState } from "@/app/actions";
import { Button, Card, ErrorText, Field, inputClass, textareaClass } from "@/components/ui";

const MODELS = [
  ["ecommerce", "Online store"],
  ["local_services", "Local or service business"],
  ["agency", "Agency"],
  ["saas", "Software or subscription"],
  ["b2b", "B2B with a sales team"],
  ["other", "Something else"],
];

type Initial = Record<"website" | "business_model" | "offerings" | "customers" | "locations" | "channels" | "goal", string>;

export function ProfileForm({ slug, initial, readOnly }: { slug: string; initial: Initial; readOnly: boolean }) {
  const [state, action, pending] = useActionState<FormState, FormData>(saveBusinessProfile, undefined);

  return (
    <form action={action} className="flex max-w-2xl flex-col gap-4">
      <input type="hidden" name="slug" value={slug} />
      <fieldset disabled={readOnly} className="contents">
        <Card className="grid gap-4 p-5 sm:grid-cols-2">
          <Field label="Website">
            <input name="website" defaultValue={initial.website} placeholder="acmedental.co.uk" className={inputClass} />
          </Field>
          <Field label="Kind of business">
            <select name="business_model" defaultValue={initial.business_model} className={inputClass}>
              <option value="">Choose one</option>
              {MODELS.map(([v, l]) => (
                <option key={v} value={v}>{l}</option>
              ))}
            </select>
          </Field>
          <div className="sm:col-span-2">
            <Field label="What you sell" hint="Main products or services, and roughly what they cost.">
              <textarea name="offerings" defaultValue={initial.offerings} rows={3} className={textareaClass} />
            </Field>
          </div>
          <div className="sm:col-span-2">
            <Field label="Who buys from you" hint="Your best customers, in a sentence or two.">
              <textarea name="customers" defaultValue={initial.customers} rows={3} className={textareaClass} />
            </Field>
          </div>
          <Field label="Where you sell" hint="Separate with commas: Leeds, Manchester, UK-wide.">
            <input name="locations" defaultValue={initial.locations} className={inputClass} />
          </Field>
          <Field label="Channels you use now" hint="Separate with commas: Google, Instagram, email.">
            <input name="channels" defaultValue={initial.channels} className={inputClass} />
          </Field>
          <div className="sm:col-span-2">
            <Field label="Main goal for the next 3 months">
              <input name="goal" defaultValue={initial.goal} placeholder="40 new patients a month" className={inputClass} />
            </Field>
          </div>
        </Card>
      </fieldset>
      <ErrorText>{state?.error}</ErrorText>
      {readOnly ? (
        <p className="text-[13px] text-fg-3">You have view access. Ask an owner or editor to make changes.</p>
      ) : (
        <div className="flex items-center gap-3">
          <Button type="submit" disabled={pending}>{pending ? "Saving…" : "Save profile"}</Button>
          {state?.ok ? <span className="text-[13px] text-sage">{state.ok}</span> : null}
        </div>
      )}
    </form>
  );
}
