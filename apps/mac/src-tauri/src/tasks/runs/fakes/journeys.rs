//! The journeys part of the in-memory workspace (packages/runs/src/testing.ts): journeys, who an audience matches and
//! why each person can't get emails (journey_audience_rows() with @climbos/messaging's eligibility), and the journey
//! email writer. Contacts, deals and imports are the shared keys fakes/leads.rs keeps (TypeScript FakeContact,
//! DealSummary and import JSON).

use std::collections::HashSet;

use serde_json::{json, Map, Value};

use super::{FakeServices, FakeWorld};
use crate::tasks::messaging::{eligibility, Contact};
use crate::tasks::runs::schemas as sc;
use crate::tasks::runs::types::OnProgress;

/// testing.ts RUN_ID: the run the fakes say added people.
const RUN_ID: &str = "00000000-0000-4000-8000-00000000ffff";

/// fakeWorld()'s defaults for this area's keys (a seed's keys replace them).
pub fn defaults(d: &mut Map<String, Value>) {
    for k in ["journeys", "suppressions", "complaints", "lapsed", "journeyDrafts"] {
        d.insert(k.into(), json!([]));
    }
    d.insert("storeAt".into(), Value::Null);
    d.insert("postalAddress".into(), json!("1 Congress Ave, Austin TX"));
}

/// What the scenario transcript shows of this area's world after the run.
pub fn snapshot(w: &FakeWorld, out: &mut Map<String, Value>) {
    out.insert("journeys".into(), json!(w.list("journeys")));
    out.insert("journeyDrafts".into(), json!(w.list("journeyDrafts")));
}

fn strings(w: &FakeWorld, key: &str) -> HashSet<String> {
    w.list(key).iter().filter_map(|x| x.as_str().map(String::from)).collect()
}

struct Row {
    contact: Value,
    blocked: Option<String>,
    excluded: Option<&'static str>,
}

/// audienceRows(): who an audience matches and why each can't get emails.
fn audience_rows(w: &FakeWorld, spec: &Value) -> Vec<Row> {
    let deals = w.list("deals");
    let within_days = spec.get("withinDays").and_then(Value::as_f64);
    let within = |days: Option<f64>| within_days.is_none_or(|w| days.unwrap_or(0.0) <= w);
    let emails: HashSet<String> = sc::strings(spec.get("emails")).iter().map(|e| e.to_lowercase()).collect();
    let sources = sc::strings(spec.get("sources"));
    let has = |s: &str| sources.iter().any(|x| x == s);
    let lapsed = strings(w, "lapsed");
    let suppressions = strings(w, "suppressions");
    let complaints = strings(w, "complaints");
    let deal_of = |c: &str, stages: &[&str]| deals.iter().any(|d| sc::opt(d, "contactId") == Some(c) && stages.contains(&sc::s(d, "stage")));
    w.list("contacts")
        .iter()
        .filter(|c| {
            let id = sc::s(c, "id");
            let e = sc::opt(c, "email").unwrap_or_default().to_lowercase();
            if !e.is_empty() && emails.contains(&e) {
                return true;
            }
            let added = c.get("addedDaysAgo").and_then(Value::as_f64);
            if has("all") && within(added) {
                return true;
            }
            if has("customers") && ((sc::opt(c, "consent") == Some("customer") && within(added)) || deal_of(id, &["won"])) {
                return true;
            }
            let src = sc::opt(c, "source");
            if has("enquiries") && (((src == Some("livoform") || src == Some("landing_page")) && within(added)) || deal_of(id, &["lead", "qualified"])) {
                return true;
            }
            has("lapsed") && !e.is_empty() && lapsed.contains(&e)
        })
        .map(|c| {
            let id = sc::s(c, "id").to_string();
            let email = sc::opt(c, "email").map(String::from);
            let contact = Contact {
                id: id.clone(),
                email: email.clone(),
                phone: None,
                first_name: sc::opt(c, "firstName").map(String::from),
                consent: sc::opt(c, "consent").unwrap_or("none").into(),
                kind: sc::opt(c, "kind").unwrap_or("business").into(),
                country: None,
                unsubscribed: sc::b(c, "unsubscribed"),
                marketing_channels: c.get("marketingChannels").and_then(Value::as_array).map(|a| a.iter().filter_map(|x| x.as_str().map(String::from)).collect()),
            };
            let suppressed = email.as_ref().is_some_and(|e| suppressions.contains(&e.to_lowercase()));
            let blocked = eligibility(&contact, "email", suppressed, false).err();
            let excluded = if spec.get("excludeComplaints") == Some(&json!(true)) && complaints.contains(&id) {
                Some("complaint")
            } else if spec.get("excludeBooked") == Some(&json!(true)) && deal_of(&id, &["booked"]) {
                Some("booked")
            } else {
                None
            };
            Row { contact: c.clone(), blocked, excluded }
        })
        .collect()
}

fn people_of(w: &FakeWorld, journey: &str) -> Option<Vec<String>> {
    w.list("journeys").iter().find(|j| sc::s(j, "id") == journey).map(|j| sc::arr(j, "people").iter().map(|p| sc::s(p, "contactId").to_string()).collect())
}

/// Counted reasons, most common first (stable for ties).
fn counted(reasons: Vec<String>) -> Vec<Value> {
    let mut list: Vec<(String, usize)> = vec![];
    for r in reasons {
        match list.iter_mut().find(|(x, _)| *x == r) {
            Some(e) => e.1 += 1,
            None => list.push((r, 1)),
        }
    }
    list.sort_by_key(|x| std::cmp::Reverse(x.1));
    list.into_iter().map(|(reason, count)| json!({ "reason": reason, "count": count })).collect()
}

/// countAudience().
pub fn count_audience(w: &FakeWorld, spec: &Value, journey: Option<&str>) -> Value {
    let rows = audience_rows(w, spec);
    let inside = journey.and_then(|j| people_of(w, j)).unwrap_or_default();
    let fresh: Vec<&Row> = rows.iter().filter(|r| !inside.iter().any(|x| x == sc::s(&r.contact, "id"))).collect();
    let blocked = counted(fresh.iter().filter(|r| r.excluded.is_none()).filter_map(|r| r.blocked.clone()).collect());
    let store = match w.get("storeAt").as_str() {
        Some(at) if !at.is_empty() => json!({ "at": at, "lapsed": w.list("lapsed").len() }),
        _ => Value::Null,
    };
    json!({
        "matched": rows.len(),
        "eligible": fresh.iter().filter(|r| r.excluded.is_none() && r.blocked.is_none()).count(),
        "already": rows.len() - fresh.len(),
        "complaints": fresh.iter().filter(|r| r.excluded == Some("complaint")).count(),
        "booked": fresh.iter().filter(|r| r.excluded == Some("booked")).count(),
        "blocked": blocked,
        "store": store,
    })
}

fn journey_mut<'a>(w: &'a mut FakeWorld, id: &str) -> Result<&'a mut Value, String> {
    w.list_mut("journeys").iter_mut().find(|j| sc::s(j, "id") == id).ok_or_else(|| "Journey not found.".to_string())
}

/// drafts.journeyEmail: the writer's fake (the template with one line added; `drafting` fail or credits).
pub fn journey_email(w: &mut FakeWorld, input: Value) -> Value {
    w.list_mut("journeyDrafts").push(input.clone());
    match w.get("drafting").as_str().unwrap_or("ok") {
        "credits" => json!({ "ok": false, "reason": "Not enough credits reserved.", "credits": true }),
        "fail" => json!({ "ok": false, "reason": "writes a link" }),
        _ => {
            let t = &input["template"];
            json!({ "ok": true, "draft": { "subject": sc::slice(sc::s(t, "subject"), 90), "body": sc::s(t, "body").replacen("Hi {{firstName}},", "Hi {{firstName}},\n\nA note from all of us.", 1), "ai": true } })
        }
    }
}

/// leads.importBatch's fake (testing.ts), here so the journeys scenarios with a file run on their own; the leads
/// fakes keep the same one.
pub fn import_batch(w: &mut FakeWorld, batch: &str) -> Result<Value, String> {
    let pos = w.list("imports").iter().position(|b| sc::s(b, "id") == batch).ok_or("This import has already run or was removed.")?;
    let b = w.list_mut("imports").remove(pos);
    let mut company_ids = vec![];
    let mut by_name: Vec<(String, String)> = vec![];
    for c in sc::arr(&b, "companies") {
        let id = w.id();
        let domain = c.get("domain").cloned().unwrap_or(Value::Null);
        let website = domain.as_str().map(|d| json!(format!("https://{d}"))).unwrap_or(Value::Null);
        w.list_mut("companies").push(json!({ "id": id, "name": c["name"], "domain": domain, "website": website, "category": null, "city": null, "fitScore": null, "enriched": false }));
        company_ids.push(id.clone());
        by_name.push((sc::s(c, "name").to_string(), id));
    }
    let mut contacts = vec![];
    for p in sc::arr(&b, "contacts") {
        let id = w.id();
        let email = sc::s(p, "email").to_string();
        let company_id = sc::opt(p, "company").and_then(|n| by_name.iter().rev().find(|(x, _)| x == n).map(|(_, id)| json!(id))).unwrap_or(Value::Null);
        let mut c = json!({ "id": id, "email": email, "firstName": email.split('@').next().unwrap_or_default(), "role": null, "companyId": company_id });
        for k in ["consent", "kind"] {
            if let Some(v) = sc::opt(p, k).filter(|v| !v.is_empty()) {
                c[k] = json!(v);
            }
        }
        c["source"] = json!("csv");
        w.list_mut("contacts").push(c);
        contacts.push(json!({ "id": id, "email": email, "companyId": company_id }));
    }
    let import_id = w.id();
    Ok(json!({ "importId": import_id, "added": contacts.len(), "skipped": 0, "companyIds": company_ids, "contacts": contacts }))
}

/// Calls this area answers that other areas' fakes will also answer once merged (drafts.journeyEmail,
/// leads.importBatch, sender): Some when it's one of them.
pub fn shared(s: &FakeServices, method: &str, args: &[Value]) -> Option<Result<Value, String>> {
    let mut w = s.world();
    match method {
        "drafts.journeyEmail" => Some(Ok(journey_email(&mut w, args.first().cloned().unwrap_or(Value::Null)))),
        "leads.importBatch" => Some(import_batch(&mut w, args.first().and_then(Value::as_str).unwrap_or_default())),
        "sender" => Some(Ok(json!({ "business": "Bright Smile Agency", "offerings": "patient booking websites", "customers": "dental clinics", "website": "https://brightsmile.example" }))),
        _ => None,
    }
}

pub fn call(s: &FakeServices, area: &str, verb: &str, args: Vec<Value>, _progress: Option<OnProgress>) -> Result<Value, String> {
    let arg = |i: usize| args.get(i).cloned().unwrap_or(Value::Null);
    let mut w = s.world();
    match verb {
        "sender" => Ok(json!({ "business": "Bright Smile Agency", "postalAddress": w.get("postalAddress"), "timezone": "America/Chicago" })),
        "create" => {
            let input = arg(0);
            let id = w.id();
            w.list_mut("journeys").push(json!({
                "id": id,
                "name": input["name"],
                "kind": input["kind"],
                "linkUrl": input["linkUrl"],
                "postalAddress": input["postalAddress"],
                "stopWhenBooked": input["stopWhenBooked"],
                "steps": input["steps"],
                "status": "draft",
                "approvalId": null,
                "people": [],
            }));
            Ok(json!({ "id": id }))
        }
        "madeBefore" => {
            // The fake keeps no run history: the newest journey with the playbook's own default name.
            let name = match arg(0).as_str().unwrap_or_default() {
                "welcome-new-customers" => "Welcome new customers",
                "ask-for-reviews-after-visit" => "Ask for a review",
                "follow-up-unbooked-enquiries" => "Follow up enquiries",
                _ => return Ok(Value::Null),
            };
            Ok(w.list("journeys")
                .iter()
                .rev()
                .find(|j| sc::s(j, "name") == name)
                .map(|j| json!({ "id": j["id"], "name": j["name"], "status": j["status"], "waiting": !j["approvalId"].is_null() && j["status"] == "draft" }))
                .unwrap_or(Value::Null))
        }
        "audience" => {
            let j = arg(1);
            Ok(count_audience(&w, &arg(0), j.as_str()))
        }
        "enroll" => {
            let (jid, spec, starts) = (arg(0).as_str().unwrap_or_default().to_string(), arg(1), arg(2));
            journey_mut(&mut w, &jid)?;
            let rows = audience_rows(&w, &spec);
            let inside = people_of(&w, &jid).unwrap_or_default();
            let (mut added, mut already, mut excluded) = (0, 0, 0);
            let mut reasons = vec![];
            let mut people = vec![];
            for r in &rows {
                let id = sc::s(&r.contact, "id").to_string();
                if inside.contains(&id) || people.iter().any(|p: &Value| sc::s(p, "contactId") == id) {
                    already += 1;
                } else if r.excluded.is_some() {
                    excluded += 1;
                } else if let Some(b) = &r.blocked {
                    reasons.push(b.clone());
                } else {
                    let email = sc::opt(&r.contact, "email").map(|e| e.to_lowercase());
                    let start = email.and_then(|e| starts.get(&e).and_then(Value::as_str).filter(|s| !s.is_empty()).map(String::from));
                    people.push(json!({ "contactId": id, "startsOn": start, "runId": RUN_ID }));
                    added += 1;
                }
            }
            let list = counted(reasons);
            let blocked: f64 = list.iter().map(|b| sc::n(b, "count")).sum();
            let j = journey_mut(&mut w, &jid)?;
            if let Some(p) = j["people"].as_array_mut() {
                p.extend(people);
            }
            Ok(json!({ "matched": rows.len(), "added": added, "already": already, "excluded": excluded, "blocked": sc::num(blocked), "reasons": list }))
        }
        "requestActivation" => {
            let jid = arg(0).as_str().unwrap_or_default().to_string();
            if journey_mut(&mut w, &jid)?["postalAddress"].as_str().is_none_or(str::is_empty) {
                return Err("Add your postal address: every marketing email has to show it.".into());
            }
            let id = w.id();
            journey_mut(&mut w, &jid)?["approvalId"] = json!(id);
            Ok(json!({ "approvalId": id }))
        }
        "fileEmails" => {
            let batch = arg(0);
            let b = w.list("imports").iter().find(|b| b["id"] == batch).cloned();
            Ok(json!(b.map(|b| sc::arr(&b, "contacts").iter().map(|c| sc::s(c, "email").to_lowercase()).collect::<Vec<_>>()).unwrap_or_default()))
        }
        _ => Err(crate::tasks::runs::services::unknown(area, verb)),
    }
}
