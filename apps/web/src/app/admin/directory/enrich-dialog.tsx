"use client";

import { Dialog } from "@base-ui/react/dialog";
import { useRouter } from "next/navigation";
import type { FormState } from "@/app/actions";
import { startDirectoryEnrich } from "@/app/admin-directory-actions";
import { useActionForm } from "@/components/action-form";
import { SubmitButton } from "@/components/submit-button";
import { buttonClass, Checkbox, ErrorText, Field, NumberInput } from "@/components/ui";
import { dialogBackdropClass, dialogPopupClass } from "@/components/ui/confirm-dialog";

/**
 * Enrich one dataset or the whole directory, in climbOS's own dialog. (It used to be a form in a
 * show/hide panel positioned like a popover, whose closed panel drew as an empty white box.)
 */
export function EnrichDialog({
  open,
  onOpenChange,
  dataset,
  onStarted,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** One dataset; the whole directory when left out. */
  dataset?: { id: string; name: string } | null;
  onStarted?: (message: string) => void;
}) {
  const router = useRouter();
  const { state, form } = useActionForm<FormState>(startDirectoryEnrich, {
    resetOnSuccess: false,
    onResult: (s) => {
      if (s?.error) return;
      onOpenChange(false);
      onStarted?.(s?.ok ?? "Enrichment started.");
      router.refresh();
    },
  });
  const title = dataset ? `Enrich ${dataset.name}` : "Enrich the whole directory";
  return (
    <Dialog.Root open={open} onOpenChange={(o) => onOpenChange(o)}>
      <Dialog.Portal>
        <Dialog.Backdrop className={dialogBackdropClass} />
        <Dialog.Popup className={`${dialogPopupClass} max-w-[480px]`}>
          <Dialog.Title className="truncate text-title font-semibold leading-snug">{title}</Dialog.Title>
          <Dialog.Description className="mt-1 text-ui text-fg-2">
            Checks each email (and the mailbox, with Reacher) and looks up missing LinkedIn profiles. Region-blocked people are skipped.
          </Dialog.Description>
          <form {...form} className="mt-4 flex flex-col gap-4">
            {dataset ? <input type="hidden" name="dataset" value={dataset.id} /> : null}
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="People to check">
                <NumberInput name="max_people" min={1} defaultValue={5000} aria-label="People to check" />
              </Field>
              <Field label="LinkedIn searches" hint="Each is one paid web search. 0 skips LinkedIn.">
                <NumberInput name="linkedin_budget" min={0} defaultValue={0} aria-label="LinkedIn searches" />
              </Field>
            </div>
            <label className="flex items-center gap-2 text-ui text-fg-2">
              <Checkbox name="recheck" /> Check people checked before too
            </label>
            <ErrorText>{state?.error}</ErrorText>
            <div className="flex flex-wrap justify-end gap-2">
              <Dialog.Close className={buttonClass("secondary")}>Cancel</Dialog.Close>
              <SubmitButton pendingLabel="Starting…">Start enriching</SubmitButton>
            </div>
          </form>
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
