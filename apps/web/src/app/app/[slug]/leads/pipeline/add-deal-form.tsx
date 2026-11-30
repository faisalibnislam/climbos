"use client";

import { Dialog } from "@base-ui/react/dialog";
import { useState } from "react";
import { createDeal } from "@/app/crm-actions";
import type { FormState } from "@/app/actions";
import { useActionForm, FormMessage } from "@/components/action-form";
import { SubmitButton } from "@/components/submit-button";
import { Combobox, Field, buttonClass, inputClass, toast } from "@/components/ui";
import { dialogBackdropClass, dialogPopupClass } from "@/components/ui/confirm-dialog";
import { IconPlus } from "@/components/icons";

// Forms are 560px wide (DESIGN.md Dialogs); confirmations stay at 440px.
const formPopupClass = dialogPopupClass.replace("max-w-[440px]", "max-w-[560px]");

/** "Add deal": a button that opens the deal form in a dialog. */
export function AddDealDialog({ slug, companies, symbol, primary = false }: { slug: string; companies: { id: string; name: string }[]; symbol: string; primary?: boolean }) {
  const [open, setOpen] = useState(false);
  const { state, form } = useActionForm<FormState>(createDeal, {
    onResult: (s) => {
      if (s?.error) return;
      setOpen(false);
      toast(s?.ok ?? "Deal added", { tone: "success" });
    },
  });
  return (
    <Dialog.Root open={open} onOpenChange={setOpen}>
      <Dialog.Trigger className={buttonClass(primary ? "primary" : "secondary", primary ? "lg" : "md")}>
        <IconPlus /> Add deal
      </Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Backdrop className={dialogBackdropClass} />
        <Dialog.Popup className={formPopupClass}>
          <Dialog.Title className="text-title">Add a deal</Dialog.Title>
          <Dialog.Description className="mt-1 text-body text-fg-2">It starts in Lead. Drag it along the board as it moves.</Dialog.Description>
          <form {...form} className="mt-4 grid gap-4 sm:grid-cols-2">
            <input type="hidden" name="slug" value={slug} />
            <Field label="Deal name" className="sm:col-span-2">
              <input name="title" required maxLength={200} placeholder="Website redesign" className={inputClass} />
            </Field>
            <Field label={`Value (${symbol})`}>
              <input name="value" inputMode="decimal" placeholder="0" className={inputClass} />
            </Field>
            <Field label="Company (optional)">
              <Combobox name="company_id" defaultValue="" placeholder="No company" clearable options={companies.map((c) => ({ value: c.id, label: c.name }))} />
            </Field>
            <FormMessage state={state?.error ? state : null} className="sm:col-span-2" />
            <div className="flex flex-wrap justify-end gap-2 sm:col-span-2">
              <Dialog.Close className={buttonClass("secondary")}>Cancel</Dialog.Close>
              <SubmitButton icon={<IconPlus />}>Add deal</SubmitButton>
            </div>
          </form>
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
