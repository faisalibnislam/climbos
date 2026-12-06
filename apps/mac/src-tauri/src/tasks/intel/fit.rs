//! The fit score (packages/leads/src/score.ts scoreLead and scoreStoredCompany), the standard industries it matches
//! by (clean/industries.ts, whose table and keyword rules are read from the TypeScript at build time so the two never
//! differ), the employee bands (clean/sizes.ts) and the team's targets from its business profile
//! (business-profile/targets.ts and types.ts, apps/worker/src/business-profile.ts): who buys, what is sold, the
//! pains, triggers, competitors and exclusions, signal relevance and the "buyers only" switch.

use std::collections::{HashMap, HashSet};
use std::sync::OnceLock;

use regex::Regex;
use serde_json::{json, Value};

use super::topics::{match_buyer_title, offer_relevance, EvidenceForOffer, Offer, Topic};
use super::words::{intent_terms, is_signal_kind, phrase_matches, Term, SIGNAL_KINDS};
use super::{cut, jn, len16, round, squash, to_fixed, trim};
use crate::js_re;
use crate::search::lexicon::decompose;
use crate::tasks::js;

// ---------------------------------------------------------------- standard industries (clean/industries.ts)

pub struct Industry {
    pub name: String,
    pub group: String,
}

struct Industries {
    list: Vec<Industry>,
    keys: HashMap<String, String>,
    keywords: Vec<(Regex, String)>,
}

/// industries.ts norm: accents off, lower case, "&" as "and", letters and digits only, filler words out.
fn industry_norm(s: &str) -> String {
    let s = decompose(s, true);
    let s = js_re!(r"\p{M}").replace_all(&s, "").to_lowercase().replace('&', " and ");
    let s = js_re!(r"[^a-z0-9]+").replace_all(&s, " ");
    let s = js_re!(r"\b(industry|industries|sector|services? industry|company|companies|business|businesses)\b").replace_all(&s, " ");
    trim(&squash(&s)).to_string()
}

fn singular(s: &str) -> String {
    js_re!(r"\b(\w{4,}?)s\b").replace_all(s, "$1").into_owned()
}

fn industries() -> &'static Industries {
    static I: OnceLock<Industries> = OnceLock::new();
    I.get_or_init(|| {
        let ts = include_str!("../../../../../../packages/leads/src/clean/industries.ts");
        let mut list = Vec::new();
        let mut keys = HashMap::new();
        for line in ts.lines().filter(|l| l.starts_with("  [\"")) {
            let row: Value = serde_json::from_str(line.trim().trim_end_matches(',')).unwrap_or_else(|e| panic!("industries.ts row {line}: {e}"));
            let name = trim(row[0].as_str().unwrap_or("")).to_string();
            for s in std::iter::once(name.clone()).chain(super::strings(&row[2])) {
                for k in [industry_norm(&s), singular(&industry_norm(&s))] {
                    if !k.is_empty() && !keys.contains_key(&k) {
                        keys.insert(k, name.clone());
                    }
                }
            }
            list.push(Industry { name, group: row[1].as_str().unwrap_or("").into() });
        }
        let start = ts.find("export const INDUSTRY_KEYWORDS").expect("INDUSTRY_KEYWORDS");
        let rule = Regex::new(r#"^\s*\[/(.+)/, "([^"]+)"\],?$"#).unwrap();
        let keywords = ts[start..]
            .lines()
            .skip(1)
            .take_while(|l| !l.starts_with("];"))
            .filter_map(|l| rule.captures(l).map(|c| (super::js_regex(&c[1], false), c[2].to_string())))
            .collect::<Vec<_>>();
        assert!(list.len() > 100 && keywords.len() > 50, "industries.ts changed shape");
        Industries { list, keys, keywords }
    })
}

/// The standard industries' names, in industries.ts' order (INDUSTRIES.map((i) => i.name)).
pub fn industry_names() -> Vec<&'static str> {
    industries().list.iter().map(|i| i.name.as_str()).collect()
}

/// The standard industry a free-text value means, or None.
pub fn standard_industry(raw: Option<&str>) -> Option<&'static Industry> {
    let raw = raw.filter(|r| !r.is_empty())?;
    let k = industry_norm(raw);
    if k.is_empty() {
        return None;
    }
    let ind = industries();
    let name = ind.keys.get(&k).or_else(|| ind.keys.get(&singular(&k))).or_else(|| ind.keywords.iter().find(|(re, _)| re.is_match(&k)).map(|(_, n)| n))?;
    ind.list.iter().find(|i| &i.name == name)
}

// ---------------------------------------------------------------- sizes (clean/sizes.ts)

pub struct Band {
    pub id: &'static str,
    pub label: &'static str,
    pub min: f64,
    pub max: Option<f64>,
}

pub const EMPLOYEE_BANDS: [Band; 8] = [
    Band { id: "1-10", label: "1–10", min: 1.0, max: Some(10.0) },
    Band { id: "11-50", label: "11–50", min: 11.0, max: Some(50.0) },
    Band { id: "51-200", label: "51–200", min: 51.0, max: Some(200.0) },
    Band { id: "201-500", label: "201–500", min: 201.0, max: Some(500.0) },
    Band { id: "501-1000", label: "501–1k", min: 501.0, max: Some(1000.0) },
    Band { id: "1001-5000", label: "1k–5k", min: 1001.0, max: Some(5000.0) },
    Band { id: "5001-10000", label: "5k–10k", min: 5001.0, max: Some(10000.0) },
    Band { id: "10001+", label: "10k+", min: 10001.0, max: None },
];

fn in_band(b: &Band, n: f64) -> bool {
    n >= b.min && b.max.is_none_or(|m| n <= m)
}

// ---------------------------------------------------------------- the fit score (score.ts)

const W_CATEGORY: f64 = 25.0;
const W_LOCATION: f64 = 20.0;
const W_SIZE: f64 = 15.0;
const W_TECH: f64 = 10.0;
const W_EMAIL: f64 = 15.0;
const W_PHONE: f64 = 10.0;
const W_WEBSITE: f64 = 5.0;
const W_HIRING: f64 = 5.0;
const W_LOOKALIKE: f64 = 10.0;

pub const LOOKALIKE_STRONG: f64 = 0.21;
pub const LOOKALIKE_WEAK: f64 = 0.15;

pub fn lookalike_points(score: f64) -> f64 {
    if score >= LOOKALIKE_STRONG {
        return W_LOOKALIKE;
    }
    if score <= LOOKALIKE_WEAK {
        return 0.0;
    }
    round((score - LOOKALIKE_WEAK) / (LOOKALIKE_STRONG - LOOKALIKE_WEAK) * W_LOOKALIKE)
}

#[derive(Debug, Clone, PartialEq)]
pub struct Lookalike {
    pub score: f64,
    pub nearest: Option<String>,
    pub seeds: f64,
}

/// The look-alike as LOOKALIKE_SQL loads it: None when not worked out yet (the factor is left out), Some(None)
/// when the company has too little text, else its score (topics/similar.ts readLookalike).
pub fn read_lookalike(v: &Value) -> Option<Option<Lookalike>> {
    let o = v.as_object()?;
    if o.get("none").is_some_and(truthy) {
        return Some(None);
    }
    let score = js::number(o.get("score"));
    if !score.is_finite() {
        return None;
    }
    let seeds = js::number(o.get("seeds"));
    Some(Some(Lookalike { score, nearest: o.get("nearest").and_then(Value::as_str).map(str::to_string), seeds: if seeds.is_finite() { seeds } else { 0.0 } }))
}

/// JavaScript's truthiness.
pub fn truthy(v: &Value) -> bool {
    match v {
        Value::Null => false,
        Value::Bool(b) => *b,
        Value::Number(n) => n.as_f64().is_some_and(|x| x != 0.0 && !x.is_nan()),
        Value::String(s) => !s.is_empty(),
        _ => true,
    }
}

fn business_model_label(m: &str) -> Option<&'static str> {
    Some(match m {
        "manufacturer" => "Manufacturer",
        "distributor_wholesaler" => "Distributor or wholesaler",
        "retailer" => "Retailer",
        "ecommerce" => "Online shop",
        "saas" => "Software as a service",
        "software_vendor" => "Software vendor",
        "agency" => "Agency",
        "consultancy" => "Consultancy",
        "professional_firm" => "Professional firm",
        "it_services_msp" => "IT services",
        "contractor_trades" => "Contractor",
        "clinic_practice" => "Clinic or practice",
        "hospitality_venue" => "Hotel, restaurant or venue",
        "logistics_provider" => "Logistics provider",
        "marketplace" => "Marketplace",
        "financial_services" => "Financial services",
        "education_provider" => "Education provider",
        "nonprofit" => "Nonprofit",
        _ => return None,
    })
}

/// score.ts norm: accents off, lower case, letters, digits and single spaces.
pub fn norm(s: &str) -> String {
    let s = decompose(s, true);
    let s = js_re!(r"[\x{300}-\x{36F}]").replace_all(&s, "").to_lowercase();
    let s = js_re!(r"[_-]+").replace_all(&s, " ");
    let s = js_re!(r"[^a-z0-9 ]").replace_all(&s, "");
    trim(&squash(&s)).to_string()
}

fn stem2(w: &str) -> String {
    let w = js_re!(r"(ies)$").replace(w, "y");
    js_re!(r"(es|s)$").replace(&w, "").into_owned()
}

fn matches<'a>(value: Option<&str>, targets: &'a [String]) -> Option<&'a String> {
    let value = value.filter(|v| !v.is_empty())?;
    if let Some(std) = standard_industry(Some(value)) {
        if let Some(t) = targets.iter().find(|x| standard_industry(Some(x)).is_some_and(|s| s.name == std.name)) {
            return Some(t);
        }
    }
    let v = norm(value);
    let v_words: HashSet<String> = v.split(' ').map(stem2).collect();
    for t in targets {
        let n = norm(t);
        if n.is_empty() {
            continue;
        }
        if v.contains(&n) || n.contains(&v) {
            return Some(t);
        }
        if n.split(' ').map(stem2).all(|w| v_words.contains(&w)) {
            return Some(t);
        }
    }
    None
}

/// The fit score's targets (score.ts ScoreProfile).
#[derive(Debug, Clone, Default)]
pub struct ScoreProfile {
    pub categories: Vec<String>,
    pub locations: Vec<String>,
    pub tech: Vec<String>,
    pub min_people: Option<f64>,
    pub max_people: Option<f64>,
    pub lookalike: bool,
    pub size_bands: Vec<String>,
    pub tech_lacks: Vec<String>,
    pub exclusions: Option<Exclusions>,
}

#[derive(Debug, Clone, Default)]
pub struct IndustryTarget {
    pub raw: String,
    pub std: Option<String>,
}

#[derive(Debug, Clone, Default)]
pub struct Exclusions {
    pub industries: Vec<IndustryTarget>,
    pub companies: Vec<String>,
    pub regions: Vec<String>,
    pub sizes: Vec<String>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct ExcludedBy {
    pub part: &'static str,
    pub value: String,
    pub text: String,
}

/// What scoreLead reads of a company.
#[derive(Debug, Clone, Default)]
pub struct ScoreInput {
    pub category: Option<String>,
    pub city: Option<String>,
    pub country: Option<String>,
    pub address: Option<String>,
    pub website: Option<String>,
    pub email: Option<String>,
    pub phone: Option<String>,
    /// Each tool's name and group.
    pub tech: Vec<(String, Option<String>)>,
    pub people_count: usize,
    pub best_email_status: Option<String>,
    /// facts.employees.count as stored (a number, or text JavaScript would coerce).
    pub employees: Value,
    pub employees_source: Option<String>,
    pub hiring: Option<Value>,
    /// None: not loaded (left out); Some(None): too little text.
    pub lookalike: Option<Option<Lookalike>>,
    pub name: Option<String>,
    pub domain: Option<String>,
    pub region: Option<String>,
    pub industry_text: Option<String>,
    pub tech_read: bool,
    /// (business model, industries served) from the company profile.
    pub profile: Option<(Option<String>, Vec<String>)>,
}

/// A stored number JavaScript would compare: its value when truthy and a number (or numeric text).
fn employees_of(v: &Value) -> Option<f64> {
    if !truthy(v) {
        return None;
    }
    let n = js::number(Some(v));
    n.is_finite().then_some(n)
}

#[derive(Debug, Clone, PartialEq)]
pub struct Reason {
    pub factor: &'static str,
    pub points: f64,
    pub max: f64,
    pub text: String,
    pub missing: bool,
}

impl Reason {
    pub fn to_json(&self) -> Value {
        let mut v = json!({ "factor": self.factor, "points": jn(self.points), "max": jn(self.max), "text": self.text });
        if self.missing {
            v["missing"] = json!(true);
        }
        v
    }
}

#[derive(Debug, Clone, PartialEq)]
pub struct LeadScore {
    pub score: f64,
    pub reasons: Vec<Reason>,
    pub excluded: Option<ExcludedBy>,
}

impl LeadScore {
    pub fn to_json(&self) -> Value {
        let mut v = json!({ "score": jn(self.score), "reasons": self.reasons.iter().map(Reason::to_json).collect::<Vec<_>>() });
        if let Some(e) = &self.excluded {
            v["excluded"] = json!({ "part": e.part, "value": e.value, "text": e.text });
        }
        v
    }
}

fn source_name(s: &str) -> &str {
    match s {
        "wikidata" => "Wikidata",
        "companies_house" => "Companies House",
        "sec_edgar" => "SEC EDGAR",
        "gleif" => "GLEIF",
        other => other,
    }
}

fn provider_name(s: &str) -> &str {
    match s {
        "greenhouse" => "Greenhouse",
        "lever" => "Lever",
        "ashby" => "Ashby",
        "workable" => "Workable",
        other => other,
    }
}

pub fn score_lead(c: &ScoreInput, profile: &ScoreProfile) -> LeadScore {
    let mut reasons: Vec<Reason> = Vec::new();
    let mut add = |factor: &'static str, max: f64, points: f64, text: String, missing: bool| reasons.push(Reason { factor, points: round(points), max, text, missing });

    if profile.categories.is_empty() {
        add("category", W_CATEGORY, W_CATEGORY / 2.0, "No target categories set yet.".into(), false);
    } else {
        let hit = matches(c.category.as_deref(), &profile.categories);
        let other = if hit.is_some() {
            None
        } else {
            js_re!(r"\s*[·,;|]\s*").split(c.industry_text.as_deref().unwrap_or("")).map(trim).filter(|x| !x.is_empty()).find_map(|x| matches(Some(x), &profile.categories).map(|m| (x.to_string(), m.clone())))
        };
        let bm = c.profile.as_ref().and_then(|p| p.0.clone());
        let model = if hit.is_none() && other.is_none() {
            bm.as_deref().and_then(|bm| matches(Some(business_model_label(bm).unwrap_or(bm)), &profile.categories).or_else(|| matches(Some(&bm.replace('_', " ")), &profile.categories)))
        } else {
            None
        };
        let served = if hit.is_none() && other.is_none() && model.is_none() {
            c.profile.as_ref().and_then(|p| p.1.iter().find_map(|i| matches(Some(&i.replace('_', " ")), &profile.categories).map(|t| (i.clone(), t.clone()))))
        } else {
            None
        };
        if let Some(h) = hit {
            add("category", W_CATEGORY, W_CATEGORY, format!("Category \"{}\" matches \"{h}\".", c.category.as_deref().unwrap_or("")), false);
        } else if let Some((x, m)) = other {
            add("category", W_CATEGORY, W_CATEGORY * 0.8, format!("Industry \"{x}\" matches \"{m}\"."), false);
        } else if let Some(m) = model {
            let bm = bm.unwrap_or_default();
            add("category", W_CATEGORY, W_CATEGORY, format!("Their website shows a business of type \"{}\", matching \"{m}\" (company profile).", business_model_label(&bm).unwrap_or(&bm).to_lowercase()), false);
        } else if let Some((i, t)) = served {
            add("category", W_CATEGORY, W_CATEGORY * 0.6, format!("They serve {}, matching \"{t}\" (company profile).", i.replace('_', " ")), false);
        } else {
            let cat = c.category.as_deref().filter(|x| !x.is_empty());
            add("category", W_CATEGORY, 0.0, cat.map(|x| format!("Category \"{x}\" isn't a target.")).unwrap_or_else(|| "Category unknown.".into()), cat.is_none() && c.profile.is_none());
        }
    }

    if profile.locations.is_empty() {
        add("location", W_LOCATION, W_LOCATION / 2.0, "No target locations set yet.".into(), false);
    } else {
        let hit = matches(c.city.as_deref(), &profile.locations)
            .or_else(|| matches(c.region.as_deref(), &profile.locations))
            .or_else(|| matches(c.address.as_deref(), &profile.locations))
            .or_else(|| matches(c.country.as_deref(), &profile.locations))
            .cloned()
            .or_else(|| place_hit(&profile.locations, c.city.as_deref(), c.region.as_deref(), c.country.as_deref(), c.address.as_deref()));
        let known = [&c.city, &c.address, &c.country, &c.region].iter().any(|x| x.as_deref().is_some_and(|s| !s.is_empty()));
        let missing = hit.is_none() && !known;
        add(
            "location",
            W_LOCATION,
            if hit.is_some() { W_LOCATION } else { 0.0 },
            match &hit {
                Some(h) => format!("In {h}."),
                None if known => "Outside the target locations.".into(),
                None => "Location unknown.".into(),
            },
            missing,
        );
    }

    let (min, max) = (profile.min_people, profile.max_people);
    let bands: Option<Vec<&Band>> = (!profile.size_bands.is_empty()).then(|| EMPLOYEE_BANDS.iter().filter(|b| profile.size_bands.iter().any(|s| s == b.id)).collect());
    let fits = |n: f64| match &bands {
        Some(b) => b.iter().any(|b| in_band(b, n)),
        None => min.is_none_or(|m| n >= m) && max.is_none_or(|m| n <= m),
    };
    let employees = employees_of(&c.employees).filter(|n| *n > 0.0).map(round);
    let from = c.employees_source.as_deref().map(|s| format!(" ({})", source_name(s))).unwrap_or_default();
    if let Some(e) = employees {
        let n = thousands_js(e);
        if min.is_none() && max.is_none() {
            add("size", W_SIZE, W_SIZE * 0.67, format!("About {n} employees{from}."), false);
        } else {
            let ok = fits(e);
            add("size", W_SIZE, if ok { W_SIZE } else { W_SIZE / 5.0 }, format!("About {n} employees{from}{}.", if ok { ", in the wanted range" } else { ", outside the wanted range" }), false);
        }
    } else if min.is_none() && max.is_none() {
        let p = c.people_count;
        add("size", W_SIZE, if p > 0 { W_SIZE * 0.67 } else { W_SIZE / 2.0 }, if p > 0 { format!("{p} people listed on their site.") } else { "Size unknown.".into() }, p == 0);
    } else if c.people_count == 0 {
        add("size", W_SIZE, W_SIZE / 3.0, "Size unknown (no team listed).".into(), true);
    } else {
        let ok = fits(c.people_count as f64);
        add("size", W_SIZE, if ok { W_SIZE } else { W_SIZE / 5.0 }, format!("{} people listed{}.", c.people_count, if ok { ", in the wanted range" } else { ", outside the wanted range" }), false);
    }

    let names: Vec<&String> = c.tech.iter().map(|t| &t.0).collect();
    let lacks: Vec<&String> = if c.tech_read && !profile.tech_lacks.is_empty() {
        profile.tech_lacks.iter().filter(|t| !names.iter().any(|n| norm(n) == norm(t) || c.tech.iter().any(|x| &&x.0 == n && x.1.as_deref().is_some_and(|g| !g.is_empty() && norm(g) == norm(t))))).collect()
    } else {
        vec![]
    };
    let lack_text = || format!("Doesn't use {} on their site (a gap you fill).", lacks.iter().take(2).map(|s| s.as_str()).collect::<Vec<_>>().join(" or "));
    if !profile.tech.is_empty() {
        let hits: Vec<&String> = profile.tech.iter().filter(|t| names.iter().any(|n| norm(n) == norm(t))).collect();
        if hits.is_empty() && !lacks.is_empty() {
            add("tech", W_TECH, W_TECH, lack_text(), false);
        } else {
            add("tech", W_TECH, if hits.is_empty() { 0.0 } else { W_TECH }, if hits.is_empty() { "None of the tools you look for.".into() } else { format!("Uses {}.", hits.iter().map(|s| s.as_str()).collect::<Vec<_>>().join(", ")) }, false);
        }
    } else if !lacks.is_empty() {
        add("tech", W_TECH, W_TECH, lack_text(), false);
    } else {
        let any = !names.is_empty();
        add("tech", W_TECH, if any { W_TECH * 0.6 } else { W_TECH * 0.3 }, if any { format!("Tools seen: {}.", names.iter().take(3).map(|s| s.as_str()).collect::<Vec<_>>().join(", ")) } else { "No tools detected.".into() }, !any);
    }

    let s = c.best_email_status.as_deref();
    let has_email = c.email.as_deref().is_some_and(|e| !e.is_empty());
    if s == Some("valid") {
        add("email", W_EMAIL, W_EMAIL, "Has a verified email.".into(), false);
    } else if s == Some("risky") || s == Some("catch_all") || s == Some("unverified") || (has_email && s != Some("invalid")) {
        add("email", W_EMAIL, W_EMAIL * 0.47, "Has an email, not verified yet.".into(), false);
    } else {
        add("email", W_EMAIL, 0.0, if s == Some("invalid") { "Emails found didn't check out.".into() } else { "No email.".into() }, s != Some("invalid"));
    }
    let phone = c.phone.as_deref().is_some_and(|p| !p.is_empty());
    add("phone", W_PHONE, if phone { W_PHONE } else { 0.0 }, if phone { "Has a published phone number.".into() } else { "No phone.".into() }, !phone);
    let site = c.website.as_deref().is_some_and(|p| !p.is_empty());
    add("website", W_WEBSITE, if site { W_WEBSITE } else { 0.0 }, if site { "Has a website.".into() } else { "No website.".into() }, !site);
    if let Some(h) = c.hiring.as_ref().filter(|h| truthy(h)) {
        let provider = h["provider"].as_str().map(str::to_string).unwrap_or_else(|| super::text_of(&h["provider"]).unwrap_or_else(|| "undefined".into()));
        let board = provider_name(&provider).to_string();
        let n = js::number(h.get("open_roles"));
        let more = h.get("more").is_some_and(truthy);
        let roles = super::text_of(&h["open_roles"]).map(|_| fmt_num(n)).unwrap_or_else(|| "undefined".into());
        add(
            "hiring",
            W_HIRING,
            if n > 0.0 { W_HIRING } else { 0.0 },
            if n > 0.0 { format!("Hiring: {roles}{} open role{} on {board}.", if more { "+" } else { "" }, if n == 1.0 && !more { "" } else { "s" }) } else { format!("No open roles on their {board} job board.") },
            false,
        );
    }

    if profile.lookalike {
        if let Some(l) = &c.lookalike {
            match l {
                None => add("lookalike", W_LOOKALIKE, 0.0, "Too little website text to compare with your example customers.".into(), true),
                Some(l) => {
                    let points = lookalike_points(l.score);
                    let who = l.nearest.as_ref().map(|n| format!("\"{n}\"")).unwrap_or_else(|| "one of your example customers".into());
                    let how = format!("similarity {} by website text, local model, {} example customers", to_fixed(l.score, 2), fmt_num(l.seeds));
                    add(
                        "lookalike",
                        W_LOOKALIKE,
                        points,
                        if points > 0.0 { format!("Reads like your customer {who} ({how}).") } else { format!("Not much like your example customers; closest is {who} ({how}).") },
                        false,
                    );
                }
            }
        }
    }

    let excluded = profile.exclusions.as_ref().and_then(|ex| excluded_by(&facts_of(c), ex));
    if let Some(e) = excluded {
        reasons.insert(0, Reason { factor: "excluded", points: 0.0, max: 0.0, text: format!("{} (your business profile), so it isn't suggested.", e.text), missing: false });
        return LeadScore { score: 0.0, reasons, excluded: Some(e) };
    }
    let score = reasons.iter().map(|r| r.points).sum::<f64>().clamp(0.0, 100.0);
    LeadScore { score, reasons, excluded: None }
}

/// `String(n)` for a number.
pub fn fmt_num(n: f64) -> String {
    match jn(n) {
        Value::Null if n.is_nan() => "NaN".into(),
        Value::Null => if n > 0.0 { "Infinity".into() } else { "-Infinity".into() },
        v => v.to_string(),
    }
}

fn thousands_js(n: f64) -> String {
    super::thousands(n)
}

fn place_aliases(t: &str) -> Option<Vec<&'static str>> {
    const UK: [&str; 8] = ["uk", "gb", "united kingdom", "great britain", "england", "scotland", "wales", "northern ireland"];
    const US: [&str; 4] = ["us", "usa", "united states", "united states of america"];
    Some(match t {
        "uk" | "united kingdom" | "gb" | "great britain" => UK.to_vec(),
        "us" | "usa" | "united states" | "united states of america" => US.to_vec(),
        "canada" | "ca" => vec!["canada", "ca"],
        "australia" | "au" => vec!["australia", "au"],
        "germany" | "de" => vec!["germany", "de", "deutschland"],
        "ireland" => vec!["ireland", "ie"],
        "france" => vec!["france", "fr"],
        _ => return None,
    })
}

/// True when one of the texts names the place, word-wise.
pub fn place_matches(target: &str, texts: &[Option<&str>]) -> bool {
    let t = norm(&js_re!(r"\s*-?\s*wide$", i).replace(target, ""));
    if len16(&t) < 2 {
        return false;
    }
    let aliases = place_aliases(&t).map(|a| a.into_iter().map(str::to_string).collect()).unwrap_or_else(|| vec![t.clone()]);
    texts.iter().any(|x| {
        let v = format!(" {} ", norm(x.unwrap_or("")));
        aliases.iter().any(|a| v.contains(&format!(" {a} ")))
    })
}

fn place_hit(targets: &[String], city: Option<&str>, region: Option<&str>, country: Option<&str>, address: Option<&str>) -> Option<String> {
    targets.iter().find(|t| place_matches(t, &[city, region, country, address])).cloned()
}

/// "ACME Ltd." / "https://www.acme.com/about" → "acme".
pub fn company_key(v: Option<&str>) -> String {
    let s = v.unwrap_or("").to_lowercase();
    let s = js_re!(r"^https?://").replace(&s, "");
    let s = js_re!(r"^www\.").replace(&s, "");
    let s = js_re!(r"/.*$").replace(&s, "");
    let s = js_re!(r"\.(com|co|net|org|io|ai|app|biz|info|co\.uk|org\.uk|uk|ca|de|fr|es|it|nl|au|com\.au|ie|us)$").replace_all(&s, "");
    let s = js_re!(r"\b(ltd|limited|llc|inc|incorporated|plc|gmbh|sa|sas|bv|pty|co|corp|corporation|company|group)\b\.?").replace_all(&s, "");
    let s = js_re!(r"[^\p{L}\p{N}]+").replace_all(&s, " ");
    trim(&s).to_string()
}

/// What the exclusions read of a company.
#[derive(Debug, Clone, Default)]
pub struct Facts {
    pub name: Option<String>,
    pub domain: Option<String>,
    pub website: Option<String>,
    pub category: Option<String>,
    pub industry_text: Option<String>,
    pub city: Option<String>,
    pub region: Option<String>,
    pub country: Option<String>,
    pub address: Option<String>,
    pub employees: Value,
}

fn facts_of(c: &ScoreInput) -> Facts {
    Facts {
        name: c.name.clone(),
        domain: c.domain.clone(),
        website: c.website.clone(),
        category: c.category.clone(),
        industry_text: c.industry_text.clone(),
        city: c.city.clone(),
        region: c.region.clone(),
        country: c.country.clone(),
        address: c.address.clone(),
        employees: c.employees.clone(),
    }
}

/// The first profile exclusion a company falls under, or None. Unknown facts never exclude.
pub fn excluded_by(c: &Facts, ex: &Exclusions) -> Option<ExcludedBy> {
    if !ex.companies.is_empty() {
        let keys: Vec<String> = [&c.name, &c.domain, &c.website].iter().map(|x| company_key(x.as_deref())).filter(|k| !k.is_empty()).collect();
        if let Some(hit) = ex.companies.iter().find(|k| keys.contains(k)) {
            let name = c.name.clone().unwrap_or_else(|| hit.clone());
            return Some(ExcludedBy { part: "company", value: name.clone(), text: format!("You chose never to suggest {name}") });
        }
    }
    let std = standard_industry(c.category.as_deref()).map(|s| s.name.clone());
    let text = norm(&[&c.category, &c.industry_text].iter().filter_map(|x| x.as_deref().filter(|s| !s.is_empty())).collect::<Vec<_>>().join(" "));
    let words: HashSet<String> = text.split(' ').map(stem2).collect();
    let ind = ex.industries.iter().find(|t| {
        let n = norm(&t.raw);
        std.as_ref().is_some_and(|s| n == norm(s)) || (!n.is_empty() && n.split(' ').map(stem2).all(|w| words.contains(&w)))
    });
    if let Some(ind) = ind {
        if !text.is_empty() {
            return Some(ExcludedBy { part: "industry", value: ind.raw.clone(), text: format!("Excluded industry: {}", ind.raw) });
        }
    }
    if let Some(reg) = place_hit(&ex.regions, c.city.as_deref(), c.region.as_deref(), c.country.as_deref(), c.address.as_deref()) {
        return Some(ExcludedBy { part: "region", value: reg.clone(), text: format!("Excluded region: {reg}") });
    }
    if let Some(n) = employees_of(&c.employees).filter(|n| *n > 0.0) {
        if !ex.sizes.is_empty() {
            if let Some(b) = EMPLOYEE_BANDS.iter().find(|b| ex.sizes.iter().any(|s| s == b.id) && in_band(b, n)) {
                return Some(ExcludedBy { part: "size", value: b.label.into(), text: format!("Excluded size: {} staff", b.label) });
            }
        }
    }
    None
}

fn email_rank(s: &str) -> Option<u8> {
    Some(match s {
        "valid" => 3,
        "risky" | "catch_all" => 2,
        "unverified" => 1,
        "invalid" => 0,
        _ => return None,
    })
}

fn opt_str(v: &Value, k: &str) -> Option<String> {
    v.get(k).and_then(|x| x.as_str()).map(str::to_string)
}

/// Re-scores a company from what is stored (a row with COMPANY_PROFILE_SQL's columns, its contacts' email
/// statuses and, when loaded, `lookalike_row`), as scoreStoredCompany does.
pub fn score_stored_company(c: &Value, lookalike: Option<Option<Lookalike>>, profile: &ScoreProfile) -> LeadScore {
    let people = c["contacts"].as_array().cloned().unwrap_or_default();
    let mut statuses: Vec<String> = people.iter().filter_map(|p| p["email_status"].as_str().filter(|s| email_rank(s).is_some()).map(str::to_string)).collect();
    statuses.sort_by_key(|s| std::cmp::Reverse(email_rank(s).unwrap_or(0)));
    let has_email = c["email"].as_str().is_some_and(|e| !e.is_empty());
    let best = statuses.into_iter().next().or_else(|| has_email.then(|| "unverified".to_string()));
    let tech = c["tech"].as_array().map(|a| a.iter().map(|t| (t["name"].as_str().unwrap_or("").to_string(), t["group"].as_str().map(str::to_string))).collect()).unwrap_or_default();
    let employees = &c["facts"]["employees"];
    let fields = &c["profile"]["fields"];
    let profile_fields = (c["profile"].is_object() && fields.is_object() && truthy(fields)).then(|| {
        (fields["business_model"]["items"][0]["value"].as_str().map(str::to_string), fields["industries_served"]["items"].as_array().map(|a| a.iter().map(|i| i["value"].as_str().unwrap_or("").to_string()).collect()).unwrap_or_default())
    });
    let input = ScoreInput {
        category: opt_str(c, "category"),
        city: opt_str(c, "city"),
        country: opt_str(c, "country"),
        address: opt_str(c, "address"),
        website: opt_str(c, "website"),
        email: opt_str(c, "email"),
        phone: opt_str(c, "phone"),
        tech,
        people_count: people.len(),
        best_email_status: best,
        employees: if employees["count"].is_null() { Value::Null } else { employees["count"].clone() },
        employees_source: employees["source"].as_str().map(str::to_string),
        hiring: c.get("hiring").filter(|h| !h.is_null()).cloned(),
        lookalike,
        name: opt_str(c, "name"),
        domain: opt_str(c, "domain"),
        region: None,
        industry_text: opt_str(c, "industry_text"),
        tech_read: c.get("tech_read").is_some_and(truthy),
        profile: profile_fields,
    };
    score_lead(&input, profile)
}

// ---------------------------------------------------------------- the business profile (business-profile/*.ts)

const LIMIT_ITEM: usize = 120;
const LIMIT_ITEMS: usize = 40;

fn clip(v: &Value, max: usize) -> String {
    v.as_str().map(|s| cut(trim(&squash(s)), max)).unwrap_or_default()
}

/// Text items: trimmed, de-duplicated ignoring case, at most `max` (types.ts cleanList).
pub fn clean_list(v: &Value, max: usize) -> Vec<String> {
    let raw: Vec<Value> = match v {
        Value::String(s) => js_re!(r"\r?\n|[,;]").split(s).map(|x| Value::String(x.to_string())).collect(),
        Value::Array(a) => a.clone(),
        _ => vec![],
    };
    let mut seen = HashSet::new();
    let mut out = Vec::new();
    for x in raw {
        let s = clip(&x, LIMIT_ITEM);
        if s.is_empty() || !seen.insert(s.to_lowercase()) {
            continue;
        }
        out.push(s);
        if out.len() >= max {
            break;
        }
    }
    out
}

#[derive(Debug, Clone, PartialEq)]
pub struct BuyerRole {
    pub title: String,
    pub seniority: Option<String>,
    pub department: Option<String>,
}

/// clean/titles.ts SENIORITIES and DEPARTMENTS, read from the TypeScript.
fn departments() -> &'static Vec<&'static str> {
    static D: OnceLock<Vec<&'static str>> = OnceLock::new();
    D.get_or_init(|| ts_list(include_str!("../../../../../../packages/leads/src/clean/titles.ts"), "export const DEPARTMENTS"))
}

fn seniorities() -> &'static Vec<&'static str> {
    static D: OnceLock<Vec<&'static str>> = OnceLock::new();
    D.get_or_init(|| ts_list(include_str!("../../../../../../packages/leads/src/clean/titles.ts"), "export const SENIORITIES"))
}

/// The quoted strings of a `export const X = [ ... ]` list in a TypeScript file.
fn ts_list(ts: &'static str, head: &str) -> Vec<&'static str> {
    let start = ts.find(head).unwrap_or_else(|| panic!("{head} not found"));
    let body = &ts[start..];
    let open = body.find('[').unwrap();
    let close = body[open..].find(']').unwrap() + open;
    Regex::new(r#""([^"]+)""#).unwrap().captures_iter(&body[open..close]).map(|c| c.get(1).unwrap().as_str()).collect()
}

pub fn clean_roles(v: &Value) -> Vec<BuyerRole> {
    let raw: Vec<Value> = match v {
        Value::String(s) => js_re!(r"\r?\n|[,;]").split(s).map(|x| Value::String(x.to_string())).collect(),
        Value::Array(a) => a.clone(),
        _ => vec![],
    };
    let mut seen = HashSet::new();
    let mut out = Vec::new();
    for x in raw {
        let Some(r) = clean_role_full(&x) else { continue };
        let key = format!("{}|{}|{}", r.title.to_lowercase(), r.seniority.as_deref().unwrap_or(""), r.department.as_deref().unwrap_or(""));
        if !seen.insert(key) {
            continue;
        }
        out.push(r);
        if out.len() >= LIMIT_ITEMS {
            break;
        }
    }
    out
}

fn clean_role_full(v: &Value) -> Option<BuyerRole> {
    if v.is_string() {
        let t = clip(v, LIMIT_ITEM);
        return (!t.is_empty()).then_some(BuyerRole { title: t, seniority: None, department: None });
    }
    let o = v.as_object()?;
    let title = clip(o.get("title").unwrap_or(&Value::Null), LIMIT_ITEM);
    let seniority = o.get("seniority").and_then(Value::as_str).filter(|s| seniorities().contains(s)).map(str::to_string);
    let department = o.get("department").and_then(Value::as_str).filter(|s| departments().contains(s)).map(str::to_string);
    if title.is_empty() && seniority.is_none() && department.is_none() {
        return None;
    }
    Some(BuyerRole { title, seniority, department })
}

#[derive(Debug, Clone, PartialEq)]
pub struct Trigger {
    pub kind: String,
    pub words: Vec<String>,
}

fn clean_trigger(v: &Value) -> Option<Trigger> {
    if let Value::String(s) = v {
        let (k, rest) = s.split_once(':').unwrap_or((s, ""));
        let kind = js_re!(r"\s+").replace_all(&trim(k).to_lowercase(), "_").into_owned();
        return is_signal_kind(&kind).then(|| Trigger { kind, words: clean_list(&Value::String(rest.into()), 12) });
    }
    let o = v.as_object()?;
    let kind = o.get("kind").and_then(Value::as_str).filter(|k| is_signal_kind(k))?;
    Some(Trigger { kind: kind.into(), words: clean_list(o.get("words").unwrap_or(&Value::Null), 12) })
}

pub fn clean_triggers(v: &Value) -> Vec<Trigger> {
    let raw: Vec<Value> = match v {
        Value::Array(a) => a.clone(),
        Value::String(s) => js_re!(r"\r?\n|;").split(s).map(|x| Value::String(x.to_string())).collect(),
        _ => vec![],
    };
    let mut by_kind: HashMap<String, Trigger> = HashMap::new();
    for x in raw {
        let Some(t) = clean_trigger(&x) else { continue };
        let next = match by_kind.get(&t.kind) {
            Some(had) => Trigger {
                kind: t.kind.clone(),
                words: if !had.words.is_empty() && !t.words.is_empty() { clean_list(&json!(had.words.iter().chain(t.words.iter()).collect::<Vec<_>>()), 12) } else { vec![] },
            },
            None => t.clone(),
        };
        by_kind.insert(t.kind, next);
    }
    SIGNAL_KINDS.iter().filter_map(|k| by_kind.remove(*k)).collect()
}

fn trigger_label(kind: &str) -> &'static str {
    match kind {
        "funding" => "Raised money",
        "leadership" => "New leader",
        "expansion" => "New location or market",
        "budget" => "Budget or contract award",
        "hiring" => "Hiring",
        "launch" => "Launched something",
        "advertising" => "Started advertising",
        "tool_change" => "Technology change",
        "engagement" => "Engaged with you",
        "news" => "In the news",
        "website_change" => "Changed their website",
        "registry" => "Registry change",
        "tender" => "Published a tender",
        "financials" => "Reported financials",
        "mention" => "Asked about it online",
        "compliance" => "Compliance or certification",
        "competitor" => "Uses or mentions a competitor",
        "new_in_role" => "Someone new in a buying role",
        "job_change" => "A lead changed jobs",
        _ => "undefined",
    }
}

/// The profile parts the engine reads (types.ts cleanProfile).
#[derive(Debug, Clone, Default)]
pub struct Profile {
    pub keywords: Vec<String>,
    pub industries: Vec<String>,
    pub sizes: Vec<String>,
    pub regions: Vec<String>,
    pub countries: Vec<String>,
    pub roles: Vec<BuyerRole>,
    pub tech_uses: Vec<String>,
    pub tech_lacks: Vec<String>,
    pub pains: Vec<String>,
    pub triggers: Vec<Trigger>,
    pub competitors: Vec<String>,
    pub ex_industries: Vec<String>,
    pub ex_companies: Vec<String>,
    pub ex_regions: Vec<String>,
    pub ex_sizes: Vec<String>,
    pub markets: Vec<String>,
    pub require_buyer_fit: bool,
}

fn band_ids(v: &Value) -> Vec<String> {
    clean_list(v, LIMIT_ITEMS).into_iter().filter(|x| EMPLOYEE_BANDS.iter().any(|b| b.id == x)).collect()
}

pub fn clean_profile(v: &Value) -> Profile {
    let empty = json!({});
    let p = if v.is_object() { v } else { &empty };
    let obj = |k: &str| if p[k].is_object() { p[k].clone() } else { json!({}) };
    let (icp, ex) = (obj("icp"), obj("exclusions"));
    let either = |o: &Value, a: &str, b: &str| if o.get(a).is_some_and(|x| !x.is_null()) { o[a].clone() } else { o.get(b).cloned().unwrap_or(Value::Null) };
    Profile {
        keywords: clean_list(&p["keywords"], LIMIT_ITEMS),
        industries: clean_list(&icp["industries"], LIMIT_ITEMS),
        sizes: band_ids(&icp["sizes"]),
        regions: clean_list(&icp["regions"], LIMIT_ITEMS),
        countries: clean_list(&icp["countries"], LIMIT_ITEMS),
        roles: clean_roles(&icp["roles"]),
        tech_uses: clean_list(&either(&icp, "techUses", "tech_uses"), LIMIT_ITEMS),
        tech_lacks: clean_list(&either(&icp, "techLacks", "tech_lacks"), LIMIT_ITEMS),
        pains: clean_list(&p["pains"], LIMIT_ITEMS),
        triggers: clean_triggers(&p["triggers"]),
        competitors: clean_list(&p["competitors"], LIMIT_ITEMS),
        ex_industries: clean_list(&ex["industries"], LIMIT_ITEMS),
        ex_companies: clean_list(&ex["companies"], LIMIT_ITEMS),
        ex_regions: clean_list(&ex["regions"], LIMIT_ITEMS),
        ex_sizes: band_ids(&ex["sizes"]),
        markets: clean_list(&p["markets"], LIMIT_ITEMS),
        require_buyer_fit: !(p["requireBuyerFit"] == json!(false) || p["requireBuyerFit"] == json!("false")),
    }
}

/// Customer words as industries: "dentists, vets and physio clinics" → three.
pub fn customer_words(customers: Option<&str>) -> Vec<String> {
    let parts: Vec<Value> = js_re!(r"[,;\n]| and | or ", i)
        .split(customers.unwrap_or(""))
        .map(trim)
        .filter(|s| (3..=40).contains(&len16(s)))
        .map(|s| Value::String(s.to_string()))
        .collect();
    clean_list(&Value::Array(parts), 12)
}

pub const PAIN_OFFER_ID: &str = "profile:pains";
pub const PAIN_OFFER_NAME: &str = "What you solve";

/// The workspace's targets from its business profile (targets.ts profileTargets), the parts the engine uses.
#[derive(Debug, Clone, Default)]
pub struct Targets {
    pub places: Vec<String>,
    pub sizes: Vec<String>,
    pub roles: Vec<BuyerRole>,
    pub buyer_titles: Vec<String>,
    pub pains: Vec<String>,
    pub keywords: Vec<String>,
    pub triggers: Vec<Trigger>,
    pub competitors: Vec<String>,
    pub offers: Vec<Offer>,
    pub own_offers: Vec<Offer>,
    pub terms: Vec<Term>,
    pub score: ScoreProfile,
    pub require_buyer_fit: bool,
}

/// The first profile's offerings, customers and locations.
pub type Legacy = (Option<String>, Option<String>, Option<Vec<String>>);

/// What profileTargets reads: the v2 profile, the offers, the first profile's columns, the lead settings, the
/// intent keywords and the growth plan's competitor names.
#[derive(Debug, Clone, Default)]
pub struct TargetsInput {
    pub profile: Value,
    pub offers: Vec<Offer>,
    /// (offerings, customers, locations) when the business_profiles row exists.
    pub legacy: Option<Legacy>,
    /// lead_settings: target_categories, target_locations, target_tech, min_people, max_people, lookalike_on.
    pub lead: Option<Value>,
    pub intent_keywords: Vec<String>,
    pub seo_competitors: Vec<String>,
}

fn uniq_trimmed(xs: impl Iterator<Item = String>, n: usize) -> Vec<String> {
    let mut seen = HashSet::new();
    xs.map(|x| trim(&x).to_string()).filter(|x| !x.is_empty()).filter(|x| seen.insert(x.clone())).take(n).collect()
}

pub fn profile_targets(input: &TargetsInput) -> Targets {
    let p = clean_profile(&input.profile);
    let lead = input.lead.as_ref();
    let lead_list = |k: &str| lead.map(|l| super::strings(&l[k])).unwrap_or_default();
    let legacy = input.legacy.as_ref();
    let industries_raw: Vec<String> = if !p.industries.is_empty() {
        p.industries.clone()
    } else if !lead_list("target_categories").is_empty() {
        lead_list("target_categories")
    } else {
        customer_words(legacy.and_then(|l| l.1.as_deref()))
    };
    let places_v2 = !p.countries.is_empty() || !p.regions.is_empty();
    let regions: Vec<String> = if places_v2 {
        p.regions.clone()
    } else {
        let from = if !lead_list("target_locations").is_empty() { lead_list("target_locations") } else { legacy.and_then(|l| l.2.clone()).unwrap_or_default() };
        from.into_iter().filter(|x| !x.is_empty()).collect()
    };
    let countries = if places_v2 { p.countries.clone() } else { vec![] };
    let mut seen = HashSet::new();
    let places: Vec<String> = countries.iter().chain(regions.iter()).chain(if places_v2 { p.markets.iter() } else { [].iter() }).filter(|x| seen.insert((*x).clone())).take(40).cloned().collect();
    let tech_uses = if !p.tech_uses.is_empty() { p.tech_uses.clone() } else { lead_list("target_tech") };
    let sizes = p.sizes.clone();
    let lead_num = |k: &str| lead.and_then(|l| l[k].as_f64());
    let (min_people, max_people) = if sizes.is_empty() {
        (lead_num("min_people"), lead_num("max_people"))
    } else {
        let bands: Vec<&Band> = EMPLOYEE_BANDS.iter().filter(|b| sizes.iter().any(|s| s == b.id)).collect();
        let min = bands.iter().map(|b| b.min).fold(f64::INFINITY, f64::min);
        let max = if bands.iter().any(|b| b.max.is_none()) { None } else { Some(bands.iter().map(|b| b.max.unwrap_or(0.0)).fold(f64::NEG_INFINITY, f64::max)) };
        (min.is_finite().then_some(min), max)
    };
    let buyer_titles: Vec<String> = p.roles.iter().map(|r| r.title.clone()).filter(|t| !t.is_empty()).collect();
    let keywords = uniq_trimmed(p.keywords.iter().chain(input.intent_keywords.iter()).cloned(), 40);
    let competitors = uniq_trimmed(p.competitors.iter().chain(input.seo_competitors.iter()).cloned(), 20);
    let offers = offers_for(&input.offers, &p, &industries_raw, &buyer_titles);
    let term_words: Vec<String> = keywords.iter().chain(p.pains.iter()).cloned().chain(offers.iter().flat_map(|o| std::iter::once(o.name.clone()).chain(o.problems.iter().cloned()))).filter(|x| x != PAIN_OFFER_NAME).collect();
    let terms = intent_terms(&term_words, legacy.and_then(|l| l.0.as_deref()));
    let exclusions = Exclusions {
        industries: p.ex_industries.iter().map(|raw| IndustryTarget { raw: raw.clone(), std: standard_industry(Some(raw)).map(|s| s.name.clone()) }).collect(),
        companies: p.ex_companies.iter().map(|c| company_key(Some(c))).filter(|k| !k.is_empty()).collect(),
        regions: p.ex_regions.clone(),
        sizes: p.ex_sizes.clone(),
    };
    let any_ex = !exclusions.industries.is_empty() || !exclusions.companies.is_empty() || !exclusions.regions.is_empty() || !exclusions.sizes.is_empty();
    let score = ScoreProfile {
        categories: industries_raw.iter().take(40).cloned().collect(),
        locations: places.clone(),
        tech: tech_uses,
        min_people,
        max_people,
        lookalike: lead.is_some_and(|l| truthy(&l["lookalike_on"])),
        size_bands: sizes.clone(),
        tech_lacks: p.tech_lacks.clone(),
        exclusions: any_ex.then_some(exclusions),
    };
    Targets {
        places,
        sizes,
        roles: p.roles.clone(),
        buyer_titles,
        pains: p.pains.clone(),
        keywords,
        triggers: p.triggers.clone(),
        competitors,
        offers,
        own_offers: input.offers.clone(),
        terms,
        score,
        require_buyer_fit: p.require_buyer_fit,
    }
}

fn offers_for(offers: &[Offer], p: &Profile, industries: &[String], titles: &[String]) -> Vec<Offer> {
    let trigger_signals: Vec<String> = p.triggers.iter().flat_map(|t| std::iter::once(t.kind.clone()).chain(t.words.iter().cloned())).collect();
    let mut out: Vec<Offer> = offers
        .iter()
        .map(|o| Offer {
            industries: if o.industries.is_empty() { industries.to_vec() } else { o.industries.clone() },
            buyer_titles: if o.buyer_titles.is_empty() { titles.to_vec() } else { o.buyer_titles.clone() },
            signals: if o.signals.is_empty() { trigger_signals.clone() } else { o.signals.clone() },
            ..o.clone()
        })
        .collect();
    if out.is_empty() && !p.pains.is_empty() {
        out.push(Offer { id: PAIN_OFFER_ID.into(), name: PAIN_OFFER_NAME.into(), problems: p.pains.clone(), industries: industries.to_vec(), signals: trigger_signals, buyer_titles: titles.to_vec() });
    }
    out
}

/// How relevant a signal is to this team (0..1), from its profile (targets.ts signalRelevance): the value and why.
pub fn signal_relevance(t: &Targets, kind: &str, text: &str, topic_id: Option<&str>, by_id: &HashMap<String, &Topic>) -> (f64, Value) {
    let (mut best_v, mut best_offer, mut best_why) = (0.0, None::<String>, String::new());
    let mut matched = serde_json::Map::new();
    let e = EvidenceForOffer { kind, text, topic_id };
    for o in &t.own_offers {
        let (v, why) = offer_relevance(o, &e, by_id);
        if v > best_v {
            (best_v, best_offer, best_why) = (v, Some(o.id.clone()), why);
            matched.insert("offer".into(), json!(o.name));
        }
    }
    let pain = t.pains.iter().find(|p| phrase_matches(p, text));
    if let Some(p) = pain {
        matched.insert("pain".into(), json!(p));
        if best_v < 1.0 {
            (best_v, best_why) = (1.0, format!("mentions \"{p}\""));
        }
    }
    let kw = if pain.is_none() { t.keywords.iter().find(|k| phrase_matches(k, text)) } else { None };
    if let Some(k) = kw {
        matched.insert("keyword".into(), json!(k));
        if best_v < 1.0 {
            (best_v, best_why) = (1.0, format!("mentions \"{k}\""));
        }
    }
    if let Some(c) = t.competitors.iter().find(|c| phrase_matches(c, text)) {
        matched.insert("competitor".into(), json!(c));
        let v = if kind == "competitor" || kind == "mention" { 0.9 } else { 0.6 };
        if best_v < v {
            (best_v, best_why) = (v, format!("names {c}"));
        }
    }
    if kind == "new_in_role" {
        let title = js_re!(r"^Started as (.+?) in (?:[A-Z][a-z]{2} )?\d{4}$").captures(text).map(|c| c[1].to_string());
        if let Some(buyer) = buyer_role_match(t, title.as_deref()) {
            matched.insert("buyer".into(), json!(buyer.title));
            if best_v < 0.85 {
                (best_v, best_why) = (0.85, format!("a buyer you target ({})", buyer.title));
            }
        }
    }
    let mut value = best_v;
    if let Some((trig, word)) = trigger_of(kind, text, &t.triggers) {
        let label = match &word {
            Some(w) => format!("{}: {w}", trigger_label(&trig.kind)),
            None => trigger_label(&trig.kind).to_string(),
        };
        matched.insert("trigger".into(), json!(label));
        value = value.max(if word.is_some() { 0.8 } else { 0.6 }) + if best_v >= 0.5 { 0.2 } else { 0.0 };
    } else if !t.triggers.is_empty() && !t.triggers.iter().any(|x| x.kind == kind) && kind != "engagement" {
        value *= 0.75;
    }
    let value = round(value.clamp(0.0, 1.0) * 1000.0) / 1000.0;
    let why = [best_why, matched.get("trigger").and_then(Value::as_str).map(|t| format!("a trigger you chose ({t})")).unwrap_or_default()].into_iter().filter(|s| !s.is_empty()).collect::<Vec<_>>().join("; ");
    (value, json!({ "value": jn(value), "offerId": best_offer, "matched": matched, "why": why }))
}

/// The trigger a signal fulfils: its kind is chosen and, when the trigger lists words, the text names one.
pub fn trigger_of<'a>(kind: &str, text: &str, triggers: &'a [Trigger]) -> Option<(&'a Trigger, Option<String>)> {
    for t in triggers {
        if t.kind != kind {
            continue;
        }
        if t.words.is_empty() {
            return Some((t, None));
        }
        if let Some(w) = t.words.iter().find(|x| phrase_matches(x, text)) {
            return Some((t, Some(w.clone())));
        }
    }
    None
}

/// A contact whose title fits the profile's buyer roles, or None.
pub fn buyer_role_match<'a>(t: &'a Targets, title: Option<&str>) -> Option<&'a BuyerRole> {
    let title = title.filter(|x| !x.is_empty())?;
    if t.roles.is_empty() {
        return None;
    }
    let hit = match_buyer_title(&t.buyer_titles, title)?;
    t.roles.iter().find(|r| &r.title == hit)
}

/// Whether a company may get opportunities under the profile's "buyers only" switch.
pub fn buyer_fit_for_opportunities(t: &Targets, c: &Facts) -> (bool, &'static str) {
    if !t.require_buyer_fit {
        return (true, "");
    }
    let places = [&c.city, &c.region, &c.country, &c.address];
    let known = places.iter().any(|x| x.as_deref().is_some_and(|s| !s.is_empty()));
    if !t.places.is_empty() && known && !t.places.iter().any(|p| place_matches(p, &places.iter().map(|x| x.as_deref()).collect::<Vec<_>>())) {
        return (false, "outside your buyers' places");
    }
    if let Some(n) = employees_of(&c.employees).filter(|n| *n > 0.0) {
        if !t.sizes.is_empty() && !EMPLOYEE_BANDS.iter().any(|b| t.sizes.iter().any(|s| s == b.id) && in_band(b, n)) {
            return (false, "outside your buyers' sizes");
        }
    }
    (true, "")
}

/// Competitor sites as names ("acme-routing.com" → "acme routing").
pub fn competitor_name(domain: &str) -> String {
    let d = domain.strip_prefix("www.").unwrap_or(domain);
    d.split('.').next().unwrap_or("").replace('-', " ")
}

fn served_industry_label(i: &str) -> Option<&'static str> {
    Some(match i {
        "manufacturing" => "Manufacturing",
        "retail_ecommerce" => "Retail and e-commerce",
        "professional_services" => "Professional services",
        "healthcare" => "Healthcare",
        "finance_insurance" => "Finance and insurance",
        "logistics_transport" => "Logistics and transport",
        "construction_property" => "Construction and property",
        "hospitality_leisure" => "Hospitality and leisure",
        "technology_software" => "Technology and software",
        "education" => "Education and training",
        "public_sector" => "Public sector",
        "energy_utilities" => "Energy and utilities",
        "nonprofit" => "Nonprofits",
        "automotive" => "Automotive",
        "agriculture_food" => "Agriculture and food",
        "media_entertainment" => "Media and entertainment",
        _ => return None,
    })
}

/// Words for matching from a company profile (profile/profile.ts profileMatchText): the business model's and served
/// industries' names, what they sell, their customers and the summary.
pub fn profile_match_text(p: &Value) -> String {
    let f = &p["fields"];
    if !truthy(f) {
        return String::new();
    }
    let values = |k: &str| -> Vec<String> { f[k]["items"].as_array().map(|a| a.iter().map(|i| super::text_of(&i["value"]).unwrap_or_else(|| "undefined".into())).collect()).unwrap_or_default() };
    let first = |k: &str| f[k]["items"][0]["value"].as_str().map(str::to_string);
    let mut parts: Vec<String> = Vec::new();
    if let Some(m) = first("business_model").filter(|m| !m.is_empty()) {
        parts.push(business_model_label(&m).map(str::to_string).unwrap_or(m));
    }
    parts.extend(values("industries_served").into_iter().map(|i| served_industry_label(&i).map(str::to_string).unwrap_or(i)));
    parts.extend(values("sells"));
    parts.extend(values("customer_types"));
    parts.extend(first("summary"));
    cut(&squash(&parts.into_iter().filter(|x| !x.is_empty()).collect::<Vec<_>>().join(". ")), 1000)
}
