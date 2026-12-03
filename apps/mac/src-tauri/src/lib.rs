//! climbOS for Mac: the Tauri shell.
//!
//! It starts the engine (one Node process that owns the database, sync, jobs
//! and helper processes), passes messages between the UI and the engine over
//! the engine's stdin and stdout (no local port is opened), and stops the
//! engine's whole process group when the app quits (docs/Plan.md 10.4a).
//!
//! The engine can also ask the shell for things only the app can do, on the
//! same lines (`{"event":"shell",…}`, answered with `shell.result`): read a
//! JavaScript-built page in a hidden window (page_reader.rs) and find
//! teammates on the local network (mdns.rs), and run the local AI models for
//! enrichment (models/, stage 2b). Tauri's official plugins (HTTP,
//! fs, opener, notification, single instance, autostart; the updater is added
//! but off) are registered for the window's later use
//! (docs/mac-architecture-plan.md stage 1).
//!
//! In window mode the main window shows the desktop bundle on the shell's own
//! `climbos://` protocol (app_scheme.rs, stage 5): its data calls go to the
//! background window, its engine calls to the engine as `app.request` lines
//! (`engine_call`), and no local web server runs.

use std::io::{BufRead, BufReader, Write};
#[cfg(unix)]
use std::os::unix::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{mpsc, Mutex, OnceLock};
use std::thread;
use std::time::{Duration, Instant};

use tauri::{AppHandle, Emitter, Manager, RunEvent, Url};

mod alerts;
// climbOS's API in Rust: the climbos:// endpoints, caller auth, the job runner (api/, native-api).
pub mod api;
mod app_feel;
mod app_scheme;
mod background;
mod compute;
mod datalock;
// Admin › Data in Rust (src/data/, native-data branch).
pub mod data;
// Native PostgreSQL: the server (postgres.rs), the one-time move from PGlite (postgres_move.rs) and the database
// service everything else uses (db/).
pub mod db;
// The Directory in Rust (src/directory/, native-directory).
pub mod directory;
// The local Supabase stand-in in Rust (/rest/v1, /auth/v1, /storage/v1; gateway/mod.rs), native-gateway.
pub mod gateway;
mod postgres;
mod postgres_move;
/// The interface track (docs/native-rust-plan.md section 5): menus, window chrome, the bridge, menu bar icon, Quick Add,
/// Share and drag-out. Its hooks below are marked "desktop".
mod desktop;
mod logfile;
mod mdns;
mod mail;
mod net;
mod net_tls;
/// Local AI models for enrichment (stage 2b); public for the models CLI (src/bin/climbos-models.rs).
pub mod models;
mod page_reader;
mod perf;
mod pgfs;
mod updates;
// The background window's job kinds in Rust (native/1.5 Phase 3b-2, native-jobs): tasks/, registered with the job runner.
pub mod tasks;
// Team sync, sign-in and the runtime's lifecycle in Rust (docs/native-rust-plan.md Phase 3b-1, branch native-sync).
pub mod sync;
pub mod account;
pub mod runtime;
// --- native-models slice: error tracking, alerts notifier, smart search (docs/native-rust-plan.md section 3) ---
mod alert_notifier;
pub mod compute_api;
mod error_tracking;
pub mod native_models;
pub mod query;
pub mod search;
// --- end native-models slice ---

struct Running {
    child: Child,
    stdin: ChildStdin,
}

/// The window's own page (the launch and sign-in screens), recorded at start:
/// the window later shows the interface (climbos://localhost in window mode,
/// the engine's local server on 127.0.0.1 with CLIMBOS_RUNTIME=node) and comes
/// back here when the engine says `show_launch` (signed out).
static LAUNCH_URL: OnceLock<Url> = OnceLock::new();

/// Nobody is signed in since the last `show_launch`, until the engine says
/// `ready` (signed in again; the launch page then opens the web app itself).
/// While it holds, no page of the web app may stay in the window: a page load
/// the web app started itself (the Sign out form's redirect, a refresh) can
/// overtake the shell's navigation back, so every finished load is checked.
static SIGNED_OUT: AtomicBool = AtomicBool::new(false);

/// Where the window's own page lives: the address the webview reports at start
/// when it is an app page, else the dev server (development), else the
/// bundled page's address on this platform.
fn launch_url(reported: Option<Url>, dev_url: Option<Url>, is_dev: bool) -> Url {
    reported
        .filter(|u| matches!(u.scheme(), "tauri" | "http" | "https"))
        .or(if is_dev { dev_url } else { None })
        .unwrap_or_else(|| {
            Url::parse(if cfg!(windows) { "http://tauri.localhost" } else { "tauri://localhost" }).expect("a valid address")
        })
}

/// Whether the window must be sent back to its own page: only while signed
/// out, and only when it shows something else (the interface). Compared by
/// scheme, host and port: `Url::origin` is opaque for tauri:// and climbos://.
fn needs_launch_page(current: Option<&Url>, launch: &Url, signed_out: bool) -> bool {
    let same_site = |a: &Url, b: &Url| a.scheme() == b.scheme() && a.host_str() == b.host_str() && a.port_or_known_default() == b.port_or_known_default();
    signed_out && current.is_none_or(|now| !same_site(now, launch))
}

fn go_to_launch_page(webview: &tauri::Webview) {
    let Some(launch) = LAUNCH_URL.get() else { return };
    if needs_launch_page(webview.url().ok().as_ref(), launch, SIGNED_OUT.load(Ordering::SeqCst)) {
        let _ = webview.navigate(launch.clone());
    }
}

/// Engine events the shell acts on itself: `show_launch` brings the window
/// back to its own page, `focus` brings it to the front (after a sign-in in
/// the browser), `ready` means someone is signed in again.
fn window_event(app: &AppHandle, line: &str) {
    let Ok(v) = serde_json::from_str::<serde_json::Value>(line) else { return };
    match v.get("event").and_then(|e| e.as_str()) {
        Some("show_launch") => {
            SIGNED_OUT.store(true, Ordering::SeqCst);
            let Some(window) = app.get_webview_window("main") else { return };
            go_to_launch_page(window.as_ref());
            let _ = window.unminimize();
            let _ = window.set_focus();
        }
        Some("focus") => {
            let Some(window) = app.get_webview_window("main") else { return };
            let _ = window.unminimize();
            let _ = window.set_focus();
        }
        Some("ready") => SIGNED_OUT.store(false, Ordering::SeqCst),
        _ => {}
    }
}

#[derive(Default)]
struct Engine {
    running: Mutex<Option<Running>>,
}

/// Node to run the engine with: the app's own (the `node` sidecar beside the
/// app binary, Contents/MacOS/node, from scripts/prepare-node.mjs), then
/// `CLIMBOS_NODE`, then a Homebrew Node or the one on PATH (development).
fn node_path() -> PathBuf {
    let sidecar = std::env::current_exe()
        .ok()
        .and_then(|exe| exe.parent().map(|dir| dir.join(if cfg!(windows) { "node.exe" } else { "node" })));
    if let Some(p) = sidecar.filter(|p| p.is_file()) {
        return p;
    }
    if let Ok(p) = std::env::var("CLIMBOS_NODE") {
        return p.into();
    }
    #[cfg(unix)]
    for p in ["/opt/homebrew/bin/node", "/usr/local/bin/node"] {
        if Path::new(p).exists() {
            return p.into();
        }
    }
    "node".into()
}

/// The engine inside the app's resources; development runs without bundled
/// resources fall back to the source tree.
fn engine_script(app: &AppHandle) -> PathBuf {
    // CLIMBOS_RUNTIME=window: the engine is a client of the background window's database (background.rs).
    let entry = if background::mode() == "window" { "dist-engine/window-main.mjs" } else { "dist-engine/main.mjs" };
    let bundled = app
        .path()
        .resource_dir()
        .map(|d| d.join(entry))
        .ok()
        .filter(|p| p.exists());
    bundled.unwrap_or_else(|| PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("..").join(entry))
}

/// Node settings for the engine. A young generation of 4 MB per half instead of V8's default (up to 16-32 MB):
/// the engine's heap was mostly empty young space, so this keeps about 55 MB less at idle for slightly more
/// frequent, very short collections (scripts/perf-check.mjs passes the same). Since stage 5 the engine is a task host
/// (the busy kinds run in the background window), so V8 also favours size over speed (--optimize-for-size).
const ENGINE_NODE_FLAGS: &[&str] = &["--max-semi-space-size=4", "--optimize-for-size"];

fn start_engine(app: &AppHandle) -> Result<(), String> {
    let state = app.state::<Engine>();
    let mut guard = state.running.lock().unwrap();
    if guard.is_some() {
        return Ok(());
    }

    // CLIMBOS_DATA_DIR, when set, wins (release launch checks run on a scratch folder).
    let data_dir = match std::env::var_os("CLIMBOS_DATA_DIR") {
        Some(dir) if !dir.is_empty() => PathBuf::from(dir),
        _ => app
            .path()
            .app_data_dir()
            .map_err(|e| format!("No data folder: {e}"))?,
    };
    let mut cmd = Command::new(node_path());
    cmd.args(ENGINE_NODE_FLAGS)
        .arg(engine_script(app))
        .env("CLIMBOS_VERSION", app.package_info().version.to_string())
        // macOS: ~/Library/Application Support/app.climbos.climbOS; Windows: %APPDATA%\app.climbos.climbOS.
        .env("CLIMBOS_DATA_DIR", data_dir)
        // Tells the engine it can ask this shell for native dialogs (pick_file below).
        .env("CLIMBOS_SHELL", "tauri")
        // Native PostgreSQL's socket, when it's the database (postgres.rs); the engine connects to it with `pg`.
        .envs(postgres::engine_env())
        .envs(native_models::engine_env())
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::inherit());
    // Its own process group, so quitting can stop it and anything it started.
    #[cfg(unix)]
    cmd.process_group(0);
    let mut child = cmd
        .spawn()
        .map_err(|e| format!("Couldn't start the climbOS engine: {e}"))?;
    let stdin = child.stdin.take().ok_or("The engine has no input")?;
    let stdout = child.stdout.take().ok_or("The engine has no output")?;
    let pid = child.id();

    let handle = app.clone();
    thread::spawn(move || {
        for line in BufReader::new(stdout).lines() {
            match line {
                Ok(l) => {
                    // Answers to the shell's own requests (app_scheme.rs), never shown to the launch page.
                    if l.starts_with("{\"id\":\"app-") {
                        engine_answer(&l);
                        continue;
                    }
                    if l.contains("\"event\":\"app_ui\"") && app_scheme::configure(&l) {
                        continue;
                    }
                    if l.contains("\"event\":\"shell\"") {
                        if let Some(request) = shell_request(&l) {
                            handle_shell_request(handle.clone(), request);
                            continue;
                        }
                    }
                    if l.contains("\"pick_file\"") {
                        if let Some(request) = pick_file_request(&l) {
                            pick_file(handle.clone(), request);
                            continue;
                        }
                    }
                    // The launch screen's steps come from the Rust runtime when it runs (runtime/launch.rs).
                    if (l.contains("\"event\":\"launch\"") || l.contains("\"event\":\"ready\"")) && runtime::launch::owns_launch() {
                        continue;
                    }
                    if l.contains("\"show_launch\"") || l.contains("\"focus\"") || l.contains("\"ready\"") {
                        window_event(&handle, &l);
                    }
                    let _ = handle.emit("engine", l);
                }
                Err(_) => break,
            }
        }
        // Output closed: the engine has stopped (or is stopping). Calls waiting on it fail now.
        engine_calls(|m| m.clear());
        let state = handle.state::<Engine>();
        let mut guard = state.running.lock().unwrap();
        let code = match guard.as_mut() {
            Some(r) if r.child.id() == pid => {
                let code = r.child.wait().ok().and_then(|s| s.code());
                *guard = None;
                code
            }
            _ => None,
        };
        drop(guard);
        let _ = handle.emit("engine-exit", code);
    });

    *guard = Some(Running { child, stdin });
    Ok(())
}

#[cfg(unix)]
fn stop_group(pid: u32, force: bool) {
    // SAFETY: kill(2) with a negative pid signals a process group; errors
    // (the group is already gone) are ignored.
    unsafe {
        libc::kill(-(pid as i32), if force { libc::SIGKILL } else { libc::SIGTERM });
    }
}

/// Windows (later): taskkill /T stops the engine and every process it started.
#[cfg(windows)]
fn stop_group(pid: u32, force: bool) {
    let mut cmd = Command::new("taskkill");
    cmd.args(["/PID", &pid.to_string(), "/T"]);
    if force {
        cmd.arg("/F");
    }
    let _ = cmd.stdout(Stdio::null()).stderr(Stdio::null()).status();
}

/// Asks the engine to stop (it saves its work and stops its helpers), then
/// makes sure its process group is gone.
/// Set once quitting has started (the second exit request, ours, goes through).
static QUITTING: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

/// Quits after the engine has stopped and the background window has closed the database (a checkpoint and Postgres's
/// shutdown), so the next launch replays nothing and keeps the table statistics the vacuum relies on. Off the main
/// thread: the window's answer arrives there. `code` RESTART_EXIT_CODE restarts instead (an update).
fn quit_cleanly(app: &AppHandle, code: Option<i32>) {
    if QUITTING.swap(true, std::sync::atomic::Ordering::SeqCst) {
        return;
    }
    let app = app.clone();
    thread::spawn(move || {
        stop_engine(&app);
        let t0 = Instant::now();
        let closed = background::close_database(&app, Duration::from_secs(10));
        eprintln!("[quit] database {} in {} ms", if closed { "closed" } else { "not closed (timed out)" }, t0.elapsed().as_millis());
        // Team sync's loops and LAN server (runtime/), before the database goes.
        runtime::shutdown();
        // Native PostgreSQL: a fast shutdown once nothing uses it (postgres.rs).
        postgres::shutdown(Duration::from_secs(10));
        if code == Some(tauri::RESTART_EXIT_CODE) {
            app.restart();
        } else {
            app.exit(code.unwrap_or(0));
        }
    });
}

/// The app menu's Quit (⌘Q) as climbOS's own item: macOS's standard one ends the app at once (no exit request reaches
/// the run loop), which left the database open on every quit.
fn install_quit_item(app: &AppHandle) -> tauri::Result<()> {
    use tauri::menu::{MenuItem, MenuItemKind};
    let Some(menu) = app.menu() else { return Ok(()) };
    // The menu bar built from data (desktop/menu.rs) already has climbOS's own Quit; otherwise it replaces the standard one.
    if desktop::menu::item(app, QUIT_ID).is_none() {
        let Some(MenuItemKind::Submenu(app_menu)) = menu.items()?.into_iter().next() else { return Ok(()) };
        let items = app_menu.items()?;
        let at = items.iter().position(|i| matches!(i, MenuItemKind::Predefined(p) if p.text().map(|t| t.starts_with("Quit")).unwrap_or(false)));
        let Some(at) = at else { return Ok(()) };
        app_menu.remove_at(at)?;
        let quit = MenuItem::with_id(app, QUIT_ID, format!("Quit {}", app.package_info().name), true, Some("CmdOrCtrl+Q"))?;
        app_menu.insert(&quit, at)?;
    }
    app.on_menu_event(|app, event| {
        if event.id().as_ref() == QUIT_ID {
            quit_cleanly(app, None);
        }
    });
    Ok(())
}

const QUIT_ID: &str = "climbos-quit";

fn stop_engine(app: &AppHandle) {
    let running = app.state::<Engine>().running.lock().unwrap().take();
    let Some(Running { mut child, mut stdin }) = running else {
        return;
    };
    // Whatever it announced on the network goes with it, and so does its Directory database (and its memory).
    mdns::reset();
    climbos_directory::duck::host().exit_all();
    let pid = child.id();
    let _ = writeln!(stdin, "{{\"id\":0,\"method\":\"shutdown\"}}");
    let _ = stdin.flush();
    drop(stdin);

    let wait_until = |child: &mut Child, limit: Duration| {
        let deadline = Instant::now() + limit;
        while Instant::now() < deadline {
            if let Ok(Some(_)) = child.try_wait() {
                return true;
            }
            thread::sleep(Duration::from_millis(25));
        }
        false
    };
    if !wait_until(&mut child, Duration::from_secs(4)) {
        stop_group(pid, false);
        if !wait_until(&mut child, Duration::from_secs(1)) {
            stop_group(pid, true);
            let _ = child.wait();
        }
    }
    // Anything left in the engine's group.
    stop_group(pid, true);
}

/// What the engine asked the Open panel for: the request id, the title, file extensions, and whether it wants a folder.
type PickRequest = (String, String, Vec<String>, bool);

/// The engine asks for a native Open panel with `{"event":"pick_file","requestId":…,"title":…,"extensions":[…]}`, or
/// for a folder with `"folder":true` (the working space for big imports).
fn pick_file_request(line: &str) -> Option<PickRequest> {
    let v: serde_json::Value = serde_json::from_str(line).ok()?;
    if v.get("event")?.as_str()? != "pick_file" {
        return None;
    }
    let id = v.get("requestId")?.as_str()?.to_string();
    let folder = v.get("folder").and_then(|f| f.as_bool()).unwrap_or(false);
    let title = v.get("title").and_then(|t| t.as_str()).unwrap_or(if folder { "Choose a folder" } else { "Choose a file" }).to_string();
    let exts = v
        .get("extensions")
        .and_then(|e| e.as_array())
        .map(|a| a.iter().filter_map(|x| x.as_str().map(str::to_string)).collect())
        .unwrap_or_default();
    Some((id, title, exts, folder))
}

/// Shows the system's Open panel (macOS now, Windows later) and sends the chosen path back to the engine.
fn pick_file(app: AppHandle, (id, title, exts, folder): PickRequest) {
    use tauri_plugin_dialog::DialogExt;
    thread::spawn(move || {
        let mut dialog = app.dialog().file().set_title(&title);
        if !exts.is_empty() {
            let refs: Vec<&str> = exts.iter().map(String::as_str).collect();
            dialog = dialog.add_filter("Contact data", &refs);
        }
        let picked = if folder { dialog.blocking_pick_folder() } else { dialog.blocking_pick_file() };
        let path = picked.and_then(|p| p.into_path().ok()).map(|p| p.display().to_string());
        let reply = serde_json::json!({ "id": 0, "method": "pick_file.result", "params": { "requestId": id, "path": path } });
        let state = app.state::<Engine>();
        let mut guard = state.running.lock().unwrap();
        if let Some(running) = guard.as_mut() {
            let _ = writeln!(running.stdin, "{reply}");
            let _ = running.stdin.flush();
        }
    });
}

/// Writes one message to the engine's input, if it's running. U+2028 and U+2029 go escaped: Node's readline ends a
/// line at them too (Directory rows can hold them).
fn send_to_engine(app: &AppHandle, message: &serde_json::Value) {
    let line = message.to_string().replace('\u{2028}', "\\u2028").replace('\u{2029}', "\\u2029");
    let state = app.state::<Engine>();
    let mut guard = state.running.lock().unwrap();
    if let Some(running) = guard.as_mut() {
        let _ = writeln!(running.stdin, "{line}");
        let _ = running.stdin.flush();
    }
}

static ENGINE_CALLS: Mutex<Option<HashMap<String, mpsc::Sender<serde_json::Value>>>> = Mutex::new(None);
static ENGINE_CALL_ID: AtomicU64 = AtomicU64::new(1);

fn engine_calls<T>(f: impl FnOnce(&mut HashMap<String, mpsc::Sender<serde_json::Value>>) -> T) -> T {
    let mut g = ENGINE_CALLS.lock().unwrap_or_else(|e| e.into_inner());
    f(g.get_or_insert_with(HashMap::new))
}

/// The engine's answer to one of the shell's own requests: `{"id":"app-…","result":…}` or `{"id":…,"error":…}`.
fn engine_answer(line: &str) {
    let Ok(v) = serde_json::from_str::<serde_json::Value>(line) else { return };
    let Some(id) = v.get("id").and_then(|i| i.as_str()) else { return };
    if let Some(tx) = engine_calls(|m| m.remove(id)) {
        let _ = tx.send(v);
    }
}

/// Asks the engine `method` with `params` on its stdin and waits for its answer (blocking; not on the main thread).
/// The id is a string starting "app-", so the launch page's numbered requests never collide with it.
pub fn engine_call(app: &AppHandle, method: &str, params: serde_json::Value, wait: Duration) -> Result<serde_json::Value, String> {
    let id = format!("app-{}", ENGINE_CALL_ID.fetch_add(1, Ordering::Relaxed));
    let (tx, rx) = mpsc::channel();
    engine_calls(|m| m.insert(id.clone(), tx));
    let line = serde_json::json!({ "id": id, "method": method, "params": params }).to_string().replace('\u{2028}', "\\u2028").replace('\u{2029}', "\\u2029");
    let sent = {
        let state = app.state::<Engine>();
        let mut guard = state.running.lock().unwrap();
        guard.as_mut().is_some_and(|r| writeln!(r.stdin, "{line}").and_then(|_| r.stdin.flush()).is_ok())
    };
    if !sent {
        engine_calls(|m| m.remove(&id));
        return Err("The climbOS engine isn't running.".into());
    }
    let answer = rx.recv_timeout(wait);
    engine_calls(|m| m.remove(&id));
    let v = answer.map_err(|e| match e {
        mpsc::RecvTimeoutError::Timeout => "The climbOS engine didn't answer in time.".to_string(),
        mpsc::RecvTimeoutError::Disconnected => "The climbOS engine stopped.".to_string(),
    })?;
    match v.get("error").and_then(|e| e.as_str()) {
        Some(e) => Err(e.to_string()),
        None => Ok(v.get("result").cloned().unwrap_or(serde_json::Value::Null)),
    }
}

/// The launch page (the app's own tauri:// page, or the dev server's): only it may talk to the engine directly. The
/// interface on climbos:// is an app page too (Tauri treats every registered scheme as local), so this is checked here.
fn launch_page(webview: &tauri::Webview) -> bool {
    webview.label() == "main"
        && webview
            .url()
            .map(|u| u.scheme() == "tauri" || u.host_str() == Some("tauri.localhost") || (u.scheme() == "http" && u.host_str() == Some("127.0.0.1") && u.port() == Some(1420)))
            .unwrap_or(false)
}

/// A streamed event for the engine (mDNS found/lost), as the `shell.event` method.
fn shell_event(app: &AppHandle, params: serde_json::Value) {
    send_to_engine(app, &serde_json::json!({ "id": 0, "method": "shell.event", "params": params }));
}

/// A request from the engine: `{"event":"shell","requestId":…,"command":…,"params":{…}}` (src/engine/shell.ts).
fn shell_request(line: &str) -> Option<(String, String, serde_json::Value)> {
    let v: serde_json::Value = serde_json::from_str(line).ok()?;
    if v.get("event")?.as_str()? != "shell" {
        return None;
    }
    let id = v.get("requestId")?.as_str()?.to_string();
    let command = v.get("command")?.as_str()?.to_string();
    Some((id, command, v.get("params").cloned().unwrap_or(serde_json::Value::Null)))
}

/// Runs the engine's request on its own thread (a page render takes seconds) and sends back `shell.result`.
fn handle_shell_request(app: AppHandle, (id, command, params): (String, String, serde_json::Value)) {
    // Requests for the background window's database, sign-in and sync (stage 3); it answers with bridge_reply.
    if command.starts_with("window.") {
        background::forward_from_engine(&app, id, command, params);
        return;
    }
    thread::spawn(move || {
        let outcome = match command.as_str() {
            "mdns.announce" => mdns::announce(&params),
            "mdns.stop_announce" => mdns::stop_announce(),
            "mdns.browse" => mdns::browse(&app, &params, shell_event),
            "mdns.stop_browse" => mdns::stop_browse(&params),
            c => {
                let to = app.clone();
                shell_command(&app, c, &params, std::sync::Arc::new(move |event| shell_event(&to, event)))
            }
        };
        let params = match outcome {
            Ok(result) => serde_json::json!({ "requestId": id, "result": result }),
            Err(error) => serde_json::json!({ "requestId": id, "error": error }),
        };
        send_to_engine(&app, &serde_json::json!({ "id": 0, "method": "shell.result", "params": params }));
    });
}

/// The shell's services, the same for the engine (`{"event":"shell"}` lines) and the background window (`bg_shell`,
/// stage 5): the page reader, alerts, the local models, local compute and the Directory's DuckDB. `emit` sends streamed
/// events (download and import progress) to whichever asked. Blocking: call it off the main thread.
pub(crate) fn shell_command(app: &AppHandle, command: &str, params: &serde_json::Value, emit: climbos_directory::Emit) -> Result<serde_json::Value, String> {
    match command {
        "render_page" => page_reader::render(app, params),
        // A macOS notification for an alert (alerts.rs, src/engine/alert-notifier.ts).
        "notify" => alerts::notify(app, params),
        // Rows arrived from elsewhere (Directory auto-apply, src/engine/directory/merged.ts): the Rust sync center.
        "sync.note_arrived" => {
            sync::note_arrived(params.get("count").and_then(serde_json::Value::as_u64).unwrap_or(0) as usize);
            Ok(serde_json::Value::Null)
        }
        c if c.starts_with("models.") => models::handle(c, params, &|event| emit(event)),
        // Common Crawl's rank file, read in place by the window's enrichment (src/window/shims/cc-ranks.ts).
        "ranks.read" => background::ranks_read(params),
        // Local compute (compute.rs): capability, idle detection and the may-work-now rule.
        c if compute::handles(c) => compute::handle(c, params),
        // The Directory (stage 2): DuckDB, import readers, clean-up rules and the search index (directory/).
        c if climbos_directory::handles(c) => climbos_directory::handle(c, params, &emit),
        other => Err(format!("The app doesn't know {other:?}.")),
    }
}

/// Brings the climbOS window forward (a second launch, see single-instance below).
fn show_main_window(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
    }
}

#[tauri::command]
fn engine_send(app: AppHandle, webview: tauri::Webview, line: String) -> Result<(), String> {
    if !launch_page(&webview) {
        return Err("Not allowed here.".into());
    }
    // The launch screen's own requests: answered by the Rust runtime when it runs (runtime/launch.rs).
    if runtime::launch::try_answer_line(&app, &line) {
        return Ok(());
    }
    let state = app.state::<Engine>();
    let mut guard = state.running.lock().unwrap();
    let running = guard.as_mut().ok_or("The engine isn't running")?;
    writeln!(running.stdin, "{line}").map_err(|e| e.to_string())?;
    running.stdin.flush().map_err(|e| e.to_string())
}

#[tauri::command]
fn engine_restart(app: AppHandle, webview: tauri::Webview) -> Result<(), String> {
    if !launch_page(&webview) {
        return Err("Not allowed here.".into());
    }
    // The Rust runtime couldn't start: try it again (its launch steps follow on the "engine" channel).
    let _ = runtime::retry(&app);
    stop_engine(&app);
    start_engine(&app)
}

/// Whether the Node engine is running (the Rust runtime serves the interface's bundle itself when it isn't).
pub(crate) fn engine_running(app: &AppHandle) -> bool {
    app.state::<Engine>().running.lock().map(|g| g.is_some()).unwrap_or(false)
}

pub fn run() {
    perf::started();
    // Panics and reported problems go to error tracking (only in builds with a DSN baked in).
    error_tracking::start();
    let mut builder = tauri::Builder::default();
    // One running copy per data folder: launching climbOS again brings the open window forward instead of starting
    // a second engine on the same database. Registered first, as the plugin requires. A scratch data folder
    // (CLIMBOS_DATA_DIR, release launch checks and development) runs as its own copy beside the installed app.
    if std::env::var_os("CLIMBOS_DATA_DIR").is_none_or(|d| d.is_empty()) {
        builder = builder.plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| show_main_window(app)));
    }
    builder
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_http::init())
        // Start at login: off until someone turns it on (nothing here enables it). macOS uses a LaunchAgent;
        // Windows a Run registry entry (the launcher argument is ignored there).
        .plugin(tauri_plugin_autostart::init(tauri_plugin_autostart::MacosLauncher::LaunchAgent, None))
        // Updates (updates.rs, stage 5): driven from Rust only; no window has an updater permission.
        .plugin(tauri_plugin_updater::Builder::new().build())
        // PGlite's files on demand for the background window (pgfs.rs, stage 5).
        .register_asynchronous_uri_scheme_protocol(pgfs::SCHEME, pgfs::protocol)
        // The interface without a local web server: the desktop bundle and its data calls (app_scheme.rs, stage 5).
        .register_asynchronous_uri_scheme_protocol(app_scheme::SCHEME, app_scheme::protocol)
        .manage(Engine::default())
        // desktop: marks the interface before its first paint and lists what the app offers (desktop/bridge.rs).
        .plugin(desktop::plugin(env!("CARGO_PKG_VERSION")))
        // Signed out: whatever page the web app loads next, the window goes back to the sign-in screen.
        .on_page_load(|webview, payload| {
            if payload.event() == tauri::webview::PageLoadEvent::Finished && webview.label() == "main" {
                perf::page_loaded(webview, payload.url());
                app_feel::mark_page(webview);
                go_to_launch_page(webview);
            }
            // desktop: the window's state on <html>, the menus' state, the menu bar icon.
            if payload.event() == tauri::webview::PageLoadEvent::Finished && desktop::bridge::WINDOWS.contains(&webview.label()) {
                desktop::page_loaded(webview);
            }
        })
        // desktop: focus, full screen and the quick-add panel losing focus.
        .on_window_event(desktop::window_event)
        .invoke_handler(tauri::generate_handler![
            engine_send,
            engine_restart,
            // desktop: the interface's one bridge to the app (desktop/bridge.rs).
            desktop::desktop_call,
            // The background window's commands (background.rs, stage 3); each checks it's called from that window.
            background::bg_config,
            background::bg_log,
            background::pgfs_load,
            background::pgfs_apply,
            background::pgfs_backup,
            background::data_file_read,
            background::data_file_write,
            background::data_file_remove,
            background::storage_put,
            background::storage_get,
            background::storage_list,
            background::storage_remove,
            background::migrations,
            background::http_reply,
            background::loopback_start,
            background::loopback_stop,
            background::lan_listen,
            background::lan_stop,
            background::bg_mdns,
            background::bridge_reply,
            background::bridge_event,
            background::bg_window_event,
            background::data_request,
            background::data_reply,
            background::data_check_report,
            // DNS and pinned HTTP for the window's worker tasks (net.rs, stage 5).
            net::net_dns,
            net::net_fetch_pinned,
            net_tls::net_tls_peer,
            mail::mail_smtp,
            mail::mail_imap,
            // The page reader, the local models and DuckDB for the window's tasks (background.rs bg_shell, stage 5).
            background::bg_shell,
            background::bg_db_closed,
            // The database service for the background window (db/, native PostgreSQL).
            db::db_status,
            db::db_query_as,
            db::db_exec,
            db::db_tx_begin,
            db::db_tx_query,
            db::db_tx_exec,
            db::db_tx_commit,
            db::db_tx_rollback,
            db::db_listen,
            // The worker environment the window hands over to the Rust job kinds (tasks/, native-jobs).
            tasks::tasks_set_env,
            // Team sync, sign-in and the launch steps in Rust (runtime/, native-sync): the background window's line in.
            runtime::commands::rt_call,
        ])
        .setup(|app| {
            // The window's first page; if the webview can't say yet, the dev server's or the bundled page's address.
            let reported = app.get_webview_window("main").and_then(|w| w.url().ok());
            let _ = LAUNCH_URL.set(launch_url(reported, app.config().build.dev_url.clone(), tauri::is_dev()));
            // The release web view: not inspectable, no pinch-zoom, no back-swipe (climbOS Dev stays inspectable).
            app_feel::install(app.handle());
            // The hidden background window (stage 3), when CLIMBOS_RUNTIME=window or a PGlite benchmark asks for it.
            let data = match std::env::var_os("CLIMBOS_DATA_DIR") {
                Some(dir) if !dir.is_empty() => Some(PathBuf::from(dir)),
                _ => app.path().app_data_dir().ok(),
            };
            // One climbOS per data folder (datalock.rs): before anything opens the database. A second copy says
            // which app has the folder open and quits without starting an engine.
            if let Some(data) = &data {
                match datalock::hold(data) {
                    Ok(()) => {}
                    Err(datalock::LockError::Held(holder)) => {
                        use tauri_plugin_dialog::{DialogExt, MessageDialogKind};
                        eprintln!("Data folder {} is in use by another climbOS ({holder:?})", data.display());
                        if let Some(w) = app.get_webview_window("main") {
                            let _ = w.hide();
                        }
                        let handle = app.handle().clone();
                        app.dialog()
                            .message(datalock::message(&holder))
                            .title("climbOS is already open")
                            .kind(MessageDialogKind::Warning)
                            .show(move |_| handle.exit(0));
                        return Ok(());
                    }
                    // A lock that can't be taken at all (permissions, disk): say so, but don't stop climbOS opening.
                    Err(datalock::LockError::Io(e)) => eprintln!("Data folder lock: {e}"),
                }
            }
            if let Some(data) = &data {
                logfile::install(data, &app.package_info().version.to_string());
            }
            // The Rust gateway's data folder (keys, sign-in key, storage); native-gateway.
            if let Some(data) = data.clone() {
                gateway::install(data);
            }
            // The API in Rust (api/): its router, endpoints and job kinds, before any window asks.
            if let Some(data) = data.clone() {
                api::install(app.handle(), data);
            }
            // The Rust tasks' page reader for pages scripts build (tasks/pages.rs, through page_reader.rs).
            tasks::pages::set_page_reader(std::sync::Arc::new(tasks::pages::AppPageReader::new(app.handle().clone())));
            // The desktop bundle's place, so climbos:// serves it without waiting for the engine (app_scheme.rs).
            app_scheme::install(app.handle());
            if let Some(data) = data.clone() {
                if let Err(e) = background::install(app.handle(), data) {
                    eprintln!("{e}");
                }
            }
            // Clicking an alert's notification opens its page.
            alerts::install(app.handle());
            // Local compute: the idle monitor's start/stop events go to the engine as shell events (compute.rs).
            let handle = app.handle().clone();
            compute::set_emitter(std::sync::Arc::new(move |event| {
                // Someone touched the Mac: a boosted heavy job drops back to everyday limits at once (native_models.rs).
                if event.get("kind").and_then(serde_json::Value::as_str) == Some("stop") {
                    native_models::input();
                }
                shell_event(&handle, event)
            }));
            // desktop: the menu bar from data, the window chrome, the menu bar icon and Quick Add. Before updates::install,
            // which finds its two items in this menu.
            desktop::install(app.handle(), updates::beta());
            if let Err(e) = updates::install(app.handle()) {
                eprintln!("Updates: {e}");
            }
            // After the menu is set (desktop::install, or updates::install's default menu).
            if let Err(e) = install_quit_item(app.handle()) {
                eprintln!("Quit menu item: {e}");
            }
            // SIGTERM and SIGINT quit through the same clean path as ⌘Q, so PostgreSQL stops with climbOS (postgres.rs).
            let handle = app.handle().clone();
            postgres::on_terminate(move || quit_cleanly(&handle, None));
            perf::mark("setup");
            // Native PostgreSQL starts first (postgres.rs); the engine starts once it's ready (or climbOS stays on
            // PGlite), so it gets the socket's address.
            let start = |app: &AppHandle| {
                // The Rust job runner, on native PostgreSQL only (api/jobs.rs); nothing to do without Rust kinds.
                api::jobs::start_app_runner();
                // On native PostgreSQL the models manager, smart search and alerts run here (native_models.rs), and
                // the engine is told to leave them alone.
                let data = match std::env::var_os("CLIMBOS_DATA_DIR") {
                    Some(dir) if !dir.is_empty() => Some(PathBuf::from(dir)),
                    _ => app.path().app_data_dir().ok(),
                };
                if let Some(data) = data {
                    native_models::start(app, data);
                }
                if let Err(e) = start_engine(app) {
                    eprintln!("{e}");
                }
            };
            match data {
                Some(data) => {
                    // Team sync and sign-in in Rust (runtime/, native-sync) once native PostgreSQL is ready.
                    let runtime_data = data.clone();
                    let start = move |app: &AppHandle| {
                        runtime::install(app, runtime_data);
                        start(app);
                    };
                    postgres::install(app.handle(), data, start)
                }
                None => start(app.handle()),
            }
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("climbOS couldn't start")
        .run(|app, event| {
            // Quitting: hold the exit while the engine stops and the window closes the database cleanly (otherwise
            // every launch replays the log since the last checkpoint and loses the table statistics), then exit
            // (or restart, for an update) for real. Off the main thread: the window's answer arrives there.
            if let RunEvent::ExitRequested { code, api, .. } = &event {
                if !QUITTING.load(std::sync::atomic::Ordering::SeqCst) {
                    api.prevent_exit();
                    quit_cleanly(app, *code);
                }
                return;
            }
            if let RunEvent::Exit = event {
                stop_engine(app);
                runtime::shutdown();
                api::jobs::stop_app_runner(Duration::from_secs(5));
                postgres::shutdown(Duration::from_secs(10));
                compute::shutdown();
                models::unload_all();
                // Reports still queued go out before the app exits (at most 2 s).
                error_tracking::flush(Duration::from_secs(2));
                // A downloaded update the person chose to take "Later" goes in now, after everything has stopped.
                if let Err(e) = updates::install_ready(app) {
                    eprintln!("Updates: couldn't install the downloaded update: {e}");
                }
            }
        });
}

#[cfg(test)]
mod tests {
    use super::*;

    fn url(s: &str) -> Url {
        Url::parse(s).unwrap()
    }

    #[test]
    fn pick_requests_ask_for_a_file_or_a_folder() {
        let file = pick_file_request(r#"{"event":"pick_file","requestId":"a1","title":"Choose","extensions":["csv"]}"#).unwrap();
        assert_eq!(file, ("a1".to_string(), "Choose".to_string(), vec!["csv".to_string()], false));
        let folder = pick_file_request(r#"{"event":"pick_file","requestId":"b2","folder":true}"#).unwrap();
        assert_eq!(folder, ("b2".to_string(), "Choose a folder".to_string(), vec![], true));
        assert!(pick_file_request(r#"{"event":"ready"}"#).is_none());
    }

    #[test]
    fn launch_page_is_the_reported_app_page_or_the_bundled_one() {
        let bundled = if cfg!(windows) { "http://tauri.localhost/" } else { "tauri://localhost" };
        assert_eq!(launch_url(Some(url("tauri://localhost")), None, false), url("tauri://localhost"));
        assert_eq!(launch_url(Some(url("about:blank")), None, false), url(bundled));
        assert_eq!(launch_url(None, Some(url("http://127.0.0.1:1420")), false), url(bundled));
        assert_eq!(launch_url(None, Some(url("http://127.0.0.1:1420")), true), url("http://127.0.0.1:1420"));
    }

    #[test]
    fn signed_out_windows_leave_the_web_app_for_the_launch_page() {
        let launch = url("tauri://localhost");
        // Signed out: the interface (climbos:// or, with the Node engine, 127.0.0.1), its Sign out page or anything
        // unknown goes back.
        assert!(needs_launch_page(Some(&url("climbos://localhost/app/acme")), &launch, true));
        assert!(needs_launch_page(Some(&url("climbos://localhost/__climbos/signed-out")), &launch, true));
        assert!(needs_launch_page(Some(&url("http://127.0.0.1:52011/app/acme")), &launch, true));
        assert!(needs_launch_page(Some(&url("http://127.0.0.1:52011/__climbos/signed-out")), &launch, true));
        assert!(needs_launch_page(None, &launch, true));
        // Already on the launch page: no reload (it follows the engine's launch steps itself).
        assert!(!needs_launch_page(Some(&url("tauri://localhost/index.html")), &launch, true));
        // Signed in: the interface stays.
        assert!(!needs_launch_page(Some(&url("climbos://localhost/app/acme")), &launch, false));
        assert!(!needs_launch_page(Some(&url("http://127.0.0.1:52011/app/acme")), &launch, false));
    }
}
