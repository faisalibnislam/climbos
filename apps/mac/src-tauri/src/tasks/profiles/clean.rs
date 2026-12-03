//! The business profile's per-field cleaning (packages/leads/src/business-profile/types.ts: cleanProfile,
//! cleanField, fieldValue, isProfileField), as JSON in the stored shape.

use std::sync::OnceLock;

use serde_json::{json, Map, Value};

use crate::tasks::intel::fit::{clean_list, clean_roles, clean_triggers, EMPLOYEE_BANDS};
use crate::tasks::outreach::js;

pub const PROFILE_FIELDS: [&str; 22] = [
    "oneLiner",
    "description",
    "keywords",
    "icp.industries",
    "icp.sizes",
    "icp.revenue",
    "icp.regions",
    "icp.countries",
    "icp.models",
    "icp.roles",
    "icp.techUses",
    "icp.techLacks",
    "pains",
    "triggers",
    "competitors",
    "exclusions.industries",
    "exclusions.companies",
    "exclusions.regions",
    "exclusions.sizes",
    "markets",
    "languages",
    "requireBuyerFit",
];

pub const BUYER_MODELS: [&str; 11] = ["b2b", "b2c", "ecommerce", "saas", "local_services", "agency", "marketplace", "manufacturer", "wholesale", "nonprofit", "public_sector"];

const ITEMS: usize = 40;

pub fn is_profile_field(f: &str) -> bool {
    PROFILE_FIELDS.contains(&f)
}

pub fn is_text_field(f: &str) -> bool {
    f == "oneLiner" || f == "description"
}

/// clean/sizes.ts REVENUE_BANDS' ids, read from the TypeScript.
fn revenue_ids() -> &'static Vec<String> {
    static V: OnceLock<Vec<String>> = OnceLock::new();
    V.get_or_init(|| {
        let ts = include_str!("../../../../../../packages/leads/src/clean/sizes.ts");
        let start = ts.find("export const REVENUE_BANDS").expect("REVENUE_BANDS");
        let body = &ts[start..];
        let body = &body[..body.find("];").expect("end")];
        let ids: Vec<String> = regex::Regex::new(r#"id: "([^"]+)""#).unwrap().captures_iter(body).map(|c| c[1].to_string()).collect();
        assert!(ids.len() >= 5, "sizes.ts changed shape");
        ids
    })
}

fn clip(v: &Value, max: usize) -> String {
    v.as_str().map(|s| crate::tasks::js::slice(js::trim(&js::collapse_spaces(s)), max)).unwrap_or_default()
}

fn pick(v: &Value, ok: &dyn Fn(&str) -> bool) -> Value {
    json!(clean_list(v, ITEMS).into_iter().filter(|x| ok(x)).collect::<Vec<_>>())
}

fn band(x: &str) -> bool {
    EMPLOYEE_BANDS.iter().any(|b| b.id == x)
}

fn list(v: &Value, max: usize) -> Value {
    json!(clean_list(v, max))
}

/// One field's value as cleanProfile cleans it (`raw` is what sits at that path).
fn clean_at(f: &str, raw: &Value, alt: &Value) -> Value {
    let or = if raw.is_null() { alt } else { raw };
    match f {
        "oneLiner" => json!(clip(or, 300)),
        "description" => match raw {
            Value::Null => json!(""),
            Value::String(s) => json!(crate::tasks::js::slice(js::trim(s), 4000)),
            _ => json!(""),
        },
        "icp.sizes" | "exclusions.sizes" => pick(raw, &band),
        "icp.revenue" => pick(raw, &|x| revenue_ids().iter().any(|r| r == x)),
        "icp.models" => pick(raw, &|x| BUYER_MODELS.contains(&x)),
        "icp.roles" => json!(clean_roles(raw).into_iter().map(|r| json!({ "title": r.title, "seniority": r.seniority, "department": r.department })).collect::<Vec<_>>()),
        "icp.techUses" | "icp.techLacks" => list(or, ITEMS),
        "triggers" => json!(clean_triggers(raw).into_iter().map(|t| json!({ "kind": t.kind, "words": t.words })).collect::<Vec<_>>()),
        "languages" => list(raw, 12),
        "requireBuyerFit" => json!(!(raw == &json!(false) || raw == &json!("false"))),
        _ => list(raw, ITEMS),
    }
}

/// `cleanField(f, value)`.
pub fn clean_field(f: &str, value: &Value) -> Value {
    clean_at(f, value, &Value::Null)
}

/// `cleanProfile(v)`.
pub fn clean_profile(v: &Value) -> Value {
    let empty = json!({});
    let p = if v.is_object() { v } else { &empty };
    let obj = |k: &str| if p[k].is_object() { p[k].clone() } else { json!({}) };
    let (icp, ex) = (obj("icp"), obj("exclusions"));
    let mut out = Map::new();
    let mut icp_out = Map::new();
    let mut ex_out = Map::new();
    for f in PROFILE_FIELDS {
        let (group, key) = f.split_once('.').map(|(a, b)| (Some(a), b)).unwrap_or((None, f));
        let (raw, alt) = match (group, key) {
            (None, "oneLiner") => (p["oneLiner"].clone(), p["one_liner"].clone()),
            (Some("icp"), "techUses") => (icp["techUses"].clone(), icp["tech_uses"].clone()),
            (Some("icp"), "techLacks") => (icp["techLacks"].clone(), icp["tech_lacks"].clone()),
            (Some("icp"), k) => (icp[k].clone(), Value::Null),
            (Some(_), k) => (ex[k].clone(), Value::Null),
            (None, k) => (p[k].clone(), Value::Null),
        };
        let cleaned = clean_at(f, &raw, &alt);
        match group {
            Some("icp") => icp_out.insert(key.into(), cleaned),
            Some(_) => ex_out.insert(key.into(), cleaned),
            None => out.insert(key.into(), cleaned),
        };
    }
    out.insert("icp".into(), Value::Object(icp_out));
    out.insert("exclusions".into(), Value::Object(ex_out));
    Value::Object(out)
}

/// `fieldValue(p, f)`.
pub fn field_value<'a>(p: &'a Value, f: &str) -> &'a Value {
    match f.split_once('.') {
        Some((a, b)) => &p[a][b],
        None => &p[f],
    }
}
