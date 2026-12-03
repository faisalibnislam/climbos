//! /__climbos/ai/* (desktop-api/ai.ts and assistant.ts), same paths and JSON:
//!
//!   GET  /__climbos/ai/status  → { available, access }   (platform keys only)
//!   POST /__climbos/ai/status  { workspaceId } → { available, access, usedToday, cap, balance, localFeatures }
//!   POST /__climbos/ai/assistant/{step, poll, cancel}
//!
//! Refusals carry both `error` (what the window's runAiTask reads) and `message`.

use std::sync::Arc;

use serde_json::{json, Value};

use super::assistant;
use super::local::{local_ai, local_feature, Route};
use super::ports::{access, ModelMaker, WorkspacePorts};
use super::CloudBudgetRef;
use crate::api::endpoints::is_uuid;
use crate::api::{ApiError, Caller, Ctx, Reply, Request, Router};

pub fn register(r: &mut Router) {
    r.any("/__climbos/ai/run", run);
    r.any("/__climbos/ai/status", status);
    r.prefix("/__climbos/ai/assistant/", assistant_api);
    super::assistant_settings::register(r);
}

pub fn refuse(status: u16, text: &str) -> Reply {
    Reply::json(status, json!({ "error": text, "message": text }))
}

/// How the AI endpoints reach models and the budget: the real ones, or a test's.
pub struct AiDeps {
    pub make_model: Option<ModelMaker>,
    pub budget: Option<CloudBudgetRef>,
}

/// The models and budget for a request: a test's stand-ins (set on the context), else the real ones.
pub fn deps(ctx: &Ctx) -> (Option<ModelMaker>, CloudBudgetRef) {
    match ctx.ext::<AiDeps>("ai") {
        Some(d) => (d.make_model.clone(), d.budget.clone().unwrap_or_else(super::spend::app_budget)),
        None => (None, super::spend::app_budget()),
    }
}

/// This Mac's local models: a test's stand-in (set on the context), else the app's.
pub fn local_for(ctx: &Ctx) -> Option<Arc<dyn super::local::LocalAi>> {
    ctx.ext::<Arc<dyn super::local::LocalAi>>("local").map(|l| (*l).clone()).or_else(local_ai)
}

async fn can_edit(ctx: &Ctx, caller: &Caller, ws: &str) -> bool {
    ctx.query_as(caller, "select public.can_edit_workspace($1) as ok", &[json!(ws)]).await.ok().and_then(|r| r.first().and_then(|x| x["ok"].as_bool())) == Some(true)
}

/// Which platform key a run would use: the provider only, never the key.
async fn platform_access(ctx: &Ctx, ws: Option<&str>) -> Value {
    match access(ctx, ws.unwrap_or("00000000-0000-0000-0000-000000000000")).await {
        Some(c) if !c.own => json!({ "kind": "included", "provider": c.provider.name() }),
        _ => json!({ "kind": "off" }),
    }
}

async fn status(req: Request) -> Result<Reply, ApiError> {
    req.caller.signed_in()?;
    let ctx = &req.ctx;
    match req.method.as_str() {
        "GET" => {
            let access = platform_access(ctx, None).await;
            Ok(Reply::ok(json!({ "available": access["kind"] != "off", "access": access })))
        }
        "POST" => {
            let b = req.json()?;
            let ws = b.get("workspaceId").and_then(Value::as_str).unwrap_or("").to_string();
            if !is_uuid(&ws) {
                return Ok(refuse(400, "Workspace not found."));
            }
            let numbers = ctx.query_as(&req.caller, "select public.ai_used_today($1)::int as used, public.ai_daily_cap($1)::int as cap, public.credit_balance($1)::int as balance", &[json!(ws)]).await;
            let Some(n) = numbers.ok().and_then(|r| r.into_iter().next()) else { return Ok(refuse(403, "Workspace not found.")) };
            // The workspace's own key: the row the person can read, labelled as lib/ai does.
            let owned = ctx
                .query_as(&req.caller, "select id, provider, settings from public.connections where workspace_id = $1 and provider = any($2::text[]) and status = 'connected'", &[json!(ws), json!(["ai_anthropic", "ai_openai", "ai_google"])])
                .await
                .unwrap_or_default();
            let own = ["ai_anthropic", "ai_openai", "ai_google"].iter().find_map(|p| owned.iter().find(|r| r["provider"] == *p));
            let access = match own {
                Some(row) => {
                    let p = row["provider"].as_str().unwrap_or("");
                    let (provider, label) = match p {
                        "ai_anthropic" => ("anthropic", "Anthropic (Claude)"),
                        "ai_openai" => ("openai", "OpenAI"),
                        _ => ("google", "Google Gemini"),
                    };
                    let settings = if let Value::String(s) = &row["settings"] { serde_json::from_str(s).unwrap_or(Value::Null) } else { row["settings"].clone() };
                    json!({ "kind": "own", "provider": provider, "connectionId": row["id"], "last4": settings.get("last4").cloned().unwrap_or(Value::Null), "label": label })
                }
                None => platform_access(ctx, Some(&ws)).await,
            };
            let balance = n["balance"].as_f64().unwrap_or(0.0);
            // The features this Mac answers with a local model right now (free, no key needed).
            let mut local_features: Vec<&str> = Vec::new();
            if let Some(local) = local_for(ctx) {
                for f in ["plan_explain", "plan_howto", "insights_themes", "strategist_brief", "advisor_ask", "advisor_refine", "playbook_plan", "playbook_draft", "playbook_titles", "outreach_label", "outreach_draft", "outreach_first_line", "intent_match", "opportunity_explain", "profile_suggest"] {
                    if local_feature(f).is_some() && matches!(local.route(f).await, Route::Local { .. }) {
                        local_features.push(f);
                    }
                }
            }
            let available = access["kind"] == "own" || (access["kind"] == "included" && balance >= 1.0) || !local_features.is_empty();
            Ok(Reply::ok(json!({ "available": available, "access": access, "usedToday": n["used"].as_f64().unwrap_or(0.0), "cap": n["cap"].as_f64().unwrap_or(100.0), "balance": balance, "localFeatures": local_features })))
        }
        _ => Ok(refuse(405, "Use GET or POST.")),
    }
}

/// POST /__climbos/ai/run { workspaceId, task, input } → { output, runId } | { error }.
async fn run(req: Request) -> Result<Reply, ApiError> {
    req.caller.signed_in()?;
    if req.method != "POST" {
        return Ok(refuse(405, "Use POST."));
    }
    let b = req.json()?;
    let task = b.get("task").and_then(Value::as_str).filter(|t| super::tasks::TASKS.contains(t)).map(str::to_string);
    let Some(task) = task else { return Ok(refuse(400, "That isn't an AI task.")) };
    let ws = b.get("workspaceId").and_then(Value::as_str).unwrap_or("").to_string();
    if !is_uuid(&ws) {
        return Ok(refuse(400, "Workspace not found."));
    }
    let input = b.get("input").cloned().unwrap_or(Value::Null);
    if !input.is_object() && !input.is_array() {
        return Ok(refuse(400, "Nothing to run the AI on."));
    }
    let target = match input.get("target") {
        None | Some(Value::Null) => None,
        Some(Value::String(t)) => Some(crate::api::ai::check::cut16(t, 200)),
        Some(_) => return Ok(refuse(400, "The run's target must be text.")),
    };
    let Some(actor) = req.caller.sub().map(str::to_string) else { return Ok(refuse(401, "Please sign in again.")) };
    // May this person use AI here? Asked with their own session before the service role is used.
    if !can_edit(&req.ctx, &req.caller, &ws).await {
        return Ok(refuse(403, "Only people on the team can use AI."));
    }
    let (make_model, budget) = deps(&req.ctx);
    let ports = WorkspacePorts::new(req.ctx.clone(), &ws, &actor, make_model);
    let (_, tier) = super::run::feature(&task).unwrap_or((1, super::models::Tier::Rewrite));
    let (t, inp) = (task.clone(), Arc::new(input));
    let call: super::run::Call = Arc::new(move |model| {
        let (t, inp) = (t.clone(), inp.clone());
        Box::pin(async move { super::tasks::run_task(&t, &inp, model).await })
    });
    let opts = super::run::RunOpts { feature: task.clone(), target, tier, call, messages: super::run::Messages::for_feature(&task), workspace_id: Some(ws) };
    Ok(match super::run::run_ai_with(&ports, local_for(&req.ctx), budget, opts).await {
        super::run::RunResult::Ok { output, run_id } => Reply::ok(json!({ "output": output, "runId": run_id })),
        super::run::RunResult::Err(e) => Reply::ok(json!({ "error": e })),
    })
}

async fn assistant_api(req: Request) -> Result<Reply, ApiError> {
    req.caller.signed_in()?;
    if req.method != "POST" {
        return Ok(refuse(405, "Use POST."));
    }
    let Some(who) = req.caller.sub().map(str::to_string) else { return Ok(refuse(401, "Please sign in again.")) };
    let b = req.json()?;
    let b = if b.is_object() { b } else { json!({}) };
    match req.path.as_str() {
        "/__climbos/ai/assistant/step" => {
            let ws = b.get("workspaceId").and_then(Value::as_str).unwrap_or("").to_string();
            if !is_uuid(&ws) {
                return Ok(refuse(400, "Workspace not found."));
            }
            let request = match assistant::parse_step_request(b.get("request").unwrap_or(&Value::Null)) {
                Ok(r) => r,
                Err(e) => return Ok(refuse(400, &e)),
            };
            if !can_edit(&req.ctx, &req.caller, &ws).await {
                return Ok(refuse(403, "You aren't on this workspace's team."));
            }
            let (make_model, budget) = deps(&req.ctx);
            let ports = Arc::new(WorkspacePorts::new(req.ctx.clone(), &ws, &who, make_model));
            // Admin › Assistant's main and backup models (else the team's chain), then this Mac's local model.
            let candidates = super::assistant_settings::step_candidates(&req.ctx, &ports, &ws).await;
            match assistant::start_step(&who, ports, budget, request, &ws, candidates, local_for(&req.ctx)) {
                Ok(id) => Ok(Reply::ok(json!({ "stepId": id }))),
                Err((status, text)) => Ok(refuse(status, &text)),
            }
        }
        "/__climbos/ai/assistant/poll" => {
            let id = b.get("stepId").and_then(Value::as_str).unwrap_or("");
            let from = b.get("from").and_then(Value::as_u64).unwrap_or(0) as usize;
            match assistant::poll_step(&who, id, from).await {
                Some(v) => Ok(Reply::ok(v)),
                None => Ok(refuse(404, "That step has ended.")),
            }
        }
        "/__climbos/ai/assistant/cancel" => {
            let id = b.get("stepId").and_then(Value::as_str).unwrap_or("");
            if assistant::cancel_step(&who, id) {
                Ok(Reply::ok(json!({ "ok": true })))
            } else {
                Ok(refuse(404, "That step has ended."))
            }
        }
        _ => Ok(refuse(404, "Not found.")),
    }
}
