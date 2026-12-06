//! Admin › Directory › Export (owner, 2026-12-06: "export all the directory data as a single file … select multiple
//! directories and export all of them in relevant format like SQL, CSV, Excel"). Owners and Admins pick what goes in
//! the file and its format, choose where it goes with the system's Save panel, and a data job writes it.
//!
//! What can go in (the "directories" are the Directory's datasets, as Admin › Directory calls them):
//!   - All people (merged): one row per person with the best value of every field (the default);
//!   - Companies (merged): one row per company;
//!   - any imported dataset: its own rows as imported and cleaned (source rows), one row per row of the file.
//!     Company-only datasets (People Data Labs' companies) are inside Companies (merged).
//!
//! Formats, always one file:
//!   - CSV (UTF-8, header, RFC 4180 quoting), JSON Lines and Parquet: DuckDB's COPY … TO; several parts go into one
//!     file with a `dataset` column first and the columns of every part (empty where a part has none);
//!   - Excel (.xlsx, rust_xlsxwriter in constant-memory mode): one sheet per part, split into numbered sheets at
//!     Excel's 1,048,576 rows; at most [`EXCEL_MAX_ROWS`] rows in all (a bigger workbook won't open usefully);
//!   - SQL (PostgreSQL): one table per part, CREATE TABLE then COPY … FROM stdin (much smaller and faster to load than
//!     INSERTs), in one transaction; load with `psql -f`.
//!
//! CSV, JSON Lines and SQL can be packed into one .zip.
//!
//! Privacy, as the Directory shows people: erased people (also those still waiting to leave the files), region-blocked
//! people, invalid emails and anyone on the platform suppression list (address or domain) never appear, in the merged
//! people and in a dataset's rows alike (a dataset's row is left out when the person it belongs to is hidden).
//! Every export is in the audit log (who, what, rows, format, file name); the log never holds people's data.
//!
//! Exports are started by a person, so they run at full speed (the Background work setting is for work nobody asked
//! for). Memory stays bounded: DuckDB streams the COPY and spills; Excel and SQL rows are streamed a chunk at a time.

use std::fs;
use std::io::{BufWriter, Read, Write};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::Instant;

use serde_json::{json, Map, Value};

use super::host::DirectoryHost;
use super::jobs::{audit, make_data_task, queue_data_job, AuditOpts, Ctx, Fail, QueueOpts, TaskFn, LIGHT_QUEUE};
use super::permissions::require_data_manager;
use super::pg::{i, s, so};
use super::rpc::{Caller, BLOCKED_COUNTRIES};
use super::trash::load_suppressions;
use super::util::{dir_bytes, dots, free_floor, grouped, is_uuid, left, lit, lit_path, now_iso, short, size, uuid};
use super::DataEnv;

pub const KIND: &str = "data_dir_export";

/// Excel's rows per sheet, the header row included.
pub const EXCEL_SHEET_ROWS: u64 = 1_048_576;
/// The most rows an Excel export holds in all (numbered sheets of up to a million rows each). Bigger workbooks take
/// many GB of memory to open in Excel and Numbers: CSV or Parquet then.
pub const EXCEL_MAX_ROWS: u64 = 5_000_000;

/// Tests use small sheets and a small cap (0: the real limits).
static TEST_EXCEL_LIMITS: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);

/// Tests: Excel sheets of `sheet` rows (header included) and at most `max` rows in all; (0, 0) puts the real ones back.
#[cfg(test)]
pub static TEST_LIMITS_LOCK: Mutex<()> = Mutex::new(());

#[cfg(test)]
pub fn set_test_excel_limits(sheet: u64, max: u64) {
    TEST_EXCEL_LIMITS.store((sheet << 32) | max, std::sync::atomic::Ordering::SeqCst);
}

fn sheet_rows() -> u64 {
    match TEST_EXCEL_LIMITS.load(std::sync::atomic::Ordering::SeqCst) {
        0 => EXCEL_SHEET_ROWS,
        v => v >> 32,
    }
}

fn max_rows() -> u64 {
    match TEST_EXCEL_LIMITS.load(std::sync::atomic::Ordering::SeqCst) {
        0 => EXCEL_MAX_ROWS,
        v => v & 0xffff_ffff,
    }
}
/// Excel's longest text in one cell.
const EXCEL_CELL_CHARS: usize = 32_767;

pub const RPC_NAMES: [&str; 4] = ["climbos_data_dir_export_options", "climbos_data_dir_export_estimate", "climbos_data_dir_export", "climbos_data_dir_export_reveal"];

// ------------------------------------------------------------------------------------------------ formats

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Format {
    Csv,
    Xlsx,
    Sql,
    Parquet,
    Jsonl,
}

impl Format {
    pub fn parse(s: &str) -> Option<Format> {
        Some(match s {
            "csv" => Format::Csv,
            "xlsx" | "excel" => Format::Xlsx,
            "sql" => Format::Sql,
            "parquet" => Format::Parquet,
            "jsonl" | "json" => Format::Jsonl,
            _ => return None,
        })
    }
    pub fn key(self) -> &'static str {
        match self {
            Format::Csv => "csv",
            Format::Xlsx => "xlsx",
            Format::Sql => "sql",
            Format::Parquet => "parquet",
            Format::Jsonl => "jsonl",
        }
    }
    pub fn ext(self) -> &'static str {
        self.key()
    }
    pub fn label(self) -> &'static str {
        match self {
            Format::Csv => "CSV",
            Format::Xlsx => "Excel",
            Format::Sql => "SQL",
            Format::Parquet => "Parquet",
            Format::Jsonl => "JSON Lines",
        }
    }
    /// CSV, SQL and JSON Lines can be packed into a .zip (Parquet and Excel are compressed already).
    pub fn zippable(self) -> bool {
        matches!(self, Format::Csv | Format::Sql | Format::Jsonl)
    }
    /// Lists and times stay typed (Parquet, JSON Lines); the others get text.
    fn native(self) -> bool {
        matches!(self, Format::Parquet | Format::Jsonl)
    }
}

/// The format suggested for this many rows: CSV up to 10 million, Parquet above (a fifth of the size, typed).
pub fn suggested_format(rows: u64) -> Format {
    if rows <= 10_000_000 {
        Format::Csv
    } else {
        Format::Parquet
    }
}

// ------------------------------------------------------------------------------------------------ columns

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum ColKind {
    Text,
    Int,
    Time,
    List,
    Json,
}

#[derive(Clone, Copy, Debug)]
pub struct Col {
    pub name: &'static str,
    /// The stored column it's read from (usually the same).
    src: &'static str,
    kind: ColKind,
    /// Where values came from (ids of sources, tokens, provenance): off unless asked for.
    pub provenance: bool,
}

const fn c(name: &'static str, kind: ColKind) -> Col {
    Col { name, src: name, kind, provenance: false }
}
const fn p(name: &'static str, kind: ColKind) -> Col {
    Col { name, src: name, kind, provenance: true }
}

use ColKind::{Int, Json, List, Text, Time};

const PEOPLE_COLS: [Col; 28] = [
    c("id", Int),
    c("email", Text),
    c("full_name", Text),
    c("first_name", Text),
    c("last_name", Text),
    c("title", Text),
    c("seniority", Text),
    c("department", Text),
    c("job_start_date", Text),
    c("company_name", Text),
    c("company_domain", Text),
    c("website", Text),
    c("phone", Text),
    c("linkedin_url", Text),
    c("city", Text),
    c("state", Text),
    c("country", Text),
    c("geo", Text),
    c("email_status", Text),
    c("other_emails", List),
    c("other_phones", List),
    c("extra", Text),
    c("created_at", Time),
    c("updated_at", Time),
    p("dataset_ids", List),
    p("merged_ids", List),
    p("src_tok", Text),
    p("prov", Json),
];

const DATASET_COLS: [Col; 23] = [
    c("person_id", Int),
    c("email", Text),
    c("full_name", Text),
    c("first_name", Text),
    c("last_name", Text),
    c("title", Text),
    c("seniority", Text),
    c("department", Text),
    c("job_start_date", Text),
    c("company_name", Text),
    c("company_domain", Text),
    c("website", Text),
    c("phone", Text),
    c("linkedin_url", Text),
    c("city", Text),
    c("state", Text),
    c("country", Text),
    c("geo", Text),
    c("email_status", Text),
    c("extra", Text),
    p("row", Int),
    p("imported_at", Time),
    p("tok", Text),
];

const COMPANY_COLS: [Col; 17] = [
    c("name", Text),
    c("domain", Text),
    c("website", Text),
    c("phone", Text),
    c("linkedin_url", Text),
    c("industry", Text),
    c("employees", Text),
    c("revenue", Text),
    c("founded", Text),
    c("city", Text),
    c("state", Text),
    c("country", Text),
    Col { name: "people", src: "visible_people", kind: Int, provenance: false },
    c("updated_at", Time),
    p("key", Text),
    p("merged_keys", List),
    p("prov", Json),
];

/// A PostgreSQL type for a column of the SQL format (lists are written as "a; b" text, as in CSV).
fn pg_type(k: ColKind) -> &'static str {
    match k {
        Int => "bigint",
        Time => "timestamp",
        Json => "jsonb",
        Text | List => "text",
    }
}

/// The expression for a column in this format (alias `t`).
fn expr(col: &Col, f: Format) -> String {
    let x = format!("t.{}", col.src);
    match col.kind {
        Text | Int => x,
        Time if f.native() => x,
        Time => format!("strftime({x}, '%Y-%m-%d %H:%M:%S')"),
        List if f.native() => x,
        List => format!("array_to_string({x}, '; ')"),
        Json => format!("to_json({x})::varchar"),
    }
}

// ------------------------------------------------------------------------------------------------ parts

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PartKind {
    People,
    Companies,
    Dataset,
}

impl PartKind {
    fn key(self) -> &'static str {
        match self {
            PartKind::People => "people",
            PartKind::Companies => "companies",
            PartKind::Dataset => "dataset",
        }
    }
    fn all_cols(self) -> &'static [Col] {
        match self {
            PartKind::People => &PEOPLE_COLS,
            PartKind::Companies => &COMPANY_COLS,
            PartKind::Dataset => &DATASET_COLS,
        }
    }
}

/// One thing chosen for the file.
#[derive(Clone, Debug)]
pub struct Part {
    pub kind: PartKind,
    /// The dataset's id (datasets only).
    pub id: Option<String>,
    pub name: String,
    pub cols: Vec<Col>,
}

pub const PEOPLE_NAME: &str = "All people (merged)";
pub const COMPANIES_NAME: &str = "Companies (merged)";

/// What the page sent, checked.
#[derive(Clone, Debug)]
pub struct Request {
    pub parts: Vec<Part>,
    pub format: Format,
    pub zip: bool,
    pub provenance: bool,
}

/// The columns of a part: all by default (provenance only when asked), or the ones ticked for its kind.
fn choose_cols(kind: PartKind, chosen: Option<&Value>, provenance: bool) -> Vec<Col> {
    let listed: Option<Vec<String>> = chosen.and_then(|c| c.get(kind.key())).and_then(Value::as_array).map(|a| a.iter().filter_map(Value::as_str).map(str::to_string).collect());
    kind.all_cols().iter().filter(|c| (!c.provenance || provenance) && listed.as_ref().map(|l| l.iter().any(|x| x == c.name)).unwrap_or(true)).copied().collect()
}

/// Reads `{ parts, format, zip, provenance, columns }`: parts are "people", "companies" and dataset ids.
pub async fn read_request(env: &DataEnv, a: &Map<String, Value>) -> Result<Request, Fail> {
    let format = a.get("format").and_then(Value::as_str).and_then(Format::parse).ok_or_else(|| Fail::bad("Choose a format."))?;
    let zip = a.get("zip").and_then(Value::as_bool).unwrap_or(false) && format.zippable();
    let provenance = a.get("provenance").and_then(Value::as_bool).unwrap_or(false);
    let keys: Vec<String> = a.get("parts").and_then(Value::as_array).map(|x| x.iter().filter_map(Value::as_str).map(str::to_string).collect()).unwrap_or_default();
    let mut seen = std::collections::HashSet::new();
    let keys: Vec<String> = keys.into_iter().filter(|k| seen.insert(k.clone())).take(200).collect();
    if keys.is_empty() {
        return Err(Fail::bad("Choose what to export."));
    }
    let cols_arg = a.get("columns").filter(|v| v.is_object());
    let ids: Vec<String> = keys.iter().filter(|k| is_uuid(k)).cloned().collect();
    let names: Map<String, Value> = if ids.is_empty() {
        Map::new()
    } else {
        env.pg
            .rows("select id::text, name from public.directory_datasets where id::text = any($1::text[]) and status = 'ready'", vec![json!(ids)])
            .await?
            .into_iter()
            .map(|r| (s(&r, "id"), json!(s(&r, "name"))))
            .collect()
    };
    let kept: Vec<String> = dataset_ids_with_rows(&*env.dir);
    let mut parts = vec![];
    // People first, then the datasets in the order chosen, then companies (the order of a file's columns).
    if keys.iter().any(|k| k == "people") {
        parts.push(Part { kind: PartKind::People, id: None, name: PEOPLE_NAME.into(), cols: choose_cols(PartKind::People, cols_arg, provenance) });
    }
    for k in &keys {
        if k == "people" || k == "companies" {
            continue;
        }
        let name = names.get(k).and_then(Value::as_str).ok_or_else(|| Fail::bad("One of the chosen datasets isn't in the Directory any more, or is still importing."))?;
        if !kept.contains(k) {
            return Err(Fail::bad(format!("{name} has no people rows to export (a company-only dataset is in Companies (merged)).")));
        }
        parts.push(Part { kind: PartKind::Dataset, id: Some(k.clone()), name: name.to_string(), cols: choose_cols(PartKind::Dataset, cols_arg, provenance) });
    }
    if keys.iter().any(|k| k == "companies") {
        if env.dir.companies().is_none() {
            return Err(Fail::bad("There are no merged companies yet."));
        }
        parts.push(Part { kind: PartKind::Companies, id: None, name: COMPANIES_NAME.into(), cols: choose_cols(PartKind::Companies, cols_arg, provenance) });
    }
    if parts.is_empty() {
        return Err(Fail::bad("Choose what to export."));
    }
    if let Some(p) = parts.iter().find(|p| p.cols.is_empty()) {
        return Err(Fail::bad(format!("Choose at least one column for {}.", p.name)));
    }
    if env.dir.manifest().people.is_none() && parts.iter().any(|p| p.kind != PartKind::Companies) {
        return Err(Fail::bad("The Directory is empty: there's nobody to export."));
    }
    Ok(Request { parts, format, zip, provenance })
}

/// Datasets with people rows: kept source files, or a marker that they weren't kept (rows stand in from the merged
/// records then).
fn dataset_ids_with_rows(dir: &dyn DirectoryHost) -> Vec<String> {
    let root = dir.source_root();
    let mut out: Vec<String> = fs::read_dir(&root)
        .into_iter()
        .flatten()
        .flatten()
        .filter_map(|e| e.file_name().to_string_lossy().strip_prefix("ds=").map(str::to_string))
        .filter(|id| is_uuid(id))
        .collect();
    out.extend(dir.not_kept_datasets());
    out.sort();
    out.dedup();
    out
}

// ------------------------------------------------------------------------------------------------ SQL

/// The platform suppression list as `supp(value)` must be loaded on the connection (load_suppressions).
fn suppressed_email(alias: &str) -> String {
    format!("({alias}.email is null or (lower({alias}.email) not in (select value from supp) and split_part(lower({alias}.email), '@', 2) not in (select value from supp)))")
}

/// Whether a merged person is shown by the Directory (search's rule: not region-blocked, not an invalid email, not
/// suppressed), on the visible people (erased people already left out).
fn shown(alias: &str) -> String {
    format!("not {alias}.region_blocked and {alias}.email_status <> 'invalid' and {}", suppressed_email(alias))
}

/// The erased-people conditions of visible_sql, for a relation over all people (store.rs visible_of).
fn not_erased(dir: &dyn DirectoryHost, alias: &str) -> Vec<String> {
    let m = dir.manifest();
    let mut conds = vec![];
    if !m.pending_erase.is_empty() {
        let list = m.pending_erase.iter().map(|e| lit(e)).collect::<Vec<_>>().join(", ");
        conds.push(format!("({alias}.email is null or {alias}.email not in ({list}))"));
        conds.push(format!("not list_has_any(coalesce({alias}.other_emails, []), [{list}])"));
    }
    if !m.pending_erase_ids.is_empty() {
        conds.push(format!("{alias}.id not in ({})", m.pending_erase_ids.iter().map(i64::to_string).collect::<Vec<_>>().join(", ")));
    }
    conds
}

/// `x_hidden(id)`: every person id (merged-away ids too) the Directory doesn't show, for a dataset's rows.
fn hidden_sql(dir: &dyn DirectoryHost) -> String {
    let mut ok = vec![shown("p")];
    ok.extend(not_erased(dir, "p"));
    let ids = dir.manifest().pending_erase_ids;
    let pending = if ids.is_empty() { String::new() } else { format!(" union select unnest([{}]::bigint[]) as id", ids.iter().map(i64::to_string).collect::<Vec<_>>().join(", ")) };
    format!(
        "create or replace temp table x_hidden as
           with h as (select id, merged_ids from {} p where not coalesce({}, false))
           select id from h where id is not null
           union select unnest(merged_ids) as id from h{pending}",
        dir.people_sql(),
        ok.join(" and ")
    )
}

/// A dataset's source rows: only its own files when they were kept (not every dataset's), else every source row with
/// the stand-ins built from the merged records (merged.rs sources_sql).
fn dataset_sources(dir: &dyn DirectoryHost, id: &str) -> String {
    let files = dataset_files(dir, id);
    if files.is_empty() {
        return dir.sources_sql();
    }
    format!("(select * from read_parquet({}, union_by_name = true, hive_partitioning = false))", dir.with_stub("source", &files))
}

/// FROM … WHERE … for a part (alias `t`); datasets need x_hidden.
fn relation(dir: &dyn DirectoryHost, part: &Part) -> String {
    match part.kind {
        PartKind::People => format!("{} t where {}", dir.visible_sql(), shown("t")),
        PartKind::Companies => format!(
            "{} t where (coalesce(t.visible_people, 0) > 0 or coalesce(t.people, 0) = 0) and (t.domain is null or lower(t.domain) not in (select value from supp))",
            dir.companies().map(|c| c.0).unwrap_or_else(|| "(select null::varchar as domain, 0::bigint as people, 0::bigint as visible_people where false)".into())
        ),
        PartKind::Dataset => {
            let erased = dir.manifest().pending_erase;
            let erased = if erased.is_empty() { String::new() } else { format!(" and (t.email is null or lower(t.email) not in ({}))", erased.iter().map(|e| lit(e)).collect::<Vec<_>>().join(", ")) };
            format!(
                "{} t anti join x_hidden h on h.id = t.person_id
                  where t.dataset_id = {} and not coalesce(t.region_blocked, false) and not coalesce(list_contains([{}], t.country), false)
                    and coalesce(t.email_status, '') <> 'invalid' and {}{erased}",
                dataset_sources(dir, part.id.as_deref().unwrap_or("")),
                lit(part.id.as_deref().unwrap_or("")),
                BLOCKED_COUNTRIES.iter().map(|c| format!("'{c}'")).collect::<Vec<_>>().join(", "),
                suppressed_email("t")
            )
        }
    }
}

/// The SELECT of a part in this format; `label` adds the `dataset` column first.
fn select(dir: &dyn DirectoryHost, part: &Part, f: Format, label: bool) -> String {
    let mut cols: Vec<String> = part.cols.iter().map(|c| format!("{} as {}", expr(c, f), quote_ident(c.name))).collect();
    if label {
        cols.insert(0, format!("{} as dataset", lit(&part.name)));
    }
    format!("select {} from {}", cols.join(", "), relation(dir, part))
}

fn quote_ident(s: &str) -> String {
    format!("\"{}\"", s.replace('"', "\"\""))
}

/// COPY's text format for one value (PostgreSQL): \N for NULL; backslash, tab, newline and carriage return escaped.
fn copy_text(x: &str) -> String {
    format!("coalesce(replace(replace(replace(replace(cast({x} as varchar), '\\', '\\\\'), chr(9), '\\t'), chr(10), '\\n'), chr(13), '\\r'), '\\N')")
}

/// One COPY line per row for the SQL format.
fn copy_lines(dir: &dyn DirectoryHost, part: &Part) -> String {
    let vals: Vec<String> = part.cols.iter().map(|c| copy_text(&expr(c, Format::Sql))).collect();
    format!("select concat_ws(chr(9), {}) as line from {}", vals.join(", "), relation(dir, part))
}

/// A table name for a part of the SQL format: people, companies, or the dataset's name in lower case with
/// underscores (unique within the file).
pub fn table_names(parts: &[Part]) -> Vec<String> {
    let mut used = std::collections::HashSet::new();
    parts
        .iter()
        .map(|p| {
            let base = match p.kind {
                PartKind::People => "people".to_string(),
                PartKind::Companies => "companies".to_string(),
                PartKind::Dataset => {
                    let t: String = p.name.to_lowercase().chars().map(|c| if c.is_ascii_alphanumeric() { c } else { '_' }).collect();
                    let t = t.split('_').filter(|x| !x.is_empty()).collect::<Vec<_>>().join("_");
                    let t: String = t.chars().take(50).collect();
                    if t.is_empty() || t.starts_with(|c: char| c.is_ascii_digit()) {
                        format!("dataset_{t}").trim_end_matches('_').to_string()
                    } else {
                        t
                    }
                }
            };
            let mut name = base.clone();
            let mut n = 2;
            while !used.insert(name.clone()) {
                name = format!("{base}_{n}");
                n += 1;
            }
            name
        })
        .collect()
}

/// Excel sheet names: the part's name without []:*?/\ and at most 31 characters, numbered when a part needs more
/// than one sheet ("Apollo US 2018 (2)"), unique in the workbook.
pub fn sheet_name(base: &str, n: u64, used: &mut std::collections::HashSet<String>) -> String {
    let clean: String = base.chars().filter(|c| !"[]:*?/\\".contains(*c)).collect();
    let clean = clean.trim().trim_matches('\'').to_string();
    let clean = if clean.is_empty() { "Sheet".to_string() } else { clean };
    let mut k = 1;
    loop {
        let suffix = match (n, k) {
            (1, 1) => String::new(),
            (n, 1) => format!(" ({n})"),
            (1, k) => format!(" ({k})"),
            (n, k) => format!(" ({n}.{k})"),
        };
        let room = 31 - suffix.chars().count();
        let name = format!("{}{suffix}", clean.chars().take(room).collect::<String>().trim_end());
        if used.insert(name.to_lowercase()) {
            return name;
        }
        k += 1;
    }
}

// ------------------------------------------------------------------------------------------------ estimates

/// Rows each part can hold at most, without scanning (the counts the Directory keeps): the merged people the
/// Directory shows, a dataset's source rows (from the files' metadata), the merged companies.
async fn upper_bounds(env: &DataEnv, parts: &[Part]) -> Result<Vec<u64>, Fail> {
    let dir = &*env.dir;
    let m = dir.manifest();
    let mut out = vec![];
    for part in parts {
        out.push(match part.kind {
            PartKind::People => {
                let a = m.total("available");
                (if a > 0 { a } else { m.total("people") }).max(0) as u64
            }
            PartKind::Companies => dir.companies().map(|c| c.1.max(0) as u64).unwrap_or(0),
            PartKind::Dataset => dataset_rows(env, part.id.as_deref().unwrap_or("")).await?,
        });
    }
    Ok(out)
}

/// A dataset's rows: its kept files' row counts (Parquet metadata), or the import's counts when they weren't kept.
async fn dataset_rows(env: &DataEnv, id: &str) -> Result<u64, Fail> {
    let files: Vec<PathBuf> = dataset_files(&*env.dir, id);
    if !files.is_empty() {
        let mut d = env.dir.connect()?;
        let list = files.iter().map(|f| lit_path(f)).collect::<Vec<_>>().join(", ");
        return Ok(d.count(format!("select coalesce(sum(num_rows), 0)::bigint as n from parquet_file_metadata([{list}])")).await?.max(0) as u64);
    }
    let r = env.pg.one("select (rows_imported::bigint + rows_merged::bigint) as n from public.directory_datasets where id::text = $1", vec![json!(id)]).await?;
    Ok(r.map(|r| i(&r, "n")).unwrap_or(0).max(0) as u64)
}

fn dataset_files(dir: &dyn DirectoryHost, id: &str) -> Vec<PathBuf> {
    let d = dir.source_root().join(format!("ds={id}"));
    let mut v: Vec<PathBuf> = fs::read_dir(&d).into_iter().flatten().flatten().map(|e| e.path()).filter(|p| p.extension().map(|e| e == "parquet").unwrap_or(false)).collect();
    v.sort();
    v
}

/// Average CSV bytes of a row of each part, from up to 2,000 rows (the relation's first rows, before hiding anyone).
async fn row_bytes(env: &DataEnv, parts: &[Part]) -> Result<Vec<f64>, Fail> {
    let dir = &*env.dir;
    let mut d = dir.connect()?;
    let mut out = vec![];
    for part in parts {
        let from = match part.kind {
            PartKind::People => format!("{} t", dir.visible_sql()),
            PartKind::Companies => format!("{} t", dir.companies().map(|c| c.0).unwrap_or_else(|| "(select 1 where false)".into())),
            PartKind::Dataset => format!("{} t where t.dataset_id = {}", dataset_sources(dir, part.id.as_deref().unwrap_or("")), lit(part.id.as_deref().unwrap_or(""))),
        };
        let vals: Vec<String> = part.cols.iter().map(|c| format!("coalesce(cast({} as varchar), '')", expr(c, Format::Csv))).collect();
        let r = d.one(format!("select coalesce(avg(strlen(concat_ws(',', {}))), 0)::double as b from (select * from {from} limit 2000) t", vals.join(", "))).await?;
        let b = r.get("b").and_then(super::duck::num).unwrap_or(0.0);
        // Quotes and the line end; an empty sample still takes a little room per row.
        out.push(b.max(part.cols.len() as f64) + 2.0 + part.cols.len() as f64 * 0.2);
    }
    Ok(out)
}

/// (final file bytes, bytes needed while writing) for rows of these CSV sizes in this format.
pub fn estimate_bytes(req: &Request, rows: &[u64], csv_row_bytes: &[f64]) -> (f64, f64) {
    let multi = req.parts.len() > 1;
    let mut csv = 0.0;
    let mut json = 0.0;
    for ((part, r), b) in req.parts.iter().zip(rows).zip(csv_row_bytes) {
        let label = if multi { part.name.len() as f64 + 3.0 } else { 0.0 };
        csv += *r as f64 * (b + label);
        // Keys and quotes: "name":"…", per column.
        let keys: f64 = part.cols.iter().map(|c| c.name.len() as f64 + 6.0).sum::<f64>() + if multi { 12.0 } else { 0.0 };
        json += *r as f64 * (b + label + keys);
    }
    let raw = match req.format {
        Format::Jsonl => json,
        _ => csv,
    };
    match req.format {
        Format::Parquet => (csv * 0.35, csv * 0.35),
        // Excel's sheets are written out as XML first, then packed: about three times the CSV while writing.
        Format::Xlsx => (csv * 0.45, csv * 3.0),
        _ if req.zip => (raw * 0.25, raw * 1.3),
        _ => (raw, raw),
    }
}

/// Why Excel can't hold this many rows (None when it can).
pub fn excel_refusal(rows: u64) -> Option<String> {
    (rows > max_rows()).then(|| {
        format!(
            "Excel export holds up to {} rows (sheets of {} each); this is {} rows. Choose CSV or Parquet.",
            grouped(max_rows() as i64),
            grouped((sheet_rows() - 1) as i64),
            grouped(rows as i64)
        )
    })
}

/// The disk check: Err with a plain message when the disk holding `folder` hasn't room for `need` plus the floor
/// kept free on every disk.
pub fn space_refusal(env: &DataEnv, folder: &Path, need: f64) -> Option<String> {
    let free = (env.free)(folder);
    let floor = free_floor();
    (free.is_finite() && free < need + floor).then(|| {
        format!(
            "There isn't enough free space on that disk: this export needs about {} and {} is kept free, but only {} is free. Choose another place, or a smaller format (Parquet).",
            size(need.max(1.0)),
            size(floor),
            size(free.max(1.0))
        )
    })
}

// ------------------------------------------------------------------------------------------------ the save panel

/// What the system's Save panel answers: the chosen path, None when cancelled, Err when there's none here.
pub type SavePicker = Arc<dyn Fn(&str, &str) -> Result<Option<String>, ()> + Send + Sync>;

static PICK_SAVE: Mutex<Option<SavePicker>> = Mutex::new(None);

/// Tests: answer the Save panel (None goes back to the app's).
pub fn set_save_picker(p: Option<SavePicker>) {
    *PICK_SAVE.lock().unwrap_or_else(|e| e.into_inner()) = p;
}

fn system_save(name: &str, ext: &str) -> Result<Option<String>, ()> {
    use tauri_plugin_dialog::DialogExt;
    let app = crate::api::ctx().and_then(|c| c.app.clone()).ok_or(())?;
    let mut dialog = app.dialog().file().set_title("Export the Directory").set_file_name(name).add_filter(ext.to_uppercase(), &[ext]);
    if let Some(home) = std::env::var_os("HOME") {
        dialog = dialog.set_directory(PathBuf::from(home).join("Downloads"));
    }
    Ok(dialog.blocking_save_file().and_then(|p| p.into_path().ok()).map(|p| p.display().to_string()).filter(|p| !p.is_empty()))
}

async fn pick_save(name: String, ext: String) -> Result<Option<String>, Fail> {
    let hook = PICK_SAVE.lock().unwrap_or_else(|e| e.into_inner()).clone();
    tokio::task::spawn_blocking(move || match hook {
        Some(h) => h(&name, &ext),
        None => system_save(&name, &ext),
    })
    .await
    .map_err(|e| Fail::Other(e.to_string()))?
    .map_err(|_| Fail::bad("The Save panel isn't available here."))
}

/// The file's extension: .csv, .xlsx, .sql, .parquet or .jsonl, then .zip when packed.
pub fn file_ext(req: &Request) -> String {
    if req.zip {
        "zip".into()
    } else {
        req.format.ext().into()
    }
}

/// The suggested file name: "climbOS Directory 2026-12-06" (or the one part's name).
pub fn default_name(req: &Request) -> String {
    let what = match req.parts.as_slice() {
        [one] => super::exports::safe_name(&one.name.replace(['(', ')'], "")),
        _ => "Directory".into(),
    };
    format!("climbOS {what} {}.{}", &now_iso()[..10], file_ext(req))
}

/// The chosen path, checked: a full path in a folder that's there, with the format's extension added when missing.
pub fn check_path(path: &str, req: &Request) -> Result<PathBuf, Fail> {
    let t = path.trim();
    let full = match t.strip_prefix("~/") {
        Some(rest) => std::env::var_os("HOME").map(PathBuf::from).unwrap_or_default().join(rest),
        None => PathBuf::from(t),
    };
    if !full.is_absolute() {
        return Err(Fail::bad("Choose where to save the file."));
    }
    let ext = file_ext(req);
    let full = if full.extension().map(|e| e.to_string_lossy().eq_ignore_ascii_case(&ext)).unwrap_or(false) { full } else { PathBuf::from(format!("{}.{ext}", full.display())) };
    let parent = full.parent().filter(|p| p.is_dir()).ok_or_else(|| Fail::bad("That folder isn't there any more. Choose another place."))?;
    if full.is_dir() {
        return Err(Fail::bad("Choose a file name, not a folder."));
    }
    let _ = parent;
    Ok(full)
}

// ------------------------------------------------------------------------------------------------ the calls

fn parts_json(req: &Request, rows: &[u64]) -> Value {
    json!(req.parts.iter().zip(rows).map(|(p, r)| json!({ "kind": p.kind.key(), "id": p.id, "name": p.name, "rows": r, "columns": p.cols.iter().map(|c| c.name).collect::<Vec<_>>() })).collect::<Vec<_>>())
}

fn col_list(kind: PartKind) -> Value {
    json!(kind.all_cols().iter().map(|c| json!({ "name": c.name, "provenance": c.provenance })).collect::<Vec<_>>())
}

pub async fn call(env: &DataEnv, name: &str, a: &Map<String, Value>, caller: &Caller) -> Result<Value, Fail> {
    let (me, role) = require_data_manager(&env.pg, caller, false).await?;
    match name {
        "climbos_data_dir_export_options" => options(env, role.name()).await,
        "climbos_data_dir_export_estimate" => {
            let req = read_request(env, a).await?;
            let rows = upper_bounds(env, &req.parts).await?;
            let total: u64 = rows.iter().sum();
            let b = row_bytes(env, &req.parts).await?;
            let (file, need) = estimate_bytes(&req, &rows, &b);
            Ok(json!({
                "rows": total, "parts": parts_json(&req, &rows), "bytes": file.round(), "need_bytes": need.round(),
                "excel": { "ok": excel_refusal(total).is_none(), "reason": excel_refusal(total), "sheets": excel_sheets(&rows) },
                "suggested": suggested_format(total).key(), "default_name": default_name(&req),
            }))
        }
        "climbos_data_dir_export" => {
            let req = read_request(env, a).await?;
            let rows = upper_bounds(env, &req.parts).await?;
            let total: u64 = rows.iter().sum();
            if req.format == Format::Xlsx {
                if let Some(r) = excel_refusal(total) {
                    return Err(Fail::bad(r));
                }
            }
            let path = match a.get("path").and_then(Value::as_str).filter(|p| !p.trim().is_empty()) {
                Some(p) => p.to_string(),
                None => match pick_save(default_name(&req), file_ext(&req)).await? {
                    Some(p) => p,
                    None => return Ok(json!({ "cancelled": true })),
                },
            };
            let path = check_path(&path, &req)?;
            let b = row_bytes(env, &req.parts).await?;
            let (_, need) = estimate_bytes(&req, &rows, &b);
            if let Some(r) = space_refusal(env, path.parent().unwrap_or(Path::new("/")), need) {
                return Err(Fail::bad(r));
            }
            let file = path.file_name().map(|f| f.to_string_lossy().to_string()).unwrap_or_default();
            let what = req.parts.iter().map(|p| p.name.as_str()).collect::<Vec<_>>().join(", ");
            let r = queue_data_job(
                &env.pg,
                QueueOpts {
                    kind: KIND,
                    user_id: Some(&me),
                    dataset_id: None,
                    payload: json!({
                        "parts": req.parts.iter().map(|p| p.id.clone().unwrap_or_else(|| p.kind.key().to_string())).collect::<Vec<_>>(),
                        "format": req.format.key(), "zip": req.zip, "provenance": req.provenance,
                        "columns": a.get("columns").filter(|v| v.is_object()).cloned().unwrap_or(Value::Null),
                        "path": path, "key": uuid(),
                    }),
                    detail: format!("Exporting {what} as {}", req.format.label()),
                    audit: Some(AuditOpts::new("admin.directory_export_started", "directory_export").details(json!({
                        "format": req.format.key(), "zip": req.zip, "provenance": req.provenance, "file": file, "parts": parts_json(&req, &rows),
                    }))),
                },
            )
            .await?;
            Ok(json!({ "job_id": r.0, "path": path }))
        }
        "climbos_data_dir_export_reveal" => {
            let id = a.get("job_id").and_then(Value::as_str).filter(|x| is_uuid(x)).ok_or_else(|| Fail::bad("Choose an export."))?;
            let r = env.pg.one("select result from public.directory_jobs where id::text = $1 and kind = $2 and status = 'done'", vec![json!(id), json!(KIND)]).await?.ok_or_else(|| Fail::not_found("That export isn't there."))?;
            let path = r.get("result").and_then(|x| x.get("result")).and_then(|x| x.get("path")).and_then(Value::as_str).map(PathBuf::from).filter(|p| p.exists());
            let path = path.ok_or_else(|| Fail::bad("That file isn't there any more: it was moved or deleted."))?;
            (env.reveal)(&path);
            Ok(json!({ "ok": true }))
        }
        _ => Err(Fail::not_found(format!("No such call: {name}"))),
    }
}

fn excel_sheets(rows: &[u64]) -> u64 {
    rows.iter().map(|r| r.div_ceil(sheet_rows() - 1).max(1)).sum()
}

/// What can be exported, with counts and sizes, the columns, the limits and the recent exports.
async fn options(env: &DataEnv, role: &str) -> Result<Value, Fail> {
    let dir = &*env.dir;
    let m = dir.manifest();
    let with_rows = dataset_ids_with_rows(dir);
    let not_kept = dir.not_kept_datasets();
    let rows = env.pg.rows("select id::text, name, source, (rows_imported::bigint + rows_merged::bigint) as people, imported_at::text from public.directory_datasets where status = 'ready' order by name", vec![]).await?;
    let mut datasets = vec![];
    for r in rows {
        let id = s(&r, "id");
        if !with_rows.contains(&id) {
            continue;
        }
        let kept = !not_kept.contains(&id);
        let n = if kept { dataset_rows(env, &id).await? } else { i(&r, "people").max(0) as u64 };
        datasets.push(json!({
            "id": id, "name": s(&r, "name"), "source": so(&r, "source"), "rows": n,
            "bytes": dir_bytes(&dir.source_root().join(format!("ds={id}"))), "kept": kept, "imported_at": so(&r, "imported_at"),
        }));
    }
    let people = { let a = m.total("available"); if a > 0 { a } else { m.total("people") } };
    let companies = dir.companies().map(|c| c.1);
    let recent = env
        .pg
        .rows(
            "select id::text, result, finished_at::text, payload->>'format' as format from public.directory_jobs where kind = $1 and status = 'done' order by finished_at desc limit 10",
            vec![json!(KIND)],
        )
        .await?
        .into_iter()
        .map(|r| {
            let res = r.get("result").and_then(|x| x.get("result")).cloned().unwrap_or(Value::Null);
            let path = res.get("path").and_then(Value::as_str).unwrap_or("").to_string();
            json!({
                "job_id": s(&r, "id"), "finished_at": so(&r, "finished_at"), "format": so(&r, "format"),
                "file": Path::new(&path).file_name().map(|f| f.to_string_lossy().to_string()), "path": path, "exists": !path.is_empty() && Path::new(&path).exists(),
                "rows": res.get("rows"), "bytes": res.get("bytes"),
            })
        })
        .collect::<Vec<_>>();
    Ok(json!({
        "role": role,
        "people": { "rows": people.max(0), "bytes": m.bytes },
        "companies": companies.map(|n| json!({ "rows": n })),
        "datasets": datasets,
        "columns": { "people": col_list(PartKind::People), "dataset": col_list(PartKind::Dataset), "companies": col_list(PartKind::Companies) },
        "limits": { "excel_sheet_rows": sheet_rows() - 1, "excel_max_rows": max_rows() },
        "recent": recent,
    }))
}

// ------------------------------------------------------------------------------------------------ the job

pub fn export_task(env: Arc<DataEnv>) -> TaskFn {
    let pg = env.pg.clone();
    let every = env.every_ms;
    make_data_task(
        pg,
        every,
        KIND,
        Arc::new(move |ctx: Arc<Ctx>| {
            let env = env.clone();
            Box::pin(async move { run(&env, ctx).await })
        }),
        None,
    )
}

/// Removes the half-written files unless the export finished.
struct Cleanup(Vec<PathBuf>);
impl Drop for Cleanup {
    fn drop(&mut self) {
        for p in &self.0 {
            let _ = fs::remove_file(p);
        }
    }
}

fn sibling(path: &Path, suffix: &str) -> PathBuf {
    let name = path.file_name().map(|f| f.to_string_lossy().to_string()).unwrap_or_default();
    path.with_file_name(format!(".{name}.{suffix}"))
}

async fn run(env: &DataEnv, ctx: Arc<Ctx>) -> Result<String, Fail> {
    let payload = ctx.job.payload.clone();
    let req = read_request(env, &payload).await.map_err(|e| Fail::permanent(e.message().to_string()))?;
    let path = check_path(payload.get("path").and_then(Value::as_str).unwrap_or(""), &req).map_err(|e| Fail::permanent(e.message().to_string()))?;
    if ctx.queue.as_deref() == Some(LIGHT_QUEUE) {
        // Beside a long job: a small export reads the files while no switch can remove them (as exports.rs).
        ctx.stage("Preparing", if env.dir.locked() { "Waiting for another change to the directory to finish" } else { "Starting" }, 1.0);
        let _lock = env.dir.lock().await;
        ctx.save().await;
        ctx.check()?;
        write(env, &ctx, &req, &path).await
    } else {
        write(env, &ctx, &req, &path).await
    }
}

async fn write(env: &DataEnv, ctx: &Arc<Ctx>, req: &Request, path: &Path) -> Result<String, Fail> {
    let dir = &*env.dir;
    let mut d = dir.connect()?;
    ctx.stage("Preparing", "Loading the suppression list", 1.0);
    load_suppressions(&mut d, &env.pg).await?;
    if req.parts.iter().any(|p| p.kind == PartKind::Dataset) {
        // Worked out when the export starts: someone erased or suppressed while it waited is left out too.
        let on = |pct: Option<f64>| ctx.stage("Preparing", &dots(&["Finding the people the Directory hides (region-blocked, erased, suppressed)", &format!("{}%", pct.unwrap_or(0.0).round())]), 2.0 + pct.unwrap_or(0.0) / 100.0 * 4.0);
        d.run_progress(hidden_sql(dir), &on, ctx.every, &|| ctx.halt()).await?;
    }
    ctx.check()?;

    // Exact rows of each part, for the bar, Excel's limit and the disk check.
    let mut rows: Vec<u64> = vec![];
    for (n, part) in req.parts.iter().enumerate() {
        ctx.stage("Counting rows", &dots(&[&part.name, &format!("{} of {}", n + 1, req.parts.len())]), 6.0 + n as f64 / req.parts.len() as f64 * 4.0);
        let sql = format!("select count(*) as n from {}", relation(dir, part));
        let on = |_: Option<f64>| {};
        d.run_progress("create or replace temp table x_count as ".to_string() + &sql, &on, ctx.every, &|| ctx.halt()).await?;
        rows.push(d.count("select n from x_count").await?.max(0) as u64);
        ctx.check()?;
    }
    let total: u64 = rows.iter().sum();
    if req.format == Format::Xlsx {
        if let Some(r) = excel_refusal(total) {
            return Err(Fail::permanent(r));
        }
    }
    ctx.stage("Checking disk space", &format!("{} rows to write", grouped(total as i64)), 10.0);
    let b = row_bytes(env, &req.parts).await?;
    let (_, need) = estimate_bytes(req, &rows, &b);
    let folder = path.parent().unwrap_or(Path::new("/")).to_path_buf();
    if let Some(r) = space_refusal(env, &folder, need) {
        return Err(Fail::permanent(r));
    }

    let out_tmp = sibling(path, "part");
    let raw_tmp = sibling(path, "raw.part");
    let mut cleanup = Cleanup(vec![out_tmp.clone(), raw_tmp.clone()]);
    let target = if req.zip { raw_tmp.clone() } else { out_tmp.clone() };
    let t0 = Instant::now();
    let span = if req.zip { 70.0 } else { 85.0 };
    match req.format {
        Format::Csv | Format::Parquet | Format::Jsonl => copy_to(env, ctx, &mut d, req, &rows, &target, span).await?,
        Format::Sql => stream_sql(env, ctx, &mut d, req, &rows, &target, span).await?,
        Format::Xlsx => stream_xlsx(env, ctx, &mut d, req, &rows, &target, &folder, span).await?,
    }
    ctx.check()?;
    if req.zip {
        let inner = zip_entry_name(path, req.format);
        zip_file(ctx, &raw_tmp, &out_tmp, &inner).await?;
        let _ = fs::remove_file(&raw_tmp);
    }
    ctx.check()?;
    ctx.stage("Finishing", "Moving the file into place", 98.0);
    fs::rename(&out_tmp, path)?;
    cleanup.0.clear();
    let bytes = fs::metadata(path)?.len();
    let secs = t0.elapsed().as_secs_f64();
    let file = path.file_name().map(|f| f.to_string_lossy().to_string()).unwrap_or_default();
    ctx.set_result("path", json!(path));
    ctx.set_result("file", json!(file));
    ctx.set_result("rows", json!(total));
    ctx.set_result("bytes", json!(bytes));
    ctx.set_result("format", json!(req.format.key()));
    ctx.set_result("zip", json!(req.zip));
    ctx.set_result("parts", parts_json(req, &rows));
    ctx.set_result("seconds", json!((secs * 10.0).round() / 10.0));
    // Who exported what: never people's data, and the file's name without the folder (which holds the Mac's user name).
    audit(
        &env.pg,
        ctx.job.requested_by.as_deref(),
        "admin.directory_exported",
        "directory_export",
        None,
        json!({ "job_id": ctx.job.id, "format": req.format.key(), "zip": req.zip, "provenance": req.provenance, "rows": total, "bytes": bytes, "file": file, "parts": parts_json(req, &rows) }),
    )
    .await?;
    Ok(format!("Exported {} rows to {file} ({}).", grouped(total as i64), size((bytes as f64).max(1.0))))
}

/// "Writing CSV · about 1.2M of 3.4M rows · 410 MB written · about 3 min left".
fn writing_detail(what: &str, done: f64, total: u64, approx: bool, written: u64, remain_ms: f64, slow: &str) -> String {
    let rows = format!("{}{} of {} rows", if approx { "about " } else { "" }, short(done), short(total as f64));
    let mb = format!("{} written", size((written as f64).max(1.0)));
    dots(&[what, &rows, &mb, &left(remain_ms), slow])
}

fn file_len(p: &Path) -> u64 {
    fs::metadata(p).map(|m| m.len()).unwrap_or(0)
}

/// CSV, Parquet and JSON Lines through DuckDB's COPY (one statement, all parts in one file).
async fn copy_to(env: &DataEnv, ctx: &Arc<Ctx>, d: &mut super::duck::Duck, req: &Request, rows: &[u64], target: &Path, span: f64) -> Result<(), Fail> {
    let dir = &*env.dir;
    let multi = req.parts.len() > 1;
    let sels: Vec<String> = req.parts.iter().map(|p| select(dir, p, req.format, multi)).collect();
    let body = if multi { sels.iter().map(|s| format!("({s})")).collect::<Vec<_>>().join(" union all by name ") } else { sels[0].clone() };
    let opts = match req.format {
        Format::Csv => "format csv, header true, delimiter ',', quote '\"', escape '\"'",
        Format::Parquet => "format parquet, compression zstd, row_group_size 100000",
        _ => "format json",
    };
    let total: u64 = rows.iter().sum();
    let what = if multi { format!("Writing {} parts as one {} file", req.parts.len(), req.format.label()) } else { format!("Writing {}", req.format.label()) };
    let t0 = Instant::now();
    let target_c = target.to_path_buf();
    let on = |pct: Option<f64>| {
        let pct = pct.unwrap_or(0.0).clamp(0.0, 100.0);
        let el = t0.elapsed().as_millis() as f64;
        let remain = if pct > 3.0 { el / pct * (100.0 - pct) } else { f64::NAN };
        let slow = if multi && pct < 1.0 && el > 5000.0 { "slow: reading every chosen part before the first rows are written" } else { "" };
        ctx.stage("Writing", &writing_detail(&what, pct / 100.0 * total as f64, total, true, file_len(&target_c), remain, slow), 10.0 + pct / 100.0 * span);
    };
    on(Some(0.0));
    d.run_progress(format!("copy ({body}) to {} ({opts})", lit_path(target)), &on, ctx.every, &|| ctx.halt()).await
}

/// SQL: CREATE TABLE and COPY … FROM stdin per part, the rows streamed from DuckDB a chunk at a time.
async fn stream_sql(env: &DataEnv, ctx: &Arc<Ctx>, d: &mut super::duck::Duck, req: &Request, rows: &[u64], target: &Path, span: f64) -> Result<(), Fail> {
    let dir = &*env.dir;
    let names = table_names(&req.parts);
    let total: u64 = rows.iter().sum();
    let mut out = BufWriter::with_capacity(1 << 20, fs::File::create(target)?);
    writeln!(
        out,
        "-- climbOS Directory export, {}: {}.\n-- PostgreSQL: one table per part, loaded with COPY in one transaction. Load it with: psql -d <database> -f <this file>\n\\set ON_ERROR_STOP on\nset client_encoding = 'UTF8';\nset standard_conforming_strings = on;\nbegin;\n",
        &now_iso()[..10],
        req.parts.iter().zip(rows).map(|(p, r)| format!("{} ({} rows)", p.name, grouped(*r as i64))).collect::<Vec<_>>().join(", ")
    )?;
    let mut done_before: u64 = 0;
    let t0 = Instant::now();
    for (n, (part, table)) in req.parts.iter().zip(&names).enumerate() {
        let cols = part.cols.iter().map(|c| quote_ident(c.name)).collect::<Vec<_>>().join(", ");
        writeln!(out, "-- {}", part.name.replace('\n', " "))?;
        writeln!(out, "create table {} (\n{}\n);", quote_ident(table), part.cols.iter().map(|c| format!("  {} {}", quote_ident(c.name), pg_type(c.kind))).collect::<Vec<_>>().join(",\n"))?;
        writeln!(out, "copy {} ({cols}) from stdin;", quote_ident(table))?;
        let sql = copy_lines(dir, part);
        let ctx2 = ctx.clone();
        let what = format!("Writing SQL · {} ({} of {})", part.name, n + 1, req.parts.len());
        let target_c = target.to_path_buf();
        let (o, wrote) = d
            .with(move |c| {
                let mut o = out;
                let mut k: u64 = 0;
                let r = c.stream(&sql, |_, row| {
                    if let Some(Value::String(line)) = row.into_iter().next() {
                        o.write_all(line.as_bytes()).map_err(|e| e.to_string())?;
                    }
                    o.write_all(b"\n").map_err(|e| e.to_string())?;
                    k += 1;
                    if k.is_multiple_of(8192) {
                        if ctx2.halt() {
                            return Err("Interrupted.".into());
                        }
                        let done = (done_before + k) as f64;
                        let el = t0.elapsed().as_millis() as f64;
                        let remain = if done > 0.0 { el / done * (total as f64 - done) } else { f64::NAN };
                        ctx2.stage("Writing", &writing_detail(&what, done, total, false, file_len(&target_c), remain, ""), 10.0 + done / total.max(1) as f64 * span);
                    }
                    Ok(())
                });
                r.map(|_| (o, k))
            })
            .await
            .map_err(|e| interrupted(ctx, e))?;
        out = o;
        writeln!(out, "\\.\n")?;
        done_before += wrote;
    }
    writeln!(out, "commit;")?;
    out.flush()?;
    Ok(())
}

/// A stop while rows were streaming: the job's own failure (stopped by staff, or climbOS closing).
fn interrupted(ctx: &Ctx, e: Fail) -> Fail {
    match ctx.check() {
        Err(f) => f,
        Ok(()) => e,
    }
}

/// Excel: one sheet per part (numbered sheets past a million rows), streamed into a constant-memory workbook.
#[allow(clippy::too_many_arguments)]
async fn stream_xlsx(env: &DataEnv, ctx: &Arc<Ctx>, d: &mut super::duck::Duck, req: &Request, rows: &[u64], target: &Path, folder: &Path, span: f64) -> Result<(), Fail> {
    use rust_xlsxwriter::{Format as XFormat, Workbook};
    let dir = &*env.dir;
    let total: u64 = rows.iter().sum();
    let parts: Vec<(String, Vec<&'static str>, String)> = req.parts.iter().map(|p| (p.name.clone(), p.cols.iter().map(|c| c.name).collect(), select(dir, p, Format::Xlsx, false))).collect();
    let ctx2 = ctx.clone();
    let target_c = target.to_path_buf();
    let folder = folder.to_path_buf();
    let nparts = parts.len();
    let sheet_limit = sheet_rows();
    d.with(move |c| {
        let mut wb = Workbook::new();
        wb.set_tempdir(&folder).map_err(|e| e.to_string())?;
        let bold = XFormat::new().set_bold();
        let mut used = std::collections::HashSet::new();
        let mut sheets: usize = 0;
        let mut done: u64 = 0;
        let t0 = Instant::now();
        let new_sheet = |wb: &mut Workbook, name: &str, n: u64, cols: &[&str], used: &mut std::collections::HashSet<String>, sheets: &mut usize| -> Result<usize, String> {
            let title = sheet_name(name, n, used);
            let ws = wb.add_worksheet_with_constant_memory().map_err(|e| e.to_string())?;
            ws.set_name(&title).map_err(|e| e.to_string())?;
            for (j, h) in cols.iter().enumerate() {
                ws.write_string_with_format(0, j as u16, *h, &bold).map_err(|e| e.to_string())?;
            }
            ws.set_freeze_panes(1, 0).map_err(|e| e.to_string())?;
            *sheets += 1;
            Ok(*sheets - 1)
        };
        for (n, (name, cols, sql)) in parts.iter().enumerate() {
            let mut part_sheet_no = 1u64;
            let mut sheet = new_sheet(&mut wb, name, 1, cols, &mut used, &mut sheets)?;
            let mut row: u32 = 0;
            let what = format!("Writing Excel · {name} ({} of {nparts})", n + 1);
            c.stream(sql, |_, vals| {
                if row as u64 + 1 >= sheet_limit {
                    part_sheet_no += 1;
                    sheet = new_sheet(&mut wb, name, part_sheet_no, cols, &mut used, &mut sheets)?;
                    row = 0;
                }
                row += 1;
                let ws = wb.worksheet_from_index(sheet).map_err(|e| e.to_string())?;
                for (j, v) in vals.into_iter().enumerate() {
                    let j = j as u16;
                    match v {
                        Value::Null => {}
                        Value::Bool(b) => {
                            ws.write_boolean(row, j, b).map_err(|e| e.to_string())?;
                        }
                        Value::Number(x) => {
                            match x.as_i64() {
                                // Past 15 digits Excel would round a number: text keeps it exact.
                                Some(i) if i.unsigned_abs() > 999_999_999_999_999 => ws.write_string(row, j, i.to_string()),
                                _ => ws.write_number(row, j, x.as_f64().unwrap_or(0.0)),
                            }
                            .map_err(|e| e.to_string())?;
                        }
                        Value::String(t) => {
                            let t = if t.chars().count() > EXCEL_CELL_CHARS { t.chars().take(EXCEL_CELL_CHARS).collect() } else { t };
                            ws.write_string(row, j, t).map_err(|e| e.to_string())?;
                        }
                        other => {
                            ws.write_string(row, j, other.to_string()).map_err(|e| e.to_string())?;
                        }
                    }
                }
                done += 1;
                if done.is_multiple_of(4096) {
                    if ctx2.halt() {
                        return Err("Interrupted.".into());
                    }
                    let el = t0.elapsed().as_millis() as f64;
                    let remain = el / done as f64 * (total - done.min(total)) as f64;
                    let rate = done as f64 / (el / 1000.0).max(0.001);
                    let slow = format!("slow: Excel writes about {} rows a second (CSV is many times faster)", short(rate));
                    ctx2.stage("Writing", &writing_detail(&what, done as f64, total, false, 0, remain, &slow), 10.0 + done as f64 / total.max(1) as f64 * span * 0.8);
                }
                Ok(())
            })?;
        }
        ctx2.stage("Writing", &dots(&["Packing the Excel file", &format!("{} rows in {} sheets", grouped(done as i64), sheets)]), 10.0 + span * 0.85);
        wb.save(&target_c).map_err(|e| e.to_string())?;
        Ok(())
    })
    .await
    .map_err(|e| interrupted(ctx, e))
}

/// The file inside a .zip: the .zip's name without ".zip", with the format's extension ("People.zip" → "People.csv").
pub fn zip_entry_name(path: &Path, f: Format) -> String {
    let name = path.file_name().map(|f| f.to_string_lossy().to_string()).unwrap_or_default();
    let stem = name.strip_suffix(".zip").unwrap_or(&name);
    if stem.to_lowercase().ends_with(&format!(".{}", f.ext())) {
        stem.to_string()
    } else {
        format!("{stem}.{}", f.ext())
    }
}

/// Packs `raw` into a single-entry .zip at `out` (Zip64 past 4 GB), with the bar by bytes read.
async fn zip_file(ctx: &Arc<Ctx>, raw: &Path, out: &Path, inner: &str) -> Result<(), Fail> {
    let (raw, out, inner, ctx2) = (raw.to_path_buf(), out.to_path_buf(), inner.to_string(), ctx.clone());
    tokio::task::spawn_blocking(move || -> Result<(), String> {
        let len = file_len(&raw);
        let mut src = fs::File::open(&raw).map_err(|e| e.to_string())?;
        let mut z = zip::ZipWriter::new(BufWriter::with_capacity(1 << 20, fs::File::create(&out).map_err(|e| e.to_string())?));
        let opts = zip::write::SimpleFileOptions::default().compression_method(zip::CompressionMethod::Deflated).large_file(len >= u32::MAX as u64);
        z.start_file(inner, opts).map_err(|e| e.to_string())?;
        let mut buf = vec![0u8; 1 << 20];
        let mut done: u64 = 0;
        let t0 = Instant::now();
        let mut last = Instant::now();
        loop {
            let n = src.read(&mut buf).map_err(|e| e.to_string())?;
            if n == 0 {
                break;
            }
            z.write_all(&buf[..n]).map_err(|e| e.to_string())?;
            done += n as u64;
            if last.elapsed().as_millis() > 250 {
                last = Instant::now();
                if ctx2.halt() {
                    return Err("Interrupted.".into());
                }
                let el = t0.elapsed().as_millis() as f64;
                let remain = el / done.max(1) as f64 * (len - done.min(len)) as f64;
                ctx2.stage("Compressing", &dots(&[&format!("Packing into a .zip · {} of {}", size(done as f64), size(len.max(1) as f64)), &left(remain)]), 80.0 + done as f64 / len.max(1) as f64 * 17.0);
            }
        }
        z.finish().map_err(|e| e.to_string())?.flush().map_err(|e| e.to_string())?;
        Ok(())
    })
    .await
    .map_err(|e| Fail::Other(e.to_string()))?
    .map_err(|e| interrupted(ctx, Fail::Other(e)))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn part(kind: PartKind, name: &str) -> Part {
        Part { kind, id: None, name: name.into(), cols: choose_cols(kind, None, false) }
    }

    #[test]
    fn columns_names_and_limits() {
        let _g = TEST_LIMITS_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        // Provenance only when asked; a tick list narrows a kind's columns.
        assert!(choose_cols(PartKind::People, None, false).iter().all(|c| !c.provenance));
        assert!(choose_cols(PartKind::People, None, true).iter().any(|c| c.name == "prov"));
        let only = choose_cols(PartKind::People, Some(&json!({ "people": ["email", "id", "nope"] })), false);
        assert_eq!(only.iter().map(|c| c.name).collect::<Vec<_>>(), vec!["id", "email"]);
        // Table names: lower case, underscores, unique.
        let parts = vec![part(PartKind::People, PEOPLE_NAME), part(PartKind::Dataset, "Apollo US 2018"), part(PartKind::Dataset, "Apollo US-2018!"), part(PartKind::Dataset, "2019 list")];
        assert_eq!(table_names(&parts), vec!["people", "apollo_us_2018", "apollo_us_2018_2", "dataset_2019_list"]);
        // Sheet names: no []:*?/\, 31 characters at most, numbered, unique.
        let mut used = std::collections::HashSet::new();
        assert_eq!(sheet_name("A very long dataset name: [2018] / leads", 1, &mut used), "A very long dataset name 2018");
        assert_eq!(sheet_name("A very long dataset name: [2018] / leads", 2, &mut used), "A very long dataset name 20 (2)");
        assert_eq!(sheet_name("People", 1, &mut used), "People");
        assert_eq!(sheet_name("people", 1, &mut used), "people (2)");
        // Excel's cap.
        assert!(excel_refusal(EXCEL_MAX_ROWS).is_none());
        assert_eq!(excel_refusal(137_000_000).unwrap(), "Excel export holds up to 5,000,000 rows (sheets of 1,048,575 each); this is 137,000,000 rows. Choose CSV or Parquet.");
        assert_eq!(excel_sheets(&[1_048_575, 1_048_576, 0]), 1 + 2 + 1);
        assert_eq!(suggested_format(5_000_000), Format::Csv);
        assert_eq!(suggested_format(137_000_000), Format::Parquet);
    }

    #[test]
    fn paths_extensions_and_estimates() {
        let tmp = tempfile::tempdir().unwrap();
        let req = Request { parts: vec![part(PartKind::People, PEOPLE_NAME)], format: Format::Csv, zip: true, provenance: false };
        let p = check_path(&tmp.path().join("out").display().to_string(), &req).unwrap();
        assert_eq!(p.extension().unwrap(), "zip");
        assert!(check_path("relative.csv", &req).is_err());
        assert!(check_path(&tmp.path().join("missing/out.csv").display().to_string(), &req).is_err());
        assert!(default_name(&req).starts_with("climbOS All people merged ") && default_name(&req).ends_with(".zip"), "{}", default_name(&req));
        let (file, need) = estimate_bytes(&req, &[1000], &[100.0]);
        assert!(file < need && need > 100_000.0);
        let x = Request { format: Format::Xlsx, zip: false, ..req.clone() };
        let (file, need) = estimate_bytes(&x, &[1000], &[100.0]);
        assert!(need > file * 5.0);
        assert!(copy_text("t.x").starts_with("coalesce(replace(replace(replace(replace(cast(t.x as varchar), '\\', '\\\\')"));
    }
}
