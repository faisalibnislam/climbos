//! The launch screen in Rust (apps/mac/src/ui): its requests `launch`, `launch.url`, `auth.google`, `auth.cancel` and
//! `status` (lib.rs `engine_send`), and its `launch` events on the "engine" channel (the names of 1.2's Node engine,
//! so the launch screen is unchanged). Before the database is ready postgres.rs sends its own steps.
//!
//! "Ready" reaches the launch screen only when the interface can open: the person is signed in (the runtime's own
//! ready) and the interface's bundle is being served on climbos:// ([`configure_bundle`]).

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::time::Duration;

use serde_json::{json, Value};
use tauri::{AppHandle, Emitter, Manager};

use super::get;
use crate::account::LaunchProgress;

const METHODS: [&str; 5] = ["launch", "launch.url", "auth.google", "auth.cancel", "status"];

/// The interface's origin when it's served on the shell's scheme (static-ui.ts APP_SCHEME_ORIGIN).
pub const APP_SCHEME_ORIGIN: &str = "climbos://localhost";

/// What the launch screen was last told (a held "ready" isn't in it yet).
static TOLD: Mutex<Option<LaunchProgress>> = Mutex::new(None);
static HOLDING: AtomicBool = AtomicBool::new(false);
/// The database's last launch step before the runtime runs (postgres.rs), for a launch screen that asks late.
static EARLY: Mutex<Option<Value>> = Mutex::new(None);

/// postgres.rs's launch line (`{event: "launch", step, detail, done?, total?}`), remembered for `launch`.
pub fn early_step(line: &Value) {
    *EARLY.lock().unwrap_or_else(|e| e.into_inner()) = Some(line.clone());
}
static STARTED_AT: Mutex<Option<u64>> = Mutex::new(None);

fn gate_open() -> bool {
    crate::app_scheme::ui_configured()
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
            "launch" => {
                let mut p = EARLY.lock().unwrap_or_else(|e| e.into_inner()).clone().map(|mut v| {
                    if let Some(o) = v.as_object_mut() {
                        o.remove("event");
                    }
                    v
                });
                let mut p = p.take().unwrap_or_else(|| serde_json::to_value(current()).unwrap_or_default());
                // The database couldn't start (or move): the launch screen shows why, even if it missed the event.
                if let crate::postgres::Status::Failed(why) = crate::postgres::status() {
                    p["error"] = json!(format!("The database couldn't start: {why}"));
                }
                Ok(p)
            }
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

/// A line the launch page sent with `engine_send` (`{id, method, params}`), answered on the "engine" channel as
/// `{id, result}` or `{id, error}`. Before the runtime has started, `launch` answers with the current step (postgres.rs
/// sends its own meanwhile) and the rest say climbOS isn't ready yet.
pub fn answer_line(app: &AppHandle, line: &str) {
    let Ok(v) = serde_json::from_str::<Value>(line) else { return };
    let method = v.get("method").and_then(Value::as_str).unwrap_or("").to_string();
    let id = v.get("id").cloned().unwrap_or(Value::Null);
    let params = v.get("params").cloned().unwrap_or(Value::Null);
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let out = if METHODS.contains(&method.as_str()) { answer(&app, &method, &params).await } else { Err(format!("climbOS doesn't answer {method:?}.")) };
        let out = match out {
            Ok(result) => json!({ "id": id, "result": result }),
            Err(error) => json!({ "id": id, "error": error }),
        };
        emit_line(&app, &out);
    });
}

/// The runtime couldn't start: the launch screen shows why, with Retry.
pub fn failed(app: &AppHandle, message: &str) {
    emit_line(app, &json!({ "event": "error", "message": message }));
}

pub fn note_started() {
    *STARTED_AT.lock().unwrap_or_else(|e| e.into_inner()) = Some(crate::sync::controller::now_ms());
}

/// The interface's bundle on climbos:// (app_scheme.rs found it at launch, or `<resources>/dist-web/apps/web/desktop`)
/// and its Content Security Policy from api::csp.
pub fn configure_bundle(app: &AppHandle) -> bool {
    if crate::app_scheme::ui_configured() {
        return true;
    }
    let Ok(res) = app.path().resource_dir() else { return false };
    let root = res.join("dist-web").join("apps").join("web").join("desktop");
    let Ok(html) = std::fs::read_to_string(root.join("index.html")) else { return false };
    let csp = crate::api::csp::content_security_policy(&html, crate::api::csp::dsn());
    crate::app_scheme::configure(&json!({ "event": "app_ui", "root": root, "csp": csp }).to_string())
}
