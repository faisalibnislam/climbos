//! The AI clean-up's value cache on disk (ai-clean/cache.ts, decided 2026-12-02, "Faster AI clean-up").
//!
//! One row per distinct value the pass worked on (title, company name variant, industry text, place text): the
//! suggestion, who made it (rule, e5, gliner, qwen), how sure, the pipeline it was worked out with, its stage and the
//! machine's status (auto, review, none). Parquet files under <directory>/aiclean/values/, read and written with DuckDB:
//!
//!   manifest.json      { version, seq, base, deltas[] }, written atomically
//!   base-v<N>.parquet  every value, sorted by field and key
//!   d<seq>.parquet     changes since the base (each key once per file; the highest seq wins)
//!
//! Only the clean-up job writes here (one runs at a time). Readers read whatever the manifest names when they start;
//! files a new manifest no longer names are deleted 30 s later. What people decide stays in Postgres (the app's
//! effective.rs); the cache only holds what the machine worked out, which each Mac can work out again.

use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::Duration;

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

use crate::local::duckdb::DuckConn;
use crate::local::sql::{lit, lit_path};
use crate::local::store::iso_now;

/// A value as the machine left it. suggestion and context are JSON text; times are milliseconds since 1970.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct CacheRow {
    pub field: String,
    pub value_key: String,
    pub value: String,
    pub suggestion: Option<String>,
    pub context: String,
    pub cleaned_by: String,
    pub confidence: f64,
    pub model: String,
    pub pipeline: String,
    /// 1 rules done, 2 models done, 3 finished.
    pub stage: i64,
    pub status: String,
    pub reason: Option<String>,
    pub rows_seen: i64,
    pub first_dataset: Option<String>,
    pub run_id: Option<String>,
    pub batch: i64,
    /// When the value was first worked out on this Mac (kept across later writes).
    pub first_at: i64,
    /// When its machine status last changed (kept while the status stays): what a bulk decision is compared with.
    pub status_at: i64,
    pub updated_at: i64,
}

fn num(r: &Map<String, Value>, k: &str) -> f64 {
    crate::local::sql::num(r, k)
}

fn opt(r: &Map<String, Value>, k: &str) -> Option<String> {
    match r.get(k) {
        None | Some(Value::Null) => None,
        Some(Value::String(s)) => Some(s.clone()),
        Some(v) => Some(v.to_string()),
    }
}

impl CacheRow {
    /// A row read back with DuckDB (the cache's columns).
    pub fn from_row(r: &Map<String, Value>) -> CacheRow {
        CacheRow {
            field: opt(r, "field").unwrap_or_default(),
            value_key: opt(r, "value_key").unwrap_or_default(),
            value: opt(r, "value").unwrap_or_default(),
            suggestion: opt(r, "suggestion"),
            context: opt(r, "context").unwrap_or_else(|| "{}".into()),
            cleaned_by: opt(r, "cleaned_by").unwrap_or_default(),
            confidence: num(r, "confidence"),
            model: opt(r, "model").unwrap_or_default(),
            pipeline: opt(r, "pipeline").unwrap_or_default(),
            stage: num(r, "stage") as i64,
            status: opt(r, "status").unwrap_or_default(),
            reason: opt(r, "reason"),
            rows_seen: num(r, "rows_seen") as i64,
            first_dataset: opt(r, "first_dataset"),
            run_id: opt(r, "run_id"),
            batch: num(r, "batch") as i64,
            first_at: num(r, "first_at") as i64,
            status_at: num(r, "status_at") as i64,
            updated_at: num(r, "updated_at") as i64,
        }
    }
}

/// The columns of every cache file, in order, with their DuckDB types.
pub const CACHE_COLUMNS: [(&str, &str); 20] = [
    ("field", "VARCHAR"),
    ("value_key", "VARCHAR"),
    ("value", "VARCHAR"),
    ("suggestion", "VARCHAR"),
    ("context", "VARCHAR"),
    ("cleaned_by", "VARCHAR"),
    ("confidence", "DOUBLE"),
    ("model", "VARCHAR"),
    ("pipeline", "VARCHAR"),
    ("stage", "INTEGER"),
    ("status", "VARCHAR"),
    ("reason", "VARCHAR"),
    ("rows_seen", "BIGINT"),
    ("first_dataset", "VARCHAR"),
    ("run_id", "VARCHAR"),
    ("batch", "INTEGER"),
    ("first_at", "BIGINT"),
    ("status_at", "BIGINT"),
    ("updated_at", "BIGINT"),
    ("seq", "BIGINT"),
];

/// The columns of a row (all but seq).
pub fn row_columns() -> &'static [(&'static str, &'static str)] {
    &CACHE_COLUMNS[..19]
}

fn column_list() -> String {
    CACHE_COLUMNS.iter().map(|(c, _)| *c).collect::<Vec<_>>().join(", ")
}

/// The columns compared to tell whether a write changes anything (rows_seen counts only when it grows).
const COMPARED: [&str; 10] = ["value", "suggestion", "context", "cleaned_by", "confidence", "model", "pipeline", "stage", "status", "reason"];

/// An empty relation with the cache's columns.
pub fn empty_cache_sql() -> String {
    format!("(select {} where false)", CACHE_COLUMNS.iter().map(|(c, t)| format!("null::{t} as {c}")).collect::<Vec<_>>().join(", "))
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
struct Manifest {
    #[serde(default)]
    version: i64,
    #[serde(default)]
    seq: i64,
    #[serde(default)]
    base: Option<String>,
    #[serde(default)]
    deltas: Vec<String>,
    #[serde(default)]
    updated_at: String,
}

impl Manifest {
    fn fresh() -> Manifest {
        Manifest { version: 0, seq: 0, base: None, deltas: vec![], updated_at: iso_now() }
    }
}

/// How a write treats a value the cache already has.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum WriteMode {
    /// The pass's own results: the new row wins; nothing is written when nothing changed.
    Pass,
    /// Rows moved in from Postgres (old installs, or a teammate on an older climbOS): only when newer than what's here.
    Absorb,
}

#[derive(Serialize)]
struct Buffered<'a> {
    #[serde(flatten)]
    row: &'a CacheRow,
    ord: u64,
}

pub struct ValueCache {
    pub root: PathBuf,
    /// Where write buffers go while they're read in (a folder backups leave out).
    pub work_root: PathBuf,
    file: PathBuf,
    state: Mutex<State>,
}

struct State {
    m: Manifest,
    buffer: Vec<(CacheRow, u64)>,
    ord: u64,
}

/// Deletes files a little later (a read that started on them finishes first).
pub fn remove_later(paths: Vec<PathBuf>) {
    if paths.is_empty() {
        return;
    }
    let _ = std::thread::Builder::new().name("climbos-aiclean-old-files".into()).spawn(move || {
        std::thread::sleep(Duration::from_secs(30));
        for p in paths {
            let _ = std::fs::remove_file(p);
        }
    });
}

impl ValueCache {
    pub fn new(root: &Path, work_root: &Path) -> ValueCache {
        let _ = std::fs::create_dir_all(root);
        let file = root.join("manifest.json");
        let m = Self::read(&file);
        ValueCache { root: root.to_path_buf(), work_root: work_root.to_path_buf(), file, state: Mutex::new(State { m, buffer: vec![], ord: 0 }) }
    }

    fn read(file: &Path) -> Manifest {
        std::fs::read_to_string(file).ok().and_then(|t| serde_json::from_str(&t).ok()).unwrap_or_else(Manifest::fresh)
    }

    fn st(&self) -> std::sync::MutexGuard<'_, State> {
        self.state.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// Reads the manifest again (a backup restore put the files back).
    pub fn reload(&self) {
        let _ = std::fs::create_dir_all(&self.root);
        let mut s = self.st();
        s.m = Self::read(&self.file);
        s.buffer.clear();
    }

    /// Changes with every write: lets readers keep results worked out from the same files.
    pub fn version(&self) -> i64 {
        self.st().m.version
    }

    pub fn delta_count(&self) -> usize {
        self.st().m.deltas.len()
    }

    /// Rows waiting in memory for the next flush.
    pub fn pending(&self) -> usize {
        self.st().buffer.len()
    }

    fn path(&self, f: &str) -> PathBuf {
        self.root.join(f)
    }

    /// Files the manifest names that are on disk (a file a restore couldn't bring back is skipped).
    fn live(&self) -> (Option<PathBuf>, Vec<PathBuf>) {
        let m = self.st().m.clone();
        let base = m.base.map(|b| self.path(&b)).filter(|p| p.exists());
        (base, m.deltas.iter().map(|d| self.path(d)).filter(|p| p.exists()).collect())
    }

    /// A FROM-able relation with every cached value once (the newest write of each), all columns.
    pub fn sql(&self) -> String {
        let (base, deltas) = self.live();
        let cols = column_list();
        if base.is_none() && deltas.is_empty() {
            return empty_cache_sql();
        }
        let b = base.map(|p| format!("read_parquet({})", lit_path(&p)));
        if deltas.is_empty() {
            return format!("(select {cols} from {})", b.unwrap());
        }
        let d = format!("read_parquet([{}])", deltas.iter().map(|p| lit_path(p)).collect::<Vec<_>>().join(", "));
        // The newest row per key: a semi join to the (key, max seq) list, never a window over whole rows.
        let latest = format!("select x.* from {d} x semi join (select field, value_key, max(seq) as s from {d} group by all) m on m.field = x.field and m.value_key = x.value_key and m.s = x.seq");
        match b {
            None => format!("(select {cols} from ({latest}))"),
            Some(b) => format!(
                "(select {cols} from {b} o anti join (select distinct field, value_key from {d}) k on k.field = o.field and k.value_key = o.value_key
      union all by name {latest})"
            ),
        }
    }

    /// Adds rows to the next write (the last one added for a key wins).
    pub fn add(&self, list: Vec<CacheRow>) {
        let mut s = self.st();
        for r in list {
            let o = s.ord;
            s.ord += 1;
            s.buffer.push((r, o));
        }
    }

    /// Writes the buffered rows as one change file, merged with what the cache has: rows_seen keeps the larger count,
    /// first_dataset and first_at the first ones, status_at the time the status last changed. Rows that change nothing
    /// aren't written. Returns how many rows were written.
    pub fn flush(&self, c: &DuckConn, mode: WriteMode) -> Result<u64, String> {
        let (list, seq) = {
            let s = self.st();
            if s.buffer.is_empty() {
                return Ok(0);
            }
            (s.buffer.clone(), s.m.seq + 1)
        };
        std::fs::create_dir_all(&self.work_root).map_err(|e| e.to_string())?;
        let json = self.work_root.join(format!("cache-{seq}.ndjson"));
        let target = format!("d{seq}.parquet");
        let tmp = self.path(&format!("{target}.tmp"));
        let out = (|| -> Result<u64, String> {
            {
                use std::io::Write;
                let f = std::fs::File::create(&json).map_err(|e| e.to_string())?;
                let mut w = std::io::BufWriter::new(f);
                for (r, ord) in &list {
                    serde_json::to_writer(&mut w, &Buffered { row: r, ord: *ord }).map_err(|e| e.to_string())?;
                    w.write_all(b"\n").map_err(|e| e.to_string())?;
                }
                w.flush().map_err(|e| e.to_string())?;
            }
            let mut spec: Vec<String> = row_columns().iter().map(|(n, t)| format!("'{n}': '{t}'")).collect();
            spec.push("'ord': 'BIGINT'".into());
            let fresh = format!(
                "(select * from read_json({}, format = 'newline_delimited', columns = {{{}}}) qualify row_number() over (partition by field, value_key order by ord desc) = 1)",
                lit_path(&json),
                spec.join(", ")
            );
            let cur = self.sql();
            let keep = match mode {
                WriteMode::Absorb => "o.field is null or o.updated_at < n.updated_at".to_string(),
                WriteMode::Pass => format!(
                    "o.field is null or ({}) is distinct from ({}) or n.rows_seen > o.rows_seen",
                    COMPARED.iter().map(|x| format!("o.{x}")).collect::<Vec<_>>().join(", "),
                    COMPARED.iter().map(|x| format!("n.{x}")).collect::<Vec<_>>().join(", ")
                ),
            };
            let cols: Vec<String> = row_columns()
                .iter()
                .map(|(col, _)| match *col {
                    "rows_seen" => "greatest(coalesce(o.rows_seen, 0), n.rows_seen) as rows_seen".to_string(),
                    "first_dataset" => "coalesce(o.first_dataset, n.first_dataset) as first_dataset".to_string(),
                    "first_at" => "least(coalesce(o.first_at, n.first_at), n.first_at) as first_at".to_string(),
                    "status_at" => "case when o.status is not distinct from n.status then least(coalesce(o.status_at, n.status_at), n.status_at) else n.status_at end as status_at".to_string(),
                    c => format!("n.{c}"),
                })
                .collect();
            c.run(&format!(
                "copy (
          select {}, {seq}::bigint as seq
            from {fresh} n
            left join (select o.* from {cur} o semi join {fresh} k on k.field = o.field and k.value_key = o.value_key) o on o.field = n.field and o.value_key = n.value_key
           where {keep}
           order by n.field, n.value_key
        ) to {} (format parquet, compression zstd)",
                cols.join(", "),
                lit_path(&tmp)
            ))?;
            let written = crate::local::sql::first_num(&c.rows(&format!("select count(*) as n from read_parquet({})", lit_path(&tmp)), &[])?, "n") as u64;
            {
                let mut s = self.st();
                let done = list.len().min(s.buffer.len());
                s.buffer.drain(..done);
            }
            if written == 0 {
                let _ = std::fs::remove_file(&tmp);
                return Ok(0);
            }
            std::fs::rename(&tmp, self.path(&target)).map_err(|e| e.to_string())?;
            let mut next = self.st().m.clone();
            next.seq = seq;
            next.deltas.push(target);
            self.save(next)?;
            Ok(written)
        })();
        let _ = std::fs::remove_file(&json);
        out
    }

    /// Folds every change file into a new base, sorted by field and key. `set` rewrites columns on the way (e.g.
    /// [("stage", "case when stage = 1 then 2 else stage end")]).
    pub fn compact(&self, c: &DuckConn, set: &[(&str, &str)]) -> Result<(), String> {
        let (base, deltas) = self.live();
        if base.is_none() && deltas.is_empty() {
            return Ok(());
        }
        if deltas.is_empty() && set.is_empty() {
            return Ok(());
        }
        let v = self.version() + 1;
        let target = format!("base-v{v}.parquet");
        let tmp = self.path(&format!("{target}.tmp"));
        let cols: Vec<String> = CACHE_COLUMNS
            .iter()
            .map(|(col, _)| {
                if *col == "seq" {
                    "0::bigint as seq".to_string()
                } else if let Some((_, e)) = set.iter().find(|(k, _)| k == col) {
                    format!("{e} as {col}")
                } else {
                    col.to_string()
                }
            })
            .collect();
        c.run(&format!("copy (select {} from {} order by field, value_key) to {} (format parquet, compression zstd)", cols.join(", "), self.sql(), lit_path(&tmp)))?;
        std::fs::rename(&tmp, self.path(&target)).map_err(|e| e.to_string())?;
        let mut next = self.st().m.clone();
        next.base = Some(target);
        next.deltas = vec![];
        self.save(next)
    }

    /// Compacts when the change files pile up (each read opens every one).
    pub fn compact_if_many(&self, c: &DuckConn, max: usize) -> Result<bool, String> {
        if self.delta_count() < max {
            return Ok(false);
        }
        self.compact(c, &[])?;
        Ok(true)
    }

    fn save(&self, mut next: Manifest) -> Result<(), String> {
        let mut s = self.st();
        let old: Vec<String> = s.m.base.iter().chain(s.m.deltas.iter()).cloned().collect();
        next.version = s.m.version + 1;
        next.updated_at = iso_now();
        let tmp = self.file.with_extension("json.tmp");
        std::fs::write(&tmp, serde_json::to_string_pretty(&next).map_err(|e| e.to_string())?).map_err(|e| e.to_string())?;
        std::fs::rename(&tmp, &self.file).map_err(|e| e.to_string())?;
        let now: Vec<String> = next.base.iter().chain(next.deltas.iter()).cloned().collect();
        s.m = next;
        drop(s);
        // Files the manifest no longer names go a little later (a read that started on them finishes first).
        remove_later(old.into_iter().filter(|f| !now.contains(f)).map(|f| self.path(&f)).collect());
        Ok(())
    }

    /// Every file and the buffer go (a full reset).
    pub fn clear(&self) {
        let _ = std::fs::remove_dir_all(&self.root);
        let _ = std::fs::create_dir_all(&self.root);
        let mut s = self.st();
        s.m = Manifest::fresh();
        s.buffer.clear();
    }
}

/// JSON text for the cache (objects only; strings kept as they are; anything else is stored as null).
pub fn json_text(v: &Option<Value>) -> Option<String> {
    match v {
        Some(Value::Object(_)) => Some(v.as_ref().unwrap().to_string()),
        Some(Value::String(s)) => Some(s.clone()),
        _ => None,
    }
}

/// Parses a cache row's JSON text column.
pub fn parse_json(v: Option<&Value>) -> Option<Value> {
    match v {
        None | Some(Value::Null) => None,
        Some(Value::String(s)) => serde_json::from_str(s).ok(),
        Some(o) => Some(o.clone()),
    }
}

/// `lit` re-exported for the SQL the clean-up's parts write.
pub fn sql_lit(s: &str) -> String {
    lit(s)
}
