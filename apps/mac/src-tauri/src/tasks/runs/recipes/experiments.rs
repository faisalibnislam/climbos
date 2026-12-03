//! packages/runs/src/recipes/experiments.ts: "Test a stronger offer on your landing page": its params schema and steps.

use serde_json::{json, Map, Value};

use crate::tasks::runs::schemas::{self as sc, clean_text, is_uuid, line, obj, one_of, parse_object, url};
use crate::tasks::runs::types::{Recipe, StepSpec};

/// pageRows: the workspace's landing pages kept in the plan.
fn page_rows(v: Option<&Value>) -> Value {
    let empty = Map::new();
    let whole = |x: Option<&Value>| {
        let n = crate::tasks::js::number(x);
        sc::num(if n.is_finite() && n != 0.0 { n.floor().max(0.0) } else { 0.0 })
    };
    let rows: Vec<Value> = v
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .map(|r| r.as_object().unwrap_or(&empty))
        .filter(|r| r.get("id").is_some_and(is_uuid))
        .take(12)
        .map(|r| {
            let title = clean_text(r.get("title"), 120);
            let offer = clean_text(r.get("offer"), 300);
            json!({
                "id": r["id"].as_str().unwrap_or_default().to_lowercase(),
                "slug": clean_text(r.get("slug"), 60),
                "title": if title.is_empty() { "Landing page".to_string() } else { title },
                "status": if r.get("status") == Some(&json!("published")) { "published" } else { "draft" },
                "views": whole(r.get("views")),
                "responses": whole(r.get("responses")),
                "offer": if offer.is_empty() { Value::Null } else { json!(offer) },
            })
        })
        .collect();
    json!(rows)
}

fn offer_parse(v: &Value) -> Result<Value, String> {
    parse_object(v, |o| {
        let page_id = match o.get("pageId") {
            Some(x) if is_uuid(x) => json!(x.as_str().unwrap_or_default().to_lowercase()),
            _ => json!(""),
        };
        obj(vec![
            ("pages", page_rows(o.get("pages"))),
            ("pageId", page_id),
            ("mode", one_of(o.get("mode"), &["climbos", "own_site"], "climbos")),
            ("offer", line(o.get("offer"), 200, "")),
            ("current", line(o.get("current"), 300, "")),
            ("website", url(o.get("website"))),
        ])
    })
}

fn offer_steps(p: &Value) -> Vec<StepSpec> {
    let pages = sc::arr(p, "pages");
    let own_site = pages.is_empty() && sc::s(p, "mode") == "own_site";
    let page_id = pages.iter().find(|x| x["id"] == p["pageId"]).map(|x| x["id"].clone()).unwrap_or(Value::Null);
    vec![
        if own_site {
            StepSpec::new("pages", "experiments.own_site_brief", json!({ "offer": p["offer"], "current": p["current"], "website": p["website"] }))
        } else {
            StepSpec::new("pages", "experiments.offer_pages", json!({ "pageId": page_id, "offer": p["offer"], "current": p["current"] }))
        },
        StepSpec::new("experiment", "experiments.create", json!({ "from": "pages", "offer": p["offer"], "current": p["current"], "mode": if own_site { "own_site" } else { "climbos" } })),
        StepSpec::new("approve", "experiments.request_start", json!({ "pages": "pages", "experiment": "experiment" })),
    ]
}

pub static RECIPES: &[Recipe] = &[Recipe { key: "test-stronger-offer", parse: offer_parse, steps: offer_steps, checklist: false }];
