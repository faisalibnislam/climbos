"use client";

import { useId, useState } from "react";
import { saveBusinessField, type BusinessField } from "@/app/actions";
import { AutoFieldFrame, AutoText, useAutosave } from "@/components/autosave";
import { Card, Select, inputClass } from "@/components/ui";
import { TimeZoneCombobox } from "@/components/ui/time-zone-combobox";
import type { SaveResult } from "@/lib/autosave";
import type { TimeZoneOption } from "@/lib/business-profile";
import { BrandFields } from "./brand-fields";

const MODELS = [
  { value: "ecommerce", label: "Online store" },
  { value: "local_services", label: "Local or service business" },
  { value: "agency", label: "Agency" },
  { value: "saas", label: "Software or subscription" },
  { value: "b2b", label: "B2B with a sales team" },
  { value: "other", label: "Something else" },
];

type Initial = Record<
  "business_name" | "website" | "business_model" | "offerings" | "customers" | "locations" | "channels" | "goal" | "sender_name" | "postal_address" | "time_zone" | "booking_url",
  string
>;

const BAD_WEBSITE = "That website address doesn't look right. Try something like acme.com.";
const websiteError = (v: string) => {
  const raw = v.trim();
  if (!raw) return null;
  try {
    return new URL(/^https?:\/\//i.test(raw) ? raw : `https://${raw}`).hostname.includes(".") ? null : BAD_WEBSITE;
  } catch {
    return BAD_WEBSITE;
  }
};

type Save = (value: string) => Promise<SaveResult>;

const BAD_BOOKING = "Use the full https:// address of your booking page.";
/** A booking page: an https address (Calendly, cal.com, a Google or Microsoft booking page). Empty is fine. */
export const bookingError = (v: string) => {
  const raw = v.trim();
  if (!raw) return null;
  try {
    const u = new URL(raw);
    return u.protocol === "https:" && u.hostname.includes(".") && raw.length <= 500 ? null : BAD_BOOKING;
  } catch {
    return BAD_BOOKING;
  }
};

/** Settings › Business profile. Every field saves on its own as you go. */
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
  const save = (field: BusinessField): Save => (value) => saveBusinessField(slug, field, value);
  const text = (field: keyof Initial, label: string, props: Omit<Partial<Parameters<typeof AutoText>[0]>, "label" | "initial" | "save"> = {}) => (
    <AutoText label={label} initial={initial[field] ?? ""} save={save(field)} disabled={readOnly} {...props} />
  );

  return (
    <div className="flex max-w-2xl flex-col gap-4">
      <Card className="grid gap-4 p-5 sm:grid-cols-2">
        <div className="sm:col-span-2">
          {canRename ? (
            text("business_name", "Business name", {
              hint: "Shown across climbOS and on your emails and pages.",
              maxLength: 80,
              validate: (v) => (v.trim() ? null : "Give your business a name."),
            })
          ) : (
            <ReadOnlyName name={initial.business_name} />
          )}
        </div>
        {text("website", "Website", { placeholder: "acmedental.co.uk", validate: websiteError })}
        <ModelField initial={initial.business_model} save={save("business_model")} disabled={readOnly} />
        <div className="sm:col-span-2">
          {text("offerings", "What you sell", { hint: "Main products or services, and roughly what they cost.", multiline: true, maxLength: 1000 })}
        </div>
        <div className="sm:col-span-2">
          {text("customers", "Your customers, in a sentence", { hint: "Used to write your growth plan. Who buys, further down, decides which leads are suggested.", multiline: true, maxLength: 1000 })}
        </div>
        {text("locations", "Where you sell", { hint: "Separate with commas: Leeds, Manchester, UK-wide." })}
        {text("channels", "Channels you use now", { hint: "Separate with commas: Google, Instagram, email." })}
        <div className="sm:col-span-2">{text("goal", "Main goal for the next 3 months", { placeholder: "40 new patients a month", maxLength: 300 })}</div>
      </Card>
      <BrandFields slug={slug} workspaceId={workspaceId} logo={logo} colors={colors} disabled={readOnly} />
      <Card className="grid gap-4 p-5 sm:grid-cols-2">
        <div className="flex flex-col gap-0.5 sm:col-span-2">
          <h2 className="text-ui font-medium">Emails you send</h2>
          <p className="text-xs text-fg-2">Every marketing email needs a sender and a postal address. Journeys, outreach and pages use these.</p>
        </div>
        {text("sender_name", "Sender name", { hint: `Leave empty to use ${defaultSenderName}.`, maxLength: 120, placeholder: defaultSenderName })}
        <TimeZoneField initial={initial.time_zone} options={timeZones} save={save("time_zone")} disabled={readOnly} />
        <div className="sm:col-span-2">
          {text("postal_address", "Postal address", {
            hint: "Shown in the footer of every marketing email and landing page.",
            multiline: true,
            rows: 2,
            maxLength: 500,
            placeholder: "1 High Street, Leeds LS1 1AA, UK",
            validate: (v) => (v.trim() && v.trim().length < 5 ? "Enter the full postal address, as it should appear in email footers." : null),
          })}
        </div>
        <div className="sm:col-span-2">
          {text("booking_url", "Booking link", {
            hint: "Offered in AI reply drafts to interested leads. Anyone's own link in Your profile wins.",
            maxLength: 500,
            placeholder: "https://cal.com/acme/intro",
            validate: bookingError,
          })}
        </div>
      </Card>
      {readOnly ? <p className="text-ui text-fg-2">Only people on the team can make changes.</p> : null}
    </div>
  );
}

function ReadOnlyName({ name }: { name: string }) {
  const id = useId();
  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={id} className="text-ui font-medium">
        Business name
      </label>
      <input id={id} defaultValue={name} readOnly aria-readonly="true" className={`${inputClass} bg-surface-2 text-fg-2`} />
      <span className="text-xs text-fg-2">Only an Owner or Admin can change the name.</span>
    </div>
  );
}

function ModelField({ initial, save, disabled }: { initial: string; save: Save; disabled: boolean }) {
  const id = useId();
  const [value, setValue] = useState(initial);
  const auto = useAutosave({ initial, save, onExternalChange: setValue });
  return (
    <AutoFieldFrame label="Kind of business" htmlFor={id} state={auto.state} onRetry={() => void auto.retry()}>
      <Select
        id={id}
        value={value}
        disabled={disabled}
        options={MODELS}
        onValueChange={(v) => {
          setValue(v);
          void auto.commit(v);
        }}
      />
    </AutoFieldFrame>
  );
}

function TimeZoneField({ initial, options, save, disabled }: { initial: string; options: TimeZoneOption[]; save: Save; disabled: boolean }) {
  const id = useId();
  const auto = useAutosave({ initial, save });
  return (
    <AutoFieldFrame label="Time zone" htmlFor={id} hint="Quiet hours and send times follow it." state={auto.state} onRetry={() => void auto.retry()}>
      <TimeZoneCombobox id={id} name="time_zone" options={options} defaultValue={initial} disabled={disabled} onValueChange={(v) => void auto.commit(v)} />
    </AutoFieldFrame>
  );
}
