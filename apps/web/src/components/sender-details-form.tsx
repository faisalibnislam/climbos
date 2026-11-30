"use client";

import { saveSenderDetails, type FormState } from "@/app/actions";
import { useActionForm } from "@/components/action-form";
import { SubmitButton } from "@/components/submit-button";
import { ErrorText, Field, TimeZoneCombobox, inputClass, textareaClass } from "@/components/ui";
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
  const { state, form } = useActionForm<FormState>(saveSenderDetails);
  if (state?.ok) return <p role="status" className="mt-2 rounded-control bg-lime-soft px-3 py-2 text-ui text-sage">{state.ok}</p>;
  return (
    <form {...form} className="mt-3 grid gap-4 sm:grid-cols-2">
      <input type="hidden" name="slug" value={slug} />
      <Field label="Sender name" hint={`Leave empty to use ${businessName}.`}>
        <input name="sender_name" maxLength={120} defaultValue={initial.sender_name} placeholder={businessName} className={inputClass} />
      </Field>
      <Field label="Time zone" hint="Quiet hours and send times follow it.">
        <TimeZoneCombobox name="time_zone" options={timeZones} defaultValue={initial.time_zone} />
      </Field>
      <div className="sm:col-span-2">
        <Field label="Postal address" hint="Your business address, shown in the email footer.">
          <textarea name="postal_address" required rows={2} maxLength={500} defaultValue={initial.postal_address} placeholder="1 High Street, Leeds LS1 1AA, UK" className={textareaClass} />
        </Field>
      </div>
      <div className="flex flex-col gap-2 sm:col-span-2">
        <ErrorText>{state?.error}</ErrorText>
        <SubmitButton className="w-fit">Save sender details</SubmitButton>
      </div>
    </form>
  );
}
