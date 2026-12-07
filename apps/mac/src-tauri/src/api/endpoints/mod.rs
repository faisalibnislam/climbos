//! The engine's own endpoints, ported from apps/mac/src/engine/engine-api.ts and desktop-api/*: same paths, same
//! JSON. Local compute and the models manager are the native-models slice's.

pub mod admin;
pub mod ads;
#[cfg(feature = "app")]
pub mod background;
pub mod connections;
pub mod engine;
pub mod pages;
#[cfg(feature = "app")]
pub mod ranks;
#[cfg(feature = "app")]
pub mod site_metrics;
#[cfg(feature = "app")]
pub mod sites;

use std::time::Duration;

use serde_json::Value;

use super::secrets;
use super::{ApiError, Caller, Ctx, Router};

pub fn register(r: &mut Router) {
    engine::register(r);
    pages::register(r);
    admin::register(r);
    #[cfg(feature = "app")]
    background::register(r);
    connections::register(r);
    #[cfg(feature = "app")]
    ranks::register(r);
    #[cfg(feature = "app")]
    site_metrics::register(r);
    #[cfg(feature = "app")]
    sites::register(r);
}

/// The text of a JSON value as `String(v ?? "")` gives it.
pub fn text(v: Option<&Value>) -> String {
    match v {
        None | Some(Value::Null) => String::new(),
        Some(Value::String(s)) => s.clone(),
        Some(other) => other.to_string(),
    }
}

/// `String(b[key] ?? "").trim().slice(0, max)` (admin.ts `str`).
pub fn trim_field(b: &Value, key: &str, max: usize) -> String {
    text(b.get(key)).trim().chars().take(max).collect()
}

/// A string field cut to `max`, "" for anything else (engage.ts `str`).
pub fn str_field(b: &Value, key: &str, max: usize) -> String {
    b.get(key).and_then(Value::as_str).map(|s| s.chars().take(max).collect()).unwrap_or_default()
}

pub fn is_uuid(s: &str) -> bool {
    let b = s.as_bytes();
    b.len() == 36 && b.iter().enumerate().all(|(i, c)| if [8, 13, 18, 23].contains(&i) { *c == b'-' } else { c.is_ascii_hexdigit() })
}

pub fn method_not_allowed() -> ApiError {
    ApiError::message(405, "Use POST.")
}

/// What the engine's env gave the endpoints: this process's environment plus the app's own keys
/// (window-main.ts appEnv: CONNECTIONS_KEY, SUPABASE_SECRET_KEY, UNSUBSCRIBE_SECRET, SUPABASE_URL, APP_URL).
pub fn env_value(ctx: &Ctx, name: &str) -> Option<String> {
    if let Some(v) = ctx.env_override(name) {
        return Some(v);
    }
    let keys = || secrets::local_keys(&ctx.data_dir);
    match name {
        "CONNECTIONS_KEY" => keys().map(|k| k.connections_key),
        "SUPABASE_SECRET_KEY" => keys().map(|k| k.secret_key),
        "UNSUBSCRIBE_SECRET" => keys().map(|k| k.unsubscribe_secret),
        "SUPABASE_URL" | "APP_URL" => Some("http://engine.climbos.internal".into()),
        _ => std::env::var(name).ok(),
    }
    .filter(|v| !v.is_empty())
}

pub fn env_set(ctx: &Ctx, name: &str) -> bool {
    env_value(ctx, name).is_some_and(|v| !v.trim().is_empty())
}

/// Opens a web address in the person's browser (the opener plugin); tests record it instead.
pub fn open_in_browser(ctx: &Ctx, url: &str) {
    ctx.opened(url);
    #[cfg(feature = "app")]
    if let Some(app) = &ctx.app {
        use tauri_plugin_opener::OpenerExt;
        if let Err(e) = app.opener().open_url(url, None::<&str>) {
            eprintln!("[connections] couldn't open the browser: {e}");
        }
    }
}

/// Signs this Mac out, as Settings' Sign out does (a moment later, so the answer goes out first).
pub fn sign_out(ctx: &Ctx, _caller: &Caller) {
    if ctx.app.is_none() {
        return;
    }
    crate::rt::spawn(async move {
        tokio::time::sleep(Duration::from_millis(50)).await;
        if let Some(rt) = crate::runtime::get() {
            rt.sign_out().await;
        }
    });
}

#[cfg(test)]
mod tests;
