//! Recently funded US companies from SEC EDGAR Form D filings, the job request `funding_search`: a port of
//! apps/worker/src/tasks/funding-search.ts with packages/leads/src/form-d.ts and form-d-options.ts.
//!
//! EDGAR's full-text search lists the filings (100 a page, newest first), then each company's latest filing's
//! primary_doc.xml gives the issuer, its address, the industry group, the amounts and the related persons (names and
//! roles only, never their addresses). The SEC asks for a User-Agent with a contact address (SEC_USER_AGENT; nothing
//! is sent without one) and under 10 requests a second: requests start at least 150 ms apart, and the job runs on the
//! one "sec" queue for every workspace. The answer for a (state, industry, window) is cached for 12 hours in
//! worker_cache; the minimum amount is applied after the cache.

use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Mutex;
use std::time::Duration;

use regex::Regex;
use serde_json::{json, Value};

use super::leads_http::{safe_fetch, FetchError, SafeOpts};
use super::{cut, jn, len16, now_ms, round, squash, to_fixed, trim, JS_WS};
use crate::js_re;
use crate::tasks::http::Http;
use crate::tasks::request::{run_request, ReqError};
use crate::tasks::{js, TaskCtx, TaskFuture};

pub const FORM_D_ATTRIBUTION: &str = "Source: SEC EDGAR Form D filings.";
/// Shown when SEC_USER_AGENT isn't set.
pub const FORM_D_NOT_SET_UP: &str = "Searching for companies that recently raised money needs setting up by climbOS staff.";
pub const FORM_D_SEARCH_URL: &str = "https://efts.sec.gov/LATEST/search-index";
const ARCHIVES: &str = "https://www.sec.gov/Archives/edgar/data";
const PAGE_SIZE: usize = 100;
const MAX_WINDOW: f64 = 10_000.0;
pub const POOLED_FUND: &str = "Pooled Investment Fund";
pub const FORM_D_WINDOWS: [f64; 3] = [30.0, 90.0, 180.0];

pub const FUNDING_SEARCH_TTL_MS: f64 = 12.0 * 60.0 * 60.0 * 1000.0;
/// Results shown (and that can be added at once).
pub const FUNDING_SEARCH_LIMIT: usize = 60;
/// The largest minimum amount a search accepts: $10 billion.
const MAX_MIN_AMOUNT: f64 = 10_000_000_000.0;

/// The 50 states and DC, as EDGAR spells a business address's state (form-d-options.ts US_STATES, in its order).
pub const US_STATES: [(&str, &str); 51] = [
    ("AL", "Alabama"), ("AK", "Alaska"), ("AZ", "Arizona"), ("AR", "Arkansas"), ("CA", "California"), ("CO", "Colorado"), ("CT", "Connecticut"),
    ("DE", "Delaware"), ("DC", "District of Columbia"), ("FL", "Florida"), ("GA", "Georgia"), ("HI", "Hawaii"), ("ID", "Idaho"), ("IL", "Illinois"),
    ("IN", "Indiana"), ("IA", "Iowa"), ("KS", "Kansas"), ("KY", "Kentucky"), ("LA", "Louisiana"), ("ME", "Maine"), ("MD", "Maryland"),
    ("MA", "Massachusetts"), ("MI", "Michigan"), ("MN", "Minnesota"), ("MS", "Mississippi"), ("MO", "Missouri"), ("MT", "Montana"),
    ("NE", "Nebraska"), ("NV", "Nevada"), ("NH", "New Hampshire"), ("NJ", "New Jersey"), ("NM", "New Mexico"), ("NY", "New York"),
    ("NC", "North Carolina"), ("ND", "North Dakota"), ("OH", "Ohio"), ("OK", "Oklahoma"), ("OR", "Oregon"), ("PA", "Pennsylvania"),
    ("RI", "Rhode Island"), ("SC", "South Carolina"), ("SD", "South Dakota"), ("TN", "Tennessee"), ("TX", "Texas"), ("UT", "Utah"),
    ("VT", "Vermont"), ("VA", "Virginia"), ("WA", "Washington"), ("WV", "West Virginia"), ("WI", "Wisconsin"), ("WY", "Wyoming"),
];

/// Form D's industry groups and the industryGroupType values filed under each ("Pooled Investment Fund" left out).
pub const FORM_D_INDUSTRIES: [(&str, &str, &[&str]); 6] = [
    ("technology", "Technology", &["Computers", "Telecommunications", "Other Technology"]),
    ("health_care", "Health care", &["Biotechnology", "Health Insurance", "Hospitals and Physicians", "Pharmaceuticals", "Other Health Care"]),
    ("real_estate", "Real estate", &["Commercial", "Construction", "REITS and Finance", "Residential", "Other Real Estate"]),
    ("financial", "Banking and financial services", &["Commercial Banking", "Insurance", "Investing", "Investment Banking", "Other Banking and Financial Services"]),
    ("energy", "Energy", &["Coal Mining", "Electric Utilities", "Energy Conservation", "Environmental Services", "Oil and Gas", "Other Energy"]),
    ("other", "Other", &["Agriculture", "Business Services", "Manufacturing", "Restaurants", "Retailing", "Airlines and Airports", "Lodging and Conventions", "Tourism and Travel Services", "Other Travel", "Other"]),
];

pub fn state_name(code: &str) -> Option<&'static str> {
    US_STATES.iter().find(|(c, _)| *c == code).map(|(_, n)| *n)
}

fn industry(id: &str) -> Option<&'static (&'static str, &'static str, &'static [&'static str])> {
    FORM_D_INDUSTRIES.iter().find(|(i, _, _)| *i == id)
}

/// JavaScript's `\S`.
fn nws() -> String {
    format!("[^{JS_WS}]")
}

/// True when the User-Agent names something and gives a contact email, as the SEC asks.
pub fn valid_sec_user_agent(ua: Option<&str>) -> bool {
    static EMAIL: std::sync::OnceLock<Regex> = std::sync::OnceLock::new();
    static AT: std::sync::OnceLock<Regex> = std::sync::OnceLock::new();
    let Some(ua) = ua.filter(|u| !u.is_empty()) else { return false };
    let s = nws();
    let email = EMAIL.get_or_init(|| Regex::new(&format!("{s}+@{s}+\\.{s}+")).unwrap());
    let at = AT.get_or_init(|| Regex::new(&format!("{s}+@{s}+")).unwrap());
    len16(trim(ua)) <= 200 && email.is_match(ua) && at.replace(ua, "").chars().any(|c| c.is_ascii_alphabetic())
}

/// The industry group a filed industryGroupType belongs to; None for a pooled fund. Unknown values count as "other".
pub fn industry_group_of(t: Option<&str>) -> Option<&'static str> {
    let Some(t) = t.filter(|t| !t.is_empty()) else { return Some("other") };
    let l = t.to_lowercase();
    if l == POOLED_FUND.to_lowercase() {
        return None;
    }
    for (group, _, types) in FORM_D_INDUSTRIES {
        if types.iter().any(|x| x.to_lowercase() == l) {
            return Some(group);
        }
    }
    Some("other")
}

/// The filing-date range for a window ending today (UTC).
pub fn window_dates(days: f64, now: f64) -> (String, String) {
    let end = (now / 86_400_000.0).floor() * 86_400_000.0;
    (cut(&js::iso(end - days * 86_400_000.0), 10), cut(&js::iso(end), 10))
}

/// The full-text query: the group's own words (when they can narrow it) and no pooled funds.
pub fn form_d_text_query(ind: &str) -> String {
    let without = format!("-\"{POOLED_FUND}\"");
    // "Other" alone would match every filing ("Other Technology"...): the XML decides for that group.
    match industry(ind) {
        Some((id, _, types)) if *id != "other" => format!("{} {without}", types.iter().map(|t| format!("\"{t}\"")).collect::<Vec<_>>().join(" OR ")),
        _ => without,
    }
}

#[derive(Debug, Clone, PartialEq)]
pub struct FormDQuery {
    /// A state code ("TX"), or "all".
    pub state: String,
    /// An industry group, or "any".
    pub industry: String,
    pub days: f64,
}

pub fn form_d_search_url(q: &FormDQuery, now: f64, from: usize) -> String {
    let (start, end) = window_dates(q.days, now);
    let codes = if q.state == "all" { US_STATES.iter().map(|(c, _)| *c).collect::<Vec<_>>().join(",") } else { q.state.clone() };
    let mut p = url::form_urlencoded::Serializer::new(String::new());
    p.append_pair("q", &form_d_text_query(&q.industry)).append_pair("forms", "D").append_pair("dateRange", "custom").append_pair("startdt", &start).append_pair("enddt", &end).append_pair("locationCodes", &codes);
    if from > 0 {
        p.append_pair("from", &from.to_string());
    }
    format!("{FORM_D_SEARCH_URL}?{}", p.finish())
}

#[derive(Debug, Clone, PartialEq)]
pub struct Hit {
    pub accession: String,
    /// 10 digits.
    pub cik: String,
    pub form: String,
    pub filed_on: String,
    pub name: String,
    /// Filings by this issuer in the window (after latestPerIssuer).
    pub filings: usize,
}

/// JavaScript truthiness for a JSON value.
fn truthy(v: &Value) -> bool {
    match v {
        Value::Null => false,
        Value::Bool(b) => *b,
        Value::Number(n) => n.as_f64().is_some_and(|x| x != 0.0 && !x.is_nan()),
        Value::String(s) => !s.is_empty(),
        _ => true,
    }
}

/// One page of full-text search results: (total, hits). An error answer (EDGAR sends those with status 200) is an
/// error.
pub fn parse_form_d_search(body: &Value) -> Result<(f64, Vec<Hit>), String> {
    let hits_v = &body["hits"];
    if truthy(&body["errorType"]) || !truthy(hits_v) || !hits_v["hits"].is_array() {
        let msg = body["errorMessage"].as_str().map(|m| format!(": {}", cut(m, 120))).unwrap_or_else(|| ".".into());
        return Err(format!("SEC search answered with an error{msg}"));
    }
    let mut hits = Vec::new();
    for raw in hits_v["hits"].as_array().unwrap() {
        let s = &raw["_source"];
        let id = raw["_id"].as_str().unwrap_or("");
        let accession = s["adsh"].as_str().map(str::to_string).unwrap_or_else(|| id.split(':').next().unwrap_or("").to_string());
        let cik = s["ciks"].get(0).and_then(Value::as_str).unwrap_or("");
        let form = match s["form"].as_str() {
            Some("D/A") => "D/A",
            Some("D") => "D",
            _ => "",
        };
        let filed_on = s["file_date"].as_str().unwrap_or("");
        if !js_re!(r"^\d{10}-\d{2}-\d{6}$").is_match(&accession) || !js_re!(r"^\d{1,10}$").is_match(cik) || form.is_empty() || !js_re!(r"^\d{4}-\d{2}-\d{2}$").is_match(filed_on) {
            continue;
        }
        let display = s["display_names"].get(0).and_then(Value::as_str).unwrap_or("");
        let name = trim(&js_re!(r"\s*\(CIK \d+\)\s*$").replace(display, "")).to_string();
        hits.push(Hit { accession, cik: format!("{cik:0>10}"), form: form.into(), filed_on: filed_on.into(), name, filings: 1 });
    }
    let total = hits_v["total"]["value"].as_f64().unwrap_or(hits.len() as f64);
    Ok((total, hits))
}

/// The newest hit per issuer (amendments replace what they amend), newest first.
pub fn latest_per_issuer(rows: &[Hit]) -> Vec<Hit> {
    let mut by: Vec<(Hit, Vec<String>)> = Vec::new();
    for r in rows {
        match by.iter_mut().find(|(h, _)| h.cik == r.cik) {
            None => by.push((r.clone(), vec![r.accession.clone()])),
            Some((seen, filings)) => {
                if !filings.contains(&r.accession) {
                    filings.push(r.accession.clone());
                }
                if r.filed_on > seen.filed_on || (r.filed_on == seen.filed_on && r.accession > seen.accession) {
                    *seen = r.clone();
                }
            }
        }
    }
    let mut out: Vec<Hit> = by.into_iter().map(|(h, f)| Hit { filings: f.len(), ..h }).collect();
    out.sort_by(|a, b| if a.filed_on == b.filed_on { js::locale_compare(&b.accession, &a.accession) } else { js::locale_compare(&b.filed_on, &a.filed_on) });
    out
}

fn cik_number(cik: &str) -> String {
    jn(js::number(Some(&json!(cik)))).to_string()
}

pub fn form_d_xml_url(cik: &str, accession: &str) -> String {
    format!("{ARCHIVES}/{}/{}/primary_doc.xml", cik_number(cik), accession.replace('-', ""))
}

/// The filing's page on sec.gov.
pub fn form_d_filing_url(cik: &str, accession: &str) -> String {
    format!("{ARCHIVES}/{}/{}/{accession}-index.htm", cik_number(cik), accession.replace('-', ""))
}

// ---------------------------------------------------------------- primary_doc.xml

fn decode(s: &str) -> String {
    let no_cdata = js_re!(r"<!\[CDATA\[((?s:.)*?)\]\]>").replace_all(s, "$1");
    let decoded = js_re!(r"&(#x[0-9a-f]+|#\d+|[a-z]+);", i).replace_all(&no_cdata, |c: &regex::Captures| {
        let e = &c[1];
        let m = c[0].to_string();
        if let Some(num) = e.strip_prefix('#') {
            let code = if num.starts_with('x') || num.starts_with('X') { u32::from_str_radix(&num[1..], 16).ok() } else { num.parse::<u32>().ok() };
            return code.filter(|c| *c > 0 && *c < 0x110000).and_then(char::from_u32).map(|c| c.to_string()).unwrap_or(m);
        }
        match e.to_lowercase().as_str() {
            "lt" => "<".into(),
            "gt" => ">".into(),
            "amp" => "&".into(),
            "quot" => "\"".into(),
            "apos" => "'".into(),
            _ => m,
        }
    });
    trim(&squash(&decoded)).to_string()
}

/// The pattern for one tag (built once per tag name).
fn tag_re(tag: &str) -> Regex {
    static CACHE: std::sync::OnceLock<Mutex<std::collections::HashMap<String, Regex>>> = std::sync::OnceLock::new();
    let mut cache = CACHE.get_or_init(Default::default).lock().unwrap_or_else(|e| e.into_inner());
    cache
        .entry(tag.to_string())
        .or_insert_with(|| {
            let w = "[0-9A-Za-z_-]";
            Regex::new(&format!(r"<(?:{w}+:)?{tag}(?:[{JS_WS}][^>]*)?(?:/>|>((?s:.)*?)</(?:{w}+:)?{tag}[{JS_WS}]*>)")).unwrap()
        })
        .clone()
}

/// The insides of every <tag>...</tag> (any namespace prefix); a self-closed tag gives "".
fn blocks(xml: &str, tag: &str) -> Vec<String> {
    tag_re(tag).captures_iter(xml).map(|c| c.get(1).map(|m| m.as_str().to_string()).unwrap_or_default()).collect()
}

fn block(xml: Option<&str>, tag: &str) -> Option<String> {
    xml.and_then(|x| blocks(x, tag).into_iter().next())
}

/// Text at tag1/tag2/..., or None.
fn text_at(xml: Option<&str>, path: &[&str]) -> Option<String> {
    let mut cur = xml.map(str::to_string);
    for t in path {
        cur = block(cur.as_deref(), t);
    }
    let v = decode(&js_re!(r"<[^>]*>").replace_all(&cur?, " "));
    (!v.is_empty()).then_some(v)
}

fn titled(v: &str) -> String {
    if v != v.to_uppercase() {
        return v.to_string();
    }
    js_re!(r"\b\p{L}").replace_all(&v.to_lowercase(), |c: &regex::Captures| c[0].to_uppercase()).into_owned()
}

fn money(raw: Option<&str>) -> Option<f64> {
    let raw = raw.filter(|r| !r.is_empty())?;
    let n = js::number(Some(&json!(js_re!(r"[$,\s]").replace_all(raw, "").into_owned())));
    (n.is_finite() && n >= 0.0).then_some(n)
}

const CORPORATE: [&str; 20] = ["llc", "inc", "ltd", "limited", "co", "corp", "corporation", "lp", "llp", "plc", "pllc", "pc", "gmbh", "company", "holdings", "trust", "fund", "partners", "l.p", "l.l.c"];

fn is_person(first: Option<&str>, last: Option<&str>) -> bool {
    let (Some(first), Some(last)) = (first, last) else { return false };
    if js_re!(r"^n/?a$", i).is_match(first) || js_re!(r"^n/?a$", i).is_match(last) {
        return false;
    }
    let joined = format!("{first} {last}").to_lowercase().replace(',', " ");
    let words: Vec<&str> = js_re!(r"\s+").split(&joined).filter(|w| !w.is_empty()).collect();
    let corp = |w: &str| {
        let w = w.strip_suffix('.').unwrap_or(w);
        CORPORATE.contains(&w)
    };
    match (words.first(), words.last()) {
        (Some(f), Some(l)) => !corp(l) && !corp(f),
        _ => false,
    }
}

/// A Form D's primary_doc.xml read (form-d.ts FormDFiling, as JSON), or None when it isn't one (or arrived cut
/// short).
pub fn parse_form_d_xml(xml: &str) -> Option<Value> {
    let doc = js_re!(r"<!--(?s:.)*?-->").replace_all(xml, "").into_owned();
    let w = "[0-9A-Za-z_-]";
    static END: std::sync::OnceLock<Regex> = std::sync::OnceLock::new();
    if !END.get_or_init(|| Regex::new(&format!(r"</(?:{w}+:)?edgarSubmission[{JS_WS}]*>")).unwrap()).is_match(&doc) {
        return None;
    }
    let issuer = block(Some(&doc), "primaryIssuer");
    let name = text_at(issuer.as_deref(), &["entityName"]);
    let (Some(issuer), Some(name)) = (issuer, name) else { return None };
    let address = block(Some(&issuer), "issuerAddress");
    let offering = block(Some(&doc), "offeringData");
    let industry_type = text_at(offering.as_deref(), &["industryGroup", "industryGroupType"]);
    let amounts = block(offering.as_deref(), "offeringSalesAmounts");
    let offered = text_at(amounts.as_deref(), &["totalOfferingAmount"]);
    let mut people: Vec<Value> = Vec::new();
    for info in blocks(&block(Some(&doc), "relatedPersonsList").unwrap_or_default(), "relatedPersonInfo") {
        // Only the name and the roles: relatedPersonAddress is never read.
        let name_block = block(Some(&info), "relatedPersonName");
        let first = text_at(name_block.as_deref(), &["firstName"]);
        let middle = text_at(name_block.as_deref(), &["middleName"]);
        let last = text_at(name_block.as_deref(), &["lastName"]);
        if !is_person(first.as_deref(), last.as_deref()) {
            continue;
        }
        let roles: Vec<String> = blocks(&block(Some(&info), "relatedPersonRelationshipList").unwrap_or_default(), "relationship").iter().map(|r| decode(r)).filter(|r| !r.is_empty()).take(5).collect();
        let full = [first, middle, last].into_iter().flatten().collect::<Vec<_>>().join(" ");
        people.push(json!({ "name": cut(&full, 120), "roles": roles, "clarification": text_at(Some(&info), &["relationshipClarification"]).map(|c| cut(&c, 160)) }));
        if people.len() >= 20 {
            break;
        }
    }
    let street = [text_at(address.as_deref(), &["street1"]), text_at(address.as_deref(), &["street2"])].into_iter().flatten().collect::<Vec<_>>().join(", ");
    let city = text_at(address.as_deref(), &["city"]);
    Some(json!({
        "name": cut(&name, 200),
        "street": if street.is_empty() { None } else { Some(street) },
        "city": city.as_deref().map(titled),
        "state": text_at(address.as_deref(), &["stateOrCountry"]).map(|s| s.to_uppercase()),
        "zip": text_at(address.as_deref(), &["zipCode"]),
        "phone": text_at(Some(&issuer), &["issuerPhoneNumber"]),
        "entityType": text_at(Some(&issuer), &["entityType"]),
        "industryType": industry_type,
        "industry": industry_group_of(industry_type.as_deref()),
        "amendment": text_at(offering.as_deref(), &["typeOfFiling", "newOrAmendment", "isAmendment"]).as_deref() == Some("true"),
        "firstSaleOn": text_at(offering.as_deref(), &["typeOfFiling", "dateOfFirstSale", "value"]),
        "amountSold": money(text_at(amounts.as_deref(), &["totalAmountSold"]).as_deref()).map(jn),
        "offeringAmount": money(offered.as_deref()).map(jn),
        "offeringIndefinite": js_re!(r"^indefinite$", i).is_match(offered.as_deref().unwrap_or("")),
        "relatedPersons": people,
    }))
}

/// A result: the company as a lead and the filing's details (form-d.ts FundedCompany).
fn to_company(hit: &Hit, f: &Value) -> Option<Value> {
    let ind = f["industry"].as_str()?;
    let s = |k: &str| f[k].as_str().map(str::to_string);
    let sub = s("industryType").map(|t| trim(&js_re!(r"^Other\s+", i).replace(&t, "")).to_string());
    let state_zip = [s("state"), s("zip")].into_iter().flatten().filter(|x| !x.is_empty()).collect::<Vec<_>>().join(" ");
    let address = [s("street"), s("city"), Some(state_zip)].into_iter().flatten().filter(|x| !x.is_empty()).collect::<Vec<_>>().join(", ");
    let url = form_d_filing_url(&hit.cik, &hit.accession);
    Some(json!({
        "name": f["name"],
        "website": null,
        "domain": null,
        "phone": s("phone").map(|p| cut(&p, 40)),
        "email": null,
        "address": if address.is_empty() { None } else { Some(cut(&address, 300)) },
        "city": f["city"],
        "postcode": f["zip"],
        "country": "US",
        "lat": null,
        "lon": null,
        "category": sub.filter(|x| !x.is_empty() && x.to_lowercase() != "other"),
        "source": { "kind": "sec_form_d", "id": hit.accession, "url": url, "cik": hit.cik, "filed": hit.filed_on },
        "formD": {
            "accession": hit.accession,
            "cik": hit.cik,
            "form": hit.form,
            "amendment": f["amendment"] == json!(true) || hit.form == "D/A",
            "filedOn": hit.filed_on,
            "filings": hit.filings,
            "industry": ind,
            "industryType": f["industryType"],
            "state": f["state"],
            "amountSold": f["amountSold"],
            "offeringAmount": f["offeringAmount"],
            "offeringIndefinite": f["offeringIndefinite"],
            "firstSaleOn": f["firstSaleOn"],
            "relatedPersons": f["relatedPersons"],
            "url": url,
        },
    }))
}

/// Keeps the companies that match (industry and state checked again on the filing itself).
pub fn filter_funded(companies: &[Value], state: &str, ind: &str, min_amount: Option<f64>) -> Vec<Value> {
    companies
        .iter()
        .filter(|c| {
            let d = &c["formD"];
            (ind == "any" || d["industry"].as_str() == Some(ind)) && (state == "all" || d["state"].as_str() == Some(state)) && min_amount.is_none_or(|m| m == 0.0 || d["amountSold"].as_f64().unwrap_or(0.0) >= m)
        })
        .cloned()
        .collect()
}

// ---------------------------------------------------------------- the search

/// Why a search failed: the SEC refused us (no retry helps), or anything else.
#[derive(Debug, Clone, PartialEq)]
pub enum SecError {
    Refused(String),
    Failed(String),
}

impl SecError {
    pub fn message(&self) -> &str {
        match self {
            SecError::Refused(m) | SecError::Failed(m) => m,
        }
    }
}

pub struct FindOpts {
    pub user_agent: String,
    pub now: f64,
    /// Time between the starts of two SEC requests (150 ms: under 7 a second).
    pub gap_ms: f64,
    pub max_filings: usize,
    pub concurrency: usize,
}

impl FindOpts {
    pub fn new(user_agent: &str, now: f64) -> Self {
        FindOpts { user_agent: user_agent.into(), now, gap_ms: 150.0, max_filings: 250, concurrency: 3 }
    }
}

pub type Report<'a> = &'a (dyn Fn(&str, Option<&str>, Option<f64>) + Sync);

/// Request starts at least gap_ms apart, shared by every worker.
struct Pacer {
    gap: f64,
    next: Mutex<f64>,
}

impl Pacer {
    async fn pace(&self) {
        let wait = {
            let mut next = self.next.lock().unwrap_or_else(|e| e.into_inner());
            let t = now_ms();
            let wait = (*next - t).max(0.0);
            *next = t.max(*next) + self.gap;
            wait
        };
        if wait > 0.0 {
            tokio::time::sleep(Duration::from_millis(wait as u64)).await;
        }
    }
}

async fn sec_get(http: &dyn Http, url: &str, ua: &str, accept: &str, max_bytes: usize) -> Result<super::leads_http::SafeResponse, SecError> {
    let o = SafeOpts { trusted: true, user_agent: Some(ua.into()), accept: Some(accept.into()), timeout_ms: 20_000, max_bytes, max_redirects: 2, ..Default::default() };
    let res = safe_fetch(http, url, &o).await.map_err(|e: FetchError| SecError::Failed(e.message().to_string()))?;
    if res.status == 403 {
        return Err(SecError::Refused("SEC EDGAR refused the request (403). Check that SEC_USER_AGENT names climbOS and gives a contact email.".into()));
    }
    Ok(res)
}

/// Companies that filed a Form D in the window, newest first, one per company (its latest filing), as
/// `{companies, total, read, capped}`.
pub async fn find_recently_funded(http: &dyn Http, q: &FormDQuery, o: &FindOpts, report: Report<'_>) -> Result<Value, SecError> {
    if !valid_sec_user_agent(Some(&o.user_agent)) {
        return Err(SecError::Failed(FORM_D_NOT_SET_UP.into()));
    }
    if q.state != "all" && state_name(&q.state).is_none() {
        return Err(SecError::Failed("Pick a US state.".into()));
    }
    let pacer = Pacer { gap: o.gap_ms, next: Mutex::new(0.0) };
    let max = o.max_filings;

    // 1. The list, page by page, until there are enough companies or no more filings.
    let mut hits: Vec<Hit> = Vec::new();
    let mut total = 0.0;
    let mut pages = 1usize;
    let mut listed = 0usize;
    let mut page = 0usize;
    while page < pages {
        let detail = (pages > 1).then(|| format!("page {} of {pages}", page + 1));
        report("Reading recent Form D filings", detail.as_deref(), Some(5.0 + (page as f64 / pages as f64) * 15.0));
        pacer.pace().await;
        let res = sec_get(http, &form_d_search_url(q, o.now, page * PAGE_SIZE), &o.user_agent, "application/json", 3_000_000).await?;
        if res.status != 200 {
            return Err(SecError::Failed(format!("SEC search answered {}.", res.status)));
        }
        let body: Value = serde_json::from_str(&res.body).map_err(|_| SecError::Failed("SEC search's answer couldn't be read.".into()))?;
        let (t, found) = parse_form_d_search(&body).map_err(SecError::Failed)?;
        total = t;
        let empty = found.is_empty();
        hits.extend(found);
        // Enough pages for `max` companies (amendments share a company), within EDGAR's 10,000 limit.
        pages = ((total.min(MAX_WINDOW) / PAGE_SIZE as f64).ceil() as usize).min(((max as f64 * 1.5) / PAGE_SIZE as f64).ceil() as usize);
        listed = (page + 1) * PAGE_SIZE;
        if empty || latest_per_issuer(&hits).len() >= max {
            break;
        }
        page += 1;
    }

    // 2. Each company's latest filing.
    let latest = latest_per_issuer(&hits);
    let todo: Vec<Hit> = latest.iter().take(max).cloned().collect();
    let next = AtomicUsize::new(0);
    let read = AtomicUsize::new(0);
    let out: Mutex<Vec<(usize, Value)>> = Mutex::new(Vec::new());
    let refused: Mutex<Option<SecError>> = Mutex::new(None);
    let worker = || async {
        // Each worker stops at its own refusal; the others carry on with what they took, as Promise.all's do.
        loop {
            let i = next.fetch_add(1, Ordering::SeqCst);
            let Some(hit) = todo.get(i) else { return };
            pacer.pace().await;
            let mut filing: Option<Value> = None;
            match sec_get(http, &form_d_xml_url(&hit.cik, &hit.accession), &o.user_agent, "application/xml,text/xml;q=0.9,*/*;q=0.5", 1_000_000).await {
                Ok(res) if res.status == 200 => filing = parse_form_d_xml(&res.body),
                Ok(_) => {}
                Err(e @ SecError::Refused(_)) => {
                    refused.lock().unwrap_or_else(|e| e.into_inner()).get_or_insert(e);
                    return;
                }
                // One unreadable filing doesn't end the search.
                Err(SecError::Failed(_)) => {}
            }
            let n = read.fetch_add(1, Ordering::SeqCst) + 1;
            report("Reading each filing", Some(&format!("{n} of {}", todo.len())), Some(20.0 + (n as f64 / todo.len() as f64) * 75.0));
            if let Some(company) = filing.as_ref().and_then(|f| to_company(hit, f)) {
                out.lock().unwrap_or_else(|e| e.into_inner()).push((i, company));
            }
        }
    };
    let workers = o.concurrency.min(todo.len()).max(1);
    futures_util::future::join_all((0..workers).map(|_| worker())).await;
    if let Some(e) = refused.into_inner().unwrap_or_else(|e| e.into_inner()) {
        return Err(e);
    }
    report("Tidying the results", None, Some(97.0));
    let mut found = out.into_inner().unwrap_or_else(|e| e.into_inner());
    found.sort_by_key(|(i, _)| *i);
    let companies: Vec<Value> = found.into_iter().map(|(_, c)| c).collect();
    Ok(json!({
        "companies": filter_funded(&companies, &q.state, &q.industry, None),
        "total": jn(total),
        "read": read.load(Ordering::SeqCst),
        "capped": latest.len() > max || (listed as f64) < total,
    }))
}

// ---------------------------------------------------------------- the job request

/// Checks the payload; a bad one fails the request without a retry. (query, minimum amount)
pub fn read_funding_query(p: &Value) -> Result<(FormDQuery, Option<f64>), ReqError> {
    let state = p["state"].as_str().map(|s| trim(s).to_uppercase()).unwrap_or_default();
    if state != "ALL" && state_name(&state).is_none() {
        return Err(ReqError::permanent("Pick a US state, or all states."));
    }
    let ind = p["industry"].as_str().unwrap_or("").to_string();
    if ind != "any" && industry(&ind).is_none() {
        return Err(ReqError::permanent("Pick an industry."));
    }
    let days = js::number(p.get("days"));
    if !FORM_D_WINDOWS.contains(&days) {
        return Err(ReqError::permanent("Pick 30, 90 or 180 days."));
    }
    let raw = p.get("min_amount");
    let min = match raw {
        None | Some(Value::Null) => None,
        Some(Value::String(s)) if s.is_empty() => None,
        Some(v) => Some(js::number(Some(v))),
    };
    if let Some(m) = min {
        if !m.is_finite() || m < 0.0 || m > MAX_MIN_AMOUNT {
            return Err(ReqError::permanent("The minimum amount isn't valid."));
        }
    }
    let state = if state == "ALL" { "all".to_string() } else { state };
    Ok((FormDQuery { state, industry: ind, days }, min.filter(|m| *m != 0.0).map(round)))
}

fn money_label(n: f64) -> String {
    if n >= 1_000_000.0 {
        format!("${}m", jn(to_fixed(n / 1_000_000.0, 1).parse::<f64>().unwrap_or(0.0)))
    } else if n >= 1000.0 {
        format!("${}k", jn(round(n / 1000.0)))
    } else {
        format!("${}", jn(n))
    }
}

/// "Technology companies in Texas, last 30 days, at least $1m raised"
pub fn funding_label(q: &FormDQuery, min_amount: Option<f64>) -> String {
    let what = if q.industry == "any" { "Companies".to_string() } else { format!("{} companies", industry(&q.industry).map(|i| i.1).unwrap_or("")) };
    let place = if q.state == "all" { "the US" } else { state_name(&q.state).unwrap_or("") };
    let at_least = match min_amount.filter(|m| *m != 0.0) {
        Some(m) => format!(", at least {} raised", money_label(m)),
        None => String::new(),
    };
    format!("{what} in {place}, last {} days{at_least}", jn(q.days))
}

/// worker_cache's key for a search (cache-keys.ts fundingSearchCacheKey).
pub fn funding_search_cache_key(state: &str, ind: &str, days: f64) -> String {
    let norm = |s: &str| squash(&trim(s).to_lowercase());
    format!("funding_search:v1:{}|{}|{}", norm(state), norm(ind), jn(days))
}

/// `funding_search`: recently funded US companies for a page's search.
pub fn funding_search(ctx: TaskCtx, payload: Value) -> TaskFuture {
    Box::pin(async move { run_funding_search(&ctx, &payload, 150.0).await })
}

pub async fn run_funding_search(ctx: &TaskCtx, payload: &Value, gap_ms: f64) -> crate::tasks::TaskResult {
    run_request(ctx, "funding_search", payload, |request, progress| async move {
        let (query, min_amount) = read_funding_query(&request.payload)?;
        // Never ask the SEC without a contact address: say who has to set it up. The address comes from
        // SEC_USER_AGENT, else Admin › Data sources (the Mac app has no server environment).
        let ua = match ctx.db.as_service().await {
            Ok(q) => super::intent_watch::load_sec_user_agent(&q, &ctx.env).await.ok().flatten(),
            Err(_) => ctx.env.get("SEC_USER_AGENT"),
        };
        if !valid_sec_user_agent(ua.as_deref()) {
            return Err(ReqError::permanent(FORM_D_NOT_SET_UP));
        }
        let ua = ua.unwrap_or_default();
        let key = funding_search_cache_key(&query.state, &query.industry, query.days);
        let mut cached = true;
        let hit = ctx.db.service_row("select value from public.worker_cache where key = $1 and expires_at > now()", &[json!(key)]).await?;
        let mut value = hit.map(|r| r["value"].clone()).filter(|v| !v.is_null()).unwrap_or(Value::Null);
        if value.is_null() {
            cached = false;
            let report = |stage: &str, detail: Option<&str>, percent: Option<f64>| progress.report(stage, detail, percent);
            let o = FindOpts { gap_ms, ..FindOpts::new(&ua, now_ms()) };
            let found = find_recently_funded(ctx.http.as_ref(), &query, &o, &report).await.map_err(|e| match e {
                // A refused User-Agent won't work on a retry either.
                SecError::Refused(m) => ReqError::permanent(m),
                SecError::Failed(m) => ReqError::retry(m),
            })?;
            value = found;
            value["fetchedAt"] = json!(js::now_iso());
            // An empty answer is kept too: Form D filings don't change within hours.
            ctx.db
                .service_rows(
                    "insert into public.worker_cache (key, value, expires_at)
     values ($1, $2::jsonb, now() + make_interval(secs => $3))
     on conflict (key) do update set value = excluded.value, expires_at = excluded.expires_at, created_at = now()",
                    &[json!(key), json!(value.to_string()), json!(round(FUNDING_SEARCH_TTL_MS / 1000.0) as i64)],
                )
                .await?;
        }
        let companies = value["companies"].as_array().cloned().unwrap_or_default();
        let matching = filter_funded(&companies, &query.state, &query.industry, min_amount);
        let read = value["read"].clone();
        let notice = if value["capped"] == json!(true) {
            Some(format!("There were more filings than one search reads, so these are from the {} most recent. Pick a state or an industry to see more.", text_num(&read)))
        } else if matching.len() > FUNDING_SEARCH_LIMIT {
            Some(format!("Showing the {FUNDING_SEARCH_LIMIT} most recent of {}. Raise the minimum amount or pick a shorter time to narrow them down.", matching.len()))
        } else {
            None
        };
        ctx.log.info("funding search done", Some(json!({ "cached": cached, "found": companies.len(), "matching": matching.len(), "read": read })));
        let mut out = json!({
            "companies": matching.iter().take(FUNDING_SEARCH_LIMIT).cloned().collect::<Vec<_>>(),
            "query": { "state": query.state, "industry": query.industry, "days": jn(query.days), "minAmount": min_amount.map(jn), "label": funding_label(&query, min_amount) },
            "found": companies.len(),
            "read": read,
            "capped": value["capped"],
            "sources": ["sec_form_d"],
            "attributions": [FORM_D_ATTRIBUTION],
            "attribution": FORM_D_ATTRIBUTION,
            "fetchedAt": value["fetchedAt"],
            "cached": cached,
        });
        if let Some(n) = notice {
            out["notice"] = json!(n);
        }
        Ok(out)
    })
    .await
}

/// A number as a template literal writes it.
fn text_num(v: &Value) -> String {
    match v {
        Value::Number(_) => jn(v.as_f64().unwrap_or(0.0)).to_string(),
        Value::String(s) => s.clone(),
        other => other.to_string(),
    }
}

#[cfg(test)]
pub(crate) mod tests {
    use super::super::super::http::fake::FakeHttp;
    use super::super::super::http::{HttpRequest, HttpResponse};
    use super::super::date_parse;
    use super::*;

    fn fixture() -> Value {
        serde_json::from_str(include_str!("../fixtures/form-d.json")).unwrap()
    }

    fn hit_json(h: &Hit) -> Value {
        json!({ "accession": h.accession, "cik": h.cik, "form": h.form, "filedOn": h.filed_on, "name": h.name })
    }

    /// A fake SEC answering from the fixture: (search page or filing) → answer.
    pub(crate) fn fake_sec(answers: Value) -> std::sync::Arc<FakeHttp> {
        FakeHttp::new(move |r: &HttpRequest| {
            let u = url::Url::parse(&r.url).unwrap();
            let key = if u.path().ends_with("primary_doc.xml") {
                format!("xml:{}", u.path().split('/').rev().nth(1).unwrap_or(""))
            } else {
                format!("search:{}", u.query_pairs().find(|(k, _)| k == "from").map(|(_, v)| v.into_owned()).unwrap_or_else(|| "0".into()))
            };
            let a = &answers[key.as_str()];
            Ok(HttpResponse { status: a["status"].as_u64().unwrap_or(404) as u16, headers: vec![], body: a["body"].as_str().unwrap_or("").as_bytes().to_vec() })
        })
    }

    pub(crate) fn sent_json(http: &FakeHttp) -> Value {
        Value::Array(
            http.requests()
                .iter()
                .map(|r| {
                    let mut h = r.headers.clone();
                    h.sort();
                    json!({ "method": r.method, "url": r.url, "headers": h.iter().map(|(k, v)| json!([k, v])).collect::<Vec<_>>(), "body": if r.body.is_empty() { Value::Null } else { json!(String::from_utf8_lossy(&r.body)) } })
                })
                .collect(),
        )
    }

    #[test]
    fn a_search_is_read_once_then_served_from_the_cache() {
        use super::super::super::request::testing::{queue, state};
        use super::super::super::testkit::{workspace, Kit};
        let Some(kit) = Kit::start() else { return };
        let f = fixture();
        let answers = f["findRecentlyFunded"][0]["in"]["answers"].clone();
        tauri::async_runtime::block_on(async {
            let (ws, user) = workspace(&kit, "funding").await;
            let ua = [("SEC_USER_AGENT", "climbOS admin@climbos.app")];
            // Without a contact address nothing is asked.
            let http = fake_sec(answers.clone());
            let (id, payload) = queue(&kit, &ws, &user, "funding_search", json!({ "state": "tx", "industry": "technology", "days": 30 })).await;
            let (ctx, _) = kit.ctx("funding_search", http.clone(), &[("SEC_USER_AGENT", "climbOS")]);
            run_funding_search(&ctx, &payload, 0.0).await.unwrap();
            assert_eq!(state(&kit, &id).await["error"], FORM_D_NOT_SET_UP);
            assert!(http.requests().is_empty());
            // A bad payload.
            let (id, payload) = queue(&kit, &ws, &user, "funding_search", json!({ "state": "tx", "industry": "technology", "days": 31 })).await;
            run_funding_search(&ctx, &payload, 0.0).await.unwrap();
            assert_eq!(state(&kit, &id).await["error"], "Pick 30, 90 or 180 days.");

            // The first search reads the SEC and keeps the answer for 12 hours.
            let (id, payload) = queue(&kit, &ws, &user, "funding_search", json!({ "state": "tx", "industry": "technology", "days": 30, "min_amount": "1000000" })).await;
            let (ctx, log) = kit.ctx("funding_search", http.clone(), &ua);
            run_funding_search(&ctx, &payload, 0.0).await.unwrap();
            let st = state(&kit, &id).await;
            assert_eq!(st["status"], "done", "{st}");
            let r = &st["result"];
            assert_eq!((r["cached"].clone(), r["found"].clone(), r["read"].clone(), r["capped"].clone()), (json!(false), json!(1), json!(2), json!(false)));
            assert_eq!(r["companies"][0]["formD"]["amountSold"], 2500000);
            assert_eq!(r["query"]["label"], "Technology companies in Texas, last 30 days, at least $1m raised");
            assert_eq!(r["attribution"], FORM_D_ATTRIBUTION);
            assert_eq!(http.requests().len(), 3);
            let cache = kit.owner("select key, round(extract(epoch from expires_at - now()))::int as ttl from public.worker_cache", &[]).await;
            assert_eq!(cache[0]["key"], "funding_search:v1:tx|technology|30");
            assert!((43_190..=43_200).contains(&cache[0]["ttl"].as_i64().unwrap()));
            assert!(log.lock().unwrap().iter().any(|l| l.starts_with("info funding_search: funding search done ") && l.contains("\"cached\":false")));

            // The same search again: from the cache, a higher minimum applied after it, nothing sent.
            let (id, payload) = queue(&kit, &ws, &user, "funding_search", json!({ "state": "TX", "industry": "technology", "days": "30", "min_amount": 5000000 })).await;
            run_funding_search(&ctx, &payload, 0.0).await.unwrap();
            let r = state(&kit, &id).await["result"].clone();
            assert_eq!((r["cached"].clone(), r["found"].clone(), r["companies"].as_array().unwrap().len()), (json!(true), json!(1), 0));
            assert_eq!(http.requests().len(), 3);

            // The SEC refusing the User-Agent fails the request without a retry.
            let refused = FakeHttp::status(403);
            let (id, payload) = queue(&kit, &ws, &user, "funding_search", json!({ "state": "NY", "industry": "any", "days": 90 })).await;
            let (ctx, _) = kit.ctx("funding_search", refused, &ua);
            run_funding_search(&ctx, &payload, 0.0).await.unwrap();
            assert!(state(&kit, &id).await["error"].as_str().unwrap().starts_with("SEC EDGAR refused the request (403)."));

            // The Mac app has no SEC_USER_AGENT: the contact set in Admin › Data sources is used instead.
            use base64::Engine;
            let key = base64::engine::general_purpose::STANDARD.encode([7u8; 32]);
            let sealed = crate::api::secrets::seal("climbOS admin@climbos.app", &crate::api::secrets::parse_key(&key).unwrap(), None).unwrap();
            kit.owner("insert into public.platform_secrets (provider, label, ciphertext, last4, active) values ('sec_user_agent', 'Main', $1, '.app', true)", &[json!(sealed)]).await;
            let refused = FakeHttp::status(403);
            let (id, payload) = queue(&kit, &ws, &user, "funding_search", json!({ "state": "CA", "industry": "any", "days": 90 })).await;
            let (ctx, _) = kit.ctx("funding_search", refused.clone(), &[("CONNECTIONS_KEY", key.as_str())]);
            run_funding_search(&ctx, &payload, 0.0).await.unwrap();
            assert!(!refused.requests().is_empty());
            assert_ne!(state(&kit, &id).await["error"], FORM_D_NOT_SET_UP);
        });
    }

    /// Every function gives the TypeScript's recorded answer (fixtures/form-d.json, rust-task-parity.test.ts).
    #[test]
    fn parity_with_the_typescript() {
        let f = fixture();
        let each = |name: &str, run: &dyn Fn(&Value) -> Value| {
            for c in f[name].as_array().unwrap_or_else(|| panic!("{name} missing")) {
                assert_eq!(run(&c["in"]), c["out"], "{name}({})", c["in"]);
            }
        };
        let query = |q: &Value| FormDQuery { state: q["state"].as_str().unwrap().into(), industry: q["industry"].as_str().unwrap().into(), days: q["days"].as_f64().unwrap() };
        each("parseFormDXml", &|i| parse_form_d_xml(i.as_str().unwrap()).unwrap_or(Value::Null));
        each("validSecUserAgent", &|i| json!(valid_sec_user_agent(i.as_str())));
        each("industryGroupOf", &|i| json!(industry_group_of(i.as_str())));
        each("windowDates", &|i| {
            let (start, end) = window_dates(i["days"].as_f64().unwrap(), date_parse(i["now"].as_str().unwrap()).unwrap());
            json!({ "start": start, "end": end })
        });
        each("formDTextQuery", &|i| json!(form_d_text_query(i.as_str().unwrap())));
        each("formDSearchUrl", &|i| json!(form_d_search_url(&query(&i["query"]), date_parse(i["now"].as_str().unwrap()).unwrap(), i["from"].as_u64().unwrap() as usize)));
        each("parseFormDSearch", &|i| match parse_form_d_search(i) {
            Ok((total, hits)) => json!({ "total": jn(total), "hits": hits.iter().map(hit_json).collect::<Vec<_>>() }),
            Err(e) => json!({ "error": e }),
        });
        each("latestPerIssuer", &|i| {
            let rows: Vec<Hit> = i.as_array().unwrap().iter().map(|r| Hit { accession: r["accession"].as_str().unwrap().into(), cik: r["cik"].as_str().unwrap().into(), filed_on: r["filedOn"].as_str().unwrap().into(), form: String::new(), name: String::new(), filings: 1 }).collect();
            Value::Array(latest_per_issuer(&rows).iter().map(|h| json!({ "accession": h.accession, "cik": h.cik, "filedOn": h.filed_on, "filings": h.filings })).collect())
        });
        each("formDXmlUrl", &|i| json!(form_d_xml_url(i[0].as_str().unwrap(), i[1].as_str().unwrap())));
        each("formDFilingUrl", &|i| json!(form_d_filing_url(i[0].as_str().unwrap(), i[1].as_str().unwrap())));
        each("readFundingQuery", &|i| match read_funding_query(i) {
            Ok((q, min)) => json!({ "state": q.state, "industry": q.industry, "days": jn(q.days), "minAmount": min.map(jn) }),
            Err(e) => json!({ "error": e.message }),
        });
        each("fundingLabel", &|i| json!(funding_label(&query(i), i["minAmount"].as_f64())));
        each("fundingSearchCacheKey", &|i| json!(funding_search_cache_key(i[0].as_str().unwrap(), i[1].as_str().unwrap(), i[2].as_f64().unwrap())));
        let rt = tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap();
        each("findRecentlyFunded", &|i| {
            let http = fake_sec(i["answers"].clone());
            let o = FindOpts { gap_ms: 0.0, max_filings: i["maxFilings"].as_u64().unwrap() as usize, ..FindOpts::new("climbOS admin@climbos.app", date_parse(i["now"].as_str().unwrap()).unwrap()) };
            let r = rt.block_on(find_recently_funded(http.as_ref(), &query(&i["query"]), &o, &|_, _, _| {}));
            match r {
                Ok(result) => json!({ "result": result, "sent": sent_json(&http) }),
                Err(e) => json!({ "error": e.message(), "sent": sent_json(&http) }),
            }
        });
    }
}
