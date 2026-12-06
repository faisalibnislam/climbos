"use client";

// "Why was it lost?" (G13): asked when a deal moves to Lost, from the board or the deal page. A reason from a set
// list plus an optional note; Skip moves it without one.

import { AlertDialog } from "@base-ui/react/alert-dialog";
import { useId, useState } from "react";
import { Select, buttonClass, textareaClass } from "@/components/ui";
import { dialogBackdropClass, dialogPopupClass } from "@/components/ui/confirm-dialog";
import { LOST_REASONS, type LostReason } from "./stages";

export type LostAnswer = { reason: LostReason | null; note: string | null };

export function LostReasonDialog({ open, title, onAnswer, onCancel }: { open: boolean; title: string; onAnswer: (a: LostAnswer) => void; onCancel: () => void }) {
  const [reason, setReason] = useState<LostReason>("price");
  const [note, setNote] = useState("");
  const noteId = useId();
  const done = (a: LostAnswer) => {
    onAnswer(a);
    setNote("");
  };
  return (
    <AlertDialog.Root open={open} onOpenChange={(o) => (!o ? onCancel() : null)}>
      <AlertDialog.Portal>
        <AlertDialog.Backdrop className={dialogBackdropClass} />
        <AlertDialog.Popup className={dialogPopupClass}>
          <AlertDialog.Title className="text-title font-semibold leading-snug">Why was {title} lost?</AlertDialog.Title>
          <AlertDialog.Description className="mt-1.5 text-ui text-fg-2">Reports count the reasons, so you can see what to fix.</AlertDialog.Description>
          <div className="mt-4 flex flex-col gap-3">
            <Select aria-label="Reason" value={reason} onValueChange={(v) => setReason(v as LostReason)} options={LOST_REASONS.map((r) => ({ value: r.key, label: r.label }))} />
            <div className="flex flex-col gap-1.5">
              <label htmlFor={noteId} className="text-xs font-medium text-fg-2">
                Note (optional)
              </label>
              <textarea id={noteId} className={textareaClass} value={note} maxLength={500} onChange={(e) => setNote(e.target.value)} placeholder="They went with a cheaper quote." />
            </div>
          </div>
          <div className="mt-5 flex flex-wrap justify-end gap-2">
            <AlertDialog.Close className={buttonClass("ghost")}>Cancel</AlertDialog.Close>
            <button type="button" className={buttonClass("secondary")} onClick={() => done({ reason: null, note: null })}>
              Skip
            </button>
            <button type="button" autoFocus className={buttonClass("primary")} onClick={() => done({ reason, note: note.trim() || null })}>
              Mark as lost
            </button>
          </div>
        </AlertDialog.Popup>
      </AlertDialog.Portal>
    </AlertDialog.Root>
  );
}
