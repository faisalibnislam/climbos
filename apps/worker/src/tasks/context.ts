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
};

/** True when the worker is shutting down and the task should stop before its next side effect. */
export const stopping = (ctx: Pick<JobContext, "signal">) => ctx.signal?.aborted === true;

/** A failure retrying can't fix (bad input, missing rows). Marks the request failed without a retry. */
export class PermanentError extends Error {
  override name = "PermanentError";
}

export type QueuedPayload = { request_id: string; workspace_id: string };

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
  work: (request: JobRequest) => Promise<unknown>,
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
  try {
    const result = await work(request);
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
