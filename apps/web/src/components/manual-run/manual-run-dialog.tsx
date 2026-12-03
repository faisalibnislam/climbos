"use client";

// The manual run dialog (docs/intelligence-reference.md, "Manual runs"):
// "Include paid lookups" with the estimate by provider against what each has
// left this month, "Force everything", the count of records, then the run's
// progress (the bar, what's happening, what's slow) and its summary. Runs on
// more than a few records go to the background; the Manual runs panel on the
// page follows them. climbOS's own dialog, never the browser's.

import { Dialog } from "@base-ui/react/dialog";
import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { cancelManualRun, startManualRun } from "@/app/manual-run-actions";
import { JobProgressPanel } from "@/components/progress";
import { Button, Checkbox } from "@/components/ui";
import { dialogBackdropClass, dialogPopupClass } from "@/components/ui/confirm-dialog";
import { buttonClass } from "@/components/ui/styles";
import { useJobRequest } from "@/lib/use-job-request";
import {
  KIND_TITLE,
  costLine,
  costNeedsReview,
  MANUAL_RUN_FOREGROUND_MAX,
  RUN_STAGES,
  isDirectoryTarget,
  targetCount,
  type EstimateResult,
  type ManualKind,
  type ManualTarget,
  type RunResult,
} from "@/lib/manual-run";
import { refreshEverything } from "@/lib/data-changed";
import { RunSummary } from "./run-summary";

/** The Directory people a run changed (its result's `touched`), so Find reloads them. */
export function touchedPeople(result: unknown): number[] | undefined {
  const ids = (result as { touched?: { directory_person_ids?: unknown } } | null)?.touched?.directory_person_ids;
  return Array.isArray(ids) ? ids.map(Number).filter(Number.isSafeInteger) : undefined;
}

/** Tells the Manual runs panel a run started, so it shows at once. */
export const MANUAL_RUN_EVENT = "climbos:manual-run";

const n = (x: number) => x.toLocaleString("en-GB", { maximumFractionDigits: 2 });

export type ManualRunDialogProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  slug: string;
  kind: ManualKind;
  target: ManualTarget;
  /** What the run is on, for the title: "Fixture Smile", "3 companies", "All 240 matching". */
  what: string;
  /** Records the run covers when known ("all matching" knows it from the page). */
  count?: number | null;
  /** Owner or Admin: may include paid lookups. */
  canPay: boolean;
};

export function ManualRunDialog({ open, onOpenChange, slug, kind, target: asked, what: askedWhat, count: askedCount, canPay }: ManualRunDialogProps) {
  const router = useRouter();
  // "Run again on the ones that didn't finish": the same dialog, on just those records (a fresh estimate first).
  const [leftOver, setLeftOver] = useState<{ target: ManualTarget; count: number } | null>(null);
  const target = leftOver?.target ?? asked;
  const count = leftOver ? leftOver.count : askedCount;
  const what = leftOver ? `the ${leftOver.count === 1 ? "one" : leftOver.count.toLocaleString("en-GB")} that didn't finish` : askedWhat;
  const [force, setForce] = useState(false);
  const [paid, setPaid] = useState(false);
  // A large paid run asks for a look at the cost (a tick); a small one stays quiet, with the table behind Details.
  const [costChecked, setCostChecked] = useState(false);
  const [costDetails, setCostDetails] = useState(false);
  const [estimateId, setEstimateId] = useState<string | null>(null);
  const [runId, setRunId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [slowEstimate, setSlowEstimate] = useState(false);
  const total = count ?? targetCount(target);
  const background = total === null || total > MANUAL_RUN_FOREGROUND_MAX;
  const estimate = useJobRequest(estimateId);
  const run = useJobRequest(runId);
  const refreshed = useRef<string | null>(null);

  // A fresh estimate whenever the dialog opens or Force changes (fresh parts count differently).
  useEffect(() => {
    if (!open || runId) return;
    let live = true;
    setEstimateId(null);
    setError(null);
    setCostChecked(false);
    setSlowEstimate(false);
    const slow = setTimeout(() => live && setSlowEstimate(true), 500);
    void startManualRun({ slug, kind, target, includePaid: false, force, dryRun: true }).then((r) => {
      if (!live) return;
      if (r.error) setError(r.error);
      else setEstimateId(r.requestId ?? null);
    });
    return () => {
      live = false;
      clearTimeout(slow);
    };
    // The target is set when the dialog opens (or a left-over run is picked); its identity changes on every render of the caller.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, force, slug, kind, runId, leftOver]);

  // When a run on this page ends (done, or failed after some records were saved), every view showing those
  // records reloads: the page's loaders, and views that keep their own state (Find's results and person sheet).
  useEffect(() => {
    if ((run.state === "done" || run.state === "failed") && runId && refreshed.current !== runId) {
      refreshed.current = runId;
      refreshEverything(router, { source: "manual-run", directoryPersonIds: touchedPeople(run.state === "done" ? run.result : null) });
    }
  }, [run, runId, router]);

  const reset = () => {
    setLeftOver(null);
    setRunId(null);
    setEstimateId(null);
    setPaid(false);
    setForce(false);
    setCostChecked(false);
    setCostDetails(false);
    setError(null);
    setCancelling(false);
  };
  const close = (o: boolean) => {
    onOpenChange(o);
    if (!o) reset();
  };

  const est = estimate.state === "done" ? (estimate.result as EstimateResult) : null;
  const rows = est?.estimate.rows ?? [];
  const over = paid && est && !est.estimate.fits;
  const review = !!(paid && est && !over && costNeedsReview(rows));
  const start = async () => {
    setStarting(true);
    setError(null);
    const r = await startManualRun({ slug, kind, target, includePaid: paid, force, dryRun: false });
    setStarting(false);
    if (r.error) return setError(r.error);
    setRunId(r.requestId ?? null);
    window.dispatchEvent(new CustomEvent(MANUAL_RUN_EVENT, { detail: { requestId: r.requestId } }));
  };
  const cancel = async () => {
    if (!runId) return;
    setCancelling(true);
    const r = await cancelManualRun(runId);
    if (r.error) {
      setError(r.error);
      setCancelling(false);
    }
  };

  const title = `${KIND_TITLE[kind]}: ${what}`;
  const directory = isDirectoryTarget(target);
  return (
    <Dialog.Root open={open} onOpenChange={close}>
      <Dialog.Portal>
        <Dialog.Backdrop className={dialogBackdropClass} />
        <Dialog.Popup className={`${dialogPopupClass} max-w-[520px]`} aria-describedby="manual-run-what">
          <Dialog.Title className="truncate text-title font-semibold leading-snug">{title}</Dialog.Title>
          <p id="manual-run-what" className="mt-1 truncate text-ui text-fg-2">
            {kind === "enrich"
              ? directory
                ? "Updates the Directory record for the whole team. It doesn't add them to your leads."
                : "Free sources first. Paid lookups only if you include them."
              : "Re-reads news, hiring, tech, registers and more, then rescores."}
          </p>

          {!runId ? (
            <div className="mt-4 flex flex-col gap-4">
              <section aria-label="What will run" className="flex flex-col gap-2">
                {error ? (
                  <p role="alert" className="text-ui text-red">
                    {error}
                  </p>
                ) : est ? (
                  <>
                    <p className="text-ui">{est.message}</p>
                    {est.preview.length ? (
                      <ul className="flex flex-col gap-1 text-meta text-fg-2">
                        {est.preview.map((l) => (
                          <li key={l}>{l}</li>
                        ))}
                      </ul>
                    ) : null}
                  </>
                ) : estimate.state === "failed" ? (
                  <p role="alert" className="text-ui text-red">
                    {estimate.error}
                  </p>
                ) : slowEstimate ? (
                  <JobProgressPanel job={estimateId ? estimate : { state: "waiting", status: "queued", retrying: false }} title="Working out what's fresh" stages={RUN_STAGES[kind].slice(0, 2)} compact />
                ) : null}
              </section>

              <div className="flex flex-col gap-3">
                <Checkbox
                  label="Include paid lookups"
                  description={canPay ? "Hunter, Tomba, Snov.io, People Data Labs and web search, within the estimate." : "Only an Owner or Admin can include paid lookups."}
                  checked={paid}
                  disabled={!canPay}
                  onCheckedChange={(on) => setPaid(on === true)}
                />
                {paid && est ? (
                  review || over || !rows.length ? (
                    <EstimateTable rows={rows} notSetUp={est.estimate.notSetUp} />
                  ) : (
                    <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
                      <p className="text-meta text-fg-2">{costLine(rows)}</p>
                      <button type="button" className="text-meta text-sage underline-offset-2 hover:underline" aria-expanded={costDetails} onClick={() => setCostDetails((d) => !d)}>
                        {costDetails ? "Hide details" : "Details"}
                      </button>
                      {costDetails ? <EstimateTable rows={rows} notSetUp={est.estimate.notSetUp} /> : null}
                    </div>
                  )
                ) : null}
                {review ? (
                  <Checkbox
                    label="I've checked the cost"
                    description="This run is large and uses a real share of what's left this month."
                    checked={costChecked}
                    onCheckedChange={(on) => setCostChecked(on === true)}
                  />
                ) : null}
                {over ? (
                  <p role="alert" className="text-meta text-red">
                    {est!.estimate.refusal}
                  </p>
                ) : null}
                <Checkbox label="Force everything" description="Runs parts that are still fresh too." checked={force} onCheckedChange={(on) => setForce(on === true)} />
              </div>

              <div className="flex flex-wrap items-center justify-end gap-2">
                <Dialog.Close className={buttonClass("secondary")}>Close</Dialog.Close>
                <Button type="button" pending={starting} disabled={!est || !!over || (review && !costChecked) || starting} onClick={() => void start()}>
                  {kind === "enrich" ? "Enrich" : "Check now"}
                  {total ? ` ${n(total)}` : ""}
                </Button>
              </div>
            </div>
          ) : (
            <div className="mt-4 flex flex-col gap-3">
              {run.state === "done" ? (
                <RunSummary
                  result={run.result as RunResult}
                  onRunLeftOver={(t, c) => {
                    setRunId(null);
                    setEstimateId(null);
                    setError(null);
                    setLeftOver({ target: t, count: c });
                  }}
                />
              ) : background ? (
                <>
                  <JobProgressPanel job={run} title={title} stages={RUN_STAGES[kind]} compact />
                  <p className="text-meta text-fg-2">This runs in the background. Follow it under Manual runs on this page.</p>
                </>
              ) : (
                <JobProgressPanel job={run} title={title} stages={RUN_STAGES[kind]} />
              )}
              {error ? (
                <p role="alert" className="text-meta text-red">
                  {error}
                </p>
              ) : null}
              <div className="flex flex-wrap items-center justify-end gap-2">
                {run.state === "waiting" ? (
                  <Button type="button" variant="secondary" pending={cancelling} onClick={() => void cancel()}>
                    {cancelling ? "Cancelling…" : "Cancel run"}
                  </Button>
                ) : null}
                <Dialog.Close className={buttonClass(run.state === "waiting" ? "ghost" : "primary")}>{run.state === "waiting" ? "Hide" : "Done"}</Dialog.Close>
              </div>
            </div>
          )}
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

/** Paid calls by provider against what each has left this month. */
export function EstimateTable({ rows, notSetUp }: { rows: EstimateResult["estimate"]["rows"]; notSetUp: string[] }) {
  if (!rows.length)
    return <p className="text-meta text-fg-2">{notSetUp.length ? "No paid lookup is set up for this, so only free sources run." : "Nothing here needs a paid lookup."}</p>;
  const where = { team: "team budget", local: "monthly cap", workspace: "this workspace" } as const;
  return (
    <table className="w-full text-meta">
      <caption className="sr-only">Paid lookups this run may make</caption>
      <thead>
        <tr className="text-left text-fg-2">
          <th className="py-1 font-medium">Provider</th>
          <th className="py-1 text-right font-medium">Up to</th>
          <th className="py-1 text-right font-medium">Left this month</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((r) => (
          <tr key={r.provider} className={`border-t border-line ${r.fits ? "" : "text-red"}`}>
            <td className="py-1">{r.label}</td>
            <td className="tnum py-1 text-right">
              {n(r.amount)} {r.unit}
            </td>
            <td className="tnum py-1 text-right">{r.remaining === null ? "no cap" : `${n(r.remaining)} (${where[r.source]})`}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
