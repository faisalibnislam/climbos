"use client";

import { useActionState } from "react";
import { createLink, recordCommission } from "@/app/partner-actions";
import type { FormState } from "@/app/actions";
import { Button, Select, inputClass } from "@/components/ui";

export function LinkForm({ slug, partnerId }: { slug: string; partnerId: string }) {
  const [state, action, pending] = useActionState<FormState, FormData>(createLink, undefined);
  return (
    <form action={action} className="flex flex-wrap gap-2">
      <input type="hidden" name="slug" value={slug} />
      <input type="hidden" name="partner_id" value={partnerId} />
      <input name="destination" required placeholder="Page to open, e.g. acme.com/spring" className={`${inputClass} min-w-48 flex-1`} />
      <input name="discount_code" placeholder="Discount code" className={`${inputClass} max-w-36`} />
      <Button type="submit" variant="secondary" disabled={pending}>Create link</Button>
      {state?.error ? <p className="w-full text-xs text-red">{state.error}</p> : null}
    </form>
  );
}

export function CommissionForm({ slug, partnerId }: { slug: string; partnerId: string }) {
  const [state, action, pending] = useActionState<FormState, FormData>(recordCommission, undefined);
  return (
    <form action={action} className="flex flex-wrap gap-2">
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
      <input name="amount" required inputMode="decimal" placeholder="£" className={`${inputClass} max-w-24`} />
      <input name="reference" placeholder="Order or invoice no." className={`${inputClass} min-w-32 flex-1`} />
      <Button type="submit" variant="secondary" disabled={pending}>Record</Button>
      {state?.error ? <p className="w-full text-xs text-red">{state.error}</p> : null}
    </form>
  );
}
