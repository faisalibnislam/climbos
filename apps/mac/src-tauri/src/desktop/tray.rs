//! The menu bar icon (docs/native-rust-plan.md section 5, item 7a), after Folevi for Mac's StatusItem.swift: climbOS's
//! mountain, with a small badge while it syncs, is paused, needs someone or is offline. Its menu says the sync state in
//! words and offers Open climbOS, Quick Add, Sync Now, Pause or Resume Sync, and Quit (the app's own clean Quit).
//!
//! The state comes from the engine's sync status (`GET /__climbos/sync/status`, the sync center's own source), read
//! every 30 s while someone is signed in, and from the page whenever its sync center has a newer one (`Tray.setSync`).
//! Sync Now and Pause use the sync center's own endpoints, so they work with the window closed.

use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;
use std::thread;
use std::time::{Duration, Instant};

use serde_json::{json, Value};
use tauri::image::Image;
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{TrayIcon, TrayIconBuilder};
use tauri::{AppHandle, Manager, Wry};

use super::{native, quick_add};

const ID: &str = "climbos";
const POLL: Duration = Duration::from_secs(30);

/// What the icon and its menu show.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Summary {
    /// synced, syncing, waiting, failed, offline, paused, local or signed-out.
    pub state: String,
    /// The first line of the menu.
    pub line: String,
    pub paused: bool,
}

/// The sync center's status in a line a person reads (pure, tested below).
pub fn summarize(status: &Value) -> Summary {
    let state = status.get("state").and_then(Value::as_str).unwrap_or("local").to_string();
    let count = |path: &str| status.pointer(path).and_then(Value::as_u64).unwrap_or(0);
    let plural = |n: u64, one: &str, many: &str| format!("{n} {}", if n == 1 { one } else { many });
    let line = match state.as_str() {
        "synced" => "Up to date".to_string(),
        "syncing" => "Syncing…".to_string(),
        "waiting" => format!("{} waiting to send", plural(count("/send/total"), "change", "changes")),
        "failed" => format!("{} couldn't sync: open climbOS", plural(count("/failed/total").max(1), "change", "changes")),
        "offline" => "Offline: changes wait on this Mac".to_string(),
        "paused" => "Sync is paused".to_string(),
        _ => "Only on this Mac".to_string(),
    };
    let paused = state == "paused" || status.get("paused").is_some_and(|p| !p.is_null() && p != &json!(false));
    Summary { state, line, paused }
}

fn signed_out() -> Summary {
    Summary { state: "signed-out".into(), line: "Not signed in".into(), paused: false }
}

struct Tray {
    icon: TrayIcon<Wry>,
    status: MenuItem<Wry>,
    pause: MenuItem<Wry>,
    sync_now: MenuItem<Wry>,
    shown: Mutex<Option<Summary>>,
}

static LAST_PAGE_REPORT: Mutex<Option<Instant>> = Mutex::new(None);
static REFRESH: AtomicU64 = AtomicU64::new(0);

fn icon_for(state: &str) -> Option<Image<'static>> {
    let (rgba, px) = native::tray_icon(state, 18.0)?;
    Some(Image::new_owned(rgba, px, px))
}

pub fn install(app: &AppHandle) -> tauri::Result<()> {
    let status = MenuItem::with_id(app, "tray.status", "Not signed in", false, None::<&str>)?;
    let open = MenuItem::with_id(app, "tray.open", "Open climbOS", true, None::<&str>)?;
    let add = MenuItem::with_id(app, "tray.quick-add", "Quick Add…", true, None::<&str>)?;
    let sync_now = MenuItem::with_id(app, "tray.sync-now", "Sync Now", false, None::<&str>)?;
    let pause = MenuItem::with_id(app, "tray.pause", "Pause Sync for 1 Hour", false, None::<&str>)?;
    let quit = MenuItem::with_id(app, "tray.quit", "Quit climbOS", true, None::<&str>)?;
    let sep = || PredefinedMenuItem::separator(app);
    let menu = Menu::with_items(app, &[&status, &sep()?, &open, &add, &sep()?, &sync_now, &pause, &sep()?, &quit])?;
    let mut builder = TrayIconBuilder::with_id(ID).menu(&menu).show_menu_on_left_click(true).tooltip("climbOS").icon_as_template(true);
    if let Some(icon) = icon_for("synced") {
        builder = builder.icon(icon);
    } else if let Some(icon) = app.default_window_icon() {
        builder = builder.icon(icon.clone());
    }
    let icon = builder
        .on_menu_event(|app, event| match event.id().as_ref() {
            "tray.open" => super::open_in_main(app, ""),
            "tray.quick-add" => quick_add::toggle(app),
            "tray.sync-now" => act(app, "/__climbos/sync/now", json!({})),
            "tray.pause" => {
                let paused = app.try_state::<Tray>().and_then(|t| t.shown.lock().ok().and_then(|s| s.clone())).is_some_and(|s| s.paused);
                if paused {
                    act(app, "/__climbos/sync/resume", json!({}));
                } else {
                    act(app, "/__climbos/sync/pause", json!({ "for": "1h" }));
                }
            }
            "tray.quit" => crate::quit_cleanly(app, None),
            _ => {}
        })
        .build(app)?;
    eprintln!("[desktop] menu bar icon {} ({})", icon.id().as_ref(), if icon_for("synced").is_some() { "drawn" } else { "fallback image" });
    if !app.manage(Tray { icon, status, pause, sync_now, shown: Mutex::new(None) }) {
        eprintln!("[desktop] menu bar icon was already there");
    }
    let handle = app.clone();
    thread::Builder::new().name("menu bar icon".into()).spawn(move || poll(handle)).map_err(|e| tauri::Error::Anyhow(e.into()))?;
    Ok(())
}

/// Shows `s` (only what changed).
fn show(app: &AppHandle, s: Summary) {
    let Some(tray) = app.try_state::<Tray>() else { return };
    let mut shown = tray.shown.lock().unwrap_or_else(|e| e.into_inner());
    if shown.as_ref() == Some(&s) {
        return;
    }
    if shown.as_ref().map(|p| p.state.as_str()) != Some(s.state.as_str()) {
        let icon_state = if s.state == "signed-out" { "synced" } else { s.state.as_str() };
        if let Some(icon) = icon_for(icon_state) {
            let _ = tray.icon.set_icon(Some(icon));
            let _ = tray.icon.set_icon_as_template(true);
        }
    }
    let _ = tray.icon.set_tooltip(Some(format!("climbOS: {}", s.line)));
    let _ = tray.status.set_text(&s.line);
    let on = s.state != "signed-out" && s.state != "local";
    let _ = tray.sync_now.set_enabled(on && !s.paused);
    let _ = tray.pause.set_enabled(on);
    let _ = tray.pause.set_text(if s.paused { "Resume Sync" } else { "Pause Sync for 1 Hour" });
    *shown = Some(s);
}

/// The page's sync center has a newer status (it polls fast while open).
pub fn set_from_page(app: &AppHandle, status: &Value) {
    *LAST_PAGE_REPORT.lock().unwrap_or_else(|e| e.into_inner()) = Some(Instant::now());
    show(app, summarize(status));
}

/// Asks the engine again soon (after a sign-in or sign-out).
pub fn refresh_soon(_app: &AppHandle) {
    REFRESH.fetch_add(1, Ordering::Relaxed);
}

fn read(app: &AppHandle) -> Summary {
    if !super::interface_shown(app) {
        return signed_out();
    }
    match crate::app_scheme::internal(app, "GET", "/__climbos/sync/status", Vec::new()) {
        Ok((200, body)) => serde_json::from_slice::<Value>(&body).map(|v| summarize(&v)).unwrap_or_else(|_| signed_out()),
        _ => Summary { state: "local".into(), line: "Sync status unavailable".into(), paused: false },
    }
}

fn poll(app: AppHandle) {
    let mut seen = u64::MAX;
    let mut last = Instant::now() - POLL;
    loop {
        thread::sleep(Duration::from_secs(2));
        let asked = REFRESH.load(Ordering::Relaxed);
        if asked == seen && last.elapsed() < POLL {
            continue;
        }
        seen = asked;
        last = Instant::now();
        // The page reported in the last poll period: it's newer than what the engine would say now.
        let fresh = LAST_PAGE_REPORT.lock().unwrap_or_else(|e| e.into_inner()).is_some_and(|t| t.elapsed() < POLL);
        if !fresh || !super::interface_shown(&app) {
            show(&app, read(&app));
        }
    }
}

/// Runs one of the sync center's actions, then shows the new state.
fn act(app: &AppHandle, path: &'static str, body: Value) {
    let app = app.clone();
    thread::spawn(move || {
        if let Err(e) = crate::app_scheme::internal(&app, "POST", path, body.to_string().into_bytes()) {
            eprintln!("Menu bar icon: {path}: {e}");
        }
        *LAST_PAGE_REPORT.lock().unwrap_or_else(|e| e.into_inner()) = None;
        show(&app, read(&app));
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn states_read_as_words() {
        assert_eq!(summarize(&json!({ "state": "synced" })).line, "Up to date");
        assert_eq!(summarize(&json!({ "state": "waiting", "send": { "total": 3 } })).line, "3 changes waiting to send");
        assert_eq!(summarize(&json!({ "state": "waiting", "send": { "total": 1 } })).line, "1 change waiting to send");
        assert_eq!(summarize(&json!({ "state": "failed", "failed": { "total": 2 } })).line, "2 changes couldn't sync: open climbOS");
        let paused = summarize(&json!({ "state": "paused", "paused": { "until": null, "by": "you" } }));
        assert!(paused.paused);
        assert_eq!(paused.line, "Sync is paused");
        assert!(!summarize(&json!({ "state": "synced", "paused": null })).paused);
        assert_eq!(summarize(&json!({})).state, "local");
    }
}
