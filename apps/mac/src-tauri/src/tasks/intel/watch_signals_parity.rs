//! Parity with the TypeScript (fixtures/watch-signals.json, written by apps/mac/src/engine/rust-task-parity.test.ts):
//! the weekly watch's rules give the TypeScript's recorded answers for the same input.

use std::collections::HashMap;

use serde_json::{json, Value};

use super::signals::SignalDraft;
use super::tools::{canonical_tool, closed_gaps, diff_tools, stack_tech, tech_gap_signals, tool_signals, version_signals, DetectedTool, Outdated, StoredTool, ToolChange, RULESET_VERSION};
use super::topics::Offer;
use super::watch::{change_snippet, clean_page_text, hash_basis, hash_text, hiring_signal, match_jobs, new_city_signals, page_change_signal, problem_match_signals, summarise_jobs, AtsBoard, HiringSummary, Job, PageSnapshot};
use super::words::intent_terms;
use super::strings;

fn fixture() -> Value {
    serde_json::from_str(include_str!("../fixtures/watch-signals.json")).unwrap()
}

fn cases<'a>(f: &'a Value, name: &str) -> &'a Vec<Value> {
    f[name].as_array().unwrap_or_else(|| panic!("{name} missing"))
}

/// A signal as JSON with unset keys left out on both sides (insertSignals reads null and missing alike).
fn plain(v: &Value) -> Value {
    match v {
        Value::Object(o) => Value::Object(o.iter().filter(|(_, x)| !x.is_null()).map(|(k, x)| (k.clone(), x.clone())).collect()),
        other => other.clone(),
    }
}

fn sigs(list: &[SignalDraft]) -> Value {
    Value::Array(list.iter().map(|s| plain(&s.to_json())).collect())
}

fn want_sigs(out: &Value) -> Value {
    Value::Array(out.as_array().map(|a| a.iter().map(plain).collect()).unwrap_or_default())
}

fn jobs(v: &Value) -> Vec<Job> {
    v.as_array().unwrap().iter().map(Job::from_json).collect()
}

fn summary(v: &Value) -> Option<HiringSummary> {
    HiringSummary::from_json(v)
}

fn diff(i: &Value) -> ToolChange {
    let stored: Vec<StoredTool> = i["stored"].as_array().unwrap().iter().map(StoredTool::from_json).collect();
    let now: Vec<DetectedTool> = i["now"].as_array().unwrap().iter().map(DetectedTool::from_json).collect();
    let known: HashMap<String, String> = i["known"].as_array().unwrap().iter().map(|p| (p[0].as_str().unwrap().into(), p[1].as_str().unwrap().into())).collect();
    diff_tools(&stored, &now, i["at"].as_str().unwrap(), i["firstCheck"].as_bool().unwrap(), i["url"].as_str(), &known)
}

#[test]
fn page_rules_match_the_typescript() {
    let f = fixture();
    for c in cases(&f, "cleanPageText") {
        assert_eq!(json!(clean_page_text(c["in"].as_str().unwrap())), c["out"], "cleanPageText {}", c["in"]);
    }
    for c in cases(&f, "hashPage") {
        let i = &c["in"];
        assert_eq!(json!(hash_text(&hash_basis(i["kind"].as_str().unwrap(), i["text"].as_str().unwrap()))), c["out"]);
    }
    for c in cases(&f, "changeSnippet") {
        let i = &c["in"];
        let got = change_snippet(i["before"].as_str().unwrap(), i["after"].as_str().unwrap(), i["minChars"].as_u64().unwrap() as usize).map(|(b, a)| json!({ "before": b, "after": a }));
        assert_eq!(got.unwrap_or(Value::Null), c["out"], "changeSnippet {}", i);
    }
    for c in cases(&f, "pageChangeSignal") {
        let i = &c["in"];
        let n = &i["next"];
        let next = PageSnapshot { kind: n["kind"].as_str().unwrap().into(), url: n["url"].as_str().unwrap().into(), hash: n["hash"].as_str().unwrap().into(), content: n["content"].as_str().unwrap().into() };
        let prev = i["prev"].as_object().map(|p| (p["hash"].as_str().unwrap(), p["content"].as_str().unwrap()));
        let got = page_change_signal(prev, &next).map(|s| plain(&s.to_json())).unwrap_or(Value::Null);
        assert_eq!(got, plain(&c["out"]), "pageChangeSignal {}", n["hash"]);
    }
}

#[test]
fn hiring_rules_match_the_typescript() {
    let f = fixture();
    for c in cases(&f, "summariseJobs") {
        let i = &c["in"];
        let b = &i["board"];
        let board = AtsBoard { provider: b["provider"].as_str().unwrap().into(), token: b["token"].as_str().unwrap().into(), url: b["url"].as_str().unwrap().into(), region: None, tld: None };
        let got = summarise_jobs(&jobs(&i["jobs"]), &board, i["at"].as_str().unwrap(), i["more"].as_bool().unwrap(), i["total"].as_f64());
        assert_eq!(got.to_json(), c["out"]);
    }
    for c in cases(&f, "hiringSignal") {
        let i = &c["in"];
        let got = hiring_signal(summary(&i["prev"]).as_ref(), summary(&i["next"]).as_ref()).map(|s| plain(&s.to_json())).unwrap_or(Value::Null);
        assert_eq!(got, plain(&c["out"]), "hiringSignal {i}");
    }
    for c in cases(&f, "newCitySignals") {
        let i = &c["in"];
        assert_eq!(sigs(&new_city_signals(summary(&i["prev"]).as_ref(), summary(&i["next"]).as_ref())), want_sigs(&c["out"]));
    }
    for c in cases(&f, "matchJobs") {
        let i = &c["in"];
        let terms = intent_terms(&strings(&i["keywords"]), i["offerings"].as_str());
        let got: Vec<Value> = match_jobs(&jobs(&i["jobs"]), &terms).iter().map(|m| json!({ "term": m.term, "titles": m.titles, "inTitle": m.in_title, "roles": m.roles })).collect();
        assert_eq!(Value::Array(got), c["out"]);
    }
    for c in cases(&f, "problemMatchSignals") {
        let i = &c["in"];
        let terms = intent_terms(&strings(&i["keywords"]), i["offerings"].as_str());
        let got = problem_match_signals(&match_jobs(&jobs(&i["jobs"]), &terms), summary(&i["next"]).as_ref());
        assert_eq!(sigs(&got), want_sigs(&c["out"]));
    }
}

#[test]
fn tool_rules_match_the_typescript() {
    let f = fixture();
    for c in cases(&f, "canonicalTool") {
        let got: Vec<String> = strings(&c["in"]).iter().map(|n| canonical_tool(n)).collect();
        assert_eq!(json!(got), c["out"]);
    }
    for c in cases(&f, "diffTools") {
        let d = diff(&c["in"]);
        let got = json!({
            "started": d.started.iter().map(|t| &t.name).collect::<Vec<_>>(),
            "stopped": d.stopped.iter().map(StoredTool::to_json).collect::<Vec<_>>(),
            "replaced": d.replaced.iter().map(|r| json!({ "from": r.from.to_json(), "to": { "name": r.to_name, "group": r.to_group } })).collect::<Vec<_>>(),
            "rows": d.rows.iter().map(StoredTool::to_json).collect::<Vec<_>>(),
            "renamed": d.renamed,
        });
        assert_eq!(got, c["out"], "diffTools");
    }
    for c in cases(&f, "toolSignals") {
        let i = &c["in"];
        let d = diff(i);
        assert_eq!(sigs(&tool_signals(&d, i["at"].as_str().unwrap(), i["url"].as_str())), want_sigs(&c["out"]));
    }
    for c in cases(&f, "versionSignals") {
        let i = &c["in"];
        let list = |k: &str| i[k].as_array().unwrap().iter().map(StoredTool::from_json).collect::<Vec<_>>();
        assert_eq!(sigs(&version_signals(&list("stored"), &list("rows"), i["at"].as_str().unwrap(), i["url"].as_str())), want_sigs(&c["out"]));
    }
    for c in cases(&f, "stackTech") {
        let tools: Vec<DetectedTool> = c["in"].as_array().unwrap().iter().map(DetectedTool::from_json).collect();
        assert_eq!(Value::Array(stack_tech(&tools)), c["out"]);
    }
    for c in cases(&f, "techGapSignals") {
        let i = &c["in"];
        let outdated: Vec<Outdated> = i["outdated"]
            .as_array()
            .unwrap()
            .iter()
            .map(|o| Outdated {
                name: o["name"].as_str().unwrap().into(),
                version: o["version"].as_str().unwrap().into(),
                status: o["status"].as_str().unwrap().into(),
                why: o["why"].as_str().map(str::to_string),
                evidence: o["evidence"].as_str().map(str::to_string),
                confidence: o["confidence"].as_f64(),
            })
            .collect();
        let offers: Vec<Offer> = i["offers"].as_array().unwrap().iter().map(Offer::from_json).collect();
        let got = tech_gap_signals(i["readAt"].as_str(), i["pages"].as_f64(), i["url"].as_str(), &strings(&i["groups"]), &outdated, &offers);
        assert_eq!(sigs(&got), want_sigs(&c["out"]), "techGapSignals {}", i["readAt"]);
    }
    for c in cases(&f, "closedGaps") {
        assert_eq!(json!(closed_gaps(&strings(&c["in"]))), c["out"]);
    }
    assert_eq!(json!(RULESET_VERSION), cases(&f, "rulesetVersion")[0]["out"]);
}

#[test]
fn board_rules_match_the_typescript() {
    use super::ats_boards::{detect_ats_boards, parse_job_postings_json_ld};
    let f = fixture();
    for c in cases(&f, "detectAtsBoards") {
        let got: Vec<Value> = detect_ats_boards(c["in"].as_str().unwrap())
            .iter()
            .map(|b| {
                let mut v = json!({ "provider": b.provider, "token": b.token, "url": b.url });
                if let Some(r) = &b.region {
                    v["region"] = json!(r);
                }
                if let Some(t) = &b.tld {
                    v["tld"] = json!(t);
                }
                v
            })
            .collect();
        assert_eq!(Value::Array(got), c["out"], "detectAtsBoards {}", c["in"]);
    }
    for c in cases(&f, "parseJobPostingsJsonLd") {
        let i = &c["in"];
        let got = parse_job_postings_json_ld(i["html"].as_str().unwrap(), super::date_parse(i["now"].as_str().unwrap()).unwrap()).map(|jobs| {
            Value::Array(
                jobs.iter()
                    .map(|j| {
                        let mut v = json!({ "title": j.title, "department": j.department, "location": j.location });
                        if let Some(t) = &j.text {
                            v["text"] = json!(t);
                        }
                        if let Some(u) = &j.url {
                            v["url"] = json!(u);
                        }
                        v
                    })
                    .collect(),
            )
        });
        assert_eq!(got.unwrap_or(Value::Null), c["out"], "parseJobPostingsJsonLd {}", i["html"]);
    }
}
