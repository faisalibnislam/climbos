//! The Mac app's directory_import job (src/engine/directory/import.ts, docs/Plan.md 10.14): the same directory_jobs row
//! and dataset as the web worker's import, but the file is read where it is on this computer (or from local storage
//! for an upload), a chunk at a time through DuckDB, into the Parquet directory instead of Postgres. Steps, each
//! resumable from its checkpoint:
//!   1. Reading rows: chunk -> normalise -> staging Parquet (+ rejects)
//!   2. Removing duplicates: staging + the current directory -> merged files
//!   3. Writing Parquet: merged -> the directory's next version, then switch to it
//!   4. Finishing: rejects file, the layers after the import, dataset counts, clean-up
//!
//! Progress goes to directory_jobs.progress about every 0.5 s.
//!
//! Also here: the queue helpers the RPCs use (an import of a file or database, a retry, the AI clean-up after an
//! import) and the clean-up summary's words (packages/leads/src/clean CLEAN_RULES).

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{channel, Receiver, Sender};
use std::sync::{Arc, Mutex};
use std::thread::JoinHandle;
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};

use climbos_directory::boost::{boost_log, step_time, StepTime};
use climbos_directory::local::chunks::{Chunk, SourceCursor, SourceError};
use climbos_directory::local::limits::{dir_bytes, free_bytes, free_floor, parse_bytes, WORKING_SPACE_HINT};
use climbos_directory::local::merged::{merged_people_sql, NOT_KEPT_FILE};
use climbos_directory::local::model::{dataset_source, merge_group_sql, prov_type, record_candidates, tok_struct, token, EMAILS_TYPE, MERGE_FIELDS};
use climbos_directory::local::normalise::{free_mail_from_definition, normalise_chunk, plan_columns, prepare_lookups, reject_reason_sql, ColumnPlan};
use climbos_directory::local::normalise_data::lists;
use climbos_directory::local::sources::{OnBytes, OpenOptions, OpenedSource, SourcePayload};
use climbos_directory::local::sql::{first_num, lit, lit_path, num, partitioned_copy, run_with_progress, PartitionedCopy};
use climbos_directory::local::store::DirectoryStore;
use climbos_directory::local::working_space::{WorkPlace, WorkingSpace};
use climbos_directory::local::DuckConn;

use super::databases::DbConnections;
use super::local::{text, LocalDirectory};
use super::merged::{DirectoryModel, ModelLog};
use super::pg::{Pg, PgError, Tx};
use super::sources::open_source;
use super::types::{en_gb, iso_now, short, size, JobCtx, Task};

/// A file this big keeps no separate copy of its original rows (the owner, 2026-12-02): more than 10M rows, or more
/// than 5 GB. The dataset says "Source rows not kept (very large file)"; rebuilds use its people's merged records
/// instead, and merges of its people can't be undone from the merge log.
/// The import bench's merge step on its own (import_tests.rs bench_merge): where to keep a copy of the buckets of
/// people found more than once, the merge statement (@FILES@, @OUT@) and DuckDB's definitions.
#[cfg(test)]
pub(crate) static KEEP_MERGE_INPUT: Mutex<Option<PathBuf>> = Mutex::new(None);

#[cfg(test)]
fn keep_merge_input(dups: &Path, sql: &str, defs: &[String]) {
    let Some(to) = KEEP_MERGE_INPUT.lock().unwrap().clone() else { return };
    let _ = std::fs::remove_dir_all(&to);
    std::fs::create_dir_all(&to).unwrap();
    let ok = std::process::Command::new("cp").arg("-c").arg("-R").arg(dups).arg(to.join("dups")).status().map(|s| s.success()).unwrap_or(false);
    assert!(ok, "copying the buckets failed");
    std::fs::write(to.join("merge.sql"), sql).unwrap();
    std::fs::write(to.join("defs.json"), serde_json::to_string(defs).unwrap()).unwrap();
}

pub const HUGE_IMPORT_ROWS: u64 = 10_000_000;
pub const HUGE_IMPORT_BYTES: f64 = 5e9;

pub fn is_huge_import(rows: u64, bytes: f64, max_rows: u64, max_bytes: f64) -> bool {
    rows > max_rows || bytes > max_bytes
}

/// "about 25 s left", "about 4 min left", "about 1 h 12 min left" (empty when unknown).
pub fn left(ms: f64) -> String {
    if !ms.is_finite() || ms <= 0.0 {
        return String::new();
    }
    let s = (ms / 1000.0).round();
    if s < 60.0 {
        return format!("about {} s left", ((s / 5.0).ceil() * 5.0).max(5.0) as i64);
    }
    if s < 3600.0 {
        return format!("about {} min left", (s / 60.0).round() as i64);
    }
    format!("about {} h {} min left", (s / 3600.0).floor() as i64, ((s % 3600.0) / 60.0).round() as i64)
}

/// A number as JSON the way JavaScript writes it (60, not 60.0).
pub fn js_num(v: f64) -> Value {
    if v.is_finite() && v.fract() == 0.0 && v.abs() < 9e15 {
        json!(v as i64)
    } else {
        json!(v)
    }
}

/// A count from JSON progress: a finite number of at least 0, floored, else 0 (import.ts n0).
pub fn n0(v: Option<&Value>) -> u64 {
    match v.and_then(Value::as_f64) {
        Some(n) if n.is_finite() && n >= 0.0 => n.floor() as u64,
        _ => 0,
    }
}

pub fn is_uuid(s: &str) -> bool {
    let b = s.as_bytes();
    b.len() == 36
        && b.iter().enumerate().all(|(i, c)| if matches!(i, 8 | 13 | 18 | 23) { *c == b'-' } else { c.is_ascii_hexdigit() })
}

/// The job's history from saved progress (the last 8 lines).
pub fn history_of(prev: &Value) -> Vec<String> {
    let h: Vec<String> = prev.get("history").and_then(Value::as_array).map(|a| a.iter().map(text).collect()).unwrap_or_default();
    h[h.len().saturating_sub(8)..].to_vec()
}

/// Detail up to its first " · " (the step, without its numbers).
pub fn step_of(detail: &str) -> &str {
    detail.split(" · ").next().unwrap_or("")
}

// ------------------------------------------------------------------------------------------------ clean-up summary

/// What a cleaned row's `cleaned` bits can hold, with how the import summary says it (CLEAN_RULES, in bit order).
pub const CLEAN_RULES: [(&str, &str); 22] = [
    ("junk", "cleared placeholder values (N/A, -, null…) in {n} rows"),
    ("text", "repaired garbled text in {n} rows"),
    ("name_case", "fixed name casing in {n} rows"),
    ("name_parts", "moved titles or suffixes out of {n} names"),
    ("name_split", "filled in names for {n} rows"),
    ("title", "wrote out abbreviations in {n} job titles"),
    ("email_typo", "fixed {n} email typos"),
    ("role_email", "marked {n} team inboxes (info@, sales@…)"),
    ("company_case", "fixed casing of {n} company names"),
    ("website", "set aside {n} websites that weren't the business's own"),
    ("social", "tidied social links in {n} rows"),
    ("phone_code", "added country codes to {n} phone numbers"),
    ("phone_fake", "removed {n} fake or impossible phone numbers"),
    ("place", "standardised places in {n} rows"),
    ("country", "filled in {n} missing countries"),
    ("industry", "matched {n} industries to the standard list"),
    ("size", "read company size or revenue in {n} rows"),
    ("job_start", "read {n} job start dates written another way"),
    ("job_start_bad", "left out {n} job start dates in the future, before 1950 or unreadable"),
    ("level_value", "matched {n} seniority or department values to the standard list"),
    ("geo_bad", "left out {n} unreadable geo locations"),
    ("place_geo", "filled in {n} places from coordinates"),
];

/// The counts an import keeps per rule, as one line: "fixed 12,431 email typos, rejected 3,002 throwaway emails".
pub fn cleanup_summary(counts: &BTreeMap<String, u64>) -> String {
    let mut parts: Vec<String> = vec![];
    for (rule, label) in CLEAN_RULES {
        if let Some(v) = counts.get(rule).filter(|v| **v > 0) {
            parts.push(label.replace("{n}", &en_gb(*v as f64)));
        }
    }
    if let Some(v) = counts.get("throwaway_email").filter(|v| **v > 0) {
        parts.push(format!("rejected {} throwaway emails", en_gb(*v as f64)));
    }
    if let Some(v) = counts.get("test_data").filter(|v| **v > 0) {
        parts.push(format!("rejected {} test or placeholder rows", en_gb(*v as f64)));
    }
    parts.join(", ")
}

// ------------------------------------------------------------------------------------------------ queueing

/// An import the RPC (climbos_directory_import_local) has checked: the dataset row's details and the job's payload.
#[derive(Clone, Debug, Default)]
pub struct QueueImport {
    /// The staff member (public.require_platform_admin()).
    pub me: String,
    pub name: String,
    pub source: Option<String>,
    pub licence: Option<String>,
    /// The file's name, or "<connection> · <table or custom query>" for a database.
    pub what: String,
    /// The file's size from its preview (0 for a database).
    pub bytes: f64,
    pub headers: Vec<String>,
    pub mapping: Value,
    pub keep_blocked: bool,
    /// file_payload() or db_payload().
    pub payload: Value,
    pub from_db: bool,
    /// The preview's kind (csv, xlsx, postgres...).
    pub format: String,
}

/// A file import's job payload from its preview, as importLocal wrote it.
pub fn file_payload(path: &str, pv: &Value) -> Value {
    let table = pv.get("table").cloned().unwrap_or(Value::Null);
    let rows = pv.get("rows").filter(|v| !v.is_null()).cloned().or_else(|| {
        pv.get("tables").and_then(Value::as_array).and_then(|ts| ts.iter().find(|t| t.get("name") == Some(&table) && !table.is_null())).and_then(|t| t.get("rows").cloned())
    });
    let fields = pv.get("fields").and_then(Value::as_array).map(|f| Value::Array(f.iter().take(300).cloned().collect()));
    json!({
        "local_path": path,
        "format": pv.get("kind").cloned().unwrap_or(Value::Null),
        "table": table,
        "encoding": pv.get("encoding").cloned().unwrap_or(Value::Null),
        "delimiter": pv.get("delimiter").cloned().unwrap_or(Value::Null),
        "fields": fields.unwrap_or(Value::Null),
        "rows_estimate": rows.unwrap_or(Value::Null),
    })
}

/// A live database import's job payload from its preview.
pub fn db_payload(pv: &Value) -> Value {
    let query = pv.get("query").filter(|q| !q.is_null()).cloned();
    json!({
        "format": pv.get("kind").cloned().unwrap_or(Value::Null),
        "connection_id": pv.get("connection_id").cloned().unwrap_or(Value::Null),
        "db_table": if query.is_some() { Value::Null } else { pv.get("db_table").cloned().unwrap_or(Value::Null) },
        "query": query.clone().unwrap_or(Value::Null),
        "rows_estimate": pv.get("rows").cloned().unwrap_or(Value::Null),
        "table": if query.is_some() { Value::Null } else { pv.get("table").cloned().unwrap_or(Value::Null) },
    })
}

/// Creates the dataset (importing) and its directory_import job, audits and dispatches it, in the caller's
/// transaction (as the checker, the way importLocal did). Returns (dataset id, job id).
pub fn queue_import(tx: &Tx, q: &QueueImport) -> Result<(String, String), PgError> {
    let headers: Vec<String> = q.headers.iter().take(300).map(|h| h.chars().take(100).collect()).collect();
    let what: String = q.what.chars().take(200).collect();
    let ds = text(&tx.value(
        "insert into public.directory_datasets (name, source, licence, filename, file_bytes, headers, mapping, keep_blocked, status, created_by)
           values ($1, $2, $3, $4, $5, $6::jsonb, $7::jsonb, $8, 'importing', $9) returning id::text as id",
        &[json!(q.name), json!(q.source), json!(q.licence), json!(what), js_num(q.bytes), json!(json!(headers).to_string()), json!(q.mapping.to_string()), json!(q.keep_blocked), json!(q.me)],
        "id",
    )?);
    let progress = json!({
        "bytes_total": if q.from_db { Value::Null } else { js_num(q.bytes) },
        "stage": "Waiting to start",
        "detail": if q.from_db { q.what.clone() } else { format!("{} on this computer", q.what) },
    });
    let job = text(&tx.value(
        "insert into public.directory_jobs (kind, dataset_id, requested_by, payload, progress)
           values ('directory_import', $1, $2, $3::jsonb, $4::jsonb) returning id::text as id",
        &[json!(ds), json!(q.me), json!(q.payload.to_string()), json!(progress.to_string())],
        "id",
    )?);
    let audit = json!({
        "job_id": job, "source": if q.from_db { "local_database" } else { "local_file" }, "filename": what, "format": q.format,
        "bytes": js_num(q.bytes), "keep_blocked": q.keep_blocked,
    });
    tx.query("select public.write_platform_audit(null, 'admin.directory_import_started', 'directory_dataset', $1, $2::jsonb)", &[json!(ds), json!(audit.to_string())])?;
    tx.query("select public.dispatch_directory_job($1::uuid)", &[json!(job)])?;
    Ok((ds, job))
}

/// Retry for a failed job (Recent jobs), in the caller's transaction: queued again with fresh attempts. Enrichment
/// keeps its progress; other jobs start their work again (their work files went when they failed).
pub fn retry_job(tx: &Tx, id: &str, kind: &str, dataset_id: Option<&str>, me: &str) -> Result<Value, PgError> {
    tx.execute(
        r#"update public.directory_jobs set status = 'queued', attempts = 0, error = null, finished_at = null, enqueued_at = null, updated_at = now(),
           progress = case when kind = 'directory_enrich' then coalesce(progress, '{}'::jsonb) else coalesce(progress, '{}'::jsonb) - 'checkpoint' end
             || '{"stage": "Waiting to start", "detail": "Retrying"}'::jsonb
         where id = $1 and status = 'failed'"#,
        &[json!(id)],
    )?;
    if let (true, Some(ds)) = (kind == "directory_import", dataset_id) {
        tx.execute("update public.directory_datasets set status = 'importing', error = null, updated_at = now() where id = $1 and status = 'failed'", &[json!(ds)])?;
    }
    tx.query("select public.write_platform_audit(null, 'admin.directory_job_retried', 'directory_job', $1, $2::jsonb)", &[json!(id), json!(json!({ "kind": kind, "by": me }).to_string())])?;
    tx.query("select public.dispatch_directory_job($1::uuid)", &[json!(id)])?;
    Ok(json!({ "job_id": id, "queued": true }))
}

/// Queues the AI clean-up of a dataset (ai-clean/job.ts queueAiClean, the part the import needs): mode "run" after an
/// import, "apply" to update searches with decisions. Returns the job's id, or None when an apply is already waiting.
pub fn queue_ai_clean(pg: &Pg, dataset_id: Option<&str>, mode: &str, requested_by: Option<&str>, dispatch: bool) -> Result<Option<String>, PgError> {
    let waiting = pg.query(
        "select id::text as id, payload from public.directory_jobs where kind = 'directory_ai_clean' and status = 'queued' and dataset_id is not distinct from $1::uuid",
        &[if mode == "apply" { Value::Null } else { json!(dataset_id) }],
    )?;
    // A waiting run applies at its end; a waiting apply covers every decision made before it starts.
    if mode == "apply" && !pg.query("select 1 as x from public.directory_jobs where kind = 'directory_ai_clean' and status = 'queued'", &[])?.is_empty() {
        return Ok(None);
    }
    if mode == "run" && waiting.iter().any(|w| w["payload"].get("mode").and_then(Value::as_str).unwrap_or("run") == "run") {
        return Ok(Some(text(&waiting[0]["id"])));
    }
    let detail = if mode == "apply" { "Updating searches with the clean-up's decisions" } else { "Waiting for the import to finish" };
    let id = text(&pg.value(
        "insert into public.directory_jobs (kind, dataset_id, requested_by, payload, progress) values ('directory_ai_clean', $1, $2, $3::jsonb, $4::jsonb) returning id::text as id",
        &[json!(dataset_id), json!(requested_by), json!(json!({ "mode": mode }).to_string()), json!(json!({ "stage": "Waiting to start", "detail": detail, "percent": 0 }).to_string())],
        "id",
    )?);
    if dispatch {
        let _ = pg.query("select public.dispatch_directory_job($1::uuid)", &[json!(id)]);
    }
    Ok(Some(id))
}

// ------------------------------------------------------------------------------------------------ the job

/// Where an import is (saved in its progress, so a resume carries on from there).
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Checkpoint {
    /// "read", "dedupe", "write" or "finish".
    pub phase: String,
    #[serde(default)]
    pub chunk: u64,
    #[serde(default)]
    pub cursor: SourceCursor,
    /// Rows (including unreadable ones) read before the next chunk.
    #[serde(default)]
    pub rows_before: u64,
    /// When this import's rows were stamped (their provenance), fixed at the first merge so a resume gives the same tokens.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub token_at: Option<i64>,
    /// The first id given to new people.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub new_from: Option<i64>,
    /// The layers after the import (indexes, companies, duplicates, links) are done.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub after_done: Option<bool>,
    /// Where this import's work files are (a working space on another drive, or the Directory's folder).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub work_root: Option<String>,
    /// A very large file: its source rows aren't kept.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub huge: Option<bool>,
}

impl Default for Checkpoint {
    fn default() -> Self {
        Checkpoint { phase: "read".into(), chunk: 0, cursor: SourceCursor::default(), rows_before: 0, token_at: None, new_from: None, after_done: None, work_root: None, huge: None }
    }
}

#[derive(Clone, Debug, Default)]
struct Counts {
    rows_read: u64,
    inserted: u64,
    merged: u64,
    blocked: u64,
    invalid: u64,
    suppressed: u64,
    /// What the clean-up rules changed, per rule, plus throwaway_email and test_data rejects.
    cleaned: BTreeMap<String, u64>,
}

#[derive(Clone, Debug, Default)]
struct Progress {
    stage: String,
    detail: String,
    percent: f64,
    bytes_read: f64,
    bytes_total: Option<f64>,
    note: Option<String>,
}

struct St {
    counts: Counts,
    p: Progress,
    history: Vec<String>,
    cp: Checkpoint,
}

fn stage_name(phase: &str) -> &'static str {
    match phase {
        "read" => "Reading rows",
        "dedupe" => "Removing duplicates",
        "write" => "Writing Parquet",
        _ => "Finishing",
    }
}

impl St {
    fn snapshot(&self, with_checkpoint: bool) -> Value {
        let c = &self.counts;
        let mut o = Map::new();
        for (k, v) in [("rows_read", c.rows_read), ("inserted", c.inserted), ("merged", c.merged), ("blocked", c.blocked), ("invalid", c.invalid), ("suppressed", c.suppressed)] {
            o.insert(k.into(), json!(v));
        }
        o.insert("cleaned".into(), json!(c.cleaned));
        o.insert("stage".into(), json!(self.p.stage));
        o.insert("detail".into(), json!(self.p.detail));
        o.insert("percent".into(), js_num(self.p.percent));
        o.insert("bytes_read".into(), js_num(self.p.bytes_read));
        o.insert("bytes_total".into(), self.p.bytes_total.map(js_num).unwrap_or(Value::Null));
        if let Some(n) = &self.p.note {
            o.insert("note".into(), json!(n));
        }
        o.insert("history".into(), json!(self.history));
        if with_checkpoint {
            o.insert("checkpoint".into(), serde_json::to_value(&self.cp).unwrap_or(Value::Null));
        }
        o.insert("at".into(), json!(iso_now()));
        Value::Object(o)
    }

    fn stage(&mut self, phase: &str, detail: &str, percent: f64) {
        let name = stage_name(phase);
        if self.p.stage != name {
            if !self.history.contains(&self.p.stage) {
                self.history.push(self.p.stage.clone());
            }
            self.p.stage = name.into();
        }
        self.p.detail = detail.into();
        self.p.percent = ((percent * 10.0).round() / 10.0).clamp(0.0, 100.0);
    }
}

/// Between chunks, how far the source reader has got (bytes, a note on what's slow, rows when it counts them).
#[derive(Default)]
struct Live {
    bytes: u64,
    note: String,
    rows: u64,
}

struct ReadInfo {
    unit: &'static str,
    total: Option<f64>,
    t0: Instant,
    start_bytes: f64,
    start_rows: u64,
    source_bytes: f64,
    rows_estimate: f64,
    live: Arc<Mutex<Live>>,
}

/// Why an import stopped.
#[derive(Debug)]
enum Fail {
    /// Staff stopped it.
    Stopped,
    /// climbOS is closing.
    Paused,
    /// Not worth trying again.
    Permanent(String),
    Source(SourceError),
    Other(String),
}

impl Fail {
    fn message(&self) -> String {
        match self {
            Fail::Stopped => "Stopped by staff.".into(),
            Fail::Paused => "climbOS is closing.".into(),
            Fail::Permanent(m) | Fail::Other(m) => m.clone(),
            Fail::Source(e) => e.message.clone(),
        }
    }
}

impl From<String> for Fail {
    fn from(m: String) -> Self {
        Fail::Other(m)
    }
}
impl From<&str> for Fail {
    fn from(m: &str) -> Self {
        Fail::Other(m.into())
    }
}
impl From<SourceError> for Fail {
    fn from(e: SourceError) -> Self {
        Fail::Source(e)
    }
}
impl From<PgError> for Fail {
    fn from(e: PgError) -> Self {
        Fail::Other(e.message)
    }
}

type R<T> = Result<T, Fail>;

/// The shared state of one run: progress, the stop flags, the saves.
struct Run {
    pg: Pg,
    job_id: String,
    ds_id: Option<String>,
    st: Mutex<St>,
    stopped: AtomicBool,
    abort: Arc<AtomicBool>,
    /// One save at a time (the TypeScript lastWrite chain).
    write: Mutex<()>,
    read: Mutex<Option<ReadInfo>>,
    /// Set when the run stops or pauses, so the source's reader stops too.
    source_abort: Mutex<Option<Arc<AtomicBool>>>,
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

    fn check(&self) -> R<()> {
        if self.stopped.load(Ordering::SeqCst) {
            return Err(Fail::Stopped);
        }
        if self.abort.load(Ordering::SeqCst) {
            return Err(Fail::Paused);
        }
        Ok(())
    }

    fn save(&self, check_status: bool) -> Result<(), PgError> {
        let _w = self.write.lock().unwrap_or_else(|e| e.into_inner());
        let (snap, c) = {
            let st = self.st();
            (st.snapshot(true), st.counts.clone())
        };
        let status = self.pg.value(
            "update public.directory_jobs set progress = $2::jsonb, updated_at = now() where id = $1 returning status",
            &[json!(self.job_id), json!(snap.to_string())],
            "status",
        )?;
        if let Some(ds) = &self.ds_id {
            self.pg.execute(
                "update public.directory_datasets set rows_read = $2, rows_imported = $3, rows_merged = $4, rows_blocked = $5,
             rows_invalid = $6, rows_suppressed = $7, updated_at = now() where id = $1",
                &[json!(ds), json!(c.rows_read), json!(c.inserted), json!(c.merged), json!(c.blocked), json!(c.invalid), json!(c.suppressed)],
            )?;
        }
        if check_status && status.as_str() != Some("running") {
            self.stopped.store(true, Ordering::SeqCst);
        }
        Ok(())
    }

    /// A save whose failure is ignored (the TypeScript `lastWrite.then(save).catch(() => {})`).
    fn save_quiet(&self) {
        let _ = self.save(true);
    }

    fn tick(&self) {
        if self.halted() {
            if let Some(a) = self.source_abort.lock().unwrap().as_ref() {
                a.store(true, Ordering::SeqCst);
            }
        }
        self.read_detail();
        self.save_quiet();
    }

    /// The reading step's detail: rows, bytes, speed, time left, what's slow.
    fn read_detail(&self) {
        let ri = self.read.lock().unwrap();
        let Some(ri) = ri.as_ref() else { return };
        let live = ri.live.lock().unwrap();
        let mut st = self.st();
        let secs = (ri.t0.elapsed().as_secs_f64()).max(0.001);
        let rows_read = st.counts.rows_read;
        let rows_rate = if rows_read > ri.start_rows { (rows_read - ri.start_rows) as f64 / secs } else { 0.0 };
        let total = ri.total.filter(|t| *t != 0.0);
        let join = |parts: Vec<String>| parts.into_iter().filter(|s| !s.is_empty()).collect::<Vec<_>>().join(" · ");
        let rate_text = |r: f64| if r != 0.0 { format!("{} rows/s", short(r.round())) } else { String::new() };
        if ri.unit == "rows" {
            // A live database: progress in rows, against its own estimate when it has one.
            let parts = vec![
                format!("{}{} rows", short(rows_read as f64), total.map(|t| format!(" of ~{}", short(t))).unwrap_or_default()),
                rate_text(rows_rate),
                match total {
                    Some(t) if rows_rate != 0.0 => left(((t - rows_read as f64) / rows_rate) * 1000.0),
                    _ => String::new(),
                },
                if secs > 5.0 && rows_rate < 5000.0 {
                    "the database is sending rows slowly".into()
                } else if total.is_none() {
                    "the database doesn't say how many rows there are".into()
                } else {
                    String::new()
                },
            ];
            let frac = match total {
                Some(t) => (rows_read as f64 / t).min(0.99),
                None => 1.0 - (-(rows_read as f64) / 1e6).exp(),
            };
            st.stage("read", &join(parts), frac * 70.0);
            return;
        }
        let done_bytes = st.p.bytes_read.max(live.bytes as f64);
        let rate = (done_bytes - ri.start_bytes) / secs;
        if ri.total.is_none() {
            // pg_restore's plain SQL: its size isn't known ahead, so the bar estimates about 4x the archive.
            let parts = vec![
                format!("{} rows", short(rows_read as f64)),
                format!("{} of SQL from pg_restore", size(done_bytes)),
                if rate > 0.0 { format!("{}/s", size(rate)) } else { String::new() },
                rate_text(rows_rate),
                "pg_restore doesn't say how much is left".into(),
            ];
            let frac = (1.0 - (-done_bytes / (ri.source_bytes * 4.0).max(1.0)).exp()).min(0.99);
            st.stage("read", &join(parts), frac * 70.0);
            return;
        }
        // The file's own count when it has one (Excel's used range, Parquet, a JSON or SQLite estimate), else rows per byte so far.
        let rows_per_byte = if st.p.bytes_read > 0.0 { rows_read as f64 / st.p.bytes_read } else { 0.0 };
        let est = if ri.rows_estimate > 0.0 {
            ri.rows_estimate
        } else if rows_per_byte != 0.0 {
            (rows_per_byte * ri.source_bytes).round()
        } else {
            0.0
        };
        let remaining = if rate > 0.0 { ((ri.source_bytes - done_bytes) / rate) * 1000.0 } else { f64::NAN };
        let parts = vec![
            format!("{}{} rows", short(rows_read.max(live.rows) as f64), if est != 0.0 { format!(" of ~{}", short(est)) } else { String::new() }),
            format!("{} of {}", size(done_bytes), size(ri.source_bytes)),
            if rate > 0.0 { format!("{}/s", size(rate)) } else { String::new() },
            rate_text(rows_rate),
            left(remaining),
            live.note.clone(),
            if rate > 0.0 && rate < 20e6 && secs > 5.0 && live.note.is_empty() { "reading the file is the slow part".into() } else { String::new() },
        ];
        st.stage("read", &join(parts), (done_bytes / ri.source_bytes.max(1.0)) * 60.0);
    }
}

/// Runs `f` every `every` on a thread of its own until stopped.
pub struct Ticker {
    stop: Arc<(Mutex<bool>, std::sync::Condvar)>,
    handle: Option<JoinHandle<()>>,
}

impl Ticker {
    pub fn start(every: Duration, f: impl Fn() + Send + 'static) -> Ticker {
        let stop = Arc::new((Mutex::new(false), std::sync::Condvar::new()));
        let s = stop.clone();
        let handle = std::thread::Builder::new()
            .name("climbos-directory-progress".into())
            .spawn(move || loop {
                let (m, cv) = &*s;
                let g = m.lock().unwrap();
                if *g {
                    return;
                }
                let (g, _) = cv.wait_timeout(g, every).unwrap();
                if *g {
                    return;
                }
                drop(g);
                f();
            })
            .ok();
        Ticker { stop, handle }
    }

    /// Stops it and waits for a save in flight.
    pub fn stop(&mut self) {
        *self.stop.0.lock().unwrap() = true;
        self.stop.1.notify_all();
        if let Some(h) = self.handle.take() {
            let _ = h.join();
        }
    }
}

impl Drop for Ticker {
    fn drop(&mut self) {
        self.stop();
    }
}

/// After an import is done: (dataset id, job id).
pub type OnDone = Arc<dyn Fn(&str, &str) -> Result<(), String> + Send + Sync>;

/// A lane's chunk in flight: its index and its thread (which hands the connection back with what it read).
type InFlight<'s> = Option<(u64, std::thread::ScopedJoinHandle<'s, (DuckConn, Result<ChunkOut, String>)>)>;

/// What the import job needs (import.ts ImportDeps).
#[derive(Clone)]
pub struct ImportDeps {
    pub pg: Pg,
    pub store: Arc<DirectoryStore>,
    /// The merged-record layers (Plan 10.17): source rows, indexes, companies, duplicates, links.
    pub model: Arc<DirectoryModel>,
    /// Where uploads land (<storage_root>/directory-imports/...).
    pub storage_root: PathBuf,
    pub log: ModelLog,
    pub chunk_bytes: u64,
    pub every: Duration,
    /// Free bytes on the data disk (tests).
    pub free_bytes: Option<Arc<dyn Fn() -> f64 + Send + Sync>>,
    /// Saved live-database connections (passwords in the Keychain).
    pub connections: Option<Arc<DbConnections>>,
    /// After an import is done (the AI clean-up queues its pass for the dataset); a failure here never fails the import.
    pub on_done: Option<OnDone>,
    /// The working space for big imports (another drive), checked before each job.
    pub working_space: Option<Arc<WorkingSpace>>,
    /// Tests: smaller thresholds for "very large file" (rows, bytes).
    pub huge: Option<(u64, f64)>,
}

impl ImportDeps {
    /// As the app runs it: 64 MB chunks (two in flight keep the memory of one 128 MB chunk), progress every 0.5 s.
    pub fn new(pg: Pg, store: Arc<DirectoryStore>, model: Arc<DirectoryModel>, storage_root: &Path, log: ModelLog) -> ImportDeps {
        ImportDeps {
            pg,
            store,
            model,
            storage_root: storage_root.to_path_buf(),
            log,
            chunk_bytes: 64 * 1024 * 1024,
            every: Duration::from_millis(500),
            free_bytes: None,
            connections: None,
            on_done: None,
            working_space: None,
            huge: None,
        }
    }

    /// For the app's Directory: its connections and working space, and the AI clean-up queued after each import.
    pub fn of(dir: &LocalDirectory, storage_root: &Path) -> ImportDeps {
        let mut d = ImportDeps::new(dir.pg.clone(), dir.store.clone(), dir.model.clone(), storage_root, dir.log.clone());
        d.connections = Some(dir.connections.clone());
        d.working_space = Some(dir.working_space.clone());
        let pg = dir.pg.clone();
        // Every finished import queues the AI clean-up of its dataset (it runs after, in the background, with its own bar).
        // and saved searches with an alert are run against the people it added (saved_alerts.rs).
        d.on_done = Some(Arc::new(move |ds: &str, _job: &str| {
            super::saved_alerts::after_update_app();
            queue_ai_clean(&pg, Some(ds), "run", None, true).map(|_| ()).map_err(|e| e.message)
        }));
        d
    }
}

/// The directory_import task.
pub fn make_import(deps: ImportDeps) -> Task {
    Arc::new(move |payload: &Value, ctx: &JobCtx| run_import(&deps, payload, ctx))
}

const EMPTY: [(&str, &str); 6] = [
    ("csv", "The file has no rows under its header."),
    ("xlsx", "That sheet has no rows under its header row."),
    ("json", "This JSON file has no records."),
    ("parquet", "This Parquet file has no rows."),
    ("postgres", "That table or query returned no rows."),
    ("mysql", "That table or query returned no rows."),
];

/// DuckDB threads and connections (lanes) for reading and normalising chunks under the heavy cap `cap`: about 250 MB
/// per thread after 300 MB for the lookups and the chunk itself; two lanes from four threads. (threads, lanes)
pub fn read_parallelism(cap: &str, threads: u64) -> (u64, usize) {
    let mib = 1024.0 * 1024.0;
    let t = ((parse_bytes(cap) - 300.0 * mib) / (250.0 * mib)).floor().min(threads as f64).max(1.0) as u64;
    (t, if t >= 4 { 2 } else { 1 })
}

struct JobRow {
    id: String,
    dataset_id: Option<String>,
    payload: Value,
    progress: Value,
}

struct DatasetRow {
    id: String,
    name: Option<String>,
    file_path: Option<String>,
    mapping: Map<String, Value>,
    headers: Vec<String>,
    keep_blocked: bool,
}

fn run_import(d: &ImportDeps, payload: &Value, ctx: &JobCtx) -> Result<(), String> {
    let Some(id) = payload.get("directory_job_id").and_then(Value::as_str).filter(|s| is_uuid(s)) else { return Ok(()) };
    let pg = &d.pg;
    let claimed = pg
        .query(
            "update public.directory_jobs set status = 'running', attempts = attempts + 1, started_at = coalesce(started_at, now()), updated_at = now()
        where id = $1 and kind = 'directory_import' and status in ('queued', 'running')
        returning id::text as id, dataset_id::text as dataset_id, payload, progress, attempts",
            &[json!(id)],
        )
        .map_err(|e| e.message)?;
    let Some(row) = claimed.into_iter().next() else { return Ok(()) };
    let job = JobRow {
        id: text(&row["id"]),
        dataset_id: row["dataset_id"].as_str().map(str::to_string),
        payload: if row["payload"].is_object() { row["payload"].clone() } else { json!({}) },
        progress: if row["progress"].is_object() { row["progress"].clone() } else { json!({}) },
    };
    let ds_row = match &job.dataset_id {
        Some(ds) => pg
            .query("select id::text as id, name, file_path, file_bytes, mapping, headers, keep_blocked from public.directory_datasets where id = $1", &[json!(ds)])
            .map_err(|e| e.message)?
            .into_iter()
            .next()
            .map(|r| DatasetRow {
                id: text(&r["id"]),
                name: r["name"].as_str().map(str::to_string),
                file_path: r["file_path"].as_str().map(str::to_string),
                mapping: r["mapping"].as_object().cloned().unwrap_or_default(),
                headers: r["headers"].as_array().map(|a| a.iter().map(text).collect()).unwrap_or_default(),
                keep_blocked: r["keep_blocked"].as_bool().unwrap_or(true),
            }),
        None => None,
    };

    let store = &d.store;
    let prev = &job.progress;
    let mut cp: Checkpoint = prev.get("checkpoint").and_then(|v| serde_json::from_value(v.clone()).ok()).unwrap_or_default();
    // Work files on the working space for big imports when it's usable (checked now), else in the Directory's folder; a
    // resume keeps the place it started in while that is still there.
    let place: WorkPlace = match cp.work_root.as_deref().filter(|r| Path::new(r).exists()) {
        Some(r) => WorkPlace { root: PathBuf::from(r), on_working_space: Path::new(r) != store.root, note: None },
        None => d.working_space.as_ref().map(|w| w.place()).unwrap_or(WorkPlace { root: store.root.clone(), on_working_space: false, note: None }),
    };
    cp.work_root = Some(place.root.to_string_lossy().into_owned());
    let work = place.root.join("imports").join(&job.id);
    std::fs::create_dir_all(&work).map_err(|e| e.to_string())?;
    if place.on_working_space {
        store.duck.set_spill_root(Some(&place.root.join("spill")));
    }
    // The watchdog keeps the last 10 GB free on this folder's disk as on the Directory's.
    store.duck.watch_dir(&work, true);
    let counts = Counts {
        rows_read: n0(prev.get("rows_read")),
        inserted: n0(prev.get("inserted")),
        merged: n0(prev.get("merged")),
        blocked: n0(prev.get("blocked")),
        invalid: n0(prev.get("invalid")),
        suppressed: n0(prev.get("suppressed")),
        cleaned: prev.get("cleaned").and_then(Value::as_object).map(|o| o.iter().map(|(k, v)| (k.clone(), n0(Some(v)))).collect()).unwrap_or_default(),
    };
    let p = Progress {
        stage: stage_name(&cp.phase).into(),
        detail: "Starting".into(),
        percent: 0.0,
        bytes_read: n0(prev.get("bytes_read")) as f64,
        bytes_total: Some(n0(prev.get("bytes_total")) as f64).filter(|b| *b != 0.0),
        note: place.note.clone(),
    };
    let run = Arc::new(Run {
        pg: pg.clone(),
        job_id: job.id.clone(),
        ds_id: ds_row.as_ref().map(|r| r.id.clone()),
        st: Mutex::new(St { counts, p, history: history_of(prev), cp }),
        stopped: AtomicBool::new(false),
        abort: ctx.abort.clone(),
        write: Mutex::new(()),
        read: Mutex::new(None),
        source_abort: Mutex::new(None),
    });
    let mut ticker = {
        let r = run.clone();
        Ticker::start(d.every, move || r.tick())
    };

    // How long each step took and with which limits, for climbOS's log (boost.rs): the owner reads these to see what
    // boost gains, e.g. "[directory] import X: merging people found more than once 1.2M rows in 4m12s (boost: ...)".
    let mut clock = step_time();
    let mut whole = step_time();
    let label = ds_row.as_ref().and_then(|r| r.name.clone()).unwrap_or_else(|| job.id.clone());
    let mut c: Option<DuckConn> = None;
    let mut opened: Option<OpenedSource> = None;

    let out = body(d, &run, &job, ds_row.as_ref(), &work, &mut c, &mut opened, &mut clock, &mut whole, &label, &mut ticker);

    let result = match out {
        Ok(()) => Ok(()),
        Err(e) => {
            ticker.stop();
            let raw = e.message();
            // Out of memory or disk (put plainly by duckdb.rs): say at which step.
            let step = step_of(&run.st().p.detail).to_string();
            let message = if (raw.starts_with("Out of memory") || raw.starts_with("Not enough disk space")) && !step.is_empty() { format!("{step}: {raw}") } else { raw.clone() };
            let stopped = run.stopped.load(Ordering::SeqCst);
            if matches!(e, Fail::Stopped) || (stopped && message.to_lowercase().contains("interrupt")) {
                // Staff stopped it (the row already says so): drop the work files.
                let _ = std::fs::remove_dir_all(&work);
                Ok(())
            } else if matches!(e, Fail::Paused) || ctx.aborted() {
                let snap = {
                    let mut st = run.st();
                    st.p.stage = "Paused".into();
                    st.p.detail = format!("climbOS closed. It carries on from {} rows when climbOS opens again.", short(st.counts.rows_read as f64));
                    st.snapshot(true)
                };
                let _ = pg.execute("update public.directory_jobs set status = 'queued', progress = $2::jsonb, updated_at = now() where id = $1 and status = 'running'", &[json!(job.id), json!(snap.to_string())]);
                Err("Paused while climbOS closes; it carries on at the next launch.".to_string())
            } else {
                let fin = matches!(e, Fail::Permanent(_)) || matches!(&e, Fail::Source(s) if s.permanent) || ctx.attempts >= ctx.max_attempts;
                (d.log)("warn", "directory import failed", &json!({ "job": job.id, "final": fin, "error": message }));
                // A failed attempt is cleaned up and the next one (or Retry) reads the whole file again from the start (the
                // owner, 2026-12-02), unless this import's people are already in (then only the steps after carry on).
                let applied = store.manifest().applied_jobs.contains(&job.id);
                if !applied {
                    clean_up_attempt(store, &d.model, &job.id, ds_row.as_ref().map(|r| r.id.as_str()), &work);
                }
                let progress = {
                    let st = run.st();
                    if applied {
                        st.snapshot(true)
                    } else {
                        let mut o = json!({
                            "stage": if fin { "Failed" } else { "Waiting to try again" },
                            "detail": if fin { message.clone() } else { format!("Starting again from the first row: {message}") },
                            "percent": 0, "history": st.history, "at": iso_now(),
                        });
                        if let Some(n) = &st.p.note {
                            o["note"] = json!(n);
                        }
                        o
                    }
                };
                let _ = pg.execute(
                    "update public.directory_jobs set status = $2, error = left($3, 1000), progress = $4::jsonb,
           finished_at = case when $2 = 'failed' then now() end, updated_at = now() where id = $1 and status = 'running'",
                    &[json!(job.id), json!(if fin { "failed" } else { "queued" }), json!(message), json!(progress.to_string())],
                );
                if fin {
                    if let Some(ds) = &job.dataset_id {
                        let _ = pg.execute("update public.directory_datasets set status = 'failed', error = left($2, 1000), updated_at = now() where id = $1 and status = 'importing'", &[json!(ds), json!(message)]);
                    }
                    let _ = std::fs::remove_dir_all(&work);
                    Ok(())
                } else {
                    Err(raw)
                }
            }
        }
    };
    ticker.stop();
    if let Some(mut o) = opened.take() {
        o.close();
    }
    drop(c);
    store.duck.watch_dir(&work, false);
    if place.on_working_space {
        store.duck.set_spill_root(None);
    }
    result
}

/// What one chunk gave (counted in file order on the main thread).
struct ChunkOut {
    n: u64,
    bad: u64,
    invalid: u64,
    suppressed: u64,
    cleaned: Vec<(String, u64)>,
    bytes_done: u64,
    next: SourceCursor,
}

/// What every lane needs to read and normalise a chunk.
struct LaneCtx<'a> {
    kind: &'a str,
    delimiter: &'a str,
    encoding: &'a str,
    cols_def: String,
    width: usize,
    work: &'a Path,
    plan: &'a ColumnPlan,
    /// The lookups (normalise_chunk fills them) are shared by both connections: one writer at a time.
    geo_lock: Mutex<()>,
}

/// Reads one chunk on its lane's connection and normalises it into its staging file. Its row count goes to the next
/// chunk (its place in the file) as soon as it is read.
fn process_chunk(lc: &DuckConn, chunk: &Chunk, index: u64, before: Receiver<u64>, after: Sender<u64>, x: &LaneCtx) -> Result<ChunkOut, String> {
    let pad = format!("{index:06}");
    let header = chunk.header && x.kind == "csv";
    let opts = |parallel: bool| {
        [
            format!("header = {header}"),
            format!("delim = {}", lit(if x.kind == "csv" { x.delimiter } else { "," })),
            "quote = '\"'".into(),
            "escape = '\"'".into(),
            "auto_detect = false".into(),
            format!("columns = {}", x.cols_def),
            "null_padding = true".into(),
            "strict_mode = false".into(),
            "ignore_errors = true".into(),
            "store_rejects = true".into(),
            "rejects_table = 'rej'".into(),
            "rejects_scan = 'rej_scan'".into(),
            "max_line_size = 10000000".into(),
            format!("parallel = {parallel}"),
            format!("encoding = {}", lit(if x.kind == "csv" { x.encoding } else { "utf-8" })),
        ]
        .join(", ")
    };
    let load = |parallel: bool| -> Result<(), String> {
        if chunk.format.as_deref() == Some("parquet") {
            // JSON and Parquet chunks: the columns already split out; unreadable JSON lines are rejects.
            let cols = (0..x.width).map(|i| format!("c{i}")).collect::<Vec<_>>().join(", ");
            lc.run(&format!("create or replace temp table raw as select {cols} from read_parquet({}) where ok", lit(&chunk.file)))?;
            return lc.run(&format!(
                "create or replace temp table rej as select (file_row_number + 1)::bigint as line, 'UNREADABLE' as error_type,
                     'not valid JSON' as error_message, line as csv_line from read_parquet({}, file_row_number = true) where not ok",
                lit(&chunk.file)
            ));
        }
        lc.run(&format!("create or replace temp table raw as select * from read_csv({}, {})", lit(&chunk.file), opts(parallel)))
    };
    // 1. Read the chunk; its row count gives the next chunk its place in the file.
    lc.run("drop table if exists rej; drop table if exists rej_scan")?;
    match load(chunk.parallel) {
        Err(e) if chunk.parallel && e.to_lowercase().contains("parallel") => load(false)?,
        r => r?,
    }
    let cnt = lc.rows("select (select count(*) from raw) as n, (select count(*) from rej where error_type not in ('MISSING COLUMNS', 'TOO MANY COLUMNS')) as bad", &[])?;
    let (n, bad) = (first_num(&cnt, "n") as u64, first_num(&cnt, "bad") as u64);
    let rb = before.recv().map_err(|_| "An earlier chunk of the file couldn't be read.".to_string())?;
    let _ = after.send(rb + n + bad);
    // 2. Normalise it into its staging file.
    lc.run(&format!("create or replace temp view rawv as select ({rb} + rowid)::bigint as ord, * from raw"))?;
    let people = {
        let _g = x.geo_lock.lock().unwrap_or_else(|e| e.into_inner());
        normalise_chunk(lc, "rawv", x.plan)?
    };
    let stage_file = x.work.join(format!("stage-{pad}.parquet"));
    // Row groups of 20,000: the writer holds a row group per thread in memory (122,880 rows of every column by default).
    lc.run(&format!("copy ({people}) to {} (format parquet, compression zstd, row_group_size 20000)", lit_path(&stage_file)))?;
    let sf = lit_path(&stage_file);
    let st = lc.rows(
        &format!(
            "select count(*) as n, count(*) filter (where reason is not null and reason <> 'suppressed') as invalid,
                   count(*) filter (where reason = 'suppressed') as suppressed from read_parquet({sf})"
        ),
        &[],
    )?;
    // What the clean-up changed in this chunk (a bit per rule), and the rows it refused as throwaway or test data.
    let keys = &lists().d.clean_rule_keys;
    let sums: Vec<String> = keys.iter().enumerate().map(|(i, k)| format!("sum((cleaned >> {i}) & 1) as {k}")).collect();
    let cl = lc.rows(
        &format!(
            "select {}, count(*) filter (where reason = 'throwaway_email') as throwaway_email, count(*) filter (where reason = 'test_data') as test_data
                 from read_parquet({sf})",
            sums.join(", ")
        ),
        &[],
    )?;
    let cl_row = cl.into_iter().next().unwrap_or_default();
    let mut cleaned = vec![];
    for k in keys.iter().map(String::as_str).chain(["throwaway_email", "test_data"]) {
        let v = num(&cl_row, k);
        if v != 0.0 {
            cleaned.push((k.to_string(), v as u64));
        }
    }
    // Lines DuckDB couldn't read at all (padded short rows are kept and checked like any row).
    if bad > 0 {
        lc.run(&format!(
            "copy (select {rb} + line - {} as row, 'Couldn''t read this row: ' || error_message as reason, left(csv_line, 500) as line
                     from rej where error_type not in ('MISSING COLUMNS', 'TOO MANY COLUMNS')) to {} (format parquet)",
            if header { 1 } else { 0 },
            lit_path(&x.work.join(format!("prej-{pad}.parquet")))
        ))?;
    }
    lc.run("drop view if exists rawv; drop table if exists raw")?;
    let _ = std::fs::remove_file(&chunk.file);
    Ok(ChunkOut {
        n,
        bad,
        invalid: first_num(&st, "invalid") as u64,
        suppressed: first_num(&st, "suppressed") as u64,
        cleaned,
        bytes_done: chunk.bytes_done,
        next: chunk.next.clone(),
    })
}

#[allow(clippy::too_many_arguments)]
fn body(
    d: &ImportDeps,
    run: &Run,
    job: &JobRow,
    ds_row: Option<&DatasetRow>,
    work: &Path,
    c: &mut Option<DuckConn>,
    opened: &mut Option<OpenedSource>,
    clock: &mut StepTime,
    whole: &mut StepTime,
    label: &str,
    ticker: &mut Ticker,
) -> R<()> {
    let store = &d.store;
    let duck = &store.duck;
    let pg = &d.pg;
    let model = &d.model;
    let every = d.every;
    let log_step = |clock: &mut StepTime, what: &str, n: Option<u64>| boost_log(&format!("[directory] import {label}: {}", clock.done(what, n)));
    let halt = || run.halted();

    let Some(ds) = ds_row else { return Err(Fail::Permanent("This dataset was deleted.".into())) };
    let payload: SourcePayload = serde_json::from_value(job.payload.clone()).unwrap_or_default();
    let local = payload.local_path.clone();
    let kind = payload.kind().to_string();
    let from_db = kind == "postgres" || kind == "mysql";
    let source: Option<PathBuf> = if from_db {
        None
    } else {
        local.as_ref().map(PathBuf::from).or_else(|| ds.file_path.as_ref().map(|f| d.storage_root.join("directory-imports").join(f)))
    };
    if !from_db && !source.as_ref().is_some_and(|s| s.exists()) {
        return Err(Fail::Permanent(match &local {
            Some(l) => format!("The file isn't there any more: {l}"),
            None => "The dataset has no file to import. Upload it again.".into(),
        }));
    }
    let encoding = payload.encoding.clone().unwrap_or_else(|| "utf-8".into());
    let delimiter = payload.delimiter.clone().unwrap_or_else(|| ",".into());
    // A database's size is its estimated rows (about 300 bytes each for the disk check).
    let source_bytes = match &source {
        Some(s) if s.is_dir() => dir_bytes(s) as f64,
        Some(s) => std::fs::metadata(s).map(|m| m.len() as f64).unwrap_or(0.0),
        None => payload.rows_estimate.unwrap_or(0.0).max(0.0) * 300.0,
    };
    run.st().p.bytes_total = if from_db { None } else { Some(source_bytes) };

    *c = Some(duck.connect()?);
    c.as_ref().unwrap().run("set preserve_insertion_order = true")?;
    let def = text(&pg.value("select pg_get_functiondef('public.is_free_mail(text)'::regprocedure) as d", &[], "d")?);
    let supps: Vec<String> = pg.query("select value from public.outreach_platform_suppressions", &[])?.iter().map(|r| text(&r["value"])).collect();
    prepare_lookups(c.as_ref().unwrap(), &free_mail_from_definition(&def), &supps)?;
    // The field-rule macros, with the owner's trust ranking.
    model.load_trust()?;

    // ---------------------------------------------------------------- 1. read
    if run.st().cp.phase == "read" {
        run.stage("read", "Checking free disk space", 0.0);
        // The owner's rule: no limit while importing, only the last 10 GB of each disk stays free (the import dialog
        // warns up front when the disks look short; the watchdog in duckdb.rs stops a step at the floor).
        let free = d.free_bytes.as_ref().map(|f| f()).unwrap_or_else(|| free_bytes(&store.root)).min(free_bytes(work));
        if free < free_floor() && run.st().cp.chunk == 0 {
            return Err(Fail::Permanent(format!("Not enough disk space: {} is free, and climbOS always leaves {} free. {WORKING_SPACE_HINT}", size(free), size(free_floor()))));
        }
        // Chunks written before an interruption but not checkpointed are redone.
        let first = run.st().cp.chunk;
        for f in climbos_directory::local::store::list_dir(work) {
            let num_part = ["stage-", "prej-", "src-"].iter().find_map(|p| f.strip_prefix(p)).and_then(|r| r.split('.').next()).and_then(|n| n.parse::<u64>().ok());
            if num_part.is_some_and(|n| n >= first) {
                let _ = std::fs::remove_file(work.join(&f));
            }
        }
        let headers = ds.headers.clone();
        let plan = plan_columns(&ds.mapping, &headers);
        let width = headers.len().max(1);
        let cols_def = format!("{{{}}}", (0..width).map(|i| format!("'c{i}': 'VARCHAR'")).collect::<Vec<_>>().join(", "));
        let live = Arc::new(Mutex::new(Live::default()));
        if from_db {
            run.stage("read", "Connecting to the database", 0.0);
        }
        let (cursor, rows_before) = {
            let st = run.st();
            (st.cp.cursor.clone(), st.cp.rows_before)
        };
        let mut oo = OpenOptions::new(work, cursor, width, d.chunk_bytes, first);
        let lv = live.clone();
        let on_bytes: OnBytes = Arc::new(move |n: u64, note: Option<&str>, rows: Option<u64>| {
            let mut l = lv.lock().unwrap();
            l.bytes = n;
            l.note = note.unwrap_or("").to_string();
            if let Some(r) = rows {
                l.rows = r;
            }
        });
        oo.on_bytes = Some(on_bytes);
        *opened = Some(open_source(source.as_deref(), &payload, Some(duck), d.connections.as_deref(), oo)?);
        let src = opened.as_mut().unwrap();
        *run.source_abort.lock().unwrap() = Some(src.abort_flag());
        let unit = src.unit;
        let (start_bytes, start_rows) = {
            let st = run.st();
            (st.p.bytes_read, st.counts.rows_read)
        };
        *run.read.lock().unwrap() = Some(ReadInfo {
            unit,
            total: src.total,
            t0: Instant::now(),
            start_bytes,
            start_rows,
            source_bytes,
            rows_estimate: payload.rows_estimate.filter(|r| *r > 0.0).unwrap_or(0.0),
            live: live.clone(),
        });
        run.read_detail();
        // Two chunks at a time on two connections: while one connection normalises chunk k, the other reads chunk k+1
        // (a chunk alone keeps only part of DuckDB's threads busy; a multi-line CSV is read on one). Chunk k+1's place
        // in the file needs only chunk k's row count, known as soon as chunk k is read; the counts and the checkpoint
        // still move in file order, once a chunk's results are on disk. Normalising a chunk is one wide query: each
        // DuckDB thread on it holds about 250 MB of working rows, whatever the chunk's size. Under a small cap fewer
        // threads and one lane.
        let (threads, lanes) = read_parallelism(duck.memory_limit(), duck.threads());
        // A ceiling the boost never goes above; released when the read ends.
        let unlimit = (threads < duck.threads()).then(|| duck.limit_threads(threads));
        let mut conns: Vec<Option<DuckConn>> = vec![c.take()];
        if lanes > 1 {
            conns.push(Some(duck.connect()?));
        }
        let x = LaneCtx { kind: &kind, delimiter: &delimiter, encoding: &encoding, cols_def, width, work, plan: &plan, geo_lock: Mutex::new(()) };
        let read_out: R<()> = std::thread::scope(|s| {
            let mut busy: Vec<InFlight> = (0..conns.len()).map(|_| None).collect();
            let (tx0, mut prev_rx) = channel::<u64>();
            let _ = tx0.send(rows_before);
            let mut next_index = first;
            let mut failed: Option<Fail> = None;
            let commit = |index: u64, o: ChunkOut| {
                {
                    let mut st = run.st();
                    for (k, n) in &o.cleaned {
                        *st.counts.cleaned.entry(k.clone()).or_insert(0) += n;
                    }
                    st.counts.rows_read += o.n + o.bad;
                    st.counts.invalid += o.invalid + o.bad;
                    st.counts.suppressed += o.suppressed;
                    if unit == "bytes" {
                        st.p.bytes_read = o.bytes_done as f64;
                    }
                    st.cp.chunk = index + 1;
                    st.cp.cursor = o.next;
                    st.cp.rows_before += o.n + o.bad;
                }
                run.read_detail();
                // The checkpoint only moves once the chunk's results are on disk.
                run.save_quiet();
            };
            loop {
                if let Err(e) = run.check() {
                    failed = Some(e);
                    break;
                }
                let chunk = match src.next_chunk() {
                    Ok(Some(ch)) => ch,
                    Ok(None) => break,
                    Err(e) => {
                        failed = Some(Fail::Source(e));
                        break;
                    }
                };
                if let Err(e) = run.check() {
                    let _ = std::fs::remove_file(&chunk.file);
                    failed = Some(e);
                    break;
                }
                let index = next_index;
                next_index += 1;
                let lane = (index % busy.len() as u64) as usize;
                // That connection's previous chunk must be finished first (at most two chunks in flight).
                if let Some((pi, h)) = busy[lane].take() {
                    let (cn, r) = h.join().map_err(|_| Fail::Other("Reading a chunk stopped unexpectedly.".into()))?;
                    conns[lane] = Some(cn);
                    match r {
                        Ok(o) => commit(pi, o),
                        Err(e) => {
                            failed = Some(Fail::Other(e));
                            let _ = std::fs::remove_file(&chunk.file);
                            break;
                        }
                    }
                }
                let (tx, rx) = channel::<u64>();
                let before = std::mem::replace(&mut prev_rx, rx);
                let cn = conns[lane].take().ok_or("A DuckDB connection went missing.")?;
                let xr = &x;
                busy[lane] = Some((
                    index,
                    s.spawn(move || {
                        let r = process_chunk(&cn, &chunk, index, before, tx, xr);
                        if r.is_err() {
                            let _ = std::fs::remove_file(&chunk.file);
                        }
                        (cn, r)
                    }),
                ));
            }
            drop(prev_rx);
            let mut rest: Vec<_> = busy.into_iter().enumerate().filter_map(|(lane, b)| b.map(|(i, h)| (lane, i, h))).collect();
            rest.sort_by_key(|r| r.1);
            for (lane, i, h) in rest {
                match h.join() {
                    Ok((cn, r)) => {
                        conns[lane] = Some(cn);
                        match r {
                            Ok(o) if failed.is_none() => commit(i, o),
                            Ok(_) => {}
                            Err(e) => {
                                failed.get_or_insert(Fail::Other(e));
                            }
                        }
                    }
                    Err(_) => {
                        failed.get_or_insert(Fail::Other("Reading a chunk stopped unexpectedly.".into()));
                    }
                }
            }
            match failed {
                Some(f) => Err(f),
                None => run.check(),
            }
        });
        drop(unlimit);
        *c = conns[0].take();
        drop(conns);
        *run.read.lock().unwrap() = None;
        read_out?;
        run.check()?;
        let rows_read = run.st().counts.rows_read;
        if rows_read == 0 {
            let m = EMPTY.iter().find(|(k, _)| *k == kind).map(|(_, m)| *m).unwrap_or("That table has no rows.");
            return Err(Fail::Permanent(m.into()));
        }
        if !from_db {
            run.st().p.bytes_read = source_bytes;
        }
        log_step(clock, "reading and cleaning", Some(rows_read));
        {
            let mut st = run.st();
            let line = format!("Read {} rows ({} unusable, {} suppressed)", short(rows_read as f64), short(st.counts.invalid as f64), short(st.counts.suppressed as f64));
            st.history.push(line);
            let tidy = cleanup_summary(&st.counts.cleaned);
            if !tidy.is_empty() {
                st.history.push(format!("Clean-up: {tidy}"));
            }
            st.cp.phase = "dedupe".into();
        }
        run.save(true)?;
    }
    let conn_ref = || c.as_ref().ok_or_else(|| Fail::Other("This DuckDB connection is closed.".into()));

    // ------------------------------------------------- 2 and 3. dedupe, write
    {
        let mut st = run.st();
        if (st.cp.phase == "dedupe" || st.cp.phase == "write") && store.manifest().applied_jobs.contains(&job.id) {
            st.cp.phase = "finish".into();
        }
    }
    // The last chunk's tables hold about a chunk of text in memory: free it before the merge needs the room.
    conn_ref()?.run("drop view if exists rawv; drop table if exists raw; drop table if exists rej; drop table if exists rej_scan")?;
    let phase = run.st().cp.phase.clone();
    if phase == "dedupe" || phase == "write" {
        run.stage("dedupe", if store.locked() { "Waiting for another change to the directory to finish" } else { "Starting" }, 60.0);
        let conn = conn_ref()?;
        store.with_lock(|| -> R<()> {
            run.check()?;
            // Not counting the wait for the lock.
            clock.restart();
            // Order only matters while reading a chunk (rowid = place in the file); from here every step says its own order.
            conn.run("set preserve_insertion_order = false")?;
            let staged = work.join("stage-*.parquet").to_string_lossy().into_owned();
            let merged = work.join("merged");
            let existing = store.manifest().totals.people;
            let spill_c = Mutex::new(duck.connect()?);
            let spill = || -> String {
                let sc = spill_c.lock().unwrap();
                let b = sc.rows("select sum(size) as b from duckdb_temporary_files()", &[]).map(|r| first_num(&r, "b")).unwrap_or(0.0);
                if b > 0.0 {
                    format!(" · using {} of temporary disk space (memory capped at {})", size(b), duck.memory_limit())
                } else {
                    String::new()
                }
            };
            let phase_timer = |phase: &'static str, what: String, from: f64, span: f64| {
                let t0 = Instant::now();
                let spill = &spill;
                move |pct: f64| {
                    let elapsed = t0.elapsed().as_millis() as f64;
                    let remain = if pct > 3.0 { (elapsed / pct) * (100.0 - pct) } else { f64::NAN };
                    let parts: Vec<String> = [what.clone(), format!("{}%", pct.round() as i64), left(remain)].into_iter().filter(|s| !s.is_empty()).collect();
                    run.stage(phase, &(parts.join(" · ") + &spill()), from + (pct / 100.0) * span);
                }
            };
            let run_p = |sql: &str, cb: &(dyn Fn(f64) + Sync)| run_with_progress(conn, sql, &|q| cb(q.percent.unwrap_or(0.0)), every, Some(&halt));
            {
                let mut st = run.st();
                if st.cp.phase == "dedupe" {
                    st.cp.token_at = Some(now_ms());
                    st.cp.new_from = Some(store.manifest().next_id);
                }
                if st.cp.token_at.is_none() {
                    st.cp.token_at = Some(now_ms());
                }
                if st.cp.new_from.is_none() {
                    st.cp.new_from = Some(store.manifest().next_id);
                }
            }
            let (token_at, new_from, cur_phase) = {
                let st = run.st();
                (st.cp.token_at.unwrap(), st.cp.new_from.unwrap(), st.cp.phase.clone())
            };
            let plan = MergePlan::new(
                store,
                &staged,
                &ds.id,
                ds.keep_blocked,
                &token(&dataset_source(&ds.id), token_at as f64, false, None, None),
                &work.join("keymap.parquet").to_string_lossy(),
                Some(new_from),
            );
            let (rows_read, invalid, suppressed) = {
                let st = run.st();
                (st.counts.rows_read, st.counts.invalid, st.counts.suppressed)
            };
            let fresh_rows = rows_read.saturating_sub(invalid + suppressed);
            if cur_phase == "dedupe" {
                let fresh = short(fresh_rows as f64);
                // Which stored person each new email or LinkedIn profile belongs to (the key indexes, when built).
                let idx = model.indexes.ready().then(|| (model.indexes.full_relation("email"), model.indexes.full_relation("social")));
                let on_map = phase_timer("dedupe", format!("Looking up {fresh} new rows in the {}", if idx.is_some() { "key indexes" } else { "directory" }), 60.0, 1.0);
                run_p(&plan.key_map(idx.as_ref().map(|(e, s)| (e.as_str(), s.as_str()))), &on_map)?;
                run.check()?;
                log_step(clock, "looking up new rows' keys", Some(fresh_rows));
                let _ = std::fs::remove_dir_all(&merged);
                let _ = std::fs::remove_dir_all(work.join("dups"));
                std::fs::create_dir_all(&merged).map_err(|e| e.to_string())?;
                let on_keys = phase_timer(
                    "dedupe",
                    format!("Finding people already in the directory or listed twice: {fresh} new rows, {} people stored", short(existing as f64)),
                    61.0,
                    2.0,
                );
                run_p(&plan.find_dups(), &on_keys)?;
                run.check()?;
                log_step(clock, "finding people already stored or listed twice", Some(fresh_rows));
                let dk = conn.rows("select count(*) as n, coalesce(sum(n), 0) as r from dup_keys", &[])?;
                let (dup_keys, dup_rows) = (first_num(&dk, "n"), first_num(&dk, "r"));
                let on_singles = phase_timer("dedupe", format!("Copying people found once ({} found more than once are merged next)", short(dup_keys)), 63.0, 3.0);
                // In batches of about 2M rows (stored people by id, new ones by place in the file), so memory stays bounded at any size.
                let range = conn.rows(&format!("select (select max(id) from {}) as hi_id, (select max(ord) from read_parquet({})) as hi_ord", store.people_sql(), lit(&staged)), &[])?;
                let r0 = range.first().cloned().unwrap_or_default();
                let hi_id = r0.get("hi_id").filter(|v| !v.is_null()).map(|_| num(&r0, "hi_id") as i64).unwrap_or(-1);
                let hi_ord = r0.get("hi_ord").filter(|v| !v.is_null()).map(|_| num(&r0, "hi_ord") as i64).unwrap_or(-1);
                const SPAN: i64 = 2_000_000;
                let mut jobs: Vec<(&str, i64)> = vec![];
                let mut lo = 0;
                while lo <= hi_id {
                    jobs.push(("stored", lo));
                    lo += SPAN;
                }
                lo = 0;
                while lo <= hi_ord {
                    jobs.push(("new", lo));
                    lo += SPAN;
                }
                let nj = jobs.len() as f64;
                for (i, (k, lo)) in jobs.iter().enumerate() {
                    let out = merged.join(format!("single-{k}-{i}.parquet"));
                    let out = out.to_string_lossy();
                    let sql = if *k == "stored" { plan.singles_stored(&out, *lo, lo + SPAN - 1) } else { plan.singles_new(&out, *lo, lo + SPAN - 1) };
                    run_p(&sql, &|q| on_singles(((i as f64 + q / 100.0) / nj) * 100.0))?;
                    run.check()?;
                }
                log_step(clock, "copying people found once", Some(existing.max(0) as u64 + fresh_rows));
                if dup_keys > 0.0 {
                    // People found more than once are merged in buckets of about 100k, so memory stays within the cap at
                    // any size, and of at most about 250,000 of their rows at 2 GB, fewer under a smaller cap: a
                    // person's rows are merged as lists, which don't spill.
                    let rows_per_bucket = ((250_000.0 * parse_bytes(duck.memory_limit())) / 2f64.powi(31)).floor().max(20_000.0);
                    let buckets = 1f64.max((dup_keys / 100_000.0).ceil()).max((dup_rows / rows_per_bucket).ceil()) as u64;
                    let on_split = phase_timer("dedupe", format!("Sorting {} people found more than once into {buckets} batches", short(dup_keys)), 66.0, 2.0);
                    let dups = work.join("dups");
                    let mut pc = PartitionedCopy::new(plan.split_dups_select(buckets), "bucket", buckets, &dups, work.join("dups-split"), "format parquet, compression zstd, row_group_size 20000");
                    pc.threads = duck.threads();
                    partitioned_copy(conn, &pc, &mut |sql| run_p(sql, &on_split), &mut |_, _| {})?;
                    run.check()?;
                    log_step(clock, &format!("sorting people found more than once into {buckets} batches"), Some(dup_rows as u64));
                    let mut dirs = climbos_directory::local::store::list_dir(&dups);
                    dirs.sort();
                    #[cfg(test)]
                    keep_merge_input(&dups, &plan.merge_bucket("@FILES@", "@OUT@"), &duck.definitions());
                    let t2 = Instant::now();
                    for (i, dname) in dirs.iter().enumerate() {
                        let files = dups.join(dname).join("*.parquet");
                        let out = merged.join(format!("dup-{i}.parquet"));
                        run_p(&plan.merge_bucket(&files.to_string_lossy(), &out.to_string_lossy()), &|_| {})?;
                        run.check()?;
                        let remain = (t2.elapsed().as_millis() as f64 / (i + 1) as f64) * (dirs.len() - i - 1) as f64;
                        let parts: Vec<String> = [format!("Merging people found more than once: batch {} of {}", i + 1, dirs.len()), left(remain)].into_iter().filter(|s| !s.is_empty()).collect();
                        run.stage("dedupe", &parts.join(" · "), 68.0 + ((i + 1) as f64 / dirs.len() as f64) * 4.0);
                    }
                    let _ = std::fs::remove_dir_all(&dups);
                    log_step(clock, "merging people found more than once", Some(dup_rows as u64));
                }
                // Kept as a file for the source rows (the write step may run after a restart).
                conn.run(&format!("copy (select g from dup_keys) to {} (format parquet)", lit_path(&work.join("dupkeys.parquet"))))?;
                conn.run("drop table if exists dup_keys")?;
                run.check()?;
                let all = lit_path(&merged.join("*.parquet"));
                let m = conn.rows(
                    &format!(
                        "select count(*) filter (where not existed and keep_row) as inserted,
                 coalesce(sum(new_rows) filter (where keep_row), 0) - count(*) filter (where not existed and keep_row) as merged,
                 count(*) filter (where new_rows > 0 and new_blocked) as blocked
               from read_parquet({all})"
                    ),
                    &[],
                )?;
                {
                    let mut st = run.st();
                    st.counts.inserted = first_num(&m, "inserted") as u64;
                    st.counts.merged = first_num(&m, "merged") as u64;
                    st.counts.blocked = first_num(&m, "blocked") as u64;
                    let line = format!("{} new people, {} duplicates merged", short(st.counts.inserted as f64), short(st.counts.merged as f64));
                    st.history.push(line);
                }
                // People already stored that this file added to, for the layers after the import.
                conn.run(&format!(
                    "copy (select id from read_parquet({all}, union_by_name = true) where existed and new_rows > 0 and keep_row) to {} (format parquet)",
                    lit_path(&work.join("touched.parquet"))
                ))?;
                run.st().cp.phase = "write".into();
                run.save(true)?;
            }
            let dir = store.next_version_dir();
            let (inserted, rows_read) = {
                let st = run.st();
                (st.counts.inserted, st.counts.rows_read)
            };
            let people = short((existing.max(0) as u64 + inserted) as f64);
            let huge = {
                let mut st = run.st();
                let (mr, mb) = d.huge.unwrap_or((HUGE_IMPORT_ROWS, HUGE_IMPORT_BYTES));
                *st.cp.huge.get_or_insert(is_huge_import(rows_read, source_bytes, mr, mb))
            };
            if huge {
                // A very large file: no separate copy of its rows (it doubled the import's disk and temporary space).
                model.mark_source_not_kept(&ds.id, rows_read, source_bytes as u64, &job.id)?;
                let mut st = run.st();
                if !st.history.iter().any(|h| h.starts_with("Source rows not kept")) {
                    st.history.push(format!(
                        "Source rows not kept (very large file: {} rows, {}): rebuilds use these people's merged records, and merges of them can't be undone from the merge log",
                        short(rows_read as f64),
                        size(source_bytes)
                    ));
                }
            } else {
                let on_src = phase_timer("write", "Keeping this file's rows as source rows (never changed)".into(), 72.0, 1.0);
                // Without people found more than once there's no duplicates file: an empty one keeps the query simple.
                if !climbos_directory::local::store::list_dir(&merged).iter().any(|f| f.starts_with("dup-")) {
                    conn.run(&format!(
                        "copy (select null::varchar as g, null::bigint as id, null::bigint as new_rows, null::boolean as keep_row where false) to {} (format parquet)",
                        lit_path(&merged.join("dup-none.parquet"))
                    ))?;
                }
                let dupkeys = work.join("dupkeys.parquet");
                if !dupkeys.exists() {
                    conn.run(&format!(
                        "copy (select distinct g from read_parquet({}, union_by_name = true) where g is not null) to {} (format parquet)",
                        lit_path(&merged.join("dup-*.parquet")),
                        lit_path(&dupkeys)
                    ))?;
                }
                let rel = plan.source_rows(&merged.to_string_lossy(), &dupkeys.to_string_lossy(), token_at);
                model.write_source_rows(&rel, &ds.id, &job.id, &mut |sql| run_p(sql, &on_src))?;
                run.check()?;
                log_step(clock, "keeping this file's rows as source rows", Some(rows_read));
            }
            // Nothing to keep (an empty Directory and no usable row, e.g. every row a test or placeholder value): a
            // version with no files can't be read, so the current one stays and the import ends with nothing added.
            let kept = conn.rows(&format!("select count(*) as n from read_parquet({}, union_by_name = true) where keep_row", lit_path(&merged.join("*.parquet"))), &[])?;
            if first_num(&kept, "n") == 0.0 {
                let mut st = run.st();
                if !st.history.iter().any(|h| h.starts_with(NOTHING_TO_ADD)) {
                    st.history.push(format!("{NOTHING_TO_ADD}: none of the {} rows could be used (the rejects file says why)", short(rows_read as f64)));
                }
                return Ok(());
            }
            let on_write = phase_timer("write", format!("Writing {people} people, split by country"), 73.0, 4.0);
            let t1 = Instant::now();
            store.write_version(
                conn,
                &format!("(select * from read_parquet({}, union_by_name = true) where keep_row)", lit_path(&merged.join("*.parquet"))),
                &dir,
                &mut |sql| run_p(sql, &on_write),
                &mut |done, total| {
                    let remain = (t1.elapsed().as_millis() as f64 / done as f64) * (total - done) as f64;
                    let parts: Vec<String> = [format!("Sorting {people} people by id: file {done} of {total}"), left(remain)].into_iter().filter(|s| !s.is_empty()).collect();
                    run.stage("write", &parts.join(" · "), 77.0 + (done as f64 / total as f64) * 5.0);
                },
            )?;
            run.check()?;
            log_step(clock, "writing the directory", Some(existing.max(0) as u64 + inserted));
            run.stage("write", "Switching searches to the new version", 82.0);
            let jid = job.id.clone();
            store.switch_to(conn, &dir, move |m| {
                m.applied_jobs.push(jid);
                let n = m.applied_jobs.len();
                if n > 50 {
                    m.applied_jobs.drain(..n - 50);
                }
            })?;
            // Erasures that arrived while this ran are applied to the new files now.
            if !store.manifest().pending_erase.is_empty() {
                store.purge_erased()?;
            }
            Ok(())
        })?;
        {
            let mut st = run.st();
            if !st.history.iter().any(|h| h.starts_with(NOTHING_TO_ADD)) {
                st.history.push(format!("Wrote the directory ({})", size(store.manifest().bytes as f64)));
            }
            st.cp.phase = "finish".into();
        }
        run.save(true)?;
    }

    // ---------------------------------------------------------------- 4. finish
    run.stage("finish", "Saving the rejects file", 84.0);
    let rejects = store.root.join("rejects").join(format!("{}.csv", ds.id));
    let names = climbos_directory::local::store::list_dir(work);
    let staged_any = names.iter().any(|f| f.starts_with("stage-"));
    let parse_any = names.iter().any(|f| f.starts_with("prej-"));
    if staged_any || parse_any {
        let mut parts: Vec<String> = vec![];
        if staged_any {
            parts.push(format!(
                "select ord + 1 as row, {} as reason,
              coalesce(raw_email, '') as email, coalesce(raw_linkedin, '') as linkedin, coalesce(full_name, '') as name, coalesce(company_name, '') as company, '' as line
            from read_parquet({}) where reason is not null",
                reject_reason_sql("reason"),
                lit_path(&work.join("stage-*.parquet"))
            ));
        }
        if parse_any {
            parts.push(format!("select row, reason, '' as email, '' as linkedin, '' as name, '' as company, line from read_parquet({})", lit_path(&work.join("prej-*.parquet"))));
        }
        let _ = std::fs::create_dir_all(store.root.join("rejects"));
        let cc = conn_ref()?;
        cc.run(&format!("copy (select * from ({}) order by row) to {} (header, delimiter ',')", parts.join(" union all "), lit_path(&rejects)))?;
        let r = cc.rows(&format!("select count(*) as n from read_csv({}, header = true, all_varchar = true)", lit_path(&rejects)), &[])?;
        let n = first_num(&r, "n");
        if n == 0.0 {
            let _ = std::fs::remove_file(&rejects);
        } else {
            run.st().p.note = Some(format!("{} rejected rows listed in {}", short(n), rejects.to_string_lossy()));
        }
    }
    log_step(clock, "switching searches to the new version and saving the rejects file", None);
    if run.st().cp.after_done != Some(true) {
        // Its own connections from here: with this one closed, DuckDB can restart between steps.
        *c = None;
        // Indexes, companies, duplicates under other keys, linked workspace contacts (Plan 10.17).
        let t3 = Instant::now();
        let new_from = run.st().cp.new_from.unwrap_or_else(|| store.manifest().next_id);
        let touched = work.join("touched.parquet");
        let on_progress = |detail: &str, part: f64| {
            let secs = t3.elapsed().as_secs_f64().round() as i64;
            run.stage("finish", &format!("{detail}{}", if secs >= 5 { format!(" · {secs} s so far") } else { String::new() }), 85.0 + (part / 100.0) * 14.0);
        };
        let r = model.after_import(new_from, touched.exists().then_some(touched.as_path()), &on_progress, Some(&halt))?;
        log_step(clock, "indexes, companies, duplicates under other keys and the search table", None);
        {
            let mut st = run.st();
            st.history.push(format!("{} found under other keys and merged, {} to review", short(r.auto_merged as f64), short(r.review as f64)));
            st.cp.after_done = Some(true);
        }
        run.save(true)?;
    }
    run.stage("finish", "Updating the dataset", 99.0);
    let cts = run.st().counts.clone();
    pg.execute(
        "update public.directory_datasets set status = 'ready', error = null, file_path = null, imported_at = now(),
           rows_read = $2, rows_imported = $3, rows_merged = $4, rows_blocked = $5, rows_invalid = $6, rows_suppressed = $7, updated_at = now()
         where id = $1",
        &[json!(ds.id), json!(cts.rows_read), json!(cts.inserted), json!(cts.merged), json!(cts.blocked), json!(cts.invalid), json!(cts.suppressed)],
    )?;
    // An upload's copy only takes space now; a file chosen on this computer stays where it is.
    if let (None, Some(_), Some(src)) = (&local, &ds.file_path, &source) {
        let _ = std::fs::remove_file(src);
        let _ = std::fs::remove_file(format!("{}.__meta", src.to_string_lossy()));
    }
    ticker.stop();
    let fin = {
        let mut st = run.st();
        if !st.history.iter().any(|h| h == "Finishing") {
            st.history.push("Finishing".into());
        }
        st.p.stage = "Done".into();
        st.p.detail = format!(
            "{} new people, {} merged, {} region-blocked, {} unusable",
            short(cts.inserted as f64),
            short(cts.merged as f64),
            short(cts.blocked as f64),
            short(cts.invalid as f64)
        );
        st.p.percent = 100.0;
        st.snapshot(false)
    };
    pg.execute(
        "update public.directory_jobs set status = 'done', result = $2::jsonb, progress = $2::jsonb, error = null, finished_at = now(), updated_at = now()
          where id = $1 and status = 'running'",
        &[json!(job.id), json!(fin.to_string())],
    )?;
    let _ = std::fs::remove_dir_all(work);
    boost_log(&format!(
        "[directory] import {label}: done, {}",
        whole.done(&format!("{} new and {} merged from", short(cts.inserted as f64), short(cts.merged as f64)), Some(cts.rows_read))
    ));
    let bytes = dir_bytes(&store.root.join(store.manifest().people.unwrap_or_default()));
    (d.log)(
        "info",
        "directory import done",
        &json!({ "job": job.id, "rows_read": cts.rows_read, "inserted": cts.inserted, "merged": cts.merged, "blocked": cts.blocked, "invalid": cts.invalid, "suppressed": cts.suppressed, "cleaned": cts.cleaned, "bytes": bytes }),
    );
    if let Some(f) = &d.on_done {
        if let Err(e) = f(&ds.id, &job.id) {
            (d.log)("warn", "after-import step failed", &json!({ "job": job.id, "error": e }));
        }
    }
    Ok(())
}

/// The history line of an import that had no usable row.
const NOTHING_TO_ADD: &str = "Nothing to add";

fn now_ms() -> i64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis() as i64).unwrap_or(0)
}

/// Before another attempt: removes what a failed one left (its staging folder, a half-written source rows file or
/// not-kept mark of this job, a people version it was writing), so the next attempt starts from a clean slate.
pub fn clean_up_attempt(store: &DirectoryStore, model: &DirectoryModel, job_id: &str, dataset_id: Option<&str>, work: &Path) {
    let _ = std::fs::remove_dir_all(work);
    if let Some(ds) = dataset_id {
        let dir = model.source_root.join(format!("ds={ds}"));
        for f in [format!("{job_id}.parquet"), format!("{job_id}.parquet.tmp")] {
            let _ = std::fs::remove_file(dir.join(f));
        }
        let mark = dir.join(NOT_KEPT_FILE);
        let mine = std::fs::read_to_string(&mark).ok().and_then(|t| serde_json::from_str::<Value>(&t).ok()).is_some_and(|v| v.get("job").and_then(Value::as_str) == Some(job_id));
        if mine {
            let _ = std::fs::remove_file(mark);
        }
    }
    let next = store.next_version_dir();
    if Some(&next) != store.manifest().people.as_ref() {
        let _ = std::fs::remove_dir_all(store.root.join(next));
    }
}

// ------------------------------------------------------------------------------------------------ the merge

const FIELDS: [&str; 17] = [
    "email_domain", "full_name", "first_name", "last_name", "title", "company_name", "company_domain", "website", "phone", "linkedin_url", "city", "state", "country",
    "job_start_date", "seniority", "department", "geo",
];
/// Staged columns a merge field is read from when they differ: the merged record keeps only what a seniority or
/// department column said.
fn staged_col(f: &str) -> &str {
    match f {
        "seniority" => "seniority_column",
        "department" => "department_column",
        other => other,
    }
}
/// Places filled from coordinates get their own, lower-ranked source ("geo:ds:<id>").
const GEO_PLACES: [&str; 3] = ["city", "state", "country"];

/// Merges the staged rows with the current directory by the field rules of Plan 10.17 (import.ts mergeSql): one person
/// per email (per LinkedIn profile when there is no email), and a new row whose email or LinkedIn profile already
/// belongs to someone stored, as their address or one of their other addresses, goes to that person (found through
/// the key indexes, `key_map`). For each field the best value wins: verified, then the more trusted source, then the
/// newer, then the earlier row of the file; every field keeps its provenance token. Blocked stays blocked; every
/// dataset is kept in dataset_ids. With keep_blocked off, blocked people who aren't stored already are counted and
/// left out, and blocked rows only mark people already stored as blocked.
///
/// In steps, so memory stays within the cap at any size: find_dups (the groups that occur more than once), singles
/// (everyone else, copied through untouched), split_dups (the rows of people found more than once, split into buckets)
/// and merge_bucket (one bucket merged field by field). New people get id next_id + their row's place in the file. The
/// output keeps helper columns (g, existed, new_rows, new_blocked, keep_row) for the counts and the source rows.
pub struct MergePlan {
    ds: String,
    next: i64,
    keep_blocked: bool,
    tok: String,
    ex: String,
    nw: String,
    staged: String,
    tk: String,
    sparse_tk: String,
    key_map_file: String,
}

const KEY: &str = "case when email is not null then 'e:' || email else 'l:' || linkedin_url end";

fn copy_to(sql: &str, out: &str) -> String {
    // Small row groups: each writing thread buffers one in memory, outside DuckDB's cap, and these rows are wide.
    format!("copy ({sql}) to {} (format parquet, compression zstd, row_group_size 20000)", lit(out))
}

impl MergePlan {
    pub fn new(store: &DirectoryStore, staged: &str, dataset_id: &str, keep_blocked: bool, tok: &str, key_map_file: &str, next: Option<i64>) -> MergePlan {
        let m = store.manifest();
        let next = next.unwrap_or(m.next_id);
        let erased = &m.pending_erase;
        let not_erased =
            if erased.is_empty() { String::new() } else { format!("and (email is null or email not in ({}))", erased.iter().map(|e| lit(e)).collect::<Vec<_>>().join(", ")) };
        let hide = |col: &str| if keep_blocked { col.to_string() } else { format!("case when not region_blocked then {col} end") };
        let ex = format!("(select 'i:' || id as g, * from {} where true {not_erased})", store.people_sql());
        let nw0 = format!(
            "(select {KEY} as k, email, {}, coalesce(domain_from_email, false) as domain_from_email,
      {}, region_blocked, {} as extra, ord
    from read_parquet({}) where reason is null)",
            FIELDS.iter().map(|f| format!("{} as {f}", hide(staged_col(f)))).collect::<Vec<_>>().join(", "),
            GEO_PLACES.iter().map(|p| format!("coalesce(place_from_geo.{p}, false) as {p}_geo")).collect::<Vec<_>>().join(", "),
            hide("extra"),
            lit(staged)
        );
        let nw = format!("(select coalesce('i:' || m.id, n.k) as g, n.* from {nw0} n left join read_parquet({}) m on m.k = n.k)", lit(key_map_file));
        let tokl = lit(tok);
        // A company domain taken from the email address gets its own, lower-ranked source ("email:ds:<id>").
        let geo_tok = lit(&format!("geo:{tok}"));
        let email_tok = lit(&format!("email:{tok}"));
        let tk = tok_struct(
            &tokl,
            |f| if f == "email_status" { None } else { Some(f.to_string()) },
            |f| {
                if f == "company_domain" {
                    Some(format!("case when domain_from_email then {email_tok} else {tokl} end"))
                } else if GEO_PLACES.contains(&f) {
                    Some(format!("case when {f}_geo then {geo_tok} else {tokl} end"))
                } else {
                    None
                }
            },
        );
        let sparse_tk = format!(
            "{{{}}}::{}",
            MERGE_FIELDS
                .iter()
                .map(|f| {
                    let v = if *f == "company_domain" {
                        format!("case when domain_from_email and company_domain is not null then {email_tok} end")
                    } else if GEO_PLACES.contains(f) {
                        format!("case when {f}_geo and {f} is not null then {geo_tok} end")
                    } else {
                        "null::varchar".into()
                    };
                    format!("'{f}': {v}")
                })
                .collect::<Vec<_>>()
                .join(", "),
            prov_type()
        );
        MergePlan { ds: lit(dataset_id), next, keep_blocked, tok: tokl, ex, nw, staged: staged.into(), tk, sparse_tk, key_map_file: key_map_file.into() }
    }

    fn keep(&self, col: &str) -> String {
        if self.keep_blocked { "true".into() } else { format!("not {col}") }
    }

    /// Which stored person each new key belongs to: from the key indexes (email, social relations), or (before they
    /// are built) the people themselves.
    pub fn key_map(&self, index_rel: Option<(&str, &str)>) -> String {
        let ex = &self.ex;
        let src = match index_rel {
            Some((email, social)) => format!(
                "select 'e:' || k as k, id from {email} union all
                select 'l:https://www.linkedin.com/in/' || split_part(k, 'linkedin.com/in/', 2), id from {social} where starts_with(k, 'linkedin.com/in/')"
            ),
            None => format!(
                "select 'e:' || email as k, id from {ex} where email is not null union all
                select 'e:' || unnest(other_emails), id from {ex} where other_emails is not null union all
                select 'l:' || linkedin_url, id from {ex} where linkedin_url is not null"
            ),
        };
        copy_to(
            &format!(
                "with nk as (select distinct {KEY} as k from read_parquet({}) where reason is null),
         src as ({src})
         select nk.k, min(src.id) as id from nk join src on src.k = nk.k
         where src.id in (select id from {ex}) group by nk.k",
                lit(&self.staged)
            ),
            &self.key_map_file,
        )
    }

    pub fn find_dups(&self) -> String {
        format!(
            "
create or replace temp table dup_keys as
with nk as (select g, count(*) as n from {} group by g)
select g, n from nk where n > 1 or starts_with(g, 'i:')",
            self.nw
        )
    }

    /// People stored and not in this file (unchanged), ids lo..hi.
    pub fn singles_stored(&self, out: &str, lo: i64, hi: i64) -> String {
        copy_to(
            &format!(
                "select id, email, {}, region_blocked, email_status, extra, dataset_ids, created_at, updated_at, prov, src_tok, other_emails, other_phones, merged_ids, emails,
  g, true as existed, 0::bigint as new_rows, false as new_blocked, true as keep_row
from {} e where e.id between {lo} and {hi} and e.g not in (select g from dup_keys)",
                FIELDS.join(", "),
                self.ex
            ),
            out,
        )
    }

    /// New people listed once, rows lo..hi.
    pub fn singles_new(&self, out: &str, lo: i64, hi: i64) -> String {
        let fields: Vec<String> =
            FIELDS.iter().map(|f| if *f == "email_domain" { "case when email_kind(email) = 'role' then null else email_domain end as email_domain".to_string() } else { f.to_string() }).collect();
        copy_to(
            &format!(
                "select {} + ord as id,
  -- A role inbox (info@, sales@...) is kept among the addresses but never as the person's own.
  case when email_kind(email) = 'role' then null else email end as email,
  {},
  region_blocked, 'unverified' as email_status, coalesce(extra, '{{}}') as extra,
  [{}] as dataset_ids, now()::timestamp as created_at, now()::timestamp as updated_at,
  -- One source for everything (src_tok); prov only where it differs: a company domain taken from the email.
  {} as prov, {} as src_tok,
  case when email_kind(email) = 'role' then [email] end as other_emails, null::varchar[] as other_phones, null::bigint[] as merged_ids,
  case when email_kind(email) = 'role' then [{{'email': email, 'kind': 'role', 'source': {}, 'status': 'unverified'}}]::{EMAILS_TYPE} end as emails,
  g, false as existed, 1::bigint as new_rows, region_blocked as new_blocked, {} as keep_row
from {} n where n.ord between {lo} and {hi} and n.g not in (select g from dup_keys)",
                self.next,
                fields.join(", "),
                self.ds,
                self.sparse_tk,
                self.tok,
                self.tok,
                self.keep("region_blocked"),
                self.nw
            ),
            out,
        )
    }

    /// The rows of people found more than once, with their bucket (written out by partitioned_copy).
    pub fn split_dups_select(&self, buckets: u64) -> String {
        let rest: Vec<String> = MERGE_FIELDS.iter().filter(|f| **f != "email" && **f != "email_status").map(|f| format!("n.{f}")).collect();
        let keep = self.keep("n.region_blocked");
        format!(
            "select *, hash(g) % {buckets} as bucket from (
  select *, null::boolean as used from {}
  union all by name
  select n.g, n.ord + 1 as sk, 'row' as src, null::bigint as id, n.email, {},
    null::varchar as email_status, {} as tk, n.region_blocked, n.extra,
    case when {keep} then [{}] else []::varchar[] end as dataset_ids,
    null::varchar[] as other_emails, null::varchar[] as other_phones, null::bigint[] as merged_ids, now()::timestamp as created_at, now()::timestamp as updated_at,
    {keep} as used
  from {} n semi join dup_keys d on d.g = n.g)",
            record_candidates(&format!("(select e.* from {} e semi join dup_keys d on d.g = e.g)", self.ex), Some("g")),
            rest.join(", "),
            self.tk,
            self.ds,
            self.nw
        )
    }

    pub fn merge_bucket(&self, files: &str, out: &str) -> String {
        let extra = vec![
            ("bool_or(src = 'record')".to_string(), "existed".to_string()),
            ("count(*) filter (where src = 'row')".to_string(), "new_rows".to_string()),
            ("coalesce(bool_or(src = 'row' and region_blocked), false)".to_string(), "new_blocked".to_string()),
        ];
        let groups = merge_group_sql(&format!("(select * from read_parquet({}, hive_partitioning = false))", lit(files)), &extra);
        copy_to(
            &format!(
                "select *, existed or {} as keep_row from ({})",
                self.keep("new_blocked"),
                merged_people_sql(&groups, &format!("{} + first_row - 1", self.next), &["g", "existed", "new_rows", "new_blocked"])
            ),
            out,
        )
    }

    /// The source rows of this file: each row as read, with the person it went to (people kept only). A person listed
    /// once has id next_id + their row's place (as singles_new gives it), so only rows of people found more than once
    /// are looked up, among the merged duplicates.
    pub fn source_rows(&self, merged_dir: &str, dup_keys_file: &str, imported_at_ms: i64) -> String {
        let rest: Vec<String> = MERGE_FIELDS.iter().filter(|f| **f != "email" && **f != "email_status").map(|f| format!("n.{f}")).collect();
        let cols = format!(
            "{} as dataset_id, n.ord + 1 as row, epoch_ms({imported_at_ms}::bigint) as imported_at,
         n.email, {}, null::varchar as email_status,
         {} as tok, {} as tk, n.region_blocked, n.extra",
            self.ds,
            rest.join(", "),
            self.tok,
            self.sparse_tk
        );
        // One pass over the file's rows: a person found more than once takes the merged person's id, everyone else
        // next_id + their place.
        format!(
            "(select coalesce(m.id, {} + n.ord) as person_id, {cols} from {} n
         left join (select g, id from read_parquet({}, union_by_name = true) where new_rows > 0 and keep_row) m on m.g = n.g
         left join (select distinct g from read_parquet({})) d on d.g = n.g
         where m.id is not null or (d.g is null {}))",
            self.next,
            self.nw,
            lit(&format!("{merged_dir}/dup-*.parquet")),
            lit(dup_keys_file),
            if self.keep_blocked { "" } else { "and not n.region_blocked" }
        )
    }
}
