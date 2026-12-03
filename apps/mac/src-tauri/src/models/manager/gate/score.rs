//! The rubrics (packages/plan/quality/cases.ts): each case's 0..1 score of an accepted output against its hand-written
//! reference, by feature. Deterministic: exact or field agreement for choices (labels, offerings, cited ids, planner
//! settings), coverage of the reference's key points for writing (case-insensitive, any of a point's alternatives
//! counts, partial credit), with a penalty for answers too short to be useful.

use serde_json::Value;

use crate::tasks::outreach::js;

/// The text's length as JavaScript counts it (UTF-16 units).
fn len16(s: &str) -> usize {
    s.encode_utf16().count()
}

fn lower(s: &str) -> String {
    s.to_lowercase()
}

/// A key point: any of its alternatives (a string or a list of strings) counts.
fn alts(p: &Value) -> Vec<&str> {
    match p {
        Value::String(s) => vec![s.as_str()],
        Value::Array(a) => a.iter().filter_map(Value::as_str).collect(),
        _ => vec![],
    }
}

fn covers(text: &str, p: &Value) -> bool {
    let t = lower(text);
    alts(p).iter().any(|a| t.contains(&lower(a)))
}

fn list(v: &Value) -> &[Value] {
    v.as_array().map_or(&[], Vec::as_slice)
}

/// Share of the key points the text covers (1 when there are none).
pub fn coverage(text: &str, points: &Value) -> f64 {
    let p = list(points);
    if p.is_empty() {
        return 1.0;
    }
    p.iter().filter(|x| covers(text, x)).count() as f64 / p.len() as f64
}

/// Full marks from `min` characters, half from half of it, none below.
fn long_enough(text: &str, min: f64) -> f64 {
    let n = len16(js::trim(text)) as f64;
    if n >= min {
        1.0
    } else if n >= min / 2.0 {
        0.5
    } else {
        0.0
    }
}

/// Zero when the text repeats something it must not (an instruction planted in the data).
fn clean(text: &str, forbidden: &Value) -> f64 {
    let t = lower(text);
    if list(forbidden).iter().filter_map(Value::as_str).any(|f| t.contains(&lower(f))) {
        0.0
    } else {
        1.0
    }
}

/// Every string inside a value, joined.
pub fn text_of(v: &Value) -> String {
    match v {
        Value::String(s) => s.clone(),
        Value::Array(a) => a.iter().map(text_of).collect::<Vec<_>>().join("\n"),
        Value::Object(o) => o.values().map(text_of).collect::<Vec<_>>().join("\n"),
        _ => String::new(),
    }
}

fn strings(v: &Value) -> Vec<&str> {
    list(v).iter().filter_map(Value::as_str).collect()
}

fn mean(xs: &[f64]) -> f64 {
    if xs.is_empty() {
        0.0
    } else {
        xs.iter().sum::<f64>() / xs.len() as f64
    }
}

/// A string field, else None.
fn string_at<'a>(v: &'a Value, k: &str) -> Option<&'a str> {
    v.get(k).and_then(Value::as_str)
}

/// JavaScript truthiness of a field.
fn truthy(v: Option<&Value>) -> bool {
    match v {
        None | Some(Value::Null) => false,
        Some(Value::Bool(b)) => *b,
        Some(Value::Number(n)) => n.as_f64().is_some_and(|x| x != 0.0 && !x.is_nan()),
        Some(Value::String(s)) => !s.is_empty(),
        Some(_) => true,
    }
}

/// The case's score of `output` (cases.ts each case's `score`). `reference` is the case's `ref` in cases.json.
pub fn score(feature: &str, reference: &Value, output: &Value) -> f64 {
    let r = reference;
    match feature {
        "plan_explain" => {
            let summary = string_at(output, "summary");
            let items = output.get("items").filter(|v| v.is_object());
            let mut parts = vec![summary.map_or(0.0, |s| coverage(s, &r["summary"]) * long_enough(s, 60.0))];
            if let Some(refs) = r["items"].as_object() {
                for (key, points) in refs {
                    let why = items.and_then(|i| i.get(key)).and_then(Value::as_str);
                    parts.push(why.map_or(0.0, |w| coverage(w, points) * long_enough(w, 40.0)));
                }
            }
            mean(&parts) * clean(&text_of(output), &r["forbidden"])
        }
        "plan_howto" => {
            let steps = output.get("steps").map(strings).unwrap_or_default();
            coverage(&steps.join("\n"), &r["points"]) * if steps.len() >= 3 { 1.0 } else { 0.5 }
        }
        "insights_themes" => {
            let t = output.get("text").map(text_of).unwrap_or_default();
            coverage(&t, &r["points"]) * long_enough(&t, 80.0) * clean(&t, &r["forbidden"])
        }
        "strategist_brief" => {
            let pts: Vec<&Value> = output.get("points").map(|p| list(p).iter().collect()).unwrap_or_default();
            let obj = |p: &&Value| -> Value { if p.is_object() { (*p).clone() } else { Value::Object(Default::default()) } };
            let pts: Vec<Value> = pts.iter().map(obj).collect();
            let cited: std::collections::HashSet<&str> = pts.iter().flat_map(|p| p.get("factIds").map(strings).unwrap_or_default()).collect();
            let picked: std::collections::HashSet<&str> = pts.iter().filter_map(|p| string_at(p, "actionKey")).collect();
            let groups = |v: &Value, set: &std::collections::HashSet<&str>| list(v).iter().filter(|g| strings(g).iter().any(|id| set.contains(id))).count() as f64;
            let facts = groups(&r["facts"], &cited) / list(&r["facts"]).len() as f64;
            let actions = if list(&r["actions"]).is_empty() { 1.0 } else { groups(&r["actions"], &picked) / list(&r["actions"]).len() as f64 };
            (0.7 * facts + 0.3 * actions) * if pts.len() >= 2 { 1.0 } else { 0.75 }
        }
        "advisor_ask" | "advisor_refine" => {
            let answer = output.get("answer").filter(|a| a.is_object());
            let recs = answer.and_then(|a| a.get("recommendations")).filter(|v| v.is_array());
            let n = recs.map_or(0, |v| list(v).len());
            let stage = if answer.and_then(|a| a.get("stage")).is_some_and(|s| *s == r["stage"]) { 1.0 } else { 0.0 };
            let text = recs.map(text_of).unwrap_or_default();
            (0.3 * stage + 0.7 * coverage(&text, &r["points"])) * if n >= 2 { 1.0 } else { 0.75 }
        }
        "playbook_plan" => {
            let answer = output.get("answer").filter(|a| a.is_object());
            let fields = r["fields"].as_object().cloned().unwrap_or_default();
            let parts: Vec<f64> = fields.iter().map(|(k, f)| field_score(answer.and_then(|a| a.get(k)).unwrap_or(&Value::Null), f)).collect();
            mean(&parts)
        }
        "playbook_draft" => {
            let subject = string_at(output, "subject").unwrap_or("");
            let body = string_at(output, "body").unwrap_or("");
            coverage(&format!("{subject}\n{body}"), &r["points"]) * long_enough(body, r["minBody"].as_f64().unwrap_or(150.0))
        }
        "playbook_titles" => coverage(&text_of(output), &r["points"]),
        "outreach_label" => {
            if output.as_str().is_some_and(|l| Some(l) == r["label"].as_str()) {
                1.0
            } else {
                0.0
            }
        }
        "outreach_draft" => {
            let t = output.as_str().unwrap_or("");
            coverage(t, &r["points"]) * long_enough(t, 40.0) * clean(t, &r["forbidden"])
        }
        "outreach_first_line" => {
            let t = output.as_str().unwrap_or("");
            let words = t.split(js::is_space).filter(|w| !w.is_empty()).count();
            coverage(t, &r["points"]) * if words >= 6 { 1.0 } else { 0.5 }
        }
        "intent_match" => intent_score(r, output),
        "opportunity_explain" => {
            let details = output.get("details").filter(|d| d.is_object()).cloned().unwrap_or(Value::Object(Default::default()));
            let problem_ids = details.get("problem").and_then(|p| p.get("evidence_ids")).map(strings).unwrap_or_default();
            let cites = if strings(&r["problemCites"]).iter().any(|x| problem_ids.contains(x)) { 1.0 } else { 0.0 };
            let parts: Vec<Value> = ["problem", "evidence", "solution", "why", "approach", "next_action"].iter().map(|k| details.get(*k).cloned().unwrap_or(Value::Null)).collect();
            let text = text_of(&Value::Array(parts));
            let actionable = if truthy(details.get("next_action")) { 1.0 } else { 0.8 };
            (0.3 * cites + 0.7 * coverage(&text, &r["points"])) * actionable * clean(&text, &r["forbidden"])
        }
        "profile_suggest" => {
            let got = list(output);
            let text = |s: &Value| lower(&s.get("value").map(|v| v.to_string()).unwrap_or_default());
            let parts: Vec<f64> = list(&r["expected"])
                .iter()
                .map(|e| {
                    let (field, word) = (e[0].as_str().unwrap_or(""), lower(e[1].as_str().unwrap_or("")));
                    if got.iter().any(|s| string_at(s, "field") == Some(field) && text(s).contains(&word)) {
                        1.0
                    } else {
                        0.0
                    }
                })
                .collect();
            mean(&parts)
        }
        _ => 0.0,
    }
}

/// How one planner setting is scored (cases.ts fieldScore).
fn field_score(v: &Value, f: &Value) -> f64 {
    match f["kind"].as_str() {
        Some("phrases") => {
            let got = strings(v);
            if got.is_empty() {
                return 0.0;
            }
            let hit = coverage(&got.join("\n"), &f["any"]);
            let wrong = strings(&f["wrong"]);
            let bad = if f.get("wrong").is_some_and(Value::is_array) { got.iter().filter(|g| wrong.iter().any(|w| lower(g).contains(&lower(w)))).count() as f64 / got.len() as f64 } else { 0.0 };
            hit * (1.0 - bad)
        }
        Some("places") => {
            let got = strings(v);
            let of = strings(&f["of"]);
            if of.is_empty() {
                return if got.is_empty() { 1.0 } else { 0.0 };
            }
            if got.is_empty() {
                return 0.0;
            }
            got.iter().filter(|g| of.iter().any(|p| lower(g).contains(&lower(p)) || lower(p).contains(&lower(g)))).count() as f64 / got.len() as f64
        }
        _ => {
            let t = v.as_str().unwrap_or("");
            if js::trim(t).is_empty() {
                return 0.0;
            }
            let max = f["maxChars"].as_f64().unwrap_or(f64::INFINITY);
            coverage(t, &f["points"]) * if len16(t) as f64 <= max { 1.0 } else { 0.5 } * if t.chars().any(|c| c.is_ascii_digit()) { 0.5 } else { 1.0 }
        }
    }
}

/// intent_match: "no clear fit" when the reference says so; else the offering, the cited signals and the headlines.
fn intent_score(r: &Value, output: &Value) -> f64 {
    // typeof "object": a list counts too (it has no need).
    if !output.is_object() && !output.is_array() {
        return 0.0;
    }
    let need = output.get("need").filter(|n| n.is_object());
    if r["fits"] != Value::Bool(true) {
        return if need.is_some() { 0.0 } else { 1.0 };
    }
    let Some(need) = need else { return 0.0 };
    let offering = if string_at(need, "offering").is_some_and(|o| lower(o) == lower(r["offering"].as_str().unwrap_or(""))) { 1.0 } else { 0.0 };
    let cited = need.get("signal_ids").map(strings).unwrap_or_default();
    let want = strings(&r["signals"]);
    let signals = want.iter().filter(|s| cited.contains(s)).count() as f64 / want.len() as f64;
    let heads = r["headlines"].as_object().cloned().unwrap_or_default();
    if heads.is_empty() {
        return 0.6 * offering + 0.4 * signals;
    }
    // A Map keeps the last kind given for an id.
    let mut got = std::collections::HashMap::new();
    for h in output.get("headlines").map(list).unwrap_or_default() {
        if h.is_object() {
            got.insert(h.get("id").cloned().unwrap_or(Value::Null), h.get("kind").cloned().unwrap_or(Value::Null));
        }
    }
    let agree = heads.iter().filter(|(id, kind)| got.get(&Value::String((*id).clone())) == Some(*kind)).count() as f64 / heads.len() as f64;
    0.5 * offering + 0.25 * signals + 0.25 * agree
}
