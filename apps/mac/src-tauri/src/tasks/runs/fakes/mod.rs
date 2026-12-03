//! An in-memory workspace implementing RunServices, for tests of actions and recipes (packages/runs/src/testing.ts,
//! testing-site.ts and testing-pages.ts), and the scenario runner the parity fixtures use: the same playbook, params
//! and seed run on the TypeScript fake world and on this one must give the same transcript (status, state, items,
//! service calls), ids made by the fakes numbered by first appearance.
//!
//! The world is JSON: each area keeps its own keys (fakeWorld's field names) in `data`, with its defaults and its
//! service fakes in its own module. Not for production.

pub mod content;
pub mod journeys;
pub mod leads;
pub mod pages;
pub mod site;

use std::collections::HashMap;
use std::sync::{Arc, Mutex};

use serde_json::{json, Map, Value};

use super::engine::{execute_run, ExecuteDeps, ExecuteResult, MemoryStore};
use super::registry::recipe_for;
use super::types::{OnProgress, RunInfo, Services};
use crate::api::BoxFuture;
use crate::tasks::Cancel;

/// testing.ts RUN.
pub fn run_info() -> RunInfo {
    RunInfo {
        id: "00000000-0000-4000-8000-00000000ffff".into(),
        workspace_id: "00000000-0000-4000-8000-00000000fffe".into(),
        slug: "clinic".into(),
        started_by: "00000000-0000-4000-8000-00000000fffd".into(),
        recommendation_id: None,
        scheduled: false,
    }
}

/// The fixed clock of the scenarios (2026-11-30T12:00:00Z, testing.ts's "now").
pub const NOW_MS: f64 = 1_796_040_000_000.0;

pub struct FakeWorld {
    /// Each area's state by fakeWorld's field names.
    pub data: Map<String, Value>,
    /// fakeWorld's `log`.
    pub log: Vec<String>,
    /// Every service call: [method, args].
    pub calls: Vec<Value>,
    next: u64,
    next9: u64,
}

impl FakeWorld {
    /// fakeWorld(seed): every area's defaults, then the seed's keys.
    pub fn new(seed: &Value) -> FakeWorld {
        let mut data = Map::new();
        leads::defaults(&mut data);
        journeys::defaults(&mut data);
        pages::defaults(&mut data);
        site::defaults(&mut data);
        content::defaults(&mut data);
        if let Some(o) = seed.as_object() {
            for (k, v) in o {
                data.insert(k.clone(), v.clone());
            }
        }
        FakeWorld { data, log: vec![], calls: vec![], next: 0, next9: 0 }
    }

    /// testing.ts fakeId().
    pub fn id(&mut self) -> String {
        self.next += 1;
        format!("00000000-0000-4000-8000-{:012x}", self.next)
    }

    /// testing-pages.ts id().
    pub fn id9(&mut self) -> String {
        self.next9 += 1;
        format!("00000000-0000-4000-9000-{:012x}", self.next9)
    }

    pub fn get(&self, key: &str) -> &Value {
        self.data.get(key).unwrap_or(&Value::Null)
    }

    pub fn get_mut(&mut self, key: &str) -> &mut Value {
        self.data.entry(key.to_string()).or_insert(Value::Null)
    }

    /// An array field (made an array when missing).
    pub fn list_mut(&mut self, key: &str) -> &mut Vec<Value> {
        let v = self.get_mut(key);
        if !v.is_array() {
            *v = json!([]);
        }
        v.as_array_mut().unwrap()
    }

    pub fn list(&self, key: &str) -> &[Value] {
        self.get(key).as_array().map(Vec::as_slice).unwrap_or(&[])
    }
}

#[derive(Clone)]
pub struct FakeServices {
    pub w: Arc<Mutex<FakeWorld>>,
}

impl FakeServices {
    pub fn new(seed: &Value) -> FakeServices {
        FakeServices { w: Arc::new(Mutex::new(FakeWorld::new(seed))) }
    }

    pub fn world(&self) -> std::sync::MutexGuard<'_, FakeWorld> {
        self.w.lock().unwrap_or_else(|e| e.into_inner())
    }

    fn dispatch(&self, method: &str, args: Vec<Value>, progress: Option<OnProgress>) -> Result<Value, String> {
        self.world().calls.push(json!([method, args]));
        // native-runs-b1: calls the journeys scenarios need before the leads fakes are merged (reconcile at merge).
        if let Some(r) = journeys::shared(self, method, &args) {
            return r;
        }
        let (area, verb) = method.split_once('.').unwrap_or((method, ""));
        match area {
            "leads" | "pipeline" | "outreach" | "partners" | "drafts" | "sender" => leads::call(self, area, verb, args, progress),
            "journeys" => journeys::call(self, area, verb, args, progress),
            "pages" | "commerce" => pages::call(self, area, verb, args, progress),
            "site" | "searchConsole" => site::call(self, area, verb, args, progress),
            "content" | "insights" | "ads" | "experiments" | "copy" => content::call(self, area, verb, args, progress),
            _ => Err(super::services::unknown(area, verb)),
        }
    }
}

impl Services for FakeServices {
    fn call(&self, method: &str, args: Vec<Value>, progress: Option<OnProgress>) -> BoxFuture<Result<Value, String>> {
        let r = self.dispatch(method, args, progress);
        Box::pin(async move { r })
    }
}

// ---------------------------------------------------------------- the scenario transcript

/// Ids the fakes make, numbered by first appearance ("#1", "#2"), so the two sides' counters needn't agree; the RUN's
/// own ids stay as they are.
pub fn number_ids(v: &Value) -> Value {
    fn walk(v: &Value, seen: &mut HashMap<String, usize>) -> Value {
        match v {
            Value::String(s) => Value::String(rewrite(s, seen)),
            Value::Array(a) => Value::Array(a.iter().map(|x| walk(x, seen)).collect()),
            Value::Object(o) => {
                // Keys first (decisions by id), in order.
                let mut out = Map::new();
                for (k, x) in o {
                    let k2 = rewrite(k, seen);
                    out.insert(k2, walk(x, seen));
                }
                Value::Object(out)
            }
            other => other.clone(),
        }
    }
    fn rewrite(s: &str, seen: &mut HashMap<String, usize>) -> String {
        let re = regex::Regex::new(r"00000000-0000-4000-[89]000-[0-9a-f]{12}").unwrap();
        re.replace_all(s, |c: &regex::Captures| {
            let id = c[0].to_string();
            if id.ends_with("00000000ffff") || id.ends_with("00000000fffe") || id.ends_with("00000000fffd") {
                return id;
            }
            let n = seen.len() + 1;
            format!("#{}", seen.entry(id).or_insert(n))
        })
        .into_owned()
    }
    walk(v, &mut HashMap::new())
}

/// JSON as the comparisons see it: nulls left out of objects (JSON.stringify drops undefined, Rust writes null) and
/// whole numbers as integers.
pub fn canonical(v: &Value) -> Value {
    match v {
        Value::Object(o) => Value::Object(o.iter().filter(|(_, x)| !x.is_null()).map(|(k, x)| (k.clone(), canonical(x))).collect()),
        Value::Array(a) => Value::Array(a.iter().map(canonical).collect()),
        Value::Number(n) => match n.as_f64() {
            Some(f) if f.fract() == 0.0 && f.abs() < 9.0e15 => json!(f as i64),
            Some(f) => json!(f),
            None => v.clone(),
        },
        other => other.clone(),
    }
}

/// Runs a playbook on a fresh fake world: `{ playbook, params, seed?, stored?, run? }` in, the transcript out.
pub async fn scenario(input: &Value) -> Value {
    let services = FakeServices::new(input.get("seed").unwrap_or(&Value::Null));
    let store = Arc::new(MemoryStore::default());
    let mut run = run_info();
    if let Some(s) = input.pointer("/run/scheduled").and_then(Value::as_bool) {
        run.scheduled = s;
    }
    if let Some(r) = input.pointer("/run/recommendationId").and_then(Value::as_str) {
        run.recommendation_id = Some(r.into());
    }
    let key = input.get("playbook").and_then(Value::as_str).unwrap_or_default();
    let Some(recipe) = recipe_for(key) else { return json!({ "error": "no recipe" }) };
    let deps = ExecuteDeps { services: Arc::new(services.clone()), store: store.clone(), progress: None, now: Arc::new(|| NOW_MS), cancel: Cancel::default() };
    let stored = input.get("stored").filter(|s| !s.is_null());
    let result = execute_run(recipe, input.get("params").unwrap_or(&Value::Null), &run, stored, &deps).await;
    let w = services.world();
    let calls = json!(w.calls);
    let out = match result {
        Err(e) => json!({ "error": e, "calls": calls }),
        Ok(r) => {
            let (error, waiting) = match &r {
                ExecuteResult::Failed(_, e) => (json!(e), Value::Null),
                ExecuteResult::NeedsInput(_, spec) => (Value::Null, spec.clone()),
                _ => (Value::Null, Value::Null),
            };
            let mut world = Map::new();
            leads::snapshot(&w, &mut world);
            journeys::snapshot(&w, &mut world);
            pages::snapshot(&w, &mut world);
            site::snapshot(&w, &mut world);
            content::snapshot(&w, &mut world);
            let items: Vec<Value> = store.items.lock().unwrap_or_else(|e| e.into_inner()).iter().map(|i| i.to_json()).collect();
            json!({ "status": r.status(), "error": error, "waiting": waiting, "state": r.state().to_json(), "items": items, "log": w.log, "calls": calls, "world": world })
        }
    };
    number_ids(&out)
}
