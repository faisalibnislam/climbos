//! intel2-D's parity checks with the TypeScript (its fixture: fixtures/intel2-d.json until it is merged into
//! intent-watch.json or watch-signals.json; written by apps/mac/src/engine/rust-task-parity.test.ts): tool
//! detection on home pages (detectStack/detectTools with webappanalyzer's fingerprints), detectTech(Evidence),
//! extractVersions, versionStatus, compilePattern, requiredText, ruleCounts and toolGroupFor.

use serde_json::{json, Value};

use super::jn;
use super::tech_detect::{
    build_rules, compile_pattern, detect_stack, detect_stack_with, detect_tech, detect_tech_evidence, extract_versions, header_map, required_text, rule_counts, tool_group_for, version_status, SiteStack,
};
use super::tools::DetectedTool;

fn fixture() -> Value {
    serde_json::from_str(include_str!("../fixtures/intel2-d.json")).unwrap()
}

fn cases<'a>(f: &'a Value, name: &str) -> &'a Vec<Value> {
    f[name].as_array().unwrap_or_else(|| panic!("{name} missing"))
}

/// JSON with null members left out (JSON.stringify drops undefined; the TypeScript sets some fields to null).
fn plain(v: &Value) -> Value {
    match v {
        Value::Object(o) => Value::Object(o.iter().filter(|(_, x)| !x.is_null()).map(|(k, x)| (k.clone(), plain(x))).collect()),
        Value::Array(a) => Value::Array(a.iter().map(plain).collect()),
        other => other.clone(),
    }
}

fn headers(v: &Value) -> Vec<(String, String)> {
    v.as_object().map(|o| o.iter().map(|(k, x)| (k.clone(), x.as_str().unwrap_or_default().to_string())).collect()).unwrap_or_default()
}

fn ms(v: &Value) -> f64 {
    super::date_parse(v.as_str().unwrap()).unwrap()
}

fn tool_json(t: &DetectedTool) -> Value {
    plain(&json!({
        "name": t.name, "group": t.group, "source": t.source, "groups": t.groups, "category": t.category, "vendor": t.vendor,
        "evidence": t.evidence, "confidence": t.confidence.map(jn), "version": t.version, "versionEvidence": t.version_evidence,
        "versionConfidence": t.version_confidence.map(jn), "versionStatus": t.version_status, "versionWhy": t.version_why,
    }))
}

fn stack_json(s: &SiteStack) -> Value {
    json!({ "tools": s.tools.iter().map(tool_json).collect::<Vec<_>>(), "tech": plain(&Value::Array(s.tech.clone())) })
}

/// Compares lists entry by entry so a failure names the first differing entry.
fn same(got: &Value, want: &Value, what: &str) {
    if let (Some(g), Some(w)) = (got.as_array(), want.as_array()) {
        for (i, (a, b)) in g.iter().zip(w).enumerate() {
            assert_eq!(a, b, "{what}: entry {i}");
        }
        let names = |l: &[Value]| l.iter().map(|x| x["name"].as_str().unwrap_or("?").to_string()).collect::<Vec<_>>();
        assert_eq!(g.len(), w.len(), "{what}: lengths {:?} vs {:?}", names(g), names(w));
    }
    assert_eq!(got, want, "{what}");
}

#[test]
fn detect_stack_matches_the_typescript() {
    let f = fixture();
    for (n, c) in cases(&f, "detectStack").iter().enumerate() {
        let i = &c["in"];
        let got = stack_json(&detect_stack(i["html"].as_str().unwrap(), &headers(&i["headers"]), "", ms(&i["now"])));
        let want = plain(&c["out"]);
        same(&got["tools"], &want["tools"], &format!("detectStack {n} tools"));
        same(&got["tech"], &want["tech"], &format!("detectStack {n} tech"));
    }
}

#[test]
fn custom_rules_match_the_typescript() {
    let f = fixture();
    for (n, c) in cases(&f, "customRules").iter().enumerate() {
        let i = &c["in"];
        let set = build_rules(&i["data"].to_string()).unwrap();
        let got = detect_stack_with(&set, i["html"].as_str().unwrap(), &headers(&i["headers"]), "", ms(&i["now"]));
        same(&Value::Array(got.tools.iter().map(tool_json).collect()), &plain(&c["out"]), &format!("customRules {n}"));
    }
}

#[test]
fn detect_tech_matches_the_typescript() {
    let f = fixture();
    for (n, c) in cases(&f, "detectTechEvidence").iter().enumerate() {
        let i = &c["in"];
        let got: Vec<Value> = detect_tech_evidence(i["html"].as_str().unwrap(), &headers(&i["headers"])).iter().map(|t| plain(&t.to_json())).collect();
        same(&Value::Array(got), &plain(&c["out"]), &format!("detectTechEvidence {n}"));
    }
    for (n, c) in cases(&f, "detectTech").iter().enumerate() {
        let i = &c["in"];
        let got: Vec<Value> = detect_tech(i["html"].as_str().unwrap(), &headers(&i["headers"])).iter().map(|t| json!({ "name": t.name, "category": t.category })).collect();
        same(&Value::Array(got), &c["out"], &format!("detectTech {n}"));
    }
}

#[test]
fn versions_match_the_typescript() {
    let f = fixture();
    for (n, c) in cases(&f, "extractVersions").iter().enumerate() {
        let i = &c["in"];
        let got: Vec<Value> = extract_versions(i["html"].as_str().unwrap(), &header_map(&headers(&i["headers"])))
            .iter()
            .map(|v| json!({ "name": v.name, "version": v.version, "evidence": v.evidence, "confidence": jn(v.confidence) }))
            .collect();
        same(&Value::Array(got), &c["out"], &format!("extractVersions {n}"));
    }
    for c in cases(&f, "versionStatus") {
        let i = &c["in"];
        let got = version_status(i["name"].as_str().unwrap(), i["version"].as_str().unwrap(), i["confidence"].as_f64().unwrap(), ms(&i["now"]))
            .map(|v| json!({ "status": v.status, "confidence": jn(v.confidence), "latest": v.latest, "eol": v.eol, "why": v.why }))
            .unwrap_or(Value::Null);
        assert_eq!(got, c["out"], "versionStatus {}", c["in"]);
    }
}

#[test]
fn patterns_and_counts_match_the_typescript() {
    let f = fixture();
    for c in cases(&f, "compilePattern") {
        let i = &c["in"];
        let got = compile_pattern(i["raw"].as_str().unwrap())
            .map(|re| Value::Array(i["texts"].as_array().unwrap().iter().map(|t| re.exec(t.as_str().unwrap()).and_then(|m| m[0].clone()).map_or(Value::Null, Value::String)).collect()))
            .unwrap_or(Value::Null);
        assert_eq!(got, c["out"], "compilePattern {}", c["in"]);
    }
    for c in cases(&f, "requiredText") {
        assert_eq!(json!(required_text(c["in"].as_str().unwrap())), c["out"], "requiredText {}", c["in"]);
    }
    let counts = rule_counts();
    assert_eq!(json!({ "climbos": counts.climbos, "webappanalyzer": counts.webappanalyzer, "webappanalyzerReadable": counts.webappanalyzer_readable }), cases(&f, "ruleCounts")[0]["out"]);
    for c in cases(&f, "toolGroupFor") {
        assert_eq!(json!(tool_group_for(c["in"][0].as_str().unwrap(), c["in"][1].as_str().unwrap())), c["out"], "toolGroupFor {}", c["in"]);
    }
}
