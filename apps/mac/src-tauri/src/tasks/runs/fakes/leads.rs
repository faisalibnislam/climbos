//! testing.ts's leads, pipeline, outreach, partners, drafts and sender fakes over the world's JSON (fakeWorld's
//! field names, TypeScript shapes: other areas read `companies`, `contacts` and `deals`):
//! - companies, contacts, deals: arrays of FakeCompany, FakeContact and DealSummary objects;
//! - lists: `{ id, name, members }`; batches: `{ id, name, items, steps, messages: { itemId: … }, approvalId }`;
//!   partners: `{ id, name }`; links: `{ id, partnerId, code, url }`; imports: `{ id, companies, contacts }`;
//! - mailbox, drafting ("ok" | "fail" | "credits"), drafts (DraftInputs), enriched (ids);
//! - search: Find's answers: `search: "none"` finds nothing, `searchResults: { "<category>|<place>": [company…] }`
//!   (each through testing.ts company()), else three made-up businesses per search as fakeWorld does.

use serde_json::{json, Map, Value};

use super::{FakeServices, FakeWorld};
use crate::tasks::runs::schemas::{self as sc};
use crate::tasks::runs::types::OnProgress;

/// fakeWorld()'s defaults for this area's keys (a seed's keys replace them).
pub fn defaults(d: &mut Map<String, Value>) {
    for k in ["companies", "contacts", "lists", "deals", "batches", "partners", "links", "imports", "drafts", "enriched"] {
        d.insert(k.into(), json!([]));
    }
    d.insert("mailbox".into(), json!({ "provider": "gmail", "status": "connected", "address": "owner@clinic.example" }));
    d.insert("drafting".into(), json!("ok"));
}

/// What the scenario transcript shows of this area's world after the run.
pub fn snapshot(w: &FakeWorld, out: &mut Map<String, Value>) {
    for k in ["companies", "contacts", "deals", "lists", "batches", "partners", "links", "enriched", "drafts"] {
        out.insert(k.into(), w.get(k).clone());
    }
}

/// testing.ts company(name, over): a business as Find returns it.
pub fn company(name: &str, over: &Value) -> Value {
    let domain = match over.get("domain") {
        Some(d) if !d.is_null() => d.clone(),
        _ => json!(format!("{}.example", name.to_lowercase().chars().filter(|c| c.is_ascii_lowercase() || c.is_ascii_digit()).collect::<String>())),
    };
    let d = domain.as_str().unwrap_or_default().to_string();
    let mut c = json!({
        "name": name, "website": format!("https://{d}"), "domain": domain, "phone": "+1 512 555 0100", "email": format!("info@{d}"),
        "address": null, "city": "Austin", "postcode": null, "country": "US", "lat": null, "lon": null, "category": "dentist",
        "source": { "kind": "openstreetmap", "id": name, "url": "https://www.openstreetmap.org/" },
    });
    if let Some(o) = over.as_object() {
        for (k, v) in o {
            c[k] = v.clone();
        }
    }
    c
}

fn search(w: &FakeWorld, category: &str, place: &str) -> Vec<Value> {
    if w.get("search") == &json!("none") {
        return vec![];
    }
    if let Some(list) = w.get("searchResults").get(format!("{category}|{place}")).and_then(Value::as_array) {
        return list.iter().map(|x| company(sc::s(x, "name"), x)).collect();
    }
    (1..=3).map(|i| company(&format!("{category} {place} {i}"), &json!({ "category": category, "city": place }))).collect()
}

fn find<'a>(list: &'a [Value], id: &str) -> Option<&'a Value> {
    list.iter().find(|x| sc::s(x, "id") == id)
}

fn find_mut<'a>(list: &'a mut [Value], id: &str) -> Option<&'a mut Value> {
    list.iter_mut().find(|x| sc::s(x, "id") == id)
}

fn find_company(w: &FakeWorld, domain: Option<&str>, name: &str) -> Option<Value> {
    w.list("companies").iter().find(|c| (domain.is_some_and(|d| !d.is_empty()) && c.get("domain").and_then(Value::as_str) == domain) || sc::s(c, "name").to_lowercase() == name.to_lowercase()).cloned()
}

fn arg(args: &[Value], i: usize) -> Value {
    args.get(i).cloned().unwrap_or(Value::Null)
}

fn with_email(w: &FakeWorld, company_id: &str) -> usize {
    w.list("contacts").iter().filter(|p| sc::s(p, "companyId") == company_id && p.get("email").and_then(Value::as_str).is_some_and(|e| !e.is_empty())).count()
}

pub fn call(s: &FakeServices, area: &str, verb: &str, args: Vec<Value>, progress: Option<OnProgress>) -> Result<Value, String> {
    let mut events: Vec<Value> = vec![];
    let out = {
        let mut w = s.world();
        answer(&mut w, area, verb, &args, &mut events)
    };
    if let Some(p) = progress {
        for e in events {
            p(e);
        }
    }
    out
}

fn answer(w: &mut FakeWorld, area: &str, verb: &str, args: &[Value], events: &mut Vec<Value>) -> Result<Value, String> {
    let a0 = arg(args, 0);
    Ok(match (area, verb) {
        ("sender", "") => json!({ "business": "Bright Smile Agency", "offerings": "patient booking websites", "customers": "dental clinics", "website": "https://brightsmile.example" }),
        ("leads", "scoreProfile") => json!({ "categories": [], "locations": [], "tech": [] }),
        ("leads", "search") => {
            let (category, place) = (sc::s(&a0, "category").to_string(), sc::s(&a0, "place").to_string());
            w.log.push(format!("search:{category}@{place}"));
            let mut found = search(w, &category, &place);
            found.truncate(a0.get("limit").and_then(Value::as_f64).unwrap_or(0.0).max(0.0) as usize);
            json!({ "companies": found })
        }
        ("leads", "existing") => json!(a0.as_array().map(Vec::as_slice).unwrap_or(&[]).iter().map(|c| find_company(w, sc::opt(c, "domain"), sc::s(c, "name")).is_some()).collect::<Vec<_>>()),
        ("leads", "addCompanies") => {
            let mut out = vec![];
            for r in a0.as_array().cloned().unwrap_or_default() {
                if let Some(f) = find_company(w, sc::opt(&r, "domain"), sc::s(&r, "name")) {
                    out.push(json!({ "id": f["id"], "created": false }));
                    continue;
                }
                let id = w.id();
                let c = json!({ "id": id, "name": r["name"], "domain": r.get("domain").cloned().unwrap_or(Value::Null), "website": r.get("website").cloned().unwrap_or(Value::Null), "category": r.get("category").cloned().unwrap_or(Value::Null), "city": r.get("city").cloned().unwrap_or(Value::Null), "fitScore": null, "enriched": false, "createdByRun": true });
                w.list_mut("companies").push(c);
                out.push(json!({ "id": id, "created": true }));
            }
            json!(out)
        }
        ("leads", "list") => {
            let name = a0.as_str().unwrap_or_default().to_string();
            if let Some(l) = w.list("lists").iter().find(|l| sc::s(l, "name") == name) {
                json!({ "id": l["id"], "created": false })
            } else {
                let id = w.id();
                w.list_mut("lists").push(json!({ "id": id, "name": name, "members": [] }));
                json!({ "id": id, "created": true })
            }
        }
        ("leads", "addToList") => {
            let list_id = a0.as_str().unwrap_or_default().to_string();
            let ids = sc::strings(args.get(1));
            let lists = w.list_mut("lists");
            let l = find_mut(lists, &list_id).ok_or("Cannot read properties of undefined (reading 'members')")?;
            let mut members = sc::strings(l.get("members"));
            let added: Vec<String> = ids.iter().filter(|id| !members.contains(id)).cloned().collect();
            for id in &added {
                if !members.contains(id) {
                    members.push(id.clone());
                }
            }
            l["members"] = json!(members);
            json!(added)
        }
        ("leads", "enrich") => {
            let ids = sc::strings(Some(&a0));
            let total = ids.len();
            for (i, id) in ids.iter().enumerate() {
                let found = find(w.list("companies"), id).cloned();
                if let Some(c) = found {
                    if let Some(c) = find_mut(w.list_mut("companies"), id) {
                        c["enriched"] = json!(true);
                    }
                    if !w.list("contacts").iter().any(|p| sc::s(p, "companyId") == id) {
                        let pid = w.id();
                        let domain = c.get("domain").and_then(Value::as_str).filter(|d| !d.is_empty()).unwrap_or("example.com").to_string();
                        w.list_mut("contacts").push(json!({ "id": pid, "email": format!("ann@{domain}"), "firstName": "Ann", "role": "Owner", "companyId": id }));
                    }
                }
                w.list_mut("enriched").push(json!(id));
                events.push(json!([i + 1, total]));
            }
            json!({ "done": total, "failed": 0, "skipped": 0 })
        }
        ("leads", "rescore") => {
            for id in sc::strings(Some(&a0)) {
                if let Some(c) = find_mut(w.list_mut("companies"), &id) {
                    let n = sc::len16(sc::s(c, "name"));
                    c["fitScore"] = json!(50 + (n % 40));
                }
            }
            Value::Null
        }
        ("leads", "companies") => {
            let mut out = vec![];
            for id in sc::strings(Some(&a0)) {
                if let Some(c) = find(w.list("companies"), &id) {
                    out.push(json!({
                        "id": c["id"], "name": c["name"], "website": c.get("website").cloned().unwrap_or(Value::Null), "domain": c.get("domain").cloned().unwrap_or(Value::Null),
                        "category": c.get("category").cloned().unwrap_or(Value::Null), "city": c.get("city").cloned().unwrap_or(Value::Null), "fitScore": c.get("fitScore").cloned().unwrap_or(Value::Null),
                        "intentScore": c.get("intentScore").cloned().unwrap_or(Value::Null), "enriched": sc::b(c, "enriched"),
                        "hasDetails": c.get("website").and_then(Value::as_str).is_some_and(|x| !x.is_empty()), "contactsWithEmail": with_email(w, &id),
                    }));
                }
            }
            json!(out)
        }
        ("leads", "importBatch") => {
            let batch = a0.as_str().unwrap_or_default().to_string();
            let Some(pos) = w.list("imports").iter().position(|i| sc::s(i, "id") == batch) else { return Err("This import has already run or was removed.".into()) };
            let b = w.list_mut("imports").remove(pos);
            let mut company_ids = vec![];
            let mut by_name: Vec<(String, String)> = vec![];
            for c in sc::arr(&b, "companies") {
                let id = w.id();
                let domain = c.get("domain").cloned().unwrap_or(Value::Null);
                let website = domain.as_str().filter(|d| !d.is_empty()).map(|d| json!(format!("https://{d}"))).unwrap_or(Value::Null);
                w.list_mut("companies").push(json!({ "id": id, "name": c["name"], "domain": domain, "website": website, "category": null, "city": null, "fitScore": null, "enriched": false }));
                company_ids.push(json!(id));
                let name = sc::s(c, "name").to_string();
                by_name.retain(|(n, _)| *n != name);
                by_name.push((name, id));
            }
            let mut contacts = vec![];
            for p in sc::arr(&b, "contacts") {
                let id = w.id();
                let company_id = p.get("company").and_then(Value::as_str).filter(|c| !c.is_empty()).and_then(|c| by_name.iter().find(|(n, _)| n == c)).map(|(_, id)| json!(id)).unwrap_or(Value::Null);
                let email = sc::s(p, "email").to_string();
                let mut row = json!({ "id": id, "email": email, "firstName": email.split('@').next().unwrap_or_default(), "role": null, "companyId": company_id, "source": "csv" });
                for k in ["consent", "kind"] {
                    if let Some(v) = p.get(k).filter(|v| v.as_str().is_some_and(|s| !s.is_empty())) {
                        row[k] = v.clone();
                    }
                }
                w.list_mut("contacts").push(row);
                contacts.push(json!({ "id": id, "email": email, "companyId": company_id }));
            }
            let import_id = w.id();
            json!({ "importId": import_id, "added": contacts.len(), "skipped": 0, "companyIds": company_ids, "contacts": contacts })
        }
        ("leads", "mergeDuplicates") => {
            let company_ids = sc::strings(a0.get("companyIds"));
            let mut out = vec![];
            for id in &company_ids {
                let Some(c) = find(w.list("companies"), id).cloned() else { continue };
                let Some(domain) = c.get("domain").and_then(Value::as_str).filter(|d| !d.is_empty()) else { continue };
                let Some(older) = w.list("companies").iter().find(|o| sc::s(o, "id") != id && o.get("domain").and_then(Value::as_str) == Some(domain) && !company_ids.contains(&sc::s(o, "id").to_string())).cloned() else { continue };
                for p in w.list_mut("contacts").iter_mut() {
                    if sc::s(p, "companyId") == id {
                        p["companyId"] = older["id"].clone();
                    }
                }
                w.list_mut("companies").retain(|x| sc::s(x, "id") != id);
                out.push(json!({ "keep": older["id"], "merged": [id], "kind": "company", "label": format!("Merged {} into {}", sc::s(&c, "name"), sc::s(&older, "name")) }));
            }
            json!(out)
        }
        ("pipeline", "openDeals") => {
            let ids = sc::strings(Some(&a0));
            let mut out: Vec<String> = vec![];
            for d in w.list("deals") {
                let cid = sc::s(d, "companyId");
                let stage = sc::s(d, "stage");
                if !cid.is_empty() && ids.iter().any(|x| x == cid) && stage != "won" && stage != "lost" && !out.iter().any(|x| x == cid) {
                    out.push(cid.to_string());
                }
            }
            json!(out)
        }
        ("pipeline", "createDeals") => {
            let mut out = vec![];
            for r in a0.as_array().cloned().unwrap_or_default() {
                let id = w.id();
                w.list_mut("deals").push(json!({ "id": id, "title": r["title"], "stage": "lead", "companyId": r["companyId"], "companyName": r["title"], "contactId": r.get("contactId").cloned().unwrap_or(Value::Null), "contactName": null, "email": null, "idleDays": 0, "closeOn": null }));
                out.push(json!({ "id": id, "companyId": r["companyId"], "title": r["title"] }));
            }
            json!(out)
        }
        ("pipeline", "deals") => json!(sc::strings(Some(&a0)).iter().filter_map(|id| find(w.list("deals"), id).cloned()).collect::<Vec<_>>()),
        ("pipeline", "setStage") => {
            let id = a0.as_str().unwrap_or_default().to_string();
            match find_mut(w.list_mut("deals"), &id) {
                None => Value::Null,
                Some(d) => {
                    let previous = d["stage"].clone();
                    d["stage"] = arg(args, 1);
                    json!({ "previous": previous })
                }
            }
        }
        ("outreach", "sendingProblem") => {
            if w.get("mailbox").get("status").and_then(Value::as_str) == Some("connected") {
                Value::Null
            } else {
                json!("Connect your Gmail or Outlook first, then try again.")
            }
        }
        ("outreach", "createBatch") => {
            let name = sc::s(&a0, "name").to_string();
            let targets = sc::arr(&a0, "companies").to_vec();
            let mut items = vec![];
            for t in &targets {
                let cid = sc::s(t, "companyId");
                let p = match t.get("contactId").and_then(Value::as_str).filter(|c| !c.is_empty()) {
                    Some(c) => find(w.list("contacts"), c).cloned(),
                    None => w.list("contacts").iter().find(|p| sc::s(p, "companyId") == cid && p.get("email").and_then(Value::as_str).is_some_and(|e| !e.is_empty())).cloned(),
                };
                let Some(p) = p.filter(|p| p.get("email").and_then(Value::as_str).is_some_and(|e| !e.is_empty())) else { continue };
                let item = w.id();
                items.push(json!({ "itemId": item, "contactId": p["id"], "companyId": cid, "email": p["email"], "name": p.get("firstName").cloned().unwrap_or(Value::Null), "firstName": p.get("firstName").cloned().unwrap_or(Value::Null), "role": p.get("role").cloned().unwrap_or(Value::Null) }));
            }
            if items.is_empty() {
                return Ok(Value::Null);
            }
            let batch_id = w.id();
            let list_id = w.id();
            let mut members: Vec<String> = vec![];
            for t in &targets {
                let c = sc::s(t, "companyId").to_string();
                if !members.contains(&c) {
                    members.push(c);
                }
            }
            w.list_mut("lists").push(json!({ "id": list_id, "name": format!("People for {name}"), "members": members }));
            w.list_mut("batches").push(json!({ "id": batch_id, "name": name, "items": items, "steps": [], "messages": {}, "approvalId": null }));
            json!({ "batchId": batch_id, "listId": list_id, "items": items })
        }
        ("outreach", "setSteps") => {
            let id = a0.as_str().unwrap_or_default().to_string();
            let b = find_mut(w.list_mut("batches"), &id).ok_or("Cannot set properties of undefined (setting 'steps')")?;
            b["steps"] = arg(args, 1);
            Value::Null
        }
        ("outreach", "setMessage") => {
            let item = a0.as_str().unwrap_or_default().to_string();
            let m = arg(args, 1);
            for b in w.list_mut("batches").iter_mut() {
                if sc::arr(b, "items").iter().any(|i| sc::s(i, "itemId") == item) {
                    let mut v = m.clone();
                    v["sendAfter"] = args.get(2).cloned().unwrap_or(Value::Null);
                    b["messages"][&item] = v;
                }
            }
            Value::Null
        }
        ("outreach", "requestApproval") => {
            let approval = w.id();
            let id = a0.as_str().unwrap_or_default().to_string();
            let b = find_mut(w.list_mut("batches"), &id).ok_or("Cannot set properties of undefined (setting 'approvalId')")?;
            b["approvalId"] = json!(approval);
            json!({ "approvalId": approval })
        }
        ("outreach", "companyFacts") => {
            let mut out = vec![];
            for id in sc::strings(Some(&a0)) {
                let c = find(w.list("companies"), &id).cloned().ok_or("Cannot read properties of undefined (reading 'name')")?;
                out.push(json!({ "companyId": id, "name": c["name"], "website": c.get("website").cloned().unwrap_or(Value::Null), "category": c.get("category").cloned().unwrap_or(Value::Null), "city": c.get("city").cloned().unwrap_or(Value::Null), "facts": [format!("{} offers emergency appointments", sc::s(&c, "name"))] }));
            }
            json!(out)
        }
        ("partners", "createPartner") => {
            let id = w.id();
            w.list_mut("partners").push(json!({ "id": id, "name": a0["name"] }));
            json!({ "id": id })
        }
        ("partners", "createReferralLink") => {
            let id = w.id();
            // The scenarios' code: the prefix and the link's number (runs-parity/leads.ts patches testing.ts's fake the
            // same way, as its own takes the end of an id from a counter shared by every test).
            let code = format!("{}-{:04}", sc::s(&a0, "prefix"), w.list("links").len() + 1);
            let url = format!("https://climbos.app/l/{code}");
            w.list_mut("links").push(json!({ "id": id, "partnerId": a0["partnerId"], "code": code, "url": url }));
            json!({ "id": id, "code": code, "url": url })
        }
        ("drafts", "draft") => {
            w.list_mut("drafts").push(a0.clone());
            match w.get("drafting").as_str() {
                Some("credits") => json!({ "ok": false, "reason": "Not enough credits reserved.", "credits": true }),
                Some("fail") => json!({ "ok": false, "reason": "nothing specific" }),
                _ => {
                    let company = &a0["recipient"]["company"];
                    let first = a0["recipient"].get("firstName").and_then(Value::as_str).unwrap_or("there");
                    let fact = sc::arr(company, "facts").first().map(super::super::actions::leads::js_string).unwrap_or_else(|| "undefined".into());
                    json!({ "ok": true, "draft": { "subject": format!("About {}", sc::s(company, "name")), "body": format!("Hi {first}, I saw {fact}."), "ai": true } })
                }
            }
        }
        ("drafts", "journeyEmail") => {
            w.list_mut("journeyDrafts").push(a0.clone());
            match w.get("drafting").as_str() {
                Some("credits") => json!({ "ok": false, "reason": "Not enough credits reserved.", "credits": true }),
                Some("fail") => json!({ "ok": false, "reason": "writes a link" }),
                _ => {
                    let t = &a0["template"];
                    let body = sc::s(t, "body").replacen("Hi {{firstName}},", "Hi {{firstName}},\n\nA note from all of us.", 1);
                    json!({ "ok": true, "draft": { "subject": sc::slice(&super::super::actions::leads::js_string(&t["subject"]), 90), "body": body, "ai": true } })
                }
            }
        }
        _ => return Err(crate::tasks::runs::services::unknown(area, verb)),
    })
}
