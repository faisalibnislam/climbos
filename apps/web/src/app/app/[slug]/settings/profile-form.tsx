"use client";

import { useActionState } from "react";
import { saveBusinessProfile, type FormState } from "@/app/actions";
import { Button, Card, ErrorText, Field, inputClass, textareaClass } from "@/components/ui";
import { TimeZonePicker } from "@/components/time-zone-picker";
import type { TimeZoneOption } from "@/lib/business-profile";
import { BrandFields } from "./brand-fields";

const MODELS = [
  ["ecommerce", "Online store"],
  ["local_services", "Local or service business"],
  ["agency", "Agency"],
  ["saas", "Software or subscription"],
  ["b2b", "B2B with a sales team"],
  ["other", "Something else"],
];

type Initial = Record<
  "business_name" | "website" | "business_model" | "offerings" | "customers" | "locations" | "channels" | "goal" | "sender_name" | "postal_address" | "time_zone",
  string
>;

export function ProfileForm({
  slug,
  initial,
  readOnly,
  timeZones,
  defaultSenderName,
  canRename,
  workspaceId,
  logo,
  colors,
}: {
  slug: string;
  initial: Initial;
  readOnly: boolean;
  timeZones: TimeZoneOption[];
  defaultSenderName: string;
  canRename: boolean;
  workspaceId: string;
  logo: { path: string; url: string } | null;
  colors: string[];
}) {
  const [state, action, pending] = useActionState<FormState, FormData>(saveBusinessProfile, undefined);

  return (
    <form action={action} className="flex max-w-2xl flex-col gap-4">
      <input type="hidden" name="slug" value={slug} />
      <fieldset disabled={readOnly} className="contents">
        <Card className="grid gap-4 p-5 sm:grid-cols-2">
          <div className="sm:col-span-2">
            <Field label="Business name" hint={canRename ? "Shown across climbOS and on your emails and pages." : "Only the workspace owner can change the name."}>
              {canRename ? (
                <input name="business_name" required maxLength={80} defaultValue={initial.business_name} className={inputClass} />
              ) : (
                <input defaultValue={initial.business_name} readOnly aria-readonly="true" className={`${inputClass} bg-surface-2 text-fg-2`} />
              )}
            </Field>
          </div>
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
        <BrandFields workspaceId={workspaceId} logo={logo} colors={colors} disabled={readOnly} />
        <Card className="grid gap-4 p-5 sm:grid-cols-2">
          <div className="flex flex-col gap-0.5 sm:col-span-2">
            <h2 className="text-[13px] font-medium">Emails you send</h2>
            <p className="text-xs text-fg-3">Used by journeys, outreach and your landing pages. The law needs a sender and a postal address on every marketing email.</p>
          </div>
          <Field label="Sender name" hint={`Shown as who the email is from. Leave empty to use ${defaultSenderName}.`}>
            <input name="sender_name" defaultValue={initial.sender_name} maxLength={120} placeholder={defaultSenderName} className={inputClass} />
          </Field>
          <Field label="Time zone" hint="Quiet hours and send times follow it.">
            <TimeZonePicker name="time_zone" options={timeZones} defaultValue={initial.time_zone} disabled={readOnly} />
          </Field>
          <div className="sm:col-span-2">
            <Field label="Postal address" hint="Your business address, shown in the footer of every marketing email and landing page.">
              <textarea name="postal_address" defaultValue={initial.postal_address} rows={2} maxLength={500} placeholder="1 High Street, Leeds LS1 1AA, UK" className={textareaClass} />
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
