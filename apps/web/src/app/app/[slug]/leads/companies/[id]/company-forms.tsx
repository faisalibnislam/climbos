"use client";

import { useState } from "react";
import { addCompanyNote, addPerson, createDeal, deleteCompany, updateCompany } from "@/app/crm-actions";
import type { FormState } from "@/app/actions";
import { useActionForm, FormMessage } from "@/components/action-form";
import { SubmitButton } from "@/components/submit-button";
import { Checkbox, Field, Radio, RadioGroup, Select, inputClass, textareaClass, toast } from "@/components/ui";

/** Closes the dialog a form sits in, with a toast, once it saved. */
const done = (onDone?: () => void) => (s: FormState) => {
  if (s?.error) return;
  if (s?.ok) toast(s.ok, { tone: "success" });
  onDone?.();
};

export type CompanyValues = {
  id: string;
  name: string;
  website: string | null;
  email: string | null;
  phone: string | null;
  address: string | null;
  city: string | null;
  country: string | null;
  category: string | null;
  notes: string | null;
  domain: string | null;
};

export function EditCompanyForm({ slug, c, onDone }: { slug: string; c: CompanyValues; onDone?: () => void }) {
  const { state, form } = useActionForm<FormState>(updateCompany, { resetOnSuccess: false, onResult: done(onDone) });
  return (
    <form {...form} className="flex flex-col gap-3">
      <input type="hidden" name="slug" value={slug} />
      <input type="hidden" name="id" value={c.id} />
      <Field label="Name">
        <input name="name" required maxLength={200} defaultValue={c.name} className={inputClass} />
      </Field>
      <Field label="Website" hint="Needed to find people and emails.">
        <input name="website" defaultValue={c.website ?? ""} placeholder="example.com" className={inputClass} />
      </Field>
      <div className="grid grid-cols-2 gap-3">
        <Field label="Email">
          <input name="email" type="email" defaultValue={c.email ?? ""} className={inputClass} />
        </Field>
        <Field label="Phone">
          <input name="phone" defaultValue={c.phone ?? ""} className={inputClass} />
        </Field>
      </div>
      <Field label="Address">
        <input name="address" defaultValue={c.address ?? ""} className={inputClass} />
      </Field>
      <div className="grid grid-cols-2 gap-3">
        <Field label="City">
          <input name="city" defaultValue={c.city ?? ""} className={inputClass} />
        </Field>
        <Field label="Country">
          <input name="country" defaultValue={c.country ?? ""} className={inputClass} />
        </Field>
      </div>
      <Field label="Category" hint="For example: dentist, software, agency.">
        <input name="category" defaultValue={c.category ?? ""} className={inputClass} />
      </Field>
      <Field label="About them">
        <textarea name="notes" maxLength={2000} defaultValue={c.notes ?? ""} className={textareaClass} />
      </Field>
      <FormMessage state={state?.error ? state : null} />
      <div className="flex flex-wrap justify-end gap-2">
        <SubmitButton>Save details</SubmitButton>
      </div>
    </form>
  );
}

export function AddPersonForm({ slug, companyId, onDone }: { slug: string; companyId: string; onDone?: () => void }) {
  const { state, form } = useActionForm<FormState>(addPerson, { onResult: done(onDone) });
  return (
    <form {...form} className="grid gap-3 sm:grid-cols-2">
      <input type="hidden" name="slug" value={slug} />
      <input type="hidden" name="company_id" value={companyId} />
      <Field label="Full name">
        <input name="full_name" maxLength={200} placeholder="Ana Lee" className={inputClass} />
      </Field>
      <Field label="Job title">
        <input name="role" maxLength={120} placeholder="Practice manager" className={inputClass} />
      </Field>
      <Field label="Work email">
        <input name="email" type="email" maxLength={200} placeholder="ana@company.com" className={inputClass} />
      </Field>
      <Field label="LinkedIn (optional)">
        <input name="linkedin_url" type="url" placeholder="https://www.linkedin.com/in/…" className={inputClass} />
      </Field>
      <p className="text-meta text-fg-2 sm:col-span-2">Added as a business contact who hasn&apos;t agreed to marketing emails yet.</p>
      <FormMessage state={state?.error ? state : null} className="sm:col-span-2" />
      <div className="flex flex-wrap justify-end gap-2 sm:col-span-2">
        <SubmitButton>Add person</SubmitButton>
      </div>
    </form>
  );
}

export function CompanyNoteForm({ slug, companyId }: { slug: string; companyId: string }) {
  const { state, form } = useActionForm<FormState>(addCompanyNote);
  return (
    <form {...form} className="flex flex-col gap-2 px-4 pb-3">
      <input type="hidden" name="slug" value={slug} />
      <input type="hidden" name="company_id" value={companyId} />
      <label htmlFor={`company-note-${companyId}`} className="sr-only">Add a note</label>
      <textarea id={`company-note-${companyId}`} name="note" required maxLength={2000} placeholder="Add a note, e.g. Spoke to reception, the owner is back on Monday" className={textareaClass} />
      <div className="flex items-center gap-2">
        <SubmitButton size="sm" variant="secondary">Add note</SubmitButton>
        <FormMessage state={state} />
      </div>
    </form>
  );
}

export function CompanyDealForm({ slug, companyId, companyName, people, symbol, onDone }: { slug: string; companyId: string; companyName: string; people: { id: string; name: string }[]; symbol: string; onDone?: () => void }) {
  const { state, form } = useActionForm<FormState>(createDeal, { onResult: done(onDone) });
  // form.reset() doesn't reach the person picker, so it's remounted after each new deal.
  const [seen, setSeen] = useState(state);
  const [created, setCreated] = useState(0);
  if (state !== seen) {
    setSeen(state);
    if (state?.ok) setCreated((n) => n + 1);
  }
  return (
    <form {...form} className="flex flex-col gap-3">
      <input type="hidden" name="slug" value={slug} />
      <input type="hidden" name="company_id" value={companyId} />
      <Field label="Deal name">
        <input name="title" required maxLength={200} defaultValue={companyName} className={inputClass} />
      </Field>
      <Field label={`Value (${symbol})`}>
        <input name="value" inputMode="decimal" placeholder="0" className={inputClass} />
      </Field>
      {people.length ? (
        <Field label="Person">
          <Select key={created} name="contact_id" defaultValue="" options={[{ value: "", label: "No one yet" }, ...people.map((p) => ({ value: p.id, label: p.name }))]} />
        </Field>
      ) : null}
      <FormMessage state={state?.error ? state : null} />
      <div className="flex flex-wrap justify-end gap-2">
        <SubmitButton>Create deal</SubmitButton>
      </div>
    </form>
  );
}

export function DeleteCompanyForm({ slug, c, people }: { slug: string; c: CompanyValues; people: number }) {
  // The dialog it sits in is the confirmation, so it doesn't ask twice.
  const { state, form } = useActionForm<FormState>(deleteCompany);
  return (
    <form {...form} className="flex flex-col gap-3">
      <input type="hidden" name="slug" value={slug} />
      <input type="hidden" name="id" value={c.id} />
      <p className="text-meta text-fg-2">Moves the company, its notes and enrichment history to the Trash for 30 days, where it can be restored. Deals stay, without the company.</p>
      {people ? (
        <fieldset className="flex flex-col gap-1.5 text-ui">
          <legend className="mb-1 text-meta font-medium text-fg-2">The {people} {people === 1 ? "person" : "people"} at this company</legend>
          <RadioGroup name="people" defaultValue="keep" className="gap-1.5">
            <Radio value="keep" label="Keep them, without a company" />
            <Radio value="erase" label="Erase them for good (can't be undone)" />
          </RadioGroup>
        </fieldset>
      ) : null}
      {c.domain ? (
        <Checkbox
          name="suppress"
          label={`Never contact ${c.domain} again`}
          description="Adds it to your do-not-contact list, so searches and imports skip it."
        />
      ) : null}
      <FormMessage state={state?.error ? state : null} />
      <div className="flex flex-wrap justify-end gap-2">
        <SubmitButton variant="destructive">Delete company</SubmitButton>
      </div>
    </form>
  );
}
