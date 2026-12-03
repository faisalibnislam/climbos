//! A workspace's run ports (apps/worker/src/ai.ts workspaceAiPorts and chainPorts, with desktop-api/ai.ts's start):
//! the cloud chain with each provider's key (the workspace's own, else the platform's, the AI Gateway last), keys
//! opened only when a run starts, start_ai_run and finish_ai_run as the service role, and the route log.

use std::sync::{Arc, Mutex};

use serde_json::{json, Value};

use super::cloud::{chain_order, CLOUD_CHAIN_SETTING};
use super::models::{model_id_for, Provider, Tier};
use super::provider::{Endpoints, HttpModel, Model};
use super::run::{start_error_message, Choice, FinishRun, Ports, StartRun};
use crate::api::{secrets, BoxFuture, Caller, Ctx};

const OWN: [&str; 3] = ["ai_anthropic", "ai_openai", "ai_google"];

fn own_provider(p: &str) -> Option<Provider> {
    match p {
        "ai_anthropic" => Some(Provider::Anthropic),
        "ai_openai" => Some(Provider::Openai),
        "ai_google" => Some(Provider::Google),
        _ => None,
    }
}

/// A choice and its sealed key.
#[derive(Clone)]
struct Sealed {
    choice: Choice,
    sealed: Option<String>,
}

/// Makes the model for a provider and key (tests give a fake).
pub type ModelMaker = Arc<dyn Fn(Provider, &str, Tier) -> Arc<dyn Model> + Send + Sync>;

pub struct WorkspacePorts {
    pub ctx: Arc<Ctx>,
    pub workspace_id: String,
    pub actor: String,
    pub make_model: ModelMaker,
    /// A test's maker was given (model_named then asks it too, so nothing real is called).
    custom: bool,
    chain: Arc<Mutex<Vec<Sealed>>>,
}

impl WorkspacePorts {
    pub fn new(ctx: Arc<Ctx>, workspace_id: &str, actor: &str, make_model: Option<ModelMaker>) -> WorkspacePorts {
        let custom = make_model.is_some();
        let make_model = make_model.unwrap_or_else(|| Arc::new(|p: Provider, key: &str, tier: Tier| Arc::new(HttpModel::new(p, model_id_for(p, tier), key, Endpoints::default())) as Arc<dyn Model>));
        WorkspacePorts { ctx, workspace_id: workspace_id.into(), actor: actor.into(), make_model, custom, chain: Default::default() }
    }

    /// A named model (the assistant's chosen one) with this key: over HTTP, or the test's maker when one was given.
    pub fn model_named(&self, provider: Provider, model: &str, key: &str) -> Arc<dyn Model> {
        if self.custom {
            (self.make_model)(provider, key, Tier::Rewrite)
        } else {
            Arc::new(HttpModel::new(provider, model, key, Endpoints::default()))
        }
    }

    /// The AI Gateway's key on this Mac (AI_GATEWAY_API_KEY).
    fn gateway_key(&self) -> Option<String> {
        crate::api::endpoints::env_value(&self.ctx, "AI_GATEWAY_API_KEY").map(|k| k.trim().to_string()).filter(|k| !k.is_empty())
    }
}

/// workerAiChain: the team's chain order, each provider with the workspace's key or the platform's.
async fn load_chain(ctx: &Ctx, workspace_id: &str, gateway: bool) -> Vec<Sealed> {
    let svc = Caller::service();
    let own = ctx.query_as(&svc, "select provider, secret_ciphertext from public.connections where workspace_id = $1 and provider = any($2::text[]) and status = 'connected'", &[json!(workspace_id), json!(OWN)]).await.unwrap_or_default();
    let platform = ctx.query_as(&svc, "select distinct on (provider) provider, ciphertext from public.platform_secrets where active and provider in ('anthropic', 'openai', 'google_ai') order by provider, coalesce(rotated_at, created_at) desc", &[]).await.unwrap_or_default();
    let setting = ctx.query_as(&svc, "select value from public.platform_settings where key = $1", &[json!(CLOUD_CHAIN_SETTING)]).await.unwrap_or_default();
    let setting = setting.first().map(|r| r["value"].clone()).unwrap_or(Value::Null);
    let setting = if let Value::String(s) = &setting { serde_json::from_str(s).unwrap_or(Value::Null) } else { setting };
    let mut out = Vec::new();
    for p in chain_order(&setting) {
        if let Some(mine) = own.iter().find(|o| o["provider"].as_str().and_then(own_provider) == Some(p)) {
            out.push(Sealed { choice: Choice { own: true, provider: p }, sealed: mine["secret_ciphertext"].as_str().map(str::to_string) });
            continue;
        }
        let slot = if p == Provider::Google { "google_ai" } else { p.name() };
        if let Some(plat) = platform.iter().find(|x| x["provider"] == slot) {
            out.push(Sealed { choice: Choice { own: false, provider: p }, sealed: plat["ciphertext"].as_str().map(str::to_string) });
        }
    }
    if gateway {
        out.push(Sealed { choice: Choice { own: false, provider: Provider::Gateway }, sealed: None });
    }
    out
}

/// workerAiAccess: the key a run here would use (the workspace's own first, Anthropic's first; else the newest
/// platform key, Anthropic's first; else the Gateway), without opening it.
pub async fn access(ctx: &Ctx, workspace_id: &str) -> Option<Choice> {
    let svc = Caller::service();
    let own = ctx
        .query_as(&svc, "select provider from public.connections where workspace_id = $1 and provider = any($2::text[]) and status = 'connected' order by (provider = 'ai_anthropic') desc limit 1", &[json!(workspace_id), json!(OWN)])
        .await
        .unwrap_or_default();
    if let Some(p) = own.first().and_then(|r| r["provider"].as_str()).and_then(own_provider) {
        return Some(Choice { own: true, provider: p });
    }
    let platform = ctx
        .query_as(&svc, "select provider from public.platform_secrets where active and provider in ('anthropic', 'openai') order by (provider = 'anthropic') desc, coalesce(rotated_at, created_at) desc limit 1", &[])
        .await
        .unwrap_or_default();
    if let Some(p) = platform.first().and_then(|r| r["provider"].as_str()).and_then(Provider::parse) {
        return Some(Choice { own: false, provider: p });
    }
    crate::api::endpoints::env_set(ctx, "AI_GATEWAY_API_KEY").then_some(Choice { own: false, provider: Provider::Gateway })
}

impl Ports for WorkspacePorts {
    fn chain(&self) -> BoxFuture<Vec<Choice>> {
        let (ctx, ws, gateway, cache) = (self.ctx.clone(), self.workspace_id.clone(), self.gateway_key().is_some(), self.chain.clone());
        Box::pin(async move {
            let chain = load_chain(&ctx, &ws, gateway).await;
            let choices = chain.iter().map(|c| c.choice.clone()).collect();
            *cache.lock().unwrap_or_else(|e| e.into_inner()) = chain;
            choices
        })
    }

    fn api_key(&self, c: &Choice) -> BoxFuture<Result<Option<String>, String>> {
        let found = self.chain.lock().unwrap_or_else(|e| e.into_inner()).iter().find(|x| x.choice == *c).cloned();
        let gateway = self.gateway_key();
        let key = secrets::connections_key(&self.ctx.data_dir);
        Box::pin(async move {
            let Some(found) = found else { return Ok(None) };
            if found.choice.provider == Provider::Gateway {
                return Ok(gateway);
            }
            let (Some(key), Some(sealed)) = (key, found.sealed) else { return Ok(None) };
            secrets::open(&sealed, &key, None).map(Some)
        })
    }

    fn start(&self, run: StartRun) -> BoxFuture<Result<String, String>> {
        let (ctx, ws, actor) = (self.ctx.clone(), self.workspace_id.clone(), self.actor.clone());
        Box::pin(async move {
            let params = [json!(ws), json!(actor), json!(run.feature), json!(run.target), json!(run.provider), json!(run.model), json!(run.own_key)];
            match ctx.query_as(&Caller::service(), "select public.start_ai_run($1, $2, $3, $4, $5, $6, $7) as id", &params).await {
                Ok(rows) => rows.first().and_then(|r| r["id"].as_str()).map(str::to_string).ok_or_else(|| start_error_message(None, "")),
                Err(e) => {
                    let hint = e.body.get("hint").and_then(Value::as_str).map(str::to_string);
                    if hint.is_none() {
                        eprintln!("[ai] start_ai_run failed {}", e.text());
                    }
                    Err(start_error_message(hint.as_deref(), e.text()))
                }
            }
        })
    }

    fn finish(&self, r: FinishRun) -> BoxFuture<Option<f64>> {
        let ctx = self.ctx.clone();
        Box::pin(async move {
            let params = [json!(r.run), json!(r.ok), json!(r.usage.input_tokens), json!(r.usage.output_tokens), r.output.map(|o| json!(o.to_string())).unwrap_or(Value::Null), json!(r.error), json!(r.failure.map(|f| f.name()))];
            for _ in 0..2 {
                match ctx.query_as(&Caller::service(), "select public.finish_ai_run($1, $2, $3, $4, $5::jsonb, $6, $7) as n", &params).await {
                    Ok(rows) => return Some(rows.first().and_then(|x| x["n"].as_f64().or_else(|| x["n"].as_str().and_then(|s| s.parse().ok()))).unwrap_or(0.0)),
                    Err(e) => eprintln!("[ai] finish_ai_run failed {}", e.text()),
                }
            }
            None
        })
    }

    fn create_model(&self, provider: Provider, key: &str, tier: Tier) -> Arc<dyn Model> {
        (self.make_model)(provider, key, tier)
    }

    fn record(&self, event: Value) -> BoxFuture<()> {
        let ctx = self.ctx.clone();
        Box::pin(async move {
            // The log never stops a run.
            let _ = ctx.query_as(&Caller::service(), "select public.record_ai_route_event($1::jsonb)", &[json!(event.to_string())]).await;
        })
    }
}
