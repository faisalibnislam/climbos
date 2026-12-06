//! The Directory's AI gate: the suggested searches (search/directory_ai.rs, the small local Qwen) and the fit order's
//! meaning (e5), each on labelled cases (directory_cases.json). Like the features' gate, each case runs the feature's
//! real production call (the same prompt, schema and checks the RPC uses) and is scored; a model passes when every
//! case passes within the speed budget, and the app uses the smallest model that passed.
//!
//! The scoring runs in every test run on hand-written reference answers (they must score 1). The models run by hand:
//!
//!   CLIMBOS_GATE_GGUFS="qwen3.5-2b=/path/model.gguf,qwen3.5-4b=/path/model.gguf" \
//!   CLIMBOS_BENCH_MODELS=/path/with/e5-small cargo test --lib --release directory_gate -- --ignored --nocapture
//!
//! Results on this Mac (M5 Pro, 48 GB, Metal), 2026-12-04: see DIRECTORY_SUGGEST_MODELS. e5 fit cases, 2026-12-06, real
//! multilingual-e5-small @614241f: titles auc 0.920, precision 0.96, recall 0.84; industries auc 0.952, precision 1.00,
//! recall 0.86, at FIT_FLOOR 0.87 (0.86 let wrong titles through: precision 0.82). A page of 40 values: 81 ms cold.

use std::collections::HashSet;
use std::sync::OnceLock;

use serde::Deserialize;
use serde_json::Value;

use crate::search::directory_ai::{read_suggestions, PickedSearch, SuggestFact};

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SuggestCase {
    pub id: String,
    pub one_liner: String,
    pub pains: Vec<String>,
    pub facts: Vec<SuggestFact>,
    pub reference: Value,
}

#[derive(Clone, Debug, Deserialize)]
pub struct FitCase {
    pub id: String,
    pub kind: String,
    pub anchors: Vec<String>,
    pub yes: Vec<String>,
    pub no: Vec<String>,
}

#[derive(Deserialize)]
struct File {
    suggest: Vec<SuggestCase>,
    fit: Vec<FitCase>,
}

fn file() -> &'static File {
    static F: OnceLock<File> = OnceLock::new();
    F.get_or_init(|| serde_json::from_str(include_str!("directory_cases.json")).expect("gate directory_cases.json"))
}

pub fn suggest_cases() -> &'static [SuggestCase] {
    &file().suggest
}

pub fn fit_cases() -> &'static [FitCase] {
    &file().fit
}

/// The language models that passed the suggested searches' gate on this Mac, smallest first. The app uses the first
/// one installed; none installed: the window's rules. 2026-12-04, 8 cases each, all usable:
///
/// - qwen3.5-2b: 8/8 passed, scores 0.75-1.00 (mean 0.90), median 3.9 s, slowest 8.9 s (logistics-routing, cold load).
/// - qwen3.5-4b: 8/8 passed, scores 0.75-1.00 (mean 0.91), median 5.6 s, slowest 7.3 s.
///
/// qwen3-1.7b and qwen3-4b (the tiers' defaults) weren't in the model cache, so they aren't listed.
pub const DIRECTORY_SUGGEST_MODELS: [&str; 2] = ["qwen3.5-2b", "qwen3.5-4b"];

/// The whole answer's budget (the RPC waits up to 15 s, the window shows a progress bar meanwhile and keeps the answer).
pub const SUGGEST_BUDGET_MS: f64 = 8_000.0;

/// What each case is scored on, each 0..1: at least two usable searches; every buyer role (or the seniority and
/// department) in one of them, and different industries when one role has several; places kept when the profile has
/// them; titles that say only what their facts say.
#[derive(Clone, Debug, PartialEq)]
pub struct SuggestScore {
    pub usable: f64,
    pub coverage: f64,
    pub places: f64,
    pub titles: f64,
}

impl SuggestScore {
    pub fn total(&self) -> f64 {
        (self.usable + self.coverage + self.places + self.titles) / 4.0
    }
    /// A case passes with two usable searches and a score of at least 0.75.
    pub fn passed(&self) -> bool {
        self.usable >= 1.0 && self.total() >= 0.75
    }
}

pub fn score_suggest(case: &SuggestCase, picked: &[PickedSearch]) -> SuggestScore {
    let kind = |id: &str| case.facts.iter().find(|f| f.id == id).map(|f| f.kind.as_str()).unwrap_or("");
    let usable = if picked.len() >= 2 { 1.0 } else { picked.len() as f64 / 2.0 };
    let used: HashSet<&str> = picked.iter().flat_map(|p| p.facts.iter().map(String::as_str)).collect();
    let roles: Vec<&str> = case.facts.iter().filter(|f| f.kind == "role").map(|f| f.id.as_str()).take(3).collect();
    let coverage = if !roles.is_empty() {
        let mut parts = vec![roles.iter().filter(|r| used.contains(*r)).count() as f64 / roles.len() as f64];
        let industries = case.facts.iter().filter(|f| f.kind == "industry").count();
        if roles.len() == 1 && industries > 1 {
            // One role, several industries: the searches should spread across them.
            let distinct: HashSet<&str> = picked.iter().flat_map(|p| p.facts.iter().filter(|f| kind(f) == "industry").map(String::as_str)).collect();
            parts.push((distinct.len().min(2)) as f64 / 2.0);
            // ...and no search should take every industry at once (that is the plain profile search).
            parts.push(picked.iter().filter(|p| p.facts.iter().filter(|f| kind(f) == "industry").count() < industries).count() as f64 / picked.len().max(1) as f64);
        }
        parts.iter().sum::<f64>() / parts.len() as f64
    } else {
        let wanted: Vec<&str> = case.facts.iter().filter(|f| f.kind == "seniority" || f.kind == "department").map(|f| f.id.as_str()).collect();
        if wanted.is_empty() {
            1.0
        } else {
            wanted.iter().filter(|w| used.contains(*w)).count() as f64 / wanted.len() as f64
        }
    };
    let has_places = case.facts.iter().any(|f| f.kind == "country");
    let places = if !has_places || picked.is_empty() { 1.0 } else { picked.iter().filter(|p| p.facts.iter().any(|f| kind(f) == "country")).count() as f64 / picked.len() as f64 };
    let titles = if picked.is_empty() { 0.0 } else { picked.iter().filter(|p| p.title.is_some()).count() as f64 / picked.len() as f64 };
    SuggestScore { usable, coverage, places, titles }
}

/// One case's answer (the model's JSON) through the RPC's checks, then scored.
pub fn score_answer(case: &SuggestCase, answer: &Value) -> (Vec<PickedSearch>, SuggestScore) {
    let picked = read_suggestions(&case.facts, answer);
    let s = score_suggest(case, &picked);
    (picked, s)
}

// ------------------------------------------------------------------------------------------------------------ fit

/// e5's cosine floor and ceiling for the fit order's meaning part (directory-fit.ts MEANING_FLOOR and MEANING_FULL):
/// below the floor a title counts nothing, at the ceiling fully. To be checked on fit_cases() with a real e5-small.
pub const FIT_FLOOR: f64 = 0.87;
pub const FIT_FULL: f64 = 0.93;

/// How well the cosines separate the right values from the wrong ones (the area under the ROC curve, 0.5 is chance),
/// and the precision and recall of "at or above `floor`".
#[derive(Clone, Debug, PartialEq)]
pub struct FitScore {
    pub auc: f64,
    pub precision: f64,
    pub recall: f64,
}

pub fn score_fit(yes: &[f64], no: &[f64], floor: f64) -> FitScore {
    let mut wins = 0.0;
    for y in yes {
        for n in no {
            wins += if y > n {
                1.0
            } else if (y - n).abs() < 1e-9 {
                0.5
            } else {
                0.0
            };
        }
    }
    let auc = if yes.is_empty() || no.is_empty() { 0.0 } else { wins / (yes.len() * no.len()) as f64 };
    let tp = yes.iter().filter(|s| **s >= floor).count() as f64;
    let fp = no.iter().filter(|s| **s >= floor).count() as f64;
    FitScore { auc, precision: if tp + fp > 0.0 { tp / (tp + fp) } else { 1.0 }, recall: if yes.is_empty() { 0.0 } else { tp / yes.len() as f64 } }
}

/// The fit gate's bar: the right titles and industries ranked above the wrong ones nearly always, and few wrong ones
/// over the floor (the floor gives a fit reason, so a wrong one is a false "why").
pub fn fit_passed(s: &FitScore) -> bool {
    s.auc >= 0.9 && s.precision >= 0.9
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::search::directory_ai::suggest_ask;

    #[test]
    fn every_reference_answer_scores_full_marks() {
        assert!(suggest_cases().len() >= 8);
        for c in suggest_cases() {
            assert!(suggest_ask(&c.facts, &c.one_liner, &c.pains).is_some(), "{}", c.id);
            let (picked, s) = score_answer(c, &c.reference);
            assert_eq!(s, SuggestScore { usable: 1.0, coverage: 1.0, places: 1.0, titles: 1.0 }, "{} {:?}", c.id, picked);
            assert!(s.passed());
        }
    }

    #[test]
    fn weak_answers_fail() {
        let c = &suggest_cases()[0];
        // One search, all roles missing but one, and an invented title.
        let (_, s) = score_answer(c, &serde_json::json!({ "searches": [{ "facts": ["role:0", "industry:0"], "title": "Operations Directors at Fortune 500 firms" }] }));
        assert!(!s.passed());
        assert_eq!((s.usable, s.coverage, s.titles), (0.5, 0.5, 0.0));
        // One role and three industries: every search taking all three isn't a spread.
        let plant = suggest_cases().iter().find(|c| c.id == "plant-maintenance").unwrap();
        let all = serde_json::json!({ "searches": [
            { "facts": ["role:0", "industry:0", "industry:1", "industry:2", "country:0"], "title": "Plant Managers" },
            { "facts": ["role:0", "industry:0", "industry:1", "industry:2"], "title": "Plant Managers in food production" },
        ] });
        let (_, s) = score_answer(plant, &all);
        assert!(s.coverage < 0.75, "{s:?}");
        assert!(score_answer(c, &serde_json::json!({})).1.total() < 0.5);
    }

    #[test]
    fn fit_scores_separation_and_the_floor() {
        let s = score_fit(&[0.95, 0.9, 0.88], &[0.8, 0.85, 0.89], 0.87);
        assert!((s.auc - 8.0 / 9.0).abs() < 1e-9);
        assert_eq!((s.precision, s.recall), (0.75, 1.0));
        assert!(!fit_passed(&s));
        assert!(fit_passed(&score_fit(&[0.95, 0.93], &[0.8, 0.82], 0.9)));
        assert!(fit_cases().iter().all(|c| !c.anchors.is_empty() && c.yes.len() >= 4 && c.no.len() >= 4));
    }

    /// The real models on every case (run by hand, see the module's comment).
    #[test]
    #[ignore = "gate: needs real model files in CLIMBOS_GATE_GGUFS and CLIMBOS_BENCH_MODELS"]
    fn directory_gate() {
        use std::time::Instant;
        crate::models::set_require_pins(false);
        if let Some(root) = std::env::var_os("CLIMBOS_BENCH_MODELS").map(std::path::PathBuf::from) {
            let (onnx, tok) = crate::models::accel_bench::model_files(&root, "e5-small");
            let embed = |texts: Vec<String>| -> Vec<Vec<f32>> {
                let out = crate::models::handle("models.embed", &serde_json::json!({ "onnx": onnx, "tokenizer": tok, "texts": texts }), &|_| {}).unwrap();
                serde_json::from_value(out["vectors"].clone()).unwrap()
            };
            let dot = |a: &[f32], b: &[f32]| a.iter().zip(b).map(|(x, y)| (*x as f64) * (*y as f64)).sum::<f64>();
            let _ = embed(vec!["query: warm up".into()]);
            let (mut yes_all, mut no_all) = (vec![], vec![]);
            for kind in ["title", "industry"] {
                let (mut yes, mut no) = (vec![], vec![]);
                for c in fit_cases().iter().filter(|c| c.kind == kind) {
                    let a = embed(c.anchors.iter().map(|x| format!("query: {x}")).collect());
                    let best = |t: &String| {
                        let v = embed(vec![format!("query: {t}")]);
                        a.iter().map(|x| dot(x, &v[0])).fold(f64::MIN, f64::max)
                    };
                    let y: Vec<f64> = c.yes.iter().map(best).collect();
                    let n: Vec<f64> = c.no.iter().map(best).collect();
                    let s = score_fit(&y, &n, FIT_FLOOR);
                    eprintln!("fit {} {}: auc {:.3} precision {:.2} recall {:.2}\n   yes {:?}\n   no  {:?}", kind, c.id, s.auc, s.precision, s.recall, y.iter().map(|x| (x * 1000.0).round() / 1000.0).collect::<Vec<_>>(), n.iter().map(|x| (x * 1000.0).round() / 1000.0).collect::<Vec<_>>());
                    yes.extend(y);
                    no.extend(n);
                }
                let s = score_fit(&yes, &no, FIT_FLOOR);
                eprintln!("fit {kind} overall: auc {:.3} precision {:.2} recall {:.2} -> {}", s.auc, s.precision, s.recall, if fit_passed(&s) { "passed" } else { "failed" });
                yes_all.extend(yes);
                no_all.extend(no);
            }
            for floor in [0.84, 0.85, 0.86, 0.87, 0.88, 0.89, 0.9] {
                let s = score_fit(&yes_all, &no_all, floor);
                eprintln!("floor {floor}: precision {:.2} recall {:.2}", s.precision, s.recall);
            }
            // A page: 25 distinct titles and 15 industries against 3 roles and 3 industries, cold (nothing kept).
            let titles: Vec<String> = fit_cases().iter().flat_map(|c| c.yes.iter().chain(&c.no)).take(40).map(|t| format!("query: {t}")).collect();
            let t = Instant::now();
            let _ = embed(titles);
            eprintln!("e5 page of 40 distinct values (cold): {:.0} ms", t.elapsed().as_secs_f64() * 1000.0);
        }
        let Ok(list) = std::env::var("CLIMBOS_GATE_GGUFS") else {
            eprintln!("CLIMBOS_GATE_GGUFS isn't set; the suggestions' models weren't run.");
            return;
        };
        for pair in list.split(',') {
            let Some((name, path)) = pair.split_once('=') else { continue };
            let mut passed = true;
            let mut times = vec![];
            for (i, c) in suggest_cases().iter().enumerate() {
                let ask = suggest_ask(&c.facts, &c.one_liner, &c.pains).unwrap();
                let params = serde_json::json!({ "gguf": path, "prompt": ask.prompt, "schema": ask.schema, "system": ask.system, "maxTokens": ask.max_tokens });
                let t = Instant::now();
                let out = crate::models::handle("models.generate_json", &params, &|_| {});
                let ms = t.elapsed().as_secs_f64() * 1000.0;
                if i > 0 {
                    times.push(ms); // the first call loads the model
                }
                if let Err(e) = &out {
                    eprintln!("{name} {}: the model call failed: {e}", c.id);
                }
                let answer = out.as_ref().map(|o| o["json"].clone()).unwrap_or(Value::Null);
                let (picked, s) = score_answer(c, &answer);
                passed &= s.passed();
                eprintln!("{name} {}: {:.0} ms, score {:.2} {:?} {}\n   {}", c.id, ms, s.total(), s, if s.passed() { "passed" } else { "FAILED" }, serde_json::to_string(&picked).unwrap());
            }
            times.sort_by(|a, b| a.partial_cmp(b).unwrap());
            let median = times.get(times.len() / 2).copied().unwrap_or(0.0);
            eprintln!("{name}: {} (median {median:.0} ms, budget {SUGGEST_BUDGET_MS:.0} ms)", if passed && median <= SUGGEST_BUDGET_MS { "PASSED" } else { "failed" });
        }
    }
}
