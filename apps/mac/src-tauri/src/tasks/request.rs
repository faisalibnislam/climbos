//! Job requests (public.job_requests): what a person asked for from a page ("Check now", an import), queued with
//! `{ request_id, workspace_id }`. A port of apps/worker/src/tasks/context.ts `runRequest`/`progressReporter` and
//! store.ts's loadRequest/markRunning/markDone/markFailed: the request is loaded and marked running, its progress
//! written at most about once a second, then its result or error stored. A permanent error ends the request; any
//! other is returned so the runner retries, and the request fails only after the last attempt.

use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use serde_json::{json, Value};

use super::db::{text, Db};
use super::{js, TaskCtx, TaskError, TaskResult};

/// A request's failure: `permanent` when retrying can't fix it (the worker's PermanentError).
#[derive(Debug, Clone, PartialEq)]
pub struct ReqError {
    pub message: String,
    pub permanent: bool,
    /// The database's SQLSTATE, when the error came from it.
    pub code: Option<String>,
}

impl ReqError {
    pub fn permanent(message: impl Into<String>) -> Self {
        ReqError { message: message.into(), permanent: true, code: None }
    }
    pub fn retry(message: impl Into<String>) -> Self {
        ReqError { message: message.into(), permanent: false, code: None }
    }
    /// leads-import.ts `isPermanentDbError`: errors the database raises on purpose or constraint failures.
    pub fn is_permanent_db_error(&self) -> bool {
        self.code.as_deref().is_some_and(|c| c == "42501" || c == "22023" || c == "P0002" || c.starts_with("23"))
    }
}

impl From<crate::db::DbError> for ReqError {
    fn from(e: crate::db::DbError) -> Self {
        ReqError { message: e.message.clone(), permanent: false, code: e.code.clone() }
    }
}

impl From<TaskError> for ReqError {
    fn from(e: TaskError) -> Self {
        ReqError::retry(e.0)
    }
}

/// A loaded request (store.ts JobRequest).
#[derive(Debug, Clone)]
pub struct Request {
    pub id: String,
    pub workspace_id: String,
    pub kind: String,
    pub payload: Value,
    pub requested_by: Option<String>,
}

pub fn is_uuid(v: &Value) -> bool {
    v.as_str().is_some_and(|s| {
        let b = s.as_bytes();
        b.len() == 36 && b.iter().enumerate().all(|(i, c)| if matches!(i, 8 | 13 | 18 | 23) { *c == b'-' } else { c.is_ascii_hexdigit() })
    })
}

// ---------------------------------------------------------------- progress

const PROGRESS_EVERY: Duration = Duration::from_millis(800);
const MAX_HISTORY: usize = 8;

#[derive(Default)]
struct ProgressState {
    current: Option<Value>,
    history: Vec<String>,
    stage: Option<String>,
    dirty: bool,
    last_write: Option<Instant>,
    timer: bool,
}

/// Writes a job's progress to job_requests.progress, at most about once a second. Errors are ignored: progress must
/// never fail the job.
#[derive(Clone)]
pub struct Progress {
    db: Option<Db>,
    id: String,
    ws: String,
    state: Arc<Mutex<ProgressState>>,
    writing: Arc<tokio::sync::Mutex<()>>,
}

impl Progress {
    /// A reporter that does nothing (inline runs and tests).
    pub fn none() -> Self {
        Progress { db: None, id: String::new(), ws: String::new(), state: Arc::default(), writing: Arc::default() }
    }

    pub fn new(db: Db, id: &str, ws: &str) -> Self {
        Progress { db: Some(db), id: id.into(), ws: ws.into(), state: Arc::default(), writing: Arc::default() }
    }

    /// Reports the current step: `stage`, an optional `detail` and `percent`.
    pub fn report(&self, stage: &str, detail: Option<&str>, percent: Option<f64>) {
        if self.db.is_none() {
            return;
        }
        let wait = {
            let mut s = self.state.lock().unwrap_or_else(|e| e.into_inner());
            if let Some(prev) = s.stage.clone() {
                if prev != stage {
                    s.history.push(prev);
                }
            }
            let start = s.history.len().saturating_sub(MAX_HISTORY);
            s.history = s.history[start..].to_vec();
            let mut cur = json!({ "stage": js::slice(stage, 120) });
            if let Some(d) = detail.filter(|d| !d.is_empty()) {
                cur["detail"] = json!(js::slice(d, 160));
            }
            if let Some(p) = percent {
                cur["percent"] = json!(p);
            }
            cur["history"] = json!(s.history);
            s.stage = Some(stage.to_string());
            s.current = Some(cur);
            s.dirty = true;
            let wait = s.last_write.map(|l| PROGRESS_EVERY.saturating_sub(l.elapsed())).unwrap_or_default();
            if wait.is_zero() {
                Some(Duration::ZERO)
            } else if !s.timer {
                s.timer = true;
                Some(wait)
            } else {
                None
            }
        };
        if let Some(wait) = wait {
            let me = self.clone();
            tauri::async_runtime::spawn(async move {
                if !wait.is_zero() {
                    tokio::time::sleep(wait).await;
                }
                me.write().await;
            });
        }
    }

    async fn write(&self) {
        let Some(db) = &self.db else { return };
        let _one = self.writing.lock().await;
        let body = {
            let mut s = self.state.lock().unwrap_or_else(|e| e.into_inner());
            s.timer = false;
            if !s.dirty {
                return;
            }
            let Some(mut cur) = s.current.clone() else { return };
            s.dirty = false;
            s.last_write = Some(Instant::now());
            if let Some(p) = cur.get("percent").and_then(Value::as_f64) {
                cur["percent"] = json!((p.clamp(0.0, 100.0) + 0.5).floor() as i64);
            }
            cur["at"] = json!(js::now_iso());
            cur.to_string()
        };
        let _ = db
            .service_rows("update public.job_requests set progress = $3::jsonb, updated_at = now() where id = $1 and workspace_id = $2 and status = 'running'", &[json!(self.id), json!(self.ws), json!(body)])
            .await;
    }

    /// Writes the last report now.
    pub async fn flush(&self) {
        self.write().await;
    }
}

// ---------------------------------------------------------------- the wrapper

/// Loads the request named in `payload`, marks it running, runs `work` and stores its result or error.
pub async fn run_request<F, Fut>(ctx: &TaskCtx, kind: &str, payload: &Value, work: F) -> TaskResult
where
    F: FnOnce(Request, Progress) -> Fut,
    Fut: std::future::Future<Output = Result<Value, ReqError>>,
{
    let (Some(id), Some(ws)) = (payload.get("request_id").and_then(Value::as_str), payload.get("workspace_id").and_then(Value::as_str)) else {
        ctx.log.error("job payload not valid", Some(json!({ "kind": kind, "error": "Job payload needs request_id and workspace_id." })));
        return Ok(());
    };
    let meta = |extra: Value| {
        let mut m = json!({ "kind": kind, "request_id": id, "workspace_id": ws });
        if let (Some(o), Some(e)) = (m.as_object_mut(), extra.as_object()) {
            o.extend(e.clone());
        }
        Some(m)
    };
    let request = {
        let mut q = ctx.db.as_service().await?;
        let row = q.row("select id, workspace_id, kind, payload, requested_by, status from public.job_requests where id = $1 and workspace_id = $2 and kind = $3", &[json!(id), json!(ws), json!(kind)]).await?;
        let running = match &row {
            Some(_) => !q
                .query(
                    "update public.job_requests set status = 'running', attempts = attempts + 1,
       started_at = coalesce(started_at, now()), updated_at = now()
     where id = $1 and workspace_id = $2 and status in ('queued', 'running') returning id",
                    &[json!(id), json!(ws)],
                )
                .await?
                .is_empty(),
            None => false,
        };
        q.commit().await?;
        row.filter(|_| running)
    };
    let Some(row) = request else {
        ctx.log.warn("job request missing or already finished; skipping", meta(json!({})));
        return Ok(());
    };
    let request = Request {
        id: id.into(),
        workspace_id: ws.into(),
        kind: kind.into(),
        payload: if row["payload"].is_null() { json!({}) } else { row["payload"].clone() },
        requested_by: text(&row, "requested_by"),
    };
    let started = Instant::now();
    let progress = Progress::new(ctx.db.clone(), id, ws);
    match work(request, progress.clone()).await {
        Ok(result) => {
            progress.flush().await;
            ctx.db
                .service_rows(
                    "update public.job_requests set status = 'done', result = $3::jsonb, error = null,
       finished_at = now(), updated_at = now()
     where id = $1 and workspace_id = $2",
                    &[json!(id), json!(ws), json!(result.to_string())],
                )
                .await?;
            ctx.log.info("job request done", meta(json!({ "ms": started.elapsed().as_millis() as u64 })));
            Ok(())
        }
        Err(e) => {
            let fin = e.permanent || ctx.job.attempts >= ctx.job.max_attempts;
            ctx.db
                .service_rows(
                    "update public.job_requests set status = $3, error = left($4, 1000),
       finished_at = case when $3 = 'failed' then now() else null end, updated_at = now()
     where id = $1 and workspace_id = $2",
                    &[json!(id), json!(ws), json!(if fin { "failed" } else { "queued" }), json!(e.message)],
                )
                .await?;
            ctx.log.warn("job request failed", meta(json!({ "ms": started.elapsed().as_millis() as u64, "final": fin, "attempts": ctx.job.attempts, "error": e.message })));
            if e.permanent {
                Ok(())
            } else {
                Err(TaskError(e.message))
            }
        }
    }
}

#[cfg(test)]
pub(crate) mod testing {
    use super::super::testkit::Kit;
    use serde_json::{json, Value};

    /// A queued request of `kind` asked for by `user`: (request id, the job's payload).
    pub async fn queue(kit: &Kit, ws: &str, user: &str, kind: &str, payload: Value) -> (String, Value) {
        let r = kit
            .owner(
                "insert into public.job_requests (workspace_id, kind, payload, requested_by) values ($1::uuid, $2, $3::jsonb, $4::uuid) returning id::text",
                &[json!(ws), json!(kind), json!(payload.to_string()), json!(user)],
            )
            .await;
        let id = r[0]["id"].as_str().unwrap().to_string();
        (id.clone(), json!({ "request_id": id, "workspace_id": ws }))
    }

    /// The request's status, result and error.
    pub async fn state(kit: &Kit, id: &str) -> Value {
        kit.owner("select status, result, error from public.job_requests where id = $1::uuid", &[json!(id)]).await.remove(0)
    }
}
