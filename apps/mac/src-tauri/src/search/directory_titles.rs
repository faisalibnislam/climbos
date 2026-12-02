//! The Directory's distinct job titles for the title vectors, a page at a time (apps/mac/src/engine/search/
//! directory-titles.ts). The first page writes them, most common first, to a Parquet file; later pages read slices
//! of that file, so nothing ever holds millions of titles and DuckDB runs one short query a page. The file goes when
//! the pass is done.
//!
//! The DuckDB work goes through the Directory's DuckDB host (climbos_directory::duck, `duck.run` / `duck.read` on a
//! named connection). What only the Directory knows stays pluggable, because its Rust port doesn't expose it yet: the
//! search table's SQL expression (searchBase in directory/search.ts), the version that changes with its titles
//! (search manifest version and people total), and the heavy-job memory cap the TypeScript wrapped the copy in.
//!
//! **The hook for the Directory:** `crate::search::directory_titles::provide(DirectoryTitlesSpec { conn, base,
//! version, heavy })`, called once when the Rust Directory has opened. Until then the indexer's Directory titles are
//! empty (the standard industries, labelled titles and the workspaces' own lists are still stored).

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
    /// Changes when the Directory's titles change (the TypeScript used `<search manifest version>:<people total>`).
    pub version: Arc<dyn Fn() -> String + Send + Sync>,
    /// Runs the first page's copy as a heavy job (the Directory's `duck.heavy`: the governor held and DuckDB's
    /// heavy-job memory cap set around it). None runs it as it is.
    pub heavy: Option<Heavy>,
}

/// Runs `work` as a heavy Directory job and returns its result.
pub type Heavy = Arc<dyn Fn(&mut dyn FnMut() -> Result<(), String>) -> Result<(), String> + Send + Sync>;

static PROVIDED: std::sync::OnceLock<DirectoryTitlesSpec> = std::sync::OnceLock::new();

/// The Directory's side of the titles source, given once it has opened (native-directory). Later calls are ignored.
pub fn provide(spec: DirectoryTitlesSpec) {
    let _ = PROVIDED.set(spec);
}

/// The titles source the app's indexer uses: the Directory's once it has been provided (`provide`), else empty.
pub struct ProvidedTitles {
    file: PathBuf,
}

impl ProvidedTitles {
    pub fn new(data_dir: &std::path::Path) -> Arc<ProvidedTitles> {
        Arc::new(ProvidedTitles { file: data_dir.join("search").join("directory-titles.parquet") })
    }
}

impl TitleSource for ProvidedTitles {
    fn version(&self) -> String {
        PROVIDED.get().map(|s| (s.version)()).unwrap_or_default()
    }

    fn titles(&self, after: usize, limit: usize) -> BoxFuture<Result<TitlePage, String>> {
        let Some(spec) = PROVIDED.get() else { return Box::pin(async { Ok(TitlePage::default()) }) };
        let (conn, base, file, heavy) = (spec.conn.clone(), (spec.base)(), self.file.clone(), spec.heavy.clone());
        Box::pin(async move { tokio::task::spawn_blocking(move || page(&conn, base, &file, after, limit, heavy.as_ref())).await.map_err(|e| e.to_string())? })
    }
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

fn page(conn: &str, base: Option<String>, file: &std::path::Path, after: usize, limit: usize, heavy: Option<&Heavy>) -> Result<TitlePage, String> {
    let Some(base) = base else { return Ok(TitlePage::default()) };
    let path = file.to_string_lossy().to_string();
    if after == 0 {
        if let Some(dir) = file.parent() {
            std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
        }
        let sql = format!("copy (select title, count(*) as n from {base} where title is not null and length(title) between 2 and 120 group by title order by n desc, title) to {} (format parquet)", lit(&path));
        let mut copy = || climbos_directory::duck::handle("run", &json!({ "conn": conn, "sql": sql })).map(|_| ());
        match heavy {
            Some(h) => h(&mut copy)?,
            None => copy()?,
        }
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
        let (conn, base, file, heavy) = (self.spec.conn.clone(), (self.spec.base)(), self.file.clone(), self.spec.heavy.clone());
        Box::pin(async move { tokio::task::spawn_blocking(move || page(&conn, base, &file, after, limit, heavy.as_ref())).await.map_err(|e| e.to_string())? })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn no_directory_no_titles() {
        let dir = std::env::temp_dir().join(format!("climbos-dt-{}", std::process::id()));
        let src = DirectoryTitles::new(&dir, DirectoryTitlesSpec { conn: "none".into(), base: Arc::new(|| None), version: Arc::new(|| "v0".into()), heavy: None });
        let p = crate::search::tests::block(src.titles(0, 10)).unwrap();
        assert_eq!(p, TitlePage::default());
        assert_eq!(src.version(), "v0");
        assert_eq!(lit("a'b"), "'a''b'");
        // Before the Directory provides its side, the app's source is empty.
        let provided = ProvidedTitles::new(&dir);
        assert_eq!(crate::search::tests::block(provided.titles(0, 10)).unwrap(), TitlePage::default());
        assert_eq!(provided.version(), "");
    }
}
