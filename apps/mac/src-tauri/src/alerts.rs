//! macOS notifications for climbOS alerts (docs/intelligence-plan.md, step 4).
//!
//! The engine decides what to show (src/engine/alert-notifier.ts: High and Very
//! High alerts for the person signed in on this Mac, grouped, respecting their
//! switch and mute) and asks with the `notify` shell command. This module shows
//! the notification through the notification plugin, keeping the page it should
//! open, and when the person clicks it brings the window forward on that page.

use std::sync::atomic::{AtomicI32, Ordering};

use std::time::Duration;

use serde_json::{json, Value};
use tauri::{AppHandle, Manager};
use tauri_plugin_notification::{Action, ActionType, NotificationExt};

/// How long "Remind Me in an Hour" waits.
const SNOOZE: Duration = Duration::from_secs(60 * 60);

static NEXT_ID: AtomicI32 = AtomicI32::new(1);

/// A page inside the app (`/app/...`): a path, never another site or a protocol-relative address.
pub fn safe_link(link: &str) -> bool {
    link.starts_with('/') && !link.starts_with("//") && !link.contains('\\') && link.len() <= 500 && !link.chars().any(char::is_control)
}

fn text(params: &Value, key: &str, max: usize, fallback: &str) -> String {
    let s = params.get(key).and_then(Value::as_str).unwrap_or(fallback);
    s.chars().take(max).collect()
}

/// An approval's id: a UUID.
pub fn approval_id(id: &str) -> bool {
    id.len() == 36 && id.chars().enumerate().all(|(i, c)| if [8, 13, 18, 23].contains(&i) { c == '-' } else { c.is_ascii_hexdigit() })
}

/// Which action buttons a notification gets: approvals can be approved; every one can be opened or snoozed.
pub fn action_type(params: &Value) -> &'static str {
    let approval = params.get("kind").and_then(Value::as_str) == Some("approval") && params.get("approvalId").and_then(Value::as_str).is_some_and(approval_id);
    if approval { "approval" } else { "alert" }
}

/// `notify` {title, body, link, kind?, approvalId?, slug?}: shows one notification that opens `link` when clicked.
pub fn notify(app: &AppHandle, params: &Value) -> Result<Value, String> {
    let link = params.get("link").and_then(Value::as_str).filter(|l| safe_link(l)).unwrap_or("/app");
    let id = NEXT_ID.fetch_add(1, Ordering::Relaxed);
    let kind = action_type(params);
    let mut b = app
        .notification()
        .builder()
        .id(id)
        .title(text(params, "title", 200, "climbOS"))
        .body(text(params, "body", 300, ""))
        .action_type_id(kind)
        .extra("link", link)
        // Kept for Remind Me: the same notification again.
        .extra("params", params.clone());
    if kind == "approval" {
        b = b.extra("approvalId", text(params, "approvalId", 36, "")).extra("slug", text(params, "slug", 80, "")).extra("title", text(params, "title", 200, ""));
    }
    b.show().map_err(|e| e.to_string())?;
    Ok(json!({ "shown": true, "id": id }))
}

/// Opens a page in the main window (when it shows the web app) and brings the window forward.
fn open_link(app: &AppHandle, link: &str) {
    let Some(window) = app.get_webview_window("main") else { return };
    if let Ok(current) = window.url() {
        // Signed out, the window shows its own launch page; it goes to the page after sign-in instead. The interface
        // is on climbos:// (window mode) or the engine's 127.0.0.1 (the Node fallback).
        if matches!(current.scheme(), "http" | "https" | "climbos") {
            if let Ok(url) = current.join(link) {
                if url.scheme() == current.scheme() && url.host_str() == current.host_str() && url.port() == current.port() {
                    let _ = window.navigate(url);
                }
            }
        }
    }
    let _ = window.unminimize();
    let _ = window.show();
    let _ = window.set_focus();
}

/// What a chosen action does (by its id or, on macOS, its title).
#[derive(Debug, PartialEq, Eq)]
pub enum Choice {
    Open,
    Approve,
    Snooze,
}

pub fn choice(action: &str) -> Option<Choice> {
    match action.to_ascii_lowercase().as_str() {
        "tap" | "open" => Some(Choice::Open),
        "approve" => Some(Choice::Approve),
        "snooze" | "remind me in an hour" => Some(Choice::Snooze),
        _ => None,
    }
}

/// Registers the action buttons and listens for clicks: a click opens the alert's page; Approve and Remind Me act.
pub fn install(app: &AppHandle) {
    let open = || Action::builder("open", "Open").foreground(true).build();
    let snooze = || Action::builder("snooze", "Remind Me in an Hour").build();
    let types = vec![
        ActionType::builder("alert").actions(vec![open(), snooze()]).build(),
        ActionType::builder("approval").actions(vec![Action::builder("approve", "Approve").build(), open(), snooze()]).build(),
    ];
    if let Err(e) = app.notification().register_action_types(types) {
        eprintln!("Notification actions: {e}");
    }
    let handle = app.clone();
    let _ = app.notification().on_action(move |action| {
        let Some(choice) = choice(action.action_id()) else { return };
        let extra = action.notification().map(|n| n.extra().clone()).unwrap_or_default();
        let get = |k: &str| extra.get(k).and_then(Value::as_str).unwrap_or("").to_string();
        let link = Some(get("link")).filter(|l| safe_link(l)).unwrap_or_else(|| "/app".to_string());
        match choice {
            Choice::Open => open_link(&handle, &link),
            Choice::Approve => {
                let id = get("approvalId");
                let sent = approval_id(&id)
                    && crate::desktop::notify_action(&handle, json!({ "action": "approve", "approvalId": id, "slug": get("slug"), "title": get("title") }));
                // Signed out (or not an approval): the page where it can be approved after signing in.
                if !sent {
                    open_link(&handle, &link);
                }
            }
            Choice::Snooze => {
                let Some(params) = extra.get("params").cloned() else { return };
                let app = handle.clone();
                std::thread::spawn(move || {
                    std::thread::sleep(SNOOZE);
                    let _ = notify(&app, &params);
                });
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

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

    #[test]
    fn approvals_get_approve_and_everything_gets_open_and_snooze() {
        let id = "0b8f6a2e-6c1d-4f2a-9a57-3d2b1c0e9f11";
        assert!(approval_id(id));
        assert!(!approval_id("0b8f6a2e6c1d4f2a9a573d2b1c0e9f11"));
        assert!(!approval_id("'; drop table approvals; --"));
        assert_eq!(action_type(&json!({ "kind": "approval", "approvalId": id })), "approval");
        assert_eq!(action_type(&json!({ "kind": "approval", "approvalId": "x" })), "alert");
        assert_eq!(action_type(&json!({ "title": "New signal" })), "alert");
        assert_eq!(choice("approve"), Some(Choice::Approve));
        assert_eq!(choice("Approve"), Some(Choice::Approve));
        assert_eq!(choice("tap"), Some(Choice::Open));
        assert_eq!(choice("Remind Me in an Hour"), Some(Choice::Snooze));
        assert_eq!(choice("dismiss"), None);
    }
}
