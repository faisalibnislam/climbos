"use client";

import { Dialog } from "@base-ui/react/dialog";
import { startTransition, useOptimistic, useState } from "react";
import { addPartner, setPartnerStage } from "@/app/partner-actions";
import type { FormState } from "@/app/actions";
import { FormMessage, useActionForm } from "@/components/action-form";
import { SubmitButton } from "@/components/submit-button";
import { Field, Select, buttonClass, inputClass } from "@/components/ui";
import { dialogBackdropClass, dialogPopupClass } from "@/components/ui/confirm-dialog";
import { IconPlus } from "@/components/icons";
import { KIND_LABEL, NETWORK_LABEL, STAGE_LABEL } from "./labels";

// Forms are 560px wide (DESIGN.md Dialogs); confirmations stay at 440px.
const formPopupClass = dialogPopupClass.replace("max-w-[440px]", "max-w-[560px]");

/** "Add partner": a button that opens the form in a dialog. */
export function AddPartnerDialog({ slug, primary = false }: { slug: string; primary?: boolean }) {
  const [open, setOpen] = useState(false);
  const { state, form } = useActionForm<FormState>(addPartner, {
    onResult: (s) => {
      if (!s?.error) setOpen(false);
    },
  });
  return (
    <Dialog.Root open={open} onOpenChange={(o) => setOpen(o)}>
      <Dialog.Trigger className={buttonClass(primary ? "primary" : "secondary")}>
        <IconPlus /> Add partner
      </Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Backdrop className={dialogBackdropClass} />
        <Dialog.Popup className={formPopupClass}>
          <Dialog.Title className="text-title">Add a partner</Dialog.Title>
          <Dialog.Description className="mt-1 text-body text-fg-2">A creator, affiliate or referrer. Give them a tracked link next.</Dialog.Description>
          <form {...form} className="mt-4 grid gap-4 sm:grid-cols-2">
            <input type="hidden" name="slug" value={slug} />
            <Field label="Name" className="sm:col-span-2">
              <input name="name" required maxLength={200} placeholder="Jess Smith" className={inputClass} />
            </Field>
            <Field label="Type">
              <Select name="kind" defaultValue="creator" options={Object.entries(KIND_LABEL).map(([value, label]) => ({ value, label }))} />
            </Field>
            <Field label="Where they post">
              <Select name="network" defaultValue="instagram" options={Object.entries(NETWORK_LABEL).map(([value, label]) => ({ value, label }))} />
            </Field>
            <Field label="Handle (optional)">
              <input name="handle" maxLength={120} placeholder="@handle" className={inputClass} />
            </Field>
            <Field label="Commission % (optional)">
              <input name="rate" inputMode="decimal" maxLength={6} placeholder="10" className={inputClass} />
            </Field>
            <FormMessage state={state?.error ? state : null} className="sm:col-span-2" />
            <div className="flex flex-wrap justify-end gap-2 sm:col-span-2">
              <Dialog.Close className={buttonClass("secondary")}>Cancel</Dialog.Close>
              <SubmitButton icon={<IconPlus />}>Add partner</SubmitButton>
            </div>
          </form>
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

const STAGES = ["prospect", "contacted", "negotiating", "active", "paused", "ended"] as const;

/** The partner's stage as a dropdown in the row. It saves as soon as you pick, and shows the new stage at once. */
export function StageSelect({ slug, id, name, stage }: { slug: string; id: string; name: string; stage: string }) {
  const [shown, setShown] = useOptimistic(stage);
  const [error, setError] = useState<string | null>(null);
  const change = (next: string) => {
    if (next === shown) return;
    const fd = new FormData();
    fd.set("slug", slug);
    fd.set("id", id);
    fd.set("stage", next);
    startTransition(async () => {
      setShown(next);
      const res = await setPartnerStage(undefined, fd);
      setError(res?.error ?? null);
    });
  };
  return (
    <div className="flex flex-col gap-0.5">
      <Select
        aria-label={`Stage for ${name}`}
        value={shown}
        onValueChange={change}
        size="sm"
        className="w-36"
        options={STAGES.map((st) => ({ value: st, label: STAGE_LABEL[st] }))}
      />
      {error ? (
        <span role="alert" className="text-meta text-red">
          {error}
        </span>
      ) : null}
    </div>
  );
}
