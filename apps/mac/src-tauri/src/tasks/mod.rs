//! The background window's job kinds, in Rust (docs/native-rust-plan.md section 3, Phase 3b-2).
//!
//! Each kind here is a port of the worker task the background window runs today (apps/worker/src/tasks/*), with the
//! same SQL, the same outside requests, the same logging and the same rules (approvals, rate limits, budgets). The
//! job runner (graphile_worker.local_jobs: claims, queues, retries, the crontab) calls them through [`register_all`].
//!
//! Moving a kind from the window to Rust:
//! - its Rust task is written and tested against a temporary native cluster (`db::testing::TempCluster`), with parity
//!   fixtures where it ports pure TypeScript logic (`tasks/fixtures/*.json`, checked by both sides);
//! - it is listed in [`KINDS`];
//! - once the Rust runner is running it calls [`runner_started`] with the kinds it claims, and the window's runner
//!   asks `tasks_native_kinds` and leaves those kinds alone (apps/mac/src/window/runtime.ts `claimable`). Until a Rust
//!   runner starts, the list is empty and the window keeps running everything, so no kind is ever claimed by both
//!   runners, and none is dropped.

use std::collections::HashMap;
use std::future::Future;
use std::pin::Pin;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, OnceLock, RwLock};

use serde_json::Value;

pub mod crypto;
pub mod alert_digest;
pub mod db;
pub mod http;

pub mod housekeeping;
pub mod journeys;
pub mod messaging;
pub mod notification_emails;
pub mod outreach_tick;
pub mod webhooks;

#[cfg(test)]
pub(crate) mod testkit;

use db::Db;
use http::Http;

// ---------------------------------------------------------------- errors

/// Why a run failed. The runner stores the message as the job's `last_error` and retries with its back-off.
#[derive(Debug, Clone, PartialEq)]
pub struct TaskError(pub String);

impl std::fmt::Display for TaskError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.0)
    }
}

impl std::error::Error for TaskError {}

impl From<crate::db::DbError> for TaskError {
    fn from(e: crate::db::DbError) -> Self {
        TaskError(e.message.clone())
    }
}

impl From<String> for TaskError {
    fn from(s: String) -> Self {
        TaskError(s)
    }
}

impl From<&str> for TaskError {
    fn from(s: &str) -> Self {
        TaskError(s.to_string())
    }
}

pub type TaskResult = Result<(), TaskError>;

// ---------------------------------------------------------------- what a run sees

/// The job being run (graphile_worker.local_jobs' row), as the TypeScript runner gives it to a task.
#[derive(Debug, Clone, Default)]
pub struct JobInfo {
    pub id: String,
    pub kind: String,
    pub queue: Option<String>,
    pub key: Option<String>,
    /// 1 on the first run.
    pub attempts: i32,
    pub max_attempts: i32,
}

/// Set when the run should stop (climbOS closing, or its Mac needed back). Tasks check it between side-effecting
/// steps, never in the middle of one, exactly where the TypeScript tasks check `ctx.signal.aborted`.
#[derive(Debug, Clone, Default)]
pub struct Cancel(Arc<AtomicBool>);

impl Cancel {
    pub fn cancel(&self) {
        self.0.store(true, Ordering::SeqCst);
    }
    pub fn is_cancelled(&self) -> bool {
        self.0.load(Ordering::SeqCst)
    }
}

/// Where a run's log lines go. The window writes `[jobs] info <kind>: <message> <meta JSON>` (window/task-wrap.ts
/// windowLog); the Rust tasks write the same lines.
pub type LogSink = Arc<dyn Fn(&str) + Send + Sync>;

#[derive(Clone)]
pub struct TaskLog {
    kind: String,
    sink: LogSink,
}

impl TaskLog {
    pub fn new(kind: &str, sink: LogSink) -> Self {
        TaskLog { kind: kind.to_string(), sink }
    }
    /// Lines to stderr, which the app's log file takes (logfile.rs).
    pub fn stderr(kind: &str) -> Self {
        Self::new(kind, Arc::new(|line: &str| eprintln!("[jobs] {line}")))
    }
    fn line(&self, level: &str, msg: &str, meta: Option<Value>) {
        let meta = meta.map(|m| format!(" {m}")).unwrap_or_default();
        (self.sink)(&format!("{level} {}: {msg}{meta}", self.kind));
    }
    pub fn info(&self, msg: &str, meta: Option<Value>) {
        self.line("info", msg, meta)
    }
    pub fn warn(&self, msg: &str, meta: Option<Value>) {
        self.line("warn", msg, meta)
    }
    pub fn error(&self, msg: &str, meta: Option<Value>) {
        self.line("error", msg, meta)
    }
}

/// The settings and keys the worker reads from its environment (`process.env` in the window: CONNECTIONS_KEY,
/// UNSUBSCRIBE_SECRET, APP_URL, RESEND_API_KEY…). The window hands its copy over with `tasks_set_env`.
#[derive(Debug, Clone, Default)]
pub struct Env(pub HashMap<String, String>);

impl Env {
    /// The value, trimmed, or None when unset or blank (the worker's `env.X?.trim() || undefined`).
    pub fn get(&self, key: &str) -> Option<String> {
        self.0.get(key).map(|v| v.trim().to_string()).filter(|v| !v.is_empty())
    }
}

/// Everything a run gets.
#[derive(Clone)]
pub struct TaskCtx {
    pub db: Db,
    pub log: TaskLog,
    pub cancel: Cancel,
    pub job: JobInfo,
    pub env: Arc<Env>,
    pub http: Arc<dyn Http>,
}

impl TaskCtx {
    /// True when the run should stop before its next side effect (the worker's `stopping(ctx)`).
    pub fn stopping(&self) -> bool {
        self.cancel.is_cancelled()
    }
}

pub type TaskFuture = Pin<Box<dyn Future<Output = TaskResult> + Send>>;
pub type TaskFn = fn(TaskCtx, Value) -> TaskFuture;

// ---------------------------------------------------------------- the kinds

/// The kinds Rust runs, with their tasks. A kind is listed only once its task is tested.
pub const TASKS: &[(&str, TaskFn)] = &[
    // Housekeeping (database only): apps/worker/src/tasks/{maintenance,cleanup,billing}.ts.
    ("sweep_job_requests", housekeeping::sweep_job_requests),
    ("worker_cleanup", housekeeping::worker_cleanup),
    ("expire_stuck_ai_runs", housekeeping::expire_stuck_ai_runs),
    ("prune_old_rows", housekeeping::prune_old_rows),
    ("refresh_plan_credits", housekeeping::refresh_plan_credits),
    ("playbook_schedules", housekeeping::playbook_schedules),
    ("intent_engagement", housekeeping::intent_engagement),
    // Website events past their retention (apps/mac/src/engine/site/index.ts).
    ("site_prune", housekeeping::site_prune),
    // Sends: journeys (@climbos/journeys with @climbos/messaging), webhooks (@climbos/webhooks), notification emails.
    ("journey_tick", journeys::journey_tick),
    ("deliver_webhooks", webhooks::deliver_webhooks),
    ("deliver_notification_emails", notification_emails::deliver_notification_emails),
    ("alert_digest", alert_digest::alert_digest),
    // The outreach engine's scheduler (apps/worker/src/outreach/engine.ts runOutreachTick): queues, never sends.
    ("outreach_tick", outreach_tick::outreach_tick),
];

/// The kinds in [`TASKS`].
pub fn kinds() -> Vec<&'static str> {
    TASKS.iter().map(|(k, _)| *k).collect()
}

/// The task for a kind.
pub fn task(kind: &str) -> Option<TaskFn> {
    TASKS.iter().find(|(k, _)| *k == kind).map(|(_, f)| *f)
}

/// Hands every task to the runner (`register_task(kind, fn)`).
pub fn register_all(mut register: impl FnMut(&'static str, TaskFn)) {
    for (k, f) in TASKS {
        register(k, *f);
    }
}

/// The crontab lines of the kinds in [`TASKS`], exactly as apps/worker/src/crontab.ts writes them (Graphile Worker's
/// format; the runner parses them as jobs-core.ts parseCrontab does). The window keeps queuing the same lines with the
/// same job keys, so a tick queued by both runners is one job (add_job's `preserve_run_at`).
pub const CRONTAB: &[&str] = &[
    "* * * * * journey_tick ?max=1&queue=journeys&jobKey=cron_journey_tick&jobKeyMode=preserve_run_at",
    "*/5 * * * * sweep_job_requests ?max=1&queue=maintenance&jobKey=cron_sweep_job_requests&jobKeyMode=preserve_run_at",
    "* * * * * deliver_webhooks ?max=1&queue=webhooks&jobKey=cron_deliver_webhooks&jobKeyMode=preserve_run_at",
    "* * * * * deliver_notification_emails ?max=1&queue=notifications&jobKey=cron_deliver_notification_emails&jobKeyMode=preserve_run_at",
    "5 * * * * alert_digest ?max=1&queue=notifications&jobKey=cron_alert_digest&jobKeyMode=preserve_run_at",
    "17 3 * * * worker_cleanup ?max=1&queue=maintenance&jobKey=cron_worker_cleanup&jobKeyMode=preserve_run_at",
    "*/5 * * * * expire_stuck_ai_runs ?max=1&queue=maintenance&jobKey=cron_expire_stuck_ai_runs&jobKeyMode=preserve_run_at",
    "47 3 * * * prune_old_rows ?max=1&queue=maintenance&jobKey=cron_prune_old_rows&jobKeyMode=preserve_run_at",
    "41 2 * * * refresh_plan_credits ?max=1&queue=maintenance&jobKey=cron_refresh_plan_credits&jobKeyMode=preserve_run_at",
    "11 * * * * intent_engagement ?max=1&queue=intent&jobKey=cron_intent_engagement&jobKeyMode=preserve_run_at",
    "* * * * * outreach_tick ?max=1&queue=outreach_tick&jobKey=cron_outreach_tick&jobKeyMode=preserve_run_at",
    // apps/mac/src/engine/site/index.ts SITE_CRONTAB.
    "31 3 * * * site_prune ?max=1&queue=maintenance&jobKey=cron_site_prune&jobKeyMode=preserve_run_at",
    "*/15 * * * * playbook_schedules ?max=1&queue=maintenance&jobKey=cron_playbook_schedules&jobKeyMode=preserve_run_at",
];

// ---------------------------------------------------------------- the runner and the window

static CLAIMED: RwLock<Vec<String>> = RwLock::new(Vec::new());
static ENV: OnceLock<RwLock<Arc<Env>>> = OnceLock::new();

fn env_cell() -> &'static RwLock<Arc<Env>> {
    ENV.get_or_init(|| RwLock::new(Arc::new(Env::default())))
}

/// The Rust runner calls this once it is claiming jobs, with the kinds it claims (its registered ones); the window's
/// runner then leaves them alone. `runner_stopped` hands them back.
pub fn runner_started(kinds: &[&str]) {
    *CLAIMED.write().unwrap_or_else(|e| e.into_inner()) = kinds.iter().map(|k| k.to_string()).collect();
}

pub fn runner_stopped() {
    CLAIMED.write().unwrap_or_else(|e| e.into_inner()).clear();
}

/// The kinds the Rust runner claims now (empty while none runs).
pub fn claimed_kinds() -> Vec<String> {
    CLAIMED.read().unwrap_or_else(|e| e.into_inner()).clone()
}

/// The worker environment the tasks read (the window's copy).
pub fn env() -> Arc<Env> {
    env_cell().read().unwrap_or_else(|e| e.into_inner()).clone()
}

pub fn set_env(values: HashMap<String, String>) {
    *env_cell().write().unwrap_or_else(|e| e.into_inner()) = Arc::new(Env(values));
}

/// A run's context on the app's database service, the app's HTTP client and the window's environment.
pub fn app_ctx(job: JobInfo, cancel: Cancel) -> Result<TaskCtx, TaskError> {
    let svc = crate::db::service()?;
    Ok(TaskCtx { db: Db::new(svc), log: TaskLog::stderr(&job.kind), cancel, job, env: env(), http: http::app_client() })
}

/// The window's runner asks which kinds to leave to Rust (window/runtime.ts).
#[tauri::command]
pub fn tasks_native_kinds(webview: tauri::Webview) -> Result<Vec<String>, String> {
    crate::background::guard(&webview)?;
    Ok(claimed_kinds())
}

/// The window hands over the worker environment it builds (window/runtime.ts workerEnv and the engine's keys).
#[tauri::command]
pub fn tasks_set_env(webview: tauri::Webview, env: HashMap<String, String>) -> Result<(), String> {
    crate::background::guard(&webview)?;
    set_env(env);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_kind_has_one_task_and_its_window_cron_line() {
        let ks = kinds();
        let mut sorted = ks.clone();
        sorted.sort();
        sorted.dedup();
        assert_eq!(sorted.len(), ks.len(), "a kind is listed twice");
        // Each cron line here is word for word the worker's (apps/worker/src/crontab.ts), and every Rust kind that the
        // worker schedules has its line here.
        let ts = std::fs::read_to_string(concat!(env!("CARGO_MANIFEST_DIR"), "/../../worker/src/crontab.ts")).unwrap();
        let queues = [
            ("QUEUES.journeys", "journeys"),
            ("QUEUES.maintenance", "maintenance"),
            ("QUEUES.webhooks", "webhooks"),
            ("QUEUES.notifications", "notifications"),
            ("QUEUES.intent", "intent"),
            ("QUEUES.outreachTick", "outreach_tick"),
        ];
        let line_re = regex::Regex::new(r#"line\("([^"]+)", "([a-z_]+)", (QUEUES\.[a-zA-Z]+)\)"#).unwrap();
        for c in line_re.captures_iter(&ts) {
            let (sched, task, q) = (&c[1], &c[2], &c[3]);
            if !ks.contains(&task) {
                continue;
            }
            let queue = queues.iter().find(|(k, _)| *k == q).map(|(_, v)| *v).unwrap_or_else(|| panic!("queue {q}"));
            let want = format!("{sched} {task} ?max=1&queue={queue}&jobKey=cron_{task}&jobKeyMode=preserve_run_at");
            assert!(CRONTAB.contains(&want.as_str()), "missing or different cron line: {want}");
        }
        // The window's own lines (website events), word for word.
        let site = std::fs::read_to_string(concat!(env!("CARGO_MANIFEST_DIR"), "/../src/engine/site/index.ts")).unwrap();
        for l in regex::Regex::new(r#""([^"]+ ([a-z_]+) \?max=[^"]+)""#).unwrap().captures_iter(&site) {
            if ks.contains(&&l[2]) {
                assert!(CRONTAB.contains(&&l[1]), "missing or different cron line: {}", &l[1]);
            }
        }
        for l in CRONTAB {
            let task = l.split_whitespace().nth(5).unwrap();
            assert!(ks.contains(&task), "cron line for a kind Rust doesn't run: {task}");
        }
    }

    #[test]
    fn every_rust_kind_is_one_the_window_runs() {
        // apps/mac/src/engine/task-needs.ts places each kind; Rust takes over only the window's kinds.
        let ts = std::fs::read_to_string(concat!(env!("CARGO_MANIFEST_DIR"), "/../src/engine/task-needs.ts")).unwrap();
        let re = regex::Regex::new(r"(?m)^\s+([a-z_]+): \{[^\n]*\.\.\.W \},").unwrap();
        let window: Vec<String> = re.captures_iter(&ts).map(|c| c[1].to_string()).collect();
        assert!(window.len() > 50, "task-needs.ts changed shape: {window:?}");
        for k in kinds() {
            assert!(window.iter().any(|w| w == k), "{k} isn't a window kind in task-needs.ts");
        }
    }

    #[test]
    fn claimed_kinds_follow_the_runner() {
        runner_stopped();
        assert!(claimed_kinds().is_empty());
        runner_started(&["worker_cleanup"]);
        assert_eq!(claimed_kinds(), vec!["worker_cleanup".to_string()]);
        runner_stopped();
        assert!(claimed_kinds().is_empty());
    }
}
