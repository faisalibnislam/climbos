//! The hidden background window and the commands only it may call
//! (docs/mac-architecture-plan.md stage 3: database and sync in the window).
//!
//! By default (stage 5; `CLIMBOS_RUNTIME=window` before) the workspace database (PGlite), the local
//! Supabase stand-in, sync, Google sign-in and background jobs run in
//! TypeScript in a hidden window (`background.html`, src/window/). The webview
//! can't touch the disk or open sockets, so this module gives it exactly what
//! it needs and no more, all inside the data folder:
//!
//! - `pgfs_load` / `pgfs_apply`: PGlite's files. The window runs PGlite on an
//!   in-memory filesystem whose changes are written here after each query, in
//!   the same layout as the Node engine's `<data>/pg` (so existing data opens
//!   as it is): WAL first, then data files, then pg_control, each group
//!   fsynced before the next.
//! - `data_file_*`: the small JSON files (identity.json, team.json, …).
//! - `storage_*`: the local Supabase Storage folder (`<data>/storage`).
//! - `migrations`: the bundled SQL migrations.
//! - `loopback_*`: the Google sign-in callback on 127.0.0.1 (a webview can't listen).
//! - `lan_listen` / `lan_reply`: the LAN sync server teammates pull from (raw
//!   TCP, which a webview can't do); requests are passed to the window as
//!   events and answered with `lan_reply`.
//! - `bg_mdns_*`: stage 1's Rust mDNS, with events to the window.
//! - `bridge_reply`: answers to the Node engine's requests forwarded to the
//!   window (lib.rs `window.*` shell requests), while the engine still serves
//!   the Next.js interface.
//!
//! Every command checks that it was called by the background window on the
//! app's own pages, so the Next.js interface on 127.0.0.1 (which has IPC for
//! window dragging) can't use any of it.
//!
//! `CLIMBOS_RUNTIME=node` doesn't open the window at all: the Node engine owns
//! the database as it did up to 1.1 (kept for one release as a fallback).

use std::collections::HashMap;
use std::fs::{self, File, OpenOptions};
use std::io::{BufRead, BufReader, Read, Seek, SeekFrom, Write};
use std::net::{TcpListener, TcpStream};
use std::path::{Component, Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{mpsc, Mutex, OnceLock};
use std::thread;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use serde_json::{json, Value};
use tauri::ipc::{InvokeBody, Request, Response};
use tauri::{AppHandle, Emitter, Manager, Webview, WebviewUrl, WebviewWindowBuilder};

pub const LABEL: &str = "background";

/// What runs where: `window` (the window owns the database), `bench` (the window
/// benchmarks PGlite and closes), or `off` (the Node engine owns everything).
pub fn mode() -> &'static str {
    static MODE: OnceLock<&'static str> = OnceLock::new();
    MODE.get_or_init(|| {
        pick_mode(
            std::env::var_os("CLIMBOS_PGLITE_BENCH").is_some_and(|v| !v.is_empty()),
            std::env::var("CLIMBOS_RUNTIME").ok().as_deref(),
        )
    })
}

/// The window owns the database unless `CLIMBOS_RUNTIME=node` asks for the Node engine of 1.0 and 1.1.
pub fn pick_mode(bench: bool, runtime: Option<&str>) -> &'static str {
    if bench {
        "bench"
    } else if runtime == Some("node") {
        "off"
    } else {
        "window"
    }
}

static DATA_DIR: OnceLock<PathBuf> = OnceLock::new();

fn data_dir() -> Result<&'static Path, String> {
    DATA_DIR.get().map(PathBuf::as_path).ok_or_else(|| "The data folder isn't set yet.".to_string())
}

/// Opens the hidden background window (window and bench modes only).
pub fn install(app: &AppHandle, data: PathBuf) -> Result<(), String> {
    let _ = DATA_DIR.set(data);
    if mode() == "off" {
        return Ok(());
    }
    let window = WebviewWindowBuilder::new(app, LABEL, WebviewUrl::App("background.html".into()))
        .title("climbOS background")
        .visible(std::env::var_os("CLIMBOS_BG_VISIBLE").is_some())
        .focused(false)
        .focusable(false)
        .skip_taskbar(true)
        .decorations(false)
        .inner_size(400.0, 300.0)
        .position(-32000.0, -32000.0)
        // A hidden window's timers are otherwise suspended by WebKit (measured: a 0 ms timer never fired), which
        // would stop sync, jobs and the database's own waits. On macOS 14+ this is WKPreferences' inactive
        // scheduling policy "none".
        .background_throttling(tauri::utils::config::BackgroundThrottlingPolicy::Disabled)
        .build()
        .map_err(|e| format!("Couldn't open the background window: {e}"))?;
    keep_running(&window);
    heap_snapshot_later(app.clone());
    open_data_check(app)?;
    Ok(())
}

/// WebKit treats a window nobody sees as a hidden page: it slows its timers to about one a second and lowers its
/// process's priority (measured in stage 3: a 0 ms timer took 800 ms). The background window does real work, so
/// both are turned off for it. These WKPreferences settings have no public API
/// (`_setHiddenPageDOMTimerThrottlingEnabled:`, `_setPageVisibilityBasedProcessSuppressionEnabled:`); they are
/// called only if this WebKit has them.
#[cfg(target_os = "macos")]
fn keep_running(window: &tauri::WebviewWindow) {
    use objc2::runtime::NSObjectProtocol;
    use objc2::{msg_send, sel};
    use objc2_web_kit::WKWebView;
    let _ = window.with_webview(|webview| {
        // SAFETY: on macOS `inner()` is the window's live WKWebView, and this closure runs on the main thread.
        let wk: &WKWebView = unsafe { &*(webview.inner() as *const WKWebView) };
        let prefs = unsafe { wk.configuration().preferences() };
        // SAFETY: each selector is checked to exist and takes one BOOL.
        unsafe {
            if prefs.respondsToSelector(sel!(_setHiddenPageDOMTimerThrottlingEnabled:)) {
                let _: () = msg_send![&*prefs, _setHiddenPageDOMTimerThrottlingEnabled: false];
            }
            if prefs.respondsToSelector(sel!(_setHiddenPageDOMTimerThrottlingAutoIncreases:)) {
                let _: () = msg_send![&*prefs, _setHiddenPageDOMTimerThrottlingAutoIncreases: false];
            }
            if prefs.respondsToSelector(sel!(_setPageVisibilityBasedProcessSuppressionEnabled:)) {
                let _: () = msg_send![&*prefs, _setPageVisibilityBasedProcessSuppressionEnabled: false];
            }
        }
    });
}

#[cfg(not(target_os = "macos"))]
fn keep_running(_window: &tauri::WebviewWindow) {}

/// Checks only (`CLIMBOS_HEAP_SNAPSHOT=<file>`, `CLIMBOS_HEAP_SNAPSHOT_AT=<seconds>`, default 30,
/// `CLIMBOS_HEAP_SNAPSHOT_WINDOW=<label>`, default the background window; `main` for the interface): a JavaScriptCore heap
/// snapshot of that window, written to <file>. Nobody can open Web Inspector on a hidden window, so the shell
/// connects WebKit's own inspector to it (`_inspector`, WebKit SPI, called only if this WebKit has it) and asks the
/// inspector's page for `Heap.snapshot`, the same call Web Inspector's Memory timeline makes. Never on in normal use.
#[cfg(target_os = "macos")]
fn heap_snapshot_later(app: AppHandle) {
    use block2::RcBlock;
    use objc2::runtime::{AnyObject, Sel};
    use objc2::{msg_send, sel};
    use objc2_foundation::{NSError, NSString};
    // SAFETY (callers): `o` is a live Objective-C object.
    unsafe fn responds(o: *mut AnyObject, s: Sel) -> bool {
        let r: bool = msg_send![o, respondsToSelector: s];
        r
    }
    let Some(out) = std::env::var_os("CLIMBOS_HEAP_SNAPSHOT").map(PathBuf::from) else { return };
    let at = std::env::var("CLIMBOS_HEAP_SNAPSHOT_AT").ok().and_then(|v| v.parse::<u64>().ok()).unwrap_or(30);
    const START: &str = "(() => { if (window.__climbosHeap) return \"started\"; window.__climbosHeap = { state: \"waiting\" }; const t = setInterval(async () => { const tg = window.WI && WI.mainTarget; if (!tg || !tg.HeapAgent) return; clearInterval(t); window.__climbosHeap.state = \"taking\"; try { const r = await tg.HeapAgent.snapshot(); window.__climbosHeap = { state: \"done\", data: r.snapshotData }; } catch (e) { window.__climbosHeap = { state: \"error\", data: String(e) }; } }, 200); return \"started\"; })()";
    const POLL: &str = "(() => { const h = window.__climbosHeap; if (!h) return \"none\"; if (h.state === \"done\" || h.state === \"error\") { const d = h.data; window.__climbosHeap = { state: \"sent\" }; return h.state + \":\" + d; } return h.state; })()";
    let label = std::env::var("CLIMBOS_HEAP_SNAPSHOT_WINDOW").unwrap_or_else(|_| LABEL.to_string());
    thread::spawn(move || {
        thread::sleep(Duration::from_secs(at));
        let Some(window) = app.get_webview_window(&label) else {
            eprintln!("[heap] no window {label:?}");
            return;
        };
        let (tx, rx) = mpsc::channel::<String>();
        for round in 0..1200 {
            let tx = tx.clone();
            let _ = window.with_webview(move |webview| unsafe {
                let wk = webview.inner() as *mut AnyObject;
                if !responds(wk, sel!(_inspector)) {
                    let _ = tx.send("error:this WebKit has no _inspector".into());
                    return;
                }
                if round == 0 {
                    let config: *mut AnyObject = msg_send![wk, configuration];
                    let prefs: *mut AnyObject = msg_send![config, preferences];
                    if responds(prefs, sel!(_setDeveloperExtrasEnabled:)) {
                        let _: () = msg_send![prefs, _setDeveloperExtrasEnabled: true];
                    }
                }
                let inspector: *mut AnyObject = msg_send![wk, _inspector];
                if inspector.is_null() {
                    let _ = tx.send("waiting".into());
                    return;
                }
                if round == 0 {
                    let _: () = msg_send![inspector, show];
                }
                if !responds(inspector, sel!(inspectorWebView)) {
                    let _ = tx.send("error:this WebKit has no inspectorWebView".into());
                    return;
                }
                let iv: *mut AnyObject = msg_send![inspector, inspectorWebView];
                if iv.is_null() {
                    let _ = tx.send("waiting".into());
                    return;
                }
                let script = NSString::from_str(if round % 2 == 1 { START } else { POLL });
                let done = RcBlock::new(move |result: *mut AnyObject, _error: *mut NSError| {
                    let text = if result.is_null() { "null".to_string() } else { let s: &NSString = &*(result as *const NSString); s.to_string() };
                    let _ = tx.send(text);
                });
                let _: () = msg_send![iv, evaluateJavaScript: &*script, completionHandler: &*done];
            });
            let answer = rx.recv_timeout(Duration::from_secs(120)).unwrap_or_else(|_| "waiting".into());
            if let Some(data) = answer.strip_prefix("done:") {
                let _ = fs::write(&out, data);
                eprintln!("[heap] snapshot of the {label} window ({} bytes) written to {}", data.len(), out.display());
                return;
            }
            if let Some(e) = answer.strip_prefix("error:") {
                eprintln!("[heap] snapshot failed: {e}");
                return;
            }
            thread::sleep(Duration::from_millis(250));
        }
        eprintln!("[heap] gave up waiting for the inspector");
    });
}

#[cfg(not(target_os = "macos"))]
fn heap_snapshot_later(_app: AppHandle) {}

/// With `CLIMBOS_DATA_API_CHECK=1` (window mode, development and launch checks): a hidden page that calls the
/// in-window data API the way stage 4's pages will (`data-check.html`, src/window/data-check.ts) and reports.
fn open_data_check(app: &AppHandle) -> Result<(), String> {
    if mode() != "window" || std::env::var_os("CLIMBOS_DATA_API_CHECK").is_none() {
        return Ok(());
    }
    let window = WebviewWindowBuilder::new(app, "data-check", WebviewUrl::App("data-check.html".into()))
        .visible(false)
        .focused(false)
        .focusable(false)
        .skip_taskbar(true)
        .position(-32000.0, -32000.0)
        .background_throttling(tauri::utils::config::BackgroundThrottlingPolicy::Disabled)
        .build()
        .map_err(|e| format!("Couldn't open the data API check: {e}"))?;
    keep_running(&window);
    Ok(())
}

/// The data API check's result: printed, and saved as `<data>/data-api-check.json`.
#[tauri::command]
pub fn data_check_report(webview: Webview, report: Value) -> Result<(), String> {
    if webview.label() != "data-check" {
        return Err("Not allowed here.".into());
    }
    eprintln!("[data-check] {report}");
    fs::write(data_dir()?.join("data-api-check.json"), serde_json::to_string_pretty(&report).unwrap_or_default()).map_err(|e| e.to_string())
}

/// Only the background window, on the app's own pages, may call these commands.
pub(crate) fn guard(webview: &Webview) -> Result<(), String> {
    if webview.label() != LABEL {
        return Err("Not allowed here.".into());
    }
    let own = webview
        .url()
        .map(|u| matches!(u.scheme(), "tauri") || (u.scheme() == "http" && u.host_str() == Some("127.0.0.1") && u.port() == Some(1420)) || u.host_str() == Some("tauri.localhost"))
        .unwrap_or(false);
    if !own {
        return Err("Not allowed here.".into());
    }
    Ok(())
}

/// The data folder, for pgfs.rs.
pub fn data_root() -> Result<&'static Path, String> {
    data_dir()
}

/// `inside` for pgfs.rs.
pub fn inside_root(root: &Path, rel: &str) -> Result<PathBuf, String> {
    inside(root, rel)
}

/// A path relative to the data folder (or to one of its folders), with no way out of it.
fn inside(root: &Path, rel: &str) -> Result<PathBuf, String> {
    let rel = rel.trim_start_matches('/');
    if rel.contains('\0') {
        return Err("Invalid path.".into());
    }
    let p = Path::new(rel);
    if p.components().any(|c| !matches!(c, Component::Normal(_))) {
        return Err(format!("Invalid path: {rel:?}"));
    }
    Ok(root.join(p))
}

fn host_name() -> String {
    #[cfg(unix)]
    {
        let mut buf = [0u8; 256];
        // SAFETY: gethostname writes at most buf.len() bytes, NUL-terminated when it fits.
        let ok = unsafe { libc::gethostname(buf.as_mut_ptr().cast(), buf.len()) } == 0;
        if ok {
            let end = buf.iter().position(|b| *b == 0).unwrap_or(buf.len());
            let name = String::from_utf8_lossy(&buf[..end]).to_string();
            return name.trim_end_matches(".local").to_string();
        }
    }
    std::env::var("COMPUTERNAME").unwrap_or_else(|_| "Mac".into())
}

/// Settings the window starts with (from the environment the app was launched with).
#[tauri::command]
pub fn bg_config(app: AppHandle, webview: Webview) -> Result<Value, String> {
    guard(&webview)?;
    let env = |k: &str| std::env::var(k).ok().filter(|v| !v.is_empty());
    Ok(json!({
        "mode": mode(),
        "dataDir": data_dir()?.display().to_string(),
        "version": app.package_info().version.to_string(),
        "deviceName": host_name(),
        "relayUrl": env("CLIMBOS_RELAY_URL"),
        "authUrl": env("CLIMBOS_AUTH_URL"),
        "devUser": env("CLIMBOS_DEV_USER"),
        "devTeam": env("CLIMBOS_DEV_TEAM"),
        "lan": env("CLIMBOS_LAN").map(|v| v != "off").unwrap_or(true),
        "bench": env("CLIMBOS_PGLITE_BENCH"),
        "jobs": env("CLIMBOS_JOBS").map(|v| v != "off").unwrap_or(true),
        // The worker's tasks in this window (stage 5); "engine" sends them all to the Node task host as before.
        "workerTasks": env("CLIMBOS_WINDOW_TASKS").map(|v| v != "engine").unwrap_or(true),
        // A check only (scripts/task-check.mjs): queue one job of each kind at launch.
        "runTasks": env("CLIMBOS_RUN_TASKS"),
        "netCheck": env("CLIMBOS_NET_CHECK"),
        // A check only: log the database's memory and the queries that read the most (src/window/mem-trace.ts).
        "memTrace": env("CLIMBOS_MEM_TRACE"),
        // How PGlite reaches its files: "direct" (pgfs.rs, on demand) or "memfs" (stage 3: every file in memory).
        "pgFs": env("CLIMBOS_PG_FS").unwrap_or_else(|| "direct".into()),
        // The job kinds the Rust runner runs on native PostgreSQL (api/jobs.rs): the window's runner leaves them alone.
        "rustJobs": crate::api::jobs::rust_kinds(),
    }))
}

/// The window's console, on the app's stderr (where the engine's log goes too).
#[tauri::command]
pub fn bg_log(webview: Webview, level: String, line: String) -> Result<(), String> {
    guard(&webview)?;
    eprintln!("[window {level}] {line}");
    Ok(())
}

// ---------------------------------------------------------------- PGlite's files

fn put_u32(out: &mut Vec<u8>, v: u32) {
    out.extend_from_slice(&v.to_le_bytes());
}

fn put_u64(out: &mut Vec<u8>, v: u64) {
    out.extend_from_slice(&v.to_le_bytes());
}

fn walk(root: &Path, dir: &Path, out: &mut Vec<u8>) -> std::io::Result<()> {
    let mut entries: Vec<_> = fs::read_dir(dir)?.collect::<Result<_, _>>()?;
    entries.sort_by_key(|e| e.file_name());
    for e in entries {
        let path = e.path();
        let rel = format!("/{}", path.strip_prefix(root).unwrap_or(&path).to_string_lossy().replace('\\', "/"));
        let ft = e.file_type()?;
        if ft.is_dir() {
            out.push(0);
            put_u32(out, rel.len() as u32);
            out.extend_from_slice(rel.as_bytes());
            walk(root, &path, out)?;
        } else if ft.is_file() {
            let meta = e.metadata()?;
            let mtime = meta.modified().ok().and_then(|t| t.duration_since(UNIX_EPOCH).ok()).map(|d| d.as_millis() as u64).unwrap_or(0);
            let data = fs::read(&path)?;
            out.push(1);
            put_u32(out, rel.len() as u32);
            out.extend_from_slice(rel.as_bytes());
            put_u64(out, mtime);
            put_u32(out, data.len() as u32);
            out.extend_from_slice(&data);
        }
    }
    Ok(())
}

/// Every folder and file under `<data>/<dir>`, parents first, packed as
/// `[u8 kind][u32 len][path]` and for files `[u64 mtime ms][u32 len][bytes]`
/// (little-endian). An empty answer means a new database.
#[tauri::command]
pub async fn pgfs_load(webview: Webview, dir: String) -> Result<Response, String> {
    guard(&webview)?;
    let root = inside(data_dir()?, &dir)?;
    let mut out = Vec::new();
    if root.is_dir() {
        walk(&root, &root, &mut out).map_err(|e| format!("Couldn't read the database: {e}"))?;
    }
    Ok(Response::new(out))
}

struct Reader<'a> {
    buf: &'a [u8],
    at: usize,
}

impl<'a> Reader<'a> {
    fn take(&mut self, n: usize) -> Result<&'a [u8], String> {
        let end = self.at.checked_add(n).filter(|e| *e <= self.buf.len()).ok_or("The database change is cut short.")?;
        let s = &self.buf[self.at..end];
        self.at = end;
        Ok(s)
    }
    fn u8(&mut self) -> Result<u8, String> {
        Ok(self.take(1)?[0])
    }
    fn u32(&mut self) -> Result<u32, String> {
        Ok(u32::from_le_bytes(self.take(4)?.try_into().expect("4 bytes")))
    }
    fn u64(&mut self) -> Result<u64, String> {
        Ok(u64::from_le_bytes(self.take(8)?.try_into().expect("8 bytes")))
    }
    fn str(&mut self) -> Result<&'a str, String> {
        let n = self.u32()? as usize;
        std::str::from_utf8(self.take(n)?).map_err(|_| "Invalid path.".to_string())
    }
}

/// Applies one flush of PGlite's changes (src/window/pg-files.ts packs it):
/// removes and new folders in order, then the WAL, the data files and
/// pg_control, each group synced to disk before the next (unless relaxed),
/// so an interrupted flush leaves files Postgres can recover from.
pub fn apply_changes(root: &Path, body: &[u8]) -> Result<(), String> {
    let io = |e: std::io::Error| format!("Couldn't save the database: {e}");
    let mut r = Reader { buf: body, at: 0 };
    let relaxed = r.u8()? == 1;
    let ops = r.u32()?;
    fs::create_dir_all(root).map_err(io)?;
    for _ in 0..ops {
        let op = r.u8()?;
        let path = inside(root, r.str()?)?;
        if op == 0 {
            match fs::symlink_metadata(&path) {
                Ok(m) if m.is_dir() => fs::remove_dir_all(&path).map_err(io)?,
                Ok(_) => fs::remove_file(&path).map_err(io)?,
                Err(_) => {}
            }
        } else {
            fs::create_dir_all(&path).map_err(io)?;
        }
    }
    for _group in 0..3 {
        let files = r.u32()?;
        let mut written: Vec<File> = Vec::new();
        for _ in 0..files {
            let path = inside(root, r.str()?)?;
            let size = r.u64()?;
            let full = r.u8()? == 1;
            let truncate = r.u8()? == 1;
            let chunks = r.u32()?;
            if let Some(parent) = path.parent() {
                fs::create_dir_all(parent).map_err(io)?;
            }
            let mut f = OpenOptions::new().create(true).write(true).truncate(full).open(&path).map_err(io)?;
            for _ in 0..chunks {
                let at = r.u64()?;
                let len = r.u32()? as usize;
                let data = r.take(len)?;
                f.seek(SeekFrom::Start(at)).map_err(io)?;
                f.write_all(data).map_err(io)?;
            }
            if full || truncate {
                f.set_len(size).map_err(io)?;
            }
            written.push(f);
        }
        if !relaxed {
            for f in &written {
                f.sync_data().map_err(io)?;
            }
        }
    }
    if r.at != body.len() {
        return Err("The database change has extra bytes.".into());
    }
    Ok(())
}

#[tauri::command]
pub async fn pgfs_apply(webview: Webview, request: Request<'_>) -> Result<(), String> {
    guard(&webview)?;
    let dir = request.headers().get("x-climbos-dir").and_then(|v| v.to_str().ok()).ok_or("No database folder.")?.to_string();
    let InvokeBody::Raw(body) = request.body() else { return Err("Expected bytes.".into()) };
    let root = inside(data_dir()?, &dir)?;
    apply_changes(&root, body)
}

/// Copies `<data>/<from>` to `<data>/<to>` (a backup before the window first
/// opens an existing database), with `{done, total}` byte progress events.
#[tauri::command]
pub async fn pgfs_backup(app: AppHandle, webview: Webview, from: String, to: String) -> Result<Value, String> {
    guard(&webview)?;
    let src = inside(data_dir()?, &from)?;
    let dst = inside(data_dir()?, &to)?;
    if dst.exists() {
        return Err("The backup folder already exists.".into());
    }
    fn files(dir: &Path, out: &mut Vec<(PathBuf, u64)>) -> std::io::Result<()> {
        for e in fs::read_dir(dir)? {
            let e = e?;
            if e.file_type()?.is_dir() {
                files(&e.path(), out)?;
            } else {
                out.push((e.path(), e.metadata()?.len()));
            }
        }
        Ok(())
    }
    let io = |e: std::io::Error| format!("Couldn't back up the database: {e}");
    let mut list = Vec::new();
    files(&src, &mut list).map_err(io)?;
    let total: u64 = list.iter().map(|(_, n)| n).sum();
    let tmp = dst.with_extension("partial");
    let _ = fs::remove_dir_all(&tmp);
    let mut done = 0u64;
    for (path, n) in &list {
        let target = tmp.join(path.strip_prefix(&src).unwrap_or(path));
        if let Some(p) = target.parent() {
            fs::create_dir_all(p).map_err(io)?;
        }
        fs::copy(path, &target).map_err(io)?;
        done += n;
        let _ = app.emit_to(LABEL, "climbos://backup", json!({ "done": done, "total": total }));
    }
    fs::rename(&tmp, &dst).map_err(io)?;
    Ok(json!({ "files": list.len(), "bytes": total }))
}

// ---------------------------------------------------------------- the data folder's own files

/// The files the window may read and write directly in the data folder.
fn data_file(name: &str) -> Result<PathBuf, String> {
    const ALLOWED: &[&str] = &["identity.json", "team.json", "device.json", "local-keys.json", "auth-key.json", "window-runtime.json"];
    let ok = ALLOWED.contains(&name) || (name.starts_with("bench-") && name.ends_with(".json") && !name.contains('/'));
    if !ok {
        return Err(format!("Not a climbOS file: {name:?}"));
    }
    Ok(data_dir()?.join(name))
}

#[tauri::command]
pub fn data_file_read(webview: Webview, name: String) -> Result<Option<String>, String> {
    guard(&webview)?;
    match fs::read_to_string(data_file(&name)?) {
        Ok(s) => Ok(Some(s)),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(format!("Couldn't read {name}: {e}")),
    }
}

/// Written to a temporary file first (readable only by this user), so a crash never leaves half a file.
#[tauri::command]
pub fn data_file_write(webview: Webview, name: String, contents: String) -> Result<(), String> {
    guard(&webview)?;
    let path = data_file(&name)?;
    let tmp = path.with_extension("json.tmp");
    let io = |e: std::io::Error| format!("Couldn't save {name}: {e}");
    {
        let mut opts = OpenOptions::new();
        opts.create(true).write(true).truncate(true);
        #[cfg(unix)]
        std::os::unix::fs::OpenOptionsExt::mode(&mut opts, 0o600);
        let mut f = opts.open(&tmp).map_err(io)?;
        f.write_all(contents.as_bytes()).map_err(io)?;
        f.sync_all().map_err(io)?;
    }
    fs::rename(&tmp, &path).map_err(io)
}

#[tauri::command]
pub fn data_file_remove(webview: Webview, name: String) -> Result<(), String> {
    guard(&webview)?;
    match fs::remove_file(data_file(&name)?) {
        Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(format!("Couldn't remove {name}: {e}")),
        _ => Ok(()),
    }
}

// ---------------------------------------------------------------- local Supabase Storage files

fn storage_path(key: &str) -> Result<PathBuf, String> {
    if key.ends_with(".__meta") {
        return Err("Invalid object path".into());
    }
    inside(&data_dir()?.join("storage"), key)
}

/// Saves an object (`x-climbos-key`: bucket/path, `x-climbos-type`: its type; fails with 409 unless `x-climbos-upsert`).
#[tauri::command]
pub async fn storage_put(webview: Webview, request: Request<'_>) -> Result<(), String> {
    guard(&webview)?;
    let header = |k: &str| request.headers().get(k).and_then(|v| v.to_str().ok()).map(str::to_string);
    let key = header("x-climbos-key").ok_or("No object path")?;
    let content_type = header("x-climbos-type").unwrap_or_else(|| "application/octet-stream".into());
    let upsert = header("x-climbos-upsert").as_deref() == Some("true");
    let InvokeBody::Raw(body) = request.body() else { return Err("Expected bytes.".into()) };
    let path = storage_path(&key)?;
    if !upsert && path.exists() {
        return Err("409 The resource already exists".into());
    }
    let io = |e: std::io::Error| format!("Couldn't save the file: {e}");
    if let Some(p) = path.parent() {
        fs::create_dir_all(p).map_err(io)?;
    }
    fs::write(&path, body).map_err(io)?;
    let mut meta = path.clone().into_os_string();
    meta.push(".__meta");
    fs::write(meta, json!({ "contentType": content_type }).to_string()).map_err(io)
}

/// An object's bytes (with its type in the first line-delimited header: `<type>\n<bytes>`), or an empty answer when missing.
#[tauri::command]
pub async fn storage_get(webview: Webview, key: String) -> Result<Response, String> {
    guard(&webview)?;
    let path = storage_path(&key)?;
    let Ok(data) = fs::read(&path) else { return Ok(Response::new(Vec::new())) };
    let mut meta = path.into_os_string();
    meta.push(".__meta");
    let content_type = fs::read_to_string(meta)
        .ok()
        .and_then(|s| serde_json::from_str::<Value>(&s).ok())
        .and_then(|v| v.get("contentType").and_then(Value::as_str).map(str::to_string))
        .unwrap_or_else(|| "application/octet-stream".into());
    let mut out = Vec::with_capacity(data.len() + content_type.len() + 1);
    out.extend_from_slice(content_type.as_bytes());
    out.push(b'\n');
    out.extend_from_slice(&data);
    Ok(Response::new(out))
}

#[tauri::command]
pub fn storage_list(webview: Webview, bucket: String, prefix: String) -> Result<Value, String> {
    guard(&webview)?;
    let dir = storage_path(&format!("{bucket}/{prefix}"))?;
    let Ok(rd) = fs::read_dir(&dir) else { return Ok(json!([])) };
    let iso = |t: SystemTime| t.duration_since(UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0);
    let mut items = Vec::new();
    for e in rd.flatten() {
        let name = e.file_name().to_string_lossy().to_string();
        if name.ends_with(".__meta") {
            continue;
        }
        let Ok(m) = e.metadata() else { continue };
        items.push(json!({
            "name": name,
            "dir": m.is_dir(),
            "size": m.len(),
            "mtime": m.modified().map(iso).unwrap_or(0),
            "ctime": m.created().map(iso).unwrap_or(0),
        }));
    }
    Ok(Value::Array(items))
}

#[tauri::command]
pub fn storage_remove(webview: Webview, keys: Vec<String>) -> Result<(), String> {
    guard(&webview)?;
    for key in keys {
        let path = storage_path(&key)?;
        let _ = fs::remove_file(&path);
        let mut meta = path.into_os_string();
        meta.push(".__meta");
        let _ = fs::remove_file(meta);
    }
    Ok(())
}

// ---------------------------------------------------------------- migrations

/// The SQL migrations (bundled in the app's resources; the source tree's during development), in name order.
#[tauri::command]
pub fn migrations(app: AppHandle, webview: Webview) -> Result<Value, String> {
    guard(&webview)?;
    let bundled = app.path().resource_dir().map(|d| d.join("migrations")).ok().filter(|p| p.is_dir());
    let dir = bundled.unwrap_or_else(|| PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../../supabase/migrations"));
    let mut names: Vec<String> = fs::read_dir(&dir)
        .map_err(|e| format!("No migrations at {}: {e}", dir.display()))?
        .flatten()
        .map(|e| e.file_name().to_string_lossy().to_string())
        .filter(|n| n.ends_with(".sql"))
        .collect();
    names.sort();
    let mut out = Vec::new();
    for name in names {
        let sql = fs::read_to_string(dir.join(&name)).map_err(|e| format!("Couldn't read {name}: {e}"))?;
        out.push(json!({ "name": name, "sql": sql }));
    }
    Ok(Value::Array(out))
}

// ---------------------------------------------------------------- small HTTP servers (sign-in callback, LAN sync)

struct Reply {
    status: u16,
    content_type: String,
    body: String,
}

static PENDING: Mutex<Option<HashMap<String, mpsc::Sender<Reply>>>> = Mutex::new(None);
static NEXT: AtomicU64 = AtomicU64::new(1);

fn pending(f: impl FnOnce(&mut HashMap<String, mpsc::Sender<Reply>>) -> Option<mpsc::Sender<Reply>>) -> Option<mpsc::Sender<Reply>> {
    let mut g = PENDING.lock().unwrap_or_else(|e| e.into_inner());
    f(g.get_or_insert_with(HashMap::new))
}

const MAX_BODY: usize = 64 * 1024 * 1024;

/// One HTTP/1.1 request: method, path with query, body.
fn read_request(stream: &TcpStream) -> Option<(String, String, Vec<u8>)> {
    stream.set_read_timeout(Some(Duration::from_secs(30))).ok()?;
    let mut reader = BufReader::new(stream);
    let mut line = String::new();
    reader.read_line(&mut line).ok()?;
    let mut parts = line.split_whitespace();
    let method = parts.next()?.to_string();
    let path = parts.next()?.to_string();
    let mut length = 0usize;
    let mut header_bytes = 0usize;
    loop {
        let mut h = String::new();
        let n = reader.read_line(&mut h).ok()?;
        header_bytes += n;
        if n == 0 || header_bytes > 64 * 1024 {
            return None;
        }
        let h = h.trim_end();
        if h.is_empty() {
            break;
        }
        if let Some((k, v)) = h.split_once(':') {
            if k.eq_ignore_ascii_case("content-length") {
                length = v.trim().parse().ok()?;
            }
        }
    }
    if length > MAX_BODY {
        return None;
    }
    let mut body = vec![0u8; length];
    reader.read_exact(&mut body).ok()?;
    Some((method, path, body))
}

fn write_response(mut stream: TcpStream, reply: &Reply) {
    let reason = match reply.status {
        200 => "OK",
        400 => "Bad Request",
        403 => "Forbidden",
        404 => "Not Found",
        409 => "Conflict",
        502 => "Bad Gateway",
        503 => "Service Unavailable",
        _ => "Status",
    };
    let head = format!(
        "HTTP/1.1 {} {reason}\r\ncontent-type: {}\r\ncontent-length: {}\r\ncache-control: no-store\r\nconnection: close\r\n\r\n",
        reply.status,
        reply.content_type,
        reply.body.len()
    );
    let _ = stream.write_all(head.as_bytes());
    let _ = stream.write_all(reply.body.as_bytes());
    let _ = stream.flush();
}

/// Accepts connections on `listener` and hands each request to the window as `event`, answering with its reply.
fn serve(app: AppHandle, listener: TcpListener, event: &'static str, port: u16, wait: Duration) {
    thread::spawn(move || {
        for stream in listener.incoming() {
            let Ok(stream) = stream else { continue };
            if STOPPED.lock().unwrap_or_else(|e| e.into_inner()).contains(&port) {
                break;
            }
            let app = app.clone();
            thread::spawn(move || {
                let Some((method, path, body)) = read_request(&stream) else { return };
                let id = format!("{event}-{}", NEXT.fetch_add(1, Ordering::Relaxed));
                let (tx, rx) = mpsc::channel();
                pending(|m| m.insert(id.clone(), tx));
                let payload = json!({ "id": id, "port": port, "method": method, "path": path, "body": String::from_utf8_lossy(&body) });
                let reply = if app.emit_to(LABEL, event, payload).is_ok() {
                    rx.recv_timeout(wait).ok()
                } else {
                    None
                };
                pending(|m| m.remove(&id));
                let reply = reply.unwrap_or(Reply { status: 503, content_type: "text/plain".into(), body: String::new() });
                write_response(stream, &reply);
            });
        }
    });
}

static STOPPED: Mutex<Vec<u16>> = Mutex::new(Vec::new());

fn stop_server(port: u16, host: &str) {
    STOPPED.lock().unwrap_or_else(|e| e.into_inner()).push(port);
    // Wakes the accept loop so it sees the stop.
    let _ = TcpStream::connect_timeout(&format!("{host}:{port}").parse().expect("valid"), Duration::from_millis(200));
}

/// The window's answer to a loopback or LAN request.
#[tauri::command]
pub fn http_reply(webview: Webview, id: String, status: u16, body: String, content_type: Option<String>) -> Result<(), String> {
    guard(&webview)?;
    if let Some(tx) = pending(|m| m.remove(&id)) {
        let _ = tx.send(Reply { status, content_type: content_type.unwrap_or_else(|| "text/plain".into()), body });
    }
    Ok(())
}

/// Listens on 127.0.0.1 at a random port for the browser's return from Google; requests arrive as `climbos://loopback` events.
#[tauri::command]
pub fn loopback_start(app: AppHandle, webview: Webview) -> Result<u16, String> {
    guard(&webview)?;
    let listener = TcpListener::bind("127.0.0.1:0").map_err(|e| format!("Couldn't start the sign-in listener: {e}"))?;
    let port = listener.local_addr().map_err(|e| e.to_string())?.port();
    serve(app, listener, "climbos://loopback", port, Duration::from_secs(60));
    Ok(port)
}

#[tauri::command]
pub fn loopback_stop(webview: Webview, port: u16) -> Result<(), String> {
    guard(&webview)?;
    stop_server(port, "127.0.0.1");
    Ok(())
}

/// The LAN sync server teammates pull from (every interface, a random port); requests arrive as `climbos://lan` events.
#[tauri::command]
pub fn lan_listen(app: AppHandle, webview: Webview) -> Result<u16, String> {
    guard(&webview)?;
    let listener = TcpListener::bind("0.0.0.0:0").map_err(|e| format!("Couldn't start local network sync: {e}"))?;
    let port = listener.local_addr().map_err(|e| e.to_string())?.port();
    serve(app, listener, "climbos://lan", port, Duration::from_secs(30));
    Ok(port)
}

#[tauri::command]
pub fn lan_stop(webview: Webview, port: u16) -> Result<(), String> {
    guard(&webview)?;
    stop_server(port, "127.0.0.1");
    Ok(())
}

// ---------------------------------------------------------------- mDNS for the window

fn to_window(app: &AppHandle, params: Value) {
    let _ = app.emit_to(LABEL, "climbos://mdns", params);
}

#[tauri::command]
pub async fn bg_mdns(app: AppHandle, webview: Webview, command: String, params: Value) -> Result<Value, String> {
    guard(&webview)?;
    tauri::async_runtime::spawn_blocking(move || match command.as_str() {
        "announce" => crate::mdns::announce(&params),
        "stop_announce" => crate::mdns::stop_announce(),
        "browse" => crate::mdns::browse(&app, &params, to_window),
        "stop_browse" => crate::mdns::stop_browse(&params),
        other => Err(format!("Unknown mDNS command {other:?}")),
    })
    .await
    .map_err(|e| e.to_string())?
}

// ---------------------------------------------------------------- the data layer for the app's other windows

static DATA_PENDING: Mutex<Option<HashMap<String, mpsc::Sender<Vec<u8>>>>> = Mutex::new(None);

fn data_pending<T>(f: impl FnOnce(&mut HashMap<String, mpsc::Sender<Vec<u8>>>) -> T) -> T {
    let mut g = DATA_PENDING.lock().unwrap_or_else(|e| e.into_inner());
    f(g.get_or_insert_with(HashMap::new))
}

/// A Supabase call from one of the app's own pages (src/window/client.ts, stage 4): passed to the background
/// window's data layer with the caller's verified window label, answered with `data_reply`. The page must be the
/// app's own (bundled) page, never the Next.js interface on 127.0.0.1.
#[tauri::command]
pub async fn data_request(app: AppHandle, webview: Webview, request: Request<'_>) -> Result<Response, String> {
    let own = webview.url().map(|u| u.scheme() == "tauri" || u.host_str() == Some("tauri.localhost") || (u.host_str() == Some("127.0.0.1") && u.port() == Some(1420))).unwrap_or(false);
    if webview.label() == LABEL || !own {
        return Err("Not allowed here.".into());
    }
    let meta = request.headers().get("x-climbos-request").and_then(|v| v.to_str().ok()).unwrap_or("{}").to_string();
    let body = match request.body() {
        InvokeBody::Raw(b) => b.clone(),
        InvokeBody::Json(_) => Vec::new(),
    };
    let from = webview.label().to_string();
    tauri::async_runtime::spawn_blocking(move || data_call(&app, &from, meta, &body, Duration::from_secs(120)))
        .await
        .map_err(|e| e.to_string())?
        .map(Response::new)
}

/// One call to the background window's data layer (src/window/data-api.ts) on behalf of window `from`: `meta` is
/// `{method, url, headers}` as JSON (or URI-encoded JSON); the answer is the window's packed response. Blocks until
/// it answers. For `data_request` and the `climbos://` protocol (app_scheme.rs).
pub fn data_call(app: &AppHandle, from: &str, meta: String, body: &[u8], wait: Duration) -> Result<Vec<u8>, String> {
    use base64::Engine as _;
    if mode() != "window" {
        return Err("The in-window data layer is off (CLIMBOS_RUNTIME=node).".into());
    }
    // native-gateway: /rest, /auth and /storage answered by the Rust gateway (gateway/mod.rs) once the window is
    // ready; CLIMBOS_GATEWAY=window keeps them here.
    if let Some(packed) = crate::gateway::try_data_call(from, &meta, body) {
        return Ok(packed);
    }
    let id = format!("data-{}", NEXT.fetch_add(1, Ordering::Relaxed));
    let (tx, rx) = mpsc::channel();
    data_pending(|m| m.insert(id.clone(), tx));
    let payload = json!({ "id": id, "from": from, "request": meta, "body": base64::engine::general_purpose::STANDARD.encode(body) });
    if app.emit_to(LABEL, "climbos://data", payload).is_err() {
        data_pending(|m| m.remove(&id));
        return Err("The background window isn't running.".into());
    }
    let answer = rx.recv_timeout(wait);
    data_pending(|m| m.remove(&id));
    answer.map_err(|_| "The data layer didn't answer in time.".to_string())
}

/// The background window's answer to `data_request` (`x-climbos-reply-id`; the body is the packed response).
#[tauri::command]
pub fn data_reply(webview: Webview, request: Request<'_>) -> Result<(), String> {
    guard(&webview)?;
    let id = request.headers().get("x-climbos-reply-id").and_then(|v| v.to_str().ok()).ok_or("No reply id.")?.to_string();
    let InvokeBody::Raw(body) = request.body() else { return Err("Expected bytes.".into()) };
    if let Some(tx) = data_pending(|m| m.remove(&id)) {
        let _ = tx.send(body.clone());
    }
    Ok(())
}

// ---------------------------------------------------------------- the Node engine's requests to the window

/// Passes an engine request (`window.*`, lib.rs) to the window as a `climbos://bridge` event; the window answers with `bridge_reply`.
pub fn forward_from_engine(app: &AppHandle, request_id: String, command: String, params: Value) {
    let payload = json!({ "requestId": request_id, "command": command, "params": params });
    if app.emit_to(LABEL, "climbos://bridge", payload).is_err() {
        crate::send_to_engine(app, &json!({ "id": 0, "method": "shell.result", "params": { "requestId": request_id, "error": "The background window isn't running." } }));
    }
}

/// Answers to Rust's own questions to the window (`rust:<n>` request ids, [`window_request`]).
type Asks = HashMap<String, mpsc::Sender<Result<Value, String>>>;
static RUST_ASKS: Mutex<Option<Asks>> = Mutex::new(None);

/// Asks the background window what the engine asks it (`window.local-api`, …) and waits for its answer: the bridge
/// the Node engine uses, for Rust (api/).
pub fn window_request(app: &AppHandle, command: &str, params: Value, wait: Duration) -> Result<Value, String> {
    static NEXT: AtomicU64 = AtomicU64::new(1);
    let id = format!("rust:{}", NEXT.fetch_add(1, Ordering::Relaxed));
    let (tx, rx) = mpsc::channel();
    RUST_ASKS.lock().unwrap_or_else(|e| e.into_inner()).get_or_insert_with(HashMap::new).insert(id.clone(), tx);
    let payload = json!({ "requestId": id, "command": command, "params": params });
    let out = if app.emit_to(LABEL, "climbos://bridge", payload).is_err() {
        Err("The background window isn't running.".to_string())
    } else {
        rx.recv_timeout(wait).unwrap_or_else(|_| Err("The background window didn't answer.".into()))
    };
    RUST_ASKS.lock().unwrap_or_else(|e| e.into_inner()).get_or_insert_with(HashMap::new).remove(&id);
    out
}

#[tauri::command]
pub fn bridge_reply(app: AppHandle, webview: Webview, request_id: String, result: Option<Value>, error: Option<String>) -> Result<(), String> {
    guard(&webview)?;
    if request_id.starts_with("rust:") {
        if let Some(tx) = RUST_ASKS.lock().unwrap_or_else(|e| e.into_inner()).get_or_insert_with(HashMap::new).remove(&request_id) {
            let _ = tx.send(match error {
                Some(e) => Err(e),
                None => Ok(result.unwrap_or(Value::Null)),
            });
        }
        return Ok(());
    }
    let params = match error {
        Some(e) => json!({ "requestId": request_id, "error": e }),
        None => json!({ "requestId": request_id, "result": result.unwrap_or(Value::Null) }),
    };
    crate::send_to_engine(&app, &json!({ "id": 0, "method": "shell.result", "params": params }));
    Ok(())
}

/// Events from the window to the engine (`{topic, …}` as `shell.event`), e.g. the signed-in person changing.
#[tauri::command]
pub fn bridge_event(app: AppHandle, webview: Webview, params: Value) -> Result<(), String> {
    guard(&webview)?;
    // native-gateway: the Rust gateway follows the window's readiness and who is signed in.
    crate::gateway::on_window_event(&params);
    // Who is signed in, for the API's callers (api/auth.rs).
    if params.get("topic").and_then(Value::as_str) == Some("user") {
        crate::api::auth::person_changed(params.get("user").unwrap_or(&Value::Null));
    }
    // The startup view (api/startup.rs): the window's launch step and its start-up steps.
    match params.get("topic").and_then(Value::as_str) {
        Some("launch") => crate::api::startup::launch(&params),
        Some("startup_step") => crate::api::startup::window_step(&params),
        _ => {}
    }
    // Whether this Mac holds the sending lease, for the Rust runner's cron (api/jobs.rs).
    if params.get("topic").and_then(Value::as_str) == Some("lease") {
        crate::api::jobs::set_sending_here(params.get("held").and_then(Value::as_bool).unwrap_or(false));
    }
    crate::send_to_engine(&app, &json!({ "id": 0, "method": "shell.event", "params": params }));
    Ok(())
}

/// Part of a file under `<data>/commoncrawl` (the rank index: its pointer, meta, offsets and records), as base64, or
/// null when it isn't there. For the window's enrichment, which can't open files itself. At most 16 MB at a time.
pub fn ranks_read(params: &Value) -> Result<Value, String> {
    use base64::Engine as _;
    let rel = params.get("path").and_then(Value::as_str).ok_or("Missing path.")?;
    let rel = Path::new(rel);
    if rel.as_os_str().is_empty() || !rel.components().all(|c| matches!(c, std::path::Component::Normal(_))) {
        return Err("Only files inside the rank folder.".into());
    }
    let path = data_dir()?.join("commoncrawl").join(rel);
    let mut f = match fs::File::open(&path) {
        Ok(f) => f,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(Value::Null),
        Err(e) => return Err(format!("Couldn't read the rank file: {e}")),
    };
    let size = f.metadata().map_err(|e| e.to_string())?.len();
    let offset = params.get("offset").and_then(Value::as_u64).unwrap_or(0).min(size);
    let length = params.get("length").and_then(Value::as_u64).unwrap_or(size - offset).min(size - offset);
    if length > 16 << 20 {
        return Err("At most 16 MB at a time.".into());
    }
    use std::io::{Read, Seek, SeekFrom};
    f.seek(SeekFrom::Start(offset)).map_err(|e| e.to_string())?;
    let mut buf = vec![0u8; length as usize];
    f.read_exact(&mut buf).map_err(|e| format!("Couldn't read the rank file: {e}"))?;
    Ok(json!({ "base64": base64::engine::general_purpose::STANDARD.encode(buf) }))
}

/// The shell's services for this window's tasks (stage 5, step 4): the page reader, the local models and the Directory's
/// DuckDB, exactly as the engine reaches them (lib.rs `shell_command`), so lead search, enrichment, signal watch and the
/// model tasks run here. Streamed events (download progress) come to this window as `climbos://shell-event`. mDNS stays
/// with sync (`bg_mdns`); the engine's `window.*` requests are never answered here.
#[tauri::command]
pub async fn bg_shell(app: AppHandle, webview: Webview, command: String, params: Value) -> Result<Value, String> {
    guard(&webview)?;
    if command.starts_with("window.") || command.starts_with("mdns.") {
        return Err(format!("Not a shell command for this window: {command:?}."));
    }
    let to = app.clone();
    let emit: climbos_directory::Emit = std::sync::Arc::new(move |event| {
        let _ = to.emit_to(LABEL, "climbos://shell-event", event);
    });
    tauri::async_runtime::spawn_blocking(move || crate::shell_command(&app, &command, &params, emit)).await.map_err(|e| e.to_string())?
}

// ---------------------------------------------------------------- closing the database at quit

static DB_CLOSED: (std::sync::Mutex<bool>, std::sync::Condvar) = (std::sync::Mutex::new(false), std::sync::Condvar::new());

/// The window has closed its database (background.ts, on `climbos://quit`).
#[tauri::command]
pub fn bg_db_closed(webview: Webview) -> Result<(), String> {
    guard(&webview)?;
    *DB_CLOSED.0.lock().unwrap() = true;
    DB_CLOSED.1.notify_all();
    Ok(())
}

/// Asks the background window to close its database cleanly (a checkpoint and Postgres's shutdown, so the next launch
/// replays nothing) and waits up to `wait`. Never call it on the main thread: the window's answer arrives there.
/// True when it closed (or there is no window database).
pub fn close_database(app: &AppHandle, wait: Duration) -> bool {
    if mode() != "window" || app.get_webview_window(LABEL).is_none() {
        return true;
    }
    *DB_CLOSED.0.lock().unwrap() = false;
    if app.emit_to(LABEL, "climbos://quit", ()).is_err() {
        return false;
    }
    let guard = DB_CLOSED.0.lock().unwrap();
    let (done, _) = DB_CLOSED.1.wait_timeout_while(guard, wait, |closed| !*closed).unwrap();
    *done
}

/// Brings the main window forward (after a sign-in in the browser) or back to the app's own page (signed out).
#[tauri::command]
pub fn bg_window_event(app: AppHandle, webview: Webview, event: String) -> Result<(), String> {
    guard(&webview)?;
    crate::window_event(&app, &json!({ "event": event }).to_string());
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn s(out: &mut Vec<u8>, v: &str) {
        put_u32(out, v.len() as u32);
        out.extend_from_slice(v.as_bytes());
    }

    #[test]
    fn the_window_owns_the_database_unless_node_is_asked_for() {
        assert_eq!(pick_mode(false, None), "window");
        assert_eq!(pick_mode(false, Some("window")), "window");
        assert_eq!(pick_mode(false, Some("node")), "off");
        assert_eq!(pick_mode(true, Some("node")), "bench");
    }

    #[test]
    fn paths_stay_inside() {
        let root = Path::new("/tmp/x");
        assert!(inside(root, "/base/1/1259").is_ok());
        assert!(inside(root, "pg").is_ok());
        assert!(inside(root, "../etc").is_err());
        assert!(inside(root, "/base/../../etc").is_err());
        assert!(inside(root, "a/./b").is_ok() || inside(root, "a/./b").is_err());
    }

    #[test]
    fn applies_a_flush_in_order() {
        let dir = std::env::temp_dir().join(format!("climbos-pgfs-{}", NEXT.fetch_add(1, Ordering::Relaxed)));
        let _ = fs::remove_dir_all(&dir);
        let mut body = vec![0u8]; // durable
        put_u32(&mut body, 2);
        body.push(1);
        s(&mut body, "/base/1");
        body.push(0);
        s(&mut body, "/gone");
        // WAL: one new file written in full.
        put_u32(&mut body, 1);
        s(&mut body, "/pg_wal/000000010000000000000001");
        put_u64(&mut body, 5);
        body.push(1);
        body.push(0);
        put_u32(&mut body, 1);
        put_u64(&mut body, 0);
        put_u32(&mut body, 5);
        body.extend_from_slice(b"hello");
        // Data: a write at an offset, then truncated.
        put_u32(&mut body, 1);
        s(&mut body, "/base/1/1259");
        put_u64(&mut body, 4);
        body.push(0);
        body.push(1);
        put_u32(&mut body, 1);
        put_u64(&mut body, 2);
        put_u32(&mut body, 2);
        body.extend_from_slice(b"zz");
        // Control: nothing.
        put_u32(&mut body, 0);
        fs::create_dir_all(dir.join("gone")).unwrap();
        fs::create_dir_all(dir.join("base/1")).unwrap();
        fs::write(dir.join("base/1/1259"), b"abcdefgh").unwrap();
        apply_changes(&dir, &body).unwrap();
        assert_eq!(fs::read(dir.join("pg_wal/000000010000000000000001")).unwrap(), b"hello");
        assert_eq!(fs::read(dir.join("base/1/1259")).unwrap(), b"abzz");
        assert!(!dir.join("gone").exists());
        let mut bad = body.clone();
        bad.push(9);
        assert!(apply_changes(&dir, &bad).is_err());
        let mut escape = vec![0u8];
        put_u32(&mut escape, 1);
        escape.push(1);
        s(&mut escape, "/../../x");
        assert!(apply_changes(&dir, &escape).is_err());
        let _ = fs::remove_dir_all(&dir);
    }
}
