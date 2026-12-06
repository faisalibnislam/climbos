//! The AI features' quality gate, run on this Mac by the models manager (core.rs `gate_candidate` and `regate`) for a
//! staged candidate or for "Re-run quality gate" (the TypeScript's src/engine/models/gate-run.ts and
//! packages/plan/quality/gate-core.ts, ported for 1.5.00). Each labelled case runs its feature's real production call
//! (calls.rs) on the candidate through this Mac's llama.cpp, then the router's checks, and is scored against its
//! hand-written reference (score.rs). A feature passes when its cases meet the bar (checks passed, score) within the
//! feature's speed budget; the manager then picks, per feature, the smallest model that passed.
//!
//! The cases are data (cases.json) and the TypeScript's scoring of them is kept in parity.json; both are written by
//! packages/plan/quality/gate-export.test.ts, and the tests here must match parity.json.
//!
//! Smoothness: every call waits its turn in the router's queue as background work (a person waiting goes first), and
//! between cases the run waits while background work is stopped (`GateRunInput::ready`), with the bar saying why.

pub mod calls;
pub mod directory;
pub mod score;

use std::collections::BTreeMap;
use std::sync::{Arc, Mutex, OnceLock};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use super::core::{GateError, GateRunInput, GateRunner};
use super::decide::to_fixed;
use crate::api::ai::data::TokenUsage;
use crate::api::ai::local::{check_local_answer, local_feature};
use crate::api::ai::local_models::local_messages;
use crate::api::ai::models::Provider;
use crate::api::ai::provider::{parse_json_text, CallError, CallOptions, Generated, Model, OnText};
use crate::api::ai::run::Outcome;
use crate::api::jobs::Abort;
use crate::api::BoxFuture;
use crate::models::catalog::{catalog, GateBar, ModelResult};
use crate::query::BoxFut;

/// One labelled case (cases.ts GateCase, as data).
#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Case {
    pub feature: String,
    pub id: String,
    /// What the feature's production call is given.
    pub input: Value,
    /// The rubric's reference.
    #[serde(rename = "ref")]
    pub reference: Value,
    /// A raw model answer written by hand to meet the reference (JSON for structured features, text otherwise).
    pub reference_answer: String,
}

/// Every labelled case, in the TypeScript's order.
pub fn cases() -> &'static [Case] {
    static CASES: OnceLock<Vec<Case>> = OnceLock::new();
    CASES.get_or_init(|| {
        #[derive(Deserialize)]
        struct File {
            cases: Vec<Case>,
        }
        serde_json::from_str::<File>(include_str!("cases.json")).expect("gate cases.json").cases
    })
}

/// The features this Mac can gate: every AI feature with labelled cases, in order.
pub fn gated_features() -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for c in cases() {
        if !out.contains(&c.feature) {
            out.push(c.feature.clone());
        }
    }
    out
}

/// A feature's speed budget on the Mac (features.ts SPEED_BUDGETS): (first token, whole answer), milliseconds.
pub fn budget_for(feature: &str) -> (f64, f64) {
    match local_feature(feature) {
        Some((true, ..)) => (1_000.0, 8_000.0),
        _ => (15_000.0, 120_000.0),
    }
}

/// The upper median (gate-core.ts median); 0 for none.
pub fn median(xs: &[f64]) -> f64 {
    if xs.is_empty() {
        return 0.0;
    }
    let mut v = xs.to_vec();
    v.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
    v[v.len() / 2]
}

/// Math.round(x * 10^d) / 10^d.
pub fn round(x: f64, d: i32) -> f64 {
    let p = 10f64.powi(d);
    (x * p + 0.5).floor() / p
}

/// One case's result (gate-core.ts CaseResult).
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CaseResult {
    pub feature: String,
    pub id: String,
    pub model: String,
    pub ok: bool,
    pub reason: Option<String>,
    pub score: f64,
    pub first_token_ms: f64,
    pub total_ms: f64,
    pub tokens_per_second: f64,
    pub calls: u64,
    pub peak_memory: f64,
}

/// The candidate's facts the results carry (gate-core.ts GateCandidate).
#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Candidate {
    pub name: String,
    pub tier: String,
    pub bytes: u64,
    pub params: f64,
    pub active_params: f64,
}

// ------------------------------------------------------------------------------------------------ the model

/// The shell's `models.generate` for one model file: {messages, maxTokens, schema?} in, its answer and timings out.
pub type Generate = Arc<dyn Fn(Value) -> BoxFuture<Result<Value, String>> + Send + Sync>;

/// One call's timings (model.ts LocalCall).
#[derive(Clone, Debug, Default)]
pub struct CallTimes {
    pub first_token_ms: f64,
    pub tokens_per_second: f64,
    pub peak_memory: f64,
}

/// The candidate as the features call it (model.ts LocalLanguageModel): the feature's token limit, the JSON rule and
/// schema in the system turn, every call's timings and prompts kept for the gate.
pub struct GateModel {
    pub name: String,
    pub max_tokens: u32,
    generate: Generate,
    pub calls: Arc<Mutex<Vec<CallTimes>>>,
    /// The user turns of every call, for the router's language check.
    pub prompts: Mutex<Vec<String>>,
}

impl GateModel {
    pub fn new(name: &str, feature: &str, generate: Generate) -> Arc<GateModel> {
        let max_tokens = local_feature(feature).map_or(1_500, |f| f.2);
        Arc::new(GateModel { name: name.into(), max_tokens, generate, calls: Arc::default(), prompts: Mutex::default() })
    }
}

impl Model for GateModel {
    fn provider(&self) -> Provider {
        Provider::Local
    }

    fn model_id(&self) -> String {
        self.name.clone()
    }

    fn generate(&self, opts: CallOptions, _on_text: Option<OnText>, _abort: Abort) -> BoxFuture<Result<Generated, CallError>> {
        let messages = local_messages(&opts);
        let user: Vec<&str> = messages.iter().filter(|m| m["role"] == "user").filter_map(|m| m["content"].as_str()).collect();
        self.prompts.lock().unwrap_or_else(|e| e.into_inner()).push(user.join("\n"));
        let schema = opts.schema.clone().map(|mut s| {
            if let Some(o) = s.as_object_mut() {
                o.remove("$schema");
            }
            s
        });
        let mut params = json!({ "messages": messages, "maxTokens": opts.max_tokens.min(self.max_tokens) });
        if let Some(s) = &schema {
            params["schema"] = s.clone();
        }
        let fut = (self.generate)(params);
        let calls = Arc::clone(&self.calls);
        Box::pin(async move {
            let r = fut.await.map_err(|e| CallError::new(None, e))?;
            let num = |k: &str| r[k].as_f64().unwrap_or(0.0);
            let times = CallTimes { first_token_ms: num("firstTokenMs"), tokens_per_second: num("tokensPerSecond"), peak_memory: num("peakMemory") };
            calls.lock().unwrap_or_else(|e| e.into_inner()).push(times);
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

// ------------------------------------------------------------------------------------------------ a case, a feature

/// Runs one case's real production call on the model, then the router's checks; scores it against its reference
/// (gate-core.ts runCase). `now` is the clock, in milliseconds.
pub async fn run_case(c: &Case, model: Arc<GateModel>, name: &str, now: &(dyn Fn() -> f64 + Send + Sync)) -> CaseResult {
    let t0 = now();
    let (mut ok, mut reason, mut score) = (false, None, 0.0);
    match calls::run(&c.feature, &c.input, model.clone()).await {
        Outcome::Ok { output, .. } => {
            let prompt = model.prompts.lock().unwrap_or_else(|e| e.into_inner()).join("\n");
            match check_local_answer(&c.feature, &output, &prompt) {
                Ok(()) => {
                    ok = true;
                    score = score::score(&c.feature, &c.reference, &output);
                }
                Err((check, why)) => reason = Some(format!("{check}: {why}")),
            }
        }
        Outcome::Failed { reason: why, .. } => reason = Some(crate::api::ai::check::cut16(&why, 200)),
    }
    let calls = model.calls.lock().unwrap_or_else(|e| e.into_inner()).clone();
    CaseResult {
        feature: c.feature.clone(),
        id: c.id.clone(),
        model: name.into(),
        ok,
        reason,
        score: round(score, 3),
        first_token_ms: calls.first().map_or(0.0, |x| x.first_token_ms),
        total_ms: now() - t0,
        tokens_per_second: round(median(&calls.iter().map(|x| x.tokens_per_second).collect::<Vec<_>>()), 1),
        calls: calls.len() as u64,
        peak_memory: calls.iter().map(|x| x.peak_memory).fold(0.0, f64::max),
    }
}

/// A feature's verdict for one model from its cases: the bar (checks passed, score) within the feature's speed budget
/// (gate-core.ts summariseFeature).
pub fn summarise_feature(feature: &str, rows: &[CaseResult], cand: &Candidate, bar: &GateBar, memory_mb: f64) -> ModelResult {
    let (first_budget, total_budget) = budget_for(feature);
    let n = rows.len().max(1) as f64;
    let pass_rate = rows.iter().filter(|r| r.ok).count() as f64 / n;
    let score = rows.iter().map(|r| r.score).sum::<f64>() / n;
    let first_token_ms = median(&rows.iter().map(|r| r.first_token_ms).collect::<Vec<_>>());
    let total_ms = median(&rows.iter().map(|r| r.total_ms).collect::<Vec<_>>());
    let percent = (pass_rate * 100.0 + 0.5).floor();
    let mut fails: Vec<String> = Vec::new();
    if pass_rate < bar.pass_rate {
        fails.push(format!("passed {percent}% of checks (needs {}%)", bar.pass_rate * 100.0));
    }
    if score < bar.score {
        fails.push(format!("scored {} (needs {})", to_fixed(score, 2), bar.score));
    }
    if first_token_ms > first_budget {
        fails.push(format!("first words after {first_token_ms} ms (budget {first_budget})"));
    }
    if total_ms > total_budget {
        fails.push(format!("answer took {total_ms} ms (budget {total_budget})"));
    }
    ModelResult {
        tier: cand.tier.clone(),
        bytes: cand.bytes,
        params: cand.params,
        active_params: cand.active_params,
        examples: rows.len() as u64,
        pass_rate: round(pass_rate, 3),
        score: round(score, 3),
        first_token_ms,
        total_ms,
        tokens_per_second: median(&rows.iter().map(|r| r.tokens_per_second).collect::<Vec<_>>()),
        memory_mb,
        approved: !rows.is_empty() && fails.is_empty(),
        why: if fails.is_empty() { format!("passed: {percent}% checks, score {}, {total_ms} ms", to_fixed(score, 2)) } else { fails.join("; ") },
    }
}

// ------------------------------------------------------------------------------------------------ a model's gate

/// What a run needs besides the manager's input: the model file's generate, the clock, the pause between readiness
/// checks, and the cases.
pub struct RunDeps {
    pub generate: Generate,
    pub now: Arc<dyn Fn() -> f64 + Send + Sync>,
    pub sleep: Arc<dyn Fn(Duration) -> BoxFuture<()> + Send + Sync>,
    /// How long it waits before asking again whether the Mac is idle and plugged in.
    pub pause: Duration,
    pub cases: Vec<Case>,
}

/// Waits until the Mac can spare the work (idle, plugged in), the bar saying why it waits.
async fn wait_ready(input: &GateRunInput, d: &RunDeps, done: u64, total: u64, what: &str) -> Result<(), GateError> {
    while let Some(why) = (input.ready)() {
        if (input.stopped)() {
            return Err(GateError::Stopped);
        }
        (input.progress)(done, total, &format!("Paused: {what}"), Some(&why));
        (d.sleep)(d.pause).await;
    }
    Ok(())
}

/// Runs the gate for one model and returns its result per feature, approved or not, with why (gate-run.ts runLlmGate).
pub async fn run_gate(input: &GateRunInput, d: &RunDeps) -> Result<BTreeMap<String, ModelResult>, GateError> {
    let cases: Vec<&Case> = d.cases.iter().filter(|c| input.features.as_ref().is_none_or(|f| f.contains(&c.feature))).collect();
    let total = cases.len() as u64 + 1;
    let loading = format!("Loading {}", input.name);
    (input.progress)(0, total, &loading, None);
    wait_ready(input, d, 0, total, &loading).await?;
    // Load once, outside the timings (the app keeps a model loaded between calls).
    let warm = (d.now)();
    (d.generate)(json!({ "messages": [{ "role": "user", "content": "Say OK." }], "maxTokens": 16 })).await.map_err(GateError::Failed)?;
    let load_ms = (d.now)() - warm;
    let mut rows: Vec<CaseResult> = Vec::new();
    let mut peak: f64 = 0.0;
    for (i, c) in cases.iter().enumerate() {
        if (input.stopped)() {
            return Err(GateError::Stopped);
        }
        let what = format!("Example {} of {}: {}", i + 1, cases.len(), c.feature.replace('_', " "));
        wait_ready(input, d, i as u64 + 1, total, &what).await?;
        let slow = if load_ms > 20_000.0 {
            Some(format!("Loading the model took {} s", (load_ms / 1000.0 + 0.5).floor()))
        } else {
            rows.last().filter(|r| r.total_ms > 30_000.0).map(|r| format!("The last example took {} s", (r.total_ms / 1000.0 + 0.5).floor()))
        };
        (input.progress)(i as u64 + 1, total, &what, slow.as_deref());
        let model = GateModel::new(&input.name, &c.feature, Arc::clone(&d.generate));
        let row = run_case(c, model, &input.name, d.now.as_ref()).await;
        peak = peak.max(row.peak_memory);
        rows.push(row);
    }
    let cand = Candidate { name: input.name.clone(), tier: input.tier.clone(), bytes: input.bytes, params: input.params, active_params: input.active_params };
    let bar = &catalog().local_ai_gate.bar;
    let memory_mb = (peak / f64::from(1u32 << 20) + 0.5).floor();
    let mut out = BTreeMap::new();
    for c in &cases {
        if !out.contains_key(&c.feature) {
            let mine: Vec<CaseResult> = rows.iter().filter(|r| r.feature == c.feature).cloned().collect();
            out.insert(c.feature.clone(), summarise_feature(&c.feature, &mine, &cand, bar, memory_mb));
        }
    }
    (input.progress)(total, total, "Done", None);
    Ok(out)
}

// ------------------------------------------------------------------------------------------------ the app's runner

/// The gate on this Mac's llama.cpp: each call waits its turn in the router's queue as background work.
pub struct AppGate;

impl AppGate {
    /// `background`: a candidate's own check, each example at the Background work pace (bgwork.rs: fewer threads and
    /// background QoS while slowed, then a rest); one someone asked for runs at full speed.
    fn deps(gguf: std::path::PathBuf, background: bool) -> RunDeps {
        static PACER: crate::bgwork::Pacer = crate::bgwork::Pacer::new();
        let queue = crate::api::ai::local_models::app_queue();
        let generate: Generate = Arc::new(move |mut params: Value| {
            params["gguf"] = json!(gguf.display().to_string());
            params["ctx"] = json!(16_384);
            let queue = Arc::clone(&queue);
            Box::pin(async move {
                let pace = if background { crate::bgwork::now().1 } else { crate::bgwork::Pace::full() };
                tokio::time::sleep(PACER.rest_for(&pace)).await;
                queue.enter(false).await;
                let out = tauri::async_runtime::spawn_blocking(move || crate::bgwork::scoped(&pace, || crate::models::handle("models.generate", &params, &|_| {}))).await;
                queue.leave();
                out.map_err(|_| "the local model stopped unexpectedly".to_string())?
            })
        });
        let started = std::time::Instant::now();
        RunDeps {
            generate,
            now: Arc::new(move || started.elapsed().as_millis() as f64),
            sleep: Arc::new(|d| Box::pin(tokio::time::sleep(d))),
            pause: Duration::from_secs(30),
            cases: cases().to_vec(),
        }
    }
}

impl GateRunner for AppGate {
    fn gated(&self) -> BoxFut<'_, Vec<String>> {
        Box::pin(async { gated_features() })
    }

    fn run(&self, input: GateRunInput) -> BoxFut<'_, Result<BTreeMap<String, ModelResult>, GateError>> {
        Box::pin(async move {
            let d = Self::deps(input.gguf.clone(), input.background);
            run_gate(&input, &d).await
        })
    }
}

#[cfg(test)]
mod tests;
