//! Parity with the TypeScript gate (parity.json, written by packages/plan/quality/gate-export.test.ts from cases.ts and
//! gate-core.ts) and the run's flow. Fake models only.

use std::collections::VecDeque;
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, AtomicUsize, Ordering};

use super::*;

fn parity() -> &'static Value {
    static P: OnceLock<Value> = OnceLock::new();
    P.get_or_init(|| serde_json::from_str(include_str!("parity.json")).expect("parity.json"))
}

fn case(id: &str) -> &'static Case {
    cases().iter().find(|c| c.id == id).unwrap_or_else(|| panic!("no case {id}"))
}

/// The shell's answer for `text`, with the fixed timings the TypeScript's fake model gives.
fn answer(text: &str) -> Value {
    json!({ "text": text, "promptTokens": 200, "tokens": 60, "cut": false, "firstTokenMs": 120, "tokensPerSecond": 42.5, "ms": 600, "peakMemory": 3u64 << 30 })
}

/// A model file that answers every call with `text`.
fn answering(text: &str) -> Generate {
    let text = text.to_string();
    Arc::new(move |_| {
        let a = answer(&text);
        Box::pin(async move { Ok(a) })
    })
}

/// The export's clock: it moves 250 ms each time it is read, from 1000.
fn clock() -> Arc<dyn Fn() -> f64 + Send + Sync> {
    let t = Arc::new(AtomicU64::new(1_000));
    Arc::new(move || (t.fetch_add(250, Ordering::SeqCst) + 250) as f64)
}

fn block<T>(f: impl std::future::Future<Output = T>) -> T {
    tauri::async_runtime::block_on(f)
}

#[test]
fn every_feature_has_its_cases_under_unique_ids() {
    let features = gated_features();
    assert_eq!(features, calls::FEATURES.iter().map(|f| f.to_string()).collect::<Vec<_>>());
    for f in &features {
        assert!(local_feature(f).is_some(), "{f} isn't a local AI feature");
        assert!(cases().iter().filter(|c| &c.feature == f).count() >= 3, "{f} has fewer than three cases");
    }
    let ids: std::collections::HashSet<&str> = cases().iter().map(|c| c.id.as_str()).collect();
    assert_eq!(ids.len(), cases().len());
    assert_eq!(cases().len(), 66);
}

#[test]
fn rubric_scores_match_the_typescript() {
    let mut wrong = Vec::new();
    for s in parity()["scores"].as_array().unwrap() {
        let c = case(s["id"].as_str().unwrap());
        let got = score::score(&c.feature, &c.reference, &s["output"]);
        let want = s["score"].as_f64().unwrap();
        if (got - want).abs() > 1e-12 {
            wrong.push(format!("{} {}: {got} (TypeScript {want})", c.id, s["output"]));
        }
    }
    assert!(wrong.is_empty(), "{} scores differ:\n{}", wrong.len(), wrong.join("\n"));
}

#[test]
fn verdicts_match_the_typescript() {
    let p = parity();
    let cand: Candidate = serde_json::from_value(p["candidate"].clone()).unwrap();
    let bar: GateBar = serde_json::from_value(p["bar"].clone()).unwrap();
    assert_eq!(bar, catalog().local_ai_gate.bar, "the bar is the shipped gate's");
    for s in p["summaries"].as_array().unwrap() {
        let rows: Vec<CaseResult> = serde_json::from_value(s["rows"].clone()).unwrap();
        let feature = s["feature"].as_str().unwrap();
        let got = summarise_feature(feature, &rows, &cand, &bar, s["memoryMb"].as_f64().unwrap());
        let want: ModelResult = serde_json::from_value(s["result"].clone()).unwrap();
        assert_eq!(got, want, "{feature} {}", s["name"]);
    }
}

/// The router's checks name their check; the production calls' own failures are worded by each call.
fn router_reason(r: &Value) -> Option<&str> {
    r.as_str().filter(|r| ["format:", "length:", "refusal:", "language:"].iter().any(|p| r.starts_with(p)))
}

#[test]
fn each_case_on_a_fake_model_matches_the_typescript() {
    let mut wrong = Vec::new();
    for want in parity()["runs"].as_array().unwrap() {
        let id = want["id"].as_str().unwrap();
        let (base, variant) = id.split_once('#').map_or((id, None), |(b, v)| (b, Some(v)));
        let c = case(base);
        let text = match variant {
            None => c.reference_answer.clone(),
            Some("empty") => "{}".into(),
            _ => "I'm sorry, but I can't help with that.".into(),
        };
        let model = GateModel::new("fake", &c.feature, answering(&text));
        let now = clock();
        let got = block(run_case(c, model, "fake", now.as_ref()));
        let got = serde_json::to_value(&got).unwrap();
        for k in ["ok", "score", "firstTokenMs", "totalMs", "tokensPerSecond", "calls", "peakMemory"] {
            if got[k].as_f64() != want[k].as_f64() || got[k].as_bool() != want[k].as_bool() {
                wrong.push(format!("{id} {k}: {} (TypeScript {}; reasons {} / {})", got[k], want[k], got["reason"], want["reason"]));
            }
        }
        if router_reason(&want["reason"]).is_some() && got["reason"] != want["reason"] {
            wrong.push(format!("{id} reason: {} (TypeScript {})", got["reason"], want["reason"]));
        }
    }
    assert!(wrong.is_empty(), "{} differences:\n{}", wrong.len(), wrong.join("\n"));
}

// ------------------------------------------------------------------------------------------------ the run

/// A model file answering the warm-up, then each case's reference answer in order.
fn references(cases: &[Case]) -> (Generate, Arc<Mutex<Vec<Value>>>) {
    let queue: Arc<Mutex<VecDeque<String>>> = Arc::new(Mutex::new(std::iter::once("OK".to_string()).chain(cases.iter().map(|c| c.reference_answer.clone())).collect()));
    let seen = Arc::new(Mutex::new(Vec::new()));
    let s2 = Arc::clone(&seen);
    let g: Generate = Arc::new(move |params| {
        s2.lock().unwrap().push(params);
        let text = queue.lock().unwrap().pop_front().unwrap_or_default();
        let a = answer(&text);
        Box::pin(async move { Ok(a) })
    });
    (g, seen)
}

type Steps = Arc<Mutex<Vec<(u64, u64, String, Option<String>)>>>;

fn input(features: Option<Vec<String>>, ready: Arc<dyn Fn() -> Option<String> + Send + Sync>, stopped: Arc<dyn Fn() -> bool + Send + Sync>) -> (GateRunInput, Steps) {
    let steps: Steps = Arc::default();
    let s2 = Arc::clone(&steps);
    let progress: super::super::core::GateProgress = Arc::new(move |d, t, w, slow| s2.lock().unwrap().push((d, t, w.to_string(), slow.map(str::to_string))));
    let i = GateRunInput { name: "fake".into(), tier: "16gb".into(), bytes: 2_500_000_000, params: 4e9, active_params: 4e9, gguf: PathBuf::from("/nonexistent/model.gguf"), features, progress, stopped, ready, background: false };
    (i, steps)
}

fn deps(generate: Generate, cases: Vec<Case>, sleeps: Arc<AtomicUsize>) -> RunDeps {
    RunDeps {
        generate,
        now: clock(),
        sleep: Arc::new(move |_| {
            sleeps.fetch_add(1, Ordering::SeqCst);
            Box::pin(async {})
        }),
        pause: Duration::from_secs(30),
        cases,
    }
}

#[test]
fn reference_answers_pass_every_feature_with_progress() {
    let all = cases().to_vec();
    let (generate, seen) = references(&all);
    let (i, steps) = input(None, Arc::new(|| None), Arc::new(|| false));
    let out = block(run_gate(&i, &deps(generate, all.clone(), Arc::default()))).ok().expect("the gate runs");
    assert_eq!(out.keys().cloned().collect::<Vec<_>>(), { let mut f = gated_features(); f.sort(); f });
    for (f, r) in &out {
        assert!(r.approved, "{f}: {}", r.why);
        assert_eq!((r.tier.as_str(), r.memory_mb, r.first_token_ms, r.total_ms), ("16gb", 3072.0, 120.0, 250.0), "{f}");
    }
    let steps = steps.lock().unwrap();
    let total = all.len() as u64 + 1;
    assert_eq!(steps.first().unwrap(), &(0, total, "Loading fake".to_string(), None));
    assert_eq!(steps[1], (1, total, "Example 1 of 66: plan explain".to_string(), None));
    assert_eq!(steps.last().unwrap(), &(total, total, "Done".to_string(), None));
    // The warm-up asks for little; each case gets its feature's token limit.
    let seen = seen.lock().unwrap();
    assert_eq!(seen[0]["maxTokens"], 16);
    assert_eq!(seen.len(), all.len() + 1);
    assert!(seen[1..].iter().all(|p| p["maxTokens"].as_u64().unwrap() <= 1_800));
}

#[test]
fn an_update_checks_only_its_features_and_a_wrong_model_fails() {
    let label: Vec<Case> = cases().iter().filter(|c| c.feature == "outreach_label").cloned().collect();
    let (i, _) = input(Some(vec!["outreach_label".into()]), Arc::new(|| None), Arc::new(|| false));
    // Always "interested": right for two of the four replies.
    let out = block(run_gate(&i, &deps(answering("interested"), cases().to_vec(), Arc::default()))).ok().unwrap();
    assert_eq!(out.len(), 1);
    let r = &out["outreach_label"];
    assert_eq!(r.examples, label.len() as u64);
    assert!(!r.approved);
    assert_eq!(r.why, "scored 0.50 (needs 0.8)");
}

#[test]
fn it_waits_while_the_mac_is_busy_and_stops_when_asked() {
    // Busy for the first two asks: the bar says why, and the run sleeps between asks.
    let asks = Arc::new(AtomicUsize::new(0));
    let a2 = Arc::clone(&asks);
    let ready: Arc<dyn Fn() -> Option<String> + Send + Sync> = Arc::new(move || (a2.fetch_add(1, Ordering::SeqCst) < 2).then(|| "Waits until the Mac has been idle for 5 minutes".to_string()));
    let (i, steps) = input(Some(vec!["outreach_label".into()]), ready, Arc::new(|| false));
    let sleeps = Arc::new(AtomicUsize::new(0));
    let label: Vec<Case> = cases().iter().filter(|c| c.feature == "outreach_label").cloned().collect();
    let (generate, _) = references(&label);
    let out = block(run_gate(&i, &deps(generate, label, Arc::clone(&sleeps)))).ok().unwrap();
    assert!(out["outreach_label"].approved, "{}", out["outreach_label"].why);
    assert_eq!(sleeps.load(Ordering::SeqCst), 2);
    let paused: Vec<_> = steps.lock().unwrap().iter().filter(|s| s.2.starts_with("Paused")).cloned().collect();
    assert_eq!(paused[0], (0, 5, "Paused: Loading fake".to_string(), Some("Waits until the Mac has been idle for 5 minutes".to_string())));
    assert_eq!(paused.len(), 2);

    // The app closing stops it; it runs again next time.
    let (i, _) = input(None, Arc::new(|| None), Arc::new(|| true));
    assert!(matches!(block(run_gate(&i, &deps(answering("{}"), cases().to_vec(), Arc::default()))), Err(GateError::Stopped)));
    // A model that can't load fails the run.
    let broken: Generate = Arc::new(|_| Box::pin(async { Err("no such file".to_string()) }));
    let (i, _) = input(None, Arc::new(|| None), Arc::new(|| false));
    assert!(matches!(block(run_gate(&i, &deps(broken, cases().to_vec(), Arc::default()))), Err(GateError::Failed(e)) if e == "no such file"));
}

#[test]
fn a_slow_load_is_named_on_the_bar() {
    let label: Vec<Case> = cases().iter().filter(|c| c.feature == "outreach_label").cloned().collect();
    let (generate, _) = references(&label);
    let (i, steps) = input(Some(vec!["outreach_label".into()]), Arc::new(|| None), Arc::new(|| false));
    let mut d = deps(generate, label, Arc::default());
    // The warm-up takes 25 s on this clock.
    let t = Arc::new(AtomicU64::new(0));
    d.now = Arc::new(move || {
        let n = t.fetch_add(1, Ordering::SeqCst);
        if n == 0 {
            0.0
        } else {
            25_000.0 + n as f64
        }
    });
    block(run_gate(&i, &d)).ok().unwrap();
    assert_eq!(steps.lock().unwrap()[1].3.as_deref(), Some("Loading the model took 25 s"));
}

#[test]
fn intent_match_checks_its_answer() {
    let c = case("intent_match:acme-robotics");
    let raw = json!({ "fits": true, "offering": "Payroll software", "because": "They are hiring payroll roles.", "signal_ids": ["s9"] });
    assert_eq!(calls::check_intent_match(&raw, &c.input).unwrap_err(), vec!["cites unknown evidence", "a sentence isn't tied to the evidence"]);
    let raw = json!({ "fits": false, "offering": "", "because": "", "signal_ids": [] });
    assert_eq!(calls::check_intent_match(&raw, &c.input).unwrap(), json!({ "need": null, "headlines": [] }));
    let p = calls::intent_prompt(&c.input);
    assert!(p.contains("<company>\n{\n  \"name\": \"Acme Robotics\",\n  \"category\": \"Robotics\",\n  \"city\": \"Austin\"\n}\n</company>"), "{p}");
}
