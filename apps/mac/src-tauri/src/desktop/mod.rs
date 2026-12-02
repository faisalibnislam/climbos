//! climbOS for Mac's interface track (docs/native-rust-plan.md section 5): what the app does around the React
//! interface, after Folevi for Mac. The interface draws the whole window; this module does only what a web page can't:
//!
//! - [`bridge`]: the one contract between the page and the app (`{plugin, method, options}`, promise replies, events);
//! - [`chrome`]: the window buttons, drag areas, the window's state on `<html>` and the page-owned theme;
//! - [`menu`]: the menu bar from data, enabled and ticked by the page;
//! - [`tray`]: the menu bar icon with the sync state;
//! - [`quick_add`]: the quick-add panel on a global shortcut;
//! - [`share`]: Share and dragging exports out as files;
//! - notification actions live in `alerts.rs`, which this module reaches through [`notify_action`].
//!
//! lib.rs calls [`plugin`], [`install`], [`page_loaded`], [`window_event`] and the `desktop_call` command.

pub mod bridge;
pub mod chrome;
pub mod menu;
mod native;
pub mod quick_add;
pub mod share;
pub mod tokens;
pub mod tray;

use std::sync::{LazyLock, OnceLock};

use serde_json::{json, Value};
use tauri::plugin::TauriPlugin;
use tauri::{AppHandle, Manager, Runtime, Url, WebviewWindow, WindowEvent, Wry};

use bridge::{BridgeError, Bodies, Call, Caller};

static BODIES: LazyLock<Bodies> = LazyLock::new(Bodies::default);
static APP: OnceLock<AppHandle> = OnceLock::new();

pub(crate) fn app() -> Option<&'static AppHandle> {
    APP.get()
}

/// The script that marks the interface before its first paint and lists what the app offers (bridge.rs).
pub fn plugin<R: Runtime>(version: &str) -> TauriPlugin<R> {
    tauri::plugin::Builder::new("climbos-desktop").js_init_script(bridge::init_script(version)).build()
}

/// Whether the main window shows the interface (someone is signed in), not the launch or sign-in screen.
pub fn interface_shown(app: &AppHandle) -> bool {
    app.get_webview_window("main").and_then(|w| w.url().ok()).is_some_and(|u| u.scheme() == "climbos")
}

/// Sets everything up. From `setup`, on the main thread, before updates.rs adds its menu items.
pub fn install(app: &AppHandle, beta_updates: bool) {
    let _ = APP.set(app.clone());
    let dev = crate::app_feel::is_dev_app(&app.config().identifier, tauri::is_dev());
    if let Err(e) = menu::install(app, dev, beta_updates) {
        eprintln!("Menu bar: {e}");
    }
    app.on_menu_event(|app, event| menu_event(app, event.id().as_ref()));
    if let Some(main) = app.get_webview_window("main") {
        chrome::default_buttons(&main);
    }
    if let Err(e) = tray::install(app) {
        eprintln!("Menu bar icon: {e}");
    }
    quick_add::install(app);
    share::install();
}

/// After each page load in an app window.
pub fn page_loaded(webview: &tauri::Webview) {
    let Some(w) = webview.app_handle().get_webview_window(webview.label()) else { return };
    chrome::mark(&w);
    if w.label() == "main" {
        let app = webview.app_handle();
        // A page without the interface (launch, sign-in) has no spot or drag areas of its own: the defaults.
        if !interface_shown(app) {
            native::set_regions(&w, &[], &[]);
            chrome::default_buttons(&w);
        }
        menu::apply(app, None, interface_shown(app));
        tray::refresh_soon(app);
    }
}

/// Window events: the page hears about focus and full screen; the quick-add panel goes away when it loses focus.
pub fn window_event(window: &tauri::Window, event: &WindowEvent) {
    let Some(w) = window.app_handle().get_webview_window(window.label()) else { return };
    match event {
        WindowEvent::Focused(focused) => {
            chrome::mark(&w);
            if !focused && w.label() == quick_add::LABEL {
                quick_add::close_keeping_typed(window.app_handle());
            }
        }
        WindowEvent::Resized(_) => chrome::mark(&w),
        WindowEvent::Destroyed => native::forget(&w),
        _ => {}
    }
}

/// Sends an event to a window's page (`plugin`, `event`, `data`), through its client's `__climbosDesktopEmit`.
pub fn emit(app: &AppHandle, label: &str, plugin: &str, event: &str, data: Value) {
    if let Some(w) = app.get_webview_window(label) {
        let _ = w.eval(bridge::emit_script(plugin, event, &data));
    }
}

/// A path inside the app (`/app/...`), never another site.
pub fn safe_path(path: &str) -> bool {
    crate::alerts::safe_link(path)
}

/// Opens `path` in the main window (when it shows the interface) and brings it forward.
pub fn open_in_main(app: &AppHandle, path: &str) {
    let Some(main) = app.get_webview_window("main") else { return };
    if safe_path(path) && interface_shown(app) {
        if let Ok(url) = Url::parse(&format!("climbos://localhost{path}")) {
            let _ = main.navigate(url);
        }
    }
    let _ = main.unminimize();
    let _ = main.show();
    let _ = main.set_focus();
}

fn menu_event(app: &AppHandle, id: &str) {
    let Some(item) = menu::find(id) else { return };
    match item.action {
        menu::Action::Page(command) => {
            // A command for the interface: the main window comes forward first (the Go menu from another window).
            if let Some(main) = app.get_webview_window("main") {
                let _ = main.unminimize();
                let _ = main.show();
                let _ = main.set_focus();
            }
            emit(app, "main", "Menu", "command", json!({ "id": command }));
        }
        menu::Action::App(action) => match action {
            "file.quick-add" => quick_add::toggle(app),
            "file.print" => {
                if let Some(main) = app.get_webview_window("main") {
                    let _ = main.print();
                }
            }
            "help.website" => {
                use tauri_plugin_opener::OpenerExt;
                let _ = app.opener().open_url("https://climbos.app", None::<&str>);
            }
            "debug.reload" => {
                if let Some(main) = app.get_webview_window("main") {
                    let _ = main.eval("location.reload()");
                }
            }
            "debug.data-folder" => {
                use tauri_plugin_opener::OpenerExt;
                if let Ok(dir) = app.path().app_data_dir() {
                    let _ = app.opener().reveal_item_in_dir(dir);
                }
            }
            // Check for Updates, Get Beta Updates (updates.rs) and Quit (lib.rs) have their own handlers.
            _ => {}
        },
        menu::Action::System(_) => {}
    }
}

// ── The bridge ───────────────────────────────────────────────────────────────────────────────────────────────────

/// `/__climbos/bridge/<id>` on the climbos:// scheme (app_scheme.rs): large options in, large answers out.
pub fn scheme_body(method: &str, path: &str, body: &[u8]) -> (u16, Vec<u8>) {
    bridge::scheme(&BODIES, method, path, body)
}

/// The page's calls: `{plugin, method, options}` or `{plugin, method, bodyId}`. Always answers with an envelope.
#[tauri::command]
pub async fn desktop_call(app: AppHandle, webview: tauri::Webview, request: tauri::ipc::Request<'_>) -> Result<Value, String> {
    let url = webview.url().ok();
    let origin = request.headers().get("origin").and_then(|o| o.to_str().ok()).map(str::to_string);
    let caller = Caller { label: webview.label(), scheme: url.as_ref().map_or("", |u| u.scheme()), host: url.as_ref().and_then(|u| u.host_str()), origin: origin.as_deref() };
    let body = match request.body() {
        tauri::ipc::InvokeBody::Json(v) => v.clone(),
        tauri::ipc::InvokeBody::Raw(raw) => serde_json::from_slice(raw).unwrap_or(Value::Null),
    };
    let call = match bridge::accept(&caller, &body, &BODIES) {
        Ok(c) => c,
        Err(refusal) => return Ok(bridge::envelope(Err(refusal.error()), &BODIES)),
    };
    let label = webview.label().to_string();
    // Off the async runtime's threads: some calls wait on the engine or the background window.
    let out = tauri::async_runtime::spawn_blocking(move || route(&app, &label, call)).await.unwrap_or_else(|e| Err(BridgeError::io(e.to_string())));
    Ok(bridge::envelope(out, &BODIES))
}

fn window_of(app: &AppHandle, label: &str) -> Result<WebviewWindow<Wry>, BridgeError> {
    app.get_webview_window(label).ok_or_else(|| BridgeError::io("That window has closed."))
}

/// One call, by plugin and method.
fn route(app: &AppHandle, label: &str, call: Call) -> Result<Value, BridgeError> {
    let o = &call.options;
    match (call.plugin.as_str(), call.method.as_str()) {
        ("Host", "hello") => Ok(json!({
            "platform": if cfg!(target_os = "macos") { "mac" } else { "windows" },
            "version": app.package_info().version.to_string(),
            "capabilities": bridge::capabilities(),
            "window": label,
            "pageCommands": menu::page_commands(true),
        })),
        ("Window", "placeButtons") => {
            let (x, y, h) = chrome::parse_spot(o).ok_or_else(|| BridgeError::invalid("That isn't a place for the window buttons."))?;
            if label == "main" {
                native::place_buttons(&window_of(app, label)?, x, y, h);
            }
            Ok(json!({}))
        }
        ("Window", "setDragRegions") => {
            let drag = chrome::parse_rects(o.get("drag"), 200);
            let no_drag = chrome::parse_rects(o.get("noDrag"), 2000);
            native::set_regions(&window_of(app, label)?, &drag, &no_drag);
            Ok(json!({ "drag": drag.len(), "noDrag": no_drag.len() }))
        }
        ("Window", "setTheme") => {
            // The panel follows the main window's theme with it.
            for l in bridge::WINDOWS {
                if let Some(w) = app.get_webview_window(l) {
                    chrome::set_theme(&w, o);
                }
            }
            Ok(json!({}))
        }
        ("Window", "state") => {
            let w = window_of(app, label)?;
            Ok(chrome::marks(w.is_focused().unwrap_or(true), w.is_fullscreen().unwrap_or(false), native::keyboard_access()))
        }
        ("Menu", "setState") => {
            if label == "main" {
                let state = menu::parse_state(o);
                quick_add::set_workspace(state.workspace.clone());
                menu::apply(app, Some(state), interface_shown(app));
            }
            Ok(json!({}))
        }
        ("Tray", "setSync") => {
            tray::set_from_page(app, o);
            Ok(json!({}))
        }
        ("QuickAdd", m) => quick_add::call(app, label, m, o),
        ("Share", m) => share::call(app, label, m, o),
        ("Notify", "show") => {
            crate::alerts::notify(app, o).map_err(BridgeError::io)?;
            Ok(json!({}))
        }
        (plugin, method) => {
            // Phase 2 and 3: plugins the shell doesn't answer itself go to the engine, whose code moves to Rust behind
            // the same names. Today the engine answers none, so the page hears it isn't available.
            let _ = (plugin, method);
            Err(BridgeError::unavailable(&format!("{}.{}", call.plugin, call.method)))
        }
    }
}

/// A notification's action for the page (alerts.rs): approving goes to the interface, which shows what was approved.
pub fn notify_action(app: &AppHandle, data: Value) -> bool {
    if !interface_shown(app) {
        return false;
    }
    emit(app, "main", "Notify", "action", data);
    true
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn paths_stay_inside_the_app() {
        assert!(safe_path("/app/acme/leads"));
        assert!(!safe_path("//evil.example"));
        assert!(!safe_path("https://evil.example"));
    }
}
