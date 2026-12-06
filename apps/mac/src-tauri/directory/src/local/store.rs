//! The Directory's people on this computer (src/engine/directory/store.ts; docs/Plan.md 10.7, 10.17): Parquet files
//! under <data>/directory/people/v<N>/part=<country>/, one folder per version. A version is never changed in place; an
//! import, an erase or a dataset deletion writes the next version (or rewrites only the files that held an erased
//! person) and then switches manifest.json, written atomically, so a search always reads one whole version.
//!
//! These are the merged people of Plan 10.17 (model.rs): every field keeps a provenance token in `prov`. A batch of
//! changes doesn't rewrite a version: the records it recomputes go into a small delta file (delta/d<N>.parquet, the
//! newest row per id wins, `deleted` hides a record), which searches read together with the version; the next version
//! written folds the deltas in.

use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, MutexGuard};

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

use super::duckdb::{Duck, DuckConn};
use super::limits::{dir_bytes, parse_bytes};
use super::model::{prov_type, EMAILS_TYPE};
use super::schema::with_stub;
use super::sql::{first_num, in_parallel, latest_per_key, lit, lit_path, partitioned_copy, PartitionedCopy};
use crate::engine::Param;

/// The people columns and their DuckDB types, in file order.
pub fn people_columns() -> &'static [(&'static str, String)] {
    static C: std::sync::OnceLock<Vec<(&'static str, String)>> = std::sync::OnceLock::new();
    C.get_or_init(|| {
        let v = |s: &str| s.to_string();
        vec![
            ("id", v("bigint")),
            ("email", v("varchar")),
            ("email_domain", v("varchar")),
            ("full_name", v("varchar")),
            ("first_name", v("varchar")),
            ("last_name", v("varchar")),
            ("title", v("varchar")),
            ("company_name", v("varchar")),
            ("company_domain", v("varchar")),
            ("website", v("varchar")),
            ("phone", v("varchar")),
            ("linkedin_url", v("varchar")),
            ("city", v("varchar")),
            ("state", v("varchar")),
            ("country", v("varchar")),
            ("region_blocked", v("boolean")),
            ("email_status", v("varchar")),
            ("extra", v("varchar")),
            ("dataset_ids", v("varchar[]")),
            ("created_at", v("timestamp")),
            ("updated_at", v("timestamp")),
            // Where each field's value came from (model.rs).
            ("prov", prov_type().to_string()),
            // The token most fields share (prov holds only the fields whose source differs).
            ("src_tok", v("varchar")),
            // Other identifiers of the same person, from merged duplicates and other sources.
            ("other_emails", v("varchar[]")),
            ("other_phones", v("varchar[]")),
            // Ids of records merged into this one.
            ("merged_ids", v("bigint[]")),
            // Every address the person has: source, kind (work, personal, role inbox) and verification.
            ("emails", v(EMAILS_TYPE)),
            // Added 2026-12-02 (merge fields); older files read them as empty through the schema stub.
            ("job_start_date", v("varchar")),
            ("seniority", v("varchar")),
            ("department", v("varchar")),
            ("geo", v("varchar")),
        ]
    })
}

/// "id, email, email_domain, ..."
pub fn people_column_list() -> &'static str {
    static L: std::sync::OnceLock<String> = std::sync::OnceLock::new();
    L.get_or_init(|| people_columns().iter().map(|(c, _)| *c).collect::<Vec<_>>().join(", "))
}

/// People per file block (see write_version).
pub const BLOCK_IDS: i64 = 4_000_000;
/// People delta files folded into one when there are this many (compact_deltas).
pub const DELTA_COMPACT_AT: usize = 4;

#[derive(Clone, Copy, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct Totals {
    #[serde(default)]
    pub people: i64,
    #[serde(default)]
    pub available: i64,
    #[serde(default)]
    pub blocked: i64,
    #[serde(default)]
    pub invalid_email: i64,
    #[serde(default)]
    pub enriched: i64,
    #[serde(default)]
    pub with_phone: i64,
    #[serde(default)]
    pub with_linkedin: i64,
}

impl Totals {
    fn from_row(r: &Map<String, Value>) -> Totals {
        let n = |k: &str| super::sql::num(r, k) as i64;
        Totals {
            people: n("people"),
            available: n("available"),
            blocked: n("blocked"),
            invalid_email: n("invalid_email"),
            enriched: n("enriched"),
            with_phone: n("with_phone"),
            with_linkedin: n("with_linkedin"),
        }
    }
}

/// manifest.json (the same file the TypeScript engine wrote; fields it doesn't know are kept).
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Manifest {
    pub version: i64,
    /// Folder of the current version, relative to the directory root; None before the first import.
    pub people: Option<String>,
    pub next_id: i64,
    pub totals: Totals,
    pub bytes: i64,
    /// Import jobs whose people are in the current version (so a resumed job doesn't merge twice).
    #[serde(default)]
    pub applied_jobs: Vec<String>,
    /// Emails erased but not yet removed from the files (searches leave them out meanwhile).
    #[serde(default)]
    pub pending_erase: Vec<String>,
    /// People (by id) erased but not yet removed from the files.
    #[serde(default)]
    pub pending_erase_ids: Vec<i64>,
    /// Delta files over the current version (newest last), relative to the root.
    #[serde(default)]
    pub delta: Vec<String>,
    /// Number of the next delta file.
    #[serde(default = "one")]
    pub delta_seq: i64,
    pub updated_at: String,
    #[serde(flatten)]
    pub other: Map<String, Value>,
}

fn one() -> i64 {
    1
}

/// Now as JavaScript's toISOString() ("2026-12-03T10:00:00.000Z").
pub fn iso_now() -> String {
    let ms = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis() as i64).unwrap_or(0);
    crate::engine::iso_millis(ms)
}

impl Manifest {
    pub fn empty() -> Manifest {
        Manifest {
            version: 0,
            people: None,
            next_id: 1,
            totals: Totals::default(),
            bytes: 0,
            applied_jobs: vec![],
            pending_erase: vec![],
            pending_erase_ids: vec![],
            delta: vec![],
            delta_seq: 1,
            updated_at: iso_now(),
            other: Map::new(),
        }
    }

    /// Reads a manifest file (None when there is none).
    pub fn read(file: &Path) -> Result<Option<Manifest>, String> {
        match std::fs::read_to_string(file) {
            Ok(s) => serde_json::from_str(&s).map(Some).map_err(|e| format!("The Directory's manifest can't be read: {e}")),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
            Err(e) => Err(e.to_string()),
        }
    }
}

pub type PurgeHook = Arc<dyn Fn(&[String], &[i64]) -> Result<(), String> + Send + Sync>;
pub type DatasetHook = Arc<dyn Fn(&str) -> Result<(), String> + Send + Sync>;

/// The Directory's files and their manifest.
pub struct DirectoryStore {
    pub root: PathBuf,
    pub duck: Duck,
    manifest: Mutex<Manifest>,
    lock: Mutex<()>,
    busy: std::sync::atomic::AtomicBool,
    background: Mutex<Vec<std::thread::JoinHandle<()>>>,
    /// Called (inside the lock) after erased people are removed from the version's files, to remove them from the
    /// other layers too: source rows, key indexes, companies and change rows (merged.rs).
    pub on_purge: Mutex<Option<PurgeHook>>,
    /// Called (inside the lock) after delete_dataset() wrote the new version: recomputes people whose fields came from it.
    pub on_dataset_deleted: Mutex<Option<DatasetHook>>,
}

const SUBDIRS: [&str; 5] = ["people", "imports", "rejects", "tmp", "delta"];

/// The options of write_version's intermediate files (the country and block splits, read once and sorted into
/// people.parquet). lz4_raw: 6M people wrote 25-30% faster than with zstd, for files about 1.5 times the size.
const SPLIT_OPTIONS: &str = "format parquet, compression lz4_raw, row_group_size 50000";

/// How many of write_version's per-country splits and per-leaf sorts run at once: half the threads, 1 to 4. Each holds
/// at most one leaf (4M people) or one partition budget (about 512 MB) in memory.
fn write_workers(threads: u64) -> usize {
    (threads as usize / 2).clamp(1, 4)
}

fn rename(a: &Path, b: &Path) -> Result<(), String> {
    std::fs::rename(a, b).map_err(|e| format!("{}: {e}", a.display()))
}

fn tmp_of(p: &Path) -> PathBuf {
    PathBuf::from(format!("{}.tmp", p.to_string_lossy()))
}

fn file_len(p: &Path) -> i64 {
    std::fs::metadata(p).map(|m| m.len() as i64).unwrap_or(0)
}

impl DirectoryStore {
    pub fn open(root: &Path, duck: Duck) -> Result<Arc<DirectoryStore>, String> {
        for d in SUBDIRS {
            std::fs::create_dir_all(root.join(d)).map_err(|e| e.to_string())?;
        }
        let manifest = Manifest::read(&root.join("manifest.json"))?.unwrap_or_else(Manifest::empty);
        Ok(Arc::new(DirectoryStore {
            root: root.to_path_buf(),
            duck,
            manifest: Mutex::new(manifest),
            lock: Mutex::new(()),
            busy: false.into(),
            background: Mutex::new(vec![]),
            on_purge: Mutex::new(None),
            on_dataset_deleted: Mutex::new(None),
        }))
    }

    /// A copy of the manifest now.
    pub fn manifest(&self) -> Manifest {
        self.manifest.lock().unwrap().clone()
    }

    /// Reads manifest.json again (a backup restore put back the Directory's files). Call inside with_lock.
    pub fn reload(&self) -> Result<(), String> {
        for d in SUBDIRS {
            std::fs::create_dir_all(self.root.join(d)).map_err(|e| e.to_string())?;
        }
        if let Some(m) = Manifest::read(&self.root.join("manifest.json"))? {
            *self.manifest.lock().unwrap() = m;
        }
        Ok(())
    }

    /// True while a change to the files runs.
    pub fn locked(&self) -> bool {
        self.busy.load(std::sync::atomic::Ordering::SeqCst)
    }

    /// Runs `f` alone among the changes to the directory's files (imports, erasures, deletions).
    pub fn with_lock<T>(&self, f: impl FnOnce() -> T) -> T {
        let _g: MutexGuard<()> = self.lock.lock().unwrap_or_else(|e| e.into_inner());
        self.busy.store(true, std::sync::atomic::Ordering::SeqCst);
        struct Clear<'a>(&'a std::sync::atomic::AtomicBool);
        impl Drop for Clear<'_> {
            fn drop(&mut self) {
                self.0.store(false, std::sync::atomic::Ordering::SeqCst);
            }
        }
        let _c = Clear(&self.busy);
        f()
    }

    /// with_lock() if no other change to the directory's files is running now; None (and `f` not run) if one is.
    pub fn try_with_lock<T>(&self, f: impl FnOnce() -> T) -> Option<T> {
        let _g: MutexGuard<()> = match self.lock.try_lock() {
            Ok(g) => g,
            Err(std::sync::TryLockError::Poisoned(e)) => e.into_inner(),
            Err(std::sync::TryLockError::WouldBlock) => return None,
        };
        self.busy.store(true, std::sync::atomic::Ordering::SeqCst);
        struct Clear<'a>(&'a std::sync::atomic::AtomicBool);
        impl Drop for Clear<'_> {
            fn drop(&mut self) {
                self.0.store(false, std::sync::atomic::Ordering::SeqCst);
            }
        }
        let _c = Clear(&self.busy);
        Some(f())
    }

    /// Waits for erasures running in the background (tests, shutdown).
    pub fn settled(&self) {
        let jobs: Vec<_> = std::mem::take(&mut *self.background.lock().unwrap());
        for j in jobs {
            let _ = j.join();
        }
        drop(self.lock.lock());
    }

    /// Changes the manifest and writes it atomically.
    pub fn save_manifest(&self, change: impl FnOnce(&mut Manifest)) -> Result<(), String> {
        let mut m = self.manifest.lock().unwrap();
        change(&mut m);
        m.updated_at = iso_now();
        let file = self.root.join("manifest.json");
        let text = serde_json::to_string_pretty(&*m).map_err(|e| e.to_string())?;
        std::fs::write(tmp_of(&file), text).map_err(|e| e.to_string())?;
        rename(&tmp_of(&file), &file)
    }

    fn people_dir(&self) -> Option<String> {
        self.manifest.lock().unwrap().people.clone()
    }

    /// The people of a version's files alone (no deltas).
    pub fn base_sql(&self, dir: Option<&str>) -> String {
        match dir {
            None => format!(
                "(select {} where false)",
                people_columns().iter().map(|(c, t)| format!("null::{t} as {c}")).collect::<Vec<_>>().join(", ")
            ),
            Some(dir) => format!(
                "(select {} from read_parquet({}, hive_partitioning = false, union_by_name = true))",
                people_column_list(),
                with_stub(&self.root, "people", &[self.root.join(dir).join("**").join("*.parquet").to_string_lossy().into_owned()])
            ),
        }
    }

    /// The newest delta row per id (with `deleted`), or None when there are none.
    pub fn delta_sql(&self) -> Option<String> {
        let files = self.manifest.lock().unwrap().delta.clone();
        if files.is_empty() {
            return None;
        }
        let list: Vec<String> = files.iter().map(|f| self.root.join(f).to_string_lossy().into_owned()).collect();
        let read = format!("read_parquet({}, union_by_name = true, hive_partitioning = false)", with_stub(&self.root, "people-delta", &list));
        // A delta file holds one row per id (write_delta(), compact_deltas()): with one file there's nothing to pick.
        if list.len() == 1 {
            return Some(format!("(select * from {read})"));
        }
        Some(latest_per_key(&read, "id"))
    }

    /// A FROM-able relation with the current people: the version, overlaid with its deltas.
    pub fn people_sql(&self) -> String {
        self.people_sql_of(self.people_dir().as_deref())
    }

    /// The people of version `dir` (with the deltas when it's the current one).
    pub fn people_sql_of(&self, dir: Option<&str>) -> String {
        let base = self.base_sql(dir);
        let current = self.people_dir();
        let delta = if dir == current.as_deref() { self.delta_sql() } else { None };
        let Some(delta) = delta else { return base };
        let cols = people_column_list();
        format!(
            "(select {cols} from {base} b anti join {delta} x on x.id = b.id\n      union all by name select {cols} from {delta} d where not d.deleted)"
        )
    }

    /// The people searches may see: the current people without erased ones still waiting to be removed from the files.
    pub fn visible_sql(&self) -> String {
        self.visible_of(self.people_sql())
    }

    /// `people` without the erased people still waiting to be removed from the files.
    fn visible_of(&self, people: String) -> String {
        let (erased, ids) = {
            let m = self.manifest.lock().unwrap();
            (m.pending_erase.clone(), m.pending_erase_ids.clone())
        };
        let mut conds = vec![];
        if !erased.is_empty() {
            let list = erased.iter().map(|e| lit(e)).collect::<Vec<_>>().join(", ");
            conds.push(format!("(p.email is null or p.email not in ({list}))"));
            conds.push(format!("not list_has_any(coalesce(p.other_emails, []), [{list}])"));
        }
        if !ids.is_empty() {
            conds.push(format!("p.id not in ({})", ids.iter().map(|i| i.to_string()).collect::<Vec<_>>().join(", ")));
        }
        if conds.is_empty() {
            people
        } else {
            format!("(select * from {people} p where {})", conds.join(" and "))
        }
    }

    /// The current version's files that can hold these people, without listing every file: write_version() puts a
    /// person in part=<country>/block=<id // BLOCK_IDS>/. With the country (`Some`), that one folder; without it
    /// (`None`), that block's folder in every country. None when the version isn't laid out in blocks (or there is
    /// none): then only visible_sql() can find them. A page's lookup read all 7,185 files of the owner's Directory
    /// three times, 1.5-3.5 s each (docs/directory-speed-2026-12.md).
    pub fn files_for(&self, people: &[(i64, Option<String>)]) -> Option<Vec<PathBuf>> {
        let dir = self.root.join(self.people_dir()?);
        let parts: Vec<String> = list_dir(&dir).into_iter().filter(|p| p.starts_with("part=")).collect();
        // Blocks under the first country folder with anything in it, or this isn't the block layout.
        let first = parts.iter().map(|p| list_dir(&dir.join(p))).find(|l| !l.is_empty())?;
        if !first.iter().all(|b| b.starts_with("block=")) {
            return None;
        }
        let mut leaves: Vec<PathBuf> = vec![];
        for (id, country) in people {
            let block = format!("block={}", id.div_euclid(BLOCK_IDS));
            match country {
                Some(c) => leaves.push(dir.join(format!("part={c}")).join(&block)),
                None => leaves.extend(parts.iter().map(|p| dir.join(p).join(&block))),
            }
        }
        leaves.sort();
        leaves.dedup();
        let mut files = vec![];
        for leaf in leaves {
            let mut names: Vec<String> = list_dir(&leaf).into_iter().filter(|f| f.ends_with(".parquet")).collect();
            names.sort();
            files.extend(names.into_iter().map(|f| leaf.join(f)));
        }
        Some(files)
    }

    /// visible_sql() for people with these ids, reading only `files` of the version (files_for()) and the deltas.
    pub fn visible_in_sql(&self, files: &[PathBuf], ids: &[i64]) -> String {
        let list = if ids.is_empty() { "null".to_string() } else { ids.iter().map(i64::to_string).collect::<Vec<_>>().join(", ") };
        let base = if files.is_empty() {
            self.base_sql(None)
        } else {
            let files: Vec<String> = files.iter().map(|f| f.to_string_lossy().into_owned()).collect();
            format!(
                "(select {} from read_parquet({}, hive_partitioning = false, union_by_name = true) where id in ({list}))",
                people_column_list(),
                with_stub(&self.root, "people", &files)
            )
        };
        let people = match self.delta_sql() {
            None => base,
            Some(delta) => {
                let cols = people_column_list();
                format!(
                    "(select {cols} from {base} b anti join {delta} x on x.id = b.id\n      union all by name select {cols} from {delta} d where not d.deleted and d.id in ({list}))"
                )
            }
        };
        self.visible_of(people)
    }

    /// Adds a delta file with these records (people columns plus `deleted`), so searches see them at once without
    /// rewriting the version. Totals move by the difference between the old and new records. Call inside with_lock.
    pub fn write_delta(&self, c: &DuckConn, relation: &str) -> Result<u64, String> {
        let seq = self.manifest.lock().unwrap().delta_seq;
        let rel = format!("delta/d{seq:06}.parquet");
        let file = self.root.join(&rel);
        let tmp = tmp_of(&file);
        let tmp_lit = lit_path(&tmp);
        c.run(&format!(
            "copy (select {}, coalesce(deleted, false) as deleted, {seq} as seq from {relation}) to {tmp_lit} (format parquet, compression zstd)",
            people_column_list()
        ))?;
        let n = first_num(&c.rows(&format!("select count(*) as n from read_parquet({tmp_lit})"), &[])?, "n");
        let bad = first_num(&c.rows(&format!("select count(*) as n from read_parquet({tmp_lit}) where id is null"), &[])?, "n");
        if bad > 0.0 {
            let _ = std::fs::remove_file(&tmp);
            return Err("A merged record without an id can't be written.".into());
        }
        if n == 0.0 {
            let _ = std::fs::remove_file(&tmp);
            return Ok(0);
        }
        // One row per id in a file (reads pick each id's newest file by seq).
        let dup = first_num(&c.rows(&format!("select count(*) - count(distinct id) as n from read_parquet({tmp_lit})"), &[])?, "n");
        if dup > 0.0 {
            return Err("A change batch holds the same record twice.".into());
        }
        // Totals: take away the records being replaced, add the new ones.
        let ids = format!("(select id from read_parquet({tmp_lit}))");
        let (before, _) = self.totals_of(c, &format!("(select * from {} where id in {ids})", self.people_sql()))?;
        let (after, max_id) = self.totals_of(c, &format!("(select * from read_parquet({tmp_lit}) where not deleted)"))?;
        rename(&tmp, &file)?;
        let size = file_len(&file);
        self.save_manifest(|m| {
            let t = &mut m.totals;
            let mv = |v: &mut i64, b: i64, a: i64| *v = (*v - b + a).max(0);
            mv(&mut t.people, before.people, after.people);
            mv(&mut t.available, before.available, after.available);
            mv(&mut t.blocked, before.blocked, after.blocked);
            mv(&mut t.invalid_email, before.invalid_email, after.invalid_email);
            mv(&mut t.enriched, before.enriched, after.enriched);
            mv(&mut t.with_phone, before.with_phone, after.with_phone);
            mv(&mut t.with_linkedin, before.with_linkedin, after.with_linkedin);
            m.delta.push(rel.clone());
            m.delta_seq = seq + 1;
            m.bytes += size;
            m.next_id = m.next_id.max(max_id + 1);
        })?;
        if self.manifest.lock().unwrap().delta.len() >= DELTA_COMPACT_AT {
            self.compact_deltas(c)?;
        }
        Ok(n as u64)
    }

    /// Folds the delta files into one (the newest row per id, `deleted` kept), so reads don't open more files with
    /// every change batch. Call inside with_lock.
    pub fn compact_deltas(&self, c: &DuckConn) -> Result<(), String> {
        let (old, seq) = {
            let m = self.manifest.lock().unwrap();
            (m.delta.clone(), m.delta_seq)
        };
        let Some(sql) = self.delta_sql().filter(|_| old.len() >= 2) else { return Ok(()) };
        let rel = format!("delta/c{seq:06}.parquet");
        let file = self.root.join(&rel);
        c.run(&format!("copy (select * from {sql}) to {} (format parquet, compression zstd, row_group_size 20000)", lit_path(&tmp_of(&file))))?;
        rename(&tmp_of(&file), &file)?;
        let old_bytes: i64 = old.iter().map(|r| file_len(&self.root.join(r))).sum();
        let size = file_len(&file);
        self.save_manifest(|m| {
            m.delta = vec![rel.clone()];
            m.delta_seq = seq + 1;
            m.bytes = (m.bytes - old_bytes).max(0) + size;
        })?;
        retire_files(&self.root, old.iter().map(|r| self.root.join(r)).collect());
        Ok(())
    }

    pub fn next_version_dir(&self) -> String {
        format!("people/v{}", self.manifest.lock().unwrap().version + 1)
    }

    /// Counts for a relation of people, and its largest id (0 when empty).
    pub fn totals_of(&self, c: &DuckConn, relation: &str) -> Result<(Totals, i64), String> {
        let rows = c.rows(
            &format!(
                "select count(*) as people,
        count(*) filter (where not region_blocked and email_status <> 'invalid') as available,
        count(*) filter (where region_blocked) as blocked,
        count(*) filter (where email_status = 'invalid') as invalid_email,
        0 as enriched,
        count(phone) as with_phone,
        count(linkedin_url) as with_linkedin,
        max(id) as max_id
       from {relation}"
            ),
            &[],
        )?;
        let r = rows.first().cloned().unwrap_or_default();
        Ok((Totals::from_row(&r), super::sql::num(&r, "max_id") as i64))
    }

    /// Writes `relation` (people columns) as version `dir`, partitioned by country and sorted by id. `run` runs the big
    /// statements (a job's progress wrapper); `on_file(done, total)` is called as files are sorted.
    pub fn write_version(
        &self,
        c: &DuckConn,
        relation: &str,
        dir: &str,
        run: &mut dyn FnMut(&str) -> Result<(), String>,
        on_file: &mut dyn FnMut(usize, usize),
    ) -> Result<(), String> {
        let full = self.root.join(dir);
        let _ = std::fs::remove_dir_all(&full);
        #[cfg(test)]
        let t0 = std::time::Instant::now();
        // Split by country, then into blocks of 4M ids, so erasing one person rewrites one file. No ORDER BY here: a
        // sorted, partitioned write holds every partition's rows in memory at once. In two passes, so a write never has
        // more than a few dozen partitions open: by country first, then each country by block.
        std::fs::create_dir_all(&full).map_err(|e| e.to_string())?;
        let by_country = PathBuf::from(format!("{}.countries", full.to_string_lossy()));
        let _ = std::fs::remove_dir_all(&by_country);
        let threads = self.duck.threads();
        let workers = write_workers(threads);
        // The countries in this write, numbered, so at most 16 are written by one statement (partitioned_copy). All of
        // them at once (about 250) held 250 partitions' rows per thread: a 137M-person import spilled 70 GB and stopped.
        let countries = c.rows(&format!("select coalesce(country, 'none') as vp_part, count(*)::bigint as n from {relation} group by 1 order by 1"), &[])?;
        let rows: u64 = countries.iter().map(|r| first_num(std::slice::from_ref(r), "n") as u64).sum();
        let names: Vec<String> = countries.iter().filter_map(|r| r.get("vp_part").and_then(Value::as_str).map(str::to_string)).collect();
        c.run("create or replace temp table version_parts (vp_part varchar, vp_idx bigint)")?;
        for (k, chunk) in names.chunks(500).enumerate() {
            let values: Vec<String> = chunk.iter().enumerate().map(|(i, p)| format!("({}, {})", lit(p), k * 500 + i)).collect();
            c.run(&format!("insert into version_parts values {}", values.join(", ")))?;
        }
        let mut pc = PartitionedCopy::new(
            format!("select {}, vp_idx from {relation} join version_parts on vp_part = coalesce(country, 'none')", people_column_list()),
            "vp_idx",
            names.len().max(1) as u64,
            &by_country,
            format!("{}.cgroups", full.to_string_lossy()),
            SPLIT_OPTIONS,
        );
        pc.rows = Some(rows);
        pc.threads = threads;
        pc.group_options = SPLIT_OPTIONS.into();
        pc.parallel = Some((&self.duck, workers));
        partitioned_copy(c, &pc, &mut *run, &mut |_, _| {})?;
        c.run("drop table if exists version_parts")?;
        // Folders back to part=<country>, as the readers expect.
        for (i, name) in names.iter().enumerate() {
            let from = by_country.join(format!("vp_idx={i}"));
            if from.exists() {
                rename(&from, &by_country.join(format!("part={name}")))?;
            }
        }
        #[cfg(test)]
        eprintln!("write_version: countries {:.1}s", t0.elapsed().as_secs_f64());
        let next_id = self.manifest.lock().unwrap().next_id;
        let blocks = (next_id as f64 / BLOCK_IDS as f64).ceil() as u64 + 1;
        // Countries and then leaves are written several at a time on their own connections: most are small, and one at
        // a time left most of DuckDB's threads idle (7000 leaves of 6M people took 26 s one by one). Biggest first, so a
        // big one doesn't finish last alone.
        let mut parts: Vec<(String, u64)> = countries
            .iter()
            .filter_map(|r| Some((r.get("vp_part")?.as_str()?.to_string(), first_num(std::slice::from_ref(r), "n") as u64)))
            .filter(|(p, _)| by_country.join(format!("part={p}")).exists())
            .collect();
        parts.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| a.0.cmp(&b.0)));
        let split_tmp = |i: usize| PathBuf::from(format!("{}.split-{i}", full.to_string_lossy()));
        in_parallel(&self.duck, workers, parts.len(), None, &|w, i| {
            let part = format!("part={}", parts[i].0);
            let files = lit(&by_country.join(&part).join("*.parquet").to_string_lossy());
            let out = full.join(&part);
            let mut pc = PartitionedCopy::new(
                format!("select *, id // {BLOCK_IDS} as block from read_parquet({files}, hive_partitioning = false)"),
                "block",
                blocks,
                &out,
                split_tmp(i),
                SPLIT_OPTIONS,
            );
            pc.rows = Some(parts[i].1);
            pc.threads = threads;
            pc.group_options = SPLIT_OPTIONS.into();
            partitioned_copy(w, &pc, &mut |s| w.run(s), &mut |_, _| {})?;
            let _ = std::fs::remove_dir_all(by_country.join(&part));
            Ok(())
        }, &mut |_| {})?;
        let _ = std::fs::remove_dir_all(&by_country);
        #[cfg(test)]
        eprintln!("write_version: blocks {:.1}s", t0.elapsed().as_secs_f64());
        // Then each block is sorted by id on its own (at most 4M rows), which lets a search skip whole row groups.
        let mut leaves = vec![];
        for part in list_dir(&full) {
            for b in list_dir(&full.join(&part)) {
                let leaf = full.join(&part).join(b);
                let files: Vec<PathBuf> = list_dir(&leaf).into_iter().filter(|f| f.ends_with(".parquet")).map(|f| leaf.join(f)).collect();
                let bytes: u64 = files.iter().map(|f| file_len(f) as u64).sum();
                leaves.push((leaf, files, bytes));
            }
        }
        leaves.sort_by(|a, b| b.2.cmp(&a.2).then_with(|| a.0.cmp(&b.0)));
        let total = leaves.len();
        let mut done = 0;
        // Each sort holds its leaf in memory: the leaves sorted at once stay within about an eighth of the cap in file
        // bytes (Parquet takes several times its size once read).
        let weights: Vec<u64> = leaves.iter().map(|l| l.2).collect();
        let budget = (parse_bytes(&self.duck.heavy_limit_now()) / 8.0) as u64;
        in_parallel(&self.duck, workers, total, Some((&weights, budget)), &|w, i| {
            let (leaf, files, _) = &leaves[i];
            let sorted = leaf.join("sorted.tmp");
            w.run(&format!(
                "copy (select * from read_parquet([{}], hive_partitioning = false) order by id) to {} (format parquet, compression zstd, row_group_size 100000)",
                files.iter().map(|f| lit_path(f)).collect::<Vec<_>>().join(", "),
                lit_path(&sorted)
            ))?;
            for f in files {
                let _ = std::fs::remove_file(f);
            }
            rename(&sorted, &leaf.join("people.parquet"))
        }, &mut |_| {
            done += 1;
            on_file(done, total);
        })?;
        #[cfg(test)]
        eprintln!("write_version: sorted {total} leaves {:.1}s", t0.elapsed().as_secs_f64());
        Ok(())
    }

    /// Makes `dir` the current version and removes the one before it. `extra` changes more of the manifest.
    pub fn switch_to(&self, c: &DuckConn, dir: &str, extra: impl FnOnce(&mut Manifest)) -> Result<(), String> {
        let (totals, max_id) = self.totals_of(c, &self.base_sql(Some(dir)))?;
        let (old, old_delta) = {
            let m = self.manifest.lock().unwrap();
            let old = m.people.clone();
            // The new version was written from the people as they were, deltas included, so they're folded in now.
            let od = if old.as_deref() != Some(dir) { m.delta.clone() } else { vec![] };
            (old, od)
        };
        let version = dir.rsplit_once("/v").and_then(|(_, n)| n.parse::<i64>().ok());
        let bytes = dir_bytes(&self.root.join(dir)) as i64;
        self.save_manifest(|m| {
            let before_next = m.next_id;
            extra(m);
            let extra_next = if m.next_id != before_next { m.next_id } else { 0 };
            m.version = version.unwrap_or(m.version + 1);
            m.people = Some(dir.to_string());
            m.totals = totals;
            m.next_id = before_next.max(max_id + 1).max(extra_next);
            m.bytes = bytes;
            if !old_delta.is_empty() {
                m.delta = vec![];
            }
        })?;
        if let Some(old) = old.filter(|o| o != dir) {
            let _ = std::fs::remove_dir_all(self.root.join(old));
        }
        for f in old_delta {
            let _ = std::fs::remove_file(self.root.join(f));
        }
        Ok(())
    }

    /// Erases everyone with this email (as their address or one of their other addresses), and the people with these
    /// ids, from the files. Searches leave them out at once; the files are rewritten now, or after a running import
    /// finishes. Returns how many were found.
    pub fn erase(self: &Arc<Self>, email: &str, ids: &[i64]) -> Result<u64, String> {
        // Retired delta files may still hold the person: they go now, not after the grace period.
        drop_retired(&self.root);
        let found = {
            let c = self.duck.connect()?;
            let id_list = if ids.is_empty() {
                String::new()
            } else {
                format!(" or id in ({})", ids.iter().map(|i| i.to_string()).collect::<Vec<_>>().join(", "))
            };
            first_num(
                &c.rows(
                    &format!("select count(*) as n from {} where email = ? or list_contains(coalesce(other_emails, []), ?){id_list}", self.people_sql()),
                    &[Param::Text(email.into()), Param::Text(email.into())],
                )?,
                "n",
            ) as u64
        };
        let (has_email, pending_ids, same_ids) = {
            let m = self.manifest.lock().unwrap();
            let mut all = m.pending_erase_ids.clone();
            for i in ids {
                if !all.contains(i) {
                    all.push(*i);
                }
            }
            let same = all.len() == m.pending_erase_ids.len();
            (m.pending_erase.iter().any(|e| e == email), all, same)
        };
        if !has_email || !same_ids {
            let email = email.to_string();
            self.save_manifest(|m| {
                if !m.pending_erase.contains(&email) {
                    m.pending_erase.push(email);
                }
                m.pending_erase_ids = pending_ids;
            })?;
        }
        if self.locked() {
            // After the running change finishes.
            let me = self.clone();
            let h = std::thread::spawn(move || {
                let _ = me.with_lock(|| me.purge_erased());
            });
            self.background.lock().unwrap().push(h);
        } else {
            self.with_lock(|| self.purge_erased())?;
        }
        Ok(found)
    }

    /// Addresses erased but not yet rewritten out of every file (never checked or shown meanwhile).
    pub fn pending_erase_emails(&self) -> Vec<String> {
        self.manifest.lock().unwrap().pending_erase.clone()
    }

    /// Rewrites the files (version and deltas) that still hold erased people, without them.
    pub fn purge_erased(&self) -> Result<(), String> {
        let (emails, ids, people) = {
            let m = self.manifest.lock().unwrap();
            (m.pending_erase.clone(), m.pending_erase_ids.clone(), m.people.clone())
        };
        let Some(people) = people.filter(|_| !emails.is_empty() || !ids.is_empty()) else {
            if !emails.is_empty() || !ids.is_empty() {
                self.save_manifest(|m| {
                    m.pending_erase = vec![];
                    m.pending_erase_ids = vec![];
                })?;
            }
            return Ok(());
        };
        let c = self.duck.connect()?;
        let list = if emails.is_empty() { "null".to_string() } else { emails.iter().map(|e| lit(e)).collect::<Vec<_>>().join(", ") };
        let id_list = if ids.is_empty() { "null".to_string() } else { ids.iter().map(|i| i.to_string()).collect::<Vec<_>>().join(", ") };
        // coalesce: "not null" would drop everyone else too.
        let gone = format!("coalesce(email in ({list}) or list_has_any(coalesce(other_emails, []), [{list}]::varchar[]) or id in ({id_list}), false)");
        let files: Vec<String> = c
            .rows(
                &format!(
                    "select distinct filename as f from read_parquet({}, filename = true, union_by_name = true) where {gone}",
                    lit_path(&self.root.join(&people).join("**").join("*.parquet"))
                ),
                &[],
            )?
            .iter()
            .filter_map(|r| r.get("f").and_then(Value::as_str).map(str::to_string))
            .collect();
        // Ids of everyone going, for the other layers.
        let delta = self.delta_sql();
        let union = delta.as_ref().map(|d| format!(" union select distinct id from {d} where {gone}")).unwrap_or_default();
        let gone_ids: Vec<i64> = c
            .rows(&format!("select distinct id from {} where {gone}{union}", self.people_sql()), &[])?
            .iter()
            .filter_map(|r| r.get("id").and_then(Value::as_i64))
            .collect();
        // The other layers first, while the people's keys can still be read.
        let hook = self.on_purge.lock().unwrap().clone();
        if let Some(hook) = hook {
            let mut all = ids.clone();
            for i in gone_ids {
                if !all.contains(&i) {
                    all.push(i);
                }
            }
            hook(&emails, &all)?;
        }
        for f in files {
            let p = PathBuf::from(&f);
            c.run(&format!(
                "copy (select * from read_parquet({}, hive_partitioning = false) where not {gone}) to {} (format parquet, compression zstd, row_group_size 100000)",
                lit(&f),
                lit_path(&tmp_of(&p))
            ))?;
            rename(&tmp_of(&p), &p)?;
        }
        let deltas = self.manifest.lock().unwrap().delta.clone();
        for rel in deltas {
            let f = self.root.join(rel);
            let hit = first_num(&c.rows(&format!("select count(*) as n from read_parquet({}) where {gone}", lit_path(&f)), &[])?, "n");
            if hit == 0.0 {
                continue;
            }
            c.run(&format!("copy (select * from read_parquet({}) where not {gone}) to {} (format parquet, compression zstd)", lit_path(&f), lit_path(&tmp_of(&f))))?;
            rename(&tmp_of(&f), &f)?;
        }
        let (totals, _) = self.totals_of(&c, &self.people_sql())?;
        let bytes = (dir_bytes(&self.root.join(&people)) + dir_bytes(&self.root.join("delta"))) as i64;
        self.save_manifest(|m| {
            m.totals = totals;
            m.bytes = bytes;
            m.pending_erase.retain(|e| !emails.contains(e));
            m.pending_erase_ids.retain(|i| !ids.contains(i));
        })
    }

    /// Removes a dataset: people found only in it go, the rest lose it from their provenance. Returns (removed, kept).
    pub fn delete_dataset(&self, dataset_id: &str) -> Result<(u64, u64), String> {
        self.with_lock(|| {
            if self.people_dir().is_none() {
                return Ok((0, 0));
            }
            let c = self.duck.connect()?;
            let ds = lit(dataset_id);
            let r = c.rows(
                &format!(
                    "select count(*) filter (where dataset_ids = [{ds}]) as removed,
             count(*) filter (where list_contains(dataset_ids, {ds}) and dataset_ids <> [{ds}]) as kept
           from {}",
                    self.people_sql()
                ),
                &[],
            )?;
            let (removed, kept) = (first_num(&r, "removed") as u64, first_num(&r, "kept") as u64);
            if removed == 0 && kept == 0 {
                return Ok((0, 0));
            }
            let dir = self.next_version_dir();
            self.write_version(
                &c,
                &format!(
                    "(select * replace (list_filter(dataset_ids, x -> x <> {ds}) as dataset_ids,
              case when list_contains(dataset_ids, {ds}) then now()::timestamp else updated_at end as updated_at)
            from {} where dataset_ids <> [{ds}])",
                    self.people_sql()
                ),
                &dir,
                &mut |s| c.run(s),
                &mut |_, _| {},
            )?;
            self.switch_to(&c, &dir, |_| {})?;
            let hook = self.on_dataset_deleted.lock().unwrap().clone();
            if let Some(hook) = hook {
                hook(dataset_id)?;
            }
            Ok((removed, kept))
        })
    }
}

/// Names in a folder (empty when it's missing).
pub fn list_dir(dir: &Path) -> Vec<String> {
    std::fs::read_dir(dir).map(|rd| rd.flatten().map(|e| e.file_name().to_string_lossy().into_owned()).collect()).unwrap_or_default()
}

/// How long a delta file folded into a compacted one stays on disk: a search that listed it just before the fold may
/// still open it (its SQL names the files), so it isn't deleted at once.
pub const RETIRED_GRACE_SECS: u64 = 600;

/// Moves files a compaction replaced into `<root>/delta/retired/` (named `<unix secs>-<name>`), then deletes retired
/// files older than RETIRED_GRACE_SECS. Best effort: a file that can't be moved is left where it is.
pub fn retire_files(root: &Path, files: Vec<PathBuf>) {
    let dir = root.join("delta").join("retired");
    let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0);
    if !files.is_empty() && std::fs::create_dir_all(&dir).is_ok() {
        for f in files {
            if let Some(name) = f.file_name().and_then(|n| n.to_str()) {
                let _ = std::fs::rename(&f, dir.join(format!("{now}-{name}")));
            }
        }
    }
    purge_retired(&dir, now);
}

/// Deletes every retired delta file at once (erasure: a person must leave every file now).
pub fn drop_retired(root: &Path) {
    let _ = std::fs::remove_dir_all(root.join("delta").join("retired"));
}

fn purge_retired(dir: &Path, now: u64) {
    let Ok(entries) = std::fs::read_dir(dir) else { return };
    for e in entries.flatten() {
        let name = e.file_name();
        let at = name.to_str().and_then(|n| n.split_once('-')).and_then(|(t, _)| t.parse::<u64>().ok());
        if at.is_some_and(|t| now.saturating_sub(t) >= RETIRED_GRACE_SECS) {
            let _ = std::fs::remove_file(e.path());
        }
    }
}

#[cfg(test)]
mod retire_tests {
    use super::*;

    #[test]
    fn retired_files_wait_out_the_grace_period() {
        let root = std::env::temp_dir().join(format!("climbos-retire-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        std::fs::create_dir_all(root.join("delta")).unwrap();
        let f = root.join("delta").join("d000001.parquet");
        std::fs::write(&f, b"x").unwrap();
        retire_files(&root, vec![f.clone()]);
        assert!(!f.exists());
        let dir = root.join("delta").join("retired");
        assert_eq!(std::fs::read_dir(&dir).unwrap().count(), 1, "kept for running searches");
        std::fs::write(dir.join("1-old.parquet"), b"x").unwrap();
        purge_retired(&dir, RETIRED_GRACE_SECS + 1);
        let left: Vec<_> = std::fs::read_dir(&dir).unwrap().flatten().map(|e| e.file_name().into_string().unwrap()).collect();
        assert_eq!(left.len(), 1, "{left:?}");
        assert!(!left[0].starts_with("1-"), "{left:?}");
        let _ = std::fs::remove_dir_all(&root);
    }
}
