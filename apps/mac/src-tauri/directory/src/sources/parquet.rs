//! Parquet files, read by DuckDB: structs flattened into dotted columns, lists, maps and unions kept as JSON text,
//! blobs left out. Chunks go by row number, so DuckDB skips the row groups before the cursor.

use std::path::Path;

use duckdb::ffi;
use serde_json::Value;

use super::chunk::chunk_path;
use super::text::{lit, qi};
use super::{permanent, Chunk, Ctx, Cursor, Field, OpenArgs, Sink};

const MAX_FIELDS: usize = super::json::MAX_FIELDS;
const MAX_DEPTH: usize = 4;

/// Leaf fields of a column's type (as engine.rs describes it: typeId, plus entryNames/entryTypes for structs).
fn type_fields(path: Vec<String>, t: &Value, out: &mut Vec<Field>) {
    if out.len() >= MAX_FIELDS {
        return;
    }
    let id = t.get("typeId").and_then(Value::as_u64).unwrap_or(0) as u32;
    if id == ffi::DUCKDB_TYPE_DUCKDB_TYPE_STRUCT && path.len() < MAX_DEPTH {
        let names = t.get("entryNames").and_then(Value::as_array).cloned().unwrap_or_default();
        let types = t.get("entryTypes").and_then(Value::as_array).cloned().unwrap_or_default();
        for (n, ty) in names.iter().zip(types.iter()) {
            let mut p = path.clone();
            p.push(n.as_str().unwrap_or("").to_string());
            type_fields(p, ty, out);
        }
        return;
    }
    if id == ffi::DUCKDB_TYPE_DUCKDB_TYPE_BLOB {
        return;
    }
    let nested = [
        ffi::DUCKDB_TYPE_DUCKDB_TYPE_STRUCT,
        ffi::DUCKDB_TYPE_DUCKDB_TYPE_LIST,
        ffi::DUCKDB_TYPE_DUCKDB_TYPE_ARRAY,
        ffi::DUCKDB_TYPE_DUCKDB_TYPE_MAP,
        ffi::DUCKDB_TYPE_DUCKDB_TYPE_UNION,
    ]
    .contains(&id);
    out.push(Field { path, json: nested });
}

/// The SQL for a field's value as text.
fn field_sql(f: &Field) -> String {
    let mut e = format!("t.{}", qi(&f.path[0]));
    for k in &f.path[1..] {
        e = format!("struct_extract({e}, {})", lit(k));
    }
    if f.json {
        format!("to_json({e})::varchar")
    } else {
        format!("cast({e} as varchar)")
    }
}

pub(crate) struct ParquetPreview {
    pub fields: Vec<Field>,
    pub sample: Vec<Vec<Option<String>>>,
    pub rows: u64,
}

fn count(conn: &crate::engine::Conn, path: &str) -> Result<u64, String> {
    let t = conn.read(&format!("select count(*) as n from read_parquet({})", lit(path)), &[])?;
    Ok(t.rows.first().and_then(|r| r.first()).and_then(Value::as_u64).unwrap_or(0))
}

pub(crate) fn preview(db: &str, path: &Path) -> Result<ParquetPreview, String> {
    let (_db, conn) = crate::duck::host().private(db)?;
    let p = path.to_string_lossy();
    let t = conn.read(&format!("select * from read_parquet({}) limit 0", lit(&p)), &[]).map_err(|e| permanent(format!("This Parquet file can't be read: {e}")))?;
    let mut fields = Vec::new();
    for (n, ty) in t.names.iter().zip(t.types.iter()) {
        type_fields(vec![n.clone()], ty, &mut fields);
    }
    if fields.is_empty() {
        return Err(permanent("This Parquet file has no columns climbOS can read."));
    }
    let cols: Vec<String> = fields.iter().enumerate().map(|(i, f)| format!("{} as c{i}", field_sql(f))).collect();
    let s = conn.read(&format!("select {} from read_parquet({}) t limit 5", cols.join(", "), lit(&p)), &[])?;
    let sample = s.rows.iter().map(|r| r.iter().map(|v| v.as_str().map(str::to_string)).collect()).collect();
    Ok(ParquetPreview { fields, sample, rows: count(&conn, &p)? })
}

/// The rows as Parquet chunks with the import's columns, from row `cursor.rows`.
pub(crate) fn chunks(a: &OpenArgs, ctx: &Ctx, sink: &mut Sink) -> Result<(), String> {
    let db = a.db.as_deref().ok_or_else(|| permanent("Parquet files need the Directory's DuckDB."))?;
    let (_db, conn) = crate::duck::host().private(db)?;
    let p = a.path.to_string_lossy();
    let size = std::fs::metadata(&a.path).map(|m| m.len()).unwrap_or(0);
    let total = count(&conn, &p)?;
    // Compressed Parquet is about a third of the text it holds.
    let per_row = (size as f64 * 3.0) / (total.max(1) as f64);
    let per_chunk = ((a.chunk_bytes as f64 / per_row.max(1.0)).floor() as u64).clamp(1, 2_000_000);
    let cols: Vec<String> = (0..a.width).map(|i| format!("{} as c{i}", a.fields.get(i).map(field_sql).unwrap_or_else(|| "null::varchar".into()))).collect();
    let mut index = a.first_index;
    let mut from = a.cursor.rows.unwrap_or(0);
    while from < total {
        ctx.check()?;
        let to = (from + per_chunk).min(total);
        let out = chunk_path(&a.work, index, "parquet").to_string_lossy().into_owned();
        index += 1;
        conn.run(&format!(
            "copy (select {}, true as ok, null::varchar as line from read_parquet({}, file_row_number = true) t
              where file_row_number >= {from} and file_row_number < {to} order by file_row_number) to {} (format parquet, compression zstd)",
            cols.join(", "),
            lit(&p),
            lit(&out)
        ))?;
        let done = ((to as f64 / total as f64) * size as f64).round() as u64;
        ctx.progress.bytes(done);
        ctx.progress.rows(to);
        sink(Chunk { file: out, format: Some("parquet"), header: false, parallel: true, bytes_done: done, next: Cursor { rows: Some(to), ..Default::default() }, columns: None })?;
        from = to;
    }
    Ok(())
}
