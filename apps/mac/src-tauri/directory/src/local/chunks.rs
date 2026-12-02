//! What every import source hands the import job (src/engine/directory/chunks.ts): chunk files of about the chunk
//! size, each with where to carry on after it (docs/Plan.md 10.14). The JSON shapes are the engine's (`Chunk`,
//! `SourceCursor`), so a saved checkpoint reads back the same.

use std::fmt;
use std::path::Path;

use serde::{Deserialize, Serialize};

use crate::sources::chunk::ChunkWriter as Writer;

/// Where to carry on: csv, json: byte offset of the next row; sql, xlsx, parquet, pgdump and databases read without a
/// key: rows already taken; sqlite: the last rowid taken; databases with a primary key: the last key taken.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct SourceCursor {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub offset: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub rows: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub rowid: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub key: Option<Vec<Option<String>>>,
}

/// One chunk file (`Chunk & {columns?}`).
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Chunk {
    /// The chunk file DuckDB reads: CSV, or Parquet with c0, c1, ... plus ok and line (JSON and Parquet sources).
    pub file: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub format: Option<String>,
    /// True when the chunk starts with the header row.
    pub header: bool,
    /// False when a quoted field spans lines (DuckDB then reads it on one thread).
    pub parallel: bool,
    /// How far through the source this chunk ends, for the progress bar: bytes, or rows for a live database.
    pub bytes_done: u64,
    /// Where to carry on after this chunk (saved as the import's checkpoint).
    pub next: SourceCursor,
    /// The source's columns, when the chunk says them (JSON and Parquet).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub columns: Option<Vec<String>>,
}

/// An import error, with whether it's worth retrying. `permanent` ones (a missing password, a table that's gone, a
/// file's format) fail the import for good; others (a drive that went away, a server that didn't answer) are retried.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct SourceError {
    pub message: String,
    pub permanent: bool,
}

impl SourceError {
    /// An error the import shouldn't retry.
    pub fn new(message: impl Into<String>) -> SourceError {
        SourceError { message: message.into(), permanent: true }
    }

    /// An error the import may retry.
    pub fn retry(message: impl Into<String>) -> SourceError {
        SourceError { message: message.into(), permanent: false }
    }

    /// A reader's error: the readers mark the ones not to retry with "[source] " (sources::PERMANENT).
    pub fn from_reader(e: String) -> SourceError {
        match e.strip_prefix(crate::sources::PERMANENT) {
            Some(m) => SourceError::new(m),
            None => SourceError::retry(e),
        }
    }
}

impl fmt::Display for SourceError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.message)
    }
}

impl std::error::Error for SourceError {}

impl From<SourceError> for String {
    fn from(e: SourceError) -> String {
        e.message
    }
}

/// A CSV field: quoted when it holds a quote, comma or line break; null as nothing.
pub fn csv_field(v: Option<&str>) -> String {
    match v {
        None => String::new(),
        Some(v) => {
            let mut out = Vec::new();
            crate::sources::chunk::field(&mut out, v.as_bytes());
            String::from_utf8(out).unwrap_or_default()
        }
    }
}

/// Writes CSV chunk files (no header) named src-000012.csv from `first_index` on, noting whether any field holds a
/// line break. Writes are buffered; close_chunk() ends a file.
pub struct ChunkWriter(Writer);

impl ChunkWriter {
    pub fn new(dir: &Path, first_index: u64) -> ChunkWriter {
        ChunkWriter(Writer::new(dir, first_index))
    }

    /// Bytes in the current chunk so far.
    pub fn size(&self) -> u64 {
        self.0.size()
    }

    /// True once a field with a line break was written to the current chunk.
    pub fn multiline(&self) -> bool {
        self.0.multiline
    }

    /// Writes text as it is.
    pub fn push(&mut self, text: &str) -> Result<(), String> {
        self.0.write(text.as_bytes())
    }

    /// Writes bytes as they are (a CSV source's own rows).
    pub fn write(&mut self, data: &[u8]) -> Result<(), String> {
        self.0.write(data)
    }

    /// One row of fields as a CSV line, `width` fields wide (missing ones empty, extra ones dropped).
    pub fn row<S: AsRef<str>>(&mut self, values: &[Option<S>], width: usize) -> Result<(), String> {
        self.0.row(values, width)
    }

    /// Closes the current chunk file and returns its path (None when nothing was written).
    pub fn close(&mut self) -> Result<Option<String>, String> {
        self.0.close()
    }

    /// Closes the chunk and says whether DuckDB can read it in parallel (no line breaks inside fields).
    pub fn close_chunk(&mut self) -> Result<Option<(String, bool)>, String> {
        self.0.close_chunk()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn chunk_files_cursors_and_fields() {
        let dir = std::env::temp_dir().join(format!("climbos-chunks-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let mut w = ChunkWriter::new(&dir, 7);
        assert_eq!(w.close_chunk().unwrap(), None);
        w.row(&[Some("a"), None, Some("b,\"c\"")], 3).unwrap();
        w.row(&[Some("x\ny")], 2).unwrap();
        assert!(w.multiline());
        let (file, parallel) = w.close_chunk().unwrap().unwrap();
        assert!(file.ends_with("src-000007.csv") && !parallel);
        assert_eq!(std::fs::read_to_string(&file).unwrap(), "a,,\"b,\"\"c\"\"\"\n\"x\ny\",\n");
        w.push("1,2\n").unwrap();
        assert_eq!(w.size(), 4);
        assert!(w.close().unwrap().unwrap().ends_with("src-000008.csv"));
        std::fs::remove_dir_all(&dir).unwrap();

        assert_eq!(csv_field(None), "");
        assert_eq!(csv_field(Some("plain")), "plain");
        assert_eq!(csv_field(Some("a\"b")), "\"a\"\"b\"");
        let c = Chunk {
            file: "f".into(),
            format: Some("csv".into()),
            header: false,
            parallel: true,
            bytes_done: 10,
            next: SourceCursor { key: Some(vec![Some("7".into()), None]), rows: Some(3), ..Default::default() },
            columns: None,
        };
        assert_eq!(serde_json::to_value(&c).unwrap(), json!({"file": "f", "format": "csv", "header": false, "parallel": true, "bytesDone": 10, "next": {"rows": 3, "key": ["7", null]}}));
        assert_eq!(serde_json::from_value::<SourceCursor>(json!({"offset": 12})).unwrap(), SourceCursor { offset: Some(12), ..Default::default() });
        assert_eq!(SourceError::from_reader("[source] Bad file".into()), SourceError::new("Bad file"));
        assert!(!SourceError::from_reader("Drive gone".into()).permanent);
    }
}
