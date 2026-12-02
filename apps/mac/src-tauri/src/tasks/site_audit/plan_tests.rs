//! Parity with @climbos/plan buildPlan/validatePlan and planProfileFields (fixtures/plan.json).

use serde_json::{json, Value};

use super::plan::{build_plan, build_plan_at, validate_plan};
use super::profile::plan_profile_fields;

#[test]
fn plan_matches_the_typescript() {
    let f: Value = serde_json::from_str(include_str!("../fixtures/plan.json")).unwrap();
    for c in f["buildPlan"].as_array().unwrap() {
        let i = &c["in"];
        let got = build_plan_at(&i["audit"], &i["profile"], Some(&i["pageSpeed"]), i["now"].as_str().unwrap());
        assert_eq!(got, c["out"], "buildPlan({})", i["audit"]["url"]);
    }
    for c in f["validatePlan"].as_array().unwrap() {
        let i = &c["in"];
        let ps = if i["pageSpeed"].is_null() { None } else { Some(&i["pageSpeed"]) };
        let got = match validate_plan(&i["plan"], &i["audit"], ps, &i["profile"]) {
            Ok(()) => json!({ "ok": true, "problems": [] }),
            Err(p) => json!({ "ok": false, "problems": p }),
        };
        assert_eq!(got, c["out"], "validatePlan({})", i["audit"]["url"]);
    }
    for c in f["planProfileFields"].as_array().unwrap() {
        let row = if c["in"].is_null() { None } else { Some(&c["in"]) };
        assert_eq!(Value::Object(plan_profile_fields(row)), c["out"], "planProfileFields({})", c["in"]);
    }
    // The current-time variant gives a plan that passes its own check.
    let first = &f["buildPlan"][0]["in"];
    let plan = build_plan(&first["audit"], &first["profile"], Some(&first["pageSpeed"]));
    assert!(validate_plan(&plan, &first["audit"], Some(&first["pageSpeed"]), &first["profile"]).is_ok());
}
