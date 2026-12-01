//! CSV and TSV: the preview (separator, encoding, header, sample rows) and chunks cut only between rows.

use std::fs::File;
use std::os::unix::fs::FileExt;
use std::path::Path;

use super::chunk::ChunkWriter;
use super::{io_err, permanent, read_up_to, Chunk, Ctx, Cursor, OpenArgs, Sink};

/// A field longer than this means the quoting is broken; stop rather than buffer the rest of the file.
const MAX_FIELD: usize = 100_000;

pub(crate) struct CsvPreview {
    pub encoding: &'static str,
    pub delimiter: String,
    pub headers: Vec<String>,
    pub sample: Vec<Vec<String>>,
}

/// UTF-8 unless the bytes aren't valid UTF-8, then Latin-1 (close to Windows-1252, which older exports use). A
/// character cut off at the end of the sample doesn't count against UTF-8.
pub(crate) fn guess_encoding(bytes: &[u8]) -> &'static str {
    match std::str::from_utf8(bytes) {
        Ok(_) => "utf-8",
        Err(e) if e.error_len().is_none() => "utf-8",
        Err(_) => "latin-1",
    }
}

/// The web importer's rule: comma, unless the header has more semicolons or tabs.
pub(crate) fn pick_separator(line: &str) -> char {
    let n = |c: char| line.matches(c).count();
    let commas = n(',');
    if n(';') > commas {
        ';'
    } else if n('\t') > commas {
        '\t'
    } else {
        ','
    }
}

/// The file's first megabyte: header row and up to five rows under it.
pub(crate) fn preview(path: &Path) -> Result<CsvPreview, String> {
    let size = std::fs::metadata(path).map_err(io_err("read the file"))?.len();
    let mut buf = vec![0u8; size.min(1 << 20) as usize];
    let n = read_up_to(&mut File::open(path).map_err(io_err("open the file"))?, &mut buf)?;
    buf.truncate(n);
    let bom = if buf.starts_with(b"\xef\xbb\xbf") { 3 } else { 0 };
    let bytes = &buf[bom..];
    let encoding = guess_encoding(bytes);
    let mut text = if encoding == "utf-8" {
        String::from_utf8_lossy(bytes).into_owned()
    } else {
        // The engine decoded "latin1" as browsers do, which is Windows-1252.
        encoding_rs::WINDOWS_1252.decode_without_bom_handling(bytes).0.into_owned()
    };
    if text.starts_with('\u{feff}') {
        text.remove(0);
    }
    let first = text.split('\n').next().unwrap_or("");
    let delimiter = pick_separator(first);
    let mut s = CsvStream::default();
    let mut got = s.push(&text)?;
    if n as u64 >= size {
        got.extend(s.end()?);
    }
    let headers = got.first().filter(|h| !h.is_empty()).cloned().ok_or_else(|| permanent("The file needs a header row."))?;
    Ok(CsvPreview { encoding, delimiter: delimiter.to_string(), headers, sample: got.iter().skip(1).take(5).cloned().collect() })
}

/// An RFC 4180 parser fed in pieces (the web importer's CsvStream): push() returns the rows a piece completes,
/// end() the last one. The separator is picked from the header line. Blank lines are skipped; fields are trimmed.
#[derive(Default)]
pub(crate) struct CsvStream {
    sep: Option<char>,
    head: String,
    carry: bool,
    field: String,
    row: Vec<String>,
    quoted: bool,
    /// In a quoted field, the last character was a quote: the closing one or the first of a doubled one.
    quote_seen: bool,
    started: bool,
}

impl CsvStream {
    pub fn push(&mut self, chunk: &str) -> Result<Vec<Vec<String>>, String> {
        let mut text = chunk;
        if !self.started {
            text = text.strip_prefix('\u{feff}').unwrap_or(text);
            self.started = true;
        }
        let mut owned;
        if self.sep.is_none() {
            self.head.push_str(text);
            let nl = self.head.find(['\r', '\n']);
            if nl.is_none() && self.head.len() < 1_000_000 {
                return Ok(Vec::new());
            }
            self.sep = Some(pick_separator(nl.map_or(self.head.as_str(), |i| &self.head[..i])));
            owned = std::mem::take(&mut self.head);
        } else {
            owned = text.to_string();
        }
        // A carriage return at the very end may be half of \r\n: keep it for the next piece.
        if self.carry {
            owned.insert(0, '\r');
            self.carry = false;
        }
        if owned.ends_with('\r') {
            owned.pop();
            self.carry = true;
        }
        self.consume(&owned)
    }

    pub fn end(&mut self) -> Result<Vec<Vec<String>>, String> {
        let mut out = Vec::new();
        if self.sep.is_none() {
            self.sep = Some(pick_separator(&self.head));
            let head = std::mem::take(&mut self.head);
            out.extend(self.consume(&head)?);
        }
        if self.carry {
            self.carry = false;
            out.extend(self.consume("\r")?);
        }
        self.quote_seen = false;
        self.quoted = false;
        if !self.field.is_empty() || !self.row.is_empty() {
            let f = std::mem::take(&mut self.field);
            self.row.push(f);
            let row = std::mem::take(&mut self.row);
            if row.iter().any(|f| !f.trim().is_empty()) {
                out.push(row.iter().map(|f| f.trim().to_string()).collect());
            }
        }
        Ok(out)
    }

    fn consume(&mut self, src: &str) -> Result<Vec<Vec<String>>, String> {
        let sep = self.sep.unwrap_or(',');
        let mut out = Vec::new();
        let mut it = src.chars().peekable();
        while let Some(ch) = it.next() {
            if self.quoted {
                if self.quote_seen {
                    self.quote_seen = false;
                    if ch == '"' {
                        self.field.push('"');
                        continue;
                    }
                    // The character after a closing quote is read normally.
                    self.quoted = false;
                } else if ch == '"' {
                    self.quote_seen = true;
                    continue;
                } else {
                    self.field.push(ch);
                    if self.field.len() > MAX_FIELD {
                        return Err(permanent("A field in the file is too long. Check the file's quoting."));
                    }
                    continue;
                }
            }
            if ch == '"' && self.field.is_empty() {
                self.quoted = true;
            } else if ch == sep {
                let f = std::mem::take(&mut self.field);
                self.row.push(f);
            } else if ch == '\n' || ch == '\r' {
                if ch == '\r' && it.peek() == Some(&'\n') {
                    it.next();
                }
                let f = std::mem::take(&mut self.field);
                self.row.push(f);
                let row = std::mem::take(&mut self.row);
                if row.iter().any(|f| !f.trim().is_empty()) {
                    out.push(row.iter().map(|f| f.trim().to_string()).collect());
                }
            } else {
                self.field.push(ch);
                if self.field.len() > MAX_FIELD {
                    return Err(permanent("A field in the file is too long. Check the file's quoting."));
                }
            }
        }
        Ok(out)
    }
}

/// Splits a CSV into chunks at row boundaries from byte `cursor.offset` (0, or a boundary saved earlier). A newline
/// only ends a row outside quotes; a file whose quotes never balance is still cut at four times the chunk size, so a
/// broken file can't grow one chunk forever. The bytes are copied as they are (DuckDB reads the encoding).
pub(crate) fn chunks(a: &OpenArgs, ctx: &Ctx, sink: &mut Sink) -> Result<(), String> {
    let f = File::open(&a.path).map_err(io_err("open the file"))?;
    let mut out = ChunkWriter::new(&a.work, a.first_index);
    let mut buf = vec![0u8; 8 << 20];
    let chunk_bytes = a.chunk_bytes;
    let mut pos = a.cursor.offset.unwrap_or(0);
    let mut chunk_start = pos;
    let mut odd = false;
    let mut quoted_newline = false;
    loop {
        ctx.check()?;
        let n = read_at(&f, &mut buf, pos)?;
        if n == 0 {
            break;
        }
        let b = &buf[..n];
        let target = chunk_bytes.saturating_sub(pos - chunk_start);
        // Bytes before the target only need their quotes counted.
        let limit = (target.min(n as u64)) as usize;
        for &c in &b[..limit] {
            if c == b'"' {
                odd = !odd;
            } else if c == b'\n' && odd {
                quoted_newline = true;
            }
        }
        // Past the target: cut at the first newline outside quotes (or any newline past four times the chunk size).
        let force_at = (chunk_bytes * 4).saturating_sub(pos - chunk_start);
        let mut cut = None;
        let mut i = limit;
        while let Some(k) = memchr::memchr2(b'"', b'\n', &b[i..]) {
            let j = i + k;
            if b[j] == b'"' {
                odd = !odd;
            } else if !odd || j as u64 >= force_at {
                cut = Some(j + 1);
                break;
            } else {
                quoted_newline = true;
            }
            i = j + 1;
        }
        let Some(cut) = cut else {
            out.write(b)?;
            pos += n as u64;
            ctx.progress.bytes(pos);
            continue;
        };
        out.write(&b[..cut])?;
        pos += cut as u64;
        ctx.progress.bytes(pos);
        let file = out.close()?.expect("a chunk was written");
        sink(Chunk { file, format: None, header: chunk_start == 0, parallel: !quoted_newline, bytes_done: pos, next: Cursor { offset: Some(pos), ..Default::default() }, columns: None })?;
        chunk_start = pos;
        odd = false;
        quoted_newline = false;
    }
    if let Some(file) = out.close()? {
        sink(Chunk { file, format: None, header: chunk_start == 0, parallel: !quoted_newline, bytes_done: pos, next: Cursor { offset: Some(pos), ..Default::default() }, columns: None })?;
    }
    Ok(())
}

pub(crate) fn read_at(f: &File, buf: &mut [u8], pos: u64) -> Result<usize, String> {
    loop {
        match f.read_at(buf, pos) {
            Ok(n) => return Ok(n),
            Err(e) if e.kind() == std::io::ErrorKind::Interrupted => {}
            Err(e) => return Err(format!("Couldn't read the file: {e}.")),
        }
    }
}
