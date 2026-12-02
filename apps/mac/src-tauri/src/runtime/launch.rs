//! The launch screen in Rust (apps/mac/src/ui): its requests `launch`, `launch.url`, `auth.google`, `auth.cancel` and
//! `status`, and its `launch` events on the "engine" channel, answered here once the runtime runs (rust mode) instead
//! of by the Node engine (window-main.ts). lib.rs's `engine_send` asks [`handles`] first; the Node engine still answers
//! everything else while it exists, and the launch screen's events from it are dropped ([`owns_launch`]).
//!
//! "Ready" reaches the launch screen only when the interface can open: the person is signed in (the runtime's own
//! ready), the background window has started its gateway and jobs (while there is one), and the interface's bundle is
//! being served on climbos:// (the Node engine's `app_ui`, or [`configure_bundle`] when there is no engine).

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::time::Duration;

use serde_json::{json, Value};
use tauri::{AppHandle, Emitter, Manager};

use super::{get, mode};
use crate::account::LaunchProgress;

const METHODS: [&str; 5] = ["launch", "launch.url", "auth.google", "auth.cancel", "status"];

/// The interface's origin when it's served on the shell's scheme (static-ui.ts APP_SCHEME_ORIGIN).
pub const APP_SCHEME_ORIGIN: &str = "climbos://localhost";

static WINDOW_STARTED: AtomicBool = AtomicBool::new(false);
/// What the launch screen was last told (a held "ready" isn't in it yet).
static TOLD: Mutex<Option<LaunchProgress>> = Mutex::new(None);
static HOLDING: AtomicBool = AtomicBool::new(false);
static STARTED_AT: Mutex<Option<u64>> = Mutex::new(None);

/// The launch screen's events come from here, not from the Node engine (from the moment the runtime starts).
pub fn owns_launch() -> bool {
    mode() == "rust" && super::starting()
}

/// Whether this request of the launch screen's is answered here (once the runtime has started).
pub fn handles(method: &str) -> bool {
    owns_launch() && get().is_some() && METHODS.contains(&method) && !(method == "launch.url" && !crate::app_scheme::ui_configured())
}

/// The background window has started its gateway and jobs (rt_call "window_started").
pub fn window_started(app: &AppHandle) {
    WINDOW_STARTED.store(true, Ordering::SeqCst);
    release(app);
}

fn gate_open() -> bool {
    let window_ok = crate::background::mode() != "window" || WINDOW_STARTED.load(Ordering::SeqCst);
    window_ok && crate::app_scheme::ui_configured()
}

/// One line on the "engine" channel, as the Node engine printed them.
fn emit_line(app: &AppHandle, v: &Value) {
    let _ = app.emit("engine", v.to_string());
}

fn tell(app: &AppHandle, p: &LaunchProgress) {
    *TOLD.lock().unwrap_or_else(|e| e.into_inner()) = Some(p.clone());
    let mut v = serde_json::to_value(p).unwrap_or_default();
    v["event"] = json!("launch");
    emit_line(app, &v);
    if p.step == "ready" {
        crate::window_event(app, &json!({ "event": "ready" }).to_string());
    }
}

/// The runtime's launch step: passed on to the launch screen, "ready" held until the interface can open.
pub fn on_runtime_launch(app: &AppHandle, p: LaunchProgress) {
    if p.step != "ready" {
        HOLDING.store(false, Ordering::SeqCst);
        tell(app, &p);
        return;
    }
    if gate_open() {
        HOLDING.store(false, Ordering::SeqCst);
        tell(app, &p);
        return;
    }
    if HOLDING.swap(true, Ordering::SeqCst) {
        return;
    }
    // Wait for the window and the interface (the engine's app_ui comes when it's ready).
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        while HOLDING.load(Ordering::SeqCst) {
            if gate_open() {
                release(&app);
                return;
            }
            tokio::time::sleep(Duration::from_millis(200)).await;
        }
    });
}

fn release(app: &AppHandle) {
    let Some(rt) = get() else { return };
    if HOLDING.load(Ordering::SeqCst) && gate_open() && rt.launch().step == "ready" {
        HOLDING.store(false, Ordering::SeqCst);
        tell(app, &LaunchProgress::step("ready"));
    }
}

/// What the launch screen sees now.
fn current() -> LaunchProgress {
    if let Some(p) = TOLD.lock().unwrap_or_else(|e| e.into_inner()).clone() {
        return p;
    }
    get().map(|r| r.launch()).filter(|p| p.step != "ready").unwrap_or_else(|| LaunchProgress::with("starting", "Starting climbOS"))
}

fn dir_size(dir: &std::path::Path) -> u64 {
    let Ok(entries) = std::fs::read_dir(dir) else { return 0 };
    entries
        .flatten()
        .map(|e| match e.file_type() {
            Ok(t) if t.is_dir() => dir_size(&e.path()),
            Ok(_) => e.metadata().map(|m| m.len()).unwrap_or(0),
            Err(_) => 0,
        })
        .sum()
}

/// One request: Ok(result) or Err(message), as the engine answered them.
pub async fn answer(app: &AppHandle, method: &str, params: &Value) -> Result<Value, String> {
    let Some(rt) = get() else {
        return match method {
            "launch" => Ok(serde_json::to_value(current()).unwrap_or_default()),
            _ => Err("climbOS isn't ready yet.".into()),
        };
    };
    match method {
        "launch" => Ok(serde_json::to_value(current()).unwrap_or_default()),
        "auth.google" => {
            rt.start_sign_in();
            Ok(serde_json::to_value(rt.launch()).unwrap_or_default())
        }
        "auth.cancel" => {
            rt.cancel_sign_in();
            Ok(Value::Null)
        }
        "launch.url" => {
            if rt.user().is_none() || rt.launch().step != "ready" || !gate_open() {
                return Err("climbOS isn't ready yet.".into());
            }
            let next = params.get("next").and_then(Value::as_str).map(str::to_string).or_else(|| std::env::var("CLIMBOS_DEV_NEXT").ok()).unwrap_or_else(|| "/app".into());
            let next = if next.starts_with('/') && !next.starts_with("//") { next } else { "/app".into() };
            Ok(json!(format!("{APP_SCHEME_ORIGIN}{next}")))
        }
        "status" => {
            let started = *STARTED_AT.lock().unwrap_or_else(|e| e.into_inner());
            let pg = rt.cfg.data_dir.join("postgres");
            Ok(json!({
                "version": app.package_info().version.to_string(),
                "dataDir": rt.cfg.data_dir.display().to_string(),
                "databasePath": pg.display().to_string(),
                "databaseBytes": tauri::async_runtime::spawn_blocking(move || dir_size(&pg)).await.unwrap_or(0),
                "pendingChanges": rt.status()["pending"],
                "startedAt": started.unwrap_or(0),
                "helpers": [],
                "baseUrl": APP_SCHEME_ORIGIN,
                "user": rt.user(),
            }))
        }
        other => Err(format!("The runtime doesn't answer {other:?}.")),
    }
}

/// A line the launch page sent with `engine_send` (`{id, method, params}`): answered here if it's ours. False: pass it
/// to the Node engine.
pub fn try_answer_line(app: &AppHandle, line: &str) -> bool {
    let Ok(v) = serde_json::from_str::<Value>(line) else { return false };
    let method = v.get("method").and_then(Value::as_str).unwrap_or("").to_string();
    // Before the database is ready there's no runtime yet, and maybe no Node engine to ask: still starting (postgres.rs
    // sends its own steps meanwhile).
    let early = method == "launch" && get().is_none() && !crate::engine_running(app) && super::wanted();
    if !handles(&method) && !early {
        return false;
    }
    let id = v.get("id").cloned().unwrap_or(Value::Null);
    let params = v.get("params").cloned().unwrap_or(Value::Null);
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let out = match answer(&app, &method, &params).await {
            Ok(result) => json!({ "id": id, "result": result }),
            Err(error) => json!({ "id": id, "error": error }),
        };
        emit_line(&app, &out);
    });
    true
}

/// The runtime couldn't start: the launch screen shows why, with Retry.
pub fn failed(app: &AppHandle, message: &str) {
    emit_line(app, &json!({ "event": "error", "message": message }));
}

pub fn note_started() {
    *STARTED_AT.lock().unwrap_or_else(|e| e.into_inner()) = Some(crate::sync::controller::now_ms());
}

/// The interface's bundle on climbos:// when no Node engine is there to say where it is: `<resources>/dist-web/apps/
/// web/desktop` (static-ui.ts bundleRoot), its Content Security Policy from api::csp, and the RPCs the Rust API answers.
pub fn configure_bundle(app: &AppHandle) -> bool {
    if crate::app_scheme::ui_configured() {
        return true;
    }
    let Ok(res) = app.path().resource_dir() else { return false };
    let root = res.join("dist-web").join("apps").join("web").join("desktop");
    let Ok(html) = std::fs::read_to_string(root.join("index.html")) else { return false };
    let csp = crate::api::csp::content_security_policy(&html, crate::api::csp::dsn());
    let rpc = crate::api::router().map(|r| r.rpc_names()).unwrap_or_default();
    crate::app_scheme::configure(&json!({ "event": "app_ui", "root": root, "csp": csp, "rpc": rpc }).to_string())
}
