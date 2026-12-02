//! The workspace database's server: PostgreSQL 19, bundled in `Contents/Resources/postgres/` and started by climbOS
//! before any window (docs/native-rust-plan.md section 2).
//!
//! - First launch: `initdb` into `<data>/postgres` (UTF8, data checksums, `trust` on the Unix socket only, no TCP). A
//!   Mac that ran climbOS on PGlite gets its `<data>/pg` moved instead (postgres_move.rs).
//! - Every launch: settings in `<data>/postgres/climbos.conf` (rewritten each time, included from postgresql.conf),
//!   start `postgres`, wait until it takes connections (a crash recovery shows on the launch screen), set up the roles,
//!   run the migrations not yet applied as the cluster owner, then open the database service (db/).
//! - Quit: a fast shutdown, waited for up to 10 s (lib.rs `quit_cleanly`).
//! - Logs: `<data>/logs/postgres.log` (moved to postgres.1.log past 20 MB at launch).
//!
//! Roles: `climbos_owner` (the cluster's superuser) owns every object and runs migrations, so `security definer`
//! functions behave as they did under PGlite's `postgres`; climbOS logs in as `climbos_app` (sql/app_role.sql).
//!
//! If the server can't be started on a Mac whose data is still in PGlite, climbOS keeps running on PGlite and says why
//! (`fallback`); the background window asks `db_status` before opening its database.

use std::fs::{self, OpenOptions};
use std::io::Write as _;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

use serde_json::{json, Value};
use tauri::{AppHandle, Emitter, Manager};
use tokio::sync::watch;
use tokio_postgres::NoTls;

use crate::db::{self, Target};

pub const OWNER: &str = "climbos_owner";
pub const APP_ROLE: &str = "climbos_app";
pub const DATABASE: &str = "climbos";
pub const PORT: u16 = 5432;
/// Connections the app's pool may hold (the server allows 30: the Node engine's pool, the listener and the owner's
/// maintenance connection take the rest).
const POOL_MAX: usize = 8;
const LOG_MAX_BYTES: u64 = 20 * 1024 * 1024;
/// How long a start may take before climbOS gives up (crash recovery of a large database can take a while).
const START_TIMEOUT: Duration = Duration::from_secs(600);

pub const SUPABASE_SHIM: &str = include_str!("sql/supabase_shim.sql");
pub const APP_ROLE_SQL: &str = include_str!("sql/app_role.sql");
pub const LOCAL_TABLES_SQL: &str = include_str!("sql/local_tables.sql");

/// Where the database stands.
#[derive(Debug, Clone, PartialEq)]
pub enum Status {
    Starting(String),
    Ready,
    /// Running on PGlite (the data was never moved, and native Postgres couldn't start or move it): why.
    Fallback(String),
    /// Native Postgres holds the data but couldn't start: why.
    Failed(String),
}

fn status_channel() -> &'static (watch::Sender<Status>, watch::Receiver<Status>) {
    static CH: OnceLock<(watch::Sender<Status>, watch::Receiver<Status>)> = OnceLock::new();
    CH.get_or_init(|| watch::channel(Status::Starting("Opening your database".into())))
}

pub fn status() -> Status {
    status_channel().1.borrow().clone()
}

fn set_status(s: Status) {
    let _ = status_channel().0.send(s);
}

/// Waits until the database is ready, on PGlite, or failed.
pub async fn wait_settled() {
    let mut rx = status_channel().1.clone();
    let _ = rx.wait_for(|s| !matches!(s, Status::Starting(_))).await;
}


pub fn not_ready_message() -> String {
    match status() {
        Status::Starting(d) => format!("The database isn't open yet ({d})."),
        Status::Ready => "The database is ready.".into(),
        Status::Fallback(why) => format!("climbOS is running on its previous database: {why}"),
        Status::Failed(why) => format!("The database couldn't start: {why}"),
    }
}

struct Server {
    child: Child,
    cluster: PathBuf,
    bin: PathBuf,
}

static SERVER: Mutex<Option<Server>> = Mutex::new(None);
static TARGET: OnceLock<Target> = OnceLock::new();
static STOPPING: AtomicBool = AtomicBool::new(false);

/// True once quitting has started (the listener stops reconnecting).
pub fn stopping() -> bool {
    STOPPING.load(Ordering::SeqCst)
}

/// After the move's own short-lived server has stopped (postgres_move.rs), before the real start.
pub fn reset_stopping() {
    STOPPING.store(false, Ordering::SeqCst);
}

pub fn status_json() -> Value {
    let (state, detail) = match status() {
        Status::Starting(d) => ("starting", d),
        Status::Ready => ("ready", String::new()),
        Status::Fallback(d) => ("fallback", d),
        Status::Failed(d) => ("failed", d),
    };
    let target = TARGET.get();
    json!({
        "state": state,
        "detail": detail,
        "socket": target.map(|t| t.socket_dir.display().to_string()),
        "port": PORT,
        "database": DATABASE,
        "user": APP_ROLE,
    })
}

/// Settings for the Node engine, which connects to the socket itself with `pg`. The engine starts beside the database
/// (it waits for the background window anyway, whose status says whether the database is native), so these are set
/// whenever native PostgreSQL is in play.
pub fn engine_env() -> Vec<(&'static str, String)> {
    match (status(), TARGET.get()) {
        (Status::Starting(_) | Status::Ready, Some(t)) => vec![
            ("CLIMBOS_PG_SOCKET", t.socket_dir.display().to_string()),
            ("CLIMBOS_PG_PORT", PORT.to_string()),
            ("CLIMBOS_PG_DATABASE", DATABASE.to_string()),
            ("CLIMBOS_PG_USER", APP_ROLE.to_string()),
        ],
        _ => vec![],
    }
}

/// The bundled programs: `CLIMBOS_PG_BIN`, the app's resources, or (development) src-tauri/postgres/bin.
pub fn bin_dir(app: &AppHandle) -> Option<PathBuf> {
    let env = std::env::var_os("CLIMBOS_PG_BIN").filter(|v| !v.is_empty()).map(PathBuf::from);
    let bundled = app.path().resource_dir().ok().map(|d| d.join("postgres").join("bin"));
    let dev = Some(PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("postgres").join("bin"));
    [env, bundled, dev].into_iter().flatten().find(|d| d.join("postgres").is_file() && d.join("initdb").is_file())
}

fn migrations_dir(app: &AppHandle) -> PathBuf {
    let bundled = app.path().resource_dir().map(|d| d.join("migrations")).ok().filter(|p| p.is_dir());
    bundled.unwrap_or_else(|| PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../../supabase/migrations"))
}

/// The cluster folder in a data folder.
pub fn cluster_dir(data: &Path) -> PathBuf {
    data.join("postgres")
}

/// The socket folder: inside the cluster, unless that path is too long for a Unix socket (macOS allows 103 bytes),
/// then a private folder under /tmp named after the data folder.
pub fn socket_dir(data: &Path) -> PathBuf {
    let inside = cluster_dir(data).join("socket");
    if inside.join(format!(".s.PGSQL.{PORT}")).as_os_str().len() <= 100 {
        return inside;
    }
    use sha2::{Digest, Sha256};
    let h = Sha256::digest(data.display().to_string().as_bytes());
    let tag: String = h.iter().take(5).map(|b| format!("{b:02x}")).collect();
    // SAFETY: getuid has no preconditions.
    let uid = unsafe { libc::getuid() };
    PathBuf::from(format!("/tmp/climbos-{uid}-{tag}"))
}

/// The settings climbOS runs Postgres with (desktop sizes: plan section 2).
pub fn settings(socket: &Path) -> String {
    format!(
        "# Written by climbOS at every launch; edits here are replaced. Settings of its own go in postgresql.auto.conf.\n\
listen_addresses = ''\n\
port = {PORT}\n\
unix_socket_directories = '{}'\n\
unix_socket_permissions = 0700\n\
max_connections = 30\n\
superuser_reserved_connections = 3\n\
shared_buffers = 64MB\n\
work_mem = 8MB\n\
maintenance_work_mem = 64MB\n\
autovacuum = on\n\
checkpoint_timeout = 5min\n\
max_wal_size = 512MB\n\
min_wal_size = 80MB\n\
wal_compression = on\n\
default_toast_compression = lz4\n\
timezone = 'UTC'\n\
log_timezone = 'UTC'\n\
datestyle = 'iso, mdy'\n\
search_path = 'public'\n\
lc_messages = 'C'\n\
logging_collector = off\n\
log_destination = 'stderr'\n\
log_line_prefix = '%m [%p] '\n\
log_min_duration_statement = 3000\n\
log_checkpoints = off\n\
dynamic_shared_memory_type = posix\n\
huge_pages = off\n\
# Fewer helper processes on a desktop: plain reads instead of I/O workers, no replication.\n\
io_method = sync\n\
wal_level = minimal\n\
max_wal_senders = 0\n\
max_logical_replication_workers = 0\n\
max_worker_processes = 4\n\
max_parallel_workers_per_gather = 1\n\
autovacuum_max_workers = 2\n",
        socket.display().to_string().replace('\'', "''")
    )
}

/// Only the socket, only this Mac's user (the socket folder is 0700); no TCP lines at all.
pub const HBA: &str = "# Written by climbOS: connections only through the Unix socket in the data folder.\nlocal all all trust\n";

/// Writes climbos.conf and pg_hba.conf and makes sure postgresql.conf includes climbos.conf (last, so it wins).
pub fn write_config(cluster: &Path, socket: &Path) -> std::io::Result<()> {
    fs::create_dir_all(socket)?;
    set_mode(socket, 0o700)?;
    fs::write(cluster.join("climbos.conf"), settings(socket))?;
    fs::write(cluster.join("pg_hba.conf"), HBA)?;
    let conf = cluster.join("postgresql.conf");
    let text = fs::read_to_string(&conf).unwrap_or_default();
    if !text.contains("include_if_exists = 'climbos.conf'") {
        let mut f = OpenOptions::new().append(true).create(true).open(&conf)?;
        writeln!(f, "\n# climbOS's settings (climbos.conf, rewritten at every launch).\ninclude_if_exists = 'climbos.conf'")?;
    }
    Ok(())
}

#[cfg(unix)]
pub fn set_mode(p: &Path, mode: u32) -> std::io::Result<()> {
    use std::os::unix::fs::PermissionsExt;
    fs::set_permissions(p, fs::Permissions::from_mode(mode))
}

fn log_path(data: &Path) -> std::io::Result<PathBuf> {
    let p = data.join("logs").join("postgres.log");
    fs::create_dir_all(p.parent().unwrap_or(data))?;
    if fs::metadata(&p).map(|m| m.len() > LOG_MAX_BYTES).unwrap_or(false) {
        fs::rename(&p, p.with_file_name("postgres.1.log"))?;
    }
    Ok(p)
}

/// The last lines of the server's log, for a message when it won't start.
fn log_tail(data: &Path, lines: usize) -> String {
    let text = fs::read_to_string(data.join("logs").join("postgres.log")).unwrap_or_default();
    let all: Vec<&str> = text.lines().collect();
    all[all.len().saturating_sub(lines)..].join("\n")
}

/// `initdb` into a temporary folder, then moved into place, so a stopped first launch leaves no half-made cluster.
pub fn init_cluster(bin: &Path, cluster: &Path) -> Result<(), String> {
    let tmp = cluster.with_extension("init");
    let _ = fs::remove_dir_all(&tmp);
    let out = Command::new(bin.join("initdb"))
        .args(["-D"])
        .arg(&tmp)
        .args(["-U", OWNER, "--auth-local=trust", "--auth-host=reject", "-E", "UTF8", "--locale=C", "--locale-provider=builtin", "--builtin-locale=C.UTF-8", "--data-checksums", "--no-instructions"])
        .env("LC_ALL", "C")
        .output()
        .map_err(|e| format!("Couldn't run initdb: {e}"))?;
    if !out.status.success() {
        let _ = fs::remove_dir_all(&tmp);
        return Err(format!("initdb failed: {}", String::from_utf8_lossy(&out.stderr).trim()));
    }
    fs::rename(&tmp, cluster).map_err(|e| format!("Couldn't put the new database in place: {e}"))
}

/// pg_controldata's "Database cluster state" ("shut down", "in production", …).
pub fn cluster_state(bin: &Path, cluster: &Path) -> Option<String> {
    let out = Command::new(bin.join("pg_controldata")).arg("-D").arg(cluster).env("LC_ALL", "C").output().ok()?;
    String::from_utf8_lossy(&out.stdout).lines().find_map(|l| l.strip_prefix("Database cluster state:").map(|s| s.trim().to_string()))
}

/// A server left running by a climbOS that stopped without quitting: stop it (datalock.rs makes sure no other climbOS
/// uses this data folder, so it's ours).
fn stop_leftover(bin: &Path, cluster: &Path) {
    let pidfile = cluster.join("postmaster.pid");
    let Some(pid) = fs::read_to_string(&pidfile).ok().and_then(|t| t.lines().next().and_then(|l| l.trim().parse::<i32>().ok())) else { return };
    // SAFETY: signal 0 only checks that the process exists.
    if unsafe { libc::kill(pid, 0) } != 0 {
        return;
    }
    eprintln!("[postgres] a server from the last session is still running (pid {pid}); stopping it");
    let _ = Command::new(bin.join("pg_ctl")).arg("-D").arg(cluster).args(["-m", "fast", "-w", "-t", "30", "stop"]).stdout(Stdio::null()).stderr(Stdio::null()).status();
}

/// Starts `postgres` on `cluster` (config already written) with its output in the log. Returns once it takes
/// connections as `user`; `on_wait` hears how long it has waited.
pub async fn start_server(data: &Path, bin: &Path, cluster: &Path, socket: &Path, user: &str, mut on_wait: impl FnMut(Duration)) -> Result<(), String> {
    stop_leftover(bin, cluster);
    let log = log_path(data).map_err(|e| format!("Couldn't open the database log: {e}"))?;
    let out = OpenOptions::new().create(true).append(true).open(&log).map_err(|e| format!("Couldn't open the database log: {e}"))?;
    let err = out.try_clone().map_err(|e| e.to_string())?;
    let mut cmd = Command::new(bin.join("postgres"));
    cmd.arg("-D").arg(cluster).env("LC_ALL", "C").stdin(Stdio::null()).stdout(out).stderr(err);
    // Its own process group: a Ctrl-C in the terminal reaches climbOS, which then stops the server properly.
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        cmd.process_group(0);
    }
    let child = cmd.spawn().map_err(|e| format!("Couldn't start the database: {e}"))?;
    *SERVER.lock().unwrap() = Some(Server { child, cluster: cluster.to_path_buf(), bin: bin.to_path_buf() });

    let owner = Target { socket_dir: socket.to_path_buf(), port: PORT, database: "postgres".into(), user: user.into() };
    let t0 = Instant::now();
    loop {
        if let Ok((client, conn)) = owner.config("climbos-start").connect(NoTls).await {
            tauri::async_runtime::spawn(conn);
            drop(client);
            return Ok(());
        }
        if let Some(Server { child, .. }) = SERVER.lock().unwrap().as_mut() {
            if let Ok(Some(code)) = child.try_wait() {
                return Err(format!("The database stopped while starting ({code}). Its log says:\n{}", log_tail(data, 8)));
            }
        }
        if t0.elapsed() > START_TIMEOUT {
            return Err("The database didn't start within 10 minutes.".into());
        }
        on_wait(t0.elapsed());
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
}

/// Connects as the owner to `database`.
pub async fn owner_client(socket: &Path, database: &str) -> Result<tokio_postgres::Client, String> {
    let t = Target { socket_dir: socket.to_path_buf(), port: PORT, database: database.into(), user: OWNER.into() };
    let (client, conn) = t.config("climbos-setup").connect(NoTls).await.map_err(|e| format!("Couldn't connect to the database: {e}"))?;
    tauri::async_runtime::spawn(conn);
    Ok(client)
}

/// Roles, the database, Supabase's pieces, the migrations not yet applied and climbOS's own tables, as the owner.
/// `on_step(done, total, name)` reports migrations.
pub async fn prepare(socket: &Path, migrations: &Path, mut on_step: impl FnMut(usize, usize, &str)) -> Result<(), String> {
    let admin = owner_client(socket, "postgres").await?;
    admin.batch_execute(APP_ROLE_SQL).await.map_err(|e| format!("Couldn't set up the database roles: {e}"))?;
    let exists = admin.query_opt("select 1 from pg_database where datname = $1", &[&DATABASE]).await.map_err(|e| e.to_string())?.is_some();
    if !exists {
        admin.batch_execute(&format!("create database {DATABASE}")).await.map_err(|e| format!("Couldn't create the database: {e}"))?;
    }
    drop(admin);

    let c = owner_client(socket, DATABASE).await?;
    let fresh = c.query_one("select count(*)::int from pg_namespace where nspname = 'climbos_local'", &[]).await.map_err(|e| e.to_string())?.get::<_, i32>(0) == 0;
    if fresh {
        c.batch_execute(SUPABASE_SHIM).await.map_err(|e| format!("Couldn't set up the database: {e}"))?;
    }
    c.batch_execute(LOCAL_TABLES_SQL).await.map_err(|e| format!("Couldn't set up climbOS's tables: {e}"))?;
    let done: std::collections::HashSet<String> = c.query("select name from climbos_local.migrations", &[]).await.map_err(|e| e.to_string())?.iter().map(|r| r.get::<_, String>(0)).collect();
    let mut names: Vec<String> = fs::read_dir(migrations)
        .map_err(|e| format!("No migrations at {}: {e}", migrations.display()))?
        .flatten()
        .map(|e| e.file_name().to_string_lossy().to_string())
        .filter(|n| n.ends_with(".sql") && !done.contains(n))
        .collect();
    names.sort();
    let total = names.len();
    for (i, name) in names.iter().enumerate() {
        on_step(i, total, name);
        let sql = fs::read_to_string(migrations.join(name)).map_err(|e| format!("Couldn't read {name}: {e}"))?;
        c.batch_execute("begin").await.map_err(|e| e.to_string())?;
        let applied = async {
            c.batch_execute(&sql).await?;
            c.execute("insert into climbos_local.migrations (name) values ($1)", &[name]).await?;
            c.batch_execute("commit").await
        }
        .await;
        if let Err(e) = applied {
            let _ = c.batch_execute("rollback").await;
            return Err(format!("Couldn't update the database ({name}): {}", db::DbError::from(e)));
        }
    }
    if total > 0 {
        on_step(total, total, "");
    }
    Ok(())
}

fn launch(app: &AppHandle, step: &str, detail: &str, progress: Option<(u64, u64)>) {
    let mut line = json!({ "event": "launch", "step": step, "detail": detail });
    if let Some((done, total)) = progress {
        line["done"] = json!(done);
        line["total"] = json!(total);
    }
    let _ = app.emit("engine", line.to_string());
}

/// Starts the database off the main thread and runs `then` (lib.rs starts the engine, which gets the socket's address
/// and waits for the background window, which waits for the database).
pub fn install(app: &AppHandle, data: PathBuf, then: impl FnOnce(&AppHandle) + Send + 'static) {
    // The socket's address is known before the server is up: the engine starts now, beside it.
    let _ = TARGET.set(Target { socket_dir: socket_dir(&data), port: PORT, database: DATABASE.into(), user: APP_ROLE.into() });
    // CLIMBOS_DB=pglite, and the Node runtime of 1.1 or the PGlite benchmark (background.rs modes), keep PGlite and
    // leave `<data>/pg` where it is.
    let pglite = std::env::var("CLIMBOS_DB").as_deref() == Ok("pglite") || crate::background::mode() != "window";
    if pglite {
        set_status(Status::Fallback(format!("PGlite asked for (CLIMBOS_DB={}, runtime {})", std::env::var("CLIMBOS_DB").unwrap_or_default(), crate::background::mode())));
        then(app);
        return;
    }
    let handle = app.clone();
    std::thread::spawn(move || {
        let app = handle;
        let t0 = Instant::now();
        let result = tauri::async_runtime::block_on(open(&app, &data));
        match result {
            Ok(()) => {
                eprintln!("[postgres] ready in {} ms", t0.elapsed().as_millis());
                set_status(Status::Ready);
            }
            Err(Outcome::Fallback(why)) => {
                eprintln!("[postgres] staying on PGlite: {why}");
                set_status(Status::Fallback(why));
            }
            Err(Outcome::Failed(why)) => {
                eprintln!("[postgres] couldn't start: {why}");
                launch(&app, "opening_workspace", &format!("The database couldn't start: {why}"), None);
                set_status(Status::Failed(why));
            }
        }
        crate::perf::mark("database");
    });
    then(app);
}

enum Outcome {
    Fallback(String),
    Failed(String),
}

async fn open(app: &AppHandle, data: &Path) -> Result<(), Outcome> {
    let cluster = cluster_dir(data);
    let socket = socket_dir(data);
    let _ = TARGET.set(Target { socket_dir: socket.clone(), port: PORT, database: DATABASE.into(), user: APP_ROLE.into() });
    let has_native = cluster.join("PG_VERSION").is_file();
    // Until the data has moved, any problem means staying on PGlite; afterwards it's a failure to show.
    let fail = |why: String| if has_native { Outcome::Failed(why) } else { Outcome::Fallback(why) };
    let Some(bin) = bin_dir(app) else {
        return Err(fail("This copy of climbOS doesn't include PostgreSQL.".into()));
    };
    set_status(Status::Starting("Opening your database".into()));

    if !has_native {
        if crate::postgres_move::needed(data) {
            let app2 = app.clone();
            crate::postgres_move::run(data, &bin, &socket, move |detail, progress| {
                set_status(Status::Starting(detail.to_string()));
                launch(&app2, "opening_workspace", detail, progress);
            })
            .await
            .map_err(Outcome::Fallback)?;
        } else {
            launch(app, "opening_workspace", "Creating your database", None);
            init_cluster(&bin, &cluster).map_err(Outcome::Fallback)?;
        }
    }

    write_config(&cluster, &socket).map_err(|e| fail(format!("Couldn't write the database settings: {e}")))?;
    let recovering = cluster_state(&bin, &cluster).is_some_and(|s| s.contains("production") || s.contains("recovery"));
    if recovering {
        launch(app, "opening_workspace", "Opening your database after climbOS stopped unexpectedly", None);
    }
    let mut told = false;
    start_server(data, &bin, &cluster, &socket, OWNER, |waited| {
        if !told && waited > Duration::from_secs(2) {
            told = true;
            let detail = if recovering { "Recovering changes from your last session" } else { "Opening your database" };
            set_status(Status::Starting(detail.into()));
            launch(app, "opening_workspace", detail, None);
        }
    })
    .await
    .map_err(fail)?;

    let migrations = migrations_dir(app);
    prepare(&socket, &migrations, |done, total, name| {
        let detail = if name.is_empty() { "Database up to date".to_string() } else { format!("Updating your database · {}", name.trim_end_matches(".sql")) };
        launch(app, "updating_database", &detail, Some((done as u64, total as u64)));
    })
    .await
    .map_err(fail)?;

    let target = Target { socket_dir: socket, port: PORT, database: DATABASE.into(), user: APP_ROLE.into() };
    db::open(Some(app.clone()), target, POOL_MAX).await.map_err(|e| fail(e.message))?;
    Ok(())
}

/// A fast shutdown (Postgres finishes its checkpoint and exits), waited for up to `wait`; then an immediate one.
/// True when it stopped in time. Safe to call more than once.
pub fn shutdown(wait: Duration) -> bool {
    STOPPING.store(true, Ordering::SeqCst);
    let Some(mut server) = SERVER.lock().unwrap().take() else { return true };
    let pid = server.child.id() as i32;
    // SAFETY: signalling our own child. SIGINT is Postgres's fast shutdown, SIGQUIT its immediate one.
    unsafe {
        libc::kill(pid, libc::SIGINT);
    }
    let t0 = Instant::now();
    while t0.elapsed() < wait {
        if let Ok(Some(_)) = server.child.try_wait() {
            eprintln!("[postgres] stopped in {} ms", t0.elapsed().as_millis());
            return true;
        }
        std::thread::sleep(Duration::from_millis(20));
    }
    eprintln!("[postgres] didn't stop within {} s; stopping it at once", wait.as_secs());
    unsafe {
        libc::kill(pid, libc::SIGQUIT);
    }
    let _ = server.child.wait();
    let _ = (&server.cluster, &server.bin);
    false
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn long_data_folders_get_a_short_socket_folder() {
        let short = socket_dir(Path::new("/Users/a/Library/Application Support/app.climbos.climbOS"));
        assert!(short.ends_with("postgres/socket"));
        let long = socket_dir(Path::new(&format!("/Users/{}/Library/Application Support/app.climbos.climbOS", "x".repeat(60))));
        assert!(long.to_string_lossy().starts_with("/tmp/climbos-"));
        assert!(long.join(".s.PGSQL.5432").as_os_str().len() < 100);
    }

    #[test]
    fn settings_listen_only_on_the_socket() {
        let s = settings(Path::new("/tmp/x"));
        assert!(s.contains("listen_addresses = ''"));
        assert!(s.contains("unix_socket_directories = '/tmp/x'"));
        assert!(s.contains("shared_buffers = 64MB"));
        assert!(s.contains("max_connections = 30"));
        assert!(!HBA.contains("host"));
    }

    /// The whole path against a real server: initdb, start, roles, every migration, the service, a request as a role,
    /// PGlite's value rules, a transaction, LISTEN, and the fast shutdown. Needs the Postgres build
    /// (node scripts/build-postgres.mjs); skipped without it.
    #[test]
    fn starts_migrates_serves_and_stops() {
        let bin = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("postgres").join("bin");
        if !bin.join("postgres").is_file() {
            eprintln!("skipped: no Postgres build in src-tauri/postgres");
            return;
        }
        let data = PathBuf::from(format!("/tmp/climbos-pgtest-{}", std::process::id()));
        let _ = fs::remove_dir_all(&data);
        fs::create_dir_all(&data).unwrap();
        let cluster = cluster_dir(&data);
        let socket = socket_dir(&data);
        init_cluster(&bin, &cluster).unwrap();
        write_config(&cluster, &socket).unwrap();
        let migrations = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../../supabase/migrations");
        tauri::async_runtime::block_on(async {
            start_server(&data, &bin, &cluster, &socket, OWNER, |_| {}).await.unwrap();
            let mut steps = 0;
            prepare(&socket, &migrations, |_, _, _| steps += 1).await.unwrap();
            assert!(steps > 100);
            // A second launch has nothing to do.
            let mut again = 0;
            prepare(&socket, &migrations, |_, _, _| again += 1).await.unwrap();
            assert_eq!(again, 0);
            let target = Target { socket_dir: socket.clone(), port: PORT, database: DATABASE.into(), user: APP_ROLE.into() };
            let svc = db::open(None, target, 4).await.unwrap();
            let q = |sql: &str, params: Vec<Value>| db::QueryRequest { sql: sql.into(), params, ..Default::default() };

            let r = svc.query(&q("select 1::int8 as a, 9007199254740993::int8 as b, 1.5::numeric as n, '2026-12-02 10:00:00+00'::timestamptz as t, '\\x0102'::bytea as by, array[1,2]::int8[] as arr, '{\"k\":[1]}'::jsonb as j, gen_random_uuid() is not null as ok, array['a','b']::uuid[] is null as nul", vec![])).await;
            assert!(r.is_err(), "uuid literals 'a' aren't valid; the error comes back with its code");
            assert_eq!(r.unwrap_err().code.as_deref(), Some("22P02"));
            let r = svc.query(&q("select 1::int8 as a, 9007199254740993::int8 as b, 1.5::numeric as n, '2026-12-02 10:00:00+00'::timestamptz as t, '\\x0102'::bytea as by, array[1,2]::int8[] as arr, '{\"k\":[1]}'::jsonb as j", vec![])).await.unwrap();
            assert_eq!(r.rows[0], json!({ "a": 1, "b": { "$bigint": "9007199254740993" }, "n": "1.5", "t": { "$date": "2026-12-02T10:00:00.000Z" }, "by": { "$bytes": "AQI=" }, "arr": [1, 2], "j": { "k": [1] } }));

            // Parameters by inferred type: a JSON array for jsonb, an array literal for text[].
            let r = svc.query(&q("select $1::jsonb as j, $2::text[] as t, $3::timestamptz as d", vec![json!([1, 2]), json!(["a", "b c"]), json!({ "$date": "2026-01-01T00:00:00.000Z" })])).await.unwrap();
            assert_eq!(r.rows[0], json!({ "j": [1, 2], "t": ["a", "b c"], "d": { "$date": "2026-01-01T00:00:00.000Z" } }));

            // A request as a signed-in person: row-level security applies.
            svc.query(&q("insert into auth.users (id, email) values ('00000000-0000-0000-0000-000000000001', 'a@example.com')", vec![])).await.unwrap();
            let who = db::QueryRequest { sql: "select auth.uid()::text as uid, current_user as u".into(), role: Some(db::Role::Authenticated), claims: Some(json!({ "sub": "00000000-0000-0000-0000-000000000001" })), ..Default::default() };
            let r = svc.query(&who).await.unwrap();
            assert_eq!(r.rows[0], json!({ "uid": "00000000-0000-0000-0000-000000000001", "u": "authenticated" }));
            let r = svc.query(&db::QueryRequest { sql: "select count(*)::int as n from public.workspaces".into(), role: Some(db::Role::Anon), ..Default::default() }).await;
            assert_eq!(r.unwrap_err().code.as_deref(), Some("42501"));

            // An interactive transaction, rolled back; and the row counts PGlite reports.
            let tx = svc.begin(None, None).await.unwrap();
            let r = svc.tx_query(&tx, "insert into climbos_local.settings (key, value) values ('a', '1'), ('b', '2')", &[], false).await.unwrap();
            assert_eq!(r.affected_rows, 2);
            svc.rollback(&tx).await.unwrap();
            let r = svc.query(&q("select count(*)::int as n from climbos_local.settings", vec![])).await.unwrap();
            assert_eq!(r.rows[0], json!({ "n": 0 }));
            let r = svc.exec("insert into climbos_local.settings values ('x', 'y'); select 1; update climbos_local.settings set value = 'z'", None).await.unwrap();
            assert_eq!(r.len(), 3);
            assert_eq!(r[2].affected_rows, 2);

            // LISTEN: a job queued by add_job wakes the runner.
            let mut rx = svc.subscribe();
            svc.query(&q("select pg_notify('climbos_jobs', 'hello')", vec![])).await.unwrap();
            let (ch, payload) = tokio::time::timeout(Duration::from_secs(5), rx.recv()).await.unwrap().unwrap();
            assert_eq!((ch.as_str(), payload.as_str()), ("climbos_jobs", "hello"));
        });
        assert!(shutdown(Duration::from_secs(10)));
        assert_eq!(cluster_state(&bin, &cluster).as_deref(), Some("shut down"));
        reset_stopping();
        let _ = fs::remove_dir_all(&data);
    }
}
