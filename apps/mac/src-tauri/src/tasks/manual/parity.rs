//! Parity with the TypeScript (fixtures/manual-run.json, written by apps/mac/src/engine/rust-task-parity.test.ts):
//! packages/leads/src/manual-run.ts's pure parts and manual-run.ts's estimateSentence and nameParts.

use serde_json::{json, Value};

use super::enrich::name_parts;
use super::rules::*;

fn fixture() -> Value {
    serde_json::from_str(include_str!("../fixtures/manual-run.json")).unwrap()
}

fn cases<'a>(f: &'a Value, name: &str) -> &'a Vec<Value> {
    f[name].as_array().unwrap_or_else(|| panic!("{name} missing"))
}

fn opt(v: &Value) -> Option<&str> {
    v.as_str()
}

fn days(v: &Value) -> Option<i64> {
    v.as_i64()
}

fn calls(v: &Value) -> Calls {
    Calls::from_json(v)
}

fn budgets(v: &Value) -> Vec<ProviderBudget> {
    v.as_array()
        .unwrap()
        .iter()
        .map(|b| ProviderBudget {
            provider: b["provider"].as_str().unwrap().into(),
            remaining: b["remaining"].as_f64(),
            cap: b["cap"].as_f64(),
            source: match b["source"].as_str().unwrap() {
                "team" => "team",
                "local" => "local",
                _ => "workspace",
            },
            per_call: b["perCall"].as_f64().unwrap(),
        })
        .collect()
}

fn strings(v: &Value) -> Vec<String> {
    v.as_array().map(|a| a.iter().map(|x| x.as_str().unwrap().to_string()).collect()).unwrap_or_default()
}

#[test]
fn manual_run_rules_match_typescript() {
    let f = fixture();
    for c in cases(&f, "ageDays") {
        assert_eq!(json!(age_days(opt(&c["in"]["at"]), c["in"]["now"].as_f64().unwrap())), c["out"], "ageDays({})", c["in"]);
    }
    for c in cases(&f, "isFresh") {
        let i = &c["in"];
        assert_eq!(json!(is_fresh(i["part"].as_str().unwrap(), opt(&i["at"]), i["now"].as_f64().unwrap(), i["force"] == json!(true))), c["out"], "isFresh({i})");
    }
    for c in cases(&f, "freshText") {
        assert_eq!(json!(fresh_text(c["in"]["part"].as_str().unwrap(), days(&c["in"]["days"]))), c["out"]);
    }
    for c in cases(&f, "paidOffText") {
        assert_eq!(json!(paid_off_text(c["in"].as_str().unwrap())), c["out"]);
    }
    for c in cases(&f, "providerList") {
        let p = strings(&c["in"]);
        assert_eq!(json!(provider_list(&p.iter().map(String::as_str).collect::<Vec<_>>())), c["out"]);
    }
    for c in cases(&f, "outcome") {
        let i = &c["in"];
        assert_eq!(outcome(i["part"].as_str().unwrap(), i["status"].as_str().unwrap(), opt(&i["text"]), days(&i["days"])), c["out"], "outcome({i})");
    }
    for c in cases(&f, "estimateRows") {
        let (rows, not_set_up) = estimate_rows(&calls(&c["in"]["calls"]), &budgets(&c["in"]["budgets"]));
        assert_eq!(json!({ "rows": rows, "notSetUp": not_set_up }), c["out"], "estimateRows({})", c["in"]);
    }
    for c in cases(&f, "refusalText") {
        let (rows, _) = estimate_rows(&calls(&c["in"]["calls"]), &budgets(&c["in"]["budgets"]));
        assert_eq!(json!(refusal_text(&rows)), c["out"]);
    }
    for c in cases(&f, "buildEstimate") {
        let i = &c["in"];
        let e = build_estimate(i["targets"].as_u64().unwrap() as usize, i["toRun"].as_u64().unwrap() as usize, i["fresh"].as_u64().unwrap() as usize, &calls(&i["calls"]), &budgets(&i["budgets"]));
        assert_eq!(e, c["out"]);
    }
    for c in cases(&f, "callAllowance") {
        let mut a = CallAllowance::new(&calls(&c["in"]["limits"]));
        let mut out = Vec::new();
        for op in c["in"]["ops"].as_array().unwrap() {
            let (o, p, n) = (op[0].as_str().unwrap(), op[1].as_str().unwrap(), op[2].as_i64().unwrap());
            out.push(match o {
                "take" => json!(a.take(p, n)),
                "back" => {
                    a.give_back(p, n);
                    Value::Null
                }
                _ => json!(a.remaining(p)),
            });
        }
        assert_eq!(json!({ "out": out, "used": a.used().to_json() }), c["out"]);
    }
    for c in cases(&f, "totalsOf") {
        assert_eq!(totals_of(c["in"].as_array().unwrap()), c["out"]);
    }
    for c in cases(&f, "paidLine") {
        assert_eq!(json!(paid_line(&calls(&c["in"]["paid"]), &strings(&c["in"]["bought"]))), c["out"]);
    }
    for c in cases(&f, "runSentence") {
        let i = &c["in"];
        let t = totals_of(i["items"].as_array().unwrap());
        let s = run_sentence(i["kind"].as_str().unwrap(), &t, i["cancelled"] == json!(true), i["done"].as_u64().map(|d| d as usize), opt(&i["paidLine"]));
        assert_eq!(json!(s), c["out"], "runSentence({i})");
    }
    for c in cases(&f, "readManualPayload") {
        assert_eq!(read_manual_payload(&c["in"]).map(|p| p.to_json()).unwrap_or(Value::Null), c["out"], "readManualPayload({})", c["in"]);
    }
    for c in cases(&f, "uuids") {
        assert_eq!(json!(uuids(&c["in"], MANUAL_RUN_MAX)), c["out"]);
    }
    for c in cases(&f, "estimateSentence") {
        assert_eq!(json!(estimate_sentence(c["in"]["kind"].as_str().unwrap(), &c["in"]["e"])), c["out"]);
    }
    for c in cases(&f, "nameParts") {
        let i = &c["in"];
        let (first, last, full) = name_parts(opt(&i["first_name"]), opt(&i["last_name"]), opt(&i["full_name"]));
        assert_eq!(json!({ "first": first, "last": last, "full": full }), c["out"], "nameParts({i})");
    }
}
