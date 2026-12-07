//! "Put everything back to this backup" (the owner's decision 2026-12-03, "Yes, Owner only"): the whole workspace
//! database back to a backup's pg_dump. Only the team's Owner can see or run it, checked here, not just hidden.
//!
//! What goes back and what stays as it is now:
//! - Everything in the database goes back to the backup's moment: leads and contacts, workspaces, outreach state,
//!   settings, every feature's records. The job queue is cleared (nothing that already ran runs again; scheduled
//!   work queues itself again), Directory jobs that were waiting or running are marked stopped, and campaigns that
//!   were sending are paused so no one is emailed twice; the Owner resumes them.
//! - These stay exactly as they are now: the team (who's on it and their roles, sign-ins, the team's Macs), the
//!   audit log, every suppression and erasure (an opt-out or an erased person is never undone), the Directory (its
//!   files and its tables in the database: it has its own whole-directory restore), and sync's own bookkeeping.
//!
//! Team sync: sync is per row, newest change wins (sync/store.rs). A plain restore would be undone by the next
//! round, because teammates' Macs hold newer versions of every row changed since. So the rollback is written as
//! new changes: every synced row that differs from what this Mac had just before is sent as a new upsert (or a
//! delete for a row the backup didn't have), stamped now, so it wins on every Mac. Teammates receive it on their
//! next round, over the local network or the relay; a Mac that's offline gets it when it reconnects, and an edit
//! it made offline before then survives only where the rollback didn't touch the same row.
//!
//! How (all as the cluster owner, with the job runner and sync stopped):
//! 1. a safety backup: a pg_dump of the database now, so the rollback can itself be undone (listed beside the
//!    backups; the last three are kept);
//! 2. what stays is set aside in a scratch schema (rows as JSON, so nothing depends on types that go), with a
//!    fingerprint of every synced row;
//! 3. one transaction drops every schema and loads the backup's dump (pg_restore into psql): all or nothing;
//! 4. the migrations not in the backup run, so an older backup comes up to date;
//! 5. what stays is put back, then the job queue and campaigns are settled and the differences are stamped for
//!    the team; the scratch schema goes, an audit entry is written (no email), jobs and sync start again.
//!
//! A failure after step 3 puts the safety backup back the same way and says why.

use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use serde::Serialize;
use serde_json::{json, Value};

use super::backup_files::{hash_quiet, mac_backup_root, read_snapshot_files};
use super::backups::{backup_root, read_backup};
use super::jobs::{audit, Fail};
use super::permissions::require_data_manager;
use super::pgdump::{stderr_line, PgTools, DUMP_FILE};
use super::rpc::Caller;
use super::util::{dir_bytes, free_floor, now_iso, now_ms, read_json, rm_rf, size, write_json_pretty};
use super::DataEnv;

/// The calls (answered by routes.rs with the shared environment, since a rollback outlives its call).
pub const NAMES: [&str; 3] = ["climbos_data_rollback_preview", "climbos_data_rollback", "climbos_data_rollback_status"];

/// The scratch schema what stays is set aside in (not in any dump, so a restore leaves it alone).
const SIDE: &str = "climbos_rollback";
/// Safety backups kept.
const KEEP_SAFETY: usize = 3;
/// What the job and campaign fix-ups write.
const STOPPED: &str = "Stopped: the database was put back to a backup.";

/// Tables in the public schema that stay as they are now (besides every directory_* and data_* table).
const KEEP_PUBLIC: [&str; 6] = ["team_members", "team_invites", "profiles", "suppressions", "outreach_platform_suppressions", "audit_log"];

// ---------------------------------------------------------------- progress

/// What the page shows: the stage, what's happening, what's slow, the bar.
#[derive(Debug, Clone, Default, Serialize)]
pub struct Status {
    pub running: bool,
    /// Some(true) done, Some(false) failed, None while running.
    pub ok: Option<bool>,
    pub backup_id: String,
    pub backup_created_at: String,
    pub stage: String,
    pub detail: String,
    /// What makes this stage slow, when it is.
    pub slow: Option<String>,
    pub percent: f64,
    pub history: Vec<String>,
    pub started_at: i64,
    pub stage_started_at: i64,
    pub finished_at: Option<i64>,
    pub message: Option<String>,
    /// The safety backup taken before this rollback (to undo it).
    pub safety_id: Option<String>,
}

/// The rollback in progress or last finished, per data folder.
#[derive(Default)]
pub struct State(Arc<Mutex<Option<Status>>>);

#[derive(Clone)]
struct Progress(Arc<Mutex<Option<Status>>>);

impl Progress {
    fn stage(&self, stage: &str, detail: &str, percent: f64, slow: Option<&str>) {
        let mut g = self.0.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(s) = g.as_mut() {
            if s.stage != stage {
                if !s.stage.is_empty() {
                    s.history.push(s.stage.clone());
                }
                s.stage = stage.to_string();
                s.stage_started_at = now_ms();
            }
            s.detail = detail.to_string();
            s.slow = slow.map(str::to_string);
            s.percent = percent.clamp(0.0, 100.0);
        }
    }
    fn detail(&self, detail: &str, percent: f64) {
        let mut g = self.0.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(s) = g.as_mut() {
            s.detail = detail.to_string();
            s.percent = percent.clamp(0.0, 100.0);
        }
    }
    fn set_safety(&self, id: &str) {
        if let Some(s) = self.0.lock().unwrap_or_else(|e| e.into_inner()).as_mut() {
            s.safety_id = Some(id.to_string());
        }
    }
    fn finish(&self, ok: bool, message: &str) {
        let mut g = self.0.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(s) = g.as_mut() {
            if !s.stage.is_empty() && ok {
                s.history.push(s.stage.clone());
            }
            s.running = false;
            s.ok = Some(ok);
            s.finished_at = Some(now_ms());
            s.message = Some(message.to_string());
            s.slow = None;
            if ok {
                s.stage = "Done".into();
                s.detail = String::new();
                s.percent = 100.0;
            }
        }
    }
}

pub fn status(env: &DataEnv) -> Option<Status> {
    env.rollback.0.lock().unwrap_or_else(|e| e.into_inner()).clone()
}

// ---------------------------------------------------------------- what to roll back to

/// A backup (by its snapshot id) or a safety backup taken before an earlier rollback.
#[derive(Debug, Clone)]
pub enum Source {
    Backup(String),
    Safety(String),
    /// A cloud copy fetched and decrypted on this Mac (cloud_backup.rs), by its day.
    Cloud(String),
}

impl Source {
    fn from_args(a: &serde_json::Map<String, Value>) -> Result<Source, Fail> {
        let get = |k: &str| a.get(k).and_then(Value::as_str).map(str::trim).filter(|x| !x.is_empty()).map(|x| x.chars().take(40).collect::<String>());
        match (get("backup_id"), get("safety_id")) {
            (Some(b), _) => Ok(Source::Backup(b)),
            (None, Some(s)) => Ok(Source::Safety(s)),
            (None, None) if get("cloud_id").is_some() => Ok(Source::Cloud(get("cloud_id").unwrap_or_default())),
            _ => Err(Fail::bad("Choose a backup.")),
        }
    }
}

#[derive(Debug, Clone)]
struct Resolved {
    id: String,
    kind: &'static str,
    created_at: String,
    file: PathBuf,
    sha256: Option<String>,
}

pub fn safety_root(data_dir: &Path) -> PathBuf {
    mac_backup_root(data_dir).join("database-safety")
}

fn safety_id_ok(id: &str) -> bool {
    (10..=40).contains(&id.len()) && id.chars().all(|c| c.is_ascii_digit() || c == 'T' || c == 'Z' || c == '-')
}

/// The safety backups on this Mac, newest first.
pub fn list_safety(data_dir: &Path) -> Vec<Value> {
    let root = safety_root(data_dir);
    let mut out: Vec<Value> = std::fs::read_dir(&root)
        .into_iter()
        .flatten()
        .flatten()
        .filter_map(|e| {
            let id = e.file_name().to_string_lossy().to_string();
            if !safety_id_ok(&id) || !root.join(&id).join(DUMP_FILE).is_file() {
                return None;
            }
            read_json(&root.join(&id).join("safety.json"))
        })
        .collect();
    out.sort_by(|a, b| b["created_at"].as_str().unwrap_or("").cmp(a["created_at"].as_str().unwrap_or("")));
    out
}

fn resolve(env: &DataEnv, src: &Source) -> Result<Resolved, Fail> {
    match src {
        Source::Backup(id) => {
            let b = read_backup(&env.data_dir, id, &env.dir.root()).ok_or_else(|| Fail::not_found("That backup isn't on this Mac or its working space drive any more (is the drive plugged in?)."))?;
            let root = backup_root(&b);
            let entry = read_snapshot_files(&root, id).and_then(|f| f.pg_dump);
            let file = root.join(id).join("db").join(DUMP_FILE);
            let Some(entry) = entry.filter(|_| file.is_file()) else {
                return Err(Fail::bad("This backup has no copy of the database (it was taken before climbOS 1.5), so the database can't be put back from it."));
            };
            Ok(Resolved { id: id.clone(), kind: "backup", created_at: b["created_at"].as_str().unwrap_or("").to_string(), file, sha256: Some(entry.sha256) })
        }
        Source::Safety(id) => {
            let s = list_safety(&env.data_dir).into_iter().find(|x| x["id"] == id.as_str()).ok_or_else(|| Fail::not_found("That safety backup isn't on this Mac any more."))?;
            Ok(Resolved {
                id: id.clone(),
                kind: "safety",
                created_at: s["created_at"].as_str().unwrap_or("").to_string(),
                file: safety_root(&env.data_dir).join(id).join(DUMP_FILE),
                sha256: s["sha256"].as_str().map(str::to_string),
            })
        }
        Source::Cloud(id) => {
            let (file, meta) = super::cloud_backup::fetched(&env.data_dir, id).ok_or_else(|| Fail::not_found("That cloud copy isn't downloaded on this Mac any more: download it again."))?;
            Ok(Resolved { id: id.clone(), kind: "cloud", created_at: meta["created_at"].as_str().unwrap_or("").to_string(), file, sha256: meta["sha256"].as_str().map(str::to_string) })
        }
    }
}

fn tools(env: &DataEnv) -> Result<(PgTools, PathBuf), Fail> {
    match (&env.pg_tools, &env.migrations_dir) {
        (Some(t), Some(m)) => Ok((t.clone(), m.clone())),
        _ => Err(Fail::bad("This Mac can't put the database back: climbOS's database tools aren't here.")),
    }
}

// ---------------------------------------------------------------- the calls

/// climbos_data_rollback_preview, climbos_data_rollback (starts it in the background) and climbos_data_rollback_status:
/// the Owner only.
pub async fn call(env: &Arc<DataEnv>, name: &str, args: Value, caller: &Caller) -> Result<Value, Fail> {
    let a = args.as_object().cloned().unwrap_or_default();
    match name {
        "climbos_data_rollback_status" => {
            require_data_manager(&env.pg, caller, true).await?;
            Ok(json!({ "status": status(env), "safety": list_safety(&env.data_dir) }))
        }
        "climbos_data_rollback_preview" => {
            require_data_manager(&env.pg, caller, true).await?;
            let r = resolve(env, &Source::from_args(&a)?)?;
            preview(env, &r).await
        }
        "climbos_data_rollback" => {
            if a.get("confirm").and_then(Value::as_str).map(str::trim) != Some("RESTORE") {
                // Checked after the role, so a refusal says who may do it first.
                require_data_manager(&env.pg, caller, true).await?;
                return Err(Fail::bad("Type RESTORE to confirm."));
            }
            let (me, r) = begin(env, caller, &Source::from_args(&a)?).await?;
            let e = env.clone();
            tauri::async_runtime::spawn(async move {
                let _ = execute(&e, &me, &r).await;
            });
            Ok(json!({ "started": true, "status": status(env) }))
        }
        _ => Err(Fail::not_found("No such call.")),
    }
}

/// What the confirmation states: the backup, the team's other Macs and that sync is on.
async fn preview(env: &DataEnv, r: &Resolved) -> Result<Value, Fail> {
    let team = env
        .pg
        .one(
            "select to_regclass('climbos_team.devices') is not null as on,
                    case when to_regclass('climbos_team.devices') is null then 0 else (select count(*) from climbos_team.devices)::int end as macs",
            vec![],
        )
        .await?
        .unwrap_or_default();
    let macs = team.get("macs").and_then(Value::as_i64).unwrap_or(0);
    Ok(json!({
        "backup": { "id": r.id, "kind": r.kind, "created_at": r.created_at, "bytes": std::fs::metadata(&r.file).map(|m| m.len()).unwrap_or(0) },
        "team_macs": macs,
        "other_macs": (macs - 1).max(0),
        "database_bytes": env.pg_dir.as_deref().map(dir_bytes).unwrap_or(0),
    }))
}

/// Checks the caller and the backup and marks the rollback as started; the caller's id and what to load.
async fn begin(env: &DataEnv, caller: &Caller, src: &Source) -> Result<(String, Resolved), Fail> {
    let (me, _) = require_data_manager(&env.pg, caller, true).await?;
    tools(env)?;
    let r = resolve(env, src)?;
    let mut g = env.rollback.0.lock().unwrap_or_else(|e| e.into_inner());
    if g.as_ref().is_some_and(|s| s.running) {
        return Err(Fail::bad("The database is already being put back. Wait for it to finish."));
    }
    let t = now_ms();
    *g = Some(Status {
        running: true,
        backup_id: r.id.clone(),
        backup_created_at: r.created_at.clone(),
        stage: "Starting".into(),
        started_at: t,
        stage_started_at: t,
        ..Default::default()
    });
    Ok((me, r))
}

/// Runs a whole rollback now (what climbos_data_rollback starts in the background); its result line.
pub async fn run(env: &DataEnv, caller: &Caller, src: Source) -> Result<String, Fail> {
    let (me, r) = begin(env, caller, &src).await?;
    execute(env, &me, &r).await
}

/// Waits for a rollback started by the call to finish (tests).
#[cfg(test)]
pub async fn wait_done(env: &DataEnv) -> Status {
    loop {
        if let Some(s) = status(env).filter(|s| !s.running) {
            return s;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
}

// ---------------------------------------------------------------- the work

async fn hold(env: &DataEnv, on: bool) {
    if let Some(h) = &env.hold_background {
        h(on).await;
    }
}

async fn execute(env: &DataEnv, me: &str, r: &Resolved) -> Result<String, Fail> {
    let p = Progress(env.rollback.0.clone());
    p.stage("Stopping background work", "Waiting for running jobs and a sync round to stop", 2.0, None);
    hold(env, true).await;
    let out = work(env, me, r, &p).await;
    hold(env, false).await;
    match out {
        Ok(msg) => {
            p.finish(true, &msg);
            Ok(msg)
        }
        Err(f) => {
            let msg = f.message().to_string();
            p.finish(false, &msg);
            let _ = audit(&env.pg, Some(me), "admin.data_database_rollback_failed", "data_backup", Some(&r.id), json!({ "kind": r.kind, "error": msg })).await;
            Err(f)
        }
    }
}

async fn owner(t: &PgTools) -> Result<tokio_postgres::Client, Fail> {
    crate::postgres::owner_client(&t.socket, &t.database).await.map_err(Fail::Other)
}

fn db(e: tokio_postgres::Error) -> Fail {
    Fail::from(crate::db::DbError::from(e))
}

fn q(id: &str) -> String {
    format!("\"{}\"", id.replace('"', "\"\""))
}

fn lit(s: &str) -> String {
    format!("'{}'", s.replace('\'', "''"))
}

async fn work(env: &DataEnv, me: &str, r: &Resolved, p: &Progress) -> Result<String, Fail> {
    let (tools, migrations) = tools(env)?;
    let when = r.created_at.chars().take(16).collect::<String>().replace('T', " ");

    // ------------------------------------------------------------ checks
    if let Some(want) = &r.sha256 {
        p.stage("Checking the backup", "Its database copy against its checksum", 3.0, None);
        let f = r.file.clone();
        let got = tokio::task::spawn_blocking(move || hash_quiet(&f)).await.map_err(|e| Fail::Other(e.to_string()))??;
        if &got != want {
            return Err(Fail::Permanent("The backup's database copy doesn't match its checksum: the backup is damaged, so nothing was changed.".into()));
        }
    }
    let db_bytes = env.pg_dir.as_deref().map(dir_bytes).unwrap_or(0) as f64;
    let floor = free_floor();
    let free = (env.free)(&env.data_dir);
    // The safety dump (about a quarter of the database), the scratch copies and the reload's churn.
    let need = db_bytes * 0.75;
    if free - need < floor {
        return Err(Fail::Permanent(format!(
            "Putting the database back needs about {} free on this Mac, which has {} free and keeps its last {} free. Free up space, then try again. Nothing was changed.",
            size(need.max(1.0)),
            size(free.max(0.0)),
            size(floor)
        )));
    }

    // ------------------------------------------------------------ 1. the safety backup
    let safety_id = now_iso().replace([':', '.'], "-");
    let sdir = safety_root(&env.data_dir).join(&safety_id);
    let sfile = sdir.join(DUMP_FILE);
    p.stage("Taking a safety backup", "A copy of the database as it is now, so this can be undone", 5.0, Some("Copying every table: about a minute per GB"));
    let estimate = (db_bytes / 4.0).max(1.0);
    let (bytes, sha) = {
        let (t, f, p2) = (tools.clone(), sfile.clone(), p.clone());
        tokio::task::spawn_blocking(move || dump_with_progress(&t, &f, &|n| p2.detail(&format!("{} written", size(n as f64)), 5.0 + (n as f64 / estimate).min(1.0) * 20.0)))
            .await
            .map_err(|e| Fail::Other(e.to_string()))??
    };
    write_json_pretty(
        &sdir.join("safety.json"),
        &json!({ "id": safety_id, "created_at": now_iso(), "by": me, "bytes": bytes, "sha256": sha, "before": { "id": r.id, "kind": r.kind, "created_at": r.created_at } }),
    )?;
    p.set_safety(&safety_id);
    prune_safety(&env.data_dir, &safety_id);

    // ------------------------------------------------------------ 2. what stays, set aside
    p.stage("Setting aside what stays as it is", "The team, the audit log, suppressions, erasures, the Directory and sync's records", 27.0, None);
    let c = owner(&tools).await?;
    let aside = set_aside(&c).await;
    let kept = match aside {
        Ok(k) => k,
        Err(f) => {
            let _ = c.batch_execute(&format!("drop schema if exists {SIDE} cascade")).await;
            return Err(Fail::Permanent(format!("Couldn't set aside what stays as it is, so nothing was changed: {}", f.message())));
        }
    };
    drop(c);

    // ------------------------------------------------------------ 3. the backup's database
    p.stage("Putting the database back", &format!("Loading the backup of {when}"), 35.0, Some("Loading every table and rebuilding its indexes: about a minute per GB"));
    let dump_size = std::fs::metadata(&r.file).map(|m| m.len()).unwrap_or(1).max(1) as f64;
    let loaded = {
        let (t, f, p2) = (tools.clone(), r.file.clone(), p.clone());
        tokio::task::spawn_blocking(move || replace_database(&t, &f, &|n| p2.detail(&format!("{} loaded", size(n as f64)), 35.0 + (n as f64 / (dump_size * 5.0)).min(1.0) * 34.0)))
            .await
            .map_err(|e| Fail::Other(e.to_string()))?
    };
    if let Err(f) = loaded {
        let c = owner(&tools).await?;
        let _ = c.batch_execute(&format!("drop schema if exists {SIDE} cascade")).await;
        let why = if f.message().contains("out of shared memory") {
            "the database needs climbOS to be opened again once first (quit and open climbOS, then try again)".to_string()
        } else {
            f.message().to_string()
        };
        return Err(Fail::Permanent(format!("Loading the backup failed, so the database was left as it was: {why}")));
    }

    // ------------------------------------------------------------ 4.–5. up to date, what stays back, the team told
    match finish(env, &tools, &migrations, &kept, p).await {
        Ok(done) => {
            let c = owner(&tools).await?;
            c.batch_execute(&format!("drop schema if exists {SIDE} cascade")).await.map_err(db)?;
            drop(c);
            p.stage("Finishing", "Writing the audit entry", 98.0, None);
            audit(
                &env.pg,
                Some(me),
                "admin.data_database_rolled_back",
                "data_backup",
                Some(&r.id),
                json!({ "kind": r.kind, "backup_created_at": r.created_at, "safety_id": safety_id, "jobs_cleared": done.jobs, "campaigns_paused": done.paused, "changes_for_team": done.changes, "migrations": done.migrations }),
            )
            .await?;
            let parts = [
                format!("The database is back to the backup of {when}."),
                if done.migrations > 0 { format!("{} update{} since then applied.", done.migrations, if done.migrations == 1 { "" } else { "s" }) } else { String::new() },
                if done.paused > 0 { format!("{} sending campaign{} paused so no one is emailed twice: resume when you've checked.", done.paused, if done.paused == 1 { "" } else { "s" }) } else { String::new() },
                if done.jobs > 0 { format!("{} queued job{} cleared.", done.jobs, if done.jobs == 1 { "" } else { "s" }) } else { String::new() },
                if done.sync { format!("{} change{} on their way to your teammates' Macs.", done.changes, if done.changes == 1 { " is" } else { "s are" }) } else { String::new() },
                "The team, suppressions, erasures and the Directory stayed as they were. A safety backup of before is listed to undo this.".into(),
            ];
            Ok(parts.into_iter().filter(|x| !x.is_empty()).collect::<Vec<_>>().join(" "))
        }
        Err(f) => {
            p.stage("Putting the safety backup back", "Something failed, so the database goes back to how it was before", 90.0, Some("Loading every table again"));
            let back = {
                let (t, f2, p2) = (tools.clone(), sfile.clone(), p.clone());
                let est = (bytes as f64 * 5.0).max(1.0);
                tokio::task::spawn_blocking(move || replace_database(&t, &f2, &|n| p2.detail(&format!("{} loaded", size(n as f64)), 90.0 + (n as f64 / est).min(1.0) * 8.0))).await.map_err(|e| Fail::Other(e.to_string()))?
            };
            if let Ok(c) = owner(&tools).await {
                let _ = c.batch_execute(&format!("drop schema if exists {SIDE} cascade")).await;
            }
            match back {
                Ok(()) => Err(Fail::Permanent(format!("Putting the database back failed, so it was put back as it was before: {}", f.message()))),
                Err(e2) => Err(Fail::Permanent(format!(
                    "Putting the database back failed ({}), and so did putting the safety backup back ({}). The safety backup is at {}; don't use climbOS until it's restored.",
                    f.message(),
                    e2.message(),
                    sfile.display()
                ))),
            }
        }
    }
}

struct Done {
    migrations: usize,
    jobs: u64,
    paused: u64,
    changes: u64,
    sync: bool,
}

/// One table set aside: its scratch copy's number, schema and name.
#[derive(Debug, Clone)]
struct Kept {
    n: usize,
    schema: String,
    name: String,
}

/// Copies what stays into the scratch schema (rows as JSON) and fingerprints every synced row.
async fn set_aside(c: &tokio_postgres::Client) -> Result<(Vec<Kept>, bool), Fail> {
    c.batch_execute(&format!("drop schema if exists {SIDE} cascade; create schema {SIDE}; create table {SIDE}._meta (k text primary key, v text)")).await.map_err(db)?;
    let keep_public = KEEP_PUBLIC.iter().map(|t| lit(t)).collect::<Vec<_>>().join(", ");
    let rows = c
        .query(
            &format!(
                "select n.nspname::text, c.relname::text from pg_class c join pg_namespace n on n.oid = c.relnamespace
                  where c.relkind in ('r', 'p') and not c.relispartition and (
                        n.nspname in ('climbos_sync', 'climbos_team', 'auth')
                     or (n.nspname = 'climbos_local' and c.relname <> 'migrations')
                     or (n.nspname = 'public' and (c.relname in ({keep_public}) or c.relname like 'directory\\_%' or c.relname like 'data\\_%')))
                  order by 1, 2"
            ),
            &[],
        )
        .await
        .map_err(db)?;
    let mut kept = vec![];
    for (n, row) in rows.iter().enumerate() {
        let (schema, name): (String, String) = (row.get(0), row.get(1));
        c.batch_execute(&format!("create table {SIDE}.k{n} as select to_jsonb(r) as row from {}.{} r", q(&schema), q(&name))).await.map_err(db)?;
        kept.push(Kept { n, schema, name });
    }
    // Sync's clock sequence (no column owns it).
    let sync = c.query_one("select to_regclass('climbos_sync.state') is not null", &[]).await.map_err(db)?.get::<_, bool>(0);
    if sync {
        c.batch_execute(&format!("insert into {SIDE}._meta (k, v) select 'hlc_seq', last_value::text from climbos_sync.hlc_seq")).await.map_err(db)?;
        let device: Option<String> = c.query_opt("select device_id from climbos_sync.state where id = 1", &[]).await.map_err(db)?.map(|r| r.get(0));
        c.execute(&format!("insert into {SIDE}._meta (k, v) values ('device_id', $1)"), &[&device.unwrap_or_default()]).await.map_err(db)?;
        fingerprint(c, &format!("{SIDE}._before")).await?;
    }
    Ok((kept, sync))
}

/// (tbl, pk, md5 of the row) for every synced row, into `into`.
async fn fingerprint(c: &tokio_postgres::Client, into: &str) -> Result<(), Fail> {
    c.batch_execute(&format!("create table {into} (tbl text not null, pk jsonb not null, h text not null)")).await.map_err(db)?;
    for t in crate::sync::store::synced_tables(c).await? {
        let (schema, name) = t.name.split_once('.').unwrap_or(("public", &t.name));
        let key = format!("jsonb_build_object({})", t.pk.iter().map(|k| format!("{}, r.{}", lit(k), q(k))).collect::<Vec<_>>().join(", "));
        c.execute(&format!("insert into {into} (tbl, pk, h) select $1, {key}, md5(to_jsonb(r)::text) from {}.{} r", q(schema), q(name)), &[&t.name]).await.map_err(db)?;
    }
    c.batch_execute(&format!("create index on {into} (tbl, pk)")).await.map_err(db)?;
    Ok(())
}

/// Steps 4 and 5: migrations, what stays put back, jobs and campaigns settled, the differences stamped for the team.
async fn finish(env: &DataEnv, tools: &PgTools, migrations: &Path, kept: &(Vec<Kept>, bool), p: &Progress) -> Result<Done, Fail> {
    let (kept, sync) = (&kept.0, kept.1);

    // ------------------------------------------------------------ 4. migrations
    p.stage("Bringing the database up to date", "Applying the updates made since the backup", 72.0, None);
    let mut applied = 0usize;
    {
        let p2 = p.clone();
        crate::postgres::prepare(&tools.socket, migrations, |done, total, name| {
            applied = total;
            if !name.is_empty() {
                p2.detail(&format!("{} of {total} · {}", done + 1, name.trim_end_matches(".sql")), 72.0 + if total > 0 { done as f64 / total as f64 * 8.0 } else { 8.0 });
            }
        })
        .await
        .map_err(Fail::Permanent)?;
    }
    let c = owner(tools).await?;
    c.batch_execute(&climbos_directory::local::model::model_sql()).await.map_err(db)?;
    super::install_data_sql(&env.pg).await?;

    // ------------------------------------------------------------ 5. what stays, put back
    p.stage("Putting back what stays as it is", "The team, the audit log, suppressions, erasures, the Directory and sync's records", 82.0, None);
    if sync {
        c.batch_execute(crate::sync::store::SYNC_SCHEMA).await.map_err(db)?;
    }
    c.batch_execute("begin; set local session_replication_role = replica").await.map_err(db)?;
    let put = put_back(&c, kept, sync).await;
    match put {
        Ok(()) => c.batch_execute("commit").await.map_err(db)?,
        Err(f) => {
            let _ = c.batch_execute("rollback").await;
            return Err(f);
        }
    }
    if sync {
        let device: String = c.query_opt(&format!("select v from {SIDE}._meta where k = 'device_id'"), &[]).await.map_err(db)?.map(|r| r.get(0)).unwrap_or_default();
        // Capture triggers on any table the backup didn't have them on.
        crate::sync::store::install(&c, &device).await?;
    }

    // ------------------------------------------------------------ jobs and campaigns
    p.stage("Settling jobs and campaigns", "Clearing the job queue and pausing campaigns that were sending", 88.0, None);
    let exists = |t: &str| {
        let t = t.to_string();
        let c = &c;
        async move { c.query_one("select to_regclass($1) is not null", &[&t]).await.map(|r| r.get::<_, bool>(0)).unwrap_or(false) }
    };
    let jobs = if exists("graphile_worker.local_jobs").await { c.execute("delete from graphile_worker.local_jobs", &[]).await.map_err(db)? } else { 0 };
    if exists("public.directory_jobs").await {
        c.execute("update public.directory_jobs set status = 'failed', error = $1, finished_at = now(), updated_at = now() where status in ('queued', 'running')", &[&STOPPED]).await.map_err(db)?;
    }
    let job_requests = if exists("public.job_requests").await { c.execute("update public.job_requests set status = 'failed', error = $1 where status in ('queued', 'running')", &[&STOPPED]).await.map_err(db)? } else { 0 };
    let paused = if exists("public.outreach_batches").await {
        c.execute("update public.outreach_batches set paused_at = now() where paused_at is null and status in ('approved', 'sending')", &[]).await.map_err(db)?
    } else {
        0
    };

    // ------------------------------------------------------------ the team told
    let mut changes = 0u64;
    if sync {
        p.stage("Telling your teammates' Macs", "Sending every row that changed as a new change, so the rollback wins on every Mac", 92.0, None);
        changes = stamp(&c).await?;
        c.batch_execute("select pg_notify('climbos_sync', '')").await.map_err(db)?;
    }
    Ok(Done { migrations: applied, jobs: jobs + job_requests, paused, changes, sync })
}

/// Columns of a table that can be written (not generated), with their types and whether they're required.
async fn columns(c: &tokio_postgres::Client, schema: &str, name: &str) -> Result<Vec<(String, String, bool)>, Fail> {
    let rows = c
        .query(
            "select a.attname::text, format_type(a.atttypid, a.atttypmod), a.attnotnull
               from pg_attribute a join pg_class c on c.oid = a.attrelid join pg_namespace n on n.oid = c.relnamespace
              where n.nspname = $1 and c.relname = $2 and a.attnum > 0 and not a.attisdropped and a.attgenerated = ''
              order by a.attnum",
            &[&schema, &name],
        )
        .await
        .map_err(db)?;
    Ok(rows.iter().map(|r| (r.get(0), r.get(1), r.get(2))).collect())
}

/// Every set-aside table back as it was, sequences past their rows, the derived workspace members rebuilt. Inside
/// the caller's transaction with triggers (and so foreign keys) off.
async fn put_back(c: &tokio_postgres::Client, kept: &[Kept], sync: bool) -> Result<(), Fail> {
    for k in kept {
        let target = format!("{}.{}", q(&k.schema), q(&k.name));
        let cols = columns(c, &k.schema, &k.name).await?;
        if cols.is_empty() {
            continue;
        }
        let names = cols.iter().map(|(n, _, _)| q(n)).collect::<Vec<_>>().join(", ");
        // JSON columns straight from the row (a JSON string stays a string); a JSON null is an SQL NULL unless the
        // column can't be null (sync/store.rs write_row's rule).
        let values = cols
            .iter()
            .map(|(n, ty, notnull)| {
                if ty != "jsonb" && ty != "json" {
                    format!("r.{}", q(n))
                } else if *notnull {
                    format!("(s.row -> {})::{ty}", lit(n))
                } else {
                    format!("nullif(s.row -> {}, 'null'::jsonb)::{ty}", lit(n))
                }
            })
            .collect::<Vec<_>>()
            .join(", ");
        let identity = c
            .query_one(
                "select exists (select 1 from pg_attribute a join pg_class c on c.oid = a.attrelid join pg_namespace n on n.oid = c.relnamespace where n.nspname = $1 and c.relname = $2 and a.attidentity = 'a')",
                &[&k.schema, &k.name],
            )
            .await
            .map_err(db)?
            .get::<_, bool>(0);
        let overriding = if identity { " overriding system value" } else { "" };
        c.batch_execute(&format!("delete from {target}")).await.map_err(db)?;
        c.batch_execute(&format!("insert into {target} ({names}){overriding} select {values} from {SIDE}.k{} s, jsonb_populate_record(null::{target}, s.row) r", k.n))
            .await
            .map_err(|e| Fail::Permanent(format!("Couldn't put {}.{} back: {}", k.schema, k.name, crate::db::DbError::from(e))))?;
        // Sequences the table's columns own, past its rows.
        let seqs = c
            .query(
                "select s.oid::regclass::text, a.attname::text from pg_depend d
                   join pg_class s on s.oid = d.objid and s.relkind = 'S'
                   join pg_class t on t.oid = d.refobjid join pg_namespace n on n.oid = t.relnamespace
                   join pg_attribute a on a.attrelid = t.oid and a.attnum = d.refobjsubid
                  where d.deptype in ('a', 'i') and n.nspname = $1 and t.relname = $2",
                &[&k.schema, &k.name],
            )
            .await
            .map_err(db)?;
        for s in &seqs {
            let (seq, col): (String, String) = (s.get(0), s.get(1));
            c.batch_execute(&format!("select setval({}, m) from (select max({})::bigint as m from {target}) x where m is not null", lit(&seq), q(&col))).await.map_err(db)?;
        }
    }
    if sync {
        c.batch_execute(&format!(
            "select setval('climbos_sync.hlc_seq', greatest(v::bigint, (select last_value from climbos_sync.hlc_seq))) from {SIDE}._meta where k = 'hlc_seq'"
        ))
        .await
        .map_err(db)?;
    }
    // Everyone on the team (as it is now) in every workspace (as the backup has them): the derived table's rule.
    let both = c.query_one("select to_regclass('public.workspace_members') is not null and to_regclass('public.workspaces') is not null and to_regprocedure('public.team_workspace_role(text)') is not null", &[]).await.map_err(db)?.get::<_, bool>(0);
    if both {
        c.batch_execute(
            "delete from public.workspace_members m where not exists (select 1 from public.team_members t where t.user_id = m.user_id);
             insert into public.workspace_members (workspace_id, user_id, role)
             select w.id, t.user_id, public.team_workspace_role(t.role) from public.workspaces w cross join public.team_members t
             on conflict (workspace_id, user_id) do update set role = excluded.role where public.workspace_members.role is distinct from excluded.role",
        )
        .await
        .map_err(db)?;
    }
    Ok(())
}

/// Every synced row that differs from the fingerprint taken before, as a new change stamped now (a delete for a row
/// that's gone); how many.
async fn stamp(c: &tokio_postgres::Client) -> Result<u64, Fail> {
    let mut n = 0;
    for t in crate::sync::store::synced_tables(c).await? {
        let (schema, name) = t.name.split_once('.').unwrap_or(("public", &t.name));
        let key = format!("jsonb_build_object({})", t.pk.iter().map(|k| format!("{}, r.{}", lit(k), q(k))).collect::<Vec<_>>().join(", "));
        n += c
            .execute(
                &format!(
                    "with cur as (select {key} as pk, md5(to_jsonb(r)::text) as h, to_jsonb(r) as row from {}.{} r),
                          bef as (select pk, h from {SIDE}._before where tbl = $1),
                          ch as (select cur.pk, 'upsert' as op, cur.row from cur left join bef on bef.pk = cur.pk where bef.pk is null or bef.h <> cur.h
                                 union all select bef.pk, 'delete', null::jsonb from bef left join cur on cur.pk = bef.pk where cur.pk is null),
                          stamped as (select pk, op, row, climbos_sync.next_hlc() as hlc from ch),
                          ins as (insert into climbos_sync.changes (hlc, origin, tbl, pk, op, row)
                                  select hlc, (select device_id from climbos_sync.state where id = 1), $1, pk, op, row from stamped returning hlc, pk)
                     insert into climbos_sync.versions (tbl, pk, hlc) select $1, pk, hlc from ins on conflict (tbl, pk) do update set hlc = excluded.hlc",
                    q(schema),
                    q(name)
                ),
                &[&t.name],
            )
            .await
            .map_err(db)?;
    }
    Ok(n)
}

/// Keeps the newest safety backups (this one among them).
fn prune_safety(data_dir: &Path, keep_id: &str) {
    let list = list_safety(data_dir);
    for s in list.iter().skip(KEEP_SAFETY) {
        if let Some(id) = s["id"].as_str().filter(|id| *id != keep_id && safety_id_ok(id)) {
            rm_rf(&safety_root(data_dir).join(id));
        }
    }
}

// ---------------------------------------------------------------- the programs

/// pg_dump of the whole database to `file`, reporting bytes written; (bytes, sha256).
fn dump_with_progress(t: &PgTools, file: &Path, on: &dyn Fn(u64)) -> Result<(u64, String), Fail> {
    if let Some(d) = file.parent() {
        std::fs::create_dir_all(d)?;
    }
    let tmp = PathBuf::from(format!("{}.tmp", file.display()));
    let mut child = t
        .cmd("pg_dump")
        .args(["-F", "c", "-Z", "6", "--no-sync", "-d"])
        .arg(&t.database)
        .arg("-f")
        .arg(&tmp)
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| Fail::Other(format!("pg_dump didn't start: {e}")))?;
    let status = loop {
        if let Some(s) = child.try_wait()? {
            break s;
        }
        on(std::fs::metadata(&tmp).map(|m| m.len()).unwrap_or(0));
        std::thread::sleep(Duration::from_millis(250));
    };
    let out = child.wait_with_output()?;
    if !status.success() {
        let _ = std::fs::remove_file(&tmp);
        return Err(Fail::Permanent(format!("The safety backup failed, so nothing was changed: {}", stderr_line(&out))));
    }
    std::fs::rename(&tmp, file)?;
    let bytes = std::fs::metadata(file)?.len();
    on(bytes);
    Ok((bytes, hash_quiet(file)?))
}

/// Before the dump loads: every schema dropped (but the scratch one), public made again as a new database has it,
/// publications and event triggers gone, so nothing newer than the dump is left behind. The same transaction.
const PRELUDE: &str = "set client_min_messages = warning;
do $$
declare r record;
begin
  for r in select pubname from pg_publication loop execute format('drop publication %I', r.pubname); end loop;
  for r in select evtname from pg_event_trigger loop execute format('drop event trigger %I', r.evtname); end loop;
  for r in select nspname from pg_namespace where nspname !~ '^pg_' and nspname not in ('information_schema', 'public', 'climbos_rollback') loop
    execute format('drop schema %I cascade', r.nspname);
  end loop;
  drop schema if exists public cascade;
  create schema public authorization pg_database_owner;
  grant usage on schema public to public;
  comment on schema public is 'standard public schema';
end $$;";

/// Replaces the whole database with a dump in one transaction (pg_restore's SQL into psql, all or nothing),
/// reporting bytes loaded.
pub(crate) fn replace_database(t: &PgTools, file: &Path, on: &(dyn Fn(u64) + Sync)) -> Result<(), Fail> {
    let lib = t.bin.parent().map(|p| p.join("lib"));
    let mut restore = Command::new(t.bin.join("pg_restore"));
    if let Some(l) = &lib {
        restore.env("DYLD_LIBRARY_PATH", l);
    }
    let mut restore = restore.arg("-f").arg("-").arg(file).stdout(Stdio::piped()).stderr(Stdio::piped()).spawn().map_err(|e| Fail::Other(format!("pg_restore didn't start: {e}")))?;
    let mut psql = t
        .cmd("psql")
        .args(["-X", "-q", "-v", "ON_ERROR_STOP=1", "-1", "-d"])
        .arg(&t.database)
        .arg("-c")
        .arg(PRELUDE)
        .args(["-f", "-"])
        .stdin(Stdio::piped())
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| {
            let _ = restore.kill();
            Fail::Other(format!("psql didn't start: {e}"))
        })?;
    let seen = AtomicU64::new(0);
    let mut from = restore.stdout.take().expect("piped");
    let mut to = psql.stdin.take().expect("piped");
    let copied: std::io::Result<()> = {
        let mut buf = vec![0u8; 1 << 20];
        let mut last = Instant::now();
        loop {
            let n = match from.read(&mut buf) {
                Ok(0) => break Ok(()),
                Ok(n) => n,
                Err(e) => break Err(e),
            };
            // psql stopped (an error): the rest has nowhere to go.
            if let Err(e) = to.write_all(&buf[..n]) {
                break Err(e);
            }
            let total = seen.fetch_add(n as u64, Ordering::Relaxed) + n as u64;
            if last.elapsed() > Duration::from_millis(250) {
                on(total);
                last = Instant::now();
            }
        }
    };
    if copied.is_err() {
        let _ = restore.kill();
    }
    let r_out = restore.wait_with_output()?;
    // psql commits when its input ends, so a dump that couldn't be read whole must never reach the end: psql is
    // stopped instead, and the server rolls the transaction back.
    if copied.is_err() || !r_out.status.success() {
        let _ = psql.kill();
        let p_out = psql.wait_with_output()?;
        drop(to);
        let e = String::from_utf8_lossy(&p_out.stderr);
        if let Some(line) = e.lines().rev().find(|l| l.contains("ERROR") || l.contains("FATAL")) {
            return Err(Fail::Permanent(line.trim().chars().take(500).collect()));
        }
        return Err(Fail::Permanent(match copied {
            Err(e) => format!("reading the backup stopped: {e}"),
            Ok(()) => format!("the backup couldn't be read: {}", stderr_line(&r_out)),
        }));
    }
    drop(to);
    let p_out = psql.wait_with_output()?;
    if !p_out.status.success() {
        let e = String::from_utf8_lossy(&p_out.stderr);
        let line = e.lines().rev().find(|l| l.contains("ERROR") || l.contains("FATAL")).or_else(|| e.lines().rev().find(|l| !l.trim().is_empty())).unwrap_or("").chars().take(500).collect::<String>();
        return Err(Fail::Permanent(line.trim().to_string()));
    }
    on(seen.load(Ordering::Relaxed));
    Ok(())
}
