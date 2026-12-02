//! STUB for the PLAN fork's planProfileFields (packages/leads/src/business-profile/plan.ts), same API. Replaced at merge.

use serde_json::{json, Map, Value};

/// STUB: { offerings, customers, locations } from the first profile's columns only.
pub fn plan_profile_fields(row: Option<&Value>) -> Map<String, Value> {
    let get = |k: &str| row.and_then(|r| r.get(k)).cloned().unwrap_or(Value::Null);
    let mut m = Map::new();
    m.insert("offerings".into(), get("offerings"));
    m.insert("customers".into(), get("customers"));
    m.insert("locations".into(), row.and_then(|r| r.get("locations")).filter(|v| v.is_array()).cloned().unwrap_or(json!([])));
    m
}
