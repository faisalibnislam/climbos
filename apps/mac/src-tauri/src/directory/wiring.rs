//! The app's wiring for an open Directory (what src/engine/window-main.ts hands openDirectory, and its launch check):
//! - the AI clean-up's local models, throttle, title-vector hand-off and installed models (ai_clean::set_deps), from
//!   the native models manager, as the engine's `aiClean:` deps;
//! - enrichment's helpers (enrich::set_enrich_deps): Reacher from Admin › API keys and the shared web-search service
//!   with its cache and usage rows (searchFor(db)(null): no workspace, no monthly cap);
//! - manual runs' per-Mac pause (enrich_now::set_run_gate): Admin › Devices' controls, as compute/index.ts setRunGate;
//! - the company enrichment's Directory domain (tasks::enrich hooks): the merged Directory's companyDomain;
//! - CLIMBOS_DIRECTORY_CHECK=<csv file>: the launch check (check.rs), once Postgres and the Directory are up.

use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

use climbos_directory::aiclean::models::{CleanModels, Entity, Has, Versions};
use serde_json::{json, Value};

use super::ai_clean::{self, AiCleanDeps};
use super::enrich::{self, EnrichDeps, SearchResult, WebSearchService};
use super::enrich_now;
use super::local::LocalDirectory;
use super::pg::Pg;
use crate::models::catalog::ModelEntry;

/// Connects the app's hooks for this Directory (called from LocalDirectory::connect_app_hooks).
pub fn connect(dir: &Arc<LocalDirectory>) {
    let data_dir = enrich::data_dir_of(dir);
    ai_clean::set_deps(ai_clean_deps(data_dir));
    enrich::set_enrich_deps(Some(Arc::new(|d: &LocalDirectory| enrich_deps(&d.pg, &enrich::data_dir_of(d)))));
    enrich_now::set_run_gate(Some(run_gate(dir.pg.clone())));
    // Company names: the app's HTTP client and local model, and the background pass behind compute.status.
    super::company_names::set_name_deps(Some(Arc::new(super::company_names::app_deps)));
    super::company_names::install(dir);
    let me = Arc::downgrade(dir);
    let names = Arc::downgrade(dir);
    crate::tasks::enrich::update_enrich_hooks(move |h| {
        // Workspace company enrichment: a company still named by its domain gets its website's name (company_names.rs).
        h.company_name = Some(Arc::new(move |domain: String| {
            let names = names.clone();
            Box::pin(async move {
                let Some(d) = names.upgrade() else { return };
                let _ = tokio::task::spawn_blocking(move || {
                    let o = super::company_names::FindOpts::default();
                    super::company_names::find_names(&d.model, &super::company_names::name_deps(), &[domain], &o)
                })
                .await;
            })
        }));
        let known = Arc::downgrade(dir);
        h.directory_emails = Some(Arc::new(move |domain: String| {
            let known = known.clone();
            Box::pin(async move {
                let Some(d) = known.upgrade() else { return vec![] };
                tokio::task::spawn_blocking(move || d.model.domain_emails(&domain, 200).unwrap_or_default()).await.unwrap_or_default()
            })
        }));
        let li = Arc::downgrade(dir);
        h.directory_linkedin = Some(Arc::new(move |url: Option<String>, email: Option<String>| {
            let li = li.clone();
            Box::pin(async move {
                let d = li.upgrade()?;
                tokio::task::spawn_blocking(move || d.model.linkedin_person(url.as_deref(), email.as_deref()).ok().flatten().map(Value::Object)).await.ok().flatten()
            })
        }));
        h.directory_domain = Some(Arc::new(move |name: String| {
            let me = me.clone();
            Box::pin(async move {
                let d = me.upgrade()?;
                tokio::task::spawn_blocking(move || d.model.company_domain(&name).ok().flatten()).await.ok().flatten()
            })
        }));
    });
}

// ------------------------------------------------------------------------------------------------ the AI clean-up

fn block_on<F: std::future::Future>(f: F) -> F::Output {
    crate::rt::block_on(f)
}

/// `name@revision` (7 characters), as service.ts cleanModels' `ver`.
fn version_of(m: &ModelEntry) -> String {
    let f = m.files.first();
    let rev = f.map(|f| if f.hf.revision.is_empty() { f.sha256.clone() } else { f.hf.revision.clone() }).unwrap_or_default();
    format!("{}@{}", m.name, rev.chars().take(7).collect::<String>())
}

/// The local models for the clean-up (service.ts cleanModels): this Mac's installed e5 and GLiNER, and the language
/// model the router picks for "directory_clean" (an Admin's override, else the smallest that passed the model-job
/// gate within this Mac's tier; none while the models are paused).
struct AppCleanModels {
    has: Has,
    versions: Versions,
    embed: Option<(PathBuf, PathBuf)>,
    entities: Option<(PathBuf, PathBuf)>,
    llm: Option<PathBuf>,
}

fn app_clean_models() -> Option<Arc<dyn CleanModels>> {
    let manager = crate::native_models::manager()?;
    let svc = manager.d.service.clone();
    let tier = svc.tier();
    let mine = svc.for_tier_entries(&tier);
    let pick = |kind: &str| mine.iter().find(|m| m.kind == kind && svc.installed(m)).cloned();
    let onnx = |m: &ModelEntry| {
        let file = |p: &str| m.files.iter().find(|f| f.path == p).map(|f| svc.path(m, f));
        Some((file("model.onnx")?, file("tokenizer.json")?))
    };
    let (e5, gliner) = (pick("embed"), pick("entities"));
    let llm_entry = if svc.paused_because().is_some() {
        None
    } else {
        let (mode, policy) = block_on(async { (svc.mode().await, svc.policy().await) });
        let gate = manager.gate(&crate::models::catalog::catalog().model_job_gate);
        let name = policy.overrides.get("directory_clean").cloned().or_else(|| crate::models::manager::decide::pick_for(&gate, "directory_clean", &tier, &mode).map(|p| p.name));
        name.and_then(|n| svc.entry(&n)).filter(|m| svc.installed(m))
    };
    let llm = llm_entry.as_ref().and_then(|m| m.files.iter().find(|f| f.path == "model.gguf").map(|f| svc.path(m, f)));
    let embed = e5.as_ref().and_then(onnx);
    let entities = gliner.as_ref().and_then(onnx);
    let has = Has { embed: embed.is_some(), entities: entities.is_some(), llm: llm.is_some() };
    let versions = Versions { embed: e5.as_ref().map(version_of), entities: gliner.as_ref().map(version_of), llm: llm.as_ref().and(llm_entry.as_ref()).map(version_of) };
    Some(Arc::new(AppCleanModels { has, versions, embed, entities, llm }))
}

impl CleanModels for AppCleanModels {
    fn has(&self) -> Has {
        self.has
    }

    fn versions(&self) -> Versions {
        self.versions.clone()
    }

    fn embed(&self, texts: &[String]) -> Result<Vec<Vec<f32>>, String> {
        let (onnx, tok) = self.embed.as_ref().ok_or("e5 isn't installed on this Mac.")?;
        crate::models::embed_all(json!(onnx), json!(tok), texts)
    }

    fn extract_entities(&self, text: &str, labels: &[&str], threshold: f64) -> Result<Vec<Entity>, String> {
        let (onnx, tok) = self.entities.as_ref().ok_or("GLiNER isn't installed on this Mac.")?;
        let out = crate::models::handle("models.extract_entities", &json!({ "onnx": onnx, "tokenizer": tok, "text": text, "labels": labels, "threshold": threshold }), &|_| {})?;
        Ok(out
            .get("entities")
            .and_then(Value::as_array)
            .map(|a| {
                a.iter()
                    .map(|e| {
                        let text = e["text"].as_str().unwrap_or("").to_string();
                        let start = e["start"].as_u64().unwrap_or(0) as usize;
                        let end = e["end"].as_u64().map(|n| n as usize).unwrap_or(start + text.encode_utf16().count());
                        Entity { label: e["label"].as_str().unwrap_or("").into(), score: e["score"].as_f64().unwrap_or(0.0), text, start, end }
                    })
                    .collect()
            })
            .unwrap_or_default())
    }

    fn generate_json(&self, prompt: &str, schema: &Value, system: &str, max_tokens: usize) -> Option<Value> {
        let gguf = self.llm.as_ref()?;
        let out = crate::models::handle("models.generate_json", &json!({ "gguf": gguf, "prompt": prompt, "schema": schema, "system": system, "maxTokens": max_tokens }), &|_| {}).ok()?;
        out.get("json").cloned().filter(|v| !v.is_null())
    }
}

/// Why the clean-up waits before its next model batch: the Mac short of memory (or the models outside the app). Using
/// the Mac no longer stops it (owner, 2026-12-06): the Background work setting sets its pace instead (`pace`).
fn clean_paused_because() -> Option<String> {
    crate::native_models::manager().and_then(|m| m.d.service.memory_paused())
}

fn ai_clean_deps(data_dir: PathBuf) -> AiCleanDeps {
    AiCleanDeps {
        models: Some(Arc::new(app_clean_models)),
        throttle: Some(Arc::new(clean_paused_because)),
        pace: Some(Arc::new(crate::bgwork::for_job)),
        share_title_vectors: Some(Arc::new(move |titles: &[String], vectors: &[Vec<f32>]| {
            let vv = crate::search::values::ValueVectors::new(data_dir.clone(), Arc::new(|_| Box::pin(async { None })));
            let _ = block_on(vv.add_embedded("title", titles, vectors));
        })),
        models_installed: Some(Arc::new(|| {
            let svc = crate::native_models::manager()?.d.service.clone();
            let (embed, entities, llm) = svc.has(&svc.tier());
            Some(Has { embed, entities, llm })
        })),
        ..Default::default()
    }
}

// ------------------------------------------------------------------------------------------------ enrichment

/// The shared web-search service for the Directory's LinkedIn lookups (searchFor(workerDatabase(), env)(null)):
/// keys from Admin › API keys (else the environment), answers cached in web_search_cache, usage recorded without a
/// workspace. None until native Postgres is up.
fn shared_search() -> Option<WebSearchService> {
    use crate::tasks::intel::search::{load_search_keys, WebSearch};
    let db = crate::tasks::db::Db::new(crate::db::service().ok()?);
    let env = crate::tasks::env();
    let keys = block_on(async {
        let q = db.as_service().await.ok()?;
        load_search_keys(&q, &env).await.ok()
    })?;
    let available = keys.any();
    let http = crate::tasks::http::app_client();
    let search: enrich::WebSearch = Arc::new(move |query: &str| {
        let ws = WebSearch { db: &db, http: &*http, keys: &keys, workspace: String::new(), now: crate::tasks::intel::sources::real_now() };
        block_on(ws.web(query, "profile")).map(|rows| rows.into_iter().map(|r| SearchResult { title: r.title, url: r.url, snippet: r.snippet }).collect()).map_err(|e| e.message())
    });
    Some(WebSearchService { available, search })
}

/// The engine's `enrich:` deps: Reacher from Admin › API keys (else REACHER_*) and the shared web search, both read
/// when a run starts.
fn enrich_deps(pg: &Pg, data_dir: &Path) -> EnrichDeps {
    let fallback = EnrichDeps::app(pg, data_dir);
    let legacy = fallback.search_service.clone();
    EnrichDeps {
        search_service: Some(Arc::new(move || shared_search().or_else(|| legacy.as_ref().and_then(|f| f())))),
        ..fallback
    }
}

// ------------------------------------------------------------------------------------------------ the run gate

/// compute/index.ts setRunGate: this Mac's switch or the team's in Admin › Devices (controls.ts merge: the team's
/// pause, or this Mac's own).
fn run_gate(pg: Pg) -> enrich_now::RunGate {
    Arc::new(move || {
        let device = crate::runtime::get().and_then(|r| r.team()).map(|t| t.device_id)?;
        let rows = pg.query("select device_id, coalesce(paused, false) as paused from climbos_team.device_controls where device_id in ('*', $1)", &[json!(device)]).ok()?;
        let rows: Vec<Value> = rows.into_iter().map(Value::Object).collect();
        pause_reason(&rows, &device)
    })
}

/// Why manual runs wait, from Admin › Devices' rows for the team ("*") and this Mac.
fn pause_reason(rows: &[Value], device: &str) -> Option<String> {
    let paused = |id: &str| rows.iter().any(|r| r["device_id"] == json!(id) && r["paused"] == json!(true));
    if paused("*") {
        Some("Background work is paused for the whole team in Admin › Devices.".into())
    } else if paused(device) {
        Some("Background work is paused on this Mac in Admin › Devices.".into())
    } else {
        None
    }
}

// ------------------------------------------------------------------------------------------------ the launch check

/// CLIMBOS_DIRECTORY_CHECK=<csv file>: once native Postgres is up, opens the Directory and runs the launch check on a
/// thread of its own (window-main.ts runs it after the Directory opens). Its RPCs are the Directory's own, answered as
/// the platform admin check.rs finds.
pub fn start_launch_check(data_dir: &Path) {
    let Some(file) = std::env::var("CLIMBOS_DIRECTORY_CHECK").ok().filter(|f| !f.trim().is_empty()) else { return };
    let data_dir = data_dir.to_path_buf();
    std::thread::spawn(move || {
        // Up to 10 minutes for the launch to bring native Postgres up.
        let mut ready = false;
        for _ in 0..1200 {
            if crate::db::service().is_ok() {
                ready = true;
                break;
            }
            std::thread::sleep(Duration::from_millis(500));
        }
        if !ready {
            eprintln!("[directory] check failed: native Postgres didn't start");
            return;
        }
        let dir = match LocalDirectory::get(&data_dir) {
            Ok(d) => d,
            Err(e) => return eprintln!("[directory] check failed: {e}"),
        };
        super::check::run_directory_check(&dir.pg, &file, &data_dir, &call_rpc);
    });
}

/// One of the app's RPCs, called as a signed-in person (`dir.rpc.get(name)!(body, caller)` in check.ts).
fn call_rpc(name: &str, body: Value, user_id: &str) -> Result<Value, String> {
    use crate::api::{auth::Caller, RpcCall, Target};
    use crate::db::Role;
    let router = crate::api::router().ok_or("The API isn't set up.")?;
    let ctx = crate::api::ctx().ok_or("The API isn't set up.")?;
    let Some(Target::Rpc(name, h)) = router.find("POST", &format!("/rest/v1/rpc/{name}")) else { return Err(format!("No RPC named {name}.")) };
    let args = match body {
        Value::Object(m) => m,
        _ => Default::default(),
    };
    let caller = Caller { role: Role::Authenticated, claims: json!({ "sub": user_id, "role": "authenticated", "aud": "authenticated" }) };
    block_on(h(RpcCall { name, args, caller, ctx })).map(|v| v.unwrap_or(Value::Null)).map_err(|e| e.text().to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn manual_runs_wait_for_the_team_pause_then_this_macs() {
        let row = |id: &str, p: bool| json!({ "device_id": id, "paused": p });
        assert_eq!(pause_reason(&[], "mac-1"), None);
        assert_eq!(pause_reason(&[row("mac-2", true)], "mac-1"), None);
        assert_eq!(pause_reason(&[row("mac-1", true)], "mac-1").as_deref(), Some("Background work is paused on this Mac in Admin › Devices."));
        assert_eq!(pause_reason(&[row("mac-1", true), row("*", true)], "mac-1").as_deref(), Some("Background work is paused for the whole team in Admin › Devices."));
        assert_eq!(pause_reason(&[row("*", false), row("mac-1", false)], "mac-1"), None);
    }

    #[test]
    fn model_versions_are_name_and_seven_characters() {
        let m: ModelEntry = serde_json::from_value(json!({
            "name": "e5-small", "label": "", "purpose": "", "kind": "embed", "licence": "", "source": "",
            "files": [{ "path": "model.onnx", "sha256": "abcdef0123456789", "size": 1, "hf": { "repo": "r", "revision": "614241f9a2", "file": "f" } }],
            "minTier": "8gb", "defaultFor": [], "params": 0, "activeParams": 0, "memory": 0
        }))
        .unwrap();
        assert_eq!(version_of(&m), "e5-small@614241f");
    }
}
