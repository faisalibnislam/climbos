"use client";

import { useActionState } from "react";
import { saveSenderDetails, type FormState } from "@/app/actions";
import { Button, ErrorText, Field, inputClass, textareaClass } from "@/components/ui";
import { TimeZonePicker } from "@/components/time-zone-picker";
import type { TimeZoneOption } from "@/lib/business-profile";

export function SenderDetailsForm({
  slug,
  businessName,
  timeZones,
  initial,
}: {
  slug: string;
  businessName: string;
  timeZones: TimeZoneOption[];
  initial: { sender_name: string; postal_address: string; time_zone: string };
}) {
  const [state, action, pending] = useActionState<FormState, FormData>(saveSenderDetails, undefined);
  if (state?.ok) return <p className="mt-3 rounded-md bg-lime-soft px-3 py-2 text-[13px] text-sage">{state.ok}</p>;
  return (
    <form action={action} className="mt-3 grid gap-3 sm:grid-cols-2">
      <input type="hidden" name="slug" value={slug} />
      <Field label="Sender name" hint={`Leave empty to use ${businessName}.`}>
        <input name="sender_name" maxLength={120} defaultValue={initial.sender_name} placeholder={businessName} className={inputClass} />
      </Field>
      <Field label="Time zone" hint="Quiet hours and send times follow it.">
        <TimeZonePicker name="time_zone" options={timeZones} defaultValue={initial.time_zone} />
      </Field>
      <div className="sm:col-span-2">
        <Field label="Postal address" hint="Your business address, shown in the email footer.">
          <textarea name="postal_address" required rows={2} maxLength={500} defaultValue={initial.postal_address} placeholder="1 High Street, Leeds LS1 1AA, UK" className={textareaClass} />
        </Field>
      </div>
      <div className="flex flex-col gap-2 sm:col-span-2">
        <ErrorText>{state?.error}</ErrorText>
        <Button type="submit" disabled={pending} className="w-fit">{pending ? "Saving…" : "Save sender details"}</Button>
      </div>
    </form>
  );
}
