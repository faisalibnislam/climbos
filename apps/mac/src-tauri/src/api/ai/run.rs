//! One AI run, routed and accounted (packages/plan/src/ai/run.ts runAiWith, with apps/worker/src/ai.ts's workspace
//! ports and apps/web/src/lib/ai-engine-features.ts's messages):
//!
//! 1. Local first, where this Mac has a local port and the feature can run locally: the feature's call on the local
//!    model, then the router's checks. Local runs are free (start_ai_run with provider "local").
//! 2. The cloud only when the local route can't run it or its answer failed. Providers are tried in the chain's
//!    order; an auth, quota, rate-limit, server or timeout failure (or the provider's own spending limit) moves to the
//!    next one, a refusal or a failed check doesn't. Each attempt is its own recorded run: start_ai_run charges,
//!    finish_ai_run refunds by its rules, so only the attempt that answered keeps its credits.

use std::sync::Arc;
use std::time::Instant;

use serde_json::{json, Value};

use super::cloud::{classify, ErrorKind, Guarded};
use super::data::TokenUsage;
use super::local::{check_local_answer, local_feature, LocalAi, Route};
use super::models::{model_id_for, Provider, Tier};
use super::provider::Model;
use super::CloudBudgetRef;
use crate::api::BoxFuture;

/// AI features: credits per run and model tier (ai-features.ts AI_FEATURES; the database's ai_feature_cost()).
pub fn feature(f: &str) -> Option<(u32, Tier)> {
    use Tier::*;
    Some(match f {
        "plan_explain" => (2, Rewrite),
        "plan_howto" => (2, Analysis),
        "insights_themes" => (1, Rewrite),
        "strategist_brief" => (3, Analysis),
        "advisor_ask" => (5, Analysis),
        "advisor_refine" => (1, Analysis),
        "playbook_plan" => (1, Rewrite),
        "playbook_draft" | "outreach_draft" | "intent_match" | "opportunity_explain" | "profile_suggest" => (1, Analysis),
        "playbook_titles" | "outreach_label" | "outreach_first_line" | "assistant_chat" => (1, Rewrite),
        _ => return None,
    })
}

/// What the owner is told when a run fails, matching what finish_ai_run did with the credits.
pub fn failure_message(own_key: bool, provider_error: bool, cost: u32, refunded: f64) -> String {
    let what = if provider_error { "The AI provider didn't answer, so nothing changed." } else { "The AI answer didn't pass our checks, so nothing changed." };
    if own_key {
        return format!("{what} Please try again.");
    }
    if refunded >= cost as f64 {
        return format!("{what} Your credits were given back. Please try again.");
    }
    let refunded = refunded.max(0.0) as u32;
    let kept = cost.saturating_sub(refunded);
    format!("{what} The model still ran, so it used {kept} of the {cost} credit{}{}. Please try again.", if cost == 1 { "" } else { "s" }, if refunded > 0 { "; the rest were given back" } else { "" })
}

pub const AI_OFF_MESSAGE: &str = "AI features are coming soon for your workspace.";
pub const AI_UNAVAILABLE_MESSAGE: &str = "AI isn't available right now. Please try again later.";
pub const AI_NOT_SAVED_MESSAGE: &str = "Something went wrong while saving that AI run, so nothing changed. Please try again in a few minutes.";
pub const NO_CLOUD_MESSAGE: &str = "No cloud AI is set up (an Owner or Admin adds a key in Admin › API keys), and this Mac couldn't answer it with a local model.";

/// start_ai_run's refusals (by the hint it raises), in the owner's words.
pub fn start_error_message(hint: Option<&str>, message: &str) -> String {
    match hint {
        Some("daily_cap") => "Today's AI limit for this workspace is used up. It resets at midnight UTC.".into(),
        Some("failed_cap") => "Too many AI runs failed in this workspace today, so AI is paused until midnight UTC.".into(),
        Some("insufficient_credits") => message.into(),
        Some("no_own_key") => "This workspace has no AI key of its own. An Owner or Admin adds one in Admin › API keys.".into(),
        _ if message.starts_with("Only people on the team") || message.starts_with("Unknown AI feature") => message.into(),
        _ => "We couldn't start that. Please try again.".into(),
    }
}

/// Whether a feature's failure came from the model call itself rather than climbOS's checks.
pub fn provider_failed(reasons: &str) -> bool {
    regex::Regex::new(r"\bcall failed\b").map(|r| r.is_match(reasons)).unwrap_or(false)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Failure {
    ProviderError,
    Rejected,
}

impl Failure {
    pub fn name(self) -> &'static str {
        match self {
            Failure::ProviderError => "provider_error",
            Failure::Rejected => "rejected",
        }
    }
}

/// What a feature's call produced.
#[derive(Debug, Clone, PartialEq)]
pub enum Outcome {
    Ok { output: Value, usage: TokenUsage },
    Failed { reason: String, usage: TokenUsage, failure: Failure },
}

impl Outcome {
    /// A failure, provider_error when the reasons say a call failed (ai-engine-features.ts `failed`).
    pub fn failed(reason: impl Into<String>, usage: TokenUsage) -> Outcome {
        let reason = reason.into();
        let failure = if provider_failed(&reason) { Failure::ProviderError } else { Failure::Rejected };
        Outcome::Failed { reason, usage, failure }
    }

    fn usage(&self) -> TokenUsage {
        match self {
            Outcome::Ok { usage, .. } | Outcome::Failed { usage, .. } => *usage,
        }
    }
}

/// A feature's call on a model.
pub type Call = Arc<dyn Fn(Arc<dyn Model>) -> BoxFuture<Outcome> + Send + Sync>;

/// Which key a run would use.
#[derive(Debug, Clone, PartialEq)]
pub struct Choice {
    pub own: bool,
    pub provider: Provider,
}

/// What a run records when it starts.
#[derive(Debug, Clone, PartialEq)]
pub struct StartRun {
    pub feature: String,
    pub target: Option<String>,
    pub provider: String,
    pub model: String,
    pub own_key: bool,
}

/// What a run records when it ends.
#[derive(Debug, Clone, PartialEq)]
pub struct FinishRun {
    pub run: String,
    pub ok: bool,
    pub usage: TokenUsage,
    pub output: Option<Value>,
    pub error: Option<String>,
    pub failure: Option<Failure>,
}

/// The run's connections to the database, keys and models (AiRunPorts).
pub trait Ports: Send + Sync {
    /// The cloud providers to try, in the chain's order, each with a key and switched on.
    fn chain(&self) -> BoxFuture<Vec<Choice>>;
    /// The opened key, only when the run starts. Err: it couldn't be read.
    fn api_key(&self, c: &Choice) -> BoxFuture<Result<Option<String>, String>>;
    /// Records and charges the run; its id, or a message for the owner.
    fn start(&self, run: StartRun) -> BoxFuture<Result<String, String>>;
    /// Records the outcome; the credits given back, or None when it couldn't be recorded.
    fn finish(&self, run: FinishRun) -> BoxFuture<Option<f64>>;
    fn create_model(&self, provider: Provider, key: &str, tier: Tier) -> Arc<dyn Model>;
    /// Writes a route-log line. Never fails.
    fn record(&self, event: Value) -> BoxFuture<()>;
}

pub struct Messages {
    pub off: String,
    pub unavailable: String,
    pub not_saved: String,
    pub no_cloud: Option<String>,
    /// The feature's credits, for failure_message.
    pub credits: u32,
}

impl Messages {
    /// ai-engine-features.ts messagesFor.
    pub fn for_feature(f: &str) -> Messages {
        Messages { off: AI_OFF_MESSAGE.into(), unavailable: AI_UNAVAILABLE_MESSAGE.into(), not_saved: AI_NOT_SAVED_MESSAGE.into(), no_cloud: None, credits: feature(f).map(|x| x.0).unwrap_or(1) }
    }

    fn failure(&self, own: bool, provider_error: bool, refunded: f64) -> String {
        failure_message(own, provider_error, self.credits, refunded)
    }
}

pub struct RunOpts {
    pub feature: String,
    pub target: Option<String>,
    pub tier: Tier,
    pub call: Call,
    pub messages: Messages,
    pub workspace_id: Option<String>,
}

#[derive(Debug, Clone, PartialEq)]
pub enum RunResult {
    Ok { output: Value, run_id: String },
    Err(String),
}

/// A model whose prompts are kept (the local answer's language check reads them).
struct Recording {
    inner: Arc<dyn Model>,
    prompts: std::sync::Mutex<Vec<String>>,
}

impl Model for Recording {
    fn provider(&self) -> Provider {
        self.inner.provider()
    }

    fn model_id(&self) -> String {
        self.inner.model_id()
    }

    fn generate(&self, opts: super::provider::CallOptions, on_text: Option<super::provider::OnText>, abort: crate::api::jobs::Abort) -> BoxFuture<Result<super::provider::Generated, super::provider::CallError>> {
        {
            let mut p = self.prompts.lock().unwrap_or_else(|e| e.into_inner());
            p.extend(opts.system.clone());
            for m in &opts.messages {
                if let super::provider::Msg::User(t) = m {
                    p.push(t.clone());
                }
            }
        }
        self.inner.generate(opts, on_text, abort)
    }
}

/// A check on an answer: Err(reason) fails it.
type Check = dyn Fn(&Value) -> Result<(), String> + Sync;

struct Attempt {
    outcome: Outcome,
    run_id: String,
    refunded: Option<f64>,
}

async fn attempt(ports: &dyn Ports, o: &RunOpts, provider: &str, model_id: &str, own: bool, model: Arc<dyn Model>, check: Option<&Check>) -> Result<Attempt, String> {
    let run_id = ports.start(StartRun { feature: o.feature.clone(), target: o.target.clone(), provider: provider.into(), model: model_id.into(), own_key: own }).await?;
    let call = o.call.clone();
    // Its own task, so a panic in a feature's code is a failed attempt, not a lost run.
    let mut outcome = match tauri::async_runtime::spawn(async move { call(model).await }).await {
        Ok(out) => out,
        Err(_) => Outcome::Failed { reason: "call failed: the feature stopped unexpectedly".into(), usage: TokenUsage::default(), failure: Failure::ProviderError },
    };
    if let (Outcome::Ok { output, usage }, Some(check)) = (&outcome, check) {
        if let Err(reason) = check(output) {
            outcome = Outcome::Failed { reason, usage: *usage, failure: Failure::Rejected };
        }
    }
    let usage = outcome.usage();
    let finish = match &outcome {
        Outcome::Ok { output, .. } => FinishRun { run: run_id.clone(), ok: true, usage, output: Some(output.clone()), error: None, failure: None },
        Outcome::Failed { reason, failure, .. } => FinishRun { run: run_id.clone(), ok: false, usage, output: None, error: Some(reason.chars().take(500).collect()), failure: Some(*failure) },
    };
    let refunded = ports.finish(finish).await;
    Ok(Attempt { outcome, run_id, refunded })
}

fn cut(s: &str, n: usize) -> String {
    s.chars().take(n).collect()
}

/// Runs one AI feature.
pub async fn run_ai_with(ports: &dyn Ports, local: Option<Arc<dyn LocalAi>>, budget: CloudBudgetRef, o: RunOpts) -> RunResult {
    let record = |e: Value| {
        let mut e = e;
        e["feature"] = json!(o.feature);
        e["workspaceId"] = json!(o.workspace_id);
        ports.record(e)
    };

    // 1. Local first.
    let mut fallback: Option<Value> = None;
    let mut local_failure = false;
    if let (Some(local), true) = (&local, local_feature(&o.feature).is_some()) {
        let route = local.route(&o.feature).await;
        let tier = local.tier().await;
        match route {
            Route::Local { model, why } => {
                let rec = Arc::new(Recording { inner: local.model(&model, &o.feature), prompts: Default::default() });
                let m: Arc<dyn Model> = rec.clone();
                let t0 = Instant::now();
                let feature = o.feature.clone();
                let check = move |out: &Value| {
                    let prompt = rec.prompts.lock().unwrap_or_else(|e| e.into_inner()).join("\n");
                    check_local_answer(&feature, out, &prompt).map_err(|(c, r)| format!("{c}: {r}"))
                };
                let done = match attempt(ports, &o, "local", &model, false, m, Some(&check)).await {
                    Ok(d) => d,
                    Err(e) => return RunResult::Err(e),
                };
                let u = done.outcome.usage();
                let (ok, reason) = match &done.outcome {
                    Outcome::Ok { .. } => (true, Value::Null),
                    Outcome::Failed { reason, .. } => (false, json!(cut(reason, 300))),
                };
                record(json!({ "kind": "local", "model": model, "tier": tier, "outcome": if ok { "succeeded" } else { "failed" }, "reason": reason, "detail": why, "ms": t0.elapsed().as_millis() as u64, "inputTokens": u.input_tokens, "outputTokens": u.output_tokens, "costUsd": 0, "runId": done.run_id })).await;
                if done.refunded.is_none() {
                    return RunResult::Err(o.messages.not_saved.clone());
                }
                match done.outcome {
                    Outcome::Ok { output, .. } => return RunResult::Ok { output, run_id: done.run_id },
                    Outcome::Failed { reason, failure, .. } => {
                        local_failure = true;
                        let why = if failure == Failure::ProviderError { "local_error" } else { "local_failed_checks" };
                        fallback = Some(json!({ "reason": why, "detail": format!("{model}: {}", cut(&reason, 200)), "tier": tier }));
                    }
                }
            }
            Route::Cloud { reason, detail } => fallback = Some(json!({ "reason": reason, "detail": detail, "tier": tier })),
        }
    }

    // 2. The cloud chain.
    let choices = ports.chain().await;
    if choices.is_empty() {
        if local_failure {
            return RunResult::Err(o.messages.failure(false, false, 0.0));
        }
        return RunResult::Err(if local.is_some() { o.messages.no_cloud.clone().unwrap_or_else(|| NO_CLOUD_MESSAGE.into()) } else { o.messages.off.clone() });
    }
    if let Some(f) = fallback {
        record(json!({ "kind": "fallback", "reason": f["reason"], "detail": f["detail"], "tier": f["tier"] })).await;
    }
    let mut last: Option<String> = None;
    for choice in choices {
        let provider = choice.provider;
        let model_id = model_id_for(provider, o.tier);
        let inner = match ports.api_key(&choice).await {
            Ok(Some(key)) => ports.create_model(provider, &key, o.tier),
            Ok(None) => {
                record(json!({ "kind": "cloud_attempt", "provider": provider.name(), "model": model_id, "outcome": "skipped", "reason": "no_key" })).await;
                last.get_or_insert_with(|| o.messages.off.clone());
                continue;
            }
            Err(e) => {
                eprintln!("[ai] key could not be read: {e}");
                record(json!({ "kind": "cloud_attempt", "provider": provider.name(), "model": model_id, "outcome": "skipped", "reason": "key_unreadable" })).await;
                last = Some(o.messages.unavailable.clone());
                continue;
            }
        };
        let guarded = Arc::new(Guarded::new(inner, budget.clone()));
        let t0 = Instant::now();
        let done = match attempt(ports, &o, provider.name(), model_id, choice.own, guarded.clone(), None).await {
            Ok(d) => d,
            Err(e) => return RunResult::Err(e),
        };
        let meter = guarded.meter();
        let kind = match &done.outcome {
            Outcome::Ok { .. } => None,
            Outcome::Failed { failure, .. } => Some(match &meter.error {
                Some(e) => classify(e),
                None if *failure == Failure::ProviderError => ErrorKind::Other,
                None => ErrorKind::Rejected,
            }),
        };
        let u = done.outcome.usage();
        let detail = match &done.outcome {
            Outcome::Failed { reason, .. } => json!(cut(reason, 300)),
            _ => Value::Null,
        };
        record(json!({
            "kind": "cloud_attempt", "provider": provider.name(), "model": model_id, "outcome": if kind.is_none() { "succeeded" } else { "failed" },
            "reason": kind.map(ErrorKind::name), "detail": detail, "ms": t0.elapsed().as_millis() as u64,
            "inputTokens": if meter.input_tokens > 0 { meter.input_tokens } else { u.input_tokens },
            "outputTokens": if meter.output_tokens > 0 { meter.output_tokens } else { u.output_tokens },
            "costUsd": (meter.usd * 1e6).round() / 1e6, "runId": done.run_id,
        }))
        .await;
        let Some(refunded) = done.refunded else { return RunResult::Err(o.messages.not_saved.clone()) };
        let (reason, failure) = match done.outcome {
            Outcome::Ok { output, .. } => return RunResult::Ok { output, run_id: done.run_id },
            Outcome::Failed { reason, failure, .. } => (reason, failure),
        };
        let kind = kind.unwrap_or(ErrorKind::Rejected);
        eprintln!("[ai] {} failed on {} ({}): {}", o.feature, provider.name(), kind.name(), cut(&reason, 200));
        if matches!(kind, ErrorKind::TotalLimit | ErrorKind::NoBudget) {
            return RunResult::Err(meter.error.map(|e| e.message).unwrap_or_else(|| o.messages.unavailable.clone()));
        }
        last = Some(o.messages.failure(choice.own, failure == Failure::ProviderError, refunded));
        if !kind.falls_through() {
            return RunResult::Err(last.unwrap_or_default());
        }
    }
    RunResult::Err(last.unwrap_or_else(|| o.messages.unavailable.clone()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn messages_match_the_web_app() {
        assert_eq!(failure_message(true, true, 2, 0.0), "The AI provider didn't answer, so nothing changed. Please try again.");
        assert_eq!(failure_message(false, true, 2, 2.0), "The AI provider didn't answer, so nothing changed. Your credits were given back. Please try again.");
        assert_eq!(failure_message(false, false, 5, 2.0), "The AI answer didn't pass our checks, so nothing changed. The model still ran, so it used 3 of the 5 credits; the rest were given back. Please try again.");
        assert_eq!(failure_message(false, false, 1, 0.0), "The AI answer didn't pass our checks, so nothing changed. The model still ran, so it used 1 of the 1 credit. Please try again.");
        assert_eq!(start_error_message(Some("daily_cap"), ""), "Today's AI limit for this workspace is used up. It resets at midnight UTC.");
        assert_eq!(start_error_message(Some("insufficient_credits"), "Not enough credits."), "Not enough credits.");
        assert!(provider_failed("call failed: timeout"));
        assert!(!provider_failed("no rewrites passed"));
    }
}
