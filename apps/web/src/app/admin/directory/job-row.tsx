"use client";

import { useState } from "react";
import type { AdminDirectoryJob } from "@/lib/directory";
import { stopDirectoryJob } from "@/app/admin-directory-actions";
import { Button, Pill } from "@/components/ui";
import { Disclosure } from "@/components/ui/disclosure";
import { Tooltip } from "@/components/ui/tooltip";
import { IconSync } from "@/components/icons";
import { ActionForm } from "../action-form";
import { when } from "../format";
import { LiveDirectoryJob } from "./live-job";
import { localRpc } from "./local-file";
import { JobNote, RetryJob } from "./job-extras";
import { useDirectoryDisk } from "./disk";
import { JOB_STAGES, jobDetails, jobLabel, jobTitle, jobStatus, jobSummary, jobTarget, splitNote } from "./jobs";

/**
 * One row of Recent jobs: a status tag, what ran on what, a one-line summary, who and when, and the long
 * text (clean-up counts, notes, the full error) behind "Details". A running job shows its live bar (Mac).
 * Kept as its own component so other work on the row (Retry, a reason line) merges in one place:
 * `onRetry` adds a Retry button to a failed job, `reason` a line under the summary.
 */
export function JobRow({
  job: j,
  local,
  onRetry,
  reason,
}: {
  job: AdminDirectoryJob;
  /** The Mac app (live bars, Show rejected rows). */
  local: boolean;
  /** Start a failed job again. */
  onRetry?: () => void;
  /** Why it ended the way it did, in plain words ("0 of 0 searches: no web search key"). */
  reason?: string | null;
}) {
  const s = jobStatus(j);
  const active = j.status === "queued" || j.status === "running";
  const summary = jobSummary(j, local);
  // On the Mac the engine's note shows as its own line (JobNote), not in Details.
  const details = jobDetails(j, local, { note: !local });
  const { disk } = useDirectoryDisk();
  const noted = splitNote(j.progress.note).rejects;
  // Until the dataset's rejected rows file is removed (Overview measures it).
  const rejects = noted && !(disk && j.dataset_id && (disk.datasets.find((x) => x.id === j.dataset_id)?.rejects ?? 0) === 0) ? noted : null;
  const [revealError, setRevealError] = useState<string | null>(null);
  const [revealing, setRevealing] = useState(false);

  const reveal = async () => {
    setRevealError(null);
    setRevealing(true);
    try {
      await localRpc("climbos_directory_reveal_rejects", { job_id: j.id });
    } catch (e) {
      setRevealError(e instanceof Error ? e.message : "The file couldn't be shown.");
    } finally {
      setRevealing(false);
    }
  };

  return (
    <li className="flex flex-col gap-1 border-b border-line px-4 py-3 last:border-0" data-job={j.id}>
      <div className="flex items-start gap-3">
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <p className="flex min-w-0 items-center gap-2 text-ui">
            <Pill tone={s.tone}>{s.label}</Pill>
            <span className="shrink-0 font-medium">{jobLabel(j.kind)}</span>
            <span className="min-w-0 truncate text-fg-2">{jobTarget(j, local)}</span>
          </p>
          {summary ? (
            <Tooltip content={summary.length > 90 ? summary : null} className="flex min-w-0 max-w-full">
              <p className="truncate text-meta tnum text-fg-2">{summary}</p>
            </Tooltip>
          ) : null}
          {reason ? <p className="text-meta text-amber">{reason}</p> : null}
          {/* The engine's note on why a run made no paid checks, with "Set up keys" (fix/directory-enrich-memory). */}
          {local && !reason ? <JobNote note={splitNote(j.progress.note).note} link={j.progress.setup_link} /> : null}
        </div>
        <div className="flex shrink-0 items-center gap-2">
          {active ? (
            <ActionForm action={stopDirectoryJob} submit="Stop" pending="Stopping…" size="sm" variant="secondary" inline confirm="Stop this job? What it already did stays.">
              <input type="hidden" name="id" value={j.id} />
            </ActionForm>
          ) : null}
          {j.status === "failed" && onRetry ? (
            <Button size="sm" variant="secondary" onClick={onRetry}>
              <IconSync aria-hidden="true" />
              Retry
            </Button>
          ) : j.status === "failed" && local ? (
            <RetryJob id={j.id} />
          ) : null}
        </div>
      </div>

      {/* The Mac app's jobs report every half second: a live bar with what's happening and what's slow. */}
      {local && active ? (
        <LiveDirectoryJob id={j.id} title={`${jobTitle(j.kind)} ${j.dataset_name ?? j.payload.dataset_name ?? ""}`.trim()} initial={j.progress} stages={JOB_STAGES[j.kind]} />
      ) : null}

      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-meta text-fg-2">
        <span className="tnum">
          {when(j.created_at)}
          {j.requested_by_email ? ` · ${j.requested_by_email}` : ""}
        </span>
        {local && rejects ? (
          <button type="button" onClick={() => void reveal()} disabled={revealing} className="font-medium text-fg underline-offset-2 hover:underline disabled:opacity-55">
            Show {rejects} rejected rows
          </button>
        ) : null}
        {j.status === "failed" && j.error ? (
          <Tooltip content={j.error.length > 80 ? j.error : null} className="flex min-w-0 max-w-full">
            <span className="truncate text-red">{j.error}</span>
          </Tooltip>
        ) : null}
      </div>
      {revealError ? (
        <p role="alert" className="text-meta text-red">
          {revealError}
        </p>
      ) : null}
      {details.length ? (
        <Disclosure
          summary={<span>Details</span>}
          summaryClassName="w-fit text-meta font-medium text-fg-2 hover:text-fg"
          panelClassName="mt-1 flex flex-col gap-1 rounded-chip bg-surface-2 px-3 py-2 text-meta text-fg-2"
        >
          {details.map((line, i) => (
            <p key={i} className="whitespace-pre-line [overflow-wrap:anywhere]">
              {line}
            </p>
          ))}
        </Disclosure>
      ) : null}
    </li>
  );
}
