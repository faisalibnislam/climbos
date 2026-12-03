//! packages/runs/src/recipes/partners.ts: partner-referrals' params schema and steps (find candidates with Find,
//! the owner confirms, referral codes in Partners, intro emails in one approval).

use serde_json::{json, Value};

use crate::tasks::runs::schemas::{self as sc, limits as L, obj};
use crate::tasks::runs::types::{Recipe, StepSpec};

fn partner_parse(v: &Value) -> Result<Value, String> {
    sc::parse_object(v, |o| {
        obj(vec![
            ("partnerKinds", sc::phrases(o.get("partnerKinds"), L::KINDS, 60)),
            ("places", sc::phrases(o.get("places"), 3, 120)),
            ("perSearch", sc::count(o.get("perSearch"), 5.0, 30.0, 15.0)),
            ("maxPartners", sc::count(o.get("maxPartners"), 1.0, L::PARTNERS, 8.0)),
            ("destination", sc::url(o.get("destination"))),
            ("angle", sc::line(o.get("angle"), L::ANGLE, "")),
            ("prefix", sc::line(o.get("prefix"), 12, "ref")),
        ])
    })
}

fn partner_steps(p: &Value) -> Vec<StepSpec> {
    vec![
        StepSpec::new("find", "leads.find", json!({ "kinds": p["partnerKinds"], "places": p["places"], "perSearch": p["perSearch"], "max": 60 })),
        StepSpec::new("confirm", "partners.confirm", json!({ "from": "find", "max": p["maxPartners"] })),
        StepSpec::new("create", "partners.create", json!({ "from": "confirm", "destination": p["destination"], "prefix": p["prefix"] })),
        StepSpec::new("enrich", "leads.enrich", json!({ "from": "create", "top": p["maxPartners"] })),
        StepSpec::new("draft", "outreach.draft", json!({ "kind": "partner_intro", "from": "create", "max": p["maxPartners"], "angle": p["angle"], "batchName": "Partner intros" })),
    ]
}

pub static RECIPES: &[Recipe] = &[Recipe { key: "partner-referrals", parse: partner_parse, steps: partner_steps, checklist: false }];
