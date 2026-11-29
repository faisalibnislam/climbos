"use client";

import { useActionState, useEffect, useRef, type ReactNode } from "react";
import { addCompanyNote, addPerson, createDeal, deleteCompany, updateCompany } from "@/app/crm-actions";
import type { FormState } from "@/app/actions";
import { Button, ErrorText, Field, inputClass, textareaClass } from "@/components/ui";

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

function Status({ state }: { state: FormState }) {
  if (state?.error) return <ErrorText>{state.error}</ErrorText>;
  if (state?.ok) return <span role="status" className="text-xs text-sage">{state.ok}</span>;
  return null;
}

/** Clears the form after a successful save. */
function useResetOnOk(state: FormState) {
  const ref = useRef<HTMLFormElement>(null);
  useEffect(() => {
    if (state?.ok) ref.current?.reset();
  }, [state]);
  return ref;
}

/** A collapsible panel with a button-like summary. A link to #id opens it. */
export function Panel({ id, label, children, open = false, tone = "default" }: { id?: string; label: ReactNode; children: ReactNode; open?: boolean; tone?: "default" | "danger" }) {
  const ref = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    if (!id) return;
    const check = () => {
      if (window.location.hash === `#${id}` && ref.current) {
        ref.current.open = true;
        ref.current.querySelector<HTMLElement>("input, select, textarea")?.focus();
      }
    };
    check();
    window.addEventListener("hashchange", check);
    return () => window.removeEventListener("hashchange", check);
  }, [id]);
  return (
    <details ref={ref} id={id} open={open} className="group scroll-mt-20 rounded-lg border border-line bg-surface [&[open]>summary]:border-b [&[open]>summary]:border-line">
      <summary
        className={`flex cursor-pointer list-none items-center justify-between gap-2 rounded-lg px-4 py-2.5 text-[13px] font-medium hover:bg-hover [&::-webkit-details-marker]:hidden ${tone === "danger" ? "text-red" : "text-fg"}`}
      >
        {label}
        <span aria-hidden className="text-fg-3 transition-transform group-open:rotate-45">+</span>
      </summary>
      <div className="p-4">{children}</div>
    </details>
  );
}

export function EditCompanyForm({ slug, c }: { slug: string; c: CompanyValues }) {
  const [state, action, pending] = useActionState<FormState, FormData>(updateCompany, undefined);
  return (
    <form action={action} className="flex flex-col gap-3">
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
      <div className="flex flex-wrap items-center gap-2">
        <Button type="submit" size="sm" disabled={pending}>{pending ? "Saving…" : "Save details"}</Button>
        <Status state={state} />
      </div>
    </form>
  );
}

export function AddPersonForm({ slug, companyId }: { slug: string; companyId: string }) {
  const [state, action, pending] = useActionState<FormState, FormData>(addPerson, undefined);
  const ref = useResetOnOk(state);
  return (
    <form ref={ref} action={action} className="grid gap-3 sm:grid-cols-2">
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
      <p className="text-xs text-fg-3 sm:col-span-2">Added as a business contact who hasn&apos;t agreed to marketing emails yet.</p>
      <div className="flex flex-wrap items-center gap-2 sm:col-span-2">
        <Button type="submit" size="sm" variant="secondary" disabled={pending}>{pending ? "Adding…" : "Add person"}</Button>
        <Status state={state} />
      </div>
    </form>
  );
}

export function CompanyNoteForm({ slug, companyId }: { slug: string; companyId: string }) {
  const [state, action, pending] = useActionState<FormState, FormData>(addCompanyNote, undefined);
  const ref = useResetOnOk(state);
  return (
    <form ref={ref} action={action} className="flex flex-col gap-2 border-b border-line px-4 py-3">
      <input type="hidden" name="slug" value={slug} />
      <input type="hidden" name="company_id" value={companyId} />
      <label htmlFor={`company-note-${companyId}`} className="text-xs font-medium text-fg-2">Add a note</label>
      <textarea id={`company-note-${companyId}`} name="note" required maxLength={2000} placeholder="e.g. Spoke to reception, the owner is back on Monday" className={textareaClass} />
      <div className="flex items-center gap-2">
        <Button type="submit" size="sm" variant="secondary" disabled={pending}>{pending ? "Saving…" : "Add note"}</Button>
        <Status state={state} />
      </div>
    </form>
  );
}

export function CompanyDealForm({ slug, companyId, companyName, people, symbol }: { slug: string; companyId: string; companyName: string; people: { id: string; name: string }[]; symbol: string }) {
  const [state, action, pending] = useActionState<FormState, FormData>(createDeal, undefined);
  const ref = useResetOnOk(state);
  return (
    <form ref={ref} action={action} className="flex flex-col gap-3">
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
          <select name="contact_id" defaultValue="" className={inputClass}>
            <option value="">No one yet</option>
            {people.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
        </Field>
      ) : null}
      <div className="flex flex-wrap items-center gap-2">
        <Button type="submit" size="sm" disabled={pending}>{pending ? "Adding…" : "Create deal"}</Button>
        <Status state={state} />
      </div>
    </form>
  );
}

export function DeleteCompanyForm({ slug, c, people }: { slug: string; c: CompanyValues; people: number }) {
  const [state, action, pending] = useActionState<FormState, FormData>(deleteCompany, undefined);
  return (
    <form
      action={action}
      onSubmit={(e) => {
        if (!window.confirm(`Delete ${c.name}? This can't be undone.`)) e.preventDefault();
      }}
      className="flex flex-col gap-3"
    >
      <input type="hidden" name="slug" value={slug} />
      <input type="hidden" name="id" value={c.id} />
      <p className="text-xs text-fg-2">Removes the company, its notes and enrichment history. Deals stay, without the company.</p>
      {people ? (
        <fieldset className="flex flex-col gap-1.5 text-[13px]">
          <legend className="mb-1 text-xs font-medium text-fg-2">The {people} {people === 1 ? "person" : "people"} at this company</legend>
          <label className="flex items-center gap-2"><input type="radio" name="people" value="delete" defaultChecked /> Delete them too</label>
          <label className="flex items-center gap-2"><input type="radio" name="people" value="keep" /> Keep them, without a company</label>
        </fieldset>
      ) : null}
      {c.domain ? (
        <label className="flex items-start gap-2 text-[13px]">
          <input type="checkbox" name="suppress" defaultChecked className="mt-0.5" />
          <span>Never contact {c.domain} again <span className="block text-xs text-fg-3">Adds it to your do-not-contact list, so searches and imports skip it.</span></span>
        </label>
      ) : null}
      <div className="flex flex-wrap items-center gap-2">
        <Button type="submit" size="sm" variant="danger" disabled={pending}>{pending ? "Deleting…" : "Delete company"}</Button>
        <Status state={state} />
      </div>
    </form>
  );
}
