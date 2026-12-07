//! The Directory's layers on this computer (src/engine/directory/merged.ts; docs/Plan.md 10.17; see
//! climbos_directory::local::model): source rows, change rows, merged people and companies, key indexes, and the links
//! to workspace contacts. DirectoryModel keeps them in step:
//!
//!   after_import()   an import wrote new source rows and a new people version: extend the indexes, update companies,
//!                    look for duplicates under other keys, refresh linked contacts
//!   apply_pending()  change rows not yet folded in here (made on this Mac or received from teammates): fold them into
//!                    the records they touch, written as a small delta, then indexes, companies, links
//!   rebuild()        every merged record from all source and change rows (after the owner changes the trust ranking)
//!   recompute()      only some records from their sources (after a dataset is deleted)
//!   purge()          an erased person out of every layer
//!
//! Undo for merges (docs/ux-audit.md decision 7): an "unmerge" change row names the merge row it undoes
//! (detail.merge). person_alias() and company_alias() leave undone merges out, so every rebuild keeps them undone;
//! apply_batch() splits the records an unmerge touches by recomputing them from their source rows, moves workspace
//! links back to the record each contact was added from, and refreshes companies and the search table. Each person
//! merge is resolved to source-row person ids ("atoms", which never change) when it's folded in, and kept in
//! climbos_local.directory_merge_ids, so the merged records can be rebuilt (and split again) exactly.
//!
//! Everything here blocks (DuckDB and the Postgres bridge): call it from job threads or spawn_blocking.

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, Weak};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};

use climbos_directory::local::companies::{CompanyStore, COMPANY_KEY_SQL};
use climbos_directory::local::keys::{keys_sql, KeyIndexes, KEY_MACROS};
use climbos_directory::local::limits::parse_bytes;
use climbos_directory::local::matching::{clamp_assist_score, company_pairs, ASSIST_PAUSED, match_hooks, person_pairs, AssistPair, AUTO_MERGE, MAX_REVIEW, NEAR_MATCH_MAX_SCOPE, REVIEW};
use climbos_directory::local::merged as files;
use climbos_directory::local::merged::{change_candidates, merged_people_sql, source_candidates, PERSON_KEY_SQL};
use climbos_directory::local::model::{
    effective_trust, merge_group_sql, model_sql, prov_type, rank_macros, record_candidates, token, Trust, COMPANY_FIELDS, EMAIL_VERDICT_FIELD, MERGE_FIELDS, TRUST_HALF_LIFE_YEARS,
};
use climbos_directory::local::schema::{ensure_stub, spec_of, typed_empty};
use climbos_directory::local::searchtable::{search_rows_sql, SearchTable, SEARCH_COLUMNS};
use climbos_directory::local::sql::{first_num, lit, lit_path, partitioned_copy, run_with_progress, PartitionedCopy, QueryProgress};
use climbos_directory::local::store::{people_column_list, people_columns, DirectoryStore};
use climbos_directory::local::taxonomy::taxonomy_macros;
use climbos_directory::local::DuckConn;

use super::links::{all_linked_ids, link_sql, linked_ids, propagate, rewire};
use super::pg::{Pg, Row, Tx};
use super::types::en_gb;

pub use climbos_directory::local::merged::{person_key, person_key_of, RebuildState, NOT_KEPT_FILE};

/// A possible duplicate on its way to the review list: both people's keys and ids, the score and the reasons.
#[derive(Clone, Debug, PartialEq)]
pub struct ReviewPair {
    pub a: String,
    pub b: String,
    pub a_id: i64,
    pub b_id: i64,
    pub score: f64,
    pub reasons: Vec<String>,
}

/// Pairs the pair-assist step gets at a time.
const ASSIST_BATCH: usize = 50;

/// Where the model's log lines go: (level "info" or "warn", message, details).
pub type ModelLog = Arc<dyn Fn(&str, &str, &Value) + Send + Sync>;

/// A log that drops everything (the TypeScript default).
pub fn quiet_log() -> ModelLog {
    Arc::new(|_, _, _| {})
}

/// A change row to record (merged.ts ChangeInput).
#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq)]
pub struct ChangeInput {
    /// "person" (default) or "company".
    #[serde(default)]
    pub record_type: Option<String>,
    pub record_key: String,
    #[serde(default)]
    pub person_id: Option<i64>,
    /// "edit", "note", "finding", "merge", "separate" or "unmerge".
    pub kind: String,
    #[serde(default)]
    pub field: Option<String>,
    #[serde(default)]
    pub value: Option<String>,
    pub source: String,
    #[serde(default)]
    pub confidence: Option<f64>,
    #[serde(default)]
    pub verified: bool,
    #[serde(default)]
    pub detail: Option<Value>,
    #[serde(default)]
    pub made_by: Option<String>,
    #[serde(default)]
    pub workspace_id: Option<String>,
}

/// What a fold of change rows did.
#[derive(Clone, Copy, Debug, Default, Serialize, PartialEq, Eq)]
pub struct ApplyResult {
    pub applied: u64,
    pub records: u64,
    pub merged: u64,
    pub unresolved: u64,
    pub contacts: u64,
    pub unmerged: u64,
}

impl ApplyResult {
    fn add(&mut self, o: &ApplyResult) {
        self.applied += o.applied;
        self.records += o.records;
        self.merged += o.merged;
        self.unresolved += o.unresolved;
        self.contacts += o.contacts;
        self.unmerged += o.unmerged;
    }
}

/// What after_import() did.
#[derive(Clone, Copy, Debug, Default, Serialize, PartialEq, Eq)]
pub struct AfterImport {
    #[serde(rename = "autoMerged")]
    pub auto_merged: u64,
    pub review: u64,
    pub contacts: u64,
}

/// How a rebuild reports and stops. `on_progress(stage, detail, percent)`.
pub struct RebuildOptions<'a> {
    pub on_progress: &'a (dyn Fn(&str, &str, f64) + Sync),
    pub should_stop: Option<&'a (dyn Fn() -> bool + Sync)>,
    pub every: Option<Duration>,
    /// Re-merge everyone; by default only the people whose rows changed since the last rebuild.
    pub full: bool,
}

#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
pub struct RebuildResult {
    pub people: i64,
    /// "full" or "incremental".
    pub mode: String,
    pub remerged: i64,
}

/// A dataset's own day for trust by age: its "Data as of" day (when its data was collected or published), never its
/// import day. Without one its trust doesn't age, and Admin › Directory says "Date unknown".
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct DatasetDay {
    pub id: String,
    pub as_of: Option<String>,
}

impl DatasetDay {
    /// The day its trust is aged from, if it has one.
    pub fn day(&self) -> Option<&str> {
        self.as_of.as_deref()
    }
}

/// Whether a rebuild has work to do (Admin › Directory › Settings says so beside Rebuild).
#[derive(Clone, Copy, Debug, Serialize, PartialEq, Eq)]
pub struct RebuildPending {
    /// The ranking changed: a trust number, or a dataset's "Data as of" day (trust halves every 3 years of age).
    pub trust_changed: bool,
    /// Of that, a "Data as of" day changed (or the records were merged before trust by age).
    pub as_of_changed: bool,
    pub people_changed: bool,
}

/// Today as "YYYY-MM-DD" (UTC, as the "Data as of" days are checked).
pub fn today_day() -> String {
    chrono::Utc::now().date_naive().format("%Y-%m-%d").to_string()
}

#[derive(Clone, Debug)]
struct Pending {
    id: String,
    /// For an unmerge: the merge row it undoes.
    merge_id: Option<String>,
    record_type: String,
    record_key: String,
    person_id: Option<String>,
    kind: String,
    field: Option<String>,
    value: Option<String>,
    source: String,
    confidence: f64,
    verified: bool,
    at: String,
}

#[derive(Clone, Debug)]
struct MergeRow {
    id: String,
    a: String,
    b: String,
    pid: Option<String>,
    a_id: Option<String>,
    b_id: Option<String>,
    applied: bool,
}

#[derive(Clone, Copy, Debug)]
struct Atom {
    a_id: i64,
    b_id: i64,
}

fn s(r: &Row, k: &str) -> Option<String> {
    match r.get(k) {
        Some(Value::String(s)) => Some(s.clone()),
        Some(Value::Number(n)) => Some(n.to_string()),
        Some(Value::Bool(b)) => Some(b.to_string()),
        _ => None,
    }
}

fn f(r: &Row, k: &str) -> f64 {
    match r.get(k) {
        Some(Value::Number(n)) => n.as_f64().unwrap_or(0.0),
        Some(Value::String(s)) => s.parse().unwrap_or(0.0),
        _ => 0.0,
    }
}

fn b(r: &Row, k: &str) -> bool {
    matches!(r.get(k), Some(Value::Bool(true)))
}

fn i(r: &Row, k: &str) -> Option<i64> {
    match r.get(k) {
        Some(Value::Number(n)) => n.as_i64().or_else(|| n.as_f64().map(|x| x as i64)),
        Some(Value::String(s)) => s.parse().ok(),
        _ => None,
    }
}

fn str_list(r: &Row, k: &str) -> Vec<String> {
    r.get(k).and_then(Value::as_array).map(|a| a.iter().filter_map(|x| x.as_str().map(str::to_string)).collect()).unwrap_or_default()
}

fn pending_of(r: &Row) -> Pending {
    Pending {
        id: s(r, "id").unwrap_or_default(),
        merge_id: s(r, "merge_id"),
        record_type: s(r, "record_type").unwrap_or_else(|| "person".into()),
        record_key: s(r, "record_key").unwrap_or_default(),
        person_id: s(r, "person_id"),
        kind: s(r, "kind").unwrap_or_default(),
        field: s(r, "field"),
        value: s(r, "value"),
        source: s(r, "source").unwrap_or_default(),
        confidence: f(r, "confidence"),
        verified: b(r, "verified"),
        at: s(r, "at").unwrap_or_else(|| "0".into()),
    }
}

fn merge_row_of(r: &Row) -> MergeRow {
    MergeRow {
        id: s(r, "id").unwrap_or_default(),
        a: s(r, "a").unwrap_or_default(),
        b: s(r, "b").unwrap_or_default(),
        pid: s(r, "pid"),
        a_id: s(r, "a_id"),
        b_id: s(r, "b_id"),
        applied: b(r, "applied"),
    }
}

/// A JavaScript Number() of a text, when it is a safe integer.
fn safe_int(t: &str) -> Option<i64> {
    let v: f64 = t.trim().parse().ok()?;
    (v.fract() == 0.0 && v.abs() <= 9_007_199_254_740_991.0).then_some(v as i64)
}

fn join_ids(ids: &[i64]) -> String {
    ids.iter().map(|x| x.to_string()).collect::<Vec<_>>().join(", ")
}

fn dedup<T: Clone + Eq + std::hash::Hash>(v: impl IntoIterator<Item = T>) -> Vec<T> {
    let mut seen = HashSet::new();
    v.into_iter().filter(|x| seen.insert(x.clone())).collect()
}

/// Union-find over record ids, keeping the order ids were first seen (the TypeScript Map's order).
#[derive(Default)]
struct Groups {
    parent: HashMap<i64, i64>,
    order: Vec<i64>,
}

impl Groups {
    fn find(&mut self, x: i64) -> i64 {
        let mut r = x;
        while let Some(&p) = self.parent.get(&r) {
            if p == r {
                break;
            }
            r = p;
        }
        if self.parent.insert(x, r).is_none() {
            self.order.push(x);
        }
        r
    }

    /// Connected records become one, keeping the smallest id.
    fn union(&mut self, a: i64, b: i64) {
        let (ra, rb) = (self.find(a), self.find(b));
        if ra != rb && self.parent.insert(ra.max(rb), ra.min(rb)).is_none() {
            self.order.push(ra.max(rb));
        }
    }

    /// Without path changes (personAlias's find).
    fn root(&self, x: i64) -> i64 {
        let mut k = x;
        while let Some(&p) = self.parent.get(&k) {
            if p == k {
                break;
            }
            k = p;
        }
        k
    }
}

/// Today's time in epoch ms, for temp file names.
fn now_ms() -> u128 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis()).unwrap_or(0)
}

/// Told how many change rows the automatic fold folded in.
pub type ArrivedHook = Arc<dyn Fn(u64) + Send + Sync>;
/// Reloads a layer kept elsewhere after a restore.
pub type ReloadHook = Arc<dyn Fn() + Send + Sync>;
/// Runs one statement (the app's service or a transaction).
type QueryFn<'a> = &'a dyn Fn(&str, &[Value]) -> Result<Vec<Row>, String>;

pub struct DirectoryModel {
    pub store: Arc<DirectoryStore>,
    pub pg: Pg,
    pub log: ModelLog,
    pub indexes: KeyIndexes,
    pub companies: CompanyStore,
    pub search: SearchTable,
    pub source_root: PathBuf,
    /// The owner's trust ranking (source -> trust), as last read.
    trust: Mutex<Trust>,
    /// Each dataset's id and its "Data as of" day (if set), as last read: its trust is aged from that day (G19).
    dataset_days: Mutex<Vec<DatasetDay>>,
    /// The day datasets are aged to while a rebuild that re-ranks everyone runs (else the rebuild state's).
    age_day_now: Mutex<Option<String>>,
    /// Free and consumer mail domains (public.is_free_mail()), never a company's domain.
    free_mail: Mutex<Vec<String>>,
    macros: Mutex<String>,
    timer: Mutex<Option<(Arc<AtomicBool>, std::thread::JoinHandle<()>)>>,
    applying: AtomicBool,
    /// Called with the number of change rows folded in by the automatic fold (the window reloads its views; sync's
    /// noteArrived()).
    pub on_arrived: Mutex<Option<ArrivedHook>>,
    /// Called by reload_files() for layers kept elsewhere (the AI clean-up's overlay).
    pub on_reload: Mutex<Option<ReloadHook>>,
}

/// The model's bookkeeping in climbos_local for the engine's queries, which run as service_role here (pg.rs); in the
/// TypeScript engine they ran as PGlite's superuser. The interface never runs as service_role.
pub const MODEL_GRANTS_SQL: &str = "
grant usage on schema climbos_local to service_role;
grant select, insert, update, delete on climbos_local.directory_applied, climbos_local.directory_merge_ids, climbos_local.directory_bulk_items,
  climbos_local.directory_match_assist, climbos_local.directory_merge_checks, climbos_local.directory_match_recheck to service_role;
";

pub use climbos_directory::local::normalise::free_mail_from_definition;

impl DirectoryModel {
    /// Opens the model on a store: the Postgres tables (the model's, the links' trigger, and `extra_schema`: the
    /// search's and the AI clean-up's SQL, which their modules own), the ranking macros, the schema stubs, and the
    /// store's hooks for erasure and dataset deletion.
    pub fn open(store: Arc<DirectoryStore>, pg: Pg, log: ModelLog, extra_schema: &[String]) -> Result<Arc<DirectoryModel>, String> {
        pg.exec_schema(&model_sql())?;
        pg.exec_schema(&link_sql())?;
        pg.exec_schema(MODEL_GRANTS_SQL)?;
        for sql in extra_schema {
            pg.exec_schema(sql)?;
        }
        let root = store.root.clone();
        let m = Arc::new(DirectoryModel {
            indexes: KeyIndexes::new(&root.join("index")),
            companies: CompanyStore::new(&root.join("companies")),
            search: SearchTable::new(&root.join("search"), store.duck.id()),
            source_root: root.join("source"),
            store: store.clone(),
            pg,
            log,
            trust: Mutex::new(vec![]),
            dataset_days: Mutex::new(vec![]),
            age_day_now: Mutex::new(None),
            free_mail: Mutex::new(vec![]),
            macros: Mutex::new(String::new()),
            timer: Mutex::new(None),
            applying: AtomicBool::new(false),
            on_arrived: Mutex::new(None),
            on_reload: Mutex::new(None),
        });
        std::fs::create_dir_all(&m.source_root).map_err(|e| e.to_string())?;
        let def = m.pg.value("select pg_get_functiondef('public.is_free_mail(text)'::regprocedure) as d", &[], "d")?;
        *m.free_mail.lock().unwrap() = free_mail_from_definition(def.as_str().unwrap_or(""));
        m.load_trust()?;
        m.ensure_schema_stubs()?;
        let weak: Weak<DirectoryModel> = Arc::downgrade(&m);
        *store.on_purge.lock().unwrap() = Some(Arc::new(move |emails: &[String], ids: &[i64]| match weak.upgrade() {
            Some(m) => m.purge(emails, ids),
            None => Ok(()),
        }));
        let weak: Weak<DirectoryModel> = Arc::downgrade(&m);
        *store.on_dataset_deleted.lock().unwrap() = Some(Arc::new(move |id: &str| match weak.upgrade() {
            Some(m) => m.dataset_deleted(id),
            None => Ok(()),
        }));
        Ok(m)
    }

    fn info(&self, msg: &str, meta: Value) {
        (self.log)("info", msg, &meta);
    }

    fn warn(&self, msg: &str, meta: Value) {
        (self.log)("warn", msg, &meta);
    }

    /// The free mail domains (public.is_free_mail()).
    pub fn free_mail(&self) -> Vec<String> {
        self.free_mail.lock().unwrap().clone()
    }

    /// The datasets' days as last read (load_trust).
    pub fn dataset_days(&self) -> Vec<DatasetDay> {
        self.dataset_days.lock().unwrap().clone()
    }

    /// The day datasets' ages are counted to: fixed when the Directory was last rebuilt (or first imported), so records
    /// merged in between rank like the rest; today before that, and during a rebuild that re-ranks everyone.
    pub fn age_day(&self) -> String {
        if let Some(d) = self.age_day_now.lock().unwrap().clone() {
            return d;
        }
        self.rebuild_state().age_day.unwrap_or_else(today_day)
    }

    /// The trust ranking as last read.
    pub fn trust(&self) -> Trust {
        self.trust.lock().unwrap().clone()
    }

    /// The owner's trust ranking from Postgres and each dataset's day, baked into the ranking macros: a dataset's trust
    /// halves every 3 years between its "Data as of" day and the age day (age_day()); a dataset without one keeps its trust.
    pub fn load_trust(&self) -> Result<Trust, String> {
        let rows = self.pg.query("select source, trust from public.directory_source_trust", &[])?;
        let trust: Trust = rows.iter().map(|r| (s(r, "source").unwrap_or_default(), f(r, "trust"))).collect();
        let days: Vec<DatasetDay> = self
            .pg
            .query("select id::text as id, data_as_of::text as as_of from public.directory_datasets order by id", &[])?
            .iter()
            .map(|r| DatasetDay { id: s(r, "id").unwrap_or_default(), as_of: s(r, "as_of") })
            .collect();
        *self.trust.lock().unwrap() = trust.clone();
        let aged = effective_trust(&trust, &days.iter().map(|d| (d.id.clone(), d.day().map(str::to_string))).collect::<Vec<_>>(), &self.age_day());
        *self.dataset_days.lock().unwrap() = days;
        let sql = rank_macros(&aged, &self.free_mail()) + KEY_MACROS + taxonomy_macros();
        let mut macros = self.macros.lock().unwrap();
        if *macros != sql {
            // Replayed whenever DuckDB's process restarts (macros live in the instance).
            self.store.duck.define("model", &sql)?;
            *macros = sql;
        }
        Ok(trust)
    }

    /// The empty files with today's columns every read lists beside the real ones (schema.rs).
    pub fn ensure_schema_stubs(&self) -> Result<(), String> {
        let c = self.connect()?;
        let root = &self.store.root;
        let people: Vec<(&str, &str)> = people_columns().iter().map(|(c, t)| (*c, t.as_str())).collect();
        let mut delta = people.clone();
        delta.push(("deleted", "boolean"));
        delta.push(("seq", "bigint"));
        ensure_stub(&c, root, "people", &typed_empty(&people), &spec_of(&people))?;
        ensure_stub(&c, root, "people-delta", &typed_empty(&delta), &spec_of(&delta))?;
        let source_types = files::source_column_types();
        let source: Vec<(&str, &str)> = source_types.iter().map(|(c, t)| (c.as_str(), t.as_str())).collect();
        ensure_stub(&c, root, "source", &typed_empty(&source), &spec_of(&source))?;
        let rows_sql = format!("select {} from {}", SEARCH_COLUMNS.join(", "), search_rows_sql(&format!("({})", typed_empty(&people)), None, None));
        ensure_stub(&c, &self.search.root, "search", &rows_sql, &SEARCH_COLUMNS.join(","))?;
        ensure_stub(
            &c,
            &self.search.root,
            "search-delta",
            &format!("select *, false as deleted, 0::bigint as seq from ({rows_sql})"),
            &format!("{},deleted,seq", SEARCH_COLUMNS.join(",")),
        )?;
        Ok(())
    }

    /// After a backup restore put back the Directory's files (data/backups): every layer reads its manifest again, the
    /// keyword index's readers for `text_paths` are dropped (the same folder may now hold other files), and the schema
    /// stubs are written again. Call inside the store's lock.
    pub fn reload_files(&self, text_paths: &[PathBuf]) -> Result<(), String> {
        self.store.reload()?;
        self.indexes.reload();
        self.companies.reload();
        self.search.reload();
        if let Some(f) = self.on_reload.lock().unwrap().clone() {
            f();
        }
        std::fs::create_dir_all(&self.source_root).map_err(|e| e.to_string())?;
        let mut paths: Vec<PathBuf> = text_paths.to_vec();
        if let Some(now) = self.search.text_path() {
            paths.push(now);
        }
        for p in dedup(paths) {
            SearchTable::forget_text(&p);
        }
        self.ensure_schema_stubs()
    }

    /// A DuckDB connection with the model's macros defined.
    pub fn connect(&self) -> Result<DuckConn, String> {
        if self.macros.lock().unwrap().is_empty() {
            self.load_trust()?;
        }
        self.store.duck.connect()
    }

    /// A directory built before the search index existed gets one (keyword searches scan the search table's words
    /// until it's there). Runs in the caller's thread.
    pub fn ensure_text(&self) -> Result<(), String> {
        if !self.search.ready() || self.search.text_path().is_some() {
            return Ok(());
        }
        self.store.with_lock(|| {
            if !self.search.ready() || self.search.text_path().is_some() {
                return Ok(());
            }
            let c = self.connect()?;
            let t = Instant::now();
            let docs = self.search.build_text(&c)?;
            self.info("search index built", json!({ "docs": docs, "ms": t.elapsed().as_millis() as u64 }));
            Ok(())
        })
    }

    // ------------------------------------------------------------------ source rows

    /// Every source row (see local::merged::sources_sql). `ids` narrows stand-ins to those people.
    pub fn sources_sql(&self, ids: Option<&str>) -> String {
        files::sources_sql(&self.store, ids)
    }

    /// Of these person keys (e:<email>, l:<LinkedIn>), the ones whose merged record holds people from a dataset whose
    /// source rows weren't kept: merges of those can't be split again (there are no rows to rebuild each side from).
    pub fn not_kept_keys(&self, keys: &[String]) -> Result<HashSet<String>, String> {
        let ds = self.not_kept_datasets();
        let mut out = HashSet::new();
        let emails = dedup(keys.iter().filter_map(|k| k.strip_prefix("e:")).map(str::to_string));
        let links = dedup(keys.iter().filter_map(|k| k.strip_prefix("l:")).map(str::to_string));
        if ds.is_empty() || (emails.is_empty() && links.is_empty()) {
            return Ok(out);
        }
        let c = self.connect()?;
        c.run("create or replace temp table nk_keys (k varchar)")?;
        let all: Vec<String> = emails.iter().map(|e| format!("e:{e}")).chain(links.iter().map(|l| format!("l:{l}"))).collect();
        for part in all.chunks(5000) {
            c.run(&format!("insert into nk_keys values {}", part.iter().map(|k| format!("({})", lit(k))).collect::<Vec<_>>().join(", ")))?;
        }
        let hit = c.rows(
            &format!(
                "with p as (select email, other_emails, linkedin_url from {} where list_has_any(dataset_ids, [{}])),
         pk as (select 'e:' || unnest(list_filter([email] || coalesce(other_emails, []), x -> x is not null)) as k from p
                union all select 'l:' || linkedin_url from p where linkedin_url is not null)
         select distinct k from pk semi join nk_keys using (k)",
                self.store.people_sql(),
                ds.iter().map(|d| lit(d)).collect::<Vec<_>>().join(", ")
            ),
            &[],
        )?;
        for h in hit {
            if let Some(k) = s(&h, "k") {
                out.insert(k);
            }
        }
        c.run("drop table if exists nk_keys")?;
        Ok(out)
    }

    /// Datasets imported without their source rows (a very large file).
    pub fn not_kept_datasets(&self) -> Vec<String> {
        files::not_kept_datasets(&self.store)
    }

    /// Records that this dataset's source rows weren't kept (rows and bytes of the file, for the record).
    pub fn mark_source_not_kept(&self, dataset_id: &str, rows: u64, bytes: u64, job: &str) -> Result<(), String> {
        files::mark_source_not_kept(&self.store, dataset_id, rows, bytes, job)
    }

    pub fn source_files(&self) -> Vec<String> {
        files::source_files(&self.store)
    }

    /// Writes an import's source rows as one file of the dataset; idempotent for a job.
    pub fn write_source_rows(&self, relation: &str, dataset_id: &str, job_id: &str, run: &mut dyn FnMut(&str) -> Result<(), String>) -> Result<(), String> {
        files::write_source_rows(&self.store, relation, dataset_id, job_id, run)
    }

    /// A directory imported before source rows were kept: its people become the source rows, once.
    pub fn ensure_source_layer(&self, c: &DuckConn) -> Result<(), String> {
        files::ensure_source_layer(c, &self.store)
    }

    // ------------------------------------------------------------------ change rows

    /// Records change rows (shared with the team through sync). Fold them in with apply_pending(). Returns their ids.
    pub fn add_changes(&self, changes: &[ChangeInput]) -> Result<Vec<String>, String> {
        add_changes_with(&|sql, p| self.pg.query(sql, p).map_err(String::from), changes)
    }

    /// add_changes() inside a transaction (a bulk decision claims its pairs and records them together).
    pub fn add_changes_in(tx: &Tx, changes: &[ChangeInput]) -> Result<Vec<String>, String> {
        add_changes_with(&|sql, p| tx.query(sql, p).map_err(String::from), changes)
    }

    /// How many change rows wait to be folded in on this computer.
    pub fn pending_count(&self) -> Result<i64, String> {
        let v = self.pg.value(
            "select count(*)::int as n from public.directory_changes c where not exists (select 1 from climbos_local.directory_applied a where a.change_id = c.id)",
            &[],
            "n",
        )?;
        Ok(v.as_i64().unwrap_or(0))
    }

    /// Folds pending change rows in, in batches of `batch` (20,000), until none are left (or `max` batches).
    pub fn apply_pending(&self, batch: Option<usize>, max: Option<usize>, on_progress: Option<&dyn Fn(&str)>) -> Result<ApplyResult, String> {
        let mut total = ApplyResult::default();
        for _ in 0..max.unwrap_or(1000) {
            // Folding changes in rewrites deltas, indexes and companies: the heavy-job memory cap, not the search one.
            let r = self.store.with_lock(|| self.store.duck.heavy(|| self.apply_batch(batch.unwrap_or(20_000), on_progress)))?;
            total.add(&r);
            if r.applied == 0 {
                break;
            }
        }
        Ok(total)
    }

    /// apply_pending() without waiting: when an import or another change to the directory's files is running, stops
    /// and returns None, and the automatic fold (start_auto_apply) folds the rest in once it ends. A one-person Enrich
    /// waited behind a 137M-person import for the whole import.
    pub fn apply_pending_now(&self, on_progress: Option<&dyn Fn(&str)>) -> Result<Option<ApplyResult>, String> {
        let mut total = ApplyResult::default();
        for _ in 0..1000 {
            let Some(r) = self.store.try_with_lock(|| self.store.duck.heavy(|| self.apply_batch(20_000, on_progress))) else { return Ok(None) };
            let r = r?;
            total.add(&r);
            if r.applied == 0 {
                break;
            }
        }
        Ok(Some(total))
    }

    /// Checks for change rows (from this Mac or teammates) every `ms` and folds them in, on a thread of its own.
    pub fn start_auto_apply(self: &Arc<Self>, ms: u64) {
        let mut timer = self.timer.lock().unwrap();
        if timer.is_some() {
            return;
        }
        let stop = Arc::new(AtomicBool::new(false));
        let weak = Arc::downgrade(self);
        let flag = stop.clone();
        let h = std::thread::Builder::new()
            .name("climbos-dir-changes".into())
            .spawn(move || {
                let mut failing = Backoff::default();
                loop {
                    std::thread::park_timeout(Duration::from_millis(failing.wait_ms(ms.max(1))));
                    // Quitting: the database is about to stop (or has), so there's nothing to fold and no one to tell.
                    if flag.load(Ordering::SeqCst) || crate::postgres::stopping() {
                        return;
                    }
                    let Some(m) = weak.upgrade() else { return };
                    if m.store.locked() || m.applying.swap(true, Ordering::SeqCst) {
                        continue;
                    }
                    let r = m.pending_count().and_then(|n| if n > 0 { m.apply_pending(None, None, None).map(Some) } else { Ok(None) });
                    match r {
                        // Teammates' changes (or this Mac's own, from a trigger) are folded in: the window reloads its views.
                        Ok(Some(r)) => {
                            failing.ok();
                            if let Some(f) = m.on_arrived.lock().unwrap().clone() {
                                f(r.applied);
                            }
                        }
                        Ok(None) => failing.ok(),
                        Err(e) => {
                            if !crate::postgres::stopping() {
                                if let Some(n) = failing.failed() {
                                    m.warn("directory changes not applied", json!({ "error": e, "times": n }));
                                }
                            }
                        }
                    }
                    m.applying.store(false, Ordering::SeqCst);
                }
            })
            .expect("thread");
        *timer = Some((stop, h));
    }

    /// Stops the automatic fold and waits for a running one.
    /// (A fold waiting on a database that has gone wakes at once: see [`Backoff`].)
    pub fn stop(&self) {
        let t = self.timer.lock().unwrap().take();
        if let Some((stop, h)) = t {
            stop.store(true, Ordering::SeqCst);
            h.thread().unpark();
            let _ = h.join();
        }
    }

    fn pending(&self, limit: usize) -> Result<Vec<Pending>, String> {
        let r = self.pg.query(
            "select c.id, c.detail ->> 'merge' as merge_id, c.record_type, c.record_key, c.person_id::text as person_id, c.kind, c.field, c.value, c.source, c.confidence, c.verified,
           (extract(epoch from c.made_at) * 1000)::bigint::text as at
         from public.directory_changes c
         where not exists (select 1 from climbos_local.directory_applied a where a.change_id = c.id)
         order by c.made_at, c.id limit $1",
            &[json!(limit)],
        )?;
        Ok(r.iter().map(pending_of).collect())
    }

    fn mark_applied(&self, done: &[Pending], unresolved: &HashSet<String>) -> Result<(), String> {
        if done.is_empty() {
            return Ok(());
        }
        let list: Vec<Value> = done.iter().map(|p| json!({ "id": p.id, "k": p.record_key, "ok": !unresolved.contains(&p.id) })).collect();
        self.pg.query(
            "insert into climbos_local.directory_applied (change_id, record_key, resolved)
       select x.id, x.k, x.ok from jsonb_to_recordset($1::jsonb) as x(id uuid, k text, ok boolean) on conflict (change_id) do update set resolved = excluded.resolved",
            &[Value::String(Value::Array(list).to_string())],
        )?;
        Ok(())
    }

    /// Person keys -> current merged ids, through the indexes when they're built (else a scan), checked against the
    /// records. 'i:<id>' keys pass through when that record exists.
    pub fn resolve_people(&self, c: &DuckConn, keys: &[String]) -> Result<HashMap<String, i64>, String> {
        let mut out = HashMap::new();
        let wanted: HashSet<&str> = keys.iter().map(String::as_str).collect();
        let emails = dedup(keys.iter().filter_map(|k| k.strip_prefix("e:")).map(str::to_string));
        let links = dedup(keys.iter().filter_map(|k| k.strip_prefix("l:")).map(str::to_string));
        let ids = dedup(keys.iter().filter_map(|k| k.strip_prefix("i:")).filter_map(safe_int));
        if emails.is_empty() && links.is_empty() && ids.is_empty() {
            return Ok(out);
        }
        let people = self.store.visible_sql();
        let fill = |table: &str, ty: &str, values: Vec<String>| -> Result<(), String> {
            c.run(&format!("create or replace temp table {table} (v {ty})"))?;
            for part in values.chunks(5000) {
                c.run(&format!("insert into {table} values {}", part.iter().map(|v| format!("({v})")).collect::<Vec<_>>().join(",")))?;
            }
            Ok(())
        };
        let res = (|| {
            let where_: String = if self.indexes.ready() {
                let mut cand: Vec<i64> = ids.clone();
                for v in self.indexes.lookup(c, "email", &emails)?.values() {
                    cand.extend(v);
                }
                let slugs: Vec<String> = links.iter().map(|l| format!("linkedin.com/in/{}", l.split("/in/").nth(1).unwrap_or(""))).collect();
                for v in self.indexes.lookup(c, "social", &slugs)?.values() {
                    cand.extend(v);
                }
                let cand = dedup(cand);
                if cand.is_empty() {
                    return Ok(());
                }
                fill("rp_ids", "bigint", cand.iter().map(|x| x.to_string()).collect())?;
                "id in (select v from rp_ids)".into()
            } else {
                fill("rp_emails", "varchar", emails.iter().map(|v| lit(v)).collect())?;
                fill("rp_links", "varchar", links.iter().map(|v| lit(v)).collect())?;
                fill("rp_ids", "bigint", ids.iter().map(|x| x.to_string()).collect())?;
                "email in (select v from rp_emails) or linkedin_url in (select v from rp_links) or id in (select v from rp_ids)
        or (other_emails is not null and list_has_any(other_emails, (select coalesce(list(v), []) from rp_emails)))"
                    .into()
            };
            let found = c.rows(&format!("select id, email, other_emails, linkedin_url from {people} where {where_} order by id"), &[])?;
            for p in found {
                let Some(id) = i(&p, "id") else { continue };
                let mut set = |k: String| {
                    if wanted.contains(k.as_str()) && !out.contains_key(&k) {
                        out.insert(k, id);
                    }
                };
                if let Some(e) = s(&p, "email") {
                    set(format!("e:{e}"));
                }
                for e in str_list(&p, "other_emails") {
                    set(format!("e:{e}"));
                }
                if let Some(l) = s(&p, "linkedin_url") {
                    set(format!("l:{l}"));
                }
                set(format!("i:{id}"));
            }
            Ok::<(), String>(())
        })();
        c.run("drop table if exists rp_ids; drop table if exists rp_emails; drop table if exists rp_links")?;
        res.map(|_| out)
    }

    fn apply_batch(&self, limit: usize, on_progress: Option<&dyn Fn(&str)>) -> Result<ApplyResult, String> {
        let mut res = ApplyResult::default();
        let pend = self.pending(limit)?;
        if pend.is_empty() {
            return Ok(res);
        }
        res.applied = pend.len() as u64;
        let mut unresolved: HashSet<String> = HashSet::new();
        if self.store.manifest().people.is_none() {
            for p in &pend {
                if p.kind != "note" {
                    unresolved.insert(p.id.clone());
                }
            }
            res.unresolved = unresolved.len() as u64;
            self.mark_applied(&pend, &unresolved)?;
            return Ok(res);
        }
        let c = self.connect()?;
        let out = self.apply_batch_on(&c, &pend, &mut unresolved, &mut res, on_progress);
        let _ = c.run("drop table if exists m_alias; drop table if exists m_chg; drop table if exists m_old; drop table if exists m_new");
        out?;
        res.unresolved = unresolved.len() as u64;
        self.mark_applied(&pend, &unresolved)?;
        Ok(res)
    }

    fn apply_batch_on(&self, c: &DuckConn, pend: &[Pending], unresolved: &mut HashSet<String>, res: &mut ApplyResult, on_progress: Option<&dyn Fn(&str)>) -> Result<(), String> {
        if let Some(p) = on_progress {
            p(&format!("Folding in {} changes", en_gb(pend.len() as f64)));
        }
        // Merges undone already (their unmerge row came first, or in this batch) aren't folded in.
        let undone = self.undone_merges(&pend.iter().filter(|p| p.kind == "merge").map(|p| p.id.clone()).collect::<Vec<_>>())?;
        let live: Vec<&Pending> = pend.iter().filter(|p| !(p.kind == "merge" && undone.contains(&p.id))).collect();
        let fold_kind = |k: &str| k == "edit" || k == "finding" || k == "merge";
        let person: Vec<&Pending> = live.iter().copied().filter(|p| p.record_type == "person" && fold_kind(&p.kind)).collect();
        let company: Vec<Pending> = live.iter().filter(|p| p.record_type == "company" && (fold_kind(&p.kind) || p.kind == "unmerge")).map(|p| (*p).clone()).collect();
        let unmerges: Vec<Pending> = live.iter().filter(|p| p.record_type == "person" && p.kind == "unmerge").map(|p| (*p).clone()).collect();
        let keys = dedup(person.iter().flat_map(|p| if p.kind == "merge" { vec![p.record_key.clone(), p.value.clone().unwrap_or_default()] } else { vec![p.record_key.clone()] }));
        let resolved = self.resolve_people(c, &keys)?;
        // Fall back to the id the change was made against when its key isn't here (yet).
        let hinted: Vec<String> = person.iter().filter(|p| !resolved.contains_key(&p.record_key)).filter_map(|p| p.person_id.as_ref().map(|x| format!("i:{x}"))).collect();
        let by_hint = if hinted.is_empty() { HashMap::new() } else { self.resolve_people(c, &hinted)? };
        let id_of = |p: &Pending| resolved.get(&p.record_key).copied().or_else(|| p.person_id.as_ref().and_then(|x| by_hint.get(&format!("i:{x}")).copied()));
        let is_field = |p: &Pending| p.field.as_deref().is_some_and(|f| MERGE_FIELDS.contains(&f) || f == EMAIL_VERDICT_FIELD);

        // Merges: connected records become one, keeping the smallest id.
        let mut g = Groups::default();
        let mut atoms: Vec<(String, Atom)> = vec![];
        for p in &person {
            let Some(id) = id_of(p) else {
                unresolved.insert(p.id.clone());
                continue;
            };
            if p.kind == "merge" {
                match resolved.get(p.value.as_deref().unwrap_or("")) {
                    None => {
                        unresolved.insert(p.id.clone());
                    }
                    Some(&other) => {
                        // Both sides as they are now (each is the smallest source-row id of its record): what undo splits.
                        atoms.push((p.id.clone(), Atom { a_id: other, b_id: id }));
                        if other != id {
                            g.find(id);
                            g.find(other);
                            g.union(id, other);
                        }
                    }
                }
            } else if is_field(p) {
                g.find(id);
            }
        }
        let mut fields: Vec<Value> = vec![];
        for p in &person {
            let Some(id) = id_of(p) else { continue };
            if p.kind == "merge" || !is_field(p) {
                continue;
            }
            let at: f64 = p.at.parse().unwrap_or(0.0);
            fields.push(json!({
                "g": format!("i:{}", g.find(id)),
                "field": p.field,
                "value": p.value.clone().unwrap_or_default(),
                "tok": token(&p.source, at, p.verified, Some(p.confidence), Some(&p.id)),
            }));
        }
        self.record_atoms(&atoms)?;
        let touched: Vec<i64> = g.order.clone();
        if !touched.is_empty() {
            let roots: Vec<(i64, i64)> = touched.iter().map(|&x| (x, g.root(x))).collect();
            res.merged = roots.iter().filter(|(x, r)| x != r).count() as u64;
            self.fold_people(c, &roots, &fields)?;
            res.records = touched.len() as u64 - res.merged;
            let moved: Vec<(i64, i64)> = roots.iter().copied().filter(|(x, r)| x != r).collect();
            let new_rows = c.rows(&format!("select *, {PERSON_KEY_SQL} as key from m_new"), &[])?;
            let key_of: HashMap<i64, Option<String>> = new_rows.iter().filter_map(|r| Some((i(r, "id")?, s(r, "key")))).collect();
            rewire(&self.pg, &moved.iter().map(|&(x, r)| (x, r, key_of.get(&r).cloned().flatten())).collect::<Vec<_>>())?;
            let linked: HashSet<i64> = linked_ids(&self.pg, &new_rows.iter().filter_map(|r| i(r, "id")).collect::<Vec<_>>())?.into_iter().collect();
            let rows: Vec<Row> = new_rows.into_iter().filter(|r| i(r, "id").is_some_and(|x| linked.contains(&x))).collect();
            res.contacts = propagate(&self.pg, &rows, None)?;
        }
        if !company.is_empty() || !touched.is_empty() {
            self.fold_companies(c, &company, !touched.is_empty())?;
        }
        // The search table: the people recomputed (and merged away) and everyone at a company whose facts changed.
        if self.search.ready() && (!touched.is_empty() || !company.is_empty()) {
            c.run("create or replace temp table m_sids (id bigint)")?;
            if !touched.is_empty() {
                c.run(&format!("insert into m_sids select unnest([{}]::bigint[])", join_ids(&touched)))?;
            }
            if !company.is_empty() {
                c.run(&format!(
                    "insert into m_sids select id from {} where company_domain in (select substr(key, 3) from m_ck where starts_with(key, 'd:'))",
                    self.store.visible_sql()
                ))?;
            }
            self.search.refresh(c, "m_sids", &self.store.visible_sql(), Some(&self.companies.sql()))?;
        }
        // The people these changes touched are re-merged by the next rebuild.
        if !touched.is_empty() {
            self.mark_dirty(c, &format!("(select unnest([{}]::bigint[]) as id)", join_ids(&touched)))?;
        }
        if !unmerges.is_empty() {
            if let Some(p) = on_progress {
                p(&format!("Splitting {} undone merges back into separate records", en_gb(unmerges.len() as f64)));
            }
            let (records, contacts) = self.split_undone(c, &unmerges)?;
            res.unmerged += records;
            res.contacts += contacts;
        }
        Ok(())
    }

    /// Recomputes these records (id -> root after merges) with these field changes on top; writes the delta and extends
    /// the indexes. Leaves m_old and m_new.
    fn fold_people(&self, c: &DuckConn, alias: &[(i64, i64)], fields: &[Value]) -> Result<(), String> {
        fill_alias(c, alias)?;
        self.load_changes(c, "m_chg", fields, "g varchar, field varchar, value varchar, tok varchar")?;
        c.run(&format!("create or replace temp table m_old as select * from {} where id in (select id from m_alias)", self.store.visible_sql()))?;
        let input = format!(
            "(select * from {}
      union all by name select * from {})",
            record_candidates("(select o.*, a.root from m_old o join m_alias a on a.id = o.id)", Some("'i:' || root")),
            change_candidates("m_chg")
        );
        c.run(&format!("create or replace temp table m_new as {}", merged_people_sql(&merge_group_sql(&input, &[]), "null::bigint", &[])))?;
        self.store.write_delta(
            c,
            "(select *, false as deleted from m_new union all by name
        select o.*, true as deleted from m_old o join m_alias a on a.id = o.id where a.root <> a.id)",
        )?;
        let removed: Vec<i64> = alias.iter().filter(|(id, root)| root != id).map(|(id, _)| *id).collect();
        self.indexes.append(c, "m_new", &removed)?;
        Ok(())
    }

    /// Loads rows (JSON objects) into a DuckDB temp table through a JSON file.
    fn load_changes(&self, c: &DuckConn, table: &str, rows: &[Value], columns: &str) -> Result<(), String> {
        c.run(&format!("create or replace temp table {table} ({columns})"))?;
        if rows.is_empty() {
            return Ok(());
        }
        let dir = self.store.root.join("tmp");
        std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
        let file = dir.join(format!("{table}-{}-{}.json", std::process::id(), now_ms()));
        std::fs::write(&file, rows.iter().map(Value::to_string).collect::<Vec<_>>().join("\n")).map_err(|e| e.to_string())?;
        let cols: Vec<(String, String)> = columns
            .split(',')
            .filter_map(|x| {
                let mut it = x.split_whitespace();
                Some((it.next()?.to_string(), it.next()?.to_uppercase()))
            })
            .collect();
        let out = c.run(&format!(
            "insert into {table} select * from read_json({}, format = 'newline_delimited', columns = {{{}}})",
            lit_path(&file),
            cols.iter().map(|(n, t)| format!("'{n}': '{t}'")).collect::<Vec<_>>().join(", ")
        ));
        let _ = std::fs::remove_file(&file);
        out
    }

    // ------------------------------------------------------------------ companies

    /// Company merges: key -> root key (a domain key wins over a name key, then the smaller key), as m_calias.
    fn company_alias(&self, c: &DuckConn) -> Result<(), String> {
        let r = self.pg.query(
            "select m.record_key as a, m.value as b from public.directory_changes m
       where m.record_type = 'company' and m.kind = 'merge' and m.value is not null
         and not exists (select 1 from public.directory_changes u where u.kind = 'unmerge' and u.detail ->> 'merge' = m.id::text)",
            &[],
        )?;
        let mut parent: HashMap<String, String> = HashMap::new();
        let mut order: Vec<String> = vec![];
        let better = |x: &str, y: &str| {
            let d = |k: &str| if k.starts_with("d:") { 0 } else { 1 };
            let diff = d(x) - d(y);
            if diff != 0 {
                diff < 0
            } else {
                x < y
            }
        };
        let find = |parent: &HashMap<String, String>, x: &str| -> String {
            let mut k = x.to_string();
            while let Some(p) = parent.get(&k) {
                if *p == k {
                    break;
                }
                k = p.clone();
            }
            k
        };
        for row in &r {
            let (a, b) = (s(row, "a").unwrap_or_default(), s(row, "b").unwrap_or_default());
            let (ra, rb) = (find(&parent, &a), find(&parent, &b));
            if ra == rb {
                continue;
            }
            let (child, root) = if better(&ra, &rb) { (rb, ra) } else { (ra, rb) };
            if parent.insert(child.clone(), root).is_none() {
                order.push(child);
            }
        }
        c.run("create or replace temp table m_calias (key varchar, root varchar)")?;
        let pairs: Vec<(String, String)> = order.iter().map(|k| (k.clone(), find(&parent, k))).filter(|(k, v)| k != v).collect();
        for part in pairs.chunks(5000) {
            c.run(&format!("insert into m_calias values {}", part.iter().map(|(k, v)| format!("({}, {})", lit(k), lit(v))).collect::<Vec<_>>().join(", ")))?;
        }
        Ok(())
    }

    /// Company change rows (edits and findings) for these keys, or all, as wide rows in m_cchg.
    fn company_changes(&self, c: &DuckConn, keys: Option<&[String]>) -> Result<(), String> {
        let fields: Vec<&str> = COMPANY_FIELDS.to_vec();
        let sql = format!(
            "select id, record_key as key, field, value, source, confidence, verified, (extract(epoch from made_at) * 1000)::bigint::text as at
       from public.directory_changes where record_type = 'company' and kind in ('edit', 'finding') and field = any($1::text[]) {}",
            if keys.is_some() { "and record_key = any($2::text[])" } else { "" }
        );
        let r = match keys {
            Some(k) => self.pg.query(&sql, &[json!(fields), json!(k)])?,
            None => self.pg.query(&sql, &[json!(fields)])?,
        };
        let rows: Vec<Value> = r
            .iter()
            .map(|x| {
                let at: f64 = s(x, "at").and_then(|t| t.parse().ok()).unwrap_or(0.0);
                json!({
                    "key": s(x, "key"),
                    "field": s(x, "field"),
                    "value": s(x, "value").unwrap_or_default(),
                    "tok": token(&s(x, "source").unwrap_or_default(), at, b(x, "verified"), Some(f(x, "confidence")), s(x, "id").as_deref()),
                })
            })
            .collect();
        self.load_changes(c, "m_cchg_long", &rows, "key varchar, field varchar, value varchar, tok varchar")?;
        c.run(&format!(
            "create or replace temp table m_cchg_db as select key, 0::bigint as sk, tok, {} from m_cchg_long",
            COMPANY_FIELDS.iter().map(|f| format!("case when field = '{f}' then value end as {f}")).collect::<Vec<_>>().join(", ")
        ))?;
        // Company-only datasets (1.1.02, People Data Labs' free company dataset): read where they are, never copied into
        // memory. Their files are sorted by key, so a short key list skips most of each file (row-group statistics).
        let files = self.company_source_files();
        let sources = if files.is_empty() {
            String::new()
        } else {
            let filter = match keys {
                Some(k) if k.len() <= 2000 => {
                    let list = k.iter().map(|x| lit(x)).collect::<Vec<_>>().join(", ");
                    format!(" where key in ({})", if list.is_empty() { "null".to_string() } else { list })
                }
                Some(_) => " where key in (select key from m_ck)".to_string(),
                None => String::new(),
            };
            format!(
                " union all by name select key, sk, tok, {} from read_parquet([{}], union_by_name = true){filter}",
                COMPANY_FIELDS.join(", "),
                files.iter().map(|f| lit(f)).collect::<Vec<_>>().join(", ")
            )
        };
        c.run(&format!("create or replace temp view m_cchg as select * from m_cchg_db{sources}"))
    }

    /// Where company-only datasets keep their rows (one Parquet file per dataset).
    pub fn company_source_root(&self) -> PathBuf {
        files::company_source_root(&self.companies.root)
    }

    /// The company-only datasets' files.
    pub fn company_source_files(&self) -> Vec<String> {
        files::company_source_files(&self.companies.root)
    }

    /// Rows in the company-only datasets (their counts are kept next to the files), for sizing the company build.
    pub fn company_source_rows(&self) -> f64 {
        files::company_source_rows(&self.companies.root)
    }

    /// Brings companies up to date after a batch: the companies of the people in m_old / m_new and of these company changes.
    fn fold_companies(&self, c: &DuckConn, changes: &[Pending], people_changed: bool) -> Result<(), String> {
        self.company_alias(c)?;
        let mut keys: Vec<String> = changes.iter().map(|p| p.record_key.clone()).collect();
        for p in changes {
            if p.kind == "merge" {
                if let Some(v) = p.value.as_ref().filter(|v| !v.is_empty()) {
                    keys.push(v.clone());
                }
            }
        }
        let keys = dedup(keys);
        c.run("create or replace temp table m_ck (key varchar)")?;
        if !keys.is_empty() {
            c.run(&format!("insert into m_ck values {}", keys.iter().map(|k| format!("({})", lit(k))).collect::<Vec<_>>().join(", ")))?;
        }
        if people_changed {
            c.run(&format!(
                "insert into m_ck select distinct {COMPANY_KEY_SQL} from (select * from m_old union all by name select * from m_new) where {COMPANY_KEY_SQL} is not null"
            ))?;
        }
        c.run("insert into m_ck select root from m_calias where key in (select key from m_ck) union select key from m_calias where root in (select key from m_ck)")?;
        c.run("create or replace temp table m_ck as select distinct key from m_ck")?;
        if self.companies.manifest().base.is_none() {
            return self.build_companies(c);
        }
        let keys: Vec<String> = c.rows("select key from m_ck", &[])?.iter().filter_map(|r| s(r, "key")).collect();
        self.company_changes(c, Some(&keys))?;
        self.companies.update(c, &self.people_for_companies("m_ck"), "m_cchg", "m_calias", "m_ck", self.company_batch_rows() / 2.0)?;
        Ok(())
    }

    /// People whose company key (before aliases) is in `keys`, read without working out every person's key.
    fn people_for_companies(&self, keys: &str) -> String {
        format!(
            "(select * from {}
      where company_domain in (select substr(key, 3) from {keys} where starts_with(key, 'd:'))
         or (company_domain is null and company_name is not null and co_key(company_name) in (select split_part(substr(key, 3), '|', 1) from {keys} where starts_with(key, 'n:'))))",
            self.store.visible_sql()
        )
    }

    /// Rows (people and company-only source rows) merged into companies in one go: 1.5M at a 2 GB cap, fewer under a
    /// smaller one (1M rows at once ran out of memory at 488 MB; the aggregates per company hold text and spill
    /// badly). Updates after a batch of changes take half (the batch's own tables are still held).
    fn company_batch_rows(&self) -> f64 {
        ((1_500_000.0 * parse_bytes(self.store.duck.memory_limit())) / 2f64.powi(31)).floor().max(100_000.0)
    }

    /// Builds every company from the people, the company change rows and the company-only datasets.
    pub fn build_companies(&self, c: &DuckConn) -> Result<(), String> {
        self.company_alias(c)?;
        self.company_changes(c, None)?;
        // Buckets are sized by every row the build reads: the people and the company-only datasets.
        let rows = self.store.manifest().totals.people as f64 + self.company_source_rows();
        self.companies.build(c, &self.store.visible_sql(), "m_cchg", "m_calias", rows, self.company_batch_rows())?;
        self.log_company_fill(c);
        Ok(())
    }

    /// The share of companies (with people) that have each fact, in the log after a full build, so coverage can be
    /// measured (docs/gaps-2026-12.md G3). One pass over the companies' few columns; a failure only skips the line.
    pub fn company_fill(&self, c: &DuckConn) -> Result<Value, String> {
        let r = c.rows(
            &format!(
                "select count(*) as companies, count(name) as name, count(industry) as industry, count(employees_num(employees)) as employees,
                   count(revenue) as revenue, count(founded) as founded, count(linkedin_url) as linkedin_url,
                   count(*) filter (where employees_num(employees) is null and visible_people > 0) as size_from_people
                 from {} where people > 0",
                self.companies.sql()
            ),
            &[],
        )?;
        let row = r.into_iter().next().unwrap_or_default();
        let n = row.get("companies").and_then(Value::as_f64).unwrap_or(0.0);
        let mut out = serde_json::Map::new();
        out.insert("companies".into(), json!(n));
        for f in ["name", "industry", "employees", "revenue", "founded", "linkedin_url", "size_from_people"] {
            let k = row.get(f).and_then(Value::as_f64).unwrap_or(0.0);
            out.insert(format!("{f}_pct"), json!(if n > 0.0 { (k * 1000.0 / n).round() / 10.0 } else { 0.0 }));
        }
        Ok(Value::Object(out))
    }

    fn log_company_fill(&self, c: &DuckConn) {
        if let Ok(v) = self.company_fill(c) {
            self.info("directory: company fill rates", v);
        }
    }

    // ------------------------------------------------------------------ after an import

    /// After an import switched to its new version: extend (or build) the key indexes, update companies, look for the
    /// same people and companies under other keys (merging the sure ones, listing the rest for review) and refresh
    /// contacts linked to people the import changed. New people have ids from `new_from`; `touched_file` lists the
    /// ids of people the import changed. `on_progress(detail, percent)`.
    pub fn after_import(&self, new_from: i64, touched_file: Option<&Path>, on_progress: &(dyn Fn(&str, f64) + Sync), should_stop: Option<&(dyn Fn() -> bool + Sync)>) -> Result<AfterImport, String> {
        let out = self.store.with_lock(|| self.after_import_locked(new_from, touched_file, on_progress, should_stop))?;
        if out.auto_merged > 0 || self.pending_count()? > 0 {
            on_progress(&format!("Merging {} people and companies found under other keys", en_gb(out.auto_merged as f64)), 95.0);
            self.apply_pending(None, None, None)?;
        }
        Ok(out)
    }

    fn after_import_locked(&self, new_from: i64, touched_file: Option<&Path>, on_progress: &(dyn Fn(&str, f64) + Sync), should_stop: Option<&(dyn Fn() -> bool + Sync)>) -> Result<AfterImport, String> {
        let mut c = self.connect()?;
        self.ensure_source_layer(&c)?;
        let touched = match touched_file.filter(|f| f.exists()) {
            Some(f) => format!("(select id from read_parquet({}))", lit_path(f)),
            None => "(select null::bigint as id where false)".to_string(),
        };
        // A view, not a copy: after a first import the scope is the whole directory.
        let scope_sql = format!("create or replace temp view m_scope as select * from {} where id >= {new_from} or id in {touched}", self.store.visible_sql());
        c.run(&scope_sql)?;
        let scope_n = first_num(&c.rows("select count(*) as n from m_scope", &[])?, "n");
        let total = self.store.manifest().totals.people as f64;
        // The next rebuild re-merges these people only (a first import starts the rebuild state as merged now).
        if self.rebuild_state().trust.is_none() && scope_n >= total {
            self.reset_rebuild_state()?;
        } else {
            self.mark_dirty(&c, "m_scope")?;
        }
        let people = self.store.visible_sql();
        // 1. Indexes: a full build when most of the directory is new, else the new keys are appended.
        let im = self.indexes.manifest();
        if im.as_ref().is_none_or(|m| m.appends >= 16) || scope_n > total * 0.3 {
            on_progress(&format!("Building key indexes for {} people", en_gb(total)), 0.0);
            self.indexes.build(&c, &people, total, &mut |d, t, ix| {
                on_progress(&format!("Building key indexes: {} ({} of {t})", ix.replacen('_', " + ", 1), (d + 1).min(t)), (d as f64 / t as f64) * 40.0)
            })?;
        } else {
            on_progress(&format!("Adding {} people to the key indexes", en_gb(scope_n)), 10.0);
            self.indexes.append(&c, "m_scope", &[])?;
        }
        // 2. Companies.
        on_progress("Updating merged companies", 40.0);
        if self.companies.manifest().base.is_none() || scope_n > total * 0.05 {
            self.build_companies(&c)?;
        } else {
            c.run("create or replace temp table m_old as select * from m_scope where false; create or replace temp table m_new as select * from m_scope")?;
            // (scope is under 5% of the directory here)
            self.fold_companies(&c, &[], true)?;
        }
        // The search table: built again after a big import, else the new and changed people are refreshed.
        if !self.search.ready() || scope_n > total * 0.05 || self.search.manifest().delta.len() >= 50 {
            on_progress(&format!("Building the search table for {} people", en_gb(total)), 47.0);
            let cc = &c;
            self.search.build(cc, &people, Some(&self.companies.sql()), &mut |sql| {
                run_with_progress(
                    cc,
                    sql,
                    &|q: QueryProgress| on_progress(&format!("Building the search table{}", pct(q)), 47.0 + (q.percent.unwrap_or(0.0) / 100.0) * 8.0),
                    Duration::from_millis(500),
                    should_stop,
                )
            })?;
        } else {
            on_progress(&format!("Updating the search table for {} people", en_gb(scope_n)), 50.0);
            self.search.refresh(&c, "(select id from m_scope)", &people, Some(&self.companies.sql()))?;
        }
        // A fresh connection (and, past its cap, a fresh DuckDB process) for matching: the builds above leave memory
        // behind in the process that only a restart gives back.
        drop(c);
        self.store.duck.relieve();
        c = self.connect()?;
        c.run(&scope_sql)?;
        // 3. Duplicates under other keys.
        on_progress(&format!("Looking for the same people under other keys ({} new or changed)", en_gb(scope_n)), 55.0);
        let near = scope_n <= NEAR_MATCH_MAX_SCOPE as f64;
        if !near {
            self.info("directory: near-match pass skipped for a batch this large", json!({ "people": scope_n }));
        }
        let pairs = person_pairs(&c, &self.indexes, "m_scope", &people, near, &self.store.root.join("tmp"))?;
        let sep = self.separated()?;
        // Pairs whose merge staff undid are listed for review again, never merged automatically.
        let undid = self.unmerged_pairs()?;
        let pair_ids = dedup(pairs.iter().flat_map(|p| [p.a, p.b]));
        let key_rows = c.rows(
            &format!("select id, {PERSON_KEY_SQL} as key from {people} where id in ({})", if pair_ids.is_empty() { "null".into() } else { join_ids(&pair_ids) }),
            &[],
        )?;
        let key_of: HashMap<i64, Option<String>> = key_rows.iter().filter_map(|r| Some((i(r, "id")?, s(r, "key")))).collect();
        let pair_key = |a: &str, b: &str| format!("{a}\n{b}");
        let mut merges: Vec<ChangeInput> = vec![];
        let mut review: Vec<ReviewPair> = vec![];
        for p in &pairs {
            let (Some(Some(a)), Some(Some(b))) = (key_of.get(&p.a), key_of.get(&p.b)) else { continue };
            if sep.contains(&pair_key(a, b)) || sep.contains(&pair_key(b, a)) {
                continue;
            }
            if p.score >= AUTO_MERGE && !undid.contains(&pair_key(a, b)) {
                merges.push(ChangeInput {
                    record_key: b.clone(),
                    person_id: Some(p.b),
                    kind: "merge".into(),
                    value: Some(a.clone()),
                    source: "match".into(),
                    confidence: Some(p.score),
                    detail: Some(json!({ "reasons": p.reasons })),
                    ..Default::default()
                });
            } else {
                review.push(ReviewPair { a: a.clone(), b: b.clone(), a_id: p.a, b_id: p.b, score: p.score, reasons: p.reasons.clone() });
            }
        }
        on_progress("Looking for the same companies under other names", 75.0);
        c.run(&format!("create or replace temp table m_sck as select distinct {COMPANY_KEY_SQL} as key from m_scope"))?;
        let cpairs = company_pairs(&c, &self.companies.sql(), if scope_n > total * 0.3 { None } else { Some("m_sck") })?;
        for p in &cpairs {
            if sep.contains(&pair_key(&p.a, &p.b)) || sep.contains(&pair_key(&p.b, &p.a)) {
                continue;
            }
            if p.score >= AUTO_MERGE && !undid.contains(&pair_key(&p.a, &p.b)) {
                merges.push(ChangeInput {
                    record_type: Some("company".into()),
                    record_key: p.b.clone(),
                    kind: "merge".into(),
                    value: Some(p.a.clone()),
                    source: "match".into(),
                    confidence: Some(p.score),
                    detail: Some(json!({ "reasons": p.reasons })),
                    ..Default::default()
                });
            }
        }
        self.add_changes(&merges)?;
        let company_review: Vec<Value> = cpairs
            .iter()
            .filter(|p| p.score < AUTO_MERGE || undid.contains(&pair_key(&p.a, &p.b)))
            .take(MAX_REVIEW)
            .map(|p| json!({ "a": p.a, "b": p.b, "a_id": null, "b_id": null, "score": p.score, "reasons": p.reasons }))
            .collect();
        review.truncate(MAX_REVIEW);
        // The pair-assist step (local AI), when there is one: before the pairs are stored. Pairs it doesn't reach (the
        // job stopped) are stored as the rules scored them and looked at later (assist_open_pairs).
        if match_hooks().pair_assist.is_some() && super::dup_ai::assist_inline() {
            let on = |done: usize, total: usize| on_progress(&format!("Checking possible duplicates with local AI ({} of {})", en_gb(done as f64), en_gb(total as f64)), 72.0);
            let stop = || should_stop.is_some_and(|f| f());
            if let Err(e) = self.assist_pairs(&mut review, &on, Some(&stop)) {
                self.warn("directory: the pair-assist step failed; pairs stored as the rules scored them", json!({ "error": e }));
            }
        }
        let review: Vec<Value> = review.iter().map(|p| json!({ "a": p.a, "b": p.b, "a_id": p.a_id, "b_id": p.b_id, "score": p.score, "reasons": p.reasons })).collect();
        let reviewed = self.save_candidates("person", &review)? + self.save_candidates("company", &company_review)?;
        // 4. Contacts linked to people the import changed.
        on_progress("Updating linked workspace contacts", 90.0);
        let changed: Vec<i64> = c.rows(&format!("select id from {touched}"), &[])?.iter().filter_map(|r| i(r, "id")).collect();
        let linked = linked_ids(&self.pg, &changed)?;
        let mut contacts = 0;
        if !linked.is_empty() {
            contacts = propagate(&self.pg, &c.rows(&format!("select * from {people} where id in ({})", join_ids(&linked)), &[])?, None)?;
        }
        // Changes that couldn't find their record before may find it now.
        self.pg.query("delete from climbos_local.directory_applied where not resolved", &[])?;
        c.run("drop view if exists m_scope; drop table if exists m_sck")?;
        Ok(AfterImport { auto_merged: merges.len() as u64, review: reviewed, contacts })
    }

    /// The pair-assist step (local AI, matching.rs MatchHooks) on the review-band pairs among these: it may move a
    /// score within the band (never to a merge), add a reason with a line of explanation, or say it isn't sure. Each
    /// pair it looked at is recorded (climbos_local.directory_match_assist), so a stopped step carries on with the
    /// rest. Returns how many it looked at; without the hook, nothing happens.
    pub fn assist_pairs(&self, pairs: &mut [ReviewPair], on_progress: &dyn Fn(usize, usize), should_stop: Option<&dyn Fn() -> bool>) -> Result<usize, String> {
        let Some(assist) = match_hooks().pair_assist else { return Ok(0) };
        let band: Vec<usize> = (0..pairs.len()).filter(|i| pairs[*i].score >= REVIEW && pairs[*i].score < AUTO_MERGE).collect();
        let mut done = 0;
        for chunk in band.chunks(ASSIST_BATCH) {
            if should_stop.is_some_and(|f| f()) {
                break;
            }
            on_progress(done, band.len());
            let ids = dedup(chunk.iter().flat_map(|i| [pairs[*i].a_id, pairs[*i].b_id]));
            let c = self.connect()?;
            let rows = c.rows(&format!("select * exclude (prov) from {} where id in ({})", self.store.visible_sql(), join_ids(&ids)), &[])?;
            drop(c);
            let by_id: HashMap<i64, Map<String, Value>> = rows.into_iter().filter_map(|r| Some((i(&r, "id")?, r))).collect();
            let items: Vec<AssistPair> = chunk
                .iter()
                .map(|i| {
                    let p = &pairs[*i];
                    AssistPair {
                        a: p.a_id,
                        b: p.b_id,
                        score: p.score,
                        reasons: p.reasons.clone(),
                        person_a: by_id.get(&p.a_id).cloned().unwrap_or_default(),
                        person_b: by_id.get(&p.b_id).cloned().unwrap_or_default(),
                    }
                })
                .collect();
            // A step paused part way (the Mac is no longer idle and plugged in) stops here, like a stop: the pairs it
            // didn't reach are looked at later.
            let answers = match assist(&items) {
                Err(e) if e == ASSIST_PAUSED => break,
                other => other?,
            };
            let mut notes: Vec<Value> = vec![];
            // Fewer answers than pairs: the step paused after those; the rest aren't recorded and are looked at later.
            let short = answers.len() < chunk.len();
            for (n, i) in chunk.iter().enumerate().take(answers.len()) {
                let ans = answers[n].clone();
                let p = &mut pairs[*i];
                let before = p.score;
                if let Some(sc) = ans.score {
                    p.score = clamp_assist_score(sc);
                }
                let (reason, explanation) = match ans.reason {
                    Some((r, e)) => (Some(r), Some(e)),
                    None => (None, ans.explanation.clone()),
                };
                let verdict = ans.verdict.map(|v| v.as_str());
                if let Some(r) = &reason {
                    if !p.reasons.contains(r) {
                        p.reasons.push(r.clone());
                    }
                }
                notes.push(json!({ "a": p.a, "b": p.b, "sb": before, "sa": p.score, "r": reason, "e": explanation, "ns": ans.not_sure, "v": verdict }));
            }
            self.pg.query(
                "insert into climbos_local.directory_match_assist (record_type, a_key, b_key, score_before, score_after, reason, explanation, not_sure, verdict)
                 select 'person', x.a, x.b, x.sb, x.sa, left(x.r, 200), left(x.e, 300), coalesce(x.ns, false), x.v
                 from jsonb_to_recordset($1::jsonb) as x(a text, b text, sb real, sa real, r text, e text, ns boolean, v text)
                 on conflict (record_type, a_key, b_key) do update set score_before = excluded.score_before, score_after = excluded.score_after,
                   reason = excluded.reason, explanation = excluded.explanation, not_sure = excluded.not_sure, verdict = excluded.verdict, assisted_at = now()",
                &[Value::String(Value::Array(notes).to_string())],
            )?;
            done += answers.len().min(chunk.len());
            if short {
                break;
            }
        }
        on_progress(done, band.len());
        Ok(done)
    }

    /// The pair-assist step on the stored review-band pairs it hasn't looked at yet (a step that stopped, or pairs
    /// from before there was one). Returns how many it looked at.
    pub fn assist_open_pairs(&self, on_progress: &dyn Fn(usize, usize), should_stop: Option<&dyn Fn() -> bool>) -> Result<usize, String> {
        if match_hooks().pair_assist.is_none() {
            return Ok(0);
        }
        const WAITING: &str = "from public.directory_match_candidates c where c.status = 'open' and c.record_type = 'person' and c.a_id is not null and c.b_id is not null
           and c.score >= 0.7 and c.score < 0.95
           and not exists (select 1 from climbos_local.directory_match_assist x where x.record_type = c.record_type and x.a_key = c.a_key and x.b_key = c.b_key)";
        let total = self.pg.value(&format!("select count(*)::int as n {WAITING}"), &[], "n")?.as_u64().unwrap_or(0) as usize;
        let mut done = 0;
        loop {
            if should_stop.is_some_and(|f| f()) {
                break;
            }
            let rows = self.pg.query(&format!("select c.id::text as id, c.a_key, c.b_key, c.a_id::text as a_id, c.b_id::text as b_id, c.score, c.reasons {WAITING} order by c.score desc, c.id limit 500"), &[])?;
            if rows.is_empty() {
                break;
            }
            let mut list: Vec<ReviewPair> = rows
                .iter()
                .filter_map(|r| {
                    Some(ReviewPair {
                        a: s(r, "a_key")?,
                        b: s(r, "b_key")?,
                        a_id: s(r, "a_id").and_then(|x| x.parse().ok())?,
                        b_id: s(r, "b_id").and_then(|x| x.parse().ok())?,
                        score: f(r, "score"),
                        reasons: str_list(r, "reasons"),
                    })
                })
                .collect();
            let base = done;
            let on = |d: usize, _t: usize| on_progress(base + d, total.max(base + d));
            let n = self.assist_pairs(&mut list, &on, should_stop)?;
            if n == 0 {
                break;
            }
            let updates: Vec<Value> = list.iter().map(|p| json!({ "a": p.a, "b": p.b, "score": p.score, "reasons": p.reasons })).collect();
            self.pg.query(
                "update public.directory_match_candidates c set score = x.score, reasons = x.reasons
                 from jsonb_to_recordset($1::jsonb) as x(a text, b text, score real, reasons jsonb)
                 where c.record_type = 'person' and c.a_key = x.a and c.b_key = x.b and c.status = 'open'",
                &[Value::String(Value::Array(updates).to_string())],
            )?;
            done += n;
        }
        Ok(done)
    }

    /// Pairs staff said are different (never merged automatically), as "a\nb".
    fn separated(&self) -> Result<HashSet<String>, String> {
        let r = self.pg.query(
            "select record_key as a, value as b from public.directory_changes where kind = 'separate'
       union select a_key, b_key from public.directory_match_candidates where status = 'separate'",
            &[],
        )?;
        Ok(r.iter().map(|x| format!("{}\n{}", s(x, "a").unwrap_or_default(), s(x, "b").unwrap_or_default())).collect())
    }

    /// Pairs (either way round, as "a\nb") whose merge was undone.
    fn unmerged_pairs(&self) -> Result<HashSet<String>, String> {
        let r = self.pg.query("select record_key as a, value as b from public.directory_changes where kind = 'unmerge' and value is not null", &[])?;
        let mut out = HashSet::new();
        for x in r {
            let (a, b) = (s(&x, "a").unwrap_or_default(), s(&x, "b").unwrap_or_default());
            out.insert(format!("{a}\n{b}"));
            out.insert(format!("{b}\n{a}"));
        }
        Ok(out)
    }

    /// Adds pairs to the review list (a, b, a_id, b_id, score, reasons). Returns the rows written.
    fn save_candidates(&self, record_type: &str, list: &[Value]) -> Result<u64, String> {
        if list.is_empty() {
            return Ok(0);
        }
        Ok(self.pg.execute(
            "insert into public.directory_match_candidates (record_type, a_key, b_key, a_id, b_id, score, reasons)
       select $1, a, b, a_id, b_id, score, reasons from jsonb_to_recordset($2::jsonb) as x(a text, b text, a_id bigint, b_id bigint, score real, reasons jsonb)
       on conflict (record_type, a_key, b_key) do update set score = excluded.score, reasons = excluded.reasons, a_id = excluded.a_id, b_id = excluded.b_id
         where public.directory_match_candidates.status = 'open'",
            &[json!(record_type), Value::String(Value::Array(list.to_vec()).to_string())],
        )?)
    }

    // ------------------------------------------------------------------ full rebuild and recompute

    /// Every merge decision still standing (not undone) as id -> root id (smallest id of each group), over source-row
    /// person ids. A merge folded in on this Mac is resolved from directory_merge_ids; one not folded in yet, through
    /// the current records; one folded in before those were kept, from the source rows that carry its keys (and kept).
    fn person_alias(&self, c: &DuckConn) -> Result<Vec<(i64, i64)>, String> {
        let r = self.pg.query(
            "select m.id::text as id, m.record_key as b, m.value as a, m.person_id::text as pid, x.a_id::text as a_id, x.b_id::text as b_id, coalesce(ap.resolved, false) as applied
       from public.directory_changes m
       left join climbos_local.directory_merge_ids x on x.change_id = m.id
       left join climbos_local.directory_applied ap on ap.change_id = m.id
       where m.record_type = 'person' and m.kind = 'merge' and m.value is not null
         and not exists (select 1 from public.directory_changes u where u.kind = 'unmerge' and u.detail ->> 'merge' = m.id::text)",
            &[],
        )?;
        if r.is_empty() {
            return Ok(vec![]);
        }
        let mut pairs: Vec<(i64, i64)> = vec![];
        let mut fresh: Vec<MergeRow> = vec![];
        let mut old: Vec<MergeRow> = vec![];
        for x in r.iter().map(merge_row_of) {
            match (x.a_id.as_deref().and_then(safe_int), x.b_id.as_deref().and_then(safe_int)) {
                (Some(a), Some(b)) => pairs.push((a, b)),
                _ if x.applied => old.push(x),
                _ => fresh.push(x),
            }
        }
        if !fresh.is_empty() {
            let resolved = self.resolve_people(c, &dedup(fresh.iter().flat_map(|x| [x.a.clone(), x.b.clone()])))?;
            for x in &fresh {
                if let (Some(&ia), Some(&ib)) = (resolved.get(&x.a), resolved.get(&x.b)) {
                    pairs.push((ia, ib));
                }
            }
        }
        if !old.is_empty() {
            pairs.extend(self.backfill_atoms(c, &old)?.into_iter().map(|(_, a)| (a.a_id, a.b_id)));
        }
        let mut g = Groups::default();
        for (ia, ib) in pairs {
            let (ra, rb) = (g.root(ia), g.root(ib));
            if ra != rb {
                let (hi, lo) = (ra.max(rb), ra.min(rb));
                if g.parent.insert(hi, lo).is_none() {
                    g.order.push(hi);
                }
            }
        }
        Ok(g.order.iter().map(|&id| (id, g.root(id))).filter(|(id, root)| id != root).collect())
    }

    /// Keeps both sides of merges as they were folded in (source-row ids), for rebuilds and undo.
    fn record_atoms(&self, list: &[(String, Atom)]) -> Result<(), String> {
        for part in list.chunks(5000) {
            let rows: Vec<Value> = part.iter().map(|(id, a)| json!({ "change_id": id, "a_id": a.a_id, "b_id": a.b_id })).collect();
            self.pg.query(
                "insert into climbos_local.directory_merge_ids (change_id, a_id, b_id) select x.change_id, x.a_id, x.b_id
         from jsonb_to_recordset($1::jsonb) as x(change_id uuid, a_id bigint, b_id bigint) on conflict (change_id) do nothing",
                &[Value::String(Value::Array(rows).to_string())],
            )?;
        }
        Ok(())
    }

    /// Merges folded in before their sides were kept: each key is the source-row person id that first carried it (the
    /// id its record had before it was merged), the merged-away side falling back to the id the merge was made against.
    fn backfill_atoms(&self, c: &DuckConn, list: &[MergeRow]) -> Result<Vec<(String, Atom)>, String> {
        let atoms = self.atoms_of(c, &dedup(list.iter().flat_map(|x| [x.a.clone(), x.b.clone()])))?;
        let missing_a: Vec<String> = list.iter().filter(|x| !atoms.contains_key(&x.a)).map(|x| x.a.clone()).collect();
        let now = if missing_a.is_empty() { HashMap::new() } else { self.resolve_people(c, &missing_a)? };
        let mut out = vec![];
        for x in list {
            let a = atoms.get(&x.a).or_else(|| now.get(&x.a)).copied();
            let b = atoms.get(&x.b).copied().or_else(|| x.pid.as_deref().and_then(safe_int));
            if let (Some(a), Some(b)) = (a, b) {
                out.push((x.id.clone(), Atom { a_id: a, b_id: b }));
            }
        }
        self.record_atoms(&out)?;
        Ok(out)
    }

    /// Person keys ('e:' / 'l:') -> the person id of the first source row that carried each.
    pub fn atoms_of(&self, c: &DuckConn, keys: &[String]) -> Result<HashMap<String, i64>, String> {
        let mut out = HashMap::new();
        let emails = dedup(keys.iter().filter_map(|k| k.strip_prefix("e:")).map(str::to_string));
        let links = dedup(keys.iter().filter_map(|k| k.strip_prefix("l:")).map(str::to_string));
        if (emails.is_empty() && links.is_empty()) || self.source_files().is_empty() {
            return Ok(out);
        }
        let fill = |table: &str, values: &[String]| -> Result<(), String> {
            c.run(&format!("create or replace temp table {table} (v varchar)"))?;
            for part in values.chunks(5000) {
                c.run(&format!("insert into {table} values {}", part.iter().map(|v| format!("({})", lit(v))).collect::<Vec<_>>().join(",")))?;
            }
            Ok(())
        };
        let res = (|| {
            fill("ra_e", &emails)?;
            fill("ra_l", &links)?;
            let src = self.sources_sql(None);
            let found = c.rows(
                &format!(
                    "select k, first(person_id order by imported_at, row) as id from (
           select 'e:' || email as k, person_id, imported_at, row from {src} where email in (select v from ra_e)
           union all select 'l:' || linkedin_url as k, person_id, imported_at, row from {src} where linkedin_url in (select v from ra_l)
         ) where person_id is not null group by k"
                ),
                &[],
            )?;
            for r in found {
                if let (Some(k), Some(id)) = (s(&r, "k"), i(&r, "id")) {
                    out.insert(k, id);
                }
            }
            Ok::<(), String>(())
        })();
        c.run("drop table if exists ra_e; drop table if exists ra_l")?;
        res.map(|_| out)
    }

    /// Which of these merge rows an unmerge row has undone.
    fn undone_merges(&self, ids: &[String]) -> Result<HashSet<String>, String> {
        if ids.is_empty() {
            return Ok(HashSet::new());
        }
        let r = self.pg.query(
            "select distinct detail ->> 'merge' as id from public.directory_changes where kind = 'unmerge' and detail ->> 'merge' = any($1::text[])",
            &[json!(ids)],
        )?;
        Ok(r.iter().filter_map(|x| s(x, "id")).collect())
    }

    /// Splits the records that undone merges had joined: every source-row id of the records holding them now is
    /// recomputed from its source rows and change rows (twice: the second pass lets an edit made to a split-off record,
    /// found by its key, reach it), then workspace contacts go back to the record they were added from. Returns
    /// (records split off, contacts moved).
    fn split_undone(&self, c: &DuckConn, unmerges: &[Pending]) -> Result<(u64, u64), String> {
        let merge_ids = dedup(unmerges.iter().filter_map(|u| u.merge_id.clone()).filter(|x| !x.is_empty()));
        if merge_ids.is_empty() {
            return Ok((0, 0));
        }
        let r = self.pg.query(
            "select m.id::text as id, m.record_key as b, m.value as a, m.person_id::text as pid, x.a_id::text as a_id, x.b_id::text as b_id, coalesce(ap.resolved, false) as applied
       from public.directory_changes m
       left join climbos_local.directory_merge_ids x on x.change_id = m.id
       left join climbos_local.directory_applied ap on ap.change_id = m.id
       where m.id = any($1::uuid[]) and m.record_type = 'person' and m.kind = 'merge'",
            &[json!(merge_ids)],
        )?;
        let rows: Vec<MergeRow> = r.iter().map(merge_row_of).collect();
        let mut pairs: Vec<Atom> = rows
            .iter()
            .filter_map(|x| Some(Atom { a_id: x.a_id.as_deref().and_then(safe_int)?, b_id: x.b_id.as_deref().and_then(safe_int)? }))
            .collect();
        // Folded in before sides were kept: from the source rows. (A merge never folded in here has nothing to split.)
        let old: Vec<MergeRow> = rows.iter().filter(|x| (x.a_id.is_none() || x.b_id.is_none()) && x.applied).cloned().collect();
        if !old.is_empty() {
            pairs.extend(self.backfill_atoms(c, &old)?.into_iter().map(|(_, a)| a));
        }
        let mut ids: Vec<i64> = dedup(pairs.iter().flat_map(|p| [p.a_id, p.b_id]));
        if ids.is_empty() {
            return Ok((0, 0));
        }
        let list = join_ids(&ids);
        let holders = c.rows(
            &format!(
                "select id, merged_ids from {} where id in ({list}) or list_has_any(coalesce(merged_ids, []::bigint[]), [{list}]::bigint[])",
                self.store.visible_sql()
            ),
            &[],
        )?;
        let holder_ids: Vec<i64> = holders.iter().filter_map(|h| i(h, "id")).collect();
        for h in &holders {
            ids.extend(i(h, "id"));
            ids.extend(h.get("merged_ids").and_then(Value::as_array).map(|a| a.iter().filter_map(Value::as_i64).collect::<Vec<_>>()).unwrap_or_default());
        }
        let all = dedup(ids);
        self.recompute(c, &all)?;
        self.recompute(c, &all)?;
        let alias: HashMap<i64, i64> = self.person_alias(c)?.into_iter().collect();
        let roots = dedup(all.iter().map(|x| *alias.get(x).unwrap_or(x)));
        let contacts = self.relink(c, &dedup(holder_ids.iter().copied().chain(roots.iter().copied())), &alias)?;
        self.mark_dirty(c, &format!("(select unnest([{}]::bigint[]) as id)", join_ids(&roots)))?;
        Ok(((roots.len() as i64 - holders.len() as i64).max(0) as u64, contacts))
    }

    /// Workspace contacts linked to these records go back to the record they were added from (source.origin_key, kept
    /// by rewire(); for links rewired before that, the id they were moved from), when that record is a different one
    /// now. Their directory fields are refreshed from it. Returns the contacts moved.
    fn relink(&self, c: &DuckConn, ids: &[i64], alias: &HashMap<i64, i64>) -> Result<u64, String> {
        if ids.is_empty() {
            return Ok(0);
        }
        let r = self.pg.query(
            "select id::text, source ->> 'person_id' as pid, source ->> 'origin_key' as okey, source ->> 'origin_id' as oid, source ->> 'merged_from' as mfrom
       from public.contacts where source ->> 'kind' = 'directory' and source ->> 'person_id' = any($1::text[])",
            &[json!(ids.iter().map(|x| x.to_string()).collect::<Vec<_>>())],
        )?;
        if r.is_empty() {
            return Ok(0);
        }
        let keys = dedup(r.iter().filter_map(|x| s(x, "okey")));
        let by_key = if keys.is_empty() { HashMap::new() } else { self.resolve_people(c, &keys)? };
        let mut moves: Vec<(String, i64)> = vec![];
        for x in &r {
            let mut to = s(x, "okey").and_then(|k| by_key.get(&k).copied());
            let origin = s(x, "oid").or_else(|| s(x, "mfrom"));
            if to.is_none() {
                if let Some(o) = origin.as_deref().and_then(safe_int) {
                    to = Some(*alias.get(&o).unwrap_or(&o));
                }
            }
            if let Some(to) = to {
                if Some(to.to_string()) != s(x, "pid") {
                    moves.push((s(x, "id").unwrap_or_default(), to));
                }
            }
        }
        if moves.is_empty() {
            return Ok(0);
        }
        let targets = c.rows(
            &format!(
                "select *, {PERSON_KEY_SQL} as key from {} where id in ({})",
                self.store.visible_sql(),
                join_ids(&dedup(moves.iter().map(|m| m.1)))
            ),
            &[],
        )?;
        let key_of: HashMap<i64, Option<String>> = targets.iter().filter_map(|t| Some((i(t, "id")?, s(t, "key")))).collect();
        let ok: Vec<(String, i64)> = moves.into_iter().filter(|m| key_of.contains_key(&m.1)).collect();
        if ok.is_empty() {
            return Ok(0);
        }
        let list: Vec<Value> = ok.iter().map(|(contact, to)| json!({ "contact": contact, "to_id": to, "key": key_of.get(to).cloned().flatten() })).collect();
        self.pg.transaction(|tx| {
            tx.query("select set_config('climbos.directory_propagating', '1', true)", &[])?;
            tx.query(
                "update public.contacts c set source = (c.source - 'merged_from') || jsonb_strip_nulls(jsonb_build_object('person_id', m.to_id, 'record_key', m.key))
         from jsonb_to_recordset($1::jsonb) as m(contact uuid, to_id bigint, key text) where c.id = m.contact",
                &[Value::String(Value::Array(list).to_string())],
            )?;
            Ok::<(), super::pg::PgError>(())
        })?;
        let to_ids: HashSet<i64> = ok.iter().map(|m| m.1).collect();
        propagate(&self.pg, &targets.into_iter().filter(|t| i(t, "id").is_some_and(|x| to_ids.contains(&x))).collect::<Vec<_>>(), None)?;
        Ok(ok.len() as u64)
    }

    /// Every field change, resolved to the record it belongs to now, as m_chg (g, field, value, tok). `only`: just
    /// changes of these roots.
    fn all_field_changes(&self, c: &DuckConn, alias: &HashMap<i64, i64>, only: Option<&HashSet<i64>>) -> Result<(), String> {
        let r = self.pg.query(
            "select id, record_type, record_key, person_id::text as person_id, kind, field, value, source, confidence, verified, (extract(epoch from made_at) * 1000)::bigint::text as at
       from public.directory_changes where record_type = 'person' and kind in ('edit', 'finding') and field = any($1::text[])",
            &[json!(MERGE_FIELDS.iter().copied().chain([EMAIL_VERDICT_FIELD]).collect::<Vec<_>>())],
        )?;
        let rows: Vec<Pending> = r.iter().map(pending_of).collect();
        let resolved = self.resolve_people(c, &dedup(rows.iter().map(|p| p.record_key.clone())))?;
        let mut out = vec![];
        for p in &rows {
            let Some(id) = resolved.get(&p.record_key).copied().or_else(|| p.person_id.as_deref().and_then(safe_int)) else { continue };
            let root = *alias.get(&id).unwrap_or(&id);
            if only.is_some_and(|o| !o.contains(&root)) {
                continue;
            }
            let at: f64 = p.at.parse().unwrap_or(0.0);
            out.push(json!({
                "g": format!("i:{root}"),
                "field": p.field,
                "value": p.value.clone().unwrap_or_default(),
                "tok": token(&p.source, at, p.verified, Some(p.confidence), Some(&p.id)),
            }));
        }
        self.load_changes(c, "m_chg", &out, "g varchar, field varchar, value varchar, tok varchar")
    }

    /// Rebuilds every merged person from the source rows and change rows, in buckets so memory stays within the cap,
    /// then the indexes and companies, and refreshes linked contacts. For a change of trust ranking.
    pub fn rebuild(&self, opts: &RebuildOptions) -> Result<RebuildResult, String> {
        let out = self.rebuild_aged(opts);
        // The age day is the rebuild state's again (the new one when the rebuild finished), and the macros with it.
        *self.age_day_now.lock().unwrap() = None;
        self.load_trust()?;
        out
    }

    /// Ages datasets to today while every person is ranked again (a full rebuild, or after the ranking or a "Data as
    /// of" day changed); a rebuild of only the changed people keeps the last rebuild's day, so they rank like the rest.
    fn age_to_today(&self) -> Result<(), String> {
        *self.age_day_now.lock().unwrap() = Some(today_day());
        self.load_trust().map(|_| ())
    }

    fn rebuild_aged(&self, opts: &RebuildOptions) -> Result<RebuildResult, String> {
        self.load_trust()?;
        let state = self.rebuild_state();
        if opts.full || !state.trust.as_deref().is_some_and(|t| files::same_trust(t, &self.trust_key())) {
            self.age_to_today()?;
        }
        // Incremental when there was a rebuild (or a first import) to start from: only the people whose rows changed
        // since, plus, after a change of trust ranking, the people with more than one source or with changes (one
        // source row and nothing else can't be ranked differently).
        if !opts.full && state.trust.is_some() && self.store.manifest().people.is_some() && self.search.ready() {
            if let Some(r) = self.incremental_rebuild(opts, &state)? {
                return Ok(r);
            }
        }
        self.age_to_today()?;
        let people = self.full_rebuild(opts)?;
        Ok(RebuildResult { people, mode: "full".into(), remerged: people })
    }

    /// Every merged person from all source and change rows (a first rebuild, or when most people changed).
    fn full_rebuild(&self, opts: &RebuildOptions) -> Result<i64, String> {
        let work = self.store.root.join("tmp").join(format!("rebuild-{}", now_ms()));
        let result = self.store.with_lock(|| {
            let out = self.full_rebuild_locked(opts, &work);
            let _ = std::fs::remove_dir_all(&work);
            out
        })?;
        let (people, linked) = result;
        (opts.on_progress)("Updating linked contacts", &format!("{} linked people", en_gb(linked.len() as f64)), 96.0);
        self.propagate_ids(&linked)?;
        Ok(people)
    }

    fn full_rebuild_locked(&self, opts: &RebuildOptions, work: &Path) -> Result<(i64, Vec<i64>), String> {
        let mut c = self.connect()?;
        let every = opts.every.unwrap_or(Duration::from_millis(500));
        let halt = || opts.should_stop.is_some_and(|f| f());
        self.ensure_source_layer(&c)?;
        (opts.on_progress)("Reading source rows", "Resolving merge decisions", 2.0);
        let alias = self.person_alias(&c)?;
        fill_alias(&c, &alias)?;
        self.all_field_changes(&c, &alias.iter().copied().collect(), None)?;
        let r = c.rows(&format!("select count(*) as n, max(person_id) as hi from {}", self.sources_sql(None)), &[])?;
        let src_rows = first_num(&r, "n");
        let hi = r.first().and_then(|x| i(x, "hi"));
        // One pass splits every source row (and change row) by its person's block of 1M ids (the person it was merged
        // into, for merged people); then each block is merged on its own, in id ranges of about 150k rows (the
        // per-field aggregates hold text and don't spill well). Memory doesn't grow with the directory, and no step
        // reads all source rows more than once.
        const BLOCK: i64 = 1_000_000;
        let blocks = (((hi.unwrap_or(0) + 1) as f64 / BLOCK as f64).ceil() as u64).max(1);
        std::fs::create_dir_all(work.join("merged")).map_err(|e| e.to_string())?;
        (opts.on_progress)("Reading source rows", &format!("Splitting {} source rows into {blocks} blocks of people", en_gb(src_rows)), 5.0);
        let split = work.join("split");
        let mut pc = PartitionedCopy::new(
            format!(
                "select * from (
             {}
             union all by name
             select *, try_cast(substr(g, 3) as bigint) as rid, try_cast(substr(g, 3) as bigint) // {BLOCK} as blk from {})",
                source_candidates(&self.sources_sql(None), Some(BLOCK)),
                change_candidates("m_chg")
            ),
            "blk",
            blocks,
            &split,
            work.join("split-groups"),
            "format parquet, compression zstd, row_group_size 20000",
        );
        pc.threads = self.store.duck.threads();
        {
            let cc = &c;
            let stop = |q: QueryProgress| {
                (opts.on_progress)("Reading source rows", &format!("Splitting source rows into blocks of people · {}%", q.percent.unwrap_or(0.0).round()), 5.0 + (q.percent.unwrap_or(0.0) / 100.0) * 15.0)
            };
            let halt_sync = || opts.should_stop.is_some_and(|f| f());
            partitioned_copy(cc, &pc, &mut |sql| run_with_progress(cc, sql, &stop, every, Some(&halt_sync)), &mut |_, _| {})?;
        }
        let per = (src_rows / blocks as f64).round().max(1.0);
        let sub = ((per / 150_000.0).ceil() as i64).max(1);
        let t0 = Instant::now();
        let mut done = 0i64;
        let mut block_dirs: Vec<String> = climbos_directory::local::store::list_dir(&split).into_iter().filter(|d| d.starts_with("blk=")).collect();
        block_dirs.sort();
        let total = block_dirs.len() as i64 * sub;
        for d in &block_dirs {
            let b: i64 = d[4..].parse().unwrap_or(0);
            let files_glob = lit_path(&split.join(d).join("*.parquet"));
            for j in 0..sub {
                if halt() {
                    return Err("Stopped by staff.".into());
                }
                let lo = b * BLOCK + (j * BLOCK) / sub;
                let top = b * BLOCK + ((j + 1) * BLOCK) / sub - 1;
                c.run(&format!(
                    "copy ({}) to {} (format parquet, compression zstd)",
                    merged_people_sql(
                        &merge_group_sql(&format!("(select * exclude (rid) from read_parquet({files_glob}, hive_partitioning = false) where rid between {lo} and {top})"), &[]),
                        "null::bigint",
                        &[]
                    ),
                    lit_path(&work.join("merged").join(format!("m-{b}-{j}.parquet")))
                ))?;
                done += 1;
                let left = (t0.elapsed().as_millis() as f64 / done as f64) * (total - done) as f64;
                let tail = if left > 1000.0 { format!(" · about {} s left", (left / 1000.0).ceil()) } else { String::new() };
                (opts.on_progress)("Merging records", &format!("Batch {done} of {total}{tail}"), 20.0 + (done as f64 / total as f64) * 45.0);
            }
            let _ = std::fs::remove_dir_all(split.join(d));
        }
        let parts = climbos_directory::local::store::list_dir(&work.join("merged"));
        let dir = self.store.next_version_dir();
        // The write needs m_alias, a temp table: made again on the new connection.
        drop(c);
        self.store.duck.relieve();
        c = self.connect()?;
        fill_alias(&c, &alias)?;
        (opts.on_progress)("Writing Parquet", "Writing the merged people, split by country", 66.0);
        let merged = if parts.is_empty() {
            self.store.base_sql(None)
        } else {
            format!(
                "(select {} from read_parquet({}, union_by_name = true) where id not in (select id from m_alias) and (email is not null or linkedin_url is not null))",
                people_column_list(),
                lit_path(&work.join("merged").join("*.parquet"))
            )
        };
        self.store.write_version(&c, &merged, &dir, &mut |s| c.run(s), &mut |d, t| {
            (opts.on_progress)("Writing Parquet", &format!("Sorting file {d} of {t}"), 66.0 + (d as f64 / t as f64) * 14.0)
        })?;
        self.store.switch_to(&c, &dir, |_| {})?;
        let m = self.store.manifest();
        if !m.pending_erase.is_empty() || !m.pending_erase_ids.is_empty() {
            self.store.purge_erased()?;
        }
        drop(c);
        self.store.duck.relieve();
        c = self.connect()?;
        (opts.on_progress)("Building indexes", "Key indexes", 82.0);
        let total_people = self.store.manifest().totals.people as f64;
        self.indexes.build(&c, &self.store.visible_sql(), total_people, &mut |d, t, ix| {
            (opts.on_progress)("Building indexes", &format!("Key indexes: {} ({} of {t})", ix.replacen('_', " + ", 1), (d + 1).min(t)), 82.0 + (d as f64 / t as f64) * 8.0)
        })?;
        (opts.on_progress)("Building indexes", "Merged companies", 90.0);
        self.build_companies(&c)?;
        (opts.on_progress)("Building indexes", "Search table", 93.0);
        {
            let cc = &c;
            let prog = |q: QueryProgress| (opts.on_progress)("Building indexes", &format!("Search table{}", pct(q)), 93.0 + (q.percent.unwrap_or(0.0) / 100.0) * 3.0);
            self.search.build(cc, &self.store.visible_sql(), Some(&self.companies.sql()), &mut |sql| run_with_progress(cc, sql, &prog, every, None))?;
        }
        self.pg.query(
            "insert into climbos_local.directory_applied (change_id, record_key, resolved) select id, record_key, true from public.directory_changes on conflict (change_id) do update set resolved = true",
            &[],
        )?;
        self.reset_rebuild_state()?;
        Ok((self.store.manifest().totals.people, all_linked_ids(&self.pg)?))
    }

    // ------------------------------------------------------------------ incremental rebuild

    /// rebuild-state.json beside the directory (see local::merged).
    pub fn rebuild_state(&self) -> RebuildState {
        files::rebuild_state(&self.store.root)
    }

    /// Whether a rebuild has work to do: the trust ranking changed since the records were merged (call load_trust
    /// first), or people changed since the last rebuild.
    pub fn rebuild_pending(&self) -> RebuildPending {
        let st = self.rebuild_state();
        let key = self.trust_key();
        RebuildPending {
            trust_changed: st.trust.as_deref().is_some_and(|t| !files::same_trust(t, &key)),
            as_of_changed: st.trust.as_deref().is_some_and(|t| !files::same_as_of(t, &key)),
            people_changed: !st.dirty.is_empty(),
        }
    }

    /// The trust ranking as a stable string (what the stored records were merged with): the owner's numbers and, once a
    /// dataset has a "Data as of" day, the rule that trust halves with age and every day set.
    pub fn trust_key(&self) -> String {
        let mut key = self.trust();
        let dated: Vec<(String, f64)> = self
            .dataset_days()
            .iter()
            .filter_map(|d| Some((format!("{}ds:{}", files::AS_OF_KEY, d.id), d.as_of.as_deref()?.get(..10)?.replace('-', "").parse::<f64>().ok()?)))
            .collect();
        // Without any dated dataset nothing ages, so the key (and a Directory merged before trust by age) stays as it was.
        if !dated.is_empty() {
            key.push((files::AGE_RULE_KEY.to_string(), TRUST_HALF_LIFE_YEARS));
            key.extend(dated);
        }
        files::trust_key(&key)
    }

    /// After a full rebuild or a first import: everything is merged with today's ranking, nothing is dirty.
    fn reset_rebuild_state(&self) -> Result<(), String> {
        files::reset_rebuild_state(&self.store.root, &self.trust_key(), Some(&self.age_day()))
    }

    /// Notes these people (a relation with column id) as changed since the last rebuild.
    pub fn mark_dirty(&self, c: &DuckConn, ids: &str) -> Result<(), String> {
        files::mark_dirty(c, &self.store.root, ids, &self.trust_key())
    }

    /// Re-merges only the people whose rows changed since the last rebuild (and, after a trust change, those with more
    /// than one source or with changes), in id order up to 150k a pass, each pass one delta. None when too many
    /// changed: a full rebuild is then quicker.
    fn incremental_rebuild(&self, opts: &RebuildOptions, state: &RebuildState) -> Result<Option<RebuildResult>, String> {
        let trust_changed = !state.trust.as_deref().is_some_and(|t| files::same_trust(t, &self.trust_key()));
        self.store.with_lock(|| {
            let c = self.connect()?;
            (opts.on_progress)("Reading source rows", "Finding the people whose rows changed", 2.0);
            let alias = self.person_alias(&c)?;
            fill_alias(&c, &alias)?;
            let dirty = files::dirty_dir(&self.store.root);
            let dfiles: Vec<PathBuf> = state.dirty.iter().map(|f| dirty.join(f)).filter(|f| f.exists()).collect();
            let mut parts = vec![if dfiles.is_empty() {
                "select null::bigint as id where false".to_string()
            } else {
                format!("select id from read_parquet([{}])", dfiles.iter().map(|f| lit_path(f)).collect::<Vec<_>>().join(", "))
            }];
            if trust_changed {
                // More than one source row, or any change row: the ranking can pick a different value for them.
                parts.push(format!(
                    "select coalesce(a.root, s.person_id) as id from {} s left join m_alias a on a.id = s.person_id group by 1 having count(*) > 1",
                    self.sources_sql(None)
                ));
                let changed = self.pg.query(
                    "select distinct person_id::text as person_id, record_key from public.directory_changes where record_type = 'person' and kind in ('edit', 'finding')",
                    &[],
                )?;
                let resolved = self.resolve_people(&c, &dedup(changed.iter().filter_map(|r| s(r, "record_key"))))?;
                let ids = dedup(changed.iter().filter_map(|r| {
                    s(r, "record_key").and_then(|k| resolved.get(&k).copied()).or_else(|| s(r, "person_id").as_deref().and_then(safe_int))
                }));
                c.run("create or replace temp table m_chg_ids (id bigint)")?;
                for part in ids.chunks(5000) {
                    c.run(&format!("insert into m_chg_ids values {}", part.iter().map(|x| format!("({x})")).collect::<Vec<_>>().join(", ")))?;
                }
                parts.push("select id from m_chg_ids".into());
            }
            // Roots only (a merged-away id is rebuilt with its root).
            c.run(&format!(
                "create or replace temp table m_targets as select distinct coalesce(a.root, t.id) as id from ({}) t left join m_alias a on a.id = t.id where t.id is not null",
                parts.join(" union all ")
            ))?;
            let r = c.rows(&format!("select count(*) as n, count(distinct id // {}) as blocks from m_targets", files::INCREMENTAL_BLOCK), &[])?;
            let (n, blocks) = (first_num(&r, "n"), first_num(&r, "blocks"));
            let people = self.store.manifest().totals.people as f64;
            if n > files::INCREMENTAL_MIN_FULL.max(people * files::INCREMENTAL_MAX_SHARE) {
                return Ok(None);
            }
            // In id order, up to 150k people per pass: neighbouring blocks share a pass, and each pass is one delta (a
            // pass per block would leave one delta per block for every search to overlay).
            let all: Vec<i64> = c.rows("select id from m_targets order by id", &[])?.iter().filter_map(|r| i(r, "id")).collect();
            let t0 = Instant::now();
            let mut done = 0usize;
            for part in all.chunks(files::INCREMENTAL_BATCH) {
                if opts.should_stop.is_some_and(|f| f()) {
                    return Err("Stopped by staff.".into());
                }
                self.recompute(&c, part)?;
                done += part.len();
                let left = (t0.elapsed().as_millis() as f64 / done as f64) * (n - done as f64);
                let tail = if left > 1000.0 { format!(" · about {} s left", (left / 1000.0).ceil()) } else { String::new() };
                (opts.on_progress)(
                    "Merging records",
                    &format!("{} of {} changed people in {} block{} of 1M ids{tail}", en_gb(done as f64), en_gb(n), en_gb(blocks), if blocks == 1.0 { "" } else { "s" }),
                    5.0 + (done as f64 / n.max(1.0)) * 90.0,
                );
            }
            self.pg.query(
                "insert into climbos_local.directory_applied (change_id, record_key, resolved) select id, record_key, true from public.directory_changes on conflict (change_id) do update set resolved = true",
                &[],
            )?;
            self.reset_rebuild_state()?;
            Ok(Some(RebuildResult { people: self.store.manifest().totals.people, mode: "incremental".into(), remerged: n as i64 }))
        })
    }

    /// Copies the merged values of these people into their linked contacts.
    pub fn propagate_ids(&self, ids: &[i64]) -> Result<u64, String> {
        if ids.is_empty() {
            return Ok(0);
        }
        let c = self.connect()?;
        let mut n = 0;
        for part in ids.chunks(5000) {
            n += propagate(&self.pg, &c.rows(&format!("select * from {} where id in ({})", self.store.visible_sql(), join_ids(part)), &[])?, None)?;
        }
        Ok(n)
    }

    /// Rebuilds these people from their source rows and every change (e.g. after a dataset is deleted), as a delta.
    /// Returns the records recomputed.
    pub fn recompute(&self, c: &DuckConn, ids: &[i64]) -> Result<usize, String> {
        if ids.is_empty() {
            return Ok(0);
        }
        let alias = self.person_alias(c)?;
        let am: HashMap<i64, i64> = alias.iter().copied().collect();
        let roots = dedup(ids.iter().map(|x| *am.get(x).unwrap_or(x)));
        fill_alias(c, &alias)?;
        c.run(&format!("create or replace temp table m_ids as select unnest([{}]::bigint[]) as id", join_ids(&roots)))?;
        let root_set: HashSet<i64> = roots.iter().copied().collect();
        self.all_field_changes(c, &am, Some(&root_set))?;
        c.run(&format!("create or replace temp table m_old as select * from {} where id in (select id from m_ids)", self.store.visible_sql()))?;
        let src = format!(
            "({} where coalesce(a.root, s.person_id) in (select id from m_ids))",
            source_candidates(&self.sources_sql(Some("(select id from m_ids)")), None)
        );
        c.run(&format!(
            "create or replace temp table m_new as {}",
            merged_people_sql(&merge_group_sql(&format!("(select * from {src} union all by name select * from {})", change_candidates("m_chg")), &[]), "null::bigint", &[])
        ))?;
        // People left with no source rows at all go.
        self.store.write_delta(
            c,
            "(select *, false as deleted from m_new where email is not null or linkedin_url is not null
        union all by name select o.*, true as deleted from m_old o where o.id not in (select id from m_new where email is not null or linkedin_url is not null))",
        )?;
        self.indexes.append(c, "m_new", &[])?;
        self.fold_companies(c, &[], true)?;
        if self.search.ready() {
            self.search.refresh(c, "m_ids", &self.store.visible_sql(), Some(&self.companies.sql()))?;
        }
        let linked = linked_ids(&self.pg, &roots)?;
        if !linked.is_empty() {
            propagate(&self.pg, &c.rows(&format!("select * from m_new where id in ({})", join_ids(&linked)), &[])?, None)?;
        }
        Ok(roots.len())
    }

    /// After DirectoryStore::delete_dataset(): drop the dataset's source rows and recompute the people whose fields came
    /// from it.
    pub fn dataset_deleted(&self, dataset_id: &str) -> Result<(), String> {
        let c = self.connect()?;
        // A company-only dataset: its file goes and the companies are rebuilt without it.
        let company_file = self.company_source_root().join(format!("{dataset_id}.parquet"));
        if company_file.exists() {
            let _ = std::fs::remove_file(&company_file);
            let _ = std::fs::remove_file(self.company_source_root().join(format!("{dataset_id}.rows")));
            return self.build_companies(&c);
        }
        let prefix = lit(&format!("ds:{dataset_id}|"));
        let ids: Vec<i64> = c
            .rows(
                &format!(
                    "select id from {} where starts_with(src_tok, {prefix}) or {}",
                    self.store.visible_sql(),
                    MERGE_FIELDS.iter().map(|f| format!("starts_with(prov.{f}, {prefix})")).collect::<Vec<_>>().join(" or ")
                ),
                &[],
            )?
            .iter()
            .filter_map(|r| i(r, "id"))
            .collect();
        let _ = std::fs::remove_dir_all(self.source_root.join(format!("ds={dataset_id}")));
        for part in ids.chunks(50_000) {
            self.recompute(&c, part)?;
        }
        // People who were only in the dataset are gone: out of the search table too.
        if self.search.ready() {
            c.run(&format!("create or replace temp table m_gone as select s.id from {} s anti join {} p on p.id = s.id", self.search.sql(), self.store.people_sql()))?;
            self.search.refresh(&c, "m_gone", &self.store.visible_sql(), Some(&self.companies.sql()))?;
        }
        Ok(())
    }

    // ------------------------------------------------------------------ erasure

    /// Removes erased people from every other layer (Plan 10.17): their keys from the indexes (rewriting only the
    /// buckets that held them), their source rows, their change rows and review entries, their company counts, and the
    /// link from workspace contacts (the contacts themselves stay, and the suppression list stops all outreach to them).
    /// Called by the store, inside its lock, before it rewrites the people files.
    pub fn purge(&self, erased_emails: &[String], erased_ids: &[i64]) -> Result<(), String> {
        let c = self.connect()?;
        let el = if erased_emails.is_empty() { "null".to_string() } else { erased_emails.iter().map(|e| lit(e)).collect::<Vec<_>>().join(", ") };
        let idl = if erased_ids.is_empty() { "null".to_string() } else { join_ids(erased_ids) };
        c.run(&format!(
            "create or replace temp table m_er as select * from {} where id in ({idl}) or email in ({el}) or list_has_any(coalesce(other_emails, []), [{el}]::varchar[])",
            self.store.people_sql()
        ))?;
        let er = c.rows("select id, email, other_emails, linkedin_url from m_er", &[])?;
        let ids = dedup(erased_ids.iter().copied().chain(er.iter().filter_map(|p| i(p, "id"))));
        let emails = dedup(
            erased_emails
                .iter()
                .cloned()
                .chain(er.iter().flat_map(|p| s(p, "email").into_iter().chain(str_list(p, "other_emails"))))
                .filter(|e| !e.is_empty()),
        );
        let keys = dedup(emails.iter().map(|e| format!("e:{e}")).chain(er.iter().filter_map(|p| s(p, "linkedin_url").map(|l| format!("l:{l}")))));
        // Indexes: the buckets of their keys.
        self.indexes.erase(&c, &ids, &keys_sql("m_er"))?;
        self.search.erase(&c, &ids)?;
        // Source rows: rewrite the files that hold them.
        let elist = if emails.is_empty() { "null".to_string() } else { emails.iter().map(|e| lit(e)).collect::<Vec<_>>().join(", ") };
        let ilist = if ids.is_empty() { "null".to_string() } else { join_ids(&ids) };
        for file in self.source_files() {
            let hit = first_num(
                &c.rows(&format!("select count(*) as n from read_parquet({}) where coalesce(person_id in ({ilist}) or email in ({elist}), false)", lit(&file)), &[])?,
                "n",
            );
            if hit == 0.0 {
                continue;
            }
            let tmp = format!("{file}.tmp");
            c.run(&format!(
                "copy (select * from read_parquet({}) where not coalesce(person_id in ({ilist}) or email in ({elist}), false)) to {} (format parquet, compression zstd, row_group_size 100000)",
                lit(&file),
                lit(&tmp)
            ))?;
            std::fs::rename(&tmp, &file).map_err(|e| e.to_string())?;
        }
        // Change rows and review entries (deleting them syncs the deletion to the team).
        let id_text: Vec<String> = ids.iter().map(|x| x.to_string()).collect();
        self.pg.query(
            "delete from public.directory_changes where record_type = 'person' and (record_key = any($1::text[]) or person_id::text = any($2::text[]) or (kind in ('merge', 'separate', 'unmerge') and value = any($1::text[])))",
            &[json!(keys), json!(id_text)],
        )?;
        self.pg.query(
            "delete from public.directory_match_candidates where record_type = 'person' and (a_key = any($1::text[]) or b_key = any($1::text[]) or a_id::text = any($2::text[]) or b_id::text = any($2::text[]))",
            &[json!(keys), json!(id_text)],
        )?;
        self.pg.query("delete from climbos_local.directory_applied a where a.record_key = any($1::text[])", &[json!(keys)])?;
        self.pg.query("delete from public.directory_people where id::text = any($1::text[]) or email = any($2::text[])", &[json!(id_text), json!(emails)])?;
        // Workspace contacts keep what the workspace has, but are no longer linked.
        self.pg.transaction(|tx| {
            tx.query("select set_config('climbos.directory_propagating', '1', true)", &[])?;
            tx.query(
                "update public.contacts set source = (source - 'person_id' - 'record_key') || '{\"erased_from_directory\": true}'::jsonb
           where source ->> 'kind' = 'directory' and (source ->> 'person_id' = any($1::text[]) or source ->> 'record_key' = any($2::text[]))",
                &[json!(id_text), json!(keys)],
            )?;
            Ok::<(), super::pg::PgError>(())
        })?;
        // Companies: recount the companies they were at.
        if self.companies.manifest().base.is_some() {
            c.run(&format!("create or replace temp table m_ck as select distinct {COMPANY_KEY_SQL} as key from m_er where {COMPANY_KEY_SQL} is not null"))?;
            self.company_alias(&c)?;
            let ck: Vec<String> = c.rows("select key from m_ck", &[])?.iter().filter_map(|r| s(r, "key")).collect();
            self.company_changes(&c, Some(&ck))?;
            self.companies.update(
                &c,
                &format!("(select * from {} where id not in ({ilist}))", self.people_for_companies("m_ck")),
                "m_cchg",
                "m_calias",
                "m_ck",
                self.company_batch_rows() / 2.0,
            )?;
        }
        c.run("drop table if exists m_er")?;
        Ok(())
    }

    // ------------------------------------------------------------------ reading

    /// The Directory's domain for a company of this name, for enrichment's website lookup (findKnownWebsite): the
    /// merged company with that name, a domain and the most visible people. None when there is none.
    pub fn company_domain(&self, name: &str) -> Result<Option<String>, String> {
        let n = name.trim().to_lowercase();
        if n.is_empty() || self.companies.manifest().base.is_none() {
            return Ok(None);
        }
        let c = self.connect()?;
        let r = c.rows(
            &format!(
                "select domain as d from {} where lower(name) = ? and domain is not null and visible_people > 0 order by visible_people desc, domain limit 1",
                self.companies.sql()
            ),
            &[climbos_directory::engine::Param::Text(n)],
        )?;
        Ok(r.first().and_then(|x| s(x, "d")))
    }

    /// Name and email pairs the Directory knows at a mail domain (at most `max`, never an address marked invalid), so
    /// enrichment can work out the company's email pattern from them (gaps G1, G2).
    pub fn domain_emails(&self, domain: &str, max: usize) -> Result<Vec<(String, String)>, String> {
        let d = domain.trim().trim_start_matches("www.").to_lowercase();
        if d.is_empty() || !d.contains('.') || d.contains(char::is_whitespace) || self.store.manifest().totals.people <= 0 {
            return Ok(vec![]);
        }
        let c = self.connect()?;
        let r = c.rows(
            &format!(
                "select n, e from (select coalesce(nullif(trim(full_name), ''), nullif(trim(concat_ws(' ', first_name, last_name)), '')) as n, lower(trim(email)) as e
                   from {} where email is not null and ends_with(lower(trim(email)), ?) and coalesce(email_status, '') <> 'invalid')
                 where n is not null group by n, e order by e limit {max}",
                self.store.visible_sql()
            ),
            &[climbos_directory::engine::Param::Text(format!("@{d}"))],
        )?;
        Ok(r.iter().filter_map(|x| Some((s(x, "n")?, s(x, "e")?))).collect())
    }

    /// The person with this LinkedIn profile (`url`, as https://www.linkedin.com/in/<slug>), or with this email and a
    /// LinkedIn profile on record (G17's link lookup: the Directory first, then web search results; never LinkedIn).
    pub fn linkedin_person(&self, url: Option<&str>, email: Option<&str>) -> Result<Option<Row>, String> {
        if self.store.manifest().totals.people <= 0 {
            return Ok(None);
        }
        let (cond, value) = match (url, email) {
            (Some(u), _) if !u.trim().is_empty() => ("linkedin_url = ?", u.trim().to_string()),
            (_, Some(e)) if e.contains('@') => ("lower(trim(email)) = ? and nullif(trim(linkedin_url), '') is not null", e.trim().to_lowercase()),
            _ => return Ok(None),
        };
        let c = self.connect()?;
        let r = c.rows(
            &format!("select id, full_name, first_name, last_name, title, company_name, company_domain, linkedin_url, email from {} where {cond} order by id limit 1", self.store.visible_sql()),
            &[climbos_directory::engine::Param::Text(value)],
        )?;
        Ok(r.into_iter().next())
    }

    /// One merged person with where each field came from and the change history of the record (plus `key`, the
    /// record's stable key). None when there is no such person.
    pub fn person(&self, id: i64) -> Result<Option<Row>, String> {
        let c = self.connect()?;
        let r = c.rows(&format!("select * from {} where id = ?", self.store.visible_sql()), &[climbos_directory::engine::Param::Int(id)])?;
        let Some(mut p) = r.into_iter().next() else { return Ok(None) };
        drop(c);
        let mut keys: Vec<String> = person_key_of(&p).into_iter().collect();
        keys.extend(str_list(&p, "other_emails").into_iter().map(|e| format!("e:{e}")));
        let history = self.pg.query(
            "select id, kind, field, value, source, confidence, verified, made_at, made_by, workspace_id, detail from public.directory_changes
           where record_type = 'person' and (record_key = any($1::text[]) or person_id = $2) order by made_at desc limit 200",
            &[json!(keys), json!(id)],
        )?;
        // Changes saved but not folded in yet (an import holds the directory, apply_pending_now): shown at once, as the
        // run said (owner rule: results show everywhere at once). A person's edit wins; a finding fills an empty field.
        let pending = self.pg.query(
            "select c.kind, c.field, c.value from public.directory_changes c
           where c.record_type = 'person' and (c.record_key = any($1::text[]) or c.person_id = $2) and c.kind in ('edit', 'finding') and c.field is not null
             and not exists (select 1 from climbos_local.directory_applied a where a.change_id = c.id)
           order by c.made_at",
            &[json!(keys), json!(id)],
        )?;
        overlay_pending(&mut p, &pending);
        let datasets: HashMap<String, String> = self
            .pg
            .query("select id::text, name from public.directory_datasets", &[])?
            .iter()
            .map(|d| (format!("ds:{}", s(d, "id").unwrap_or_default()), s(d, "name").unwrap_or_default()))
            .collect();
        let mut sources = Map::new();
        let src_tok = s(&p, "src_tok");
        for f in MERGE_FIELDS {
            let prov = p.get("prov").and_then(|x| x.get(f)).and_then(Value::as_str).map(str::to_string);
            let present = match p.get(f) {
                None | Some(Value::Null) => false,
                Some(v) => !(f == "email_status" && v.as_str() == Some("unverified")),
            };
            let t = prov.or_else(|| if present { src_tok.clone() } else { None }).filter(|t| !t.is_empty());
            let Some(t) = t else {
                sources.insert(f.to_string(), Value::Null);
                continue;
            };
            let mut it = t.split('|');
            let source = it.next().unwrap_or("").to_string();
            let at = it.next().unwrap_or("0").parse::<f64>().unwrap_or(0.0);
            let v = it.next().unwrap_or("0");
            let conf = it.next().unwrap_or("1");
            let r#ref = it.next().unwrap_or("");
            sources.insert(
                f.to_string(),
                json!({
                    "source": source,
                    "label": datasets.get(&source).cloned().unwrap_or_else(|| source.clone()),
                    "at": crate::db::values::iso_from_unix_ms(at as i64),
                    "verified": v == "1",
                    "confidence": conf.parse::<f64>().ok(),
                    "change_id": if r#ref.is_empty() { Value::Null } else { json!(r#ref) },
                }),
            );
        }
        p.insert("key".into(), keys.first().map(|k| json!(k)).unwrap_or(Value::Null));
        p.insert("sources".into(), Value::Object(sources));
        p.insert("history".into(), Value::Array(history.into_iter().map(Value::Object).collect()));
        Ok(Some(p))
    }

    /// overlay_pending() on a page of people (by person id): change rows saved but not folded in yet.
    pub fn overlay_pending_rows(&self, people: &mut [Row]) -> Result<(), String> {
        let ids: Vec<i64> = people.iter().filter_map(|p| i(p, "id")).collect();
        if ids.is_empty() {
            return Ok(());
        }
        let rows = self.pg.query(
            "select c.person_id::bigint as person_id, c.kind, c.field, c.value from public.directory_changes c
           where c.record_type = 'person' and c.person_id = any($1::bigint[]) and c.kind in ('edit', 'finding') and c.field is not null
             and not exists (select 1 from climbos_local.directory_applied a where a.change_id = c.id)
           order by c.made_at",
            &[json!(ids)],
        )?;
        if rows.is_empty() {
            return Ok(());
        }
        let mut by_id: HashMap<i64, Vec<Row>> = HashMap::new();
        for r in rows {
            if let Some(id) = i(&r, "person_id") {
                by_id.entry(id).or_default().push(r);
            }
        }
        for p in people.iter_mut() {
            if let Some(pend) = i(p, "id").and_then(|id| by_id.get(&id)) {
                overlay_pending(p, pend);
            }
        }
        Ok(())
    }

    /// The DuckDB-side people relation everyone may see (the store's visible_sql()).
    pub fn people_sql(&self) -> String {
        self.store.visible_sql()
    }

    /// The prov struct type of people (for callers building candidate rows).
    pub fn prov_type() -> &'static str {
        prov_type()
    }
}

/// Text fields a pending change may show before it's folded in.
const OVERLAY_FIELDS: [&str; 15] =
    ["email", "full_name", "first_name", "last_name", "title", "company_name", "company_domain", "website", "phone", "linkedin_url", "city", "state", "country", "seniority", "department"];

/// Puts pending change rows (oldest first) on a person as it's shown, and lists them in `pending_fields`.
fn overlay_pending(p: &mut Row, pending: &[Row]) {
    let mut fields: Vec<String> = vec![];
    for r in pending {
        let (Some(f), Some(v)) = (s(r, "field"), s(r, "value")) else { continue };
        if f == EMAIL_VERDICT_FIELD {
            let email = s(p, "email").unwrap_or_default().to_lowercase();
            if let Some((e, status)) = v.split_once('|') {
                if !email.is_empty() && e == email {
                    p.insert("email_status".into(), json!(status));
                    fields.push("email_status".into());
                }
            }
            continue;
        }
        if !OVERLAY_FIELDS.contains(&f.as_str()) || v.trim().is_empty() {
            continue;
        }
        let empty = match p.get(&f) {
            None | Some(Value::Null) => true,
            Some(Value::String(x)) => x.trim().is_empty(),
            _ => false,
        };
        if s(r, "kind").as_deref() == Some("edit") || empty {
            p.insert(f.clone(), json!(v));
            fields.push(f);
        }
    }
    fields.sort();
    fields.dedup();
    p.insert("pending_fields".into(), json!(fields));
}

fn pct(q: QueryProgress) -> String {
    q.percent.map(|p| format!(" · {}%", p.round())).unwrap_or_default()
}

/// m_alias (id, root) on this connection.
fn fill_alias(c: &DuckConn, alias: &[(i64, i64)]) -> Result<(), String> {
    c.run("create or replace temp table m_alias (id bigint, root bigint)")?;
    for part in alias.chunks(5000) {
        c.run(&format!("insert into m_alias values {}", part.iter().map(|(a, r)| format!("({a}, {r})")).collect::<Vec<_>>().join(", ")))?;
    }
    Ok(())
}

fn add_changes_with(query: QueryFn, changes: &[ChangeInput]) -> Result<Vec<String>, String> {
    let mut ids = vec![];
    for part in changes.chunks(1000) {
        let rows: Vec<Value> = part
            .iter()
            .map(|x| {
                json!({
                    "record_type": x.record_type.clone().unwrap_or_else(|| "person".into()),
                    "record_key": x.record_key,
                    "person_id": x.person_id,
                    "kind": x.kind,
                    "field": x.field,
                    "value": x.value,
                    "source": x.source,
                    "confidence": x.confidence.unwrap_or(1.0).clamp(0.0, 1.0),
                    "verified": x.verified,
                    "detail": x.detail.clone().unwrap_or_else(|| json!({})),
                    "made_by": x.made_by,
                    "workspace_id": x.workspace_id,
                })
            })
            .collect();
        let r = query(
            "insert into public.directory_changes (record_type, record_key, person_id, kind, field, value, source, confidence, verified, detail, made_by, workspace_id)
         select record_type, record_key, person_id, kind, field, value, source, confidence, verified, detail, made_by, workspace_id
         from jsonb_to_recordset($1::jsonb) as x(record_type text, record_key text, person_id bigint, kind text, field text, value text, source text,
           confidence real, verified boolean, detail jsonb, made_by uuid, workspace_id uuid)
         returning id",
            &[Value::String(Value::Array(rows).to_string())],
        )?;
        ids.extend(r.iter().filter_map(|x| s(x, "id")));
    }
    Ok(ids)
}

#[cfg(test)]
mod overlay_tests {
    use super::*;

    fn row(v: Value) -> Row {
        v.as_object().unwrap().clone()
    }

    #[test]
    fn pending_findings_show_on_the_person_before_they_are_folded_in() {
        let mut p = row(json!({ "email": "Michael.Jones@boeing.com", "email_status": "unverified", "linkedin_url": null, "title": "Manager", "phone": "" }));
        let pending = vec![
            row(json!({ "kind": "finding", "field": "linkedin_url", "value": "https://www.linkedin.com/in/mj" })),
            row(json!({ "kind": "finding", "field": EMAIL_VERDICT_FIELD, "value": "michael.jones@boeing.com|catch_all" })),
            // A finding doesn't replace what's there; a person's edit does.
            row(json!({ "kind": "finding", "field": "title", "value": "Engineer" })),
            row(json!({ "kind": "edit", "field": "phone", "value": "+1 206 555 0100" })),
            row(json!({ "kind": "finding", "field": "job_start_date", "value": "2020-01-01" })),
        ];
        overlay_pending(&mut p, &pending);
        assert_eq!(p["linkedin_url"], json!("https://www.linkedin.com/in/mj"));
        assert_eq!(p["email_status"], json!("catch_all"));
        assert_eq!(p["title"], json!("Manager"));
        assert_eq!(p["phone"], json!("+1 206 555 0100"));
        assert!(p.get("job_start_date").is_none());
        assert_eq!(p["pending_fields"], json!(["email_status", "linkedin_url", "phone"]));
    }
}

/// Retries after failures with a growing wait (2 s, 4 s … up to a minute) and logs a failure streak only at its 1st,
/// 10th, 100th… failure, so a database that went away (quitting, a crash) doesn't bury the log.
#[derive(Debug, Default)]
pub struct Backoff {
    fails: u32,
}

impl Backoff {
    /// The wait before the next try.
    pub fn wait_ms(&self, every: u64) -> u64 {
        if self.fails == 0 {
            return every;
        }
        every.saturating_mul(1u64 << self.fails.min(16)).min(60_000).max(every)
    }

    pub fn ok(&mut self) {
        self.fails = 0;
    }

    /// Notes a failure; Some(streak length) when this one should be logged.
    pub fn failed(&mut self) -> Option<u32> {
        self.fails = self.fails.saturating_add(1);
        let n = self.fails;
        let mut p = 1u32;
        while p < n {
            p = p.saturating_mul(10);
        }
        (p == n).then_some(n)
    }
}

#[cfg(test)]
mod backoff_tests {
    use super::Backoff;

    #[test]
    fn failures_wait_longer_and_are_logged_rarely() {
        let mut b = Backoff::default();
        assert_eq!(b.wait_ms(2000), 2000);
        let logged: Vec<u32> = (0..1000).filter_map(|_| b.failed()).collect();
        assert_eq!(logged, [1, 10, 100, 1000]);
        assert_eq!(b.wait_ms(2000), 60_000);
        b.ok();
        assert_eq!(b.wait_ms(2000), 2000);
        let mut b = Backoff::default();
        b.failed();
        assert_eq!(b.wait_ms(2000), 4000);
    }
}
