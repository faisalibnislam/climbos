"use client";

import { AlertDialog } from "@base-ui/react/alert-dialog";
import type { ConfirmOptions } from "./confirm";
import { buttonClass } from "./styles";

export const dialogBackdropClass = "fixed inset-0 z-[70] bg-black/25 transition-opacity duration-150 data-[starting-style]:opacity-0 data-[ending-style]:opacity-0";
export const dialogPopupClass =
  "fixed left-1/2 top-[max(12vh,1rem)] z-[70] w-[calc(100vw-2rem)] max-w-md -translate-x-1/2 rounded-panel border border-line bg-surface p-5 text-fg shadow-lg outline-none transition-[opacity,scale] duration-150 ease-[var(--ease)] data-[starting-style]:scale-[0.97] data-[starting-style]:opacity-0 data-[ending-style]:scale-[0.97] data-[ending-style]:opacity-0";

/** A controlled confirmation dialog. Most code should use `useConfirm()` instead. */
export function ConfirmDialog({
  open,
  onOpenChange,
  onConfirm,
  title,
  body,
  confirmLabel = "Confirm",
  cancelLabel = "Cancel",
  destructive = false,
}: ConfirmOptions & { open: boolean; onOpenChange: (open: boolean) => void; onConfirm: () => void }) {
  return (
    <AlertDialog.Root open={open} onOpenChange={(o) => onOpenChange(o)}>
      <AlertDialog.Portal>
        <AlertDialog.Backdrop className={dialogBackdropClass} />
        <AlertDialog.Popup className={dialogPopupClass}>
          <AlertDialog.Title className="text-[15px] font-semibold leading-snug">{title}</AlertDialog.Title>
          {body ? <AlertDialog.Description className="mt-1.5 text-[13px] leading-relaxed text-fg-2">{body}</AlertDialog.Description> : null}
          <div className="mt-5 flex flex-wrap justify-end gap-2">
            <AlertDialog.Close className={buttonClass("secondary")}>{cancelLabel}</AlertDialog.Close>
            <button
              type="button"
              autoFocus={!destructive}
              className={buttonClass(destructive ? "destructive" : "primary")}
              onClick={() => {
                onConfirm();
                onOpenChange(false);
              }}
            >
              {confirmLabel}
            </button>
          </div>
        </AlertDialog.Popup>
      </AlertDialog.Portal>
    </AlertDialog.Root>
  );
}
