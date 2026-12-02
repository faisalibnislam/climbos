//! Buying signals from the US and UK registers (@climbos/leads signals-registers.ts): SEC EDGAR full-text search
//! for a company's Form D raises, S-1 and 8-K Item 5.02 filings (with form-d.ts's primary_doc.xml reading and
//! edgar.ts's "may be a US company"), Companies House director appointments and resignations (company level, no
//! names), and NPI registrations in new cities (npi.ts, public-records.ts). Company names compare as
//! company-names.ts does; states as us-states.ts.

use std::collections::{HashMap, HashSet};

use serde_json::{json, Value};

use super::signals::SignalDraft;
use super::watch_http::{safe_fetch, search_params, Fetch};
use super::{cmp16, jn, len16, round, strings, trim};
use crate::js_re;
use crate::tasks::http::Http;
use crate::tasks::js::iso;

pub const EDGAR_SEARCH_URL: &str = "https://efts.sec.gov/LATEST/search-index";
pub const REGISTER_WINDOW_DAYS: f64 = 180.0;
pub const COMPANIES_HOUSE_API: &str = "https://api.company-information.service.gov.uk";
pub const NPI_API: &str = "https://npiregistry.cms.hhs.gov/api/";
const ARCHIVES: &str = "https://www.sec.gov/Archives/edgar/data";
const DAY_MS: f64 = 86_400_000.0;

fn iso_day(ms: f64) -> String {
    cut10(&iso(ms))
}

fn cut10(s: &str) -> String {
    s.chars().take(10).collect()
}

pub fn encode_component(s: &str) -> String {
    crate::tasks::outreach::mail::encode_uri_component(s)
}

/// companies-house.ts companiesHouseUrl.
pub fn companies_house_url(number: &str) -> String {
    format!("https://find-and-update.company-information.service.gov.uk/company/{}", encode_component(number))
}

/// The company a register detector looks for (signals-registers.ts RegisterCompany).
#[derive(Debug, Clone, Default)]
pub struct RegisterCompany {
    pub name: String,
    pub domain: Option<String>,
    pub city: Option<String>,
    pub address: Option<String>,
    pub postcode: Option<String>,
    pub country: Option<String>,
    pub cik: Option<String>,
}

impl RegisterCompany {
    pub fn from_json(v: &Value) -> Self {
        let s = |k: &str| v[k].as_str().map(str::to_string);
        RegisterCompany { name: s("name").unwrap_or_default(), domain: s("domain"), city: s("city"), address: s("address"), postcode: s("postcode"), country: s("country"), cik: s("cik") }
    }
}

// ---------------------------------------------------------------- names (company-names.ts, us-states.ts)

/// NFKD with the combining accents (U+0300–U+036F) taken off.
pub fn fold(s: &str) -> String {
    crate::search::lexicon::decompose(s, true).chars().filter(|c| !('\u{300}'..='\u{36F}').contains(c)).collect()
}

fn name_words(raw: &str, suffixes: &[&str]) -> String {
    let s = fold(raw).to_lowercase();
    let s = js_re!(r"/[a-z]{2,3}/?\s*$").replacen(&s, 1, " ").replace('&', " and ");
    let s = js_re!(r"[^a-z0-9]+").replace_all(&s, " ");
    s.split(' ').filter(|w| !w.is_empty() && !suffixes.contains(w)).collect::<Vec<_>>().join(" ")
}

const COMPANY_SUFFIXES: [&str; 21] = ["ltd", "limited", "plc", "llp", "lp", "llc", "inc", "incorporated", "corp", "corporation", "co", "company", "the", "sa", "nv", "ag", "gmbh", "bv", "pty", "cic", "uk"];

/// company-names.ts normaliseCompanyName: "The Smile Dental Co. Ltd" → "smile dental".
pub fn normalise_company_name(raw: &str) -> String {
    name_words(raw, &COMPANY_SUFFIXES)
}

/// "www.smile-dental.co.uk" → "smiledental".
pub fn domain_label(domain: &str) -> String {
    let host = domain.to_lowercase();
    let host = host.strip_prefix("www.").unwrap_or(&host);
    host.split('.').next().unwrap_or("").chars().filter(|c| c.is_ascii_lowercase() || c.is_ascii_digit()).collect()
}

/// 1 when the domain spells the name, 0.5 when one contains the other.
pub fn domain_matches_name(domain: Option<&str>, name: &str) -> f64 {
    let Some(domain) = domain.filter(|d| !d.is_empty()) else { return 0.0 };
    let label = domain_label(domain);
    let n = normalise_company_name(name).replace(' ', "");
    if label.is_empty() || n.is_empty() {
        return 0.0;
    }
    if label == n {
        return 1.0;
    }
    if len16(&label) >= 5 && len16(&n) >= 5 && (label.contains(&n) || n.contains(&label)) {
        return 0.5;
    }
    0.0
}

const US_STATES: [(&str, &str); 51] = [
    ("alabama", "AL"), ("alaska", "AK"), ("arizona", "AZ"), ("arkansas", "AR"), ("california", "CA"), ("colorado", "CO"), ("connecticut", "CT"),
    ("delaware", "DE"), ("florida", "FL"), ("georgia", "GA"), ("hawaii", "HI"), ("idaho", "ID"), ("illinois", "IL"), ("indiana", "IN"), ("iowa", "IA"),
    ("kansas", "KS"), ("kentucky", "KY"), ("louisiana", "LA"), ("maine", "ME"), ("maryland", "MD"), ("massachusetts", "MA"), ("michigan", "MI"),
    ("minnesota", "MN"), ("mississippi", "MS"), ("missouri", "MO"), ("montana", "MT"), ("nebraska", "NE"), ("nevada", "NV"),
    ("new hampshire", "NH"), ("new jersey", "NJ"), ("new mexico", "NM"), ("new york", "NY"), ("north carolina", "NC"),
    ("north dakota", "ND"), ("ohio", "OH"), ("oklahoma", "OK"), ("oregon", "OR"), ("pennsylvania", "PA"), ("rhode island", "RI"),
    ("south carolina", "SC"), ("south dakota", "SD"), ("tennessee", "TN"), ("texas", "TX"), ("utah", "UT"), ("vermont", "VT"),
    ("virginia", "VA"), ("washington", "WA"), ("west virginia", "WV"), ("wisconsin", "WI"), ("wyoming", "WY"), ("district of columbia", "DC"),
];

/// "TX", "tx" or "Texas" → "TX".
pub fn us_state_code(value: &str) -> Option<String> {
    let v = trim(value);
    if v.is_empty() {
        return None;
    }
    let up = v.to_uppercase();
    if len16(v) == 2 && US_STATES.iter().any(|(_, c)| *c == up) {
        return Some(up);
    }
    let low = v.to_lowercase();
    US_STATES.iter().find(|(n, _)| *n == low).map(|(_, c)| c.to_string())
}

// ---------------------------------------------------------------- matching a company to a filer

const NAME_SUFFIXES: [&str; 24] = [
    "ltd", "limited", "plc", "llp", "lllp", "lp", "llc", "pllc", "pc", "pbc", "inc", "incorporated", "corp", "corporation", "co", "company", "the", "sa", "nv", "ag", "gmbh", "bv", "pty", "dba",
];

/// "Anthropic, PBC (ANT) (CIK 0002130357)" → "anthropic"; "APPLE INC /CA/" → "apple".
pub fn filer_key(raw: &str) -> String {
    let s = js_re!(r"\s*\(CIK \d+\)\s*", i).replace_all(raw, " ");
    let s = js_re!(r"\s*\([A-Z0-9.\-, ]{1,20}\)\s*").replace_all(&s, " ");
    name_words(&s, &NAME_SUFFIXES)
}

fn us_country(c: &str) -> bool {
    js_re!(r"^(us|usa|united states|united states of america)$", i).is_match(c)
}

/// The company's US state from its address ("Austin, TX 78701").
pub fn us_state_of(c: &RegisterCompany) -> Option<String> {
    let addr = c.address.as_deref().unwrap_or("");
    let m = js_re!(r"\b([A-Z]{2})\s+\d{5}(?:-\d{4})?\b").captures(addr).or_else(|| js_re!(r",\s*([A-Z]{2})\s*(?:,|$)").captures(addr));
    if let Some(code) = m.and_then(|m| us_state_code(&m[1])) {
        return Some(code);
    }
    addr.split(',').find_map(us_state_code)
}

/// Two or more words, or one long word the domain spells.
pub fn distinctive_name(key: &str, domain: Option<&str>, raw: &str) -> bool {
    let words: Vec<&str> = key.split(' ').filter(|w| !w.is_empty()).collect();
    if words.len() >= 2 && len16(&key.replace(' ', "")) >= 8 {
        return true;
    }
    words.len() == 1 && len16(key) >= 6 && domain_matches_name(domain, raw) == 1.0
}

#[derive(Debug, Clone, PartialEq)]
pub struct SecHit {
    pub accession: String,
    pub cik: String,
    pub form: String,
    pub filed_on: String,
    pub name: String,
    pub ticker: Option<String>,
    pub cities: Vec<String>,
    pub states: Vec<String>,
    pub items: Vec<String>,
}

impl SecHit {
    pub fn to_json(&self) -> Value {
        json!({ "accession": self.accession, "cik": self.cik, "form": self.form, "filedOn": self.filed_on, "name": self.name, "ticker": self.ticker, "cities": self.cities, "states": self.states, "items": self.items })
    }
}

fn pad10(s: &str) -> String {
    format!("{s:0>10}")
}

/// One page of EDGAR full-text search hits. Errs with EDGAR's error answer.
pub fn parse_sec_search(body: &Value) -> Result<Vec<SecHit>, String> {
    let hits = &body["hits"]["hits"];
    if truthy(&body["errorType"]) || !hits.is_array() {
        return Err("SEC search answered with an error.".into());
    }
    let mut out = Vec::new();
    for raw in hits.as_array().unwrap() {
        let s = &raw["_source"];
        let accession = match s["adsh"].as_str() {
            Some(a) => a.to_string(),
            None => {
                let id = match &raw["_id"] {
                    Value::Null => String::new(),
                    Value::String(x) => x.clone(),
                    other => other.to_string(),
                };
                id.split(':').next().unwrap_or("").to_string()
            }
        };
        let cik = strings(&s["ciks"]).into_iter().next().unwrap_or_default();
        let form = s["form"].as_str().unwrap_or("").to_string();
        let filed_on = s["file_date"].as_str().unwrap_or("").to_string();
        if !js_re!(r"^\d{10}-\d{2}-\d{6}$").is_match(&accession) || !js_re!(r"^\d{1,10}$").is_match(&cik) || form.is_empty() || !js_re!(r"^\d{4}-\d{2}-\d{2}$").is_match(&filed_on) {
            continue;
        }
        let first = strings(&s["display_names"]).into_iter().next().unwrap_or_default();
        let display = trim(&js_re!(r"\s*\(CIK \d+\)\s*$").replace(&first, "")).to_string();
        let ticker = js_re!(r"\(([A-Z][A-Z0-9.-]{0,9})(?:,\s*[A-Z][A-Z0-9.-]{0,9})*\)\s*$").captures(&display).map(|m| m[1].to_string());
        out.push(SecHit {
            accession,
            cik: pad10(&cik),
            form,
            filed_on,
            name: display,
            ticker,
            cities: strings(&s["biz_locations"]).iter().map(|l| trim(l.split(',').next().unwrap_or("")).to_lowercase()).collect(),
            states: strings(&s["biz_states"]).iter().map(|x| x.to_uppercase()).collect(),
            items: strings(&s["items"]),
        });
    }
    Ok(out)
}

fn is_fund(h: &SecHit) -> bool {
    h.items.iter().any(|i| js_re!(r"^3C", i).is_match(i))
}

/// The filer that is this company and how sure, or None.
pub fn pick_filer(company: &RegisterCompany, hits: &[SecHit]) -> Option<(String, f64)> {
    if let Some(c) = company.country.as_deref().map(trim).filter(|c| !c.is_empty()) {
        if !us_country(c) {
            return None;
        }
    }
    if let Some(cik) = company.cik.as_deref().filter(|c| !c.is_empty()) {
        let cik = pad10(cik);
        return hits.iter().any(|h| h.cik == cik).then_some((cik, 1.0));
    }
    let key = filer_key(&company.name);
    if key.is_empty() {
        return None;
    }
    let named: Vec<&SecHit> = hits.iter().filter(|h| !is_fund(h) && filer_key(&h.name) == key).collect();
    let mut ciks: Vec<String> = Vec::new();
    for h in &named {
        if !ciks.contains(&h.cik) {
            ciks.push(h.cik.clone());
        }
    }
    if ciks.is_empty() {
        return None;
    }
    let state = us_state_of(company);
    let city = company.city.as_deref().map(|c| trim(c).to_lowercase()).filter(|c| !c.is_empty());
    if state.is_some() || city.is_some() {
        let ok: Vec<&String> = ciks
            .iter()
            .filter(|cik| {
                let mine = named.iter().filter(|h| &h.cik == *cik);
                match (&state, &city) {
                    (Some(s), _) => mine.clone().any(|h| h.states.contains(s)),
                    (None, Some(c)) => mine.clone().any(|h| h.cities.contains(c)),
                    _ => false,
                }
            })
            .collect();
        return (ok.len() == 1).then(|| (ok[0].clone(), if state.is_some() && city.is_some() { 0.9 } else { 0.8 }));
    }
    (ciks.len() == 1 && distinctive_name(&key, company.domain.as_deref(), &company.name)).then(|| (ciks[0].clone(), 0.65))
}

/// A number as JavaScript's `String(n)`.
fn js_num(x: f64) -> String {
    jn(x).to_string()
}

/// "$5M", "$1.2M", "$750K", "$2.5B".
pub fn money(n: f64) -> String {
    let f = |x: f64| if x >= 10.0 { js_num(round(x)) } else { js_num(round(x * 10.0) / 10.0) };
    if n >= 1e9 {
        format!("${}B", f(n / 1e9))
    } else if n >= 1e6 {
        format!("${}M", f(n / 1e6))
    } else if n >= 1e3 {
        format!("${}K", f(n / 1e3))
    } else {
        format!("${}", js_num(round(n)))
    }
}

pub fn sec_search_url(name: Option<&str>, cik: Option<&str>, forms: &[&str], now: f64, days: f64) -> String {
    let forms = forms.join(",");
    let start = iso_day(now - days * DAY_MS);
    let end = iso_day(now);
    let mut p: Vec<(&str, String)> = vec![("forms", forms), ("dateRange", "custom".into()), ("startdt", start), ("enddt", end)];
    if let Some(cik) = cik {
        p.push(("ciks", pad10(cik)));
    } else if let Some(name) = name {
        p.push(("q", format!("\"{}\"", super::cut(&name.replace('"', ""), 120))));
    }
    let pairs: Vec<(&str, &str)> = p.iter().map(|(k, v)| (*k, v.as_str())).collect();
    format!("{EDGAR_SEARCH_URL}?{}", search_params(&pairs))
}

fn cik_number(cik: &str) -> String {
    js_num(crate::tasks::js::number(Some(&json!(cik))))
}

pub fn form_d_xml_url(cik: &str, accession: &str) -> String {
    format!("{ARCHIVES}/{}/{}/primary_doc.xml", cik_number(cik), accession.replace('-', ""))
}

pub fn form_d_filing_url(cik: &str, accession: &str) -> String {
    format!("{ARCHIVES}/{}/{}/{accession}-index.htm", cik_number(cik), accession.replace('-', ""))
}

// ---------------------------------------------------------------- primary_doc.xml (form-d.ts parseFormDXml, the parts the detector reads)

/// What the SEC detector reads from a Form D: its industry group (None for a pooled investment fund) and the amounts.
#[derive(Debug, Clone, PartialEq)]
pub struct FormD {
    pub industry: Option<String>,
    pub amount_sold: Option<f64>,
    pub offering_amount: Option<f64>,
}

fn decode_xml(s: &str) -> String {
    let s = js_re!(r"<!\[CDATA\[([\s\S]*?)\]\]>").replace_all(s, "$1");
    let s = js_re!(r"&(#x[0-9a-f]+|#\d+|[a-z]+);", i).replace_all(&s, |c: &regex::Captures| {
        let e = &c[1];
        if let Some(num) = e.strip_prefix('#') {
            let code = if num.starts_with('x') || num.starts_with('X') { u32::from_str_radix(&num[1..], 16).ok() } else { num.parse::<u32>().ok() };
            return code.filter(|n| *n > 0 && *n < 0x110000).and_then(char::from_u32).map(String::from).unwrap_or_else(|| c[0].to_string());
        }
        match e.to_lowercase().as_str() {
            "lt" => "<".into(),
            "gt" => ">".into(),
            "amp" => "&".into(),
            "quot" => "\"".into(),
            "apos" => "'".into(),
            _ => c[0].to_string(),
        }
    });
    trim(&super::squash(&s)).to_string()
}

fn xml_blocks(xml: &str, tag: &str) -> Vec<String> {
    let re = super::js_regex(&format!(r"<(?:[\w-]+:)?{tag}(?:\s[^>]*)?(?:/>|>([\s\S]*?)</(?:[\w-]+:)?{tag}\s*>)"), false);
    re.captures_iter(xml).map(|m| m.get(1).map(|g| g.as_str().to_string()).unwrap_or_default()).collect()
}

fn xml_block(xml: Option<&str>, tag: &str) -> Option<String> {
    xml_blocks(xml?, tag).into_iter().next()
}

fn text_at(xml: Option<&str>, path: &[&str]) -> Option<String> {
    let mut cur = xml.map(str::to_string);
    for t in path {
        cur = xml_block(cur.as_deref(), t);
    }
    let v = decode_xml(&js_re!(r"<[^>]*>").replace_all(&cur?, " "));
    (!v.is_empty()).then_some(v)
}

const FORM_D_INDUSTRIES: [(&str, &[&str]); 5] = [
    ("technology", &["Computers", "Telecommunications", "Other Technology"]),
    ("health_care", &["Biotechnology", "Health Insurance", "Hospitals and Physicians", "Pharmaceuticals", "Other Health Care"]),
    ("real_estate", &["Commercial", "Construction", "REITS and Finance", "Residential", "Other Real Estate"]),
    ("financial", &["Commercial Banking", "Insurance", "Investing", "Investment Banking", "Other Banking and Financial Services"]),
    ("energy", &["Coal Mining", "Electric Utilities", "Energy Conservation", "Environmental Services", "Oil and Gas", "Other Energy"]),
];

/// form-d.ts industryGroupOf: None for a pooled investment fund.
pub fn industry_group_of(t: Option<&str>) -> Option<String> {
    let Some(t) = t else { return Some("other".into()) };
    let low = t.to_lowercase();
    if low == "pooled investment fund" {
        return None;
    }
    Some(FORM_D_INDUSTRIES.iter().find(|(_, types)| types.iter().any(|x| x.to_lowercase() == low)).map(|(g, _)| g.to_string()).unwrap_or_else(|| "other".into()))
}

fn dollars(raw: Option<&str>) -> Option<f64> {
    let raw = raw?;
    let s = js_re!(r"[$,\s]").replace_all(raw, "");
    let n = crate::tasks::js::number(Some(&json!(s)));
    (n.is_finite() && n >= 0.0).then_some(n)
}

/// A Form D's primary_doc.xml, or None when it isn't one (or arrived cut short).
pub fn parse_form_d_xml(xml: &str) -> Option<FormD> {
    let doc = js_re!(r"<!--[\s\S]*?-->").replace_all(xml, "");
    if !js_re!(r"</(?:[\w-]+:)?edgarSubmission\s*>").is_match(&doc) {
        return None;
    }
    let issuer = xml_block(Some(&doc), "primaryIssuer")?;
    text_at(Some(&issuer), &["entityName"])?;
    let offering = xml_block(Some(&doc), "offeringData");
    let industry_type = text_at(offering.as_deref(), &["industryGroup", "industryGroupType"]);
    let amounts = xml_block(offering.as_deref(), "offeringSalesAmounts");
    Some(FormD {
        industry: industry_group_of(industry_type.as_deref()),
        amount_sold: dollars(text_at(amounts.as_deref(), &["totalAmountSold"]).as_deref()),
        offering_amount: dollars(text_at(amounts.as_deref(), &["totalOfferingAmount"]).as_deref()),
    })
}

// ---------------------------------------------------------------- the SEC detector

/// An SEC request: paced, the contact User-Agent, 20 s, 5 MB. 403 is the SEC refusing the User-Agent.
async fn sec_get(http: &dyn Http, url: &str, ua: &str, accept: &str) -> Result<(u16, String), String> {
    let res = safe_fetch(http, &Fetch { url: url.into(), user_agent: Some(ua.into()), accept: Some(accept.into()), timeout_ms: Some(20_000), max_bytes: Some(5_000_000), ..Default::default() }).await?;
    if res.status == 403 {
        return Err("SEC refused the request (check SEC_USER_AGENT).".into());
    }
    Ok((res.status, if res.status == 200 { res.body } else { String::new() }))
}

/// The signals from a search's hits for the matched filer, the Form D answers given by `form_d` (None when the
/// filing couldn't be read).
pub fn sec_signals(hits: &[SecHit], cik: &str, confidence: f64, form_d: &HashMap<String, Option<FormD>>) -> Vec<SignalDraft> {
    let mut mine: Vec<&SecHit> = hits.iter().filter(|h| h.cik == cik).collect();
    mine.sort_by(|a, b| cmp16(&b.filed_on, &a.filed_on));
    let mut signals = Vec::new();
    for h in form_ds(&mine) {
        let f = form_d.get(&h.accession).cloned().flatten();
        if f.as_ref().is_some_and(|f| f.industry.is_none()) {
            continue;
        }
        let amount = f.as_ref().and_then(|f| f.amount_sold).filter(|a| *a > 0.0);
        let offering = f.as_ref().and_then(|f| f.offering_amount).filter(|a| *a > 0.0);
        let reason = match (amount, offering) {
            (Some(a), _) => format!("Raised {}", money(a)),
            (None, Some(o)) => format!("Raising {}", money(o)),
            _ => "Raised money (private round)".into(),
        };
        let amend = h.form == "D/A";
        let mut s = SignalDraft::new(
            "funding",
            format!("{reason} (SEC Form D{}, filed {})", if amend { " amendment" } else { "" }, h.filed_on),
            json!({ "form": h.form, "accession": h.accession, "cik": h.cik, "filed_on": h.filed_on, "amount_sold": amount.map(jn), "offering_amount": offering.map(jn), "match_confidence": jn(confidence) }),
        );
        s.reason = Some(reason);
        s.strength = Some(if amend { 0.8 } else { 0.95 });
        s.event_at = Some(format!("{}T00:00:00Z", h.filed_on));
        s.source = Some("sec_form_d".into());
        s.source_url = Some(form_d_filing_url(&h.cik, &h.accession));
        s.dedupe_key = Some(format!("form_d:{}", h.accession));
        signals.push(s);
    }
    if let Some(s1) = mine.iter().rfind(|h| h.form == "S-1") {
        let listed = s1.ticker.is_some();
        let mut s = SignalDraft::new(
            "funding",
            if listed { format!("Registered new shares to raise money (SEC S-1, {})", s1.filed_on) } else { format!("Filed to go public (SEC S-1, {})", s1.filed_on) },
            json!({ "form": "S-1", "accession": s1.accession, "cik": s1.cik, "filed_on": s1.filed_on, "match_confidence": jn(confidence) }),
        );
        s.reason = Some(if listed { "Raising money (S-1 offering)" } else { "Filed to go public (S-1)" }.into());
        s.strength = Some(0.9);
        s.event_at = Some(format!("{}T00:00:00Z", s1.filed_on));
        s.source = Some("sec_edgar".into());
        s.source_url = Some(form_d_filing_url(&s1.cik, &s1.accession));
        s.dedupe_key = Some(format!("s1:{}", s1.cik));
        signals.push(s);
    }
    for h in mine.iter().filter(|x| x.form == "8-K" && x.items.iter().any(|i| i == "5.02")).take(2) {
        let mut s = SignalDraft::new(
            "leadership",
            format!("Leadership change: officers or directors (SEC 8-K Item 5.02, {})", h.filed_on),
            json!({ "form": "8-K", "items": h.items, "accession": h.accession, "cik": h.cik, "filed_on": h.filed_on, "match_confidence": jn(confidence) }),
        );
        s.reason = Some("Leadership change (SEC 8-K)".into());
        s.strength = Some(0.85);
        s.event_at = Some(format!("{}T00:00:00Z", h.filed_on));
        s.source = Some("sec_edgar".into());
        s.source_url = Some(form_d_filing_url(&h.cik, &h.accession));
        s.dedupe_key = Some(format!("8k_502:{}", h.accession));
        signals.push(s);
    }
    signals
}

/// The newest two raises (an amendment only when no original is in the window).
fn form_ds<'a>(mine: &[&'a SecHit]) -> Vec<&'a SecHit> {
    let d: Vec<&SecHit> = mine.iter().filter(|h| h.form == "D").take(2).copied().collect();
    if d.is_empty() {
        mine.iter().filter(|h| h.form == "D/A").take(1).copied().collect()
    } else {
        d
    }
}

/// detectSecSignals: funding, going-public and leadership signals for one company, and the filer's CIK.
pub async fn detect_sec_signals<P, F>(http: &dyn Http, company: &RegisterCompany, ua: &str, now: f64, pace: P) -> Result<(Vec<SignalDraft>, Option<String>), String>
where
    P: Fn() -> F,
    F: std::future::Future<Output = ()>,
{
    let forms = ["D", "S-1", "8-K"];
    let url = match company.cik.as_deref().filter(|c| !c.is_empty()) {
        Some(cik) => sec_search_url(None, Some(cik), &forms, now, REGISTER_WINDOW_DAYS),
        None => sec_search_url(Some(&company.name), None, &forms, now, REGISTER_WINDOW_DAYS),
    };
    pace().await;
    let (status, body) = sec_get(http, &url, ua, "application/json").await?;
    if status != 200 {
        return Err(format!("SEC search answered {status}."));
    }
    let parsed: Value = serde_json::from_str(&body).map_err(|_| "SEC search couldn't be read.".to_string())?;
    let hits = parse_sec_search(&parsed)?;
    let Some((cik, confidence)) = pick_filer(company, &hits) else { return Ok((vec![], None)) };
    let mut mine: Vec<&SecHit> = hits.iter().filter(|h| h.cik == cik).collect();
    mine.sort_by(|a, b| cmp16(&b.filed_on, &a.filed_on));
    let mut form_d = HashMap::new();
    for h in form_ds(&mine) {
        pace().await;
        // A filing that can't be read is still a raise (the TypeScript's catch).
        let f = match sec_get(http, &form_d_xml_url(&h.cik, &h.accession), ua, "application/xml,text/xml").await {
            Ok((200, xml)) => parse_form_d_xml(&xml),
            _ => None,
        };
        form_d.insert(h.accession.clone(), f);
    }
    Ok((sec_signals(&hits, &cik, confidence, &form_d), Some(cik)))
}

// ---------------------------------------------------------------- Companies House: directors, company level only

fn director_days(body: &Value, number: &str, now: f64, resigned: bool) -> Vec<SignalDraft> {
    let since = iso_day(now - REGISTER_WINDOW_DAYS * DAY_MS);
    let today = iso_day(now);
    let mut counts: Vec<(String, u32)> = Vec::new();
    for o in body["items"].as_array().map(Vec::as_slice).unwrap_or(&[]) {
        let role = o["officer_role"].as_str();
        let resigned_on = o["resigned_on"].as_str().filter(|s| !s.is_empty());
        let day = if resigned {
            if role != Some("director") || resigned_on.is_none() {
                continue;
            }
            resigned_on.unwrap()
        } else {
            let Some(a) = o["appointed_on"].as_str().filter(|s| !s.is_empty()) else { continue };
            if role != Some("director") || truthy(&o["resigned_on"]) {
                continue;
            }
            a
        };
        if !js_re!(r"^\d{4}-\d{2}-\d{2}$").is_match(day) || day < since.as_str() || day > today.as_str() {
            continue;
        }
        match counts.iter_mut().find(|(d, _)| d == day) {
            Some(c) => c.1 += 1,
            None => counts.push((day.to_string(), 1)),
        }
    }
    counts.sort_by(|a, b| cmp16(&b.0, &a.0));
    counts
        .into_iter()
        .take(3)
        .map(|(day, n)| {
            let (what, key, strength, detail) = if resigned {
                (if n == 1 { "A director resigned".to_string() } else { format!("{n} directors resigned") }, "ch_director_left", 0.7, json!({ "resigned_on": day, "count": n, "role": "director", "change": "left", "company_number": number }))
            } else {
                (if n == 1 { "New director appointed".to_string() } else { format!("{n} new directors appointed") }, "ch_director", 0.8, json!({ "appointed_on": day, "count": n, "role": "director", "company_number": number }))
            };
            let mut s = SignalDraft::new("leadership", format!("{what} (Companies House, {day})"), detail);
            s.reason = Some(what);
            s.strength = Some(strength);
            s.event_at = Some(format!("{day}T00:00:00Z"));
            s.source = Some("companies_house".into());
            s.source_url = Some(format!("{}/officers", companies_house_url(number)));
            s.dedupe_key = Some(format!("{key}:{day}"));
            s
        })
        .collect()
}

fn truthy(v: &Value) -> bool {
    match v {
        Value::Null => false,
        Value::Bool(b) => *b,
        Value::String(s) => !s.is_empty(),
        Value::Number(n) => n.as_f64().is_some_and(|x| x != 0.0),
        _ => true,
    }
}

/// Directors appointed in the window, one signal per date (at most three).
pub fn director_appointments(body: &Value, number: &str, now: f64) -> Vec<SignalDraft> {
    director_days(body, number, now, false)
}

/// Directors who resigned in the window, one signal per date (at most three).
pub fn director_resignations(body: &Value, number: &str, now: f64) -> Vec<SignalDraft> {
    director_days(body, number, now, true)
}

/// The Basic authorisation Companies House takes (the key as the user name).
pub fn ch_auth(key: &str) -> (String, String) {
    use base64::Engine;
    ("authorization".into(), format!("Basic {}", base64::engine::general_purpose::STANDARD.encode(format!("{key}:"))))
}

/// detectDirectorChanges.
pub async fn detect_director_changes(http: &dyn Http, number: &str, key: &str, now: f64) -> Result<Vec<SignalDraft>, String> {
    if !js_re!(r"^[A-Z0-9]{8}$", i).is_match(number) {
        return Ok(vec![]);
    }
    let res = safe_fetch(
        http,
        &Fetch {
            url: format!("{COMPANIES_HOUSE_API}/company/{}/officers?items_per_page=50&order_by=appointed_on", encode_component(number)),
            headers: vec![ch_auth(key)],
            accept: Some("application/json".into()),
            timeout_ms: Some(15_000),
            max_bytes: Some(2_000_000),
            ..Default::default()
        },
    )
    .await?;
    match res.status {
        401 | 403 => return Err("Companies House refused the API key.".into()),
        429 => return Err("Companies House asked us to slow down.".into()),
        404 => return Ok(vec![]),
        200 => {}
        s => return Err(format!("Companies House answered {s}.")),
    }
    let body: Value = serde_json::from_str(&res.body).map_err(|_| "Companies House sent an answer that isn't JSON.".to_string())?;
    let n = number.to_uppercase();
    let mut out = director_appointments(&body, &n, now);
    out.extend(director_resignations(&body, &n, now));
    Ok(out)
}

// ---------------------------------------------------------------- NPI: new locations of a US healthcare organisation

const KEEP_UPPER: [&str; 26] = ["LLC", "PLLC", "LLP", "LP", "PA", "PC", "PSC", "APC", "DDS", "DMD", "MD", "USA", "BBQ", "II", "III", "IV", "NYC", "DFW", "HVAC", "CVS", "YMCA", "KFC", "NE", "NW", "SE", "SW"];

/// public-records.ts tidyName: "360 DENTAL CARE P.A." → "360 Dental Care P.A."; mixed case kept.
pub fn tidy_name(raw: &str) -> String {
    let name = trim(&super::squash(raw)).to_string();
    if name.chars().any(|c| c.is_ascii_lowercase()) {
        return name;
    }
    let low = name.to_lowercase();
    let s = js_re!(r"[a-z0-9][a-z0-9'’]*").replace_all(&low, |c: &regex::Captures| {
        let w = &c[0];
        let up = w.to_uppercase();
        if KEEP_UPPER.contains(&up.as_str()) {
            return up;
        }
        let mut ch = w.chars();
        let first = ch.next().unwrap();
        format!("{}{}", first.to_uppercase(), ch.as_str())
    });
    js_re!(r"\b([A-Za-z])\.([A-Za-z])\.").replace_all(&s, |c: &regex::Captures| format!("{}.{}.", c[1].to_uppercase(), c[2].to_uppercase())).into_owned()
}

/// The parts of npiResultToCompany the expansion detector reads: (name, city, address).
pub fn npi_result_place(r: &Value) -> Option<(String, Option<String>, Option<String>)> {
    if r["enumeration_type"].as_str() != Some("NPI-2") {
        return None;
    }
    let number = match &r["number"] {
        Value::Null => String::new(),
        Value::String(s) => s.clone(),
        other => other.to_string(),
    };
    if !js_re!(r"^\d{10}$").is_match(&number) {
        return None;
    }
    let org = r["basic"]["organization_name"].as_str().map(trim).filter(|s| !s.is_empty())?;
    if let Some(st) = r["basic"]["status"].as_str() {
        if !st.is_empty() && st != "A" {
            return None;
        }
    }
    let addrs = r["addresses"].as_array().map(Vec::as_slice).unwrap_or(&[]);
    let loc = addrs.iter().find(|a| a["address_purpose"].as_str() == Some("LOCATION")).or(addrs.first())?;
    if let Some(cc) = loc["country_code"].as_str() {
        if !cc.is_empty() && cc != "US" {
            return None;
        }
    }
    let city = loc["city"].as_str().filter(|c| !trim(c).is_empty()).map(tidy_name);
    let line = [&loc["address_1"], &loc["address_2"]].iter().filter_map(|x| x.as_str().map(trim)).filter(|x| !x.is_empty()).map(tidy_name).collect::<Vec<_>>().join(", ");
    let postcode = loc["postal_code"].as_str().and_then(|p| js_re!(r"^\s*(\d{5})").captures(p).map(|m| m[1].to_string()));
    let st = [loc["state"].as_str().filter(|s| !s.is_empty()).map(str::to_string), postcode].into_iter().flatten().collect::<Vec<_>>().join(" ");
    let address = [Some(line), city.clone(), Some(st)].into_iter().flatten().filter(|s| !s.is_empty()).collect::<Vec<_>>().join(", ");
    Some((tidy_name(org), city, (!address.is_empty()).then_some(address)))
}

pub fn npi_name_url(name: &str) -> String {
    let clean = js_re!(r"[^A-Za-z0-9 &'-]").replace_all(name, " ");
    let clean = super::cut(trim(&super::squash(&clean)), 100);
    format!("{NPI_API}?{}", search_params(&[("version", "2.1"), ("enumeration_type", "NPI-2"), ("organization_name", &clean), ("limit", "50")]))
}

/// Registrations under exactly the company's name, made in the window, in a city it isn't known in (at most three).
pub fn npi_expansion(body: &Value, company: &RegisterCompany, known_cities: &[String], now: f64) -> Vec<SignalDraft> {
    if body["Errors"].as_array().is_some_and(|e| !e.is_empty()) {
        return vec![];
    }
    let key = filer_key(&company.name);
    if key.is_empty() {
        return vec![];
    }
    let since = iso_day(now - REGISTER_WINDOW_DAYS * DAY_MS);
    let known: HashSet<String> = known_cities.iter().chain(std::iter::once(&company.city.clone().unwrap_or_default())).map(|c| trim(c).to_lowercase()).filter(|c| !c.is_empty()).collect();
    let mut out: Vec<(String, SignalDraft)> = Vec::new();
    for r in body["results"].as_array().map(Vec::as_slice).unwrap_or(&[]) {
        let enumerated = r["basic"]["enumeration_date"].as_str().unwrap_or("");
        if !js_re!(r"^\d{4}-\d{2}-\d{2}$").is_match(enumerated) || enumerated < since.as_str() {
            continue;
        }
        let Some((name, Some(city_name), address)) = npi_result_place(r) else { continue };
        if filer_key(&name) != key {
            continue;
        }
        let city = city_name.to_lowercase();
        if known.contains(&city) || out.iter().any(|(c, _)| *c == city) {
            continue;
        }
        let state = address.as_deref().and_then(|a| js_re!(r"\b([A-Z]{2})\s+\d{5}\b").captures(a).map(|m| m[1].to_string())).unwrap_or_default();
        let npi = match &r["number"] {
            Value::String(s) => s.clone(),
            other => other.to_string(),
        };
        let mut s = SignalDraft::new(
            "expansion",
            format!("New location registered in {city_name}{} (NPI registry, {enumerated})", if state.is_empty() { String::new() } else { format!(", {state}") }),
            json!({ "city": city_name, "state": if state.is_empty() { Value::Null } else { json!(state) }, "npi": npi, "enumerated_on": enumerated }),
        );
        s.reason = Some(format!("New location in {city_name}"));
        s.strength = Some(0.8);
        s.event_at = Some(format!("{enumerated}T00:00:00Z"));
        s.source = Some("npi".into());
        s.source_url = Some(format!("https://npiregistry.cms.hhs.gov/provider-view/{npi}"));
        s.dedupe_key = Some(format!("npi_city:{}:{}", state.to_lowercase(), super::cut(&city, 80)));
        out.push((city, s));
    }
    out.into_iter().take(3).map(|(_, s)| s).collect()
}

/// detectNpiExpansion.
pub async fn detect_npi_expansion(http: &dyn Http, company: &RegisterCompany, known_cities: &[String], now: f64) -> Result<Vec<SignalDraft>, String> {
    if let Some(c) = company.country.as_deref().map(trim).filter(|c| !c.is_empty()) {
        if !us_country(c) {
            return Ok(vec![]);
        }
    }
    let res = safe_fetch(http, &Fetch { url: npi_name_url(&company.name), accept: Some("application/json".into()), timeout_ms: Some(15_000), max_bytes: Some(3_000_000), ..Default::default() }).await?;
    if res.status != 200 {
        return Err(format!("NPI registry answered {}.", res.status));
    }
    let body: Value = serde_json::from_str(&res.body).map_err(|_| "NPI registry sent an answer that isn't JSON.".to_string())?;
    Ok(npi_expansion(&body, company, known_cities, now))
}

/// npi.ts npiKindFor: whether a kind of business is one the registry lists.
pub fn npi_kind_for(category: &str) -> bool {
    let c = category.to_lowercase();
    let c = js_re!(r"[_-]+").replace_all(&c, " ");
    let c = trim(&super::squash(&c)).to_string();
    if c.is_empty() || js_re!(r"\b(vets?|veterinar\w*|animals?|pets?|dogs?|cats?|beauty|hair|nails?|tattoos?|cosmetics?)\b").is_match(&c) {
        return false;
    }
    const WORDS: [&str; 26] = [
        r"\borthodont",
        r"\b(dentists?|dental|dentistry)\b",
        r"\burgent care\b",
        r"\b(optometrists?|optometry|eye doctors?|eye care)\b",
        r"\b(ophthalmolog)",
        r"\b(podiatr|foot doctor)",
        r"\b(dermatolog|skin clinic)",
        r"\b(primary care|family (doctor|medicine|practice)|doctors?|gps?|physicians?|medical (practice|office|group)|internal medicine)\b",
        r"\b(clinics?|medical (centre|center)|health (clinic|centre|center))\b",
        r"\b(pharmacy|pharmacies|chemists?|drug ?stores?)\b",
        r"\bchiropract",
        r"\b(physical therap(y|ist|ists)|physiotherap(y|ist|ists)|physios?)\b",
        r"\boccupational therap",
        r"\b(speech therap(y|ist)|speech language)",
        r"\b(home health|home care|home healthcare)\b",
        r"\bhospices?\b",
        r"\b(nursing homes?|skilled nursing|care homes?)\b",
        r"\bassisted living\b",
        r"\bhospitals?\b",
        r"\bpsychologists?\b",
        r"\bmassage",
        r"\b(mental health|counsell?ors?|counsell?ing|therapists?|behavio(u)?ral health)\b",
        r"\bacupunctur",
        r"\b(audiolog|hearing)",
        r"\b(dietitians?|nutritionists?)\b",
        r"\b(medical lab|clinical lab|laborator(y|ies))\b",
    ];
    static RES: std::sync::OnceLock<Vec<regex::Regex>> = std::sync::OnceLock::new();
    RES.get_or_init(|| WORDS.iter().map(|w| super::js_regex(w, false)).collect()).iter().any(|r| r.is_match(&c))
}

/// edgar.ts mayBeUsCompany: false when the company is clearly outside the US.
pub fn may_be_us_company(country: Option<&str>, domain: Option<&str>) -> bool {
    if let Some(c) = country.map(trim).filter(|c| !c.is_empty()) {
        return js_re!(r"^(us|usa|united states|united states of america|america)$", i).is_match(c);
    }
    let Some(d) = domain.map(trim).filter(|d| !d.is_empty()) else { return true };
    // CC_TLD = /\.(?!us$)[a-z]{2}$/i: a two-letter ending other than .us.
    let low = d.to_lowercase();
    let b = low.as_bytes();
    let cc = b.len() >= 3 && b[b.len() - 3] == b'.' && b[b.len() - 2].is_ascii_lowercase() && b[b.len() - 1].is_ascii_lowercase() && !low.ends_with(".us");
    !cc
}

/// form-d-options.ts validSecUserAgent: names something and gives a contact email.
pub fn valid_sec_user_agent(ua: &str) -> bool {
    !ua.is_empty() && len16(trim(ua)) <= 200 && js_re!(r"\S+@\S+\.\S+").is_match(ua) && js_re!(r"[A-Za-z]").is_match(&js_re!(r"\S+@\S+").replacen(ua, 1, ""))
}
