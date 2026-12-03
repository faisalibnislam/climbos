"use client";

// Admin › Data sources "Run now" (Owner and Admins). One poller for the page: while any
// source task is queued or running it reads admin_source_runs every 2 s (only while the
// window is visible), so each row can show the progress bar, what is happening and why it
// is slow, and refuse a second run. The database refuses the same cases on its own.

import { createContext, useContext, useState, useTransition, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { runSourceNow, sourceRuns } from "@/app/admin-actions";
import { Button } from "@/components/ui";
import { JobProgressPanel } from "@/components/progress";
import { useVisiblePoll } from "@/lib/visible-poll";
import { DATA_SOURCES, RUN_TASK, TASK_LABEL, TASK_QUEUE_NOTE, runGoing, type SourceRun, type SourceRunTask } from "@/lib/data-sources";

type Ctx = { runs: SourceRun[]; started: (run: SourceRun) => void };
const RunsContext = createContext<Ctx | null>(null);

const POLL_MS = 2_000;

/** Holds the latest run of each task and keeps it fresh while one is going. */
export function SourceRunsProvider({ initial, children }: { initial: SourceRun[]; children: ReactNode }) {
  const router = useRouter();
  const [runs, setRuns] = useState(initial);
  const going = runs.some(runGoing);
  useVisiblePoll(async () => {
    const next = await sourceRuns();
    setRuns(next);
    // A run just ended: the usage lines and states above come from the server.
    if (!next.some(runGoing)) router.refresh();
  }, going ? POLL_MS : null);
  const started = (run: SourceRun) => setRuns((prev) => [run, ...prev.filter((r) => r.task !== run.task)]);
  return <RunsContext.Provider value={{ runs, started }}>{children}</RunsContext.Provider>;
}

const nameOf = (id: string | null) => DATA_SOURCES.find((s) => s.id === id)?.name ?? null;

const ago = (iso: string | null) => {
  if (!iso) return "";
  const s = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 1000));
  return s < 60 ? `${s} s ago` : s < 3600 ? `${Math.round(s / 60)} min ago` : `${Math.round(s / 3600)} h ago`;
};

/** The run's progress in the shape JobProgressPanel reads. */
function asJob(run: SourceRun) {
  const queued = run.status === "queued";
  return {
    state: "waiting" as const,
    status: run.status as "queued" | "running",
    retrying: false,
    progress: queued
      ? { stage: TASK_QUEUE_NOTE[run.task], history: [] }
      : { stage: run.stage ?? "Starting", ...(run.detail ? { detail: run.detail } : {}), ...(typeof run.percent === "number" ? { percent: run.percent } : {}), history: [] },
    startedAt: Date.parse(run.started_at ?? run.created_at),
  };
}

/**
 * One source's Run now button and its run. `blocked` is why it can't start (switched off, no
 * key); null when it can. Sources that only run inside enrichment get no control.
 */
export function RunNow({ sourceId, name, blocked, canChange }: { sourceId: string; name: string; blocked: string | null; canChange: boolean }) {
  const ctx = useContext(RunsContext);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const task: SourceRunTask | undefined = RUN_TASK[sourceId];
  if (!ctx || !task) return null;
  const run = ctx.runs.find((r) => r.task === task) ?? null;
  const going = runGoing(run);
  const mine = run?.source === sourceId;
  const reason = !canChange ? "Only the Owner and Admins can run sources." : going ? null : blocked;

  const onRun = () => {
    setError(null);
    start(async () => {
      const r = await runSourceNow(sourceId);
      if (r.error || !r.run) setError(r.error ?? "It couldn't start. Please try again.");
      else ctx.started(r.run);
    });
  };

  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <Button size="sm" variant="secondary" aria-label={`Run now for ${name}`} onClick={onRun} pending={pending} disabled={going || !!reason || pending}>
          Run now
        </Button>
        {going && !mine ? (
          <span className="text-meta text-fg-2">
            {run.source ? `${nameOf(run.source) ?? "Another source"} is running` : `The scheduled ${TASK_LABEL[task]} ${run.status === "queued" ? "is waiting to start" : "is running"}`}
            {run.status === "running" && run.stage ? ` · ${run.stage}` : ""}
            {typeof run.percent === "number" ? ` · ${run.percent}%` : ""}. It shares this run, so wait for it to finish.
          </span>
        ) : reason ? (
          <span className="text-meta text-fg-2">{reason}</span>
        ) : run && mine && run.status === "done" ? (
          <span className="text-meta text-fg-2">
            Finished {ago(run.finished_at)}
            {run.stage && run.stage !== "Starting" ? ` · ${run.stage}${run.detail ? `: ${run.detail}` : ""}` : ""}
          </span>
        ) : run && mine && run.status === "failed" ? (
          <span className="text-meta text-red">Last run failed {ago(run.finished_at ?? run.updated_at)}: {run.error ?? "no reason given"}</span>
        ) : null}
      </div>
      {going && mine ? <JobProgressPanel job={asJob(run)} title={`Running ${name}`} compact /> : null}
      {error ? (
        <p role="alert" className="text-meta text-red">
          {error}
        </p>
      ) : null}
    </div>
  );
}
