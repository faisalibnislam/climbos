//! Where an import's rows come from, a chunk at a time (src/engine/directory/sources.ts, docs/Plan.md 10.14).
//! Files are read where they are (an external drive is fine) and never loaded whole: each source writes chunk files
//! of about `chunk_bytes` that DuckDB reads and the import deletes, and says where to carry on after each one.
//!
//! Files (CSV/TSV, SQL dumps from pg_dump and mysqldump, pg_dump archives through pg_restore when it's on this Mac,
//! SQLite, Excel, JSON and NDJSON, Parquet) are read by this crate's readers (crate::sources) on a thread of their
//! own, one chunk ahead. Live databases (Postgres, MySQL/MariaDB, read only) are read by the app
//! (src-tauri/src/directory/databases.rs), which hands its chunks over the same way (OpenedSource::spawn).

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{sync_channel, Receiver, SyncSender};
use std::sync::Arc;
use std::time::Duration;

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use super::chunks::{Chunk, SourceCursor, SourceError};
use super::duckdb::Duck;
use super::pg_restore::find_pg_restore;
use crate::sources::{self as readers, Ctx, Cursor, Kind, OpenArgs, Progress, STOPPED};

/// The kinds of source: files, and the live databases (`postgres`, `mysql`, read by the app).
pub const FILE_KINDS: [&str; 7] = ["csv", "sql", "pgdump", "sqlite", "xlsx", "json", "parquet"];

/// One column of a JSON or Parquet source: the path of keys (or struct fields) to its value; `json` when it's kept as
/// JSON text.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct Field {
    pub path: Vec<String>,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub json: bool,
}

/// A database table as a source names it.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct TableRef {
    pub schema: Option<String>,
    pub name: String,
}

/// What the import job knows about its source (the job's payload).
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct SourcePayload {
    #[serde(default)]
    pub format: Option<String>,
    #[serde(default)]
    pub local_path: Option<String>,
    #[serde(default)]
    pub table: Option<String>,
    #[serde(default)]
    pub encoding: Option<String>,
    #[serde(default)]
    pub delimiter: Option<String>,
    #[serde(default)]
    pub fields: Option<Vec<Field>>,
    #[serde(default)]
    pub connection_id: Option<String>,
    #[serde(default)]
    pub db_table: Option<TableRef>,
    #[serde(default)]
    pub query: Option<String>,
    #[serde(default)]
    pub rows_estimate: Option<f64>,
}

impl SourcePayload {
    /// The kind of source ("csv" when the payload doesn't say).
    pub fn kind(&self) -> &str {
        self.format.as_deref().unwrap_or("csv")
    }
}

/// How far a reader has got between chunks: bytes read, a note on what's slow, rows when it counts them.
pub type OnBytes = Arc<dyn Fn(u64, Option<&str>, Option<u64>) + Send + Sync>;

/// Where and how to read (openSource's `opts`).
#[derive(Clone)]
pub struct OpenOptions {
    /// The folder the chunk files go in.
    pub work: PathBuf,
    /// Where the import left off.
    pub cursor: SourceCursor,
    /// How many columns the mapping has (the dataset's headers).
    pub width: usize,
    pub chunk_bytes: u64,
    pub first_index: u64,
    pub on_bytes: Option<OnBytes>,
    /// The pg_restore to convert pg_dump archives with; None looks for it (find_pg_restore()).
    pub pg_restore: Option<String>,
}

impl OpenOptions {
    pub fn new(work: &Path, cursor: SourceCursor, width: usize, chunk_bytes: u64, first_index: u64) -> OpenOptions {
        OpenOptions { work: work.to_path_buf(), cursor, width, chunk_bytes, first_index, on_bytes: None, pg_restore: None }
    }
}

/// What a source's reader thread hands chunks through.
pub struct SourceSink {
    tx: SyncSender<Result<Chunk, SourceError>>,
    abort: Arc<AtomicBool>,
}

impl SourceSink {
    /// True once the import closed the source (the reader should stop).
    pub fn aborted(&self) -> bool {
        self.abort.load(Ordering::Relaxed)
    }

    /// The abort flag itself (for readers that check it in a loop of their own).
    pub fn abort_flag(&self) -> Arc<AtomicBool> {
        self.abort.clone()
    }

    /// Hands a finished chunk over, waiting until the import takes it. Err when nobody will (the chunk file is then
    /// deleted, so nothing is left in the work folder); the reader should then stop quietly.
    pub fn send(&self, chunk: Chunk) -> Result<(), SourceError> {
        if self.aborted() || self.tx.send(Ok(chunk.clone())).is_err() {
            let _ = std::fs::remove_file(&chunk.file);
            return Err(SourceError::retry(STOPPED));
        }
        Ok(())
    }

    /// True for the error send() returns once the import stopped wanting chunks.
    pub fn is_stop(e: &SourceError) -> bool {
        e.message == STOPPED
    }
}

/// An opened source: its chunks one at a time (next()), how big it is, and close().
pub struct OpenedSource {
    rx: Option<Receiver<Result<Chunk, SourceError>>>,
    abort: Arc<AtomicBool>,
    /// How big the source is in `unit`s (bytes of the file, or about how many rows a database sends; None when
    /// unknown).
    pub total: Option<f64>,
    /// "bytes" or "rows".
    pub unit: &'static str,
}

impl OpenedSource {
    /// Runs `read` on a thread of its own: it hands each chunk to the sink, one ahead of the import (a rendezvous
    /// channel), and stops when the sink says nobody wants more.
    pub fn spawn(total: Option<f64>, unit: &'static str, read: impl FnOnce(&SourceSink) -> Result<(), SourceError> + Send + 'static) -> OpenedSource {
        let (tx, rx) = sync_channel::<Result<Chunk, SourceError>>(0);
        let abort = Arc::new(AtomicBool::new(false));
        let sink = SourceSink { tx, abort: abort.clone() };
        std::thread::spawn(move || {
            if let Err(e) = read(&sink) {
                if !SourceSink::is_stop(&e) {
                    let _ = sink.tx.send(Err(e));
                }
            }
        });
        OpenedSource { rx: Some(rx), abort, total, unit }
    }

    /// The next chunk, or None at the end (or once closed). An error closes the source.
    pub fn next_chunk(&mut self) -> Result<Option<Chunk>, SourceError> {
        if self.abort.load(Ordering::Relaxed) {
            return Ok(None);
        }
        let Some(rx) = &self.rx else { return Ok(None) };
        match rx.recv() {
            Ok(Ok(c)) => Ok(Some(c)),
            Ok(Err(e)) => {
                self.close();
                Err(e)
            }
            Err(_) => {
                self.close();
                Ok(None)
            }
        }
    }

    /// Stops the reader: it stops at its next check and its waiting chunk (if any) is deleted.
    pub fn close(&mut self) {
        self.abort.store(true, Ordering::Relaxed);
        self.rx = None;
    }

    /// A flag that stops the source when set (the import's cancel).
    pub fn abort_flag(&self) -> Arc<AtomicBool> {
        self.abort.clone()
    }
}

impl Iterator for OpenedSource {
    type Item = Result<Chunk, SourceError>;
    fn next(&mut self) -> Option<Self::Item> {
        self.next_chunk().transpose()
    }
}

impl Drop for OpenedSource {
    fn drop(&mut self) {
        self.close();
    }
}

fn chunk_of(c: readers::Chunk) -> Chunk {
    Chunk {
        file: c.file,
        format: c.format.map(str::to_string),
        header: c.header,
        parallel: c.parallel,
        bytes_done: c.bytes_done,
        next: SourceCursor { offset: c.next.offset, rows: c.next.rows, rowid: c.next.rowid, key: None },
        columns: c.columns,
    }
}

/// previewSource(): a file's kind, columns, sample rows and (for files with several) its tables or sheets, as the
/// engine's `Preview` JSON. `duck` is the Directory's DuckDB (Parquet files are read there).
pub fn preview_source(path: &Path, table: Option<&str>, duck: Option<&Duck>) -> Result<Value, SourceError> {
    // pg_restore is looked for here, so the app's environment (CLIMBOS_PG_RESTORE) counts.
    preview_source_with(path, table, duck, find_pg_restore().as_deref())
}

/// The same with the pg_restore to use (None: there's none on this Mac).
pub fn preview_source_with(path: &Path, table: Option<&str>, duck: Option<&Duck>, pg_restore: Option<&str>) -> Result<Value, SourceError> {
    let p = json!({ "db": duck.map(Duck::id), "path": path.to_string_lossy(), "table": table, "pgRestore": pg_restore });
    readers::preview(&p).map_err(SourceError::from_reader)
}

/// openSource() for files: opens `file` where the import left off (`opts.cursor`), as chunks in `opts.work`.
pub fn open_file_source(file: Option<&Path>, payload: &SourcePayload, duck: Option<&Duck>, opts: OpenOptions) -> Result<OpenedSource, SourceError> {
    let kind_name = payload.kind();
    let file = file.ok_or_else(|| SourceError::new("The import has no file to read."))?;
    let kind = match Kind::parse(kind_name) {
        Some(k) if FILE_KINDS.contains(&kind_name) => k,
        _ => return Err(SourceError::new(format!("climbOS can't import {kind_name} sources."))),
    };
    if !file.exists() {
        return Err(SourceError::new(format!("The file isn't there any more: {}", file.display())));
    }
    let args = OpenArgs {
        db: duck.map(|d| d.id().to_string()),
        path: file.to_path_buf(),
        kind,
        table: payload.table.clone().unwrap_or_default(),
        fields: payload.fields.iter().flatten().map(|f| readers::Field { path: f.path.clone(), json: f.json }).collect(),
        width: opts.width.max(1),
        cursor: Cursor { offset: opts.cursor.offset, rows: opts.cursor.rows, rowid: opts.cursor.rowid },
        chunk_bytes: opts.chunk_bytes.max(1),
        first_index: opts.first_index,
        work: opts.work.clone(),
        pg_restore: if kind == Kind::Pgdump { opts.pg_restore.clone().or_else(find_pg_restore) } else { None },
    };
    // pg_restore's output is plain SQL, a few times the archive's size: the import estimates from that.
    let total = if kind == Kind::Pgdump { None } else { Some(readers::size_of(file) as f64) };
    let on_bytes = opts.on_bytes.clone();
    Ok(OpenedSource::spawn(total, "bytes", move |sink| {
        let progress = Arc::new(Progress::new());
        let done = Arc::new(AtomicBool::new(false));
        if let Some(cb) = on_bytes {
            let (progress, done) = (progress.clone(), done.clone());
            std::thread::spawn(move || {
                while !done.load(Ordering::Relaxed) {
                    std::thread::sleep(Duration::from_millis(250));
                    if let Some(ev) = progress.event(0) {
                        cb(ev["bytes"].as_u64().unwrap_or(0), ev.get("note").and_then(Value::as_str), ev.get("rows").and_then(Value::as_u64));
                    }
                }
            });
        }
        let ctx = Ctx { abort: sink.abort_flag(), progress };
        let mut each = |c: readers::Chunk| -> Result<(), String> { sink.send(chunk_of(c)).map_err(|e| e.message) };
        let out = readers::run(&args, &ctx, &mut each);
        done.store(true, Ordering::Relaxed);
        match out {
            Err(e) if e == STOPPED => Ok(()),
            Err(e) => Err(SourceError::from_reader(e)),
            Ok(()) => Ok(()),
        }
    }))
}

#[cfg(test)]
mod tests;
