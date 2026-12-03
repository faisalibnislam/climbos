//! AI inside a playbook run (apps/worker/src/ai.ts playbookAiPorts, makeRunDrafter, makeRunTitleWriter and
//! makeRunWriter): each email, title or piece of copy is one accounted AI run through the API's runner
//! (`run_ai_with`: this Mac's local models first where the feature allows, then the workspace's cloud chain), paid from
//! the run's reserved credits (start_playbook_ai_run). Once the reservation is used up a writer stops asking.
//!
//! The feature calls (the prompts and their checks, packages/runs/src/ai/*) are in writers/.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;

use serde_json::{json, Value};

use crate::api::ai::models::{Provider, Tier};
use crate::api::ai::provider::Model;
use crate::api::ai::run::{run_ai_with, start_error_message, Call, Choice, FinishRun, Messages, Ports, RunOpts, RunResult, StartRun};
use crate::api::ai::ports::WorkspacePorts;
use crate::api::{BoxFuture, Caller};

/// The writers a run uses. `kind` is "draft" or "journeyEmail" (drafts), "titles" (site.titles) or "copy"
/// (copy.write); `input` is the TypeScript's DraftInput, JourneyDraftInput, TitleInput or CopyInput, and the answer
/// its DraftOutcome, TitleOutcome or CopyOutcome as JSON.
pub trait RunAi: Send + Sync {
    fn write(&self, kind: &str, input: Value) -> BoxFuture<Value>;
}

pub const CREDITS_GONE: &str = "The credits reserved for this run are used up.";

/// MESSAGES in ai.ts (the playbook writers' wording), with each writer's own `off` line.
fn messages(feature: &str, off: &str) -> Messages {
    let mut m = Messages::for_feature(feature);
    m.off = off.into();
    m.unavailable = "AI isn't available right now.".into();
    m.not_saved = "The AI run couldn't be recorded.".into();
    m
}

/// playbookAiPorts: the workspace's chain and keys, with start_playbook_ai_run (paid from the run's reservation).
pub struct PlaybookPorts {
    inner: WorkspacePorts,
    run_id: String,
    /// Set when start refused because the reservation is used up (ai.ts refusedForCredits).
    refused_for_credits: Arc<AtomicBool>,
}

impl Ports for PlaybookPorts {
    fn chain(&self) -> BoxFuture<Vec<Choice>> {
        self.inner.chain()
    }
    fn api_key(&self, c: &Choice) -> BoxFuture<Result<Option<String>, String>> {
        self.inner.api_key(c)
    }
    fn start(&self, run: StartRun) -> BoxFuture<Result<String, String>> {
        let (ctx, run_id, refused) = (self.inner.ctx.clone(), self.run_id.clone(), self.refused_for_credits.clone());
        Box::pin(async move {
            let params = [json!(run_id), json!(run.feature), json!(run.target), json!(run.provider), json!(run.model), json!(run.own_key)];
            match ctx.query_as(&Caller::service(), "select public.start_playbook_ai_run($1, $2, $3, $4, $5, $6) as id", &params).await {
                Ok(rows) => rows.first().and_then(|r| r["id"].as_str()).map(str::to_string).ok_or_else(|| "The AI run couldn't start.".to_string()),
                Err(e) => {
                    let text = e.text().to_string();
                    let lower = text.to_lowercase();
                    if lower.contains("reserved for this run are used up") || lower.contains("not enough credits") {
                        refused.store(true, Ordering::SeqCst);
                    }
                    let hint = e.body.get("hint").and_then(Value::as_str).map(str::to_string);
                    Err(start_error_message(hint.as_deref(), &text))
                }
            }
        })
    }
    fn finish(&self, r: FinishRun) -> BoxFuture<Option<f64>> {
        self.inner.finish(r)
    }
    fn create_model(&self, provider: Provider, key: &str, tier: Tier) -> Arc<dyn Model> {
        self.inner.create_model(provider, key, tier)
    }
    fn record(&self, event: Value) -> BoxFuture<()> {
        self.inner.record(event)
    }
}

/// The app's writers for one run.
pub struct PlaybookAi {
    pub ctx: Arc<crate::api::Ctx>,
    pub run_id: String,
    pub workspace_id: String,
    pub user_id: String,
    /// makeRunDrafter, makeRunTitleWriter and makeRunWriter each stop asking once the reservation is used up.
    drafts_gone: Arc<AtomicBool>,
    titles_gone: Arc<AtomicBool>,
    copy_gone: Arc<AtomicBool>,
}

impl PlaybookAi {
    pub fn new(ctx: Arc<crate::api::Ctx>, run_id: &str, workspace_id: &str, user_id: &str) -> PlaybookAi {
        PlaybookAi { ctx, run_id: run_id.into(), workspace_id: workspace_id.into(), user_id: user_id.into(), drafts_gone: Default::default(), titles_gone: Default::default(), copy_gone: Default::default() }
    }
}

/// What a writer's call is: the feature, its target, tier, `off` line, and the call.
pub struct Job {
    pub feature: &'static str,
    pub target: Option<String>,
    pub tier: Tier,
    pub off: &'static str,
    pub call: Call,
}

/// How a writer's output becomes its outcome (DraftOutcome, TitleOutcome, CopyOutcome).
type ToOutcome = fn(Value) -> Value;

/// The writer's request: which job, and how its output becomes the outcome.
fn job_for(kind: &str, input: &Value) -> Option<(Job, ToOutcome)> {
    let cut = |s: String| -> Option<String> {
        let t: String = s.chars().take(200).collect();
        (!t.is_empty()).then_some(t)
    };
    Some(match kind {
        "draft" => (
            Job {
                feature: "playbook_draft",
                target: cut(input["recipient"]["company"]["companyId"].as_str().unwrap_or_default().to_string()),
                tier: Tier::Analysis,
                off: "AI isn't set up for this workspace.",
                call: super::writers::draft::call(input.clone()),
            },
            |o| json!({ "ok": true, "draft": o }),
        ),
        "journeyEmail" => (
            Job {
                feature: "playbook_draft",
                target: Some(format!("journey:{}:{}", input["kind"].as_str().unwrap_or_default(), input["step"]["index"].as_f64().unwrap_or(0.0) as i64 + 1)),
                tier: Tier::Analysis,
                off: "AI isn't set up for this workspace.",
                call: super::writers::journey::call(input.clone()),
            },
            |o| json!({ "ok": true, "draft": o }),
        ),
        "titles" => (
            Job {
                feature: "playbook_titles",
                target: Some(input["url"].as_str().unwrap_or_default().chars().take(200).collect()),
                tier: Tier::Rewrite,
                off: "AI isn't set up for this workspace, so the title was written from a plain pattern.",
                call: super::writers::titles::call(input.clone()),
            },
            |o| json!({ "ok": true, "title": o["title"], "description": o["description"] }),
        ),
        "copy" => (
            Job {
                feature: "playbook_draft",
                target: Some(format!("{}:{}", input["kind"].as_str().unwrap_or_default(), input["topic"].as_str().unwrap_or_default()).chars().take(200).collect()),
                tier: Tier::Analysis,
                off: "AI isn't set up for this workspace, so this was written from a template.",
                call: super::writers::copy::call(input.clone()),
            },
            |o| json!({ "ok": true, "copy": o }),
        ),
        _ => return None,
    })
}

impl RunAi for PlaybookAi {
    fn write(&self, kind: &str, input: Value) -> BoxFuture<Value> {
        let gone = match kind {
            "titles" => self.titles_gone.clone(),
            "copy" => self.copy_gone.clone(),
            _ => self.drafts_gone.clone(),
        };
        let (ctx, run_id, ws, user, kind) = (self.ctx.clone(), self.run_id.clone(), self.workspace_id.clone(), self.user_id.clone(), kind.to_string());
        Box::pin(async move {
            if gone.load(Ordering::SeqCst) {
                return json!({ "ok": false, "reason": CREDITS_GONE, "credits": true });
            }
            let Some((job, outcome)) = job_for(&kind, &input) else { return json!({ "ok": false, "reason": format!("Unknown writer: {kind}.") }) };
            let (make_model, budget) = crate::api::ai::endpoints::deps(&ctx);
            let refused = Arc::new(AtomicBool::new(false));
            let ports = PlaybookPorts { inner: WorkspacePorts::new(ctx.clone(), &ws, &user, make_model), run_id, refused_for_credits: refused.clone() };
            let local = ctx.ext::<Arc<dyn crate::api::ai::local::LocalAi>>("local").map(|l| (*l).clone()).or_else(crate::api::ai::local::local_ai);
            let opts = RunOpts { feature: job.feature.into(), target: job.target, tier: job.tier, call: job.call, messages: messages(job.feature, job.off), workspace_id: Some(ws) };
            match run_ai_with(&ports, local, budget, opts).await {
                RunResult::Ok { output, .. } => outcome(output),
                RunResult::Err(reason) => {
                    let credits = refused.load(Ordering::SeqCst);
                    if credits {
                        gone.store(true, Ordering::SeqCst);
                    }
                    let mut v = json!({ "ok": false, "reason": reason });
                    if credits {
                        v["credits"] = json!(true);
                    }
                    v
                }
            }
        })
    }
}
