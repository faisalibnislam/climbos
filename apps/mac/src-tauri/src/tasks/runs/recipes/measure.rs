//! packages/runs/src/recipes/measure.ts: find-pages-losing-search-clicks: the params schema and steps.

use serde_json::{json, Value};

use crate::tasks::runs::schemas::{count, obj, parse_object};
use crate::tasks::runs::types::{Recipe, StepSpec};

const KEY: &str = "find-pages-losing-search-clicks";

fn parse(v: &Value) -> Result<Value, String> {
    parse_object(v, |o| obj(vec![("minClicks", count(o.get("minClicks"), 1.0, 1000.0, 5.0)), ("maxPages", count(o.get("maxPages"), 1.0, 25.0, 10.0))]))
}

fn steps(p: &Value) -> Vec<StepSpec> {
    vec![
        StepSpec::new("compare", "measure.compare_pages", json!({ "minClicks": p["minClicks"], "maxPages": p["maxPages"], "playbook": KEY })),
        StepSpec::new("brief", "measure.losing_brief", json!({ "from": "compare" })),
    ]
}

pub static RECIPES: &[Recipe] = &[Recipe { key: KEY, parse, steps, checklist: false }];
