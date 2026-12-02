//! The Directory's keyword and name search index on disk (Tantivy), kept beside
//! each version of the search table (`search/v<N>/text/`). Keyword searches
//! ask it which people have a word of their name, title or company starting
//! with each keyword (or a nickname of a first name), and DuckDB does the rest
//! (filters, counts, facets, sorting) on just those ids. Index files are read
//! from disk, so memory stays small at any size.
//!
//!   dir.index.build {db, sql, path}           a fresh index from rows (id, kn, kt, kc) of `sql`
//!   dir.index.update {db, sql, path, ids?}    replaces these people: deletes `ids` and every id in `sql`, then adds
//!                                             the rows of `sql` that aren't marked deleted (column `deleted`)
//!   dir.index.erase {path, ids}               removes people (erasure), merging so their words leave the files
//!   dir.index.match {conn, path, table, words: [{prefix, exact: [...]}]}
//!                                             → {count}; fills temp table `table` (id bigint) on the engine's connection
//!
//! kn, kt and kc are the search table's word strings (" word word ": lower case, accents stripped, words of a-z and
//! 0-9), so a whitespace tokenizer gives the same words the SQL matched with contains(kn, ' word').

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::Instant;

use serde_json::{json, Value};
use tantivy::collector::{Collector, SegmentCollector};
use tantivy::query::{BooleanQuery, Occur, Query, RegexQuery, TermQuery};
use tantivy::schema::{Field, IndexRecordOption, Schema, TextFieldIndexing, TextOptions, FAST, INDEXED};
use tantivy::tokenizer::{TextAnalyzer, WhitespaceTokenizer};
use tantivy::{DocId, Index, IndexReader, IndexWriter, ReloadPolicy, Score, SegmentOrdinal, SegmentReader, TantivyDocument, Term};

use crate::duck::host;
use crate::engine::Cell;

struct Fields {
    id: Field,
    n: Field,
    t: Field,
    c: Field,
}

struct Open {
    index: Index,
    reader: IndexReader,
    fields: Fields,
    /// One writer at a time per index (Tantivy's own lock would refuse a second).
    writing: Mutex<()>,
}

fn schema() -> (Schema, Fields) {
    let mut b = Schema::builder();
    let words = TextOptions::default().set_indexing_options(TextFieldIndexing::default().set_tokenizer("ws").set_index_option(IndexRecordOption::Basic));
    let id = b.add_u64_field("id", INDEXED | FAST);
    let n = b.add_text_field("n", words.clone());
    let t = b.add_text_field("t", words.clone());
    let c = b.add_text_field("c", words);
    (b.build(), Fields { id, n, t, c })
}

fn register(index: &Index) {
    index.tokenizers().register("ws", TextAnalyzer::from(WhitespaceTokenizer::default()));
}

fn opened() -> &'static Mutex<HashMap<PathBuf, Arc<Open>>> {
    static OPEN: OnceLock<Mutex<HashMap<PathBuf, Arc<Open>>>> = OnceLock::new();
    OPEN.get_or_init(Default::default)
}

fn err(e: impl std::fmt::Display) -> String {
    format!("Search index: {e}")
}

fn open(path: &Path) -> Result<Arc<Open>, String> {
    if let Some(o) = opened().lock().unwrap().get(path) {
        return Ok(o.clone());
    }
    let index = Index::open_in_dir(path).map_err(err)?;
    register(&index);
    let (_, fields) = schema();
    let reader = index.reader_builder().reload_policy(ReloadPolicy::Manual).try_into().map_err(err)?;
    let o = Arc::new(Open { index, reader, fields, writing: Mutex::new(()) });
    opened().lock().unwrap().insert(path.to_path_buf(), o.clone());
    Ok(o)
}

/// Drops an index this process holds open (it's being rebuilt, or its version folder removed).
fn forget(path: &Path) {
    opened().lock().unwrap().remove(path);
}

fn s<'a>(p: &'a Value, k: &str) -> Result<&'a str, String> {
    p.get(k).and_then(Value::as_str).ok_or_else(|| format!("Missing {k}."))
}

fn ids(p: &Value) -> Vec<u64> {
    p.get("ids").and_then(Value::as_array).map(|a| a.iter().filter_map(|v| v.as_u64().or_else(|| v.as_str()?.parse().ok())).collect()).unwrap_or_default()
}

fn text(v: &Value) -> &str {
    v.as_str().unwrap_or("")
}

fn doc(f: &Fields, id: u64, n: &str, t: &str, c: &str) -> TantivyDocument {
    let mut d = TantivyDocument::default();
    d.add_u64(f.id, id);
    d.add_text(f.n, n);
    d.add_text(f.t, t);
    d.add_text(f.c, c);
    d
}

/// Writer threads and memory: Tantivy splits the budget between threads (at least 15 MB each).
/// Writer threads and memory for a fresh build: up to 4 threads and 256 MB in all by default (the build runs inside a
/// rebuild or an import's finish, beside DuckDB's own cap). While the Mac is plugged in and idle the engine asks for
/// more (`threads`, `memory`: compute/boost.ts); never more than 8 threads or 1 GB, and at least 32 MB per thread
/// (Tantivy refuses less than 15 MB a thread).
fn build_resources(p: &Value) -> (usize, usize) {
    let cores = std::thread::available_parallelism().map(|n| n.get()).unwrap_or(4);
    let threads = p.get("threads").and_then(Value::as_u64).map_or(cores.clamp(1, 4), |t| (t as usize).clamp(1, 8));
    let memory = p.get("memory").and_then(Value::as_u64).map_or(256 << 20, |m| (m as usize).clamp(64 << 20, 1 << 30));
    (threads, memory.max(threads * (32 << 20)))
}

fn writer(index: &Index, threads: usize, budget: usize) -> Result<IndexWriter, String> {
    index.writer_with_num_threads(threads, budget).map_err(err)
}

pub fn handle(op: &str, p: &Value, emit: &crate::Emit) -> Result<Value, String> {
    match op {
        "index.build" => build(p, emit),
        "index.update" => update(p),
        "index.erase" => erase(p),
        "index.match" => matching(p),
        "index.forget" => {
            forget(Path::new(s(p, "path")?));
            Ok(Value::Null)
        }
        other => Err(format!("The app doesn't know dir.{other}.")),
    }
}

fn build(p: &Value, emit: &crate::Emit) -> Result<Value, String> {
    let path = PathBuf::from(s(p, "path")?);
    let sql = s(p, "sql")?;
    forget(&path);
    let _ = std::fs::remove_dir_all(&path);
    std::fs::create_dir_all(&path).map_err(err)?;
    let (schema, f) = schema();
    let index = Index::builder().schema(schema).create_in_dir(&path).map_err(err)?;
    register(&index);
    let (threads, budget) = build_resources(p);
    let w = writer(&index, threads, budget)?;
    let (_db, conn) = host().private(s(p, "db")?)?;
    let mut docs: u64 = 0;
    let mut last = Instant::now();
    conn.stream(sql, |_, row| {
        let id = row.first().and_then(Value::as_u64).ok_or("The search rows have no id.")?;
        w.add_document(doc(&f, id, text(&row[1]), text(&row[2]), text(&row[3]))).map_err(err)?;
        docs += 1;
        if last.elapsed().as_millis() >= 500 {
            last = Instant::now();
            emit(json!({ "topic": "dir.index.progress", "path": path.display().to_string(), "docs": docs }));
        }
        Ok(())
    })?;
    let mut w = w;
    w.commit().map_err(err)?;
    w.wait_merging_threads().map_err(err)?;
    Ok(json!({ "docs": docs }))
}

fn update(p: &Value) -> Result<Value, String> {
    let path = PathBuf::from(s(p, "path")?);
    let o = open(&path)?;
    let _turn = o.writing.lock().unwrap();
    let mut w = writer(&o.index, 1, 64 << 20)?;
    let f = &o.fields;
    let mut removed = 0u64;
    for id in ids(p) {
        w.delete_term(Term::from_field_u64(f.id, id));
        removed += 1;
    }
    let mut added = 0u64;
    if let Some(sql) = p.get("sql").and_then(Value::as_str) {
        let (_db, conn) = host().private(s(p, "db")?)?;
        conn.stream(sql, |names, row| {
            let get = |k: &str| names.iter().position(|n| n == k).map(|i| &row[i]);
            let id = get("id").and_then(Value::as_u64).ok_or("The search rows have no id.")?;
            w.delete_term(Term::from_field_u64(f.id, id));
            if get("deleted").and_then(Value::as_bool) != Some(true) {
                let t = |k: &str| get(k).map(text).unwrap_or("");
                w.add_document(doc(f, id, t("kn"), t("kt"), t("kc"))).map_err(err)?;
                added += 1;
            }
            Ok(())
        })?;
    }
    w.commit().map_err(err)?;
    w.wait_merging_threads().map_err(err)?;
    o.reader.reload().map_err(err)?;
    Ok(json!({ "added": added, "removed": removed }))
}

fn erase(p: &Value) -> Result<Value, String> {
    let path = PathBuf::from(s(p, "path")?);
    let o = open(&path)?;
    let _turn = o.writing.lock().unwrap();
    let mut w = writer(&o.index, 1, 32 << 20)?;
    let list = ids(p);
    for id in &list {
        w.delete_term(Term::from_field_u64(o.fields.id, *id));
    }
    w.commit().map_err(err)?;
    // A merge rewrites the segments without the erased people, so their words don't stay in the files.
    let segments = o.index.searchable_segment_ids().map_err(err)?;
    if !segments.is_empty() {
        w.merge(&segments).wait().map_err(err)?;
    }
    w.wait_merging_threads().map_err(err)?;
    o.reader.reload().map_err(err)?;
    Ok(json!({ "removed": list.len() }))
}

/// Every id a query matches, read from the id column (no scoring).
struct Ids;
struct SegmentIds {
    col: tantivy::columnar::Column<u64>,
    out: Vec<u64>,
}

impl Collector for Ids {
    type Fruit = Vec<u64>;
    type Child = SegmentIds;
    fn for_segment(&self, _: SegmentOrdinal, segment: &SegmentReader) -> tantivy::Result<SegmentIds> {
        Ok(SegmentIds { col: segment.fast_fields().u64("id")?, out: Vec::new() })
    }
    fn requires_scoring(&self) -> bool {
        false
    }
    fn merge_fruits(&self, parts: Vec<Vec<u64>>) -> tantivy::Result<Vec<u64>> {
        Ok(parts.concat())
    }
}

impl SegmentCollector for SegmentIds {
    type Fruit = Vec<u64>;
    fn collect(&mut self, doc: DocId, _: Score) {
        if let Some(id) = self.col.first(doc) {
            self.out.push(id);
        }
    }
    fn harvest(self) -> Vec<u64> {
        self.out
    }
}

/// One keyword: a word of the name, title or company starting with it, or a whole first-name word among `exact`
/// (its nicknames). Words outside a-z and 0-9 can't be in the index, as they couldn't match the SQL either.
fn word_query(f: &Fields, prefix: &str, exact: &[String]) -> Result<Box<dyn Query>, String> {
    let mut any: Vec<(Occur, Box<dyn Query>)> = Vec::new();
    let pattern = format!("{}.*", regex::escape(prefix));
    for field in [f.n, f.t, f.c] {
        any.push((Occur::Should, Box::new(RegexQuery::from_pattern(&pattern, field).map_err(err)?)));
    }
    for e in exact {
        any.push((Occur::Should, Box::new(TermQuery::new(Term::from_field_text(f.n, e), IndexRecordOption::Basic))));
    }
    Ok(Box::new(BooleanQuery::new(any)))
}

fn matching(p: &Value) -> Result<Value, String> {
    let path = PathBuf::from(s(p, "path")?);
    let table = s(p, "table")?;
    if table.is_empty() || !table.chars().all(|c| c.is_ascii_alphanumeric() || c == '_') {
        return Err("Bad table name.".into());
    }
    let o = open(&path)?;
    let f = &o.fields;
    let mut all: Vec<(Occur, Box<dyn Query>)> = Vec::new();
    for w in p.get("words").and_then(Value::as_array).into_iter().flatten() {
        let prefix = w.get("prefix").and_then(Value::as_str).unwrap_or("");
        if prefix.is_empty() {
            continue;
        }
        let exact: Vec<String> = w.get("exact").and_then(Value::as_array).map(|a| a.iter().filter_map(|x| x.as_str().map(str::to_string)).collect()).unwrap_or_default();
        all.push((Occur::Must, word_query(f, prefix, &exact)?));
    }
    let found = if all.is_empty() { Vec::new() } else { o.reader.searcher().search(&BooleanQuery::new(all), &Ids).map_err(err)? };
    let n = found.len();
    host().slot(s(p, "conn")?)?.with(|c| {
        c.run(&format!("create or replace temp table {table} (id bigint)"))?;
        c.append(table, found.into_iter().map(|id| vec![Cell::BigInt(id as i64)]))?;
        Ok(())
    })?;
    Ok(json!({ "count": n }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn build_resources_follow_the_engine_within_bounds() {
        let cores = std::thread::available_parallelism().map(|n| n.get()).unwrap_or(4);
        assert_eq!(build_resources(&json!({})), (cores.clamp(1, 4), 256 << 20));
        // Boosted: 8 threads, 512 MB.
        assert_eq!(build_resources(&json!({ "threads": 8, "memory": 512u64 << 20 })), (8, 512 << 20));
        // Never above 8 threads or 1 GB; never under 32 MB a thread.
        assert_eq!(build_resources(&json!({ "threads": 64, "memory": 8u64 << 30 })), (8, 1 << 30));
        assert_eq!(build_resources(&json!({ "threads": 8, "memory": 1 })), (8, 8 * (32 << 20)));
        assert_eq!(build_resources(&json!({ "threads": 0 })), (1, 256 << 20));
    }

    #[test]
    fn builds_matches_updates_and_erases() {
        let dir = std::env::temp_dir().join(format!("climbos-text-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let h = host();
        h.open("ti", vec![("threads".into(), "2".into())]).unwrap();
        let (_db, c) = h.private("ti").unwrap();
        c.run(
            "create table rows as select * from (values
               (1, ' robert smith ', ' vp sales ', ' acme ', false),
               (2, ' mary jones ', ' founder ', ' acme labs ', false),
               (3, ' bob lee ', ' engineer ', ' globex ', false)) t(id, kn, kt, kc, deleted)",
        )
        .unwrap();
        let emit: crate::Emit = Arc::new(|_| {});
        let path = dir.join("text").display().to_string();
        let built = handle("index.build", &json!({ "db": "ti", "sql": "select id, kn, kt, kc from rows", "path": path }), &emit).unwrap();
        assert_eq!(built["docs"], json!(3));
        h.connect("ti", "ti:c1").unwrap();
        let ids = |words: Value| -> Vec<i64> {
            handle("index.match", &json!({ "conn": "ti:c1", "path": path, "table": "kw", "words": words }), &emit).unwrap();
            h.slot("ti:c1").unwrap().with(|c| c.read("select id from kw order by id", &[])).unwrap().rows.iter().map(|r| r[0].as_i64().unwrap()).collect()
        };
        assert_eq!(ids(json!([{ "prefix": "ac" }])), vec![1, 2]);
        assert_eq!(ids(json!([{ "prefix": "ac" }, { "prefix": "lab" }])), vec![2]);
        assert_eq!(ids(json!([{ "prefix": "bob", "exact": ["robert"] }])), vec![1, 3]);
        assert_eq!(ids(json!([{ "prefix": "sa" }])), vec![1]);
        // An edit: Mary moves company; Bob is no longer visible.
        c.run("create table ch as select 2 as id, ' mary jones ' as kn, ' founder ' as kt, ' initech ' as kc, false as deleted union all select 3, null, null, null, true").unwrap();
        handle("index.update", &json!({ "db": "ti", "path": path, "sql": "select * from ch" }), &emit).unwrap();
        assert_eq!(ids(json!([{ "prefix": "ac" }])), vec![1]);
        assert_eq!(ids(json!([{ "prefix": "init" }])), vec![2]);
        assert_eq!(ids(json!([{ "prefix": "bob" }])), Vec::<i64>::new());
        handle("index.erase", &json!({ "path": path, "ids": [1] }), &emit).unwrap();
        assert_eq!(ids(json!([{ "prefix": "robert" }])), Vec::<i64>::new());
        h.close("ti:c1");
        h.exit("ti");
        forget(Path::new(&path));
        let _ = std::fs::remove_dir_all(&dir);
    }
}
