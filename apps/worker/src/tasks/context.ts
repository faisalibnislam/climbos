// What a task sees of the running job, so tasks don't depend on Graphile
// Worker's helpers and can be tested with plain objects.

import type { Database } from "../db";
import type { Log } from "../log";
import { loadRequest, markDone, markFailed, markRunning, type JobKind, type JobRequest } from "../store";

export type JobContext = {
  log: Log;
  /** 1 on the first run. */
  attempts: number;
  maxAttempts: number;
  /**
   * Graphile Worker's abort signal: set when the worker is shutting down.
   * Tasks check it between side-effecting steps (never in the middle of one)
   * and stop early, leaving the rest for the next run.
   */
  signal?: AbortSignal;
  /**
   * What a scheduled source task is doing, for Admin › Data sources (intel_source_runs; see
   * source-runs.ts). Absent for other tasks. Cheap to call often: writes are throttled.
   */
  report?: (update: ProgressUpdate) => void;
};

/** True when the worker is shutting down and the task should stop before its next side effect. */
export const stopping = (ctx: Pick<JobContext, "signal">) => ctx.signal?.aborted === true;

/** A failure retrying can't fix (bad input, missing rows). Marks the request failed without a retry. */
export class PermanentError extends Error {
  override name = "PermanentError";
}

export type QueuedPayload = { request_id: string; workspace_id: string };

/** What a task says it's doing, shown live on the page: "Reading the website", "page 3 of 8". */
export type ProgressUpdate = { stage: string; detail?: string; percent?: number };

export type Progress = {
  /** Reports the current step. Cheap to call often: writes are throttled. */
  report: (update: ProgressUpdate) => void;
  /** Writes the last report now (called before the job finishes). */
  flush: () => Promise<void>;
};

/** A progress reporter that does nothing (tests, inline runs). */
export const NO_PROGRESS: Progress = { report: () => undefined, flush: async () => undefined };

const PROGRESS_EVERY_MS = 800;
const MAX_HISTORY = 8;

/**
 * Writes a job's progress to job_requests.progress, at most about once a second, so a
 * task can report every page or person without flooding the database. A new stage
 * moves the previous one into the finished list. Errors are ignored: progress is a
 * nice-to-have and must never fail the job.
 */
export function progressReporter(db: Database, id: string, ws: string, now: () => number = Date.now): Progress {
  let current: (ProgressUpdate & { history: string[] }) | null = null;
  let dirty = false;
  let lastWrite = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let writing: Promise<void> = Promise.resolve();

  const write = () => {
    timer = undefined;
    if (!dirty || !current) return writing;
    dirty = false;
    lastWrite = now();
    const body = JSON.stringify({ ...current, ...(current.percent !== undefined ? { percent: Math.max(0, Math.min(100, Math.round(current.percent))) } : {}), at: new Date(lastWrite).toISOString() });
    writing = writing
      .then(() =>
        db.asService((q) =>
          q.query("update public.job_requests set progress = $3::jsonb, updated_at = now() where id = $1 and workspace_id = $2 and status = 'running'", [id, ws, body]),
        ),
      )
      .then(() => undefined, () => undefined);
    return writing;
  };

  return {
    report(update) {
      const history = current ? [...current.history] : [];
      if (current && current.stage !== update.stage) history.push(current.stage);
      current = { stage: update.stage.slice(0, 120), ...(update.detail ? { detail: update.detail.slice(0, 160) } : {}), ...(update.percent !== undefined ? { percent: update.percent } : {}), history: history.slice(-MAX_HISTORY) };
      dirty = true;
      const wait = PROGRESS_EVERY_MS - (now() - lastWrite);
      if (wait <= 0) void write();
      else timer ??= setTimeout(() => void write(), wait);
    },
    async flush() {
      if (timer) clearTimeout(timer);
      await write();
    },
  };
}

export function readQueuedPayload(payload: unknown): QueuedPayload {
  const p = (payload ?? {}) as Record<string, unknown>;
  if (typeof p.request_id !== "string" || typeof p.workspace_id !== "string") {
    throw new PermanentError("Job payload needs request_id and workspace_id.");
  }
  return { request_id: p.request_id, workspace_id: p.workspace_id };
}

/**
 * Wraps the work for one job request: loads the request (by id and
 * workspace), marks it running, stores the result or the error. Permanent
 * errors end the request; other errors are rethrown so Graphile Worker
 * retries, and the request only fails after the last attempt.
 */
export async function runRequest(
  db: Database,
  kind: JobKind,
  payload: unknown,
  ctx: JobContext,
  work: (request: JobRequest, progress: Progress) => Promise<unknown>,
): Promise<void> {
  let queued: QueuedPayload;
  try {
    queued = readQueuedPayload(payload);
  } catch (e) {
    ctx.log.error("job payload not valid", { kind, error: e });
    return;
  }
  const { request_id: id, workspace_id: ws } = queued;
  const log = ctx.log.child({ kind, request_id: id, workspace_id: ws });

  const request = await db.asService(async (q) => {
    const r = await loadRequest(q, id, ws, kind);
    if (!r || !(await markRunning(q, id, ws))) return null;
    return r;
  });
  if (!request) {
    log.warn("job request missing or already finished; skipping");
    return;
  }

  const started = Date.now();
  const progress = progressReporter(db, id, ws);
  try {
    const result = await work(request, progress);
    await progress.flush();
    await db.asService((q) => markDone(q, id, ws, result));
    log.info("job request done", { ms: Date.now() - started });
  } catch (e) {
    const permanent = e instanceof PermanentError;
    const final = permanent || ctx.attempts >= ctx.maxAttempts;
    const message = e instanceof Error ? e.message : "Unknown error";
    await db.asService((q) => markFailed(q, id, ws, message, final));
    log.warn("job request failed", { ms: Date.now() - started, final, attempts: ctx.attempts, error: e });
    if (!permanent) throw e;
  }
}

export function stringField(payload: Record<string, unknown>, name: string, max: number): string {
  const v = payload[name];
  const s = typeof v === "string" ? v.trim() : "";
  if (!s) throw new PermanentError(`${name} is required.`);
  if (s.length > max) throw new PermanentError(`${name} is too long (at most ${max} characters).`);
  return s;
}
