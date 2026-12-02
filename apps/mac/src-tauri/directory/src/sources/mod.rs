//! Import readers (docs/Plan.md 10.14): CSV/TSV, Excel (.xlsx/.xlsm), JSON
//! arrays and NDJSON, Parquet, SQL dumps (pg_dump plain and mysqldump, never
//! executed), pg_dump archives (through the Mac's pg_restore) and SQLite files.
//! Live Postgres and MySQL stay in the engine (databases.ts).
//!
//!   dir.source.preview {db, path, table, pgRestore}  → the engine's `Preview`
//!   dir.source.open {db, path, kind, table, fields, width, cursor, chunkBytes, firstIndex, work, pgRestore}
//!                                                                    → {handle, total, unit}
//!   dir.source.next {handle}                         → the next chunk (`Chunk & {columns?}`), or null at the end
//!   dir.source.close {handle}
//!
//! Files are read where they are and never loaded whole: each source writes
//! chunk files of about `chunkBytes` into `work` (CSV, or Parquet with c0..cN
//! plus `ok` and `line` for JSON and Parquet) that the import job loads with
//! DuckDB and deletes, each with the cursor to carry on from. A source reads on
//! a thread of its own, one chunk ahead of the engine, and reports how far it
//! has got as `dir.source.progress` events about every 250 ms.

pub(crate) mod chunk;
mod csv;
mod dump;
mod json;
mod parquet;
mod pgdump;
mod sqlite;
mod text;
mod xlsx;

use std::collections::HashMap;
use std::fs::File;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicI64, AtomicU64, Ordering};
use std::sync::mpsc::{sync_channel, Receiver};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::Duration;

use serde_json::{json, Map, Value};

use crate::Emit;

/// Marks an error the import shouldn't retry (the file's format, a table that isn't there): the engine turns it into
/// a `SourceError`. Other errors (a drive that went away) are retried.
pub(crate) const PERMANENT: &str = "[source] ";

/// The reader stopped because the engine closed the source (not an error).
pub(crate) const STOPPED: &str = "\u{0}stopped";

pub(crate) fn permanent(msg: impl AsRef<str>) -> String {
    format!("{PERMANENT}{}", msg.as_ref())
}

pub(crate) fn io_err(what: &str) -> impl Fn(std::io::Error) -> String + '_ {
    move |e| format!("Couldn't {what}: {e}.")
}

pub fn handle(op: &str, p: &Value, emit: &Emit) -> Result<Value, String> {
    match op {
        "source.preview" => preview(p),
        "source.open" => open(p, emit),
        "source.next" => next(p),
        "source.close" => {
            close(p.get("handle").and_then(Value::as_u64).unwrap_or(0));
            Ok(Value::Null)
        }
        _ => Err(format!("The app doesn't know dir.{op}.")),
    }
}

// ---------------------------------------------------------------- kinds

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Kind {
    Csv,
    Sql,
    Sqlite,
    Xlsx,
    Json,
    Parquet,
    Pgdump,
}

impl Kind {
    fn as_str(self) -> &'static str {
        match self {
            Kind::Csv => "csv",
            Kind::Sql => "sql",
            Kind::Sqlite => "sqlite",
            Kind::Xlsx => "xlsx",
            Kind::Json => "json",
            Kind::Parquet => "parquet",
            Kind::Pgdump => "pgdump",
        }
    }

    pub(crate) fn parse(s: &str) -> Option<Kind> {
        Some(match s {
            "csv" => Kind::Csv,
            "sql" => Kind::Sql,
            "sqlite" => Kind::Sqlite,
            "xlsx" => Kind::Xlsx,
            "json" => Kind::Json,
            "parquet" => Kind::Parquet,
            "pgdump" => Kind::Pgdump,
            _ => return None,
        })
    }
}

/// What a file is, from its first bytes (and its extension when the bytes don't say).
pub(crate) fn detect_kind(path: &Path) -> Result<Kind, String> {
    let meta = std::fs::metadata(path).map_err(|e| missing(path, e))?;
    if meta.is_dir() {
        if pgdump::archive_kind(path).is_some() {
            return Ok(Kind::Pgdump);
        }
        return Err(permanent("That's a folder. Choose a file (or a pg_dump directory-format folder)."));
    }
    let mut head = vec![0u8; 65536];
    let n = read_up_to(&mut File::open(path).map_err(|e| missing(path, e))?, &mut head)?;
    head.truncate(n);
    let ext = path.extension().and_then(|e| e.to_str()).unwrap_or("").to_ascii_lowercase();
    if head.starts_with(b"SQLite format 3\0") {
        return Ok(Kind::Sqlite);
    }
    if head.starts_with(b"PAR1") {
        return Ok(Kind::Parquet);
    }
    if head.starts_with(b"PK\x03\x04") {
        if ext == "xlsx" || ext == "xlsm" || memchr::memmem::find(&head, b"xl/").is_some() {
            return Ok(Kind::Xlsx);
        }
        return Err(permanent("That's a zip file. climbOS reads Excel workbooks (.xlsx), or unzip it and choose the file inside."));
    }
    if head.starts_with(b"\xd0\xcf\x11\xe0") {
        return Err(permanent("That's an old Excel file (.xls). Open it in Excel or Numbers and save it as .xlsx or CSV."));
    }
    if head.starts_with(b"PGDMP") || pgdump::archive_kind(path).is_some() {
        return Ok(Kind::Pgdump);
    }
    // Latin-1, as the engine read it: every byte is one character, so the patterns can't fail on bad UTF-8.
    let latin: String = head.iter().map(|&b| b as char).collect();
    if ext == "sql" || dump::looks_like_dump(&latin).is_some() {
        return Ok(Kind::Sql);
    }
    let start = latin.chars().take(4096).collect::<String>();
    let first = start.trim_start_matches('\u{ef}').trim_start_matches('\u{bb}').trim_start_matches('\u{bf}').trim_start();
    if ["json", "ndjson", "jsonl"].contains(&ext.as_str()) || first.starts_with('[') || first.starts_with('{') {
        return Ok(Kind::Json);
    }
    Ok(Kind::Csv)
}

fn missing(path: &Path, e: std::io::Error) -> String {
    if e.kind() == std::io::ErrorKind::NotFound {
        permanent(format!("The file isn't there any more: {}", path.display()))
    } else {
        format!("Couldn't open {}: {e}.", path.display())
    }
}

/// Reads until `buf` is full or the file ends.
pub(crate) fn read_up_to(r: &mut impl Read, buf: &mut [u8]) -> Result<usize, String> {
    let mut n = 0;
    while n < buf.len() {
        match r.read(&mut buf[n..]) {
            Ok(0) => break,
            Ok(k) => n += k,
            Err(e) if e.kind() == std::io::ErrorKind::Interrupted => {}
            Err(e) => return Err(format!("Couldn't read the file: {e}.")),
        }
    }
    Ok(n)
}

/// A file's size, or the sum of a folder's files (a pg_dump directory archive).
pub(crate) fn size_of(path: &Path) -> u64 {
    let Ok(meta) = std::fs::metadata(path) else { return 0 };
    if !meta.is_dir() {
        return meta.len();
    }
    std::fs::read_dir(path)
        .map(|d| d.flatten().filter_map(|e| e.metadata().ok()).map(|m| m.len()).sum())
        .unwrap_or(0)
}

// ---------------------------------------------------------------- shared shapes

/// A table (or sheet) found in a file, as the engine's `SourceTable`.
pub(crate) struct SourceTable {
    pub name: String,
    pub columns: Vec<String>,
    pub sample: Vec<Vec<Option<String>>>,
    /// None leaves `rows` out (dumps don't know); Some(None) says it's unknown.
    pub rows: Option<Option<u64>>,
}

impl SourceTable {
    fn to_json(&self) -> Value {
        let mut m = Map::new();
        m.insert("name".into(), json!(self.name));
        m.insert("columns".into(), json!(self.columns));
        m.insert("sample".into(), json!(self.sample));
        if let Some(rows) = self.rows {
            m.insert("rows".into(), json!(rows));
        }
        Value::Object(m)
    }
}

/// A JSON or Parquet column: the path of keys (or struct fields) to its value; `json` when it's kept as JSON text.
#[derive(Clone, Debug, PartialEq)]
pub(crate) struct Field {
    pub path: Vec<String>,
    pub json: bool,
}

impl Field {
    fn to_json(&self) -> Value {
        if self.json {
            json!({ "path": self.path, "json": true })
        } else {
            json!({ "path": self.path })
        }
    }

    fn from_json(v: &Value) -> Field {
        Field {
            path: v.get("path").and_then(Value::as_array).map(|a| a.iter().map(|k| k.as_str().unwrap_or("").to_string()).collect()).unwrap_or_default(),
            json: v.get("json").and_then(Value::as_bool).unwrap_or(false),
        }
    }

    pub fn name(&self) -> String {
        self.path.join(".")
    }
}

/// Where to carry on after a chunk: a byte offset (csv, json), rows taken (sql, xlsx, parquet, pgdump) or the last
/// rowid (sqlite).
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub(crate) struct Cursor {
    pub offset: Option<u64>,
    pub rows: Option<u64>,
    pub rowid: Option<i64>,
}

impl Cursor {
    fn to_json(self) -> Value {
        let mut m = Map::new();
        if let Some(v) = self.offset {
            m.insert("offset".into(), json!(v));
        }
        if let Some(v) = self.rows {
            m.insert("rows".into(), json!(v));
        }
        if let Some(v) = self.rowid {
            m.insert("rowid".into(), json!(v));
        }
        Value::Object(m)
    }

    fn from_json(v: &Value) -> Cursor {
        Cursor {
            offset: v.get("offset").and_then(Value::as_f64).map(|x| x as u64),
            rows: v.get("rows").and_then(Value::as_f64).map(|x| x as u64),
            rowid: v.get("rowid").and_then(Value::as_f64).map(|x| x as i64),
        }
    }
}

/// One chunk file, as the engine's `Chunk & {columns?}`.
#[derive(Clone, Debug)]
pub(crate) struct Chunk {
    pub file: String,
    pub format: Option<&'static str>,
    pub header: bool,
    pub parallel: bool,
    pub bytes_done: u64,
    pub next: Cursor,
    pub columns: Option<Vec<String>>,
}

impl Chunk {
    fn to_json(&self) -> Value {
        let mut m = Map::new();
        m.insert("file".into(), json!(self.file));
        if let Some(f) = self.format {
            m.insert("format".into(), json!(f));
        }
        m.insert("header".into(), json!(self.header));
        m.insert("parallel".into(), json!(self.parallel));
        m.insert("bytesDone".into(), json!(self.bytes_done));
        m.insert("next".into(), self.next.to_json());
        if let Some(c) = &self.columns {
            m.insert("columns".into(), json!(c));
        }
        Value::Object(m)
    }
}

/// How far a reader has got, read by the progress ticker.
#[derive(Default)]
pub(crate) struct Progress {
    bytes: AtomicU64,
    /// Rows taken so far, or -1 when the reader doesn't count them.
    rows: AtomicI64,
    note: Mutex<Option<String>>,
    changed: AtomicBool,
}

impl Progress {
    pub fn new() -> Progress {
        Progress { rows: AtomicI64::new(-1), ..Default::default() }
    }
    pub fn bytes(&self, n: u64) {
        if self.bytes.swap(n, Ordering::Relaxed) != n {
            self.changed.store(true, Ordering::Relaxed);
        }
    }
    pub fn rows(&self, n: u64) {
        self.rows.store(n as i64, Ordering::Relaxed);
        self.changed.store(true, Ordering::Relaxed);
    }
    pub fn note(&self, note: Option<&str>) {
        *self.note.lock().unwrap() = note.map(str::to_string);
        self.changed.store(true, Ordering::Relaxed);
    }
    pub(crate) fn event(&self, handle: u64) -> Option<Value> {
        if !self.changed.swap(false, Ordering::Relaxed) {
            return None;
        }
        let mut m = Map::new();
        m.insert("topic".into(), json!("dir.source.progress"));
        m.insert("handle".into(), json!(handle));
        m.insert("bytes".into(), json!(self.bytes.load(Ordering::Relaxed)));
        if let Some(n) = self.note.lock().unwrap().clone() {
            m.insert("note".into(), json!(n));
        }
        let rows = self.rows.load(Ordering::Relaxed);
        if rows >= 0 {
            m.insert("rows".into(), json!(rows));
        }
        Some(Value::Object(m))
    }
}

/// What a reader gets: the engine's settings, where it's up to, and a way to stop.
pub(crate) struct Ctx {
    pub abort: Arc<AtomicBool>,
    pub progress: Arc<Progress>,
}

impl Ctx {
    /// Err(STOPPED) once the engine closed the source.
    pub fn check(&self) -> Result<(), String> {
        if self.abort.load(Ordering::Relaxed) {
            Err(STOPPED.into())
        } else {
            Ok(())
        }
    }
}

/// Hands a finished chunk to the engine; Err(STOPPED) when it no longer wants them.
pub(crate) type Sink<'a> = dyn FnMut(Chunk) -> Result<(), String> + 'a;

/// What `dir.source.open` asks for.
pub(crate) struct OpenArgs {
    pub db: Option<String>,
    pub path: PathBuf,
    pub kind: Kind,
    pub table: String,
    pub fields: Vec<Field>,
    pub width: usize,
    pub cursor: Cursor,
    pub chunk_bytes: u64,
    pub first_index: u64,
    pub work: PathBuf,
    pub pg_restore: Option<String>,
}

fn s(p: &Value, k: &str) -> Option<String> {
    p.get(k).and_then(Value::as_str).map(str::to_string)
}

// ---------------------------------------------------------------- preview

pub(crate) fn preview(p: &Value) -> Result<Value, String> {
    let path = PathBuf::from(s(p, "path").ok_or("Missing path.")?);
    let table = s(p, "table").filter(|t| !t.is_empty());
    let db = s(p, "db");
    let pg_restore = s(p, "pgRestore");
    let kind = detect_kind(&path)?;
    let filename = path.file_name().map(|f| f.to_string_lossy().into_owned()).unwrap_or_default();
    let mut out = Map::new();
    out.insert("kind".into(), json!(kind.as_str()));
    out.insert("path".into(), json!(path.to_string_lossy()));
    out.insert("filename".into(), json!(filename));
    out.insert("bytes".into(), json!(size_of(&path)));
    // The chosen table's columns and samples become the preview's headers and sample (nulls as empty text).
    let mut choose = |tables: Vec<SourceTable>, chosen: Option<usize>, rows_key: bool| {
        let c = chosen.map(|i| &tables[i]);
        out.insert("table".into(), json!(c.map(|t| t.name.clone())));
        out.insert("headers".into(), json!(c.map(|t| t.columns.clone()).unwrap_or_default()));
        out.insert("sample".into(), sample_text(c.map(|t| t.sample.as_slice()).unwrap_or(&[])));
        if rows_key {
            out.insert("rows".into(), json!(c.and_then(|t| t.rows.flatten())));
        }
        out.insert("tables".into(), Value::Array(tables.iter().map(SourceTable::to_json).collect()));
    };
    let by_name = |tables: &[SourceTable]| table.as_ref().and_then(|t| tables.iter().position(|x| &x.name == t));
    match kind {
        Kind::Sqlite => {
            let tables = sqlite::tables(&path)?;
            let chosen = by_name(&tables).or(if tables.is_empty() { None } else { Some(0) });
            choose(tables, chosen, true);
        }
        Kind::Sql => {
            let tables = dump::file_tables(&path, 64 * 1024 * 1024)?;
            let chosen = by_name(&tables).or_else(|| tables.iter().position(|t| !t.sample.is_empty())).or(if tables.is_empty() { None } else { Some(0) });
            choose(tables, chosen, false);
        }
        Kind::Pgdump => {
            let bin = pg_restore.ok_or_else(|| permanent(pgdump::NO_PG_RESTORE))?;
            let tables = pgdump::archive_tables(&bin, &path, table.as_deref())?;
            let chosen = by_name(&tables).or_else(|| tables.iter().position(|t| !t.sample.is_empty())).or(if tables.is_empty() { None } else { Some(0) });
            choose(tables, chosen, false);
        }
        Kind::Xlsx => {
            let tables = xlsx::tables(&path)?;
            if tables.is_empty() {
                return Err(permanent("This workbook has no sheets climbOS can read."));
            }
            let chosen = by_name(&tables)
                .or_else(|| tables.iter().position(|t| t.columns.iter().any(|c| !c.is_empty()) && !t.sample.is_empty()))
                .unwrap_or(0);
            choose(tables, Some(chosen), true);
        }
        Kind::Json => {
            let pv = json::preview(&path)?;
            out.insert("headers".into(), json!(pv.fields.iter().map(Field::name).collect::<Vec<_>>()));
            out.insert("sample".into(), sample_text(&pv.sample));
            out.insert("rows".into(), json!(pv.rows));
            out.insert("fields".into(), Value::Array(pv.fields.iter().map(Field::to_json).collect()));
        }
        Kind::Parquet => {
            let db = db.ok_or_else(|| permanent("Parquet files need the Directory's DuckDB."))?;
            let pv = parquet::preview(&db, &path)?;
            out.insert("headers".into(), json!(pv.fields.iter().map(Field::name).collect::<Vec<_>>()));
            out.insert("sample".into(), sample_text(&pv.sample));
            out.insert("rows".into(), json!(pv.rows));
            out.insert("fields".into(), Value::Array(pv.fields.iter().map(Field::to_json).collect()));
        }
        Kind::Csv => {
            let pv = csv::preview(&path)?;
            out.insert("encoding".into(), json!(pv.encoding));
            out.insert("delimiter".into(), json!(pv.delimiter));
            out.insert("headers".into(), json!(pv.headers));
            out.insert("sample".into(), json!(pv.sample));
        }
    }
    Ok(Value::Object(out))
}

fn sample_text(rows: &[Vec<Option<String>>]) -> Value {
    json!(rows.iter().map(|r| r.iter().map(|v| v.clone().unwrap_or_default()).collect::<Vec<_>>()).collect::<Vec<_>>())
}

// ---------------------------------------------------------------- open, next, close

struct Opened {
    rx: Mutex<Receiver<Result<Chunk, String>>>,
    abort: Arc<AtomicBool>,
}

fn sources() -> &'static Mutex<HashMap<u64, Arc<Opened>>> {
    static SOURCES: OnceLock<Mutex<HashMap<u64, Arc<Opened>>>> = OnceLock::new();
    SOURCES.get_or_init(Default::default)
}

fn open(p: &Value, emit: &Emit) -> Result<Value, String> {
    let kind_name = s(p, "kind").unwrap_or_else(|| "csv".into());
    let kind = Kind::parse(&kind_name).ok_or_else(|| permanent(format!("climbOS can't import {kind_name} sources here.")))?;
    let path = PathBuf::from(s(p, "path").ok_or_else(|| permanent("The import has no file to read."))?);
    let args = OpenArgs {
        db: s(p, "db"),
        kind,
        table: s(p, "table").unwrap_or_default(),
        fields: p.get("fields").and_then(Value::as_array).map(|a| a.iter().map(Field::from_json).collect()).unwrap_or_default(),
        width: p.get("width").and_then(Value::as_u64).unwrap_or(1).max(1) as usize,
        cursor: p.get("cursor").map(Cursor::from_json).unwrap_or_default(),
        chunk_bytes: p.get("chunkBytes").and_then(Value::as_f64).map(|x| x as u64).unwrap_or(128 << 20).max(1),
        first_index: p.get("firstIndex").and_then(Value::as_u64).unwrap_or(0),
        work: PathBuf::from(s(p, "work").ok_or("Missing work.")?),
        pg_restore: s(p, "pgRestore"),
        path,
    };
    if !args.path.exists() {
        return Err(permanent(format!("The file isn't there any more: {}", args.path.display())));
    }
    // pg_restore's output is plain SQL, a few times the archive's size: the engine estimates from that.
    let total = if kind == Kind::Pgdump { Value::Null } else { json!(size_of(&args.path)) };
    let handle = start(args, emit.clone());
    Ok(json!({ "handle": handle, "total": total, "unit": "bytes" }))
}

/// Starts the reader thread (and its progress ticker); returns the handle.
fn start(args: OpenArgs, emit: Emit) -> u64 {
    static NEXT: AtomicU64 = AtomicU64::new(1);
    let handle = NEXT.fetch_add(1, Ordering::Relaxed);
    // A rendezvous channel: the reader finishes the next chunk and waits for the engine to take it (one ahead).
    let (tx, rx) = sync_channel::<Result<Chunk, String>>(0);
    let abort = Arc::new(AtomicBool::new(false));
    let progress = Arc::new(Progress::new());
    let done = Arc::new(AtomicBool::new(false));
    sources().lock().unwrap().insert(handle, Arc::new(Opened { rx: Mutex::new(rx), abort: abort.clone() }));
    {
        let (progress, done) = (progress.clone(), done.clone());
        std::thread::spawn(move || {
            while !done.load(Ordering::Relaxed) {
                std::thread::sleep(Duration::from_millis(250));
                if let Some(ev) = progress.event(handle) {
                    emit(ev);
                }
            }
        });
    }
    std::thread::spawn(move || {
        let ctx = Ctx { abort: abort.clone(), progress };
        let mut sink = |chunk: Chunk| -> Result<(), String> {
            if abort.load(Ordering::Relaxed) || tx.send(Ok(chunk.clone())).is_err() {
                // Nobody will read it: don't leave it in the work folder.
                let _ = std::fs::remove_file(&chunk.file);
                return Err(STOPPED.into());
            }
            Ok(())
        };
        let result = run(&args, &ctx, &mut sink);
        if let Err(e) = result {
            if e != STOPPED {
                let _ = tx.send(Err(e));
            }
        }
        done.store(true, Ordering::Relaxed);
    });
    handle
}

pub(crate) fn run(a: &OpenArgs, ctx: &Ctx, sink: &mut Sink) -> Result<(), String> {
    match a.kind {
        Kind::Csv => csv::chunks(a, ctx, sink),
        Kind::Sql => dump::file_chunks(a, ctx, sink),
        Kind::Pgdump => pgdump::chunks(a, ctx, sink),
        Kind::Sqlite => sqlite::chunks(a, ctx, sink),
        Kind::Xlsx => xlsx::chunks(a, ctx, sink),
        Kind::Json => json::chunks(a, ctx, sink),
        Kind::Parquet => parquet::chunks(a, ctx, sink),
    }
}

fn next(p: &Value) -> Result<Value, String> {
    let handle = p.get("handle").and_then(Value::as_u64).unwrap_or(0);
    let Some(src) = sources().lock().unwrap().get(&handle).cloned() else { return Ok(Value::Null) };
    let got = src.rx.lock().unwrap().recv();
    match got {
        Ok(Ok(chunk)) => Ok(chunk.to_json()),
        Ok(Err(e)) => {
            close(handle);
            Err(e)
        }
        Err(_) => {
            close(handle);
            Ok(Value::Null)
        }
    }
}

fn close(handle: u64) {
    if let Some(src) = sources().lock().unwrap().remove(&handle) {
        // The reader stops at its next check and its waiting chunk (if any) is deleted.
        src.abort.store(true, Ordering::Relaxed);
        drop(src);
    }
}

#[cfg(test)]
pub(crate) mod testkit;

#[cfg(test)]
mod tests;
