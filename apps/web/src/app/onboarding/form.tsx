"use client";

import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { createWorkspace, type FormState } from "@/app/actions";
import { useActionForm } from "@/components/action-form";
import { SubmitButton } from "@/components/submit-button";
import { ErrorText, Field, inputLgClass } from "@/components/ui";
import { valueOf } from "@/lib/form-values";
import { IconCheck } from "@/components/icons";

const MODELS = [
  { value: "ecommerce", label: "Online store", hint: "Shopify, WooCommerce" },
  { value: "local_services", label: "Local or service business", hint: "Bookings, quotes, visits" },
  { value: "agency", label: "Agency", hint: "Client work" },
  { value: "saas", label: "Software or subscription", hint: "Sign-ups, churn" },
  { value: "b2b", label: "B2B with a sales team", hint: "Pipeline, accounts" },
  { value: "other", label: "Something else", hint: "Tell us later" },
];

/** Choice tiles that act as one radio group: arrow keys move and choose (DESIGN.md Choice tiles). */
function BusinessKind({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const root = useRef<HTMLDivElement>(null);
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const at = MODELS.findIndex((m) => m.value === value);
    const step = e.key === "ArrowRight" || e.key === "ArrowDown" ? 1 : e.key === "ArrowLeft" || e.key === "ArrowUp" ? -1 : 0;
    if (!step) return;
    e.preventDefault();
    const next = (at + step + MODELS.length) % MODELS.length;
    onChange(MODELS[next].value);
    root.current?.querySelectorAll<HTMLElement>("[role=radio]")[next]?.focus();
  };
  return (
    <div className="flex flex-col gap-1.5">
      <span id="kind-label" className="text-ui font-medium">
        What kind of business is it?
      </span>
      <div ref={root} role="radiogroup" aria-labelledby="kind-label" onKeyDown={onKeyDown} className="grid grid-cols-2 gap-2 sm:grid-cols-3">
        {MODELS.map((m) => {
          const on = m.value === value;
          return (
            <button
              type="button"
              role="radio"
              aria-checked={on}
              tabIndex={on ? 0 : -1}
              key={m.value}
              onClick={() => onChange(m.value)}
              className={`relative flex flex-col items-start gap-0.5 rounded-card border p-3 pr-8 text-left active:scale-[0.97] ${
                on ? "border-leaf bg-lime-soft" : "border-line-2 bg-surface hover:border-line-3 hover:bg-surface-2"
              }`}
            >
              <span className="text-ui font-medium">{m.label}</span>
              <span className="text-meta text-fg-2">{m.hint}</span>
              {on ? <IconCheck className="absolute right-3 top-3 text-sage" /> : null}
            </button>
          );
        })}
      </div>
    </div>
  );
}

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
    <form {...form} className="flex flex-col gap-5">
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Business name">
          <input name="name" defaultValue={echo("name")} required maxLength={80} placeholder="Acme Dental" className={inputLgClass} autoFocus />
        </Field>
        <Field label="Website (optional)" hint="Leave it blank if you don't have one yet.">
          <input name="website" defaultValue={echo("website")} inputMode="url" placeholder="acmedental.co.uk" className={inputLgClass} />
        </Field>
      </div>

      <input type="hidden" name="business_model" value={model} />
      <BusinessKind value={model} onChange={setModel} />

      <Field label="Main goal for the next 3 months (optional)" hint="For example: 40 new customers a month, or £20k monthly revenue.">
        <input name="goal" defaultValue={echo("goal")} maxLength={300} placeholder="40 new patients a month" className={inputLgClass} />
      </Field>

      {/* The time zone is taken from the browser; sender details are asked for before the first email goes out. */}
      <input type="hidden" name="time_zone" value={tz} />

      <ErrorText>{state?.error}</ErrorText>
      {/* Stays in view on short screens, so the next step is always visible. */}
      <div className="sticky bottom-0 -mx-4 flex items-center gap-3 border-t border-line bg-shell/95 px-4 py-3 backdrop-blur sm:static sm:mx-0 sm:border-0 sm:bg-transparent sm:p-0 sm:backdrop-blur-none">
        <SubmitButton size="lg" className="max-sm:w-full">
          Create workspace
        </SubmitButton>
      </div>
    </form>
  );
}
