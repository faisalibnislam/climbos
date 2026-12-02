//! STUB for the PLAN fork's @climbos/plan buildPlan/validatePlan port (same API). Replaced at merge.

use serde_json::{json, Value};

/// STUB: buildPlan({ audit, profile, pageSpeed }).
pub fn build_plan(audit: &Value, _profile: &Value, _page_speed: Option<&Value>) -> Value {
    let n = audit["issues"].as_array().map(Vec::len).unwrap_or(0);
    json!({ "summary": format!("{n} things to fix."), "items": [] })
}

/// STUB: validatePlan(plan, audit, { pageSpeed, profile }): Err(problems) when it fails.
pub fn validate_plan(plan: &Value, _audit: &Value, _page_speed: Option<&Value>, _profile: &Value) -> Result<(), Vec<String>> {
    if plan["items"].is_array() {
        Ok(())
    } else {
        Err(vec!["The plan has no items.".into()])
    }
}
