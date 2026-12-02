//! The native-models slice switched on (docs/native-rust-plan.md section 3): the models manager, smart search and its
//! value indexer, the alerts notifier, Admin › Devices' local compute (compute_api.rs), and the boost governor's inputs, running in Rust instead of the Node engine.
//!
//! Who runs them is decided once, when PostgreSQL has settled (lib.rs `start`): on native PostgreSQL Rust does, and
//! the engine is told so (`CLIMBOS_RUST_OWNS=models,search,alerts,compute`) and leaves them alone; on PGlite the engine runs
//! them as before and the Rust routes aren't asked (api::handles needs native PostgreSQL). So the two never both run.
//!
//! The `/__climbos/models*` routes and the search RPCs are registered with the API router (`register`).

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, OnceLock};

use serde_json::{json, Value};
use tauri::AppHandle;

use crate::api::{ApiError, Reply, Router};
use crate::models::catalog::ModelResult;
use crate::query::BoxFut;
use crate::models::manager::{
    api::{answer, Who},
    background_gate::{background_model_wait, Reading},
    core::{Deps, GateError, GateRunInput, GateRunner, Manager, Notify},
    downloads::{Downloads, RealFetch},
    iso,
    service::{models_base_url, AppMachine, Machine, Service},
    updates::HfUpdates,
};

/// What Rust runs here (empty: the engine runs everything, as before).
static OWNED: OnceLock<Vec<&'static str>> = OnceLock::new();
static MANAGER: OnceLock<Arc<Manager>> = OnceLock::new();
/// The quality gate running now in the window: where its progress goes (the manager's bar).
static GATE_PROGRESS: std::sync::Mutex<Option<crate::models::manager::core::GateProgress>> = std::sync::Mutex::new(None);
/// A save of the manager's state is scheduled (notes of use and errors are saved within a minute, as the engine did).
static SAVE_SOON: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
static COMPUTE: OnceLock<Arc<crate::compute_api::LocalCompute>> = OnceLock::new();

/// Decides once: on native PostgreSQL, Rust owns the models manager, smart search and the alerts notifier.
pub fn owned() -> &'static [&'static str] {
    OWNED.get_or_init(|| if crate::db::service().is_ok() { vec!["models", "search", "alerts", "compute"] } else { vec![] })
}

/// `CLIMBOS_RUST_OWNS` for the engine (lib.rs start_engine).
pub fn engine_env() -> Vec<(&'static str, String)> {
    let o = owned();
    if o.is_empty() {
        vec![]
    } else {
        vec![("CLIMBOS_RUST_OWNS", o.join(","))]
    }
}

pub fn manager() -> Option<Arc<Manager>> {
    MANAGER.get().cloned()
}

/// This Mac's device id in the team: the Rust runtime's team, else `<data>/team.json`.
fn device_id(data: &Path) -> Option<String> {
    if let Some(t) = crate::runtime::get().and_then(|r| r.team()) {
        return Some(t.device_id);
    }
    let text = std::fs::read_to_string(data.join("team.json")).ok()?;
    serde_json::from_str::<Value>(&text).ok()?.get("deviceId")?.as_str().map(str::to_string)
}

fn log(prefix: &'static str) -> Arc<dyn Fn(&str) + Send + Sync> {
    Arc::new(move |m| eprintln!("[{prefix}] {m}"))
}

/// Starts what Rust owns (nothing on PGlite). Called once PostgreSQL has settled, before the engine starts.
pub fn start(app: &AppHandle, data: PathBuf) {
    wire_boost();
    if owned().is_empty() {
        return;
    }
    let Ok(db) = crate::query::app_db() else { return };
    let launched_at = iso::now_ms();
    let machine: Arc<dyn Machine> = Arc::new(AppMachine);
    let m2 = Arc::clone(&machine);
    let dir = data.clone();
    let downloads = Downloads::new(Arc::new(RealFetch), Arc::new(move || m2.free_bytes(&dir)), log("models"));
    let base = models_base_url(std::env::var("CLIMBOS_MODELS_URL").ok().as_deref());
    let service = Arc::new(Service::new(db.clone(), data.clone(), base, Arc::clone(&machine), downloads, log("models")));
    let handle = app.clone();
    let notify: Notify = Arc::new(move |title, body, link| {
        let _ = crate::alerts::notify(&handle, &json!({ "title": title, "body": body, "link": link }));
    });
    let team_dir = data.clone();
    let manager = Manager::new(Deps {
        service: Arc::clone(&service),
        db: db.clone(),
        device_id: Arc::new(move || device_id(&team_dir)),
        notify: Some(notify),
        log: log("models"),
        now: Arc::new(iso::now_ms),
        launched_at,
        updates: HfUpdates::app().ok().map(|u| Arc::new(u) as Arc<dyn crate::models::manager::core::UpdateChecker>),
        // The quality gate runs the AI features' own code, still TypeScript, in the background window (models-gate.ts).
        gate: Some(Arc::new(WindowGate(app.clone()))),
    });
    let _ = MANAGER.set(Arc::clone(&manager));
    let m = Arc::clone(&manager);
    tauri::async_runtime::spawn(async move {
        m.load().await;
        m.start();
    });
    start_compute(&manager, db.clone(), data.clone());
    start_search(Arc::clone(&service), data.clone(), launched_at);
    start_alerts(app, db);
}

/// Admin › Devices' side of this Mac: its pause to the idle monitor, and the capability report (compute_api.rs).
fn start_compute(manager: &Arc<Manager>, db: crate::query::Db, data: PathBuf) {
    let m = Arc::clone(manager);
    let models: Arc<dyn Fn() -> Vec<String> + Send + Sync> = Arc::new(move || m.entries().into_iter().filter(|e| m.d.service.installed(e)).map(|e| e.name).collect());
    let dir = data.clone();
    let compute = crate::compute_api::LocalCompute::new(db, Arc::new(crate::compute_api::AppMonitor), Arc::new(move || device_id(&dir)), data, models);
    compute.start(log("compute"));
    let _ = COMPUTE.set(compute);
}

fn start_search(service: Arc<Service>, data: PathBuf, launched_at: i64) {
    use crate::search::{configure, e5_embed, may_index, qwen_generate, start_indexer, values::ValueVectors, SearchDeps};
    let e5 = service.entry("e5-small");
    let files = |m: &crate::models::catalog::ModelEntry, p: &str| m.files.iter().find(|f| f.path == p).map(|f| service.path(m, f));
    let embed = e5.as_ref().and_then(|m| Some(e5_embed(files(m, "model.onnx")?, files(m, "tokenizer.json")?)));
    let tier = service.tier();
    let gguf = service.for_tier_entries(&tier).into_iter().find(|m| m.kind == "llm").and_then(|m| files(&m, "model.gguf"));
    let values = embed.clone().map(|e| Arc::new(ValueVectors::new(data.clone(), e)).nearest_fn());
    configure(SearchDeps { values, embed: embed.clone(), generate: gguf.map(qwen_generate), directory_search: None, meaning_ms: 1_500, model_ms: 2_500, log: Some(log("search")) });
    let Some(embed) = embed else { return };
    let svc = Arc::clone(&service);
    let can_run: crate::search::values::CanRun = Arc::new(move || {
        let svc = Arc::clone(&svc);
        Box::pin(async move {
            let reading = svc.machine.reading();
            let status = svc.read_status(30_000);
            let r = status.map(|s| Reading { hid_idle_ms: reading.as_ref().and_then(|r| r.get("hidIdleMs")).and_then(Value::as_u64), on_battery: Some(s.on_battery) });
            let gate = background_model_wait(launched_at, iso::now_ms(), r);
            let on = svc.switches().await.get("search").copied().unwrap_or(false);
            let e5 = svc.entry("e5-small").is_some_and(|m| svc.installed(&m));
            may_index(gate.as_deref(), svc.paused_because().as_deref(), on, e5)
        })
    });
    let small = crate::api::ctx().map(crate::search::small_from_db);
    // The Directory's titles once native-directory provides its side (search::directory_titles::provide).
    let titles: Arc<dyn crate::search::values::TitleSource> = crate::search::directory_titles::ProvidedTitles::new(&data);
    let _ = start_indexer(data, embed, can_run, Some(titles), small, Some(log("search")));
}

fn start_alerts(app: &AppHandle, db: crate::query::Db) {
    let handle = app.clone();
    let ctx = crate::api::ctx();
    let deps = crate::alert_notifier::Deps {
        db,
        notify: Some(Arc::new(move |p: &Value| crate::alerts::notify(&handle, p))),
        user_id: Arc::new(move || {
            let ctx = ctx.clone();
            Box::pin(async move {
                let ctx = ctx?;
                crate::api::auth::person(&ctx).await.ok().flatten().map(|p| p.id)
            })
        }),
        log: log("alerts"),
    };
    let _ = crate::alert_notifier::start(deps, crate::alert_notifier::NOTIFY_EVERY);
}

/// Feeds the boost governor (climbos_directory::boost) from compute.rs's idle and power monitor, and applies its
/// limits to the ONNX models' threads. A keyword index build reads `index_resources(governor())` when it starts, as
/// before (fixed for the build once it starts).
fn wire_boost() {
    use climbos_directory::boost::{governor, BoostWiring, Conditions, Power, Thermal};
    let read = Arc::new(|| -> Option<Conditions> {
        let r = crate::compute::handle("compute.status", &json!({})).ok()?.get("reading").cloned()?;
        let power = match r.get("power").and_then(Value::as_str) {
            Some("ac") => Power::Ac,
            Some("battery") => Power::Battery,
            Some("ups") => Power::Ups,
            _ => Power::Unknown,
        };
        let thermal = match r.get("thermal").and_then(Value::as_str) {
            Some("nominal") => Thermal::Nominal,
            Some("fair") => Thermal::Fair,
            Some("serious") => Thermal::Serious,
            Some("critical") => Thermal::Critical,
            _ => Thermal::Unknown,
        };
        Some(Conditions { power, hid_idle_ms: r.get("hidIdleMs").and_then(Value::as_u64), low_power: r.get("lowPower").and_then(Value::as_bool).unwrap_or(false), thermal })
    });
    let apply = Arc::new(|l: &climbos_directory::boost::Limits| crate::models::handle("models.threads", &json!({ "intra": l.model_threads }), &|_| {}).map(|_| ()));
    governor().configure(Some(BoostWiring { read, apply_shell: Some(apply) }));
}

/// The idle monitor saw someone touch the Mac (compute.rs): a boosted heavy job drops back at once.
pub fn input() {
    climbos_directory::boost::governor().input();
}

// ------------------------------------------------------------------------------------------------ notes from model calls

/// `models.note {name, error?}`: a model call in the window or the engine used `name` (and failed with `error`). Errors
/// count toward the automatic rollback after a switch (three in seven days put the previous version back).
pub fn note(params: &Value) -> Value {
    let Some(m) = manager() else { return json!({ "noted": false }) };
    let Some(name) = params.get("name").and_then(Value::as_str).filter(|n| !n.is_empty()) else { return json!({ "noted": false }) };
    match params.get("error").and_then(Value::as_str) {
        Some(e) => m.note_error(name, e),
        None => m.note_used(name),
    }
    if !SAVE_SOON.swap(true, std::sync::atomic::Ordering::SeqCst) {
        tauri::async_runtime::spawn(async move {
            tokio::time::sleep(std::time::Duration::from_secs(60)).await;
            SAVE_SOON.store(false, std::sync::atomic::Ordering::SeqCst);
            m.save_if_dirty().await;
        });
    }
    json!({ "noted": true })
}

/// `models.gate_progress {done, total, what, slow}`: the window's quality gate moving the manager's bar.
pub fn gate_progress(params: &Value) -> Value {
    let Some(p) = GATE_PROGRESS.lock().unwrap().clone() else { return json!({ "running": false }) };
    let n = |k: &str| params.get(k).and_then(Value::as_u64).unwrap_or(0);
    p(n("done"), n("total"), params.get("what").and_then(Value::as_str).unwrap_or(""), params.get("slow").and_then(Value::as_str));
    json!({ "running": true })
}

// ------------------------------------------------------------------------------------------------ the quality gate

/// The models quality gate, run by the background window (src/window/models-gate.ts) over the bridge: the AI features'
/// own code and labelled cases are TypeScript; the language model runs in this app (`models.generate`).
struct WindowGate(AppHandle);

impl WindowGate {
    async fn ask(&self, command: &'static str, params: Value, wait: std::time::Duration) -> Result<Value, String> {
        let app = self.0.clone();
        tokio::task::spawn_blocking(move || crate::background::window_request(&app, command, params, wait)).await.map_err(|e| e.to_string())?
    }
}

impl GateRunner for WindowGate {
    fn gated(&self) -> BoxFut<'_, Vec<String>> {
        Box::pin(async move {
            let v = self.ask("window.models.gated", json!({}), std::time::Duration::from_secs(60)).await.unwrap_or(Value::Null);
            serde_json::from_value(v).unwrap_or_default()
        })
    }

    fn run(&self, input: GateRunInput) -> BoxFut<'_, Result<BTreeMap<String, ModelResult>, GateError>> {
        Box::pin(async move {
            if (input.stopped)() {
                return Err(GateError::Stopped);
            }
            (input.progress)(0, 1, &format!("Quality check for {}", input.name), None);
            // The window sends its progress with `models.gate_progress` while it runs.
            *GATE_PROGRESS.lock().unwrap() = Some(Arc::clone(&input.progress));
            let params = json!({ "name": input.name, "tier": input.tier, "bytes": input.bytes, "params": input.params, "activeParams": input.active_params, "gguf": input.gguf.display().to_string(), "features": input.features });
            // A gate runs every labelled example through the model: allow it hours.
            let v = self.ask("window.models.gate", params, std::time::Duration::from_secs(6 * 3600)).await;
            *GATE_PROGRESS.lock().unwrap() = None;
            let v = v.map_err(GateError::Failed)?;
            if (input.stopped)() {
                return Err(GateError::Stopped);
            }
            serde_json::from_value(v).map_err(|e| GateError::Failed(format!("The quality check's answer couldn't be read: {e}")))
        })
    }
}

// ------------------------------------------------------------------------------------------------ routes

async fn models_route(req: crate::api::Request) -> Result<Reply, ApiError> {
    req.caller.signed_in()?;
    let Some(m) = manager() else { return Ok(Reply::message(503, "Still starting.")) };
    let can_manage = req.ctx.query_as(&req.caller, "select public.is_team_admin() as ok", &[]).await.map(|r| r.first().and_then(|x| x.get("ok")).and_then(Value::as_bool) == Some(true)).unwrap_or(false);
    let who = Who { can_manage, actor: req.caller.sub().map(str::to_string), name: req.caller.display_name() };
    let body = req.json()?;
    let (status, out) = answer(&m, None, &req.method, &req.path, &body, &who).await;
    Ok(Reply::json(status, out))
}

async fn compute_route(req: crate::api::Request) -> Result<Reply, ApiError> {
    req.caller.signed_in()?;
    let Some(compute) = COMPUTE.get().cloned() else { return Ok(Reply::message(503, "Still starting.")) };
    let is_admin = req.ctx.query_as(&req.caller, "select public.is_team_admin() as ok", &[]).await.map(|r| r.first().and_then(|x| x.get("ok")).and_then(Value::as_bool) == Some(true)).unwrap_or(false);
    let relay = crate::api::budget::app_relay();
    let r2 = Arc::clone(&relay);
    let deps = crate::compute_api::ApiDeps {
        db: compute.db.clone(),
        this_device: (compute.device_id)(),
        compute: Some(compute),
        budget: Some(Arc::new(move || {
            let r = Arc::clone(&relay);
            Box::pin(async move { r.status().await })
        })),
        last_refusal: Arc::new(move || r2.last_refusal.lock().unwrap().clone()),
        is_admin,
        email: req.caller.email().map(str::to_string),
    };
    let body = req.json()?;
    let (status, out) = crate::compute_api::compute_api(&req.method, &body, &deps).await;
    Ok(Reply::json(status, out))
}

pub fn register(r: &mut Router) {
    r.any("/__climbos/devices/compute", compute_route);
    r.any("/__climbos/models", models_route);
    r.prefix("/__climbos/models/", models_route);
    crate::search::register(r);
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::api::auth::Caller;
    use crate::api::tests::{block, ctx_with, person, req, scratch};

    #[test]
    fn the_routes_and_rpcs_are_registered() {
        let r = crate::api::build();
        for (m, p) in [("GET", "/__climbos/devices/compute"), ("GET", "/__climbos/models"), ("POST", "/__climbos/models/install"), ("GET", "/__climbos/models/voice"), ("POST", "/__climbos/models/voice/transcribe")] {
            assert!(r.find(m, p).is_some(), "{m} {p}");
        }
        let rpcs = r.rpc_names();
        for name in ["climbos_smart_parse", "climbos_smart_palette", "climbos_similar_companies"] {
            assert!(rpcs.iter().any(|n| n == name), "{name}");
        }
    }

    #[test]
    fn signed_out_is_refused_and_still_starting_says_so() {
        let dir = scratch("native-models");
        let ctx = ctx_with(&dir, None);
        let r = crate::api::build();
        let out = block(r.answer(req(&ctx, "GET", "/__climbos/models", "", Caller::anon())));
        assert_eq!(out.status, 401);
        // No manager in tests: the page is told the app is still starting, as the engine said.
        let out = block(r.answer(req(&ctx, "GET", "/__climbos/models/voice", "", person())));
        assert_eq!((out.status, out.body_json()), (503, json!({ "message": "Still starting." })));
    }

    #[test]
    fn the_window_gates_progress_moves_the_bar_and_notes_wait_for_the_manager() {
        let seen = Arc::new(std::sync::Mutex::new(vec![]));
        let s2 = Arc::clone(&seen);
        *GATE_PROGRESS.lock().unwrap() = Some(Arc::new(move |done, total, what: &str, slow: Option<&str>| s2.lock().unwrap().push((done, total, what.to_string(), slow.map(str::to_string)))));
        assert_eq!(gate_progress(&json!({ "done": 3, "total": 40, "what": "Example 3 of 39: plan explain", "slow": null })), json!({ "running": true }));
        assert_eq!(*seen.lock().unwrap(), vec![(3, 40, "Example 3 of 39: plan explain".to_string(), None)]);
        *GATE_PROGRESS.lock().unwrap() = None;
        assert_eq!(gate_progress(&json!({ "done": 4 })), json!({ "running": false }));
        // No manager in tests (PGlite, or still starting): notes are let go.
        assert_eq!(note(&json!({ "name": "qwen3.5-4b", "error": "bad" })), json!({ "noted": false }));
    }

    #[test]
    fn device_id_comes_from_team_json() {
        let dir = scratch("native-models-team");
        assert_eq!(device_id(&dir), None);
        std::fs::write(dir.join("team.json"), r#"{"deviceId":"mac-1"}"#).unwrap();
        assert_eq!(device_id(&dir).as_deref(), Some("mac-1"));
    }
}
