//! Read-only timing of Directory people search on a real Directory folder (the owner's 137M people, 2026-12-06).
//!
//!   REAL_DIR="<data>/directory" OUT=<scratch folder outside REAL_DIR> [THREADS=4] [MEM=6GB] [REPS=3] [PAUSE_MS=1500]
//!   [ONLY=name,name] [LAYOUT=1] [EXPLAIN=1] [AFTER=1 [COMPACT=1]]
//!   cargo test --release -p climbos-directory --test real_search_bench -- --ignored --nocapture
//!
//! It never writes to REAL_DIR: DuckDB runs in memory (spill folder under OUT) and only reads the Parquet files with
//! read_parquet(); the keyword index opens through a read-only Tantivy directory (no lock files, writes refused).
//! The SQL mirrors the app's at native/1.5 495718c8: searchtable.rs sql()/sample_sql(), search.rs search_base(),
//! page_in(), page_phones(), page_others(), linkedin_review.rs page_extras(), store.rs visible_sql(),
//! search_counts.rs batches()/scan_sql() and search.rs count_all() (big Mac: facets from the 1% sample, the exact
//! total alone with a 2 s deadline). Not covered: the Postgres calls (workspace check, suppression, contacts, held
//! leads), the companies lookup of the page and overlay_pending_rows. Prints counts, timings and query plans only
//! (keyword literals in plans are replaced by <w1>, <w2>...), never a person's data.

use std::collections::HashMap;
use std::io::Write as _;
use std::path::{Path, PathBuf};
use std::sync::{Arc, OnceLock};
use std::time::{Duration, Instant};

use climbos_directory::local::names_data::{NICK_KEYS_SQL, NICK_VALUES_SQL};
use climbos_directory::local::searchtable::SEARCH_COLUMNS;
use climbos_directory::local::sql::{latest_per_key, lit};
use climbos_directory::local::store::people_column_list;
use duckdb::{Config, Connection};
use serde_json::Value;
use tantivy::collector::{Collector, SegmentCollector};
use tantivy::directory::error::{DeleteError, LockError, OpenReadError, OpenWriteError};
use tantivy::directory::{Directory, DirectoryLock, FileHandle, Lock, MmapDirectory, WatchCallback, WatchHandle, WritePtr};
use tantivy::query::{BooleanQuery, Occur, Query, RegexQuery, TermQuery};
use tantivy::schema::{Field, IndexRecordOption};
use tantivy::{DocId, Index, IndexReader, ReloadPolicy, Score, SegmentOrdinal, SegmentReader, Term};

// ------------------------------------------------------------------------------------------------ read-only index

/// MmapDirectory with every write refused and no lock files (the running app owns the index).
#[derive(Clone, Debug)]
struct ReadOnly(MmapDirectory);

fn refused() -> std::io::Error {
    std::io::Error::new(std::io::ErrorKind::PermissionDenied, "read-only bench")
}

impl Directory for ReadOnly {
    fn get_file_handle(&self, path: &Path) -> Result<Arc<dyn FileHandle>, OpenReadError> {
        self.0.get_file_handle(path)
    }
    fn delete(&self, path: &Path) -> Result<(), DeleteError> {
        Err(DeleteError::IoError { io_error: Arc::new(refused()), filepath: path.to_path_buf() })
    }
    fn exists(&self, path: &Path) -> Result<bool, OpenReadError> {
        self.0.exists(path)
    }
    fn open_write(&self, path: &Path) -> Result<WritePtr, OpenWriteError> {
        Err(OpenWriteError::IoError { io_error: Arc::new(refused()), filepath: path.to_path_buf() })
    }
    fn atomic_read(&self, path: &Path) -> Result<Vec<u8>, OpenReadError> {
        self.0.atomic_read(path)
    }
    fn atomic_write(&self, _: &Path, _: &[u8]) -> std::io::Result<()> {
        Err(refused())
    }
    fn sync_directory(&self) -> std::io::Result<()> {
        Ok(())
    }
    fn acquire_lock(&self, _: &Lock) -> Result<DirectoryLock, LockError> {
        Ok(DirectoryLock::from(Box::new(())))
    }
    fn watch(&self, _: WatchCallback) -> tantivy::Result<WatchHandle> {
        Ok(WatchHandle::empty())
    }
}

struct Text {
    reader: IndexReader,
    n: Field,
    t: Field,
    c: Field,
}

fn open_text(path: &Path) -> Text {
    let index = Index::open(ReadOnly(MmapDirectory::open(path).unwrap())).unwrap();
    let s = index.schema();
    let reader = index.reader_builder().reload_policy(ReloadPolicy::Manual).try_into().unwrap();
    Text { reader, n: s.get_field("n").unwrap(), t: s.get_field("t").unwrap(), c: s.get_field("c").unwrap() }
}

/// text_index.rs Ids: every matching id from the id column.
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

/// search_filters.rs sql_lists()/name_variants() (for ascii-lowercase words, as the bench uses).
fn sql_lists(src: &str) -> Vec<Vec<String>> {
    let mut out: Vec<Vec<String>> = vec![];
    let mut cur: Vec<String> = vec![];
    let (mut depth, mut in_str, mut word) = (0, false, String::new());
    let mut chars = src.chars().peekable();
    while let Some(c) = chars.next() {
        if in_str {
            if c == '\'' {
                if chars.peek() == Some(&'\'') {
                    word.push('\'');
                    chars.next();
                } else {
                    in_str = false;
                    cur.push(std::mem::take(&mut word));
                }
            } else {
                word.push(c);
            }
            continue;
        }
        match c {
            '\'' => in_str = true,
            '[' => depth += 1,
            ']' => {
                depth -= 1;
                if depth <= 1 {
                    out.push(std::mem::take(&mut cur));
                }
            }
            _ => {}
        }
    }
    out
}

fn name_variants(w: &str) -> Vec<String> {
    static MAP: OnceLock<HashMap<String, Vec<String>>> = OnceLock::new();
    let map = MAP.get_or_init(|| {
        let keys = sql_lists(NICK_KEYS_SQL).into_iter().next().unwrap_or_default();
        keys.into_iter().zip(sql_lists(NICK_VALUES_SQL)).collect()
    });
    map.get(w).cloned().unwrap_or_else(|| vec![w.to_string()])
}

/// compile_filters(): each keyword a prefix, letters-only ones with their nicknames as exact first-name words.
fn word_queries(words: &[String]) -> Vec<(String, Vec<String>)> {
    words
        .iter()
        .map(|w| {
            let alts = if w.chars().count() >= 2 && w.chars().all(char::is_alphabetic) { name_variants(w).into_iter().filter(|v| v != w).collect() } else { vec![] };
            (w.clone(), alts)
        })
        .collect()
}

/// text_index.rs matching(): the ids of people with a word starting with every keyword.
fn match_ids(t: &Text, words: &[String]) -> Vec<u64> {
    let mut all: Vec<(Occur, Box<dyn Query>)> = vec![];
    for (prefix, exact) in word_queries(words) {
        let pattern = format!("{}.*", regex_escape(&prefix));
        let mut any: Vec<(Occur, Box<dyn Query>)> = vec![];
        for f in [t.n, t.t, t.c] {
            any.push((Occur::Should, Box::new(RegexQuery::from_pattern(&pattern, f).unwrap())));
        }
        for e in exact {
            any.push((Occur::Should, Box::new(TermQuery::new(Term::from_field_text(t.n, &e), IndexRecordOption::Basic))));
        }
        all.push((Occur::Must, Box::new(BooleanQuery::new(any))));
    }
    t.reader.searcher().search(&BooleanQuery::new(all), &Ids).unwrap()
}

fn regex_escape(s: &str) -> String {
    s.chars().flat_map(|c| if c.is_ascii_alphanumeric() { vec![c] } else { vec!['\\', c] }).collect()
}

// ------------------------------------------------------------------------------------------------ the app's SQL

struct Real {
    root: PathBuf,
    search: Value,
    people: Value,
    flags: Option<PathBuf>,
}

fn list(files: &[String]) -> String {
    format!("[{}]", files.iter().map(|f| lit(f)).collect::<Vec<_>>().join(", "))
}

fn s(p: &Path) -> String {
    p.to_string_lossy().into_owned()
}

/// The schema stub of `name` under <root>/.schema/part=none (name-<10 hex>.parquet).
fn stub(root: &Path, name: &str) -> Option<String> {
    let dir = root.join(".schema").join("part=none");
    std::fs::read_dir(&dir).ok()?.flatten().map(|e| e.path()).find(|p| {
        let f = p.file_name().unwrap().to_string_lossy().into_owned();
        f.strip_prefix(&format!("{name}-")).and_then(|r| r.strip_suffix(".parquet")).is_some_and(|h| h.len() == 10 && h.chars().all(|c| c.is_ascii_hexdigit()))
    }).map(|p| s(&p))
}

fn strs(v: &Value) -> Vec<String> {
    v.as_array().map(|a| a.iter().filter_map(|x| x.as_str().map(str::to_string)).collect()).unwrap_or_default()
}

impl Real {
    fn open(root: &Path) -> Real {
        let read = |p: PathBuf| serde_json::from_str::<Value>(&std::fs::read_to_string(p).unwrap()).unwrap();
        let ai = root.join("aiclean").join("manifest.json");
        let flags = ai.exists().then(|| read(ai.clone())).and_then(|m| m["files"]["flags"].as_str().map(|f| root.join("aiclean").join(f)));
        Real { root: root.into(), search: read(root.join("search").join("manifest.json")), people: read(root.join("manifest.json")), flags }
    }
    fn sroot(&self) -> PathBuf {
        self.root.join("search")
    }
    fn base(&self) -> String {
        self.search["base"].as_str().unwrap().to_string()
    }
    fn rows_glob(&self) -> String {
        s(&self.sroot().join(self.base()).join("rows").join("**").join("*.parquet"))
    }
    fn sample_file(&self) -> String {
        s(&self.sroot().join(self.base()).join("sample.parquet"))
    }
    fn text_path(&self) -> PathBuf {
        self.sroot().join(self.search["text"].as_str().unwrap())
    }
    fn people_glob(&self) -> String {
        s(&self.root.join(self.people["people"].as_str().unwrap()).join("**").join("*.parquet"))
    }

    /// searchtable.rs sql().
    fn search_sql(&self) -> String {
        let cols = SEARCH_COLUMNS.join(", ");
        let mut files = vec![self.rows_glob()];
        files.extend(stub(&self.sroot(), "search"));
        let base = format!("(select {cols}, part from read_parquet({}, hive_partitioning = true, union_by_name = true))", list(&files));
        let delta = strs(&self.search["delta"]);
        if delta.is_empty() {
            return base;
        }
        let mut d: Vec<String> = delta.iter().map(|f| s(&self.sroot().join(f))).collect();
        d.extend(stub(&self.sroot(), "search-delta"));
        let delta = latest_per_key(&format!("read_parquet({}, union_by_name = true, hive_partitioning = false)", list(&d)), "id");
        format!(
            "(select * from {base} b anti join {delta} x on x.id = b.id
      union all by name select {cols}, coalesce(country, 'none') as part from {delta} d where not d.deleted)"
        )
    }

    /// searchtable.rs sample_sql().
    fn sample_sql(&self) -> String {
        let mut files = vec![self.sample_file()];
        files.extend(stub(&self.sroot(), "search"));
        format!("(select {}, coalesce(country, 'none') as part from read_parquet({}, union_by_name = true, hive_partitioning = false))", SEARCH_COLUMNS.join(", "), list(&files))
    }

    /// search.rs search_base() with the table ready (and the AI clean-up's flags left out).
    fn search_base(&self, words: &[String], sample: bool) -> String {
        let score = if words.is_empty() {
            "0".to_string()
        } else {
            words
                .iter()
                .map(|w| {
                    let l = lit(&format!(" {w}"));
                    format!("(case when contains(kn, {l}) then 3 else 0 end + case when contains(kt, {l}) then 2 else 0 end + case when contains(kc, {l}) then 1 else 0 end)")
                })
                .collect::<Vec<_>>()
                .join(" + ")
        };
        let rel = if sample { self.sample_sql() } else { self.search_sql() };
        let hide = self.flags.as_ref().map(|f| format!("where id not in (select id from (select * from read_parquet({})))", lit(&s(f)))).unwrap_or_default();
        format!("(select *, {score} as score from {rel} {hide})")
    }

    /// store.rs visible_sql() (no erasures pending in the bench's manifest check).
    fn people_sql(&self) -> String {
        assert!(strs(&self.people["pending_erase"]).is_empty() && self.people["pending_erase_ids"].as_array().is_none_or(|a| a.is_empty()));
        let cols = people_column_list();
        let mut files = vec![self.people_glob()];
        files.extend(stub(&self.root, "people"));
        let base = format!("(select {cols} from read_parquet({}, hive_partitioning = false, union_by_name = true))", list(&files));
        let delta = strs(&self.people["delta"]);
        if delta.is_empty() {
            return base;
        }
        let mut d: Vec<String> = delta.iter().map(|f| s(&self.root.join(f))).collect();
        d.extend(stub(&self.root, "people-delta"));
        let delta = latest_per_key(&format!("read_parquet({}, union_by_name = true, hive_partitioning = false)", list(&d)), "id");
        format!("(select {cols} from {base} b anti join {delta} x on x.id = b.id\n      union all by name select {cols} from {delta} d where not d.deleted)")
    }
}

// ------------------------------------------------------------------------------------------------ cases

#[derive(Clone)]
struct Cond {
    group: &'static str,
    sql: String,
}

#[derive(Clone)]
struct Case {
    name: String,
    words: Vec<String>,
    conds: Vec<Cond>,
    sort: &'static str,
    dir: &'static str,
    facets: Vec<String>,
}

fn case(name: &str, words: &[&str], conds: &[(&'static str, &str)], extra_facets: &[&str]) -> Case {
    let mut facets: Vec<String> = vec!["seniority".into()];
    facets.extend(extra_facets.iter().map(|f| f.to_string()));
    let mut conds: Vec<Cond> = conds.iter().map(|(g, q)| Cond { group: g, sql: q.to_string() }).collect();
    if !words.is_empty() {
        conds.insert(0, Cond { group: "other", sql: "id in (select id from kw_hits)".into() });
    }
    Case { name: name.into(), words: words.iter().map(|w| w.to_string()).collect(), conds, sort: "score", dir: "desc", facets }
}

fn cases(name_words: Option<Vec<String>>) -> Vec<Case> {
    let us = "part in ('US') and country in ('US')";
    let mut v = vec![
        case("no filter (opening screen)", &[], &[], &[]),
        case("box: marketing", &["marketing"], &[], &[]),
        case("box: sales director", &["sales", "director"], &[], &[]),
        case("job title filter: marketing", &[], &[("other", "contains(lower(title), 'marketing')")], &[]),
        case("country US", &[], &[("country", us)], &["country", "state"]),
        case("seniority director", &[], &[("seniority", "lower(seniority) in ('director')")], &[]),
        case("can reach (email+phone+linkedin)", &[], &[("other", "email is not null"), ("other", "has_phone"), ("other", "linkedin_url is not null")], &["email_class", "email_status"]),
        case("US + director + title marketing", &[], &[("other", "contains(lower(title), 'marketing')"), ("seniority", "lower(seniority) in ('director')"), ("country", us)], &["country", "state"]),
        case("company name: consulting", &[], &[("other", "contains(lower(company_name), 'consulting')")], &[]),
        case("industry: software", &[], &[("industry", "contains(lower(industry), 'software')")], &["industry"]),
        case("box: first name john", &["john"], &[], &[]),
        case("box: last name smith", &["smith"], &[], &[]),
    ];
    let mut by_name = case("US, sort by name", &[], &[("country", us)], &["country", "state"]);
    by_name.sort = "coalesce(lower(full_name), '')";
    by_name.dir = "asc";
    v.push(by_name);
    if let Some(w) = name_words {
        let refs: Vec<&str> = w.iter().map(String::as_str).collect();
        v.push(case("box: full name, 1 match", &refs, &[], &[]));
    }
    v
}

// ------------------------------------------------------------------------------------------------ running

struct Env {
    out: PathBuf,
    threads: i64,
    mem: String,
    pause: Duration,
    log: std::sync::Mutex<std::fs::File>,
}

impl Env {
    fn say(&self, line: &str) {
        eprintln!("{line}");
        let mut f = self.log.lock().unwrap();
        let _ = writeln!(f, "{line}");
    }
    fn db(&self) -> Connection {
        let spill = self.out.join("spill");
        std::fs::create_dir_all(&spill).unwrap();
        let cfg = Config::default()
            .threads(self.threads)
            .unwrap()
            .max_memory(&self.mem)
            .unwrap()
            .with("temp_directory", s(&spill))
            .unwrap()
            .with("autoinstall_known_extensions", "false")
            .unwrap()
            .with("autoload_known_extensions", "true")
            .unwrap();
        let c = Connection::open_in_memory_with_flags(cfg).unwrap();
        c.execute_batch("set enable_progress_bar = false").unwrap();
        c
    }
    fn pause(&self) {
        std::thread::sleep(self.pause);
    }
}

fn ms(t: Instant) -> f64 {
    t.elapsed().as_secs_f64() * 1000.0
}

/// Rows of a query: (row count, first column as i64 where it is one, has_phone flags when `phone_col`).
fn run(c: &Connection, sql: &str) -> (usize, Vec<i64>, Vec<bool>) {
    let mut st = c.prepare(sql).unwrap_or_else(|e| panic!("{e}\n{}", &sql[..sql.len().min(400)]));
    let mut rows = st.query([]).unwrap();
    let ncol = rows.as_ref().map(|x| x.column_count()).unwrap_or(0);
    let (mut n, mut ids, mut phones) = (0, vec![], vec![]);
    while let Some(r) = rows.next().unwrap() {
        n += 1;
        if let Ok(id) = r.get::<_, i64>(0) {
            ids.push(id);
        }
        if ncol > 13 {
            phones.push(r.get::<_, Option<bool>>(13).ok().flatten().unwrap_or(false));
        }
    }
    (n, ids, phones)
}

fn scalar(c: &Connection, sql: &str) -> i64 {
    c.query_row(sql, [], |r| r.get::<_, i64>(0)).unwrap_or_else(|e| panic!("{e}\n{sql}"))
}

/// match_words(): the index's hits copied into temp table kw_hits on this connection. (ms in the index, ms copying, hits)
fn kw(c: &Connection, t: &Text, words: &[String]) -> (f64, f64, usize) {
    if words.is_empty() {
        return (0.0, 0.0, 0);
    }
    let t0 = Instant::now();
    let ids = match_ids(t, words);
    let a = ms(t0);
    let t1 = Instant::now();
    c.execute_batch("create or replace temp table kw_hits (id bigint)").unwrap();
    let mut app = c.appender("kw_hits").unwrap();
    for id in &ids {
        app.append_row([*id as i64]).unwrap();
    }
    app.flush().unwrap();
    drop(app);
    (a, ms(t1), ids.len())
}

fn page_sql(r: &Real, k: &Case) -> String {
    let base = r.search_base(&k.words, false);
    let wh: String = k.conds.iter().map(|x| format!(" and ({})", x.sql)).collect();
    format!(
        "select id, full_name, title, seniority, department, linkedin_url, city, state, country, email, email_domain, email_status, email_class, has_phone,
               company_name, company_domain, sources, updated_at, job_start_date, {} as _s
             from {base} where true {wh}
             order by {} {}, id limit 75",
        k.sort, k.sort, k.dir
    )
}

fn extras_sql(r: &Real, ids: &[i64], with_phone: &[i64]) -> Vec<(&'static str, String)> {
    let people = r.people_sql();
    let l = |v: &[i64]| v.iter().map(i64::to_string).collect::<Vec<_>>().join(", ");
    let mut out = vec![];
    if !with_phone.is_empty() {
        out.push(("phones", format!("select id, phone from {people} where id in ({}) and phone is not null", l(with_phone))));
    }
    out.push(("others", format!("select id, other_emails, other_phones, emails from {people} where id in ({}) and (other_emails is not null or other_phones is not null)", l(ids))));
    out.push(("extras", format!("select id, coalesce(prov.email_status, src_tok) as tok, email, linkedin_url from {people} where id in ({})", l(ids))));
    out
}

struct PageTime {
    cpu_s: f64,
    index_ms: f64,
    copy_ms: f64,
    hits: usize,
    query_ms: f64,
    extras_ms: Vec<(&'static str, f64)>,
    total_ms: f64,
    rows: usize,
}

/// page_part(): the page query (with the keyword match), then phones, other emails and extras for its people.
fn page(env: &Env, c: &Connection, t: &Text, r: &Real, k: &Case) -> PageTime {
    let t0 = Instant::now();
    let c0 = cpu();
    let (index_ms, copy_ms, hits) = kw(c, t, &k.words);
    let t1 = Instant::now();
    let (rows, ids, phones) = run(c, &page_sql(r, k));
    let query_ms = ms(t1);
    let ids: Vec<i64> = ids.into_iter().take(25).collect();
    let with_phone: Vec<i64> = ids.iter().zip(phones.iter()).filter(|(_, p)| **p).map(|(i, _)| *i).collect();
    let mut extras_ms = vec![];
    if !ids.is_empty() {
        for (name, sql) in extras_sql(r, &ids, &with_phone) {
            let t2 = Instant::now();
            run(c, &sql);
            extras_ms.push((name, ms(t2)));
        }
    }
    let _ = env;
    PageTime { cpu_s: cpu() - c0, index_ms, copy_ms, hits, query_ms, extras_ms, total_ms: ms(t0), rows }
}

/// search_counts.rs batches(): facets grouped by the conditions they keep; then count_all()'s add_total(sample).
fn batches(conds: &[Cond], facets: &[String]) -> Vec<(Vec<usize>, Vec<String>, bool)> {
    let mut by: std::collections::BTreeMap<Vec<usize>, Vec<String>> = Default::default();
    for f in facets {
        let keep: Vec<usize> = conds.iter().enumerate().filter(|(_, c)| c.group != f.as_str()).map(|(i, _)| i).collect();
        by.entry(keep).or_default().push(f.clone());
    }
    let all: Vec<usize> = (0..conds.len()).collect();
    let mut out: Vec<(Vec<usize>, Vec<String>, bool)> = by.into_iter().map(|(k, f)| (k, f, false)).collect();
    if let Some(b) = out.iter_mut().find(|b| b.0 == all) {
        b.2 = true;
    } else {
        out.push((all, vec![], true));
    }
    out
}

/// search_counts.rs scan_sql() for plain facets (no technologies, no time in role).
fn scan_sql(base: &str, wh: &str, facets: &[String], total: bool) -> String {
    let mut cols: Vec<String> = vec![];
    let mut sets: Vec<String> = vec![];
    let mut which: Vec<String> = vec![];
    let mut vals: Vec<String> = vec![];
    for f in facets {
        let col = format!("f_{f}");
        cols.push(format!("({f}) as {col}"));
        vals.push(format!("when grouping({col}) = 0 then {col}::varchar"));
        sets.push(format!("({col})"));
        which.push(format!("when grouping({col}) = 0 then '{f}'"));
    }
    if total {
        sets.push("()".into());
    }
    if cols.is_empty() {
        cols.push("1 as f_none".into());
    }
    let which = if which.is_empty() { "''".to_string() } else { format!("case {} else '' end", which.join(" ")) };
    let v = if vals.is_empty() { "null::varchar".to_string() } else { format!("case {} end", vals.join(" ")) };
    format!(
        "with g as materialized (
           select {which} as f, {v} as v, null::varchar[] as lv, null::integer as m, count(*) as n
           from (select {} from {base} where true{wh})
           group by grouping sets ({})
         )
         select f, v, n from (
           select f, v, n, row_number() over (partition by f order by n desc, v) as rn from (
             select f, v, n from g where f not in ('', 'technologies', 'time_in_role')
             union all
             select 'technologies' as f, t as v, sum(n)::bigint as n from (select unnest(lv) as t, n from g where f = 'technologies') group by t
           ) where v is not null and v <> ''
         ) where rn <= 30
         union all
         select f, m::varchar as v, n from g where f = 'time_in_role'
         union all
         select f, null::varchar as v, n from g where f = ''",
        cols.join(", "),
        sets.join(", ")
    )
}

fn exact_sql(r: &Real, k: &Case) -> String {
    format!("select count(*) as n from {} where true{}", r.search_base(&k.words, false), k.conds.iter().map(|x| format!(" and ({})", x.sql)).collect::<String>())
}

struct CountTime {
    cpu_s: f64,
    wall_ms: f64,
    exact_ms: f64,
    exact_n: i64,
    sample_ms: f64,
    sample_hits: i64,
    scans: usize,
    app_ms: f64,
}

/// count_all() on a big Mac: every facet batch on the 1% sample (scaled), the sample's total with them, and the exact
/// total alone, all at once, each on its own connection with its own keyword match. The app stops the exact count at
/// 2 s and shows the sample's estimate when the sample has 400+ hits; else it counts exactly again without a deadline.
fn counts(c: &Connection, t: &Text, r: &Real, k: &Case) -> CountTime {
    let t0 = Instant::now();
    let c0 = cpu();
    let jobs = batches(&k.conds, &k.facets);
    let n_scans = jobs.len();
    let (exact, scans) = std::thread::scope(|sc| {
        let ex = {
            let c2 = c.try_clone().unwrap();
            sc.spawn(move || {
                let t1 = Instant::now();
                kw(&c2, t, &k.words);
                let n = scalar(&c2, &exact_sql(r, k));
                (ms(t1), n)
            })
        };
        let hs: Vec<_> = jobs
            .iter()
            .map(|(keep, facets, total)| {
                let c2 = c.try_clone().unwrap();
                let wh: String = keep.iter().map(|i| format!(" and ({})", k.conds[*i].sql)).collect();
                let sql = scan_sql(&r.search_base(&k.words, true), &wh, facets, *total);
                sc.spawn(move || {
                    let t1 = Instant::now();
                    kw(&c2, t, &k.words);
                    let mut st = c2.prepare(&sql).unwrap();
                    let mut rows = st.query([]).unwrap();
                    let mut tot = -1;
                    while let Some(row) = rows.next().unwrap() {
                        let f: String = row.get(0).unwrap();
                        if f.is_empty() {
                            tot = row.get::<_, i64>(2).unwrap();
                        }
                    }
                    (ms(t1), tot)
                })
            })
            .collect();
        let ex = ex.join().unwrap();
        let sc_: Vec<(f64, i64)> = hs.into_iter().map(|h| h.join().unwrap()).collect();
        (ex, sc_)
    });
    let sample_ms = scans.iter().map(|x| x.0).fold(0.0, f64::max);
    let sample_hits = scans.iter().map(|x| x.1).max().unwrap_or(-1);
    let app_ms = if exact.0 <= 2000.0 {
        exact.0.max(sample_ms)
    } else if sample_hits >= 400 {
        2000f64.max(sample_ms)
    } else {
        2000.0 + exact.0
    };
    CountTime { cpu_s: cpu() - c0, wall_ms: ms(t0), exact_ms: exact.0, exact_n: exact.1, sample_ms, sample_hits, scans: n_scans, app_ms }
}

fn median(mut v: Vec<f64>) -> f64 {
    v.sort_by(f64::total_cmp);
    v[v.len() / 2]
}

fn redact(text: &str, words: &[String]) -> String {
    let mut t = text.to_string();
    for (i, w) in words.iter().enumerate() {
        t = t.replace(w.as_str(), &format!("<w{}>", i + 1));
    }
    t
}

fn explain(env: &Env, c: &Connection, label: &str, sql: &str, words: &[String]) {
    let file = env.out.join(format!("profile-{}.json", label.replace(|c: char| !c.is_ascii_alphanumeric(), "_")));
    c.execute_batch(&format!("pragma enable_profiling = 'json'; pragma profiling_mode = 'detailed'; set profiling_output = {};", lit(&s(&file)))).unwrap();
    let t0 = Instant::now();
    let c0 = cpu();
    run(c, sql);
    let (wall, cpu_s) = (ms(t0), cpu() - c0);
    c.execute_batch("pragma disable_profiling").unwrap();
    let text = std::fs::read_to_string(&file).unwrap_or_default();
    std::fs::write(&file, redact(&text, words)).unwrap();
    env.say(&format!("   profile [{label}] {wall:.0} ms, {cpu_s:.1} CPU s -> {}", file.display()));
}

/// This process's CPU time (user + system, every thread), in seconds: the work a query did, whatever else the Mac runs.
fn cpu() -> f64 {
    let mut u: libc::rusage = unsafe { std::mem::zeroed() };
    unsafe { libc::getrusage(libc::RUSAGE_SELF, &mut u) };
    let t = |v: libc::timeval| v.tv_sec as f64 + v.tv_usec as f64 / 1e6;
    t(u.ru_utime) + t(u.ru_stime)
}

/// A full name in the sample with exactly one match in the index (never printed: the report calls it <w1> <w2>).
fn one_match_name(c: &Connection, t: &Text, r: &Real) -> Option<Vec<String>> {
    let mut st = c
        .prepare(&format!("select kn from {} where kn is not null and length(kn) between 14 and 30 using sample 3000 rows", r.sample_sql()))
        .unwrap();
    let mut rows = st.query([]).unwrap();
    let mut tried = 0;
    while let Some(row) = rows.next().unwrap() {
        let kn: String = row.get(0).unwrap();
        let w: Vec<String> = kn.split_whitespace().map(str::to_string).collect();
        if w.len() != 2 || w.iter().any(|x| x.len() < 4 || !x.chars().all(|c| c.is_ascii_lowercase())) {
            continue;
        }
        tried += 1;
        if match_ids(t, &w).len() == 1 {
            eprintln!("   (one-match name found after {tried} tries)");
            return Some(w);
        }
        if tried > 400 {
            break;
        }
    }
    None
}

// ------------------------------------------------------------------------------------------------ what-ifs (not the app)

impl Real {
    /// The search rows with the case's conditions applied inside each branch (before the delta anti-join and
    /// before the score), instead of on top of the whole union.
    fn pushed_base(&self, k: &Case) -> String {
        let cols = SEARCH_COLUMNS.join(", ");
        let wh = if k.conds.is_empty() { "true".to_string() } else { k.conds.iter().map(|x| format!("({})", x.sql)).collect::<Vec<_>>().join(" and ") };
        let mut files = vec![self.rows_glob()];
        files.extend(stub(&self.sroot(), "search"));
        let base = format!("(select {cols}, part from read_parquet({}, hive_partitioning = true, union_by_name = true) where {wh})", list(&files));
        let mut d: Vec<String> = strs(&self.search["delta"]).iter().map(|f| s(&self.sroot().join(f))).collect();
        d.extend(stub(&self.sroot(), "search-delta"));
        let delta = latest_per_key(&format!("read_parquet({}, union_by_name = true, hive_partitioning = false)", list(&d)), "id");
        let rel = format!(
            "(select * from {base} b anti join {delta} x on x.id = b.id
              union all by name select * from (select {cols}, coalesce(country, 'none') as part from {delta} d where not d.deleted) where {wh})"
        );
        let score = if k.words.is_empty() {
            "0".to_string()
        } else {
            k.words.iter().map(|w| {
                let l = lit(&format!(" {w}"));
                format!("(case when contains(kn, {l}) then 3 else 0 end + case when contains(kt, {l}) then 2 else 0 end + case when contains(kc, {l}) then 1 else 0 end)")
            }).collect::<Vec<_>>().join(" + ")
        };
        let hide = self.flags.as_ref().map(|f| format!("where id not in (select id from read_parquet({}))", lit(&s(f)))).unwrap_or_default();
        format!("(select *, {score} as score from {rel} {hide})")
    }
}

fn whatifs(env: &Env, t: &Text, r: &Real, name_words: &Option<Vec<String>>) {
    env.say("== what-ifs (same answers, different SQL; not the app's code)");
    let mut ks: Vec<Case> = cases(name_words.clone()).into_iter().filter(|k| ["no filter (opening screen)", "box: marketing", "box: full name, 1 match", "job title filter: marketing", "country US", "box: first name john"].contains(&k.name.as_str())).collect();
    ks.sort_by_key(|k| k.name.clone());
    for k in &ks {
        let c = env.db();
        kw(&c, t, &k.words);
        let app = page_sql(r, k);
        let pushed = format!(
            "select id, full_name, title, seniority, department, linkedin_url, city, state, country, email, email_domain, email_status, email_class, has_phone,
               company_name, company_domain, sources, updated_at, job_start_date, {} as _s from {} order by {} {}, id limit 75",
            k.sort, r.pushed_base(k), k.sort, k.dir
        );
        let top_ids = format!("select id from {} order by {} {}, id limit 75", r.pushed_base(k), k.sort, k.dir);
        let mut line = format!("{}:", k.name);
        let (_, app_ids, _) = run(&c, &app);
        env.pause();
        for (label, sql) in [("app page query", app.clone()), ("conditions pushed into each branch", pushed)] {
            let t0 = Instant::now();
            let c0 = cpu();
            let (n, ids, _) = run(&c, &sql);
            line.push_str(&format!(" {label} {:.0} ms / {:.1} CPU s ({n} rows, same ids: {});", ms(t0), cpu() - c0, app_ids == ids));
            env.pause();
        }
        let t0 = Instant::now();
        let c0 = cpu();
        let (_, ids, _) = run(&c, &top_ids);
        let a = ms(t0);
        let fetch = if ids.is_empty() {
            "select 1 where false".to_string()
        } else {
            format!("select * from {} where id in ({})", r.search_sql(), ids.iter().map(i64::to_string).collect::<Vec<_>>().join(", "))
        };
        let t1 = Instant::now();
        run(&c, &fetch);
        line.push_str(&format!(" pushed + late columns: top ids {a:.0} ms, fetch them by id {:.0} ms ({:.1} CPU s, same ids: {});", ms(t1), cpu() - c0, app_ids == ids));
        env.say(&line);
        env.pause();
    }
    let c = env.db();
    let k = &cases(None)[0];
    let (_, ids, _) = run(&c, &page_sql(r, k));
    let ids: Vec<i64> = ids.into_iter().take(25).collect();
    let sql = &extras_sql(r, &ids, &ids)[1].1;
    let t0 = Instant::now();
    run(&c, sql);
    let a = ms(t0);
    let t1 = Instant::now();
    run(&c, sql);
    let b = ms(t1);
    c.execute_batch("set parquet_metadata_cache = true").unwrap();
    run(&c, sql);
    let t2 = Instant::now();
    run(&c, sql);
    let d = ms(t2);
    let both = format!("select id, phone, other_emails, other_phones, emails, coalesce(prov.email_status, src_tok) as tok, email, linkedin_url from {} where id in ({})", r.people_sql(), ids.iter().map(i64::to_string).collect::<Vec<_>>().join(", "));
    let t3 = Instant::now();
    run(&c, &both);
    let e = ms(t3);
    env.say(&format!("people lookup (25 ids): {a:.0} ms, again {b:.0} ms; with parquet_metadata_cache warm {d:.0} ms; all three lookups as one query (cache on) {e:.0} ms"));
}

// ------------------------------------------------------------------------------------------------ after (dir-speed)

/// The app's SQL after the dir-speed work (search.rs search_base_where()/page_in()/page_people(), searchtable.rs
/// sql_where(), store.rs files_for()/visible_in_sql(), parquet_metadata_cache on). `compact`: the deltas folded into
/// one file each (written under OUT, as compact_deltas() would at the next change batch; REAL_DIR untouched).
struct After {
    search_delta: Option<String>,
    people_delta: Option<String>,
}

impl After {
    fn new(env: &Env, c: &Connection, r: &Real, compact: bool) -> After {
        let read = |root: &Path, key: &Value, stub_name: &str| -> Option<String> {
            let files: Vec<String> = strs(key).iter().map(|f| s(&root.join(f))).collect();
            if files.is_empty() {
                return None;
            }
            let mut all = files.clone();
            all.extend(stub(root, stub_name));
            let rel = format!("read_parquet({}, union_by_name = true, hive_partitioning = false)", list(&all));
            Some(if files.len() == 1 { format!("(select * from {rel})") } else { latest_per_key(&rel, "id") })
        };
        let mut sd = read(&r.sroot(), &r.search["delta"], "search-delta");
        let mut pd = read(&r.root, &r.people["delta"], "people-delta");
        if compact {
            for (name, d) in [("search-delta", &mut sd), ("people-delta", &mut pd)] {
                if let Some(sql) = d.clone() {
                    let out = env.out.join(format!("{name}-compact.parquet"));
                    let t0 = Instant::now();
                    c.execute_batch(&format!("copy (select * from {sql}) to {} (format parquet, compression zstd, row_group_size 100000)", lit(&s(&out)))).unwrap();
                    env.say(&format!("   compacted {name} into one file under OUT in {:.0} ms", ms(t0)));
                    *d = Some(format!("(select * from read_parquet({}))", lit(&s(&out))));
                }
            }
        }
        After { search_delta: sd, people_delta: pd }
    }

    /// search_base_where(): conditions, flags (and erasures, none here) inside both sides of the delta union.
    fn base(&self, r: &Real, words: &[String], conds: &[String]) -> String {
        let cols = SEARCH_COLUMNS.join(", ");
        let mut all: Vec<String> = vec![];
        if let Some(f) = &r.flags {
            all.push(format!("id not in (select id from (select * from read_parquet({})))", lit(&s(f))));
        }
        all.extend(conds.iter().map(|c| format!("({c})")));
        let filter = if all.is_empty() { String::new() } else { format!(" where {}", all.join(" and ")) };
        let mut files = vec![r.rows_glob()];
        files.extend(stub(&r.sroot(), "search"));
        let base = format!("(select {cols}, part from read_parquet({}, hive_partitioning = true, union_by_name = true){filter})", list(&files));
        let rel = match &self.search_delta {
            None => base,
            Some(delta) => format!(
                "(select * from {base} b anti join {delta} x on x.id = b.id
      union all by name select * from (select {cols}, coalesce(country, 'none') as part from {delta} d where not d.deleted){filter})"
            ),
        };
        let score = if words.is_empty() {
            "0".to_string()
        } else {
            words.iter().map(|w| {
                let l = lit(&format!(" {w}"));
                format!("(case when contains(kn, {l}) then 3 else 0 end + case when contains(kt, {l}) then 2 else 0 end + case when contains(kc, {l}) then 1 else 0 end)")
            }).collect::<Vec<_>>().join(" + ")
        };
        format!("(select *, {score} as score from {rel})")
    }

    /// store.rs files_for(): part=<country>/block=<id // 4M> folders (Some), or that block in every country (None).
    fn files_for(r: &Real, people: &[(i64, Option<String>)]) -> Vec<String> {
        let dir = r.root.join(r.people["people"].as_str().unwrap());
        let ls = |d: &Path| -> Vec<String> { std::fs::read_dir(d).map(|x| x.flatten().map(|e| e.file_name().to_string_lossy().into_owned()).collect()).unwrap_or_default() };
        let parts: Vec<String> = ls(&dir).into_iter().filter(|p| p.starts_with("part=")).collect();
        let mut leaves: Vec<PathBuf> = vec![];
        for (id, country) in people {
            let block = format!("block={}", id.div_euclid(4_000_000));
            match country {
                Some(c) => leaves.push(dir.join(format!("part={c}")).join(&block)),
                None => leaves.extend(parts.iter().map(|p| dir.join(p).join(&block))),
            }
        }
        leaves.sort();
        leaves.dedup();
        leaves.iter().flat_map(|l| ls(l).into_iter().filter(|f| f.ends_with(".parquet")).map(move |f| s(&l.join(f)))).collect()
    }

    /// store.rs visible_in_sql() with search.rs PAGE_PEOPLE_COLUMNS.
    fn people_sql(&self, r: &Real, files: &[String], ids: &[i64]) -> String {
        let cols = people_column_list();
        let l = ids.iter().map(i64::to_string).collect::<Vec<_>>().join(", ");
        let mut all = files.to_vec();
        all.extend(stub(&r.root, "people"));
        let base = format!("(select {cols} from read_parquet({}, hive_partitioning = false, union_by_name = true) where id in ({l}))", list(&all));
        let rel = match &self.people_delta {
            None => base,
            Some(d) => format!("(select {cols} from {base} b anti join {d} x on x.id = b.id union all by name select {cols} from {d} d where not d.deleted and d.id in ({l}))"),
        };
        format!("select id, phone, other_emails, other_phones, emails, coalesce(prov.email_status, src_tok) as tok, email, linkedin_url from {rel}")
    }
}

/// Rows of (id, part or country, _s) as (i64, String).
fn id_part(c: &Connection, sql: &str) -> Vec<(i64, Option<String>)> {
    let mut st = c.prepare(sql).unwrap_or_else(|e| panic!("{e}"));
    let mut rows = st.query([]).unwrap();
    let mut out = vec![];
    while let Some(r) = rows.next().unwrap() {
        out.push((r.get::<_, i64>(0).unwrap(), r.get::<_, Option<String>>(1).unwrap()));
    }
    out
}

fn after_bench(env: &Env, t: &Text, r: &Real, name_words: &Option<Vec<String>>, only: &Option<Vec<String>>, reps: usize) {
    let compact = std::env::var("COMPACT").is_ok();
    let c0 = env.db();
    let a = After::new(env, &c0, r, compact);
    drop(c0);
    env.say(&format!("== after (dir-speed SQL, metadata cache on{}): case | page ms (ids / columns / people) | people files read | CPU s | same ids as before | exact count ms", if compact { ", deltas compacted" } else { "" }));
    for k in cases(name_words.clone()) {
        if only.as_ref().is_some_and(|o| !o.iter().any(|x| k.name.contains(x.as_str()))) {
            continue;
        }
        let c = env.db();
        c.execute_batch("set parquet_metadata_cache = true").unwrap();
        let conds: Vec<String> = k.conds.iter().map(|x| x.sql.clone()).collect();
        let (_, before_ids, _) = { kw(&c, t, &k.words); run(&c, &page_sql(r, &k)) };
        env.pause();
        let mut results = vec![];
        for rep in 0..=reps {
            let t0 = Instant::now();
            let cpu0 = cpu();
            kw(&c, t, &k.words);
            let ids_sql = format!("select id, part, {} as _s from {} order by {} {}, id limit 75", k.sort, a.base(r, &k.words, &conds), k.sort, k.dir);
            let picked = id_part(&c, &ids_sql);
            let ids_ms = ms(t0);
            let t1 = Instant::now();
            let mut rows: Vec<(i64, Option<String>)> = vec![];
            if !picked.is_empty() {
                let mut parts: Vec<String> = picked.iter().filter_map(|p| p.1.clone()).collect();
                parts.sort();
                parts.dedup();
                let fetch = vec![
                    format!("id in ({})", picked.iter().map(|p| p.0.to_string()).collect::<Vec<_>>().join(", ")),
                    format!("part in ({})", parts.iter().map(|p| lit(p)).collect::<Vec<_>>().join(", ")),
                ];
                rows = id_part(&c, &format!("select id, country, full_name, title, seniority, department, linkedin_url, city, state, email, email_domain, email_status, email_class, has_phone, company_name, company_domain, sources, updated_at, job_start_date from {}", a.base(r, &[], &fetch)));
            }
            let cols_ms = ms(t1);
            // The page's first 25, in the order picked, with their country.
            let by: HashMap<i64, Option<String>> = rows.into_iter().collect();
            let page: Vec<(i64, Option<String>)> = picked.iter().take(25).filter_map(|p| by.get(&p.0).map(|c| (p.0, Some(c.clone().unwrap_or_else(|| "none".into()))))).collect();
            let t2 = Instant::now();
            let mut nfiles = 0;
            if !page.is_empty() {
                let ids: Vec<i64> = page.iter().map(|p| p.0).collect();
                let files = After::files_for(r, &page);
                nfiles = files.len();
                let (_, found, _) = run(&c, &a.people_sql(r, &files, &ids));
                let missing: Vec<(i64, Option<String>)> = ids.iter().filter(|i| !found.contains(i)).map(|i| (*i, None)).collect();
                if !missing.is_empty() {
                    let more: Vec<String> = After::files_for(r, &missing).into_iter().filter(|f| !files.contains(f)).collect();
                    nfiles += more.len();
                    if !more.is_empty() {
                        run(&c, &a.people_sql(r, &more, &missing.iter().map(|m| m.0).collect::<Vec<_>>()));
                    }
                }
            }
            let people_ms = ms(t2);
            let total = ms(t0);
            let cpu_s = cpu() - cpu0;
            let same = picked.iter().map(|p| p.0).collect::<Vec<_>>() == before_ids;
            if rep > 0 || reps == 0 {
                results.push((total, ids_ms, cols_ms, people_ms, nfiles, cpu_s, same));
            } else {
                env.say(&format!("   {} cold: page {total:.0} (ids {ids_ms:.0} / columns {cols_ms:.0} / people {people_ms:.0}) | {nfiles} files | {cpu_s:.1} CPU s", k.name));
            }
            env.pause();
        }
        results.sort_by(|x, y| x.0.total_cmp(&y.0));
        let m = results[results.len() / 2];
        let t3 = Instant::now();
        kw(&c, t, &k.words);
        let n = scalar(&c, &format!("select count(*) from {}", a.base(r, &k.words, &conds)));
        let exact_ms = ms(t3);
        env.say(&format!("{} | warm page {:.0} (ids {:.0} / columns {:.0} / people {:.0}) | {} files | {:.1} CPU s | same ids {} | exact count {exact_ms:.0} ms ({n})", k.name, m.0, m.1, m.2, m.3, m.4, m.5, m.6));
        env.pause();
    }
}

// ------------------------------------------------------------------------------------------------ layout

fn layout(env: &Env, c: &Connection, r: &Real) {
    env.say("== layout");
    let sets: Vec<(&str, String)> = vec![
        ("search rows", r.rows_glob()),
        ("search delta", s(&r.sroot().join("delta").join("*.parquet"))),
        ("sample", r.sample_file()),
        ("people", r.people_glob()),
        ("people delta", s(&r.root.join("delta").join("*.parquet"))),
        ("companies", s(&r.root.join("companies").join(r.base()).join("*.parquet"))),
    ];
    for (name, glob) in &sets {
        let t0 = Instant::now();
        let q = format!(
            "select count(distinct file_name), count(distinct (file_name, row_group_id)), sum(row_group_num_rows) / count(distinct column_id)::double,
                    sum(total_compressed_size), sum(total_uncompressed_size),
                    min(row_group_num_rows), median(row_group_num_rows), max(row_group_num_rows), string_agg(distinct compression, ',')
             from parquet_metadata({})",
            lit(glob)
        );
        let mut st = c.prepare(&q).unwrap();
        let row = st.query_row([], |x| {
            Ok(format!(
                "files {} | row groups {} | rows {:.0} | compressed {:.2} GB (uncompressed {:.2} GB) | rows per group min {} median {} max {} | codecs {}",
                x.get::<_, i64>(0)?,
                x.get::<_, i64>(1)?,
                x.get::<_, f64>(2)?,
                x.get::<_, f64>(3)? / 1e9,
                x.get::<_, f64>(4)? / 1e9,
                x.get::<_, i64>(5)?,
                x.get::<_, f64>(6)?,
                x.get::<_, i64>(7)?,
                x.get::<_, String>(8)?
            ))
        });
        env.say(&format!("{name:13}: {} ({:.0} ms to read the footers)", row.unwrap_or_else(|e| format!("error {e}")), ms(t0)));
        env.pause();
    }
    // Columns of the search rows: type and compressed bytes.
    let q = format!(
        "select path_in_schema, any_value(type), sum(total_compressed_size) / 1e9 as gb, sum(total_uncompressed_size) / 1e9 as ugb
         from parquet_metadata({}) group by path_in_schema order by gb desc",
        lit(&r.rows_glob())
    );
    let mut st = c.prepare(&q).unwrap();
    let mut rows = st.query([]).unwrap();
    env.say("search rows columns (compressed GB / uncompressed GB):");
    let mut line = String::new();
    while let Some(x) = rows.next().unwrap() {
        line.push_str(&format!("{} {} {:.2}/{:.2}; ", x.get::<_, String>(0).unwrap(), x.get::<_, String>(1).unwrap_or_default(), x.get::<_, f64>(2).unwrap(), x.get::<_, f64>(3).unwrap()));
    }
    env.say(&format!("   {line}"));
    // Zone maps: in how many row groups of the search rows a value can't be ruled out by min/max.
    for (col, val) in [("seniority", "director"), ("country", "US"), ("department", "marketing"), ("email_status", "valid"), ("has_phone", "true"), ("industry", "software")] {
        let q = format!(
            "select count(*), count(*) filter (where stats_min_value is not null and {v} between stats_min_value and stats_max_value),
                    count(*) filter (where stats_min_value = stats_max_value)
             from parquet_metadata({}) where path_in_schema = {}",
            lit(&r.rows_glob()),
            lit(col),
            v = lit(val)
        );
        let (n, could, single): (i64, i64, i64) = c.query_row(&q, [], |x| Ok((x.get(0)?, x.get(1)?, x.get(2)?))).unwrap();
        env.say(&format!("   zone map {col} = {val}: {could} of {n} row groups can't be skipped by min/max; {single} hold a single value"));
    }
    // id ranges: how clustered ids are per row group (people lookups by id).
    for (name, glob) in [("search rows", r.rows_glob()), ("people", r.people_glob())] {
        let q = format!(
            "select median(stats_max_value::bigint - stats_min_value::bigint)::double, max(stats_max_value::bigint)::double - min(stats_min_value::bigint)::double
             from parquet_metadata({}) where path_in_schema = 'id'",
            lit(&glob)
        );
        let (w, span): (f64, f64) = c.query_row(&q, [], |x| Ok((x.get(0)?, x.get(1)?))).unwrap();
        env.say(&format!("   id per row group in {name}: median range {w:.0} of a {span:.0} id span ({:.2}%)", w / span * 100.0));
        env.pause();
    }
    // How full the company columns are (null counts from the footers; no values read).
    for (name, glob, cols) in [
        ("search rows", r.rows_glob(), "('company_name', 'company_domain', 'industry', 'kc', 'employees_n', 'title', 'full_name')"),
        ("people", r.people_glob(), "('company_name', 'company_domain', 'industry', 'title', 'full_name', 'phone')"),
    ] {
        let q = format!(
            "select path_in_schema, sum(stats_null_count)::bigint, sum(row_group_num_rows)::bigint from parquet_metadata({}) where path_in_schema in {cols} group by 1 order by 1",
            lit(&glob)
        );
        let mut st = c.prepare(&q).unwrap();
        let mut rows = st.query([]).unwrap();
        let mut line = String::new();
        while let Some(x) = rows.next().unwrap() {
            let (col, nulls, n): (String, Option<i64>, i64) = (x.get(0).unwrap(), x.get(1).unwrap(), x.get(2).unwrap());
            line.push_str(&format!("{col} {:.1}% filled; ", nulls.map(|z| 100.0 - z as f64 / n as f64 * 100.0).unwrap_or(f64::NAN)));
        }
        env.say(&format!("   fill in {name}: {line}"));
        env.pause();
    }
    let parts = std::fs::read_dir(r.sroot().join(r.base()).join("rows")).map(|d| d.count()).unwrap_or(0);
    env.say(&format!("   search rows: {parts} country folders; search manifest rows {}, sample rows {}", r.search["rows"], r.search["sample_rows"]));
}

// ------------------------------------------------------------------------------------------------ the bench

#[test]
#[ignore]
fn real_search_bench() {
    let Ok(dir) = std::env::var("REAL_DIR") else {
        eprintln!("REAL_DIR not set: skipped");
        return;
    };
    let root = PathBuf::from(dir);
    let out = PathBuf::from(std::env::var("OUT").expect("OUT (a scratch folder outside REAL_DIR)"));
    assert!(!out.starts_with(&root) && !root.starts_with(&out), "OUT must be outside REAL_DIR");
    std::fs::create_dir_all(&out).unwrap();
    let threads: i64 = std::env::var("THREADS").ok().and_then(|x| x.parse().ok()).unwrap_or(4);
    let mem = std::env::var("MEM").unwrap_or_else(|_| "6GB".into());
    let reps: usize = std::env::var("REPS").ok().and_then(|x| x.parse().ok()).unwrap_or(3);
    let pause = Duration::from_millis(std::env::var("PAUSE_MS").ok().and_then(|x| x.parse().ok()).unwrap_or(1500));
    let only: Option<Vec<String>> = std::env::var("ONLY").ok().map(|o| o.split(',').map(|x| x.trim().to_string()).collect());
    let log = std::fs::OpenOptions::new().create(true).append(true).open(out.join(format!("results-{threads}t.txt"))).unwrap();
    let env = Env { out: out.clone(), threads, mem: mem.clone(), pause, log: std::sync::Mutex::new(log) };
    env.say(&format!("== real Directory search bench: DuckDB {threads} threads, {mem}; {reps} warm runs; pause {} ms", pause.as_millis()));

    // Startup: what the first search after launch pays.
    let r = Real::open(&root);
    let t0 = Instant::now();
    let c = env.db();
    let open_db = ms(t0);
    let t1 = Instant::now();
    let text = open_text(&r.text_path());
    let open_text_ms = ms(t1);
    let segs = text.reader.searcher().segment_readers().len();
    let t2 = Instant::now();
    let n_rows = scalar(&c, &format!("select count(*) from read_parquet({}, hive_partitioning = true)", lit(&r.rows_glob())));
    let footers_search = ms(t2);
    env.pause();
    let t3 = Instant::now();
    let n_people = scalar(&c, &format!("select count(*) from read_parquet({})", lit(&r.people_glob())));
    let footers_people = ms(t3);
    env.pause();
    let t4 = Instant::now();
    let n_full = scalar(&c, &format!("select count(*) from {}", r.search_base(&[], false)));
    let full_count = ms(t4);
    env.say(&format!(
        "startup: open DuckDB {open_db:.0} ms | open keyword index {open_text_ms:.0} ms ({segs} segments) | count search rows from footers {footers_search:.0} ms ({n_rows}) | \
         count people from footers {footers_people:.0} ms ({n_people}) | first full count through the app's base (delta anti-join + flags) {full_count:.0} ms ({n_full})"
    ));
    env.pause();
    let t5 = Instant::now();
    let n_full2 = scalar(&c, &format!("select count(*) from {}", r.search_base(&[], false)));
    env.say(&format!("startup: same full count again (warm) {:.0} ms ({n_full2})", ms(t5)));
    let t6 = Instant::now();
    let n_plain = scalar(&c, &format!("select count(*) from read_parquet({}, hive_partitioning = true) where id is not null", lit(&r.rows_glob())));
    env.say(&format!("startup: plain scan of the id column, no deltas/flags {:.0} ms ({n_plain})", ms(t6)));
    env.pause();

    if std::env::var("LAYOUT").is_ok() {
        layout(&env, &c, &r);
    }

    let name_words = one_match_name(&c, &text, &r);
    if name_words.is_none() {
        env.say("   no one-match full name found in 400 sample tries");
    }
    drop(c);
    let all_words: Vec<String> = name_words.clone().unwrap_or_default();
    if std::env::var("AFTER").is_ok() {
        after_bench(&env, &text, &r, &name_words, &only, reps);
        return;
    }
    if std::env::var("WHATIF").is_ok() {
        whatifs(&env, &text, &r, &name_words);
        if std::env::var("ONLY").as_deref() == Ok("-") {
            return;
        }
    }

    env.say("case | cold page ms (index/copy/query/extras) | cold counts ms (app/exact/sample) | warm page ms | warm counts app ms | warm exact ms | warm sample ms | kw hits | exact n | sample hits | scans");
    for k in cases(name_words) {
        if only.as_ref().is_some_and(|o| !o.iter().any(|x| k.name.contains(x.as_str()))) {
            continue;
        }
        // Cold: a fresh DuckDB (nothing cached in DuckDB; the OS file cache may hold files the app read).
        let c = env.db();
        let p = page(&env, &c, &text, &r, &k);
        env.pause();
        let ct = counts(&c, &text, &r, &k);
        env.pause();
        let (mut wp, mut wc, mut we, mut ws, mut pc, mut cc) = (vec![], vec![], vec![], vec![], vec![], vec![]);
        let mut last = None;
        for _ in 0..reps {
            let x = page(&env, &c, &text, &r, &k);
            wp.push(x.total_ms);
            pc.push(x.cpu_s);
            last = Some(x);
            env.pause();
            let y = counts(&c, &text, &r, &k);
            wc.push(y.app_ms);
            cc.push(y.cpu_s);
            we.push(y.exact_ms);
            ws.push(y.sample_ms);
            env.pause();
        }
        let l = last.unwrap();
        let ex = |p: &PageTime| p.extras_ms.iter().map(|(n, m)| format!("{n} {m:.0}")).collect::<Vec<_>>().join(", ");
        env.say(&format!(
            "{} | CPU s: cold page {:.1}, cold counts {:.1}, warm page {:.1}, warm counts {:.1} | cold page {:.0} (index {:.0}, copy {:.0}, query {:.0}, {}) | cold counts app {:.0} (wall {:.0}, exact {:.0}, sample {:.0}) | warm page {:.0} (last: index {:.0}, copy {:.0}, query {:.0}, {}) | warm counts app {:.0} | exact {:.0} | sample {:.0} | hits {} | exact n {} | sample hits {} | scans {} | page rows {}",
            k.name, p.cpu_s, ct.cpu_s, median(pc), median(cc), p.total_ms, p.index_ms, p.copy_ms, p.query_ms, ex(&p), ct.app_ms, ct.wall_ms, ct.exact_ms, ct.sample_ms,
            median(wp), l.index_ms, l.copy_ms, l.query_ms, ex(&l), median(wc), median(we), median(ws), p.hits, ct.exact_n, ct.sample_hits, ct.scans, p.rows
        ));
        if std::env::var("EXPLAIN").is_ok() {
            kw(&c, &text, &k.words);
            explain(&env, &c, &format!("{} page", k.name), &page_sql(&r, &k), &all_words);
            env.pause();
            explain(&env, &c, &format!("{} exact", k.name), &exact_sql(&r, &k), &all_words);
            env.pause();
        }
        drop(c);
    }
    if std::env::var("EXPLAIN").is_ok() {
        // The page's people lookups by id, and one facet scan on the sample.
        let c = env.db();
        let k = &cases(None)[0];
        let (_, ids, _) = run(&c, &page_sql(&r, k));
        let ids: Vec<i64> = ids.into_iter().take(25).collect();
        for (name, sql) in extras_sql(&r, &ids, &ids) {
            explain(&env, &c, &format!("people lookup {name}"), &sql, &[]);
            env.pause();
        }
        let b = batches(&k.conds, &k.facets);
        explain(&env, &c, "sample facet scan", &scan_sql(&r.search_base(&[], true), "", &b[0].1, true), &[]);
    }
}
