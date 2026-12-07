"use client";

import { useEffect, useState } from "react";
import { AlertDialog } from "@base-ui/react/alert-dialog";
import { buttonClass, inputClass, toast } from "@/components/ui";
import { dialogBackdropClass, dialogPopupClass } from "@/components/ui/confirm-dialog";
import { JobProgressPanel, PendingProgress } from "@/components/progress";
import type { JobProgress } from "@/lib/use-job-request";
import { dataRpc, when } from "../data-ui";

// The Owner's "Put everything back to this backup" (Mac app, Rust: data/rollback.rs): the whole database back to a
// backup, with a confirmation that says what goes back and what stays, the word RESTORE typed to confirm, and the
// rollback's own progress (it runs outside the job queue, which it clears).

export type RollbackTarget = { backup_id: string } | { safety_id: string } | { cloud_id: string };
export type SafetyBackup = { id: string; created_at: string; bytes: number; before?: { created_at: string } };

type Preview = { backup: { id: string; kind: "backup" | "safety" | "cloud"; created_at: string; bytes: number }; other_macs: number };
type Status = {
  running: boolean;
  ok: boolean | null;
  backup_created_at: string;
  stage: string;
  detail: string;
  slow: string | null;
  percent: number;
  history: string[];
  started_at: number;
  message: string | null;
};

export const ROLLBACK_WORD = "RESTORE";
const STAGES = [
  "Stopping background work",
  "Checking the backup",
  "Taking a safety backup",
  "Setting aside what stays as it is",
  "Putting the database back",
  "Bringing the database up to date",
  "Putting back what stays as it is",
  "Settling jobs and campaigns",
  "Telling your teammates' Macs",
  "Finishing",
];
const err = (e: unknown) => (e instanceof Error ? e.message : String(e));
const macs = (n: number) => (n === 1 ? "Your teammate's Mac gets" : `Your teammates' ${n} Macs get`);

/** The confirmation, then the progress until it's done. `ask` opens it for one backup. */
export function useRollback(onDone: () => unknown) {
  const [target, setTarget] = useState<RollbackTarget | null>(null);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [loading, setLoading] = useState(false);
  const [status, setStatus] = useState<Status | null>(null);
  const [polling, setPolling] = useState(false);

  // Follows the rollback until it finishes (it runs outside the job queue, so it has its own status call).
  useEffect(() => {
    if (!polling) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    async function tick() {
      try {
        const r = await dataRpc<{ status: Status | null }>("climbos_data_rollback_status", {});
        if (stopped) return;
        setStatus(r.status);
        if (r.status?.running) {
          timer = setTimeout(() => void tick(), 700);
          return;
        }
        setPolling(false);
        if (r.status?.ok) {
          toast("The database is back to the backup", { description: r.status.message ?? undefined });
          onDone();
        }
      } catch {
        // The database is busy being replaced: ask again shortly.
        if (!stopped) timer = setTimeout(() => void tick(), 1500);
      }
    }
    timer = setTimeout(() => void tick(), 500);
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [polling, onDone]);

  const ask = async (t: RollbackTarget) => {
    setLoading(true);
    try {
      setPreview(await dataRpc<Preview>("climbos_data_rollback_preview", t));
      setTarget(t);
    } catch (e) {
      toast("Couldn't read that backup", { description: err(e), tone: "error" });
    } finally {
      setLoading(false);
    }
  };
  const confirm = async () => {
    const t = target;
    setTarget(null);
    if (!t) return;
    try {
      const r = await dataRpc<{ status: Status | null }>("climbos_data_rollback", { ...t, confirm: ROLLBACK_WORD });
      setStatus(r.status);
      setPolling(true);
    } catch (e) {
      toast("Couldn't put the database back", { description: err(e), tone: "error" });
    }
  };

  const ui = (
    <>
      {loading ? <PendingProgress pending stages={["Reading the backup", "Checking the team's Macs"]} expectedMs={1500} /> : null}
      <RollbackProgress status={status} />
      <RollbackConfirm preview={target ? preview : null} onConfirm={() => void confirm()} onCancel={() => setTarget(null)} />
    </>
  );
  return { ask, ui, busy: loading || polling || !!status?.running };
}

function RollbackProgress({ status }: { status: Status | null }) {
  if (!status || status.ok === true) return null;
  const job: JobProgress =
    status.ok === false
      ? { state: "failed", error: status.message ?? "Putting the database back failed." }
      : {
          state: "waiting",
          status: "running",
          retrying: false,
          startedAt: status.started_at,
          progress: { stage: status.stage, detail: [status.detail, status.slow].filter(Boolean).join(" · "), percent: status.percent, history: status.history },
        };
  return <JobProgressPanel job={job} title={`Putting everything back to ${when(status.backup_created_at)}`} stages={STAGES} leaveNoteAfterMs={Number.POSITIVE_INFINITY} />;
}

/** What goes back, what stays, the team's Macs, and the typed word. */
export function RollbackConfirm({ preview, onConfirm, onCancel }: { preview: Preview | null; onConfirm: () => void; onCancel: () => void }) {
  const [word, setWord] = useState("");
  const open = !!preview;
  // The word is typed afresh each time.
  const cancel = () => {
    setWord("");
    onCancel();
  };
  const go = () => {
    setWord("");
    onConfirm();
  };
  const then = preview ? when(preview.backup.created_at) : "";
  return (
    <AlertDialog.Root open={open} onOpenChange={(o) => (o ? null : cancel())}>
      <AlertDialog.Portal>
        <AlertDialog.Backdrop className={dialogBackdropClass} />
        <AlertDialog.Popup className={`${dialogPopupClass} max-w-[520px]`}>
          <AlertDialog.Title className="text-title font-semibold leading-snug">Put everything back to {then}?</AlertDialog.Title>
          <div className="mt-1.5 flex flex-col gap-3 text-ui leading-relaxed text-fg-2">
            <AlertDialog.Description>Everything in climbOS since {then} is undone, on this Mac and the team&apos;s.</AlertDialog.Description>
            <ul className="flex list-disc flex-col gap-1 pl-4">
              <li>Leads, contacts, workspaces, outreach and settings go back to how they were.</li>
              <li>Queued jobs are cleared, and campaigns that were sending are paused so no one is emailed twice.</li>
              <li>The team, the audit log, suppressions, erased people and the Directory stay as they are now.</li>
              <li>{preview && preview.other_macs > 0 ? `${macs(preview.other_macs)} the rollback through sync.` : "No other Mac is on the team, so only this Mac changes."}</li>
              <li>A safety backup of now is taken first, so you can undo this.</li>
            </ul>
            <label className="flex flex-col gap-1.5">
              <span className="text-ui font-medium text-fg">Type {ROLLBACK_WORD} to confirm</span>
              <input
                className={inputClass}
                value={word}
                autoComplete="off"
                spellCheck={false}
                aria-label={`Type ${ROLLBACK_WORD} to confirm`}
                onChange={(e) => setWord(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && word.trim() === ROLLBACK_WORD) go();
                }}
              />
            </label>
          </div>
          <div className="mt-5 flex flex-wrap justify-end gap-2">
            <AlertDialog.Close className={buttonClass("secondary")}>Cancel</AlertDialog.Close>
            <button type="button" disabled={word.trim() !== ROLLBACK_WORD} className={buttonClass("destructive")} onClick={go}>
              Put everything back
            </button>
          </div>
        </AlertDialog.Popup>
      </AlertDialog.Portal>
    </AlertDialog.Root>
  );
}
