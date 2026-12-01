import type { PGlite } from "@electric-sql/pglite";

// Background jobs in the Mac app. The database functions queue work with
// graphile_worker.add_job(...), exactly as on Supabase; here that function
// writes to a small local table, and this runner executes the worker's own
// task list (apps/worker) inside the engine: one job at a time per queue,
// retries with growing waits, the worker's crontab, and a clean stop on quit.
// No Node APIs: the background window runs it too (docs/mac-architecture-plan.md
// stage 3); jobs.ts adds the Node engine's error reports.

export const JOBS_SCHEMA = `
  create schema if not exists graphile_worker;
  create table if not exists graphile_worker.local_jobs (
    id bigserial primary key,
    task_identifier text not null,
    payload jsonb not null default '{}',
    queue_name text,
    run_at timestamptz not null default now(),
    attempts int not null default 0,
    max_attempts int not null default 25,
    key text unique,
    locked_at timestamptz,
    last_error text,
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now()
  );
  create index if not exists local_jobs_due on graphile_worker.local_jobs (run_at) where locked_at is null;

  -- Same signature as Graphile Worker's add_job, so the migrations' calls work unchanged.
  create or replace function graphile_worker.add_job(
    identifier text,
    payload json default null,
    queue_name text default null,
    run_at timestamptz default null,
    max_attempts integer default null,
    job_key text default null,
    priority integer default null,
    flags text[] default null,
    job_key_mode text default 'replace'
  ) returns graphile_worker.local_jobs
  language plpgsql security definer set search_path = ''
  as $$
  declare
    j graphile_worker.local_jobs;
  begin
    if job_key is not null then
      insert into graphile_worker.local_jobs (task_identifier, payload, queue_name, run_at, max_attempts, key)
      values (identifier, coalesce(payload, '{}')::jsonb, queue_name, coalesce(run_at, now()), coalesce(max_attempts, 25), job_key)
      on conflict (key) do update set
        task_identifier = excluded.task_identifier,
        payload = excluded.payload,
        queue_name = excluded.queue_name,
        max_attempts = excluded.max_attempts,
        run_at = case when add_job.job_key_mode = 'preserve_run_at' then graphile_worker.local_jobs.run_at else excluded.run_at end,
        attempts = 0,
        last_error = null,
        updated_at = now()
      where graphile_worker.local_jobs.locked_at is null
      returning * into j;
      if j.id is null then
        select * into j from graphile_worker.local_jobs l where l.key = job_key;
      end if;
    else
      insert into graphile_worker.local_jobs (task_identifier, payload, queue_name, run_at, max_attempts)
      values (identifier, coalesce(payload, '{}')::jsonb, queue_name, coalesce(run_at, now()), coalesce(max_attempts, 25))
      returning * into j;
    end if;
    perform pg_notify('climbos_jobs', '');
    return j;
  end;
  $$;
`;

type JobRow = {
  id: string;
  task_identifier: string;
  payload: Record<string, unknown>;
  queue_name: string | null;
  run_at: string;
  attempts: number;
  max_attempts: number;
  key: string | null;
};

export type Task = (payload: unknown, helpers: unknown) => Promise<unknown> | unknown;

export type JobLog = { info(msg: string, meta?: object): void; warn(msg: string, meta?: object): void; error(msg: string, meta?: object): void };

// ---------------------------------------------------------------- cron

type CronLine = { fields: Set<number>[]; task: string; queue: string | null; jobKey: string | null; max: number | null; preserve: boolean };

const RANGES: [number, number][] = [
  [0, 59],
  [0, 23],
  [1, 31],
  [1, 12],
  [0, 6],
];

function parseField(text: string, [min, max]: [number, number]): Set<number> {
  const out = new Set<number>();
  for (const part of text.split(",")) {
    const [range, stepText] = part.split("/");
    const step = stepText ? Number(stepText) : 1;
    let lo = min;
    let hi = max;
    if (range !== "*") {
      const [a, b] = range!.split("-").map(Number);
      lo = a!;
      hi = b ?? (stepText ? max : a!);
    }
    for (let v = lo; v <= hi; v += step) out.add(v);
  }
  return out;
}

/** Parses Graphile Worker crontab lines like `*\/5 * * * * task ?max=1&queue=q&jobKey=k&jobKeyMode=preserve_run_at`. */
export function parseCrontab(lines: string[]): CronLine[] {
  return lines
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith("#"))
    .map((l) => {
      const parts = l.split(/\s+/);
      const fields = parts.slice(0, 5).map((f, i) => parseField(f, RANGES[i]!));
      const task = parts[5]!;
      const opts = new URLSearchParams((parts[6] ?? "").replace(/^\?/, ""));
      return {
        fields,
        task,
        queue: opts.get("queue"),
        jobKey: opts.get("jobKey"),
        max: opts.get("max") ? Number(opts.get("max")) : null,
        preserve: opts.get("jobKeyMode") === "preserve_run_at",
      };
    });
}

export function cronMatches(line: CronLine, d: Date): boolean {
  const [m, h, dom, mon, dow] = line.fields;
  return m!.has(d.getMinutes()) && h!.has(d.getHours()) && dom!.has(d.getDate()) && mon!.has(d.getMonth() + 1) && (dow!.has(d.getDay()) || (d.getDay() === 0 && dow!.has(7)));
}

// ---------------------------------------------------------------- runner

export type JobRunnerOptions = {
  crontab?: string | string[];
  concurrency?: number;
  /** Scheduled work is queued only while this says yes (the team's sending lease). */
  cronEnabled?: () => boolean | Promise<boolean>;
  /** A job used up its attempts (error reports). */
  onGaveUp?: (error: unknown, tags: Record<string, string | number>) => void;
};

export class JobRunnerCore {
  private running = new Map<string, { queue: string | null; abort: AbortController; done: Promise<void> }>();
  private stopped = false;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private cronTimer: ReturnType<typeof setTimeout> | null = null;
  private wake: (() => void) | null = null;
  private unlisten: (() => Promise<void>) | null = null;
  private readonly cron: CronLine[];

  constructor(
    private readonly db: PGlite,
    private readonly tasks: Record<string, Task>,
    private readonly log: JobLog,
    opts: JobRunnerOptions = {},
  ) {
    this.cronEnabled = opts.cronEnabled ?? (() => true);
    this.onGaveUp = opts.onGaveUp ?? (() => {});
    const lines = opts.crontab ?? [];
    this.cron = parseCrontab(typeof lines === "string" ? lines.split("\n") : lines);
    this.concurrency = opts.concurrency ?? 4;
  }

  private readonly concurrency: number;
  private readonly onGaveUp: (error: unknown, tags: Record<string, string | number>) => void;
  /** Scheduled work runs only on the team's sending Mac (docs/Plan.md 10.8). */
  private readonly cronEnabled: () => boolean | Promise<boolean>;

  async start(): Promise<void> {
    await this.db.exec(JOBS_SCHEMA);
    // A crash may have left jobs marked as running; nothing else runs them, so release them.
    await this.db.query("update graphile_worker.local_jobs set locked_at = null where locked_at is not null");
    this.unlisten = await this.db.listen("climbos_jobs", () => this.poke());
    this.scheduleCron();
    void this.loop();
  }

  /** Queues a job from the engine itself (same rules as add_job). */
  async add(task: string, payload: object, opts: { queue?: string; jobKey?: string } = {}): Promise<void> {
    await this.db.query("select graphile_worker.add_job(identifier => $1, payload => $2::json, queue_name => $3, job_key => $4)", [task, JSON.stringify(payload), opts.queue ?? null, opts.jobKey ?? null]);
  }

  list(): { id: string; task: string; queue: string | null }[] {
    return [...this.running.entries()].map(([id, r]) => ({ id, task: id, queue: r.queue }));
  }

  private poke() {
    this.wake?.();
  }

  private async loop(): Promise<void> {
    while (!this.stopped) {
      let started = false;
      if (this.running.size < this.concurrency) {
        const job = await this.claim();
        if (job) {
          this.run(job);
          started = true;
        }
      }
      if (!started) {
        await new Promise<void>((resolve) => {
          this.wake = resolve;
          this.timer = setTimeout(resolve, 1000);
        });
        this.wake = null;
        if (this.timer) clearTimeout(this.timer);
      }
    }
  }

  private async claim(): Promise<JobRow | null> {
    const busyQueues = [...this.running.values()].map((r) => r.queue).filter((q): q is string => q !== null);
    const r = await this.db.query<JobRow>(
      `update graphile_worker.local_jobs set locked_at = now(), attempts = attempts + 1, updated_at = now()
        where id = (
          select id from graphile_worker.local_jobs
           where locked_at is null and run_at <= now() and attempts < max_attempts
             and (queue_name is null or not (queue_name = any($1::text[])))
           order by run_at, id limit 1
        )
        returning id::text, task_identifier, payload, queue_name, run_at::text, attempts, max_attempts, key`,
      [busyQueues],
    );
    return r.rows[0] ?? null;
  }

  private run(job: JobRow): void {
    const abort = new AbortController();
    const done = (async () => {
      const task = this.tasks[job.task_identifier];
      const t0 = Date.now();
      try {
        if (!task) throw new Error(`No task named ${job.task_identifier}`);
        await task(job.payload, {
          job: { id: job.id, task_identifier: job.task_identifier, payload: job.payload, queue_name: job.queue_name, attempts: job.attempts, max_attempts: job.max_attempts, key: job.key, run_at: new Date(job.run_at) },
          abortSignal: abort.signal,
          logger: { info: (m: string) => this.log.info(m), warn: (m: string) => this.log.warn(m), error: (m: string) => this.log.error(m), debug: () => {} },
          addJob: (identifier: string, payload: object, spec?: { queueName?: string; jobKey?: string }) => this.add(identifier, payload, { queue: spec?.queueName, jobKey: spec?.jobKey }),
        });
        await this.db.query("delete from graphile_worker.local_jobs where id = $1::bigint", [job.id]);
        this.log.info("job done", { task: job.task_identifier, ms: Date.now() - t0 });
      } catch (e) {
        const message = e instanceof Error ? e.message : String(e);
        if (abort.signal.aborted) {
          // Stopped because climbOS is closing: not a failure. It runs again at the next launch without using up an attempt.
          await this.db.query(
            "update graphile_worker.local_jobs set locked_at = null, last_error = $2, attempts = greatest(attempts - 1, 0), run_at = now(), updated_at = now() where id = $1::bigint",
            [job.id, message],
          );
          this.log.info("job paused for shutdown", { task: job.task_identifier });
          return;
        }
        // Graphile Worker's back-off: exp(min(attempts, 10)) seconds.
        await this.db.query(
          `update graphile_worker.local_jobs set locked_at = null, last_error = $2,
              run_at = now() + (exp(least(attempts, 10)) * interval '1 second'), updated_at = now() where id = $1::bigint`,
          [job.id, message],
        );
        this.log.warn("job failed", { task: job.task_identifier, attempt: job.attempts, of: job.max_attempts, error: message });
        // Reported once, when it has used up its attempts (earlier failures often recover on retry).
        if (job.attempts >= job.max_attempts) this.onGaveUp(e, { task: job.task_identifier, attempts: job.attempts });
      } finally {
        this.running.delete(job.id);
        this.poke();
      }
    })();
    this.running.set(job.id, { queue: job.queue_name, abort, done });
  }

  private scheduleCron(): void {
    if (this.stopped || this.cron.length === 0) return;
    const now = new Date();
    const next = new Date(now);
    next.setSeconds(0, 0);
    next.setMinutes(next.getMinutes() + 1);
    this.cronTimer = setTimeout(() => {
      const at = new Date(next);
      void (async () => {
        // Checked fresh at each minute, so only the current sending device queues scheduled work.
        if (!(await this.cronEnabled())) return;
        for (const line of this.cron) {
          if (!cronMatches(line, at)) continue;
          await this.db.query(
            "select graphile_worker.add_job(identifier => $1, payload => $2::json, queue_name => $3, run_at => $4, max_attempts => $5, job_key => $6, job_key_mode => $7)",
            [line.task, JSON.stringify({ _cron: { ts: at.toISOString() } }), line.queue, at.toISOString(), line.max, line.jobKey, line.preserve ? "preserve_run_at" : "replace"],
          );
        }
      })().catch((e: unknown) => this.log.error("cron failed", { error: String(e) }));
      this.scheduleCron();
    }, next.getTime() - now.getTime());
  }

  /** Stops taking jobs, asks running ones to stop, and waits up to `graceMs`. */
  async stop(graceMs = 5000): Promise<void> {
    this.stopped = true;
    if (this.cronTimer) clearTimeout(this.cronTimer);
    this.poke();
    for (const r of this.running.values()) r.abort.abort();
    await Promise.race([Promise.allSettled([...this.running.values()].map((r) => r.done)), new Promise((r) => setTimeout(r, graceMs))]);
    await this.unlisten?.().catch(() => {});
  }
}
