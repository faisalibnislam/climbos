"use client";

import { requestDemo } from "@/app/demo-actions";
import type { FormState } from "@/app/actions";
import { useActionForm } from "@/components/action-form";
import { SubmitButton } from "@/components/submit-button";
import { ErrorText, Field, inputLgClass, textareaClass } from "@/components/ui";
import { valueOf } from "@/lib/form-values";
import { IconCheck } from "@/components/icons";

export function DemoForm() {
  // Keeps what was typed when sending fails, also without JavaScript (the action echoes it).
  const { state, values, form } = useActionForm<FormState>(requestDemo);
  const echo = (name: string) => valueOf(values, name) ?? "";

  if (state?.ok) {
    return (
      <div role="status" className="flex flex-col items-start gap-2">
        <span className="grid size-10 place-items-center rounded-control bg-lime-soft text-sage">
          <IconCheck />
        </span>
        <h2 className="text-title">Thanks, we&apos;ve got your request</h2>
        <p className="text-body text-fg-2">We&apos;ll email you soon to set up a time. Bring your website address and we&apos;ll show you climbOS on your own business.</p>
      </div>
    );
  }

  return (
    <form {...form} className="flex flex-col gap-4">
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Your name">
          <input name="name" defaultValue={echo("name")} required maxLength={120} autoComplete="name" className={inputLgClass} />
        </Field>
        <Field label="Work email">
          <input name="email" defaultValue={echo("email")} type="email" required maxLength={254} autoComplete="email" className={inputLgClass} />
        </Field>
        <Field label="Business name">
          <input name="company" defaultValue={echo("company")} maxLength={160} autoComplete="organization" className={inputLgClass} />
        </Field>
        <Field label="Website">
          <input name="website" defaultValue={echo("website")} maxLength={300} inputMode="url" autoComplete="url" placeholder="yourbusiness.com" className={inputLgClass} />
        </Field>
      </div>
      <Field label="What do you want to grow? (optional)">
        <textarea name="message" defaultValue={echo("message")} maxLength={2000} rows={4} placeholder="More bookings, more leads for our sales team, a better website…" className={textareaClass} />
      </Field>
      {/* Hidden from people; only bots fill it in. */}
      <div aria-hidden="true" className="absolute -left-[9999px] h-0 overflow-hidden">
        <label>
          Company URL
          <input name="company_url" tabIndex={-1} autoComplete="off" />
        </label>
      </div>
      <ErrorText>{state?.error}</ErrorText>
      <div className="flex flex-wrap items-center gap-3">
        <SubmitButton size="lg">Request a demo</SubmitButton>
        <p className="text-meta text-fg-2 [text-wrap:pretty]">
          We only use these details to contact you about climbOS. See our <a href="/privacy" className="underline underline-offset-2 hover:text-fg">privacy policy</a>.
        </p>
      </div>
    </form>
  );
}
