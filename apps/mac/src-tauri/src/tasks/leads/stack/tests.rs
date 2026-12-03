//! Parity with the TypeScript (fixtures/stack.json, written by apps/mac/src/engine/rust-task-parity.test.ts): tools.ts
//! detectStack on a spread of pages, fingerprints.ts requiredText and parsePattern, tech-versions.ts, tech-lifecycle.ts,
//! every webappanalyzer pattern's required text (by hash) and what every pattern matches in a corpus (the regular
//! expression translation), and the patterns neither side can compile.

use std::collections::BTreeMap;
use std::time::Instant;

use serde_json::{json, Value};
use sha2::{Digest, Sha256};

use super::*;

fn fixture() -> Value {
    serde_json::from_str(include_str!("../../fixtures/stack.json")).unwrap()
}

fn cases<'a>(f: &'a Value, name: &str) -> &'a Vec<Value> {
    f[name].as_array().unwrap_or_else(|| panic!("{name} missing"))
}

/// Equal, with numbers compared as numbers (1 and 1.0 alike).
fn same(a: &Value, b: &Value) -> bool {
    match (a, b) {
        (Value::Number(x), Value::Number(y)) => x.as_f64() == y.as_f64(),
        (Value::Array(x), Value::Array(y)) => x.len() == y.len() && x.iter().zip(y).all(|(a, b)| same(a, b)),
        (Value::Object(x), Value::Object(y)) => x.len() == y.len() && x.iter().all(|(k, v)| y.get(k).is_some_and(|w| same(v, w))),
        _ => a == b,
    }
}

fn headers(v: &Value) -> BTreeMap<String, String> {
    v.as_object().map(|o| o.iter().map(|(k, v)| (k.clone(), v.as_str().unwrap_or("").to_string())).collect()).unwrap_or_default()
}

fn verdict_json(v: Option<VersionVerdict>) -> Value {
    v.map(|v| json!({ "status": v.status, "confidence": v.confidence, "latest": v.latest, "eol": v.eol, "why": v.why })).unwrap_or(Value::Null)
}

/// A rule's patterns in the fixture's order (the test file's stackPatterns).
fn patterns(r: &FingerprintRule) -> Vec<(&'static str, &Pattern)> {
    let mut out: Vec<(&'static str, &Pattern)> = Vec::new();
    out.extend(r.html.iter().map(|p| ("html", p)));
    out.extend(r.script_src.iter().map(|p| ("scriptSrc", p)));
    out.extend(r.scripts.iter().map(|p| ("scripts", p)));
    out.extend(r.url.iter().map(|p| ("url", p)));
    out.extend(r.meta.iter().map(|(_, p)| ("meta", p)));
    out.extend(r.headers.iter().map(|(_, p)| ("headers", p)));
    out.extend(r.cookies.iter().map(|(_, p)| ("cookies", p)));
    out
}

#[test]
fn detect_stack_matches_typescript() {
    let f = fixture();
    for c in cases(&f, "detectStack") {
        let i = &c["in"];
        let got = detect_stack(i["html"].as_str().unwrap(), &headers(&i["headers"]), i["url"].as_str(), i["now"].as_f64().unwrap());
        assert!(same(&got, &c["out"]), "detectStack({})\n got: {got}\nwant: {}", i["html"].as_str().unwrap().chars().take(80).collect::<String>(), c["out"]);
    }
}

#[test]
fn pattern_helpers_match_typescript() {
    let f = fixture();
    for c in cases(&f, "requiredText") {
        let got = json!(required_text(c["in"].as_str().unwrap()));
        assert!(same(&got, &c["out"]), "requiredText({}) = {got}", c["in"]);
    }
    for c in cases(&f, "parsePattern") {
        let p = parse_pattern(c["in"].as_str().unwrap());
        let got = json!({ "src": p.src, "need": p.need, "version": p.version, "weight": p.weight });
        assert!(same(&got, &c["out"]), "parsePattern({}) = {got}", c["in"]);
    }
    for c in cases(&f, "extractVersions") {
        let html = c["in"]["html"].as_str().unwrap();
        let page = cut16(html, MAX_INDEXED_HTML);
        let got: Vec<Value> = extract_versions(html, &headers(&c["in"]["headers"]), &TextIndex::new(page.to_lowercase()), &Scan::of(&page))
            .into_iter()
            .map(|v| json!({ "name": v.name, "version": v.version, "evidence": v.evidence, "confidence": v.confidence }))
            .collect();
        assert!(same(&json!(got), &c["out"]), "extractVersions = {}", json!(got));
    }
    for c in cases(&f, "versionStatus") {
        let i = &c["in"];
        let got = verdict_json(version_status(i["name"].as_str().unwrap(), i["version"].as_str().unwrap(), i["confidence"].as_f64().unwrap(), i["now"].as_f64().unwrap()));
        assert!(same(&got, &c["out"]), "versionStatus({i}) = {got}");
    }
    for c in cases(&f, "compareVersions") {
        let got = match compare_versions(c["in"][0].as_str().unwrap(), c["in"][1].as_str().unwrap()) {
            std::cmp::Ordering::Less => -1,
            std::cmp::Ordering::Equal => 0,
            std::cmp::Ordering::Greater => 1,
        };
        assert!(same(&json!(got), &c["out"]), "compareVersions({}) = {got}", c["in"]);
    }
}

#[test]
fn every_pattern_needs_the_same_text() {
    let f = fixture();
    let needs: Vec<Vec<&Option<Vec<Vec<String>>>>> = rules().rules.iter().map(|r| patterns(r).into_iter().map(|(_, p)| &p.need).collect()).collect();
    let hash = hex::encode(Sha256::digest(serde_json::to_string(&needs).unwrap().as_bytes()));
    assert_eq!(json!(hash), f["needsHash"][0]["out"]);
}

/// Every pattern this translation can't compile is one JavaScript can't compile either (none today).
#[test]
fn no_pattern_is_dropped() {
    let f = fixture();
    let js_failures: Vec<String> = f["uncompilable"][0]["out"].as_array().unwrap().iter().map(|v| v.as_str().unwrap().to_string()).collect();
    let errors = untranslatable();
    let mut ours: Vec<String> = errors.iter().map(|l| l.rsplitn(2, " :: ").last().unwrap_or("").to_string()).collect();
    ours.sort();
    assert_eq!(ours, js_failures, "patterns the translation can't read:\n{}", errors.join("\n"));
}

/// What every pattern matches in a corpus of the fixture pages: the translation reads each one as JavaScript does.
#[test]
fn every_pattern_matches_as_javascript_does() {
    let f = fixture();
    let c = &f["corpus"][0];
    let text = c["in"].as_str().unwrap();
    let mut got = Vec::new();
    for r in &rules().rules {
        for (i, (field, p)) in patterns(r).into_iter().enumerate() {
            let Ok(re) = js_regex(&p.src, "i") else { continue };
            if let Some(m) = exec(&re, text) {
                got.push(json!([r.name, field, i, slice16(&m[0], 100)]));
            }
        }
    }
    let want = c["out"].as_array().unwrap();
    let missing: Vec<&Value> = want.iter().filter(|w| !got.iter().any(|g| same(g, w))).collect();
    let extra: Vec<&Value> = got.iter().filter(|g| !want.iter().any(|w| same(g, w))).collect();
    assert!(missing.is_empty() && extra.is_empty(), "missing {missing:?}\nextra {extra:?}");
}

#[test]
fn js_regex_reads_what_webappanalyzer_writes() {
    let m = |src: &str, text: &str| js_regex(src, "i").ok().and_then(|re| exec(&re, text)).map(|g| g[0].clone());
    assert_eq!(m(r"a{", "xa{"), Some("a{".into()));
    assert_eq!(m(r"\p{L}", "p{l}"), Some("p{l}".into()));
    assert_eq!(m(r"(ab)\1", "xabab"), Some("abab".into()));
    assert_eq!(m(r"[\S]+", " xy "), Some("xy".into()));
    assert_eq!(m(r"\Bb", "ab b"), Some("b".into()));
    assert_eq!(m(r"[^]", "\n"), Some("\n".into()));
    assert_eq!(m(r"a[]", "a"), None);
    assert_eq!(m(r"\e\-", "e-"), Some("e-".into()));
}

/// detectStack on a big page stays quick (the rules' prefilters do their work); the rules and their expressions are
/// kept, so the second page doesn't pay for them again.
#[test]
fn a_large_page_is_read_quickly() {
    let f = fixture();
    let mut page = String::new();
    for c in cases(&f, "detectStack") {
        page.push_str(c["in"]["html"].as_str().unwrap());
    }
    let filler = "<div class=\"card\"><p>Lorem ipsum dolor sit amet, consectetur adipiscing elit.</p><a href=\"/x\">more</a></div>\n";
    while page.len() < 1_500_000 {
        page.push_str(filler);
    }
    let h = BTreeMap::new();
    let t0 = Instant::now();
    let first = detect_stack(&page, &h, None, 0.0);
    let cold = t0.elapsed();
    let t1 = Instant::now();
    let again = detect_stack(&page, &h, None, 0.0);
    let warm = t1.elapsed();
    assert_eq!(first, again);
    assert!(!first["tools"].as_array().unwrap().is_empty());
    eprintln!("detectStack on {} KB: first {cold:?}, then {warm:?}", page.len() / 1024);
    // Debug builds are slow; this only catches a pattern running wild.
    assert!(warm.as_secs_f64() < 20.0, "detectStack took {warm:?}");
}


#[test]
fn inline_scripts_are_read_as_the_expression_reads_them() {
    let re = js::regex(r"<script\b(?![^>]*\bsrc\s*=)[^>]*>([\s\S]*?)<\/script>", "gi");
    for page in [
        "<script>a</script><SCRIPT type=x>b</Script><script src=x>c</script><script data-src=1>d</script>",
        "<scripts>x</script><script\nsrc = 'y'>z</script><script defer>w<script>v</script>",
        "<script>never closed <script>ok</script>",
        "<script async xsrc=1>e</script><script _src=2>f</script><script src\u{a0}=3>g</script>",
        "<scriptX>no</script><script/>h</script>",
    ] {
        let want: Vec<String> = re.captures_iter(page).filter_map(|c| c.ok()).map(|c| c.get(1).map(|m| m.as_str().to_string()).unwrap_or_default()).collect();
        assert_eq!(inline_scripts(page), want, "{page}");
    }
}
