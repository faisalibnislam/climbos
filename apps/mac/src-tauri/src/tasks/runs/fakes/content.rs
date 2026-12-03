//! The content, insights, ads, experiments and copy fakes of packages/runs/src/testing.ts, over the world's keys
//! feedback, posts, social, timeZone, adAccounts, adCap, isOwner, adAlerts, pages, experiments, copying and copies.
//! Maps keyed by id are arrays of objects with their `id`.

use std::collections::HashSet;

use serde_json::{json, Map, Value};

use super::{FakeServices, FakeWorld, NOW_MS};
use crate::tasks::js::locale_compare;
use crate::tasks::runs::actions::content::{parse_ms, DAY_MS};
use crate::tasks::runs::schemas as sc;
use crate::tasks::runs::types::OnProgress;

/// fakeWorld()'s defaults for this area's keys (a seed's keys replace them).
pub fn defaults(d: &mut Map<String, Value>) {
    for (k, v) in [
        ("feedback", json!([])),
        ("posts", json!([])),
        ("social", json!(["linkedin", "facebook"])),
        ("timeZone", json!("America/Chicago")),
        ("adAccounts", json!([])),
        ("adCap", Value::Null),
        ("isOwner", json!(true)),
        ("adAlerts", json!({ "email": false, "push": true })),
        ("pages", json!([])),
        ("experiments", json!([])),
        ("copying", json!("ok")),
        ("copies", json!([])),
    ] {
        d.insert(k.into(), v);
    }
}

/// What the scenario transcript shows of this area's world after the run.
pub fn snapshot(w: &FakeWorld, out: &mut Map<String, Value>) {
    for k in ["posts", "pages", "experiments", "adCap", "adAlerts", "copies"] {
        out.insert(k.into(), w.get(k).clone());
    }
}

fn rating(f: &Value) -> Option<f64> {
    f.get("rating").and_then(Value::as_f64)
}

fn positive(f: &Value) -> bool {
    match rating(f) {
        Some(r) => r >= 4.0,
        None => f.get("sentiment").and_then(Value::as_f64).unwrap_or(0.0) >= 0.05,
    }
}

fn negative(f: &Value) -> bool {
    match rating(f) {
        Some(r) => r <= 2.0,
        None => f.get("sentiment").and_then(Value::as_f64).unwrap_or(0.0) <= -0.05,
    }
}

/// feedbackOf(q).
fn feedback_of(w: &FakeWorld, q: &Value) -> Vec<Value> {
    let ids = q.get("ids").and_then(Value::as_array);
    let days = q.get("days").and_then(Value::as_f64).filter(|d| *d != 0.0);
    let kind = sc::s(q, "kind");
    let mut out: Vec<Value> = w
        .list("feedback")
        .iter()
        .filter(|f| ids.is_none_or(|ids| ids.contains(&f["id"])))
        .filter(|f| days.is_none_or(|d| parse_ms(sc::s(f, "createdAt")).is_some_and(|t| t >= NOW_MS - d * DAY_MS)))
        .filter(|f| match kind {
            "positive" => positive(f),
            "negative" => negative(f),
            "reviews" => sc::s(f, "source") == "review",
            _ => true,
        })
        .cloned()
        .collect();
    out.sort_by(|a, b| locale_compare(sc::s(b, "createdAt"), sc::s(a, "createdAt")));
    out.truncate(q.get("limit").and_then(Value::as_f64).unwrap_or(0.0).max(0.0) as usize);
    out
}

fn find_mut<'a>(list: &'a mut [Value], id: &Value) -> Option<&'a mut Value> {
    list.iter_mut().find(|x| x["id"] == *id)
}

pub fn call(s: &FakeServices, area: &str, verb: &str, args: Vec<Value>, _progress: Option<OnProgress>) -> Result<Value, String> {
    let mut w = s.world();
    let a0 = args.first().cloned().unwrap_or(Value::Null);
    match (area, verb) {
        ("content", "channels") => Ok(json!(w.list("social").iter().map(|n| json!({ "network": n, "status": "connected" })).collect::<Vec<_>>())),
        ("content", "timeZone") => Ok(w.get("timeZone").clone()),
        ("content", "taken") => {
            let (from, to) = (a0.as_str().unwrap_or_default().to_string(), args.get(1).and_then(Value::as_str).unwrap_or_default().to_string());
            Ok(json!(w.list("posts").iter().filter_map(|p| p["scheduledAt"].as_str()).filter(|t| !t.is_empty() && *t >= from.as_str() && *t < to.as_str()).collect::<Vec<_>>()))
        }
        ("content", "create") => {
            let id = w.id();
            let mut post = a0.as_object().cloned().unwrap_or_default();
            post.insert("id".into(), json!(id));
            post.insert("status".into(), json!("draft"));
            post.insert("approvalId".into(), Value::Null);
            w.list_mut("posts").push(Value::Object(post));
            Ok(json!({ "id": id }))
        }
        ("content", "requestPublish") => {
            let approval = {
                let post = w.list("posts").iter().find(|p| p["id"] == a0).cloned().ok_or("Post not found.")?;
                if sc::arr(&post, "channels").is_empty() {
                    return Err("Pick at least one channel first.".into());
                }
                w.id()
            };
            let post = find_mut(w.list_mut("posts"), &a0).unwrap();
            post["status"] = json!("pending");
            post["approvalId"] = json!(approval);
            Ok(json!({ "approvalId": approval }))
        }
        ("insights", "stats") => {
            let all = w.list("feedback");
            let mut dates: Vec<&str> = all.iter().map(|f| sc::s(f, "createdAt")).collect();
            dates.sort();
            Ok(json!({
                "total": all.len(),
                "reviews": all.iter().filter(|f| sc::s(f, "source") == "review").count(),
                "positive": all.iter().filter(|f| positive(f)).count(),
                "negative": all.iter().filter(|f| negative(f)).count(),
                "latest": dates.last(),
            }))
        }
        ("insights", "feedback") => Ok(json!(feedback_of(&w, &a0))),
        ("insights", "analyse") => {
            // Themes: words of five or more letters that two or more complaints share.
            let all = feedback_of(&w, &json!({ "kind": "all", "limit": 5000 }));
            let recent = feedback_of(&w, &json!({ "kind": "all", "limit": 5000, "days": a0 }));
            let re = regex::Regex::new("[a-z]{5,}").unwrap();
            let mut words: Vec<(String, Vec<Value>)> = vec![];
            for f in &recent {
                let lower = sc::s(f, "text").to_lowercase();
                let mut seen = HashSet::new();
                for m in re.find_iter(&lower) {
                    let word = m.as_str().to_string();
                    if !seen.insert(word.clone()) {
                        continue;
                    }
                    match words.iter_mut().find(|(k, _)| *k == word) {
                        Some((_, fs)) => fs.push(f.clone()),
                        None => words.push((word, vec![f.clone()])),
                    }
                }
            }
            let mut themes: Vec<Value> = words
                .into_iter()
                .filter(|(_, fs)| fs.iter().filter(|f| negative(f)).count() >= 2)
                .map(|(key, fs)| {
                    let neg: Vec<&Value> = fs.iter().filter(|f| negative(f)).collect();
                    json!({
                        "key": key, "label": key, "count": fs.len(), "negative": neg.len(),
                        "share": fs.len() as f64 / recent.len().max(1) as f64, "sentiment": -0.5,
                        "quotes": neg.iter().map(|f| json!({ "id": f["id"], "text": sc::slice(sc::s(f, "text"), 120) })).collect::<Vec<_>>(),
                    })
                })
                .collect();
            themes.sort_by(|a, b| (sc::n(b, "negative") as i64).cmp(&(sc::n(a, "negative") as i64)).then_with(|| locale_compare(sc::s(a, "key"), sc::s(b, "key"))));
            Ok(json!({ "analysed": all.len(), "negative": recent.iter().filter(|f| negative(f)).count(), "themes": themes, "questions": [] }))
        }
        ("ads", "overview") => Ok(json!({ "accounts": w.get("adAccounts"), "cap": w.get("adCap"), "live": { "count": 0, "dailyMinor": {} }, "spendUnknown": null })),
        ("ads", "setCap") => {
            let previous = w.get("adCap").clone();
            let (minor, currency) = (a0.as_f64().unwrap_or(0.0), args.get(1).cloned().unwrap_or(Value::Null));
            let owner = w.get("isOwner") == &json!(true);
            if !owner && (!previous.is_object() || currency != previous["currency"] || minor > sc::n(&previous, "minor")) {
                return Err("Only the workspace owner can set or raise the monthly ad cap.".into());
            }
            *w.get_mut("adCap") = json!({ "minor": a0, "currency": currency });
            Ok(json!({ "previous": previous }))
        }
        ("ads", "alerts") => Ok(w.get("adAlerts").clone()),
        ("ads", "setAlerts") => {
            *w.get_mut("adAlerts") = json!({ "email": a0["email"], "push": a0["push"] });
            Ok(Value::Null)
        }
        ("experiments", "pages") => Ok(json!(w.list("pages").iter().map(|p| json!({ "id": p["id"], "slug": p["slug"], "title": p["title"], "status": p["status"], "views": p["views"], "responses": p["responses"], "offer": p["offer"] })).collect::<Vec<_>>())),
        ("experiments", "page") => Ok(w.list("pages").iter().find(|p| p["id"] == a0).cloned().unwrap_or(Value::Null)),
        ("experiments", "pagePrefix") => Ok(json!("/p/clinic")),
        ("experiments", "createPage") => {
            let base = sc::s(&a0, "slug").to_string();
            let mut slug = base.clone();
            let mut n = 2;
            while w.list("pages").iter().any(|x| sc::s(x, "slug") == slug) {
                slug = format!("{base}-{n}");
                n += 1;
            }
            let id = w.id();
            w.list_mut("pages").push(json!({
                "id": id, "slug": slug, "title": a0["title"], "status": "draft", "views": 0, "responses": 0, "offer": null, "data": a0["data"],
                "seoTitle": a0["seoTitle"], "seoDescription": a0["seoDescription"], "themeColor": a0["themeColor"], "approvalId": null,
            }));
            Ok(json!({ "id": id, "slug": slug }))
        }
        ("experiments", "requestPagePublish") => {
            let approval = w.id();
            find_mut(w.list_mut("pages"), &a0).ok_or("Cannot set properties of undefined (setting 'approvalId')")?["approvalId"] = json!(approval);
            Ok(json!({ "approvalId": approval }))
        }
        ("experiments", "createExperiment") => {
            let id = w.id();
            let mut e = a0.as_object().cloned().unwrap_or_default();
            e.insert("id".into(), json!(id));
            e.insert("approvalId".into(), Value::Null);
            w.list_mut("experiments").push(Value::Object(e));
            Ok(json!({ "id": id }))
        }
        ("experiments", "requestStart") => {
            let approval = w.id();
            find_mut(w.list_mut("experiments"), &a0).ok_or("Cannot set properties of undefined (setting 'approvalId')")?["approvalId"] = json!(approval);
            Ok(json!({ "approvalId": approval }))
        }
        ("copy", "write") => {
            w.list_mut("copies").push(a0.clone());
            match w.get("copying").as_str().unwrap_or("ok") {
                "credits" => return Ok(json!({ "ok": false, "reason": "Not enough credits reserved.", "credits": true })),
                "fail" => return Ok(json!({ "ok": false, "reason": "invented 50%" })),
                _ => {}
            }
            let kind = sc::s(&a0, "kind");
            let topic = sc::s(&a0, "topic");
            let body = match kind {
                "story" => "One of our customers told us what it was like to work with us.".to_string(),
                "review_reply" => format!("Thank you for your review. We read every word about {}.", topic.to_lowercase()),
                _ => format!("Here is a plain answer about {}, from the team at {}.", topic.strip_suffix('?').unwrap_or(topic), sc::s(&a0["sender"], "business")),
            };
            let title = if kind == "offer_headline" { format!("Now: {topic}") } else { sc::slice(&format!("About {topic}"), 80) };
            Ok(json!({ "ok": true, "copy": { "title": title, "body": body, "ai": true } }))
        }
        _ => Err(crate::tasks::runs::services::unknown(area, verb)),
    }
}

/// testing.ts `sender`: the fake business.
pub fn sender() -> Value {
    json!({ "business": "Bright Smile Agency", "offerings": "patient booking websites", "customers": "dental clinics", "website": "https://brightsmile.example" })
}
