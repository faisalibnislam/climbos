//! The run engine (packages/runs/src/engine.ts and state.ts): parses a recipe's params, lists its steps and runs them
//! from the stored cursor. After every step the state (cursor, outputs) is saved, so a run paused for the owner
//! (NeedInput), stopped by climbOS closing or retried after a failure carries on from the step it was on. Params
//! always go through the recipe's schema again, so stored params can't smuggle in anything it doesn't allow.

use std::sync::{Arc, Mutex};

use serde_json::{json, Map, Value};

use super::registry::action_for;
use super::types::{ActionCtx, ActionDef, NewItem, Recipe, RunInfo, Services, StepError, StepSpec};
use crate::api::BoxFuture;
use crate::tasks::Cancel;

// ---------------------------------------------------------------- state.ts

/// One step's state.
#[derive(Debug, Clone, PartialEq)]
pub struct StepState {
    pub id: String,
    pub status: String,
    pub summary: Option<String>,
    pub error: Option<String>,
    pub started_at: Option<String>,
    pub finished_at: Option<String>,
}

impl StepState {
    fn pending(id: &str) -> StepState {
        StepState { id: id.into(), status: "pending".into(), summary: None, error: None, started_at: None, finished_at: None }
    }

    fn read(v: &Value) -> StepState {
        let s = |k: &str| v.get(k).and_then(Value::as_str).map(String::from);
        StepState { id: s("id").unwrap_or_default(), status: s("status").unwrap_or_else(|| "pending".into()), summary: s("summary"), error: s("error"), started_at: s("startedAt"), finished_at: s("finishedAt") }
    }

    fn to_json(&self) -> Value {
        let mut m = Map::new();
        m.insert("id".into(), json!(self.id));
        m.insert("status".into(), json!(self.status));
        for (k, v) in [("summary", &self.summary), ("error", &self.error), ("startedAt", &self.started_at), ("finishedAt", &self.finished_at)] {
            if let Some(v) = v {
                m.insert(k.into(), json!(v));
            }
        }
        Value::Object(m)
    }
}

/// RunState: what playbook_runs.state keeps between steps.
#[derive(Debug, Clone, PartialEq)]
pub struct RunState {
    pub cursor: usize,
    pub steps: Vec<StepState>,
    pub outputs: Map<String, Value>,
    pub answers: Map<String, Value>,
    pub waiting: Option<Value>,
    pub briefs: Vec<Value>,
    pub checked: Option<Vec<bool>>,
}

/// initialState().
pub fn initial_state(ids: &[String]) -> RunState {
    RunState { cursor: 0, steps: ids.iter().map(|id| StepState::pending(id)).collect(), outputs: Map::new(), answers: Map::new(), waiting: None, briefs: vec![], checked: None }
}

/// readState(): a stored state, read defensively (older or partial rows).
pub fn read_state(raw: &Value, ids: &[String]) -> RunState {
    let empty = Map::new();
    let s = raw.as_object().unwrap_or(&empty);
    let known: Vec<StepState> = s.get("steps").and_then(Value::as_array).map(|a| a.iter().map(StepState::read).collect()).unwrap_or_default();
    let steps: Vec<StepState> = ids
        .iter()
        .map(|id| {
            // new Map(...) keeps the last of repeated ids.
            known.iter().rev().find(|x| x.id == *id).cloned().unwrap_or_else(|| StepState::pending(id))
        })
        .collect();
    let cursor = match s.get("cursor") {
        Some(Value::Number(n)) if n.as_f64().is_some_and(|f| f.fract() == 0.0) => n.as_f64().unwrap_or(0.0).max(0.0).min(steps.len() as f64) as usize,
        _ => 0,
    };
    let map = |k: &str| match s.get(k) {
        Some(Value::Object(o)) => o.clone(),
        // `typeof [] === "object"`: an array stays an object for JavaScript; read it as its indexes.
        Some(Value::Array(a)) => a.iter().enumerate().map(|(i, v)| (i.to_string(), v.clone())).collect(),
        _ => Map::new(),
    };
    RunState {
        cursor,
        steps,
        outputs: map("outputs"),
        answers: map("answers"),
        waiting: s.get("waiting").filter(|w| !w.is_null()).cloned(),
        briefs: s.get("briefs").and_then(Value::as_array).cloned().unwrap_or_default(),
        checked: s.get("checked").and_then(Value::as_array).map(|a| a.iter().map(truthy).collect()),
    }
}

fn truthy(v: &Value) -> bool {
    match v {
        Value::Null => false,
        Value::Bool(b) => *b,
        Value::Number(n) => n.as_f64().is_some_and(|f| f != 0.0 && !f.is_nan()),
        Value::String(s) => !s.is_empty(),
        _ => true,
    }
}

impl RunState {
    /// The state as stored (the TypeScript's JSON).
    pub fn to_json(&self) -> Value {
        let mut v = json!({
            "cursor": self.cursor,
            "steps": self.steps.iter().map(StepState::to_json).collect::<Vec<_>>(),
            "outputs": self.outputs,
            "answers": self.answers,
            "waiting": self.waiting.clone().unwrap_or(Value::Null),
            "briefs": self.briefs,
        });
        if let Some(c) = &self.checked {
            v["checked"] = json!(c);
        }
        v
    }
}

// ---------------------------------------------------------------- params and steps

/// parseParams(): the recipe's params, or the plain message zod's first issue gives.
pub fn parse_params(recipe: &Recipe, params: &Value) -> Result<Value, String> {
    (recipe.parse)(params).map_err(|m| super::schemas::settings_error((String::new(), m)))
}

/// stepsOf(): the recipe's steps for these params, each checked against its action's schema.
pub fn steps_of(recipe: &Recipe, params: &Value) -> Result<Vec<(StepSpec, Value, &'static ActionDef)>, String> {
    (recipe.steps)(params)
        .into_iter()
        .map(|spec| {
            let action = action_for(&spec.action)?;
            let p = (action.parse)(&spec.params).map_err(|m| format!("Step {} ({}) has settings that don't fit: {m}.", spec.id, spec.action))?;
            Ok((spec, p, action))
        })
        .collect()
}

// ---------------------------------------------------------------- executeRun

/// RunStore: saves the state after each step and records what the run makes.
pub trait RunStore: Send + Sync {
    fn save(&self, state: &RunState) -> BoxFuture<Result<(), String>>;
    fn record(&self, item: NewItem) -> BoxFuture<Result<(), String>>;
}

/// Overall progress: the step's label, a detail, and the run's percent.
pub type RunProgress = Arc<dyn Fn(&str, Option<&str>, Option<f64>) + Send + Sync>;

pub struct ExecuteDeps {
    pub services: Arc<dyn Services>,
    pub store: Arc<dyn RunStore>,
    pub progress: Option<RunProgress>,
    /// Milliseconds since 1970; tests fix it.
    pub now: Arc<dyn Fn() -> f64 + Send + Sync>,
    pub cancel: Cancel,
}

#[derive(Debug, Clone, PartialEq)]
pub enum ExecuteResult {
    Done(RunState),
    NeedsInput(RunState, Value),
    Failed(RunState, String),
    /// climbOS is closing: carry on later from state.cursor.
    Stopped(RunState),
}

impl ExecuteResult {
    pub fn status(&self) -> &'static str {
        match self {
            ExecuteResult::Done(_) => "done",
            ExecuteResult::NeedsInput(..) => "needs_input",
            ExecuteResult::Failed(..) => "failed",
            ExecuteResult::Stopped(_) => "stopped",
        }
    }
    pub fn state(&self) -> &RunState {
        match self {
            ExecuteResult::Done(s) | ExecuteResult::NeedsInput(s, _) | ExecuteResult::Failed(s, _) | ExecuteResult::Stopped(s) => s,
        }
    }
}

/// executeRun(): runs a recipe's steps from the stored cursor. Errors are the database's (saving the state) or a recipe
/// that doesn't fit; a step's own failure is a Failed result.
pub async fn execute_run(recipe: &Recipe, raw_params: &Value, run: &RunInfo, stored: Option<&Value>, deps: &ExecuteDeps) -> Result<ExecuteResult, String> {
    let params = parse_params(recipe, raw_params)?;
    let steps = steps_of(recipe, &params)?;
    let ids: Vec<String> = steps.iter().map(|(s, _, _)| s.id.clone()).collect();
    let mut state = match stored {
        Some(s) => read_state(s, &ids),
        None => initial_state(&ids),
    };
    state.waiting = None;
    // Weights for the overall percent: each step's estimated time (at least one second); labels are the preview lines.
    let estimates: Vec<_> = steps.iter().map(|(_, p, a)| (a.estimate)(p)).collect();
    let weights: Vec<f64> = estimates.iter().map(|e| e.seconds.max(1.0)).collect();
    let total: f64 = weights.iter().sum();
    let before = |i: usize| weights[..i].iter().sum::<f64>();
    let report = |stage: &str, detail: Option<&str>, percent: Option<f64>| {
        if let Some(p) = &deps.progress {
            p(stage, detail, percent);
        }
    };

    for i in state.cursor..steps.len() {
        if deps.cancel.is_cancelled() {
            deps.store.save(&state).await?;
            return Ok(ExecuteResult::Stopped(state));
        }
        let (spec, p, action) = &steps[i];
        let label = estimates[i].text.clone();
        let now = (deps.now)();
        {
            let step = &mut state.steps[i];
            step.status = "running".into();
            if step.started_at.is_none() {
                step.started_at = Some(crate::tasks::js::iso(now));
            }
            step.error = None;
        }
        report(&label, None, Some(before(i) / total * 100.0));
        let store = deps.store.clone();
        let progress = deps.progress.clone();
        let (b, w, l) = (before(i), weights[i], label.clone());
        let ctx = ActionCtx {
            run: run.clone(),
            services: deps.services.clone(),
            outputs: state.outputs.clone(),
            answers: state.answers.clone(),
            record_fn: Arc::new(move |item| store.record(item)),
            progress_fn: Arc::new(move |detail: &str, percent: Option<f64>| {
                if let Some(p) = &progress {
                    let share = percent.unwrap_or(50.0).clamp(0.0, 100.0);
                    p(&l, Some(detail), Some((b + w * share / 100.0) / total * 100.0));
                }
            }),
            now_ms: now,
            cancel: deps.cancel.clone(),
        };
        let result = (action.run)(p.clone(), ctx).await;
        match result {
            Ok(r) => {
                state.outputs.insert(spec.id.clone(), r.output);
                if !r.briefs.is_empty() {
                    state.briefs.extend(r.briefs);
                    state.briefs.truncate(20);
                }
                let step = &mut state.steps[i];
                step.status = "done".into();
                step.summary = Some(super::schemas::slice(&r.summary, 300));
                step.finished_at = Some(crate::tasks::js::iso((deps.now)()));
                state.cursor = i + 1;
                deps.store.save(&state).await?;
            }
            Err(StepError::NeedInput(spec)) => {
                state.steps[i].status = "pending".into();
                state.waiting = Some(spec.clone());
                deps.store.save(&state).await?;
                return Ok(ExecuteResult::NeedsInput(state, spec));
            }
            Err(StepError::Failed(message)) => {
                let step = &mut state.steps[i];
                step.status = "failed".into();
                step.error = Some(super::schemas::slice(&message, 300));
                step.finished_at = Some(crate::tasks::js::iso((deps.now)()));
                deps.store.save(&state).await?;
                return Ok(ExecuteResult::Failed(state, message));
            }
        }
    }
    report("Finished", None, Some(100.0));
    Ok(ExecuteResult::Done(state))
}

/// A store that keeps everything in memory (tests and the parity scenarios).
#[derive(Default)]
pub struct MemoryStore {
    pub states: Mutex<Vec<Value>>,
    pub items: Mutex<Vec<NewItem>>,
}

impl RunStore for MemoryStore {
    fn save(&self, state: &RunState) -> BoxFuture<Result<(), String>> {
        self.states.lock().unwrap_or_else(|e| e.into_inner()).push(state.to_json());
        Box::pin(async { Ok(()) })
    }
    fn record(&self, item: NewItem) -> BoxFuture<Result<(), String>> {
        self.items.lock().unwrap_or_else(|e| e.into_inner()).push(item);
        Box::pin(async { Ok(()) })
    }
}
