"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { JobProgressPanel } from "@/components/progress";
import type { JobProgressInfo } from "@/lib/jobs";
import { localRpc } from "./local-file";

// The Mac app only (NEXT_PUBLIC_CLIMBOS_LOCAL): a running directory job's live
// bar. The engine writes the job's progress about every half second (stage,
// rows and bytes read, speed, time left, what's slow); this reads it as often,
// one request for every job on the page, and refreshes the page when a job ends.

export type LiveRow = { id: string; status: "queued" | "running" | "done" | "failed"; progress: JobProgressInfo & Record<string, unknown>; error: string | null; started_at: string | null };

const listeners = new Set<(rows: LiveRow[]) => void>();
let timer: ReturnType<typeof setInterval> | null = null;

function subscribe(fn: (rows: LiveRow[]) => void): () => void {
  listeners.add(fn);
  if (!timer) {
    const poll = () => {
      if (document.hidden) return;
      localRpc<LiveRow[]>("climbos_directory_jobs")
        .then((rows) => listeners.forEach((l) => l(rows)))
        .catch(() => {});
    };
    poll();
    timer = setInterval(poll, 500);
  }
  return () => {
    listeners.delete(fn);
    if (!listeners.size && timer) {
      clearInterval(timer);
      timer = null;
    }
  };
}

const IMPORT_STAGES = ["Reading rows", "Removing duplicates", "Writing Parquet", "Finishing"];

export function LiveDirectoryJob({
  id,
  title,
  initial,
  stages = IMPORT_STAGES,
  onEnd,
}: {
  id: string;
  title: string;
  initial: Record<string, unknown>;
  stages?: string[];
  /** Called once when the job ends (its last row; null when it dropped out of the list). */
  onEnd?: (row: LiveRow | null) => void;
}) {
  const router = useRouter();
  const [row, setRow] = useState<LiveRow | null>(null);
  const ended = useRef(false);
  const endRef = useRef(onEnd);
  useEffect(() => {
    endRef.current = onEnd;
  });
  useEffect(
    () =>
      subscribe((rows) => {
        const r = rows.find((x) => x.id === id);
        if (r) setRow(r);
        if ((!r || r.status === "done" || r.status === "failed") && !ended.current) {
          ended.current = true;
          endRef.current?.(r ?? null);
          router.refresh();
        }
      }),
    [id, router, onEnd],
  );
  const progress = (row?.progress ?? initial) as JobProgressInfo & { paused?: string | null; slow?: string | null };
  const status = row?.status ?? "running";
  if (status === "done" || status === "failed") return null;
  return (
    <div className="mt-2">
      <JobProgressPanel
        compact
        title={title}
        stages={stages}
        job={{ state: "waiting", status, retrying: false, progress: progress.stage ? progress : null, startedAt: row?.started_at ? Date.parse(row.started_at) : undefined }}
      />
      {/* Why it waits, or what is slow (the AI clean-up says so). */}
      {progress.paused ? <p className="mt-1 text-meta text-amber">Paused: {progress.paused}</p> : progress.slow ? <p className="mt-1 text-meta text-fg-2">{progress.slow}</p> : null}
    </div>
  );
}
