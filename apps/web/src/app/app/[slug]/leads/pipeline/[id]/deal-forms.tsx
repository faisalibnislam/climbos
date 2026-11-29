"use client";

import { useActionState, useMemo, useState } from "react";
import { deleteDeal, updateDeal } from "@/app/crm-actions";
import type { FormState } from "@/app/actions";
import { Button, ErrorText, Field, inputClass } from "@/components/ui";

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
        <select name="company_id" value={companyId} onChange={(e) => setCompanyId(e.currentTarget.value)} className={inputClass}>
          <option value="">No company</option>
          {companies.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
        </select>
      </Field>
      <Field label="Person">
        <select name="contact_id" defaultValue={d.contact_id ?? ""} className={inputClass}>
          <option value="">No one yet</option>
          {choices.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
        </select>
      </Field>
      {d.hasPlanFields ? (
        <>
          <Field label="Expected close date">
            <input name="expected_close_on" type="date" defaultValue={d.expected_close_on ?? ""} className={inputClass} />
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
  return (
    <form
      action={action}
      onSubmit={(e) => {
        if (!window.confirm(`Delete the deal "${title}"? Its notes go too. This can't be undone.`)) e.preventDefault();
      }}
      className="flex flex-col gap-2"
    >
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
