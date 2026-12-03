//! The website, landing pages and Search Console of the in-memory workspace (packages/runs/src/testing-site.ts), under
//! FakeWorld key `site`. What the TypeScript gives as functions is JSON here:
//! - `nextAudit`: the audit a fresh crawl finds (default: the sample site, id "audit-fresh");
//! - `speed`: url (or "*") -> { performance, lcpMs } or "error"; anything else gets testing-site.ts's default numbers;
//! - `searchConsole.rules`: [{ dimension?, start?, pageIncludes?, rows: [[key, clicks, impressions, position]] }], the
//!   first matching rule answers a query;
//! - audits may be given as { "sample": {overrides} } (testing-site.ts sampleAudit with a fixed id).

use serde_json::{json, Map, Value};

use super::{FakeServices, FakeWorld};
use crate::tasks::runs::schemas::{arr, opt, s};
use crate::tasks::runs::types::OnProgress;

pub const SITE: &str = "https://brightsmile.example";

/// testing-site.ts page().
pub fn page(path: &str, over: Value) -> Value {
    let url = format!("{SITE}{path}");
    let mut p = json!({ "url": url, "status": 200, "finalUrl": url, "title": format!("{} | Bright Smile", if path == "/" { "Home" } else { &path[1..] }), "metaDescription": null, "h1": [], "wordCount": 300, "noindex": false, "responseMs": 200, "inSitemap": true });
    merge(&mut p, &over);
    p
}

fn merge(into: &mut Value, over: &Value) {
    if let (Some(a), Some(o)) = (into.as_object_mut(), over.as_object()) {
        for (k, v) in o {
            a.insert(k.clone(), v.clone());
        }
    }
}

/// testing-site.ts sampleAudit() (id "audit-1" unless given).
pub fn sample_audit(over: &Value) -> Value {
    let contact = |phones: &[&str]| json!({ "phones": phones, "emails": ["hello@brightsmile.example"], "addresses": [], "names": [], "schemaTypes": [] });
    let pages = json!([
        page("/", json!({ "h1": ["Dental care in Austin"], "contact": contact(&["+1 512-555-0100"]), "responseMs": 300 })),
        page("/services/teeth-whitening", json!({ "title": "Teeth whitening | Bright Smile", "contact": contact(&["+1 512-555-0100"]), "responseMs": 900 })),
        page("/contact", json!({ "title": "Contact us", "contact": contact(&["(512) 555-0199"]) })),
        page("/about", json!({ "contact": { "phones": [], "emails": [], "addresses": [], "names": [], "schemaTypes": [] } })),
        page("/whitening", json!({ "status": 404, "wordCount": 0, "inSitemap": false })),
        page("/old-blog", json!({ "status": 410, "wordCount": 0, "inSitemap": false })),
    ]);
    let mut a = json!({
        "id": "audit-1",
        "url": SITE,
        "finishedAt": "2026-11-28T10:00:00.000Z",
        "pages": pages,
        "issues": [{
            "code": "broken-internal-link", "severity": "critical", "title": "Broken internal link", "pages": [format!("{SITE}/"), format!("{SITE}/about")], "count": 3,
            "links": [
                { "from": format!("{SITE}/"), "to": format!("{SITE}/whitening"), "text": "Teeth whitening", "status": 404 },
                { "from": format!("{SITE}/about"), "to": format!("{SITE}/whitening"), "text": "Whitening", "status": 404 },
                { "from": format!("{SITE}/about"), "to": format!("{SITE}/old-blog"), "text": "Our blog", "status": 410 },
            ],
        }],
        "mobile": { "performance": 52, "lcpMs": 4800 },
        "stoppedBecause": "done",
    });
    merge(&mut a, over);
    a
}

/// An audit as seeded: { sample: overrides } or the audit itself.
pub fn seeded_audit(v: &Value) -> Value {
    match v.get("sample") {
        Some(over) => sample_audit(over),
        None => v.clone(),
    }
}

/// testing-site.ts speedReport().
pub fn speed_report(url: &str, performance: f64, lcp_ms: f64) -> Value {
    json!({
        "url": url, "performance": performance, "lcpMs": lcp_ms, "fcpMs": 2000, "cls": 0.01, "totalBytes": 3_200_000, "serverMs": 400, "lcpElement": "<img src=\"/img/hero.jpg\">",
        "findings": [
            { "id": "image-delivery-insight", "category": "images", "savingsMs": 2100, "savingsBytes": 900_000, "items": [{ "url": format!("{SITE}/img/hero.jpg"), "totalBytes": 1_200_000, "wastedBytes": 900_000, "wastedMs": null }] },
            { "id": "render-blocking-insight", "category": "render-blocking", "savingsMs": 700, "savingsBytes": null, "items": [{ "url": format!("{SITE}/css/site.css"), "totalBytes": 90_000, "wastedBytes": null, "wastedMs": 650 }, { "url": format!("{SITE}/js/slider.js"), "totalBytes": 120_000, "wastedBytes": null, "wastedMs": 400 }] },
            { "id": "third-parties-insight", "category": "third-party", "savingsMs": 300, "savingsBytes": null, "items": [{ "url": "Chat widget", "totalBytes": 420_000, "wastedBytes": null, "wastedMs": 380 }] },
        ],
    })
}

/// testing-site.ts landingPage().
pub fn landing_page(over: &Value) -> Value {
    let mut p = json!({
        "id": "00000000-0000-4000-8000-0000000000a1", "slug": "spring-offer", "title": "Spring whitening offer", "status": "published", "seoTitle": null, "seoDescription": null,
        "data": { "root": { "props": {} }, "content": [{ "type": "Hero", "props": { "heading": "Whiter teeth for spring", "primaryHref": format!("{SITE}/whitening"), "secondaryHref": "https://partner.example/gone" } }] },
        "updatedAt": "2026-11-20T10:00:00.000Z", "publicUrl": "https://climbos.app/p/clinic/spring-offer",
    });
    merge(&mut p, over);
    p
}

/// fakeSiteWorld()'s defaults.
fn default_world() -> Value {
    json!({
        "business": { "name": "Bright Smile Dental", "website": SITE, "address": "1 Congress Ave, Austin, TX 78701", "locations": ["Austin, TX"], "offerings": "teeth whitening, check-ups", "customers": "families", "businessModel": "local_services" },
        "audits": [], "nextAudit": null, "speed": {}, "links": {}, "landing": [], "publishRequests": [], "titles": "ok", "titleInputs": [], "history": {},
        "searchConsole": { "site": null, "reason": "Connect Google Search Console first.", "rules": [] },
        "searchQueries": [], "log": [], "edits": 0,
    })
}

pub fn defaults(d: &mut Map<String, Value>) {
    d.insert("site".into(), default_world());
}

/// The site world: a seed's `site` keys over the defaults (merged on first use).
fn world(w: &mut FakeWorld) -> &mut Value {
    let site = w.get_mut("site");
    if site.get("edits").is_none() {
        let mut base = default_world();
        merge(&mut base, site);
        if let Some(sc) = site.get("searchConsole") {
            let mut d = default_world()["searchConsole"].clone();
            merge(&mut d, sc);
            base["searchConsole"] = d;
        }
        // Seeded landing pages may be { "sample": overrides }.
        let landing: Vec<Value> = base["landing"].as_array().cloned().unwrap_or_default().iter().map(|p| p.get("sample").map(landing_page).unwrap_or_else(|| p.clone())).collect();
        base["landing"] = json!(landing);
        *site = base;
    }
    site
}

pub fn snapshot(w: &FakeWorld, out: &mut Map<String, Value>) {
    let site = w.get("site");
    let len = |k: &str| site[k].as_array().map(|a| a.len()).unwrap_or(0);
    out.insert(
        "site".into(),
        json!({ "log": site.get("log").cloned().unwrap_or(json!([])), "landing": site["landing"].as_array().map(|a| a.iter().map(|p| { let mut p = p.clone(); if let Some(o) = p.as_object_mut() { o.remove("updatedAt"); } p }).collect::<Vec<_>>()).unwrap_or_default(), "publishRequests": site.get("publishRequests").cloned().unwrap_or(json!([])), "titleInputs": len("titleInputs"), "searchQueries": site.get("searchQueries").cloned().unwrap_or(json!([])), "audits": len("audits") }),
    );
}

fn speed_for(site: &Value, url: &str) -> Result<Value, String> {
    match site["speed"].get(url).or_else(|| site["speed"].get("*")) {
        None => {
            let perf = if url.ends_with('/') { 61.0 } else if url.contains("whitening") { 38.0 } else { 55.0 };
            Ok(speed_report(url, perf, if url.contains("whitening") { 7200.0 } else { 4100.0 }))
        }
        Some(Value::String(_)) => Err("PageSpeed Insights failed (500)".into()),
        Some(v) => Ok(speed_report(url, v["performance"].as_f64().unwrap_or(0.0), v["lcpMs"].as_f64().unwrap_or(0.0))),
    }
}

/// The rows the first matching rule gives (testing's row(): ctr from clicks and impressions).
pub fn search_rows(rules: &[Value], q: &Value) -> Value {
    let dim = q["dimensions"][0].as_str().unwrap_or_default();
    for rule in rules {
        let ok = opt(rule, "dimension").is_none_or(|d| d == dim) && opt(rule, "start").is_none_or(|st| st == s(q, "start")) && opt(rule, "pageIncludes").is_none_or(|p| s(q, "page").contains(p));
        if ok {
            return json!(arr(rule, "rows")
                .iter()
                .map(|r| {
                    let (c, i) = (r[1].as_f64().unwrap_or(0.0), r[2].as_f64().unwrap_or(0.0));
                    json!({ "keys": [r[0]], "clicks": r[1], "impressions": r[2], "ctr": if i != 0.0 { c / i } else { 0.0 }, "position": r[3] })
                })
                .collect::<Vec<_>>());
        }
    }
    json!([])
}

pub fn call(sv: &FakeServices, area: &str, verb: &str, args: Vec<Value>, progress: Option<OnProgress>) -> Result<Value, String> {
    let a0 = args.first().cloned().unwrap_or(Value::Null);
    let mut g = sv.world();
    if area == "searchConsole" {
        let site = world(&mut g);
        return match verb {
            "status" => Ok(match site["searchConsole"]["site"].as_str() {
                Some(st) => json!({ "ok": true, "site": st }),
                None => json!({ "ok": false, "reason": site["searchConsole"]["reason"].as_str().unwrap_or("Connect Google Search Console first.") }),
            }),
            "query" => {
                site["searchQueries"].as_array_mut().unwrap().push(a0.clone());
                Ok(search_rows(arr(&site["searchConsole"], "rules"), &a0))
            }
            _ => Err(crate::tasks::runs::services::unknown(area, verb)),
        };
    }
    let site = world(&mut g);
    match verb {
        "business" => Ok(site["business"].clone()),
        "latestAudit" => Ok(site["audits"].as_array().and_then(|a| a.last()).map(seeded_audit).unwrap_or(Value::Null)),
        "runAudit" => {
            site["log"].as_array_mut().unwrap().push(json!("audit"));
            let a = if site["nextAudit"].is_null() { sample_audit(&json!({ "id": "audit-fresh", "finishedAt": "2026-11-30T11:00:00.000Z" })) } else { seeded_audit(&site["nextAudit"]) };
            site["audits"].as_array_mut().unwrap().push(a.clone());
            drop(g);
            if let Some(p) = progress {
                p(json!(["page 3 of up to 30", 40]));
            }
            Ok(a)
        }
        "pageSpeed" => {
            let url = a0.as_str().unwrap_or_default().to_string();
            site["log"].as_array_mut().unwrap().push(json!(format!("speed:{url}")));
            speed_for(site, &url)
        }
        "checkLinks" => {
            let mut out = Map::new();
            for u in a0.as_array().cloned().unwrap_or_default() {
                let k = u.as_str().unwrap_or_default().to_string();
                out.insert(k.clone(), site["links"].get(&k).cloned().unwrap_or(json!(200)));
            }
            Ok(Value::Object(out))
        }
        "landingPages" => Ok(site["landing"].clone()),
        "updateLandingPage" => {
            let (change, expect) = (args.get(1).cloned().unwrap_or(Value::Null), args.get(2).cloned().unwrap_or(Value::Null));
            let edits = site["edits"].as_i64().unwrap_or(0);
            let pages = site["landing"].as_array_mut().unwrap();
            let gone = || Err("This page changed while the run was working. Run it again.".to_string());
            let Some(p) = pages.iter_mut().find(|p| p["id"] == a0) else { return gone() };
            if p["updatedAt"] != expect {
                return gone();
            }
            let updated = crate::tasks::js::iso(super::NOW_MS + (edits + 1) as f64 * 1000.0);
            for k in ["data", "seoTitle", "seoDescription"] {
                if let Some(v) = change.get(k) {
                    p[k] = v.clone();
                }
            }
            p["updatedAt"] = json!(updated);
            site["edits"] = json!(edits + 1);
            Ok(json!({ "updatedAt": updated }))
        }
        "requestPublish" => {
            site["publishRequests"].as_array_mut().unwrap().push(a0.clone());
            Ok(json!({ "approvalId": format!("approval-{}", a0.as_str().unwrap_or_default()) }))
        }
        "writeTitles" => {
            site["titleInputs"].as_array_mut().unwrap().push(a0.clone());
            match site["titles"].as_str().unwrap_or("ok") {
                "credits" => Ok(json!({ "ok": false, "reason": "The credits reserved for this run are used up.", "credits": true })),
                "fail" => Ok(json!({ "ok": false, "reason": "title is 70 characters" })),
                _ => {
                    let topic = a0["queries"][0]["query"].as_str().or_else(|| a0["current"]["h1"].as_str()).unwrap_or("Dental care").to_string();
                    let base = format!("{topic} in Austin | Bright Smile Dental");
                    let pad = 52usize.saturating_sub(crate::tasks::runs::schemas::len16(&base));
                    let padded = format!("{base}{}", " ".repeat(pad));
                    let title = crate::tasks::runs::schemas::trim(&crate::tasks::runs::schemas::slice(&padded, 60)).to_string();
                    Ok(json!({ "ok": true, "title": title, "description": format!("Bright Smile Dental offers {} for families in Austin. See what a visit involves and book a time that suits you online.", topic.to_lowercase()) }))
                }
            }
        }
        "lastRun" => Ok(site["history"].get(a0.as_str().unwrap_or_default()).cloned().unwrap_or(Value::Null)),
        _ => Err(crate::tasks::runs::services::unknown(area, verb)),
    }
}
