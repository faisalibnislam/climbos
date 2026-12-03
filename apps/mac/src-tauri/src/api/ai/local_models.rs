//! The router's local side on native-models' Rust models manager (apps/mac/src/engine/models/ai-local.ts and
//! packages/plan/src/ai/local/model.ts): which local model a feature runs on now (decide.rs route_ai with this Mac's
//! tier, mode, pause, installed and loaded models, the gate and the Admins' overrides), and the model itself, the
//! shell's llama.cpp (`models.generate`) with a JSON grammar. One answer at a time; a person waiting goes ahead of
//! background work.

use std::collections::VecDeque;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};

use serde_json::{json, Value};
use tokio::sync::oneshot;

use super::data::TokenUsage;
use super::local::{local_feature, LocalAi, Route};
use super::models::Provider;
use super::provider::{parse_json_text, CallError, CallOptions, Generated, Model, Msg, OnText};
use crate::api::jobs::Abort;
use crate::api::BoxFuture;
use crate::models::catalog::catalog;
use crate::models::manager::core::Manager;
use crate::models::manager::decide::{route_ai, Route as ManagerRoute, Runtime};

const JSON_RULE: &str = "Answer with one JSON object that matches this JSON Schema. Follow each field's description. Write only facts given to you.";

/// One answer at a time; interactive callers ahead of background ones (ai-local.ts LlmQueue).
/// Whether a call is running, and who waits (interactive or not) with how to wake them.
type QueueState = (bool, VecDeque<(bool, oneshot::Sender<()>)>);

#[derive(Default)]
pub struct LlmQueue {
    state: Mutex<QueueState>,
}

impl LlmQueue {
    pub async fn enter(&self, interactive: bool) {
        let rx = {
            let mut st = self.state.lock().unwrap_or_else(|e| e.into_inner());
            if !st.0 {
                st.0 = true;
                return;
            }
            let (tx, rx) = oneshot::channel();
            let at = if interactive { st.1.iter().position(|w| !w.0).unwrap_or(st.1.len()) } else { st.1.len() };
            st.1.insert(at, (interactive, tx));
            rx
        };
        let _ = rx.await;
    }

    pub fn leave(&self) {
        let mut st = self.state.lock().unwrap_or_else(|e| e.into_inner());
        // Hand the turn straight to the next waiter (busy stays true), or free it.
        while let Some((_, tx)) = st.1.pop_front() {
            if tx.send(()).is_ok() {
                return;
            }
        }
        st.0 = false;
    }

    pub fn queued(&self) -> usize {
        self.state.lock().unwrap_or_else(|e| e.into_inner()).1.len()
    }
}

/// native-models' manager as the router's local port.
pub struct ModelsPort {
    pub manager: Arc<Manager>,
    pub queue: Arc<LlmQueue>,
}

impl LocalAi for ModelsPort {
    fn route(&self, feature: &str) -> BoxFuture<Route> {
        let (m, feature) = (self.manager.clone(), feature.to_string());
        Box::pin(async move {
            let service = m.d.service.clone();
            let status = service.read_status(5_000);
            let tier = status.as_ref().map(|s| s.tier.clone()).unwrap_or_else(|| "8gb".into());
            let installed: Vec<String> = service.llms_within(&tier).into_iter().filter(|e| service.installed(e)).map(|e| e.name).collect();
            // The loaded language model, by its file.
            let loaded = status.as_ref().and_then(|s| s.loaded.iter().find(|(kind, _)| kind == "llm").map(|(_, key)| key.clone())).and_then(|key| {
                service.entries().iter().find(|e| e.kind == "llm" && e.files.first().is_some_and(|f| service.path(e, f).display().to_string() == key)).map(|e| e.name.clone())
            });
            let mode = service.mode().await;
            let paused = service.paused_because();
            let gate = m.gate(&catalog().local_ai_gate);
            let overrides = service.policy().await.overrides;
            let runtime = Runtime { tier: &tier, paused: paused.as_deref(), installed: &installed, loaded: loaded.as_deref() };
            match route_ai(&feature, &mode, &runtime, &gate, overrides.get(&feature).map(String::as_str)) {
                ManagerRoute::Local { model, why } => Route::Local { model, why },
                ManagerRoute::Cloud { reason, detail, .. } => Route::Cloud { reason: reason.to_string(), detail },
            }
        })
    }

    fn model(&self, name: &str, feature: &str) -> Arc<dyn Model> {
        let service = self.manager.d.service.clone();
        let gguf = service.entry(name).filter(|e| e.kind == "llm").and_then(|e| e.files.first().map(|f| service.path(&e, f)));
        let (interactive, max_tokens) = local_feature(feature).map(|f| (f.0, f.2)).unwrap_or((false, 1500));
        Arc::new(LocalModel { name: name.into(), gguf, interactive, max_tokens, queue: self.queue.clone(), manager: self.manager.clone() })
    }

    fn tier(&self) -> BoxFuture<Option<String>> {
        let s = self.manager.d.service.clone();
        Box::pin(async move { Some(s.tier()) })
    }
}

/// One local language model, as the router calls it.
pub struct LocalModel {
    pub name: String,
    pub gguf: Option<PathBuf>,
    pub interactive: bool,
    pub max_tokens: u32,
    pub queue: Arc<LlmQueue>,
    pub manager: Arc<Manager>,
}

/// The call as chat turns, the JSON rule and schema added to the system turn (model.ts toMessages).
pub fn local_messages(opts: &CallOptions) -> Vec<Value> {
    let mut system = opts.system.clone();
    if let Some(schema) = &opts.schema {
        let mut s = schema.clone();
        if let Some(o) = s.as_object_mut() {
            o.remove("$schema");
        }
        let note = format!("{JSON_RULE}\n{s}");
        system = Some(match system {
            Some(t) => format!("{t}\n\n{note}"),
            None => note,
        });
    }
    let mut out: Vec<Value> = system.into_iter().map(|t| json!({ "role": "system", "content": t })).collect();
    for m in &opts.messages {
        match m {
            Msg::User(t) if !t.is_empty() => out.push(json!({ "role": "user", "content": t })),
            Msg::Assistant { text, .. } if !text.is_empty() => out.push(json!({ "role": "assistant", "content": text })),
            _ => {}
        }
    }
    out
}

impl Model for LocalModel {
    fn provider(&self) -> Provider {
        Provider::Local
    }

    fn model_id(&self) -> String {
        self.name.clone()
    }

    fn generate(&self, opts: CallOptions, _on_text: Option<OnText>, _abort: Abort) -> BoxFuture<Result<Generated, CallError>> {
        let Some(gguf) = self.gguf.clone() else {
            let name = self.name.clone();
            return Box::pin(async move { Err(CallError::new(None, format!("No local model called {name}."))) });
        };
        let (queue, interactive, name, manager) = (self.queue.clone(), self.interactive, self.name.clone(), self.manager.clone());
        let max_tokens = opts.max_tokens.min(self.max_tokens).max(1);
        let messages = local_messages(&opts);
        let schema = opts.schema.clone().map(|mut s| {
            if let Some(o) = s.as_object_mut() {
                o.remove("$schema");
            }
            s
        });
        Box::pin(async move {
            queue.enter(interactive).await;
            let service = manager.d.service.clone();
            service.track_start(&name);
            let mut params = json!({ "gguf": gguf.display().to_string(), "messages": messages, "maxTokens": max_tokens, "ctx": 16_384 });
            if let Some(s) = &schema {
                params["schema"] = s.clone();
            }
            let out = tauri::async_runtime::spawn_blocking(move || crate::models::handle("models.generate", &params, &|_| {})).await;
            service.track_end(&name);
            queue.leave();
            let r = out.map_err(|_| CallError::new(None, "the local model stopped unexpectedly"))?.map_err(|e| CallError::new(None, e))?;
            let text = r["text"].as_str().unwrap_or("").to_string();
            let cut = r["cut"] == true;
            Ok(Generated {
                object: schema.as_ref().and_then(|_| parse_json_text(&text)),
                text,
                tool_calls: Vec::new(),
                usage: TokenUsage { input_tokens: r["promptTokens"].as_u64().unwrap_or(0), output_tokens: r["tokens"].as_u64().unwrap_or(0) },
                finish_reason: if cut { "length".into() } else { "stop".into() },
                replay: None,
            })
        })
    }
}

/// The app's one queue for local answers (the router's calls and the models manager's quality gate).
pub fn app_queue() -> Arc<LlmQueue> {
    use std::sync::OnceLock;
    static QUEUE: OnceLock<Arc<LlmQueue>> = OnceLock::new();
    QUEUE.get_or_init(Default::default).clone()
}

/// The app's port, once native-models' manager runs (it starts with native PostgreSQL).
pub fn app_port() -> Option<Arc<dyn LocalAi>> {
    let manager = crate::native_models::manager()?;
    Some(Arc::new(ModelsPort { manager, queue: app_queue() }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_queue_lets_people_go_first() {
        tauri::async_runtime::block_on(async {
            let q = Arc::new(LlmQueue::default());
            q.enter(false).await;
            let order = Arc::new(Mutex::new(Vec::new()));
            let mut handles = Vec::new();
            for (who, interactive) in [("background", false), ("person", true)] {
                let (q, order) = (q.clone(), order.clone());
                handles.push(tauri::async_runtime::spawn(async move {
                    q.enter(interactive).await;
                    order.lock().unwrap().push(who);
                    q.leave();
                }));
                tokio::time::sleep(std::time::Duration::from_millis(30)).await;
            }
            assert_eq!(q.queued(), 2);
            q.leave();
            for h in handles {
                h.await.unwrap();
            }
            assert_eq!(*order.lock().unwrap(), vec!["person", "background"]);
        });
    }

    #[test]
    fn local_prompts_carry_the_schema() {
        let opts = CallOptions { system: Some("Be brief.".into()), messages: vec![Msg::User("Hi".into())], schema: Some(json!({ "$schema": "x", "type": "object" })), tools: vec![], max_tokens: 100, temperature: None };
        let m = local_messages(&opts);
        assert_eq!(m[0]["content"], format!("Be brief.\n\n{JSON_RULE}\n{{\"type\":\"object\"}}"));
        assert_eq!(m[1], json!({ "role": "user", "content": "Hi" }));
    }
}
