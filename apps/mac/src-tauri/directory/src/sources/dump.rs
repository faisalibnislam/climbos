//! SQL dump files: pg_dump's plain format (CREATE TABLE, COPY ... FROM stdin blocks and INSERT statements) and
//! mysqldump/MariaDB dumps (INSERT INTO `t` VALUES (...),(...);), turned into tables, columns and rows of text as the
//! file streams past. Nothing in a dump is ever executed: statements are only read for their data.

use std::collections::HashMap;
use std::fs::File;
use std::io::Read;
use std::path::Path;
use std::sync::{Arc, OnceLock};

use regex::Regex;

use super::chunk::ChunkWriter;
use super::{io_err, permanent, Chunk, Ctx, Cursor, OpenArgs, Sink, SourceTable};

fn re(cell: &'static OnceLock<Regex>, pattern: &str) -> &'static Regex {
    cell.get_or_init(|| Regex::new(pattern).expect("a valid pattern"))
}

macro_rules! pattern {
    ($name:ident, $p:expr) => {
        fn $name() -> &'static Regex {
            static CELL: OnceLock<Regex> = OnceLock::new();
            re(&CELL, $p)
        }
    };
}

pattern!(mysql_head, r"(?i)^--\s*(MySQL|MariaDB) dump");
pattern!(dollar_tag, r"(\$[A-Za-z_]*\$)");
pattern!(insert_or_copy, r"(?i)^\s*(INSERT|COPY)\b");
pattern!(copy_head, r#"(?i)^COPY\s+((?:"[^"]+"|[^\s(])+)\s*(?:\(([^)]*)\))?\s+FROM\s+stdin"#);
pattern!(create_head, r"(?i)^CREATE\s+(?:UNLOGGED\s+|TEMPORARY\s+|TEMP\s+)?TABLE\b");
pattern!(create_end, r"\)\s*[^)]*;\s*$");
pattern!(create_end_alone, r"^\s*\)\s*;?\s*$");
pattern!(insert_start, r"(?i)^(INSERT|REPLACE)\s+(?:IGNORE\s+)?INTO\b");
pattern!(create_name, r#"(?i)^CREATE\s+(?:UNLOGGED\s+|TEMPORARY\s+|TEMP\s+)?TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?((?:"[^"]+"|`[^`]+`|[^\s(])+)\s*\("#);
pattern!(column_name, r#"^("[^"]+"|`[^`]+`|\[[^\]]+\]|\S+)"#);
pattern!(constraint, r"(?i)^(constraint|primary|unique|key|index|foreign|check|fulltext|spatial|exclude|period|like)\b");
// The table must be followed by a space or a column list before VALUES (so a table named `my_values` isn't cut short).
pattern!(insert_head, r#"(?is)^(?:INSERT|REPLACE)\s+(?:IGNORE\s+)?INTO\s+((?:"[^"]+"|`[^`]+`|[^\s(])+)(?:\s*\(([^)]*)\)\s*|\s+)VALUES\s*$"#);
pattern!(cast_suffix, r#"::[\w\s".\[\]]+$"#);
pattern!(looks_mysql, r"(?im)^--\s*(MySQL|MariaDB) dump|^/\*!40\d{3}");
pattern!(looks_pg, r"(?im)^--\s*PostgreSQL database dump");
pattern!(looks_sql, r"(?im)^(CREATE\s+TABLE|INSERT\s+INTO|COPY\s+\S+.*FROM\s+stdin;)");

/// A quick look at a file's start: "pg" when it reads like pg_dump, "mysql" for mysqldump/MariaDB, None otherwise.
pub(crate) fn looks_like_dump(head: &str) -> Option<&'static str> {
    if looks_mysql().is_match(head) {
        Some("mysql")
    } else if looks_pg().is_match(head) || looks_sql().is_match(head) {
        Some("pg")
    } else {
        None
    }
}

fn unquote(s: &str) -> &str {
    let s = s.strip_prefix(['"', '`', '[']).unwrap_or(s);
    s.strip_suffix(['"', '`', ']']).unwrap_or(s)
}

/// "public"."People" / `db`.`people` / people → public.People, db.people, people.
pub(crate) fn table_name(raw: &str) -> String {
    raw.trim().split('.').map(|p| unquote(p.trim())).collect::<Vec<_>>().join(".")
}

fn column_list(raw: &str) -> Vec<String> {
    raw.split(',').map(|c| unquote(c.trim()).to_string()).filter(|c| !c.is_empty()).collect()
}

/// COPY's text format: \N is null; backslash escapes (octal and hex ones are bytes).
pub(crate) fn copy_value(v: &[u8]) -> Option<String> {
    if v == b"\\N" {
        return None;
    }
    if !v.contains(&b'\\') {
        return Some(String::from_utf8_lossy(v).into_owned());
    }
    let mut out = Vec::with_capacity(v.len());
    let mut i = 0;
    while i < v.len() {
        let c = v[i];
        if c != b'\\' || i + 1 >= v.len() {
            out.push(c);
            i += 1;
            continue;
        }
        let e = v[i + 1];
        i += 2;
        match e {
            b'x' if i < v.len() && v[i].is_ascii_hexdigit() => {
                let mut n = 0u32;
                let mut k = 0;
                while k < 2 && i < v.len() && v[i].is_ascii_hexdigit() {
                    n = n * 16 + (v[i] as char).to_digit(16).unwrap();
                    i += 1;
                    k += 1;
                }
                out.push(n as u8);
            }
            b'0'..=b'7' => {
                let mut n = (e - b'0') as u32;
                let mut k = 1;
                while k < 3 && i < v.len() && (b'0'..=b'7').contains(&v[i]) {
                    n = n * 8 + (v[i] - b'0') as u32;
                    i += 1;
                    k += 1;
                }
                out.push(n as u8);
            }
            b'b' => out.push(8),
            b'f' => out.push(12),
            b'n' => out.push(b'\n'),
            b'r' => out.push(b'\r'),
            b't' => out.push(b'\t'),
            b'v' => out.push(11),
            other => out.push(other),
        }
    }
    Some(String::from_utf8_lossy(&out).into_owned())
}

/// The longest line (or CREATE TABLE statement) kept while looking for its end.
const MAX_LINE: usize = 64 << 20;

/// One row read from a dump: its table, values (None for NULL) and the columns they're in (the statement's own list).
pub(crate) struct Row {
    pub table: Arc<str>,
    pub values: Vec<Option<String>>,
    pub columns: Arc<Vec<String>>,
}

enum Mode {
    Line,
    Copy { table: Arc<str>, columns: Arc<Vec<String>>, wanted: bool },
    Create(String),
    Insert,
}

#[derive(PartialEq)]
enum Phase {
    Head,
    Between,
    Tuple,
}

/// The INSERT statement being read, character by character.
struct Insert {
    phase: Phase,
    head: Vec<u8>,
    table: Arc<str>,
    columns: Arc<Vec<String>>,
    wanted: bool,
    values: Vec<Option<String>>,
    /// Text of the value outside quotes (a number, NULL, a prefix like E or _binary, a function call).
    raw: Vec<u8>,
    /// The quoted string's contents.
    content: Vec<u8>,
    quoted: bool,
    in_str: bool,
    /// The quoted string goes into `raw` (it's inside a function call's parentheses).
    str_raw: bool,
    esc: bool,
    quote_seen: bool,
    backslash: bool,
    depth: i32,
}

impl Insert {
    fn new() -> Insert {
        Insert {
            phase: Phase::Head,
            head: Vec::new(),
            table: Arc::from(""),
            columns: Arc::new(Vec::new()),
            wanted: false,
            values: Vec::new(),
            raw: Vec::new(),
            content: Vec::new(),
            quoted: false,
            in_str: false,
            str_raw: false,
            esc: false,
            quote_seen: false,
            backslash: false,
            depth: 0,
        }
    }
}

/// Feed it bytes with push() (any piece size) and finish with end(); take the rows read so far with take(). Only the
/// `only` table's rows are kept when it's set, and at most `per_table` rows of each when that is.
pub(crate) struct DumpReader {
    mode: Mode,
    line: Vec<u8>,
    mysql: bool,
    dollar: Option<String>,
    /// Tables in the order they appear, with their columns.
    pub tables: Vec<(String, Vec<String>)>,
    index: HashMap<String, usize>,
    ins: Insert,
    only: Option<String>,
    per_table: Option<usize>,
    counts: HashMap<String, usize>,
    rows: Vec<Row>,
}

impl DumpReader {
    pub fn new(only: Option<String>, per_table: Option<usize>) -> DumpReader {
        DumpReader {
            mode: Mode::Line,
            line: Vec::new(),
            mysql: false,
            dollar: None,
            tables: Vec::new(),
            index: HashMap::new(),
            ins: Insert::new(),
            only,
            per_table,
            counts: HashMap::new(),
            rows: Vec::new(),
        }
    }

    /// The rows read since the last take().
    pub fn take(&mut self) -> Vec<Row> {
        std::mem::take(&mut self.rows)
    }

    pub fn columns_of(&self, table: &str) -> Option<&Vec<String>> {
        self.index.get(table).map(|&i| &self.tables[i].1)
    }

    pub fn has_table(&self, table: &str) -> bool {
        self.index.contains_key(table)
    }

    pub fn push(&mut self, text: &[u8]) {
        let mut i = 0;
        while i < text.len() {
            if matches!(self.mode, Mode::Insert) {
                i = self.insert_bytes(text, i);
                continue;
            }
            let Some(k) = memchr::memchr(b'\n', &text[i..]) else {
                self.line.extend_from_slice(&text[i..]);
                // No line in a dump is this long (rows are lines, INSERTs are read byte by byte): it isn't data, and
                // keeping it would let a broken file fill the memory.
                if self.line.len() > MAX_LINE {
                    self.line.clear();
                }
                return;
            };
            let nl = i + k;
            let owned;
            let mut line: &[u8] = if self.line.is_empty() {
                &text[i..nl]
            } else {
                self.line.extend_from_slice(&text[i..nl]);
                owned = std::mem::take(&mut self.line);
                &owned
            };
            if line.last() == Some(&b'\r') {
                line = &line[..line.len() - 1];
            }
            i = nl + 1;
            if self.handle_line(line).is_some() {
                // An INSERT starts on this line: read it byte by byte from its start.
                self.ins = Insert::new();
                self.mode = Mode::Insert;
                let mut rest = line.to_vec();
                rest.push(b'\n');
                self.feed_insert(&rest);
            }
        }
    }

    pub fn end(&mut self) {
        if matches!(self.mode, Mode::Insert) {
            self.feed_insert(b"\n");
        } else if !self.line.is_empty() {
            let line = std::mem::take(&mut self.line);
            if self.handle_line(&line).is_some() {
                self.ins = Insert::new();
                self.mode = Mode::Insert;
                self.feed_insert(&line);
            }
        }
    }

    fn feed_insert(&mut self, text: &[u8]) {
        let mut i = 0;
        while i < text.len() && matches!(self.mode, Mode::Insert) {
            i = self.insert_bytes(text, i);
        }
        // What's left after the statement's end is read as lines again.
        if i < text.len() {
            self.push(&text[i..]);
        }
    }

    fn wanted(&mut self, table: &str) -> bool {
        if let Some(only) = &self.only {
            if only != table {
                return false;
            }
        }
        if let Some(max) = self.per_table {
            let n = self.counts.entry(table.to_string()).or_insert(0);
            if *n >= max {
                return false;
            }
        }
        true
    }

    fn emit(&mut self, table: Arc<str>, values: Vec<Option<String>>, columns: Arc<Vec<String>>) {
        if let Some(max) = self.per_table {
            let n = self.counts.entry(table.to_string()).or_insert(0);
            if *n >= max {
                return;
            }
            *n += 1;
        }
        self.rows.push(Row { table, values, columns });
    }

    /// Handles one whole line; Some(()) when it begins an INSERT.
    fn handle_line(&mut self, line: &[u8]) -> Option<()> {
        match &mut self.mode {
            Mode::Copy { table, columns, wanted } => {
                if line == b"\\." {
                    self.mode = Mode::Line;
                    return None;
                }
                if *wanted {
                    let values: Vec<Option<String>> = line.split(|&c| c == b'\t').map(copy_value).collect();
                    let (t, c) = (table.clone(), columns.clone());
                    self.emit(t, values, c);
                    // Enough samples of this table: skip the rest of the block cheaply.
                    if let (Some(max), Mode::Copy { table, wanted, .. }) = (self.per_table, &mut self.mode) {
                        if self.counts.get(&**table).copied().unwrap_or(0) >= max {
                            *wanted = false;
                        }
                    }
                }
                return None;
            }
            Mode::Create(text) => {
                let l = String::from_utf8_lossy(line);
                text.push('\n');
                text.push_str(&l);
                if text.len() > MAX_LINE {
                    // A CREATE TABLE that never ends: not one this reads.
                    self.mode = Mode::Line;
                    return None;
                }
                if create_end().is_match(&l) || create_end_alone().is_match(&l) {
                    let text = std::mem::take(text);
                    self.finish_create(&text);
                    self.mode = Mode::Line;
                }
                return None;
            }
            _ => {}
        }
        let l = String::from_utf8_lossy(line);
        // Inside a function body ($$ ... $$) nothing is data.
        if let Some(tag) = &self.dollar {
            if l.contains(tag.as_str()) {
                self.dollar = None;
            }
            return None;
        }
        if mysql_head().is_match(&l) || l.starts_with("/*!40") {
            self.mysql = true;
        }
        if let Some(m) = dollar_tag().captures(&l) {
            if !insert_or_copy().is_match(&l) {
                let tag = m[1].to_string();
                if l.matches(tag.as_str()).count() % 2 == 1 {
                    self.dollar = Some(tag);
                }
                return None;
            }
        }
        if let Some(m) = copy_head().captures(&l) {
            let table = table_name(&m[1]);
            let columns = match m.get(2) {
                Some(c) => column_list(c.as_str()),
                None => self.columns_of(&table).cloned().unwrap_or_default(),
            };
            self.note_table(&table, &columns);
            let wanted = self.wanted(&table);
            self.mode = Mode::Copy { table: Arc::from(table), columns: Arc::new(columns), wanted };
            return None;
        }
        if create_head().is_match(&l) {
            if l.trim_end().ends_with(';') {
                self.finish_create(&l);
            } else {
                self.mode = Mode::Create(l.into_owned());
            }
            return None;
        }
        if insert_start().is_match(&l) {
            return Some(());
        }
        None
    }

    fn finish_create(&mut self, text: &str) {
        let Some(head) = create_name().captures(text) else { return };
        let body = &text[head.get(0).unwrap().end()..];
        let mut columns = Vec::new();
        let mut depth = 0;
        let mut cur = String::new();
        let flush = |cur: &mut String, columns: &mut Vec<String>| {
            let t = cur.trim().to_string();
            cur.clear();
            if t.is_empty() || constraint().is_match(&t) {
                return;
            }
            if let Some(m) = column_name().captures(&t) {
                columns.push(unquote(&m[1]).to_string());
            }
        };
        for ch in body.chars() {
            if ch == '(' {
                depth += 1;
            }
            if ch == ')' {
                if depth == 0 {
                    flush(&mut cur, &mut columns);
                    break;
                }
                depth -= 1;
            }
            if ch == ',' && depth == 0 {
                flush(&mut cur, &mut columns);
            } else {
                cur.push(ch);
            }
        }
        let name = table_name(&head[1]);
        self.note_table(&name, &columns);
    }

    fn note_table(&mut self, name: &str, columns: &[String]) {
        match self.index.get(name) {
            Some(&i) => {
                if self.tables[i].1.len() < columns.len() {
                    self.tables[i].1 = columns.to_vec();
                }
            }
            None => {
                self.index.insert(name.to_string(), self.tables.len());
                self.tables.push((name.to_string(), columns.to_vec()));
            }
        }
    }

    /// Reads an INSERT statement's bytes from `i`; returns where it stopped (the statement's end, or the text's).
    fn insert_bytes(&mut self, text: &[u8], mut i: usize) -> usize {
        while i < text.len() {
            let ch = text[i];
            i += 1;
            match self.ins.phase {
                Phase::Head => {
                    let s = &mut self.ins;
                    s.head.push(ch);
                    let ends_values = {
                        let t = s.head.trim_ascii_end();
                        t.len() >= 6 && t[t.len() - 6..].eq_ignore_ascii_case(b"values")
                    };
                    if ends_values {
                        let head = String::from_utf8_lossy(&s.head).into_owned();
                        if let Some(m) = insert_head().captures(&head) {
                            let table = table_name(&m[1]);
                            let columns = match m.get(2) {
                                Some(c) => column_list(c.as_str()),
                                None => self.columns_of(&table).cloned().unwrap_or_default(),
                            };
                            self.note_table(&table, &columns);
                            let wanted = self.wanted(&table);
                            let s = &mut self.ins;
                            s.table = Arc::from(table);
                            s.columns = Arc::new(columns);
                            s.wanted = wanted;
                            s.phase = Phase::Between;
                            continue;
                        }
                    }
                    let s = &mut self.ins;
                    if s.head.len() > 100_000 || ch == b';' {
                        // Not an INSERT ... VALUES this reads (INSERT ... SELECT): skip the statement.
                        self.mode = Mode::Line;
                        return i;
                    }
                }
                Phase::Between => {
                    if ch == b'(' {
                        let s = &mut self.ins;
                        s.phase = Phase::Tuple;
                        s.values.clear();
                        s.raw.clear();
                        s.content.clear();
                        s.quoted = false;
                        s.depth = 0;
                    } else if ch == b';' {
                        self.mode = Mode::Line;
                        return i;
                    }
                }
                Phase::Tuple => {
                    if let Some(row) = self.tuple_byte(ch) {
                        let (t, c) = (self.ins.table.clone(), self.ins.columns.clone());
                        if self.ins.wanted {
                            self.emit(t, row, c);
                            if let Some(max) = self.per_table {
                                if self.counts.get(&*self.ins.table).copied().unwrap_or(0) >= max {
                                    self.ins.wanted = false;
                                }
                            }
                        }
                    }
                }
            }
        }
        i
    }

    /// One byte inside a tuple; the tuple's values when it closes.
    fn tuple_byte(&mut self, ch: u8) -> Option<Vec<Option<String>>> {
        let mysql = self.mysql;
        let s = &mut self.ins;
        if s.in_str {
            if s.esc {
                s.esc = false;
                let c = match ch {
                    b'n' => b'\n',
                    b'r' => b'\r',
                    b't' => b'\t',
                    b'0' => 0,
                    b'b' => 8,
                    b'Z' => 0x1a,
                    other => other,
                };
                if s.str_raw { s.raw.push(c) } else { s.content.push(c) }
                return None;
            }
            if s.quote_seen {
                s.quote_seen = false;
                if ch == b'\'' {
                    // A doubled quote inside the string.
                    if s.str_raw { s.raw.push(b'\'') } else { s.content.push(b'\'') }
                    return None;
                }
                s.in_str = false;
                if s.str_raw {
                    s.raw.push(b'\'');
                }
                // The byte after the closing quote is read normally (below).
            } else if ch == b'\\' && s.backslash {
                s.esc = true;
                return None;
            } else if ch == b'\'' {
                s.quote_seen = true;
                return None;
            } else {
                if s.str_raw { s.raw.push(ch) } else { s.content.push(ch) }
                return None;
            }
        }
        if ch == b'\'' {
            s.in_str = true;
            // MySQL dumps escape with backslashes; Postgres only inside E'...' strings.
            let pre = s.raw.trim_ascii();
            let e_string = (pre.ends_with(b"E") || pre.ends_with(b"e")) && (pre.len() == 1 || !is_word(pre[pre.len() - 2]));
            s.backslash = mysql || e_string;
            if s.depth > 0 || s.quoted {
                // Inside a function call (or a second string): kept as raw text.
                s.str_raw = true;
                s.raw.push(b'\'');
            } else {
                s.str_raw = false;
                s.quoted = true;
            }
            return None;
        }
        if ch == b'(' {
            s.depth += 1;
            s.raw.push(ch);
            return None;
        }
        if (ch == b',' || ch == b')') && s.depth == 0 {
            let v = value(s);
            s.values.push(v);
            s.raw.clear();
            s.content.clear();
            s.quoted = false;
            s.str_raw = false;
            if ch == b')' {
                s.phase = Phase::Between;
                return Some(std::mem::take(&mut s.values));
            }
            return None;
        }
        if ch == b')' {
            s.depth -= 1;
        }
        s.raw.push(ch);
        None
    }
}

fn is_word(c: u8) -> bool {
    c.is_ascii_alphanumeric() || c == b'_'
}

/// A tuple value: a quoted string's contents (prefixes like E, N or _binary and casts like ::text dropped), or the
/// bare text with NULL as None.
fn value(s: &Insert) -> Option<String> {
    if s.quoted {
        return Some(String::from_utf8_lossy(&s.content).into_owned());
    }
    let raw = String::from_utf8_lossy(&s.raw);
    let t = raw.trim();
    if t.is_empty() || t.eq_ignore_ascii_case("null") {
        return None;
    }
    Some(cast_suffix().replace(t, "").into_owned())
}

/// Reads up to `max_bytes` of a dump and lists its tables with up to five sample rows each.
pub(crate) fn file_tables(path: &Path, max_bytes: u64) -> Result<Vec<SourceTable>, String> {
    let f = File::open(path).map_err(io_err("open the file"))?;
    tables_from(f.take(max_bytes), |_| false)
}

/// Lists a dump's tables with up to five sample rows each, reading until the input ends or `enough` says so.
pub(crate) fn tables_from(mut input: impl Read, enough: impl Fn(&DumpReader) -> bool) -> Result<Vec<SourceTable>, String> {
    let mut reader = DumpReader::new(None, Some(5));
    let mut samples: HashMap<String, Vec<Row>> = HashMap::new();
    let mut buf = vec![0u8; 1 << 20];
    loop {
        let n = match input.read(&mut buf) {
            Ok(0) => break,
            Ok(n) => n,
            Err(e) if e.kind() == std::io::ErrorKind::Interrupted => continue,
            Err(e) => return Err(format!("Couldn't read the dump: {e}.")),
        };
        reader.push(&buf[..n]);
        for r in reader.take() {
            samples.entry(r.table.to_string()).or_default().push(r);
        }
        if enough(&reader) {
            break;
        }
    }
    reader.end();
    for r in reader.take() {
        samples.entry(r.table.to_string()).or_default().push(r);
    }
    Ok(reader
        .tables
        .iter()
        .map(|(name, columns)| {
            let rows = samples.remove(name).unwrap_or_default();
            SourceTable { name: name.clone(), columns: columns.clone(), sample: rows.into_iter().map(|r| in_order(r, columns)).collect(), rows: None }
        })
        .collect())
}

/// A row's values in the table's column order (an INSERT may name its columns in another).
fn in_order(r: Row, columns: &[String]) -> Vec<Option<String>> {
    if r.columns.is_empty() || *r.columns == columns {
        return r.values;
    }
    columns.iter().map(|c| r.columns.iter().position(|x| x == c).and_then(|i| r.values.get(i).cloned()).flatten()).collect()
}

/// How many sample rows of `table` the reader has kept.
pub(crate) fn sampled(reader: &DumpReader, table: &str) -> usize {
    reader.counts.get(table).copied().unwrap_or(0)
}

/// The chosen table's rows from a dump file, as CSV chunks without a header (`cursor.rows` rows already taken are
/// passed over).
pub(crate) fn file_chunks(a: &OpenArgs, ctx: &Ctx, sink: &mut Sink) -> Result<(), String> {
    let f = File::open(&a.path).map_err(io_err("open the file"))?;
    dump_chunks(f, a, ctx, sink, &mut || Ok(()))
}

/// A dump's rows of `a.table` from any stream (a file, or pg_restore's output); `finish` runs at the end of the input
/// (pg_restore's exit status).
pub(crate) fn dump_chunks(mut input: impl Read, a: &OpenArgs, ctx: &Ctx, sink: &mut Sink, finish: &mut dyn FnMut() -> Result<(), String>) -> Result<(), String> {
    let mut reader = DumpReader::new(Some(a.table.clone()), None);
    let mut out = ChunkWriter::new(&a.work, a.first_index);
    let skip = a.cursor.rows.unwrap_or(0);
    let mut columns: Option<Arc<Vec<String>>> = None;
    let mut seen = 0u64;
    let mut taken = 0u64;
    let mut bytes = 0u64;
    let mut buf = vec![0u8; 4 << 20];
    let mut ended = false;
    loop {
        ctx.check()?;
        if !ended {
            let n = match input.read(&mut buf) {
                Ok(n) => n,
                Err(e) if e.kind() == std::io::ErrorKind::Interrupted => continue,
                Err(e) => return Err(format!("Couldn't read the dump: {e}.")),
            };
            if n == 0 {
                reader.end();
                ended = true;
            } else {
                reader.push(&buf[..n]);
                bytes += n as u64;
                ctx.progress.bytes(bytes);
            }
        }
        for r in reader.take() {
            let cols = columns.get_or_insert_with(|| Arc::new(reader.columns_of(&a.table).cloned().unwrap_or_else(|| (*r.columns).clone()))).clone();
            seen += 1;
            if seen <= skip {
                continue;
            }
            // INSERTs that name their columns in another order are put back in the table's order.
            if !r.columns.is_empty() && !Arc::ptr_eq(&r.columns, &cols) && *r.columns != *cols {
                let ordered: Vec<Option<&str>> = cols.iter().map(|c| r.columns.iter().position(|x| x == c).and_then(|i| r.values.get(i)).and_then(|v| v.as_deref())).collect();
                out.row(&ordered, cols.len())?;
            } else {
                out.row(&r.values, cols.len())?;
            }
            taken += 1;
        }
        if ended {
            break;
        }
        if out.size() >= a.chunk_bytes {
            if let (Some(cols), Some(file)) = (columns.clone(), out.close()?) {
                ctx.progress.rows(skip + taken);
                sink(Chunk { file, format: Some("csv"), header: false, parallel: false, bytes_done: bytes, next: Cursor { rows: Some(skip + taken), ..Default::default() }, columns: Some((*cols).clone()) })?;
            }
        }
    }
    finish()?;
    if columns.is_none() && !reader.has_table(&a.table) {
        return Err(permanent(format!("The table {} isn't in this file.", a.table)));
    }
    if let (Some(cols), Some(file)) = (columns, out.close()?) {
        ctx.progress.rows(skip + taken);
        sink(Chunk { file, format: Some("csv"), header: false, parallel: false, bytes_done: bytes, next: Cursor { rows: Some(skip + taken), ..Default::default() }, columns: Some((*cols).clone()) })?;
    }
    Ok(())
}
