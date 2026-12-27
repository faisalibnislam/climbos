"use client";
// What people sent of a work they tested: the text, small copies and stills. climbOS deletes it 30 days after the test, or here at once. The report stays.
import { call, useAct } from "@/lib/call";
import { day } from "@/lib/format";
import { Confirm } from "@/ui/kit";
import { manages, spends, useApp } from "./app";
import type { Stored } from "./test";

/** Whether this person may delete them now: whoever may delete the test, as long as there are any. */
export function useCanDeleteFiles(info: Stored) { const { role } = useApp(); return Boolean(info.filesUntil) && spends(role) && (info.mine || manages(role)); }
/** Asks first and says what stays. */
export function DeleteFiles({ info, onClose, onDone }: { info: Stored; onClose: () => void; onDone: () => void }) {
  const { team } = useApp(), { busy, error, act } = useAct();
  return (
    <Confirm open title="Delete the files of this test?" busy={busy ? "Deleting the files" : undefined} error={error ?? undefined} onClose={onClose}
      text={`The text, the small copies and the pictures nobody sees in the report are deleted now${info.filesUntil ? ` instead of on ${day(info.filesUntil)}` : ""}. The report stays, with its short quotes and the pictures it shows. Testing it again takes the file. A file another test uses goes with that test’s.`}
      actions={[{ title: "Delete files", danger: true, stays: true, onClick: () => void act(async () => { await call("runs.deleteFiles", { team, uuid: info.uuid }); onDone(); onClose(); }) }]} />
  );
}
/** One line in the report once they are gone. */
export const FilesGone = ({ info }: { info: Stored }) => (info.filesGone ? <p className="shrink-0 px-gutter pt-4 text-meta text-fg-2">The files of this test were deleted on {day(info.filesGone)}. A file another test uses goes with that test’s. Testing it again takes the file.</p> : null);
