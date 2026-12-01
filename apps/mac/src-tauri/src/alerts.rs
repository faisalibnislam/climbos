//! macOS notifications for climbOS alerts (docs/intelligence-plan.md, step 4).
//!
//! The engine decides what to show (src/engine/alert-notifier.ts: High and Very
//! High alerts for the person signed in on this Mac, grouped, respecting their
//! switch and mute) and asks with the `notify` shell command. This module shows
//! the notification through the notification plugin, keeping the page it should
//! open, and when the person clicks it brings the window forward on that page.

use std::sync::atomic::{AtomicI32, Ordering};

use serde_json::{json, Value};
use tauri::{AppHandle, Manager};
use tauri_plugin_notification::NotificationExt;

static NEXT_ID: AtomicI32 = AtomicI32::new(1);

/// A page inside the app (`/app/...`): a path, never another site or a protocol-relative address.
pub fn safe_link(link: &str) -> bool {
    link.starts_with('/') && !link.starts_with("//") && !link.contains('\\') && link.len() <= 500 && !link.chars().any(char::is_control)
}

fn text(params: &Value, key: &str, max: usize, fallback: &str) -> String {
    let s = params.get(key).and_then(Value::as_str).unwrap_or(fallback);
    s.chars().take(max).collect()
}

/// `notify` {title, body, link}: shows one notification that opens `link` when clicked.
pub fn notify(app: &AppHandle, params: &Value) -> Result<Value, String> {
    let link = params.get("link").and_then(Value::as_str).filter(|l| safe_link(l)).unwrap_or("/app");
    let id = NEXT_ID.fetch_add(1, Ordering::Relaxed);
    app.notification()
        .builder()
        .id(id)
        .title(text(params, "title", 200, "climbOS"))
        .body(text(params, "body", 300, ""))
        .extra("link", link)
        .show()
        .map_err(|e| e.to_string())?;
    Ok(json!({ "shown": true, "id": id }))
}

/// Opens a page in the main window (when it shows the web app) and brings the window forward.
fn open_link(app: &AppHandle, link: &str) {
    let Some(window) = app.get_webview_window("main") else { return };
    if let Ok(current) = window.url() {
        // Signed out, the window shows its own launch page; it goes to the page after sign-in instead.
        if matches!(current.scheme(), "http" | "https") {
            if let Ok(url) = current.join(link) {
                if url.origin() == current.origin() {
                    let _ = window.navigate(url);
                }
            }
        }
    }
    let _ = window.unminimize();
    let _ = window.show();
    let _ = window.set_focus();
}

/// Listens for clicks on notifications: a click opens the alert's page.
pub fn install(app: &AppHandle) {
    let handle = app.clone();
    let _ = app.notification().on_action(move |action| {
        if action.action_id() != "tap" {
            return;
        }
        let link = action
            .notification()
            .and_then(|n| n.extra().get("link"))
            .and_then(Value::as_str)
            .filter(|l| safe_link(l))
            .unwrap_or("/app")
            .to_string();
        open_link(&handle, &link);
    });
}

#[cfg(test)]
mod tests {
    use super::safe_link;

    #[test]
    fn links_stay_inside_the_app() {
        assert!(safe_link("/app/fixture-co/leads/companies/1"));
        assert!(safe_link("/app/fixture-co/leads/signals?view=alerts"));
        assert!(!safe_link("//evil.example/x"));
        assert!(!safe_link("https://evil.example"));
        assert!(!safe_link("javascript:alert(1)"));
        assert!(!safe_link("/\\evil.example"));
        assert!(!safe_link("/app\nx"));
    }
}
