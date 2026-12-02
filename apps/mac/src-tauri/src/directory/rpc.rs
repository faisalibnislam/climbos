//! The Directory's RPC overrides in the Mac app (src/engine/directory/rpc.ts directoryRpc): answered from the Parquet
//! files with the same JSON as the SQL functions, so the screens work unchanged. Every rule of the SQL versions is
//! kept: the same membership and staff checks (run as the caller, by calling the database's own check functions),
//! region-blocked people and invalid emails never shown, the platform and workspace suppression lists (including
//! erased people kept as a hash) applied to every result.
//!
//! This file has what the handlers share: the checks, the argument rules of the TypeScript (`String(v)`,
//! `Number(v)`), the routing of an RPC onto a blocking thread with the app's Directory, the job wrapper (index.ts
//! thenRecycle) and the progress writer the Directory's jobs use. The handlers live in rpc_admin.rs, rpc_import.rs,
//! rpc_merge.rs, search.rs and enrich_now.rs.

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde_json::{json, Map, Value};
use sha2::{Digest, Sha256};

use climbos_directory::boost::{boost_log, step_time};
use climbos_directory::engine::Param;

use super::pg::{Pg, PgError, Row, Tx};
use super::types::{Caller, JobCtx, RpcError, RpcResult};
use super::LocalDirectory;
use crate::api::{ApiError, Router, RpcCall};
use crate::db::Role;

// ------------------------------------------------------------------------------------------------ arguments

/// A UUID as the TypeScript's /^[0-9a-f]{8}-…$/i accepted it.
pub fn is_uuid(s: &str) -> bool {
    let b = s.as_bytes();
    b.len() == 36 && b.iter().enumerate().all(|(i, c)| if matches!(i, 8 | 13 | 18 | 23) { *c == b'-' } else { c.is_ascii_hexdigit() })
}

/// `typeof v === "string" && UUID.test(v) ? v : null`.
pub fn uuid_arg(v: Option<&Value>) -> Option<String> {
    v.and_then(Value::as_str).filter(|s| is_uuid(s)).map(str::to_string)
}

/// JavaScript's `String(v ?? "")`: missing and null are "", numbers as JavaScript writes them, arrays joined by ",".
pub fn js_str(v: Option<&Value>) -> String {
    match v {
        None | Some(Value::Null) => String::new(),
        Some(Value::String(s)) => s.clone(),
        Some(Value::Bool(b)) => b.to_string(),
        Some(Value::Number(n)) => climbos_directory::local::fields::js_number(n.as_f64().unwrap_or(0.0)),
        Some(Value::Array(a)) => a.iter().map(|x| if x.is_null() { String::new() } else { js_str(Some(x)) }).collect::<Vec<_>>().join(","),
        Some(Value::Object(_)) => "[object Object]".into(),
    }
}

/// rpc.ts `str(v, max)`: null for null or missing, else `String(v).trim()`, null when empty, cut to `max` characters.
pub fn str_arg(v: Option<&Value>, max: usize) -> Option<String> {
    match v {
        None | Some(Value::Null) => None,
        Some(x) => {
            let t = climbos_directory::clean::js::trim(&js_str(Some(x))).to_string();
            if t.is_empty() {
                None
            } else {
                Some(climbos_directory::clean::js::slice16(&t, max).into_owned())
            }
        }
    }
}

/// JavaScript's `Number(v)`: missing is NaN, null is 0, text is read as a number (empty is 0), true is 1.
pub fn js_num(v: Option<&Value>) -> f64 {
    match v {
        None => f64::NAN,
        Some(Value::Null) => 0.0,
        Some(Value::Bool(b)) => f64::from(u8::from(*b)),
        Some(Value::Number(n)) => n.as_f64().unwrap_or(f64::NAN),
        Some(Value::String(s)) => text_number(s),
        Some(Value::Array(a)) => match a.len() {
            0 => 0.0,
            1 => text_number(&js_str(a.first())),
            _ => f64::NAN,
        },
        Some(Value::Object(_)) => f64::NAN,
    }
}

fn text_number(s: &str) -> f64 {
    let t = climbos_directory::clean::js::trim(s);
    if t.is_empty() {
        return 0.0;
    }
    let (neg, body) = match t.strip_prefix('-') {
        Some(r) => (true, r),
        None => (false, t.strip_prefix('+').unwrap_or(t)),
    };
    let n = if body == "Infinity" {
        f64::INFINITY
    } else if let Some(h) = body.strip_prefix("0x").or_else(|| body.strip_prefix("0X")) {
        if t.starts_with(['-', '+']) {
            return f64::NAN;
        }
        i64::from_str_radix(h, 16).map(|x| x as f64).unwrap_or(f64::NAN)
    } else if body.chars().all(|c| c.is_ascii_digit() || matches!(c, '.' | 'e' | 'E' | '+' | '-')) && body.chars().any(|c| c.is_ascii_digit()) {
        body.parse::<f64>().unwrap_or(f64::NAN)
    } else {
        f64::NAN
    };
    if neg { -n } else { n }
}

/// `Math.min(Math.max(Number(v ?? dflt) || dflt, lo), hi)`, the TypeScript's page-size rule.
pub fn clamp_or(v: Option<&Value>, dflt: f64, lo: f64, hi: f64) -> f64 {
    let n = match v {
        None | Some(Value::Null) => dflt,
        x => js_num(x),
    };
    let n = if n.is_nan() || n == 0.0 { dflt } else { n };
    n.max(lo).min(hi)
}

/// `Math.min(Math.max(Math.floor(Number(v ?? 0)) || 0, 0), hi)`, the TypeScript's offset rule.
pub fn offset_arg(v: Option<&Value>, hi: f64) -> i64 {
    let n = match v {
        None | Some(Value::Null) => 0.0,
        x => js_num(x).floor(),
    };
    let n = if n.is_nan() { 0.0 } else { n };
    n.max(0.0).min(hi) as i64
}

/// A safe integer (Number.isSafeInteger), from a JSON number or text.
pub fn safe_int(v: Option<&Value>) -> Option<i64> {
    let n = js_num(v);
    (n.is_finite() && n.fract() == 0.0 && n.abs() <= 9_007_199_254_740_991.0).then_some(n as i64)
}

/// "j•••@acme.com", or null without a usable address.
pub fn mask_email(e: Option<&str>) -> Value {
    match e {
        Some(e) if e.find('@').is_some_and(|i| i >= 1) => {
            let first: String = e.chars().next().map(String::from).unwrap_or_default();
            json!(format!("{first}•••@{}", e.split('@').nth(1).unwrap_or_default()))
        }
        _ => Value::Null,
    }
}

/// "sha256:<hex>": how erased addresses are kept on the suppression lists.
pub fn sha(s: &str) -> String {
    format!("sha256:{}", hex::encode(Sha256::digest(s.as_bytes())))
}

/// A JSON value as text when it is text.
pub fn opt_str(v: Option<&Value>) -> Option<String> {
    v.and_then(Value::as_str).map(str::to_string)
}

// ------------------------------------------------------------------------------------------------ checks

/// A transaction run as someone, whose errors map to PostgREST's statuses for that someone's role.
pub struct CallerTx<'a> {
    pub tx: &'a Tx,
    pub role: Role,
}

impl CallerTx<'_> {
    pub fn query(&self, sql: &str, params: &[Value]) -> Result<Vec<Row>, RpcError> {
        self.tx.query(sql, params).map_err(|e| RpcError::from_pg(&e, self.role))
    }

    pub fn value(&self, sql: &str, params: &[Value], col: &str) -> Result<Value, RpcError> {
        self.tx.value(sql, params, col).map_err(|e| RpcError::from_pg(&e, self.role))
    }

    pub fn execute(&self, sql: &str, params: &[Value]) -> Result<u64, RpcError> {
        self.tx.execute(sql, params).map_err(|e| RpcError::from_pg(&e, self.role))
    }

    /// "select public.require_platform_admin(…) as me" inside this transaction.
    pub fn require_admin(&self, owner: bool) -> Result<String, RpcError> {
        Ok(js_str(Some(&self.value("select public.require_platform_admin($1) as me", &[json!(owner)], "me")?)))
    }

    /// "select public.write_platform_audit(null, action, type, id, detail)".
    pub fn audit(&self, action: &str, target_type: &str, target_id: Option<&str>, detail: &Value) -> Result<(), RpcError> {
        self.query("select public.write_platform_audit(null, $1, $2, $3, $4::jsonb)", &[json!(action), json!(target_type), json!(target_id), json!(detail.to_string())])?;
        Ok(())
    }

    /// "select public.dispatch_directory_job(id)".
    pub fn dispatch(&self, job: &str) -> Result<(), RpcError> {
        self.query("select public.dispatch_directory_job($1::uuid)", &[json!(job)])?;
        Ok(())
    }
}

/// rpc.ts asCaller: one transaction as the caller (their role and claims).
pub fn as_caller<T>(pg: &Pg, caller: &Caller, f: impl FnOnce(&CallerTx) -> Result<T, RpcError>) -> Result<T, RpcError> {
    let role = caller.role;
    pg.as_role(role, &caller.claims, |tx| f(&CallerTx { tx, role })).map_err(|e: RpcError| e)
}

/// rpc.ts asChecker: the database's internal checks (not granted to signed-in people) run with the engine's rights
/// but the caller's identity: auth.uid() is still theirs.
pub fn as_checker<T>(pg: &Pg, caller: &Caller, f: impl FnOnce(&CallerTx) -> Result<T, RpcError>) -> Result<T, RpcError> {
    let role = caller.role;
    pg.as_role(Role::ServiceRole, &caller.checker_claims(), |tx| f(&CallerTx { tx, role }))
}

/// public.require_platform_admin(owner): the caller's id, or 403 "Only an Owner or Admin can do this."
pub fn require_admin(pg: &Pg, caller: &Caller, owner: bool) -> Result<String, RpcError> {
    as_checker(pg, caller, |tx| tx.require_admin(owner))
}

/// public.directory_require_member(ws): 403 "Workspace not found." unless the caller is in the workspace.
pub fn require_member(pg: &Pg, caller: &Caller, ws: Option<&Value>) -> Result<String, RpcError> {
    let ws = uuid_arg(ws).ok_or_else(|| RpcError::forbidden("Workspace not found."))?;
    as_checker(pg, caller, |tx| tx.query("select public.directory_require_member($1::uuid)", &[json!(ws)]).map(|_| ()))?;
    Ok(ws)
}

/// public.can_edit_workspace(ws) for the caller.
pub fn can_edit(pg: &Pg, caller: &Caller, ws: &str) -> Result<bool, RpcError> {
    as_checker(pg, caller, |tx| Ok(tx.value("select public.can_edit_workspace($1::uuid) as ok", &[json!(ws)], "ok")? == json!(true)))
}

/// public.is_team_admin() for the caller.
pub fn is_team_admin(pg: &Pg, caller: &Caller) -> Result<bool, RpcError> {
    as_checker(pg, caller, |tx| Ok(tx.value("select public.is_team_admin() as ok", &[], "ok")? == json!(true)))
}

/// An address and its domain, for the suppression check.
#[derive(Clone, Debug, Default)]
pub struct EmailOf {
    pub email: Option<String>,
    pub email_domain: Option<String>,
}

impl EmailOf {
    pub fn of(row: &Row) -> EmailOf {
        EmailOf { email: opt_str(row.get("email")), email_domain: opt_str(row.get("email_domain")) }
    }
}

/// Emails (of `people`) the workspace or the platform may not contact: public.directory_suppressed().
pub fn suppressed(pg: &Pg, ws: &str, people: &[EmailOf]) -> Result<HashSet<String>, RpcError> {
    let with: Vec<(&str, Option<&str>)> = people.iter().filter_map(|p| p.email.as_deref().filter(|e| !e.is_empty()).map(|e| (e, p.email_domain.as_deref()))).collect();
    if with.is_empty() {
        return Ok(HashSet::new());
    }
    let mut platform: Vec<String> = vec![];
    let mut workspace: Vec<String> = vec![];
    let mut seen_p = HashSet::new();
    let mut seen_w = HashSet::new();
    for (e, d) in &with {
        for v in [e.to_string(), d.unwrap_or(e).to_string()] {
            if seen_p.insert(v.clone()) {
                platform.push(v);
            }
        }
        for v in [e.to_string(), d.unwrap_or(e).to_string(), sha(e)] {
            if seen_w.insert(v.clone()) {
                workspace.push(v);
            }
        }
    }
    let hit: HashSet<String> = pg
        .query(
            "select s.value as v from public.outreach_platform_suppressions s where s.value = any($1::text[])
             union select s.value from public.suppressions s where s.workspace_id = $3 and s.value = any($2::text[])",
            &[json!(platform), json!(workspace), json!(ws)],
        )?
        .into_iter()
        .filter_map(|r| opt_str(r.get("v")))
        .collect();
    Ok(with.into_iter().filter(|(e, d)| hit.contains(*e) || d.is_some_and(|d| hit.contains(d)) || hit.contains(&sha(e))).map(|(e, _)| e.to_string()).collect())
}

/// The workspace's contacts among these emails: email -> contact id.
pub fn contacts_by_email(pg: &Pg, ws: &str, emails: &[String]) -> Result<HashMap<String, String>, RpcError> {
    if emails.is_empty() {
        return Ok(HashMap::new());
    }
    Ok(pg
        .query(
            "select distinct on (lower(c.email)) lower(c.email) as e, c.id from public.contacts c where c.workspace_id = $1 and lower(c.email) = any($2::text[]) order by lower(c.email), c.created_at",
            &[json!(ws), json!(emails)],
        )?
        .into_iter()
        .filter_map(|r| Some((opt_str(r.get("e"))?, opt_str(r.get("id"))?)))
        .collect())
}

/// Rows of a DuckDB query on a connection of its own (rpc.ts duckRows).
pub fn duck_rows(dir: &LocalDirectory, sql: &str, params: &[Param]) -> Result<Vec<Row>, RpcError> {
    let c = dir.duck.connect()?;
    Ok(c.rows(sql, params)?)
}

/// rpc.ts needModel(): the merged-record layers (always there in the Mac app).
pub fn need_model(dir: &LocalDirectory) -> &Arc<super::merged::DirectoryModel> {
    &dir.model
}

// ------------------------------------------------------------------------------------------------ routing

/// An RPC handler: the open Directory, the call's arguments (a JSON object) and the caller.
pub type DirRpc = Arc<dyn Fn(&Arc<LocalDirectory>, &Value, &Caller) -> RpcResult + Send + Sync>;

/// PostgREST's error body for an RPC error.
pub fn api_error(e: RpcError) -> ApiError {
    ApiError::rest(e.status, &e.code, e.message, e.details, e.hint)
}

static TEST_DIRS: Mutex<Option<HashMap<PathBuf, Arc<LocalDirectory>>>> = Mutex::new(None);

/// Tests: answer RPCs and jobs for this data folder with this Directory instead of the app's.
pub fn use_directory(data_dir: &Path, dir: Option<Arc<LocalDirectory>>) {
    let mut m = TEST_DIRS.lock().unwrap_or_else(|e| e.into_inner());
    let m = m.get_or_insert_with(HashMap::new);
    match dir {
        Some(d) => m.insert(data_dir.to_path_buf(), d),
        None => m.remove(data_dir),
    };
}

/// The app's Directory for this data folder (opened on first use).
pub fn directory(data_dir: &Path) -> Result<Arc<LocalDirectory>, RpcError> {
    if let Some(d) = TEST_DIRS.lock().unwrap_or_else(|e| e.into_inner()).as_ref().and_then(|m| m.get(data_dir).cloned()) {
        return Ok(d);
    }
    LocalDirectory::get(data_dir).map_err(|e| RpcError::new(503, "PGRST000", e))
}

/// Registers an RPC answered on a blocking thread with the Directory (its DuckDB and Postgres calls block).
pub fn route(r: &mut Router, name: &str, h: impl Fn(&Arc<LocalDirectory>, &Value, &Caller) -> RpcResult + Send + Sync + 'static) {
    let h: DirRpc = Arc::new(h);
    r.rpc(name, move |call: RpcCall| {
        let h = h.clone();
        async move {
            let caller = Caller::from(&call.caller);
            let args = Value::Object(call.args);
            let data_dir = call.ctx.data_dir.clone();
            let out = tauri::async_runtime::spawn_blocking(move || {
                let dir = directory(&data_dir)?;
                h(&dir, &args, &caller)
            })
            .await
            .map_err(|e| ApiError::rest(500, "XX000", format!("The Directory stopped answering: {e}"), None, None))?;
            match out {
                Ok(Value::Null) => Ok(None),
                Ok(v) => Ok(Some(v)),
                Err(e) => Err(api_error(e)),
            }
        }
    });
}

// ------------------------------------------------------------------------------------------------ jobs

/// A Directory job's code: the open Directory, the job's payload and the runner's context.
pub type DirTask = Arc<dyn Fn(&Arc<LocalDirectory>, &Value, &JobCtx) -> Result<(), String> + Send + Sync>;

/// index.ts thenRecycle: heavy jobs get the larger memory cap (searches keep the everyday one); afterwards DuckDB
/// closes once nothing else is using it, so its memory goes back to the Mac. The job's time and limits go to climbOS's
/// log ("[directory] directory_rebuild finished: ran in 4m12s (boost: …)").
// TODO(native-directory): share with the import slice's wrapper in api/jobs.rs once it lands there.
pub fn then_recycle(dir: &LocalDirectory, kind: &str, f: impl FnOnce() -> Result<(), String>) -> Result<(), String> {
    let mut clock = step_time();
    let r = dir.duck.heavy(f);
    boost_log(&format!("[directory] {kind} {}: {}", if r.is_ok() { "finished" } else { "stopped" }, clock.done("ran", None)));
    dir.duck.recycle();
    r
}

/// Runs a Directory task for a job of the app's runner, on a blocking thread: its abort signal becomes JobCtx.abort.
pub async fn run_job(job: crate::api::jobs::Job, kind: String, recycle: bool, task: DirTask) -> Result<(), String> {
    let data_dir = crate::api::ctx().map(|c| c.data_dir.clone()).ok_or("climbOS's API isn't set up yet.")?;
    let flag = Arc::new(AtomicBool::new(job.abort.is_aborted()));
    let ctx = JobCtx { attempts: job.attempts.max(0) as u32, max_attempts: job.max_attempts.max(0) as u32, queue_name: job.queue.clone(), abort: flag.clone() };
    let (done_tx, done_rx) = tokio::sync::oneshot::channel::<()>();
    let abort = job.abort.clone();
    tauri::async_runtime::spawn(async move {
        tokio::select! {
            _ = abort.aborted() => flag.store(true, Ordering::SeqCst),
            _ = done_rx => {}
        }
    });
    let payload = job.payload.clone();
    let out = tauri::async_runtime::spawn_blocking(move || {
        let dir = directory(&data_dir).map_err(|e| e.message)?;
        if recycle {
            then_recycle(&dir, &kind, || task(&dir, &payload, &ctx))
        } else {
            task(&dir, &payload, &ctx)
        }
    })
    .await
    .map_err(|e| format!("The task stopped unexpectedly: {e}"));
    let _ = done_tx.send(());
    out?
}

/// Adds a Directory job kind to the app's runner. `recycle`: wrapped like index.ts thenRecycle.
pub fn register_job(kind: &str, recycle: bool, task: impl Fn(&Arc<LocalDirectory>, &Value, &JobCtx) -> Result<(), String> + Send + Sync + 'static) {
    let task: DirTask = Arc::new(task);
    let k = kind.to_string();
    crate::api::jobs::register_task(kind, move |job| run_job(job, k.clone(), recycle, task.clone()));
}

/// The job id in a Directory job's payload ({ directory_job_id }), when it is a UUID.
pub fn directory_job_id(payload: &Value) -> Option<String> {
    uuid_arg(payload.get("directory_job_id"))
}

/// A job's live progress, written to its row every `every` (the TypeScript's setInterval of `save`), from another
/// thread while the job works. For directory_jobs the row's status is read back: anything but 'running' means the
/// job was stopped (Admin › Directory's Stop) and `stopped()` turns true.
pub struct Ticker {
    stop: Arc<AtomicBool>,
    stopped: Arc<AtomicBool>,
    handle: Option<std::thread::JoinHandle<()>>,
}

pub type Snapshot = Arc<dyn Fn() -> Value + Send + Sync>;

impl Ticker {
    /// `sql` takes $1 = the row's id and $2 = the snapshot (jsonb text); when it returns a `status` other than
    /// 'running', the job was stopped.
    pub fn start(pg: &Pg, sql: &'static str, id: &str, every: Duration, snapshot: Snapshot) -> Ticker {
        let stop = Arc::new(AtomicBool::new(false));
        let stopped = Arc::new(AtomicBool::new(false));
        let (s, st, pg, id) = (stop.clone(), stopped.clone(), pg.clone(), id.to_string());
        let handle = std::thread::Builder::new()
            .name("climbos-directory-progress".into())
            .spawn(move || loop {
                let mut waited = Duration::ZERO;
                while waited < every {
                    if s.load(Ordering::SeqCst) {
                        return;
                    }
                    let step = Duration::from_millis(20).min(every - waited);
                    std::thread::sleep(step);
                    waited += step;
                }
                if s.load(Ordering::SeqCst) {
                    return;
                }
                if let Ok(rows) = pg.query(sql, &[json!(id), json!(snapshot().to_string())]) {
                    if let Some(r) = rows.first() {
                        if r.get("status").is_some_and(|v| v != "running") {
                            st.store(true, Ordering::SeqCst);
                        }
                    }
                }
            })
            .ok();
        Ticker { stop, stopped, handle }
    }

    pub fn stopped(&self) -> bool {
        self.stopped.load(Ordering::SeqCst)
    }

    /// Stops writing and waits for a write under way (the TypeScript's clearInterval + await lastWrite).
    pub fn finish(&mut self) {
        self.stop.store(true, Ordering::SeqCst);
        if let Some(h) = self.handle.take() {
            let _ = h.join();
        }
    }
}

impl Drop for Ticker {
    fn drop(&mut self) {
        self.finish();
    }
}

/// directory_jobs' progress write, reading the status back.
pub const DIRECTORY_JOB_PROGRESS_SQL: &str = "update public.directory_jobs set progress = $2::jsonb, updated_at = now() where id = $1 returning status";

/// A shared progress object ({ stage, detail, percent, history }) for a job's bar.
#[derive(Clone)]
pub struct Progress(pub Arc<Mutex<Map<String, Value>>>);

impl Progress {
    pub fn new(v: Value) -> Progress {
        Progress(Arc::new(Mutex::new(v.as_object().cloned().unwrap_or_default())))
    }

    pub fn get(&self) -> Value {
        Value::Object(self.0.lock().unwrap_or_else(|e| e.into_inner()).clone())
    }

    pub fn set(&self, key: &str, v: Value) {
        self.0.lock().unwrap_or_else(|e| e.into_inner()).insert(key.into(), v);
    }

    pub fn field(&self, key: &str) -> Value {
        self.0.lock().unwrap_or_else(|e| e.into_inner()).get(key).cloned().unwrap_or(Value::Null)
    }

    /// The bulk jobs' onProgress: a new stage goes on the history, the detail gets "· N s so far" after 5 s, the
    /// percent is rounded to a tenth.
    pub fn step(&self, stage: &str, detail: &str, percent: f64, secs: u64) {
        let mut p = self.0.lock().unwrap_or_else(|e| e.into_inner());
        let prev = p.get("stage").and_then(Value::as_str).unwrap_or_default().to_string();
        let mut history: Vec<Value> = p.get("history").and_then(Value::as_array).cloned().unwrap_or_default();
        if prev != stage && !history.iter().any(|h| h == prev.as_str()) {
            history.push(json!(prev));
        }
        p.insert("history".into(), json!(history));
        p.insert("stage".into(), json!(stage));
        p.insert("detail".into(), json!(format!("{detail}{}", if secs >= 5 { format!(" · {secs} s so far") } else { String::new() })));
        p.insert("percent".into(), json!(js_round1(percent)));
    }
}

/// Math.round(x * 10) / 10 as a JSON number (whole numbers stay whole).
pub fn js_round1(x: f64) -> Value {
    let r = (x * 10.0 + 0.5).floor() / 10.0;
    if r.fract() == 0.0 && r.abs() < 9e15 {
        json!(r as i64)
    } else {
        json!(r)
    }
}

/// A number as JavaScript's JSON writes it: whole numbers without a fraction.
pub fn jnum(x: f64) -> Value {
    if x.is_finite() && x.fract() == 0.0 && x.abs() < 9.007_199_254_740_992e15 {
        json!(x as i64)
    } else if x.is_finite() {
        json!(x)
    } else {
        Value::Null
    }
}

/// PgError -> String for job code.
pub fn pg_msg(e: PgError) -> String {
    e.message
}

// ------------------------------------------------------------------------------------------------ registration

/// Every RPC override and job kind of this part (called from routes.rs).
pub fn register(r: &mut Router) {
    super::search::register(r);
    super::rpc_admin::register(r);
    super::rpc_import::register(r);
    super::rpc_merge::register(r);
    super::recheck::register(r);
    super::enrich_now::register(r);
    super::enrich::register(r);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn arguments_as_javascript_reads_them() {
        assert!(js_num(None).is_nan());
        assert_eq!(js_num(Some(&json!(null))), 0.0);
        assert_eq!(js_num(Some(&json!(" 12 "))), 12.0);
        assert_eq!(js_num(Some(&json!(""))), 0.0);
        assert!(js_num(Some(&json!("12a"))).is_nan());
        assert_eq!(js_num(Some(&json!("0x1A"))), 26.0);
        assert_eq!(js_num(Some(&json!(true))), 1.0);
        assert_eq!(clamp_or(Some(&json!("abc")), 25.0, 1.0, 101.0), 25.0);
        assert_eq!(clamp_or(Some(&json!(500)), 25.0, 1.0, 101.0), 101.0);
        assert_eq!(clamp_or(Some(&json!(0)), 25.0, 1.0, 101.0), 25.0);
        assert_eq!(offset_arg(Some(&json!(-5)), 100.0), 0);
        assert_eq!(offset_arg(Some(&json!(7.9)), 100.0), 7);
        assert_eq!(str_arg(Some(&json!("  hi  ")), 200), Some("hi".into()));
        assert_eq!(str_arg(Some(&json!("   ")), 200), None);
        assert_eq!(str_arg(Some(&json!(12)), 200), Some("12".into()));
        assert_eq!(str_arg(Some(&json!("abcdef")), 3), Some("abc".into()));
        assert_eq!(js_str(Some(&json!([1, "a", null]))), "1,a,");
        assert_eq!(safe_int(Some(&json!("42"))), Some(42));
        assert_eq!(safe_int(Some(&json!(1.5))), None);
        assert_eq!(mask_email(Some("jane@acme.com")), json!("j•••@acme.com"));
        assert_eq!(mask_email(Some("@acme.com")), Value::Null);
        assert!(is_uuid("0f8fad5b-d9cb-469f-a165-70867728950e"));
        assert!(!is_uuid("0f8fad5b-d9cb-469f-a165-70867728950"));
        assert_eq!(sha("a@b.co"), format!("sha256:{}", hex::encode(Sha256::digest(b"a@b.co"))));
        assert_eq!(js_round1(12.345), json!(12.3));
        assert_eq!(js_round1(40.0), json!(40));
    }
}
