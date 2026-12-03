//! packages/runs/src/recipes/site.ts: fix-broken-links-and-contact-details, fix-slowest-mobile-page,
//! local-search-basics, rewrite-titles-for-searchers and fix-what-the-site-check-found: each recipe's params schema and
//! steps.

use serde_json::{json, Map, Value};

use crate::tasks::runs::actions::site::jsonld::BUSINESS_TYPES;
use crate::tasks::runs::schemas::{count, line, n, obj, one_of, parse_object, phrases, s, url};
use crate::tasks::runs::types::{Recipe, StepSpec};

const YES_NO: &[&str] = &["yes", "no"];
const KEY_LINKS: &str = "fix-broken-links-and-contact-details";
const KEY_SPEED: &str = "fix-slowest-mobile-page";

fn f<'a>(o: &'a Map<String, Value>, k: &str) -> Option<&'a Value> {
    o.get(k)
}

fn parse_links(v: &Value) -> Result<Value, String> {
    parse_object(v, |o| {
        obj(vec![
            ("maxAgeDays", count(f(o, "maxAgeDays"), 0.0, 30.0, 7.0)),
            ("fresh", one_of(f(o, "fresh"), YES_NO, "no")),
            ("name", line(f(o, "name"), 120, "")),
            ("phone", line(f(o, "phone"), 40, "")),
            ("email", line(f(o, "email"), 120, "")),
            ("address", line(f(o, "address"), 300, "")),
            ("fixLanding", one_of(f(o, "fixLanding"), YES_NO, "yes")),
        ])
    })
}

fn steps_links(p: &Value) -> Vec<StepSpec> {
    vec![
        StepSpec::new("audit", "site.audit", json!({ "maxAgeDays": p["maxAgeDays"], "fresh": s(p, "fresh") == "yes" })),
        StepSpec::new("broken", "site.broken_links", json!({ "from": "audit", "playbook": KEY_LINKS })),
        StepSpec::new("contact", "site.contact_check", json!({ "name": p["name"], "phone": p["phone"], "email": p["email"], "address": p["address"] })),
        StepSpec::new("landing", "site.fix_landing_links", json!({ "from": "audit", "enabled": s(p, "fixLanding") == "yes" })),
        StepSpec::new("brief", "site.links_brief", json!({ "links": "broken", "contact": "contact", "landing": "landing" })),
    ]
}

fn parse_speed(v: &Value) -> Result<Value, String> {
    parse_object(v, |o| obj(vec![("candidates", count(f(o, "candidates"), 1.0, 8.0, 5.0)), ("pageUrl", url(f(o, "pageUrl"))), ("repeat", one_of(f(o, "repeat"), YES_NO, "no"))]))
}

fn steps_speed(p: &Value) -> Vec<StepSpec> {
    vec![
        StepSpec::new("audit", "site.audit", json!({ "maxAgeDays": 30 })),
        StepSpec::new("speed", "site.speed_check", json!({ "from": "audit", "candidates": p["candidates"], "pageUrl": p["pageUrl"], "playbook": KEY_SPEED, "repeat": s(p, "repeat") == "yes" })),
        StepSpec::new("brief", "site.speed_brief", json!({ "from": "speed" })),
    ]
}

fn parse_local(v: &Value) -> Result<Value, String> {
    parse_object(v, |o| {
        obj(vec![
            ("name", line(f(o, "name"), 120, "")),
            ("type", one_of(f(o, "type"), BUSINESS_TYPES, "LocalBusiness")),
            ("street", line(f(o, "street"), 160, "")),
            ("locality", line(f(o, "locality"), 80, "")),
            ("region", line(f(o, "region"), 80, "")),
            ("postcode", line(f(o, "postcode"), 20, "")),
            ("country", line(f(o, "country"), 2, "")),
            ("phone", line(f(o, "phone"), 40, "")),
            ("email", line(f(o, "email"), 120, "")),
            ("website", url(f(o, "website"))),
            ("hours", line(f(o, "hours"), 200, "")),
            ("areas", phrases(f(o, "areas"), 5, 80)),
            ("confirmed", line(f(o, "confirmed"), 3, "")),
        ])
    })
}

fn steps_local(p: &Value) -> Vec<StepSpec> {
    let mut local = json!({});
    for k in ["name", "type", "street", "locality", "region", "postcode", "country", "phone", "email", "website", "hours", "areas"] {
        local[k] = p[k].clone();
    }
    vec![StepSpec::new("audit", "site.audit", json!({ "maxAgeDays": 14 })), StepSpec::new("local", "site.local_schema", local)]
}

fn parse_titles(v: &Value) -> Result<Value, String> {
    parse_object(v, |o| obj(vec![("pages", count(f(o, "pages"), 1.0, 20.0, 10.0)), ("landing", count(f(o, "landing"), 0.0, 10.0, 3.0)), ("fixLanding", one_of(f(o, "fixLanding"), YES_NO, "yes"))]))
}

fn steps_titles(p: &Value) -> Vec<StepSpec> {
    let pages = n(p, "pages");
    vec![
        StepSpec::new("audit", "site.audit", json!({ "maxAgeDays": 30 })),
        StepSpec::new("queries", "measure.page_queries", json!({ "from": "audit", "pages": pages as i64, "useSearch": true })),
        StepSpec::new("write", "site.write_titles", json!({ "from": "queries", "max": pages as i64 })),
        StepSpec::new("landing", "site.landing_titles", json!({ "max": p["landing"], "enabled": s(p, "fixLanding") == "yes" })),
    ]
}

const KEY_ISSUES: &str = "fix-what-the-site-check-found";

fn parse_issues(v: &Value) -> Result<Value, String> {
    parse_object(v, |o| {
        obj(vec![
            ("maxAgeDays", count(f(o, "maxAgeDays"), 0.0, 30.0, 7.0)),
            ("fresh", one_of(f(o, "fresh"), YES_NO, "no")),
            ("title", line(f(o, "title"), 120, "")),
            ("codes", phrases(f(o, "codes"), 12, 60)),
            ("pages", phrases(f(o, "pages"), 60, 300)),
            ("tasks", phrases(f(o, "tasks"), 6, 200)),
        ])
    })
}

fn steps_issues(p: &Value) -> Vec<StepSpec> {
    vec![
        StepSpec::new("audit", "site.audit", json!({ "maxAgeDays": p["maxAgeDays"], "fresh": s(p, "fresh") == "yes" })),
        StepSpec::new("brief", "site.issues_brief", json!({ "from": "audit", "title": p["title"], "codes": p["codes"], "pages": p["pages"], "tasks": p["tasks"] })),
    ]
}

pub static RECIPES: &[Recipe] = &[
    Recipe { key: KEY_LINKS, parse: parse_links, steps: steps_links, checklist: false },
    Recipe { key: KEY_SPEED, parse: parse_speed, steps: steps_speed, checklist: false },
    Recipe { key: "local-search-basics", parse: parse_local, steps: steps_local, checklist: false },
    Recipe { key: "rewrite-titles-for-searchers", parse: parse_titles, steps: steps_titles, checklist: false },
    Recipe { key: KEY_ISSUES, parse: parse_issues, steps: steps_issues, checklist: false },
];
