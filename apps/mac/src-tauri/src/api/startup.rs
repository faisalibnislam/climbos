//! The startup view without Node: `GET /__climbos/startup` → `{ launch, running, finished }` (startup-steps.ts
//! `startupReport` and engine-api.ts). Steps come from the background window (its `startup_step` bridge events) and
//! from Rust ([`step`]); the launch step is the window's last `launch` bridge event.

use std::collections::HashMap;
use std::sync::Mutex;
use std::time::Instant;

use serde_json::{json, Value};

use super::{ApiError, Reply, Request, Router};

#[derive(Default)]
struct State {
    running: HashMap<String, Instant>,
    finished: Vec<(String, u64)>,
    launch: Option<Value>,
}

static STATE: Mutex<Option<State>> = Mutex::new(None);

fn with<T>(f: impl FnOnce(&mut State) -> T) -> T {
    f(STATE.lock().unwrap_or_else(|e| e.into_inner()).get_or_insert_with(State::default))
}

fn ended(name: &str, ms: u64) {
    with(|s| {
        s.running.remove(name);
        s.finished.push((name.to_string(), ms));
        if s.finished.len() > 80 {
            let cut = s.finished.len() - 40;
            s.finished.drain(..cut);
        }
    });
}

/// A Rust start-up step: running until the guard is dropped, then finished with its time (and logged).
pub struct Step {
    name: String,
    t0: Instant,
}

pub fn step(name: &str) -> Step {
    with(|s| s.running.insert(name.to_string(), Instant::now()));
    Step { name: name.to_string(), t0: Instant::now() }
}

impl Drop for Step {
    fn drop(&mut self) {
        let ms = self.t0.elapsed().as_millis() as u64;
        ended(&self.name, ms);
        eprintln!("[shell] step {} {ms} ms", self.name);
    }
}

/// The window's `startup_step` bridge event: `{ name, state: "start" | "end", ms? }`.
pub fn window_step(e: &Value) {
    let Some(name) = e.get("name").and_then(Value::as_str) else { return };
    match e.get("state").and_then(Value::as_str) {
        Some("start") => {
            with(|s| s.running.insert(name.to_string(), Instant::now()));
        }
        Some("end") => ended(name, e.get("ms").and_then(Value::as_u64).unwrap_or(0)),
        _ => {}
    }
}

/// The window's `launch` bridge event (LaunchProgress fields beside `topic`).
pub fn launch(e: &Value) {
    let step = e.get("step").cloned().unwrap_or(Value::Null);
    if step.is_null() {
        return;
    }
    with(|s| s.launch = Some(json!({ "step": step, "detail": e.get("detail").cloned().unwrap_or(Value::Null) })));
}

/// What start-up is doing right now.
pub fn report() -> Value {
    with(|s| {
        let mut running: Vec<(String, u64)> = s.running.iter().map(|(n, t)| (n.clone(), t.elapsed().as_millis() as u64)).collect();
        running.sort_by_key(|a| std::cmp::Reverse(a.1));
        let from = s.finished.len().saturating_sub(40);
        json!({
            "launch": s.launch.clone().unwrap_or(Value::Null),
            "running": running.iter().map(|(n, ms)| json!({ "name": n, "ms": ms })).collect::<Vec<_>>(),
            "finished": s.finished[from..].iter().map(|(n, ms)| json!({ "name": n, "ms": ms })).collect::<Vec<_>>(),
        })
    })
}

pub fn register(r: &mut Router) {
    r.any("/__climbos/startup", startup);
}

async fn startup(req: Request) -> Result<Reply, ApiError> {
    req.caller.signed_in()?;
    Ok(Reply::ok(report()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn steps_and_launch_show_in_the_report() {
        window_step(&json!({ "name": "opening_database", "state": "start" }));
        {
            let _s = step("rust_step_test");
            let r = report();
            assert!(r["running"].as_array().unwrap().iter().any(|x| x["name"] == "rust_step_test"));
        }
        window_step(&json!({ "name": "opening_database", "state": "end", "ms": 120 }));
        launch(&json!({ "topic": "launch", "step": "ready", "detail": "Ready" }));
        let r = report();
        assert_eq!(r["launch"], json!({ "step": "ready", "detail": "Ready" }));
        let finished = r["finished"].as_array().unwrap();
        assert!(finished.iter().any(|x| x == &json!({ "name": "opening_database", "ms": 120 })));
        assert!(finished.iter().any(|x| x["name"] == "rust_step_test"));
        assert!(!r["running"].as_array().unwrap().iter().any(|x| x["name"] == "opening_database"));
    }
}
