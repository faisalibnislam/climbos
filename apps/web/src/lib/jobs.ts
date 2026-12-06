import { validSecUserAgent } from "@climbos/leads/form-d-options";

// Background work on the worker (apps/worker). When WORKER_ENABLED is "true",
// slow work (lead search, site audits) is handed over with enqueue_job() and
// the page follows the job_requests row; otherwise it runs inline in the
// server action, so local development works without the worker.
export function workerEnabled(env: Record<string, string | undefined> = process.env): boolean {
  return env.WORKER_ENABLED === "true";
}

/**
 * Whether "Recently raised money" can run: the worker reads the SEC filings,
 * and the SEC needs SEC_USER_AGENT (a name and a contact email) here and on the worker.
 * The Mac app always can: its engine runs the job and reads the contact from
 * SEC_USER_AGENT or Admin › Data sources, and says so itself when neither is set.
 */
export function fundingSearchReady(env: Record<string, string | undefined> = process.env): boolean {
  if (env.NEXT_PUBLIC_CLIMBOS_DESKTOP === "1" || process.env.NEXT_PUBLIC_CLIMBOS_DESKTOP === "1") return true;
  return workerEnabled(env) && validSecUserAgent(env.SEC_USER_AGENT?.trim());
}

export type JobStatus = "queued" | "running" | "done" | "failed";

/** What the worker says it's doing, written while the job runs (job_requests.progress). */
export type JobProgressInfo = { stage: string; detail?: string; percent?: number; history?: string[]; at?: string };

export type JobRow = { status: JobStatus; result: unknown; error: string | null; attempts: number; progress?: JobProgressInfo | null };
