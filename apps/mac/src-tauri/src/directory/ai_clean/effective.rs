//! People's decisions, read from Postgres for the AI clean-up's DuckDB reads (ai-clean/effective.ts loadScopes and
//! loadDecided). The SQL that counts them in is the crate's aiclean::effective.

use std::io::Write;
use std::path::Path;

use serde_json::{json, Map, Value};

use climbos_directory::aiclean::cache::row_columns;
use climbos_directory::aiclean::effective::{decided_json_spec, empty_decided_sql, Scope};
use climbos_directory::aiclean::Field;
use climbos_directory::local::duckdb::DuckConn;
use climbos_directory::local::sql::lit_path;

use crate::directory::pg::Pg;

fn s(r: &Map<String, Value>, k: &str) -> Option<String> {
    match r.get(k) {
        None | Some(Value::Null) => None,
        Some(Value::String(x)) => Some(x.clone()),
        Some(v) => Some(v.to_string()),
    }
}

fn n(r: &Map<String, Value>, k: &str) -> Option<f64> {
    match r.get(k) {
        Some(Value::Number(x)) => x.as_f64(),
        Some(Value::String(x)) => x.parse().ok(),
        _ => None,
    }
}

/// Every bulk decision, oldest first.
pub fn load_scopes(pg: &Pg) -> Result<Vec<Scope>, String> {
    let rows = pg.query(
        "select id::text as id, kind, field, dataset_id::text as dataset_id, run_id::text as run_id, batch, min_confidence, decided_by::text as decided_by,
                (extract(epoch from decided_at) * 1000)::float8 as at
           from public.directory_clean_scopes order by decided_at, id",
        &[],
    )?;
    Ok(rows
        .iter()
        .map(|r| Scope {
            id: s(r, "id").unwrap_or_default(),
            kind: s(r, "kind").unwrap_or_default(),
            field: s(r, "field"),
            dataset_id: s(r, "dataset_id"),
            run_id: s(r, "run_id"),
            batch: n(r, "batch").map(|b| b as i64),
            min_confidence: n(r, "min_confidence"),
            decided_by: s(r, "decided_by"),
            at: n(r, "at").unwrap_or(0.0),
        })
        .collect())
}

fn ms(col: &str) -> String {
    format!("(extract(epoch from {col}) * 1000)::bigint")
}

/// Copies people's decisions on single values (Postgres) into DuckDB temp table `table`, with the cache's columns.
/// Paged by key, so no statement holds the database for long. Returns how many.
pub fn load_decided(pg: &Pg, c: &DuckConn, work_root: &Path, field: Option<Field>, table: &str) -> Result<u64, String> {
    std::fs::create_dir_all(work_root).map_err(|e| e.to_string())?;
    let json_file = work_root.join(format!("decided-{}-{}-{}.ndjson", std::process::id(), crate::directory::types::iso_now().replace([':', '.'], "-"), uuid::Uuid::new_v4().simple()));
    let out = (|| -> Result<u64, String> {
        let f = std::fs::File::create(&json_file).map_err(|e| e.to_string())?;
        let mut w = std::io::BufWriter::new(f);
        let mut count = 0u64;
        let mut after = (String::new(), String::new());
        loop {
            let sql = format!(
                "select field, value_key, value, suggestion::text as suggestion, context::text as context, cleaned_by, confidence, model, pipeline, stage, status, reason, rows_seen,
                        first_dataset::text as first_dataset, run_id::text as run_id, batch,
                        {} as first_at, {} as status_at, {} as updated_at
                   from public.directory_clean_values
                  where status in ('accepted', 'rejected', 'undone') {} and (field, value_key) > ($1, $2)
                  order by field, value_key limit 5000",
                ms("coalesce(decided_at, updated_at)"),
                ms("coalesce(decided_at, updated_at)"),
                ms("updated_at"),
                if field.is_some() { "and field = $3" } else { "" }
            );
            let mut params = vec![json!(after.0), json!(after.1)];
            if let Some(f) = field {
                params.push(json!(f.as_str()));
            }
            let rows = pg.query(&sql, &params)?;
            for r in &rows {
                let o: Map<String, Value> = row_columns().iter().map(|(k, _)| (k.to_string(), r.get(*k).cloned().unwrap_or(Value::Null))).collect();
                serde_json::to_writer(&mut w, &o).map_err(|e| e.to_string())?;
                w.write_all(b"\n").map_err(|e| e.to_string())?;
            }
            count += rows.len() as u64;
            if rows.len() < 5000 {
                break;
            }
            let last = rows.last().unwrap();
            after = (s(last, "field").unwrap_or_default(), s(last, "value_key").unwrap_or_default());
        }
        w.flush().map_err(|e| e.to_string())?;
        drop(w);
        if count > 0 {
            c.run(&format!("create or replace temp table {table} as select * from read_json({}, format = 'newline_delimited', columns = {})", lit_path(&json_file), decided_json_spec()))?;
        } else {
            c.run(&empty_decided_sql(table))?;
        }
        Ok(count)
    })();
    let _ = std::fs::remove_file(&json_file);
    out
}
