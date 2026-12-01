// Runs of the scheduled source tasks, recorded for Admin › Data sources (migration
// 20261204100000_intel_source_run_now.sql). Every run is recorded, scheduled or
// started with "Run now": a row in intel_source_runs that the task's reports
// (ctx.report) keep current, so the page shows a progress bar, what is happening
// and what is slow, and refuses a second run while one is going.

import type { Database } from "../db";
import type { JobContext, ProgressUpdate } from "./context";

/** The tasks Data sources can run (intel_source_runs.task). */
export const SOURCE_RUN_TASKS = ["tender_watch", "mention_watch", "digital_estimates", "intent_watch", "news_watch", "job_board_watch"] as const;
export type SourceRunTask = (typeof SOURCE_RUN_TASKS)[number];

type Handler = (payload: unknown, ctx: JobContext) => Promise<void>;

const REPORT_EVERY_MS = 1_000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The run id a "Run now" payload carries, if any. */
export function sourceRunId(payload: unknown): string | null {
  const id = (payload as { run_id?: unknown } | null)?.run_id;
  return typeof id === "string" && UUID.test(id) ? id : null;
}

/** The `only` filter a "Run now" payload carries: one tender source, or a list of intent detectors. */
export function sourceRunOnly(payload: unknown): string[] | null {
  const only = (payload as { only?: unknown } | null)?.only;
  if (typeof only === "string") return [only];
  if (Array.isArray(only) && only.every((x) => typeof x === "string")) return only as string[];
  return null;
}

/**
 * Wraps a scheduled source task: marks its run row running (or adds one for a scheduled run),
 * writes its reports at most once a second, and records how it ended. Recording never fails
 * the task; the task's own error is rethrown after it is recorded.
 */
export function trackSourceRun(db: Database, task: SourceRunTask, handler: Handler, now: () => number = Date.now): Handler {
  return async (payload, ctx) => {
    const safe = async <T>(fn: () => Promise<T>): Promise<T | null> => {
      try {
        return await fn();
      } catch (e) {
        ctx.log.warn("source run: couldn't record", { task, error: e instanceof Error ? e.message.slice(0, 200) : "error" });
        return null;
      }
    };
    const given = sourceRunId(payload);
    const id =
      (await safe(async () =>
        given
          ? (
              await db.asService((q) =>
                q.query<{ id: string }>("update public.intel_source_runs set status = 'running', started_at = now(), stage = 'Starting', updated_at = now() where id = $1 and task = $2 returning id", [given, task]),
              )
            ).rows[0]?.id ?? null
          : (
              await db.asService(async (q) => {
                // A scheduled run replaces any earlier one of the same task that stopped reporting.
                await q.query("update public.intel_source_runs set status = 'failed', error = 'It stopped before it finished.', finished_at = now(), updated_at = now() where task = $1 and status in ('queued', 'running') and source is null", [task]);
                return q.query<{ id: string }>("insert into public.intel_source_runs (task, status, started_at, stage) values ($1, 'running', now(), 'Starting') returning id", [task]);
              })
            ).rows[0]?.id ?? null,
      )) ?? null;

    let last: ProgressUpdate | null = null;
    let dirty = false;
    let lastWrite = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let writing: Promise<unknown> = Promise.resolve();
    const write = () => {
      timer = undefined;
      if (!id || !dirty || !last) return writing;
      dirty = false;
      lastWrite = now();
      const u = last;
      const percent = typeof u.percent === "number" && Number.isFinite(u.percent) ? Math.max(0, Math.min(100, Math.round(u.percent))) : null;
      writing = writing.then(() =>
        safe(() =>
          db.asService((q) =>
            q.query("update public.intel_source_runs set stage = $2, detail = $3, percent = $4, updated_at = now() where id = $1 and status = 'running'", [id, u.stage.slice(0, 160), u.detail?.slice(0, 200) ?? null, percent]),
          ),
        ),
      );
      return writing;
    };
    const report = (u: ProgressUpdate) => {
      last = u;
      dirty = true;
      const wait = REPORT_EVERY_MS - (now() - lastWrite);
      if (wait <= 0) void write();
      else timer ??= setTimeout(() => void write(), wait);
    };
    const finish = async (status: "done" | "failed", error?: string) => {
      if (timer) clearTimeout(timer);
      await write();
      if (!id) return;
      await safe(() =>
        db.asService((q) =>
          q.query("update public.intel_source_runs set status = $2, error = $3, percent = case when $2 = 'done' then 100 else percent end, finished_at = now(), updated_at = now() where id = $1", [
            id,
            status,
            error?.slice(0, 300) ?? null,
          ]),
        ),
      );
    };

    try {
      await handler(payload, { ...ctx, report });
    } catch (e) {
      await finish("failed", e instanceof Error ? e.message : "It failed.");
      throw e;
    }
    await finish("done");
  };
}
