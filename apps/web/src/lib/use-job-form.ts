"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";
import { useJobRequest, type JobProgress } from "./use-job-request";

export type JobFormState = { ok?: string; error?: string; requestId?: string } | undefined;

/**
 * For a form whose action may hand its work to the worker (WORKER_ENABLED):
 * follows state.requestId when there is one, refreshes the page when the job
 * finishes, and says what to show. The job's result `message` is the text
 * the inline action would have returned; its error is already worded for
 * people. Without a requestId the action's own ok or error is shown.
 */
export function useJobForm(state: JobFormState): { waiting: boolean; ok?: string; error?: string; job: JobProgress } {
  const job = useJobRequest(state?.requestId);
  const router = useRouter();
  const finished = job.state === "done" || job.state === "failed";
  useEffect(() => {
    if (finished) router.refresh();
  }, [finished, router]);

  if (!state?.requestId) return { waiting: false, ok: state?.ok, error: state?.error, job };
  if (job.state === "done") {
    const message = (job.result as { message?: unknown } | null)?.message;
    return { waiting: false, ok: typeof message === "string" ? message : "Done.", job };
  }
  if (job.state === "failed") return { waiting: false, error: job.error, job };
  return { waiting: true, ok: state.ok, job };
}
