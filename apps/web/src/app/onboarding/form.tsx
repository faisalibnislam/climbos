"use client";

import { useEffect, useState } from "react";
import { createWorkspace, type FormState } from "@/app/actions";
import { useActionForm } from "@/components/action-form";
import { SubmitButton } from "@/components/submit-button";
import { ErrorText, Field, inputClass } from "@/components/ui";
import { valueOf } from "@/lib/form-values";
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
  // Keeps what was typed when creating fails, also without JavaScript (the action echoes it).
  const { state, values, form } = useActionForm<FormState>(createWorkspace);
  const echo = (name: string) => valueOf(values, name) ?? "";
  const [model, setModel] = useState(() => valueOf(values, "business_model") || "ecommerce");
  const [tz, setTz] = useState("");
  // Starts on the browser's time zone, set after hydration so server and client agree.
  useEffect(() => {
    const local = Intl.DateTimeFormat().resolvedOptions().timeZone;
    if (timeZones.includes(local)) queueMicrotask(() => setTz((t) => t || local));
  }, [timeZones]);

  return (
    <form {...form} className="flex flex-col gap-5 rounded-xl border border-line bg-surface p-6 shadow-sm">
      <Field label="Business name">
        <input name="name" defaultValue={echo("name")} required maxLength={80} placeholder="Acme Dental" className={inputClass} autoFocus />
      </Field>
      <Field label="Website" hint="Leave blank if you don't have one yet.">
        <input name="website" defaultValue={echo("website")} inputMode="url" placeholder="acmedental.co.uk" className={inputClass} />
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
                {m.hint ? <span className="text-xs text-fg-2">{m.hint}</span> : null}
              </button>
            );
          })}
        </div>
      </fieldset>

      <Field label="Main goal for the next 3 months" hint="For example: 40 new customers a month, or £20k monthly revenue.">
        <input name="goal" defaultValue={echo("goal")} maxLength={300} placeholder="40 new patients a month" className={inputClass} />
      </Field>

      {/* The time zone is taken from the browser; sender details are asked for before the first email goes out. */}
      <input type="hidden" name="time_zone" value={tz} />

      <ErrorText>{state?.error}</ErrorText>
      <SubmitButton className="h-10 text-sm">
        Create workspace <IconArrowRight />
      </SubmitButton>
    </form>
  );
}
