//! climbOS for Mac: one Rust process, native PostgreSQL and the web interface (docs/native-rust-plan.md, 1.5.00).
//!
//! The app starts PostgreSQL (postgres.rs; the one-time move from PGlite's folder is postgres_move.rs), then the
//! runtime (runtime/: team sync, sign-in, the launch steps), the job runner (api/jobs.rs, tasks/), the models manager
//! (native_models.rs) and the rest. The main window shows the launch screen (apps/mac/src/ui, on tauri://) until
//! someone is signed in, then the interface on the app's own `climbos://` scheme (app_scheme.rs): its files from the
//! bundle, `/rest`, `/auth` and `/storage` from the Rust gateway (gateway/), and every `/__climbos/…` endpoint and RPC
//! override from the Rust API (api/). The web interface draws the whole window; native code does menus, window
//! buttons, drag, the menu bar icon, panels and OS services (desktop/). No Node process and no background window.

use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::OnceLock;
use std::thread;
use std::time::Duration;

use tauri::{AppHandle, Manager, RunEvent, Url};

mod alerts;
// climbOS's API in Rust: the climbos:// endpoints, caller auth, the job runner (api/, native-api).
pub mod api;
// Keeps macOS from napping the app while work the person started runs (NSProcessInfo activity).
pub mod activity;
pub mod fd_limit;
mod app_feel;
mod app_scheme;
pub mod bgwork;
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
mod updates;
// The job kinds in Rust (native/1.5 Phase 3b-2, native-jobs): tasks/, registered with the job runner.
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
pub mod ranks_auto;
pub mod search;
// Connect Claude: the local MCP server and its `climbOS mcp` bridge (G37).
pub mod mcp;
// --- end native-models slice ---

/// The window's own page (the launch and sign-in screens), recorded at start: the window later shows the interface
/// (climbos://localhost) and comes back here when the runtime says `show_launch` (signed out).
static LAUNCH_URL: OnceLock<Url> = OnceLock::new();

/// Nobody is signed in since the last `show_launch`, until the runtime says `ready` (signed in again; the launch page
/// then opens the interface itself). While it holds, no page of the interface may stay in the window: a page load the
/// interface started itself (the Sign out form's redirect, a refresh) can overtake the shell's navigation back, so
/// every finished load is checked.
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

/// The runtime's window events: `show_launch` brings the window back to its own page, `focus` brings it to the front
/// (after a sign-in in the browser), `ready` means someone is signed in again.
pub(crate) fn window_event(app: &AppHandle, line: &str) {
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

/// Set once quitting has started (the second exit request, ours, goes through).
static QUITTING: AtomicBool = AtomicBool::new(false);
/// Set once the app's exit event runs (quit_cleanly's watchdog stands down).
static EXITING: AtomicBool = AtomicBool::new(false);

/// Runs one step of the exit and logs it when it takes over a second (a slow quit says where it was slow).
fn exit_step(name: &str, f: impl FnOnce()) {
    let t0 = std::time::Instant::now();
    f();
    let ms = t0.elapsed().as_millis();
    if ms > 1000 {
        eprintln!("[quit] {name} took {ms} ms");
    }
}

/// Quits after the job runner, team sync and PostgreSQL have stopped (a fast shutdown, so the next launch replays
/// nothing). Off the main thread. `code` RESTART_EXIT_CODE restarts instead (an update).
fn quit_cleanly(app: &AppHandle, code: Option<i32>) {
    if QUITTING.swap(true, Ordering::SeqCst) {
        return;
    }
    let app = app.clone();
    thread::spawn(move || {
        let t0 = std::time::Instant::now();
        // Background loops that read the database stop first, so none of them retries against a stopped database
        // (G47: the Directory's fold thread and the alert checks logged thousands of failures per quit).
        alert_notifier::stop_all();
        // Whatever this Mac announced on the network goes, and so does the Directory's DuckDB (and its memory).
        mdns::reset();
        climbos_directory::duck::host().exit_all();
        directory::local::LocalDirectory::stop_app_background();
        api::jobs::stop_app_runner(Duration::from_secs(5));
        // Team sync's loops and LAN server (runtime/), before the database goes.
        runtime::shutdown();
        // Native PostgreSQL: a fast shutdown once nothing uses it (postgres.rs).
        postgres::shutdown(Duration::from_secs(10));
        eprintln!("[quit] background work and the database stopped in {} ms", t0.elapsed().as_millis());
        // The exit itself must follow: if the app's exit event hasn't started 20 s from now, exit without it (the
        // database is already stopped, so nothing is lost).
        let watchdog_code = code.unwrap_or(0);
        thread::spawn(move || {
            thread::sleep(Duration::from_secs(20));
            if !EXITING.load(Ordering::SeqCst) {
                eprintln!("[quit] the app didn't exit 20 s after the database stopped: exiting now");
                std::process::exit(if watchdog_code == tauri::RESTART_EXIT_CODE { 0 } else { watchdog_code });
            }
        });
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

/// The launch page (the app's own tauri:// page, or the dev server's): only it may send launch-screen requests. The
/// interface on climbos:// is an app page too (Tauri treats every registered scheme as local), so this is checked here.
fn launch_page(webview: &tauri::Webview) -> bool {
    webview.label() == "main"
        && webview
            .url()
            .map(|u| u.scheme() == "tauri" || u.host_str() == Some("tauri.localhost") || (u.scheme() == "http" && u.host_str() == Some("127.0.0.1") && u.port() == Some(1420)))
            .unwrap_or(false)
}

/// Brings the climbOS window forward (a second launch, see single-instance below).
fn show_main_window(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
    }
}

/// The launch screen's requests (`{id, method, params}` lines: launch, launch.url, auth.google, auth.cancel, status),
/// answered by the runtime (runtime/launch.rs) on the "engine" channel. The names stay those of 1.2's Node engine, so
/// the launch screen is unchanged.
#[tauri::command]
fn engine_send(app: AppHandle, webview: tauri::Webview, line: String) -> Result<(), String> {
    if !launch_page(&webview) {
        return Err("Not allowed here.".into());
    }
    runtime::launch::answer_line(&app, &line);
    Ok(())
}

/// The launch screen's Retry: starts the runtime again if it couldn't start (its launch steps follow on "engine").
#[tauri::command]
fn engine_restart(app: AppHandle, webview: tauri::Webview) -> Result<(), String> {
    if !launch_page(&webview) {
        return Err("Not allowed here.".into());
    }
    if runtime::retry(&app) {
        Ok(())
    } else {
        Err(postgres::not_ready_message())
    }
}

/// The data folder: CLIMBOS_DATA_DIR when set (release launch checks run on a scratch folder), else the app's
/// (macOS: ~/Library/Application Support/app.climbos.climbOS; Windows: %APPDATA%\app.climbos.climbOS).
fn data_dir(app: &AppHandle) -> Option<PathBuf> {
    match std::env::var_os("CLIMBOS_DATA_DIR") {
        Some(dir) if !dir.is_empty() => Some(PathBuf::from(dir)),
        _ => app.path().app_data_dir().ok(),
    }
}

pub fn run() {
    perf::started();
    // More than macOS's 256 open files (fd_limit.rs).
    fd_limit::raise();
    // Panics and reported problems go to error tracking (only in builds with a DSN baked in).
    error_tracking::start();
    let mut builder = tauri::Builder::default();
    // One running copy per data folder: launching climbOS again brings the open window forward instead of starting
    // a second copy on the same database. Registered first, as the plugin requires. A scratch data folder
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
        // The interface without a local web server: the desktop bundle and its calls (app_scheme.rs).
        .register_asynchronous_uri_scheme_protocol(app_scheme::SCHEME, app_scheme::protocol)
        // desktop: marks the interface before its first paint and lists what the app offers (desktop/bridge.rs).
        .plugin(desktop::plugin(env!("CARGO_PKG_VERSION")))
        // Signed out: whatever page the interface loads next, the window goes back to the sign-in screen.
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
        ])
        .setup(|app| {
            // The window's first page; if the webview can't say yet, the dev server's or the bundled page's address.
            let reported = app.get_webview_window("main").and_then(|w| w.url().ok());
            let _ = LAUNCH_URL.set(launch_url(reported, app.config().build.dev_url.clone(), tauri::is_dev()));
            // The release web view: not inspectable, no pinch-zoom, no back-swipe (climbOS Dev stays inspectable).
            app_feel::install(app.handle());
            let data = data_dir(app.handle());
            // One climbOS per data folder (datalock.rs): before anything opens the database. A second copy says
            // which app has the folder open and quits.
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
                // This Mac's Background work setting (Settings › This Mac), before any background loop starts.
                bgwork::install(data);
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
            // The desktop bundle's place, so climbos:// serves it (app_scheme.rs).
            app_scheme::install(app.handle());
            // Clicking an alert's notification opens its page.
            alerts::install(app.handle());
            // Local compute: someone touched the Mac, so a boosted heavy job drops back to everyday limits at once
            // (native_models.rs).
            compute::set_emitter(std::sync::Arc::new(|event| {
                if event.get("kind").and_then(serde_json::Value::as_str) == Some("stop") {
                    native_models::input();
                }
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
            // Native PostgreSQL first (postgres.rs; the launch screen shows its steps), then, once it's ready, team sync
            // and sign-in, the job runner, and the models manager, smart search and alerts.
            match data {
                Some(data) => postgres::install(app.handle(), data.clone(), move |app: &AppHandle| {
                    runtime::install(app, data.clone());
                    api::jobs::start_app_runner();
                    // Common Crawl's link ranks: this Mac's own copy, fetched on its idle time (ranks_auto.rs).
                    ranks_auto::start(data.clone());
                    // Connect Claude: the local MCP server on 127.0.0.1 (mcp/server.rs).
                    mcp::server::start(data.clone());
                    native_models::start(app, data);
                }),
                None => eprintln!("climbOS has no data folder."),
            }
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("climbOS couldn't start")
        .run(|app, event| {
            // Quitting: hold the exit while the job runner, sync and PostgreSQL stop, then exit (or restart, for an
            // update) for real. Off the main thread.
            if let RunEvent::ExitRequested { code, api, .. } = &event {
                if !QUITTING.load(Ordering::SeqCst) {
                    api.prevent_exit();
                    quit_cleanly(app, *code);
                }
                return;
            }
            if let RunEvent::Exit = event {
                EXITING.store(true, Ordering::SeqCst);
                exit_step("stopping the Directory's background work", directory::local::LocalDirectory::stop_app_background);
                exit_step("stopping alert checks", alert_notifier::stop_all);
                exit_step("stopping team sync", runtime::shutdown);
                exit_step("stopping the job runner", || api::jobs::stop_app_runner(Duration::from_secs(5)));
                exit_step("stopping the database", || {
                    postgres::shutdown(Duration::from_secs(10));
                });
                exit_step("stopping shared work", compute::shutdown);
                exit_step("unloading models", models::unload_all);
                // Reports still queued go out before the app exits (at most 2 s).
                exit_step("sending error reports", || error_tracking::flush(Duration::from_secs(2)));
                // A downloaded update the person chose to take "Later" goes in now, after everything has stopped.
                if let Err(e) = updates::install_ready(app) {
                    eprintln!("Updates: couldn't install the downloaded update: {e}");
                }
                eprintln!("[quit] done");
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
