//! packages/runs/src/testing-pages.ts: in-memory landing pages, website, feedback and store under the world's `pm`
//! key: { landing: [LandingPage], drafts: [{ id, pageId, previous }], approvals: [{ pageId, id }], refuse: { pageId:
//! reason }, audit, site: [SitePageElements], quotes, store, orders, ordersProblem, inspected }.

use serde_json::{json, Map, Value};

use super::{FakeServices, FakeWorld, NOW_MS};
use crate::tasks::runs::types::OnProgress;

pub fn defaults(d: &mut Map<String, Value>) {
    d.insert(
        "pm".into(),
        json!({ "landing": [], "drafts": [], "approvals": [], "refuse": {}, "audit": null, "site": [], "quotes": [], "store": null, "orders": [], "ordersProblem": null, "inspected": [] }),
    );
}

pub fn snapshot(w: &FakeWorld, out: &mut Map<String, Value>) {
    let pm = w.get("pm");
    let list = |k: &str| if pm[k].is_array() { pm[k].clone() } else { json!([]) };
    out.insert("pm".into(), json!({ "landing": list("landing"), "drafts": list("drafts"), "approvals": list("approvals"), "inspected": list("inspected") }));
}

fn list<'a>(pm: &'a mut Value, k: &str) -> &'a mut Vec<Value> {
    if !pm[k].is_array() {
        pm[k] = json!([]);
    }
    pm[k].as_array_mut().unwrap()
}

fn strs(v: &Value) -> Vec<String> {
    v.as_array().map(|a| a.iter().filter_map(|x| x.as_str().map(String::from)).collect()).unwrap_or_default()
}

pub fn call(s: &FakeServices, area: &str, verb: &str, args: Vec<Value>, _progress: Option<OnProgress>) -> Result<Value, String> {
    let mut w = s.world();
    let arg = |i: usize| args.get(i).cloned().unwrap_or(Value::Null);
    if !w.get("pm").is_object() {
        let mut d = Map::new();
        defaults(&mut d);
        w.data.insert("pm".into(), d["pm"].clone());
    }
    match (area, verb) {
        ("pages", "landing") => {
            let pm = w.get("pm");
            let landing = pm["landing"].as_array().cloned().unwrap_or_default();
            Ok(json!(strs(&arg(0)).iter().filter_map(|id| landing.iter().find(|p| p["id"] == json!(id)).cloned()).collect::<Vec<_>>()))
        }
        ("pages", "saveDraft") => {
            let page_id = arg(0);
            let data = arg(1);
            let at = w.get("pm")["landing"].as_array().and_then(|a| a.iter().position(|p| p["id"] == page_id));
            let Some(at) = at else { return Err("Page not found.".into()) };
            let draft_id = w.id9();
            let pm = w.get_mut("pm");
            let previous = pm["landing"][at]["data"].clone();
            list(pm, "drafts").push(json!({ "id": draft_id, "pageId": page_id, "previous": previous }));
            pm["landing"][at]["data"] = data;
            Ok(json!({ "draftId": draft_id }))
        }
        ("pages", "requestPublish") => {
            let page_id = arg(0);
            if let Some(reason) = w.get("pm")["refuse"].get(page_id.as_str().unwrap_or_default()).cloned() {
                return Ok(json!({ "ok": false, "reason": reason }));
            }
            let id = w.id9();
            list(w.get_mut("pm"), "approvals").push(json!({ "pageId": page_id, "id": id }));
            Ok(json!({ "ok": true, "approvalId": id }))
        }
        ("pages", "inspect") => {
            let urls = strs(&arg(0));
            let pm = w.get_mut("pm");
            let site = pm["site"].as_array().cloned().unwrap_or_default();
            let mut out = vec![];
            for u in urls {
                list(pm, "inspected").push(json!(u));
                out.push(site.iter().find(|p| p["url"] == json!(u)).cloned().unwrap_or_else(|| {
                    json!({ "url": u, "ok": false, "problem": "the page didn't answer", "title": null, "h1": null, "forms": [], "actions": [], "prices": [], "quotes": 0 })
                }));
            }
            Ok(json!(out))
        }
        ("pages", "quotes") => {
            let ids = strs(&arg(0));
            let quotes = w.get("pm")["quotes"].as_array().cloned().unwrap_or_default();
            Ok(json!(quotes.into_iter().filter(|q| q["id"].as_str().is_some_and(|id| ids.iter().any(|x| x == id))).collect::<Vec<_>>()))
        }
        ("commerce", "store") => Ok(w.get("pm")["store"].clone()),
        ("commerce", "orders") => {
            let pm = w.get("pm");
            if pm["store"].is_null() {
                return Ok(json!({ "ok": false, "reason": "No store is connected." }));
            }
            if let Some(p) = pm["ordersProblem"].as_str() {
                return Ok(json!({ "ok": false, "reason": p }));
            }
            let since = NOW_MS - arg(0).as_f64().unwrap_or(0.0) * 86_400_000.0;
            let orders: Vec<Value> = pm["orders"]
                .as_array()
                .map(|a| a.iter().filter(|o| crate::tasks::runs::actions::money::parse_date_ms(o["createdAt"].as_str().unwrap_or_default()) >= since).cloned().collect())
                .unwrap_or_default();
            Ok(json!({ "ok": true, "orders": orders, "partial": false }))
        }
        _ => Err(crate::tasks::runs::services::unknown(area, verb)),
    }
}
