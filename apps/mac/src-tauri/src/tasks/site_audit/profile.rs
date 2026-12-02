//! @climbos/leads/business-profile `planProfileFields` (packages/leads/src/business-profile/plan.ts): the growth plan's
//! offerings, customers and locations from the business profile row, v2 first and the first profile's text where v2 is
//! empty. Only the parts of `cleanProfile` it reads are ported (one-liner, buyer industries, sizes, roles, countries,
//! regions and markets), with the same clean-up.

use std::collections::HashSet;
use std::sync::OnceLock;

use regex::Regex;
use serde_json::{json, Map, Value};

use super::super::js;
use super::super::livoform::insights::{js_trim, JS_WS};

const TEXT: usize = 300;
const ITEM: usize = 120;
const ITEMS: usize = 40;

/// (id, min, max) of EMPLOYEE_BANDS (packages/leads/src/clean/sizes.ts).
const BANDS: [(&str, u32, Option<u32>); 8] = [
    ("1-10", 1, Some(10)),
    ("11-50", 11, Some(50)),
    ("51-200", 51, Some(200)),
    ("201-500", 201, Some(500)),
    ("501-1000", 501, Some(1000)),
    ("1001-5000", 1001, Some(5000)),
    ("5001-10000", 5001, Some(10000)),
    ("10001+", 10001, None),
];
const SENIORITIES: [&str; 12] = ["owner", "founder", "c_suite", "partner", "vp", "head", "director", "manager", "senior", "staff", "entry", "intern"];
const DEPARTMENTS: [&str; 15] = [
    "executive", "sales", "marketing", "engineering", "product", "design", "operations", "finance", "human_resources", "information_technology", "customer_success", "legal", "education", "medical", "other",
];

/// types.ts `clip`: whitespace collapsed, trimmed, cut to `max` UTF-16 units; anything but text is "".
fn clip(v: Option<&Value>, max: usize) -> String {
    static WS: OnceLock<Regex> = OnceLock::new();
    match v {
        Some(Value::String(s)) => {
            let collapsed = WS.get_or_init(|| Regex::new(&format!("[{JS_WS}]+")).unwrap()).replace_all(s, " ");
            js::slice(js_trim(&collapsed), max)
        }
        _ => String::new(),
    }
}

/// A list field's raw items: a string split on new lines, commas and semicolons, or an array's items.
fn raw_items(v: Option<&Value>) -> Vec<Value> {
    static SPLIT: OnceLock<Regex> = OnceLock::new();
    match v {
        Some(Value::String(s)) => SPLIT.get_or_init(|| Regex::new(r"\r?\n|[,;]").unwrap()).split(s).map(|x| json!(x)).collect(),
        Some(Value::Array(a)) => a.clone(),
        _ => vec![],
    }
}

/// types.ts `cleanList`.
fn clean_list(v: Option<&Value>) -> Vec<String> {
    let mut seen = HashSet::new();
    let mut out = Vec::new();
    for x in raw_items(v) {
        let s = clip(Some(&x), ITEM);
        if s.is_empty() || !seen.insert(s.to_lowercase()) {
            continue;
        }
        out.push(s);
        if out.len() >= ITEMS {
            break;
        }
    }
    out
}

/// types.ts `cleanRoles`: the roles' titles (a role may have only a seniority or department).
fn clean_role_titles(v: Option<&Value>) -> Vec<String> {
    let mut seen = HashSet::new();
    let mut out = Vec::new();
    for x in raw_items(v) {
        let (title, seniority, department) = match &x {
            Value::String(_) => {
                let t = clip(Some(&x), ITEM);
                if t.is_empty() {
                    continue;
                }
                (t, String::new(), String::new())
            }
            Value::Object(r) => {
                let title = clip(r.get("title"), ITEM);
                let pick = |k: &str, set: &[&str]| r.get(k).and_then(Value::as_str).filter(|s| set.contains(s)).unwrap_or("").to_string();
                let seniority = pick("seniority", &SENIORITIES);
                let department = pick("department", &DEPARTMENTS);
                if title.is_empty() && seniority.is_empty() && department.is_empty() {
                    continue;
                }
                (title, seniority, department)
            }
            _ => continue,
        };
        if !seen.insert(format!("{}|{seniority}|{department}", title.to_lowercase())) {
            continue;
        }
        out.push(title);
        if out.len() >= ITEMS {
            break;
        }
    }
    out
}

fn obj(v: Option<&Value>) -> Map<String, Value> {
    v.and_then(Value::as_object).cloned().unwrap_or_default()
}

/// plan.ts `planProfileFields(row)`: { offerings, customers, locations }.
pub fn plan_profile_fields(row: Option<&Value>) -> Map<String, Value> {
    let row = row.filter(|r| !r.is_null());
    let p = obj(row.and_then(|r| r.get("profile")));
    let icp = obj(p.get("icp"));
    let one_liner = clip(p.get("oneLiner").filter(|v| !v.is_null()).or_else(|| p.get("one_liner")), TEXT);
    let sizes: Vec<String> = clean_list(icp.get("sizes"));
    let bands: Vec<&(&str, u32, Option<u32>)> = BANDS.iter().filter(|b| sizes.iter().any(|s| s == b.0)).collect();
    let size_text = match (bands.first(), bands.last()) {
        (Some(first), Some(last)) => format!("{}–{} staff", first.1, last.2.map(|m| m.to_string()).unwrap_or_else(|| format!("{}+", last.1))),
        _ => String::new(),
    };
    let industries = clean_list(icp.get("industries"));
    let roles = clean_role_titles(icp.get("roles"));
    let parts: Vec<String> = [
        industries.iter().take(6).cloned().collect::<Vec<_>>().join(", "),
        size_text,
        roles.iter().take(3).filter(|r| !r.is_empty()).cloned().collect::<Vec<_>>().join(", "),
    ]
    .into_iter()
    .filter(|s| !s.is_empty())
    .collect();
    let mut places: Vec<String> = Vec::new();
    for x in clean_list(icp.get("countries")).into_iter().chain(clean_list(icp.get("regions"))).chain(clean_list(p.get("markets"))) {
        if !places.contains(&x) {
            places.push(x);
        }
    }
    let field = |k: &str| row.and_then(|r| r.get(k)).cloned();
    let offerings = if !one_liner.is_empty() {
        json!(one_liner)
    } else {
        match field("offerings") {
            Some(Value::String(s)) if !s.is_empty() => json!(s),
            Some(v) if !v.is_null() && v != json!(false) && v != json!(0) && v != json!("") => v,
            _ => Value::Null,
        }
    };
    let customers = if !parts.is_empty() { json!(parts.join("; ")) } else { field("customers").unwrap_or(Value::Null) };
    let locations = if !places.is_empty() {
        json!(places.into_iter().take(20).collect::<Vec<_>>())
    } else {
        match field("locations") {
            Some(v) if !v.is_null() => v,
            _ => json!([]),
        }
    };
    let mut out = Map::new();
    out.insert("offerings".into(), offerings);
    out.insert("customers".into(), customers);
    out.insert("locations".into(), locations);
    out
}
