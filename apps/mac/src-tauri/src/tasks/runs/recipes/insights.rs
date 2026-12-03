//! packages/runs/src/recipes/insights.ts: "Read your complaints before changing anything" and "Reply to every review,
//! good or bad": each recipe's params schema and steps.

use serde_json::{json, Value};

use super::content::feedback_rows;
use crate::tasks::runs::actions::insights::{INSIGHTS_REPLIES, INSIGHTS_THEMES};
use crate::tasks::runs::schemas::{self as sc, count, ids, line, obj, parse_object};
use crate::tasks::runs::types::{Recipe, StepSpec};

fn complaints_parse(v: &Value) -> Result<Value, String> {
    parse_object(v, |o| obj(vec![("days", count(o.get("days"), 7.0, 365.0, 90.0)), ("top", count(o.get("top"), 1.0, INSIGHTS_THEMES, 3.0)), ("found", count(o.get("found"), 0.0, 1_000_000.0, 0.0))]))
}

fn complaints_steps(p: &Value) -> Vec<StepSpec> {
    vec![StepSpec::new("analyse", "insights.analyse", json!({ "days": p["days"] })), StepSpec::new("report", "insights.complaints_report", json!({ "from": "analyse", "top": p["top"] }))]
}

fn reply_parse(v: &Value) -> Result<Value, String> {
    parse_object(v, |o| {
        obj(vec![
            ("reviews", feedback_rows(o.get("reviews"))),
            ("picks", ids(o.get("picks"), INSIGHTS_REPLIES as usize)),
            ("days", count(o.get("days"), 1.0, 365.0, 90.0)),
            ("signoff", line(o.get("signoff"), 80, "")),
            ("everyReview", json!(o.get("everyReview") == Some(&json!(true)))),
            ("weeklyMax", count(o.get("weeklyMax"), 1.0, INSIGHTS_REPLIES, 10.0)),
        ])
    })
}

fn reply_steps(p: &Value) -> Vec<StepSpec> {
    let reviews = sc::arr(p, "reviews");
    let chosen: Vec<Value> = sc::arr(p, "picks").iter().filter(|id| reviews.iter().any(|r| r["id"] == **id)).cloned().collect();
    let every = sc::b(p, "everyReview");
    let n = if every { sc::n(p, "weeklyMax") } else { chosen.len() as f64 };
    vec![StepSpec::new("replies", "insights.reply_drafts", json!({ "ids": if every { json!([]) } else { json!(chosen) }, "days": p["days"], "max": sc::num(n.max(1.0)), "signoff": p["signoff"] }))]
}

pub static RECIPES: &[Recipe] = &[
    Recipe { key: "read-complaints-first", parse: complaints_parse, steps: complaints_steps, checklist: false },
    Recipe { key: "reply-to-every-review", parse: reply_parse, steps: reply_steps, checklist: false },
];
