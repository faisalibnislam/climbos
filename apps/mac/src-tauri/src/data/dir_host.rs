//! Admin › Data's view of the app's Rust Directory (crate::directory::LocalDirectory): the store's parts come from
//! StoreHost, the rest from the merged model, the import, the database connections, the disk report and remove-empty.
//! Everything that blocks (DuckDB, the model) runs on a blocking thread.

use std::path::{Path, PathBuf};
use std::sync::atomic::AtomicBool;
use std::sync::{Arc, Mutex};

use climbos_directory::local::companies::CompanyStore;
use climbos_directory::local::searchtable::SearchTable;
use climbos_directory::local::{normalise, schema, DirectoryStore};
use serde_json::{json, Map, Value};

use super::duck::Duck;
use super::host::{Chunk, DirLock, DirectoryHost, FolderSql, JobInfo, Leftover, Manifest, OpenSource, SourceChunks, StageFn, StopFn};
use super::jobs::{BoxFut, Fail};
use super::rpc::Caller;
use super::store_host::StoreHost;
use crate::directory::LocalDirectory;

pub struct DirHost {
    pub dir: Arc<LocalDirectory>,
    pub data_dir: PathBuf,
    store: StoreHost,
}

impl DirHost {
    pub fn new(dir: Arc<LocalDirectory>, data_dir: PathBuf) -> DirHost {
        DirHost { store: StoreHost::new(dir.store.clone()), dir, data_dir }
    }
}

async fn blocking<T: Send + 'static>(f: impl FnOnce() -> Result<T, String> + Send + 'static) -> Result<T, Fail> {
    tokio::task::spawn_blocking(f).await.map_err(|e| Fail::Other(e.to_string()))?.map_err(Fail::Other)
}

fn role_of(name: &str) -> crate::db::Role {
    match name {
        "service_role" => crate::db::Role::ServiceRole,
        "authenticated" => crate::db::Role::Authenticated,
        _ => crate::db::Role::Anon,
    }
}

/// An opened source (sources.rs OpenedSource) read chunk by chunk on a blocking thread.
struct Opened {
    src: Arc<Mutex<climbos_directory::local::sources::OpenedSource>>,
    live: Arc<Mutex<(f64, String)>>,
    unit: &'static str,
    total: Option<f64>,
}

impl SourceChunks for Opened {
    fn next_chunk(&mut self) -> BoxFut<'_, Result<Option<Chunk>, Fail>> {
        let src = self.src.clone();
        Box::pin(async move {
            let c = tokio::task::spawn_blocking(move || src.lock().unwrap().next_chunk()).await.map_err(|e| Fail::Other(e.to_string()))?;
            match c {
                Ok(Some(c)) => Ok(Some(Chunk {
                    file: PathBuf::from(&c.file),
                    format: c.format.clone().unwrap_or_else(|| "csv".into()),
                    header: c.header,
                    parallel: c.parallel,
                    next: serde_json::to_value(&c.next).unwrap_or(Value::Null),
                    bytes_done: c.bytes_done as f64,
                })),
                Ok(None) => Ok(None),
                Err(e) if e.permanent => Err(Fail::Permanent(e.message)),
                Err(e) => Err(Fail::Other(e.message)),
            }
        })
    }
    fn unit(&self) -> &str {
        self.unit
    }
    fn total(&self) -> Option<f64> {
        self.total
    }
    fn live(&self) -> (f64, String) {
        self.live.lock().unwrap().clone()
    }
    fn close(&mut self) -> BoxFut<'_, ()> {
        let src = self.src.clone();
        Box::pin(async move {
            let _ = tokio::task::spawn_blocking(move || src.lock().unwrap().close()).await;
        })
    }
}

impl DirectoryHost for DirHost {
    fn root(&self) -> PathBuf {
        self.dir.root.clone()
    }
    fn manifest(&self) -> Manifest {
        self.store.manifest()
    }
    fn save_manifest(&self, patch: Map<String, Value>) -> Result<(), Fail> {
        self.store.save_manifest(patch)
    }
    fn locked(&self) -> bool {
        self.store.locked()
    }
    fn lock(&self) -> BoxFut<'_, DirLock> {
        self.store.lock()
    }
    fn connect(&self) -> Result<Duck, Fail> {
        self.store.connect()
    }
    fn people_sql(&self) -> String {
        self.store.people_sql()
    }
    fn visible_sql(&self) -> String {
        self.store.visible_sql()
    }
    fn folder_sql(&self, root: &Path) -> FolderSql {
        schema::share_stubs(&self.dir.root, root);
        let people = match DirectoryStore::open(root, self.dir.duck.clone()) {
            Ok(s) => (s.people_sql(), s.manifest().people.is_some()),
            Err(_) => (self.dir.store.base_sql(None), false),
        };
        let companies = CompanyStore::new(&root.join("companies"));
        let search = SearchTable::new(&root.join("search"), self.dir.duck.id());
        FolderSql {
            people: people.0,
            has_people: people.1,
            companies: companies.manifest().base.is_some().then(|| companies.sql()),
            search: search.ready().then(|| search.sql()),
        }
    }
    fn heavy(&self) -> BoxFut<'_, DirLock> {
        self.store.heavy()
    }
    fn rewrite_people(&self, relation: String, job_id: String, stage: StageFn, stop: StopFn, every_ms: u64) -> BoxFut<'_, Result<(), Fail>> {
        self.store.rewrite_people(relation, job_id, stage, stop, every_ms)
    }
    fn purge_erased(&self) -> BoxFut<'_, Result<(), Fail>> {
        self.store.purge_erased()
    }
    fn recount_totals(&self) -> BoxFut<'_, Result<(), Fail>> {
        self.store.recount_totals()
    }
    fn find_leftovers(&self, jobs: &[JobInfo]) -> Vec<Leftover> {
        use crate::directory::disk::{find_leftovers, JobInfo as DJob, LeftoverOptions};
        let jobs: Vec<DJob> = jobs.iter().map(|j| DJob { id: j.id.clone(), kind: j.kind.clone(), dataset_id: j.dataset_id.clone(), status: j.status.clone() }).collect();
        let people = self.dir.store.manifest().people;
        find_leftovers(&self.dir.root, &LeftoverOptions { jobs: &jobs, current_people: people.as_deref(), pid: None, now: None, alive: None })
            .into_iter()
            .map(|l| Leftover { path: PathBuf::from(l.path), kind: l.kind.to_string(), bytes: l.bytes })
            .collect()
    }
    fn remove_failed_imports(&self, before_ms: i64) -> BoxFut<'_, Result<Vec<String>, Fail>> {
        let dir = self.dir.clone();
        Box::pin(blocking(move || {
            use crate::directory::remove_empty::{remove_failed_imports, Reason, RemoveDeps};
            let deps = RemoveDeps { pg: &dir.pg, store: &dir.store, working_space: Some(&dir.working_space) };
            remove_failed_imports(&deps, None, Reason::Housekeeping, Some(&super::util::iso(before_ms)))
        }))
    }
    fn source_root(&self) -> PathBuf {
        self.dir.model.source_root.clone()
    }
    fn source_files(&self) -> Vec<PathBuf> {
        self.dir.model.source_files().into_iter().map(PathBuf::from).collect()
    }
    fn sources_sql(&self) -> String {
        self.dir.model.sources_sql(None)
    }
    fn not_kept_datasets(&self) -> Vec<String> {
        self.dir.model.not_kept_datasets()
    }
    fn recompute(&self, ids: Vec<i64>) -> BoxFut<'_, Result<(), Fail>> {
        let model = self.dir.model.clone();
        Box::pin(blocking(move || {
            let c = model.connect()?;
            model.recompute(&c, &ids).map(|_| ())
        }))
    }
    fn search_text_path(&self) -> Option<PathBuf> {
        self.dir.model.search.text_path()
    }
    fn reload_files(&self, keep: Vec<PathBuf>) -> BoxFut<'_, Result<(), Fail>> {
        let model = self.dir.model.clone();
        Box::pin(blocking(move || model.reload_files(&keep)))
    }
    fn apply_pending(&self, progress: Arc<dyn Fn(&str) + Send + Sync>) -> BoxFut<'_, Result<i64, Fail>> {
        let model = self.dir.model.clone();
        Box::pin(blocking(move || model.apply_pending(None, None, Some(&|s: &str| progress(s))).map(|r| r.applied as i64)))
    }
    fn rebuild(&self, stage: StageFn, stop: StopFn, every_ms: u64) -> BoxFut<'_, Result<i64, Fail>> {
        let model = self.dir.model.clone();
        Box::pin(blocking(move || {
            let on = |a: &str, b: &str, p: f64| stage(a, b, p);
            let st = || stop();
            let o = crate::directory::merged::RebuildOptions { on_progress: &on, should_stop: Some(&st), every: Some(std::time::Duration::from_millis(every_ms)), full: true };
            model.rebuild(&o).map(|r| r.people)
        }))
    }
    fn erase(&self, email: String, caller: Caller) -> BoxFut<'_, Result<Value, Fail>> {
        let dir = self.dir.clone();
        Box::pin(async move {
            tokio::task::spawn_blocking(move || {
                let c = crate::directory::types::Caller { role: role_of(&caller.role), claims: caller.claims.clone() };
                crate::directory::rpc_admin::erase(&dir, &json!({ "email_in": email }), &c)
            })
            .await
            .map_err(|e| Fail::Other(e.to_string()))?
            .map_err(|e| Fail::Rest { status: e.status, code: e.code, message: e.message })
        })
    }
    fn connections(&self) -> Vec<Value> {
        self.dir.connections.list().iter().map(connection_json).collect()
    }
    fn connection(&self, id: &str) -> Option<Value> {
        self.dir.connections.get(id).as_ref().map(connection_json)
    }
    fn test_connection(&self, id: String) -> BoxFut<'_, Result<usize, String>> {
        let conns = self.dir.connections.clone();
        Box::pin(async move {
            tokio::task::spawn_blocking(move || {
                let info = conns.get(&id).ok_or("That connection isn't saved on this Mac.")?;
                let mut client = conns.open(&info, None).map_err(|e| e.message)?;
                let n = crate::directory::databases::list_tables(client.as_mut()).map(|t| t.len()).map_err(|e| e.message);
                client.close();
                n
            })
            .await
            .map_err(|e| e.to_string())?
        })
    }
    fn run_import(&self, job_id: String, abort: Arc<AtomicBool>) -> BoxFut<'_, Result<(), Fail>> {
        let (dir, storage) = (self.dir.clone(), self.data_dir.join("storage"));
        Box::pin(blocking(move || {
            let task = crate::directory::import::make_import(crate::directory::import::ImportDeps::of(&dir, &storage));
            let ctx = crate::directory::types::JobCtx { attempts: 1, max_attempts: 3, queue_name: None, abort };
            dir.duck.heavy(|| task(&json!({ "directory_job_id": job_id }), &ctx))
        }))
    }
    fn check_columns(&self, file: PathBuf, payload: Value, headers: Vec<String>) -> BoxFut<'_, Result<(), Fail>> {
        let duck = self.dir.duck.clone();
        Box::pin(async move {
            let pv = tokio::task::spawn_blocking(move || climbos_directory::local::sources::preview_source(&file, payload.get("table").and_then(Value::as_str), Some(&duck)))
                .await
                .map_err(|e| Fail::Other(e.to_string()))?
                .map_err(|e| Fail::Permanent(e.message))?;
            let now: Vec<String> = pv["headers"].as_array().map(|a| a.iter().map(|h| h.as_str().map(str::to_string).unwrap_or_else(|| h.to_string())).collect()).unwrap_or_default();
            let same = now.len() == headers.len() && now.iter().zip(&headers).all(|(a, b)| a.trim().to_lowercase() == b.trim().to_lowercase());
            if !same {
                let shown = now.iter().take(6).cloned().collect::<Vec<_>>().join(", ");
                return Err(Fail::Permanent(format!(
                    "The file's columns changed ({shown}{}). Import it as a new dataset to map them again.",
                    if now.len() > 6 { ", …" } else { "" }
                )));
            }
            Ok(())
        })
    }
    fn open_source<'a>(&'a self, o: OpenSource<'a>) -> BoxFut<'a, Result<Box<dyn SourceChunks>, Fail>> {
        use climbos_directory::local::sources::{OpenOptions, SourcePayload};
        let (duck, conns) = (self.dir.duck.clone(), self.dir.connections.clone());
        let file = o.file.map(Path::to_path_buf);
        let payload: Result<SourcePayload, _> = serde_json::from_value(o.payload.clone());
        let cursor = serde_json::from_value(o.cursor.clone()).unwrap_or_default();
        let mut opts = OpenOptions::new(o.work, cursor, o.width, o.chunk_bytes, o.first_index);
        let live = Arc::new(Mutex::new((0.0, String::new())));
        let l2 = live.clone();
        opts.on_bytes = Some(Arc::new(move |n, note, _rows| *l2.lock().unwrap() = (n as f64, note.unwrap_or("").to_string())));
        Box::pin(async move {
            let payload = payload.map_err(|e| Fail::Permanent(format!("The import's source can't be read: {e}")))?;
            let opened = tokio::task::spawn_blocking(move || crate::directory::sources::open_source(file.as_deref(), &payload, Some(&duck), Some(&conns), opts))
                .await
                .map_err(|e| Fail::Other(e.to_string()))?
                .map_err(|e| if e.permanent { Fail::Permanent(e.message) } else { Fail::Other(e.message) })?;
            let (unit, total) = (opened.unit, opened.total);
            Ok(Box::new(Opened { src: Arc::new(Mutex::new(opened)), live, unit, total }) as Box<dyn SourceChunks>)
        })
    }
    fn prepare_normaliser<'a>(&'a self, d: &'a mut Duck, free: Vec<String>, supps: Vec<String>) -> BoxFut<'a, Result<(), Fail>> {
        Box::pin(d.with(move |c| normalise::prepare_lookups(c, &free, &supps)))
    }
    fn normalise_sql<'a>(&'a self, d: &'a mut Duck, view: &'a str, mapping: &'a Value, headers: &'a [String]) -> BoxFut<'a, Result<String, Fail>> {
        let plan = normalise::plan_columns(mapping.as_object().unwrap_or(&Map::new()), headers);
        let view = view.to_string();
        Box::pin(d.with(move |c| normalise::normalise_chunk(c, &view, &plan)))
    }
    fn reject_reason_sql(&self, col: &str) -> String {
        normalise::reject_reason_sql(col)
    }
    fn with_stub(&self, kind: &str, files: &[PathBuf]) -> String {
        self.store.with_stub(kind, files)
    }
    fn merge_fields(&self) -> Vec<String> {
        self.store.merge_fields()
    }
}

/// A saved connection as the page lists it, with "PostgreSQL · host/db".
fn connection_json(c: &crate::directory::databases::DbConnectionInfo) -> Value {
    let mut v = serde_json::to_value(c).unwrap_or(json!({}));
    v["label"] = json!(format!("{} · {}", c.engine.label(), crate::directory::databases::connection_label(c)));
    v
}
