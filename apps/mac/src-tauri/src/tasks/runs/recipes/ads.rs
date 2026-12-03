//! packages/runs/src/recipes/ads.ts: "Set a spending cap before you scale ads": its params schema and steps.

use serde_json::{json, Value};

use crate::tasks::runs::actions::ads::{budget_minor, AD_CURRENCIES};
use crate::tasks::runs::schemas::{self as sc, clean_text, count, obj, one_of, parse_object};
use crate::tasks::runs::types::{Recipe, StepSpec};

fn cap_parse(v: &Value) -> Result<Value, String> {
    parse_object(v, |o| {
        let names: Vec<String> = o.get("accountNames").and_then(Value::as_array).map(|a| a.iter().map(|x| clean_text(Some(x), 80)).filter(|s| !s.is_empty()).take(5).collect()).unwrap_or_default();
        let existing = match o.get("existing") {
            Some(Value::Number(n)) if n.as_f64().is_some_and(|x| x > 0.0) => sc::num(sc::js_round(n.as_f64().unwrap_or(0.0))),
            _ => Value::Null,
        };
        obj(vec![
            ("cap", budget_minor(o.get("cap"))),
            ("currency", one_of(o.get("currency"), &AD_CURRENCIES, "USD")),
            ("alerts", one_of(o.get("alerts"), &["on", "off"], "on")),
            ("accounts", count(o.get("accounts"), 0.0, 100.0, 0.0)),
            ("accountNames", json!(names)),
            ("monthSpent", count(o.get("monthSpent"), 0.0, 2_000_000_000.0, 0.0)),
            ("last30", count(o.get("last30"), 0.0, 2_000_000_000.0, 0.0)),
            ("existing", existing),
            ("liveCampaigns", count(o.get("liveCampaigns"), 0.0, 1000.0, 0.0)),
        ])
    })
}

fn cap_steps(p: &Value) -> Vec<StepSpec> {
    vec![
        StepSpec::new("cap", "ads.set_cap", json!({ "cap": p["cap"], "currency": p["currency"] })),
        StepSpec::new("alerts", "ads.alerts", json!({ "on": p["alerts"] })),
        StepSpec::new("limits", "ads.platform_limits", json!({})),
    ]
}

pub static RECIPES: &[Recipe] = &[Recipe { key: "cap-ad-spend-while-testing", parse: cap_parse, steps: cap_steps, checklist: false }];
