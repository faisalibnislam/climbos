//! What Admin › Data needs from the Directory (the seam to the Directory's Rust store and merged model, ported on the
//! native-directory branch). TypeScript reached into DirectoryStore, DirectoryModel, the import task and the database
//! connections directly; here those are one trait, so this module builds and is tested on its own, and the Directory
//! implements it once (`impl DirectoryHost for …`).
//!
//! Everything a method does is what the TypeScript call named beside it did. Methods that change the Directory's files
//! run inside [`DirectoryHost::lock`] where TypeScript ran them inside `store.withLock`.

use std::path::{Path, PathBuf};
use std::sync::Arc;

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

use super::duck::Duck;
use super::jobs::{BoxFut, Fail};

/// store.ts Manifest, as manifest.json has it (fields Admin › Data reads; the rest is kept as it is).
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct Manifest {
    #[serde(default)]
    pub version: i64,
    #[serde(default)]
    pub people: Option<String>,
    #[serde(default)]
    pub totals: Map<String, Value>,
    #[serde(default)]
    pub bytes: i64,
    #[serde(default)]
    pub applied_jobs: Vec<String>,
    #[serde(default)]
    pub pending_erase: Vec<String>,
    #[serde(default)]
    pub pending_erase_ids: Vec<i64>,
    #[serde(default)]
    pub delta: Vec<String>,
    #[serde(default)]
    pub updated_at: String,
    #[serde(flatten)]
    pub rest: Map<String, Value>,
}

impl Manifest {
    pub fn total(&self, k: &str) -> i64 {
        self.totals.get(k).and_then(Value::as_f64).unwrap_or(0.0) as i64
    }
    /// Reads `<root>/manifest.json` (an empty Directory when there's none).
    pub fn read(root: &Path) -> Manifest {
        super::util::read_json(&root.join("manifest.json")).and_then(|v| serde_json::from_value(v).ok()).unwrap_or_default()
    }
}

/// A held lock on the Directory's files (`store.withLock`): released when dropped.
pub type DirLock = Box<dyn Send + Sync>;

/// SQL relations over a copy of the Directory's folder (a backup's frozen files or a restored copy), with the live
/// Directory's schema stubs shared (schema.ts shareStubs; DirectoryStore, CompanyStore and SearchTable on that root).
pub struct FolderSql {
    pub people: String,
    pub has_people: bool,
    pub companies: Option<String>,
    pub search: Option<String>,
}

/// A leftover file or folder (directory/disk.ts findLeftovers).
#[derive(Debug, Clone)]
pub struct Leftover {
    pub path: PathBuf,
    /// "import", "spill", "work", "version" or "restore".
    pub kind: String,
    pub bytes: u64,
}

/// A job as findLeftovers sees it.
#[derive(Debug, Clone)]
pub struct JobInfo {
    pub id: String,
    pub kind: String,
    pub dataset_id: Option<String>,
    pub status: String,
}

/// One chunk of a source being read (directory/sources.ts Chunk).
#[derive(Debug, Clone)]
pub struct Chunk {
    pub file: PathBuf,
    /// "csv" or "parquet" (rows with an `ok` column).
    pub format: String,
    pub header: bool,
    pub parallel: bool,
    /// Where the next read starts (saved in the checkpoint).
    pub next: Value,
    pub bytes_done: f64,
}

/// An opened source (openSource): chunks one after another, and how much there is.
pub trait SourceChunks: Send {
    fn next_chunk(&mut self) -> BoxFut<'_, Result<Option<Chunk>, Fail>>;
    /// "rows" or "bytes".
    fn unit(&self) -> &str;
    fn total(&self) -> Option<f64>;
    /// Bytes read so far and a note ("waiting for the database"…), for the bar.
    fn live(&self) -> (f64, String);
    fn close(&mut self) -> BoxFut<'_, ()>;
}

pub struct OpenSource<'a> {
    pub file: Option<&'a Path>,
    pub payload: &'a Value,
    pub work: &'a Path,
    pub cursor: Value,
    pub width: usize,
    pub chunk_bytes: u64,
    pub first_index: u64,
}

pub type StageFn = Arc<dyn Fn(&str, &str, f64) + Send + Sync>;
pub type StopFn = Arc<dyn Fn() -> bool + Send + Sync>;

pub trait DirectoryHost: Send + Sync {
    // ------------------------------------------------------------ the store (store.ts)
    /// The Directory's folder (`store.root`).
    fn root(&self) -> PathBuf;
    /// The current manifest (`store.manifest`).
    fn manifest(&self) -> Manifest;
    /// Merges these fields into the manifest and saves it (`store.saveManifest`).
    fn save_manifest(&self, patch: Map<String, Value>) -> Result<(), Fail>;
    /// Another change to the Directory's files holds the lock now (`store.locked`).
    fn locked(&self) -> bool;
    /// Waits for, then holds, the lock on the Directory's files (`store.withLock`).
    fn lock(&self) -> BoxFut<'_, DirLock>;
    /// A connection on the Directory's DuckDB (`store.duck.connect()`).
    fn connect(&self) -> Result<Duck, Fail>;
    /// The current people (`store.peopleSql()`).
    fn people_sql(&self) -> String;
    /// The people searches may see, without erased people still in the files (`store.visibleSql()`).
    fn visible_sql(&self) -> String;
    /// Relations over a copy of the Directory's folder at `root` (snapshotCounts' stores).
    fn folder_sql(&self, root: &Path) -> FolderSql;
    /// Holds the heavy memory cap until dropped, then gives DuckDB's memory back (`duck.heavy` + `duck.recycle`).
    fn heavy(&self) -> BoxFut<'_, DirLock>;
    /// Writes `relation` as the people's next version and switches to it, marking `job_id` applied; an empty result
    /// empties the Directory; erased people waiting are purged after (trash.ts writeAndSwitch, with the import's
    /// thread rule for compaction). Call inside the lock.
    fn rewrite_people(&self, relation: String, job_id: String, stage: StageFn, stop: StopFn, every_ms: u64) -> BoxFut<'_, Result<(), Fail>>;
    /// Removes people waiting to be erased from every layer's files (`store.purgeErased`). Call inside the lock.
    fn purge_erased(&self) -> BoxFut<'_, Result<(), Fail>>;
    /// Counts the people files again and saves the totals (`store.totalsOf` + `saveManifest`). Call inside the lock.
    fn recount_totals(&self) -> BoxFut<'_, Result<(), Fail>>;
    /// Leftover staging, spill, work and old-version files no job needs (disk.ts findLeftovers).
    fn find_leftovers(&self, jobs: &[JobInfo]) -> Vec<Leftover>;
    /// Removes failed datasets with no people last changed before `before_ms` (remove-empty.ts removeFailedImports).
    fn remove_failed_imports(&self, before_ms: i64) -> BoxFut<'_, Result<Vec<String>, Fail>>;

    // ------------------------------------------------------------ the merged model (merged.ts)
    /// Where source rows live (`model.sourceRoot`).
    fn source_root(&self) -> PathBuf;
    /// Every source rows file (`model.sourceFiles()`).
    fn source_files(&self) -> Vec<PathBuf>;
    /// Every source row (`model.sourcesSql()`).
    fn sources_sql(&self) -> String;
    /// Datasets imported without their source rows (`model.notKeptDatasets()`).
    fn not_kept_datasets(&self) -> Vec<String>;
    /// Recomputes these people from their source rows and change rows (`model.recompute`). Call inside the lock.
    fn recompute(&self, ids: Vec<i64>) -> BoxFut<'_, Result<(), Fail>>;
    /// The keyword index's current text folder (`model.search.textPath()`), kept when files are reloaded.
    fn search_text_path(&self) -> Option<PathBuf>;
    /// Reloads every layer from the files after a restore put them back (`model.reloadFiles` + store.reload).
    fn reload_files(&self, keep: Vec<PathBuf>) -> BoxFut<'_, Result<(), Fail>>;
    /// Applies team change rows not yet in the files (`model.applyPending`); how many.
    fn apply_pending(&self, progress: Arc<dyn Fn(&str) + Send + Sync>) -> BoxFut<'_, Result<i64, Fail>>;
    /// Rebuilds every record from source rows (`model.rebuild`, format 1 restores); people.
    fn rebuild(&self, stage: StageFn, stop: StopFn, every_ms: u64) -> BoxFut<'_, Result<i64, Fail>>;

    // ------------------------------------------------------------ erasure (the Directory's admin_directory_erase)
    /// The Directory's own erasure RPC for this email, as `caller`: `{ removed, suppressed, … }`.
    fn erase(&self, email: String, caller: super::rpc::Caller) -> BoxFut<'_, Result<Value, Fail>>;

    // ------------------------------------------------------------ database connections (databases.ts)
    /// Saved connections, each with its `label` ("PostgreSQL · host/db").
    fn connections(&self) -> Vec<Value>;
    /// One saved connection with its label.
    fn connection(&self, id: &str) -> Option<Value>;
    /// Opens it and lists its tables; how many.
    fn test_connection(&self, id: String) -> BoxFut<'_, Result<usize, String>>;

    // ------------------------------------------------------------ imports (import.ts, sources.ts, normalise.ts)
    /// Runs a child directory_import job here (the Directory's import task).
    fn run_import(&self, job_id: String, abort: Arc<std::sync::atomic::AtomicBool>) -> BoxFut<'_, Result<(), Fail>>;
    /// Checks a file still has these columns (previewSource): Err with the plain reason.
    fn check_columns(&self, file: PathBuf, payload: Value, headers: Vec<String>) -> BoxFut<'_, Result<(), Fail>>;
    /// Opens a file or saved database for reading in chunks (openSource).
    fn open_source<'a>(&'a self, o: OpenSource<'a>) -> BoxFut<'a, Result<Box<dyn SourceChunks>, Fail>>;
    /// Builds the normaliser's lookups (free-mail domains, suppressions) on this connection (prepareLookups).
    fn prepare_normaliser<'a>(&'a self, d: &'a mut Duck, free_mail: Vec<String>, suppressions: Vec<String>) -> BoxFut<'a, Result<(), Fail>>;
    /// The SELECT normalising the rows of `view` with the dataset's mapping (planColumns + normaliseChunk).
    fn normalise_sql<'a>(&'a self, d: &'a mut Duck, view: &'a str, mapping: &'a Value, headers: &'a [String]) -> BoxFut<'a, Result<String, Fail>>;
    /// The plain reason for a staged row's reject code (rejectReasonSql).
    fn reject_reason_sql(&self, col: &str) -> String;
    /// read_parquet's file list with the schema stub of `kind` added (schema.ts withStub).
    fn with_stub(&self, kind: &str, files: &[PathBuf]) -> String;
    /// The merged fields an import keeps (model.ts MERGE_FIELDS).
    fn merge_fields(&self) -> Vec<String>;

    // ------------------------------------------------------------ merged companies (companies.rs)
    /// The current merged companies and how many there are, or None before the first company build (Admin ›
    /// Directory › Export).
    fn companies(&self) -> Option<(String, i64)> {
        let store = climbos_directory::local::companies::CompanyStore::new(&self.root().join("companies"));
        let m = store.manifest();
        m.base.is_some().then(|| (store.sql(), m.companies))
    }
}

pub type Host = Arc<dyn DirectoryHost>;

/// The free-mail domains in `public.is_free_mail`'s definition (normalise.ts freeMailFromDefinition).
pub fn free_mail_from_definition(def: &str) -> Vec<String> {
    let body = def.find(" in (").map(|i| &def[i..]).unwrap_or("");
    let re = regex::Regex::new(r"'([a-z0-9.-]+\.[a-z]{2,})'").unwrap();
    re.captures_iter(body).map(|c| c[1].to_string()).collect()
}
