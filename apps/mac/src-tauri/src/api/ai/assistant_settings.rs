//! Admin › Assistant (owner decisions 2026-12-03): which cloud model answers the assistant, a backup model for when it
//! fails, and an optional assistant-only key per provider. Owners and Admins only, checked here in Rust.
//!
//! - Models come from one curated list (assistant_models.json) per provider: Google Gemini, Anthropic Claude, OpenAI
//!   and OpenRouter. The backup may be another provider's.
//! - Keys: the team's key in Admin › API keys by default; an assistant-only key for a provider overrides it. It is
//!   sealed with the team's connections key (purpose `assistant_key`) and kept in platform_settings, so it reaches
//!   the team's Macs encrypted; only its last four characters are ever shown.
//! - Order: the main model, then the backup, then this Mac's local model when both fail or no key is set
//!   (assistant.rs run_assistant). Every cloud call goes through the team budget and the daily AI cap.
//! - Test: one tiny message plus one tool round-trip on the chosen model, made only when the person presses it,
//!   through the same budget; it answers with the cost or the provider's exact error.
//!
//!   POST /__climbos/ai/assistant-admin/view → the page
//!   POST /__climbos/ai/assistant-admin/save { main?, backup?, key?: { provider, value }, removeKey?: provider } → the page
//!   POST /__climbos/ai/assistant-admin/test { which: "main" | "backup", workspaceId? } → { ok, costUsd, reply, toolRoundTrip } | { ok: false, error }

use std::sync::{Arc, OnceLock};
use std::time::Instant;

use serde::Deserialize;
use serde_json::{json, Value};

use super::assistant::Candidate;
use super::cloud::{classify, Guarded};
use super::data::TokenUsage;
use super::endpoints::{deps, refuse};
use super::models::{model_id_for, Provider, Tier};
use super::ports::WorkspacePorts;
use super::provider::{CallOptions, Model, Msg, ToolResult, ToolSpec};
use super::run::{attempt, Messages, Outcome, Ports, RunOpts};
use crate::api::endpoints::admin::admin_role_of;
use crate::api::endpoints::is_uuid;
use crate::api::jobs::Abort;
use crate::api::{secrets, ApiError, Caller, Ctx, Reply, Request, Router};

/// platform_settings keys.
pub const SETTINGS_KEY: &str = "assistant_ai";
pub const KEYS_KEY: &str = "assistant_ai_keys";
/// The purpose an assistant-only key is sealed for (secrets.rs v2).
pub const KEY_PURPOSE: &str = "assistant_key";

#[derive(Debug, Clone, Deserialize)]
pub struct CuratedModel {
    pub id: String,
    pub label: String,
    pub note: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CuratedProvider {
    pub provider: String,
    pub label: String,
    /// The Admin › API keys slot (platform_secrets.provider).
    pub secret_slot: String,
    /// A workspace's own key (connections.provider), when the provider has one.
    pub own_slot: Option<String>,
    pub models: Vec<CuratedModel>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct Curated {
    pub checked: String,
    pub providers: Vec<CuratedProvider>,
}

/// The curated list (assistant_models.json), the one place the assistant's models are kept.
pub fn curated() -> &'static Curated {
    static C: OnceLock<Curated> = OnceLock::new();
    C.get_or_init(|| serde_json::from_str(include_str!("assistant_models.json")).expect("assistant_models.json"))
}

pub fn curated_provider(p: Provider) -> Option<&'static CuratedProvider> {
    curated().providers.iter().find(|c| c.provider == p.name())
}

/// A provider and one of its curated models.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ModelChoice {
    pub provider: Provider,
    pub model: String,
}

impl ModelChoice {
    fn json(&self) -> Value {
        json!({ "provider": self.provider.name(), "model": self.model })
    }

    pub fn label(&self) -> String {
        let p = curated_provider(self.provider);
        let m = p.and_then(|p| p.models.iter().find(|m| m.id == self.model)).map_or(self.model.clone(), |m| m.label.clone());
        format!("{m} ({})", p.map_or(self.provider.name(), |p| p.label.as_str()))
    }
}

/// A stored or sent choice, checked against the curated list. Ok(None) for "none".
pub fn parse_choice(v: &Value) -> Result<Option<ModelChoice>, String> {
    if v.is_null() {
        return Ok(None);
    }
    let provider = v["provider"].as_str().and_then(Provider::parse).and_then(|p| curated_provider(p).map(|c| (p, c)));
    let Some((provider, list)) = provider else { return Err("Choose a provider.".into()) };
    let model = v["model"].as_str().unwrap_or("");
    if !list.models.iter().any(|m| m.id == model) {
        return Err(format!("Choose one of the {} models in the list.", list.label));
    }
    Ok(Some(ModelChoice { provider, model: model.into() }))
}

#[derive(Debug, Clone, Default, PartialEq)]
pub struct Settings {
    pub main: Option<ModelChoice>,
    pub backup: Option<ModelChoice>,
}

/// A setting's value (jsonb, or JSON text from an older write).
fn setting_value(rows: &[Value]) -> Value {
    let v = rows.first().map(|r| r["value"].clone()).unwrap_or(Value::Null);
    if let Value::String(s) = &v {
        serde_json::from_str(s).unwrap_or(Value::Null)
    } else {
        v
    }
}

async fn read_setting(ctx: &Ctx, key: &str) -> Value {
    setting_value(&ctx.query_as(&Caller::service(), "select value from public.platform_settings where key = $1", &[json!(key)]).await.unwrap_or_default())
}

async fn write_setting(ctx: &Ctx, key: &str, value: &Value, actor: &str) -> Result<(), ApiError> {
    ctx.query_as(
        &Caller::service(),
        "insert into public.platform_settings (key, value, updated_by) values ($1, $2::jsonb, $3)
         on conflict (key) do update set value = excluded.value, updated_by = excluded.updated_by, updated_at = now()",
        &[json!(key), json!(value.to_string()), json!(actor)],
    )
    .await
    .map(|_| ())
}

/// The saved choices; a model no longer in the list reads as not chosen.
pub async fn read_settings(ctx: &Ctx) -> Settings {
    let v = read_setting(ctx, SETTINGS_KEY).await;
    Settings { main: parse_choice(&v["main"]).ok().flatten(), backup: parse_choice(&v["backup"]).ok().flatten() }
}

/// Where a provider's key comes from, most specific first.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum KeySource {
    /// The assistant-only key set in Admin › Assistant.
    Assistant,
    /// The team's key in Admin › API keys.
    Shared,
    /// The workspace's own key (Admin › Workspaces › AI).
    Workspace,
}

impl KeySource {
    pub fn name(self) -> &'static str {
        match self {
            KeySource::Assistant => "assistant",
            KeySource::Shared => "shared",
            KeySource::Workspace => "workspace",
        }
    }
}

/// The sealed keys a provider could use, without opening any.
#[derive(Debug, Clone, Default)]
pub struct SealedKeys {
    pub assistant: Option<String>,
    pub shared: Option<String>,
    pub workspace: Option<String>,
}

/// The override wins over the shared key, which wins over a workspace's own (the precedence the page shows).
pub fn pick_key(k: &SealedKeys) -> Option<(KeySource, &str)> {
    k.assistant.as_deref().map(|s| (KeySource::Assistant, s)).or_else(|| k.shared.as_deref().map(|s| (KeySource::Shared, s))).or_else(|| k.workspace.as_deref().map(|s| (KeySource::Workspace, s)))
}

async fn sealed_keys(ctx: &Ctx, provider: Provider, workspace_id: Option<&str>) -> SealedKeys {
    let Some(entry) = curated_provider(provider) else { return SealedKeys::default() };
    let svc = Caller::service();
    let mine = read_setting(ctx, KEYS_KEY).await;
    let assistant = mine[provider.name()]["ciphertext"].as_str().map(str::to_string);
    let shared = ctx
        .query_as(&svc, "select ciphertext from public.platform_secrets where active and provider = $1 order by coalesce(rotated_at, created_at) desc limit 1", &[json!(entry.secret_slot)])
        .await
        .unwrap_or_default()
        .first()
        .and_then(|r| r["ciphertext"].as_str().map(str::to_string));
    let workspace = match (&entry.own_slot, workspace_id) {
        (Some(slot), Some(ws)) => ctx
            .query_as(&svc, "select secret_ciphertext from public.connections where workspace_id = $1 and provider = $2 and status = 'connected' limit 1", &[json!(ws), json!(slot)])
            .await
            .unwrap_or_default()
            .first()
            .and_then(|r| r["secret_ciphertext"].as_str().map(str::to_string)),
        _ => None,
    };
    SealedKeys { assistant, shared, workspace }
}

/// A provider's key, opened (only when a call is about to be made). Err when it can't be read.
pub async fn open_key(ctx: &Ctx, provider: Provider, workspace_id: Option<&str>) -> Result<Option<(String, KeySource)>, String> {
    let sealed = sealed_keys(ctx, provider, workspace_id).await;
    let Some((source, ciphertext)) = pick_key(&sealed) else { return Ok(None) };
    let key = secrets::connections_key(&ctx.data_dir).ok_or("This Mac can't open keys yet.")?;
    let purpose = (source == KeySource::Assistant).then_some(KEY_PURPOSE);
    secrets::open(ciphertext, &key, purpose).map(|k| Some((k, source)))
}

// ------------------------------------------------------------------------------------------------ the step's models

/// The models a step tries, in order: the saved main and backup, or (nothing saved) the team's cloud chain on its
/// cheapest tier, as 1.5.00 did. Keys are opened here, as the step starts.
pub async fn step_candidates(ctx: &Ctx, ports: &WorkspacePorts, workspace_id: &str) -> Vec<Candidate> {
    let settings = read_settings(ctx).await;
    let Some(main) = settings.main else {
        let mut out = Vec::new();
        for choice in ports.chain().await {
            let model_id = model_id_for(choice.provider, Tier::Rewrite).to_string();
            let model = match ports.api_key(&choice).await {
                Ok(Some(key)) => Ok(Some(ports.create_model(choice.provider, &key, Tier::Rewrite))),
                Ok(None) => Ok(None),
                Err(e) => Err(e),
            };
            out.push(Candidate { provider: choice.provider, model_id, own: choice.own, role: "chain", model });
        }
        return out;
    };
    let mut out = Vec::new();
    for (role, c) in [("main", Some(main.clone())), ("backup", settings.backup.filter(|b| *b != main))] {
        let Some(c) = c else { continue };
        let (model, own) = match open_key(ctx, c.provider, Some(workspace_id)).await {
            Ok(Some((key, source))) => (Ok(Some(ports.model_named(c.provider, &c.model, &key))), source == KeySource::Workspace),
            Ok(None) => (Ok(None), false),
            Err(e) => (Err(e), false),
        };
        out.push(Candidate { provider: c.provider, model_id: c.model, own, role, model });
    }
    out
}

// ------------------------------------------------------------------------------------------------ the page

fn last4(s: &str) -> String {
    let c: Vec<char> = s.trim().chars().collect();
    c[c.len().saturating_sub(4)..].iter().collect()
}

/// A key as typed: long enough, no spaces.
pub fn key_problem(raw: &str) -> Option<&'static str> {
    if raw.chars().count() < 20 {
        Some("That doesn't look like an API key. Copy the whole key and paste it again.")
    } else if raw.chars().any(char::is_whitespace) {
        Some("Keys don't contain spaces. Check what you pasted.")
    } else {
        None
    }
}

async fn view(ctx: &Ctx) -> Value {
    let svc = Caller::service();
    let settings = read_settings(ctx).await;
    let mine = read_setting(ctx, KEYS_KEY).await;
    let shared = ctx.query_as(&svc, "select distinct on (provider) provider, last4 from public.platform_secrets where active order by provider, coalesce(rotated_at, created_at) desc", &[]).await.unwrap_or_default();
    let providers: Vec<Value> = curated()
        .providers
        .iter()
        .map(|p| {
            let s = shared.iter().find(|r| r["provider"] == p.secret_slot.as_str());
            let own = &mine[p.provider.as_str()];
            json!({
                "provider": p.provider,
                "label": p.label,
                "models": p.models.iter().map(|m| json!({ "id": m.id, "label": m.label, "note": m.note })).collect::<Vec<_>>(),
                "sharedKey": s.map(|r| json!({ "last4": r["last4"] })),
                "assistantKey": own["ciphertext"].is_string().then(|| json!({ "last4": own["last4"], "savedAt": own["savedAt"] })),
            })
        })
        .collect();
    // Today's spending (UTC days, as the daily limit counts them).
    let today = "date_trunc('day', now() at time zone 'utc') at time zone 'utc'";
    let spent = ctx
        .query_as(
            &svc,
            &format!(
                "select coalesce(sum(cost_usd) filter (where feature = 'assistant_chat'), 0)::float8 as assistant,
                        count(*) filter (where feature = 'assistant_chat' and outcome = 'succeeded')::int as steps,
                        coalesce(sum(cost_usd), 0)::float8 as all_cloud
                   from public.ai_route_events where kind = 'cloud_attempt' and created_at >= {today}"
            ),
            &[],
        )
        .await
        .unwrap_or_default();
    let s = spent.first().cloned().unwrap_or(Value::Null);
    let daily = read_setting(ctx, super::spend::SETTING_DAILY).await;
    let daily = daily.as_f64().or_else(|| daily.as_str().and_then(|x| x.parse().ok()));
    json!({
        "checked": curated().checked,
        "providers": providers,
        "main": settings.main.as_ref().map(ModelChoice::json),
        "backup": settings.backup.as_ref().map(ModelChoice::json),
        "today": { "assistantUsd": s["assistant"].as_f64().unwrap_or(0.0), "assistantSteps": s["steps"].as_f64().unwrap_or(0.0), "allCloudUsd": s["all_cloud"].as_f64().unwrap_or(0.0), "dailyLimitUsd": daily },
    })
}

async fn save(ctx: &Ctx, b: &Value, actor: &str) -> Result<(), String> {
    let mut stored = read_setting(ctx, SETTINGS_KEY).await;
    if !stored.is_object() {
        stored = json!({});
    }
    let mut changed = false;
    for k in ["main", "backup"] {
        if let Some(v) = b.get(k) {
            stored[k] = parse_choice(v)?.map_or(Value::Null, |c| c.json());
            changed = true;
        }
    }
    if changed {
        let (main, backup) = (parse_choice(&stored["main"]).ok().flatten(), parse_choice(&stored["backup"]).ok().flatten());
        if main.is_some() && main == backup {
            return Err("Pick a different backup model, or none.".into());
        }
        if main.is_none() && backup.is_some() {
            return Err("Choose the main model first.".into());
        }
        write_setting(ctx, SETTINGS_KEY, &stored, actor).await.map_err(|_| "That didn't save. Please try again.".to_string())?;
    }
    let mut keys = read_setting(ctx, KEYS_KEY).await;
    if !keys.is_object() {
        keys = json!({});
    }
    let provider_of = |v: Option<&Value>| v.and_then(Value::as_str).and_then(Provider::parse).filter(|p| curated_provider(*p).is_some());
    if let Some(k) = b.get("key") {
        let Some(p) = provider_of(k.get("provider")) else { return Err("Choose a provider.".into()) };
        let raw = k["value"].as_str().unwrap_or("").trim().to_string();
        if let Some(problem) = key_problem(&raw) {
            return Err(problem.into());
        }
        let team_key = secrets::connections_key(&ctx.data_dir).ok_or("This Mac can't encrypt keys yet. Restart climbOS and try again.")?;
        let sealed = secrets::seal(&raw, &team_key, Some(KEY_PURPOSE))?;
        keys[p.name()] = json!({ "ciphertext": sealed, "last4": last4(&raw), "savedAt": chrono::Utc::now().to_rfc3339(), "savedBy": actor });
        write_setting(ctx, KEYS_KEY, &keys, actor).await.map_err(|_| "That didn't save. Please try again.".to_string())?;
    }
    if let Some(p) = b.get("removeKey") {
        let Some(p) = provider_of(Some(p)) else { return Err("Choose a provider.".into()) };
        if let Some(o) = keys.as_object_mut() {
            o.remove(p.name());
        }
        write_setting(ctx, KEYS_KEY, &keys, actor).await.map_err(|_| "That didn't save. Please try again.".to_string())?;
    }
    Ok(())
}

// ------------------------------------------------------------------------------------------------ the test

/// The tool the test asks for, so the follow-up call carries the model's tool-use answer back (and with it Gemini's
/// thought signature or Anthropic's thinking).
fn ping_tool() -> ToolSpec {
    ToolSpec { name: "climbos_ping".into(), description: "Answers pong. Use it once when asked to test the connection.".into(), parameters: json!({ "type": "object", "properties": { "word": { "type": "string" } }, "required": ["word"] }) }
}

/// One tiny message and, when the model calls the tool, one round-trip with its answer.
pub async fn test_exchange(model: Arc<dyn Model>, abort: Abort) -> Outcome {
    let base = |messages: Vec<Msg>| CallOptions {
        system: Some("You are checking that a connection works. Be brief.".into()),
        messages,
        tools: vec![ping_tool()],
        max_tokens: 300,
        ..Default::default()
    };
    let mut messages = vec![Msg::User("Connection test: call the climbos_ping tool once with the word \"ok\", then reply with the single word OK.".into())];
    let first = match model.generate(base(messages.clone()), None, abort.clone()).await {
        Ok(g) => g,
        Err(e) => return Outcome::Failed { reason: format!("call failed: {}", e.message), usage: TokenUsage::default(), failure: super::run::Failure::ProviderError },
    };
    if first.tool_calls.is_empty() {
        return Outcome::Ok { usage: first.usage, output: json!({ "reply": first.text, "toolRoundTrip": false }) };
    }
    let results = first.tool_calls.iter().map(|c| ToolResult { id: c.id.clone(), name: c.name.clone(), output: "{\"ok\":true,\"answer\":\"pong\"}".into() }).collect();
    messages.push(Msg::Assistant { text: first.text.clone(), tool_calls: first.tool_calls.clone(), replay: first.replay.clone() });
    messages.push(Msg::Tool(results));
    match model.generate(base(messages), None, abort).await {
        Ok(g) => Outcome::Ok { usage: first.usage.plus(g.usage), output: json!({ "reply": g.text, "toolRoundTrip": true }) },
        Err(e) => Outcome::Failed { reason: format!("call failed: {}", e.message), usage: first.usage, failure: super::run::Failure::ProviderError },
    }
}

async fn first_workspace(ctx: &Ctx, caller: &Caller) -> Option<String> {
    let rows = ctx.query_as(caller, "select id::text as id from public.workspaces where public.can_edit_workspace(id) order by created_at, id limit 1", &[]).await.ok()?;
    rows.first().and_then(|r| r["id"].as_str().map(str::to_string))
}

async fn test(req: &Request, b: &Value, actor: &str) -> Value {
    let ctx = &req.ctx;
    let settings = read_settings(ctx).await;
    let which = b["which"].as_str().unwrap_or("main");
    let Some(choice) = (if which == "backup" { settings.backup } else { settings.main }) else {
        return json!({ "ok": false, "error": if which == "backup" { "Choose a backup model first." } else { "Choose the main model first." } });
    };
    let ws = match b["workspaceId"].as_str().filter(|w| is_uuid(w)) {
        Some(w) => Some(w.to_string()),
        None => first_workspace(ctx, &req.caller).await,
    };
    let Some(ws) = ws else { return json!({ "ok": false, "error": "There's no workspace to test in yet." }) };
    let label = curated_provider(choice.provider).map_or(choice.provider.name(), |p| p.label.as_str());
    let (key, source) = match open_key(ctx, choice.provider, Some(&ws)).await {
        Ok(Some(k)) => k,
        Ok(None) => return json!({ "ok": false, "error": format!("There's no {label} key. Add one here or in Admin › API keys.") }),
        Err(e) => {
            eprintln!("[ai] assistant test: key could not be read: {e}");
            return json!({ "ok": false, "error": format!("The {label} key couldn't be opened on this Mac.") });
        }
    };
    let (make_model, budget) = deps(ctx);
    let ports = WorkspacePorts::new(ctx.clone(), &ws, actor, make_model);
    let inner = ports.model_named(choice.provider, &choice.model, &key);
    let guarded = Arc::new(Guarded::new(inner, budget));
    let call: super::run::Call = Arc::new(|model| Box::pin(async move { test_exchange(model, Abort::default()).await }));
    let opts = RunOpts { feature: "assistant_chat".into(), target: Some("assistant_test".into()), tier: Tier::Rewrite, call, messages: Messages::for_feature("assistant_chat"), workspace_id: Some(ws.clone()) };
    let t0 = Instant::now();
    let done = match attempt(&ports, &opts, choice.provider.name(), &choice.model, source == KeySource::Workspace, guarded.clone(), None).await {
        Ok(d) => d,
        // start_ai_run's refusal (the daily AI cap, too many failures), in the owner's words.
        Err(e) => return json!({ "ok": false, "error": e }),
    };
    let meter = guarded.meter();
    let usd = (meter.usd * 1e6).round() / 1e6;
    let failed = matches!(done.outcome, Outcome::Failed { .. });
    ports
        .record(json!({
            "kind": "cloud_attempt", "feature": "assistant_chat", "workspaceId": ws, "provider": choice.provider.name(), "model": choice.model,
            "outcome": if failed { "failed" } else { "succeeded" }, "reason": meter.error.as_ref().map(|e| classify(e).name()),
            "detail": "Admin › Assistant test", "ms": t0.elapsed().as_millis() as u64,
            "inputTokens": meter.input_tokens, "outputTokens": meter.output_tokens, "costUsd": usd, "runId": done.run_id,
        }))
        .await;
    match done.outcome {
        Outcome::Ok { output, .. } => json!({ "ok": true, "costUsd": usd, "reply": output["reply"], "toolRoundTrip": output["toolRoundTrip"], "model": choice.label(), "keySource": source.name() }),
        Outcome::Failed { reason, .. } => {
            // The provider's own words (or the team limit's), exactly as they came.
            let error = meter.error.map(|e| e.message).unwrap_or_else(|| reason.trim_start_matches("call failed: ").to_string());
            json!({ "ok": false, "error": error, "costUsd": usd, "model": choice.label(), "keySource": source.name() })
        }
    }
}

// ------------------------------------------------------------------------------------------------ the endpoints

pub fn register(r: &mut Router) {
    r.prefix("/__climbos/ai/assistant-admin/", api);
}

async fn api(req: Request) -> Result<Reply, ApiError> {
    req.caller.signed_in()?;
    if req.method != "POST" {
        return Ok(refuse(405, "Use POST."));
    }
    let Some(actor) = req.caller.sub().map(str::to_string) else { return Ok(refuse(401, "Please sign in again.")) };
    // Owners and Admins only; Members don't see the page and can't read or change it.
    if admin_role_of(&req.ctx, &req.caller).await.is_none() {
        return Ok(refuse(403, "Only an Owner or Admin can change the assistant."));
    }
    let b = req.json()?;
    let b = if b.is_object() { b } else { json!({}) };
    match req.path.as_str() {
        "/__climbos/ai/assistant-admin/view" => Ok(Reply::ok(view(&req.ctx).await)),
        "/__climbos/ai/assistant-admin/save" => match save(&req.ctx, &b, &actor).await {
            Ok(()) => Ok(Reply::ok(view(&req.ctx).await)),
            Err(e) => Ok(refuse(400, &e)),
        },
        "/__climbos/ai/assistant-admin/test" => Ok(Reply::ok(test(&req, &b, &actor).await)),
        _ => Ok(refuse(404, "Not found.")),
    }
}

#[cfg(test)]
#[path = "assistant_settings_tests.rs"]
mod tests;
