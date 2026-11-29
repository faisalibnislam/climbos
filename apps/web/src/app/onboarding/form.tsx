"use client";

import { useActionState, useEffect, useState } from "react";
import { createWorkspace, type FormState } from "@/app/actions";
import { Button, ErrorText, Field, inputClass, textareaClass } from "@/components/ui";
import { IconArrowRight } from "@/components/icons";

const MODELS = [
  { value: "ecommerce", label: "Online store", hint: "Shopify, WooCommerce" },
  { value: "local_services", label: "Local or service business", hint: "Bookings, quotes, visits" },
  { value: "agency", label: "Agency", hint: "Client work" },
  { value: "saas", label: "Software or subscription", hint: "Sign-ups, churn" },
  { value: "b2b", label: "B2B with a sales team", hint: "Pipeline, accounts" },
  { value: "other", label: "Something else", hint: "" },
];

export function OnboardingForm({ timeZones }: { timeZones: string[] }) {
  const [state, action, pending] = useActionState<FormState, FormData>(createWorkspace, undefined);
  const [model, setModel] = useState("ecommerce");
  const [tz, setTz] = useState("");
  // Starts on the browser's time zone, set after hydration so server and client agree.
  useEffect(() => {
    const local = Intl.DateTimeFormat().resolvedOptions().timeZone;
    if (timeZones.includes(local)) queueMicrotask(() => setTz((t) => t || local));
  }, [timeZones]);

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

      <fieldset className="flex flex-col gap-3 border-t border-line pt-4">
        <legend className="sr-only">Emails you send</legend>
        <p className="text-[13px] font-medium">For the emails you send</p>
        <p className="-mt-2 text-xs text-fg-3">Every marketing email needs a sender and a postal address. You can add these later in the business profile.</p>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Sender name" hint="Leave empty to use the business name.">
            <input name="sender_name" maxLength={120} placeholder="Acme Dental" className={inputClass} />
          </Field>
          <Field label="Time zone">
            <select name="time_zone" value={tz} onChange={(e) => setTz(e.target.value)} className={inputClass}>
              <option value="">Choose one</option>
              {timeZones.map((z) => (
                <option key={z} value={z}>{z.replace(/_/g, " ")}</option>
              ))}
            </select>
          </Field>
        </div>
        <Field label="Postal address" hint="Shown in the footer of your marketing emails and landing pages.">
          <textarea name="postal_address" rows={2} maxLength={500} placeholder="1 High Street, Leeds LS1 1AA, UK" className={textareaClass} />
        </Field>
      </fieldset>

      <ErrorText>{state?.error}</ErrorText>
      <Button type="submit" disabled={pending} className="h-10 text-sm">
        {pending ? "Setting up…" : "Create workspace"} {!pending && <IconArrowRight />}
      </Button>
    </form>
  );
}
