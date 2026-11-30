"use client";

// One progress system for every wait in climbOS.
//
// - JobProgressPanel: a background job (search, enrichment, import, audit, sync…). The
//   worker writes what it's doing to job_requests.progress and Realtime delivers it:
//   a bar (real percent when the worker knows it, otherwise estimated from the stage),
//   the current step in plain words, the steps already done, the steps still to come,
//   the time so far, and "you can leave this page" for longer jobs.
// - PendingProgress: a wait on the page itself (an AI answer, an inline save) where
//   nothing reports back: the bar eases forward over the expected time and steps
//   through the action's stages, never claiming to finish before it does.

import { useEffect, useState, type ReactNode } from "react";
import type { JobProgress } from "@/lib/use-job-request";
import { IconCheck } from "@/components/icons";

const clamp = (n: number) => Math.max(0, Math.min(100, n));

function useElapsed(running: boolean, since?: number): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!running) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [running]);
  return since ? Math.max(0, now - since) : 0;
}

const clock = (ms: number) => {
  const s = Math.floor(ms / 1000);
  return s < 60
    ? `${s}s`
    : `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, "0")}s`;
};

/** The bar itself. Without a percent it shows a moving segment (a still one with reduced motion). */
export function ProgressBar({
  percent,
  tone = "working",
  label,
}: {
  percent?: number | null;
  tone?: "working" | "done" | "failed";
  label: string;
}) {
  const known = typeof percent === "number";
  const fill =
    tone === "failed" ? "bg-red" : tone === "done" ? "bg-sage" : "bg-leaf";
  return (
    <div
      role="progressbar"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={known ? Math.round(percent) : undefined}
      aria-busy={tone === "working"}
      className="relative h-1.5 w-full overflow-hidden rounded-full bg-hover"
    >
      {known || tone !== "working" ? (
        <div
          className={`h-full rounded-full ${fill} ${tone === "working" ? "progress-sheen" : ""} transition-[width] duration-(--dur-progress) ease-out`}
          style={{
            width: `${tone === "done" ? 100 : clamp(known ? percent : 100)}%`,
          }}
        />
      ) : (
        <div
          className={`progress-indeterminate absolute inset-y-0 left-0 w-1/3 rounded-full ${fill}`}
        />
      )}
    </div>
  );
}

type StepState = "done" | "now" | "next";

function StepLine({
  state,
  children,
}: {
  state: StepState;
  children: ReactNode;
}) {
  return (
    <li
      className={`flex items-start gap-2 text-ui leading-snug ${state === "next" ? "text-fg-2" : state === "done" ? "text-fg-2" : "font-medium text-fg"}`}
    >
      <span
        aria-hidden="true"
        className="mt-0.5 grid size-4 shrink-0 place-items-center"
      >
        {state === "done" ? (
          <span className="grid size-4 place-items-center rounded-full bg-lime-soft text-sage">
            <IconCheck width={10} height={10} />
          </span>
        ) : state === "now" ? (
          <span className="relative grid size-4 place-items-center">
            {/* A slow opacity breath, not a ping; still with reduced motion. */}
            <span className="breathe size-2 rounded-full bg-leaf" />
          </span>
        ) : (
          <span className="size-2 rounded-full border border-line-3" />
        )}
      </span>
      <span className="min-w-0">{children}</span>
    </li>
  );
}

/**
 * Live progress for a background job.
 * `stages` lists the steps this kind of job goes through, in order, using the same words
 * the worker reports (unknown stages still show; they just can't place the bar).
 */
export function JobProgressPanel({
  job,
  title,
  stages = [],
  compact = false,
  leaveNoteAfterMs = 8_000,
}: {
  job: JobProgress;
  title: string;
  stages?: readonly string[];
  compact?: boolean;
  leaveNoteAfterMs?: number;
}) {
  const waiting = job.state === "waiting";
  const elapsed = useElapsed(waiting, waiting ? job.startedAt : undefined);
  if (job.state === "idle") return null;

  if (job.state === "failed") {
    return (
      <div
        role="alert"
        className="flex flex-col gap-2 rounded-lg border border-line bg-surface p-3"
      >
        <ProgressBar tone="failed" label={`${title}: failed`} />
        <p className="text-ui text-red">{job.error}</p>
      </div>
    );
  }
  if (job.state === "done") return null;

  const info = job.progress ?? null;
  const queued = job.status === "queued" && !info;
  const current =
    info?.stage ??
    (queued
      ? job.retrying
        ? "The service was busy, so we're trying again"
        : "Waiting to start"
      : "Starting");
  const history = info?.history ?? [];
  const index = stages.indexOf(current);
  // A real percent wins; otherwise place the bar by stage, halfway through the current one.
  const percent =
    typeof info?.percent === "number"
      ? info.percent
      : index >= 0 && stages.length
        ? ((index + 0.5) / stages.length) * 100
        : queued
          ? undefined
          : history.length && stages.length
            ? (history.length / (stages.length + 1)) * 100
            : undefined;
  const upcoming =
    index >= 0
      ? stages.slice(index + 1)
      : stages.filter((s) => s !== current && !history.includes(s));

  return (
    <div
      className={`flex flex-col gap-2.5 rounded-card border border-line bg-surface ${compact ? "p-3" : "p-4"}`}
    >
      <div className="flex items-baseline justify-between gap-3">
        <p className="min-w-0 truncate text-section-title">{title}</p>
        {/* The clock ticks every second: kept out of the live region. */}
        <span aria-hidden="true" className="tnum shrink-0 text-meta text-fg-2">
          {typeof percent === "number" && typeof info?.percent === "number"
            ? `${Math.round(percent)}% · `
            : ""}
          {clock(elapsed)}
        </span>
      </div>
      <ProgressBar percent={percent} label={title} />
      {compact ? (
        <p aria-live="polite" className="truncate text-meta text-fg-2">
          {current}
          {info?.detail ? (
            <span> · {info.detail}</span>
          ) : null}
        </p>
      ) : (
        <ol aria-live="polite" className="flex flex-col gap-1.5">
          {history.slice(-3).map((h, i) => (
            <StepLine key={`${h}-${i}`} state="done">
              {h}
            </StepLine>
          ))}
          <StepLine state="now">
            {current}
            {info?.detail ? (
              <span className="font-normal text-fg-2"> · {info.detail}</span>
            ) : null}
          </StepLine>
          {upcoming.slice(0, 3).map((u) => (
            <StepLine key={u} state="next">
              {u}
            </StepLine>
          ))}
        </ol>
      )}
      {!compact && elapsed > leaveNoteAfterMs ? (
        <p className="text-meta text-fg-2">
          You can leave this page. We&apos;ll notify you when it&apos;s done.
        </p>
      ) : null}
    </div>
  );
}

/**
 * Progress for a wait on the page itself, where nothing reports back. The bar eases
 * towards 95% over `expectedMs` and the label steps through `stages`; it only
 * completes when `pending` turns false.
 */
export function PendingProgress({
  pending,
  stages,
  expectedMs = 8_000,
  title,
}: {
  pending: boolean;
  stages: readonly string[];
  expectedMs?: number;
  title?: string;
}) {
  // Time since `pending` turned true, counted by the timer (no clock read during render).
  const [t, setT] = useState(0);
  if (!pending && t !== 0) setT(0);
  useEffect(() => {
    if (!pending) return;
    const start = Date.now();
    const timer = setInterval(() => setT(Date.now() - start), 250);
    return () => clearInterval(timer);
  }, [pending]);
  if (!pending) return null;
  // Fast at first, slowing as it nears the expected time, never past 95%.
  const percent = 95 * (1 - Math.exp(-t / (expectedMs * 0.6)));
  const stage =
    stages[
      Math.min(stages.length - 1, Math.floor((t / expectedMs) * stages.length))
    ] ?? "Working";
  return (
    <div className="flex flex-col gap-1.5">
      <ProgressBar percent={percent} label={title ?? stage} />
      <p className="flex justify-between gap-3 text-meta text-fg-2">
        <span aria-live="polite" className="truncate">{stage}</span>
        <span aria-hidden="true" className="tnum shrink-0">{clock(t)}</span>
      </p>
    </div>
  );
}
