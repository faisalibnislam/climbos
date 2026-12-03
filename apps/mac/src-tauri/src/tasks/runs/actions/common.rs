//! packages/runs/src/actions/common.ts: actions any module can use: a guided checklist (worked through on the run
//! screen, never run by the job) and a fix brief (exact instructions for a change on a site the owner controls, to
//! email to their web person).

use serde_json::{json, Map, Value};

use crate::api::BoxFuture;
use crate::tasks::runs::schemas::{self as sc, obj, plural};
use crate::tasks::runs::types::{ActionCtx, ActionDef, ActionResult, Estimate, NewItem, StepResult};

fn checklist_steps(v: Option<&Value>) -> Value {
    let empty = json!({});
    let steps: Vec<Value> = v
        .and_then(Value::as_array)
        .map(|a| a.as_slice())
        .unwrap_or(&[])
        .iter()
        .take(8)
        .map(|s| {
            let x = if s.is_object() { s } else { &empty };
            let href = x.get("href").and_then(Value::as_str).filter(|h| {
                let mut c = h.chars();
                c.next().is_some_and(|f| f.is_ascii_alphanumeric()) && c.all(|ch| ch.is_ascii_alphanumeric() || "/_?=&.-".contains(ch))
            });
            json!({ "text": sc::clean_text(x.get("text"), 300), "href": href })
        })
        .filter(|s| !sc::s(s, "text").is_empty())
        .collect();
    json!(steps)
}

fn checklist_parse(v: &Value) -> Result<Value, String> {
    sc::parse_object(v, |o| obj(vec![("steps", checklist_steps(o.get("steps")))]))
}

fn checklist_estimate(p: &Value) -> Estimate {
    Estimate::new(0.0, 0.0, 0.0, format!("Work through {}, with a link to where each one is done", plural(sc::arr(p, "steps").len() as f64, "step", "steps")))
}

fn checklist_run(p: Value, _ctx: ActionCtx) -> BoxFuture<StepResult> {
    Box::pin(async move {
        let n = sc::arr(&p, "steps").len() as f64;
        Ok(ActionResult::new(json!({ "steps": n as i64 }), format!("{} to work through.", plural(n, "step", "steps"))))
    })
}

/// The `brief` schema: a FixBrief with a title and at least one item, or null.
pub fn brief(v: Option<&Value>) -> Value {
    let empty = json!({});
    let b = match v {
        Some(x) if x.is_object() => x,
        _ => &empty,
    };
    let items: Vec<Value> = sc::arr(b, "items")
        .iter()
        .take(12)
        .map(|i| {
            let mut m = Map::new();
            m.insert("what".into(), json!(sc::clean_text(i.get("what"), 300)));
            m.insert("where".into(), json!(sc::clean_text(i.get("where"), 300)));
            m.insert("why".into(), json!(sc::clean_text(i.get("why"), 400)));
            if let Some(snippet) = i.get("snippet").and_then(Value::as_str).filter(|s| !sc::trim(s).is_empty()) {
                m.insert("snippet".into(), json!(sc::slice(snippet, 4000)));
            }
            if let Some(lang) = i.get("language").and_then(Value::as_str).filter(|l| (1..=20).contains(&l.len()) && l.chars().all(|c| c.is_ascii_alphanumeric() || c == '+' || c == '-')) {
                m.insert("language".into(), json!(lang));
            }
            Value::Object(m)
        })
        .filter(|i| !sc::s(i, "what").is_empty() && !sc::s(i, "where").is_empty())
        .collect();
    let title = sc::clean_text(b.get("title"), 120);
    if title.is_empty() || items.is_empty() {
        return Value::Null;
    }
    json!({ "title": title, "summary": sc::clean_text(b.get("summary"), 400), "items": items })
}

fn fix_brief_parse(v: &Value) -> Result<Value, String> {
    sc::parse_object(v, |o| obj(vec![("brief", brief(o.get("brief")))]))
}

fn fix_brief_estimate(p: &Value) -> Estimate {
    let text = if p["brief"].is_object() { format!("Write a fix brief with {} for your web person", plural(sc::arr(&p["brief"], "items").len() as f64, "change", "changes")) } else { "Write a fix brief for your web person".into() };
    Estimate::new(0.0, 0.0, 1.0, text)
}

fn fix_brief_run(p: Value, ctx: ActionCtx) -> BoxFuture<StepResult> {
    Box::pin(async move {
        let b = p["brief"].clone();
        if !b.is_object() {
            return Ok(ActionResult::new(json!({ "briefs": 0 }), "Nothing to put in a fix brief."));
        }
        let title = sc::s(&b, "title").to_string();
        ctx.record(NewItem::new("fix_brief", &ctx.run.id, &title)).await?;
        Ok(ActionResult::new(json!({ "briefs": 1 }), format!("Wrote a fix brief: {title}.")).briefs(vec![b]))
    })
}

pub static ACTIONS: &[ActionDef] = &[
    ActionDef { key: "guide.checklist", parse: checklist_parse, estimate: checklist_estimate, run: checklist_run },
    ActionDef { key: "site.fix_brief", parse: fix_brief_parse, estimate: fix_brief_estimate, run: fix_brief_run },
];
