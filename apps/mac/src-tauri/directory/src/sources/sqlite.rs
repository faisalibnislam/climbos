//! SQLite files, opened read only: tables listed with a few rows each, and a table read in rowid order.

use std::path::Path;

use rusqlite::types::ValueRef;
use rusqlite::{Connection, OpenFlags};

use super::chunk::ChunkWriter;
use super::text::{js_number, qi};
use super::{permanent, Chunk, Ctx, Cursor, OpenArgs, Sink, SourceTable};

fn open(path: &Path) -> Result<Connection, String> {
    Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX).map_err(|e| permanent(format!("This SQLite file can't be opened: {e}.")))
}

fn sql_err(e: rusqlite::Error) -> String {
    permanent(format!("This SQLite file can't be read: {e}."))
}

/// A cell as text: blobs and NULL are empty (None), numbers as JavaScript wrote them.
fn text(v: ValueRef) -> Option<String> {
    match v {
        ValueRef::Null | ValueRef::Blob(_) => None,
        ValueRef::Integer(i) => Some(i.to_string()),
        ValueRef::Real(f) => Some(js_number(f)),
        ValueRef::Text(t) => Some(String::from_utf8_lossy(t).into_owned()),
    }
}

fn columns(db: &Connection, table: &str) -> Result<Vec<String>, String> {
    let mut st = db.prepare(&format!("pragma table_info({})", qi(table))).map_err(sql_err)?;
    let names = st.query_map([], |r| r.get::<_, String>("name")).map_err(sql_err)?.collect::<Result<Vec<_>, _>>().map_err(sql_err)?;
    Ok(names)
}

fn max_rowid(db: &Connection, table: &str) -> Option<i64> {
    db.query_row(&format!("select max(rowid) from {}", qi(table)), [], |r| r.get::<_, Option<i64>>(0)).ok().map(|n| n.unwrap_or(0))
}

pub(crate) fn tables(path: &Path) -> Result<Vec<SourceTable>, String> {
    let db = open(path)?;
    let names: Vec<String> = {
        let mut st = db.prepare("select name from sqlite_master where type = 'table' and name not like 'sqlite_%' order by name").map_err(sql_err)?;
        let names = st.query_map([], |r| r.get::<_, String>(0)).map_err(sql_err)?.collect::<Result<Vec<_>, _>>().map_err(sql_err)?;
        names
    };
    let mut out = Vec::new();
    for name in names {
        let columns = columns(&db, &name)?;
        let mut st = db.prepare(&format!("select * from {} limit 5", qi(&name))).map_err(sql_err)?;
        let n = st.column_count();
        let sample = st
            .query_map([], |r| (0..n).map(|i| r.get_ref(i).map(text)).collect::<Result<Vec<_>, _>>())
            .map_err(sql_err)?
            .collect::<Result<Vec<_>, _>>()
            .map_err(sql_err)?;
        let rows = max_rowid(&db, &name).map(|n| n.max(0) as u64);
        out.push(SourceTable { name, columns, sample, rows: Some(rows) });
    }
    Ok(out)
}

/// A table in rowid order as CSV chunks without a header, after `cursor.rowid`.
pub(crate) fn chunks(a: &OpenArgs, ctx: &Ctx, sink: &mut Sink) -> Result<(), String> {
    let db = open(&a.path)?;
    let size = std::fs::metadata(&a.path).map(|m| m.len()).unwrap_or(0);
    let columns = columns(&db, &a.table)?;
    if columns.is_empty() {
        return Err(permanent(format!("The table {} isn't in this file.", a.table)));
    }
    let max = max_rowid(&db, &a.table).unwrap_or(0);
    let mut out = ChunkWriter::new(&a.work, a.first_index);
    let mut last = a.cursor.rowid.unwrap_or(0);
    let width = columns.len();
    let done = |last: i64| if max > 0 { ((last as f64 / max as f64) * size as f64).round().min(size as f64) as u64 } else { size };
    let mut st = db.prepare(&format!(r#"select rowid as "__climbos_rowid", * from {} where rowid > ? order by rowid"#, qi(&a.table))).map_err(sql_err)?;
    // A chunk per query: the statement starts again after the last rowid taken, so nothing holds the file between chunks.
    loop {
        let mut rows = st.query([last]).map_err(sql_err)?;
        let mut any = false;
        let mut n = 0u64;
        while let Some(r) = rows.next().map_err(sql_err)? {
            any = true;
            last = r.get::<_, i64>(0).map_err(sql_err)?;
            let values: Vec<Option<String>> = (1..=width).map(|i| r.get_ref(i).ok().and_then(text)).collect();
            out.row(&values, width)?;
            n += 1;
            if n.is_multiple_of(4096) {
                ctx.check()?;
                ctx.progress.bytes(done(last));
            }
            if out.size() >= a.chunk_bytes {
                break;
            }
        }
        drop(rows);
        if !any {
            break;
        }
        if out.size() >= a.chunk_bytes {
            if let Some(file) = out.close()? {
                ctx.progress.bytes(done(last));
                sink(Chunk { file, format: Some("csv"), header: false, parallel: false, bytes_done: done(last), next: Cursor { rowid: Some(last), ..Default::default() }, columns: Some(columns.clone()) })?;
            }
        }
    }
    if let Some(file) = out.close()? {
        sink(Chunk { file, format: Some("csv"), header: false, parallel: false, bytes_done: size, next: Cursor { rowid: Some(last), ..Default::default() }, columns: Some(columns.clone()) })?;
    }
    Ok(())
}
