"use client";

import { Dialog } from "@base-ui/react/dialog";
import { buttonClass } from "@/components/ui";
import { dialogBackdropClass, dialogPopupClass } from "@/components/ui/confirm-dialog";
import { ErasePersonForm } from "../erase-person-form";

/** "Erase person" in the person's header: a danger button that opens the erase form in a dialog. */
export function ErasePersonButton({ slug, id, name }: { slug: string; id: string; name: string }) {
  return (
    <Dialog.Root>
      <Dialog.Trigger data-record-action="erase-person" className={buttonClass("danger")}>
        Erase person
      </Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Backdrop className={dialogBackdropClass} />
        <Dialog.Popup className={dialogPopupClass}>
          <Dialog.Title className="text-title">Erase {name}?</Dialog.Title>
          <Dialog.Description className="mt-1 text-body text-fg-2">For when someone asks you to delete their data.</Dialog.Description>
          <div className="mt-4">
            <ErasePersonForm slug={slug} people={[{ id, name }]} />
          </div>
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
