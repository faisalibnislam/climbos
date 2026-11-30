"use client";

import { createLink, recordCommission } from "@/app/partner-actions";
import type { FormState } from "@/app/actions";
import { FormMessage, useActionForm } from "@/components/action-form";
import { SubmitButton } from "@/components/submit-button";
import { Select, inputClass } from "@/components/ui";

export function LinkForm({ slug, partnerId }: { slug: string; partnerId: string }) {
  const { state, form } = useActionForm<FormState>(createLink);
  return (
    <form {...form} className="flex flex-wrap gap-2">
      <input type="hidden" name="slug" value={slug} />
      <input type="hidden" name="partner_id" value={partnerId} />
      <input name="destination" required aria-label="Page the link opens" placeholder="Page to open, e.g. acme.com/spring" className={`${inputClass} min-w-48 flex-1`} />
      <input name="discount_code" aria-label="Discount code (optional)" placeholder="Discount code" className={`${inputClass} w-36`} />
      <SubmitButton variant="secondary">Create link</SubmitButton>
      <FormMessage state={state?.error ? state : undefined} className="w-full" />
    </form>
  );
}

export function CommissionForm({ slug, partnerId }: { slug: string; partnerId: string }) {
  const { state, form } = useActionForm<FormState>(recordCommission);
  return (
    <form {...form} className="flex flex-wrap gap-2">
      <input type="hidden" name="slug" value={slug} />
      <input type="hidden" name="partner_id" value={partnerId} />
      <Select
        name="kind"
        defaultValue="sale"
        aria-label="Kind"
        className="w-32"
        options={[
          { value: "sale", label: "Sale" },
          { value: "lead", label: "Lead" },
          { value: "fee", label: "Fee" },
          { value: "payout", label: "Payment made" },
          { value: "adjustment", label: "Adjustment" },
        ]}
      />
      <input name="amount" required inputMode="decimal" aria-label="Amount in pounds" placeholder="£0.00" className={`${inputClass} w-24`} />
      <input name="reference" aria-label="Order or invoice number (optional)" placeholder="Order or invoice no." className={`${inputClass} min-w-32 flex-1`} />
      <SubmitButton variant="secondary">Record</SubmitButton>
      <FormMessage state={state?.error ? state : undefined} className="w-full" />
    </form>
  );
}
