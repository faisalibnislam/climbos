//! The `gov_contracts` free source: packages/leads/src/gov-awards.ts (readGovAwards, govSignals, govState) and
//! company-sources.ts runGovSource. USAspending.gov for US federal awards and the UK's Contracts Finder, both free
//! and keyless; a recipient or supplier counts only when its name, legal form set aside, is the company's.

use serde_json::{json, Map, Value};

use super::free_sources::{cached_lookup, SiteInfo, SourceDeps, SourceRun, DAY_MS};
use super::leads_http::{safe_fetch, SafeOpts};
use super::signals::SignalDraft;
use super::{cut, jn, round, round2, thousands, to_fixed, trim};
use crate::js_re;
use crate::tasks::js::{iso, locale_compare, number};
use crate::tasks::outreach::mail::encode_uri_component;

pub const USASPENDING_API: &str = "https://api.usaspending.gov/api/v2";
pub const CONTRACTS_FINDER_API: &str = "https://www.contractsfinder.service.gov.uk/api/rest/2/search_notices/json";
pub const GOV_AWARD_DAYS: f64 = 365.0;
pub const GOV_FIRST_DAYS: f64 = 90.0;
pub const GOV_KEEP: usize = 150;

// ---------------------------------------------------------------- names

/// govNameKeys: (strict, base). `strict` keeps the legal form ("palantir technologies inc"), `base` drops it and a
/// leading "the" ("palantir technologies").
pub fn gov_name_keys(raw: &str) -> (String, String) {
    let s = super::news::strip_accents(raw).to_lowercase().replace("&amp;", "&").replace('&', " and ");
    let mut s = trim(&js_re!(r"[^a-z0-9]+").replace_all(&s, " ")).to_string();
    for (re, to) in [(r"\bincorporated\b", "inc"), (r"\bcorporation\b", "corp"), (r"\blimited\b", "ltd"), (r"\bcompany\b", "co"), (r"\bl\s+l\s+c\b", "llc"), (r"\bl\s+l\s+p\b", "llp"), (r"\bp\s+l\s+c\b", "plc")] {
        s = super::js_regex(re, false).replace_all(&s, to).into_owned();
    }
    let strict = s.split(' ').filter(|w| !w.is_empty()).collect::<Vec<_>>().join(" ");
    (strict, super::tenders::gov_name_base(raw))
}

/// sameCompanyName (tenders.rs has it).
pub fn same_company_name(names: &[String], candidate: &str) -> bool {
    super::tenders::same_company_name(names, candidate)
}

/// govCountry: ISO alpha-2 ("UK" read as "GB"), else None.
pub fn gov_country(country: Option<&str>) -> Option<String> {
    let c = trim(country.unwrap_or_default()).to_uppercase();
    match c.as_str() {
        "" => None,
        "UK" | "UNITED KINGDOM" => Some("GB".into()),
        "USA" | "UNITED STATES" => Some("US".into()),
        _ => (c.len() == 2 && c.bytes().all(|b| b.is_ascii_uppercase())).then_some(c),
    }
}

/// govNames: the company's registered legal name and its name, without repeats.
pub fn gov_names(name: Option<&str>, legal_name: Option<&str>) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for n in [legal_name, name] {
        let t = trim(n.unwrap_or_default()).to_string();
        if super::len16(&t) >= 2 && !out.iter().any(|o| gov_name_keys(o).0 == gov_name_keys(&t).0) {
            out.push(t);
        }
    }
    out
}

fn match_quality(country_known: bool, ambiguous: bool) -> &'static str {
    if country_known && !ambiguous {
        "exact"
    } else {
        "probable"
    }
}

/// The company the source searches for (GovCompany).
#[derive(Debug, Clone, Default)]
pub struct GovCompany {
    pub name: Option<String>,
    pub legal_name: Option<String>,
    pub country: Option<String>,
}

impl GovCompany {
    pub fn from_json(v: &Value) -> GovCompany {
        let s = |k: &str| v[k].as_str().map(str::to_string);
        GovCompany { name: s("name"), legal_name: s("legalName"), country: s("country") }
    }
    fn names(&self) -> Vec<String> {
        gov_names(self.name.as_deref(), self.legal_name.as_deref())
    }
}

// ---------------------------------------------------------------- awards

#[derive(Debug, Clone, PartialEq)]
pub struct GovAward {
    pub source: String,
    pub id: String,
    /// "contract" or "grant".
    pub kind: String,
    pub recipient: String,
    pub amount: Option<f64>,
    pub currency: String,
    pub agency: Option<String>,
    pub sub_agency: Option<String>,
    pub date: Option<String>,
    pub title: Option<String>,
    pub url: String,
    /// "exact" or "probable".
    pub match_: String,
}

impl GovAward {
    pub fn to_json(&self) -> Value {
        json!({ "source": self.source, "id": self.id, "type": self.kind, "recipient": self.recipient, "amount": super::jn_opt(self.amount), "currency": self.currency, "agency": self.agency, "subAgency": self.sub_agency, "date": self.date, "title": self.title, "url": self.url, "match": self.match_ })
    }
    pub fn from_json(v: &Value) -> GovAward {
        let s = |k: &str| v[k].as_str().map(str::to_string);
        GovAward {
            source: s("source").unwrap_or_default(),
            id: s("id").unwrap_or_default(),
            kind: s("type").unwrap_or_default(),
            recipient: s("recipient").unwrap_or_default(),
            amount: v["amount"].as_f64(),
            currency: s("currency").unwrap_or_default(),
            agency: s("agency"),
            sub_agency: s("subAgency"),
            date: s("date"),
            title: s("title"),
            url: s("url").unwrap_or_default(),
            match_: s("match").unwrap_or_default(),
        }
    }
}

fn iso_day(ms: f64) -> String {
    iso(ms).chars().take(10).collect()
}

/// `num`: a finite number, or numeric text.
fn num(v: &Value) -> Option<f64> {
    match v {
        Value::Number(n) => n.as_f64().filter(|x| x.is_finite()),
        Value::String(s) if !trim(s).is_empty() => Some(number(Some(v))).filter(|x| x.is_finite()),
        _ => None,
    }
}

/// `str`: trimmed non-empty text.
fn text(v: &Value) -> Option<String> {
    v.as_str().map(trim).filter(|s| !s.is_empty()).map(str::to_string)
}

#[derive(Debug, Clone, PartialEq)]
pub struct UsRecipient {
    pub name: String,
    pub uei: String,
    pub amount: f64,
}

impl UsRecipient {
    pub fn to_json(&self) -> Value {
        json!({ "name": self.name, "uei": self.uei, "amount": jn(self.amount) })
    }
    pub fn from_json(v: &Value) -> UsRecipient {
        UsRecipient { name: v["name"].as_str().unwrap_or_default().into(), uei: v["uei"].as_str().unwrap_or_default().into(), amount: v["amount"].as_f64().unwrap_or(0.0) }
    }
}

/// parseUsRecipients: one recipient per UEI, the largest amount kept.
pub fn parse_us_recipients(body: &Value) -> Vec<UsRecipient> {
    let Some(rows) = body["results"].as_array() else { return vec![] };
    let mut out: Vec<UsRecipient> = Vec::new();
    for r in rows {
        let (Some(name), Some(uei)) = (text(&r["name"]), text(&r["uei"])) else { continue };
        let amount = num(&r["amount"]).unwrap_or(0.0);
        match out.iter_mut().find(|x| x.uei == uei) {
            Some(prev) if amount > prev.amount => *prev = UsRecipient { name, uei, amount },
            Some(_) => {}
            None => out.push(UsRecipient { name, uei, amount }),
        }
    }
    out
}

/// pickUsRecipient: the matching recipient with the largest amount, and how good the match is.
pub fn pick_us_recipient(recipients: &[UsRecipient], c: &GovCompany) -> Option<(UsRecipient, &'static str)> {
    let names = c.names();
    let hits: Vec<&UsRecipient> = recipients.iter().filter(|r| same_company_name(&names, &r.name)).collect();
    let mut sorted = hits.clone();
    sorted.sort_by(|a, b| b.amount.partial_cmp(&a.amount).unwrap_or(std::cmp::Ordering::Equal));
    let best = (*sorted.first()?).clone();
    let mut ueis: Vec<&str> = hits.iter().map(|h| h.uei.as_str()).collect();
    ueis.sort_unstable();
    ueis.dedup();
    Some((best, match_quality(gov_country(c.country.as_deref()).as_deref() == Some("US"), ueis.len() > 1)))
}

/// parseUsAwards: award rows for one UEI.
pub fn parse_us_awards(body: &Value, uei: &str, kind: &str, match_: &str) -> Vec<GovAward> {
    let Some(rows) = body["results"].as_array() else { return vec![] };
    let mut out = Vec::new();
    for r in rows {
        if text(&r["Recipient UEI"]).as_deref() != Some(uei) {
            continue;
        }
        let Some(id) = text(&r["generated_internal_id"]) else { continue };
        out.push(GovAward {
            source: "usaspending".into(),
            url: format!("https://www.usaspending.gov/award/{}", encode_uri_component(&id)),
            id,
            kind: kind.into(),
            recipient: text(&r["Recipient Name"]).unwrap_or_default(),
            amount: num(&r["Award Amount"]),
            currency: "USD".into(),
            agency: text(&r["Awarding Agency"]),
            sub_agency: text(&r["Awarding Sub Agency"]),
            date: text(&r["Base Obligation Date"]).or_else(|| text(&r["Start Date"])),
            title: text(&r["Description"]).map(|t| cut(&t, 200)),
            match_: match_.into(),
        });
    }
    out
}

/// usAwardsQuery: the award search for one UEI and award group, newest first, new awards in the last year.
pub fn us_awards_query(uei: &str, kind: &str, now: f64) -> Value {
    let contract = kind == "contract";
    let codes = if contract { json!(["A", "B", "C", "D"]) } else { json!(["02", "03", "04", "05"]) };
    let mut fields = vec!["Award ID", "Recipient Name", "Recipient UEI", "Award Amount", "Awarding Agency", "Awarding Sub Agency", "Start Date"];
    if contract {
        fields.push("Base Obligation Date");
    }
    fields.extend(["Description", "generated_internal_id"]);
    json!({
        "filters": { "recipient_search_text": [uei], "award_type_codes": codes, "time_period": [{ "start_date": iso_day(now - GOV_AWARD_DAYS * DAY_MS), "end_date": iso_day(now), "date_type": "new_awards_only" }] },
        "fields": fields,
        "sort": if contract { "Base Obligation Date" } else { "Start Date" },
        "order": "desc",
        "limit": 25,
        "page": 1,
    })
}

/// parseContractsFinder: awards whose supplier is the company.
pub fn parse_contracts_finder(body: &Value, c: &GovCompany) -> Vec<GovAward> {
    let Some(list) = body["noticeList"].as_array() else { return vec![] };
    let names = c.names();
    let country_known = gov_country(c.country.as_deref()).as_deref() == Some("GB");
    let amp = |s: String| s.replace("&amp;", "&");
    let mut out = Vec::new();
    for n in list {
        let i = &n["item"];
        let (Some(id), Some(supplier)) = (text(&i["id"]), text(&i["awardedSupplier"]).map(amp)) else { continue };
        let Some(named) = js_re!(r"\s*(?:;|\n|\r)\s*").split(&supplier).find(|s| same_company_name(&names, s)).map(str::to_string) else { continue };
        let value = num(&i["awardedValue"]);
        out.push(GovAward {
            source: "contracts_finder".into(),
            url: format!("https://www.contractsfinder.service.gov.uk/Notice/{}", encode_uri_component(&id)),
            id,
            kind: "contract".into(),
            recipient: named,
            amount: value.filter(|v| *v > 0.0),
            currency: "GBP".into(),
            agency: text(&i["organisationName"]).map(amp),
            sub_agency: None,
            date: text(&i["awardedDate"]).or_else(|| text(&i["publishedDate"])).map(|d| cut(&d, 10)),
            title: text(&i["title"]).map(|t| cut(&amp(t), 200)),
            match_: match_quality(country_known, false).into(),
        });
    }
    out
}

async fn post_json(url: &str, body: &Value, d: &SourceDeps<'_>, who: &str) -> Result<Value, String> {
    d.pace.pace().await;
    let o = SafeOpts { method: "POST".into(), body: Some(body.to_string()), content_type: Some("application/json".into()), accept: Some("application/json".into()), timeout_ms: 30_000, max_bytes: 4_000_000, trusted: true, ..Default::default() };
    let res = safe_fetch(d.http, url, &o).await.map_err(|e| e.message().to_string())?;
    match res.status {
        429 => return Err(format!("{who} asked us to slow down (429).")),
        s if s >= 500 => return Err(format!("{who} is having trouble ({s}).")),
        s if s >= 400 => return Err(format!("{who} refused the request ({s}).")),
        _ => {}
    }
    serde_json::from_str(&res.body).map_err(|_| format!("{who} sent an answer that isn't JSON."))
}

/// readUsAwards: the recipient (the one matched before, else searched by name) and its awards in the last year.
async fn read_us_awards(c: &GovCompany, known: Option<Value>, d: &SourceDeps<'_>) -> Result<(Value, Vec<GovAward>), String> {
    let now = (d.now)();
    let mut recipient = known;
    if recipient.is_none() {
        let mut found: Vec<UsRecipient> = Vec::new();
        for name in c.names() {
            let body = json!({ "keyword": cut(&name, 100), "award_type": "all", "limit": 50, "page": 1, "order": "desc", "sort": "amount" });
            let key = format!("usaspending:recipients:v1:{}", gov_name_keys(&name).0);
            let load = || async { Ok(Value::Array(parse_us_recipients(&post_json(&format!("{USASPENDING_API}/recipient/"), &body, d, "USAspending").await?).iter().map(UsRecipient::to_json).collect())) };
            let (value, _) = cached_lookup(d.db, &key, 7.0 * DAY_MS, load, None).await?;
            for r in value.as_array().map(|a| a.iter().map(UsRecipient::from_json).collect::<Vec<_>>()).unwrap_or_default() {
                if !found.iter().any(|f| f.uei == r.uei) {
                    found.push(r);
                }
            }
        }
        recipient = pick_us_recipient(&found, c).map(|(r, m)| json!({ "name": r.name, "uei": r.uei, "match": m }));
    }
    let Some(recipient) = recipient else { return Ok((Value::Null, vec![])) };
    let uei = recipient["uei"].as_str().unwrap_or_default().to_string();
    let match_ = recipient["match"].as_str().unwrap_or("probable").to_string();
    let mut awards = Vec::new();
    for kind in ["contract", "grant"] {
        let key = format!("usaspending:awards:v1:{uei}:{kind}:{}", iso_day(now));
        let query = us_awards_query(&uei, kind, now);
        let url = format!("{USASPENDING_API}/search/spending_by_award/");
        let (value, _) = cached_lookup(d.db, &key, DAY_MS, || post_json(&url, &query, d, "USAspending"), None).await?;
        awards.extend(parse_us_awards(&value, &uei, kind, &match_));
    }
    Ok((recipient, awards))
}

/// readUkAwards: one keyword search per name, cached a day.
async fn read_uk_awards(c: &GovCompany, d: &SourceDeps<'_>) -> Result<Vec<GovAward>, String> {
    let now = (d.now)();
    let mut out: Vec<GovAward> = Vec::new();
    for name in c.names() {
        let (strict, base) = gov_name_keys(&name);
        let body = json!({
            "searchCriteria": { "types": ["Contract"], "statuses": ["Awarded"], "keyword": cut(&base, 100), "publishedFrom": format!("{}T00:00:00", iso_day(now - GOV_AWARD_DAYS * DAY_MS)), "publishedTo": format!("{}T23:59:59", iso_day(now)) },
            "size": 100,
        });
        let key = format!("contracts_finder:v1:{strict}:{}", iso_day(now));
        let (value, _) = cached_lookup(d.db, &key, DAY_MS, || post_json(CONTRACTS_FINDER_API, &body, d, "Contracts Finder"), None).await?;
        for a in parse_contracts_finder(&value, c) {
            if !out.iter().any(|o| o.id == a.id) {
                out.push(a);
            }
        }
    }
    Ok(out)
}

/// What readGovAwards found: `us` is None when USAspending wasn't asked (the TypeScript's undefined), else the
/// recipient (`{name, uei, match}`) or null.
pub struct GovReading {
    pub awards: Vec<GovAward>,
    pub us: Option<Value>,
    pub checked: Vec<&'static str>,
}

/// readGovAwards: USAspending for a US company (or unknown country), Contracts Finder for a UK one (or unknown).
pub async fn read_gov_awards(c: &GovCompany, prev: Option<&Value>, d: &SourceDeps<'_>) -> Result<GovReading, String> {
    let country = gov_country(c.country.as_deref());
    let mut r = GovReading { awards: vec![], us: None, checked: vec![] };
    if c.names().is_empty() {
        return Ok(r);
    }
    if country.is_none() || country.as_deref() == Some("US") {
        // Only an exact match's UEI is reused; a probable one is searched again.
        let known = prev.map(|p| &p["us"]).filter(|u| u.is_object() && u["match"] == json!("exact")).cloned();
        let (recipient, found) = read_us_awards(c, known, d).await?;
        r.us = Some(recipient);
        r.awards.extend(found);
        r.checked.push("USAspending.gov");
    }
    if country.is_none() || country.as_deref() == Some("GB") {
        r.awards.extend(read_uk_awards(c, d).await?);
        r.checked.push("Contracts Finder");
    }
    Ok(r)
}

// ---------------------------------------------------------------- signals and state

/// formatAmount: "$4.9M", "£239,487".
pub fn format_amount(amount: Option<f64>, currency: &str) -> Option<String> {
    let a = amount.filter(|a| *a > 0.0)?;
    let sym = if currency == "USD" { "$" } else { "£" };
    let short = |x: f64| {
        let s = to_fixed(x, 1);
        s.strip_suffix(".0").map(str::to_string).unwrap_or(s)
    };
    Some(if a >= 1e9 {
        format!("{sym}{}B", short(a / 1e9))
    } else if a >= 1e6 {
        format!("{sym}{}M", short(a / 1e6))
    } else {
        format!("{sym}{}", thousands(round(a)))
    })
}

fn award_strength(a: &GovAward) -> f64 {
    let usd = a.amount.unwrap_or(0.0) * if a.currency == "GBP" { 1.25 } else { 1.0 };
    let base = if usd >= 1e6 {
        0.8
    } else if usd >= 1e5 {
        0.7
    } else {
        0.6
    };
    if a.match_ == "exact" {
        base
    } else {
        round2(base * 0.6)
    }
}

fn source_name(s: &str) -> &'static str {
    if s == "usaspending" {
        "USAspending.gov"
    } else {
        "Contracts Finder"
    }
}

fn prev_ids(prev: Option<&Value>) -> Vec<String> {
    prev.map(|p| super::strings(&p["awards"])).unwrap_or_default()
}

/// govSignals: budget signals for awards not seen before (on the first look, those in the last 90 days), the newest 3.
pub fn gov_signals(awards: &[GovAward], prev: Option<&Value>, now: f64) -> Vec<SignalDraft> {
    let known = prev_ids(prev);
    let mut out: Vec<SignalDraft> = Vec::new();
    for a in awards {
        let key = format!("{}:{}", a.source, a.id);
        if known.contains(&key) {
            continue;
        }
        let at = a.date.as_deref().and_then(|d| super::date_parse(&format!("{}T00:00:00Z", cut(d, 10))));
        if prev.is_none() && at.is_none_or(|at| now - at > GOV_FIRST_DAYS * DAY_MS) {
            continue;
        }
        let amount = format_amount(a.amount, &a.currency);
        let agency = match &a.agency {
            Some(ag) => match &a.sub_agency {
                Some(sub) if sub != ag => format!("{ag} ({sub})"),
                _ => ag.clone(),
            },
            None => "a public body".into(),
        };
        let what = if a.kind == "grant" { "grant" } else { "contract" };
        let probable = if a.match_ == "probable" { "Probable match: " } else { "" };
        let won = match &amount {
            Some(x) => format!("a {x} {what}"),
            None => format!("a {what}"),
        };
        let mut s = SignalDraft::new(
            "budget",
            cut(&format!("{probable}Won {won} from {agency} ({})", source_name(&a.source)), 300),
            json!({ "award_id": a.id, "type": a.kind, "amount": super::jn_opt(a.amount), "currency": a.currency, "agency": a.agency, "sub_agency": a.sub_agency, "recipient": a.recipient, "date": a.date, "title": a.title, "match": a.match_ }),
        );
        s.reason = Some(format!("Won {}government {what}", amount.map(|x| format!("a {x} ")).unwrap_or_else(|| "a ".into())));
        s.strength = Some(award_strength(a));
        s.event_at = at.map(iso);
        s.source = Some(a.source.clone());
        s.source_url = Some(a.url.clone());
        s.dedupe_key = Some(key);
        out.push(s);
    }
    let ev = |s: &SignalDraft| s.event_at.clone().unwrap_or_else(|| "null".into());
    out.sort_by(|a, b| locale_compare(&ev(b), &ev(a)));
    out.truncate(3);
    out
}

/// govState: the award ids seen (capped), this year's count and totals; `us` left out when None (undefined).
pub fn gov_state(awards: &[GovAward], prev: Option<&Value>, us: Option<&Value>, at: &str) -> Value {
    let mut ids: Vec<String> = Vec::new();
    for id in prev_ids(prev).into_iter().chain(awards.iter().map(|a| format!("{}:{}", a.source, a.id))) {
        if !ids.contains(&id) {
            ids.push(id);
        }
    }
    let ids = ids[ids.len().saturating_sub(GOV_KEEP)..].to_vec();
    let sum = |cur: &str| jn(round(awards.iter().filter(|a| a.currency == cur).map(|a| a.amount.unwrap_or(0.0)).sum::<f64>()));
    let mut o = Map::new();
    if let Some(us) = us {
        o.insert("us".into(), us.clone());
    }
    o.insert("awards".into(), json!(ids));
    o.insert("count_12m".into(), json!(awards.len()));
    o.insert("total_usd_12m".into(), sum("USD"));
    o.insert("total_gbp_12m".into(), sum("GBP"));
    o.insert("at".into(), json!(at));
    Value::Object(o)
}

/// company-sources.ts runGovSource.
pub async fn run(site: &SiteInfo, prev: Option<&Value>, d: &SourceDeps<'_>) -> Result<SourceRun, String> {
    let company = GovCompany { name: site.company.name.clone(), legal_name: site.company.legal_name.clone(), country: site.company.country.clone() };
    let before = prev.filter(|p| p["awards"].is_array());
    let reading = read_gov_awards(&company, before, d).await?;
    let now = (d.now)();
    let signals = gov_signals(&reading.awards, before, now);
    // `us ?? before?.us ?? null`: a recipient not found this time keeps the last one.
    let us = reading.us.filter(|u| !u.is_null()).or_else(|| before.map(|b| b["us"].clone()).filter(|u| !u.is_null())).unwrap_or(Value::Null);
    Ok(SourceRun { signals, state: gov_state(&reading.awards, before, Some(&us), &iso(now)), ..Default::default() })
}

#[cfg(test)]
mod tests {
    use std::sync::Arc;

    use super::super::free_sources::SiteCompany;
    use super::super::intent_watch::Pacer;
    use super::*;
    use crate::tasks::http::fake::FakeHttp;
    use crate::tasks::http::{HttpRequest, HttpResponse};

    const NOW: f64 = 1_795_000_000_000.0; // 2026-11-18

    fn site(name: &str, country: Option<&str>) -> SiteInfo {
        SiteInfo { domain: "acme.example".into(), company: SiteCompany { name: Some(name.into()), legal_name: None, country: country.map(str::to_string) }, ..Default::default() }
    }

    fn answer(r: &HttpRequest) -> (u16, Value) {
        if r.url.ends_with("/recipient/") {
            (200, json!({ "results": [{ "name": "ACME ROBOTICS INC", "uei": "U1", "amount": 5e6 }, { "name": "Acme Robotics Holdings", "uei": "U2", "amount": 9e6 }] }))
        } else if r.url.contains("spending_by_award") {
            if String::from_utf8_lossy(&r.body).contains("\"02\"") {
                (200, json!({ "results": [] }))
            } else {
                (200, json!({ "results": [
                    { "Recipient UEI": "U1", "generated_internal_id": "CONT_AWD_1", "Recipient Name": "ACME ROBOTICS INC", "Award Amount": 4_900_000, "Awarding Agency": "Department of Defense", "Awarding Sub Agency": "Department of the Army", "Base Obligation Date": "2026-11-01", "Description": "Robots" },
                    { "Recipient UEI": "U9", "generated_internal_id": "CONT_AWD_9" }
                ] }))
            }
        } else {
            (200, json!({ "noticeList": [] }))
        }
    }

    fn deps<'a>(http: &'a FakeHttp, pace: &'a Pacer) -> SourceDeps<'a> {
        SourceDeps { http, db: None, sleep: Arc::new(|_| Box::pin(async {})), now: Arc::new(|| NOW), pace }
    }

    #[test]
    fn a_us_company_wins_a_contract_once() {
        tauri::async_runtime::block_on(async {
            let http = FakeHttp::new(|r| {
                let (status, body) = answer(r);
                Ok(HttpResponse { status, headers: vec![], body: body.to_string().into_bytes() })
            });
            let pace = Pacer::instant();
            let d = deps(&http, &pace);
            let r = run(&site("Acme Robotics, Inc.", Some("US")), None, &d).await.unwrap();
            assert_eq!(r.signals.len(), 1);
            assert_eq!(r.signals[0].title, "Won a $4.9M contract from Department of Defense (Department of the Army) (USAspending.gov)");
            assert_eq!(r.signals[0].strength, Some(0.8));
            assert_eq!(r.state["us"], json!({ "name": "ACME ROBOTICS INC", "uei": "U1", "match": "exact" }));
            assert_eq!(r.state["awards"], json!(["usaspending:CONT_AWD_1"]));
            assert_eq!(r.state["total_usd_12m"], json!(4_900_000));
            // A US company isn't looked up in Contracts Finder.
            assert!(!http.requests().iter().any(|q| q.url.contains("contractsfinder")));

            // Next week: the exact UEI is reused (no name search) and the award is known.
            let n = http.requests().len();
            let again = run(&site("Acme Robotics, Inc.", Some("US")), Some(&r.state), &d).await.unwrap();
            assert!(again.signals.is_empty());
            assert!(http.requests()[n..].iter().all(|q| !q.url.ends_with("/recipient/")));
            assert_eq!(again.state["awards"], r.state["awards"]);
        });
    }

    #[test]
    fn a_refusal_fails_the_check_and_other_countries_are_skipped() {
        tauri::async_runtime::block_on(async {
            let http = FakeHttp::status(503);
            let pace = Pacer::instant();
            let d = deps(&http, &pace);
            assert_eq!(run(&site("Acme Robotics", None), None, &d).await.unwrap_err(), "USAspending is having trouble (503).");
            let r = run(&site("Acme Robotics", Some("DE")), None, &d).await.unwrap();
            assert!(r.signals.is_empty());
            assert_eq!(r.state, json!({ "us": null, "awards": [], "count_12m": 0, "total_usd_12m": 0, "total_gbp_12m": 0, "at": iso(NOW) }));
        });
    }

    #[test]
    fn a_uk_supplier_is_matched_by_name() {
        tauri::async_runtime::block_on(async {
            let body = json!({ "noticeList": [{ "item": { "id": "abc-1", "awardedSupplier": "Other Ltd; Brit Widgets Limited", "awardedValue": 239487.4, "organisationName": "NHS &amp; Care", "awardedDate": "2026-11-02T00:00:00Z", "title": "Widgets" } }] });
            let http = FakeHttp::new(move |_| Ok(HttpResponse { status: 200, headers: vec![], body: body.to_string().into_bytes() }));
            let pace = Pacer::instant();
            let d = deps(&http, &pace);
            let r = run(&site("Brit Widgets Ltd", Some("GB")), None, &d).await.unwrap();
            assert_eq!(r.signals[0].title, "Won a £239,487 contract from NHS & Care (Contracts Finder)");
            assert_eq!(r.state["total_gbp_12m"], json!(239487));
            let sent = String::from_utf8_lossy(&http.requests()[0].body).to_string();
            assert!(sent.contains(r#""keyword":"brit widgets""#), "{sent}");
        });
    }
}
