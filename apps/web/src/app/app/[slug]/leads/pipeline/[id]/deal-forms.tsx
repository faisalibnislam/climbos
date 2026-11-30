"use client";

import { useActionState, useMemo, useState } from "react";
import { deleteDeal, updateDeal } from "@/app/crm-actions";
import type { FormState } from "@/app/actions";
import { Button, Combobox, DatePicker, ErrorText, Field, inputClass, useConfirmSubmit } from "@/components/ui";

export type DealValues = {
  id: string;
  title: string;
  value: string;
  company_id: string | null;
  contact_id: string | null;
  expected_close_on: string | null;
  next_step: string | null;
  /** False until the close-date columns are on this database. */
  hasPlanFields: boolean;
};

type Option = { id: string; name: string };
type Person = Option & { company_id: string | null };

export function EditDealForm({ slug, d, companies, people, symbol }: { slug: string; d: DealValues; companies: Option[]; people: Person[]; symbol: string }) {
  const [state, action, pending] = useActionState<FormState, FormData>(updateDeal, undefined);
  const [companyId, setCompanyId] = useState(d.company_id ?? "");
  // People at the chosen company first; everyone when no company is picked.
  const choices = useMemo(() => (companyId ? people.filter((p) => p.company_id === companyId || p.id === d.contact_id) : people), [companyId, people, d.contact_id]);
  const [contactId, setContactId] = useState(d.contact_id ?? "");
  // Like a native select, a person who drops out of the list (another company picked) is cleared.
  const contactShown = choices.some((p) => p.id === contactId) ? contactId : "";
  return (
    <form action={action} className="flex flex-col gap-3">
      <input type="hidden" name="slug" value={slug} />
      <input type="hidden" name="id" value={d.id} />
      <Field label="Deal name">
        <input name="title" required maxLength={200} defaultValue={d.title} className={inputClass} />
      </Field>
      <Field label={`Value (${symbol})`}>
        <input name="value" inputMode="decimal" defaultValue={d.value} placeholder="0" className={inputClass} />
      </Field>
      <Field label="Company">
        <Combobox
          name="company_id"
          value={companyId}
          onValueChange={setCompanyId}
          placeholder="No company"
          clearable
          options={companies.map((c) => ({ value: c.id, label: c.name }))}
        />
      </Field>
      <Field label="Person">
        <Combobox
          name="contact_id"
          value={contactShown}
          onValueChange={setContactId}
          placeholder="No one yet"
          clearable
          options={choices.map((p) => ({ value: p.id, label: p.name }))}
        />
      </Field>
      {d.hasPlanFields ? (
        <>
          <Field label="Expected close date">
            <DatePicker name="expected_close_on" defaultValue={d.expected_close_on ?? ""} clearable />
          </Field>
          <Field label="Next step" hint="What happens next, for example: send the quote on Friday.">
            <input name="next_step" maxLength={300} defaultValue={d.next_step ?? ""} className={inputClass} />
          </Field>
        </>
      ) : null}
      <div className="flex flex-wrap items-center gap-2">
        <Button type="submit" size="sm" disabled={pending}>{pending ? "Saving…" : "Save deal"}</Button>
        {state?.error ? <ErrorText>{state.error}</ErrorText> : state?.ok ? <span role="status" className="text-xs text-sage">{state.ok}</span> : null}
      </div>
    </form>
  );
}

export function DeleteDealForm({ slug, id, title }: { slug: string; id: string; title: string }) {
  const [state, action, pending] = useActionState<FormState, FormData>(deleteDeal, undefined);
  const onSubmit = useConfirmSubmit(
    useMemo(
      () => ({
        title: `Delete the deal "${title}"?`,
        body: "Its notes go too. This can't be undone.",
        confirmLabel: "Delete deal",
        destructive: true,
      }),
      [title],
    ),
  );
  return (
    <form action={action} onSubmit={onSubmit} className="flex flex-col gap-2">
      <input type="hidden" name="slug" value={slug} />
      <input type="hidden" name="id" value={id} />
      <p className="text-xs text-fg-2">Removes the deal and its notes. The company and people stay.</p>
      <div className="flex flex-wrap items-center gap-2">
        <Button type="submit" size="sm" variant="danger" disabled={pending}>{pending ? "Deleting…" : "Delete deal"}</Button>
        {state?.error ? <ErrorText>{state.error}</ErrorText> : null}
      </div>
    </form>
  );
}
