"use client";

// "Add person" on People (docs/audit-basics-2026-12.md item 14): a person with or without a company. Before adding,
// climbOS looks for someone already in the workspace with one of the emails or the LinkedIn profile and offers to
// open them; "Add as a new person" adds them anyway (the main email still can't be in twice).

import { Dialog } from "@base-ui/react/dialog";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { createPerson, type AddPersonState } from "@/app/person-actions";
import { useActionForm } from "@/components/action-form";
import { SubmitButton } from "@/components/submit-button";
import { Field, buttonClass, inputClass, toast } from "@/components/ui";
import { dialogBackdropClass, dialogPopupClass } from "@/components/ui/confirm-dialog";
import { IconPlus } from "@/components/icons";
import { CompanyPicker } from "./company-picker";

const popupClass = `${dialogPopupClass.replace("max-w-[440px]", "max-w-[600px]")} max-h-[calc(100dvh-2rem)] overflow-y-auto`;

export function AddPersonButton({ slug }: { slug: string }) {
  const [open, setOpen] = useState(false);
  return (
    <Dialog.Root open={open} onOpenChange={setOpen}>
      <Dialog.Trigger className={buttonClass("primary")}>
        <IconPlus className="size-3.5" /> Add person
      </Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Backdrop className={dialogBackdropClass} />
        <Dialog.Popup className={popupClass}>
          <Dialog.Title className="text-title">Add a person</Dialog.Title>
          <Dialog.Description className="mt-1 text-body text-fg-2">A name or an email is enough. The company is optional.</Dialog.Description>
          <div className="mt-4">{open ? <AddPersonForm slug={slug} onDone={() => setOpen(false)} /> : null}</div>
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

export function AddPersonForm({ slug, onDone }: { slug: string; onDone: () => void }) {
  const router = useRouter();
  const [company, setCompany] = useState<{ id: string; name: string | null }>({ id: "", name: null });
  const { state, form } = useActionForm<AddPersonState>(createPerson, {
    resetOnSuccess: false,
    onResult: (s) => {
      if (s?.error || !s?.ok) return;
      toast(s.ok, { tone: "success" });
      onDone();
      if (s.link) router.push(s.link);
    },
  });
  const dupes = state?.duplicates ?? [];
  return (
    <form {...form} className="grid gap-3 sm:grid-cols-2">
      <input type="hidden" name="slug" value={slug} />
      <input type="hidden" name="company_id" value={company.id} />
      <Field label="Full name">
        <input name="full_name" maxLength={200} placeholder="Ana Lee" className={inputClass} autoFocus />
      </Field>
      <Field label="Job title">
        <input name="role" maxLength={120} placeholder="Practice manager" className={inputClass} />
      </Field>
      <Field label="Email">
        <input name="email" type="email" maxLength={320} placeholder="ana@company.com" className={inputClass} />
      </Field>
      <Field label="Phone">
        <input name="phone" type="tel" maxLength={40} placeholder="+44 20 7946 0958" className={inputClass} />
      </Field>
      <Field label="Other emails" hint="Separate several with commas.">
        <input name="other_emails" maxLength={2000} placeholder="ana@gmail.com" className={inputClass} />
      </Field>
      <Field label="LinkedIn">
        <input name="linkedin_url" maxLength={300} placeholder="https://www.linkedin.com/in/…" className={inputClass} />
      </Field>
      <div className="flex flex-col gap-1.5">
        <span className="text-ui font-medium text-fg">Company</span>
        <CompanyPicker slug={slug} value={company.id} label={company.name} onChange={(id, name) => setCompany({ id, name })} />
      </div>
      <Field label="Location">
        <input name="location" maxLength={200} placeholder="Leeds, UK" className={inputClass} />
      </Field>
      <p className="text-meta text-fg-2 sm:col-span-2">Added as a business contact who hasn&apos;t agreed to marketing emails yet.</p>
      {state?.error ? (
        <div role="alert" className="flex flex-col gap-2 rounded-control border border-line bg-hover px-3 py-2.5 text-ui sm:col-span-2">
          <span className={dupes.length ? "text-fg" : "text-red"}>{state.error}</span>
          {dupes.length ? (
            <ul className="flex flex-col gap-1">
              {dupes.map((d) => (
                <li key={d.id} className="flex items-center justify-between gap-3">
                  <span className="min-w-0 truncate">
                    {d.name} <span className="text-fg-2">· same {d.matched_on === "email" ? "email" : "LinkedIn"}</span>
                  </span>
                  <Link href={`/app/${slug}/leads/contacts/${d.id}`} onClick={onDone} className={buttonClass("secondary", "sm")}>
                    Open
                  </Link>
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      ) : null}
      <div className="flex flex-wrap justify-end gap-2 sm:col-span-2">
        {dupes.length ? (
          <SubmitButton variant="secondary" name="add_anyway" value="on">
            Add as a new person
          </SubmitButton>
        ) : null}
        <SubmitButton>Add person</SubmitButton>
      </div>
    </form>
  );
}
