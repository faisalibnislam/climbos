//! Quick Add from any app (docs/native-rust-plan.md section 5, item 7b), after Folevi for Mac's QuickAddPanel.swift: a
//! global shortcut (⌥⇧Space unless someone picks another in Settings › Your profile) shows a small floating panel
//! with the interface's `/quick-add` page: add a company or a person, add a note to a company, or search. It uses the
//! app's own actions as the person signed in.
//!
//! The panel's web view is made the first time it opens and let go a minute after it closes (unless something is
//! still typed in it), so it costs nothing while unused. It floats over every Space and full-screen app and gives the
//! keyboard back to the app that was in front when it closes.

use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Mutex;
use std::thread;
use std::time::Duration;

use serde_json::{json, Value};
use tauri::{AppHandle, Manager, WebviewUrl, WebviewWindowBuilder};

use super::bridge::{self, BridgeError};
use super::{chrome, menu, native, tokens};

pub const LABEL: &str = "quick-add";
const SHORTCUT_KEY: &str = "climbos.quickAddShortcut";
/// How long a closed panel's page is kept for a quick reopen.
const RELEASE_AFTER: Duration = Duration::from_secs(60);

/// The shortcut in use (an accelerator, "" for none) and why the chosen one couldn't be used.
static SHORTCUT: Mutex<(String, Option<String>)> = Mutex::new((String::new(), None));
/// The workspace the main window shows (Menu.setState): Quick Add adds there.
static WORKSPACE: Mutex<Option<String>> = Mutex::new(None);
/// Each close counts; a release waits for its own close to be the last.
static CLOSES: AtomicU64 = AtomicU64::new(0);
static KEEP: AtomicBool = AtomicBool::new(false);
static PAUSED: AtomicBool = AtomicBool::new(false);

pub fn set_workspace(slug: Option<String>) {
    if slug.is_some() {
        *WORKSPACE.lock().unwrap_or_else(|e| e.into_inner()) = slug;
    }
}

#[cfg(target_os = "macos")]
mod saved {
    use objc2_foundation::{NSString, NSUserDefaults};
    pub fn get(key: &str) -> Option<String> {
        NSUserDefaults::standardUserDefaults().stringForKey(&NSString::from_str(key)).map(|s| s.to_string())
    }
    pub fn set(key: &str, value: &str) {
        // SAFETY: a plain NSString value for a string key.
        unsafe { NSUserDefaults::standardUserDefaults().setObject_forKey(Some(&NSString::from_str(value)), &NSString::from_str(key)) }
    }
}

#[cfg(not(target_os = "macos"))]
mod saved {
    pub fn get(_key: &str) -> Option<String> {
        None
    }
    pub fn set(_key: &str, _value: &str) {}
}

extern "C" fn pressed() {
    if let Some(app) = super::app() {
        toggle(app);
    }
}

/// Registers `accelerator` ("" turns the shortcut off) and shows it in File › Quick Add.
fn register(app: &AppHandle, accelerator: &str) -> Option<String> {
    let parsed = if accelerator.is_empty() { None } else { chrome::parse_shortcut(accelerator) };
    let error = if !accelerator.is_empty() && parsed.is_none() {
        Some("climbOS can't use that shortcut. Choose one with ⌘, ⌥ or ⌃.".to_string())
    } else {
        native::hotkey(parsed, pressed).err()
    };
    let used = if error.is_none() && !accelerator.is_empty() { Some(accelerator) } else { None };
    menu::set_quick_add_key(app, used);
    *SHORTCUT.lock().unwrap_or_else(|e| e.into_inner()) = (accelerator.to_string(), error.clone());
    error
}

pub fn install(app: &AppHandle) {
    let chosen = saved::get(SHORTCUT_KEY).unwrap_or_else(|| chrome::DEFAULT_SHORTCUT.to_string());
    match register(app, &chosen) {
        Some(e) => eprintln!("[desktop] Quick Add shortcut {chosen}: {e}"),
        None => eprintln!("[desktop] Quick Add shortcut {chosen}"),
    }
}

/// The panel's address: the interface's /quick-add page, for the workspace on screen, on the tab asked for.
pub fn panel_url(workspace: Option<&str>, mode: Option<&str>) -> String {
    let mut q = vec![];
    if let Some(ws) = workspace {
        q.push(format!("ws={ws}"));
    }
    if let Some(m) = mode {
        q.push(format!("mode={m}"));
    }
    if q.is_empty() {
        "climbos://localhost/quick-add".to_string()
    } else {
        format!("climbos://localhost/quick-add?{}", q.join("&"))
    }
}

/// Shows the panel, or hides it when it's showing.
pub fn toggle(app: &AppHandle) {
    let app = app.clone();
    // Off the main thread: making a window waits on the event loop.
    thread::spawn(move || {
        if PAUSED.load(Ordering::SeqCst) {
            return;
        }
        if app.get_webview_window(LABEL).is_some_and(|w| w.is_visible().unwrap_or(false)) {
            close(&app, KEEP.load(Ordering::SeqCst));
        } else {
            open(&app, None);
        }
    });
}

/// Opens the panel; `mode` picks its tab (company, person, note or search).
pub fn open(app: &AppHandle, mode: Option<&str>) {
    let mode = mode.filter(|m| ["company", "person", "note", "search"].contains(m));
    // Signed out, there's nowhere to add to: climbOS comes forward on its sign-in screen.
    if !super::interface_shown(app) {
        super::open_in_main(app, "");
        return;
    }
    CLOSES.fetch_add(1, Ordering::SeqCst);
    let (width, min_height, _) = tokens::QUICK_ADD;
    let window = match app.get_webview_window(LABEL) {
        Some(w) => w,
        None => {
            let ws = WORKSPACE.lock().unwrap_or_else(|e| e.into_inner()).clone();
            let Ok(url) = panel_url(ws.as_deref(), mode).parse() else { return };
            let built = WebviewWindowBuilder::new(app, LABEL, WebviewUrl::CustomProtocol(url))
                .title("Quick Add")
                .inner_size(width, 120.0_f64.max(min_height))
                .decorations(false)
                .resizable(false)
                .minimizable(false)
                .maximizable(false)
                .skip_taskbar(true)
                .always_on_top(true)
                .visible(false)
                .shadow(true)
                .build();
            match built {
                Ok(w) => {
                    native::make_panel(&w);
                    w
                }
                Err(e) => {
                    eprintln!("Quick Add: {e}");
                    return;
                }
            }
        }
    };
    let height = window.inner_size().ok().zip(window.scale_factor().ok()).map(|(s, f)| s.height as f64 / f).unwrap_or(120.0);
    native::show_panel(&window, width, height);
    super::emit(app, LABEL, "QuickAdd", "shown", json!({ "workspace": WORKSPACE.lock().unwrap_or_else(|e| e.into_inner()).clone(), "mode": mode }));
}

/// Hides the panel. Its page goes a minute later, unless `keep` (something is still typed in it).
pub fn close(app: &AppHandle, keep: bool) {
    let Some(window) = app.get_webview_window(LABEL) else { return };
    if !window.is_visible().unwrap_or(false) {
        return;
    }
    KEEP.store(keep, Ordering::SeqCst);
    native::hide_panel(&window);
    let _ = window.hide();
    let n = CLOSES.fetch_add(1, Ordering::SeqCst) + 1;
    let app = app.clone();
    thread::spawn(move || {
        thread::sleep(RELEASE_AFTER);
        if CLOSES.load(Ordering::SeqCst) != n || KEEP.load(Ordering::SeqCst) {
            return;
        }
        if let Some(w) = app.get_webview_window(LABEL) {
            if !w.is_visible().unwrap_or(true) {
                let _ = w.destroy();
            }
        }
    });
}

/// Hides the panel after a click elsewhere: what's typed in it stays (the page says whether there is any).
pub fn close_keeping_typed(app: &AppHandle) {
    close(app, KEEP.load(Ordering::SeqCst));
}

/// The panel's own calls (`QuickAdd.*`) and Settings' (`getShortcut`, `setShortcut`, `pauseShortcut`).
pub fn call(app: &AppHandle, label: &str, method: &str, o: &Value) -> Result<Value, BridgeError> {
    match method {
        "open" => {
            let mode = bridge::text(o, "mode", 20);
            let app = app.clone();
            thread::spawn(move || open(&app, Some(mode.as_str()).filter(|m| !m.is_empty())));
            Ok(json!({}))
        }
        "close" => {
            close(app, o.get("keep").and_then(Value::as_bool).unwrap_or(false));
            Ok(json!({}))
        }
        "resize" if label == LABEL => {
            let (_, min, max) = tokens::QUICK_ADD;
            let h = bridge::number(o, "height").ok_or_else(|| BridgeError::invalid("That isn't a height."))?.clamp(min, max);
            if let Some(w) = app.get_webview_window(LABEL) {
                native::size_panel(&w, h);
            }
            Ok(json!({ "height": h }))
        }
        "dirty" if label == LABEL => {
            // Something is typed in the panel: it stays when it closes (a click elsewhere, Escape).
            KEEP.store(o.get("dirty").and_then(Value::as_bool).unwrap_or(false), Ordering::SeqCst);
            Ok(json!({}))
        }
        "openInMain" => {
            let path = bridge::text(o, "path", 500);
            close(app, false);
            super::open_in_main(app, &path);
            Ok(json!({}))
        }
        "getShortcut" => {
            let (s, e) = SHORTCUT.lock().unwrap_or_else(|e| e.into_inner()).clone();
            Ok(json!({ "shortcut": s, "error": e, "default": chrome::DEFAULT_SHORTCUT }))
        }
        "setShortcut" if label == "main" => {
            let s = bridge::text(o, "shortcut", 40);
            let error = register(app, &s);
            if error.is_none() {
                saved::set(SHORTCUT_KEY, &s);
            }
            Ok(json!({ "shortcut": s, "error": error }))
        }
        "pauseShortcut" if label == "main" => {
            // While Settings records a new shortcut, the current one stays quiet.
            let paused = o.get("paused").and_then(Value::as_bool).unwrap_or(false);
            PAUSED.store(paused, Ordering::SeqCst);
            Ok(json!({ "paused": paused }))
        }
        other => Err(BridgeError::unavailable(&format!("QuickAdd.{other}"))),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_panel_opens_on_the_workspace_on_screen() {
        assert_eq!(panel_url(Some("acme"), None), "climbos://localhost/quick-add?ws=acme");
        assert_eq!(panel_url(Some("acme"), Some("note")), "climbos://localhost/quick-add?ws=acme&mode=note");
        assert_eq!(panel_url(None, None), "climbos://localhost/quick-add");
    }
}
