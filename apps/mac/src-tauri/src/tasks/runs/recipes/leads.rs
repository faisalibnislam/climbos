//! packages/runs/src/recipes/leads.ts: the params schema and steps of build-nearby-business-list,
//! import-existing-contacts, clear-stalled-deals, check-in-before-renewal and personal-outreach-to-best-fit.

use serde_json::{json, Map, Value};

use crate::tasks::js;
use crate::tasks::runs::actions::leads::tags_param;
use crate::tasks::runs::schemas::{self as sc, limits as L, obj};
use crate::tasks::runs::types::{Recipe, StepSpec};

/// `Number(v)` with a missing key as NaN.
fn number(v: Option<&Value>) -> f64 {
    match v {
        None => f64::NAN,
        Some(x) => js::number(Some(x)),
    }
}

/// `Number(v) || 0`.
fn number_or_zero(v: Option<&Value>) -> f64 {
    let n = number(v);
    if n.is_nan() {
        0.0
    } else {
        n
    }
}

fn uuid_lower(v: Option<&Value>) -> Value {
    v.filter(|x| sc::is_uuid(x)).map(|x| json!(x.as_str().unwrap_or_default().to_lowercase())).unwrap_or(Value::Null)
}

fn or_null(s: String) -> Value {
    if s.is_empty() {
        Value::Null
    } else {
        json!(s)
    }
}

// ---------------------------------------------------------------- build-nearby-business-list

/// perSearch(): results to ask of each search so all of them together find about `total`.
pub fn per_search(total: f64, searches: f64) -> f64 {
    sc::clamp((total / searches.max(1.0)).ceil(), 5.0, L::PER_SEARCH)
}

fn nearby_parse(v: &Value) -> Result<Value, String> {
    sc::parse_object(v, |o| {
        let total = sc::count(o.get("total"), 10.0, L::FOUND, 150.0).as_f64().unwrap_or(0.0);
        let keep = sc::count(o.get("keep"), 1.0, L::KEEP, 50.0).as_f64().unwrap_or(0.0).min(total);
        let enrich = sc::count(o.get("enrich"), 0.0, L::ENRICH, 50.0).as_f64().unwrap_or(0.0).min(keep);
        let pipeline = sc::count(o.get("pipeline"), 0.0, L::PIPELINE, 20.0).as_f64().unwrap_or(0.0).min(keep);
        obj(vec![
            ("kinds", sc::phrases(o.get("kinds"), L::KINDS, 60)),
            ("places", sc::phrases(o.get("places"), L::PLACES, 120)),
            ("total", sc::num(total)),
            ("keep", sc::num(keep)),
            ("enrich", sc::num(enrich)),
            ("pipeline", sc::num(pipeline)),
            ("listName", sc::line(o.get("listName"), L::NAME, "Prospects")),
            ("onlyNew", sc::flag(o.get("onlyNew"), false)),
        ])
    })
}

fn nearby_steps(p: &Value) -> Vec<StepSpec> {
    let searches = (sc::arr(p, "kinds").len() * sc::arr(p, "places").len()) as f64;
    vec![
        StepSpec::new("find", "leads.find", json!({ "kinds": p["kinds"], "places": p["places"], "perSearch": sc::num(per_search(sc::n(p, "total"), searches)), "max": p["total"], "onlyNew": p["onlyNew"] })),
        StepSpec::new("save", "leads.save", json!({ "from": "find", "keep": p["keep"], "listName": p["listName"] })),
        StepSpec::new("enrich", "leads.enrich", json!({ "from": "save", "top": p["enrich"] })),
        StepSpec::new("pipeline", "leads.pipeline", json!({ "from": "enrich", "top": p["pipeline"] })),
    ]
}

// ---------------------------------------------------------------- import-existing-contacts

fn file_param(v: Option<&Value>) -> Value {
    let empty = json!({});
    let f = match v {
        Some(x) if !x.is_null() => x,
        _ => &empty,
    };
    let Some(batch) = f.get("batchId").filter(|b| sc::is_uuid(b)) else { return Value::Null };
    let filename = sc::clean_text(f.get("filename"), 200);
    let columns: Vec<String> = f.get("columns").and_then(Value::as_array).map(|a| a.iter().map(|c| sc::clean_text(Some(c), 80)).take(60).collect()).unwrap_or_default();
    json!({
        "batchId": batch.as_str().unwrap_or_default().to_lowercase(),
        "filename": if filename.is_empty() { "contacts.csv".to_string() } else { filename },
        "rows": sc::num(crate::tasks::runs::actions::leads::row_count(f.get("rows"))),
        "columns": columns,
    })
}

fn import_parse(v: &Value) -> Result<Value, String> {
    sc::parse_object(v, |o| {
        obj(vec![
            ("file", file_param(o.get("file"))),
            ("column", sc::line(o.get("column"), 80, "")),
            ("tags", tags_param(o.get("tags"))),
            ("mode", sc::one_of(o.get("mode"), &["column", "past_customer", "warm", "cold"], "warm")),
            ("enrichMissing", sc::count(o.get("enrichMissing"), 0.0, L::ENRICH, 25.0)),
            ("pipelineWarm", sc::count(o.get("pipelineWarm"), 0.0, L::PIPELINE, 25.0)),
        ])
    })
}

fn import_steps(p: &Value) -> Vec<StepSpec> {
    let mode = if sc::s(p, "mode") == "column" && sc::s(p, "column").is_empty() { json!("warm") } else { p["mode"].clone() };
    vec![
        StepSpec::new("import", "leads.import", json!({ "file": p["file"] })),
        StepSpec::new("merge", "leads.merge", json!({ "from": "import" })),
        StepSpec::new("enrich", "leads.enrich", json!({ "from": "merge", "top": p["enrichMissing"], "onlyMissing": true })),
        StepSpec::new("tag", "leads.tag", json!({ "from": "merge", "mode": mode, "tags": p["tags"] })),
        StepSpec::new("pipeline", "leads.pipeline", json!({ "from": "tag", "top": p["pipelineWarm"] })),
    ]
}

// ---------------------------------------------------------------- deal rows

const STAGES: [&str; 5] = ["lead", "qualified", "booked", "won", "lost"];

fn is_day(s: &str) -> bool {
    let b = s.as_bytes();
    b.len() == 10 && b.iter().enumerate().all(|(i, c)| if i == 4 || i == 7 { *c == b'-' } else { c.is_ascii_digit() })
}

/// dealRows(max): deal rows read while planning.
fn deal_rows(v: Option<&Value>, max: usize) -> Value {
    let empty = json!({});
    let rows: Vec<Value> = v
        .and_then(Value::as_array)
        .map(|a| a.as_slice())
        .unwrap_or(&[])
        .iter()
        .map(|d| if d.is_object() { d } else { &empty })
        .filter(|d| d.get("id").is_some_and(sc::is_uuid))
        .take(max)
        .map(|d| {
            let title = sc::clean_text(d.get("title"), 200);
            let stage = d.get("stage").map(super::super::actions::leads::js_string).filter(|s| STAGES.contains(&s.as_str())).unwrap_or_else(|| "lead".into());
            json!({
                "id": d["id"].as_str().unwrap_or_default().to_lowercase(),
                "title": if title.is_empty() { "Deal".to_string() } else { title },
                "stage": stage,
                "companyId": uuid_lower(d.get("companyId")),
                "companyName": or_null(sc::clean_text(d.get("companyName"), 200)),
                "contactId": uuid_lower(d.get("contactId")),
                "contactName": or_null(sc::clean_text(d.get("contactName"), 200)),
                "email": d.get("email").and_then(Value::as_str).filter(|e| e.contains('@')).map(|e| json!(sc::slice(e, 254))).unwrap_or(Value::Null),
                "idleDays": sc::num(sc::clamp(number_or_zero(d.get("idleDays")), 0.0, 10000.0)),
                "closeOn": d.get("closeOn").and_then(Value::as_str).filter(|s| is_day(s)).map(|s| json!(s)).unwrap_or(Value::Null),
            })
        })
        .collect();
    json!(rows)
}

// ---------------------------------------------------------------- clear-stalled-deals

fn stalled_parse(v: &Value) -> Result<Value, String> {
    sc::parse_object(v, |o| {
        obj(vec![
            ("idleDays", sc::count(o.get("idleDays"), 7.0, 180.0, 30.0)),
            ("deals", deal_rows(o.get("deals"), L::DEALS as usize)),
            ("decisions", sc::decisions(o.get("decisions"), &["follow_up", "lost", "keep"], L::DEALS as usize)),
            ("angle", sc::line(o.get("angle"), L::ANGLE, "")),
        ])
    })
}

fn decided<'a>(p: &'a Value, what: &str) -> Vec<&'a Value> {
    sc::arr(p, "deals").iter().filter(|d| p["decisions"].get(sc::s(d, "id")).and_then(Value::as_str) == Some(what)).collect()
}

fn stalled_steps(p: &Value) -> Vec<StepSpec> {
    let follow: Vec<&Value> = decided(p, "follow_up").into_iter().filter(|d| d["companyId"].is_string()).collect();
    let targets: Vec<Value> = follow.iter().take(L::EMAILS as usize).map(|d| json!({ "companyId": d["companyId"], "contactId": d["contactId"], "extra": { "deal": d["title"] } })).collect();
    vec![
        StepSpec::new(
            "follow_up",
            "outreach.draft",
            json!({ "kind": "follow_up", "targets": targets, "max": sc::num(1f64.max(L::EMAILS.min(follow.len() as f64))), "angle": p["angle"], "batchName": "Follow-ups on stalled deals" }),
        ),
        StepSpec::new("lost", "pipeline.lost", json!({ "dealIds": decided(p, "lost").iter().map(|d| d["id"].clone()).collect::<Vec<_>>() })),
    ]
}

// ---------------------------------------------------------------- check-in-before-renewal

fn renewal_dates(v: Option<&Value>) -> Value {
    let mut out = Map::new();
    if let Some(Value::Object(o)) = v {
        for (k, d) in o.iter().take(L::CLIENTS as usize) {
            let ok = sc::day(Some(d));
            if sc::is_uuid(&json!(k)) && !ok.is_null() {
                out.insert(k.to_lowercase(), ok);
            }
        }
    }
    Value::Object(out)
}

fn renewal_parse(v: &Value) -> Result<Value, String> {
    sc::parse_object(v, |o| {
        obj(vec![
            ("clients", deal_rows(o.get("clients"), L::CLIENTS as usize)),
            ("dates", renewal_dates(o.get("dates"))),
            ("daysBefore", sc::count(o.get("daysBefore"), 7.0, 90.0, 30.0)),
            ("angle", sc::line(o.get("angle"), L::ANGLE, "")),
        ])
    })
}

fn renewal_steps(p: &Value) -> Vec<StepSpec> {
    let dated: Vec<&Value> = sc::arr(p, "clients").iter().filter(|c| p["dates"].get(sc::s(c, "id")).and_then(Value::as_str).is_some_and(|d| !d.is_empty()) && c["companyId"].is_string()).collect();
    let targets: Vec<Value> = dated.iter().map(|c| json!({ "companyId": c["companyId"], "contactId": c["contactId"], "extra": { "renewal_on": p["dates"][sc::s(c, "id")], "deal": c["title"] } })).collect();
    vec![StepSpec::new(
        "check_in",
        "outreach.draft",
        json!({ "kind": "check_in", "targets": targets, "max": sc::num(1f64.max(L::EMAILS.min(dated.len() as f64))), "daysBefore": p["daysBefore"], "angle": p["angle"], "batchName": "Renewal check-ins" }),
    )]
}

// ---------------------------------------------------------------- personal-outreach-to-best-fit

/// A score field: `Number.isFinite(Number(x)) && x !== null ? clamp(Number(x), 0, 100) : null`.
fn score_field(v: Option<&Value>) -> Value {
    let n = number(v);
    if n.is_finite() && !matches!(v, Some(Value::Null)) {
        sc::num(sc::clamp(n, 0.0, 100.0))
    } else {
        Value::Null
    }
}

fn prospect_rows(v: Option<&Value>) -> Value {
    let empty = json!({});
    let rows: Vec<Value> = v
        .and_then(Value::as_array)
        .map(|a| a.as_slice())
        .unwrap_or(&[])
        .iter()
        .map(|x| if x.is_object() { x } else { &empty })
        .filter(|x| x.get("companyId").is_some_and(sc::is_uuid))
        .take(L::EMAILS as usize)
        .map(|x| {
            let name = sc::clean_text(x.get("name"), 200);
            json!({
                "companyId": x["companyId"].as_str().unwrap_or_default().to_lowercase(),
                "name": if name.is_empty() { "Company".to_string() } else { name },
                "website": x.get("website").and_then(Value::as_str).map(|w| json!(sc::slice(w, 300))).unwrap_or(Value::Null),
                "fitScore": score_field(x.get("fitScore")),
                "stage": x.get("stage").map(super::super::actions::leads::js_string).filter(|s| STAGES.contains(&s.as_str())).map(|s| json!(s)).unwrap_or(Value::Null),
                "enriched": x.get("enriched") == Some(&json!(true)),
                "contactsWithEmail": sc::num(sc::clamp(number_or_zero(x.get("contactsWithEmail")), 0.0, 10000.0)),
                "intentScore": score_field(x.get("intentScore")),
                "intentReasons": or_null(sc::clean_text(x.get("intentReasons"), 300)),
            })
        })
        .collect();
    json!(rows)
}

fn outreach_parse(v: &Value) -> Result<Value, String> {
    sc::parse_object(v, |o| {
        obj(vec![
            ("count", sc::count(o.get("count"), 1.0, L::EMAILS, 10.0)),
            ("prospects", prospect_rows(o.get("prospects"))),
            ("include", sc::decisions(o.get("include"), &["yes", "no"], L::EMAILS as usize)),
            ("angle", sc::line(o.get("angle"), L::ANGLE, "")),
        ])
    })
}

fn outreach_steps(p: &Value) -> Vec<StepSpec> {
    let chosen: Vec<&Value> = sc::arr(p, "prospects").iter().filter(|x| p["include"].get(sc::s(x, "companyId")).and_then(Value::as_str) == Some("yes")).take(sc::n(p, "count") as usize).collect();
    let n = chosen.len();
    let to_enrich = chosen.iter().filter(|x| !sc::b(x, "enriched") || sc::n(x, "contactsWithEmail") == 0.0).count();
    vec![
        StepSpec::new("pick", "leads.pick", json!({ "companyIds": chosen.iter().map(|x| x["companyId"].clone()).collect::<Vec<_>>(), "label": format!("Pick your {n} best-fit prospects") })),
        StepSpec::new("enrich", "leads.enrich", json!({ "from": "pick", "top": to_enrich, "onlyMissing": true })),
        StepSpec::new("draft", "outreach.draft", json!({ "kind": "prospect", "from": "pick", "max": n.max(1), "angle": p["angle"], "batchName": "Personal outreach" })),
    ]
}

pub static RECIPES: &[Recipe] = &[
    Recipe { key: "build-nearby-business-list", parse: nearby_parse, steps: nearby_steps, checklist: false },
    Recipe { key: "import-existing-contacts", parse: import_parse, steps: import_steps, checklist: false },
    Recipe { key: "clear-stalled-deals", parse: stalled_parse, steps: stalled_steps, checklist: false },
    Recipe { key: "check-in-before-renewal", parse: renewal_parse, steps: renewal_steps, checklist: false },
    Recipe { key: "personal-outreach-to-best-fit", parse: outreach_parse, steps: outreach_steps, checklist: false },
];
