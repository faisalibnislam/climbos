//! An enrichment outcome as the rows to write (packages/leads/src/persist.ts planEnrichmentWrite and
//! enrichmentSentence): the company update with where each field came from, new and updated contacts, the
//! per-source log, the signals, what each public source saw, and the fit score. People found on a website get
//! consent 'none'; nothing here raises consent.

use std::collections::{HashMap, HashSet};

use serde_json::{json, Map, Value};

use super::people::CompanyEnrichment;
use super::{cut, jn, StepLog};
use crate::ejs;
use crate::tasks::intel::fit::{read_lookalike, score_lead, truthy, LeadScore, ScoreInput, ScoreProfile};
use crate::tasks::intel::signals::SignalDraft;
use crate::tasks::intel::watch::{hiring_signal, HiringSummary};
use crate::tasks::leads::text::{joined_text, page_text};
use crate::tasks::outreach::js;

const NEW_DIRECTOR_DAYS: f64 = 90.0;
pub const SITE_TEXT_MAX: usize = 700;

/// One log row (persist.ts LogWrite).
#[derive(Debug, Clone, PartialEq)]
pub struct LogWrite {
    pub contact_key: Option<String>,
    pub source: String,
    pub ok: bool,
    pub fields: Vec<String>,
    pub confidence: Option<f64>,
    pub cost_credits: f64,
    pub paid: bool,
    pub ms: f64,
    pub note: Option<String>,
    pub error: Option<String>,
}

impl LogWrite {
    pub fn to_json(&self) -> Value {
        json!({ "contactKey": self.contact_key, "source": self.source, "ok": self.ok, "fields": self.fields, "confidence": super::jopt(self.confidence), "cost_credits": jn(self.cost_credits), "paid": self.paid, "ms": jn(self.ms), "note": self.note, "error": self.error })
    }
}

/// persist.ts EnrichmentWrite. Contacts are JSON objects with ContactWrite's keys.
#[derive(Debug, Clone)]
pub struct EnrichmentWrite {
    pub company_patch: Map<String, Value>,
    pub inserts: Vec<Value>,
    /// (contact id, key, patch)
    pub updates: Vec<(String, String, Map<String, Value>)>,
    pub log: Vec<LogWrite>,
    pub score: LeadScore,
    pub cost_credits: f64,
    pub signals: Vec<SignalDraft>,
    pub checks: Vec<(String, Value)>,
    pub summary: Value,
}

impl EnrichmentWrite {
    pub fn to_json(&self) -> Value {
        json!({
            "companyPatch": self.company_patch, "inserts": self.inserts,
            "updates": self.updates.iter().map(|(id, k, p)| json!({ "id": id, "key": k, "patch": p })).collect::<Vec<_>>(),
            "log": self.log.iter().map(LogWrite::to_json).collect::<Vec<_>>(), "score": self.score.to_json(), "costCredits": jn(self.cost_credits),
            "signals": self.signals.iter().map(SignalDraft::to_json).collect::<Vec<_>>(),
            "checks": self.checks.iter().map(|(d, s)| json!({ "detector": d, "state": s })).collect::<Vec<_>>(), "summary": self.summary,
        })
    }
}

fn key_of(name: &str) -> String {
    js::collapse_spaces(js::trim(name)).to_lowercase()
}

fn status_rank(s: &str) -> i32 {
    match s {
        "valid" => 3,
        "risky" | "catch_all" => 2,
        "unverified" => 1,
        _ => 0,
    }
}

fn log_rows(contact_key: Option<&str>, steps: &[StepLog]) -> Vec<LogWrite> {
    steps
        .iter()
        .map(|s| LogWrite {
            contact_key: contact_key.map(str::to_string),
            source: s.source.clone(),
            ok: s.ok,
            fields: s.fields.clone(),
            confidence: s.confidence.map(|c| super::round2(c).clamp(0.0, 1.0)),
            cost_credits: crate::tasks::intel::round(s.cost_credits).max(0.0),
            paid: s.source == "bettercontact",
            ms: crate::tasks::intel::round(s.ms).max(0.0),
            note: s.note.as_ref().map(|n| cut(n, 1000)),
            error: s.error.as_ref().map(|n| cut(n, 1000)),
        })
        .collect()
}

/// topics/site-text.ts siteTopicText: the site's own words (title, description, the about page's start).
pub fn site_topic_text(facts: &Value) -> Option<String> {
    let pages = facts["pages"].as_array().cloned().unwrap_or_default();
    let about = pages
        .iter()
        .find(|p| url::Url::parse(p["url"].as_str().unwrap_or("")).map(|u| js::test(ejs!("about|company|who-?we-?are|ueber|uber|qui-sommes|chi-siamo|quienes|sobre|over-ons|om-oss|om-os|unternehmen", "i"), u.path())).unwrap_or(false))
        .or(pages.first());
    let mut body = String::new();
    if let Some(html) = about.and_then(|a| a["html"].as_str()).filter(|h| !h.is_empty()) {
        body = joined_text(&page_text(html), SITE_TEXT_MAX * 2)
            .split('\n')
            .filter(|l| l.split(js::is_space).filter(|w| !w.is_empty()).count() >= 4 && !js::test(ejs!(r#"^[[{(<]|["']\s*:\s*["'{[]|https?://\S+\s*[",]|[{};]\s*$|function\s*\(|=>"#), l))
            .collect::<Vec<_>>()
            .join(" ");
    }
    let parts: Vec<String> = [facts["title"].as_str().unwrap_or(""), facts["description"].as_str().unwrap_or(""), &body].iter().map(|s| js::trim(&js::collapse_spaces(s)).to_string()).filter(|s| !s.is_empty()).collect();
    let text = js::trim(&cut(&parts.join(". "), SITE_TEXT_MAX)).to_string();
    (text.encode_utf16().count() >= 20).then_some(text)
}

/// facts.ts mergeFacts: per field the higher-priority source wins (ties: the later one); registry ids combined.
pub fn merge_facts(parts: &[&Value]) -> Value {
    let pri = |s: &str| match s {
        "companies_house" | "brreg" | "recherche_entreprises" | "prh" | "abr" => 4,
        "sec_edgar" => 3,
        "gleif" => 2,
        "wikidata" => 1,
        _ => 0,
    };
    let mut out = Map::new();
    for part in parts {
        let Some(o) = part.as_object() else { continue };
        for (k, v) in o {
            if !truthy(v) || k == "registry_ids" {
                continue;
            }
            let replace = match out.get(k) {
                None => true,
                Some(prev) => pri(v["source"].as_str().unwrap_or("")) >= pri(prev["source"].as_str().unwrap_or("")),
            };
            if replace {
                out.insert(k.clone(), v.clone());
            }
        }
        if let Some(ids) = o.get("registry_ids").filter(|v| truthy(v)) {
            let mut value = out.get("registry_ids").and_then(|r| r["value"].as_object().cloned()).unwrap_or_default();
            for (k, v) in ids["value"].as_object().cloned().unwrap_or_default() {
                value.insert(k, v);
            }
            out.insert("registry_ids".into(), json!({ "value": value, "at": ids["at"] }));
        }
    }
    Value::Object(out)
}

fn date_ms(s: &str) -> Option<f64> {
    crate::tasks::intel::sources::js_date(s)
}

pub fn plan_enrichment_write(company: &Value, outcome: &CompanyEnrichment, existing: &[Value], profile: &ScoreProfile, at: &str) -> EnrichmentWrite {
    let facts = outcome.facts.as_ref().filter(|f| f.is_object());
    let mut enrichment: Map<String, Value> = company["enrichment"].as_object().cloned().unwrap_or_default();
    let mut patch: Map<String, Value> = Map::new();
    let site = facts.and_then(|f| f["url"].as_str()).map(str::to_string);
    let archived = facts.map(|f| &f["archived"]).filter(|a| truthy(a)).cloned();
    let free = |extra: Value| -> Value {
        let mut v = json!({ "source": if archived.is_some() { "commoncrawl" } else { "website" }, "at": at, "cost_credits": 0 });
        if let Some(s) = &site {
            v["url"] = json!(s);
        }
        if let Some(a) = &archived {
            v["captured_at"] = a["capturedAt"].clone();
            v["crawl"] = a["crawl"].clone();
        }
        for (k, x) in extra.as_object().cloned().unwrap_or_default() {
            v[k] = x;
        }
        v
    };
    if let Some(a) = &archived {
        enrichment.insert("website".into(), json!({ "source": "commoncrawl", "at": at, "cost_credits": 0, "url": site, "captured_at": a["capturedAt"], "crawl": a["crawl"], "crawl_name": a["crawlName"], "reason": a["reason"], "pages": a["pages"].as_array().map(Vec::len).unwrap_or(0) }));
    }
    let tech: Vec<Value> = facts.and_then(|f| f["tech"].as_array().cloned()).unwrap_or_default();
    if let Some(f) = facts {
        patch.insert("enriched_at".into(), json!(at));
        patch.insert("tech".into(), f["tech"].clone());
        let pages_read = f["pagesRead"].as_f64().unwrap_or(0.0);
        if archived.is_none() && !truthy(&f["unreachable"]) && pages_read > 0.0 {
            patch.insert("tech_read_at".into(), json!(at));
            patch.insert("tech_pages".into(), jn(pages_read.min(100.0)));
        }
        patch.insert("socials".into(), f["socials"].clone());
        enrichment.insert("tech".into(), free(json!({})));
        if tech.iter().any(|t| t["source"] == "dns") {
            enrichment.insert("tech_dns".into(), json!({ "source": "dns", "at": at, "cost_credits": 0 }));
        }
        let gh = tech.iter().any(|t| t["source"] == "github") && outcome.sources.as_ref().and_then(|s| s["log"].as_array()).is_some_and(|l| l.iter().any(|x| x["source"] == "github"));
        if gh {
            enrichment.insert("tech_github".into(), json!({ "source": "github", "at": at, "cost_credits": 0 }));
        }
        enrichment.insert("socials".into(), free(json!({})));
        let industries = f["model"]["industries"].as_array().cloned().unwrap_or_default();
        if !industries.is_empty() {
            enrichment.insert("industries".into(), json!({ "source": "e5", "at": at, "cost_credits": 0, "value": industries }));
            if !truthy(&company["category"]) {
                patch.insert("category".into(), industries[0]["name"].clone());
                enrichment.insert("category".into(), json!({ "source": "e5", "at": at, "cost_credits": 0, "confidence": industries[0]["score"] }));
            }
        }
        if let Some(t) = site_topic_text(f) {
            enrichment.insert("site_text".into(), free(json!({ "value": t })));
        }
        if let Some(s) = f["model"]["summary"].as_str().filter(|s| !s.is_empty()) {
            enrichment.insert("summary".into(), json!({ "source": f["model"]["summarySource"].as_str().unwrap_or("qwen"), "at": at, "cost_credits": 0, "value": s }));
        }
        if !truthy(&company["email"]) {
            if let Some((a, c)) = outcome.company_email.as_ref().filter(|(_, c)| c.status != "invalid") {
                let _ = c;
                patch.insert("email".into(), json!(a));
                enrichment.insert("email".into(), free(json!({ "confidence": 0.9 })));
            }
        }
        let phones = f["phones"].as_array().cloned().unwrap_or_default();
        if !truthy(&company["phone"]) && !phones.is_empty() {
            let main = phones.iter().find(|p| p["type"] == "fixed_line" || p["type"] == "toll_free").unwrap_or(&phones[0]);
            patch.insert("phone".into(), main["number"].clone());
            let display = truthy(&main["display"]);
            let mut extra = json!({ "confidence": if display { 0.95 } else { 0.9 } });
            if display {
                extra["display"] = main["display"].clone();
                extra["phone_type"] = if main["type"].is_null() { Value::Null } else { main["type"].clone() };
            }
            enrichment.insert("phone".into(), free(extra));
        }
        if !truthy(&company["address"]) && truthy(&f["address"]) {
            patch.insert("address".into(), f["address"].clone());
            enrichment.insert("address".into(), free(json!({ "confidence": 0.8 })));
        }
    }
    if outcome.website_not_found {
        patch.insert("enriched_at".into(), json!(at));
        enrichment.insert("website".into(), json!({ "source": "not_found", "at": at, "cost_credits": 0 }));
        if !truthy(&company["email"]) {
            if let Some((a, _)) = outcome.company_email.as_ref().filter(|(_, c)| c.status != "invalid") {
                patch.insert("email".into(), json!(a));
            }
        }
    }
    if let Some(p) = &outcome.pattern {
        patch.insert("email_pattern".into(), json!({ "pattern": p.pattern, "confidence": jn(p.confidence), "examples": p.examples.iter().take(5).collect::<Vec<_>>() }));
        enrichment.insert("email_pattern".into(), free(json!({ "confidence": jn(p.confidence) })));
    }
    if let Some(h) = &outcome.hiring {
        patch.insert("hiring".into(), json!(h));
        let mut v = json!({ "source": "hiring", "at": at, "cost_credits": 0 });
        if let Some(h) = h {
            v["url"] = h["board_url"].clone();
        }
        enrichment.insert("hiring".into(), v);
    }
    let mut registry_facts = if company["facts"].is_object() { company["facts"].clone() } else { Value::Null };
    if let Some(r) = outcome.registry.as_ref().filter(|r| r["facts"].as_object().is_some_and(|o| !o.is_empty())) {
        registry_facts = merge_facts(&[&company["facts"], &r["facts"]]);
        patch.insert("facts".into(), registry_facts.clone());
        enrichment.insert("facts".into(), json!({ "source": "registries", "at": at, "cost_credits": 0 }));
    }
    patch.insert("enrichment".into(), Value::Object(enrichment));

    let mut signals: Vec<SignalDraft> = Vec::new();
    let prev_h = HiringSummary::from_json(&company["hiring"]);
    let next_h = match &outcome.hiring {
        Some(Some(h)) => HiringSummary::from_json(h),
        _ => None,
    };
    if let Some(s) = hiring_signal(prev_h.as_ref(), next_h.as_ref()) {
        signals.push(s);
    }
    let before = &company["facts"]["status"];
    let after = outcome.registry.as_ref().map(|r| r["facts"]["status"].clone()).unwrap_or(Value::Null);
    if truthy(before) && truthy(&after) && before["source"] == after["source"] && before["value"] != after["value"] {
        signals.push(SignalDraft::new(
            "registry",
            format!("Company status changed: {} to {}", js_text(&before["value"]), js_text(&after["value"])),
            json!({ "source": after["source"], "url": if after["url"].is_null() { Value::Null } else { after["url"].clone() }, "before": before["value"], "after": after["value"] }),
        ));
    }
    let checks: Vec<(String, Value)> = outcome.sources.as_ref().and_then(|s| s["states"].as_object()).map(|o| o.iter().map(|(k, v)| (k.clone(), v.clone())).collect()).unwrap_or_default();

    let by_name: HashMap<String, &Value> = existing.iter().filter(|c| truthy(&c["full_name"])).map(|c| (key_of(c["full_name"].as_str().unwrap_or("")), c)).collect();
    let by_email: HashMap<String, &Value> = existing.iter().filter(|c| truthy(&c["email"])).map(|c| (c["email"].as_str().unwrap_or("").to_lowercase(), c)).collect();
    let mut inserts: Vec<Value> = Vec::new();
    let mut updates: Vec<(String, String, Map<String, Value>)> = Vec::new();
    let mut log = log_rows(None, &outcome.log);
    let mut taken: HashSet<String> = by_email.keys().cloned().collect();
    let at_ms = date_ms(at).unwrap_or(f64::NAN);

    for p in &outcome.people {
        let key = key_of(&p.name);
        let e = p.email.as_ref().filter(|e| e.status != "invalid");
        let mut enr = Map::new();
        if let Some(e) = e {
            let mut v = json!({ "source": e.source, "at": at, "cost_credits": jn(p.cost_credits), "confidence": jn(e.confidence) });
            if let Some(pt) = &e.pattern {
                v["pattern"] = json!(pt);
            }
            if e.source == "website" {
                v["url"] = json!(p.found_on);
            }
            enr.insert("email".into(), v);
        }
        let mut role = json!({ "source": p.source.as_deref().unwrap_or("website"), "at": at, "cost_credits": 0, "url": p.found_on });
        if let Some(c) = p.source_confidence {
            role["confidence"] = jn(c);
        }
        enr.insert("role".into(), role);
        if let Some(d) = &p.department {
            enr.insert("department".into(), json!({ "source": "e5", "at": at, "cost_credits": 0, "value": d, "confidence": jn(p.title_confidence.unwrap_or(0.5)) }));
        }
        if p.linkedin.is_some() {
            enr.insert(
                "linkedin_url".into(),
                if p.linkedin_source.as_deref() == Some("search") { json!({ "source": "web_search", "at": at, "cost_credits": 0, "confidence": jn(p.linkedin_confidence.unwrap_or(0.5)) }) } else { json!({ "source": "website", "at": at, "cost_credits": 0, "url": p.found_on }) },
            );
        }
        if p.phone.is_some() {
            let mut v = json!({ "source": "bettercontact", "at": at, "cost_credits": jn(p.cost_credits) });
            match &p.phone_check {
                Some(c) if c["valid"] == json!(true) => {
                    v["display"] = c["display"].clone();
                    v["phone_type"] = c["type"].clone();
                }
                Some(_) => v["valid"] = json!(false),
                None => {}
            }
            enr.insert("phone".into(), v);
        }
        let email_check = e.map(|e| json!({ "source": e.source, "confidence": jn(e.confidence), "pattern": e.pattern, "checks": e.checks.clone().unwrap_or(Value::Null), "catch_all": e.catch_all.flatten(), "at": at }));
        let mut write = json!({
            "key": key, "full_name": p.name, "first_name": p.first_name, "last_name": p.last_name, "role": p.role, "seniority": p.seniority,
            "linkedin_url": p.linkedin, "email": e.map(|e| e.address.clone()), "email_status": e.map(|e| if e.status == "risky" && e.catch_all == Some(Some(true)) { "catch_all".to_string() } else { e.status.clone() }), "email_check": email_check,
            "email_checked_at": e.map(|_| at), "phone": p.phone, "enrichment": Value::Object(enr.clone()),
            "source": { "kind": if p.source.as_deref() == Some("companies_house") { "companies_house" } else { "website" }, "url": p.found_on },
        });
        let recent = p.source.as_deref() == Some("companies_house") && p.appointed_on.clone().flatten().and_then(|a| date_ms(&a)).is_some_and(|a| at_ms - a <= NEW_DIRECTOR_DAYS * 86_400_000.0);
        if recent && !by_name.contains_key(&key) {
            let ap = p.appointed_on.clone().flatten().unwrap_or_default();
            signals.push(SignalDraft::new("registry", format!("New director: {} (appointed {ap})", p.name), json!({ "source": "companies_house", "url": p.found_on, "name": p.name, "appointed_on": ap })));
        }
        log.extend(log_rows(Some(&key), &p.log));
        let w_email = write["email"].as_str().map(str::to_string);
        let same_email = w_email.as_ref().and_then(|e| by_email.get(e)).copied();
        let existing_c = by_name.get(&key).copied().or_else(|| same_email.filter(|c| !truthy(&c["full_name"])));
        if let Some(ex) = existing_c {
            let ex_status = ex["email_status"].as_str().unwrap_or("unverified");
            let better = w_email.is_some() && (!truthy(&ex["email"]) || status_rank(write["email_status"].as_str().unwrap_or("unverified")) > status_rank(ex_status));
            let email_free = w_email.as_ref().is_some_and(|w| !taken.contains(w) || ex["email"].as_str().map(str::to_lowercase).as_deref() == Some(w.as_str()));
            let searched = p.linkedin_source.as_deref() == Some("search");
            let linkedin = if searched && truthy(&ex["linkedin_url"]) { Value::Null } else { write["linkedin_url"].clone() };
            let mut up = Map::new();
            for (k, v) in [("role", write["role"].clone()), ("seniority", write["seniority"].clone()), ("linkedin_url", linkedin.clone()), ("first_name", write["first_name"].clone()), ("last_name", write["last_name"].clone())] {
                up.insert(k.into(), v);
            }
            if better && email_free {
                for k in ["email", "email_status", "email_check"] {
                    up.insert(k.into(), write[k].clone());
                }
                up.insert("email_checked_at".into(), json!(at));
                up.insert("enrichment".into(), write["enrichment"].clone());
            } else if !linkedin.is_null() && enr.contains_key("linkedin_url") {
                let mut e2 = ex["enrichment"].as_object().cloned().unwrap_or_default();
                e2.insert("linkedin_url".into(), enr["linkedin_url"].clone());
                up.insert("enrichment".into(), Value::Object(e2));
            }
            up.retain(|_, v| !v.is_null());
            updates.push((ex["id"].as_str().unwrap_or("").to_string(), key, up));
            continue;
        }
        if let Some(w) = &w_email {
            if taken.contains(w) {
                for k in ["email", "email_status", "email_check", "email_checked_at"] {
                    write[k] = Value::Null;
                }
            }
        }
        if let Some(w) = write["email"].as_str() {
            taken.insert(w.to_string());
        }
        write["kind"] = json!("business");
        write["consent"] = json!("none");
        inserts.push(write);
    }
    if let Some(s) = &outcome.sources {
        let mut drafts: Vec<SignalDraft> = s["signals"].as_array().into_iter().flatten().map(SignalDraft::from_json).collect();
        drafts.sort_by(|a, b| b.strength.unwrap_or(0.0).total_cmp(&a.strength.unwrap_or(0.0)));
        signals.extend(drafts);
    }

    let mut statuses: Vec<String> = outcome.people.iter().filter_map(|p| p.email.as_ref().map(|e| e.status.clone())).collect();
    if let Some((_, c)) = &outcome.company_email {
        statuses.push(super::verify::to_db_status(&c.status).to_string());
    }
    statuses.extend(existing.iter().filter_map(|c| c["email_status"].as_str().filter(|s| !s.is_empty()).map(str::to_string)));
    statuses.sort_by_key(|s| std::cmp::Reverse(status_rank(s)));
    let best = statuses.into_iter().next();
    let people_count: HashSet<String> = outcome.people.iter().map(|p| key_of(&p.name)).chain(existing.iter().map(|c| key_of(c["full_name"].as_str().or(c["id"].as_str()).unwrap_or("")))).collect();
    let pick = |k: &str| patch.get(k).and_then(Value::as_str).map(str::to_string).or_else(|| company[k].as_str().map(str::to_string));
    let fields = &company["profile"]["fields"];
    let profile_fields = (company["profile"].is_object() && truthy(fields)).then(|| {
        (fields["business_model"]["items"][0]["value"].as_str().map(str::to_string), fields["industries_served"]["items"].as_array().map(|a| a.iter().map(|i| i["value"].as_str().unwrap_or("").to_string()).collect()).unwrap_or_default())
    });
    let employees = &registry_facts["employees"];
    let input = ScoreInput {
        category: pick("category"),
        city: company["city"].as_str().map(str::to_string),
        country: company["country"].as_str().map(str::to_string),
        address: pick("address"),
        website: company["website"].as_str().map(str::to_string),
        email: pick("email"),
        phone: pick("phone"),
        tech: tech.iter().map(|t| (t["name"].as_str().unwrap_or("").to_string(), t["group"].as_str().map(str::to_string))).collect(),
        people_count: people_count.len(),
        best_email_status: best,
        employees: if employees["count"].is_null() { Value::Null } else { employees["count"].clone() },
        employees_source: employees["source"].as_str().map(str::to_string),
        hiring: match &outcome.hiring {
            Some(h) => h.clone(),
            None => Some(company["hiring"].clone()).filter(|h| !h.is_null()),
        },
        lookalike: company.get("lookalike").and_then(|l| if l.is_null() { None } else { read_lookalike(l) }),
        name: company["name"].as_str().map(str::to_string),
        domain: company["domain"].as_str().map(str::to_string),
        region: None,
        industry_text: None,
        tech_read: facts.is_some(),
        profile: profile_fields,
    };
    let score = score_lead(&input, profile);
    patch.insert("fit_score".into(), jn(score.score));
    patch.insert("score_reasons".into(), Value::Array(score.reasons.iter().map(|r| r.to_json()).collect()));
    patch.insert("profile_excluded".into(), json!(score.excluded.as_ref().map(|e| e.text.clone())));
    patch.insert("scored_at".into(), json!(at));
    patch.insert("updated_at".into(), json!(at));

    let ce_counts = outcome.company_email.as_ref().is_some_and(|(a, c)| c.status != "invalid" && !outcome.people.iter().any(|p| p.email.as_ref().is_some_and(|e| e.address.to_lowercase() == a.to_lowercase())));
    let mut summary = json!({
        "people_found": outcome.people.len(),
        "people_added": inserts.len(),
        "emails_found": outcome.people.iter().filter(|p| p.email.as_ref().is_some_and(|e| e.status != "invalid")).count() + usize::from(ce_counts),
        "phones_found": facts.and_then(|f| f["phones"].as_array()).map(Vec::len).unwrap_or(0) + outcome.people.iter().filter(|p| p.phone.is_some()).count(),
        "verified": outcome.people.iter().filter(|p| p.email.as_ref().is_some_and(|e| e.status == "valid")).count(),
        "pattern": outcome.pattern.as_ref().map(|p| p.pattern.clone()),
        "score": jn(score.score),
    });
    if let Some(h) = &outcome.hiring {
        summary["open_roles"] = h.as_ref().map(|h| h["open_roles"].clone()).filter(|v| !v.is_null()).unwrap_or(json!(0));
    }
    if !signals.is_empty() {
        summary["signals"] = json!(signals.len().min(8));
    }
    if outcome.website_not_found {
        summary["website_found"] = json!(false);
    }
    signals.truncate(8);
    EnrichmentWrite { company_patch: patch, inserts, updates, log, score, cost_credits: outcome.cost_credits, signals, checks, summary }
}

fn js_text(v: &Value) -> String {
    match v {
        Value::String(s) => s.clone(),
        Value::Null => "null".into(),
        other => other.to_string(),
    }
}

/// "Found 1 person, 2 emails (1 verified) and 1 phone."
pub fn enrichment_sentence(s: &Value) -> String {
    let n = |k: &str| s[k].as_f64().unwrap_or(0.0);
    let count = |x: f64, one: &str, many: &str| format!("{} {}", jn(x), if x == 1.0 { one } else { many });
    let mut parts = vec![count(n("people_found"), "person", "people"), format!("{}{}", count(n("emails_found"), "email", "emails"), if n("verified") > 0.0 { format!(" ({} verified)", jn(n("verified"))) } else { String::new() })];
    if n("phones_found") > 0.0 {
        parts.push(count(n("phones_found"), "phone", "phones"));
    }
    let list = if parts.len() > 2 { format!("{} and {}", parts[..parts.len() - 1].join(", "), parts[parts.len() - 1]) } else { parts.join(" and ") };
    format!("{}Found {list}.", if s["website_found"] == json!(false) { "Website not found. " } else { "" })
}
