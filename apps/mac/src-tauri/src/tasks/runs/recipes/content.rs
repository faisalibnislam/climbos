//! packages/runs/src/recipes/content.ts: "Plan a steady rhythm of helpful posts" and "Turn happy customer stories into
//! posts": each recipe's params schema and steps.

use serde_json::{json, Map, Value};

use crate::tasks::runs::actions::content::{CONTENT_BLOGS, CONTENT_POSTS, CONTENT_STORIES, CONTENT_WEEKS, SOCIAL_NETWORKS, WEEKDAYS};
use crate::tasks::runs::actions::insights::NAMINGS;
use crate::tasks::runs::schemas::{self as sc, clean_text, count, day, flag, ids, is_uuid, obj, one_of, parse_object, phrases, url};
use crate::tasks::runs::types::{Recipe, StepSpec};

/// POST_NETWORKS: Instagram needs an image on every post, which a run can't add, so it's left out.
fn post_network(n: &str) -> bool {
    n != "instagram" && SOCIAL_NETWORKS.contains(&n)
}

/// The recipes' channel list: a network or a list of them, distinct, in order.
pub fn channel_list(v: Option<&Value>) -> Value {
    let raw: Vec<Value> = match v {
        Some(Value::Array(a)) => a.clone(),
        Some(s @ Value::String(_)) => vec![s.clone()],
        _ => vec![],
    };
    let mut out: Vec<String> = vec![];
    for c in &raw {
        if let Some(s) = c.as_str().filter(|s| post_network(s)) {
            if !out.iter().any(|x| x == s) {
                out.push(s.into());
            }
        }
    }
    json!(out)
}

/// feedbackRows: feedback kept in a plan for the owner to pick from.
pub fn feedback_rows(v: Option<&Value>) -> Value {
    let empty = Map::new();
    let rows: Vec<Value> = v
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .map(|r| r.as_object().unwrap_or(&empty))
        .filter(|r| r.get("id").is_some_and(is_uuid) && r.get("text").and_then(Value::as_str).is_some_and(|t| !sc::trim(t).is_empty()))
        .take(25)
        .map(|r| {
            let source = clean_text(r.get("source"), 20);
            let author = clean_text(r.get("author"), 120);
            json!({
                "id": r["id"].as_str().unwrap_or_default().to_lowercase(),
                "source": if source.is_empty() { "review".to_string() } else { source },
                "author": if author.is_empty() { Value::Null } else { json!(author) },
                "rating": r.get("rating").and_then(Value::as_f64).filter(|x| (0.0..=5.0).contains(x)).map(sc::num).unwrap_or(Value::Null),
                "text": sc::slice(r["text"].as_str().unwrap_or_default(), 1000),
                "createdAt": r.get("createdAt").and_then(Value::as_str).map(|s| sc::slice(s, 30)).unwrap_or_default(),
                "sentiment": r.get("sentiment").and_then(Value::as_f64).map(|x| sc::num(x.clamp(-1.0, 1.0))).unwrap_or(Value::Null),
            })
        })
        .collect();
    json!(rows)
}

fn steady_parse(v: &Value) -> Result<Value, String> {
    parse_object(v, |o| {
        obj(vec![
            ("themes", phrases(o.get("themes"), 8, 120)),
            ("posts", count(o.get("posts"), 0.0, CONTENT_POSTS, 4.0)),
            ("blogs", count(o.get("blogs"), 0.0, CONTENT_BLOGS, 0.0)),
            ("weeks", count(o.get("weeks"), 1.0, CONTENT_WEEKS, 4.0)),
            ("channels", channel_list(o.get("channels"))),
            ("link", url(o.get("link"))),
            ("weekday", one_of(o.get("weekday"), &WEEKDAYS, "tue")),
            ("hour", count(o.get("hour"), 6.0, 21.0, 10.0)),
            ("startOn", day(o.get("startOn"))),
            ("useQuestions", flag(o.get("useQuestions"), true)),
            ("continueAfterPlanned", flag(o.get("continueAfterPlanned"), false)),
        ])
    })
}

fn steady_steps(p: &Value) -> Vec<StepSpec> {
    vec![
        StepSpec::new(
            "plan",
            "content.plan",
            json!({ "themes": p["themes"], "posts": p["posts"], "blogs": p["blogs"], "weeks": p["weeks"], "weekday": p["weekday"], "hour": p["hour"], "startOn": p["startOn"], "useQuestions": p["useQuestions"], "continueAfterPlanned": p["continueAfterPlanned"] }),
        ),
        StepSpec::new("draft", "content.draft", json!({ "from": "plan", "channels": p["channels"], "link": p["link"], "max": sc::num(sc::n(p, "posts") + sc::n(p, "blogs")) })),
        StepSpec::new("approve", "content.request_publish", json!({ "from": "draft", "expected": p["posts"] })),
    ]
}

fn stories_parse(v: &Value) -> Result<Value, String> {
    parse_object(v, |o| {
        obj(vec![
            ("candidates", feedback_rows(o.get("candidates"))),
            ("picks", ids(o.get("picks"), CONTENT_STORIES)),
            ("permission", json!(if o.get("permission") == Some(&json!("yes")) { "yes" } else { "" })),
            ("naming", one_of(o.get("naming"), &NAMINGS, "first_name")),
            ("channels", channel_list(o.get("channels"))),
            ("link", url(o.get("link"))),
            ("weekday", one_of(o.get("weekday"), &WEEKDAYS, "thu")),
            ("hour", count(o.get("hour"), 6.0, 21.0, 11.0)),
        ])
    })
}

fn stories_steps(p: &Value) -> Vec<StepSpec> {
    let candidates = sc::arr(p, "candidates");
    let picked: Vec<Value> = sc::arr(p, "picks").iter().filter(|id| candidates.iter().any(|c| c["id"] == **id)).cloned().collect();
    let n = picked.len();
    vec![
        StepSpec::new("stories", "insights.stories", json!({ "ids": picked, "naming": p["naming"], "permission": p["permission"], "weekday": p["weekday"], "hour": p["hour"] })),
        StepSpec::new("draft", "content.draft", json!({ "from": "stories", "channels": p["channels"], "link": p["link"], "max": n })),
        StepSpec::new("approve", "content.request_publish", json!({ "from": "draft", "expected": n })),
        StepSpec::new("testimonials", "insights.testimonials", json!({ "from": "stories" })),
    ]
}

pub static RECIPES: &[Recipe] = &[
    Recipe { key: "plan-steady-helpful-content", parse: steady_parse, steps: steady_steps, checklist: false },
    Recipe { key: "share-customer-stories", parse: stories_parse, steps: stories_steps, checklist: false },
];
