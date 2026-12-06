//! The climbOS Directory in the Mac app (src/engine/directory/index.ts openLocalDirectory): people in Parquet under
//! <data>/directory, searched and imported with DuckDB; Postgres keeps the datasets, jobs and reveals (docs/Plan.md
//! 10.7, 10.14, 10.17).
//!
//! `LocalDirectory::open` does what openLocalDirectory did: the local schema changes, the DuckDB with its caps and the
//! 10 GB watch on the Directory's own disk, the working space, the store, the merged model (folding change rows in as
//! they arrive, the keyword index built in the background for directories made before it), and the saved database
//! connections. `LocalDirectory::get` opens it once for the app, on first use.

use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

use climbos_directory::local::working_space::WorkingSpace;
use climbos_directory::local::{Boost, DirectoryStore, Duck, DuckOptions};
use serde_json::Value;

use super::databases::DbConnections;
use super::merged::{DirectoryModel, ModelLog};
use super::pg::Pg;
use super::secrets::{platform_secrets, SecretStore};

/// `[directory] <message> <details as JSON>` on stderr (climbos.log), as the engine's Directory log.
pub fn directory_log() -> ModelLog {
    Arc::new(|_level, msg, meta| {
        let meta = if meta.is_null() { "{}".to_string() } else { meta.to_string() };
        eprintln!("[directory] {msg} {meta}");
    })
}

/// Schema changes only the Mac app makes, and the SQL other parts add (lanes, search, AI clean-up), run as the cluster
/// owner when the Directory opens. Parts register theirs with `add_local_sql` before the first open.
static LOCAL_SQL: Mutex<Vec<String>> = Mutex::new(Vec::new());

/// Adds schema SQL run (as the owner) every time the Directory opens, after LOCAL_DIRECTORY_SQL.
pub fn add_local_sql(sql: &str) {
    LOCAL_SQL.lock().unwrap().push(sql.to_string());
}

/// Called with every Directory once it is open (parts that keep a layer beside the model attach it here: the AI
/// clean-up's search overlay). Parts register theirs with `add_open_hook` before the first open.
pub type OpenHook = fn(&Arc<LocalDirectory>);

static OPEN_HOOKS: Mutex<Vec<OpenHook>> = Mutex::new(Vec::new());

/// Adds a hook run every time a Directory opens (each hook once, however often it is added).
pub fn add_open_hook(hook: OpenHook) {
    let mut list = OPEN_HOOKS.lock().unwrap_or_else(|e| e.into_inner());
    if !list.iter().any(|h| std::ptr::fn_addr_eq(*h, hook)) {
        list.push(hook);
    }
}

/// index.ts LOCAL_DIRECTORY_SQL, without the lanes part (lanes.rs adds it): a file chosen on this computer can be far
/// bigger than a browser upload, so the dataset's size check is widened; deleting a dataset is a job (one at a time
/// per dataset); a job's payload may hold a custom database query and a JSON file's column paths.
pub fn local_directory_sql() -> String {
    format!(
        "
  alter table public.directory_datasets drop constraint if exists directory_datasets_file_bytes_check;
  alter table public.directory_datasets add constraint directory_datasets_file_bytes_check check (file_bytes >= 0);
  {}
  alter table public.directory_jobs drop constraint if exists directory_jobs_payload_check;
  alter table public.directory_jobs add constraint directory_jobs_payload_check check (jsonb_typeof(payload) = 'object' and octet_length(payload::text) <= 64000);
  create unique index if not exists directory_jobs_one_delete on public.directory_jobs (dataset_id)
    where kind = 'directory_delete' and status in ('queued', 'running');
",
        climbos_directory::local::model::DIRECTORY_JOB_KINDS_SQL
    )
}

pub struct OpenOptions {
    pub data_dir: PathBuf,
    pub pg: Pg,
    pub memory_limit: Option<String>,
    pub threads: Option<u64>,
    pub boost: Boost,
    pub secrets: Option<Arc<dyn SecretStore>>,
    pub log: ModelLog,
    /// Search and AI clean-up schema the model runs at open (their modules own it).
    pub extra_schema: Vec<String>,
}

impl OpenOptions {
    pub fn new(data_dir: &Path, pg: Pg) -> OpenOptions {
        OpenOptions { data_dir: data_dir.to_path_buf(), pg, memory_limit: None, threads: None, boost: Boost::Global, secrets: None, log: directory_log(), extra_schema: vec![] }
    }
}

/// The Directory, open.
pub struct LocalDirectory {
    pub root: PathBuf,
    pub pg: Pg,
    pub duck: Duck,
    pub store: Arc<DirectoryStore>,
    pub model: Arc<DirectoryModel>,
    pub working_space: Arc<WorkingSpace>,
    pub connections: Arc<DbConnections>,
    pub log: ModelLog,
}

/// The app's Directory once opened (LocalDirectory::get).
static APP_DIR: Mutex<Option<Arc<LocalDirectory>>> = Mutex::new(None);

impl LocalDirectory {
    pub fn open(o: OpenOptions) -> Result<Arc<LocalDirectory>, String> {
        o.pg.exec_schema(&local_directory_sql())?;
        // The duplicate rules' placeholder names ("Robert Robert", digits, keyboard mash) are junk for the AI clean-up too.
        climbos_directory::aiclean::junk::set_junk_name_rule(Some(Arc::new(|full: &str, first: Option<&str>, last: Option<&str>| {
            climbos_directory::local::junk::junk_name_reason(Some(full), first, last).map(str::to_string)
        })));
        for sql in LOCAL_SQL.lock().unwrap().clone() {
            o.pg.exec_schema(&sql)?;
        }
        let root = o.data_dir.join("directory");
        // DuckDB runs in this process; heavy imports and rebuilds get the larger cap and the database closes after each
        // heavy job, giving its memory back. The watch keeps the last 10 GB free on the Directory's own disk too.
        let duck = Duck::open(DuckOptions {
            temp_dir: root.join("tmp"),
            memory_limit: o.memory_limit.clone(),
            everyday_limit: None,
            threads: o.threads,
            watch_dirs: vec![root.clone()],
            boost: o.boost.clone(),
        })?;
        // The working space for big imports, per Mac.
        let working_space = Arc::new(WorkingSpace::new(&root));
        let store = DirectoryStore::open(&root, duck.clone())?;
        let model = DirectoryModel::open(store.clone(), o.pg.clone(), o.log.clone(), &o.extra_schema)?;
        // Change rows made here or received from teammates are folded in as they arrive.
        model.start_auto_apply(2000);
        // Directories built before the keyword index get it in the background.
        {
            let (m, log) = (model.clone(), o.log.clone());
            std::thread::Builder::new()
                .name("climbos-directory-text".into())
                .spawn(move || {
                    if let Err(e) = m.ensure_text() {
                        log("warn", "search index build failed", &serde_json::json!({ "error": e }));
                    }
                })
                .map_err(|e| e.to_string())?;
        }
        // Saved database connections: details in a file, passwords in the Keychain.
        let secrets: Arc<dyn SecretStore> = o.secrets.clone().unwrap_or_else(|| Arc::from(platform_secrets()));
        let connections = Arc::new(DbConnections::new(&root.join("connections.json"), secrets));
        let dir = Arc::new(LocalDirectory { root, pg: o.pg, duck, store, model, working_space, connections, log: o.log });
        let hooks = OPEN_HOOKS.lock().unwrap_or_else(|e| e.into_inner()).clone();
        for hook in hooks {
            hook(&dir);
        }
        Ok(dir)
    }

    /// Stops the model's background work, waits for erasures, and closes DuckDB.
    pub fn close(&self) {
        self.model.stop();
        self.store.settled();
        self.duck.close();
    }

    /// Quitting: stops the app's Directory's background folding (its thread retried every 2 s once PostgreSQL had
    /// stopped, about 9,500 log lines a quit) before the database goes. Nothing when it was never opened.
    pub fn stop_app_background() {
        let d = APP_DIR.lock().unwrap_or_else(|e| e.into_inner()).clone();
        if let Some(d) = d {
            d.model.stop();
        }
    }

    /// The app's Directory when it's already open (never opens it).
    pub fn opened() -> Option<Arc<LocalDirectory>> {
        APP_DIR.lock().unwrap_or_else(|e| e.into_inner()).clone()
    }

    /// The app's Directory, opened on first use (Postgres must be running).
    pub fn get(data_dir: &Path) -> Result<Arc<LocalDirectory>, String> {
        let mut one = APP_DIR.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(d) = one.as_ref() {
            return Ok(d.clone());
        }
        let svc = crate::db::service().map_err(|e| e.message)?;
        let owner = tauri::async_runtime::block_on(crate::db::open_standalone(
            None,
            crate::db::Target {
                socket_dir: crate::postgres::socket_dir(data_dir),
                port: crate::postgres::PORT,
                database: crate::postgres::DATABASE.into(),
                user: crate::postgres::OWNER.into(),
            },
            2,
        ))
        .map_err(|e| e.message)?;
        let d = LocalDirectory::open(OpenOptions::new(data_dir, Pg::new(svc, Some(owner))))?;
        d.connect_app_hooks();
        *one = Some(d.clone());
        Ok(d)
    }
}

impl LocalDirectory {
    /// The app's hooks for an open Directory (index.ts and the engine's wiring): team sync hears about change rows
    /// folded in, smart search reads the Directory's titles, kept job start and geo columns are promoted once, and
    /// possible duplicates are checked once with the duplicate rules of 2026-12-03 (recheck.rs).
    pub fn connect_app_hooks(self: &Arc<Self>) {
        *self.model.on_arrived.lock().unwrap() = Some(Arc::new(|n| crate::sync::note_arrived(n as usize)));
        self.provide_titles();
        // Local AI for duplicates: e5, GLiNER and Qwen on pairs the rules leave in question, while the Mac is idle.
        super::dup_ai::install(self);
        super::wiring::connect(self);
        if self.store.manifest().people.is_some() {
            let (pg, root, log) = (self.pg.clone(), self.root.clone(), self.log.clone());
            std::thread::spawn(move || {
                if let Err(e) = super::promote::queue_promote_extras(&pg, &root, true) {
                    log("warn", "promote extras: not queued", &serde_json::json!({ "error": e.message }));
                }
                // Possible duplicates and past automatic merges checked once with the duplicate rules of 2026-12-03.
                if let Err(e) = super::recheck::queue_match_recheck(&pg, true) {
                    log("warn", "duplicates re-check: not queued", &serde_json::json!({ "error": e }));
                }
            });
        }
    }

    /// Smart search's Directory titles (search/directory-titles.ts): the search table's titles, read on a named DuckDB
    /// connection that's opened again whenever the database has restarted.
    fn provide_titles(self: &Arc<Self>) {
        use crate::search::directory_titles::{provide, DirectoryTitlesSpec};
        let name = format!("{}:titles", self.duck.id());
        let (me, n) = (Arc::downgrade(self), name.clone());
        let base = Arc::new(move || {
            let d = me.upgrade()?;
            if d.store.manifest().version == 0 {
                return None;
            }
            // The database may have closed after a heavy job: open it, and the named connection with it.
            drop(d.duck.connect().ok()?);
            let host = climbos_directory::duck::host();
            if host.slot(&n).is_err() {
                host.connect(d.duck.id(), &n).ok()?;
            }
            Some(super::search::search_base(&d, &[], false, false, false))
        });
        let me = Arc::downgrade(self);
        let version = Arc::new(move || match me.upgrade() {
            Some(d) => format!("{}:{}", d.model.search.manifest().version, d.store.manifest().totals.people),
            None => "0:0".into(),
        });
        let me = Arc::downgrade(self);
        let heavy: crate::search::directory_titles::Heavy = Arc::new(move |f: &mut dyn FnMut() -> Result<(), String>| match me.upgrade() {
            Some(d) => d.duck.heavy(f),
            None => f(),
        });
        provide(DirectoryTitlesSpec { conn: name, base, version, heavy: Some(heavy) });
    }
}

/// A JSON value's text (empty for null).
pub fn text(v: &Value) -> String {
    match v {
        Value::String(s) => s.clone(),
        Value::Null => String::new(),
        other => other.to_string(),
    }
}
