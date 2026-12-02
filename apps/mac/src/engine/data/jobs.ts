import type { PGlite } from "@electric-sql/pglite";
import type { LocalPg } from "../local-supabase/pg";
import { left, type ImportLog, type ImportTask } from "../directory/import";

// Admin › Data's background jobs (docs/Plan.md 10.20): rows in
// public.directory_jobs with a data_* kind, run one at a time on the
// 'directory' queue with the directory's own jobs, so a backup never copies
// half an import; quick bookkeeping ones (clearing temporary files, the
// trash, retention, small exports) on the light lane beside them
// (directory/lanes.ts). Like the import and delete jobs: progress (stage, detail,
// percent, time left, history) is written about every 0.5 s; a job resumes
// from its checkpoint after climbOS quits; staff can stop it.

export type DataJobKind =
  | "data_reimport"
  | "data_reclean"
  | "data_trash"
  | "data_restore"
  | "data_empty_trash"
  | "data_backup"
  | "data_backup_restore"
  | "data_backup_test"
  | "data_export"
  | "data_compact"
  | "data_clear_temp"
  | "data_licence_remove"
  | "data_retention";

export const DATA_JOB_TITLES: Record<DataJobKind, string> = {
  data_reimport: "Re-importing",
  data_reclean: "Re-cleaning",
  data_trash: "Moving to the trash",
  data_restore: "Restoring from the trash",
  data_empty_trash: "Emptying the trash",
  data_backup: "Backing up",
  data_backup_restore: "Restoring a backup",
  data_backup_test: "Testing a backup",
  data_export: "Exporting people",
  data_compact: "Compacting Parquet files",
  data_clear_temp: "Clearing temporary files",
  data_licence_remove: "Removing data whose licence ended",
  data_retention: "Applying retention rules",
};

export class Stopped extends Error {}
export class Paused extends Error {}
/** A failure trying again won't fix. */
export class Permanent extends Error {}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type DataJobRow = {
  id: string;
  kind: DataJobKind;
  dataset_id: string | null;
  payload: Record<string, unknown>;
  progress: Record<string, unknown>;
  requested_by: string | null;
  started_at: string | null;
};

export type DataJobContext = {
  job: DataJobRow;
  /** Saved with every progress write; a resumed job starts from it. */
  checkpoint: Record<string, unknown>;
  /** Counts and facts for the result (shown when the job ends). */
  result: Record<string, unknown>;
  history: string[];
  stage(name: string, detail: string, percent: number): void;
  /** Writes progress now (and notices a stop). */
  save(): Promise<void>;
  /** Throws when staff stopped the job or climbOS is closing. */
  check(): void;
  halt(): boolean;
  /** A DuckDB progress callback for one step: "what · 40% · about 1 min left", mapped onto [from, from + span] of the bar. */
  timer(name: string, what: string, from: number, span: number): (q: { percent: number | null }) => void;
  every: number;
  signal?: AbortSignal;
  /** The lane it runs on (directory/lanes.ts): 'directory_light' may run beside a long job. */
  queue: string | null;
};

export type DataJobDeps = { pg: LocalPg; log: ImportLog; progressEveryMs?: number };

/** One data job: `run` does the work and returns the finished line. */
export function makeDataTask(
  deps: DataJobDeps,
  kind: DataJobKind,
  run: (ctx: DataJobContext) => Promise<string>,
  opts: { onFail?: (job: DataJobRow, message: string) => Promise<void> } = {},
): ImportTask {
  const every = deps.progressEveryMs ?? 500;
  return async (payload, helpers) => {
    const id = (payload as { directory_job_id?: unknown } | null)?.directory_job_id;
    if (typeof id !== "string" || !UUID.test(id)) return;
    const db = deps.pg.db;
    const job = (
      await db.query<DataJobRow>(
        `update public.directory_jobs set status = 'running', attempts = attempts + 1, started_at = coalesce(started_at, now()), updated_at = now()
          where id = $1 and kind = $2 and status in ('queued', 'running')
          returning id, kind, dataset_id, payload, progress, requested_by, started_at::text`,
        [id, kind],
      )
    ).rows[0];
    if (!job) return;
    const prev = job.progress ?? {};
    const checkpoint = (prev.checkpoint as Record<string, unknown> | undefined) ?? {};
    const result: Record<string, unknown> = { ...((prev.result as Record<string, unknown> | undefined) ?? {}) };
    const history: string[] = Array.isArray(prev.history) ? (prev.history as string[]).slice(-10) : [];
    const p = { stage: String(prev.stage && prev.stage !== "Paused" && prev.stage !== "Waiting to start" ? prev.stage : "Starting"), detail: "Starting", percent: Number(prev.percent) || 0 };
    let stopped = false;
    let lastWrite = Promise.resolve();
    const snapshot = () => ({ ...p, history, checkpoint, result, at: new Date().toISOString() });
    const save = async () => {
      const r = await db.query<{ status: string }>("update public.directory_jobs set progress = $2::jsonb, updated_at = now() where id = $1 returning status", [job.id, JSON.stringify(snapshot())]);
      if (r.rows[0]?.status !== "running") stopped = true;
    };
    const tick = setInterval(() => {
      lastWrite = lastWrite.then(save).catch(() => {});
    }, every);
    const ctx: DataJobContext = {
      job,
      checkpoint,
      result,
      history,
      every,
      signal: helpers.abortSignal,
      queue: helpers.job.queue_name ?? null,
      stage(name, detail, percent) {
        if (p.stage !== name) {
          if (p.stage !== "Starting" && !history.includes(p.stage)) history.push(p.stage);
          p.stage = name;
        }
        p.detail = detail;
        p.percent = Math.max(0, Math.min(100, Math.round(percent * 10) / 10));
      },
      save: async () => {
        lastWrite = lastWrite.then(save).catch(() => {});
        await lastWrite;
      },
      check() {
        if (stopped) throw new Stopped("Stopped by staff.");
        if (helpers.abortSignal?.aborted) throw new Paused("climbOS is closing.");
      },
      halt: () => stopped || !!helpers.abortSignal?.aborted,
      timer(name, what, from, span) {
        const t0 = Date.now();
        return (q) => {
          const pct = q.percent ?? 0;
          const remain = pct > 3 ? ((Date.now() - t0) / pct) * (100 - pct) : NaN;
          ctx.stage(name, [what, `${Math.round(pct)}%`, left(remain)].filter(Boolean).join(" · "), from + (pct / 100) * span);
        };
      },
    };
    try {
      const done = await run(ctx);
      clearInterval(tick);
      await lastWrite;
      if (p.stage !== "Starting" && !history.includes(p.stage)) history.push(p.stage);
      const final = { stage: "Done", detail: done, percent: 100, history, result, at: new Date().toISOString() };
      await db.query(
        `update public.directory_jobs set status = 'done', result = $2::jsonb, progress = $2::jsonb, error = null, finished_at = now(), updated_at = now()
          where id = $1 and status = 'running'`,
        [job.id, JSON.stringify(final)],
      );
      deps.log.info("data job done", { job: job.id, kind, ...result });
    } catch (e) {
      clearInterval(tick);
      await lastWrite;
      const message = e instanceof Error ? e.message : String(e);
      if (e instanceof Stopped || (stopped && /interrupt/i.test(message))) {
        await db.query("update public.directory_jobs set progress = $2::jsonb, updated_at = now() where id = $1", [job.id, JSON.stringify({ ...snapshot(), stage: "Stopped", detail: "Stopped by staff." })]);
        return;
      }
      if (e instanceof Paused || helpers.abortSignal?.aborted) {
        p.stage = "Paused";
        p.detail = "climbOS closed. This carries on when climbOS opens again.";
        await db.query("update public.directory_jobs set status = 'queued', progress = $2::jsonb, updated_at = now() where id = $1 and status = 'running'", [job.id, JSON.stringify(snapshot())]);
        throw new Error("Paused while climbOS closes; it carries on at the next launch.");
      }
      const final = e instanceof Permanent || helpers.job.attempts >= helpers.job.max_attempts;
      deps.log.warn("data job failed", { job: job.id, kind, final, error: message });
      await db.query(
        `update public.directory_jobs set status = $2, error = left($3, 1000), progress = $4::jsonb,
           finished_at = case when $2 = 'failed' then now() end, updated_at = now() where id = $1 and status = 'running'`,
        [job.id, final ? "failed" : "queued", message, JSON.stringify(snapshot())],
      );
      if (final) await opts.onFail?.(job, message).catch(() => {});
      if (!final) throw e;
    } finally {
      clearInterval(tick);
    }
  };
}

/**
 * Queues a data job (one queued or running job per kind and dataset) and
 * audits it as the person who asked. Returns the job's id; an identical job
 * already waiting is returned instead of a second one.
 */
export async function queueDataJob(
  pg: LocalPg,
  opts: { kind: DataJobKind; userId: string | null; datasetId?: string | null; payload?: Record<string, unknown>; detail: string; audit?: { action: string; targetType?: string; targetId?: string | null; details?: Record<string, unknown> } },
): Promise<{ jobId: string; queued: boolean }> {
  const db: PGlite = pg.db;
  const same = (
    await db.query<{ id: string }>(
      `select id from public.directory_jobs where kind = $1 and status in ('queued', 'running')
         and coalesce(dataset_id::text, '') = coalesce($2::text, '') and coalesce(payload->>'key', '') = coalesce($3::text, '') limit 1`,
      [opts.kind, opts.datasetId ?? null, (opts.payload?.key as string | undefined) ?? null],
    )
  ).rows[0];
  if (same) return { jobId: same.id, queued: false };
  return pg.as("service_role", { sub: opts.userId ?? undefined }, async (tx) => {
    const id = (
      await tx.query<{ id: string }>(
        `insert into public.directory_jobs (kind, dataset_id, requested_by, payload, progress) values ($1, $2, $3, $4::jsonb, $5::jsonb) returning id`,
        [opts.kind, opts.datasetId ?? null, opts.userId, JSON.stringify(opts.payload ?? {}), JSON.stringify({ stage: "Waiting to start", detail: opts.detail, percent: 0 })],
      )
    ).rows[0]!.id;
    if (opts.audit)
      await tx.query("select public.write_platform_audit(null, $1, $2, $3, $4::jsonb)", [
        opts.audit.action,
        opts.audit.targetType ?? "data",
        opts.audit.targetId ?? opts.datasetId ?? null,
        JSON.stringify({ job_id: id, ...(opts.audit.details ?? {}) }),
      ]);
    await tx.query("select public.dispatch_directory_job($1::uuid)", [id]);
    return { jobId: id, queued: true };
  });
}

/** Audits a data action as `userId` (null for scheduled work). */
export async function audit(pg: LocalPg, userId: string | null, action: string, targetType: string, targetId: string | null, details: Record<string, unknown> = {}): Promise<void> {
  await pg.as("service_role", { sub: userId ?? undefined }, (tx) =>
    tx.query("select public.write_platform_audit(null, $1, $2, $3, $4::jsonb)", [action, targetType, targetId, JSON.stringify(details)]),
  );
}
