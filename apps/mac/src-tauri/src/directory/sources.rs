//! Where an import's rows come from (src/engine/directory/sources.ts), the app's side: the one entry point that
//! opens any source (files through climbos_directory::local::sources, live databases through databases.rs) and the
//! preview of a live database. File previews are climbos_directory::local::sources::preview_source.

use std::path::Path;

use climbos_directory::clean::js;
use climbos_directory::local::chunks::SourceError;
use climbos_directory::local::sources::{open_file_source, OpenOptions, OpenedSource, SourcePayload, TableRef};
use climbos_directory::local::Duck;
use serde_json::{json, Value};

use super::databases::{connection_label, db_chunks_to, db_preview, list_tables, DbChunkOptions, DbConnections, DbSource};

/// A number as JSON, whole numbers without ".0" (as the engine's JSON had them).
fn num(n: Option<f64>) -> Value {
    match n {
        Some(x) if x.fract() == 0.0 && x.abs() < 9e15 => json!(x as i64),
        Some(x) if x.is_finite() => json!(x),
        _ => Value::Null,
    }
}

fn sample_text(rows: &[Vec<Option<String>>]) -> Value {
    json!(rows.iter().map(|r| r.iter().map(|v| v.clone().unwrap_or_default()).collect::<Vec<_>>()).collect::<Vec<_>>())
}

/// previewDatabase(): a live database's tables, and the chosen table's (or query's) columns and sample rows, as the
/// engine's `Preview` JSON.
pub fn preview_database(connections: &DbConnections, connection_id: &str, table: Option<&str>, query: Option<&str>) -> Result<Value, SourceError> {
    let info = connections.get(connection_id).ok_or_else(|| SourceError::new("That connection isn't saved on this Mac any more. Connect again."))?;
    let mut client = connections.open(&info, None)?;
    let out = (|| {
        let tables = list_tables(client.as_mut())?;
        let query = query.map(js::trim).filter(|q| !q.is_empty()).map(str::to_string);
        let chosen = if query.is_some() { None } else { tables.iter().find(|t| Some(t.label.as_str()) == table).or(tables.first()) };
        if query.is_none() && chosen.is_none() {
            return Err(SourceError::new("This database has no tables this user can read."));
        }
        let src = match &query {
            Some(q) => DbSource { query: Some(q.clone()), table: None },
            None => DbSource { table: chosen.map(|t| TableRef { schema: t.schema.clone(), name: t.name.clone() }), query: None },
        };
        let p = db_preview(client.as_mut(), &src)?;
        Ok(json!({
            "kind": info.engine.as_str(),
            "path": "",
            "filename": format!("{} {}", info.engine.label(), connection_label(&info)),
            "bytes": 0,
            "headers": p.columns,
            "sample": sample_text(&p.rows),
            "tables": tables.iter().map(|t| json!({ "name": t.label, "columns": [], "sample": [], "rows": num(t.rows) })).collect::<Vec<_>>(),
            "table": chosen.map(|t| t.label.clone()),
            "rows": num(chosen.and_then(|t| t.rows)),
            "connection_id": info.id,
            "db_table": chosen.map(|t| json!({ "schema": t.schema, "name": t.name })),
            "query": query,
        }))
    })();
    client.close();
    out
}

/// openSource(): opens a source where an import left off (`opts.cursor`), as chunks in `opts.work`. `file` is the
/// file to read (None for a database); `connections` is needed for a live database.
pub fn open_source(file: Option<&Path>, payload: &SourcePayload, duck: Option<&Duck>, connections: Option<&DbConnections>, opts: OpenOptions) -> Result<OpenedSource, SourceError> {
    let kind = payload.kind();
    if kind != "postgres" && kind != "mysql" {
        return open_file_source(file, payload, duck, opts);
    }
    let (Some(connections), Some(id)) = (connections, payload.connection_id.as_deref()) else {
        return Err(SourceError::new("This import's database connection is missing."));
    };
    let info = connections
        .get(id)
        .ok_or_else(|| SourceError::new("This import's database connection was removed from this Mac. Connect again and start a new import."))?;
    let mut client = connections.open(&info, None)?;
    let source = match payload.query.as_deref().filter(|q| !q.is_empty()) {
        Some(q) => DbSource { query: Some(q.to_string()), table: None },
        None => DbSource { table: payload.db_table.clone(), query: None },
    };
    let o = DbChunkOptions { source, width: opts.width, cursor: opts.cursor.clone(), chunk_bytes: opts.chunk_bytes, first_index: opts.first_index, page: None };
    let work = opts.work.clone();
    Ok(OpenedSource::spawn(payload.rows_estimate, "rows", move |sink| {
        let out = db_chunks_to(client.as_mut(), &work, &o, sink);
        client.close();
        out
    }))
}
