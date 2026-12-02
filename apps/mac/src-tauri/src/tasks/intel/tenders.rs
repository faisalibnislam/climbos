//! Open tenders and RFPs: packages/leads/src/intel-sources/tenders.ts (SAM.gov with the admin's key, TED, Find a
//! Tender and Contracts Finder: each notice read as published, matched to a workspace's offer terms or its tracked
//! companies as the buyer, the tender signal), gov-awards.ts sameCompanyName and apps/worker/src/tasks/tender-watch.ts
//! (the `tender_watch` kind).

use std::collections::HashSet;

use serde_json::{json, Map, Value};

use super::news::strip_accents;
use super::signals::{insert_signals, load_intel_flags, load_intent_context, platform_secret, record_source_run, source_cursor, source_run_only, track_source_run, SourceRun};
use super::sources::{iso, js_date, ordered_json, real_now, real_sleep, Now, SourceClient, SourceInfo, SourceRequest, Sleep};
use super::words::{term_matches, Term};
use super::{cut, jn, len16, round, squash, text_of, thousands, to_fixed, trim};
use crate::db::DbError;
use crate::js_re;
use crate::tasks::db::Tx;
use crate::tasks::{TaskCtx, TaskFuture, TaskResult};

pub const TENDER_SOURCES: [&str; 4] = ["sam_gov", "ted", "find_a_tender", "contracts_finder"];

pub fn adapter(source: &str) -> SourceInfo {
    match source {
        "sam_gov" => SourceInfo { id: "sam_gov", name: "SAM.gov", requests: 1, per_ms: 2_000, attempts: 2, base_ms: 5_000, max_wait_ms: 30_000 },
        "ted" => SourceInfo { id: "ted", name: "TED", requests: 1, per_ms: 1_000, attempts: 3, base_ms: 5_000, max_wait_ms: 60_000 },
        "find_a_tender" => SourceInfo { id: "find_a_tender", name: "Find a Tender", requests: 1, per_ms: 1_000, attempts: 3, base_ms: 5_000, max_wait_ms: 120_000 },
        _ => SourceInfo { id: "contracts_finder", name: "Contracts Finder", requests: 1, per_ms: 2_000, attempts: 2, base_ms: 10_000, max_wait_ms: 60_000 },
    }
}

#[derive(Debug, Clone, PartialEq)]
pub struct Tender {
    pub source: String,
    pub notice_id: String,
    pub title: String,
    pub description: Option<String>,
    pub buyer: Option<String>,
    pub buyer_id: Option<String>,
    pub country: Option<String>,
    pub location: Option<String>,
    pub cpv: Vec<String>,
    pub naics: Vec<String>,
    pub categories: Vec<String>,
    pub procedure: Option<String>,
    pub notice_type: Option<String>,
    pub requirements: Option<String>,
    pub budget: (Option<f64>, Option<f64>, Option<String>),
    pub published_at: Option<String>,
    pub deadline_at: Option<String>,
    pub status: String,
    pub url: String,
}

impl Tender {
    pub fn budget_json(&self) -> Value {
        json!({ "amount": self.budget.0.map(jn), "max": self.budget.1.map(jn), "currency": self.budget.2 })
    }
    pub fn to_json(&self) -> Value {
        json!({
            "source": self.source, "noticeId": self.notice_id, "title": self.title, "description": self.description, "buyer": self.buyer, "buyerId": self.buyer_id,
            "country": self.country, "location": self.location, "cpv": self.cpv, "naics": self.naics, "categories": self.categories, "procedure": self.procedure,
            "noticeType": self.notice_type, "requirements": self.requirements, "budget": self.budget_json(), "publishedAt": self.published_at, "deadlineAt": self.deadline_at,
            "status": self.status, "url": self.url,
        })
    }
    pub fn from_json(v: &Value) -> Tender {
        let s = |k: &str| v[k].as_str().map(str::to_string);
        Tender {
            source: s("source").unwrap_or_default(),
            notice_id: s("noticeId").unwrap_or_default(),
            title: s("title").unwrap_or_default(),
            description: s("description"),
            buyer: s("buyer"),
            buyer_id: s("buyerId"),
            country: s("country"),
            location: s("location"),
            cpv: super::strings(&v["cpv"]),
            naics: super::strings(&v["naics"]),
            categories: super::strings(&v["categories"]),
            procedure: s("procedure"),
            notice_type: s("noticeType"),
            requirements: s("requirements"),
            budget: (v["budget"]["amount"].as_f64(), v["budget"]["max"].as_f64(), v["budget"]["currency"].as_str().map(str::to_string)),
            published_at: s("publishedAt"),
            deadline_at: s("deadlineAt"),
            status: s("status").unwrap_or_default(),
            url: s("url").unwrap_or_default(),
        }
    }
}

// ---------------------------------------------------------------- helpers

/// `str`: text with spaces squashed, at most `max`; None for anything else, blank or "null".
fn st(v: &Value, max: usize) -> Option<String> {
    let s = trim(&squash(v.as_str()?)).to_string();
    (!s.is_empty() && s != "null").then(|| cut(&s, max))
}

fn num(v: &Value) -> Option<f64> {
    let n = match v {
        Value::Number(n) => n.as_f64()?,
        Value::String(s) if !trim(s).is_empty() => crate::tasks::js::number(Some(v)),
        _ => return None,
    };
    (n.is_finite() && n >= 0.0).then_some(n)
}

fn arr(v: &Value) -> Vec<Value> {
    match v {
        Value::Array(a) => a.clone(),
        Value::Null => vec![],
        x => vec![x.clone()],
    }
}

fn uniq(xs: impl IntoIterator<Item = Option<String>>) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for x in xs.into_iter().flatten() {
        if !x.is_empty() && !out.contains(&x) {
            out.push(x);
        }
    }
    out
}

fn truthy(v: &Value) -> bool {
    !matches!(v, Value::Null | Value::Bool(false)) && v != &json!("") && v != &json!(0)
}

/// A date or date-time as published as ISO (a bare date with a zone: noon UTC that day), None when unreadable.
pub fn tender_date(raw: &Value) -> Option<String> {
    let s = trim(raw.as_str().unwrap_or(""));
    if s.is_empty() {
        return None;
    }
    if let Some(c) = js_re!(r"^(\d{4}-\d{2}-\d{2})(?:Z|[+-]\d{2}:\d{2})?$").captures(s) {
        return Some(format!("{}T12:00:00.000Z", &c[1]));
    }
    js_date(s).map(iso)
}

const ISO3: &[(&str, &str)] = &[
    ("AUT", "AT"), ("BEL", "BE"), ("BGR", "BG"), ("HRV", "HR"), ("CYP", "CY"), ("CZE", "CZ"), ("DNK", "DK"), ("EST", "EE"), ("FIN", "FI"), ("FRA", "FR"), ("DEU", "DE"), ("GRC", "GR"), ("HUN", "HU"),
    ("IRL", "IE"), ("ITA", "IT"), ("LVA", "LV"), ("LTU", "LT"), ("LUX", "LU"), ("MLT", "MT"), ("NLD", "NL"), ("POL", "PL"), ("PRT", "PT"), ("ROU", "RO"), ("SVK", "SK"), ("SVN", "SI"), ("ESP", "ES"),
    ("SWE", "SE"), ("NOR", "NO"), ("ISL", "IS"), ("LIE", "LI"), ("CHE", "CH"), ("GBR", "GB"), ("USA", "US"), ("MKD", "MK"), ("MNE", "ME"), ("SRB", "RS"), ("ALB", "AL"), ("UKR", "UA"), ("MDA", "MD"),
    ("GEO", "GE"), ("TUR", "TR"), ("BIH", "BA"), ("XKX", "XK"),
];

pub fn iso2(code: &Value) -> Option<String> {
    let c = code.as_str().map(|s| trim(s).to_uppercase()).unwrap_or_default();
    if js_re!(r"^[A-Z]{2}$").is_match(&c) {
        return Some(if c == "UK" { "GB".into() } else { c });
    }
    ISO3.iter().find(|(k, _)| *k == c).map(|(_, v)| v.to_string())
}

/// A multilingual TED value: English first, else the first language.
fn lang(v: &Value, max: usize) -> Option<String> {
    if v.is_string() {
        return st(v, max);
    }
    let o = v.as_object()?;
    let pick = o.get("eng").or(o.get("ENG")).or(o.values().next())?;
    st(if let Value::Array(a) = pick { a.first().unwrap_or(&Value::Null) } else { pick }, max)
}

// ---------------------------------------------------------------- SAM.gov

pub const SAM_API: &str = "https://api.sam.gov/opportunities/v2/search";

fn sam_day(iso: &str) -> String {
    let d = cut(iso, 10);
    let p: Vec<&str> = d.split('-').collect();
    format!("{}/{}/{}", p.get(1).unwrap_or(&""), p.get(2).unwrap_or(&""), p.first().unwrap_or(&""))
}

/// The search URL (the key is a query parameter: this URL is never logged).
pub fn sam_search_url(api_key: &str, from_iso: &str, to_iso: &str, page: u32) -> String {
    let mut u = url::Url::parse(SAM_API).unwrap_or_else(|_| unreachable!());
    {
        let mut q = u.query_pairs_mut();
        q.append_pair("api_key", api_key).append_pair("postedFrom", &sam_day(from_iso)).append_pair("postedTo", &sam_day(to_iso));
        for p in ["o", "k", "p", "r"] {
            q.append_pair("ptype", p);
        }
        q.append_pair("limit", "1000").append_pair("offset", &page.to_string());
    }
    u.to_string()
}

fn component(s: &str) -> String {
    super::search::urlencoding(s)
}

pub fn parse_sam_gov(body: &Value) -> Vec<Tender> {
    let mut out = Vec::new();
    for r in arr(&body["opportunitiesData"]) {
        let (Some(id), Some(title)) = (st(&r["noticeId"], 200), st(&r["title"], 500)) else { continue };
        let path: Vec<String> = st(&r["fullParentPathName"], 400).map(|p| p.split('.').map(|s| trim(s).to_string()).filter(|s| !s.is_empty()).collect()).unwrap_or_default();
        let dept = st(&r["department"], 500).or_else(|| path.first().cloned());
        let office = st(&r["office"], 500).or_else(|| (path.len() > 1).then(|| path[path.len() - 1].clone()));
        let pop = &r["placeOfPerformance"];
        let place = [st(&pop["city"]["name"], 500), st(&pop["state"]["code"], 500).or_else(|| st(&pop["state"]["name"], 500))].into_iter().flatten().collect::<Vec<_>>().join(", ");
        let typ = st(&r["type"], 500);
        let awarded = typ.as_deref().is_some_and(|t| js_re!(r"award", i).is_match(t));
        let ui = st(&r["uiLink"], 2000);
        let buyer = [dept.clone(), office.filter(|o| Some(o) != dept.as_ref())].into_iter().flatten().collect::<Vec<_>>().join(" › ");
        let psc = st(&r["classificationCode"], 10);
        out.push(Tender {
            source: "sam_gov".into(),
            notice_id: id.clone(),
            title,
            description: None,
            buyer: Some(buyer).filter(|b| !b.is_empty()),
            buyer_id: st(&r["fullParentPathCode"], 200),
            country: iso2(&pop["country"]["code"]).or(Some("US".into())),
            location: Some(place).filter(|p| !p.is_empty()),
            cpv: vec![],
            naics: uniq(arr(&r["naicsCode"]).iter().map(|x| st(x, 10))),
            categories: uniq([psc.map(|p| format!("PSC {p}"))]),
            procedure: st(&r["baseType"], 200),
            notice_type: typ,
            requirements: st(&r["typeOfSetAsideDescription"], 1000),
            budget: (None, None, None),
            published_at: tender_date(&r["postedDate"]),
            deadline_at: tender_date(&r["responseDeadLine"]),
            status: if awarded { "awarded" } else if st(&r["active"], 500).as_deref() == Some("No") { "closed" } else { "open" }.into(),
            url: match ui.filter(|u| js_re!(r"^https?://").is_match(u)) {
                Some(u) => u.replacen("://beta.sam.gov/", "://sam.gov/", 1),
                None => format!("https://sam.gov/opp/{}/view", component(&id)),
            },
        });
    }
    out
}

/// What a source read: the notices, the total it said it had (if it says), and the pages asked.
pub struct Read {
    pub tenders: Vec<Tender>,
    pub total: Option<f64>,
}

type ReadResult = Result<Read, String>;

async fn read_sam_gov(client: &SourceClient, api_key: &str, from_iso: &str, to_iso: &str, max_pages: u32) -> ReadResult {
    let mut tenders = Vec::new();
    let mut total = None;
    for page in 0..max_pages {
        let (_, body) = client.json(&SourceRequest { url: sam_search_url(api_key, from_iso, to_iso, page), timeout_ms: Some(60_000), max_bytes: Some(30_000_000), ..Default::default() }).await.map_err(|e| e.message)?;
        let body = body.unwrap_or(Value::Null);
        total = num(&body["totalRecords"]);
        let got = parse_sam_gov(&body);
        let n = got.len();
        tenders.extend(got);
        if n < 1000 || total.is_some_and(|t| tenders.len() as f64 >= t) {
            break;
        }
    }
    Ok(Read { tenders, total })
}

// ---------------------------------------------------------------- TED

pub const TED_API: &str = "https://api.ted.europa.eu/v3/notices/search";
pub const TED_FIELDS: [&str; 16] = [
    "publication-number", "notice-title", "buyer-name", "buyer-country", "classification-cpv", "deadline-receipt-tender-date-lot", "estimated-value-lot", "estimated-value-cur-lot", "estimated-value-proc", "estimated-value-cur-proc",
    "procedure-type", "notice-type", "place-of-performance-country-lot", "publication-date", "links", "description-lot",
];
const TED_NOTICE_TYPES: [&str; 5] = ["cn-standard", "cn-social", "cn-desg", "pin-cfc-standard", "pin-cfc-social"];

/// TED's expert query: published since `from_iso`, calls for competition only, any of the phrases in the full text.
pub fn ted_query(from_iso: &str, phrases: &[String]) -> String {
    let pd = cut(from_iso, 10).replace('-', "");
    let mut ft: Vec<String> = Vec::new();
    for p in phrases {
        let p = trim(&squash(&js_re!(r#"["\\]"#).replace_all(p, " "))).to_string();
        if len16(&p) >= 2 && !ft.contains(&p) {
            ft.push(p);
        }
    }
    let ft: Vec<String> = ft.into_iter().take(40).map(|p| format!("FT~\"{p}\"")).collect();
    let extra = if ft.is_empty() { String::new() } else { format!(" AND ({})", ft.join(" OR ")) };
    format!("PD>={pd} AND notice-type IN ({}){extra}", TED_NOTICE_TYPES.join(" "))
}

pub fn parse_ted(body: &Value) -> Vec<Tender> {
    let mut out = Vec::new();
    for n in arr(&body["notices"]) {
        let (Some(id), Some(title)) = (st(&n["publication-number"], 100), lang(&n["notice-title"], 500)) else { continue };
        let lots: Vec<f64> = arr(&n["estimated-value-lot"]).iter().filter_map(num).collect();
        let proc = num(arr(&n["estimated-value-proc"]).first().unwrap_or(&Value::Null));
        let mut deadlines: Vec<String> = arr(&n["deadline-receipt-tender-date-lot"]).iter().filter_map(tender_date).collect();
        deadlines.sort_by(|a, b| super::cmp16(a, b));
        let typ = st(&n["notice-type"], 100);
        let url = st(&n["links"]["html"]["ENG"], 2000).unwrap_or_else(|| format!("https://ted.europa.eu/en/notice/-/detail/{}", component(&id)));
        out.push(Tender {
            source: "ted".into(),
            notice_id: id,
            title,
            description: lang(&n["description-lot"], 1500),
            buyer: lang(&n["buyer-name"], 300),
            buyer_id: None,
            country: iso2(arr(&n["buyer-country"]).first().unwrap_or(&Value::Null)),
            location: Some(uniq(arr(&n["place-of-performance-country-lot"]).iter().map(iso2)).join(", ")).filter(|l| !l.is_empty()),
            cpv: uniq(arr(&n["classification-cpv"]).iter().map(|c| st(c, 12))).into_iter().take(50).collect(),
            naics: vec![],
            categories: vec![],
            procedure: st(&n["procedure-type"], 200),
            notice_type: typ.clone(),
            requirements: None,
            budget: (proc.or_else(|| (!lots.is_empty()).then(|| lots.iter().sum())), None, st(&n["estimated-value-cur-proc"], 3).or_else(|| st(arr(&n["estimated-value-cur-lot"]).first().unwrap_or(&Value::Null), 3))),
            published_at: tender_date(&n["publication-date"]),
            deadline_at: deadlines.first().cloned(),
            status: if typ.as_deref().is_some_and(|t| t.starts_with("pin-")) { "planned" } else { "open" }.into(),
            url,
        });
    }
    out
}

async fn read_ted(client: &SourceClient, from_iso: &str, phrases: &[String], max_pages: u32) -> ReadResult {
    let mut tenders = Vec::new();
    let mut token: Option<String> = None;
    let mut total = None;
    for _ in 0..max_pages {
        let mut pairs = vec![("query", json!(ted_query(from_iso, phrases))), ("fields", json!(TED_FIELDS)), ("limit", json!(100)), ("scope", json!("ACTIVE")), ("paginationMode", json!("ITERATION"))];
        if let Some(t) = &token {
            pairs.push(("iterationNextToken", json!(t)));
        }
        let req = SourceRequest { url: TED_API.into(), method: Some("POST"), body: Some(ordered_json(&pairs)), content_type: Some("application/json".into()), timeout_ms: Some(60_000), max_bytes: Some(30_000_000), ..Default::default() };
        let (_, body) = client.json(&req).await.map_err(|e| e.message)?;
        let body = body.unwrap_or(Value::Null);
        total = num(&body["totalNoticeCount"]);
        let got = parse_ted(&body);
        let n = got.len();
        tenders.extend(got);
        token = st(&body["iterationNextToken"], 2000);
        if token.is_none() || n < 100 {
            break;
        }
    }
    Ok(Read { tenders, total })
}

// ---------------------------------------------------------------- Find a Tender (OCDS)

pub const FIND_A_TENDER_API: &str = "https://www.find-tender.service.gov.uk/api/1.0/ocdsReleasePackages";

fn ocds_status(s: &str) -> Option<&'static str> {
    Some(match s {
        "planning" | "planned" => "planned",
        "active" => "open",
        "cancelled" | "withdrawn" => "cancelled",
        "unsuccessful" | "complete" => "closed",
        _ => return None,
    })
}

pub fn parse_find_a_tender(body: &Value) -> Vec<Tender> {
    let mut out = Vec::new();
    for r in arr(&body["releases"]) {
        let tender = &r["tender"];
        let (Some(id), Some(title)) = (st(&r["id"], 100), st(&tender["title"], 500)) else { continue };
        if !arr(&r["tag"]).contains(&json!("tender")) {
            continue;
        }
        let buyer = &r["buyer"];
        let parties = arr(&r["parties"]);
        let party = parties.iter().find(|p| arr(&p["roles"]).contains(&json!("buyer")));
        let address = party.map(|p| p["address"].clone()).unwrap_or(Value::Null);
        let country = if st(&address["countryName"], 500).as_deref() == Some("United Kingdom") { Some("GB".to_string()) } else { iso2(&address["country"]) };
        let items = arr(&tender["items"]);
        let mut classes: Vec<Value> = vec![tender["classification"].clone()];
        for it in &items {
            classes.push(it["classification"].clone());
            classes.extend(arr(&it["additionalClassifications"]));
        }
        let cpv: Vec<&Value> = classes.iter().filter(|c| truthy(c) && st(&c["scheme"], 500).as_deref() == Some("CPV")).collect();
        let regions = items.iter().flat_map(|it| arr(&it["deliveryAddresses"]).iter().map(|a| st(&a["region"], 20)).collect::<Vec<_>>());
        let (value, min) = (&tender["value"], &tender["minValue"]);
        out.push(Tender {
            source: "find_a_tender".into(),
            notice_id: id.clone(),
            title,
            description: st(&tender["description"], 1500),
            buyer: st(&buyer["name"], 300),
            buyer_id: st(&buyer["id"], 200),
            country: country.or(Some("GB".into())),
            location: Some(uniq(regions).join(", ")).filter(|l| !l.is_empty()),
            cpv: uniq(cpv.iter().map(|c| st(&c["id"], 12))).into_iter().take(50).collect(),
            naics: vec![],
            categories: uniq(cpv.iter().map(|c| st(&c["description"], 120))).into_iter().take(20).collect(),
            procedure: st(&tender["procurementMethodDetails"], 200).or_else(|| st(&tender["procurementMethod"], 200)),
            notice_type: Some("tender".into()),
            requirements: st(&tender["submissionMethodDetails"], 1000),
            budget: (num(&min["amount"]).or_else(|| num(&value["amount"])), num(&min["amount"]).and_then(|_| num(&value["amount"])), st(&value["currency"], 3).or_else(|| st(&min["currency"], 3))),
            published_at: tender_date(&r["date"]),
            deadline_at: tender_date(&tender["tenderPeriod"]["endDate"]),
            status: st(&tender["status"], 500).and_then(|s| ocds_status(&s)).unwrap_or("open").into(),
            url: format!("https://www.find-tender.service.gov.uk/Notice/{}", component(&id)),
        });
    }
    out
}

async fn read_find_a_tender(client: &SourceClient, from_iso: &str, max_pages: u32) -> ReadResult {
    let mut tenders = Vec::new();
    let mut url = Some(format!("{FIND_A_TENDER_API}?stages=tender&limit=100&updatedFrom={}", component(&cut(from_iso, 19))));
    let mut pages = 0;
    while let Some(u) = url.take() {
        if pages >= max_pages {
            break;
        }
        let (_, body) = client.json(&SourceRequest { url: u, timeout_ms: Some(60_000), max_bytes: Some(30_000_000), ..Default::default() }).await.map_err(|e| e.message)?;
        let body = body.unwrap_or(Value::Null);
        pages += 1;
        tenders.extend(parse_find_a_tender(&body));
        url = st(&body["links"]["next"], 4000).filter(|n| n.starts_with(&format!("{FIND_A_TENDER_API}?")));
    }
    Ok(Read { tenders, total: None })
}

// ---------------------------------------------------------------- Contracts Finder

pub const CONTRACTS_FINDER_SEARCH: &str = "https://www.contractsfinder.service.gov.uk/api/rest/2/search_notices/json";

fn decode(s: Option<String>) -> Option<String> {
    s.map(|s| s.replace("&amp;", "&").replace("&#39;", "'").replace("&quot;", "\""))
}

pub fn parse_contracts_finder_open(body: &Value) -> Vec<Tender> {
    let mut out = Vec::new();
    for n in arr(&body["noticeList"]) {
        let i = &n["item"];
        let (Some(id), Some(title)) = (st(&i["id"], 100), decode(st(&i["title"], 500))) else { continue };
        let status = st(&i["noticeStatus"], 500);
        let typ = st(&i["noticeType"], 100);
        let (low, high) = (num(&i["valueLow"]), num(&i["valueHigh"]));
        let pos = |x: Option<f64>| x.filter(|v| *v > 0.0);
        let cpv_text = st(&i["cpvCodes"], 600).unwrap_or_default();
        out.push(Tender {
            source: "contracts_finder".into(),
            notice_id: id.clone(),
            title,
            description: decode(st(&i["description"], 1500)),
            buyer: decode(st(&i["organisationName"], 300)),
            buyer_id: None,
            country: Some("GB".into()),
            location: st(&i["regionText"], 300),
            cpv: uniq(js_re!(r"[\s,]+").split(&cpv_text).map(|c| Some(c.to_string()))).into_iter().filter(|c| js_re!(r"^\d{8}$").is_match(c)).take(50).collect(),
            naics: vec![],
            categories: uniq([decode(st(&i["cpvDescription"], 200))]),
            procedure: None,
            notice_type: typ.clone(),
            requirements: (i["isSuitableForSme"] == json!(true)).then(|| "Suitable for SMEs".to_string()),
            budget: (
                pos(low).or(pos(high)),
                match (pos(low), pos(high)) {
                    (Some(l), Some(h)) if h != l => Some(h),
                    _ => None,
                },
                (low.is_some_and(|v| v != 0.0) || high.is_some_and(|v| v != 0.0)).then(|| "GBP".to_string()),
            ),
            published_at: tender_date(&i["publishedDate"]),
            deadline_at: tender_date(&i["deadlineDate"]),
            status: if typ.as_deref() == Some("Pipeline") {
                "planned"
            } else {
                match status.as_deref() {
                    Some("Open") => "open",
                    Some("Awarded") => "awarded",
                    Some("Withdrawn") => "cancelled",
                    _ => "closed",
                }
            }
            .into(),
            url: format!("https://www.contractsfinder.service.gov.uk/Notice/{}", component(&id)),
        });
    }
    out
}

async fn read_contracts_finder(client: &SourceClient, from_iso: &str) -> ReadResult {
    let criteria = ordered_json(&[("statuses", json!(["Open"])), ("publishedFrom", json!(cut(from_iso, 19)))]);
    let body = format!("{{\"searchCriteria\":{criteria},\"size\":500}}");
    let req = SourceRequest { url: CONTRACTS_FINDER_SEARCH.into(), method: Some("POST"), body: Some(body), content_type: Some("application/json".into()), timeout_ms: Some(60_000), max_bytes: Some(30_000_000), ..Default::default() };
    let (_, body) = client.json(&req).await.map_err(|e| e.message)?;
    let body = body.unwrap_or(Value::Null);
    Ok(Read { tenders: parse_contracts_finder_open(&body), total: num(&body["hitCount"]) })
}

// ---------------------------------------------------------------- matching

/// gov-awards.ts govNameKeys().base: the name without its legal form or a leading "the".
pub fn gov_name_base(raw: &str) -> String {
    let s = strip_accents(raw).to_lowercase().replace("&amp;", "&").replace('&', " and ");
    let mut s = trim(&js_re!(r"[^a-z0-9]+").replace_all(&s, " ")).to_string();
    for (re, to) in [(r"\bincorporated\b", "inc"), (r"\bcorporation\b", "corp"), (r"\blimited\b", "ltd"), (r"\bcompany\b", "co"), (r"\bl\s+l\s+c\b", "llc"), (r"\bl\s+l\s+p\b", "llp"), (r"\bp\s+l\s+c\b", "plc")] {
        s = super::js_regex(re, false).replace_all(&s, to).into_owned();
    }
    const LEGAL: [&str; 27] = ["inc", "corp", "ltd", "llc", "llp", "lp", "plc", "co", "pllc", "pc", "gmbh", "ag", "sa", "sas", "sarl", "srl", "spa", "bv", "nv", "pty", "oy", "ab", "as", "aps", "kk", "lda", "cic"];
    let mut base: Vec<&str> = s.split(' ').filter(|w| !w.is_empty()).collect();
    if base.first() == Some(&"the") && base.len() > 1 {
        base.remove(0);
    }
    while base.len() > 1 && LEGAL.contains(base.last().unwrap_or(&"")) {
        base.pop();
    }
    if base.len() > 2 && base.last() == Some(&"and") {
        base.pop();
    }
    base.join(" ")
}

/// True when a candidate's name is one of the company's once legal forms are set aside.
pub fn same_company_name(names: &[String], candidate: &str) -> bool {
    let c = gov_name_base(candidate);
    if c.replace(' ', "").len() < 3 {
        return false;
    }
    names.iter().any(|n| gov_name_base(n) == c)
}

#[derive(Debug, Clone, PartialEq)]
pub struct TenderMatch {
    pub score: f64,
    pub terms: Vec<String>,
    pub reason: String,
}

/// How well a tender fits a workspace's offer terms (title counts most); None when nothing matches or it's over.
pub fn match_tender(t: &Tender, terms: &[Term]) -> Option<TenderMatch> {
    if terms.is_empty() || ["closed", "awarded", "cancelled"].contains(&t.status.as_str()) {
        return None;
    }
    let other = std::iter::once(t.description.clone().unwrap_or_default()).chain(t.categories.iter().cloned()).collect::<Vec<_>>().join(" \n ");
    let (mut in_title, mut in_other) = (Vec::new(), Vec::new());
    for term in terms {
        if term_matches(term, &t.title) {
            in_title.push(term.phrase.clone());
        } else if term_matches(term, &other) {
            in_other.push(term.phrase.clone());
        }
    }
    if in_title.is_empty() && in_other.is_empty() {
        return None;
    }
    let score = (0.45 * in_title.len() as f64 + 0.2 * in_other.len() as f64).min(1.0);
    let where_ = if in_title.is_empty() { "in the description" } else { "in the title" };
    let all: Vec<String> = in_title.into_iter().chain(in_other).take(20).collect();
    let named = all.iter().take(3).map(|x| format!("\"{x}\"")).collect::<Vec<_>>().join(", ");
    Some(TenderMatch { score: round(score * 100.0) / 100.0, terms: all, reason: cut(&format!("Mentions {named} {where_}"), 300) })
}

/// The workspace companies a tender's buyer is ("Department › Office" checked part by part).
pub fn buyer_matches(t: &Tender, companies: &[(String, Vec<String>)]) -> Vec<String> {
    let Some(buyer) = t.buyer.as_deref().filter(|b| !b.is_empty()) else { return vec![] };
    let parts: Vec<&str> = buyer.split(" › ").collect();
    companies.iter().filter(|(_, names)| parts.iter().any(|p| same_company_name(names, p))).map(|(id, _)| id.clone()).collect()
}

/// "€240,000", "£6M", None when no budget was published.
pub fn format_budget(b: &(Option<f64>, Option<f64>, Option<String>)) -> Option<String> {
    let (Some(amount), Some(cur)) = (b.0, b.2.as_deref().filter(|c| !c.is_empty())) else { return None };
    let pre = match cur {
        "GBP" => "£".to_string(),
        "EUR" => "€".to_string(),
        "USD" => "$".to_string(),
        c => format!("{c} "),
    };
    let f = |n: f64| {
        if n >= 1e9 {
            format!("{}B", to_fixed(n / 1e9, 1).trim_end_matches(".0"))
        } else if n >= 1e6 {
            format!("{}M", to_fixed(n / 1e6, 1).trim_end_matches(".0"))
        } else {
            thousands(round(n))
        }
    };
    Some(match b.1.filter(|m| *m != 0.0) {
        Some(max) => format!("{pre}{}–{pre}{}", f(amount), f(max)),
        None => format!("{pre}{}", f(amount)),
    })
}

/// A tender signal for a tracked company that is the buyer.
pub fn tender_signal(t: &Tender, m: Option<&TenderMatch>) -> super::signals::SignalDraft {
    let budget = format_budget(&t.budget).map(|b| format!(", {b}")).unwrap_or_default();
    let deadline = t.deadline_at.as_deref().filter(|d| !d.is_empty()).map(|d| format!(" (deadline {})", cut(d, 10))).unwrap_or_default();
    let detail = json!({
        "notice_id": t.notice_id, "tender_source": t.source, "status": t.status, "deadline": t.deadline_at, "budget": t.budget_json(),
        "cpv": t.cpv.iter().take(10).collect::<Vec<_>>(), "naics": t.naics, "procedure": t.procedure, "matched_terms": m.map(|m| m.terms.clone()).unwrap_or_default(),
    });
    let mut s = super::signals::SignalDraft::new("tender", cut(&format!("Published a tender: {}{budget}{deadline}", t.title), 300), detail);
    s.reason = Some(cut(&match m {
        Some(m) => format!("Tender that fits your offer: {}", m.terms.iter().take(2).cloned().collect::<Vec<_>>().join(", ")),
        None => format!("Asking for offers ({})", adapter(&t.source).name),
    }, 200));
    s.strength = Some(if m.is_some() { 0.9 } else { 0.75 });
    s.event_at = t.published_at.clone();
    s.source = Some(t.source.clone());
    s.source_url = Some(t.url.clone());
    s.dedupe_key = Some(format!("tender:{}:{}", t.source, t.notice_id));
    s
}

// ---------------------------------------------------------------- the task (apps/worker/src/tasks/tender-watch.ts)

pub const TENDER_FIRST_DAYS: f64 = 14.0;
pub const TENDER_MAX_DAYS: f64 = 30.0;
pub const TENDER_KEEP_DAYS: i64 = 60;
pub const MENTION_KEEP_DAYS: i64 = 180;
const DAY_MS: f64 = 86_400_000.0;

fn pages(source: &str) -> u32 {
    match source {
        "sam_gov" => 3,
        "ted" => 10,
        "find_a_tender" => 20,
        _ => 1,
    }
}

fn label(source: &str) -> &'static str {
    match source {
        "sam_gov" => "SAM.gov",
        "ted" => "TED",
        "find_a_tender" => "Find a Tender",
        _ => "Contracts Finder",
    }
}

fn slow(source: &str) -> &'static str {
    match source {
        "sam_gov" => "SAM.gov allows few requests a day, so it reads at most three pages",
        "ted" => "TED is asked once a second for each of your offer phrases",
        "find_a_tender" => "Find a Tender sends 100 notices a page and asks us to wait when busy",
        _ => "Contracts Finder answers in one large request, which can take a minute",
    }
}

/// Where to start reading: the last good run (two hours' overlap), never further back than TENDER_MAX_DAYS.
pub fn tender_from(cursor: &Value, now: f64) -> String {
    let last = cursor["since"].as_str().and_then(js_date);
    let from = match last {
        Some(l) => (l - 2.0 * 3_600_000.0).max(now - TENDER_MAX_DAYS * DAY_MS),
        None => now - TENDER_FIRST_DAYS * DAY_MS,
    };
    iso(from)
}

pub struct Workspace {
    pub id: String,
    pub terms: Vec<Term>,
    pub companies: Vec<(String, Vec<String>)>,
}

/// Active workspaces with something to match: offer terms, or companies they track (deals, lists, warm).
async fn load_workspaces(q: &Tx) -> Result<Vec<Workspace>, DbError> {
    let ids: Vec<String> = q.query("select id from public.workspaces where suspended_at is null order by id", &[]).await?.iter().filter_map(|r| text_of(&r["id"])).collect();
    let mut out = Vec::new();
    for id in ids {
        let ctx = load_intent_context(q, &id).await?;
        let off = ctx.off.contains("tender");
        if off && ctx.terms.is_empty() {
            continue;
        }
        let rows = q
            .query(
                "select c.id, c.name, c.facts -> 'legal_name' ->> 'value' as legal
         from public.companies c
         where c.workspace_id = $1 and (
           exists (select 1 from public.deals d where d.company_id = c.id and d.workspace_id = c.workspace_id and d.stage in ('lead', 'qualified', 'booked'))
           or exists (select 1 from public.lead_list_members m where m.company_id = c.id and m.workspace_id = c.workspace_id)
           or c.intent_score >= 30)
         limit 5000",
                &[json!(id)],
            )
            .await?;
        let companies = if off {
            vec![]
        } else {
            rows.iter().map(|r| (text_of(&r["id"]).unwrap_or_default(), [r["name"].as_str(), r["legal"].as_str()].into_iter().flatten().filter(|n| !n.is_empty()).map(str::to_string).collect())).collect()
        };
        out.push(Workspace { id, terms: ctx.terms, companies });
    }
    Ok(out.into_iter().filter(|w| !w.terms.is_empty() || !w.companies.is_empty()).collect())
}

fn opt_cut(s: &Option<String>, n: usize) -> Value {
    json!(s.as_deref().map(|x| cut(x, n)))
}

async fn save_tender(q: &Tx, t: &Tender) -> Result<String, DbError> {
    let currency = t.budget.2.as_deref().filter(|c| js_re!(r"^[A-Z]{3}$").is_match(c));
    let r = q
        .row(
            "insert into public.tenders (source, notice_id, title, description, buyer, buyer_id, country, location, cpv, naics, categories, procedure, notice_type, requirements,
       budget_amount, budget_max, budget_currency, published_at, deadline_at, status, url, updated_at)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9::text[], $10::text[], $11::text[], $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, now())
     on conflict (source, notice_id) do update set title = excluded.title, description = excluded.description, buyer = excluded.buyer, buyer_id = excluded.buyer_id,
       country = excluded.country, location = excluded.location, cpv = excluded.cpv, naics = excluded.naics, categories = excluded.categories, procedure = excluded.procedure,
       notice_type = excluded.notice_type, requirements = excluded.requirements, budget_amount = excluded.budget_amount, budget_max = excluded.budget_max,
       budget_currency = excluded.budget_currency, published_at = excluded.published_at, deadline_at = excluded.deadline_at, status = excluded.status, url = excluded.url, updated_at = now()
     returning id",
            &[
                json!(t.source),
                json!(cut(&t.notice_id, 200)),
                json!(cut(&t.title, 500)),
                opt_cut(&t.description, 4000),
                opt_cut(&t.buyer, 300),
                opt_cut(&t.buyer_id, 200),
                json!(t.country),
                opt_cut(&t.location, 300),
                json!(t.cpv.iter().take(50).collect::<Vec<_>>()),
                json!(t.naics.iter().take(20).collect::<Vec<_>>()),
                json!(t.categories.iter().take(20).map(|c| cut(c, 200)).collect::<Vec<_>>()),
                opt_cut(&t.procedure, 200),
                opt_cut(&t.notice_type, 100),
                opt_cut(&t.requirements, 1000),
                t.budget.0.map(jn).unwrap_or(Value::Null),
                t.budget.1.map(jn).unwrap_or(Value::Null),
                json!(currency),
                json!(t.published_at),
                json!(t.deadline_at),
                json!(t.status),
                json!(cut(&t.url, 2000)),
            ],
        )
        .await?;
    Ok(r.and_then(|r| text_of(&r["id"])).unwrap_or_default())
}

/// Matches the notices against every workspace and stores what matched: (kept tenders, matches, signals).
async fn store_matches(ctx: &TaskCtx, tenders: &[Tender], workspaces: &[Workspace]) -> Result<(u64, u64, u64), DbError> {
    let (mut kept, mut matches, mut signals) = (0, 0, 0);
    let none = HashSet::new();
    for t in tenders {
        if ctx.stopping() {
            break;
        }
        let open = t.status == "open" || t.status == "planned";
        let hits: Vec<(&Workspace, Option<TenderMatch>, Vec<String>)> = workspaces
            .iter()
            .map(|w| (w, match_tender(t, &w.terms), if open { buyer_matches(t, &w.companies) } else { vec![] }))
            .filter(|(_, m, b)| m.is_some() || !b.is_empty())
            .collect();
        if hits.is_empty() {
            continue;
        }
        let mut q = ctx.db.as_service().await?;
        let id = save_tender(&q, t).await?;
        kept += 1;
        for (w, m, buyers) in &hits {
            let reason = m.as_ref().map(|m| m.reason.clone()).unwrap_or_else(|| format!("Published by {}", t.buyer.as_deref().unwrap_or("a company you track")));
            q.query(
                "insert into public.tender_matches (workspace_id, tender_id, score, terms, reason, company_id)
           values ($1, $2, $3, $4::text[], $5, $6)
           on conflict (workspace_id, tender_id) do update set score = excluded.score, terms = excluded.terms, reason = excluded.reason,
             company_id = coalesce(excluded.company_id, tender_matches.company_id)",
                &[json!(w.id), json!(id), jn(m.as_ref().map_or(0.0, |m| m.score)), json!(m.as_ref().map(|m| m.terms.clone()).unwrap_or_default()), json!(cut(&reason, 300)), json!(buyers.first())],
            )
            .await?;
            matches += 1;
            for company in buyers.iter().take(3) {
                signals += insert_signals(&q, &w.id, Some(company), None, &[tender_signal(t, m.as_ref())], &none).await?.len() as u64;
            }
        }
        q.commit().await?;
    }
    Ok((kept, matches, signals))
}

/// Deletes tenders long past their deadline that no workspace saved, and old unsaved market mentions.
async fn prune_opportunities(q: &Tx) -> Result<(), DbError> {
    q.query(
        "delete from public.tenders t
     where coalesce(t.deadline_at, t.published_at, t.first_seen_at) < now() - make_interval(days => $1)
       and not exists (select 1 from public.tender_matches m where m.tender_id = t.id and m.status = 'saved')",
        &[json!(TENDER_KEEP_DAYS)],
    )
    .await?;
    q.query("delete from public.market_mentions where status <> 'saved' and found_at < now() - make_interval(days => $1)", &[json!(MENTION_KEEP_DAYS)]).await?;
    Ok(())
}

/// A source's run: notices read, (kept, matches, signals), and the total it said it had.
type SourceDone = (usize, (u64, u64, u64), Option<f64>);

#[derive(Clone)]
pub struct TenderOpts {
    pub sleep: Sleep,
    pub now: Now,
}

impl Default for TenderOpts {
    fn default() -> Self {
        TenderOpts { sleep: real_sleep(), now: real_now() }
    }
}

pub fn tender_watch(ctx: TaskCtx, payload: Value) -> TaskFuture {
    Box::pin(async move {
        let c = ctx.clone();
        track_source_run(&c, "tender_watch", &payload.clone(), |run| run_tender_watch(ctx, payload, run, TenderOpts::default())).await
    })
}

pub(crate) async fn run_tender_watch(ctx: TaskCtx, payload: Value, run: SourceRun, o: TenderOpts) -> TaskResult {
    let only = source_run_only(&payload);
    let now = || (o.now)();
    let (flags, sam_key, workspaces) = {
        let mut q = ctx.db.as_service().await?;
        let flags = load_intel_flags(&q).await?;
        q.commit().await?;
        let sam_key = if flags.contains("sam_gov") {
            let mut q = ctx.db.as_service().await?;
            let k = platform_secret(&q, "sam_gov", &ctx.env).await?.or_else(|| ctx.env.get("SAM_GOV_API_KEY"));
            q.commit().await?;
            k
        } else {
            None
        };
        let mut q = ctx.db.as_service().await?;
        let w = load_workspaces(&q).await?;
        q.commit().await?;
        (flags, sam_key, w)
    };
    if workspaces.is_empty() {
        ctx.log.info("tender watch: no workspace has offer terms or tracked companies", None);
        run.report("Nothing to do", Some("No workspace has offer terms or tracked companies to match tenders to."), None).await;
        return Ok(());
    }
    let mut phrases: Vec<String> = Vec::new();
    for t in workspaces.iter().flat_map(|w| w.terms.iter()) {
        if !phrases.contains(&t.phrase) {
            phrases.push(t.phrase.clone());
        }
    }
    let mut totals = Map::new();
    let sources: Vec<&str> = TENDER_SOURCES.iter().copied().filter(|s| only.as_ref().is_none_or(|o| o.iter().any(|x| x == s))).collect();
    let n = sources.len() as f64;
    for (i, source) in sources.iter().enumerate() {
        if ctx.stopping() {
            break;
        }
        let on = flags.contains(source);
        if !on || (*source == "sam_gov" && sam_key.is_none()) || (*source == "ted" && phrases.is_empty()) {
            totals.insert(source.to_string(), json!("off"));
            if only.is_some() {
                let detail = if *source == "ted" && on { "No workspace has offer terms to search TED for." } else { "This source is off or has no key." };
                run.report("Nothing to do", Some(detail), None).await;
            }
            continue;
        }
        run.report(&format!("Reading {}", label(source)), Some(slow(source)), Some(i as f64 / n * 100.0)).await;
        let started = iso(now());
        let cursor = {
            let mut q = ctx.db.as_service().await?;
            let c = source_cursor(&q, source).await?;
            q.commit().await?;
            c
        };
        let from = tender_from(&cursor, now());
        let client = SourceClient::new(adapter(source), ctx.http.clone(), o.sleep.clone(), o.now.clone());
        let attempt: Result<SourceDone, String> = async {
            let read = match *source {
                "sam_gov" => read_sam_gov(&client, sam_key.as_deref().unwrap_or(""), &from, &started, pages(source)).await?,
                "ted" => read_ted(&client, &from, &phrases, pages(source)).await?,
                "find_a_tender" => read_find_a_tender(&client, &from, pages(source)).await?,
                _ => read_contracts_finder(&client, &from).await?,
            };
            let count = read.tenders.len();
            run.report(&format!("Matching {} notices to your offers", label(source)), Some(&format!("{count} notices read")), Some((i as f64 + 0.7) / n * 100.0)).await;
            let stored = store_matches(&ctx, &read.tenders, &workspaces).await.map_err(|e| e.message)?;
            Ok((count, stored, read.total))
        }
        .await;
        let usage = client.usage().to_json();
        match attempt {
            Ok((count, (kept, matches, signals), total)) => {
                let truncated = total.is_some_and(|t| (count as f64) < t);
                let mut u = usage;
                u.insert("items".into(), json!(count));
                u.insert("kept".into(), json!(kept));
                if truncated {
                    u.insert("truncated".into(), json!(true));
                    u.insert("total".into(), total.map(jn).unwrap_or(Value::Null));
                }
                let mut q = ctx.db.as_service().await?;
                record_source_run(&q, source, true, None, Some(&json!({ "since": started })), &Value::Object(u)).await?;
                q.commit().await?;
                if truncated {
                    ctx.log.warn("tender watch: page limit reached", Some(json!({ "source": source, "read": count, "total": total.map(jn) })));
                }
                totals.insert(source.to_string(), json!({ "read": count, "kept": kept, "matches": matches, "signals": signals }));
            }
            Err(message) => {
                let mut q = ctx.db.as_service().await?;
                record_source_run(&q, source, false, Some(&message), None, &Value::Object(usage)).await?;
                q.commit().await?;
                ctx.log.warn("tender watch: source failed", Some(json!({ "source": source, "error": cut(&message, 200) })));
                totals.insert(source.to_string(), json!("failed"));
            }
        }
    }
    let mut q = ctx.db.as_service().await?;
    prune_opportunities(&q).await?;
    q.commit().await?;
    ctx.log.info("tender watch done", Some(Value::Object(totals)));
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::super::super::http::fake::FakeHttp;
    use super::super::super::http::HttpResponse;
    use super::super::super::testkit::{workspace, Kit};
    use super::super::sources::no_sleep;
    use super::*;

    #[test]
    fn reads_every_source_and_keeps_only_what_matches() {
        let Some(kit) = Kit::start() else { return };
        tauri::async_runtime::block_on(async {
            let (ws, _) = workspace(&kit, "tenders").await;
            kit.owner("insert into public.intent_settings (workspace_id, keywords) values ($1::uuid, '{payroll}')", &[json!(ws)]).await;
            let leeds = kit.owner("insert into public.companies (workspace_id, name, intent_score) values ($1::uuid, 'Leeds City Council', 40) returning id::text", &[json!(ws)]).await[0]["id"].as_str().unwrap().to_string();
            kit.owner("insert into public.tenders (source, notice_id, title, status, url, deadline_at) values ('ted', 'old-1', 'Old', 'closed', 'https://x.test', now() - interval '100 days')", &[]).await;
            let day = chrono::Utc::now().format("%Y-%m-%d").to_string();
            let sam = json!({ "totalRecords": 1, "opportunitiesData": [{ "noticeId": "s1", "title": "Payroll processing services", "department": "IRS", "type": "Solicitation", "postedDate": day, "active": "Yes" }] }).to_string();
            let ted = json!({ "totalNoticeCount": 5, "notices": [
                { "publication-number": "1-2026", "notice-title": { "eng": "Payroll services" }, "notice-type": "cn-standard", "publication-date": day },
                { "publication-number": "2-2026", "notice-title": { "eng": "Road works" }, "notice-type": "cn-standard" }
            ] })
            .to_string();
            let fts = json!({ "releases": [{ "id": "ocds-1", "tag": ["tender"], "buyer": { "name": "Leeds City Council" }, "tender": { "title": "Bins", "status": "active" } }] }).to_string();
            let cf = json!({ "hitCount": 1, "noticeList": [{ "item": { "id": "cf1", "title": "Grass cutting", "organisationName": "Nobody", "noticeStatus": "Open" } }] }).to_string();
            let http = FakeHttp::new(move |r| {
                let body = if r.url.starts_with(SAM_API) {
                    sam.clone()
                } else if r.url == TED_API {
                    ted.clone()
                } else if r.url.starts_with(FIND_A_TENDER_API) {
                    fts.clone()
                } else {
                    cf.clone()
                };
                Ok(HttpResponse { status: 200, headers: vec![], body: body.into_bytes() })
            });
            let (ctx, log) = kit.ctx("tender_watch", http.clone(), &[("SAM_GOV_API_KEY", "sam-key")]);
            let o = TenderOpts { sleep: no_sleep(), ..Default::default() };
            let run = |p: Value| {
                let (ctx, o) = (ctx.clone(), o.clone());
                async move { track_source_run(&ctx.clone(), "tender_watch", &p.clone(), |r| run_tender_watch(ctx, p, r, o)).await }
            };
            run(json!({})).await.unwrap();

            let sent = http.requests();
            assert_eq!(sent.len(), 4);
            assert!(sent[0].url.contains("api_key=sam-key") && sent[0].url.contains("&ptype=o&ptype=k&ptype=p&ptype=r&limit=1000&offset=0"));
            assert_eq!(sent[1].method, "POST");
            let ted_body = String::from_utf8(sent[1].body.clone()).unwrap();
            assert!(ted_body.starts_with(r#"{"query":"PD>="#) && ted_body.ends_with(r#""limit":100,"scope":"ACTIVE","paginationMode":"ITERATION"}"#), "{ted_body}");
            assert!(sent[2].url.starts_with(&format!("{FIND_A_TENDER_API}?stages=tender&limit=100&updatedFrom=")));
            let cf_body = String::from_utf8(sent[3].body.clone()).unwrap();
            assert!(cf_body.starts_with(r#"{"searchCriteria":{"statuses":["Open"],"publishedFrom":""#) && cf_body.ends_with(r#""},"size":500}"#), "{cf_body}");
            let kept = kit.owner("select t.source, t.notice_id, m.company_id::text as company, m.terms from public.tenders t join public.tender_matches m on m.tender_id = t.id order by t.source, t.notice_id", &[]).await;
            assert_eq!(
                kept,
                vec![
                    json!({ "source": "find_a_tender", "notice_id": "ocds-1", "company": leeds, "terms": [] }),
                    json!({ "source": "sam_gov", "notice_id": "s1", "company": null, "terms": ["payroll"] }),
                    json!({ "source": "ted", "notice_id": "1-2026", "company": null, "terms": ["payroll"] }),
                ]
            );
            assert_eq!(kit.owner("select count(*)::int as n from public.tenders", &[]).await[0]["n"], 3, "nothing unmatched kept, the old one pruned");
            let signals = kit.owner("select kind, dedupe_key from public.company_signals", &[]).await;
            assert_eq!(signals, vec![json!({ "kind": "tender", "dedupe_key": "tender:find_a_tender:ocds-1" })]);
            let status = kit.owner("select source, cursor ? 'since' as moved, usage ->> 'items' as items, usage ->> 'requests' as requests from public.intel_source_status order by source", &[]).await;
            assert_eq!(status.len(), 4);
            assert!(status.iter().all(|s| s["moved"] == json!(true) && s["requests"] == json!("1")));
            let lines = log.lock().unwrap().clone();
            assert!(lines.iter().any(|l| l.starts_with("warn tender_watch: tender watch: page limit reached") && l.contains("\"source\":\"ted\"")), "TED said 5 and gave 2: {lines:?}");
            assert!(lines.last().unwrap().starts_with("info tender_watch: tender watch done {"));

            run(json!({ "only": "ted" })).await.unwrap();
            assert_eq!(http.requests().len(), 5);
            assert_eq!(kit.owner("select count(*)::int as n from public.company_signals", &[]).await[0]["n"], 1);
        });
    }

    #[test]
    fn nothing_to_match_is_said_and_a_failing_source_keeps_its_cursor() {
        let Some(kit) = Kit::start() else { return };
        tauri::async_runtime::block_on(async {
            let (ctx, log) = kit.ctx("tender_watch", FakeHttp::status(500), &[]);
            track_source_run(&ctx.clone(), "tender_watch", &json!({}), |r| run_tender_watch(ctx.clone(), json!({}), r, TenderOpts { sleep: no_sleep(), ..Default::default() })).await.unwrap();
            assert_eq!(log.lock().unwrap().clone(), vec!["info tender_watch: tender watch: no workspace has offer terms or tracked companies".to_string()]);

            let (ws, _) = workspace(&kit, "tenders2").await;
            kit.owner("insert into public.intent_settings (workspace_id, keywords) values ($1::uuid, '{payroll}')", &[json!(ws)]).await;
            let p = json!({ "only": "contracts_finder" });
            track_source_run(&ctx.clone(), "tender_watch", &p.clone(), |r| run_tender_watch(ctx.clone(), p, r, TenderOpts { sleep: no_sleep(), ..Default::default() })).await.unwrap();
            let s = kit.owner("select last_error, cursor, usage from public.intel_source_status", &[]).await;
            assert_eq!(s, vec![json!({ "last_error": "Contracts Finder answered 500.", "cursor": {}, "usage": { "requests": 2, "retries": 1, "failures": 1, "rateLimited": 0 } })]);
        });
    }
}
