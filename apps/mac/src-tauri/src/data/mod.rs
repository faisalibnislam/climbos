//! Admin › Data in the Mac app (docs/Plan.md 10.20), in Rust (docs/native-rust-plan.md section 3; the TypeScript was
//! apps/mac/src/engine/data/): Overview, Imports, Privacy, Backups and Storage over the local Directory. The website
//! has none of this.
//!
//!   permissions.rs  who may manage data (the one place roles are mapped)
//!   runs.rs         each dataset's import history (data_import_runs), row hashes
//!   imports.rs      re-import by row hash and re-clean, on the merged-records layer: added rows through the
//!                   Directory's import, removed rows recomputed (diff.ts and imports.ts)
//!   trash.rs        30-day trash with restore
//!   backups.rs      backups of the whole Directory and the native database, restores, the weekly test restore
//!   backup_files.rs their files: shared by checksum, on the working space drive or this Mac
//!   pgdump.rs       the database's pg_dump in each backup, pg_restore
//!   rollback.rs     the Owner's "put everything back to this backup": the whole database from a backup's pg_dump
//!   exports.rs      filtered exports
//!   dir_export.rs   Admin › Directory › Export: chosen datasets as one CSV, Excel, SQL, Parquet or JSON Lines file
//!   privacy.rs      erasure across layers, licences, retention
//!   storage.rs      disk per layer, compaction, temporary files
//!   housekeeping.rs the hourly scheduled work (sending Mac only)
//!   rpc.rs          the climbos_data_* calls
//!   host.rs         what this needs from the Directory (its store and merged model)

pub mod backup_files;
pub mod backups;
pub mod cloud_backup;
pub mod dir_export;
pub mod dir_host;
pub mod duck;
pub mod exports;
pub mod fingerprint;
pub mod host;
pub mod housekeeping;
pub mod imports;
pub mod jobs;
pub mod permissions;
pub mod pg;
pub mod pgdump;
pub mod privacy;
pub mod rollback;
pub mod routes;
pub mod rpc;
pub mod runs;
pub mod storage;
pub mod store_host;
pub mod trash;
pub mod util;

#[cfg(test)]
mod cloud_backup_tests;
#[cfg(test)]
mod dir_export_tests;
#[cfg(test)]
mod dir_tests;
#[cfg(test)]
mod rollback_tests;
#[cfg(test)]
mod tests;

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::Arc;

use serde_json::{json, Value};

use host::Host;
use jobs::{BoxFut, Fail, TaskFn};
use pg::Pg;
use pgdump::PgTools;
use util::FreeFn;

/// A Mac notification beside the bell (the shell's notify).
pub type Notify = Arc<dyn Fn(String, String, String) -> BoxFut<'static, ()> + Send + Sync>;
/// Why background work should wait now (the Mac in use or on battery), or None.
pub type MayRun = Arc<dyn Fn() -> BoxFut<'static, Option<String>> + Send + Sync>;
/// Stops (true) or restarts (false) this Mac's background work: the job runner (running jobs stopped) and team sync.
pub type HoldFn = Arc<dyn Fn(bool) -> BoxFut<'static, ()> + Send + Sync>;

/// Everything Admin › Data works with (openLocalData's options).
pub struct DataEnv {
    pub pg: Pg,
    pub dir: Host,
    pub data_dir: PathBuf,
    /// The native cluster's folder, `<data>/postgres` (Storage's "Database" line).
    pub pg_dir: Option<PathBuf>,
    /// The bundled pg_dump and pg_restore and the server's socket (None: backups hold no database dump).
    pub pg_tools: Option<PgTools>,
    /// Where "Save to Downloads" puts files (tests use a temp folder).
    pub downloads_dir: Option<PathBuf>,
    /// Shows a file in Finder (tests: nothing).
    pub reveal: Arc<dyn Fn(&std::path::Path) + Send + Sync>,
    /// This Mac's name as its device record has it, for Storage's offline-copy status.
    pub device_name: Arc<dyn Fn() -> String + Send + Sync>,
    pub notify: Option<Notify>,
    pub may_run_background: Option<MayRun>,
    /// Free space of the disk holding a folder (tests simulate small disks).
    pub free: FreeFn,
    /// How often progress is written (ms).
    pub every_ms: u64,
    /// Chunk size for re-imports.
    pub chunk_bytes: u64,
    /// The Overview's health numbers, cached by manifest version.
    pub(crate) health_cache: std::sync::Mutex<Option<(String, Value)>>,
    /// Stops and restarts the job runner and sync around a database rollback (None: nothing to stop, tests).
    pub hold_background: Option<HoldFn>,
    /// The migrations a rolled-back database is brought up to date with (None: the database can't be rolled back).
    pub migrations_dir: Option<PathBuf>,
    /// The database rollback in progress or last finished (rollback.rs).
    pub(crate) rollback: rollback::State,
    /// The team and its relay for cloud copies of backups (cloud_backup.rs; None: not in a team, most tests).
    pub cloud: Option<cloud_backup::CloudDeps>,
    /// The cloud copy being downloaded for a restore, or the last one (cloud_backup.rs).
    pub(crate) cloud_fetch: std::sync::Mutex<serde_json::Value>,
}

impl DataEnv {
    pub fn new(pg: Pg, dir: Host, data_dir: PathBuf) -> DataEnv {
        DataEnv {
            pg,
            dir,
            pg_dir: Some(data_dir.join("postgres")),
            data_dir,
            pg_tools: None,
            downloads_dir: None,
            reveal: Arc::new(reveal_in_finder),
            device_name: Arc::new(|| "This Mac".into()),
            notify: None,
            may_run_background: None,
            free: util::real_free(),
            every_ms: 500,
            chunk_bytes: 128 * 1024 * 1024,
            health_cache: std::sync::Mutex::new(None),
            hold_background: None,
            migrations_dir: None,
            rollback: rollback::State::default(),
            cloud: None,
            cloud_fetch: std::sync::Mutex::new(serde_json::Value::Null),
        }
    }
}

pub fn reveal_in_finder(p: &std::path::Path) {
    if cfg!(target_os = "macos") {
        let _ = std::process::Command::new("open").arg("-R").arg(p).spawn();
    }
}

/// The hourly housekeeping schedule (graphile crontab line).
pub const HOUSEKEEPING_CRON: &str = housekeeping::HOUSEKEEPING_CRON;

/// Lets directory_jobs hold Admin › Data's data_* kinds: the Directory's own kind check widened, whatever kinds it
/// lists now (installDataSql).
pub async fn install_data_sql(pg: &Pg) -> Result<(), Fail> {
    let def = pg
        .one(
            "select pg_get_constraintdef(oid) as d from pg_constraint where conrelid = 'public.directory_jobs'::regclass and conname = 'directory_jobs_kind_check'",
            vec![],
        )
        .await?
        .map(|r| pg::s(&r, "d"));
    let Some(def) = def.filter(|d| !d.is_empty()) else { return Ok(()) };
    if def.contains("data_") {
        return Ok(());
    }
    let expr = regex::Regex::new(r"(?i)^CHECK\s*").unwrap().replace(&def, "").to_string();
    pg.svc
        .exec(
            &format!(
                "alter table public.directory_jobs drop constraint directory_jobs_kind_check;
                 alter table public.directory_jobs add constraint directory_jobs_kind_check check ({expr} or kind ~ '^data_[a-z_]{{1,40}}$');"
            ),
            None,
        )
        .await?;
    Ok(())
}

/// Background work's rule for the weekly test restore (bgwork.rs, this Mac's Background work setting): it waits only
/// when background work is stopped (paused, too hot, battery under 10%), and otherwise goes at the setting's pace.
pub fn background_wait(decision: &crate::bgwork::Decision) -> Option<String> {
    (decision.speed == crate::bgwork::Speed::Stopped).then(|| format!("{}.", decision.why))
}

/// What openLocalData returned: the RPC names this answers, the job tasks by kind, and the crontab.
pub struct LocalData {
    pub rpc: Vec<&'static str>,
    pub tasks: HashMap<&'static str, TaskFn>,
    pub crontab: Vec<&'static str>,
}

/// Opens Admin › Data: the kind check widened, every task and RPC ready, and finished imports recorded every few
/// seconds (`sync_every_ms` 0: never on a timer, tests).
pub async fn open_local_data(env: Arc<DataEnv>, sync_every_ms: u64) -> Result<LocalData, Fail> {
    install_data_sql(&env.pg).await?;
    if sync_every_ms > 0 {
        let e = env.clone();
        tauri::async_runtime::spawn(async move {
            loop {
                tokio::time::sleep(std::time::Duration::from_millis(sync_every_ms)).await;
                let _ = runs::sync_runs(&e).await;
            }
        });
    }
    Ok(LocalData { rpc: rpc::NAMES.to_vec(), tasks: tasks(env), crontab: vec![HOUSEKEEPING_CRON] })
}

/// Every data_* task and data_housekeeping. Restores, test restores and compaction run under the heavy memory cap,
/// like an import; DuckDB's memory goes back afterwards.
pub fn tasks(env: Arc<DataEnv>) -> HashMap<&'static str, TaskFn> {
    let mut t: HashMap<&'static str, TaskFn> = HashMap::new();
    t.insert("data_reimport", imports::reimport_task(env.clone()));
    t.insert("data_reclean", imports::reclean_task(env.clone()));
    t.insert("data_trash", trash::trash_task(env.clone()));
    t.insert("data_restore", trash::restore_task(env.clone()));
    t.insert("data_empty_trash", trash::empty_trash_task(env.clone()));
    t.insert("data_backup", backups::backup_task(env.clone()));
    t.insert("data_backup_restore", heavy(env.clone(), backups::restore_task(env.clone())));
    t.insert("data_backup_test", heavy(env.clone(), backups::test_task(env.clone())));
    t.insert("data_export", exports::export_task(env.clone()));
    t.insert(dir_export::KIND, dir_export::export_task(env.clone()));
    t.insert("data_compact", heavy(env.clone(), storage::compact_task(env.clone())));
    t.insert("data_clear_temp", storage::clear_temp_task(env.clone()));
    t.insert("data_licence_remove", privacy::licence_remove_task(env.clone()));
    t.insert("data_retention", privacy::retention_task(env.clone()));
    t.insert(cloud_backup::KIND, cloud_backup::upload_task(env.clone()));
    let e = env.clone();
    t.insert(
        "data_housekeeping",
        Arc::new(move |_p: Value, _h: jobs::TaskHelpers| {
            let e = e.clone();
            Box::pin(async move { housekeeping::run_housekeeping(&e, util::now_ms()).await.map(|_| ()).map_err(|f| f.to_string()) })
        }),
    );
    // Each logs when it runs on the light lane beside a long job (directory/lanes.ts laneLogged).
    t.into_iter().map(|(k, f)| (k, lane_logged(env.clone(), k, f))).collect()
}

fn heavy(env: Arc<DataEnv>, task: TaskFn) -> TaskFn {
    Arc::new(move |p: Value, h: jobs::TaskHelpers| {
        let env = env.clone();
        let task = task.clone();
        Box::pin(async move {
            let _cap = env.dir.heavy().await;
            task(p, h).await
        })
    })
}

fn lane_logged(env: Arc<DataEnv>, kind: &'static str, task: TaskFn) -> TaskFn {
    Arc::new(move |p: Value, h: jobs::TaskHelpers| {
        let env = env.clone();
        let task = task.clone();
        Box::pin(async move {
            if h.queue.as_deref() == Some(jobs::LIGHT_QUEUE) {
                let id = p.get("directory_job_id").and_then(Value::as_str).unwrap_or("").to_string();
                if let Ok(rows) = env
                    .pg
                    .rows("select kind || ' ' || id::text as k from public.directory_jobs where status = 'running' and id::text is distinct from $1 order by started_at", vec![json!(id)])
                    .await
                {
                    if !rows.is_empty() {
                        let beside: Vec<String> = rows.iter().map(|r| pg::s(r, "k")).collect();
                        eprintln!("[directory] light job started beside a long one {}", json!({ "kind": kind, "job": id, "beside": beside }));
                    }
                }
            }
            task(p, h).await
        })
    })
}
