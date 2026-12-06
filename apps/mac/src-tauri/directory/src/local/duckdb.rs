//! The Directory's DuckDB (src/engine/directory/duck.ts openDuck, now in Rust): one in-memory DuckDB with a memory cap
//! and a spill folder, so a 30 GB import or a scan of 300M rows never needs the data in memory. Postgres keeps the
//! Directory's metadata (datasets, jobs, reveals); the people live in Parquet files.
//!
//! - Searches and small changes run under the everyday cap; heavy jobs (`heavy`) get the larger cap, more while the
//!   Mac is plugged in and idle (boost.rs).
//! - After a heavy job the database closes once no connection is open (`recycle`), giving its memory back.
//! - While a statement runs, the free space of every disk the Directory writes to is read every second; when one gets
//!   down to the floor (10 GB) every running statement is stopped and the database restarts (deleting its spill).
//!
//! The database is registered in the shell's DuckDB host (duck.rs) under its id, so the readers and the index
//! (`dir.*`) find it the same way as before.

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, Weak};
use std::time::Duration;

use serde_json::{Map, Value};

use super::limits::{
    default_everyday_limit, default_memory_limit, disk_used, explicit_max_temp, free_bytes, free_floor, limit_text, max_temp_for,
    parse_bytes, plain_duck_error, DiskStop,
};
use super::sql::{lit, macros};
use crate::boost::{governor, BoostSource, Hold, Profile, Subscription};
use crate::duck::{footprint, host};
use crate::engine::{Cell, Conn, ConnHandle, Db, Param, Table};

/// Who says whether heavy jobs may boost.
#[derive(Clone, Default)]
pub enum Boost {
    /// The app's governor (boost::governor()).
    #[default]
    Global,
    /// Never (tests).
    Off,
    Source(Arc<dyn BoostSource>),
}

#[derive(Clone, Default)]
pub struct DuckOptions {
    pub temp_dir: PathBuf,
    pub memory_limit: Option<String>,
    pub everyday_limit: Option<String>,
    pub threads: Option<u64>,
    /// Also stop jobs when these disks get down to the floor (the Directory's own folder).
    pub watch_dirs: Vec<PathBuf>,
    pub boost: Boost,
}

struct St {
    is_open: bool,
    generation: u64,
    open: u64,
    heavy_jobs: u64,
    recycle_wanted: bool,
    spill: PathBuf,
    spill_root: PathBuf,
    spill_hit: Option<DiskStop>,
    everyday_limit: String,
    /// The cap and threads set on the database now.
    applied: (String, u64),
    ceilings: Vec<(u64, u64)>,
    boost_hold: Option<Hold>,
    boost_sub: Option<Subscription>,
    watched: HashSet<PathBuf>,
    watching: bool,
    db: Option<Arc<Db>>,
}

struct Inner {
    id: String,
    temp_dir: PathBuf,
    memory_limit: String,
    threads: u64,
    boost: Option<Arc<dyn BoostSource>>,
    st: Mutex<St>,
    /// Opening runs once at a time.
    opening: Mutex<()>,
    /// One cap change at a time.
    cap: Mutex<()>,
    defs: Mutex<Vec<(String, String)>>,
    running: Mutex<HashMap<u64, ConnHandle>>,
    seq: AtomicU64,
}

/// The Directory's DuckDB (cheap to clone).
#[derive(Clone)]
pub struct Duck(Arc<Inner>);

fn random_id() -> String {
    let n = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_nanos()).unwrap_or(0);
    static C: AtomicU64 = AtomicU64::new(0);
    format!("d{:012x}", (n as u64 ^ (std::process::id() as u64) << 32).wrapping_add(C.fetch_add(1, Ordering::Relaxed) * 7919) & 0xffff_ffff_ffff)
}

impl Duck {
    pub fn open(o: DuckOptions) -> Result<Duck, String> {
        std::fs::create_dir_all(&o.temp_dir).map_err(|e| format!("The Directory's temporary folder can't be made: {e}"))?;
        let memory_limit = o.memory_limit.clone().filter(|s| !s.is_empty()).unwrap_or_else(default_memory_limit);
        // Never above the heavy cap (tests run with small caps).
        let everyday = o.everyday_limit.clone().filter(|s| !s.is_empty()).unwrap_or_else(|| {
            let d = default_everyday_limit();
            if parse_bytes(&memory_limit) < parse_bytes(&d) { memory_limit.clone() } else { d }
        });
        // Leave a core or two for the interface; at most 8 (each thread keeps its own Parquet buffers outside the cap).
        let cores = std::thread::available_parallelism().map(|n| n.get() as u64).unwrap_or(1);
        let threads = o.threads.unwrap_or_else(|| cores.saturating_sub(2).clamp(1, 8));
        let boost: Option<Arc<dyn BoostSource>> = match o.boost {
            Boost::Global => Some(Arc::new(governor().clone())),
            Boost::Off => None,
            Boost::Source(s) => Some(s),
        };
        let d = Duck(Arc::new(Inner {
            id: random_id(),
            temp_dir: o.temp_dir.clone(),
            memory_limit,
            threads,
            boost,
            st: Mutex::new(St {
                is_open: false,
                generation: 0,
                open: 0,
                heavy_jobs: 0,
                recycle_wanted: false,
                spill: PathBuf::new(),
                spill_root: o.temp_dir.clone(),
                spill_hit: None,
                everyday_limit: everyday,
                applied: (String::new(), 0),
                ceilings: Vec::new(),
                boost_hold: None,
                boost_sub: None,
                watched: o.watch_dirs.into_iter().collect(),
                watching: false,
                db: None,
            }),
            opening: Mutex::new(()),
            cap: Mutex::new(()),
            defs: Mutex::new(vec![("macros".into(), macros().to_string())]),
            running: Mutex::new(HashMap::new()),
            seq: AtomicU64::new(0),
        }));
        d.start()?;
        Ok(d)
    }

    /// The database's name in the shell's DuckDB host (dir.* commands that open their own connection take it).
    pub fn id(&self) -> &str {
        &self.0.id
    }

    /// The cap for imports, rebuilds and other heavy jobs.
    pub fn memory_limit(&self) -> &str {
        &self.0.memory_limit
    }

    /// The everyday heavy-job thread count. Batch sizes and partition budgets are worked out from it, never from the
    /// boosted numbers, so dropping back to everyday in the middle of a step stays safe.
    pub fn threads(&self) -> u64 {
        self.0.threads
    }

    pub fn everyday_limit(&self) -> String {
        self.0.st.lock().unwrap().everyday_limit.clone()
    }

    pub fn spill_root(&self) -> PathBuf {
        self.0.st.lock().unwrap().spill_root.clone()
    }

    fn boosted(&self, st: &St) -> Option<crate::boost::Limits> {
        if st.heavy_jobs == 0 {
            return None;
        }
        let l = self.0.boost.as_ref()?.current();
        (l.profile == Profile::Boost).then_some(l)
    }

    fn heavy_cap(&self, st: &St) -> String {
        match self.boosted(st) {
            Some(b) if b.duck_memory as f64 > parse_bytes(&self.0.memory_limit) => limit_text(b.duck_memory),
            _ => self.0.memory_limit.clone(),
        }
    }

    fn threads_now_in(&self, st: &St) -> u64 {
        let want = self.boosted(st).map(|b| self.0.threads.max(b.duck_threads)).unwrap_or(self.0.threads);
        st.ceilings.iter().map(|c| c.1).fold(want, u64::min).max(1)
    }

    /// The threads DuckDB runs with right now (more while boosted, fewer under limit_threads).
    pub fn threads_now(&self) -> u64 {
        let st = self.0.st.lock().unwrap();
        self.threads_now_in(&st)
    }

    /// The heavy cap right now (memory_limit, or more while boosted).
    pub fn heavy_limit_now(&self) -> String {
        let st = self.0.st.lock().unwrap();
        self.heavy_cap(&st)
    }

    fn cap_in(&self, st: &St) -> String {
        if st.heavy_jobs > 0 { self.heavy_cap(st) } else { st.everyday_limit.clone() }
    }

    fn start(&self) -> Result<(), String> {
        let _o = self.0.opening.lock().unwrap_or_else(|e| e.into_inner());
        let (config, spill) = {
            let mut st = self.0.st.lock().unwrap();
            if st.is_open {
                return Ok(());
            }
            // A spill folder of its own each time it opens (an old one finishing must not remove the new one's files).
            st.generation += 1;
            st.spill = st.spill_root.join(format!("p{}-{}", st.generation, std::process::id()));
            std::fs::create_dir_all(&st.spill).map_err(|e| e.to_string())?;
            let spill_limit = max_temp_for(&st.spill);
            st.spill_hit = None;
            let applied = (self.cap_in(&st), self.threads_now_in(&st));
            st.applied = applied.clone();
            let config: Vec<(String, String)> = vec![
                ("threads".into(), applied.1.to_string()),
                // A partitioned write keeps up to this many rows per thread and partition before writing them out.
                ("partitioned_write_flush_threshold".into(), "50000".into()),
                // Never fetch extensions from the internet behind the user's back.
                ("autoinstall_known_extensions".into(), "false".into()),
                ("autoload_known_extensions".into(), "true".into()),
                ("memory_limit".into(), applied.0),
                ("temp_directory".into(), st.spill.to_string_lossy().into_owned()),
                ("max_temp_directory_size".into(), format!("{}MB", (spill_limit / 1e6).floor() as u64)),
            ];
            (config, st.spill.clone())
        };
        host().open(&self.0.id, config)?;
        let db = host().db(&self.0.id)?;
        let c = db.connect()?;
        // Parquet footers kept between queries: every search read all the search files' footers again, and every page's
        // people lookup the people files' (1.2-3.4 s for the owner's 7,185). The cache checks each file's inode, size
        // and modification (a rewritten file is read afresh) and is evicted within the memory cap. Set once the parquet
        // extension is loaded (it can't be set in the opening config).
        c.run("load parquet; set global parquet_metadata_cache = true")?;
        for (_, sql) in self.0.defs.lock().unwrap().iter() {
            c.run(sql)?;
        }
        drop(c);
        let mut st = self.0.st.lock().unwrap();
        st.db = Some(db);
        st.is_open = true;
        let _ = spill;
        Ok(())
    }

    fn stop_locked(&self, st: &mut St) {
        if !st.is_open {
            return;
        }
        st.is_open = false;
        st.db = None;
        let dir = st.spill.clone();
        host().exit(&self.0.id);
        let _ = std::fs::remove_dir_all(dir);
    }

    fn maybe_stop(&self) {
        let mut st = self.0.st.lock().unwrap();
        if !st.recycle_wanted || st.open > 0 || !st.is_open {
            return;
        }
        st.recycle_wanted = false;
        self.stop_locked(&mut st);
    }

    /// Closes the database (it reopens on the next connection).
    pub fn close(&self) {
        let mut st = self.0.st.lock().unwrap();
        self.stop_locked(&mut st);
    }

    /// Between steps of a long job: when no connection is open and this process holds more than the heavy cap plus
    /// 1 GB, closes the database so the next connection starts a fresh one. Also runs whenever the last connection closes.
    pub fn relieve(&self) {
        {
            let st = self.0.st.lock().unwrap();
            if !st.is_open || st.open > 0 {
                return;
            }
        }
        let rss = footprint() as f64;
        let mut st = self.0.st.lock().unwrap();
        let at = parse_bytes(&self.heavy_cap(&st)) + 1024f64.powi(3);
        if rss > at && st.open == 0 {
            st.recycle_wanted = true;
            drop(st);
            self.maybe_stop();
        }
    }

    /// After a heavy job: closes the database once no connection is open, giving its memory back; it reopens on use.
    pub fn recycle(&self) {
        self.0.st.lock().unwrap().recycle_wanted = true;
        self.maybe_stop();
    }

    /// Memory used by this process (macOS physical footprint).
    pub fn rss(&self) -> u64 {
        footprint()
    }

    /// Spill files under `dir` from now on, or back under the Directory's own temp folder with None. Takes effect when
    /// nothing is running (the database restarts on next use).
    pub fn set_spill_root(&self, dir: Option<&Path>) {
        let next = dir.map(Path::to_path_buf).unwrap_or_else(|| self.0.temp_dir.clone());
        {
            let mut st = self.0.st.lock().unwrap();
            if next == st.spill_root {
                return;
            }
            let _ = std::fs::create_dir_all(&next);
            st.spill_root = next;
            st.recycle_wanted = true;
        }
        self.maybe_stop();
    }

    /// Also stop jobs when the disk holding `dir` gets down to the free floor (an import's working folder).
    pub fn watch_dir(&self, dir: &Path, on: bool) {
        let mut st = self.0.st.lock().unwrap();
        if on {
            st.watched.insert(dir.to_path_buf());
        } else {
            st.watched.remove(dir);
        }
    }

    /// One cap change at a time, each setting the cap and threads of the moment. Going up, memory first and then
    /// threads; going down, threads first (fewer threads hold less), then memory.
    fn set_cap(&self) {
        let _turn = self.0.cap.lock().unwrap_or_else(|e| e.into_inner());
        let (db, want, applied) = {
            let st = self.0.st.lock().unwrap();
            let Some(db) = st.db.clone().filter(|_| st.is_open) else { return };
            (db, (self.cap_in(&st), self.threads_now_in(&st)), st.applied.clone())
        };
        if want == applied {
            return;
        }
        let Ok(c) = db.connect() else { return };
        let set_threads = |st: &mut St| {
            if want.1 != st.applied.1 && c.run(&format!("set global threads = {}", want.1)).is_ok() {
                st.applied.1 = want.1;
            }
        };
        let set_memory = |st: &mut St| {
            if want.0 != st.applied.0 && c.run(&format!("set global memory_limit = {}", lit(&want.0))).is_ok() {
                st.applied.0 = want.0.clone();
            }
        };
        let up = parse_bytes(&want.0) >= parse_bytes(if applied.0.is_empty() { &want.0 } else { &applied.0 });
        let mut st = self.0.st.lock().unwrap();
        if up {
            set_memory(&mut st);
            set_threads(&mut st);
        } else {
            set_threads(&mut st);
            set_memory(&mut st);
        }
    }

    /// Changes the search cap (applied at once unless a heavy job is running).
    pub fn set_everyday_limit(&self, limit: &str) {
        let heavy = {
            let mut st = self.0.st.lock().unwrap();
            if st.everyday_limit == limit {
                return;
            }
            st.everyday_limit = limit.to_string();
            st.heavy_jobs > 0
        };
        if !heavy {
            self.set_cap();
        }
    }

    /// At most `n` threads until the returned guard is dropped (an import's read under a small cap). Boost never goes
    /// above it.
    pub fn limit_threads(&self, n: u64) -> ThreadLimit {
        let id = self.0.seq.fetch_add(1, Ordering::Relaxed);
        self.0.st.lock().unwrap().ceilings.push((id, n.max(1)));
        self.set_cap();
        ThreadLimit { duck: Some(self.clone()), id }
    }

    /// What runs whenever DuckDB starts (macros and the like), in order: the import bench replays it elsewhere.
    pub fn definitions(&self) -> Vec<String> {
        self.0.defs.lock().unwrap().iter().map(|d| d.1.clone()).collect()
    }

    /// Runs `sql` now and again whenever DuckDB restarts (macros), replacing what was defined under `key`.
    pub fn define(&self, key: &str, sql: &str) -> Result<(), String> {
        {
            let mut defs = self.0.defs.lock().unwrap();
            if let Some(d) = defs.iter_mut().find(|d| d.0 == key) {
                d.1 = sql.to_string();
            } else {
                defs.push((key.to_string(), sql.to_string()));
            }
        }
        if !self.0.st.lock().unwrap().is_open {
            return Ok(());
        }
        self.connect()?.run(sql)
    }

    /// Runs a heavy job with the larger memory cap; the everyday cap comes back when the last heavy job ends.
    pub fn heavy<T>(&self, f: impl FnOnce() -> T) -> T {
        let first = {
            let mut st = self.0.st.lock().unwrap();
            st.heavy_jobs += 1;
            st.heavy_jobs == 1
        };
        if first {
            // The governor follows the Mac while heavy jobs run; each change of profile resets the cap and threads.
            if let Some(b) = &self.0.boost {
                let hold = b.hold();
                let weak: Weak<Inner> = Arc::downgrade(&self.0);
                let sub = b.on_change(Arc::new(move |_| {
                    if let Some(inner) = weak.upgrade() {
                        let d = Duck(inner);
                        std::thread::spawn(move || d.set_cap());
                    }
                }));
                let mut st = self.0.st.lock().unwrap();
                st.boost_hold = Some(hold);
                st.boost_sub = Some(sub);
            }
            self.set_cap();
        }
        struct End<'a>(&'a Duck);
        impl Drop for End<'_> {
            fn drop(&mut self) {
                let (hold, sub) = {
                    let mut st = self.0 .0.st.lock().unwrap();
                    st.heavy_jobs -= 1;
                    if st.heavy_jobs > 0 {
                        return;
                    }
                    (st.boost_hold.take(), st.boost_sub.take())
                };
                drop(sub);
                drop(hold);
                self.0.set_cap();
            }
        }
        let _end = End(self);
        f()
    }

    /// Whether a heavy job is running.
    pub fn is_heavy(&self) -> bool {
        self.0.st.lock().unwrap().heavy_jobs > 0
    }

    /// A new connection (one per concurrent query: imports and searches each use their own).
    pub fn connect(&self) -> Result<DuckConn, String> {
        // Counted from the start, so a recycle can't close the database while this connection is being opened.
        self.0.st.lock().unwrap().open += 1;
        let made = (|| {
            self.start()?;
            let db = self.0.st.lock().unwrap().db.clone().ok_or("The Directory's DuckDB isn't open.")?;
            let c = db.connect()?;
            Ok::<_, String>((db, c))
        })();
        match made {
            Ok((db, conn)) => Ok(DuckConn { handle: conn.handle(), conn: Some(conn), _db: db, duck: self.clone(), key: self.0.seq.fetch_add(1, Ordering::Relaxed) }),
            Err(e) => {
                self.0.st.lock().unwrap().open -= 1;
                Err(e)
            }
        }
    }

    fn statement_started(&self, key: u64, h: ConnHandle) {
        self.0.running.lock().unwrap().insert(key, h);
        self.watch_spill();
    }

    fn statement_ended(&self, key: u64) {
        let mut r = self.0.running.lock().unwrap();
        r.remove(&key);
        // Once the stopped statements have all ended, later ones are on their own again.
        if r.is_empty() {
            self.0.st.lock().unwrap().spill_hit = None;
        }
    }

    /// While statements run, reads the free space of every disk the Directory writes to every second; when one gets
    /// down to the floor, stops every running statement (the database restarts when idle, deleting its spill files).
    fn watch_spill(&self) {
        {
            let mut st = self.0.st.lock().unwrap();
            if st.watching {
                return;
            }
            st.watching = true;
        }
        let weak = Arc::downgrade(&self.0);
        std::thread::Builder::new()
            .name("climbos-duck-watch".into())
            .spawn(move || loop {
                std::thread::sleep(Duration::from_secs(1));
                let Some(inner) = weak.upgrade() else { return };
                let d = Duck(inner);
                if d.0.running.lock().unwrap().is_empty() {
                    d.0.st.lock().unwrap().watching = false;
                    return;
                }
                let (spill, spill_root, watched, hit_already) = {
                    let st = d.0.st.lock().unwrap();
                    (st.spill.clone(), st.spill_root.clone(), st.watched.clone(), st.spill_hit.is_some())
                };
                if hit_already {
                    continue;
                }
                let floor = free_floor();
                let limit = explicit_max_temp();
                let mut hit = None;
                if let Some(limit) = limit {
                    let used = disk_used(&spill);
                    if used as f64 > limit {
                        hit = Some(DiskStop { dir: spill.clone(), free: free_bytes(&spill), spilled: used, limit: Some(limit) });
                    }
                } else {
                    for dir in std::iter::once(&spill).chain(watched.iter()) {
                        let free = free_bytes(dir);
                        if free < floor {
                            let shown = if *dir == spill { spill_root.clone() } else { dir.clone() };
                            hit = Some(DiskStop { dir: shown, free, spilled: disk_used(&spill), limit: None });
                            break;
                        }
                    }
                }
                let Some(hit) = hit else { continue };
                {
                    let mut st = d.0.st.lock().unwrap();
                    st.spill_hit = Some(hit);
                    st.recycle_wanted = true;
                }
                for h in d.0.running.lock().unwrap().values() {
                    h.interrupt();
                }
            })
            .ok();
    }

    fn plain(&self, e: String) -> String {
        let st = self.0.st.lock().unwrap();
        plain_duck_error(&e, &self.cap_in(&st), st.spill_hit.as_ref())
    }

    /// The everyday cap for searches; for tests.
    pub fn applied(&self) -> (String, u64) {
        self.0.st.lock().unwrap().applied.clone()
    }
}

/// A `limit_threads` ceiling; dropping it lifts the ceiling.
pub struct ThreadLimit {
    duck: Option<Duck>,
    id: u64,
}

impl Drop for ThreadLimit {
    fn drop(&mut self) {
        if let Some(d) = self.duck.take() {
            d.0.st.lock().unwrap().ceilings.retain(|c| c.0 != self.id);
            d.set_cap();
        }
    }
}

/// One connection. Statements run on the caller's thread; `handle()` reaches a running statement from another one.
pub struct DuckConn {
    conn: Option<Conn>,
    handle: ConnHandle,
    _db: Arc<Db>,
    duck: Duck,
    key: u64,
}

impl DuckConn {
    fn statement<T>(&self, f: impl FnOnce(&Conn) -> Result<T, String>) -> Result<T, String> {
        let c = self.conn.as_ref().ok_or("This DuckDB connection is closed.")?;
        self.duck.statement_started(self.key, self.handle);
        let out = f(c);
        let out = out.map_err(|e| self.duck.plain(e));
        self.duck.statement_ended(self.key);
        out
    }

    pub fn run(&self, sql: &str) -> Result<(), String> {
        self.statement(|c| c.run(sql))
    }

    pub fn run_params(&self, sql: &str, params: &[Param]) -> Result<(), String> {
        self.statement(|c| c.run_params(sql, params))
    }

    pub fn read(&self, sql: &str, params: &[Param]) -> Result<Table, String> {
        self.statement(|c| c.read(sql, params))
    }

    /// Rows as JSON objects (BIGINT as numbers when they fit, lists as arrays, dates as ISO text).
    pub fn rows(&self, sql: &str, params: &[Param]) -> Result<Vec<Map<String, Value>>, String> {
        Ok(self.read(sql, params)?.objects())
    }

    /// Calls `each` with every row as it's read (columns first), so a large result never sits in memory whole.
    pub fn stream(&self, sql: &str, each: impl FnMut(&[String], Vec<Value>) -> Result<(), String>) -> Result<(), String> {
        self.statement(|c| c.stream(sql, each))
    }

    pub fn append(&self, table: &str, rows: impl IntoIterator<Item = Vec<Cell>>) -> Result<usize, String> {
        self.statement(|c| c.append(table, rows))
    }

    /// The underlying connection (readers and index code of this crate that take an engine::Conn).
    pub fn raw(&self) -> &Conn {
        self.conn.as_ref().expect("open connection")
    }

    pub fn handle(&self) -> ConnHandle {
        self.handle
    }

    pub fn interrupt(&self) {
        self.handle.interrupt();
    }

    pub fn duck(&self) -> &Duck {
        &self.duck
    }
}

impl Drop for DuckConn {
    fn drop(&mut self) {
        drop(self.conn.take());
        let last = {
            let mut st = self.duck.0.st.lock().unwrap();
            st.open -= 1;
            st.open == 0
        };
        self.duck.maybe_stop();
        if last {
            self.duck.relieve();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::boost::{BoostGovernor, BoostWiring, Conditions, GovernorOptions, Machine, Power, Thermal};

    fn tmp(name: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("climbos-duck-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        d
    }

    #[test]
    fn runs_reads_and_recycles() {
        let d = Duck::open(DuckOptions { temp_dir: tmp("basic"), memory_limit: Some("1GB".into()), threads: Some(2), boost: Boost::Off, ..Default::default() }).unwrap();
        {
            let c = d.connect().unwrap();
            let r = c.rows("select norm_email(' Ann@Example.COM ') as e, 42::bigint as n", &[]).unwrap();
            assert_eq!(r[0]["e"], "ann@example.com");
            assert_eq!(r[0]["n"], 42);
        }
        d.heavy(|| {
            assert_eq!(d.applied(), ("1GB".into(), 2));
        });
        d.recycle();
        assert!(!d.0.st.lock().unwrap().is_open);
        // Reopens on use, macros included.
        let c = d.connect().unwrap();
        assert_eq!(c.rows("select domain_from('https://www.Acme.com/x') as d", &[]).unwrap()[0]["d"], "acme.com");
    }

    #[test]
    fn heavy_jobs_boost_and_drop_back() {
        let g = BoostGovernor::new(GovernorOptions {
            machine: Some(Machine { cores: 18, memory: 48 * 1024u64.pow(3) }),
            log: Some(Arc::new(|_: &str| {})),
            ..Default::default()
        });
        g.configure(Some(BoostWiring {
            read: Arc::new(|| Some(Conditions { power: Power::Ac, hid_idle_ms: Some(600_000), low_power: false, thermal: Thermal::Nominal })),
            apply_shell: None,
        }));
        let d = Duck::open(DuckOptions {
            temp_dir: tmp("boost"),
            memory_limit: Some("1GB".into()),
            everyday_limit: Some("256MB".into()),
            threads: Some(2),
            boost: Boost::Source(Arc::new(g)),
            ..Default::default()
        })
        .unwrap();
        assert_eq!(d.applied(), ("256MB".into(), 2));
        d.heavy(|| {
            assert_eq!(d.applied(), ("20GB".into(), 16));
            let limit = d.limit_threads(4);
            assert_eq!(d.applied().1, 4);
            drop(limit);
            assert_eq!(d.applied().1, 16);
        });
        assert_eq!(d.applied(), ("256MB".into(), 2));
    }
}
