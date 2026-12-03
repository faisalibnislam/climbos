//! Company facts from open registries (packages/leads/src/registry.ts lookupCompanyFacts): Wikidata by website,
//! Companies House with a key (and its current directors), SEC EDGAR with a User-Agent, the national registers
//! (Norway, France, Finland, Australia) and GLEIF, merged by each source's priority (facts.ts mergeFacts).

use std::collections::HashMap;
use std::sync::{Arc, Mutex, OnceLock};

use serde_json::{json, Map, Value};

use super::common::{bare_domain, component, fetch_trusted};
use super::SourceCtx;
use crate::tasks::intel::boards::legal_name_key;
use crate::tasks::intel::filings::{domain_matches_name, may_be_us_company, normalise_company_name};
use crate::tasks::intel::news::strip_accents;
use crate::tasks::intel::registers::{register_info, unwrap_jsonp};
use crate::tasks::intel::sources::{safe_fetch, SafeOpts};
use crate::tasks::intel::watch_http::{SourceClient, SourceReq};
use crate::tasks::intel::{jn, js_regex, len16, trim};
use crate::tasks::js::locale_compare;

// ------------------------------------------------------------------------------------------------ facts.ts

const EMPLOYEE_BANDS: [(f64, Option<f64>); 8] = [(1.0, Some(10.0)), (11.0, Some(50.0)), (51.0, Some(200.0)), (201.0, Some(500.0)), (501.0, Some(1000.0)), (1001.0, Some(5000.0)), (5001.0, Some(10000.0)), (10001.0, None)];

/// "10,001" (`toLocaleString("en")` for whole numbers).
pub fn thousands(n: f64) -> String {
    let s = (n as i64).abs().to_string();
    let mut out = String::new();
    for (i, c) in s.chars().enumerate() {
        if i > 0 && (s.len() - i).is_multiple_of(3) {
            out.push(',');
        }
        out.push(c);
    }
    out
}

/// `employeeRange(count)` -> (label, min, max).
pub fn employee_range(count: f64) -> (String, f64, Option<f64>) {
    let n = crate::tasks::intel::round(count).max(1.0);
    let (min, max) = EMPLOYEE_BANDS.iter().copied().find(|(lo, hi)| n >= *lo && hi.is_none_or(|h| n <= h)).unwrap_or(EMPLOYEE_BANDS[0]);
    let label = match max {
        None => format!("{}+", thousands(min)),
        Some(m) => format!("{min}-{m}"),
    };
    (label, min, max)
}

pub fn fact_priority(source: &str) -> i32 {
    match source {
        "companies_house" | "brreg" | "recherche_entreprises" | "prh" | "abr" => 4,
        "sec_edgar" => 3,
        "gleif" => 2,
        "wikidata" => 1,
        _ => 0,
    }
}

/// `mergeFacts(...parts)`: the highest-priority source wins each field (a later one wins a tie); registry ids join.
pub fn merge_facts(parts: &[&Value]) -> Value {
    let mut out = Map::new();
    let mut ids: Option<(Map<String, Value>, Value)> = None;
    for part in parts {
        let Some(p) = part.as_object() else { continue };
        for (k, v) in p {
            if k == "registry_ids" || v.is_null() || v == &json!(false) {
                continue;
            }
            let replace = match out.get(k) {
                None => true,
                Some(prev) => fact_priority(v["source"].as_str().unwrap_or("")) >= fact_priority(prev["source"].as_str().unwrap_or("")),
            };
            if replace {
                out.insert(k.clone(), v.clone());
            }
        }
        if let Some(r) = p.get("registry_ids").filter(|r| r.is_object()) {
            let mut value = ids.as_ref().map(|(m, _)| m.clone()).unwrap_or_default();
            for (k, v) in r["value"].as_object().cloned().unwrap_or_default() {
                value.insert(k, v);
            }
            ids = Some((value, r["at"].clone()));
        }
    }
    if let Some((value, at)) = ids {
        out.insert("registry_ids".into(), json!({ "value": value, "at": at }));
    }
    Value::Object(out)
}

fn src(source: &str, at: &str, url: &str, confidence: f64) -> Map<String, Value> {
    let mut m = Map::new();
    m.insert("source".into(), json!(source));
    m.insert("at".into(), json!(at));
    m.insert("url".into(), json!(url));
    m.insert("confidence".into(), jn(confidence));
    m
}

fn field(base: &Map<String, Value>, value: impl Into<Value>, extra: &[(&str, Value)]) -> Value {
    let mut m = base.clone();
    m.insert("value".into(), value.into());
    for (k, v) in extra {
        m.insert((*k).into(), v.clone());
    }
    Value::Object(m)
}

fn ids(source: &str, id: &str, at: &str) -> Value {
    json!({ "value": { source: id }, "at": at })
}

fn s(v: &Value) -> Option<String> {
    v.as_str().map(|x| trim(x).to_string()).filter(|x| !x.is_empty())
}

/// `.toLowerCase().replace(/(^|[\s'-])(\p{L})/gu, upper)`.
pub fn title_case(x: &str) -> String {
    let lower = x.to_lowercase();
    let mut out = String::new();
    let mut prev: Option<char> = None;
    for c in lower.chars() {
        let start = prev.is_none_or(|p| crate::tasks::outreach::js::is_space(p) || p == '\'' || p == '-');
        if start && c.is_alphabetic() {
            out.extend(c.to_uppercase());
        } else {
            out.push(c);
        }
        prev = Some(c);
    }
    out
}

fn date_ok(d: &str) -> bool {
    js_regex(r"^\d{4}-\d{2}-\d{2}$", false).is_match(d)
}

fn year_of(d: &str) -> f64 {
    d.get(..4).and_then(|y| y.parse::<f64>().ok()).unwrap_or(f64::NAN)
}

// ------------------------------------------------------------------------------------------------ names and matching

/// company-names.ts `nameSimilarity(a, b)`: Dice over character bigrams of the names without legal forms.
pub fn name_similarity(a: &str, b: &str) -> f64 {
    let x: Vec<u16> = normalise_company_name(a).replace(' ', "").encode_utf16().collect();
    let y: Vec<u16> = normalise_company_name(b).replace(' ', "").encode_utf16().collect();
    if x.is_empty() || y.is_empty() {
        return 0.0;
    }
    if x == y {
        return 1.0;
    }
    if x.len() < 2 || y.len() < 2 {
        return 0.0;
    }
    let grams = |s: &[u16]| {
        let mut m: Vec<([u16; 2], usize)> = Vec::new();
        for w in s.windows(2) {
            let g = [w[0], w[1]];
            match m.iter_mut().find(|(k, _)| *k == g) {
                Some(e) => e.1 += 1,
                None => m.push((g, 1)),
            }
        }
        m
    };
    let (bx, by) = (grams(&x), grams(&y));
    let both: usize = bx.iter().map(|(g, n)| (*n).min(by.iter().find(|(k, _)| k == g).map(|(_, m)| *m).unwrap_or(0))).sum();
    2.0 * both as f64 / ((x.len() - 1 + (y.len() - 1)) as f64)
}

fn plain_text(v: Option<&str>) -> String {
    let d = strip_accents(v.unwrap_or("")).to_lowercase();
    trim(&js_regex(r"[^a-z0-9]+", false).replace_all(&d, " ")).to_string()
}

fn postcode_key(v: Option<&str>) -> String {
    v.unwrap_or("").to_uppercase().chars().filter(|c| c.is_ascii_uppercase() || c.is_ascii_digit()).collect()
}

fn city_key(v: Option<&str>) -> String {
    js_regex(r"\bsaint\b", false).replace_all(&plain_text(v), "st").into_owned()
}

/// registry-match.ts `websiteDomain(raw)`.
pub fn website_domain(raw: Option<&str>) -> Option<String> {
    let t = trim(raw.unwrap_or(""));
    if t.is_empty() {
        return None;
    }
    let no_scheme = js_regex(r"^https?://", true).replace(t, "").into_owned();
    let host = no_scheme.split(['/', '?', '#']).next().unwrap_or("");
    bare_domain(host)
}

/// A register's candidate (RegisterCandidate) with what the lookup keeps of it.
#[derive(Clone, Debug)]
pub struct Candidate {
    pub id: String,
    pub name: String,
    pub other_names: Vec<String>,
    pub website: Option<String>,
    pub postcode: Option<String>,
    pub city: Option<String>,
    pub active: Option<bool>,
    pub raw: Value,
}

/// The company being matched (MatchCompany).
#[derive(Clone, Debug, Default)]
pub struct MatchCompany {
    pub name: Option<String>,
    pub domain: Option<String>,
    pub website: Option<String>,
    pub postcode: Option<String>,
    pub city: Option<String>,
}

/// `pickRegisterMatch(company, candidates)` -> (candidate, confidence, basis).
pub fn pick_register_match(company: &MatchCompany, candidates: &[Candidate]) -> Option<(Candidate, f64, &'static str)> {
    let name = company.name.as_deref().filter(|n| !trim(n).is_empty())?;
    let want = legal_name_key(name);
    let domain = website_domain(company.domain.as_deref().or(company.website.as_deref()));
    let pc = postcode_key(company.postcode.as_deref());
    let city = city_key(company.city.as_deref());
    let mut scored: Vec<(Candidate, f64, &'static str)> = Vec::new();
    for c in candidates {
        let names: Vec<&String> = std::iter::once(&c.name).chain(c.other_names.iter()).filter(|n| !trim(n).is_empty()).collect();
        let same_name = !want.is_empty() && names.iter().any(|n| legal_name_key(n) == want);
        let close_name = names.iter().any(|n| name_similarity(name, n) >= 0.5);
        let site = website_domain(c.website.as_deref());
        if let (Some(d), Some(s)) = (&domain, &site) {
            if s == d && (same_name || close_name) {
                scored.push((c.clone(), 0.95, "website"));
                continue;
            }
        }
        if !same_name {
            continue;
        }
        if let (Some(d), Some(s)) = (&domain, &site) {
            if s != d {
                continue;
            }
        }
        if !pc.is_empty() && postcode_key(c.postcode.as_deref()) == pc {
            scored.push((c.clone(), 0.9, "name_postcode"));
        } else if !city.is_empty() && city_key(c.city.as_deref()) == city {
            scored.push((c.clone(), 0.8, "name_city"));
        }
    }
    let active = |c: &Candidate| c.active != Some(false);
    scored.sort_by(|a, b| b.1.partial_cmp(&a.1).unwrap_or(std::cmp::Ordering::Equal).then((active(&b.0) as i32).cmp(&(active(&a.0) as i32))));
    let best = scored.first()?.clone();
    if let Some(next) = scored.get(1) {
        if next.1 == best.1 && active(&next.0) == active(&best.0) {
            return None;
        }
    }
    Some(best)
}

// ------------------------------------------------------------------------------------------------ countries (gleif.ts)

fn regions() -> &'static Value {
    static R: OnceLock<Value> = OnceLock::new();
    R.get_or_init(|| serde_json::from_str(include_str!("data/region-names.json")).expect("regions"))
}

const NOT_COUNTRIES: [&str; 5] = ["ZZ", "EU", "EZ", "UN", "QO"];

fn canonical_region(code: &str) -> String {
    regions()["canonical"][code].as_str().unwrap_or(code).to_string()
}

/// `countryName(code)` (Intl.DisplayNames in English).
pub fn country_name(code: &str) -> String {
    regions()["names"][code].as_str().unwrap_or(code).to_string()
}

fn country_by_name(p: &str) -> Option<String> {
    static M: OnceLock<HashMap<String, String>> = OnceLock::new();
    let m = M.get_or_init(|| {
        let mut m = HashMap::new();
        for a in b'A'..=b'Z' {
            for b in b'A'..=b'Z' {
                let code = format!("{}{}", a as char, b as char);
                if let Some(name) = regions()["names"][&code].as_str() {
                    if canonical_region(&code) == code && !NOT_COUNTRIES.contains(&code.as_str()) {
                        m.insert(name.to_lowercase(), code);
                    }
                }
            }
        }
        m
    });
    m.get(p).cloned()
}

fn country_alias(p: &str) -> Option<&'static str> {
    Some(match p {
        "uk" | "gbr" | "great britain" | "britain" | "england" | "scotland" | "wales" | "northern ireland" => "GB",
        "usa" | "united states of america" | "america" | "u s" | "u s a" => "US",
        "deu" => "DE",
        "fra" => "FR",
        "can" => "CA",
        "aus" => "AU",
        "irl" => "IE",
        "nld" | "the netherlands" | "holland" => "NL",
        "esp" => "ES",
        "ita" => "IT",
        "che" => "CH",
        _ => return None,
    })
}

/// gleif.ts `countryCode(raw)`.
pub fn country_code(raw: Option<&str>) -> Option<String> {
    let t = trim(raw.unwrap_or(""));
    if t.is_empty() {
        return None;
    }
    if t.chars().count() == 2 && t.chars().all(|c| c.is_ascii_alphabetic()) {
        let code = canonical_region(&t.to_uppercase());
        return (!NOT_COUNTRIES.contains(&code.as_str()) && regions()["names"][&code].is_string()).then_some(code);
    }
    let p = plain_text(Some(t));
    country_alias(&p).map(str::to_string).or_else(|| country_by_name(&p))
}

const GENERIC_CC_TLDS: [&str; 23] = ["io", "co", "ai", "me", "tv", "fm", "ly", "gg", "to", "cc", "ws", "sh", "so", "vc", "la", "nu", "tk", "ac", "am", "im", "is", "it", "app"];

fn tld_of(domain: Option<&str>) -> String {
    let d = trim(domain.unwrap_or("")).to_lowercase();
    let d = d.strip_suffix('.').unwrap_or(&d).to_string();
    d.rsplit('.').next().unwrap_or("").to_string()
}

/// `gleifCountry(c, hint)`.
pub fn gleif_country(country: Option<&str>, domain: Option<&str>, hint: Option<&str>) -> Option<String> {
    if country.is_some_and(|c| !trim(c).is_empty()) {
        return country_code(country);
    }
    let tld = tld_of(domain);
    if tld.len() == 2 && tld.bytes().all(|b| b.is_ascii_lowercase()) && !GENERIC_CC_TLDS.contains(&tld.as_str()) {
        return country_code(Some(&tld));
    }
    country_code(hint)
}

/// registry-match.ts `registerCountry(c, hint)`.
pub fn register_country(country: Option<&str>, domain: Option<&str>, hint: Option<&str>) -> Option<String> {
    if country.is_some_and(|c| !trim(c).is_empty()) {
        return country_code(country);
    }
    let tld = tld_of(domain);
    if ["no", "fr", "fi", "au"].contains(&tld.as_str()) {
        return Some(tld.to_uppercase());
    }
    country_code(hint)
}

// ------------------------------------------------------------------------------------------------ Wikidata

pub const WIKIDATA_SPARQL: &str = "https://query.wikidata.org/sparql";

/// `websiteVariants(domain)`.
pub fn website_variants(domain: &str) -> Vec<String> {
    let h = domain.to_lowercase();
    let h = h.strip_prefix("www.").unwrap_or(&h);
    let h = h.strip_suffix('.').unwrap_or(h).to_string();
    if !js_regex(r"^[a-z0-9.-]+\.[a-z]{2,}$", false).is_match(&h) {
        return vec![];
    }
    let mut out = Vec::new();
    for scheme in ["https", "http"] {
        for host in [h.clone(), format!("www.{h}")] {
            for tail in ["", "/"] {
                out.push(format!("{scheme}://{host}{tail}"));
            }
        }
    }
    out
}

/// `wikidataQuery(domain)`.
pub fn wikidata_query(domain: &str) -> Option<String> {
    let urls = website_variants(domain);
    if urls.is_empty() {
        return None;
    }
    let values = urls.iter().map(|u| format!("<{u}>")).collect::<Vec<_>>().join(" ");
    Some(format!(
        "SELECT ?item ?itemLabel ?employees ?asOf ?inception ?industryLabel ?hqLabel ?countryLabel WHERE {{\n  VALUES ?website {{ {values} }}\n  ?item wdt:P856 ?website .\n  OPTIONAL {{ ?item p:P1128 ?st . ?st ps:P1128 ?employees . OPTIONAL {{ ?st pq:P585 ?asOf }} }}\n  OPTIONAL {{ ?item wdt:P571 ?inception }}\n  OPTIONAL {{ ?item wdt:P452 ?industry }}\n  OPTIONAL {{ ?item wdt:P159 ?hq }}\n  OPTIONAL {{ ?item wdt:P17 ?country }}\n  SERVICE wikibase:label {{ bd:serviceParam wikibase:language \"en\". }}\n}} LIMIT 200"
    ))
}

fn wd_label(v: &Value) -> Option<String> {
    let s = v["value"].as_str()?;
    if js_regex(r"^Q\d+$", false).is_match(s) {
        return None;
    }
    Some(crate::tasks::intel::cut(trim(s), 120))
}

/// `parseWikidata(body, companyName, at)` -> SourceResult JSON (`{ facts, id, confidence }`) or null.
pub fn parse_wikidata(body: &Value, company_name: Option<&str>, at: &str) -> Value {
    let bindings: Vec<&Value> = body["results"]["bindings"].as_array().map(|b| b.iter().filter(|x| x["item"]["value"].as_str().is_some_and(|v| !v.is_empty())).collect()).unwrap_or_default();
    if bindings.is_empty() {
        return Value::Null;
    }
    let mut items: Vec<(String, Vec<&Value>)> = Vec::new();
    for b in &bindings {
        let item = b["item"]["value"].as_str().unwrap_or("").to_string();
        match items.iter_mut().find(|(k, _)| *k == item) {
            Some(e) => e.1.push(b),
            None => items.push((item, vec![b])),
        }
    }
    let mut ranked: Vec<(f64, &(String, Vec<&Value>))> = items.iter().map(|it| (company_name.map(|n| name_similarity(n, it.1[0]["itemLabel"]["value"].as_str().unwrap_or(""))).unwrap_or(0.0), it)).collect();
    ranked.sort_by(|a, b| b.0.partial_cmp(&a.0).unwrap_or(std::cmp::Ordering::Equal));
    let (sim, (item, rows)) = ranked[0];
    let qid = item.rsplit('/').next().unwrap_or("").to_string();
    let url = format!("https://www.wikidata.org/wiki/{qid}");
    let confidence = if company_name.is_some_and(|n| !n.is_empty()) && sim < 0.5 { 0.6 } else { 0.85 };
    let base = src("wikidata", at, &url, confidence);
    let mut facts = Map::new();
    facts.insert("registry_ids".into(), ids("wikidata", &qid, at));
    let mut readings: Vec<(f64, Option<String>)> = rows
        .iter()
        .map(|r| (r["employees"]["value"].as_str().map(|v| crate::tasks::js::number(Some(&json!(v)))).unwrap_or(f64::NAN), r["asOf"]["value"].as_str().map(str::to_string)))
        .filter(|(n, _)| n.is_finite() && *n > 0.0)
        .collect();
    readings.sort_by(|a, b| locale_compare(b.1.as_deref().unwrap_or(""), a.1.as_deref().unwrap_or("")).then(b.0.partial_cmp(&a.0).unwrap_or(std::cmp::Ordering::Equal)));
    if let Some((n, as_of)) = readings.first() {
        let (label, min, max) = employee_range(*n);
        facts.insert("employees".into(), field(&base, label, &[("count", jn(crate::tasks::intel::round(*n))), ("min", jn(min)), ("max", max.map(jn).unwrap_or(Value::Null)), ("as_of", json!(as_of.as_ref().map(|a| crate::tasks::intel::cut(a, 10))))]));
    }
    let mut founded: Vec<String> = rows.iter().filter_map(|r| r["inception"]["value"].as_str().map(str::to_string)).filter(|v| js_regex(r"^-?\d{4}", false).is_match(v)).collect();
    founded.sort();
    if let Some(f) = founded.first() {
        let year = year_of(f);
        let at_year = super::common::date_ms(at).map(|ms| crate::tasks::intel::cut(&super::common::iso(ms), 4).parse::<f64>().unwrap_or(f64::NAN)).unwrap_or(f64::NAN);
        if year > 1000.0 && year <= at_year {
            facts.insert("founded".into(), field(&base, crate::tasks::intel::cut(f, 10), &[("year", jn(year))]));
        }
    }
    let mut industries: Vec<String> = Vec::new();
    for r in rows.iter() {
        if let Some(l) = wd_label(&r["industryLabel"]) {
            if !industries.contains(&l) {
                industries.push(l);
            }
        }
    }
    industries.truncate(3);
    if !industries.is_empty() {
        facts.insert("industry".into(), field(&base, industries.join(", "), &[]));
    }
    let hq = rows.iter().find_map(|r| wd_label(&r["hqLabel"]));
    let country = rows.iter().find_map(|r| wd_label(&r["countryLabel"]));
    if let Some(h) = &hq {
        let v = match &country {
            Some(c) if !h.contains(c.as_str()) => format!("{h}, {c}"),
            _ => h.clone(),
        };
        facts.insert("hq".into(), field(&base, v, &[]));
    }
    if let Some(c) = &country {
        facts.insert("country".into(), field(&base, c.clone(), &[]));
    }
    json!({ "facts": facts, "id": qid, "confidence": confidence })
}

async fn polite_gap(key: &str, gap_ms: f64) {
    static LAST: OnceLock<tokio::sync::Mutex<HashMap<String, f64>>> = OnceLock::new();
    let m = LAST.get_or_init(|| tokio::sync::Mutex::new(HashMap::new()));
    let mut g = m.lock().await;
    let now = crate::tasks::intel::now_ms();
    let wait = g.get(key).copied().unwrap_or(0.0) + gap_ms - now;
    if wait > 0.0 {
        super::common::sleep(wait as u64).await;
    }
    g.insert(key.into(), crate::tasks::intel::now_ms());
}

async fn wikidata_lookup(ctx: &SourceCtx, name: Option<&str>, domain: &str, at: &str) -> Result<Value, String> {
    let Some(query) = wikidata_query(domain) else { return Ok(Value::Null) };
    polite_gap("wikidata", 1000.0).await;
    let res = fetch_trusted(ctx, &format!("{WIKIDATA_SPARQL}?format=json&query={}", component(&query)), "application/sparql-results+json", 20_000, 2_000_000).await?;
    if res.status == 429 {
        return Err("Wikidata asked us to slow down.".into());
    }
    if res.status != 200 {
        return Err(format!("Wikidata answered {}.", res.status));
    }
    let body: Value = serde_json::from_str(&res.body).map_err(|_| "Wikidata's answer couldn't be read.".to_string())?;
    Ok(parse_wikidata(&body, name, at))
}

// ------------------------------------------------------------------------------------------------ Companies House

pub const COMPANIES_HOUSE_API: &str = "https://api.company-information.service.gov.uk";

pub fn companies_house_url(number: &str) -> String {
    format!("https://find-and-update.company-information.service.gov.uk/company/{}", component(number))
}

/// `isUkCompany(c)`.
pub fn is_uk_company(country: Option<&str>, postcode: Option<&str>, domain: Option<&str>) -> bool {
    if country.is_some_and(|c| !c.is_empty() && js_regex(r"^(gb|uk|gbr|united kingdom|great britain|britain|england|scotland|wales|northern ireland)$", true).is_match(trim(c))) {
        return true;
    }
    if postcode.is_some_and(|p| !p.is_empty() && js_regex(r"^[A-Z]{1,2}\d[A-Z\d]?\s*\d[A-Z]{2}$", true).is_match(trim(p))) {
        return true;
    }
    domain.is_some_and(|d| !d.is_empty() && js_regex(r"\.uk$", true).is_match(trim(d)))
}

fn ch_postcode(p: Option<&str>) -> String {
    js_regex(r"\s+", false).replace_all(&p.unwrap_or("").to_uppercase(), "").into_owned()
}

fn outward(p: &str) -> String {
    let n = len16(p);
    crate::tasks::intel::cut(p, n.saturating_sub(3))
}


/// `pickCompaniesHouseMatch(company, items)` -> `{ item, confidence }` or null.
pub fn pick_companies_house_match(name: &str, domain: Option<&str>, postcode: Option<&str>, items: &[Value]) -> Value {
    let pc = ch_postcode(postcode);
    let mut scored: Vec<(Value, f64, f64)> = Vec::new();
    for item in items {
        let (Some(_), Some(title)) = (item["company_number"].as_str().filter(|s| !s.is_empty()), item["title"].as_str().filter(|s| !s.is_empty())) else { continue };
        let sim = name_similarity(name, title);
        let ipc = ch_postcode(item["address"]["postal_code"].as_str());
        let pcs = if !pc.is_empty() && !ipc.is_empty() {
            if pc == ipc {
                1.0
            } else if !outward(&pc).is_empty() && outward(&pc) == outward(&ipc) {
                0.5
            } else {
                0.0
            }
        } else {
            0.0
        };
        let status = match item["company_status"].as_str() {
            Some("active") => 0.05,
            Some("dissolved") => -0.15,
            _ => 0.0,
        };
        let confidence = (0.6 * sim + 0.25 * pcs + 0.15 * domain_matches_name(domain, title) + status).min(1.0);
        if sim >= 0.8 && confidence >= 0.65 {
            scored.push((item.clone(), pcs, confidence));
        }
    }
    scored.sort_by(|a, b| b.2.partial_cmp(&a.2).unwrap_or(std::cmp::Ordering::Equal));
    let Some(best) = scored.first() else { return Value::Null };
    if let Some(next) = scored.get(1) {
        if best.2 - next.2 < 0.05 && best.1 < 1.0 {
            return Value::Null;
        }
    }
    json!({ "item": best.0, "confidence": jn(crate::tasks::intel::round(best.2 * 100.0) / 100.0) })
}

fn sic_code(c: &str) -> Option<&'static str> {
    Some(match c {
        "47910" => "Retail sale via mail order houses or via Internet",
        "56101" => "Licensed restaurants",
        "56102" => "Unlicensed restaurants and cafes",
        "62011" => "Ready-made interactive leisure and entertainment software development",
        "62012" => "Business and domestic software development",
        "62020" => "Information technology consultancy activities",
        "62090" => "Other information technology service activities",
        "63110" => "Data processing, hosting and related activities",
        "68100" => "Buying and selling of own real estate",
        "68209" => "Other letting and operating of own or leased real estate",
        "69102" => "Solicitors",
        "69201" => "Accounting and auditing activities",
        "70100" => "Activities of head offices",
        "70229" => "Management consultancy activities other than financial management",
        "73110" => "Advertising agencies",
        "74100" => "Specialised design activities",
        "74909" => "Other professional, scientific and technical activities n.e.c.",
        "74990" => "Non-trading company",
        "82990" => "Other business support service activities n.e.c.",
        "85590" => "Other education n.e.c.",
        "86210" => "General medical practice activities",
        "86230" => "Dental practice activities",
        "86900" => "Other human health activities",
        "93130" => "Fitness facilities",
        "96020" => "Hairdressing and other beauty treatment",
        "96090" => "Other service activities n.e.c.",
        "99999" => "Dormant Company",
        _ => return None,
    })
}

const SIC_SECTIONS: [(f64, f64, &str); 21] = [
    (1.0, 3.0, "Agriculture, forestry and fishing"),
    (5.0, 9.0, "Mining and quarrying"),
    (10.0, 33.0, "Manufacturing"),
    (35.0, 35.0, "Electricity, gas, steam and air conditioning supply"),
    (36.0, 39.0, "Water supply, sewerage and waste management"),
    (41.0, 43.0, "Construction"),
    (45.0, 47.0, "Wholesale and retail trade"),
    (49.0, 53.0, "Transportation and storage"),
    (55.0, 56.0, "Accommodation and food services"),
    (58.0, 63.0, "Information and communication"),
    (64.0, 66.0, "Financial and insurance activities"),
    (68.0, 68.0, "Real estate activities"),
    (69.0, 75.0, "Professional, scientific and technical activities"),
    (77.0, 82.0, "Administrative and support services"),
    (84.0, 84.0, "Public administration and defence"),
    (85.0, 85.0, "Education"),
    (86.0, 88.0, "Human health and social work"),
    (90.0, 93.0, "Arts, entertainment and recreation"),
    (94.0, 96.0, "Other service activities"),
    (97.0, 98.0, "Households as employers"),
    (99.0, 99.0, "Extraterritorial organisations"),
];

/// `sicDescription(code)`.
pub fn sic_description(code: &str) -> Option<String> {
    let c = trim(code);
    if let Some(d) = sic_code(c) {
        return Some(d.into());
    }
    let division = crate::tasks::js::number(Some(&json!(crate::tasks::intel::cut(c, 2))));
    SIC_SECTIONS.iter().find(|(lo, hi, _)| division >= *lo && division <= *hi).map(|(_, _, n)| n.to_string())
}

/// `officerDisplayName(raw)`: "SMITH, John Paul" -> "John Paul Smith".
pub fn officer_display_name(raw: &str) -> String {
    let mut parts = raw.splitn(2, ',').map(|p| trim(p).to_string());
    let surname = parts.next().unwrap_or_default();
    match parts.next().filter(|f| !f.is_empty()) {
        None => title_case(trim(raw)),
        Some(fore) => trim(&js_regex(r"\s+", false).replace_all(&format!("{fore} {}", title_case(&surname)), " ")).to_string(),
    }
}

/// names.ts `splitName(raw)` -> (display, first, last).
pub fn split_name(raw: &str) -> Option<(String, String, Option<String>)> {
    let (first, last) = crate::directory::enrich::split_name(raw)?;
    // splitName's display is every kept word; the Directory's port returns first and last only, so rebuild it.
    let s = js_regex(r"\s*\([^)]*\)", false).replace_all(raw, "");
    let s = js_regex(r",\s*(jr|sr)\.?\b", true).replacen(&s, 1, "");
    let s = js_regex(r",.*$", false).replacen(&s, 1, "");
    let s = trim(&js_regex(r"\s+", false).replace_all(&s, " ")).to_string();
    const TITLES: &[&str] = &["dr", "mr", "mrs", "ms", "miss", "mx", "prof", "professor", "sir", "dame", "rev", "gov", "sen", "rep", "hon", "col", "gen", "lt", "ret", "capt", "cpt", "maj", "sgt", "adm", "cmdr", "fr", "judge", "amb"];
    const SUFFIXES: &[&str] = &["jr", "sr", "ii", "iii", "iv"];
    let bare = |w: &str| {
        let l = w.to_lowercase();
        l.strip_suffix('.').unwrap_or(&l).to_string()
    };
    let mut words: Vec<&str> = s.split(' ').filter(|w| !w.is_empty() && !TITLES.contains(&bare(w).as_str())).collect();
    while words.len() > 1 && SUFFIXES.contains(&bare(words[words.len() - 1]).as_str()) {
        words.pop();
    }
    let initial = js_regex(r"^\p{Lu}\.?$", false);
    let n = words.len();
    let kept: Vec<&str> = words.iter().enumerate().filter(|(i, w)| *i == 0 || *i + 1 == n || !initial.is_match(w)).map(|(_, w)| *w).collect();
    Some((kept.join(" "), first, last))
}

/// `parseDirectors(body, number, max)`.
pub fn parse_directors(body: &Value, number: &str, max: usize) -> Vec<Value> {
    let mut items: Vec<&Value> = body["items"].as_array().map(|a| a.iter().filter(|o| o["officer_role"] == "director" && o["resigned_on"].as_str().is_none_or(|r| r.is_empty()) && o["name"].as_str().is_some_and(|n| !n.is_empty())).collect()).unwrap_or_default();
    items.sort_by(|a, b| locale_compare(b["appointed_on"].as_str().unwrap_or(""), a["appointed_on"].as_str().unwrap_or("")));
    let mut out = Vec::new();
    let mut seen: Vec<String> = Vec::new();
    for o in items {
        let display = officer_display_name(o["name"].as_str().unwrap_or(""));
        let Some((d, first, last)) = split_name(&display) else { continue };
        if seen.contains(&d.to_lowercase()) {
            continue;
        }
        seen.push(d.to_lowercase());
        out.push(json!({ "name": d, "firstName": first, "lastName": last, "role": "Director", "appointedOn": o["appointed_on"].as_str(), "url": format!("{}/officers", companies_house_url(number)) }));
        if out.len() >= max {
            break;
        }
    }
    out
}

/// `parseCompaniesHouseProfile(body, at, confidence)`.
pub fn parse_companies_house_profile(p: &Value, at: &str, confidence: f64) -> Value {
    let number = p["company_number"].as_str().unwrap_or("");
    let base = src("companies_house", at, &companies_house_url(number), confidence);
    let mut facts = Map::new();
    facts.insert("registry_ids".into(), ids("companies_house", number, at));
    if let Some(d) = p["date_of_creation"].as_str().filter(|d| date_ok(d)) {
        facts.insert("founded".into(), field(&base, d, &[("year", jn(year_of(d)))]));
    }
    let mut sic: Vec<String> = Vec::new();
    for c in super::common::strings(&p["sic_codes"]) {
        if let Some(d) = sic_description(&c) {
            if !sic.contains(&d) {
                sic.push(d);
            }
        }
    }
    sic.truncate(2);
    if !sic.is_empty() {
        facts.insert("industry".into(), field(&base, sic.join("; "), &[]));
    }
    if let Some(st) = p["company_status"].as_str().filter(|x| !x.is_empty()) {
        facts.insert("status".into(), field(&base, st, &[]));
    }
    if let Some(n) = s(&p["company_name"]) {
        facts.insert("legal_name".into(), field(&base, n, &[]));
    }
    let a = &p["registered_office_address"];
    if a.is_object() {
        let office: Vec<String> = ["locality", "postal_code", "country"].iter().filter_map(|k| a[*k].as_str().filter(|x| !trim(x).is_empty()).map(str::to_string)).collect();
        if !office.is_empty() {
            facts.insert("registered_office".into(), field(&base, office.join(", "), &[]));
        }
        if let Some(c) = a["country"].as_str().filter(|c| !c.is_empty()) {
            facts.insert("country".into(), field(&base, c, &[]));
        }
    }
    Value::Object(facts)
}

async fn companies_house_lookup(ctx: &SourceCtx, name: &str, domain: Option<&str>, postcode: Option<&str>, key: &str, at: &str) -> Result<Value, String> {
    use base64::Engine;
    let auth = format!("Basic {}", base64::engine::general_purpose::STANDARD.encode(format!("{key}:")));
    let get = |path: String| {
        let auth = auth.clone();
        async move {
            let o = SafeOpts { accept: Some("application/json".into()), headers: vec![("authorization".into(), auth)], timeout_ms: 15_000, max_bytes: 2_000_000, trusted: true, ..Default::default() };
            let res = safe_fetch(&*ctx.http, &format!("{COMPANIES_HOUSE_API}{path}"), &o).await?;
            match res.status {
                401 | 403 => Err("Companies House refused the API key.".to_string()),
                429 => Err("Companies House asked us to slow down.".to_string()),
                404 => Ok(Value::Null),
                200 => serde_json::from_str::<Value>(&res.body).map_err(|_| "Companies House's answer couldn't be read.".to_string()),
                st => Err(format!("Companies House answered {st}.")),
            }
        }
    };
    let search = get(format!("/search/companies?q={}&items_per_page=20", component(&crate::tasks::intel::cut(name, 160)))).await?;
    let m = pick_companies_house_match(name, domain, postcode, search["items"].as_array().map(|a| a.as_slice()).unwrap_or(&[]));
    if m.is_null() {
        return Ok(Value::Null);
    }
    let number = m["item"]["company_number"].as_str().unwrap_or("").to_string();
    let confidence = m["confidence"].as_f64().unwrap_or(0.0);
    let profile = get(format!("/company/{}", component(&number))).await?;
    if profile.is_null() {
        return Ok(Value::Null);
    }
    let officers = get(format!("/company/{}/officers?items_per_page=50", component(&number))).await.unwrap_or(Value::Null);
    let directors = if officers.is_null() { vec![] } else { parse_directors(&officers, &number, 5) };
    Ok(json!({ "facts": parse_companies_house_profile(&profile, at, confidence), "id": number, "directors": directors, "confidence": jn(confidence) }))
}

// ------------------------------------------------------------------------------------------------ SEC EDGAR

pub const SEC_TICKERS_URL: &str = "https://www.sec.gov/files/company_tickers.json";

fn cik10(cik: &str) -> String {
    format!("{cik:0>10}")
}

pub fn sec_company_url(cik: &str) -> String {
    format!("https://www.sec.gov/cgi-bin/browse-edgar?action=getcompany&CIK={}", cik10(cik))
}

/// `parseTickers(body)` -> `[{ cik, ticker, title }]`.
pub fn parse_tickers(body: &Value) -> Vec<Value> {
    let Some(o) = body.as_object() else { return vec![] };
    o.values().filter(|x| x["cik_str"].is_number() && x["title"].is_string()).map(|x| json!({ "cik": x["cik_str"], "ticker": match &x["ticker"] { Value::Null => String::new(), v => super::common::js_string(v) }, "title": x["title"] })).collect()
}

/// `matchTicker(name, tickers)`.
pub fn match_ticker(name: &str, tickers: &[Value]) -> Value {
    let n = normalise_company_name(name);
    if n.is_empty() {
        return Value::Null;
    }
    let hits: Vec<&Value> = tickers.iter().filter(|t| normalise_company_name(t["title"].as_str().unwrap_or("")) == n).collect();
    let mut ciks: Vec<String> = hits.iter().map(|h| h["cik"].to_string()).collect();
    ciks.sort();
    ciks.dedup();
    if ciks.len() == 1 { hits[0].clone() } else { Value::Null }
}

fn host_of(raw: &str) -> String {
    let with = if js_regex(r"^https?://", true).is_match(raw) { raw.to_string() } else { format!("https://{raw}") };
    url::Url::parse(&with).ok().and_then(|u| u.host_str().map(|h| h.to_lowercase())).map(|h| h.strip_prefix("www.").map(str::to_string).unwrap_or(h)).unwrap_or_default()
}

/// `parseSubmissions(body, domain, at)`.
pub fn parse_submissions(b: &Value, domain: Option<&str>, at: &str) -> Value {
    let Some(cik) = b["cik"].as_str().filter(|c| !c.is_empty()) else { return Value::Null };
    let site = b["website"].as_str().filter(|w| !trim(w).is_empty()).map(host_of).unwrap_or_default();
    let own = domain.map(|d| d.to_lowercase()).map(|d| d.strip_prefix("www.").map(str::to_string).unwrap_or(d)).unwrap_or_default();
    if !site.is_empty() && !own.is_empty() && site != own && !site.ends_with(&format!(".{own}")) {
        return Value::Null;
    }
    let confidence = if !site.is_empty() && !own.is_empty() { 0.9 } else { 0.7 };
    let base = src("sec_edgar", at, &sec_company_url(cik), confidence);
    let mut facts = Map::new();
    facts.insert("registry_ids".into(), ids("sec_edgar", &cik10(cik), at));
    if let Some(sic) = s(&b["sicDescription"]) {
        facts.insert("industry".into(), field(&base, sic, &[]));
    }
    if let Some(n) = s(&b["name"]) {
        facts.insert("legal_name".into(), field(&base, n, &[]));
    }
    let a = &b["addresses"]["business"];
    if a.is_object() {
        let city = a["city"].as_str().filter(|c| !c.is_empty()).map(title_case);
        let parts: Vec<String> = [city, a["stateOrCountry"].as_str().filter(|c| !c.is_empty()).map(str::to_string)].into_iter().flatten().collect();
        if !parts.is_empty() {
            facts.insert("hq".into(), field(&base, parts.join(", "), &[]));
        }
    }
    json!({ "facts": facts, "id": cik10(cik), "confidence": confidence })
}

type TickerCache = Option<(f64, String, Arc<Vec<Value>>)>;

async fn edgar_tickers(ctx: &SourceCtx, ua: &str) -> Result<Arc<Vec<Value>>, String> {
    static CACHE: Mutex<TickerCache> = Mutex::new(None);
    let now = crate::tasks::intel::now_ms();
    if let Some((at, who, rows)) = CACHE.lock().unwrap_or_else(|e| e.into_inner()).clone() {
        if who == ua && now - at < 86_400_000.0 {
            return Ok(rows);
        }
    }
    let o = SafeOpts { accept: Some("application/json".into()), user_agent: Some(ua.into()), timeout_ms: 20_000, max_bytes: 8_000_000, trusted: true, ..Default::default() };
    let res = safe_fetch(&*ctx.http, SEC_TICKERS_URL, &o).await?;
    if res.status != 200 {
        return Err(format!("SEC answered {} for the ticker list.", res.status));
    }
    let body: Value = serde_json::from_str(&res.body).map_err(|e| e.to_string())?;
    let rows = Arc::new(parse_tickers(&body));
    *CACHE.lock().unwrap_or_else(|e| e.into_inner()) = Some((now, ua.into(), rows.clone()));
    Ok(rows)
}

async fn edgar_lookup(ctx: &SourceCtx, name: &str, domain: Option<&str>, ua: &str, at: &str) -> Result<Value, String> {
    let tickers = edgar_tickers(ctx, ua).await?;
    let hit = match_ticker(name, &tickers);
    if hit.is_null() {
        return Ok(Value::Null);
    }
    let cik = hit["cik"].to_string();
    let o = SafeOpts { accept: Some("application/json".into()), user_agent: Some(ua.into()), timeout_ms: 20_000, max_bytes: 30_000_000, trusted: true, ..Default::default() };
    let res = safe_fetch(&*ctx.http, &format!("https://data.sec.gov/submissions/CIK{}.json", cik10(&cik)), &o).await?;
    if res.status == 404 {
        return Ok(Value::Null);
    }
    if res.status != 200 {
        return Err(format!("SEC answered {}.", res.status));
    }
    let body: Value = serde_json::from_str(&res.body).map_err(|_| "SEC's answer couldn't be read.".to_string())?;
    Ok(parse_submissions(&body, domain, at))
}

// ------------------------------------------------------------------------------------------------ GLEIF

pub const GLEIF_API: &str = "https://api.gleif.org/api/v1";

pub fn gleif_record_url(lei: &str) -> String {
    format!("https://search.gleif.org/#/record/{}", component(lei))
}

const LEGAL_NAME_TYPES: [&str; 3] = ["ALTERNATIVE_LANGUAGE_LEGAL_NAME", "AUTO_ASCII_TRANSLITERATED_LEGAL_NAME", "PREFERRED_ASCII_TRANSLITERATED_LEGAL_NAME"];

fn gleif_legal_names(r: &Value) -> Vec<String> {
    let e = &r["attributes"]["entity"];
    let mut out: Vec<String> = Vec::new();
    if let Some(n) = e["legalName"]["name"].as_str() {
        out.push(n.to_string());
    }
    for list in [&e["otherNames"], &e["transliteratedOtherNames"]] {
        for n in list.as_array().into_iter().flatten() {
            if n["type"].as_str().is_some_and(|t| LEGAL_NAME_TYPES.contains(&t)) {
                if let Some(x) = n["name"].as_str() {
                    out.push(x.to_string());
                }
            }
        }
    }
    out.into_iter().filter(|n| !trim(n).is_empty()).collect()
}

fn gleif_status(r: &Value) -> Option<String> {
    let st = r["attributes"]["entity"]["status"].as_str()?.to_uppercase();
    (st != "NULL" && !st.is_empty()).then_some(st)
}

/// `pickGleifMatch(company, country, records)` -> `{ record, confidence }` or null.
pub fn pick_gleif_match(name: &str, city: Option<&str>, country: &str, records: &[Value]) -> Value {
    let key = legal_name_key(name);
    if key.is_empty() {
        return Value::Null;
    }
    let ck = city_key(city);
    let mut by: Vec<(String, Value)> = Vec::new();
    for r in records {
        let e = &r["attributes"]["entity"];
        let Some(lei) = r["id"].as_str().or(r["attributes"]["lei"].as_str()).filter(|l| !l.is_empty()) else { continue };
        if !e.is_object() || e["category"] == "SOLE_PROPRIETOR" {
            continue;
        }
        let reg = r["attributes"]["registration"]["status"].as_str().unwrap_or("").to_uppercase();
        if reg == "DUPLICATE" || reg == "ANNULLED" {
            continue;
        }
        if !gleif_legal_names(r).iter().any(|n| legal_name_key(n) == key) {
            continue;
        }
        if e["legalAddress"]["country"].as_str().map(str::to_uppercase).as_deref() != Some(country) {
            continue;
        }
        if !ck.is_empty() && city_key(e["legalAddress"]["city"].as_str()) != ck && city_key(e["headquartersAddress"]["city"].as_str()) != ck {
            continue;
        }
        let mut rec = r.clone();
        rec["id"] = json!(lei);
        match by.iter_mut().find(|(k, _)| k == lei) {
            Some(x) => x.1 = rec,
            None => by.push((lei.to_string(), rec)),
        }
    }
    let all: Vec<Value> = by.into_iter().map(|(_, v)| v).collect();
    let active: Vec<&Value> = all.iter().filter(|r| gleif_status(r).as_deref() == Some("ACTIVE")).collect();
    let pool: Vec<&Value> = if active.is_empty() { all.iter().collect() } else { active };
    if pool.len() != 1 {
        return Value::Null;
    }
    let record = pool[0];
    let mut confidence: f64 = if ck.is_empty() { 0.85 } else { 0.9 };
    if gleif_status(record).as_deref() != Some("ACTIVE") {
        confidence -= 0.15;
    }
    if record["attributes"]["registration"]["status"].as_str().map(str::to_uppercase).as_deref() == Some("LAPSED") {
        confidence -= 0.05;
    }
    json!({ "record": record, "confidence": jn(crate::tasks::intel::round(confidence * 100.0) / 100.0) })
}

fn titled_upper(x: &str) -> String {
    if x == x.to_uppercase() { title_case(x) } else { x.to_string() }
}

/// `formatGleifAddress(a)`.
pub fn format_gleif_address(a: &Value) -> String {
    if !a.is_object() {
        return String::new();
    }
    let country = a["country"].as_str().map(str::to_uppercase).unwrap_or_default();
    let state = if ["US", "CA", "AU"].contains(&country.as_str()) { a["region"].as_str().filter(|r| !r.is_empty()).map(|r| js_regex(r"^[A-Z]{2}-", false).replace(r, "").into_owned()).unwrap_or_default() } else { String::new() };
    let city = a["city"].as_str().filter(|c| !c.is_empty()).map(|c| titled_upper(trim(c))).unwrap_or_default();
    let mid: Vec<String> = [state, a["postalCode"].as_str().map(|p| trim(p).to_string()).unwrap_or_default()].into_iter().filter(|x| !x.is_empty()).collect();
    let parts = [city, mid.join(" "), if country.is_empty() { String::new() } else { country_name(&country) }];
    parts.into_iter().filter(|p| !p.is_empty()).collect::<Vec<_>>().join(", ")
}

/// `parseGleifRecord(match, at, { parents, legalFormName })`.
/// A parent's (LEI, legal name).
pub type Parent = Option<(String, String)>;

pub fn parse_gleif_record(m: &Value, at: &str, parents: (Parent, Parent), legal_form_name: Option<&str>) -> Value {
    let record = &m["record"];
    let confidence = m["confidence"].as_f64().unwrap_or(0.0);
    let lei = record["id"].as_str().unwrap_or("");
    let e = &record["attributes"]["entity"];
    let base = src("gleif", at, &gleif_record_url(lei), confidence);
    let mut facts = Map::new();
    facts.insert("registry_ids".into(), ids("gleif", lei, at));
    if let Some(n) = s(&e["legalName"]["name"]) {
        facts.insert("legal_name".into(), field(&base, n, &[]));
    }
    let form = legal_form_name.map(trim).filter(|f| !f.is_empty()).map(str::to_string).or_else(|| s(&e["legalForm"]["other"])).unwrap_or_default();
    if !form.is_empty() {
        let extra: Vec<(&str, Value)> = e["legalForm"]["id"].as_str().filter(|c| !c.is_empty()).map(|c| vec![("code", json!(c))]).unwrap_or_default();
        facts.insert("legal_form".into(), field(&base, form, &extra));
    }
    if let Some(st) = gleif_status(record) {
        facts.insert("status".into(), field(&base, st.to_lowercase(), &[]));
    }
    let office = format_gleif_address(&e["legalAddress"]);
    if !office.is_empty() {
        facts.insert("registered_office".into(), field(&base, office, &[]));
    }
    let hq = format_gleif_address(&e["headquartersAddress"]);
    if !hq.is_empty() {
        facts.insert("hq".into(), field(&base, hq, &[]));
    }
    if let Some(c) = e["legalAddress"]["country"].as_str().filter(|c| !c.is_empty()) {
        facts.insert("country".into(), field(&base, country_name(&c.to_uppercase()), &[]));
    }
    if let Some(auth) = s(&e["registeredAt"]["id"]).filter(|a| a != "RA999999") {
        facts.insert("registration_authority".into(), field(&base, auth, &[("number", json!(s(&e["registeredAs"])))]));
    }
    for (k, p) in [("direct_parent", parents.0), ("ultimate_parent", parents.1)] {
        if let Some((plei, pname)) = p {
            let mut b = base.clone();
            b.insert("url".into(), json!(gleif_record_url(&plei)));
            facts.insert(k.into(), field(&b, pname, &[("lei", json!(plei))]));
        }
    }
    json!({ "facts": facts, "id": lei, "confidence": jn(confidence) })
}

async fn gleif_get(ctx: &SourceCtx, path: &str) -> Result<Value, String> {
    polite_gap("gleif", 1000.0).await;
    let res = fetch_trusted(ctx, &format!("{GLEIF_API}{path}"), "application/vnd.api+json", 10_000, 3_000_000).await?;
    match res.status {
        404 => Ok(Value::Null),
        429 => Err("GLEIF asked us to slow down.".into()),
        200 => serde_json::from_str(&res.body).map_err(|_| "GLEIF's answer couldn't be read.".to_string()),
        st => Err(format!("GLEIF answered {st}.")),
    }
}

fn form_query(pairs: &[(&str, &str)]) -> String {
    let mut s = url::form_urlencoded::Serializer::new(String::new());
    for (k, v) in pairs {
        s.append_pair(k, v);
    }
    s.finish()
}

/// `gleifSearchPath(name, country)`.
pub fn gleif_search_path(name: &str, country: &str) -> String {
    format!("/lei-records?{}", form_query(&[("filter[entity.legalName]", name), ("filter[entity.legalAddress.country]", country), ("page[size]", "25"), ("include", "direct-parent,ultimate-parent")]))
}

async fn legal_form_name(ctx: &SourceCtx, code: &str) -> Option<String> {
    static CACHE: OnceLock<Mutex<HashMap<String, Option<String>>>> = OnceLock::new();
    let c = CACHE.get_or_init(|| Mutex::new(HashMap::new()));
    if let Some(hit) = c.lock().unwrap_or_else(|e| e.into_inner()).get(code).cloned() {
        return hit;
    }
    let body = gleif_get(ctx, &format!("/entity-legal-forms/{}", component(code))).await.ok()?;
    let names = body["data"]["attributes"]["names"].as_array().cloned().unwrap_or_default();
    let n = names.iter().find(|x| x["languageCode"] == "en").or(names.first());
    let name = n.and_then(|n| if n["languageCode"] == "en" { n["localName"].as_str() } else { n["transliteratedName"].as_str().or(n["localName"].as_str()) }).map(|x| trim(x).to_string()).filter(|x| !x.is_empty());
    let mut g = c.lock().unwrap_or_else(|e| e.into_inner());
    if g.len() > 500 {
        g.clear();
    }
    g.insert(code.into(), name.clone());
    name
}

async fn gleif_lookup(ctx: &SourceCtx, name: &str, city: Option<&str>, country: &str, at: &str) -> Result<Value, String> {
    let body = gleif_get(ctx, &gleif_search_path(trim(name), country)).await?;
    let records = body["data"].as_array().cloned().unwrap_or_default();
    let m = pick_gleif_match(name, city, country, &records);
    if m.is_null() {
        return Ok(Value::Null);
    }
    let rec = &m["record"];
    let lei_of = |k: &str| {
        let d = &rec["relationships"][k]["data"];
        (d["type"] == "lei-records").then(|| d["id"].as_str().map(str::to_string)).flatten().filter(|x| !x.is_empty())
    };
    let (direct, ultimate) = (lei_of("direct-parent"), lei_of("ultimate-parent"));
    let mut wanted: Vec<String> = Vec::new();
    for l in [&direct, &ultimate].into_iter().flatten() {
        if Some(l.as_str()) != rec["id"].as_str() && !wanted.contains(l) {
            wanted.push(l.clone());
        }
    }
    let mut names: HashMap<String, String> = HashMap::new();
    if !wanted.is_empty() {
        let path = format!("/lei-records?{}", form_query(&[("filter[lei]", &wanted.join(",")), ("page[size]", &wanted.len().to_string())]));
        if let Ok(b) = gleif_get(ctx, &path).await {
            for r in b["data"].as_array().into_iter().flatten() {
                if let (Some(id), Some(n)) = (r["id"].as_str(), r["attributes"]["entity"]["legalName"]["name"].as_str()) {
                    names.insert(id.into(), trim(n).to_string());
                }
            }
        }
    }
    let code = rec["attributes"]["entity"]["legalForm"]["id"].as_str().map(|c| trim(c).to_string()).filter(|c| js_regex(r"^[A-Z0-9]{4}$", false).is_match(c) && c != "8888" && c != "9999");
    let form = match code {
        Some(c) => legal_form_name(ctx, &c).await,
        None => None,
    };
    let parent = |l: &Option<String>| l.as_ref().and_then(|x| names.get(x).map(|n| (x.clone(), n.clone())));
    Ok(parse_gleif_record(&m, at, (parent(&direct), parent(&ultimate)), form.as_deref()))
}

// ------------------------------------------------------------------------------------------------ national registers

fn client(ctx: &SourceCtx, register: &str) -> SourceClient {
    SourceClient::new(register_info(register), ctx.http.clone(), crate::tasks::intel::watch_http::real_sleep(), crate::tasks::intel::watch_http::real_now())
}

fn result(facts: Value, id: &str, confidence: f64) -> Value {
    json!({ "facts": facts, "id": id, "confidence": jn(confidence) })
}

fn brreg_status(u: &Value) -> (&'static str, bool) {
    if u["slettedato"].as_str().is_some_and(|s| !s.is_empty()) {
        ("Deleted", true)
    } else if u["konkurs"] == json!(true) {
        ("Bankrupt", true)
    } else if u["underTvangsavviklingEllerTvangsopplosning"] == json!(true) {
        ("Compulsory winding up", true)
    } else if u["underAvvikling"] == json!(true) {
        ("Being wound up", true)
    } else {
        ("Active", false)
    }
}

/// `brregCandidates(body)`.
pub fn brreg_candidates(body: &Value) -> Vec<Candidate> {
    body["_embedded"]["enheter"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|u| u["organisasjonsnummer"].as_str().is_some_and(|x| !x.is_empty()) && u["navn"].as_str().is_some_and(|x| !x.is_empty()))
        .map(|u| {
            let a = if u["forretningsadresse"].is_object() { &u["forretningsadresse"] } else { &u["postadresse"] };
            Candidate {
                id: u["organisasjonsnummer"].as_str().unwrap_or("").into(),
                name: u["navn"].as_str().unwrap_or("").into(),
                other_names: u["historiskeNavn"].as_array().into_iter().flatten().filter_map(|h| h["navn"].as_str().filter(|n| !n.is_empty()).map(str::to_string)).collect(),
                website: u["hjemmeside"].as_str().map(str::to_string),
                postcode: a["postnummer"].as_str().map(str::to_string),
                city: a["poststed"].as_str().map(str::to_string),
                active: Some(!brreg_status(u).1),
                raw: u.clone(),
            }
        })
        .collect()
}

/// `parseBrregUnit(u, at, confidence)`.
pub fn parse_brreg_unit(u: &Value, at: &str, confidence: f64) -> Value {
    let id = u["organisasjonsnummer"].as_str().unwrap_or("");
    let base = src("brreg", at, &format!("https://virksomhet.brreg.no/nb/oppslag/enheter/{}", component(id)), confidence);
    let mut f = Map::new();
    f.insert("registry_ids".into(), ids("brreg", id, at));
    if let Some(n) = s(&u["navn"]) {
        f.insert("legal_name".into(), field(&base, n, &[]));
    }
    f.insert("status".into(), field(&base, brreg_status(u).0, &[]));
    if let Some(d) = u["stiftelsesdato"].as_str().or(u["registreringsdatoEnhetsregisteret"].as_str()).filter(|d| date_ok(d)) {
        f.insert("founded".into(), field(&base, d, &[("year", jn(year_of(d)))]));
    }
    if let Some(k) = u["naeringskode1"]["kode"].as_str().filter(|k| !k.is_empty()) {
        f.insert("industry".into(), field(&base, format!("{} (NACE {k})", u["naeringskode1"]["beskrivelse"].as_str().unwrap_or("NACE")), &[]));
    }
    if let Some(b) = u["organisasjonsform"]["beskrivelse"].as_str().filter(|b| !b.is_empty()) {
        let extra: Vec<(&str, Value)> = u["organisasjonsform"]["kode"].as_str().filter(|k| !k.is_empty()).map(|k| vec![("code", json!(k))]).unwrap_or_default();
        f.insert("legal_form".into(), field(&base, b, &extra));
    }
    let a = if u["forretningsadresse"].is_object() { &u["forretningsadresse"] } else { &u["postadresse"] };
    if a.is_object() {
        let land = a["landkode"].as_str().or(a["land"].as_str());
        let parts: Vec<String> = [a["poststed"].as_str().filter(|x| !x.is_empty()).map(title_case), a["postnummer"].as_str().map(str::to_string), land.map(str::to_string)].into_iter().flatten().filter(|x| !trim(x).is_empty()).collect();
        if !parts.is_empty() {
            f.insert("registered_office".into(), field(&base, parts.join(", "), &[]));
        }
        if let Some(l) = a["landkode"].as_str().filter(|x| !x.is_empty()).or(a["land"].as_str().filter(|x| !x.is_empty())) {
            f.insert("country".into(), field(&base, l, &[]));
        }
    }
    if u["harRegistrertAntallAnsatte"] == json!(true) {
        if let Some(n) = u["antallAnsatte"].as_f64().filter(|n| *n > 0.0) {
            let (label, min, max) = employee_range(n);
            f.insert("employees".into(), field(&base, label, &[("count", jn(n)), ("min", jn(min)), ("max", max.map(jn).unwrap_or(Value::Null))]));
        }
    }
    Value::Object(f)
}

const NAF_SECTIONS: [(&str, &str); 21] = [
    ("A", "Agriculture, forestry and fishing"),
    ("B", "Mining and quarrying"),
    ("C", "Manufacturing"),
    ("D", "Electricity, gas, steam and air conditioning supply"),
    ("E", "Water supply, sewerage and waste management"),
    ("F", "Construction"),
    ("G", "Wholesale and retail trade"),
    ("H", "Transportation and storage"),
    ("I", "Accommodation and food services"),
    ("J", "Information and communication"),
    ("K", "Financial and insurance activities"),
    ("L", "Real estate activities"),
    ("M", "Professional, scientific and technical activities"),
    ("N", "Administrative and support services"),
    ("O", "Public administration and defence"),
    ("P", "Education"),
    ("Q", "Human health and social work"),
    ("R", "Arts, entertainment and recreation"),
    ("S", "Other service activities"),
    ("T", "Households as employers"),
    ("U", "Extraterritorial organisations"),
];

const FR_BANDS: [(&str, f64, Option<f64>); 14] = [
    ("01", 1.0, Some(2.0)),
    ("02", 3.0, Some(5.0)),
    ("03", 6.0, Some(9.0)),
    ("11", 10.0, Some(19.0)),
    ("12", 20.0, Some(49.0)),
    ("21", 50.0, Some(99.0)),
    ("22", 100.0, Some(199.0)),
    ("31", 200.0, Some(249.0)),
    ("32", 250.0, Some(499.0)),
    ("41", 500.0, Some(999.0)),
    ("42", 1000.0, Some(1999.0)),
    ("51", 2000.0, Some(4999.0)),
    ("52", 5000.0, Some(9999.0)),
    ("53", 10000.0, None),
];

/// `rechercheCandidates(body)`.
pub fn recherche_candidates(body: &Value) -> Vec<Candidate> {
    body["results"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|r| r["siren"].as_str().is_some_and(|x| !x.is_empty()) && (r["nom_raison_sociale"].as_str().is_some_and(|x| !x.is_empty()) || r["nom_complet"].as_str().is_some_and(|x| !x.is_empty())) && r["complements"]["est_entrepreneur_individuel"] != json!(true))
        .map(|r| Candidate {
            id: r["siren"].as_str().unwrap_or("").into(),
            name: r["nom_raison_sociale"].as_str().or(r["nom_complet"].as_str()).unwrap_or("").into(),
            other_names: [r["nom_complet"].as_str(), r["sigle"].as_str()].into_iter().flatten().filter(|x| !x.is_empty()).map(str::to_string).collect(),
            website: None,
            postcode: r["siege"]["code_postal"].as_str().map(str::to_string),
            city: r["siege"]["libelle_commune"].as_str().map(str::to_string),
            active: Some(r["etat_administratif"] != "C"),
            raw: r.clone(),
        })
        .collect()
}

/// `parseRecherche(r, at, confidence)`.
pub fn parse_recherche(r: &Value, at: &str, confidence: f64) -> Value {
    let siren = r["siren"].as_str().unwrap_or("");
    let base = src("recherche_entreprises", at, &format!("https://annuaire-entreprises.data.gouv.fr/entreprise/{}", component(siren)), confidence);
    let mut f = Map::new();
    f.insert("registry_ids".into(), ids("recherche_entreprises", siren, at));
    if r["opposition_diffusion_commerciale"] == json!(true) {
        f.insert("register_opt_out".into(), field(&base, "Opposes commercial prospecting with its register data (France)", &[]));
        return Value::Object(f);
    }
    if let Some(n) = r["nom_raison_sociale"].as_str().or(r["nom_complet"].as_str()).map(|n| trim(n).to_string()).filter(|n| !n.is_empty()) {
        f.insert("legal_name".into(), field(&base, n, &[]));
    }
    f.insert("status".into(), field(&base, if r["etat_administratif"] == "C" { "Ceased" } else { "Active" }, &[]));
    if let Some(d) = r["date_creation"].as_str().filter(|d| date_ok(d)) {
        f.insert("founded".into(), field(&base, d, &[("year", jn(year_of(d)))]));
    }
    if let Some(act) = r["activite_principale"].as_str().filter(|x| !x.is_empty()) {
        let section = r["section_activite_principale"].as_str().and_then(|x| NAF_SECTIONS.iter().find(|(k, _)| *k == x)).map(|(_, v)| *v);
        f.insert("industry".into(), field(&base, format!("{} (NAF {act})", section.unwrap_or("Activity")), &[]));
    }
    if let Some((_, min, max)) = r["tranche_effectif_salarie"].as_str().and_then(|b| FR_BANDS.iter().find(|(k, _, _)| *k == b)) {
        let label = match max {
            None => format!("{}+", thousands(*min)),
            Some(m) => format!("{min}-{m}"),
        };
        f.insert("employees".into(), field(&base, label, &[("count", jn(*min)), ("min", jn(*min)), ("max", max.map(jn).unwrap_or(Value::Null)), ("as_of", json!(r["annee_tranche_effectif_salarie"].as_str()))]));
    }
    let office: Vec<String> = [r["siege"]["libelle_commune"].as_str().filter(|x| !x.is_empty()).map(title_case), r["siege"]["code_postal"].as_str().map(str::to_string), Some("FR".to_string())].into_iter().flatten().filter(|x| !trim(x).is_empty()).collect();
    f.insert("registered_office".into(), field(&base, office.join(", "), &[]));
    f.insert("country".into(), field(&base, "FR", &[]));
    Value::Object(f)
}

fn prh_english(d: &Value) -> Option<String> {
    let ds = d["descriptions"].as_array()?;
    ds.iter().find(|x| x["languageCode"] == "3").and_then(|x| x["description"].as_str()).or(ds.first().and_then(|x| x["description"].as_str())).map(str::to_string)
}

fn prh_current_name(c: &Value) -> Option<String> {
    let names = c["names"].as_array()?;
    let open = |n: &&Value| n["endDate"].as_str().is_none_or(|e| e.is_empty());
    names.iter().filter(open).find(|n| n["type"] == "1").or(names.iter().find(open)).or(names.first()).and_then(|n| n["name"].as_str()).filter(|n| !n.is_empty()).map(str::to_string)
}

fn prh_address(c: &Value) -> (Option<String>, Option<String>) {
    let addrs = c["addresses"].as_array().cloned().unwrap_or_default();
    let Some(a) = addrs.iter().find(|x| x["type"] == json!(1)).or(addrs.first()) else { return (None, None) };
    let offices = a["postOffices"].as_array().cloned().unwrap_or_default();
    let city = offices.iter().find(|p| p["languageCode"] == "1").and_then(|p| p["city"].as_str()).or(offices.first().and_then(|p| p["city"].as_str())).map(title_case);
    (a["postCode"].as_str().map(str::to_string), city)
}

fn prh_status(c: &Value) -> (&'static str, bool) {
    let situation = c["companySituations"].as_array().into_iter().flatten().find(|s| s["endDate"].as_str().is_none_or(|e| e.is_empty()) && matches!(s["type"].as_str(), Some("SANE" | "SELTILA" | "KONK")));
    if let Some(s) = situation {
        return (
            match s["type"].as_str() {
                Some("SANE") => "Restructuring",
                Some("SELTILA") => "Liquidation",
                _ => "Bankruptcy",
            },
            true,
        );
    }
    if c["status"] == "5" {
        return ("Business ID invalidated", true);
    }
    match c["tradeRegisterStatus"].as_str() {
        Some("2") => ("Removed from register", true),
        Some("4") => ("Ceased", true),
        _ => ("Registered", false),
    }
}

/// `prhCandidates(body)`.
pub fn prh_candidates(body: &Value) -> Vec<Candidate> {
    body["companies"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|c| c["businessId"]["value"].as_str().is_some_and(|x| !x.is_empty()) && prh_current_name(c).is_some())
        .map(|c| {
            let (postcode, city) = prh_address(c);
            Candidate {
                id: c["businessId"]["value"].as_str().unwrap_or("").into(),
                name: prh_current_name(c).unwrap_or_default(),
                other_names: c["names"].as_array().into_iter().flatten().filter_map(|n| n["name"].as_str().filter(|x| !x.is_empty()).map(str::to_string)).collect(),
                website: c["website"]["url"].as_str().map(str::to_string),
                postcode,
                city,
                active: Some(!prh_status(c).1),
                raw: c.clone(),
            }
        })
        .collect()
}

/// `parsePrh(c, at, confidence)`.
pub fn parse_prh(c: &Value, at: &str, confidence: f64) -> Value {
    let id = c["businessId"]["value"].as_str().unwrap_or("");
    let base = src("prh", at, &format!("https://tietopalvelu.ytj.fi/yritys/{}", component(id)), confidence);
    let mut f = Map::new();
    f.insert("registry_ids".into(), ids("prh", id, at));
    if let Some(n) = prh_current_name(c) {
        f.insert("legal_name".into(), field(&base, n, &[]));
    }
    f.insert("status".into(), field(&base, prh_status(c).0, &[]));
    if let Some(d) = c["businessId"]["registrationDate"].as_str().or(c["registrationDate"].as_str()).filter(|d| date_ok(d)) {
        f.insert("founded".into(), field(&base, d, &[("year", jn(year_of(d)))]));
    }
    if let (Some(line), Some(t)) = (prh_english(&c["mainBusinessLine"]), c["mainBusinessLine"]["type"].as_str().filter(|t| !t.is_empty())) {
        f.insert("industry".into(), field(&base, format!("{line} (TOL {t})"), &[]));
    }
    if let Some(form) = c["companyForms"].as_array().into_iter().flatten().find(|x| x["endDate"].as_str().is_none_or(|e| e.is_empty())).and_then(prh_english) {
        f.insert("legal_form".into(), field(&base, form, &[]));
    }
    let (postcode, city) = prh_address(c);
    let office: Vec<String> = [city, postcode, Some("FI".to_string())].into_iter().flatten().filter(|x| !x.is_empty()).collect();
    f.insert("registered_office".into(), field(&base, office.join(", "), &[]));
    f.insert("country".into(), field(&base, "FI", &[]));
    Value::Object(f)
}

/// `abrCandidates(body)`.
pub fn abr_candidates(body: &Value) -> Vec<Candidate> {
    let mut out: Vec<Candidate> = Vec::new();
    for n in body["Names"].as_array().into_iter().flatten() {
        let (Some(abn), Some(name)) = (n["Abn"].as_str().filter(|x| !x.is_empty()), n["Name"].as_str().filter(|x| !x.is_empty())) else { continue };
        if n["IsCurrent"] == json!(false) {
            continue;
        }
        match out.iter_mut().find(|c| c.id == abn) {
            Some(c) => c.other_names.push(name.into()),
            None => out.push(Candidate { id: abn.into(), name: name.into(), other_names: vec![], website: None, postcode: n["Postcode"].as_str().map(str::to_string), city: None, active: Some(!js_regex("cancel", true).is_match(n["AbnStatus"].as_str().unwrap_or(""))), raw: json!({ "abn": abn }) }),
        }
    }
    out
}

/// `parseAbrDetails(d, at, confidence)`.
pub fn parse_abr_details(d: &Value, at: &str, confidence: f64) -> Value {
    let abn = d["Abn"].as_str().unwrap_or("");
    let base = src("abr", at, &format!("https://abr.business.gov.au/ABN/View?abn={}", component(abn)), confidence);
    let mut f = Map::new();
    f.insert("registry_ids".into(), ids("abr", abn, at));
    if let Some(n) = s(&d["EntityName"]) {
        f.insert("legal_name".into(), field(&base, n, &[]));
    }
    let st = trim(d["AbnStatus"].as_str().unwrap_or("")).to_string();
    f.insert("status".into(), field(&base, if st.is_empty() { "Unknown".to_string() } else { st }, &[]));
    if let Some(t) = s(&d["EntityTypeName"]) {
        let extra: Vec<(&str, Value)> = d["EntityTypeCode"].as_str().filter(|c| !c.is_empty()).map(|c| vec![("code", json!(c))]).unwrap_or_default();
        f.insert("legal_form".into(), field(&base, t, &extra));
    }
    let office: Vec<String> = [d["AddressState"].as_str(), d["AddressPostcode"].as_str(), Some("AU")].into_iter().flatten().filter(|x| !trim(x).is_empty()).map(str::to_string).collect();
    f.insert("registered_office".into(), field(&base, office.join(", "), &[]));
    f.insert("country".into(), field(&base, "AU", &[]));
    Value::Object(f)
}

fn abr_check(body: &Value) -> Result<(), String> {
    let m = trim(body["Message"].as_str().unwrap_or("")).to_string();
    if m.is_empty() {
        return Ok(());
    }
    if js_regex("guid", true).is_match(&m) {
        return Err("ABN Lookup refused the GUID.".into());
    }
    if js_regex(r"no records? found|not found", true).is_match(&m) {
        return Ok(());
    }
    Err(format!("ABN Lookup: {}", crate::tasks::intel::cut(&m, 120)))
}

async fn national_lookup(ctx: &SourceCtx, register: &str, company: &MatchCompany, abr_guid: Option<&str>, at: &str) -> Result<Value, String> {
    let name = company.name.clone().unwrap_or_default();
    let c = client(ctx, register);
    let q160 = crate::tasks::intel::cut(&name, 160);
    let pick = |cands: Vec<Candidate>| pick_register_match(company, &cands);
    match register {
        "brreg" => {
            let (_, body, _) = c.json(&SourceReq::get(format!("https://data.brreg.no/enhetsregisteret/api/enheter?{}", form_query(&[("navn", &q160), ("size", "20")])))).await.map_err(|e| e.message)?;
            Ok(pick(brreg_candidates(&body.unwrap_or(Value::Null))).map(|(cand, conf, _)| result(parse_brreg_unit(&cand.raw, at, conf), &cand.id, conf)).unwrap_or(Value::Null))
        }
        "recherche_entreprises" => {
            if company.postcode.as_deref().is_none_or(|p| trim(p).is_empty()) && company.city.as_deref().is_none_or(|p| trim(p).is_empty()) {
                return Ok(Value::Null);
            }
            let (_, body, _) = c.json(&SourceReq::get(format!("https://recherche-entreprises.api.gouv.fr/search?{}", form_query(&[("q", &q160), ("per_page", "25")])))).await.map_err(|e| e.message)?;
            Ok(pick(recherche_candidates(&body.unwrap_or(Value::Null))).map(|(cand, conf, _)| result(parse_recherche(&cand.raw, at, conf), &cand.id, conf)).unwrap_or(Value::Null))
        }
        "prh" => {
            let (_, body, _) = c.json(&SourceReq::get(format!("https://avoindata.prh.fi/opendata-ytj-api/v3/companies?{}", form_query(&[("name", &q160)])))).await.map_err(|e| e.message)?;
            Ok(pick(prh_candidates(&body.unwrap_or(Value::Null))).map(|(cand, conf, _)| result(parse_prh(&cand.raw, at, conf), &cand.id, conf)).unwrap_or(Value::Null))
        }
        _ => {
            let Some(guid) = abr_guid else { return Ok(Value::Null) };
            if company.postcode.as_deref().is_none_or(|p| trim(p).is_empty()) {
                return Ok(Value::Null);
            }
            let accept = "application/javascript, text/javascript, */*".to_string();
            let req = SourceReq { url: format!("https://abr.business.gov.au/json/MatchingNames.aspx?{}", form_query(&[("name", &q160), ("maxResults", "20"), ("callback", "c"), ("guid", guid)])), accept: Some(accept.clone()), ..Default::default() };
            let res = c.request(&req).await.map_err(|e| e.message)?;
            let body = unwrap_jsonp(&res.body).map_err(|e| e.message)?;
            abr_check(&body)?;
            let Some((cand, conf, _)) = pick(abr_candidates(&body)) else { return Ok(Value::Null) };
            let req = SourceReq { url: format!("https://abr.business.gov.au/json/AbnDetails.aspx?{}", form_query(&[("abn", &cand.id), ("callback", "c"), ("guid", guid)])), accept: Some(accept), ..Default::default() };
            let res = c.request(&req).await.map_err(|e| e.message)?;
            let d = unwrap_jsonp(&res.body).map_err(|e| e.message)?;
            abr_check(&d)?;
            if d["Abn"].as_str().is_none_or(|a| a.is_empty()) {
                return Ok(Value::Null);
            }
            Ok(result(parse_abr_details(&d, at, conf), &cand.id, conf))
        }
    }
}

fn register_label(r: &str) -> &'static str {
    match r {
        "brreg" => "Brønnøysund record",
        "recherche_entreprises" => "French register record",
        "prh" => "PRH record",
        _ => "ABN Lookup record",
    }
}

fn filled(facts: &Value) -> Vec<String> {
    facts.as_object().map(|o| o.keys().filter(|k| *k != "registry_ids" && *k != "country").cloned().collect()).unwrap_or_default()
}

/// `lookupCompanyFacts(company, opts)` -> `{ facts, directors, log }`.
pub async fn lookup(ctx: &SourceCtx, company: &Value, opts: &Value) -> Value {
    let at = super::common::iso((ctx.now)());
    let name = company["name"].as_str().filter(|n| !n.is_empty()).map(str::to_string);
    let domain = company["domain"].as_str().filter(|n| !n.is_empty()).map(str::to_string);
    let country = company["country"].as_str().map(str::to_string);
    let postcode = company["postcode"].as_str().map(str::to_string);
    let city = company["city"].as_str().map(str::to_string);
    let mut log: Vec<Value> = Vec::new();
    let mut results: Vec<(String, Value)> = Vec::new();
    macro_rules! step {
        ($source:expr, $what:expr, $fut:expr) => {{
            let t0 = (ctx.now)();
            match $fut.await {
                Ok(r) => {
                    let r: Value = r;
                    let ok = !r.is_null();
                    let note = if ok { format!("Matched {}{}.", $what, r["id"].as_str().filter(|i| !i.is_empty()).map(|i| format!(" {i}")).unwrap_or_default()) } else { format!("No matching {}.", $what) };
                    log.push(json!({
                        "source": $source,
                        "ok": ok,
                        "fields": if ok { filled(&r["facts"]) } else { vec![] },
                        "confidence": if ok { jn(crate::tasks::intel::round(r["confidence"].as_f64().unwrap_or(0.0) * 100.0) / 100.0) } else { Value::Null },
                        "costCredits": 0,
                        "ms": jn((ctx.now)() - t0),
                        "note": note,
                    }));
                    results.push(($source.to_string(), r));
                }
                Err(e) => {
                    let e: String = e;
                    log.push(json!({ "source": $source, "ok": false, "fields": [], "confidence": null, "costCredits": 0, "ms": jn((ctx.now)() - t0), "error": crate::tasks::intel::cut(&e, 300) }));
                }
            }
        }};
    }
    if let Some(d) = &domain {
        step!("wikidata", "Wikidata item", wikidata_lookup(ctx, name.as_deref(), d, &at));
    }
    let ch_key = opts["companiesHouseKey"].as_str().filter(|k| !k.is_empty());
    if let (Some(key), Some(n)) = (ch_key, &name) {
        if is_uk_company(country.as_deref(), postcode.as_deref(), domain.as_deref()) {
            step!("companies_house", "Companies House record", companies_house_lookup(ctx, n, domain.as_deref(), postcode.as_deref(), key, &at));
        }
    }
    let ua = opts["secUserAgent"].as_str().filter(|k| !k.is_empty());
    if let (Some(ua), Some(n)) = (ua, &name) {
        if may_be_us_company(country.as_deref(), domain.as_deref()) {
            step!("sec_edgar", "SEC EDGAR filer", edgar_lookup(ctx, n, domain.as_deref(), ua, &at));
        }
    }
    let first_country = |results: &Vec<(String, Value)>| results.iter().find_map(|(_, r)| r["facts"]["country"]["value"].as_str().filter(|c| !c.is_empty()).map(str::to_string));
    let nr = &opts["nationalRegisters"];
    let reg_country = register_country(country.as_deref(), domain.as_deref(), first_country(&results).as_deref());
    let register = match reg_country.as_deref() {
        Some("NO") => Some("brreg"),
        Some("FR") => Some("recherche_entreprises"),
        Some("FI") => Some("prh"),
        Some("AU") => Some("abr"),
        _ => None,
    };
    if let (Some(r), Some(_)) = (register, &name) {
        if nr["off"][r] != json!(true) {
            let m = MatchCompany { name: name.clone(), domain: domain.clone(), website: company["website"].as_str().map(str::to_string), postcode: postcode.clone(), city: city.clone() };
            let guid = nr["abrGuid"].as_str().filter(|g| !g.is_empty());
            if r != "abr" || guid.is_some() {
                step!(r, register_label(r), national_lookup(ctx, r, &m, guid, &at));
            }
        }
    }
    let hint = first_country(&results);
    if let Some(n) = &name {
        if let Some(gc) = gleif_country(country.as_deref(), domain.as_deref(), hint.as_deref()) {
            step!("gleif", "GLEIF record", gleif_lookup(ctx, n, city.as_deref(), &gc, &at));
        }
    }
    let mut ordered: Vec<&(String, Value)> = results.iter().filter(|(_, r)| !r.is_null()).collect();
    ordered.sort_by_key(|(s, _)| fact_priority(s));
    let parts: Vec<&Value> = ordered.iter().map(|(_, r)| &r["facts"]).collect();
    let facts = merge_facts(&parts);
    let directors = results.iter().find(|(s, _)| s == "companies_house").map(|(_, r)| r["directors"].clone()).filter(|d| d.is_array()).unwrap_or(json!([]));
    json!({ "facts": facts, "directors": directors, "log": log })
}
