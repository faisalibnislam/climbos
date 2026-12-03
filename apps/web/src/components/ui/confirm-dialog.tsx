"use client";

import { AlertDialog } from "@base-ui/react/alert-dialog";
import { useId, useState } from "react";
import { typedMatches } from "@/lib/typed-count";
import type { ConfirmOptions } from "./confirm";
import { buttonClass, inputClass } from "./styles";

// The scrim fades; the dialog fades and scales from 0.97 at the centre: 200ms in, 150ms out.
export const dialogBackdropClass = "fixed inset-0 z-[70] bg-scrim transition-opacity duration-(--dur-dialog) data-[ending-style]:duration-(--dur-dialog-out) data-[starting-style]:opacity-0 data-[ending-style]:opacity-0";
export const dialogPopupClass =
  "fixed left-1/2 top-[max(12vh,1rem)] z-[70] w-[calc(100vw-2rem)] max-w-[440px] -translate-x-1/2 rounded-panel border border-line bg-surface p-5 text-fg shadow-lg outline-none transition-[opacity,scale] duration-(--dur-dialog) ease-out data-[ending-style]:duration-(--dur-dialog-out) data-[starting-style]:scale-[0.97] data-[starting-style]:opacity-0 data-[ending-style]:scale-[0.97] data-[ending-style]:opacity-0";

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
  typeToConfirm = null,
}: ConfirmOptions & { open: boolean; onOpenChange: (open: boolean) => void; onConfirm: () => void }) {
  const [typed, setTyped] = useState("");
  const typedId = useId();
  const blocked = !!typeToConfirm && !typedMatches(typed, typeToConfirm);
  return (
    <AlertDialog.Root
      open={open}
      onOpenChange={(o) => {
        if (!o) setTyped("");
        onOpenChange(o);
      }}
    >
      <AlertDialog.Portal>
        <AlertDialog.Backdrop className={dialogBackdropClass} />
        <AlertDialog.Popup className={dialogPopupClass}>
          <AlertDialog.Title className="text-title font-semibold leading-snug">{title}</AlertDialog.Title>
          {body ? <AlertDialog.Description className="mt-1.5 text-ui leading-relaxed text-fg-2">{body}</AlertDialog.Description> : null}
          {typeToConfirm ? <TypedCountField id={typedId} expected={typeToConfirm} value={typed} onChange={setTyped} /> : null}
          <div className="mt-5 flex flex-wrap justify-end gap-2">
            <AlertDialog.Close className={buttonClass("secondary")}>{cancelLabel}</AlertDialog.Close>
            <button
              type="button"
              autoFocus={!destructive && !typeToConfirm}
              disabled={blocked}
              className={buttonClass(destructive ? "destructive" : "primary")}
              onClick={() => {
                if (blocked) return;
                setTyped("");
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

/** "Type 1,240 to confirm": the field a large bulk action needs filled before its button works. */
export function TypedCountField({ id, expected, value, onChange }: { id: string; expected: string; value: string; onChange: (v: string) => void }) {
  return (
    <div className="mt-4 flex flex-col gap-1.5">
      <label htmlFor={id} className="text-ui font-medium">
        Type {expected} to confirm
      </label>
      <input id={id} value={value} onChange={(e) => onChange(e.target.value)} inputMode="numeric" autoComplete="off" spellCheck={false} autoFocus className={inputClass} />
    </div>
  );
}
