//! The shared types of the run engine (packages/runs/src/types.ts).
//!
//! Data that crosses into the database or between steps (params, outputs, service answers, input specs, briefs) stays
//! JSON with the TypeScript's own camelCase shapes, so a run started by the window carries on in Rust and the run
//! screen reads the same state. Params are the recipe's or action's schema output (see schemas.rs), checked by the
//! parity fixtures against zod's.

use std::sync::Arc;

use serde_json::{json, Map, Value};

use crate::api::BoxFuture;

/// RunInfo: the run an action belongs to.
#[derive(Debug, Clone, PartialEq)]
pub struct RunInfo {
    pub id: String,
    pub workspace_id: String,
    pub slug: String,
    pub started_by: String,
    pub recommendation_id: Option<String>,
    /// Started by a weekly repeat.
    pub scheduled: bool,
}

/// NewItem: one thing a run made, recorded at once in playbook_run_items so the run can be undone.
#[derive(Debug, Clone, PartialEq)]
pub struct NewItem {
    pub kind: String,
    pub r#ref: String,
    pub label: String,
    pub link: Option<String>,
    pub undo: Option<Value>,
    /// False for things that can't be undone (merges). Default true.
    pub reversible: Option<bool>,
}

impl NewItem {
    pub fn new(kind: &str, r#ref: impl Into<String>, label: impl Into<String>) -> NewItem {
        NewItem { kind: kind.into(), r#ref: r#ref.into(), label: label.into(), link: None, undo: None, reversible: None }
    }
    pub fn link(mut self, link: impl Into<String>) -> NewItem {
        self.link = Some(link.into());
        self
    }
    pub fn undo(mut self, undo: Value) -> NewItem {
        self.undo = Some(undo);
        self
    }
    pub fn irreversible(mut self) -> NewItem {
        self.reversible = Some(false);
        self
    }
    /// The item as the TypeScript object (absent keys left out).
    pub fn to_json(&self) -> Value {
        let mut m = Map::new();
        m.insert("kind".into(), json!(self.kind));
        m.insert("ref".into(), json!(self.r#ref));
        m.insert("label".into(), json!(self.label));
        if let Some(l) = &self.link {
            m.insert("link".into(), json!(l));
        }
        if let Some(u) = &self.undo {
            m.insert("undo".into(), u.clone());
        }
        if let Some(r) = self.reversible {
            m.insert("reversible".into(), json!(r));
        }
        Value::Object(m)
    }
}

/// Estimate: what one step costs and takes, and its preview line (the live stage name while it runs).
#[derive(Debug, Clone, PartialEq, Default)]
pub struct Estimate {
    pub credits: f64,
    pub ai_credits: f64,
    pub seconds: f64,
    pub text: String,
    /// None when the TypeScript leaves `approval` out; Some(false) when it writes `approval: false`.
    pub approval: Option<bool>,
    pub counts: Option<Value>,
}

impl Estimate {
    pub fn new(credits: f64, ai_credits: f64, seconds: f64, text: impl Into<String>) -> Estimate {
        Estimate { credits, ai_credits, seconds, text: text.into(), approval: None, counts: None }
    }
    pub fn approval(mut self, a: bool) -> Estimate {
        self.approval = Some(a);
        self
    }
    pub fn counts(mut self, c: Value) -> Estimate {
        self.counts = Some(c);
        self
    }
    /// The estimate as the TypeScript object (`approval` and `counts` only when set).
    pub fn to_json(&self) -> Value {
        let mut v = json!({ "credits": self.credits, "aiCredits": self.ai_credits, "seconds": self.seconds, "text": self.text });
        if let Some(a) = self.approval {
            v["approval"] = json!(a);
        }
        if let Some(c) = &self.counts {
            v["counts"] = c.clone();
        }
        v
    }
}

/// ActionResult: the step's output (kept in state.outputs), its one-line summary and any fix briefs.
#[derive(Debug, Clone, PartialEq)]
pub struct ActionResult {
    pub output: Value,
    pub summary: String,
    pub briefs: Vec<Value>,
}

impl ActionResult {
    pub fn new(output: Value, summary: impl Into<String>) -> ActionResult {
        ActionResult { output, summary: summary.into(), briefs: vec![] }
    }
    pub fn briefs(mut self, briefs: Vec<Value>) -> ActionResult {
        self.briefs = briefs;
        self
    }
}

/// Why a step stopped: the owner must answer something (NeedInput), or it failed with a plain message.
#[derive(Debug, Clone, PartialEq)]
pub enum StepError {
    NeedInput(Value),
    Failed(String),
}

impl From<String> for StepError {
    fn from(s: String) -> Self {
        StepError::Failed(s)
    }
}

impl From<&str> for StepError {
    fn from(s: &str) -> Self {
        StepError::Failed(s.to_string())
    }
}

impl From<crate::db::DbError> for StepError {
    fn from(e: crate::db::DbError) -> Self {
        StepError::Failed(e.message)
    }
}

pub type StepResult = Result<ActionResult, StepError>;

/// A service's progress callback: what the TypeScript callback is given, as JSON (a detail string, or
/// `[done, total]` for enrichment).
pub type OnProgress = Arc<dyn Fn(Value) + Send + Sync>;

/// RunServices: everything a run does to the workspace, as calls by the TypeScript path (`"leads.search"`,
/// `"pipeline.openDeals"`, `"sender"`), with the TypeScript's positional arguments as a JSON array and its answer as
/// JSON (`undefined` is null, a Set an array). An Err is the TypeScript's thrown Error message.
///
/// The app answers with the database, lead search, enrichment and the AI runner (services/mod.rs); tests with an in-memory
/// workspace (testing.rs).
pub trait Services: Send + Sync {
    fn call(&self, method: &str, args: Vec<Value>, progress: Option<OnProgress>) -> BoxFuture<Result<Value, String>>;
    /// Whether an optional service is there (`ctx.services.drafts.journeyEmail` and the like).
    fn has(&self, _method: &str) -> bool {
        true
    }
}

pub type Record = Arc<dyn Fn(NewItem) -> BoxFuture<Result<(), String>> + Send + Sync>;
pub type StepProgress = Arc<dyn Fn(&str, Option<f64>) + Send + Sync>;

/// ActionContext: what a step sees.
#[derive(Clone)]
pub struct ActionCtx {
    pub run: RunInfo,
    pub services: Arc<dyn Services>,
    /// Each finished step's output, by step id.
    pub outputs: Map<String, Value>,
    /// The owner's answers to mid-run questions, by input key.
    pub answers: Map<String, Value>,
    pub record_fn: Record,
    pub progress_fn: StepProgress,
    /// Milliseconds since 1970 (`ctx.now().getTime()`).
    pub now_ms: f64,
    pub cancel: crate::tasks::Cancel,
}

impl ActionCtx {
    /// A service call; its error fails the step with the service's message.
    pub async fn call(&self, method: &str, args: Vec<Value>) -> Result<Value, StepError> {
        self.services.call(method, args, None).await.map_err(StepError::Failed)
    }

    pub async fn call_p(&self, method: &str, args: Vec<Value>, progress: OnProgress) -> Result<Value, StepError> {
        self.services.call(method, args, Some(progress)).await.map_err(StepError::Failed)
    }

    pub fn has(&self, method: &str) -> bool {
        self.services.has(method)
    }

    pub async fn record(&self, item: NewItem) -> Result<(), StepError> {
        (self.record_fn)(item).await.map_err(StepError::Failed)
    }

    pub fn progress(&self, detail: &str, percent: Option<f64>) {
        (self.progress_fn)(detail, percent)
    }

    /// `ctx.ask(input)`: the stored answer, else the run pauses for the owner (phase "run").
    pub fn ask(&self, input: Value) -> Result<Value, StepError> {
        let key = input.get("key").and_then(Value::as_str).unwrap_or_default().to_string();
        if let Some(a) = self.answers.get(&key) {
            return Ok(a.clone());
        }
        let mut spec = input;
        spec["phase"] = json!("run");
        Err(StepError::NeedInput(spec))
    }

    /// `ctx.now().toISOString()`.
    pub fn now_iso(&self) -> String {
        crate::tasks::js::iso(self.now_ms)
    }

    pub fn aborted(&self) -> bool {
        self.cancel.is_cancelled()
    }

    /// define.ts outputOf: an earlier step's output, or a plain failure.
    pub fn output_of(&self, step_id: &str) -> Result<Value, StepError> {
        self.outputs.get(step_id).cloned().ok_or_else(|| StepError::Failed(format!("An earlier step ({step_id}) has no result yet.")))
    }
}

pub type ParseFn = fn(&Value) -> Result<Value, String>;
pub type EstimateFn = fn(&Value) -> Estimate;
pub type RunFn = fn(Value, ActionCtx) -> BoxFuture<StepResult>;

/// ActionDef: a typed action from the catalog. `parse` is its zod schema (params in, clamped params out), `estimate`
/// its preview line with the run's empty facts, `run` the work.
pub struct ActionDef {
    pub key: &'static str,
    pub parse: ParseFn,
    pub estimate: EstimateFn,
    pub run: RunFn,
}

/// StepSpec: one step of a recipe.
#[derive(Debug, Clone, PartialEq)]
pub struct StepSpec {
    pub id: String,
    pub action: String,
    pub params: Value,
}

impl StepSpec {
    pub fn new(id: &str, action: &str, params: Value) -> StepSpec {
        StepSpec { id: id.into(), action: action.into(), params }
    }
}

/// Recipe: the part of a playbook's recipe a run needs: its params schema and its steps. (Defaults, the planner and
/// the inputs run in the app when the owner plans a run, not in the job.)
pub struct Recipe {
    pub key: &'static str,
    pub parse: ParseFn,
    pub steps: fn(&Value) -> Vec<StepSpec>,
    /// The guided checklist (fallback.ts): never run by the job.
    pub checklist: bool,
}
