//! Moving the clean-up's machine results out of Postgres into the value cache (ai-clean/move.ts), once for existing
//! installs and whenever a teammate's Mac on an older climbOS syncs some in.
//!
//! Until 1.2.06 every value the pass worked on was a row of public.directory_clean_values, and every write of one was
//! also a team sync change and a version entry. This:
//!   1. reads those rows by key, 5,000 at a time, and writes them into the cache (50,000 per file);
//!   2. after each file is safely in the cache, deletes its rows from Postgres 5,000 at a time, with team sync's capture
//!      off (no delete goes to teammates: each Mac moves its own) and their version entries;
//!   3. deletes the sync log's copies of rows with a machine status, 20,000 log entries at a time;
//!   4. shrinks the table (VACUUM FULL when what's left is small, else a plain VACUUM), and VACUUMs the sync log.
//!
//! Rows people decided on (accepted, rejected, undone) stay where they are. Each step saves where it got to, so a quit
//! or a crash carries on from there; a part written twice is merged (the newer row wins).
//!
//! Turning capture off (session_replication_role = replica) needs the cluster owner: climbos_app can't, so the
//! deletes, the sync log steps and the vacuum run on the owner's connection (`Pg::owner`). Without one the deletes are
//! captured (teammates drop the same machine rows and work them out again: slower for them, never wrong).

use std::sync::Arc;
use std::time::Instant;

use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};

use climbos_directory::aiclean::cache::{CacheRow, ValueCache, WriteMode};
use climbos_directory::local::duckdb::DuckConn;

use crate::db::{QueryRequest, Service};
use crate::directory::merged::ModelLog;
use crate::directory::pg::{plain, Pg, PgError, Row};

/// Key ranges (from, to] read into the cache but not yet deleted from Postgres.
type Ranges = Vec<((String, String), (String, String))>;

pub const MACHINE_STATUSES: [&str; 3] = ["auto", "review", "none"];
const TABLE: &str = "public.directory_clean_values";

/// Where the move got to (saved with the job's progress, so a quit carries on).
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct MoveProgress {
    /// The last key whose rows are out of Postgres.
    pub after: Option<(String, String)>,
    pub moved: i64,
    /// About how many rows were there when it started (the planner's estimate; for the bar).
    pub total: i64,
    /// The last sync log entry looked at, and the newest when the step started.
    pub log_after: i64,
    pub log_max: Option<i64>,
    pub log_deleted: i64,
    /// "rows", "log", "vacuum" or "done".
    pub step: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ms: Option<i64>,
}

pub fn fresh_move() -> MoveProgress {
    MoveProgress { step: "rows".into(), ..Default::default() }
}

/// True when Postgres still holds machine results to move (old install, or synced in from an older climbOS).
pub fn machine_rows_left(pg: &Pg) -> Result<bool, PgError> {
    Ok(pg.value(&format!("select exists (select 1 from {TABLE} where status in ('auto', 'review', 'none')) as x"), &[], "x")? == json!(true))
}

/// At startup: when Postgres still holds machine results and no clean-up job is waiting or running (any job moves them
/// first), queues one that moves them and then updates searches. Returns its id, or None.
pub fn queue_ai_clean_move(pg: &Pg, dispatch: bool) -> Result<Option<String>, PgError> {
    if !machine_rows_left(pg)? {
        return Ok(None);
    }
    if !pg.query("select id from public.directory_jobs where kind = 'directory_ai_clean' and status in ('queued', 'running') order by created_at limit 1", &[])?.is_empty() {
        return Ok(None);
    }
    let id = pg.value(
        "insert into public.directory_jobs (kind, payload, progress) values ('directory_ai_clean', $1::jsonb, $2::jsonb) returning id::text as id",
        &[
            json!(json!({ "mode": "apply", "move": true }).to_string()),
            json!(json!({ "stage": "Waiting to start", "detail": "Moving the clean-up's values out of the database into files", "percent": 0 }).to_string()),
        ],
        "id",
    )?;
    let id = id.as_str().unwrap_or_default().to_string();
    if dispatch {
        let _ = pg.query("select public.dispatch_directory_job($1::uuid)", &[json!(id)]);
    }
    Ok(Some(id))
}

// ------------------------------------------------------------------------------------------------ the owner's connection

fn block<F: std::future::Future>(f: F) -> F::Output {
    tauri::async_runtime::block_on(f)
}

fn rows_of(r: crate::db::QueryResult) -> Vec<Row> {
    r.rows.into_iter().filter_map(|v| if let Value::Object(o) = plain(v) { Some(o) } else { None }).collect()
}

/// The owner's service when the app has one (schema rights, session_replication_role), else the app's.
fn owner(pg: &Pg) -> &Arc<Service> {
    pg.owner.as_ref().unwrap_or(&pg.svc)
}

/// One statement on the owner's connection (no role switch).
fn owner_query(pg: &Pg, sql: &str, params: &[Value]) -> Result<Vec<Row>, PgError> {
    let req = QueryRequest { sql: sql.into(), params: params.to_vec(), role: None, ..Default::default() };
    Ok(rows_of(block(owner(pg).query(&req))?))
}

/// A transaction on the owner's connection; `quiet` turns team sync's capture off inside it.
fn owner_tx<T>(pg: &Pg, quiet: bool, f: impl FnOnce(&dyn Fn(&str, &[Value]) -> Result<Vec<Row>, PgError>) -> Result<T, PgError>) -> Result<T, PgError> {
    let svc = owner(pg).clone();
    let id = block(svc.begin(None, None))?;
    let run = |sql: &str, params: &[Value]| -> Result<Vec<Row>, PgError> { Ok(rows_of(block(svc.tx_query(&id, sql, params, false))?)) };
    let out = (|| {
        if quiet {
            block(svc.tx_exec(&id, "set local session_replication_role = replica"))?;
        }
        f(&run)
    })();
    match out {
        Ok(v) => {
            block(svc.commit(&id))?;
            Ok(v)
        }
        Err(e) => {
            let _ = block(svc.rollback(&id));
            Err(e)
        }
    }
}

// ------------------------------------------------------------------------------------------------ the move

pub struct MoveDeps<'a> {
    pub pg: &'a Pg,
    pub cache: &'a ValueCache,
    pub connect: &'a dyn Fn() -> Result<DuckConn, String>,
    /// Saved with the job after every step (resumable).
    pub save: &'a dyn Fn(&MoveProgress),
    pub on_stage: &'a dyn Fn(&str, f64),
    pub stop: &'a dyn Fn() -> bool,
    pub log: Option<ModelLog>,
    /// Rows read from Postgres and deleted per statement.
    pub page_rows: usize,
    /// Rows per cache file.
    pub flush_rows: usize,
    /// Sync log entries looked at per statement.
    pub log_rows: i64,
    /// VACUUM FULL only when at most this many rows are left (the rewrite copies just those).
    pub full_vacuum_max_rows: i64,
}

impl<'a> MoveDeps<'a> {
    pub fn new(pg: &'a Pg, cache: &'a ValueCache, connect: &'a dyn Fn() -> Result<DuckConn, String>, save: &'a dyn Fn(&MoveProgress), on_stage: &'a dyn Fn(&str, f64), stop: &'a dyn Fn() -> bool) -> Self {
        MoveDeps { pg, cache, connect, save, on_stage, stop, log: None, page_rows: 5_000, flush_rows: 50_000, log_rows: 20_000, full_vacuum_max_rows: 200_000 }
    }

    fn info(&self, msg: &str, meta: Value) {
        if let Some(l) = &self.log {
            l("info", msg, &meta);
        }
    }

    fn warn(&self, msg: &str, meta: Value) {
        if let Some(l) = &self.log {
            l("warn", msg, &meta);
        }
    }
}

fn short(n: f64) -> String {
    if n >= 1e6 {
        format!("{:.1}M", n / 1e6)
    } else if n >= 1e4 {
        format!("{}k", (n / 1e3).round() as i64)
    } else {
        format!("{}", n as i64)
    }
}

fn s(r: &Map<String, Value>, k: &str) -> Option<String> {
    match r.get(k) {
        None | Some(Value::Null) => None,
        Some(Value::String(x)) => Some(x.clone()),
        Some(v) => Some(v.to_string()),
    }
}

fn n(r: &Map<String, Value>, k: &str) -> f64 {
    match r.get(k) {
        Some(Value::Number(x)) => x.as_f64().unwrap_or(0.0),
        Some(Value::String(x)) => x.parse().unwrap_or(0.0),
        _ => 0.0,
    }
}

/// Runs (or carries on) the move. Returns false when stopped part-way.
pub fn move_to_cache(d: &MoveDeps, p: &mut MoveProgress) -> Result<bool, String> {
    let pg = d.pg;
    let t0 = Instant::now();
    let mut timings: Vec<(&str, u128)> = vec![];
    // (Team sync's tables belong to the owner: looked at on the owner's connection.)
    let has_sync = owner_query(pg, "select to_regclass('climbos_sync.changes')::text as t", &[])?.first().and_then(|r| r.get("t")).is_some_and(|t| !t.is_null());
    // Turning team sync's capture off needs the right to set session_replication_role (the cluster owner has it).
    let quiet = match owner_tx(pg, true, |_| Ok(())) {
        Ok(()) => true,
        Err(e) => {
            d.warn("directory ai clean-up: moving values with team sync's capture on", json!({ "error": e.message }));
            false
        }
    };

    // ------------------------------------------------------------ 1-2. rows into the cache, then out of Postgres
    if p.step == "rows" {
        let t = Instant::now();
        if p.total == 0 {
            let est = n(&pg.query(&format!("select greatest(reltuples, 0)::float8 as n from pg_class where oid = '{TABLE}'::regclass"), &[])?.into_iter().next().unwrap_or_default(), "n");
            p.total = (est.round() as i64).max(1);
        }
        let mut after = p.after.clone().unwrap_or_default();
        // Pages read into the cache's buffer but not yet deleted from Postgres: (from, to] key ranges.
        let mut ranges: Ranges = vec![];
        let delete_pages = |ranges: &mut Ranges, p: &mut MoveProgress| -> Result<(), String> {
            for (from, to) in ranges.iter() {
                owner_tx(pg, quiet, |run| {
                    let sql = if has_sync {
                        format!(
                            "with gone as (delete from {TABLE} where (field, value_key) > ($1, $2) and (field, value_key) <= ($3, $4) and status in ('auto', 'review', 'none') returning field, value_key)
                             delete from climbos_sync.versions v using gone g where v.tbl = '{TABLE}' and v.pk = jsonb_build_object('field', g.field, 'value_key', g.value_key)"
                        )
                    } else {
                        format!("delete from {TABLE} where (field, value_key) > ($1, $2) and (field, value_key) <= ($3, $4) and status in ('auto', 'review', 'none')")
                    };
                    run(&sql, &[json!(from.0), json!(from.1), json!(to.0), json!(to.1)]).map(|_| ())
                })?;
                p.after = Some(to.clone());
            }
            // (Starting again from an earlier key is harmless: rows already moved aren't there any more.)
            if !ranges.is_empty() {
                (d.save)(p);
            }
            ranges.clear();
            Ok(())
        };
        let flush = |ranges: &mut Ranges, p: &mut MoveProgress| -> Result<(), String> {
            if d.cache.pending() > 0 {
                let c = (d.connect)()?;
                d.cache.flush(&c, WriteMode::Absorb)?;
                d.cache.compact_if_many(&c, 16)?;
            }
            delete_pages(ranges, p)
        };
        loop {
            if (d.stop)() {
                flush(&mut ranges, p)?;
                return Ok(false);
            }
            let rows = pg.query(
                &format!(
                    "select field, value_key, value, suggestion::text as suggestion, context::text as context, cleaned_by, confidence, model, pipeline, stage, status, reason, rows_seen,
                            first_dataset::text as first_dataset, run_id::text as run_id, batch, (extract(epoch from updated_at) * 1000)::bigint as updated_at
                       from {TABLE} where (field, value_key) > ($1, $2) order by field, value_key limit {}",
                    d.page_rows
                ),
                &[json!(after.0), json!(after.1)],
            )?;
            if rows.is_empty() {
                break;
            }
            let last = rows.last().unwrap();
            let to = (s(last, "field").unwrap_or_default(), s(last, "value_key").unwrap_or_default());
            let machine: Vec<CacheRow> = rows
                .iter()
                .filter(|x| s(x, "status").is_some_and(|st| MACHINE_STATUSES.contains(&st.as_str())))
                .map(|x| {
                    let at = n(x, "updated_at") as i64;
                    CacheRow {
                        field: s(x, "field").unwrap_or_default(),
                        value_key: s(x, "value_key").unwrap_or_default(),
                        value: s(x, "value").unwrap_or_default(),
                        suggestion: s(x, "suggestion"),
                        context: s(x, "context").unwrap_or_else(|| "{}".into()),
                        cleaned_by: s(x, "cleaned_by").unwrap_or_default(),
                        confidence: n(x, "confidence"),
                        model: s(x, "model").unwrap_or_default(),
                        pipeline: s(x, "pipeline").unwrap_or_default(),
                        stage: n(x, "stage") as i64,
                        status: s(x, "status").unwrap_or_default(),
                        reason: s(x, "reason"),
                        rows_seen: n(x, "rows_seen") as i64,
                        first_dataset: s(x, "first_dataset"),
                        run_id: s(x, "run_id"),
                        batch: n(x, "batch") as i64,
                        first_at: at,
                        status_at: at,
                        updated_at: at,
                    }
                })
                .collect();
            p.moved += machine.len() as i64;
            d.cache.add(machine);
            ranges.push((after.clone(), to.clone()));
            after = to;
            let of = p.total.max(p.moved) as f64;
            (d.on_stage)(&format!("Moving the clean-up's values out of the database into files: {} of about {}", short(p.moved as f64), short(of)), (p.moved as f64 / of * 0.9).min(0.9));
            if d.cache.pending() >= d.flush_rows {
                flush(&mut ranges, p)?;
            }
        }
        flush(&mut ranges, p)?;
        let c = (d.connect)()?;
        d.cache.compact(&c, &[])?;
        drop(c);
        p.step = if has_sync { "log".into() } else { "vacuum".into() };
        (d.save)(p);
        timings.push(("rows", t.elapsed().as_millis()));
    }

    // ------------------------------------------------------------ 3. the sync log's copies
    if p.step == "log" {
        let t = Instant::now();
        if p.log_max.is_none() {
            p.log_max = Some(n(&owner_query(pg, "select max(seq)::text as n from climbos_sync.changes", &[])?.into_iter().next().unwrap_or_default(), "n") as i64);
        }
        let max = p.log_max.unwrap_or(0);
        while p.log_after < max {
            if (d.stop)() {
                return Ok(false);
            }
            let to = max.min(p.log_after + d.log_rows);
            // Each origin's newest entry is noted first, so what this Mac tells peers it has stays the same.
            let r = owner_query(
                pg,
                &format!(
                    "with gone as (
           delete from climbos_sync.changes where seq > $1 and seq <= $2 and tbl = '{TABLE}' and op = 'upsert' and row->>'status' in ('auto', 'review', 'none')
           returning origin, hlc),
         noted as (
           insert into climbos_sync.received (origin, hlc) select origin, max(hlc) from gone group by origin
           on conflict (origin) do update set hlc = greatest(climbos_sync.received.hlc, excluded.hlc))
         select count(*)::int as n from gone"
                ),
                &[json!(p.log_after), json!(to)],
            )?;
            p.log_deleted += r.first().map(|x| n(x, "n") as i64).unwrap_or(0);
            p.log_after = to;
            (d.on_stage)(&format!("Clearing team sync's copies of those values: {} of {} log entries looked at", short(p.log_after as f64), short(max as f64)), 0.9 + (p.log_after as f64 / (max.max(1)) as f64) * 0.05);
            (d.save)(p);
        }
        p.step = "vacuum".into();
        (d.save)(p);
        timings.push(("log", t.elapsed().as_millis()));
    }

    // ------------------------------------------------------------ 4. shrink
    if p.step == "vacuum" {
        let t = Instant::now();
        (d.on_stage)("Giving the database's space back", 0.96);
        let left = n(&pg.query(&format!("select count(*)::int as n from {TABLE}"), &[])?.into_iter().next().unwrap_or_default(), "n") as i64;
        let full = left <= d.full_vacuum_max_rows;
        let mut tables = vec![TABLE];
        if has_sync {
            tables.extend(["climbos_sync.versions", "climbos_sync.changes"]);
        }
        for name in tables {
            if (d.stop)() {
                return Ok(false);
            }
            let ts = Instant::now();
            // Only the clean-up's table is rewritten (what's left is small); the sync log keeps the team's other changes.
            let sql = if name == TABLE && full { format!("vacuum (full, analyze) {name}") } else { format!("vacuum (analyze) {name}") };
            match block(owner(pg).exec(&sql, None)) {
                Ok(_) => d.info(
                    "directory ai clean-up: vacuumed",
                    json!({ "table": name, "full": name == TABLE && full, "rows_left": if name == TABLE { json!(left) } else { Value::Null }, "ms": ts.elapsed().as_millis() as u64 }),
                ),
                Err(e) => d.warn("directory ai clean-up: vacuum failed", json!({ "table": name, "error": e.message })),
            }
        }
        p.step = "done".into();
        timings.push(("vacuum", t.elapsed().as_millis()));
    }
    p.ms = Some(p.ms.unwrap_or(0) + t0.elapsed().as_millis() as i64);
    (d.save)(p);
    let mut meta = json!({ "moved": p.moved, "sync_log_deleted": p.log_deleted, "ms": t0.elapsed().as_millis() as u64 });
    for (k, v) in timings {
        meta[format!("{k}_ms")] = json!(v as u64);
    }
    d.info("directory ai clean-up: moved values to files", meta);
    Ok(true)
}
