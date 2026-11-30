"use client";

import { Dialog } from "@base-ui/react/dialog";
import { Radio } from "@base-ui/react/radio";
import { RadioGroup } from "@base-ui/react/radio-group";
import { useState, useSyncExternalStore } from "react";
import { createJourney } from "@/app/journey-actions";
import type { FormState } from "@/app/actions";
import { FormMessage, useActionForm } from "@/components/action-form";
import { SubmitButton } from "@/components/submit-button";
import { Field, buttonClass, inputClass } from "@/components/ui";
import { dialogBackdropClass, dialogPopupClass } from "@/components/ui/confirm-dialog";
import { IconCheck, IconPlus } from "@/components/icons";
import { TEMPLATE_CHOICES } from "@/lib/journey-templates";

const onHashChange = (cb: () => void) => {
  window.addEventListener("hashchange", cb);
  return () => window.removeEventListener("hashchange", cb);
};

// Forms are 560px wide (DESIGN.md Dialogs).
const formPopupClass = dialogPopupClass.replace("max-w-[440px]", "max-w-[560px]");

/** "New journey": a dialog with the starting points as choice tiles, an optional name, and one button. */
export function CreateJourneyDialog({ slug, primary = true }: { slug: string; primary?: boolean }) {
  // The command palette's "New journey" links to #new-journey: open straight away, until it's closed.
  const fromHash = useSyncExternalStore(onHashChange, () => window.location.hash === "#new-journey", () => false);
  const [chosen, setOpen] = useState<boolean | null>(null);
  const open = chosen ?? fromHash;
  const [kind, setKind] = useState<string>("welcome");
  const { state, form } = useActionForm<FormState>(createJourney, {
    // The browser's time zone, read when the form is sent (the business profile's wins on the server).
    onSubmit: (e) => {
      const tz = e.currentTarget.elements.namedItem("timezone");
      if (tz instanceof HTMLInputElement) tz.value = Intl.DateTimeFormat().resolvedOptions().timeZone;
    },
  });
  return (
    <Dialog.Root open={open} onOpenChange={(o) => setOpen(o)}>
      <Dialog.Trigger className={buttonClass(primary ? "primary" : "secondary")}>
        <IconPlus /> New journey
      </Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Backdrop className={dialogBackdropClass} />
        <Dialog.Popup className={formPopupClass}>
          <Dialog.Title className="text-title">New journey</Dialog.Title>
          <Dialog.Description className="mt-1 text-body text-fg-2">Pick a starting point. You can change every email before it goes out.</Dialog.Description>
          <form {...form} className="mt-4 flex flex-col gap-4">
            <input type="hidden" name="slug" value={slug} />
            <input type="hidden" name="timezone" defaultValue="" />
            <fieldset className="flex flex-col gap-1.5">
              <legend className="mb-1.5 text-ui font-medium">Start from</legend>
              <RadioGroup name="kind" value={kind} onValueChange={(v) => setKind(v as string)} aria-label="Start from" className="grid gap-2 sm:grid-cols-2">
                {TEMPLATE_CHOICES.map((t) => (
                  <Radio.Root
                    key={t.kind}
                    value={t.kind}
                    className="group relative flex flex-col items-start gap-0.5 rounded-card border border-line-2 bg-surface p-3 text-left outline-none active:scale-[0.97] data-[checked]:border-leaf data-[checked]:bg-lime-soft focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sage [@media(hover:hover)_and_(pointer:fine)]:hover:border-line-3"
                  >
                    <span className="pr-6 text-ui font-medium text-fg">{t.label}</span>
                    <span className="text-meta text-fg-2">{t.hint}</span>
                    <Radio.Indicator className="absolute right-2.5 top-2.5 grid size-4 place-items-center rounded-full bg-sage text-surface data-[unchecked]:hidden">
                      <IconCheck width={10} height={10} />
                    </Radio.Indicator>
                  </Radio.Root>
                ))}
              </RadioGroup>
            </fieldset>
            <Field label="Name (optional)">
              <input name="name" maxLength={120} placeholder={TEMPLATE_CHOICES.find((t) => t.kind === kind)?.label ?? "New customer welcome"} className={inputClass} />
            </Field>
            <FormMessage state={state?.error ? state : null} />
            <div className="flex flex-wrap justify-end gap-2">
              <Dialog.Close className={buttonClass("secondary")}>Cancel</Dialog.Close>
              <SubmitButton icon={<IconPlus />}>Create journey</SubmitButton>
            </div>
          </form>
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
