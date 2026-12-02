//! The Directory as Admin › Data sees it, on the Rust store (climbos_directory::local: DuckDB manager, store, manifest,
//! schema stubs). What the merged model, the import and the disk report do (recompute, reload, apply_pending, rebuild,
//! erase, imports, leftovers) comes with the model's port; until then those answer with a plain "not ready" message,
//! and everything that reads or rewrites the store's own files works.

use std::path::{Path, PathBuf};
use std::sync::mpsc;
use std::sync::Arc;

use climbos_directory::local::{schema, DirectoryStore, Duck as LocalDuck};
use serde_json::{Map, Value};

use super::duck::Duck;
use super::host::{DirLock, DirectoryHost, FolderSql, JobInfo, Leftover, OpenSource, SourceChunks, StageFn, StopFn};
use super::jobs::{BoxFut, Fail};
use super::rpc::Caller;
use super::util::walk_files;

/// Holds something only a blocking closure can hold (`store.with_lock(|| …)`, `duck.heavy(|| …)`) from async code: a
/// thread enters it and waits there until the returned guard is dropped.
pub async fn hold_in_thread(enter: impl FnOnce(&mut dyn FnMut()) + Send + 'static) -> DirLock {
    let (held_tx, held_rx) = tokio::sync::oneshot::channel::<()>();
    let (release_tx, release_rx) = mpsc::channel::<()>();
    std::thread::spawn(move || {
        let mut held = Some(held_tx);
        let mut wait = move || {
            if let Some(t) = held.take() {
                let _ = t.send(());
            }
            // Returns when the guard (the sender) is dropped.
            let _ = release_rx.recv();
        };
        enter(&mut wait);
    });
    let _ = held_rx.await;
    Box::new(Release(release_tx))
}

struct Release(#[allow(dead_code)] mpsc::Sender<()>);

pub struct StoreHost {
    pub store: Arc<DirectoryStore>,
    pub duck: LocalDuck,
}

fn not_ready<T>() -> Result<T, Fail> {
    Err(Fail::Other("This needs the Directory's merged model, which isn't in the Rust app yet.".into()))
}

impl StoreHost {
    pub fn new(store: Arc<DirectoryStore>) -> StoreHost {
        StoreHost { duck: store.duck.clone(), store }
    }
}

impl DirectoryHost for StoreHost {
    fn root(&self) -> PathBuf {
        self.store.root.clone()
    }
    fn manifest(&self) -> super::host::Manifest {
        serde_json::to_value(self.store.manifest()).ok().and_then(|v| serde_json::from_value(v).ok()).unwrap_or_default()
    }
    fn save_manifest(&self, patch: Map<String, Value>) -> Result<(), Fail> {
        self.store
            .save_manifest(|m| {
                let mut v = serde_json::to_value(&*m).unwrap_or(Value::Null);
                if let Some(o) = v.as_object_mut() {
                    o.extend(patch);
                }
                if let Ok(n) = serde_json::from_value(v) {
                    *m = n;
                }
            })
            .map_err(Fail::Other)
    }
    fn locked(&self) -> bool {
        self.store.locked()
    }
    fn lock(&self) -> BoxFut<'_, DirLock> {
        let store = self.store.clone();
        Box::pin(hold_in_thread(move |wait| store.with_lock(wait)))
    }
    fn connect(&self) -> Result<Duck, Fail> {
        self.duck.connect().map(Duck::new).map_err(Fail::Other)
    }
    fn people_sql(&self) -> String {
        self.store.people_sql()
    }
    fn visible_sql(&self) -> String {
        self.store.visible_sql()
    }
    fn folder_sql(&self, root: &Path) -> FolderSql {
        schema::share_stubs(&self.store.root, root);
        match DirectoryStore::open(root, self.duck.clone()) {
            Ok(s) => FolderSql {
                people: s.people_sql(),
                has_people: s.manifest().people.is_some(),
                // Companies and the search table come with the merged model's port.
                companies: None,
                search: None,
            },
            Err(_) => FolderSql { people: self.store.base_sql(None), has_people: false, companies: None, search: None },
        }
    }
    fn heavy(&self) -> BoxFut<'_, DirLock> {
        let duck = self.duck.clone();
        Box::pin(async move {
            let g = hold_in_thread(move |wait| {
                duck.heavy(wait);
                duck.recycle();
            })
            .await;
            g
        })
    }
    fn rewrite_people(&self, relation: String, job_id: String, stage: StageFn, stop: StopFn, _every_ms: u64) -> BoxFut<'_, Result<(), Fail>> {
        let store = self.store.clone();
        Box::pin(async move {
            tokio::task::spawn_blocking(move || -> Result<(), String> {
                let c = store.duck.connect()?;
                let dir = store.next_version_dir();
                stage("Compacting", "Writing the people into fresh files", 0.0);
                store.write_version(
                    &c,
                    &relation,
                    &dir,
                    &mut |sql| if stop() { Err("Stopped by staff.".into()) } else { c.run(sql) },
                    &mut |done, total| stage("Compacting", &format!("Sorting people by id: file {done} of {total}"), 80.0 + done as f64 / total.max(1) as f64 * 15.0),
                )?;
                if stop() {
                    return Err("Stopped by staff.".into());
                }
                let any = walk_files(&store.root.join(&dir)).iter().any(|f| f.extension().map(|e| e == "parquet").unwrap_or(false));
                if any {
                    let job = job_id.clone();
                    store.switch_to(&c, &dir, move |m| {
                        m.applied_jobs.push(job);
                        let n = m.applied_jobs.len();
                        if n > 50 {
                            m.applied_jobs.drain(..n - 50);
                        }
                    })?;
                } else {
                    let _ = std::fs::remove_dir_all(store.root.join(&dir));
                }
                if !store.manifest().pending_erase.is_empty() {
                    store.purge_erased()?;
                }
                Ok(())
            })
            .await
            .map_err(|e| Fail::Other(e.to_string()))?
            .map_err(|e| if e == "Stopped by staff." { Fail::Other("Interrupted.".into()) } else { Fail::Other(e) })
        })
    }
    fn purge_erased(&self) -> BoxFut<'_, Result<(), Fail>> {
        let store = self.store.clone();
        Box::pin(async move { tokio::task::spawn_blocking(move || store.purge_erased()).await.map_err(|e| Fail::Other(e.to_string()))?.map_err(Fail::Other) })
    }
    fn recount_totals(&self) -> BoxFut<'_, Result<(), Fail>> {
        let store = self.store.clone();
        Box::pin(async move {
            tokio::task::spawn_blocking(move || -> Result<(), String> {
                let c = store.duck.connect()?;
                let (totals, _) = store.totals_of(&c, &store.people_sql())?;
                store.save_manifest(|m| m.totals = totals)
            })
            .await
            .map_err(|e| Fail::Other(e.to_string()))?
            .map_err(Fail::Other)
        })
    }
    fn find_leftovers(&self, _jobs: &[JobInfo]) -> Vec<Leftover> {
        // disk.rs findLeftovers comes with the Directory's port.
        vec![]
    }
    fn remove_failed_imports(&self, _before_ms: i64) -> BoxFut<'_, Result<Vec<String>, Fail>> {
        Box::pin(async { Ok(vec![]) })
    }
    fn source_root(&self) -> PathBuf {
        self.store.root.join("source")
    }
    fn source_files(&self) -> Vec<PathBuf> {
        let mut v: Vec<PathBuf> = walk_files(&self.source_root()).into_iter().filter(|f| f.extension().map(|e| e == "parquet").unwrap_or(false)).collect();
        v.sort();
        v
    }
    fn sources_sql(&self) -> String {
        let files: Vec<String> = self.source_files().iter().map(|f| f.to_string_lossy().to_string()).collect();
        if files.is_empty() {
            return "(select null::varchar as email, null::varchar as dataset_id, null::bigint as person_id where false)".into();
        }
        format!("read_parquet({}, union_by_name = true, hive_partitioning = false)", schema::with_stub(&self.store.root, "source", &files))
    }
    fn not_kept_datasets(&self) -> Vec<String> {
        std::fs::read_dir(self.source_root())
            .into_iter()
            .flatten()
            .flatten()
            .filter(|e| e.path().join("NOT_KEPT.json").exists())
            .filter_map(|e| e.file_name().to_string_lossy().strip_prefix("ds=").map(str::to_string))
            .collect()
    }
    fn recompute(&self, _ids: Vec<i64>) -> BoxFut<'_, Result<(), Fail>> {
        Box::pin(async { not_ready() })
    }
    fn search_text_path(&self) -> Option<PathBuf> {
        None
    }
    fn reload_files(&self, _keep: Vec<PathBuf>) -> BoxFut<'_, Result<(), Fail>> {
        let store = self.store.clone();
        Box::pin(async move { store.reload().map_err(Fail::Other) })
    }
    fn apply_pending(&self, _progress: Arc<dyn Fn(&str) + Send + Sync>) -> BoxFut<'_, Result<i64, Fail>> {
        Box::pin(async { not_ready() })
    }
    fn rebuild(&self, _stage: StageFn, _stop: StopFn, _every_ms: u64) -> BoxFut<'_, Result<i64, Fail>> {
        Box::pin(async { not_ready() })
    }
    fn erase(&self, _email: String, _caller: Caller) -> BoxFut<'_, Result<Value, Fail>> {
        Box::pin(async { not_ready() })
    }
    fn connections(&self) -> Vec<Value> {
        vec![]
    }
    fn connection(&self, _id: &str) -> Option<Value> {
        None
    }
    fn test_connection(&self, _id: String) -> BoxFut<'_, Result<usize, String>> {
        Box::pin(async { Err("That connection isn't saved on this Mac.".to_string()) })
    }
    fn run_import(&self, _job_id: String, _abort: Arc<std::sync::atomic::AtomicBool>) -> BoxFut<'_, Result<(), Fail>> {
        Box::pin(async { not_ready() })
    }
    fn check_columns(&self, _file: PathBuf, _payload: Value, _headers: Vec<String>) -> BoxFut<'_, Result<(), Fail>> {
        Box::pin(async { not_ready() })
    }
    fn open_source<'a>(&'a self, _o: OpenSource<'a>) -> BoxFut<'a, Result<Box<dyn SourceChunks>, Fail>> {
        Box::pin(async { not_ready() })
    }
    fn prepare_normaliser<'a>(&'a self, _d: &'a mut Duck, _free: Vec<String>, _supps: Vec<String>) -> BoxFut<'a, Result<(), Fail>> {
        Box::pin(async { not_ready() })
    }
    fn normalise_sql<'a>(&'a self, _d: &'a mut Duck, _view: &'a str, _mapping: &'a Value, _headers: &'a [String]) -> BoxFut<'a, Result<String, Fail>> {
        Box::pin(async { not_ready() })
    }
    fn reject_reason_sql(&self, col: &str) -> String {
        col.to_string()
    }
    fn with_stub(&self, kind: &str, files: &[PathBuf]) -> String {
        schema::with_stub(&self.store.root, kind, &files.iter().map(|f| f.to_string_lossy().to_string()).collect::<Vec<_>>())
    }
    fn merge_fields(&self) -> Vec<String> {
        climbos_directory::local::model::MERGE_FIELDS.iter().map(|f| f.to_string()).collect()
    }
}
