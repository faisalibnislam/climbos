//! The `climbos://` protocol: the main window's interface without the engine's local web server
//! (docs/mac-architecture-plan.md stage 5, step 1).
//!
//! Up to 1.1 the engine ran an HTTP server on 127.0.0.1 that served the interface, stood in for Supabase and set a
//! session cookie. In window mode with the desktop bundle (the default) the shell serves the interface here instead,
//! on `climbos://localhost/…` (its own scheme, not a `tauri://` sub-path: the bundle's links are absolute):
//!
//! - **Files**: the bundle (`dist-web/apps/web/desktop`, told by the engine's `app_ui` event), every other path gets
//!   `index.html` with the pages' Content Security Policy (the engine computes it, static-ui.ts).
//! - **Data** (`/rest/v1`, `/auth/v1`, `/storage/v1`): answered as the person signed in on this Mac by the Rust
//!   gateway (gateway/mod.rs, through background.rs data_call), or by the background window's data layer
//!   (src/window/data-api.ts) with `CLIMBOS_GATEWAY=window` or until the window is ready. No cookie or token: the
//!   window says who is signed in, and only the main window showing this scheme may ask.
//! - **The engine's endpoints** (`/__climbos/…`) and the RPCs it answers itself (the Directory, Admin › Data,
//!   similar companies): passed to the engine as `app.request` on its stdin, answered on its stdout, also as the
//!   person signed in (window-main.ts).
//!
//! Every webview of the app can load this scheme, so data and engine calls are answered only for the main window
//! while it shows this scheme: the page-reader windows (other sites) and the background window get 403.

use std::collections::HashSet;
use std::path::{Component, Path, PathBuf};
use std::sync::Mutex;
use std::time::Duration;

use base64::Engine as _;
use serde_json::{json, Map, Value};
use tauri::http::{Request, Response, StatusCode};
use tauri::{AppHandle, Manager, UriSchemeContext, UriSchemeResponder, Wry};

pub const SCHEME: &str = "climbos";

/// What the engine said about the interface (`{"event":"app_ui",…}`, window-main.ts).
struct Ui {
    root: PathBuf,
    csp: String,
    rpc: HashSet<String>,
}

static UI: Mutex<Option<Ui>> = Mutex::new(None);

/// Where the desktop bundle is, without the engine: CLIMBOS_UI_ROOT, else `dist-web/apps/web/desktop` in the app's
/// resources (or beside src-tauri in development). None for a Next.js build (a `next-server.js` beside it) or when the
/// bundle isn't there (static-ui.ts bundleRoot).
pub fn bundle_root(resources: Option<&Path>) -> Option<PathBuf> {
    if let Some(dir) = std::env::var_os("CLIMBOS_UI_ROOT").filter(|d| !d.is_empty()) {
        let dir = PathBuf::from(dir);
        return dir.join("index.html").is_file().then_some(dir);
    }
    let dev = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("..");
    [resources.map(Path::to_path_buf), Some(dev)].into_iter().flatten().map(|r| r.join("dist-web/apps/web")).find_map(|web| {
        if web.join("next-server.js").is_file() {
            return None;
        }
        let dir = web.join("desktop");
        dir.join("index.html").is_file().then_some(dir)
    })
}

/// Serves the bundle from its own place at launch (no `app_ui` event needed); the engine's event, while it still
/// sends one, adds its RPC names and policy.
pub fn install(app: &AppHandle) {
    let resources = app.path().resource_dir().ok();
    if let Some(root) = bundle_root(resources.as_deref()) {
        let mut ui = UI.lock().unwrap_or_else(|e| e.into_inner());
        if ui.is_none() {
            *ui = Some(Ui { root, csp: String::new(), rpc: HashSet::new() });
        }
    }
}

/// Takes the engine's `app_ui` event; false for any other line.
pub fn configure(line: &str) -> bool {
    let Ok(v) = serde_json::from_str::<Value>(line) else { return false };
    if v.get("event").and_then(Value::as_str) != Some("app_ui") {
        return false;
    }
    let ui = v.get("root").and_then(Value::as_str).map(|root| Ui {
        root: PathBuf::from(root),
        csp: v.get("csp").and_then(Value::as_str).unwrap_or("").to_string(),
        rpc: v.get("rpc").and_then(Value::as_array).map(|a| a.iter().filter_map(|x| x.as_str().map(str::to_string)).collect()).unwrap_or_default(),
    });
    *UI.lock().unwrap_or_else(|e| e.into_inner()) = ui;
    true
}

/// Whether the interface's bundle is known (the engine's `app_ui`, or the Rust runtime's own: runtime/launch.rs).
pub fn ui_configured() -> bool {
    UI.lock().unwrap_or_else(|e| e.into_inner()).is_some()
}

#[derive(Debug, PartialEq, Eq)]
pub enum Route {
    /// A file of the bundle, or index.html.
    File,
    /// The background window's data layer.
    Window,
    /// The engine (`app.request`).
    Engine,
    /// The page Sign out lands on for a moment.
    SignedOut,
    /// The desktop bridge's large bodies (desktop/bridge.rs).
    Bridge,
}

/// Where a request goes, by its path.
pub fn route(path: &str, engine_rpc: &HashSet<String>) -> Route {
    if path == "/__climbos/signed-out" {
        return Route::SignedOut;
    }
    if path.starts_with("/__climbos/bridge/") {
        return Route::Bridge;
    }
    if path.starts_with("/__climbos/") {
        return Route::Engine;
    }
    if let Some(name) = path.strip_prefix("/rest/v1/rpc/") {
        if decode(name).is_some_and(|n| engine_rpc.contains(&n)) {
            return Route::Engine;
        }
    }
    if ["/rest/v1/", "/auth/v1/", "/storage/v1/", "/realtime/v1/"].iter().any(|p| path.starts_with(p)) {
        return Route::Window;
    }
    Route::File
}

/// Percent-decoding of a path; None when it isn't UTF-8 or a `%` isn't followed by two hex digits.
pub fn decode(s: &str) -> Option<String> {
    let b = s.as_bytes();
    let mut out = Vec::with_capacity(b.len());
    let mut i = 0;
    while i < b.len() {
        if b[i] == b'%' {
            let hex = std::str::from_utf8(b.get(i + 1..i + 3)?).ok()?;
            out.push(u8::from_str_radix(hex, 16).ok()?);
            i += 3;
        } else {
            out.push(b[i]);
            i += 1;
        }
    }
    String::from_utf8(out).ok()
}

/// The bundle's file for a path, if there is one (never outside `root`, never a folder).
pub fn file_for(root: &Path, path: &str) -> Option<PathBuf> {
    if path == "/" || path.ends_with('/') {
        return None;
    }
    let rel = decode(path)?;
    let rel = rel.trim_start_matches('/');
    let p = Path::new(rel);
    if rel.contains('\0') || p.components().any(|c| !matches!(c, Component::Normal(_))) {
        return None;
    }
    let file = root.join(p);
    file.is_file().then_some(file)
}

fn content_type(file: &Path) -> &'static str {
    match file.extension().and_then(|e| e.to_str()).map(str::to_ascii_lowercase).as_deref() {
        Some("html") => "text/html; charset=utf-8",
        Some("js" | "mjs") => "text/javascript; charset=utf-8",
        Some("css") => "text/css; charset=utf-8",
        Some("json" | "map") => "application/json; charset=utf-8",
        Some("svg") => "image/svg+xml",
        Some("png") => "image/png",
        Some("jpg" | "jpeg") => "image/jpeg",
        Some("gif") => "image/gif",
        Some("webp") => "image/webp",
        Some("ico") => "image/x-icon",
        Some("woff2") => "font/woff2",
        Some("woff") => "font/woff",
        Some("txt") => "text/plain; charset=utf-8",
        Some("wasm") => "application/wasm",
        Some("webmanifest") => "application/manifest+json",
        _ => "application/octet-stream",
    }
}

type Reply = Response<Vec<u8>>;
type Headers = Vec<(String, String)>;

fn reply(status: StatusCode, headers: &[(&str, &str)], body: Vec<u8>) -> Reply {
    let mut b = Response::builder().status(status);
    for (k, v) in headers {
        b = b.header(*k, *v);
    }
    b.body(body).unwrap_or_default()
}

fn json_reply(status: StatusCode, body: Value) -> Reply {
    reply(status, &[("content-type", "application/json; charset=utf-8"), ("cache-control", "no-store")], body.to_string().into_bytes())
}

const SECURITY: [(&str, &str); 3] = [("x-content-type-options", "nosniff"), ("referrer-policy", "strict-origin-when-cross-origin"), ("x-frame-options", "DENY")];

/// While the engine hasn't said where the bundle is, and after Sign out: a progress bar with what is happening.
fn waiting_page(title: &str, status: &str, refresh: bool) -> Vec<u8> {
    format!(
        r#"<!doctype html><meta charset="utf-8">{}<title>climbOS</title>
<style>body{{margin:0;height:100vh;display:flex;align-items:center;justify-content:center;background:#f2f2f0;font:14px/20px -apple-system,system-ui,sans-serif;color:rgb(22 24 21/.92)}}
.w{{width:288px}}.t{{font-weight:600;font-size:16px}}.b{{margin-top:12px;height:6px;border-radius:999px;background:rgb(22 24 21/.1);overflow:hidden}}
.f{{height:100%;width:40%;border-radius:999px;background:#2f5d3a;animation:m 1.2s ease-in-out infinite}}@keyframes m{{0%{{transform:translateX(-100%)}}100%{{transform:translateX(250%)}}}}
.d{{margin-top:8px;color:rgb(22 24 21/.64);font-size:12px}}</style>
<div class="w"><div class="t">{title}</div><div class="b"><div class="f"></div></div><div class="d">{status}</div></div>"#,
        if refresh { r#"<meta http-equiv="refresh" content="1">"# } else { "" }
    )
    .into_bytes()
}

/// A file of the bundle, `index.html` for any other page path, or a 404 for an `/api/` path it has no twin for.
fn serve_file(method: &str, path: &str) -> Reply {
    if method != "GET" && method != "HEAD" {
        return json_reply(StatusCode::METHOD_NOT_ALLOWED, json!({ "message": "Not allowed." }));
    }
    let head = method == "HEAD";
    let guard = UI.lock().unwrap_or_else(|e| e.into_inner());
    let Some(ui) = guard.as_ref() else {
        return reply(StatusCode::SERVICE_UNAVAILABLE, &[("content-type", "text/html; charset=utf-8"), ("cache-control", "no-store")], waiting_page("Opening climbOS", "Starting the engine", true));
    };
    if path == "/api/health" {
        return json_reply(StatusCode::OK, json!({ "ok": true, "ui": "vite" }));
    }
    if let Some(file) = file_for(&ui.root, path).filter(|f| f.file_name().is_none_or(|n| n != "index.html")) {
        let immutable = file.starts_with(ui.root.join("assets"));
        let body = if head { Vec::new() } else { std::fs::read(&file).unwrap_or_default() };
        let mut headers = SECURITY.to_vec();
        headers.push(("content-type", content_type(&file)));
        headers.push(("cache-control", if immutable { "public, max-age=31536000, immutable" } else { "no-cache" }));
        return reply(StatusCode::OK, &headers, body);
    }
    if path.starts_with("/api/") {
        return json_reply(StatusCode::NOT_FOUND, json!({ "message": "Not available in the desktop app." }));
    }
    let html = if head { Vec::new() } else { std::fs::read(ui.root.join("index.html")).unwrap_or_default() };
    // The engine's policy while it sends one (its DSN may come from the Keychain), else worked out here (api/csp.rs).
    let csp = if ui.csp.is_empty() { crate::api::csp::content_security_policy(&String::from_utf8_lossy(&html), crate::api::csp::dsn()) } else { ui.csp.clone() };
    let mut headers = SECURITY.to_vec();
    headers.extend([("content-type", "text/html; charset=utf-8"), ("cache-control", "no-store"), ("content-security-policy", csp.as_str())]);
    reply(StatusCode::OK, &headers, html)
}

/// Data and engine calls: only from the main window while it shows the bundle (not the page readers' sites, not the
/// background window, not the launch page), and from the quick-add panel (desktop/quick_add.rs), which shows the
/// bundle's /quick-add page while the main window shows the interface.
fn may_call(app: &AppHandle, label: &str) -> bool {
    let shows_bundle = |l: &str| app.get_webview_window(l).and_then(|w| w.url().ok()).is_some_and(|u| u.scheme() == SCHEME);
    match label {
        "main" => shows_bundle("main"),
        "quick-add" => shows_bundle("main") && shows_bundle("quick-add"),
        _ => false,
    }
}

fn headers_of(req: &Request<Vec<u8>>) -> Map<String, Value> {
    let mut out = Map::new();
    for (k, v) in req.headers() {
        if let Ok(v) = v.to_str() {
            out.insert(k.as_str().to_ascii_lowercase(), Value::String(v.to_string()));
        }
    }
    out
}

fn path_and_query(req: &Request<Vec<u8>>) -> String {
    let uri = req.uri();
    match uri.query() {
        Some(q) => format!("{}?{q}", uri.path()),
        None => uri.path().to_string(),
    }
}

/// The background window's packed answer ([u32 LE meta length][{status, headers} JSON][body], data-api.ts).
pub fn unpack(raw: &[u8]) -> Result<(u16, Headers, Vec<u8>), String> {
    let len = raw.get(..4).map(|b| u32::from_le_bytes([b[0], b[1], b[2], b[3]]) as usize).ok_or("A short answer.")?;
    let meta: Value = serde_json::from_slice(raw.get(4..4 + len).ok_or("A short answer.")?).map_err(|e| e.to_string())?;
    let status = meta.get("status").and_then(Value::as_u64).unwrap_or(502) as u16;
    let headers = meta.get("headers").and_then(Value::as_object).map(|h| h.iter().filter_map(|(k, v)| v.as_str().map(|v| (k.clone(), v.to_string()))).collect()).unwrap_or_default();
    Ok((status, headers, raw[4 + len..].to_vec()))
}

fn from_parts(status: u16, headers: &[(String, String)], body: Vec<u8>, head: bool) -> Reply {
    let mut b = Response::builder().status(StatusCode::from_u16(status).unwrap_or(StatusCode::BAD_GATEWAY));
    // The body here is whole: lengths and encodings the other side set don't apply.
    for (k, v) in headers.iter().filter(|(k, _)| !matches!(k.to_ascii_lowercase().as_str(), "content-length" | "content-encoding" | "transfer-encoding" | "connection")) {
        b = b.header(k.as_str(), v.as_str());
    }
    if !headers.iter().any(|(k, _)| k.eq_ignore_ascii_case("cache-control")) {
        b = b.header("cache-control", "no-store");
    }
    b.body(if head { Vec::new() } else { body }).unwrap_or_default()
}

fn to_window(app: &AppHandle, req: &Request<Vec<u8>>) -> Result<Reply, String> {
    let meta = json!({ "method": req.method().as_str(), "url": path_and_query(req), "headers": headers_of(req) });
    let raw = crate::background::data_call(app, "main", meta.to_string(), req.body(), Duration::from_secs(120))?;
    let (status, headers, body) = unpack(&raw)?;
    Ok(from_parts(status, &headers, body, req.method() == "HEAD"))
}

fn to_engine(app: &AppHandle, req: &Request<Vec<u8>>) -> Result<Reply, String> {
    let b64 = base64::engine::general_purpose::STANDARD;
    let body = if req.body().is_empty() { Value::Null } else { Value::String(b64.encode(req.body())) };
    let params = json!({ "method": req.method().as_str(), "path": path_and_query(req), "headers": headers_of(req), "body": body });
    // AI runs and imports can take minutes.
    let out = crate::engine_call(app, "app.request", params, Duration::from_secs(600))?;
    let status = out.get("status").and_then(Value::as_u64).unwrap_or(502) as u16;
    let headers: Vec<(String, String)> = out.get("headers").and_then(Value::as_object).map(|h| h.iter().filter_map(|(k, v)| v.as_str().map(|v| (k.clone(), v.to_string()))).collect()).unwrap_or_default();
    let body = out.get("body").and_then(Value::as_str).map(|s| b64.decode(s).map_err(|e| e.to_string())).transpose()?.unwrap_or_default();
    Ok(from_parts(status, &headers, body, req.method() == "HEAD"))
}

/// A request Rust answers itself (api/): the caller worked out (api/auth.rs), then the handler.
fn to_rust(req: &Request<Vec<u8>>) -> Reply {
    let Some((router, ctx)) = crate::api::router().zip(crate::api::ctx()) else {
        return json_reply(StatusCode::SERVICE_UNAVAILABLE, json!({ "message": "climbOS is still starting." }));
    };
    let headers: std::collections::BTreeMap<String, String> = headers_of(req).into_iter().filter_map(|(k, v)| v.as_str().map(|v| (k, v.to_string()))).collect();
    let query = req.uri().query().map(|q| url::form_urlencoded::parse(q.as_bytes()).into_owned().collect()).unwrap_or_default();
    let path = decode(req.uri().path()).unwrap_or_else(|| req.uri().path().to_string());
    let method = req.method().as_str().to_ascii_uppercase();
    let body = req.body().clone();
    let out = tauri::async_runtime::block_on(async move {
        let caller = match crate::api::auth::caller(&ctx, headers.get("authorization").map(String::as_str)).await {
            Ok(c) => c,
            Err(e) => return e.reply(),
        };
        router.answer(crate::api::Request { method, path, query, headers, body, caller, ctx }).await
    });
    from_parts(out.status, &out.headers, out.body, req.method() == "HEAD")
}

fn answer(app: &AppHandle, label: &str, req: &Request<Vec<u8>>) -> Reply {
    let path = req.uri().path();
    // Rust answers first where it has a handler and the native database is up; the engine and window otherwise.
    if crate::api::handles(req.method().as_str(), path) && path != "/__climbos/signed-out" {
        if !may_call(app, label) {
            return json_reply(StatusCode::FORBIDDEN, json!({ "message": "Not allowed here." }));
        }
        return to_rust(req);
    }
    let engine_rpc = UI.lock().unwrap_or_else(|e| e.into_inner()).as_ref().map(|u| u.rpc.clone()).unwrap_or_default();
    match route(path, &engine_rpc) {
        Route::File => serve_file(req.method().as_str(), path),
        Route::SignedOut => reply(StatusCode::OK, &[("content-type", "text/html; charset=utf-8"), ("cache-control", "no-store")], waiting_page("Signing out", "Taking you to the sign-in screen", false)),
        Route::Bridge => {
            if !may_call(app, label) {
                return json_reply(StatusCode::FORBIDDEN, json!({ "message": "Not allowed here." }));
            }
            let (status, body) = crate::desktop::scheme_body(req.method().as_str(), path, req.body());
            let ct = if status == 200 { "application/json; charset=utf-8" } else { "application/json" };
            reply(StatusCode::from_u16(status).unwrap_or(StatusCode::BAD_REQUEST), &[("content-type", ct), ("cache-control", "no-store")], body)
        }
        route @ (Route::Window | Route::Engine) => {
            if !may_call(app, label) {
                return json_reply(StatusCode::FORBIDDEN, json!({ "message": "Not allowed here." }));
            }
            let out = if route == Route::Window { to_window(app, req) } else { to_engine(app, req) };
            out.unwrap_or_else(|e| json_reply(StatusCode::SERVICE_UNAVAILABLE, json!({ "message": e })))
        }
    }
}

/// A request the app makes itself as the person signed in (the menu bar icon's sync status, a file dragged out or
/// shared): answered exactly as the main window's would be. Blocking; not on the main thread.
pub fn internal(app: &AppHandle, method: &str, path: &str, body: Vec<u8>) -> Result<(u16, Vec<u8>), String> {
    if !path.starts_with('/') || path.starts_with("//") {
        return Err("Not a path in the app.".into());
    }
    let mut b = Request::builder().method(method).uri(format!("{SCHEME}://localhost{path}"));
    if !body.is_empty() {
        b = b.header("content-type", "application/json");
    }
    let req = b.body(body).map_err(|e| e.to_string())?;
    let out = answer(app, "main", &req);
    Ok((out.status().as_u16(), out.into_body()))
}

/// The `climbos://` protocol. Answers off the main thread (data calls wait on the window or the engine).
pub fn protocol(ctx: UriSchemeContext<'_, Wry>, req: Request<Vec<u8>>, responder: UriSchemeResponder) {
    let app = ctx.app_handle().clone();
    let label = ctx.webview_label().to_string();
    std::thread::spawn(move || responder.respond(answer(&app, &label, &req)));
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn routes_by_path() {
        let rpc: HashSet<String> = ["climbos_directory_search".to_string()].into();
        assert_eq!(route("/app/acme/leads", &rpc), Route::File);
        assert_eq!(route("/assets/index-abc.js", &rpc), Route::File);
        assert_eq!(route("/rest/v1/companies", &rpc), Route::Window);
        assert_eq!(route("/rest/v1/rpc/team_role", &rpc), Route::Window);
        assert_eq!(route("/auth/v1/user", &rpc), Route::Window);
        assert_eq!(route("/storage/v1/object/exports/a.csv", &rpc), Route::Window);
        assert_eq!(route("/rest/v1/rpc/climbos_directory_search", &rpc), Route::Engine);
        assert_eq!(route("/rest/v1/rpc/climbos%5Fdirectory%5Fsearch", &rpc), Route::Engine);
        assert_eq!(route("/__climbos/client-log", &rpc), Route::Engine);
        assert_eq!(route("/__climbos/signed-out", &rpc), Route::SignedOut);
        assert_eq!(route("/__climbos/bridge/c1abcdefgh", &rpc), Route::Bridge);
    }

    #[test]
    fn files_stay_inside_the_bundle() {
        let root = std::env::temp_dir().join(format!("climbos-app-scheme-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        std::fs::create_dir_all(root.join("assets")).unwrap();
        std::fs::write(root.join("index.html"), "<!doctype html>").unwrap();
        std::fs::write(root.join("assets/a b.js"), "x").unwrap();
        assert_eq!(file_for(&root, "/assets/a%20b.js"), Some(root.join("assets/a b.js")));
        assert_eq!(file_for(&root, "/assets/"), None);
        assert_eq!(file_for(&root, "/assets"), None);
        assert_eq!(file_for(&root, "/app/acme"), None);
        assert_eq!(file_for(&root, "/../index.html"), None);
        assert_eq!(file_for(&root, "/assets/%2e%2e/index.html"), None);
        assert_eq!(file_for(&root, "/%zz"), None);
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn unpacks_the_windows_answer() {
        let meta = br#"{"status":201,"headers":{"content-type":"application/json"}}"#;
        let mut raw = (meta.len() as u32).to_le_bytes().to_vec();
        raw.extend_from_slice(meta);
        raw.extend_from_slice(b"[1]");
        let (status, headers, body) = unpack(&raw).unwrap();
        assert_eq!(status, 201);
        assert_eq!(headers, vec![("content-type".to_string(), "application/json".to_string())]);
        assert_eq!(body, b"[1]");
        assert!(unpack(&raw[..3]).is_err());
    }

    #[test]
    fn takes_only_the_app_ui_event() {
        assert!(!configure(r#"{"event":"ready"}"#));
        assert!(configure(r#"{"event":"app_ui","root":"/tmp/x","csp":"default-src 'self'","rpc":["a"]}"#));
        assert!(UI.lock().unwrap().as_ref().is_some_and(|u| u.rpc.contains("a") && u.root == Path::new("/tmp/x")));
    }
}
