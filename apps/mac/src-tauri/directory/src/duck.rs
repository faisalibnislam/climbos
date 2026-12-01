//! The engine's DuckDB, kept by the shell: `duck.*` commands mirror what the
//! engine's old DuckDB child process (duck-child.mjs) answered, so the
//! engine's SQL (search, facets, merge and rebuild, key indexes, lookups,
//! Admin › Data) runs here unchanged.
//!
//!   duck.open {db, config}        opens a database (memory_limit, threads, temp_directory...)
//!   duck.connect {db, conn}       a named connection ("<db>:<n>")
//!   duck.run {conn, sql, params}  runs SQL
//!   duck.read {conn, sql, params} → {names, types, rows}
//!   duck.append {conn, table, rows: [[[kind, value]...]...]}
//!   duck.progress {conn}          → DuckDB's estimate for the running statement
//!   duck.interrupt {conn}, duck.close {conn}
//!   duck.rss                      → this process's memory (macOS physical footprint)
//!   duck.exit {db}                closes the database and gives freed memory back to the system
//!
//! Statements on one connection run one at a time (the engine sends them in
//! order); progress and interrupt reach a running statement from another
//! thread.

use std::collections::HashMap;
use std::sync::{Arc, Mutex, OnceLock};
use std::time::Instant;

use serde_json::{json, Value};

use crate::engine::{Cell, Conn, ConnHandle, Db, Param};

pub struct Slot {
    conn: Mutex<Conn>,
    handle: ConnHandle,
    // The database stays open while a connection to it does.
    _db: Arc<Db>,
}

impl Slot {
    /// Runs `f` on this connection (waiting for a statement already running on it).
    pub fn with<T>(&self, f: impl FnOnce(&Conn) -> Result<T, String>) -> Result<T, String> {
        let c = self.conn.lock().map_err(|_| "A DuckDB connection failed earlier.".to_string())?;
        f(&c)
    }
}

/// Databases by the engine's name for them (one in the app; tests open several), and connections by name.
#[derive(Default)]
pub struct Host {
    dbs: Mutex<HashMap<String, Arc<Db>>>,
    conns: Mutex<HashMap<String, Arc<Slot>>>,
    configs: Mutex<HashMap<String, Vec<(String, String)>>>,
}

pub fn host() -> &'static Host {
    static HOST: OnceLock<Host> = OnceLock::new();
    HOST.get_or_init(Host::default)
}

impl Host {
    pub fn open(&self, db: &str, config: Vec<(String, String)>) -> Result<(), String> {
        let handle = Arc::new(Db::open(&config)?);
        self.configs.lock().unwrap().insert(db.to_string(), config);
        self.dbs.lock().unwrap().insert(db.to_string(), handle);
        Ok(())
    }

    pub fn db(&self, db: &str) -> Result<Arc<Db>, String> {
        self.dbs.lock().unwrap().get(db).cloned().ok_or_else(|| "The Directory's DuckDB isn't open.".to_string())
    }

    pub fn connect(&self, db: &str, name: &str) -> Result<Arc<Slot>, String> {
        let db = self.db(db)?;
        let conn = db.connect()?;
        let slot = Arc::new(Slot { handle: conn.handle(), conn: Mutex::new(conn), _db: db });
        self.conns.lock().unwrap().insert(name.to_string(), slot.clone());
        Ok(slot)
    }

    /// The engine's connection by name.
    pub fn slot(&self, name: &str) -> Result<Arc<Slot>, String> {
        self.conns.lock().unwrap().get(name).cloned().ok_or_else(|| format!("No DuckDB connection {name}."))
    }

    /// A connection of the Rust side's own (index builds, source readers), not shared with the engine. The database
    /// handle comes along so it outlives the connection.
    pub fn private(&self, db: &str) -> Result<(Arc<Db>, Conn), String> {
        let handle = self.db(db)?;
        let c = handle.connect()?;
        Ok((handle, c))
    }

    pub fn close(&self, name: &str) {
        let slot = self.conns.lock().unwrap().remove(name);
        drop(slot);
    }

    /// Closes a database (connections still running keep it until they close) and gives freed memory back.
    pub fn exit(&self, db: &str) {
        self.conns.lock().unwrap().retain(|k, _| !k.starts_with(&format!("{db}:")));
        self.dbs.lock().unwrap().remove(db);
        relieve_memory();
    }

    /// Closes everything (the engine has gone).
    pub fn exit_all(&self) {
        self.conns.lock().unwrap().clear();
        self.dbs.lock().unwrap().clear();
        relieve_memory();
    }

    pub fn setting(&self, db: &str, key: &str) -> Option<String> {
        self.configs.lock().unwrap().get(db)?.iter().find(|(k, _)| k == key).map(|(_, v)| v.clone())
    }
}

fn s<'a>(p: &'a Value, k: &str) -> Result<&'a str, String> {
    p.get(k).and_then(Value::as_str).ok_or_else(|| format!("Missing {k}."))
}

fn params(p: &Value) -> Vec<Param> {
    p.get("params").and_then(Value::as_array).map(|a| a.iter().map(Param::from_json).collect()).unwrap_or_default()
}

fn cells(row: &Value) -> Vec<Cell> {
    row.as_array()
        .map(|cells| {
            cells
                .iter()
                .map(|c| {
                    let kind = c.get(0).and_then(Value::as_str).unwrap_or("null");
                    let v = c.get(1).unwrap_or(&Value::Null);
                    if v.is_null() {
                        return Cell::Null;
                    }
                    match kind {
                        "boolean" => Cell::Bool(v.as_bool().unwrap_or(false)),
                        "integer" => Cell::Int(v.as_i64().unwrap_or(0) as i32),
                        "bigint" => Cell::BigInt(v.as_i64().or_else(|| v.as_str().and_then(|x| x.parse().ok())).unwrap_or(0)),
                        "double" => Cell::Double(v.as_f64().unwrap_or(0.0)),
                        "null" => Cell::Null,
                        _ => Cell::Text(v.as_str().map(str::to_string).unwrap_or_else(|| v.to_string())),
                    }
                })
                .collect()
        })
        .unwrap_or_default()
}

/// DUCK_TRACE=1: each statement over 300 ms with its time and this process's memory, on stderr (finding what grows
/// with the size of the directory).
fn traced<T>(sql: &str, f: impl FnOnce() -> Result<T, String>) -> Result<T, String> {
    static TRACE: OnceLock<bool> = OnceLock::new();
    if !*TRACE.get_or_init(|| std::env::var("DUCK_TRACE").as_deref() == Ok("1")) {
        return f();
    }
    let t0 = Instant::now();
    let out = f();
    let ms = t0.elapsed().as_millis();
    if ms > 300 {
        let one_line: String = sql.split_whitespace().collect::<Vec<_>>().join(" ").chars().take(160).collect();
        eprintln!("[duck-trace] {ms} ms foot {:.2} GB | {one_line}", footprint() as f64 / 1e9);
    }
    out
}

pub fn handle(op: &str, p: &Value) -> Result<Value, String> {
    let h = host();
    match op {
        "open" => {
            let config = p
                .get("config")
                .and_then(Value::as_object)
                .map(|m| m.iter().map(|(k, v)| (k.clone(), v.as_str().map(str::to_string).unwrap_or_else(|| v.to_string()))).collect())
                .unwrap_or_default();
            h.open(s(p, "db")?, config)?;
            Ok(json!({ "pid": std::process::id() }))
        }
        "connect" => {
            h.connect(s(p, "db")?, s(p, "conn")?)?;
            Ok(Value::Null)
        }
        "run" => {
            let sql = s(p, "sql")?;
            let args = params(p);
            h.slot(s(p, "conn")?)?.with(|c| traced(sql, || c.run_params(sql, &args)))?;
            Ok(Value::Null)
        }
        "read" => {
            let sql = s(p, "sql")?;
            let args = params(p);
            let t = h.slot(s(p, "conn")?)?.with(|c| traced(sql, || c.read(sql, &args)))?;
            Ok(json!({ "names": t.names, "types": t.types, "rows": t.rows }))
        }
        "append" => {
            let table = s(p, "table")?;
            let rows: Vec<Vec<Cell>> = p.get("rows").and_then(Value::as_array).map(|r| r.iter().map(cells).collect()).unwrap_or_default();
            let n = h.slot(s(p, "conn")?)?.with(|c| c.append(table, rows))?;
            Ok(json!(n))
        }
        "progress" => match h.slot(s(p, "conn")?) {
            Ok(slot) => {
                let (pct, done, total) = slot.handle.progress();
                Ok(json!({ "percentage": pct, "rows_processed": done, "total_rows_to_process": total }))
            }
            Err(_) => Ok(Value::Null),
        },
        "interrupt" => {
            if let Ok(slot) = h.slot(s(p, "conn")?) {
                slot.handle.interrupt();
            }
            Ok(Value::Null)
        }
        "close" => {
            h.close(s(p, "conn")?);
            Ok(Value::Null)
        }
        "rss" => Ok(json!(footprint())),
        "exit" => {
            h.exit(s(p, "db")?);
            Ok(Value::Null)
        }
        other => Err(format!("Unknown DuckDB operation {other}.")),
    }
}

/// This process's memory as macOS counts it (physical footprint: what Activity Monitor and memory pressure see);
/// resident memory elsewhere.
pub fn footprint() -> u64 {
    #[cfg(target_os = "macos")]
    unsafe {
        let mut info: libc::rusage_info_v2 = std::mem::zeroed();
        if libc::proc_pid_rusage(std::process::id() as i32, libc::RUSAGE_INFO_V2, &mut info as *mut _ as *mut libc::rusage_info_t) == 0 {
            return info.ri_phys_footprint;
        }
    }
    #[cfg(target_os = "linux")]
    if let Ok(s) = std::fs::read_to_string("/proc/self/statm") {
        if let Some(pages) = s.split_whitespace().nth(1).and_then(|x| x.parse::<u64>().ok()) {
            return pages * 4096;
        }
    }
    0
}

/// After the database closes: asks the allocator to hand freed pages back (macOS keeps them in the process
/// otherwise, which is why the engine used to restart DuckDB's process after a heavy job).
pub fn relieve_memory() {
    #[cfg(target_os = "macos")]
    unsafe {
        extern "C" {
            fn malloc_zone_pressure_relief(zone: *mut libc::c_void, goal: libc::size_t) -> libc::size_t;
        }
        malloc_zone_pressure_relief(std::ptr::null_mut(), 0);
    }
}
