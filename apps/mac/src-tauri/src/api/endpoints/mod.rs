//! The engine's own endpoints, ported from apps/mac/src/engine/engine-api.ts and desktop-api/*: same paths, same
//! JSON. Paths not registered here (the AI runner and the assistant's steps, the rank file, local compute, the
//! models manager, the start-up view) still go to the Node engine and the window as before.

pub mod admin;
pub mod connections;
pub mod engine;

use std::time::Duration;

use serde_json::Value;

use super::secrets;
use super::{ApiError, Caller, Ctx, Reply, Request, Router};

pub fn register(r: &mut Router) {
    engine::register(r);
    admin::register(r);
    connections::register(r);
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
    if let Some(app) = &ctx.app {
        use tauri_plugin_opener::OpenerExt;
        if let Err(e) = app.opener().open_url(url, None::<&str>) {
            eprintln!("[connections] couldn't open the browser: {e}");
        }
    }
}

/// Signs this Mac out, as the window's Sign out does (a moment later, so the answer goes out first).
pub fn sign_out(ctx: &Ctx, caller: &Caller) {
    let Some(app) = ctx.app.clone() else { return };
    let caller = serde_json::json!({ "role": caller.role.name(), "claims": caller.claims });
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_millis(50));
        let params = serde_json::json!({ "method": "POST", "path": "/__climbos/session/signout", "body": {}, "caller": caller });
        if let Err(e) = crate::background::window_request(&app, "window.local-api", params, Duration::from_secs(60)) {
            eprintln!("[account] sign out: {e}");
        }
    });
}

/// Passes a request on to the Node engine as app_scheme.rs did (for the parts not ported yet).
pub fn forward_to_engine(req: &Request) -> Result<Reply, ApiError> {
    use base64::Engine as _;
    let Some(app) = &req.ctx.app else { return Err(ApiError::message(503, "The engine isn't running.")) };
    let b64 = base64::engine::general_purpose::STANDARD;
    let mut path = req.path.clone();
    if !req.query.is_empty() {
        path.push('?');
        path.push_str(&url::form_urlencoded::Serializer::new(String::new()).extend_pairs(&req.query).finish());
    }
    let body = if req.body.is_empty() { Value::Null } else { Value::String(b64.encode(&req.body)) };
    let params = serde_json::json!({ "method": req.method, "path": path, "headers": req.headers, "body": body });
    let app = app.clone();
    let out = crate::engine_call(&app, "app.request", params, Duration::from_secs(600)).map_err(|e| ApiError::message(503, e))?;
    let status = out.get("status").and_then(Value::as_u64).unwrap_or(502) as u16;
    let headers = out.get("headers").and_then(Value::as_object).map(|h| h.iter().filter_map(|(k, v)| v.as_str().map(|v| (k.clone(), v.to_string()))).collect()).unwrap_or_default();
    let body = out.get("body").and_then(Value::as_str).map(|s| b64.decode(s).unwrap_or_default()).unwrap_or_default();
    Ok(Reply { status, headers, body })
}

#[cfg(test)]
mod tests;
