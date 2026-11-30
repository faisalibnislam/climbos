"use client";

import { useActionState, useRef } from "react";
import { enrollContacts, requestActivation, saveJourneySettings, saveStep } from "@/app/journey-actions";
import type { FormState } from "@/app/actions";
import { Button, Checkbox, Field, inputClass, NumberInput, Select, textareaClass, Tooltip } from "@/components/ui";
import { IconCheck } from "@/components/icons";
import { PERSONAL_DETAILS, toFriendly, toTokens } from "./personal-details";

function Status({ state }: { state: FormState }) {
  if (state?.error) return <span role="alert" className="text-xs text-red">{state.error}</span>;
  if (state?.ok) return <span className="text-xs text-sage">{state.ok}</span>;
  return null;
}

export type SettingsValues = {
  name: string;
  quiet_start: number | null;
  quiet_end: number | null;
  timezone: string;
  from_name: string | null;
  reply_to: string | null;
  postal_address: string | null;
  link_url: string | null;
};

export function SettingsForm({ slug, id, values, locked }: { slug: string; id: string; values: SettingsValues; locked: boolean }) {
  const [state, action, pending] = useActionState<FormState, FormData>(saveJourneySettings, undefined);
  const quietOn = values.quiet_start !== null;
  return (
    <form action={action} className="grid gap-3 sm:grid-cols-2">
      <input type="hidden" name="slug" value={slug} />
      <input type="hidden" name="id" value={id} />
      <fieldset disabled={locked} className="contents">
        <Field label="Name">
          <input name="name" defaultValue={values.name} required maxLength={120} className={inputClass} />
        </Field>
        <Field label="From name" hint="Shown as the sender. Leave empty to use the sender name in your business profile.">
          <input name="from_name" defaultValue={values.from_name ?? ""} maxLength={120} className={inputClass} />
        </Field>
        <Field label="Reply-to address" hint="Replies go here.">
          <input name="reply_to" type="email" defaultValue={values.reply_to ?? ""} className={inputClass} />
        </Field>
        <Field label="Link" hint="Fills {{link}}: your shop, cart or review page.">
          <input name="link_url" defaultValue={values.link_url ?? ""} placeholder="https://" className={inputClass} />
        </Field>
        <div className="sm:col-span-2">
          <Field label="Postal address" hint="The law needs it in the footer of every marketing email. Leave empty to use the one in your business profile.">
            <textarea name="postal_address" defaultValue={values.postal_address ?? ""} maxLength={500} rows={2} className={textareaClass} />
          </Field>
        </div>
        <div className="flex flex-wrap items-end gap-2 sm:col-span-2">
          <label className="flex h-8 items-center gap-2 text-[13px]">
            <Checkbox name="quiet" defaultChecked={quietOn} disabled={locked} /> Quiet hours from
          </label>
          <NumberInput name="quiet_start" min={0} max={23} defaultValue={values.quiet_start ?? 21} disabled={locked} className="w-20" aria-label="Quiet hours start" />
          <span className="h-8 content-center text-[13px]">to</span>
          <NumberInput name="quiet_end" min={0} max={23} defaultValue={values.quiet_end ?? 8} disabled={locked} className="w-20" aria-label="Quiet hours end" />
          <input name="timezone" defaultValue={values.timezone} className={`${inputClass} max-w-52`} aria-label="Time zone" />
        </div>
        <div className="flex items-center gap-2 sm:col-span-2">
          <Button type="submit" variant="secondary" disabled={pending || locked}>Save settings</Button>
          <Status state={state} />
        </div>
      </fieldset>
    </form>
  );
}

export type StepValues = { id: string; subject: string | null; body: string; wait_hours: number; condition: string };

export function StepForm({ slug, step, locked }: { slug: string; step: StepValues; locked: boolean }) {
  const [state, action, pending] = useActionState<FormState, FormData>(saveStep, undefined);
  const inDays = step.wait_hours > 0 && step.wait_hours % 24 === 0;
  const body = useRef<HTMLTextAreaElement>(null);
  // People edit friendly [labels]; the stored text keeps the {{codes}}.
  const submit = (fd: FormData) => {
    fd.set("body", toTokens(String(fd.get("body") ?? "")));
    fd.set("subject", toTokens(String(fd.get("subject") ?? "")));
    action(fd);
  };
  // Drops a personal detail in at the cursor, so nobody has to type it.
  const insert = (token: string) => {
    const el = body.current;
    if (!el) return;
    const start = el.selectionStart ?? el.value.length;
    const end = el.selectionEnd ?? start;
    el.setRangeText(token, start, end, "end");
    el.focus();
  };
  return (
    <form action={submit} className="flex flex-col gap-2">
      <input type="hidden" name="slug" value={slug} />
      <input type="hidden" name="step_id" value={step.id} />
      <fieldset disabled={locked} className="contents">
        <div className="flex flex-wrap items-end gap-2">
          <label className="flex flex-col gap-1 text-xs text-fg-3">
            Wait
            <div className="flex gap-1">
              <NumberInput name="wait" min={0} step="any" defaultValue={inDays ? step.wait_hours / 24 : step.wait_hours} disabled={locked} className="w-20" aria-label="Wait" />
              <Select
                name="unit"
                aria-label="Wait unit"
                defaultValue={inDays ? "days" : "hours"}
                disabled={locked}
                className="w-24"
                options={[
                  { value: "hours", label: "hours" },
                  { value: "days", label: "days" },
                ]}
              />
            </div>
          </label>
          <label className="flex flex-col gap-1 text-xs text-fg-3">
            Send
            <Select
              name="condition"
              aria-label="Send"
              defaultValue={step.condition}
              disabled={locked}
              className="w-56"
              options={[
                { value: "always", label: "Always" },
                { value: "not_purchased", label: "Only if they haven't bought" },
                { value: "not_opened", label: "Only if they didn't open the last one" },
              ]}
            />
          </label>
        </div>
        <input name="subject" defaultValue={toFriendly(step.subject ?? "")} placeholder="Subject" maxLength={200} className={inputClass} aria-label="Subject" />
        <textarea ref={body} name="body" defaultValue={toFriendly(step.body)} rows={7} maxLength={10000} className={`${textareaClass} text-[13px]`} aria-label="Message" />
        {!locked ? (
          <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Add a personal detail">
            <span className="text-xs text-fg-3">Add:</span>
            {PERSONAL_DETAILS.map((d) => (
              <Tooltip key={d.token} content={`Adds ${d.label.toLowerCase()} where your cursor is`}>
                <button
                  type="button"
                  onClick={() => insert(`[${d.label}]`)}
                  className="inline-flex h-6 items-center gap-1 rounded-full border border-line-2 bg-surface-2 px-2 text-xs text-fg-2 hover:border-line-3 hover:bg-hover hover:text-fg"
                >
                  + {d.label}
                </button>
              </Tooltip>
            ))}
          </div>
        ) : null}
        <p className="text-xs text-fg-3">Personal details are filled in for each person, as in the preview. Your address and an unsubscribe link are added at the bottom for you.</p>
        <div className="flex items-center gap-2">
          <Button type="submit" variant="secondary" size="sm" disabled={pending || locked}>Save step</Button>
          <Status state={state} />
        </div>
      </fieldset>
    </form>
  );
}

export function EnrollForm({ slug, id, filter, eligible }: { slug: string; id: string; filter: { q: string; consent: string; kind: string }; eligible: number }) {
  const [state, action, pending] = useActionState<FormState, FormData>(enrollContacts, undefined);
  return (
    <form action={action} className="flex flex-wrap items-center gap-2">
      <input type="hidden" name="slug" value={slug} />
      <input type="hidden" name="id" value={id} />
      <input type="hidden" name="q" value={filter.q} />
      <input type="hidden" name="consent" value={filter.consent} />
      <input type="hidden" name="kind" value={filter.kind} />
      <Button type="submit" disabled={pending || eligible === 0}>
        Add {eligible} eligible {eligible === 1 ? "person" : "people"}
      </Button>
      <Status state={state} />
    </form>
  );
}

export function ActivateForm({ slug, id, label }: { slug: string; id: string; label: string }) {
  const [state, action, pending] = useActionState<FormState, FormData>(requestActivation, undefined);
  return (
    <form action={action} className="flex flex-wrap items-center gap-2">
      <input type="hidden" name="slug" value={slug} />
      <input type="hidden" name="id" value={id} />
      <Button type="submit" size="sm" disabled={pending}><IconCheck /> {label}</Button>
      <Status state={state} />
    </form>
  );
}
