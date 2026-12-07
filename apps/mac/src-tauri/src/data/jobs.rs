//! Admin › Data's background jobs (docs/Plan.md 10.20; jobs.ts): rows in public.directory_jobs with a data_* kind,
//! run one at a time on the 'directory' queue with the Directory's own jobs, so a backup never copies half an import;
//! quick bookkeeping ones (clearing temporary files, the trash, retention, small exports) on the light lane beside them
//! (directory/lanes.ts). Like the import and delete jobs: progress (stage, detail, percent, time left, history) is
//! written about every 0.5 s; a job resumes from its checkpoint after climbOS quits; staff can stop it.

use std::future::Future;
use std::pin::Pin;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use serde_json::{json, Map, Value};

use super::pg::{s, so, Pg, Row};
use super::util::{left, now_iso};
use crate::db::{DbError, Role};

pub type BoxFut<'a, T> = Pin<Box<dyn Future<Output = T> + Send + 'a>>;

/// The 13 kinds (DataJobKind), with the bar's title for each.
pub const DATA_JOB_KINDS: [(&str, &str); 15] = [
    ("data_reimport", "Re-importing"),
    ("data_reclean", "Re-cleaning"),
    ("data_trash", "Moving to the trash"),
    ("data_restore", "Restoring from the trash"),
    ("data_empty_trash", "Emptying the trash"),
    ("data_backup", "Backing up"),
    ("data_backup_restore", "Restoring a backup"),
    ("data_backup_test", "Testing a backup"),
    ("data_export", "Exporting people"),
    ("data_dir_export", "Exporting the Directory"),
    ("data_compact", "Compacting Parquet files"),
    ("data_clear_temp", "Clearing temporary files"),
    ("data_licence_remove", "Removing data whose licence ended"),
    ("data_retention", "Applying retention rules"),
    ("data_cloud_backup", "Uploading the cloud copy of the newest backup"),
];

pub fn data_job_title(kind: &str) -> Option<&'static str> {
    DATA_JOB_KINDS.iter().find(|(k, _)| *k == kind).map(|(_, t)| *t)
}

/// The light lane (directory/lanes.ts LIGHT_QUEUE).
pub const LIGHT_QUEUE: &str = "directory_light";

// ---------------------------------------------------------------- failures

/// Why a call or job didn't finish.
#[derive(Debug, Clone)]
pub enum Fail {
    /// Staff stopped the job.
    Stopped(String),
    /// climbOS is closing: the job carries on at the next launch.
    Paused(String),
    /// A failure trying again won't fix.
    Permanent(String),
    /// An RPC refusal: HTTP status, SQLSTATE-style code, message (RestError).
    Rest { status: u16, code: String, message: String },
    /// A database error with its SQLSTATE.
    Db { code: String, message: String },
    /// Anything else (a retry may help).
    Other(String),
}

impl Fail {
    pub fn message(&self) -> &str {
        match self {
            Fail::Stopped(m) | Fail::Paused(m) | Fail::Permanent(m) | Fail::Other(m) => m,
            Fail::Rest { message, .. } | Fail::Db { message, .. } => message,
        }
    }
    /// 400 22023: a plain "this can't be done" for the page.
    pub fn bad(m: impl Into<String>) -> Fail {
        Fail::Rest { status: 400, code: "22023".into(), message: m.into() }
    }
    pub fn not_found(m: impl Into<String>) -> Fail {
        Fail::Rest { status: 404, code: "P0002".into(), message: m.into() }
    }
    pub fn forbidden(m: impl Into<String>) -> Fail {
        Fail::Rest { status: 403, code: "42501".into(), message: m.into() }
    }
    pub fn permanent(m: impl Into<String>) -> Fail {
        Fail::Permanent(m.into())
    }
}

impl std::fmt::Display for Fail {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(self.message())
    }
}

impl From<DbError> for Fail {
    fn from(e: DbError) -> Self {
        match e.code {
            Some(code) => Fail::Db { code, message: e.message },
            None => Fail::Other(e.message),
        }
    }
}
impl From<std::io::Error> for Fail {
    fn from(e: std::io::Error) -> Self {
        Fail::Other(e.to_string())
    }
}
impl From<String> for Fail {
    fn from(e: String) -> Self {
        Fail::Other(e)
    }
}
impl From<&str> for Fail {
    fn from(e: &str) -> Self {
        Fail::Other(e.into())
    }
}

// ---------------------------------------------------------------- the task seam

/// What the job runner hands a task (graphile's helpers): attempts so far, the lane, and closing.
#[derive(Clone)]
pub struct TaskHelpers {
    pub attempts: i64,
    pub max_attempts: i64,
    pub queue: Option<String>,
    /// Set when climbOS is closing.
    pub abort: Arc<AtomicBool>,
}

impl Default for TaskHelpers {
    fn default() -> Self {
        TaskHelpers { attempts: 1, max_attempts: 3, queue: None, abort: Arc::new(AtomicBool::new(false)) }
    }
}

/// One task: payload `{ directory_job_id }` in, Err to have the runner try again later (a pause or a retryable
/// failure).
pub type TaskFn = Arc<dyn Fn(Value, TaskHelpers) -> BoxFut<'static, Result<(), String>> + Send + Sync>;

// ---------------------------------------------------------------- one job's context

#[derive(Debug, Clone)]
pub struct JobRow {
    pub id: String,
    pub kind: String,
    pub dataset_id: Option<String>,
    pub payload: Map<String, Value>,
    pub requested_by: Option<String>,
    pub started_at: Option<String>,
}

impl JobRow {
    pub fn payload_str(&self, k: &str) -> Option<String> {
        self.payload.get(k).and_then(Value::as_str).map(str::to_string)
    }
    pub fn payload_true(&self, k: &str) -> bool {
        self.payload.get(k) == Some(&Value::Bool(true))
    }
}

struct Progress {
    stage: String,
    detail: String,
    percent: f64,
    history: Vec<String>,
    checkpoint: Map<String, Value>,
    result: Map<String, Value>,
}

/// DataJobContext: progress, checkpoint and result of the running job, written every `every` ms.
pub struct Ctx {
    pub job: JobRow,
    pub every: Duration,
    pub queue: Option<String>,
    pg: Pg,
    p: Mutex<Progress>,
    stopped: AtomicBool,
    abort: Arc<AtomicBool>,
    write: tokio::sync::Mutex<()>,
}

impl Ctx {
    fn snapshot(&self) -> Value {
        let p = self.p.lock().unwrap();
        json!({ "stage": p.stage, "detail": p.detail, "percent": p.percent, "history": p.history, "checkpoint": p.checkpoint, "result": p.result, "at": now_iso() })
    }

    /// Sets the bar: a new stage name goes into the history.
    pub fn stage(&self, name: &str, detail: &str, percent: f64) {
        let mut p = self.p.lock().unwrap();
        if p.stage != name {
            if p.stage != "Starting" && !p.history.contains(&p.stage) {
                let st = p.stage.clone();
                p.history.push(st);
            }
            p.stage = name.into();
        }
        p.detail = detail.into();
        p.percent = (percent.clamp(0.0, 100.0) * 10.0).round() / 10.0;
    }

    pub fn current_stage(&self) -> String {
        self.p.lock().unwrap().stage.clone()
    }

    pub fn push_history(&self, line: String) {
        self.p.lock().unwrap().history.push(line);
    }

    /// Writes progress now (and notices a stop).
    pub async fn save(&self) {
        let _w = self.write.lock().await;
        let snap = self.snapshot();
        if let Ok(r) = self.pg.one("update public.directory_jobs set progress = $2::jsonb, updated_at = now() where id = $1 returning status", vec![json!(self.job.id), snap]).await {
            if r.map(|r| s(&r, "status")).as_deref() != Some("running") {
                self.stopped.store(true, Ordering::SeqCst);
            }
        }
    }

    /// Err when staff stopped the job or climbOS is closing.
    pub fn check(&self) -> Result<(), Fail> {
        if self.stopped.load(Ordering::SeqCst) {
            return Err(Fail::Stopped("Stopped by staff.".into()));
        }
        if self.abort.load(Ordering::SeqCst) {
            return Err(Fail::Paused("climbOS is closing.".into()));
        }
        Ok(())
    }

    pub fn halt(&self) -> bool {
        self.stopped.load(Ordering::SeqCst) || self.abort.load(Ordering::SeqCst)
    }

    pub fn abort_flag(&self) -> Arc<AtomicBool> {
        self.abort.clone()
    }

    /// A DuckDB progress callback for one step: "what · 40% · about 1 min left", mapped onto [from, from + span].
    pub fn timer<'a>(&'a self, name: &'a str, what: &'a str, from: f64, span: f64) -> impl Fn(Option<f64>) + 'a {
        let t0 = Instant::now();
        move |pct: Option<f64>| {
            let pct = pct.unwrap_or(0.0);
            let el = t0.elapsed().as_millis() as f64;
            let remain = if pct > 3.0 { el / pct * (100.0 - pct) } else { f64::NAN };
            let pcts = format!("{}%", pct.round() as i64);
            let l = left(remain);
            self.stage(name, &super::util::dots(&[what, &pcts, &l]), from + pct / 100.0 * span);
        }
    }

    pub fn cp(&self, k: &str) -> Option<Value> {
        self.p.lock().unwrap().checkpoint.get(k).cloned()
    }
    pub fn cp_str(&self, k: &str) -> Option<String> {
        self.cp(k).and_then(|v| v.as_str().map(str::to_string))
    }
    pub fn set_cp(&self, k: &str, v: Value) {
        self.p.lock().unwrap().checkpoint.insert(k.into(), v);
    }
    pub fn result(&self, k: &str) -> Option<Value> {
        self.p.lock().unwrap().result.get(k).cloned()
    }
    pub fn result_num(&self, k: &str) -> f64 {
        self.result(k).and_then(|v| v.as_f64()).unwrap_or(0.0)
    }
    pub fn set_result(&self, k: &str, v: Value) {
        self.p.lock().unwrap().result.insert(k.into(), v);
    }
    pub fn results(&self) -> Map<String, Value> {
        self.p.lock().unwrap().result.clone()
    }
}

pub type RunFn = Arc<dyn Fn(Arc<Ctx>) -> BoxFut<'static, Result<String, Fail>> + Send + Sync>;
pub type OnFail = Arc<dyn Fn(JobRow, String) -> BoxFut<'static, ()> + Send + Sync>;

/// One data job (makeDataTask): `run` does the work and returns the finished line.
pub fn make_data_task(pg: Pg, every_ms: u64, kind: &'static str, run: RunFn, on_fail: Option<OnFail>) -> TaskFn {
    Arc::new(move |payload: Value, helpers: TaskHelpers| {
        let pg = pg.clone();
        let run = run.clone();
        let on_fail = on_fail.clone();
        Box::pin(async move { run_data_job(pg, every_ms, kind, run, on_fail, payload, helpers).await })
    })
}

async fn run_data_job(pg: Pg, every_ms: u64, kind: &'static str, run: RunFn, on_fail: Option<OnFail>, payload: Value, helpers: TaskHelpers) -> Result<(), String> {
    let Some(id) = payload.get("directory_job_id").and_then(Value::as_str).filter(|x| super::util::is_uuid(x)).map(str::to_string) else { return Ok(()) };
    let row = pg
        .one(
            "update public.directory_jobs set status = 'running', attempts = attempts + 1, started_at = coalesce(started_at, now()), updated_at = now()
              where id = $1 and kind = $2 and status in ('queued', 'running')
              returning id::text, kind, dataset_id::text, payload, progress, requested_by::text, started_at::text",
            vec![json!(id), json!(kind)],
        )
        .await
        .map_err(|e| e.to_string())?;
    let Some(row) = row else { return Ok(()) };
    let job = job_row(&row);
    let prev = row.get("progress").and_then(Value::as_object).cloned().unwrap_or_default();
    let checkpoint = prev.get("checkpoint").and_then(Value::as_object).cloned().unwrap_or_default();
    let result = prev.get("result").and_then(Value::as_object).cloned().unwrap_or_default();
    let mut history: Vec<String> = prev.get("history").and_then(Value::as_array).map(|a| a.iter().filter_map(|x| x.as_str().map(str::to_string)).collect()).unwrap_or_default();
    if history.len() > 10 {
        history = history.split_off(history.len() - 10);
    }
    let pstage = prev.get("stage").and_then(Value::as_str).unwrap_or("");
    let stage = if !pstage.is_empty() && pstage != "Paused" && pstage != "Waiting to start" { pstage.to_string() } else { "Starting".into() };
    let percent = prev.get("percent").and_then(Value::as_f64).unwrap_or(0.0);
    let ctx = Arc::new(Ctx {
        job: job.clone(),
        every: Duration::from_millis(every_ms),
        queue: helpers.queue.clone(),
        pg: pg.clone(),
        p: Mutex::new(Progress { stage, detail: "Starting".into(), percent, history, checkpoint, result }),
        stopped: AtomicBool::new(false),
        abort: helpers.abort.clone(),
        write: tokio::sync::Mutex::new(()),
    });
    // The progress writer, every `every` ms while the job runs.
    let done = Arc::new(AtomicBool::new(false));
    let ticker = {
        let ctx = ctx.clone();
        let done = done.clone();
        tauri::async_runtime::spawn(async move {
            loop {
                tokio::time::sleep(ctx.every).await;
                if done.load(Ordering::SeqCst) {
                    break;
                }
                ctx.save().await;
            }
        })
    };
    let out = run(ctx.clone()).await;
    done.store(true, Ordering::SeqCst);
    ticker.abort();
    let _w = ctx.write.lock().await;
    match out {
        Ok(line) => {
            let (history, result) = {
                let mut p = ctx.p.lock().unwrap();
                if p.stage != "Starting" && !p.history.contains(&p.stage) {
                    let st = p.stage.clone();
                    p.history.push(st);
                }
                (p.history.clone(), p.result.clone())
            };
            let fin = json!({ "stage": "Done", "detail": line, "percent": 100, "history": history, "result": result, "at": now_iso() });
            let _ = pg
                .exec(
                    "update public.directory_jobs set status = 'done', result = $2::jsonb, progress = $2::jsonb, error = null, finished_at = now(), updated_at = now()
                      where id = $1 and status = 'running'",
                    vec![json!(job.id), fin],
                )
                .await;
            log_line("data job done", &json!({ "job": job.id, "kind": kind, "result": result }));
            Ok(())
        }
        Err(e) => {
            let message = e.message().to_string();
            let stopped = ctx.stopped.load(Ordering::SeqCst);
            if matches!(e, Fail::Stopped(_)) || (stopped && message.to_lowercase().contains("interrupt")) {
                let mut snap = ctx.snapshot();
                snap["stage"] = json!("Stopped");
                snap["detail"] = json!("Stopped by staff.");
                let _ = pg.exec("update public.directory_jobs set progress = $2::jsonb, updated_at = now() where id = $1", vec![json!(job.id), snap]).await;
                return Ok(());
            }
            if matches!(e, Fail::Paused(_)) || helpers.abort.load(Ordering::SeqCst) {
                {
                    let mut p = ctx.p.lock().unwrap();
                    p.stage = "Paused".into();
                    p.detail = "climbOS closed. This carries on when climbOS opens again.".into();
                }
                let _ = pg
                    .exec("update public.directory_jobs set status = 'queued', progress = $2::jsonb, updated_at = now() where id = $1 and status = 'running'", vec![json!(job.id), ctx.snapshot()])
                    .await;
                return Err("Paused while climbOS closes; it carries on at the next launch.".into());
            }
            let fin = matches!(e, Fail::Permanent(_) | Fail::Rest { .. }) || helpers.attempts >= helpers.max_attempts;
            log_line("data job failed", &json!({ "job": job.id, "kind": kind, "final": fin, "error": message }));
            let _ = pg
                .exec(
                    "update public.directory_jobs set status = $2, error = left($3, 1000), progress = $4::jsonb,
                       finished_at = case when $2 = 'failed' then now() end, updated_at = now() where id = $1 and status = 'running'",
                    vec![json!(job.id), json!(if fin { "failed" } else { "queued" }), json!(message), ctx.snapshot()],
                )
                .await;
            if fin {
                if let Some(f) = on_fail {
                    f(job, message.clone()).await;
                }
                Ok(())
            } else {
                Err(message)
            }
        }
    }
}

pub fn job_row(r: &Row) -> JobRow {
    JobRow {
        id: s(r, "id"),
        kind: s(r, "kind"),
        dataset_id: so(r, "dataset_id"),
        payload: r.get("payload").and_then(Value::as_object).cloned().unwrap_or_default(),
        requested_by: so(r, "requested_by"),
        started_at: so(r, "started_at"),
    }
}

/// The engine's log line on stderr (ImportLog).
pub fn log_line(msg: &str, fields: &Value) {
    eprintln!("[data] {msg} {fields}");
}

// ---------------------------------------------------------------- queueing and auditing

pub struct QueueOpts<'a> {
    pub kind: &'a str,
    pub user_id: Option<&'a str>,
    pub dataset_id: Option<&'a str>,
    pub payload: Value,
    pub detail: String,
    pub audit: Option<AuditOpts>,
}

pub struct AuditOpts {
    pub action: String,
    pub target_type: String,
    pub target_id: Option<String>,
    pub details: Map<String, Value>,
}

impl AuditOpts {
    pub fn new(action: &str, target_type: &str) -> AuditOpts {
        AuditOpts { action: action.into(), target_type: target_type.into(), target_id: None, details: Map::new() }
    }
    pub fn target(mut self, id: Option<String>) -> Self {
        self.target_id = id;
        self
    }
    pub fn details(mut self, d: Value) -> Self {
        if let Value::Object(o) = d {
            self.details = o;
        }
        self
    }
}

/// Queues a data job (one queued or running job per kind, dataset and payload key) and audits it as the person who
/// asked. Returns (job id, queued); an identical job already waiting is returned instead of a second one.
pub async fn queue_data_job(pg: &Pg, o: QueueOpts<'_>) -> Result<(String, bool), Fail> {
    let key = o.payload.get("key").and_then(Value::as_str).map(str::to_string);
    if let Some(same) = pg
        .one(
            "select id::text from public.directory_jobs where kind = $1 and status in ('queued', 'running')
               and coalesce(dataset_id::text, '') = coalesce($2::text, '') and coalesce(payload->>'key', '') = coalesce($3::text, '') limit 1",
            vec![json!(o.kind), json!(o.dataset_id), json!(key)],
        )
        .await?
    {
        return Ok((s(&same, "id"), false));
    }
    let tx = pg.begin_as(Role::ServiceRole, o.user_id).await?;
    let r = async {
        let id = tx
            .one(
                "insert into public.directory_jobs (kind, dataset_id, requested_by, payload, progress) values ($1, $2, $3, $4::jsonb, $5::jsonb) returning id::text",
                vec![json!(o.kind), json!(o.dataset_id), json!(o.user_id), o.payload.clone(), json!({ "stage": "Waiting to start", "detail": o.detail, "percent": 0 })],
            )
            .await?
            .map(|r| s(&r, "id"))
            .ok_or_else(|| Fail::Other("The job wasn't saved.".into()))?;
        if let Some(a) = &o.audit {
            let mut details = Map::new();
            details.insert("job_id".into(), json!(id));
            details.extend(a.details.clone());
            tx.exec(
                "select public.write_platform_audit(null, $1, $2, $3, $4::jsonb)",
                vec![json!(a.action), json!(a.target_type), json!(a.target_id.clone().or(o.dataset_id.map(str::to_string))), Value::Object(details)],
            )
            .await?;
        }
        tx.exec("select public.dispatch_directory_job($1::uuid)", vec![json!(id)]).await?;
        Ok::<_, Fail>(id)
    }
    .await;
    let id = tx.finish(r).await?;
    Ok((id, true))
}

/// Audits a data action as `user_id` (None for scheduled work).
pub async fn audit(pg: &Pg, user_id: Option<&str>, action: &str, target_type: &str, target_id: Option<&str>, details: Value) -> Result<(), Fail> {
    pg.rows_as(
        Role::ServiceRole,
        user_id,
        "select public.write_platform_audit(null, $1, $2, $3, $4::jsonb)",
        vec![json!(action), json!(target_type), json!(target_id), if details.is_object() { details } else { json!({}) }],
    )
    .await?;
    Ok(())
}

/// Inserts and dispatches the Directory's own directory_delete job for a dataset (unless one is waiting); its id.
pub async fn queue_directory_delete(pg: &Pg, by: Option<&str>, dataset_id: &str, name: &str, detail: &str) -> Result<Option<String>, Fail> {
    let tx = pg.begin_as(Role::ServiceRole, by).await?;
    let r = async {
        if let Some(a) = tx
            .one("select id::text from public.directory_jobs where dataset_id = $1 and kind = 'directory_delete' and status in ('queued', 'running')", vec![json!(dataset_id)])
            .await?
        {
            return Ok((s(&a, "id"), false));
        }
        let id = tx
            .one(
                "insert into public.directory_jobs (kind, dataset_id, requested_by, payload, progress) values ('directory_delete', $1, $2, $3::jsonb, $4::jsonb) returning id::text",
                vec![json!(dataset_id), json!(by), json!({ "dataset_id": dataset_id, "dataset_name": name }), json!({ "stage": "Waiting to start", "detail": detail, "percent": 0 })],
            )
            .await?
            .map(|r| s(&r, "id"))
            .unwrap_or_default();
        tx.exec("select public.dispatch_directory_job($1::uuid)", vec![json!(id)]).await?;
        Ok::<_, Fail>((id, true))
    }
    .await;
    let (id, _) = tx.finish(r).await?;
    Ok(Some(id))
}
