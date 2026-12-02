//! The Directory's distinct job titles for the title vectors, a page at a time (apps/mac/src/engine/search/
//! directory-titles.ts). The first page writes them, most common first, to a Parquet file; later pages read slices
//! of that file, so nothing ever holds millions of titles and DuckDB runs one short query a page. The file goes when
//! the pass is done.
//!
//! The DuckDB work goes through the Directory's DuckDB host (climbos_directory::duck, `duck.run` / `duck.read` on a
//! named connection). What only the Directory knows stays pluggable, because its Rust port doesn't expose it yet: the
//! search table's SQL expression (searchBase in directory/search.ts), the version that changes with its titles
//! (search manifest version and people total), and the heavy-job memory cap the TypeScript wrapped the copy in.

use std::path::PathBuf;
use std::sync::Arc;

use serde_json::{json, Value};

use crate::api::BoxFuture;

use super::values::{TitlePage, TitleSource};

/// What the Directory supplies.
pub struct DirectoryTitlesSpec {
    /// The DuckDB connection name to run on (one the Directory opened with `duck.connect`).
    pub conn: String,
    /// The search table as a SQL expression (searchBase), or None when there is no Directory yet.
    pub base: Arc<dyn Fn() -> Option<String> + Send + Sync>,
    /// Changes when the Directory's titles change.
    pub version: Arc<dyn Fn() -> String + Send + Sync>,
}

pub struct DirectoryTitles {
    spec: DirectoryTitlesSpec,
    file: PathBuf,
}

impl DirectoryTitles {
    /// The source, with its working file under `<data>/search/`.
    pub fn new(data_dir: &std::path::Path, spec: DirectoryTitlesSpec) -> Arc<DirectoryTitles> {
        Arc::new(DirectoryTitles { spec, file: data_dir.join("search").join("directory-titles.parquet") })
    }
}

/// A SQL string literal.
fn lit(s: &str) -> String {
    format!("'{}'", s.replace('\'', "''"))
}

fn page(conn: &str, base: Option<String>, file: &std::path::Path, after: usize, limit: usize) -> Result<TitlePage, String> {
    let Some(base) = base else { return Ok(TitlePage::default()) };
    let path = file.to_string_lossy().to_string();
    if after == 0 {
        if let Some(dir) = file.parent() {
            std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
        }
        let sql = format!("copy (select title, count(*) as n from {base} where title is not null and length(title) between 2 and 120 group by title order by n desc, title) to {} (format parquet)", lit(&path));
        climbos_directory::duck::handle("run", &json!({ "conn": conn, "sql": sql }))?;
    }
    if !file.exists() {
        return Ok(TitlePage::default());
    }
    let r = climbos_directory::duck::handle("read", &json!({ "conn": conn, "sql": format!("select title from read_parquet({}) limit {limit} offset {after}", lit(&path)) }))?;
    let values: Vec<String> = r["rows"]
        .as_array()
        .map(|rows| {
            rows.iter()
                .filter_map(|row| match row {
                    Value::Array(cells) => cells.first().and_then(Value::as_str).map(str::to_string),
                    Value::Object(o) => o.get("title").and_then(Value::as_str).map(str::to_string),
                    _ => None,
                })
                .collect()
        })
        .unwrap_or_default();
    let done = values.len() < limit;
    if done {
        let _ = std::fs::remove_file(file);
    }
    Ok(TitlePage { values, next: if done { None } else { Some(after + limit) } })
}

impl TitleSource for DirectoryTitles {
    fn version(&self) -> String {
        (self.spec.version)()
    }

    fn titles(&self, after: usize, limit: usize) -> BoxFuture<Result<TitlePage, String>> {
        let (conn, base, file) = (self.spec.conn.clone(), (self.spec.base)(), self.file.clone());
        Box::pin(async move { tokio::task::spawn_blocking(move || page(&conn, base, &file, after, limit)).await.map_err(|e| e.to_string())? })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn no_directory_no_titles() {
        let dir = std::env::temp_dir().join(format!("climbos-dt-{}", std::process::id()));
        let src = DirectoryTitles::new(&dir, DirectoryTitlesSpec { conn: "none".into(), base: Arc::new(|| None), version: Arc::new(|| "v0".into()) });
        let p = crate::search::tests::block(src.titles(0, 10)).unwrap();
        assert_eq!(p, TitlePage::default());
        assert_eq!(src.version(), "v0");
        assert_eq!(lit("a'b"), "'a''b'");
    }
}
