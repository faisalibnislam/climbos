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
  -- Queueing a job from code running as service_role (the outreach engine's defaultEnqueue) needs to see the schema;
  -- add_job itself is security definer.
  grant usage on schema graphile_worker to service_role;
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
  /**
   * The kinds this runner may claim now (its own tasks, those its Mac can run: task-needs.ts canRun);
   * null claims any. Others stay queued for a runner that can (docs/local-compute-plan.md).
   */
  claimable?: () => string[] | null;
  /**
   * Kinds another runner owns (the shell's Rust runner, src-tauri/src/api/jobs.rs): never claimed here, and their
   * locks are left alone at start (that runner may be running them now).
   */
  foreign?: string[];
  /** How long a cancelled run has to stop before it is let go and its job handed back (default 1 s). */
  cancelGraceMs?: number;
  /**
   * The launch backlog, spread out: for `forMs` after start() one job at a time, at least `gapMs` apart, so what
   * fell due while climbOS was closed doesn't all start in the first seconds beside the window's own start-up.
   */
  launch?: { forMs: number; gapMs: number };
};

export class JobRunnerCore {
  private running = new Map<string, { queue: string | null; task: string; abort: AbortController; done: Promise<void>; detached: boolean }>();
  private stopped = false;
  /** Paused: takes no new jobs (a Mac whose person came back, docs/local-compute-plan.md "Idle rule"). */
  private paused = false;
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
    this.claimable = opts.claimable ?? (() => null);
    this.foreign = opts.foreign ?? [];
    this.cancelGraceMs = opts.cancelGraceMs ?? 1000;
    this.launch = opts.launch ?? null;
  }

  private readonly launch: { forMs: number; gapMs: number } | null;
  private startedAt = 0;
  private lastStart = 0;

  /** Whether another job may start now: the concurrency, and during the launch window one at a time, spaced out. */
  private mayStart(now = Date.now()): boolean {
    if (this.launch && now - this.startedAt < this.launch.forMs) return this.running.size === 0 && now - this.lastStart >= this.launch.gapMs;
    return this.running.size < this.concurrency;
  }

  private readonly claimable: () => string[] | null;
  private readonly foreign: string[];
  private readonly cancelGraceMs: number;

  private readonly concurrency: number;
  private readonly onGaveUp: (error: unknown, tags: Record<string, string | number>) => void;
  /** Scheduled work runs only on the team's sending Mac (docs/Plan.md 10.8). */
  private readonly cronEnabled: () => boolean | Promise<boolean>;

  async start(): Promise<void> {
    await this.db.exec(JOBS_SCHEMA);
    // A crash may have left jobs marked as running; nothing else runs them, so release them.
    await this.db.query("update graphile_worker.local_jobs set locked_at = null where locked_at is not null and not (task_identifier = any($1::text[]))", [this.foreign]);
    this.startedAt = Date.now();
    this.unlisten = await this.db.listen("climbos_jobs", () => this.poke());
    this.scheduleCron();
    void this.loop();
  }

  /** Queues a job from the engine itself (same rules as add_job). */
  async add(task: string, payload: object, opts: { queue?: string; jobKey?: string } = {}): Promise<void> {
    await this.db.query("select graphile_worker.add_job(identifier => $1, payload => $2::json, queue_name => $3, job_key => $4)", [task, JSON.stringify(payload), opts.queue ?? null, opts.jobKey ?? null]);
  }

  list(): { id: string; task: string; queue: string | null }[] {
    return [...this.running.entries()].map(([id, r]) => ({ id, task: r.task, queue: r.queue }));
  }

  /**
   * Stops runs now (all, or those `which` picks): their signal is aborted; a run that hasn't
   * settled within cancelGraceMs is let go, its job handed back unchanged (no attempt used, due
   * at once) and its slot freed, so the runner never waits on a run that ignores its signal.
   * Whatever such a run does later can't touch its job. Resolves once every picked run is
   * settled or let go.
   */
  async cancel(which: (job: { id: string; task: string; queue: string | null }) => boolean = () => true): Promise<number> {
    const picked = [...this.running.entries()].filter(([id, r]) => !r.detached && which({ id, task: r.task, queue: r.queue }));
    for (const [, r] of picked) r.abort.abort();
    await Promise.all(
      picked.map(async ([id, r]) => {
        const settled = await Promise.race([r.done.then(() => true), new Promise<false>((res) => setTimeout(() => res(false), this.cancelGraceMs))]);
        if (settled || r.detached) return;
        r.detached = true;
        this.running.delete(id);
        await this.release(id, "Cancelled; handed back").catch(() => {});
        this.log.info("job let go after cancel", { task: r.task });
        this.poke();
      }),
    );
    return picked.length;
  }

  /** Hands a job back unchanged: unlocked, due now, without using an attempt. */
  private release(id: string, message: string) {
    return this.db.query(
      "update graphile_worker.local_jobs set locked_at = null, last_error = $2, attempts = greatest(attempts - 1, 0), run_at = now(), updated_at = now() where id = $1::bigint",
      [id, message],
    );
  }

  /** Takes no new jobs until resume(); runs in flight carry on unless cancelled. */
  pause(): void {
    this.paused = true;
  }

  resume(): void {
    this.paused = false;
    this.poke();
  }

  private poke() {
    this.wake?.();
  }

  private async loop(): Promise<void> {
    while (!this.stopped) {
      let started = false;
      if (!this.paused && this.mayStart()) {
        const job = await this.claim();
        if (job) {
          this.lastStart = Date.now();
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
    const kinds = this.claimable();
    // Native PostgreSQL runs claims side by side (several runners, or a runner and an add_job): claims take turns on an
    // advisory lock, skip rows another transaction holds, and leave a queue alone while any runner has a job from it.
    const r = await this.db.transaction(async (tx) => {
      await tx.query("select pg_advisory_xact_lock(hashtext('climbos_jobs_claim'))");
      return tx.query<JobRow>(
        `update graphile_worker.local_jobs set locked_at = now(), attempts = attempts + 1, updated_at = now()
          where id = (
            select j.id from graphile_worker.local_jobs j
             where j.locked_at is null and j.run_at <= now() and j.attempts < j.max_attempts
               and (j.queue_name is null or not (j.queue_name = any($1::text[])))
               and (j.queue_name is null or not exists (select 1 from graphile_worker.local_jobs b where b.queue_name = j.queue_name and b.locked_at is not null))
               and ($2::text[] is null or j.task_identifier = any($2::text[]))
               and not (j.task_identifier = any($3::text[]))
             order by j.run_at, j.id limit 1
             for update skip locked
          )
          returning id::text, task_identifier, payload, queue_name, run_at::text, attempts, max_attempts, key`,
        [busyQueues, kinds, this.foreign],
      );
    });
    return r.rows[0] ?? null;
  }

  private run(job: JobRow): void {
    const abort = new AbortController();
    const entry = { queue: job.queue_name, task: job.task_identifier, abort, done: Promise.resolve(), detached: false };
    entry.done = (async () => {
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
        // Let go after a cancel: the job was handed back; a late finish mustn't touch it.
        if (entry.detached) return;
        await this.db.query("delete from graphile_worker.local_jobs where id = $1::bigint", [job.id]);
        this.log.info("job done", { task: job.task_identifier, ms: Date.now() - t0 });
      } catch (e) {
        if (entry.detached) return;
        const message = e instanceof Error ? e.message : String(e);
        if (abort.signal.aborted) {
          // Cancelled (climbOS closing, or its Mac needed back): not a failure. It runs again without using up an attempt.
          await this.release(job.id, message);
          this.log.info("job paused", { task: job.task_identifier });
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
        if (!entry.detached) this.running.delete(job.id);
        this.poke();
      }
    })();
    this.running.set(job.id, entry);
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

  private async cancelWithin(ms: number): Promise<void> {
    const runs = [...this.running.entries()];
    for (const [, r] of runs) r.abort.abort();
    await Promise.race([Promise.allSettled(runs.map(([, r]) => r.done)), new Promise((res) => setTimeout(res, ms))]);
    for (const [id, r] of runs) {
      if (!this.running.has(id) || r.detached) continue;
      r.detached = true;
      this.running.delete(id);
      await this.release(id, "Stopped; handed back").catch(() => {});
    }
  }

  /** Stops taking jobs, asks running ones to stop, and waits up to `graceMs`. */
  async stop(graceMs = 5000): Promise<void> {
    this.stopped = true;
    if (this.cronTimer) clearTimeout(this.cronTimer);
    this.poke();
    // Each run gets its signal and at most graceMs; one that ignores it is let go and its job handed back.
    await this.cancelWithin(graceMs);
    await this.unlisten?.().catch(() => {});
  }
}

/**
 * CLIMBOS_RUN_TASKS (a check, never set in use): queues one job of each named kind ("all": every
 * kind `known`, except those the Directory and Admin › Data run on files), with the payload cron
 * gives, so a scratch data folder can run the whole list once in either runtime (scripts/task-check.mjs).
 */
export async function queueTaskCheck(runner: JobRunnerCore, setting: string | null | undefined, known: string[], log: (m: string) => void): Promise<string[]> {
  if (!setting) return [];
  const kinds = setting === "all" ? known.filter((k) => !/^(directory|data)_/.test(k)) : setting.split(",").map((k) => k.trim()).filter((k) => known.includes(k));
  const ts = new Date().toISOString();
  for (const k of kinds) await runner.add(k, { _cron: { ts } }, { jobKey: `task_check_${k}` });
  log(`[jobs] task check: queued ${kinds.length} kinds: ${kinds.join(",")}`);
  return kinds;
}
