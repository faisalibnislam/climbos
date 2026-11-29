"use client";

import { useActionState, useState } from "react";
import { createWorkspace, type FormState } from "@/app/actions";
import { Button, ErrorText, Field, inputClass } from "@/components/ui";
import { IconArrowRight } from "@/components/icons";

const MODELS = [
  { value: "ecommerce", label: "Online store", hint: "Shopify, WooCommerce" },
  { value: "local_services", label: "Local or service business", hint: "Bookings, quotes, visits" },
  { value: "agency", label: "Agency", hint: "Client work" },
  { value: "saas", label: "Software or subscription", hint: "Sign-ups, churn" },
  { value: "b2b", label: "B2B with a sales team", hint: "Pipeline, accounts" },
  { value: "other", label: "Something else", hint: "" },
];

export function OnboardingForm() {
  const [state, action, pending] = useActionState<FormState, FormData>(createWorkspace, undefined);
  const [model, setModel] = useState("ecommerce");

  return (
    <form action={action} className="flex flex-col gap-5 rounded-xl border border-line bg-surface p-6 shadow-sm">
      <Field label="Business name">
        <input name="name" required maxLength={80} placeholder="Acme Dental" className={inputClass} autoFocus />
      </Field>
      <Field label="Website" hint="Leave blank if you don't have one yet.">
        <input name="website" inputMode="url" placeholder="acmedental.co.uk" className={inputClass} />
      </Field>

      <fieldset className="flex flex-col gap-2">
        <legend className="mb-1.5 text-[13px] font-medium">What kind of business is it?</legend>
        <input type="hidden" name="business_model" value={model} />
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
          {MODELS.map((m) => {
            const on = m.value === model;
            return (
              <button
                type="button"
                key={m.value}
                onClick={() => setModel(m.value)}
                aria-pressed={on}
                className={`flex flex-col items-start rounded-md border px-3 py-2 text-left ${
                  on ? "border-leaf bg-lime-soft" : "border-line-2 hover:border-line-3 hover:bg-hover"
                }`}
              >
                <span className="text-[13px] font-medium">{m.label}</span>
                {m.hint ? <span className="text-xs text-fg-3">{m.hint}</span> : null}
              </button>
            );
          })}
        </div>
      </fieldset>

      <Field label="Main goal for the next 3 months" hint="For example: 40 new customers a month, or £20k monthly revenue.">
        <input name="goal" maxLength={300} placeholder="40 new patients a month" className={inputClass} />
      </Field>

      <ErrorText>{state?.error}</ErrorText>
      <Button type="submit" disabled={pending} className="h-10 text-sm">
        {pending ? "Setting up…" : "Create workspace"} {!pending && <IconArrowRight />}
      </Button>
    </form>
  );
}
