//! Deleting a dataset in the Mac app (src/engine/directory/delete-job.ts, docs/Plan.md 10.14): a background job on
//! the local queue instead of rewriting the directory inside the request. The same rule as
//! public.admin_directory_delete_dataset(): people found only in the dataset go; people also in other datasets stay,
//! without it in their provenance. Steps, each resumable after climbOS quits:
//!   1. Counting people   how many go and how many stay
//!   2. Writing Parquet   the directory's next version without the dataset, then switch to it
//!   3. Finishing         the database's copies, the dataset row, its rejects file, the audit log
//!
//! Progress (stage, detail, percent, time left) goes to directory_jobs.progress about every 0.5 s.
//! A small delete runs on the light lane, beside a long job (lanes.rs): it waits for the long job's switch at the
//! Directory's lock, and before writing checks that the new version fits above the free-space floor, waiting (and
//! saying so) while it doesn't and another job is running, so it never pushes that job into the floor.

use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use serde_json::{json, Map, Value};

use climbos_directory::local::limits::{free_bytes, free_floor};
use climbos_directory::local::sql::{first_num, lit, run_with_progress};
use climbos_directory::local::store::{DirectoryStore, Totals};
use climbos_directory::local::DuckConn;

use super::import::{history_of, is_uuid, js_num, left, n0, Ticker};
use super::lanes::LIGHT_QUEUE;
use super::merged::ModelLog;
use super::pg::{Pg, PgError, Tx};
use super::types::{iso_now, short, size, JobCtx, Task};
use crate::db::Role;

pub const DELETE_STAGES: [&str; 3] = ["Counting people", "Writing Parquet", "Finishing"];

fn stage_of(phase: &str) -> &'static str {
    match phase {
        "count" => DELETE_STAGES[0],
        "write" => DELETE_STAGES[1],
        _ => DELETE_STAGES[2],
    }
}

/// Free space of the disk holding a folder.
pub type FreeBytes = Arc<dyn Fn(&Path) -> f64 + Send + Sync>;

/// What the delete job needs.
#[derive(Clone)]
pub struct DeleteDeps {
    pub pg: Pg,
    pub store: Arc<DirectoryStore>,
    pub log: ModelLog,
    pub every: Duration,
    /// Free space of the disk holding a folder (tests simulate a full disk).
    pub free_bytes: Option<FreeBytes>,
    /// How often a light delete waiting for disk space looks again (default 5 s).
    pub room_check: Duration,
}

impl DeleteDeps {
    pub fn new(pg: Pg, store: Arc<DirectoryStore>, log: ModelLog) -> DeleteDeps {
        DeleteDeps { pg, store, log, every: Duration::from_millis(500), free_bytes: None, room_check: Duration::from_secs(5) }
    }
}

/// The directory_delete task.
pub fn make_delete(deps: DeleteDeps) -> Task {
    Arc::new(move |payload: &Value, ctx: &JobCtx| run_delete(&deps, payload, ctx))
}

/// Queues the deletion of a dataset that has people (admin_directory_delete_dataset's last step), in the caller's
/// transaction as the checker: the job, its audit row and its dispatch. Returns the RPC's answer.
pub fn queue_delete(tx: &Tx, dataset_id: &str, name: &str) -> Result<Value, PgError> {
    let me = super::local::text(&tx.value("select public.require_platform_admin(true) as me", &[], "me")?);
    let job = super::local::text(&tx.value(
        "insert into public.directory_jobs (kind, dataset_id, requested_by, payload, progress)
           values ('directory_delete', $1, $2, $3::jsonb, $4::jsonb) returning id::text as id",
        &[
            json!(dataset_id),
            json!(me),
            json!(json!({ "dataset_id": dataset_id, "dataset_name": name }).to_string()),
            json!(json!({ "stage": "Waiting to start", "detail": format!("Deleting {name}"), "percent": 0 }).to_string()),
        ],
        "id",
    )?);
    tx.query(
        "select public.write_platform_audit(null, 'admin.directory_dataset_delete_started', 'directory_dataset', $1, $2::jsonb)",
        &[json!(dataset_id), json!(json!({ "job_id": job, "name": name }).to_string())],
    )?;
    tx.query("select public.dispatch_directory_job($1::uuid)", &[json!(job)])?;
    Ok(json!({ "file_path": null, "people_removed": 0, "people_kept": 0, "job_id": job, "queued": true }))
}

fn has_parquet(dir: &Path) -> bool {
    walkdir::WalkDir::new(dir).into_iter().flatten().any(|e| e.file_name().to_string_lossy().ends_with(".parquet"))
}

struct St {
    phase: String,
    recomputed: bool,
    removed: u64,
    kept: u64,
    history: Vec<String>,
    stage: String,
    detail: String,
    percent: f64,
}

impl St {
    fn snapshot(&self, with_checkpoint: bool) -> Value {
        let mut o = Map::new();
        o.insert("people_removed".into(), json!(self.removed));
        o.insert("people_kept".into(), json!(self.kept));
        o.insert("stage".into(), json!(self.stage));
        o.insert("detail".into(), json!(self.detail));
        o.insert("percent".into(), js_num(self.percent));
        o.insert("history".into(), json!(self.history));
        if with_checkpoint {
            o.insert("checkpoint".into(), json!({ "phase": self.phase, "recomputed": self.recomputed }));
        }
        o.insert("at".into(), json!(iso_now()));
        Value::Object(o)
    }

    fn stage(&mut self, phase: &str, detail: &str, percent: f64) {
        let name = stage_of(phase);
        if self.stage != name {
            if !self.history.contains(&self.stage) {
                self.history.push(self.stage.clone());
            }
            self.stage = name.into();
        }
        self.detail = detail.into();
        self.percent = ((percent * 10.0).round() / 10.0).clamp(0.0, 100.0);
    }
}

struct Run {
    pg: Pg,
    job_id: String,
    st: Mutex<St>,
    stopped: AtomicBool,
    abort: Arc<AtomicBool>,
    write: Mutex<()>,
}

#[derive(Debug)]
enum Fail {
    Stopped,
    Paused,
    Other(String),
}

impl From<String> for Fail {
    fn from(m: String) -> Self {
        Fail::Other(m)
    }
}
impl From<PgError> for Fail {
    fn from(e: PgError) -> Self {
        Fail::Other(e.message)
    }
}

impl Run {
    fn st(&self) -> std::sync::MutexGuard<'_, St> {
        self.st.lock().unwrap_or_else(|e| e.into_inner())
    }
    fn stage(&self, phase: &str, detail: &str, percent: f64) {
        self.st().stage(phase, detail, percent);
    }
    fn halted(&self) -> bool {
        self.stopped.load(Ordering::SeqCst) || self.abort.load(Ordering::SeqCst)
    }
    fn check(&self) -> Result<(), Fail> {
        if self.stopped.load(Ordering::SeqCst) {
            return Err(Fail::Stopped);
        }
        if self.abort.load(Ordering::SeqCst) {
            return Err(Fail::Paused);
        }
        Ok(())
    }
    fn save(&self) -> Result<(), PgError> {
        let _w = self.write.lock().unwrap_or_else(|e| e.into_inner());
        let snap = self.st().snapshot(true);
        let status = self.pg.value(
            "update public.directory_jobs set progress = $2::jsonb, updated_at = now() where id = $1 returning status",
            &[json!(self.job_id), json!(snap.to_string())],
            "status",
        )?;
        if status.as_str() != Some("running") {
            self.stopped.store(true, Ordering::SeqCst);
        }
        Ok(())
    }
    /// A progress bar for one statement: what, its percent and the time left.
    fn timer(&self, phase: &'static str, what: String, from: f64, span: f64) -> impl Fn(f64) + Sync + '_ {
        let t0 = Instant::now();
        move |pct: f64| {
            let remain = if pct > 3.0 { (t0.elapsed().as_millis() as f64 / pct) * (100.0 - pct) } else { f64::NAN };
            let parts: Vec<String> = [what.clone(), format!("{}%", pct.round() as i64), left(remain)].into_iter().filter(|s| !s.is_empty()).collect();
            self.stage(phase, &parts.join(" · "), from + (pct / 100.0) * span);
        }
    }
}

fn run_delete(d: &DeleteDeps, payload: &Value, ctx: &JobCtx) -> Result<(), String> {
    let Some(id) = payload.get("directory_job_id").and_then(Value::as_str).filter(|s| is_uuid(s)) else { return Ok(()) };
    let pg = &d.pg;
    let Some(job) = pg
        .query(
            "update public.directory_jobs set status = 'running', attempts = attempts + 1, started_at = coalesce(started_at, now()), updated_at = now()
          where id = $1 and kind = 'directory_delete' and status in ('queued', 'running')
          returning id::text as id, dataset_id::text as dataset_id, payload, progress, requested_by::text as requested_by",
            &[json!(id)],
        )
        .map_err(|e| e.message)?
        .into_iter()
        .next()
    else {
        return Ok(());
    };
    let job_id = super::local::text(&job["id"]);
    let dataset_id = job["payload"].get("dataset_id").and_then(Value::as_str).or(job["dataset_id"].as_str()).unwrap_or("").to_string();
    let name = job["payload"].get("dataset_name").and_then(Value::as_str).unwrap_or("the dataset").to_string();
    let requested_by = job["requested_by"].as_str().map(str::to_string);
    let prev = if job["progress"].is_object() { job["progress"].clone() } else { json!({}) };
    let cpv = prev.get("checkpoint");
    let phase = cpv.and_then(|c| c.get("phase")).and_then(Value::as_str).unwrap_or("count").to_string();
    let st = St {
        stage: stage_of(&phase).into(),
        recomputed: cpv.and_then(|c| c.get("recomputed")).and_then(Value::as_bool) == Some(true),
        phase,
        removed: n0(prev.get("people_removed")),
        kept: n0(prev.get("people_kept")),
        history: history_of(&prev),
        detail: "Starting".into(),
        percent: 0.0,
    };
    let run = Arc::new(Run { pg: pg.clone(), job_id: job_id.clone(), st: Mutex::new(st), stopped: AtomicBool::new(false), abort: ctx.abort.clone(), write: Mutex::new(()) });
    let mut ticker = {
        let r = run.clone();
        Ticker::start(d.every, move || {
            let _ = r.save();
        })
    };
    let mut new_dir: Option<String> = None;
    // Beside a long job: no DuckDB connection is held while waiting (for room or for the lock), so the long job's
    // DuckDB can still restart between its steps (relieve only does that with no connection open).
    let mut conn: Option<DuckConn> = None;
    let light = ctx.queue_name.as_deref() == Some(LIGHT_QUEUE);
    let out = delete_body(d, &run, &job_id, &dataset_id, &name, requested_by.as_deref(), light, &mut conn, &mut new_dir, &mut ticker);
    ticker.stop();
    drop(conn);
    match out {
        Ok(()) => Ok(()),
        Err(e) => {
            if let Some(dir) = &new_dir {
                let _ = std::fs::remove_dir_all(d.store.root.join(dir));
            }
            let message = match &e {
                Fail::Stopped => "Stopped by staff.".to_string(),
                Fail::Paused => "climbOS is closing.".to_string(),
                Fail::Other(m) => m.clone(),
            };
            if matches!(e, Fail::Stopped) || (run.stopped.load(Ordering::SeqCst) && message.to_lowercase().contains("interrupt")) {
                return Ok(());
            }
            if matches!(e, Fail::Paused) || ctx.aborted() {
                let snap = {
                    let mut st = run.st();
                    st.stage = "Paused".into();
                    st.detail = "climbOS closed. The deletion carries on when climbOS opens again.".into();
                    st.snapshot(true)
                };
                let _ = pg.execute("update public.directory_jobs set status = 'queued', progress = $2::jsonb, updated_at = now() where id = $1 and status = 'running'", &[json!(job_id), json!(snap.to_string())]);
                return Err("Paused while climbOS closes; it carries on at the next launch.".into());
            }
            let fin = ctx.attempts >= ctx.max_attempts;
            (d.log)("warn", "directory dataset delete failed", &json!({ "job": job_id, "final": fin, "error": message }));
            let snap = run.st().snapshot(true);
            let _ = pg.execute(
                "update public.directory_jobs set status = $2, error = left($3, 1000), progress = $4::jsonb,
           finished_at = case when $2 = 'failed' then now() end, updated_at = now() where id = $1 and status = 'running'",
                &[json!(job_id), json!(if fin { "failed" } else { "queued" }), json!(message), json!(snap.to_string())],
            );
            if fin {
                Ok(())
            } else {
                Err(message)
            }
        }
    }
}

#[allow(clippy::too_many_arguments)]
fn delete_body(
    d: &DeleteDeps,
    run: &Run,
    job_id: &str,
    dataset_id: &str,
    name: &str,
    requested_by: Option<&str>,
    light: bool,
    conn: &mut Option<DuckConn>,
    new_dir: &mut Option<String>,
    ticker: &mut Ticker,
) -> Result<(), Fail> {
    let store = &d.store;
    let pg = &d.pg;
    let every = d.every;
    let halt = || run.halted();
    let free = |dir: &Path| d.free_bytes.as_ref().map(|f| f(dir)).unwrap_or_else(|| free_bytes(dir));
    let ds = lit(dataset_id);
    let open = |conn: &mut Option<DuckConn>| -> Result<(), Fail> {
        if conn.is_none() {
            *conn = Some(store.duck.connect()?);
        }
        Ok(())
    };

    // ---------------------------------------------------------------- 1. count
    if run.st().phase == "count" {
        open(conn)?;
        let c = conn.as_ref().unwrap();
        let people = short(store.manifest().totals.people as f64);
        let on_count = run.timer("count", format!("Checking {people} people for {name}"), 0.0, 10.0);
        on_count(0.0);
        run_with_progress(
            c,
            &format!(
                "create or replace temp table del_counts as select count(*) filter (where dataset_ids = [{ds}]) as removed,
             count(*) filter (where list_contains(dataset_ids, {ds}) and dataset_ids <> [{ds}]) as kept from {}",
                store.people_sql()
            ),
            &|q| on_count(q.percent.unwrap_or(0.0)),
            every,
            Some(&halt),
        )?;
        run.check()?;
        let n = c.rows("select removed, kept from del_counts", &[])?;
        {
            let mut st = run.st();
            st.removed = first_num(&n, "removed") as u64;
            st.kept = first_num(&n, "kept") as u64;
            let line = format!("{} people to remove, {} also in other datasets", short(st.removed as f64), short(st.kept as f64));
            st.history.push(line);
            st.phase = if st.removed > 0 || st.kept > 0 { "write".into() } else { "finish".into() };
        }
        run.save()?;
    }

    // ---------------------------------------------------------------- 2. write
    {
        let mut st = run.st();
        if st.phase == "write" && store.manifest().applied_jobs.iter().any(|j| j == job_id) {
            st.phase = "finish".into();
        }
    }
    if run.st().phase == "write" {
        if light {
            *conn = None;
            // Light lane: waits until the new version fits above the floor, or until no other job is running.
            loop {
                // The new version, its sort and its spill files (a few times a country's share): half again the Directory.
                let need = (store.manifest().bytes as f64 * 1.5).ceil() + 1e9;
                let have = free(&store.root) - free_floor();
                if have >= need {
                    break;
                }
                let others = pg.value("select count(*)::integer as n from public.directory_jobs where status = 'running' and id <> $1", &[json!(job_id)], "n")?.as_i64().unwrap_or(0);
                // Nothing to wait for: as before, DuckDB's watchdog keeps the floor and stops the write if it gets there.
                if others == 0 {
                    break;
                }
                run.stage(
                    "write",
                    &format!(
                        "Waiting for disk space: writing the directory again needs about {} beyond the last {} climbOS keeps free, and {} is there. It carries on when the other job finishes or frees space.",
                        size(need),
                        size(free_floor()),
                        size(have.max(0.0))
                    ),
                    10.0,
                );
                run.save()?;
                run.check()?;
                std::thread::sleep(d.room_check);
                run.check()?;
            }
        }
        run.stage("write", if store.locked() { "Waiting for another change to the directory to finish" } else { "Starting" }, 10.0);
        store.with_lock(|| -> Result<(), Fail> {
            // Staff may have stopped it while it waited for the lock.
            run.save()?;
            run.check()?;
            open(conn)?;
            let c = conn.as_ref().unwrap();
            c.run("set preserve_insertion_order = false")?;
            let m = store.manifest();
            let removed = run.st().removed;
            let keep = short((m.totals.people as f64 - removed as f64).max(0.0));
            let dir = store.next_version_dir();
            *new_dir = Some(dir.clone());
            let on_write = run.timer("write", format!("Writing {keep} people without {name}"), 10.0, 60.0);
            on_write(0.0);
            let t1 = Instant::now();
            store.write_version(
                c,
                &format!(
                    "(select * replace (list_filter(dataset_ids, x -> x <> {ds}) as dataset_ids,
                case when list_contains(dataset_ids, {ds}) then now()::timestamp else updated_at end as updated_at)
              from {} where dataset_ids <> [{ds}])",
                    store.people_sql()
                ),
                &dir,
                &mut |sql| run_with_progress(c, sql, &|q| on_write(q.percent.unwrap_or(0.0)), every, Some(&halt)),
                &mut |done, total| {
                    let remain = (t1.elapsed().as_millis() as f64 / done as f64) * (total - done) as f64;
                    let parts: Vec<String> = [format!("Sorting {keep} people by id: file {done} of {total}"), left(remain)].into_iter().filter(|s| !s.is_empty()).collect();
                    run.stage("write", &parts.join(" · "), 70.0 + (done as f64 / total as f64) * 20.0);
                },
            )?;
            run.save()?;
            run.check()?;
            run.stage("write", "Switching searches to the new version", 92.0);
            let jid = job_id.to_string();
            let push = move |a: &mut Vec<String>| {
                a.push(jid);
                let n = a.len();
                if n > 50 {
                    a.drain(..n - 50);
                }
            };
            if has_parquet(&store.root.join(&dir)) {
                store.switch_to(c, &dir, move |m| push(&mut m.applied_jobs))?;
            } else {
                // Nobody is left: the directory becomes empty.
                let old = store.manifest().people;
                store.save_manifest(|m| {
                    m.version += 1;
                    m.people = None;
                    m.totals = Totals::default();
                    m.bytes = 0;
                    push(&mut m.applied_jobs);
                })?;
                let _ = std::fs::remove_dir_all(store.root.join(&dir));
                if let Some(o) = old {
                    let _ = std::fs::remove_dir_all(store.root.join(o));
                }
            }
            *new_dir = None;
            if !store.manifest().pending_erase.is_empty() {
                store.purge_erased()?;
            }
            Ok(())
        })?;
        {
            let mut st = run.st();
            st.history.push(format!("Wrote the directory ({})", size(store.manifest().bytes as f64)));
            st.phase = "finish".into();
        }
        run.save()?;
    }

    // ---------------------------------------------------------------- 3. finish
    let hook = store.on_dataset_deleted.lock().unwrap().clone();
    let recomputed = run.st().recomputed;
    if let (Some(hook), false) = (hook, recomputed) {
        // Merged people who had a value from this dataset get it again from their other sources (merged.rs).
        run.stage("finish", if store.locked() { "Waiting for another change to the directory to finish" } else { "Recomputing merged records that had values from this dataset" }, 93.0);
        *conn = None;
        store.with_lock(|| hook(dataset_id))?;
        run.st().recomputed = true;
        run.save()?;
    }
    run.stage("finish", "Removing the dataset", 96.0);
    let (removed, kept) = {
        let st = run.st();
        (st.removed, st.kept)
    };
    let claims = match requested_by {
        Some(s) => json!({ "sub": s }),
        None => json!({}),
    };
    pg.as_role(Role::ServiceRole, &claims, |tx| -> Result<(), PgError> {
        // The job keeps its row (and its result) when the dataset goes.
        tx.execute("update public.directory_jobs set dataset_id = null, updated_at = now() where id = $1", &[json!(job_id)])?;
        // People copied into the database when added to leads follow the same rule.
        tx.execute("delete from public.directory_people p where p.dataset_ids = array[$1::uuid]", &[json!(dataset_id)])?;
        tx.execute("update public.directory_people p set dataset_ids = array_remove(p.dataset_ids, $1::uuid), updated_at = now() where $1::uuid = any (p.dataset_ids)", &[json!(dataset_id)])?;
        tx.execute("delete from public.directory_datasets where id = $1", &[json!(dataset_id)])?;
        tx.query(
            "select public.write_platform_audit(null, 'admin.directory_dataset_deleted', 'directory_dataset', $1, $2::jsonb)",
            &[json!(dataset_id), json!(json!({ "name": name, "people_removed": removed, "people_kept": kept, "job_id": job_id }).to_string())],
        )?;
        Ok(())
    })?;
    let _ = std::fs::remove_file(store.root.join("rejects").join(format!("{dataset_id}.csv")));
    ticker.stop();
    let fin = {
        let mut st = run.st();
        if !st.history.iter().any(|h| h == DELETE_STAGES[2]) {
            st.history.push(DELETE_STAGES[2].into());
        }
        st.stage = "Done".into();
        st.detail = format!("{} people removed, {} also in other datasets kept", short(removed as f64), short(kept as f64));
        st.percent = 100.0;
        st.snapshot(false)
    };
    pg.execute(
        "update public.directory_jobs set status = 'done', result = $2::jsonb, progress = $2::jsonb, error = null, finished_at = now(), updated_at = now()
          where id = $1 and status = 'running'",
        &[json!(job_id), json!(fin.to_string())],
    )?;
    (d.log)("info", "directory dataset deleted", &json!({ "job": job_id, "dataset": dataset_id, "people_removed": removed, "people_kept": kept }));
    Ok(())
}
