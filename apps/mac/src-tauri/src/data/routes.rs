//! Admin › Data on the app's Rust API (crate::api): every climbos_data_* call and the admin_directory_erase override
//! (rpc.rs NAMES), the 13 data_* job kinds and data_housekeeping on the Rust job runner, and housekeeping's hourly
//! crontab line. All work on the app's Rust Directory (crate::directory::LocalDirectory, through dir_host.rs).
//!
//! Registered after the Directory's own routes, so the erase override (which wraps the Directory's erasure with the
//! other layers and the proof counts) is the one that answers.

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

use serde_json::{json, Value};

use super::dir_host::DirHost;
use super::jobs::{Fail, TaskHelpers};
use super::pg::Pg;
use super::pgdump::PgTools;
use super::rpc::{call, Caller, NAMES};
use super::{install_data_sql, tasks, DataEnv, HOUSEKEEPING_CRON};
use crate::api::{ApiError, Ctx, RpcCall, Router};

/// The kinds the Rust job runner runs for Admin › Data.
pub const KINDS: [&str; 16] = [
    "data_reimport",
    "data_reclean",
    "data_trash",
    "data_restore",
    "data_empty_trash",
    "data_backup",
    "data_backup_restore",
    "data_backup_test",
    "data_export",
    "data_dir_export",
    "data_compact",
    "data_clear_temp",
    "data_licence_remove",
    "data_retention",
    "data_housekeeping",
    "data_cloud_backup",
];

pub fn register(r: &mut Router) {
    for name in NAMES.into_iter().chain(super::rollback::NAMES).chain(super::cloud_backup::NAMES) {
        r.rpc(name, move |c: RpcCall| async move { answer(name, c).await });
    }
    for kind in KINDS {
        crate::api::jobs::register_task(kind, move |job: crate::api::jobs::Job| async move { run_job(kind, job).await });
    }
    crate::api::jobs::register_cron(HOUSEKEEPING_CRON);
}

/// Fail as the page expects it: PostgREST's `{ code, message }` with the RestError's status, a database error with
/// PostgREST's status for its SQLSTATE.
pub fn api_error(e: Fail) -> ApiError {
    match e {
        Fail::Rest { status, code, message } => ApiError::rest(status, &code, message, None, None),
        Fail::Db { code, message } => ApiError::rest(crate::api::pg_status(&code, crate::db::Role::Authenticated), &code, message, None, None),
        other => ApiError::rest(500, "XX000", other.message().to_string(), None, None),
    }
}

/// Admin › Data's environment for a data folder: opened once (the Directory, the kind check widened), then shared.
pub async fn env_for(ctx: &Arc<Ctx>) -> Result<Arc<DataEnv>, Fail> {
    static ENVS: Mutex<Option<HashMap<PathBuf, Arc<DataEnv>>>> = Mutex::new(None);
    let data_dir = ctx.data_dir.clone();
    if let Some(e) = ENVS.lock().unwrap().as_ref().and_then(|m| m.get(&data_dir).cloned()) {
        return Ok(e);
    }
    let svc = ctx.db().map_err(|e| Fail::Other(e.text().to_string()))?;
    let dd = data_dir.clone();
    // Opening the Directory blocks (DuckDB, and the owner's connection): on a blocking thread.
    let dir = tokio::task::spawn_blocking(move || crate::directory::LocalDirectory::get(&dd)).await.map_err(|e| Fail::Other(e.to_string()))?.map_err(Fail::Other)?;
    let mut env = DataEnv::new(Pg::new(svc), Arc::new(DirHost::new(dir, data_dir.clone())), data_dir.clone());
    env.pg_dir = Some(crate::postgres::cluster_dir(&data_dir));
    if let Some(app) = &ctx.app {
        if let Some(bin) = crate::postgres::bin_dir(app) {
            env.pg_tools = Some(PgTools::new(bin, crate::postgres::socket_dir(&data_dir)));
        }
        env.migrations_dir = Some(crate::postgres::migrations_dir(app));
        let app = app.clone();
        env.notify = Some(Arc::new(move |title, body, link| {
            let _ = crate::alerts::notify(&app, &json!({ "title": title, "body": body, "link": link }));
            Box::pin(async {})
        }));
        env.may_run_background = Some(Arc::new(|| Box::pin(async { tokio::task::spawn_blocking(idle_reason).await.ok().flatten() })));
        env.hold_background = Some(Arc::new(|on: bool| Box::pin(hold_background(on))));
        // Cloud copies of backups go through the team's relay with the team's current key (cloud_backup.rs).
        env.cloud = Some(super::cloud_backup::CloudDeps {
            team: Arc::new(|| crate::runtime::get().and_then(|r| r.team())),
            relay_url: Arc::new(|| crate::runtime::get().map(|r| r.relay_url()).unwrap_or_default()),
            power_wait: Arc::new(super::cloud_backup::power_wait_now),
        });
    }
    install_data_sql(&env.pg).await?;
    let env = Arc::new(env);
    ENVS.lock().unwrap().get_or_insert_with(HashMap::new).insert(data_dir, env.clone());
    Ok(env)
}

/// The database rollback's stop (true) and start again (false): team sync held (after a round in flight), the job
/// runner paused with its running jobs stopped; then both let go and a sync round started at once.
async fn hold_background(on: bool) {
    let runner = crate::api::jobs::app_runner();
    if on {
        crate::sync::hold().await;
        if let Some(r) = runner {
            r.pause();
            r.cancel(|_| true).await;
        }
    } else {
        if let Some(r) = runner {
            r.resume();
        }
        crate::sync::release();
        if let Some(rt) = crate::runtime::get() {
            rt.retry_sync();
        }
    }
}

/// Why the weekly test restore should wait (this Mac's Background work setting, bgwork.rs). While it may go on it
/// rests as the pace says: asked every 5 s during the restore, so a slowed restore works about a quarter of the time.
fn idle_reason() -> Option<String> {
    static PACER: crate::bgwork::Pacer = crate::bgwork::Pacer::new();
    let (decision, pace) = crate::bgwork::now();
    let why = super::background_wait(&decision);
    if why.is_none() {
        PACER.rest(&pace, &|| false);
    }
    why
}

async fn answer(name: &str, c: RpcCall) -> Result<Option<Value>, ApiError> {
    let env = env_for(&c.ctx).await.map_err(api_error)?;
    let caller = Caller { role: c.caller.role.name().to_string(), claims: c.caller.claims.clone() };
    if super::rollback::NAMES.contains(&name) {
        return super::rollback::call(&env, name, Value::Object(c.args), &caller).await.map(Some).map_err(api_error);
    }
    if super::cloud_backup::NAMES.contains(&name) {
        return super::cloud_backup::call(&env, name, Value::Object(c.args), &caller).await.map(Some).map_err(api_error);
    }
    call(&env, name, Value::Object(c.args), &caller).await.map(Some).map_err(api_error)
}

async fn run_job(kind: &'static str, job: crate::api::jobs::Job) -> Result<(), String> {
    let ctx = crate::api::ctx().ok_or("climbOS isn't ready yet.")?;
    let env = env_for(&ctx).await.map_err(|e| e.to_string())?;
    run_with(&env, kind, &job.payload, job.attempts, job.max_attempts, job.queue.clone(), &job.abort).await
}

/// Runs one data task for a runner's job: the abort flag follows the runner's.
pub async fn run_with(env: &Arc<DataEnv>, kind: &str, payload: &Value, attempts: i32, max_attempts: i32, queue: Option<String>, abort: &crate::api::jobs::Abort) -> Result<(), String> {
    let flag = Arc::new(AtomicBool::new(abort.is_aborted()));
    let watch = {
        let (a, j) = (flag.clone(), abort.clone());
        tauri::async_runtime::spawn(async move {
            j.aborted().await;
            a.store(true, Ordering::SeqCst);
        })
    };
    let task = tasks(env.clone()).remove(kind).ok_or_else(|| format!("No task named {kind}"))?;
    let out = task(payload.clone(), TaskHelpers { attempts: attempts.max(0) as i64, max_attempts: max_attempts.max(0) as i64, queue, abort: flag }).await;
    watch.abort();
    out
}
