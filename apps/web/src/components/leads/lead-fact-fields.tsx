// The Filters fields for country, industry, size, revenue and email status on saved
// Companies and People (gap G5). The address keys are read by lib/lead-facts-filter.ts.

import { Field, Select, inputClass } from "@/components/ui";
import { EMAIL_STATUSES, EMPLOYEE_BANDS, REVENUE_BANDS } from "@/lib/directory-search";
import type { LeadFactKey } from "@/lib/lead-facts-filter";

/** A list in the address ("11-50,51-200") shows as its first value in a one-value picker. */
const first = (v: string | undefined) => (v ?? "").split(",")[0]?.trim() ?? "";

export function LeadFactFields({ values }: { values: Partial<Record<LeadFactKey, string>> }) {
  return (
    <>
      <Field label="Country">
        <input name="country" defaultValue={values.country ?? ""} placeholder="GB" maxLength={60} className={inputClass} />
      </Field>
      <Field label="Industry">
        <input name="industry" defaultValue={values.industry ?? ""} placeholder="Software" maxLength={80} className={inputClass} />
      </Field>
      <Field label="Employees">
        <Select name="size" defaultValue={first(values.size)} options={[{ value: "", label: "Any size" }, ...EMPLOYEE_BANDS.map((b) => ({ value: b.value, label: b.label }))]} />
      </Field>
      <Field label="Revenue">
        <Select name="revenue" defaultValue={first(values.revenue)} options={[{ value: "", label: "Any revenue" }, ...REVENUE_BANDS.map((b) => ({ value: b.value, label: b.label }))]} />
      </Field>
      <Field label="Email status">
        <Select name="email_status" defaultValue={first(values.email_status)} options={[{ value: "", label: "Any status" }, ...EMAIL_STATUSES]} />
      </Field>
    </>
  );
}
