//! Background jobs run in Rust: the job kinds that ran in the Node engine (docs/native-rust-plan.md section 3,
//! "Jobs that ran in Node"), on the same table and lanes as the window's runner (apps/mac/src/engine/jobs-core.ts).
//!
//! - The table is `graphile_worker.local_jobs`; `graphile_worker.add_job(...)` queues (and `pg_notify('climbos_jobs')`).
//! - Each part of the app adds its kinds with [`register_task`] (and scheduled ones with [`register_cron`]) from its
//!   `register(router)`. The runner claims only those kinds; the window's runner is told them (`bg_config`'s
//!   `rustJobs`) and leaves them alone, so the two never run each other's jobs.
//! - Claims are jobs-core.ts's: under the advisory lock `hashtext('climbos_jobs_claim')`, `for update skip locked`,
//!   due, attempts left, and never a job of a queue (`directory`, `directory_light`, …) while any runner has a job of
//!   that queue: one at a time per queue across both runners.
//! - Retries: Graphile Worker's back-off, `exp(min(attempts, 10))` seconds; a job that used up its attempts is
//!   reported once (error tracking).
//! - Cancel and stop: a run's [`Abort`] is set; a run that hasn't settled within the grace time is let go and its job
//!   handed back unchanged (no attempt used, due now).
//! - The launch backlog is spread out (one at a time, 1.5 s apart, for the first minute), as the window's runner does.
//! - Cron: Graphile Worker's crontab lines, queued at each minute while this Mac holds the team's sending lease (the
//!   window says so with its `lease` bridge event).

use std::collections::{HashMap, HashSet};
use std::future::Future;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};

use chrono::{DateTime, Datelike, Local, TimeZone, Timelike};
use serde_json::{json, Value};
use tokio::sync::{watch, Notify};

use super::BoxFuture;
use crate::db::{DbError, Service};

/// jobs-core.ts JOBS_SCHEMA, the same text (a test checks it hasn't drifted from the TypeScript).
pub const JOBS_SCHEMA: &str = r#"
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
"#;

const CLAIM_SQL: &str = "update graphile_worker.local_jobs set locked_at = now(), attempts = attempts + 1, updated_at = now()
  where id = (
    select j.id from graphile_worker.local_jobs j
     where j.locked_at is null and j.run_at <= now() and j.attempts < j.max_attempts
       and (j.queue_name is null or not (j.queue_name = any($1::text[])))
       and (j.queue_name is null or not exists (select 1 from graphile_worker.local_jobs b where b.queue_name = j.queue_name and b.locked_at is not null))
       and j.task_identifier = any($2::text[])
     order by j.run_at, j.id limit 1
     for update skip locked
  )
  returning id, task_identifier, payload::text, queue_name, run_at::text, attempts, max_attempts, key";

const RELEASE_SQL: &str = "update graphile_worker.local_jobs set locked_at = null, last_error = $2, attempts = greatest(attempts - 1, 0), run_at = now(), updated_at = now() where id = $1";
const RETRY_SQL: &str = "update graphile_worker.local_jobs set locked_at = null, last_error = $2, run_at = now() + (exp(least(attempts, 10)) * interval '1 second'), updated_at = now() where id = $1";

// ------------------------------------------------------------------------------------------------ jobs and tasks

/// A run's stop signal (jobs-core.ts `abortSignal`).
#[derive(Clone, Default)]
pub struct Abort(Arc<(AtomicBool, Notify)>);

impl Abort {
    pub fn abort(&self) {
        self.0 .0.store(true, Ordering::SeqCst);
        self.0 .1.notify_waiters();
    }

    pub fn is_aborted(&self) -> bool {
        self.0 .0.load(Ordering::SeqCst)
    }

    /// Resolves once the run is asked to stop.
    pub async fn aborted(&self) {
        loop {
            let notified = self.0 .1.notified();
            if self.is_aborted() {
                return;
            }
            notified.await;
        }
    }
}

/// One job's run: its row, payload, stop signal and the database.
pub struct Job {
    pub id: i64,
    pub kind: String,
    pub payload: Value,
    pub queue: Option<String>,
    pub run_at: String,
    pub attempts: i32,
    pub max_attempts: i32,
    pub key: Option<String>,
    pub abort: Abort,
    pub db: Arc<Service>,
}

impl Job {
    /// Queues another job (jobs-core.ts helpers.addJob): same rules as add_job.
    pub async fn add_job(&self, kind: &str, payload: &Value, queue: Option<&str>, key: Option<&str>) -> Result<(), DbError> {
        add_job(&self.db, kind, payload, queue, key).await
    }
}

/// Queues a job with graphile_worker.add_job.
pub async fn add_job(db: &Service, kind: &str, payload: &Value, queue: Option<&str>, key: Option<&str>) -> Result<(), DbError> {
    let client = db.client().await?;
    client
        .execute("select graphile_worker.add_job(identifier => $1, payload => $2::text::json, queue_name => $3, job_key => $4)", &[&kind, &payload.to_string(), &queue, &key])
        .await?;
    Ok(())
}

pub type TaskFn = Arc<dyn Fn(Job) -> BoxFuture<Result<(), String>> + Send + Sync>;

/// The kinds the Rust runner runs, and their crontab lines.
#[derive(Default, Clone)]
pub struct Registry {
    pub tasks: HashMap<String, TaskFn>,
    pub crontab: Vec<String>,
}

impl Registry {
    pub fn task<F, Fut>(&mut self, kind: &str, f: F)
    where
        F: Fn(Job) -> Fut + Send + Sync + 'static,
        Fut: Future<Output = Result<(), String>> + Send + 'static,
    {
        self.tasks.insert(kind.into(), Arc::new(move |job| Box::pin(f(job))));
    }

    pub fn kinds(&self) -> Vec<String> {
        let mut k: Vec<String> = self.tasks.keys().cloned().collect();
        k.sort();
        k
    }
}

static REGISTRY: Mutex<Option<Registry>> = Mutex::new(None);

/// Adds a job kind the Rust runner runs (the window's runner then leaves it alone). Call it from your `register`.
pub fn register_task<F, Fut>(kind: &str, f: F)
where
    F: Fn(Job) -> Fut + Send + Sync + 'static,
    Fut: Future<Output = Result<(), String>> + Send + 'static,
{
    REGISTRY.lock().unwrap_or_else(|e| e.into_inner()).get_or_insert_with(Registry::default).task(kind, f);
}

/// Adds a crontab line (Graphile Worker's format, `17 * * * * data_housekeeping ?max=1&jobKey=data_housekeeping`).
pub fn register_cron(line: &str) {
    REGISTRY.lock().unwrap_or_else(|e| e.into_inner()).get_or_insert_with(Registry::default).crontab.push(line.into());
}

/// The app's registry as it stands.
pub fn registry() -> Registry {
    REGISTRY.lock().unwrap_or_else(|e| e.into_inner()).clone().unwrap_or_default()
}

/// The kinds Rust runs, for the window's runner to leave alone (background.rs bg_config).
pub fn rust_kinds() -> Vec<String> {
    registry().kinds()
}

// ------------------------------------------------------------------------------------------------ cron

#[derive(Debug, Clone, PartialEq)]
pub struct CronLine {
    fields: [HashSet<u32>; 5],
    pub task: String,
    pub queue: Option<String>,
    pub job_key: Option<String>,
    pub max: Option<i32>,
    pub preserve: bool,
}

const RANGES: [(u32, u32); 5] = [(0, 59), (0, 23), (1, 31), (1, 12), (0, 6)];

fn parse_field(text: &str, (min, max): (u32, u32)) -> Option<HashSet<u32>> {
    let mut out = HashSet::new();
    for part in text.split(',') {
        let (range, step) = match part.split_once('/') {
            Some((r, s)) => (r, Some(s.parse::<u32>().ok().filter(|s| *s > 0)?)),
            None => (part, None),
        };
        let (lo, hi) = if range == "*" {
            (min, max)
        } else {
            let (a, b) = match range.split_once('-') {
                Some((a, b)) => (a.parse().ok()?, Some(b.parse().ok()?)),
                None => (range.parse().ok()?, None),
            };
            (a, b.unwrap_or(if step.is_some() { max } else { a }))
        };
        let mut v = lo;
        while v <= hi {
            out.insert(v);
            v += step.unwrap_or(1);
        }
    }
    Some(out)
}

/// Parses crontab lines (jobs-core.ts parseCrontab); blank lines, comments and lines it can't read are skipped.
pub fn parse_crontab(lines: &[String]) -> Vec<CronLine> {
    lines
        .iter()
        .map(|l| l.trim())
        .filter(|l| !l.is_empty() && !l.starts_with('#'))
        .filter_map(|l| {
            let parts: Vec<&str> = l.split_whitespace().collect();
            if parts.len() < 6 {
                return None;
            }
            let mut fields: [HashSet<u32>; 5] = Default::default();
            for (i, f) in parts[..5].iter().enumerate() {
                fields[i] = parse_field(f, RANGES[i])?;
            }
            let opts: HashMap<String, String> = url::form_urlencoded::parse(parts.get(6).unwrap_or(&"").trim_start_matches('?').as_bytes()).into_owned().collect();
            Some(CronLine {
                fields,
                task: parts[5].into(),
                queue: opts.get("queue").cloned(),
                job_key: opts.get("jobKey").cloned(),
                max: opts.get("max").and_then(|m| m.parse().ok()),
                preserve: opts.get("jobKeyMode").map(String::as_str) == Some("preserve_run_at"),
            })
        })
        .collect()
}

/// Whether a line is due at this local minute (jobs-core.ts cronMatches; Sunday is 0 or 7).
pub fn cron_matches<Tz: TimeZone>(line: &CronLine, d: &DateTime<Tz>) -> bool {
    let dow = d.weekday().num_days_from_sunday();
    line.fields[0].contains(&d.minute())
        && line.fields[1].contains(&d.hour())
        && line.fields[2].contains(&d.day())
        && line.fields[3].contains(&d.month())
        && (line.fields[4].contains(&dow) || (dow == 0 && line.fields[4].contains(&7)))
}

// ------------------------------------------------------------------------------------------------ the runner

pub type Hook = Arc<dyn Fn() -> bool + Send + Sync>;
/// A job used up its attempts: kind, attempts, error.
pub type GaveUp = Arc<dyn Fn(&str, i32, &str) + Send + Sync>;

#[derive(Clone)]
pub struct RunnerOptions {
    pub concurrency: usize,
    /// For this long after start, one job at a time, at least `gap` apart.
    pub launch: Option<(Duration, Duration)>,
    pub cancel_grace: Duration,
    /// Scheduled work is queued only while this says yes (the team's sending lease).
    pub cron_enabled: Hook,
    /// A job used up its attempts (error reports): kind, attempts, error.
    pub on_gave_up: GaveUp,
    /// How often the runner looks for due work without a notification.
    pub poll: Duration,
}

impl Default for RunnerOptions {
    fn default() -> Self {
        RunnerOptions {
            concurrency: 4,
            launch: None,
            cancel_grace: Duration::from_secs(1),
            cron_enabled: Arc::new(|| true),
            on_gave_up: Arc::new(|_, _, _| {}),
            poll: Duration::from_secs(1),
        }
    }
}

struct Running {
    kind: String,
    queue: Option<String>,
    abort: Abort,
    done: watch::Receiver<bool>,
    detached: Arc<AtomicBool>,
}

struct State {
    running: HashMap<i64, Running>,
    started_at: Instant,
    last_start: Option<Instant>,
}

pub struct Runner {
    db: Arc<Service>,
    registry: Registry,
    cron: Vec<CronLine>,
    opts: RunnerOptions,
    state: Mutex<State>,
    wake: Notify,
    stopped: AtomicBool,
    paused: AtomicBool,
}

/// A running job as [`Runner::list`] shows it.
#[derive(Debug, Clone, PartialEq)]
pub struct RunningJob {
    pub id: i64,
    pub kind: String,
    pub queue: Option<String>,
}

fn log(line: &str) {
    eprintln!("[jobs:rust] {line}");
}

impl Runner {
    pub fn new(db: Arc<Service>, registry: Registry, opts: RunnerOptions) -> Arc<Runner> {
        let cron = parse_crontab(&registry.crontab);
        Arc::new(Runner {
            db,
            registry,
            cron,
            opts,
            state: Mutex::new(State { running: HashMap::new(), started_at: Instant::now(), last_start: None }),
            wake: Notify::new(),
            stopped: AtomicBool::new(false),
            paused: AtomicBool::new(false),
        })
    }

    fn state(&self) -> std::sync::MutexGuard<'_, State> {
        self.state.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// Makes sure the table exists, hands back this runner's kinds left locked by a crash, and starts claiming,
    /// listening and the cron.
    pub async fn start(self: &Arc<Self>) -> Result<(), DbError> {
        let client = self.db.client().await?;
        if let Err(e) = client.batch_execute(JOBS_SCHEMA).await {
            // The window's runner may be making it at the same moment; fine once the table is there.
            let there = client.query_one("select to_regclass('graphile_worker.local_jobs') is not null", &[]).await?.get::<_, bool>(0);
            if !there {
                return Err(e.into());
            }
        }
        // Only this runner's kinds: the window's own may be running right now.
        client.execute("update graphile_worker.local_jobs set locked_at = null where locked_at is not null and task_identifier = any($1)", &[&self.registry.kinds()]).await?;
        drop(client);
        self.state().started_at = Instant::now();
        let me = self.clone();
        let mut notes = self.db.subscribe();
        crate::rt::spawn(async move {
            while let Ok((channel, _)) = notes.recv().await {
                if me.stopped.load(Ordering::SeqCst) {
                    break;
                }
                if channel == "climbos_jobs" {
                    me.wake.notify_one();
                }
            }
        });
        let me = self.clone();
        crate::rt::spawn(async move { me.run_loop().await });
        if !self.cron.is_empty() {
            let me = self.clone();
            crate::rt::spawn(async move { me.cron_loop().await });
        }
        Ok(())
    }

    /// Queues a job from Rust (same rules as add_job).
    pub async fn add(&self, kind: &str, payload: &Value, queue: Option<&str>, key: Option<&str>) -> Result<(), DbError> {
        add_job(&self.db, kind, payload, queue, key).await
    }

    pub fn list(&self) -> Vec<RunningJob> {
        let mut v: Vec<RunningJob> = self.state().running.iter().filter(|(_, r)| !r.detached.load(Ordering::SeqCst)).map(|(id, r)| RunningJob { id: *id, kind: r.kind.clone(), queue: r.queue.clone() }).collect();
        v.sort_by_key(|j| j.id);
        v
    }

    /// Takes no new jobs until resume(); runs in flight carry on unless cancelled.
    pub fn pause(&self) {
        self.paused.store(true, Ordering::SeqCst);
    }

    pub fn resume(&self) {
        self.paused.store(false, Ordering::SeqCst);
        self.wake.notify_one();
    }

    /// Whether pause() holds it (the cloud engine pauses it while another device holds the sending lease).
    pub fn is_paused(&self) -> bool {
        self.paused.load(Ordering::SeqCst)
    }

    fn may_start(&self) -> bool {
        let s = self.state();
        if let Some((window, gap)) = self.opts.launch {
            if s.started_at.elapsed() < window {
                return s.running.is_empty() && s.last_start.is_none_or(|t| t.elapsed() >= gap);
            }
        }
        s.running.len() < self.opts.concurrency
    }

    async fn run_loop(self: Arc<Self>) {
        while !self.stopped.load(Ordering::SeqCst) {
            let mut started = false;
            if !self.paused.load(Ordering::SeqCst) && self.may_start() {
                match self.claim().await {
                    Ok(Some(job)) => {
                        self.state().last_start = Some(Instant::now());
                        self.run(job);
                        started = true;
                    }
                    Ok(None) => {}
                    Err(e) => log(&format!("claim failed: {e}")),
                }
            }
            if !started {
                let _ = tokio::time::timeout(self.opts.poll, self.wake.notified()).await;
            }
        }
    }

    async fn claim(&self) -> Result<Option<Job>, DbError> {
        let busy: Vec<String> = self.state().running.values().filter_map(|r| r.queue.clone()).collect();
        let kinds = self.registry.kinds();
        if kinds.is_empty() {
            return Ok(None);
        }
        let mut client = self.db.client().await?;
        let tx = client.transaction().await?;
        tx.execute("select pg_advisory_xact_lock(hashtext('climbos_jobs_claim'))", &[]).await?;
        let row = tx.query_opt(CLAIM_SQL, &[&busy, &kinds]).await?;
        tx.commit().await?;
        Ok(row.map(|r| Job {
            id: r.get(0),
            kind: r.get(1),
            payload: serde_json::from_str(r.get::<_, &str>(2)).unwrap_or(Value::Null),
            queue: r.get(3),
            run_at: r.get(4),
            attempts: r.get(5),
            max_attempts: r.get(6),
            key: r.get(7),
            abort: Abort::default(),
            db: self.db.clone(),
        }))
    }

    async fn release(&self, id: i64, message: &str) -> Result<(), DbError> {
        self.db.client().await?.execute(RELEASE_SQL, &[&id, &message]).await?;
        Ok(())
    }

    /// Whether a job of a full-speed kind (activity::PERSON_STARTED_KINDS) holds full speed. A Directory AI clean-up
    /// queued after an import (nobody asked for it) goes at this Mac's Background work pace instead (bgwork.rs),
    /// unless the setting is High priority.
    #[cfg(feature = "app")]
    async fn full_speed(&self, kind: &str, payload: &Value) -> bool {
        if kind != "directory_ai_clean" || crate::bgwork::mode() == crate::bgwork::Mode::High {
            return true;
        }
        let Some(id) = payload.get("directory_job_id").and_then(Value::as_str) else { return true };
        let Ok(c) = self.db.client().await else { return true };
        c.query_opt("select requested_by is not null from public.directory_jobs where id = $1::text::uuid", &[&id]).await.ok().flatten().map(|r| r.get::<_, bool>(0)).unwrap_or(true)
    }

    fn run(self: &Arc<Self>, job: Job) {
        let (done_tx, done_rx) = watch::channel(false);
        let detached = Arc::new(AtomicBool::new(false));
        let abort = job.abort.clone();
        let (id, kind, attempts, max_attempts) = (job.id, job.kind.clone(), job.attempts, job.max_attempts);
        self.state().running.insert(id, Running { kind: kind.clone(), queue: job.queue.clone(), abort: abort.clone(), done: done_rx, detached: detached.clone() });
        let me = self.clone();
        let task = self.registry.tasks.get(&kind).cloned();
        #[cfg(feature = "app")]
        let payload = job.payload.clone();
        crate::rt::spawn(async move {
            let t0 = Instant::now();
            // Work the person started keeps macOS from napping the app until it ends (crate::activity).
            let awake = crate::activity::Activity::for_job(&kind);
            // And runs at full speed while it lasts, even while the Mac is in use (boost::BoostGovernor::started).
            // A background AI clean-up holds the governor plainly instead: boost when the Mac is idle and plugged in,
            // everyday limits otherwise (its model work is paced by bgwork.rs).
            #[cfg(feature = "app")]
            let full = if crate::activity::keeps_awake(&kind) {
                let g = climbos_directory::boost::governor();
                Some(if me.full_speed(&kind, &payload).await { g.started() } else { climbos_directory::boost::BoostSource::hold(g) })
            } else {
                None
            };
            let out = match task {
                // Its own task, so a panic is a failed run rather than a stuck one.
                Some(f) => match crate::rt::spawn(f(job)).await {
                    Ok(r) => r,
                    Err(_) => Err("The task stopped unexpectedly.".to_string()),
                },
                None => Err(format!("No task named {kind}")),
            };
            #[cfg(feature = "app")]
            drop(full);

            drop(awake);
            // Let go after a cancel: the job was handed back; a late finish mustn't touch it.
            if !detached.load(Ordering::SeqCst) {
                let result: Result<(), DbError> = async {
                    match &out {
                        Ok(()) => {
                            me.db.client().await?.execute("delete from graphile_worker.local_jobs where id = $1", &[&id]).await?;
                            log(&format!("job done {{\"task\":\"{kind}\",\"ms\":{}}}", t0.elapsed().as_millis()));
                        }
                        Err(message) if abort.is_aborted() => {
                            // Cancelled (climbOS closing, or its Mac needed back): runs again without using an attempt.
                            me.release(id, message).await?;
                            log(&format!("job paused {{\"task\":\"{kind}\"}}"));
                        }
                        Err(message) => {
                            me.db.client().await?.execute(RETRY_SQL, &[&id, message]).await?;
                            log(&format!("job failed {{\"task\":\"{kind}\",\"attempt\":{attempts},\"of\":{max_attempts},\"error\":{}}}", json!(message)));
                            // Reported once, when it has used up its attempts (earlier failures often recover).
                            if attempts >= max_attempts {
                                (me.opts.on_gave_up)(&kind, attempts, message);
                            }
                        }
                    }
                    Ok(())
                }
                .await;
                if let Err(e) = result {
                    log(&format!("couldn't record the end of job {id}: {e}"));
                }
                me.state().running.remove(&id);
            }
            let _ = done_tx.send(true);
            me.wake.notify_one();
        });
    }

    /// Stops the picked runs now: their signal is set; a run that hasn't settled within the grace time is let go and
    /// its job handed back unchanged. Resolves once each is settled or let go; returns how many were picked.
    pub async fn cancel(self: &Arc<Self>, which: impl Fn(&RunningJob) -> bool) -> usize {
        self.cancel_within(which, self.opts.cancel_grace, "Cancelled; handed back").await
    }

    async fn cancel_within(self: &Arc<Self>, which: impl Fn(&RunningJob) -> bool, grace: Duration, message: &str) -> usize {
        let picked: Vec<(i64, Abort, watch::Receiver<bool>, Arc<AtomicBool>)> = self
            .state()
            .running
            .iter()
            .filter(|(id, r)| !r.detached.load(Ordering::SeqCst) && which(&RunningJob { id: **id, kind: r.kind.clone(), queue: r.queue.clone() }))
            .map(|(id, r)| (*id, r.abort.clone(), r.done.clone(), r.detached.clone()))
            .collect();
        for (_, abort, _, _) in &picked {
            abort.abort();
        }
        let n = picked.len();
        let waits = picked.into_iter().map(|(id, _, mut done, detached)| {
            let me = self.clone();
            async move {
                let settled = tokio::time::timeout(grace, done.wait_for(|d| *d)).await.is_ok();
                if settled || detached.swap(true, Ordering::SeqCst) {
                    return;
                }
                me.state().running.remove(&id);
                let _ = me.release(id, message).await;
                log(&format!("job let go after cancel {{\"id\":{id}}}"));
                me.wake.notify_one();
            }
        });
        futures_util::future::join_all(waits).await;
        n
    }

    /// Stops taking jobs, asks running ones to stop and waits up to `grace`; one that ignores it is let go and its
    /// job handed back.
    pub async fn stop(self: &Arc<Self>, grace: Duration) {
        self.stopped.store(true, Ordering::SeqCst);
        self.wake.notify_waiters();
        self.cancel_within(|_| true, grace, "Stopped; handed back").await;
    }

    /// Queues the crontab's lines due at this minute (if this Mac holds the sending lease). How many it queued.
    pub async fn queue_cron<Tz: TimeZone>(&self, at: DateTime<Tz>) -> Result<usize, DbError> {
        if !(self.opts.cron_enabled)() {
            return Ok(0);
        }
        let mut n = 0;
        let client = self.db.client().await?;
        for line in self.cron.iter().filter(|l| cron_matches(l, &at)) {
            let ts = at.with_timezone(&chrono::Utc).to_rfc3339_opts(chrono::SecondsFormat::Millis, true);
            let payload = json!({ "_cron": { "ts": ts } }).to_string();
            let mode = if line.preserve { "preserve_run_at" } else { "replace" };
            client
                .execute(
                    "select graphile_worker.add_job(identifier => $1, payload => $2::text::json, queue_name => $3, run_at => $4::text::timestamptz, max_attempts => $5, job_key => $6, job_key_mode => $7)",
                    &[&line.task, &payload, &line.queue, &ts, &line.max, &line.job_key, &mode],
                )
                .await?;
            n += 1;
        }
        Ok(n)
    }

    async fn cron_loop(self: Arc<Self>) {
        while !self.stopped.load(Ordering::SeqCst) {
            let now = Local::now();
            let next = (now + chrono::Duration::minutes(1)).with_second(0).and_then(|d| d.with_nanosecond(0)).unwrap_or(now);
            let wait = (next - now).to_std().unwrap_or(Duration::from_secs(1));
            tokio::time::sleep(wait).await;
            if self.stopped.load(Ordering::SeqCst) {
                break;
            }
            if let Err(e) = self.queue_cron(next).await {
                log(&format!("cron failed: {e}"));
            }
        }
    }
}

// ------------------------------------------------------------------------------------------------ the app's runner

static APP_RUNNER: OnceLock<Arc<Runner>> = OnceLock::new();
/// Whether this Mac holds the team's sending lease (the window's `lease` bridge event).
static SENDING_HERE: AtomicBool = AtomicBool::new(false);

pub fn set_sending_here(held: bool) {
    SENDING_HERE.store(held, Ordering::SeqCst);
}

/// Starts the app's runner once native PostgreSQL is ready, if any part of the app registered a kind.
pub fn start_app_runner() {
    let reg = registry();
    if reg.tasks.is_empty() || APP_RUNNER.get().is_some() {
        return;
    }
    let Ok(db) = crate::db::service() else { return };
    let opts = RunnerOptions {
        // What fell due while climbOS was closed starts one at a time over the first minute, not all at launch.
        launch: Some((Duration::from_secs(60), Duration::from_millis(1500))),
        // The sending lease: the Rust runtime's when it runs the team (native-sync), else the window's lease event.
        cron_enabled: Arc::new(|| crate::runtime::get().map(|r| r.holds_lease()).unwrap_or_else(|| SENDING_HERE.load(Ordering::SeqCst))),
        on_gave_up: Arc::new(|kind, attempts, error| {
            log(&format!("job gave up {{\"task\":\"{kind}\",\"attempts\":{attempts},\"error\":{}}}", json!(error)));
            // Jobs that used up their attempts go to error tracking, as the engine's did (native-models slice).
            #[cfg(feature = "app")]
            crate::error_tracking::report_problem(error, &[("task", kind.to_string()), ("attempts", attempts.to_string())]);
        }),
        ..RunnerOptions::default()
    };
    let runner = Runner::new(db, reg, opts);
    if APP_RUNNER.set(runner.clone()).is_err() {
        return;
    }
    crate::rt::spawn(async move {
        match runner.start().await {
            Ok(()) => log(&format!("started with {} kinds", runner.registry.tasks.len())),
            Err(e) => log(&format!("couldn't start: {e}")),
        }
    });
}

pub fn app_runner() -> Option<Arc<Runner>> {
    APP_RUNNER.get().cloned()
}

/// Quitting: stop the app's runner, waiting up to `grace` for runs to stop.
pub fn stop_app_runner(grace: Duration) {
    if let Some(r) = APP_RUNNER.get() {
        crate::rt::block_on(r.stop(grace));
    }
}

#[cfg(test)]
#[path = "jobs_tests.rs"]
mod tests;
