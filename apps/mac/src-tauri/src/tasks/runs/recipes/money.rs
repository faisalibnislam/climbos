//! packages/runs/src/recipes/money.ts: free-delivery-threshold, bundle-products-for-order-value and
//! stop-discounting-by-default (params schema and steps). Each reads the orders live when it runs, works out the
//! numbers and writes the store admin steps; "Do this every week" compares order value before and after.

use serde_json::{json, Map, Value};

use crate::tasks::runs::actions::money::math::{money, pct, round2};
use crate::tasks::runs::schemas::{clean_text, count, day, flag, num, obj, parse_object, slice};
use crate::tasks::runs::types::{Recipe, StepSpec};

/// storeSummary: the store's synced numbers, kept in params so the plan shows them.
fn store_summary(v: Option<&Value>) -> Value {
    let Some(s) = v.and_then(Value::as_object) else { return Value::Null };
    let provider = s.get("provider").and_then(Value::as_str).unwrap_or_default();
    if !["shopify", "woocommerce", "stripe"].contains(&provider) {
        return Value::Null;
    }
    let n = |x: Option<&Value>| x.and_then(Value::as_f64).filter(|f| f.is_finite() && *f >= 0.0).map(round2).unwrap_or(0.0);
    let pairs: Vec<Value> = s
        .get("pairs")
        .and_then(Value::as_array)
        .map(|a| {
            a.iter()
                .take(5)
                .filter_map(|x| {
                    let p = x.as_object();
                    let g = |k: &str| p.and_then(|p| p.get(k));
                    let a = clean_text(g("a"), 200);
                    let b = clean_text(g("b"), 200);
                    if a.is_empty() || b.is_empty() {
                        return None;
                    }
                    let ta = clean_text(g("titleA"), 120);
                    let tb = clean_text(g("titleB"), 120);
                    Some(json!({ "a": a, "b": b, "titleA": if ta.is_empty() { a.clone() } else { ta }, "titleB": if tb.is_empty() { b.clone() } else { tb }, "orders": num(crate::tasks::runs::schemas::js_round(n(g("orders")))), "lift": num(n(g("lift"))) }))
                })
                .collect()
        })
        .unwrap_or_default();
    let currency = s.get("currency").and_then(Value::as_str).filter(|c| c.len() == 3 && c.bytes().all(|b| b.is_ascii_uppercase()));
    json!({
        "provider": provider,
        "label": clean_text(s.get("label"), 120),
        "currency": currency,
        "syncedAt": s.get("syncedAt").and_then(Value::as_str).map(|x| slice(x, 40)),
        "orders90": num(crate::tasks::runs::schemas::js_round(n(s.get("orders90")))),
        "revenue90": num(n(s.get("revenue90"))),
        "discounts90": num(n(s.get("discounts90"))),
        "shipping90": num(n(s.get("shipping90"))),
        "aov": if s.get("aov").and_then(Value::as_f64).is_some_and(f64::is_finite) { num(n(s.get("aov"))) } else { Value::Null },
        "pairs": pairs,
    })
}

fn base(o: &Map<String, Value>) -> Vec<(&'static str, Value)> {
    vec![("store", store_summary(o.get("store"))), ("days", count(o.get("days"), 30.0, 365.0, 90.0)), ("check", flag(o.get("check"), false)), ("changedOn", day(o.get("changedOn")))]
}

/// storeLine(): "your average order is $48 over 312 orders in 90 days".
fn store_line(s: &Value) -> String {
    let orders = s["orders90"].as_f64().unwrap_or(0.0);
    if s.is_null() || orders == 0.0 {
        return String::new();
    }
    format!("your average order is {} over {} orders in 90 days", money(s["aov"].as_f64(), s["currency"].as_str()), crate::tasks::runs::schemas::locale_num(orders))
}

/// moneyRecipe's steps: the weekly check, or the analysis and the recipe's own step.
fn steps(p: &Value, what: &str, thresholds: Vec<Value>, step: StepSpec) -> Vec<StepSpec> {
    if p["check"] == json!(true) {
        let changed = p["changedOn"].as_str();
        return vec![
            StepSpec::new("analyse", "money.analyse", json!({ "days": p["days"], "compareFrom": p["changedOn"] })),
            StepSpec::new("check", "money.check", json!({ "from": "analyse", "what": changed.map(|d| format!("{what} ({d})")).unwrap_or_else(|| what.to_string()) })),
        ];
    }
    vec![StepSpec::new("analyse", "money.analyse", json!({ "days": p["days"], "thresholds": thresholds })), step]
}

fn delivery_parse(v: &Value) -> Result<Value, String> {
    parse_object(v, |o| {
        let mut f = base(o);
        f.push(("threshold", count(o.get("threshold"), 0.0, 100_000.0, 0.0)));
        obj(f)
    })
}

fn delivery_steps(p: &Value) -> Vec<StepSpec> {
    let t = p["threshold"].as_f64().unwrap_or(0.0);
    let thresholds = if t != 0.0 { vec![p["threshold"].clone()] } else { vec![] };
    let step = StepSpec::new("brief", "money.free_delivery", json!({ "from": "analyse", "threshold": p["threshold"], "currency": p["store"]["currency"].as_str().unwrap_or_default(), "context": store_line(&p["store"]) }));
    steps(p, "free delivery", thresholds, step)
}

fn bundle_parse(v: &Value) -> Result<Value, String> {
    parse_object(v, |o| {
        let mut f = base(o);
        f.push(("pair", json!(clean_text(o.get("pair"), 200))));
        f.push(("pct", count(o.get("pct"), 0.0, 50.0, 10.0)));
        obj(f)
    })
}

fn bundle_steps(p: &Value) -> Vec<StepSpec> {
    let want = p["pair"].as_str().unwrap_or_default();
    let pair = p["store"]["pairs"].as_array().and_then(|a| a.iter().find(|x| format!("{}|{}", x["a"].as_str().unwrap_or_default(), x["b"].as_str().unwrap_or_default()) == want));
    let context = pair
        .map(|x| format!("{} + {} ({} orders had both)", x["titleA"].as_str().unwrap_or_default(), x["titleB"].as_str().unwrap_or_default(), crate::tasks::runs::actions::money::math::js_string(x["orders"].as_f64().unwrap_or(0.0))))
        .unwrap_or_default();
    let step = StepSpec::new("brief", "money.bundle", json!({ "from": "analyse", "pair": p["pair"], "pct": p["pct"], "context": context }));
    steps(p, "the bundle", vec![], step)
}

fn discount_parse(v: &Value) -> Result<Value, String> {
    parse_object(v, |o| obj(base(o)))
}

fn discount_steps(p: &Value) -> Vec<StepSpec> {
    let s = &p["store"];
    let rev = s["revenue90"].as_f64().unwrap_or(0.0);
    let context = if rev != 0.0 {
        let d = s["discounts90"].as_f64().unwrap_or(0.0);
        let c = s["currency"].as_str();
        format!("in 90 days, {} in discounts on {} of sales, {}", money(Some(d), c), money(Some(rev), c), pct(d / rev))
    } else {
        String::new()
    };
    let step = StepSpec::new("brief", "money.discounts", json!({ "from": "analyse", "context": context }));
    steps(p, "fewer discounts", vec![], step)
}

pub static RECIPES: &[Recipe] = &[
    Recipe { key: "free-delivery-threshold", parse: delivery_parse, steps: delivery_steps, checklist: false },
    Recipe { key: "bundle-products-for-order-value", parse: bundle_parse, steps: bundle_steps, checklist: false },
    Recipe { key: "stop-discounting-by-default", parse: discount_parse, steps: discount_steps, checklist: false },
];
