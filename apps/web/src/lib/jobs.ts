// Background work on the worker (apps/worker). When WORKER_ENABLED is "true",
// slow work (lead search, site audits) is handed over with enqueue_job() and
// the page follows the job_requests row; otherwise it runs inline in the
// server action, so local development works without the worker.
export function workerEnabled(env: Record<string, string | undefined> = process.env): boolean {
  return env.WORKER_ENABLED === "true";
}

export type JobStatus = "queued" | "running" | "done" | "failed";

export type JobRow = { status: JobStatus; result: unknown; error: string | null; attempts: number };
