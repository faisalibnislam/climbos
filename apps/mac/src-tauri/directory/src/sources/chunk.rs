//! Writes CSV chunk files (no header) for the import job, noting whether any field holds a line break (DuckDB then
//! reads that chunk on one thread).

use std::fs::File;
use std::io::{BufWriter, Write};
use std::path::{Path, PathBuf};

/// The chunk file for index `i`: src-000012.csv, the names the import job cleans up by.
pub(crate) fn chunk_path(dir: &Path, i: u64, ext: &str) -> PathBuf {
    dir.join(format!("src-{i:06}.{ext}"))
}

pub(crate) struct ChunkWriter {
    dir: PathBuf,
    index: u64,
    out: Option<BufWriter<File>>,
    bytes: u64,
    /// True once a field with a line break was written to the current chunk.
    pub multiline: bool,
}

impl ChunkWriter {
    pub fn new(dir: &Path, first_index: u64) -> ChunkWriter {
        ChunkWriter { dir: dir.to_path_buf(), index: first_index, out: None, bytes: 0, multiline: false }
    }

    /// Bytes in the current chunk so far.
    pub fn size(&self) -> u64 {
        self.bytes
    }

    fn file(&mut self) -> Result<&mut BufWriter<File>, String> {
        if self.out.is_none() {
            let path = chunk_path(&self.dir, self.index, "csv");
            let f = File::create(&path).map_err(|e| format!("Couldn't write {}: {e}.", path.display()))?;
            self.out = Some(BufWriter::with_capacity(1 << 20, f));
        }
        Ok(self.out.as_mut().unwrap())
    }

    /// Writes bytes as they are (a CSV source's own rows).
    pub fn write(&mut self, data: &[u8]) -> Result<(), String> {
        self.file()?.write_all(data).map_err(write_err)?;
        self.bytes += data.len() as u64;
        Ok(())
    }

    /// Writes one row of fields as a CSV line, `width` fields wide (missing ones empty, extra ones dropped).
    pub fn row<S: AsRef<str>>(&mut self, values: &[Option<S>], width: usize) -> Result<(), String> {
        let mut line = Vec::with_capacity(128);
        for i in 0..width {
            if i > 0 {
                line.push(b',');
            }
            if let Some(Some(v)) = values.get(i) {
                let v = v.as_ref().as_bytes();
                if !self.multiline && memchr::memchr2(b'\n', b'\r', v).is_some() {
                    self.multiline = true;
                }
                field(&mut line, v);
            }
        }
        line.push(b'\n');
        self.write(&line)
    }

    /// Closes the current chunk file and returns its path (None when nothing was written).
    pub fn close(&mut self) -> Result<Option<String>, String> {
        let Some(mut out) = self.out.take() else { return Ok(None) };
        out.flush().map_err(write_err)?;
        drop(out);
        let path = chunk_path(&self.dir, self.index, "csv");
        self.index += 1;
        self.bytes = 0;
        Ok(Some(path.to_string_lossy().into_owned()))
    }

    /// Closes the chunk and says whether DuckDB can read it in parallel (no line breaks inside fields).
    pub fn close_chunk(&mut self) -> Result<Option<(String, bool)>, String> {
        let parallel = !self.multiline;
        self.multiline = false;
        Ok(self.close()?.map(|f| (f, parallel)))
    }
}

fn write_err(e: std::io::Error) -> String {
    format!("Couldn't write a chunk of the import: {e}.")
}

/// A CSV field: quoted when it holds a quote, comma or line break.
pub(crate) fn field(out: &mut Vec<u8>, v: &[u8]) {
    if v.iter().any(|&c| c == b'"' || c == b',' || c == b'\n' || c == b'\r') {
        out.push(b'"');
        for &c in v {
            if c == b'"' {
                out.push(b'"');
            }
            out.push(c);
        }
        out.push(b'"');
    } else {
        out.extend_from_slice(v);
    }
}
