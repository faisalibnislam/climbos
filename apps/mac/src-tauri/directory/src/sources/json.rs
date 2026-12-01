//! JSON arrays and NDJSON. The file is split into records here (one per line, or the elements of a top-level array,
//! pretty-printed or not); each chunk of records is turned into a small Parquet file by DuckDB's built-in json
//! reader with the columns the import maps (c0, c1, ... as text) plus `ok` and `line`, so a line that isn't valid
//! JSON is kept as a rejected row with its text.
//!
//! Nested values: objects become dotted columns ("address.city") so they can be mapped; arrays (and anything deeper
//! than four levels) stay as JSON text, which can be kept as extra.

use std::fs::File;
use std::io::{BufWriter, Write};
use std::path::Path;

use serde::de::{Deserialize, Deserializer, MapAccess, SeqAccess, Visitor};

use super::chunk::chunk_path;
use super::csv::read_at;
use super::text::{js_number, lit};
use super::{io_err, permanent, Chunk, Ctx, Cursor, Field, OpenArgs, Sink};

pub(crate) const MAX_FIELDS: usize = 300;
const MAX_DEPTH: usize = 4;

/// A record longer than this means the file is broken (quotes that never close): stop rather than buffer the rest.
const MAX_RECORD: usize = 256 << 20;

const NOT_RECORDS: &str = "This JSON file isn't a list of records. Use an array of objects ([{…}, {…}]) or one object per line (NDJSON).";

#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) enum Layout {
    Array,
    Lines,
}

/// Splits JSON bytes into records a piece at a time. `push` calls back with each complete record (newlines inside
/// turned into spaces: JSON never has raw newlines inside strings, so any are spacing) and the byte offset after it.
pub(crate) struct Splitter {
    layout: Layout,
    depth: i32,
    in_str: bool,
    esc: bool,
    started: bool,
    ended: bool,
    cur: Vec<u8>,
    has_content: bool,
}

impl Splitter {
    /// `from_start` is false when reading from a saved offset between records.
    pub fn new(layout: Layout, from_start: bool) -> Splitter {
        Splitter {
            layout,
            depth: if layout == Layout::Array && !from_start { 1 } else { 0 },
            in_str: false,
            esc: false,
            started: layout == Layout::Lines || !from_start,
            ended: false,
            cur: Vec::new(),
            has_content: false,
        }
    }

    /// Feeds bytes found at file offset `pos`.
    pub fn push(&mut self, b: &[u8], pos: u64, emit: &mut dyn FnMut(&[u8], u64)) -> Result<(), String> {
        if self.layout == Layout::Lines {
            let mut from = 0;
            while let Some(k) = memchr::memchr(b'\n', &b[from..]) {
                let nl = from + k;
                if self.cur.is_empty() {
                    // The whole line is in this piece: no copy unless it needs cleaning.
                    let line = &b[from..nl];
                    if line.iter().any(|c| !c.is_ascii_whitespace()) {
                        if line.contains(&b'\r') {
                            let clean: Vec<u8> = line.iter().map(|&c| if c == b'\r' { b' ' } else { c }).collect();
                            emit(&clean, pos + nl as u64 + 1);
                        } else {
                            emit(line, pos + nl as u64 + 1);
                        }
                    }
                } else {
                    self.take(&b[from..nl]);
                    if let Some(rec) = self.flush() {
                        emit(&rec, pos + nl as u64 + 1);
                    }
                }
                from = nl + 1;
            }
            if from < b.len() {
                self.take(&b[from..]);
            }
            return self.check_size();
        }
        let mut seg = 0;
        for (i, &c) in b.iter().enumerate() {
            if self.ended {
                return Ok(());
            }
            if self.in_str {
                if self.esc {
                    self.esc = false;
                } else if c == b'\\' {
                    self.esc = true;
                } else if c == b'"' {
                    self.in_str = false;
                }
                continue;
            }
            if !self.started {
                if c == b'[' {
                    self.started = true;
                    self.depth = 1;
                    seg = i + 1;
                } else if !matches!(c, b' ' | b'\t' | b'\n' | b'\r' | 0xef | 0xbb | 0xbf) {
                    return Err(permanent(NOT_RECORDS));
                }
                continue;
            }
            match c {
                b'"' => self.in_str = true,
                b'{' | b'[' => self.depth += 1,
                b'}' | b']' => {
                    self.depth -= 1;
                    if self.depth == 0 {
                        // The array's closing bracket.
                        self.take(&b[seg..i]);
                        if let Some(rec) = self.flush() {
                            emit(&rec, pos + i as u64 + 1);
                        }
                        self.ended = true;
                        return Ok(());
                    }
                }
                b',' if self.depth == 1 => {
                    self.take(&b[seg..i]);
                    if let Some(rec) = self.flush() {
                        emit(&rec, pos + i as u64 + 1);
                    }
                    seg = i + 1;
                }
                _ => {}
            }
        }
        if self.started && !self.ended {
            self.take(&b[seg..]);
        }
        self.check_size()
    }

    fn check_size(&self) -> Result<(), String> {
        if self.cur.len() > MAX_RECORD {
            return Err(permanent("A record in this JSON file is too long. Check that its quotes and brackets close."));
        }
        Ok(())
    }

    /// The last record when the file ends without a newline.
    pub fn end(&mut self) -> Option<Vec<u8>> {
        if self.layout == Layout::Lines {
            self.flush()
        } else {
            None
        }
    }

    fn take(&mut self, part: &[u8]) {
        if part.is_empty() {
            return;
        }
        self.cur.extend_from_slice(part);
        if !self.has_content {
            self.has_content = part.iter().any(|&c| !matches!(c, b' ' | b'\t' | b'\n' | b'\r'));
        }
    }

    fn flush(&mut self) -> Option<Vec<u8>> {
        let had = self.has_content;
        self.has_content = false;
        let mut rec = std::mem::take(&mut self.cur);
        if !had {
            return None;
        }
        for c in rec.iter_mut() {
            if *c == b'\n' || *c == b'\r' {
                *c = b' ';
            }
        }
        Some(rec)
    }
}

fn bom_len(f: &File) -> Result<u64, String> {
    let mut b = [0u8; 3];
    let n = read_at(f, &mut b, 0)?;
    Ok(if n == 3 && b == [0xef, 0xbb, 0xbf] { 3 } else { 0 })
}

pub(crate) fn layout(path: &Path) -> Result<Layout, String> {
    let f = File::open(path).map_err(io_err("open the file"))?;
    let mut b = vec![0u8; 4096];
    let n = read_at(&f, &mut b, 0)?;
    for &c in &b[..n] {
        if matches!(c, 0xef | 0xbb | 0xbf | b' ' | b'\t' | b'\n' | b'\r') {
            continue;
        }
        return match c {
            b'[' => Ok(Layout::Array),
            b'{' => Ok(Layout::Lines),
            _ => Err(permanent(NOT_RECORDS)),
        };
    }
    Err(permanent(NOT_RECORDS))
}

// ---------------------------------------------------------------- preview

/// A parsed JSON value that keeps keys in the file's order and numbers as JavaScript writes them.
#[derive(Debug, Clone)]
enum J {
    Null,
    Bool(bool),
    Num(String),
    Str(String),
    Arr(Vec<J>),
    Obj(Vec<(String, J)>),
}

impl<'de> Deserialize<'de> for J {
    fn deserialize<D: Deserializer<'de>>(d: D) -> Result<J, D::Error> {
        struct V;
        impl<'de> Visitor<'de> for V {
            type Value = J;
            fn expecting(&self, f: &mut std::fmt::Formatter) -> std::fmt::Result {
                f.write_str("JSON")
            }
            fn visit_unit<E>(self) -> Result<J, E> {
                Ok(J::Null)
            }
            fn visit_none<E>(self) -> Result<J, E> {
                Ok(J::Null)
            }
            fn visit_bool<E>(self, v: bool) -> Result<J, E> {
                Ok(J::Bool(v))
            }
            fn visit_i64<E>(self, v: i64) -> Result<J, E> {
                Ok(J::Num(if v.unsigned_abs() < 1 << 53 { v.to_string() } else { js_number(v as f64) }))
            }
            fn visit_u64<E>(self, v: u64) -> Result<J, E> {
                Ok(J::Num(if v < 1 << 53 { v.to_string() } else { js_number(v as f64) }))
            }
            fn visit_f64<E>(self, v: f64) -> Result<J, E> {
                Ok(J::Num(js_number(v)))
            }
            fn visit_str<E>(self, v: &str) -> Result<J, E> {
                Ok(J::Str(v.to_string()))
            }
            fn visit_string<E>(self, v: String) -> Result<J, E> {
                Ok(J::Str(v))
            }
            fn visit_seq<A: SeqAccess<'de>>(self, mut a: A) -> Result<J, A::Error> {
                let mut out = Vec::new();
                while let Some(x) = a.next_element()? {
                    out.push(x);
                }
                Ok(J::Arr(out))
            }
            fn visit_map<A: MapAccess<'de>>(self, mut a: A) -> Result<J, A::Error> {
                let mut out: Vec<(String, J)> = Vec::new();
                while let Some((k, v)) = a.next_entry::<String, J>()? {
                    // A repeated key keeps its first place and its last value, as JavaScript does.
                    match out.iter_mut().find(|(x, _)| *x == k) {
                        Some(slot) => slot.1 = v,
                        None => out.push((k, v)),
                    }
                }
                Ok(J::Obj(out))
            }
        }
        d.deserialize_any(V)
    }
}

/// Compact JSON text (JSON.stringify).
fn stringify(v: &J, out: &mut String) {
    match v {
        J::Null => out.push_str("null"),
        J::Bool(b) => out.push_str(if *b { "true" } else { "false" }),
        J::Num(n) => out.push_str(n),
        J::Str(s) => out.push_str(&serde_json::to_string(s).unwrap_or_default()),
        J::Arr(a) => {
            out.push('[');
            for (i, x) in a.iter().enumerate() {
                if i > 0 {
                    out.push(',');
                }
                stringify(x, out);
            }
            out.push(']');
        }
        J::Obj(o) => {
            out.push('{');
            for (i, (k, x)) in o.iter().enumerate() {
                if i > 0 {
                    out.push(',');
                }
                out.push_str(&serde_json::to_string(k).unwrap_or_default());
                out.push(':');
                stringify(x, out);
            }
            out.push('}');
        }
    }
}

/// Adds the record's key paths to `fields` (in order of first appearance); keys seen empty go to `nulls`.
fn collect_paths(v: &J, prefix: &[String], fields: &mut Vec<Vec<String>>, nulls: &mut Vec<Vec<String>>) {
    let J::Obj(o) = v else { return };
    for (k, x) in o {
        let mut path = prefix.to_vec();
        path.push(k.clone());
        match x {
            J::Obj(inner) if !inner.is_empty() && path.len() < MAX_DEPTH => collect_paths(x, &path, fields, nulls),
            J::Null => {
                if !nulls.contains(&path) {
                    nulls.push(path);
                }
            }
            _ => {
                if fields.len() < MAX_FIELDS && !fields.contains(&path) {
                    fields.push(path);
                }
            }
        }
    }
}

fn value_at(v: &J, path: &[String]) -> Option<String> {
    let mut cur = v;
    for k in path {
        let J::Obj(o) = cur else { return None };
        cur = &o.iter().find(|(x, _)| x == k)?.1;
    }
    match cur {
        J::Null => None,
        J::Str(s) => Some(s.clone()),
        J::Num(n) => Some(n.clone()),
        J::Bool(b) => Some(b.to_string()),
        J::Arr(_) | J::Obj(_) => {
            let mut s = String::new();
            stringify(cur, &mut s);
            Some(s)
        }
    }
}

pub(crate) struct JsonPreview {
    pub fields: Vec<Field>,
    pub sample: Vec<Vec<Option<String>>>,
    pub rows: Option<u64>,
    #[allow(dead_code)]
    pub layout: Layout,
}

/// The columns (key paths of the first thousand records, or the first 8 MB) and a few sample rows.
pub(crate) fn preview(path: &Path) -> Result<JsonPreview, String> {
    let layout = layout(path)?;
    let f = File::open(path).map_err(io_err("open the file"))?;
    let size = f.metadata().map(|m| m.len()).unwrap_or(0);
    let mut records: Vec<J> = Vec::new();
    let mut bad = 0usize;
    let mut sampled_bytes = 0u64;
    let mut split = Splitter::new(layout, true);
    let mut buf = vec![0u8; 1 << 20];
    let mut pos = bom_len(&f)?;
    let parse = |rec: &[u8], records: &mut Vec<J>, bad: &mut usize| match serde_json::from_slice::<J>(rec) {
        Ok(v) => records.push(v),
        Err(_) => *bad += 1,
    };
    while records.len() + bad < 1000 && pos < 8 << 20 {
        let n = read_at(&f, &mut buf, pos)?;
        if n == 0 {
            if let Some(last) = split.end() {
                parse(&last, &mut records, &mut bad);
            }
            break;
        }
        split.push(&buf[..n], pos, &mut |rec, after| {
            if records.len() + bad < 1000 {
                parse(rec, &mut records, &mut bad);
                sampled_bytes = after;
            }
        })?;
        pos += n as u64;
    }
    if records.is_empty() {
        return Err(permanent(if bad > 0 { "The first records of this file aren't valid JSON." } else { "This JSON file has no records." }));
    }
    let mut fields: Vec<Vec<String>> = Vec::new();
    let mut nulls: Vec<Vec<String>> = Vec::new();
    for r in &records {
        collect_paths(r, &[], &mut fields, &mut nulls);
    }
    // Keys only ever seen empty, unless other records show they hold an object (then its fields are the columns).
    for path in nulls {
        let dotted = format!("{}.", path.join("."));
        if !fields.contains(&path) && fields.len() < MAX_FIELDS && !fields.iter().any(|f| format!("{}.", f.join(".")).starts_with(&dotted)) {
            fields.push(path);
        }
    }
    if fields.is_empty() {
        return Err(permanent("This JSON file's records have no fields. Use objects, such as {\"email\": \"…\"}."));
    }
    let done = records.len() + bad;
    let rows = (sampled_bytes > 0 && done > 0).then(|| ((size as f64 / sampled_bytes as f64) * done as f64).round() as u64);
    let sample = records.iter().take(5).map(|r| fields.iter().map(|p| value_at(r, p)).collect()).collect();
    Ok(JsonPreview { fields: fields.into_iter().map(|path| Field { path, json: false }).collect(), sample, rows, layout })
}

// ---------------------------------------------------------------- chunks

/// A JSON path for DuckDB: $."a"."b" (quotes in keys escaped).
fn json_path(path: &[String]) -> String {
    let mut s = String::from("$");
    for k in path {
        s.push_str(&format!(".\"{}\"", k.replace('\\', "\\\\").replace('"', "\\\"")));
    }
    s
}

/// SQL that turns an NDJSON chunk into the import's columns.
pub(crate) fn chunk_sql(ndjson: &str, fields: &[Field], width: usize, out: &str) -> String {
    let paths: Vec<String> = (0..width).map(|i| fields.get(i).map(|f| lit(&json_path(&f.path))).unwrap_or_else(|| "'$.\"__climbos_none__\"'".into())).collect();
    let cols: Vec<String> = (0..width).map(|i| format!("v[{}] as c{i}", i + 1)).collect();
    format!(
        "copy (select {}, v is not null as ok, case when v is null then left(line, 500) end as line
    from (select line, try(json_extract_string(line, [{}])) as v
      from read_csv({}, columns = {{'line': 'VARCHAR'}}, header = false, delim = chr(1), quote = '', escape = '',
        auto_detect = false, strict_mode = false, ignore_errors = true, max_line_size = 10000000, parallel = true))
    ) to {} (format parquet, compression zstd)",
        cols.join(", "),
        paths.join(", "),
        lit(ndjson),
        lit(out)
    )
}

/// The records as Parquet chunks of about `chunk_bytes` of JSON each, from byte `cursor.offset` (0 or a saved record
/// boundary).
pub(crate) fn chunks(a: &OpenArgs, ctx: &Ctx, sink: &mut Sink) -> Result<(), String> {
    let db = a.db.as_deref().ok_or_else(|| permanent("JSON files need the Directory's DuckDB."))?;
    let layout = layout(&a.path)?;
    let f = File::open(&a.path).map_err(io_err("open the file"))?;
    let size = f.metadata().map(|m| m.len()).unwrap_or(0);
    let (_db, conn) = crate::duck::host().private(db)?;
    let offset = a.cursor.offset.unwrap_or(0);
    let mut split = Splitter::new(layout, offset == 0);
    let mut buf = vec![0u8; 8 << 20];
    let mut pos = if offset > 0 { offset } else { bom_len(&f)? };

    struct State<'s> {
        index: u64,
        out: Option<BufWriter<File>>,
        pending: u64,
        boundary: u64,
        error: Option<String>,
        a: &'s OpenArgs,
    }
    let mut st = State { index: a.first_index, out: None, pending: 0, boundary: offset, error: None, a };
    let write = |st: &mut State, rec: &[u8]| -> Result<(), String> {
        if st.out.is_none() {
            let p = chunk_path(&st.a.work, st.index, "ndjson");
            st.out = Some(BufWriter::with_capacity(1 << 20, File::create(&p).map_err(|e| format!("Couldn't write {}: {e}.", p.display()))?));
        }
        let w = st.out.as_mut().unwrap();
        w.write_all(rec).and_then(|_| w.write_all(b"\n")).map_err(|e| format!("Couldn't write a chunk of the import: {e}."))?;
        st.pending += rec.len() as u64 + 1;
        Ok(())
    };
    // Closes the NDJSON chunk and has DuckDB turn it into Parquet.
    let finish = |st: &mut State, bytes_done: u64| -> Result<Option<Chunk>, String> {
        let Some(mut w) = st.out.take() else { return Ok(None) };
        w.flush().map_err(|e| format!("Couldn't write a chunk of the import: {e}."))?;
        drop(w);
        let src = chunk_path(&st.a.work, st.index, "ndjson");
        let dest = chunk_path(&st.a.work, st.index, "parquet");
        let (src_s, dest_s) = (src.to_string_lossy().into_owned(), dest.to_string_lossy().into_owned());
        let r = conn.run(&chunk_sql(&src_s, &st.a.fields, st.a.width, &dest_s));
        let _ = std::fs::remove_file(&src);
        r?;
        st.index += 1;
        st.pending = 0;
        Ok(Some(Chunk { file: dest_s, format: Some("parquet"), header: false, parallel: true, bytes_done, next: Cursor { offset: Some(st.boundary), ..Default::default() }, columns: None }))
    };
    loop {
        ctx.check()?;
        let n = read_at(&f, &mut buf, pos)?;
        if n == 0 {
            break;
        }
        let mut ready: Vec<Chunk> = Vec::new();
        split.push(&buf[..n], pos, &mut |rec, after| {
            if st.error.is_some() {
                return;
            }
            let r = write(&mut st, rec).and_then(|_| {
                st.boundary = after;
                if st.pending >= a.chunk_bytes {
                    if let Some(ch) = finish(&mut st, after)? {
                        ready.push(ch);
                    }
                }
                Ok(())
            });
            if let Err(e) = r {
                st.error = Some(e);
            }
        })?;
        pos += n as u64;
        ctx.progress.bytes(pos);
        for ch in ready {
            sink(ch)?;
        }
        if let Some(e) = st.error.take() {
            return Err(e);
        }
    }
    if let Some(last) = split.end() {
        write(&mut st, &last)?;
        st.boundary = pos;
    }
    if let Some(ch) = finish(&mut st, size)? {
        sink(ch)?;
    }
    Ok(())
}
