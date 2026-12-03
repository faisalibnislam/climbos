//! Parity with @climbos/runs (fixtures/runs*.json, written by apps/mac/src/engine/runs-parity/*.ts): the engine's
//! state reading and helpers, every recipe's steps and every action's estimate for the same params, and whole
//! playbooks run on the two fake worlds.

use serde_json::{json, Value};

use super::engine::{read_state, steps_of};
use super::fakes::{canonical, scenario};
use super::registry::{action_for, actions, recipe_for, recipes, PLAYBOOK_KEYS};
use super::schemas::{clean_text, joined, plural, quoted, strings};

/// Checks every case of a fixture file: `f(name, input)` gives Rust's answer (None: Rust has no such function).
pub fn check_file(file: &str, json_text: &str, f: impl Fn(&str, &Value) -> Option<Value>) {
    let fixture: Value = serde_json::from_str(json_text).unwrap();
    let mut failures = vec![];
    for (name, cases) in fixture.as_object().unwrap() {
        for c in cases.as_array().unwrap() {
            let input = &c["in"];
            match f(name, input) {
                None => failures.push(format!("{file}: no Rust function for {name}")),
                Some(got) => {
                    let (got, want) = (canonical(&got), canonical(&c["out"]));
                    if got != want {
                        failures.push(format!("{file}: {name}({})\n  rust: {}\n  ts:   {}", short(input), got, want));
                    }
                }
            }
        }
    }
    assert!(failures.is_empty(), "{} parity failures:\n{}", failures.len(), failures.join("\n"));
}

fn short(v: &Value) -> String {
    let s = v.to_string();
    if s.len() > 300 {
        format!("{}…", &s[..s.char_indices().take_while(|(i, _)| *i < 300).last().map(|(i, _)| i).unwrap_or(0)])
    } else {
        s
    }
}

/// The functions every area's fixture file may use: steps, estimate and scenario.
pub fn common(name: &str, i: &Value) -> Option<Value> {
    Some(match name {
        "steps" => {
            let key = i["playbook"].as_str().unwrap_or_default();
            match recipe_for(key).filter(|r| !r.checklist) {
                None => json!({ "error": "no recipe" }),
                Some(r) => match super::engine::parse_params(r, &i["params"]).and_then(|p| steps_of(r, &p)) {
                    Ok(steps) => json!(steps.iter().map(|(s, p, _)| json!({ "id": s.id, "action": s.action, "params": p })).collect::<Vec<_>>()),
                    Err(e) => json!({ "error": e }),
                },
            }
        }
        "estimate" => match action_for(i["action"].as_str().unwrap_or_default()) {
            Err(e) => json!({ "error": e }),
            Ok(a) => match (a.parse)(&i["params"]) {
                Ok(p) => (a.estimate)(&p).to_json(),
                Err(e) => json!({ "error": e }),
            },
        },
        "scenario" => tauri::async_runtime::block_on(scenario(i)),
        _ => return None,
    })
}

#[test]
fn runs_core_parity() {
    check_file("runs.json", include_str!("../fixtures/runs.json"), |name, i| {
        Some(match name {
            "playbookKeys" => json!(PLAYBOOK_KEYS),
            "recipeKeys" => json!(recipes().map(|r| r.key).collect::<Vec<_>>()),
            "actionKeys" => json!(actions().map(|a| a.key).collect::<Vec<_>>()),
            "readState" => read_state(&i["raw"], &strings(Some(&i["ids"]))).to_json(),
            "cleanText" => json!(clean_text(Some(&i["v"]), i["max"].as_u64().unwrap_or(0) as usize)),
            "plural" => json!(plural(i["n"].as_f64().unwrap_or(0.0), i["one"].as_str().unwrap_or_default(), i["many"].as_str().unwrap_or_default())),
            "joined" => json!(joined(&strings(Some(i)))),
            "quoted" => json!(quoted(&strings(Some(i)))),
            other => return common(other, i),
        })
    });
}
