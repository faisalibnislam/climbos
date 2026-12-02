//! The Directory's jobs on the Rust job runner (index.ts's tasks table): directory_import, directory_delete,
//! directory_promote_extras and directory_company_import, each run with DuckDB's heavy cap and its memory given back
//! afterwards (`then_recycle`), and each logging when it runs on the light lane beside a long job (lanes.rs).
//!
//! The lanes' SQL is added to what runs every time the Directory opens, with the step that moves jobs queued before
//! the light lane existed onto it.

use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;

use serde_json::Value;

use climbos_directory::boost::{boost_log, step_time};
use climbos_directory::local::Duck;

use super::company_import::{make_company_import, CompanyImportDeps};
use super::delete_job::{make_delete, DeleteDeps};
use super::import::{make_import, ImportDeps};
use super::lanes::{lane_logged_all, lanes_sql};
use super::local::{add_local_sql, LocalDirectory};
use super::promote::make_promote_extras;
use super::types::{JobCtx, Task};

/// The job kinds Rust runs for the Directory (more come with the other parts of the port).
pub const KINDS: [&str; 4] = ["directory_import", "directory_delete", "directory_promote_extras", "directory_company_import"];

/// Heavy jobs get the larger memory cap (searches keep the everyday one); afterwards DuckDB closes once nothing else is
/// using it, so its memory goes back to the Mac. Each job's time and limits go to climbOS's log.
pub fn then_recycle(task: Task, kind: &str, duck: Duck) -> Task {
    let kind = kind.to_string();
    Arc::new(move |payload: &Value, ctx: &JobCtx| {
        let mut clock = step_time();
        let out = duck.heavy(|| task(payload, ctx));
        boost_log(&format!("[directory] {kind} {}: {}", if out.is_ok() { "finished" } else { "stopped" }, clock.done("ran", None)));
        duck.recycle();
        out
    })
}

/// The Directory's tasks by kind, for this Directory (uploads under <data>/storage).
pub fn tasks(dir: &LocalDirectory, data_dir: &Path) -> Vec<(String, Task)> {
    let duck = dir.duck.clone();
    let storage = data_dir.join("storage");
    let list: Vec<(String, Task)> = vec![
        ("directory_import".into(), make_import(ImportDeps::of(dir, &storage))),
        ("directory_delete".into(), make_delete(DeleteDeps::new(dir.pg.clone(), dir.store.clone(), dir.log.clone()))),
        // Kept job start and geo columns promoted into their fields, once (promote.rs).
        ("directory_promote_extras".into(), make_promote_extras(dir.pg.clone(), dir.model.clone(), std::time::Duration::from_millis(500))),
        // A company-only dataset (People Data Labs' free company dataset): download, unpack, read, build companies.
        (
            "directory_company_import".into(),
            make_company_import(CompanyImportDeps::new(dir.pg.clone(), dir.store.clone(), dir.model.clone(), dir.log.clone())),
        ),
    ];
    let recycled: Vec<(String, Task)> = list.into_iter().map(|(k, t)| (k.clone(), then_recycle(t, &k, duck.clone()))).collect();
    lane_logged_all(recycled, &dir.pg, &dir.log)
}

/// The runner's job as the Directory's tasks see it. The stop flag follows the runner's (the runner sets it when
/// climbOS closes or the job is cancelled).
pub fn job_ctx(job: &crate::api::jobs::Job) -> (JobCtx, tauri::async_runtime::JoinHandle<()>) {
    let abort = Arc::new(AtomicBool::new(job.abort.is_aborted()));
    let watch = {
        let (a, j) = (abort.clone(), job.abort.clone());
        tauri::async_runtime::spawn(async move {
            j.aborted().await;
            a.store(true, Ordering::SeqCst);
        })
    };
    let ctx = JobCtx { attempts: job.attempts.max(0) as u32, max_attempts: job.max_attempts.max(0) as u32, queue_name: job.queue.clone(), abort };
    (ctx, watch)
}

/// Adds the lanes' SQL (and the move of waiting jobs onto the light lane) to the Directory's open, and its job kinds to
/// the Rust job runner. Called once from routes.rs.
pub fn register(_r: &mut crate::api::Router) {
    add_local_sql(&format!("{}\nselect public.directory_reroute_light_jobs();\n", lanes_sql()));
    for kind in KINDS {
        crate::api::jobs::register_task(kind, move |job: crate::api::jobs::Job| async move {
            let (ctx, watch) = job_ctx(&job);
            let payload = job.payload.clone();
            let out = tauri::async_runtime::spawn_blocking(move || -> Result<(), String> {
                let data_dir = crate::api::ctx().ok_or("climbOS isn't ready yet.")?.data_dir.clone();
                let dir = LocalDirectory::get(&data_dir)?;
                let task = tasks(&dir, &data_dir).into_iter().find(|(k, _)| k == kind).map(|(_, t)| t).ok_or_else(|| format!("No task named {kind}"))?;
                task(&payload, &ctx)
            })
            .await;
            watch.abort();
            out.unwrap_or_else(|_| Err("The task stopped unexpectedly.".to_string()))
        });
    }
}
