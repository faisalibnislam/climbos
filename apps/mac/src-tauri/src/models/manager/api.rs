//! `/__climbos/models` for Admin › Local AI models and the assistant's voice (src/engine/models/api.ts), with the
//! same paths, statuses and JSON:
//!
//!   GET  /__climbos/models                       this Mac's tier, models, downloads, switches, the router (`ai`), the manager
//!   POST /__climbos/models/install {name}        a download, ahead of background work (Owners and Admins)
//!   POST /__climbos/models/cancel {name?}        stops that download (or the one running); it resumes next time
//!   POST /__climbos/models/remove {name}         deletes the model's files; remembered on this Mac
//!   POST /__climbos/models/remove-previous {name}, remove-candidate {key}, retry-candidate {key}, cleanup,
//!        remove-unused, switches {step: bool}, ai {mode?, chain?, limits?}, install-recommended, check,
//!        recheck {name}, gate {name}, switch {key}, rollback {name}, policy {…}, override {feature, model|null}
//!   GET  /__climbos/models/voice                 the voice model's state (anyone signed in)
//!   POST /__climbos/models/voice/install, voice/cancel, voice/transcribe {audio}

use std::sync::Arc;
use std::time::Duration;

use serde_json::{json, Map, Value};

use crate::models::catalog::catalog;

use super::ai_admin::{ai_admin_view, save_ai_settings, TeamBudget};
use super::core::Manager;
use super::downloads::Priority;

/// Who is asking: whether they may change anything, their id and their name for "Removed by …".
pub struct Who {
    pub can_manage: bool,
    pub actor: Option<String>,
    pub name: Option<String>,
}

async fn view(m: &Manager, can_manage: bool, relay: Option<&TeamBudget>, extra: Map<String, Value>) -> Value {
    let mut out = match serde_json::to_value(m.d.service.view().await) {
        Ok(Value::Object(o)) => o,
        _ => Map::new(),
    };
    out.insert("canManage".into(), json!(can_manage));
    out.insert("ai".into(), ai_admin_view(m, relay).await);
    out.insert("manager".into(), m.view(can_manage).await);
    out.extend(extra);
    Value::Object(out)
}

fn extra(pairs: Vec<(&str, Value)>) -> Map<String, Value> {
    pairs.into_iter().map(|(k, v)| (k.to_string(), v)).collect()
}

/// One request; (status, body).
pub async fn answer(m: &Arc<Manager>, relay: Option<&TeamBudget>, method: &str, path: &str, body: &Value, who: &Who) -> (u16, Value) {
    if path == "/__climbos/models/voice" || path.starts_with("/__climbos/models/voice/") {
        return voice(m, method, path, body).await;
    }
    if method == "GET" && path == "/__climbos/models" {
        return (200, view(m, who.can_manage, relay, Map::new()).await);
    }
    if method != "POST" {
        return (405, json!({ "message": "Not allowed." }));
    }
    if !who.can_manage {
        return (403, json!({ "message": "Only Owners and Admins can change the local models." }));
    }
    let name = body.get("name").map(|v| match v {
        Value::String(s) => s.clone(),
        Value::Null => String::new(),
        other => other.to_string(),
    });
    let name = name.unwrap_or_default();
    let key = body.get("key").and_then(Value::as_str).unwrap_or("").to_string();
    let by = who.name.clone().unwrap_or_else(|| "an Admin".into());
    let actor = who.actor.clone();
    let actor_or_admin = actor.clone().unwrap_or_else(|| "admin".into());
    let v = |x: Map<String, Value>| view(m, who.can_manage, relay, x);
    let r: Result<(u16, Value), String> = async {
        Ok(match path {
            "/__climbos/models/install" => {
                m.forget_removed(&name).await;
                m.d.service.install(&name, Priority::Person).map_err(|e| e.to_string())?;
                (202, v(Map::new()).await)
            }
            "/__climbos/models/cancel" => {
                let n = body.get("name").and_then(Value::as_str).filter(|s| !s.is_empty());
                m.d.service.downloads.cancel(n);
                (200, v(Map::new()).await)
            }
            "/__climbos/models/remove" => {
                let freed = m.remove(&name, &by).await?;
                (200, v(extra(vec![("freed", json!(freed))])).await)
            }
            "/__climbos/models/remove-previous" => {
                let freed = m.remove_previous(&name).await?;
                (200, v(extra(vec![("freed", json!(freed))])).await)
            }
            "/__climbos/models/remove-candidate" => {
                let freed = m.remove_candidate(&key, &by).await?;
                (200, v(extra(vec![("freed", json!(freed))])).await)
            }
            "/__climbos/models/retry-candidate" => {
                m.retry_candidate(&key).await?;
                (202, v(Map::new()).await)
            }
            "/__climbos/models/cleanup" => {
                let (freed, cleaned) = m.cleanup(&by).await;
                (200, v(extra(vec![("freed", json!(freed)), ("cleaned", json!(cleaned))])).await)
            }
            "/__climbos/models/remove-unused" => {
                let (removed, freed, refused) = m.remove_unused(&by).await;
                (200, v(extra(vec![("freed", json!(freed)), ("removedModels", json!(removed)), ("refused", json!(refused))])).await)
            }
            "/__climbos/models/ai" => {
                save_ai_settings(&m.d.db, body, actor.as_deref()).await?;
                (200, v(Map::new()).await)
            }
            "/__climbos/models/switches" => {
                m.d.service.set_switches(body).await?;
                (200, v(Map::new()).await)
            }
            "/__climbos/models/install-recommended" => {
                let (queued, bytes, skipped) = m.download_recommended(&actor_or_admin).await;
                (202, v(extra(vec![("queued", json!(queued)), ("queuedBytes", json!(bytes)), ("skipped", json!(skipped))])).await)
            }
            "/__climbos/models/check" => {
                let (found, errors) = m.check(&actor_or_admin).await?;
                (200, v(extra(vec![("found", json!(found)), ("errors", json!(errors))])).await)
            }
            "/__climbos/models/recheck" | "/__climbos/models/gate" => {
                if m.d.service.entry(&name).is_none() {
                    return Err("No such model.".into());
                }
                // Hashing a big file or a quality check takes a while: started here, followed by the page's bar. An
                // early refusal (busy, not downloaded) still answers as an error.
                let me = Arc::clone(m);
                let (n, a) = (name.clone(), actor_or_admin.clone());
                let regate = path.ends_with("/gate");
                let run = tauri::async_runtime::spawn(async move {
                    if regate {
                        me.regate(&n, &a).await.map(|_| ())
                    } else {
                        me.recheck(&n, &a).await.map(|_| ())
                    }
                });
                tokio::time::sleep(Duration::from_millis(30)).await;
                if run.inner().is_finished() {
                    if let Ok(Err(e)) = run.await {
                        return Err(e);
                    }
                }
                (202, v(Map::new()).await)
            }
            "/__climbos/models/switch" => {
                let r = m.switch_to(&key, &actor_or_admin).await?;
                (200, v(extra(vec![("switched", json!(r))])).await)
            }
            "/__climbos/models/rollback" => {
                let r = m.rollback(&name, &actor_or_admin, "Rolled back by an Admin").await?;
                (200, v(extra(vec![("switched", json!(r))])).await)
            }
            "/__climbos/models/policy" => {
                m.set_policy(body, actor.as_deref()).await?;
                (200, v(Map::new()).await)
            }
            "/__climbos/models/override" => {
                let model = match body.get("model") {
                    None | Some(Value::Null) => None,
                    Some(Value::String(s)) if s.is_empty() => None,
                    Some(Value::String(s)) => Some(s.clone()),
                    Some(other) => Some(other.to_string()),
                };
                let feature = body.get("feature").and_then(Value::as_str).unwrap_or("");
                let (_, warning) = m.set_override(feature, model.as_deref(), actor.as_deref()).await?;
                (200, v(extra(vec![("warning", json!(warning))])).await)
            }
            _ => (404, json!({ "message": "Not found." })),
        })
    }
    .await;
    r.unwrap_or_else(|e| (400, json!({ "message": e })))
}

async fn voice(m: &Arc<Manager>, method: &str, path: &str, body: &Value) -> (u16, Value) {
    let svc = &m.d.service;
    if method == "GET" && path == "/__climbos/models/voice" {
        return (200, json!(svc.speech_status()));
    }
    if method != "POST" {
        return (405, json!({ "message": "Not allowed." }));
    }
    match path {
        "/__climbos/models/voice/install" => {
            // Someone asked for it: a removal remembered on this Mac no longer applies.
            m.forget_removed(&catalog().speech_model).await;
            svc.install_speech();
            (202, json!(svc.speech_status()))
        }
        "/__climbos/models/voice/cancel" => {
            svc.downloads.cancel(Some(&catalog().speech_model));
            (200, json!(svc.speech_status()))
        }
        "/__climbos/models/voice/transcribe" => {
            let audio = body.get("audio").and_then(Value::as_str).unwrap_or("").to_string();
            let svc = Arc::clone(svc);
            match tokio::task::spawn_blocking(move || svc.transcribe(&audio)).await {
                Ok(Ok(v)) => (200, v),
                Ok(Err(e)) => (400, json!({ "message": e })),
                Err(e) => (400, json!({ "message": e.to_string() })),
            }
        }
        _ => (404, json!({ "message": "Not found." })),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::manager::core::Deps;
    use crate::models::manager::service::tests::{empty_db, put_files, service, temp_dir, FakeMachine};
    use crate::query::fake::block_on;

    fn manager(dir: &std::path::Path) -> Arc<Manager> {
        let svc = Arc::new(service(dir, FakeMachine::new("16gb"), empty_db()));
        Manager::new(Deps { db: svc.db.clone(), service: svc, device_id: Arc::new(|| None), notify: None, log: Arc::new(|_| {}), now: Arc::new(|| 1_800_000_000_000), launched_at: 0, updates: None, gate: None })
    }

    fn admin() -> Who {
        Who { can_manage: true, actor: Some("u1".into()), name: Some("Ann".into()) }
    }

    #[test]
    fn members_see_admins_change() {
        let dir = temp_dir("api-roles");
        let m = manager(&dir);
        let member = Who { can_manage: false, actor: Some("u2".into()), name: None };
        let (s, v) = block_on(answer(&m, None, "GET", "/__climbos/models", &Value::Null, &member));
        assert_eq!(s, 200);
        assert_eq!(v["canManage"], false);
        assert!(v["manager"]["team"].is_null());
        assert!(v["ai"]["features"].is_array());
        assert!(v["models"].is_array() && v["steps"].is_array());
        let (s, v) = block_on(answer(&m, None, "POST", "/__climbos/models/remove", &json!({ "name": "e5-small" }), &member));
        assert_eq!((s, v), (403, json!({ "message": "Only Owners and Admins can change the local models." })));
        assert_eq!(block_on(answer(&m, None, "DELETE", "/__climbos/models", &Value::Null, &admin())).0, 405);
        assert_eq!(block_on(answer(&m, None, "POST", "/__climbos/models/nope", &Value::Null, &admin())).0, 404);
    }

    #[test]
    fn remove_is_remembered_and_reported() {
        let dir = temp_dir("api-remove");
        let m = manager(&dir);
        let e5 = m.d.service.entry("e5-small").unwrap();
        put_files(&dir, &e5, true);
        let (s, v) = block_on(answer(&m, None, "POST", "/__climbos/models/remove", &json!({ "name": "e5-small" }), &admin()));
        assert_eq!(s, 200);
        assert!(v["freed"].as_u64().unwrap() >= e5.bytes());
        assert_eq!(m.snapshot().removed["e5-small"].by, "Ann");
        let row = v["manager"]["models"].as_array().unwrap().iter().find(|x| x["name"] == "e5-small").unwrap().clone();
        assert_eq!(row["removed"]["by"], "Ann");
        assert_eq!(row["status"], "not_downloaded");
        let (s, v) = block_on(answer(&m, None, "POST", "/__climbos/models/remove", &json!({ "name": "nope" }), &admin()));
        assert_eq!((s, v), (400, json!({ "message": "No such model." })));
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn errors_come_back_as_messages() {
        let dir = temp_dir("api-errors");
        let m = manager(&dir);
        let (s, v) = block_on(answer(&m, None, "POST", "/__climbos/models/rollback", &json!({ "name": "e5-small" }), &admin()));
        assert_eq!((s, v), (400, json!({ "message": "Nothing to roll back: the previous version is kept for 7 days after a switch." })));
        let (s, v) = block_on(answer(&m, None, "POST", "/__climbos/models/override", &json!({ "feature": "nope", "model": "x" }), &admin()));
        assert_eq!((s, v), (400, json!({ "message": "No such feature." })));
        let (s, v) = block_on(answer(&m, None, "POST", "/__climbos/models/ai", &json!({ "mode": "turbo" }), &admin()));
        assert_eq!((s, v), (400, json!({ "message": "Choose Balanced, Faster or Higher quality." })));
        let (s, v) = block_on(answer(&m, None, "POST", "/__climbos/models/switch", &json!({ "key": "k" }), &admin()));
        assert_eq!((s, v), (400, json!({ "message": "No such candidate." })));
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn errors_from_model_calls_put_the_previous_version_back() {
        let dir = temp_dir("api-rollback");
        let m = manager(&dir);
        let at = crate::models::manager::iso::format(1_800_000_000_000 - 3_600_000);
        m.st().rollbacks.insert("qwen3.5-4b".into(), crate::models::manager::types::Rollback { switch_id: "s".into(), model: "qwen3.5-4b".into(), at, previous: None, previous_measured: None, superseded: vec![], errors: 0, last_error_at: None });
        // Not the model's fault: not counted.
        m.note_error("qwen3.5-4b", "Not enough free memory to load it");
        for _ in 0..3 {
            m.note_error("qwen3.5-4b", "The answer failed its checks");
        }
        assert_eq!(m.snapshot().rollbacks["qwen3.5-4b"].errors, 3);
        block_on(m.housekeeping());
        let s = m.snapshot();
        assert!(s.rollbacks.is_empty());
        assert_eq!(s.history.last().unwrap().kind, "rollback");
        assert_eq!(s.history.last().unwrap().reason, "3 errors with the new version since the switch");
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn voice_status_and_transcribe() {
        let dir = temp_dir("api-voice");
        let m = manager(&dir);
        let who = Who { can_manage: false, actor: None, name: None };
        let (s, v) = block_on(answer(&m, None, "GET", "/__climbos/models/voice", &Value::Null, &who));
        assert_eq!(s, 200);
        assert_eq!(v["installed"], false);
        assert_eq!(v["available"], true);
        let (s, v) = block_on(answer(&m, None, "POST", "/__climbos/models/voice/transcribe", &json!({ "audio": "AAAA" }), &who));
        assert_eq!((s, v), (400, json!({ "message": "The speech model isn't downloaded yet." })));
        let speech = m.d.service.entry(&catalog().speech_model).unwrap();
        put_files(&dir, &speech, true);
        let (s, v) = block_on(answer(&m, None, "POST", "/__climbos/models/voice/transcribe", &json!({ "audio": "AAAA" }), &who));
        assert_eq!((s, v["text"].clone()), (200, json!("hello")));
        let (s, v) = block_on(answer(&m, None, "POST", "/__climbos/models/voice/transcribe", &json!({ "audio": "not base64!" }), &who));
        assert_eq!((s, v), (400, json!({ "message": "That recording can't be read (two minutes at most)." })));
        let _ = std::fs::remove_dir_all(dir);
    }
}
