//! Company names from the company's own website (owner's report, 2026-12-06: "upmerch.com · No details" where the
//! company is UpMerch).
//!
//! Why it happened: a Directory company is built from its people (climbos_directory::local::companies). When an import
//! has no company column, the company domain comes from the person's business email ("email:<source>", trust 20) and
//! nothing ever supplies a name, so the company has the domain and no name; Find then shows the domain. Neither
//! enrichment filled it: the Directory's enrich (enrich.rs, enrich_now.rs) only fills a person's fields from other
//! records of the same person, checks emails and searches LinkedIn, and the workspace's company enrichment
//! (tasks/enrich) reads the website for contacts, technology and facts but never changes a company's name. Add to my
//! leads copies the domain as the name (directory_add_to_leads: coalesce(company_name, company_domain)).
//!
//! What fixes it: one polite request for the company's home page (robots.txt obeyed, 8 s timeouts, size capped, the
//! answer cached per domain on this Mac, never for webmail or internet-provider domains), and the name the page gives
//! by agreement between og:site_name, JSON-LD Organization names, application-name / apple-mobile-web-app-title, the
//! <title> without its tagline, the logo's alt text and the copyright line, plus closeness to the domain ("UpMerch" ≈
//! upmerch.com), in the brand's own casing. A page that names nothing gives a low-confidence guess only when the domain
//! splits on hyphens or the local language model recases the domain's own letters (never other words). Results are
//! company change rows: source "site" (trust 45, between datasets and web search) or "domain_guess" (15, shown as a
//! guess), so an edit or a dataset's real name still wins; the merged name then goes to workspace companies whose name
//! is still the domain (never one someone typed). Facts the page states in JSON-LD (city, country, founded, employees,
//! the LinkedIn page) are written too, at lower confidence, only where the company has none.
//!
//! It runs from Enrich (enrich_now.rs), "Find company name" on the person's sheet (climbos_directory_company_name,
//! also asked quietly by "Find everyone at <domain>"), after Add to my leads (search.rs), and as a background pass over
//! companies whose name is still their domain, only while the Mac may do background work (compute.status may_work).

use std::collections::{HashMap, HashSet};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::Duration;

use regex::Regex;
use serde::Serialize;
use serde_json::{json, Value};
use url::Url;

use climbos_directory::engine::Param;
use climbos_directory::local::matching::is_mail_host;
use climbos_directory::local::model::{parse_token, weak_company_name};
use climbos_directory::local::sql::lit;

use super::merged::{ChangeInput, DirectoryModel};
use super::rpc::{can_edit, opt_str, require_member, route, str_arg};
use super::types::{Caller, RpcError, RpcResult};
use super::LocalDirectory;
use crate::api::Router;
use crate::tasks::http::Http;
use crate::tasks::intel::leads_http::{check_public_url, load_robots, safe_fetch, same_site, FetchError, SafeOpts};
use crate::tasks::leads::dom::Doc;
use crate::tasks::leads::page_facts::{is_html, looks_like_bot_wall};

pub const SITE_SOURCE: &str = "site";
pub const GUESS_SOURCE: &str = "domain_guess";
/// A website's name below this confidence isn't sent to workspace companies.
pub const WORKSPACE_MIN: f64 = 0.5;
const DAY_MS: i64 = 86_400_000;
/// A domain's answer is reused this long (a site that didn't answer: a week).
const FRESH_DAYS: i64 = 30;
const RETRY_DAYS: i64 = 7;
const TIMEOUT_MS: u64 = 8_000;
const MAX_PAGE_BYTES: usize = 1_500_000;

// ------------------------------------------------------------------------------------------------ the name picker

/// What a home page says about the company: its name and the facts it states (JSON-LD).
#[derive(Clone, Debug, Default, PartialEq, Serialize)]
pub struct SiteFacts {
    pub name: Option<NamePick>,
    pub city: Option<String>,
    pub state: Option<String>,
    pub country: Option<String>,
    pub founded: Option<String>,
    pub employees: Option<String>,
    pub industry: Option<String>,
    pub linkedin_url: Option<String>,
    pub phone: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct NamePick {
    pub name: String,
    pub confidence: f64,
    /// Where it was read ("og:site_name", "json-ld", "title"...), or "guess".
    pub sources: Vec<String>,
    pub guess: bool,
}

/// A name the page gives, where, and how much that place counts.
#[derive(Clone, Debug)]
struct Candidate {
    text: String,
    source: &'static str,
    weight: f64,
}

fn re(cell: &'static OnceLock<Regex>, pattern: &str) -> &'static Regex {
    cell.get_or_init(|| Regex::new(pattern).unwrap())
}

fn collapse(s: &str) -> String {
    s.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// The domain without "www." and lowercased.
pub fn clean_domain(raw: &str) -> Option<String> {
    let mut d = raw.trim().to_lowercase();
    for p in ["https://", "http://"] {
        if let Some(r) = d.strip_prefix(p) {
            d = r.to_string();
        }
    }
    let d = d.split(['/', '?', '#']).next().unwrap_or("").trim_end_matches('.').to_string();
    let d = d.strip_prefix("www.").map(str::to_string).unwrap_or(d);
    static DOMAIN: OnceLock<Regex> = OnceLock::new();
    re(&DOMAIN, r"^[a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z]{2,}$").is_match(&d).then_some(d)
}

/// The domain's first label: "upmerch" for upmerch.com.
pub fn domain_label(domain: &str) -> String {
    domain.trim().to_lowercase().trim_start_matches("www.").split('.').next().unwrap_or("").to_string()
}

fn alnum(s: &str) -> String {
    s.chars().filter(|c| c.is_alphanumeric()).flat_map(char::to_lowercase).collect()
}

const LEGAL: [&str; 22] =
    ["inc", "incorporated", "llc", "ltd", "limited", "corp", "corporation", "co", "company", "plc", "gmbh", "pty", "lp", "llp", "sa", "ag", "bv", "srl", "sas", "oy", "ab", "as"];

/// A name's key for agreement: lowercase letters and digits without legal endings or "the".
fn name_key(s: &str) -> String {
    let words: Vec<String> = s.split(|c: char| !c.is_alphanumeric()).filter(|w| !w.is_empty()).map(str::to_lowercase).collect();
    let mut kept: Vec<&str> = words.iter().map(String::as_str).collect();
    while kept.len() > 1 && LEGAL.contains(kept.last().unwrap_or(&"")) {
        kept.pop();
    }
    if kept.len() > 1 && kept[0] == "the" {
        kept.remove(0);
    }
    kept.concat()
}

/// How close a name is to the domain: 1 the same letters, down to 0 nothing in common.
pub fn closeness(name: &str, domain: &str) -> f64 {
    let label = alnum(&domain_label(domain));
    let key = name_key(name);
    if label.is_empty() || key.is_empty() {
        return 0.0;
    }
    if key == label {
        return 1.0;
    }
    let initials: String = name.split(|c: char| !c.is_alphanumeric()).filter(|w| !w.is_empty()).filter_map(|w| w.chars().next()).flat_map(char::to_lowercase).collect();
    if (key.len() >= 3 && label.starts_with(&key)) || (label.len() >= 3 && key.starts_with(&label)) {
        return 0.8;
    }
    if initials.len() >= 2 && initials == label {
        return 0.7;
    }
    if (key.len() >= 4 && label.contains(&key)) || (label.len() >= 4 && key.contains(&label)) {
        return 0.6;
    }
    let words: Vec<String> = name.split(|c: char| !c.is_alphanumeric()).map(alnum).filter(|w| w.len() >= 3).collect();
    if words.iter().any(|w| label.contains(w.as_str())) {
        return 0.5;
    }
    0.0
}

const GENERIC: [&str; 40] = [
    "home", "homepage", "home page", "welcome", "index", "untitled", "coming soon", "under construction", "page not found", "not found", "404",
    "403", "forbidden", "access denied", "just a moment", "attention required", "login", "log in", "sign in", "shop", "store", "online store",
    "official site", "official website", "website", "my site", "my blog", "blog", "wordpress", "shopify", "wix", "squarespace", "webflow",
    "default web site page", "domain for sale", "this domain is for sale", "parked domain", "godaddy", "hello world", "site",
];

/// A candidate cleaned up, or None when it isn't a name (empty, a sentence, a generic page word).
fn clean_candidate(raw: &str) -> Option<String> {
    let mut s = collapse(raw.replace('\u{a0}', " ").trim_matches(|c: char| c.is_whitespace() || "|-–—·•:,.\"'«»“”".contains(c)));
    if s.to_lowercase().starts_with("welcome to ") {
        s = s["welcome to ".len()..].trim().to_string();
    }
    if s.chars().count() < 2 || s.chars().count() > 60 || s.split_whitespace().count() > 6 {
        return None;
    }
    let lower = s.to_lowercase();
    let bare = lower.trim_end_matches(['.', '!', '…']).trim();
    if GENERIC.contains(&bare) {
        return None;
    }
    if !s.chars().any(char::is_alphabetic) || lower.contains("://") || lower.contains('/') {
        return None;
    }
    Some(s)
}

/// "UpMerch.com" (a domain written in the brand's casing) → "UpMerch" when it is this domain; other domains are dropped.
fn from_domainish(s: &str, domain: &str) -> Option<Option<String>> {
    static DOMAINISH: OnceLock<Regex> = OnceLock::new();
    let d = re(&DOMAINISH, r"(?i)^(www\.)?([a-z0-9-]+)(\.[a-z0-9-]+)*\.[a-z]{2,}$");
    let caps = d.captures(s.trim())?;
    let label = caps.get(2).map(|m| m.as_str()).unwrap_or("");
    if label.to_lowercase() == domain_label(domain) && label.chars().any(char::is_uppercase) {
        Some(Some(label.to_string()))
    } else {
        Some(None)
    }
}

fn is_org_type(t: &str) -> bool {
    let t = t.rsplit('/').next().unwrap_or(t);
    t.ends_with("Organization")
        || t.ends_with("Corporation")
        || t.ends_with("Business")
        || ["LocalBusiness", "OnlineStore", "Store", "NGO", "ProfessionalService", "Brand", "Organisation"].contains(&t)
}

fn types_of(o: &serde_json::Map<String, Value>) -> Vec<String> {
    match o.get("@type") {
        Some(Value::String(s)) => vec![s.clone()],
        Some(Value::Array(a)) => a.iter().filter_map(|x| x.as_str().map(str::to_string)).collect(),
        _ => vec![],
    }
}

fn text_of(v: Option<&Value>) -> Option<String> {
    match v? {
        Value::String(s) => Some(collapse(s)).filter(|s| !s.is_empty()),
        Value::Number(n) => Some(n.to_string()),
        // A QuantitativeValue with only a range (numberOfEmployees: { minValue: 11, maxValue: 50 }) reads "11-50".
        Value::Object(o) if o.get("name").or_else(|| o.get("value")).or_else(|| o.get("@value")).is_none() && (o.contains_key("minValue") || o.contains_key("maxValue")) => {
            match (text_of(o.get("minValue")), text_of(o.get("maxValue"))) {
                (Some(a), Some(b)) => Some(format!("{a}-{b}")),
                (Some(a), None) => Some(format!("{a}+")),
                (None, b) => b,
            }
        }
        Value::Object(o) => text_of(o.get("name").or_else(|| o.get("value")).or_else(|| o.get("@value"))),
        Value::Array(a) => a.iter().find_map(|x| text_of(Some(x))),
        _ => None,
    }
}

/// Every object in a JSON-LD block (arrays and @graph opened up).
fn ld_objects<'a>(v: &'a Value, out: &mut Vec<&'a serde_json::Map<String, Value>>, depth: usize) {
    if depth > 6 {
        return;
    }
    match v {
        Value::Array(a) => a.iter().for_each(|x| ld_objects(x, out, depth + 1)),
        Value::Object(o) => {
            out.push(o);
            if let Some(g) = o.get("@graph") {
                ld_objects(g, out, depth + 1);
            }
        }
        _ => {}
    }
}

fn linkedin_company(v: Option<&Value>) -> Option<String> {
    let list: Vec<String> = match v? {
        Value::String(s) => vec![s.clone()],
        Value::Array(a) => a.iter().filter_map(|x| x.as_str().map(str::to_string)).collect(),
        _ => vec![],
    };
    list.into_iter().find_map(|u| {
        let url = Url::parse(u.trim()).ok()?;
        let host = url.host_str()?.to_lowercase();
        let path: Vec<&str> = url.path().split('/').filter(|p| !p.is_empty()).collect();
        (host.ends_with("linkedin.com") && path.len() >= 2 && (path[0] == "company" || path[0] == "school")).then(|| format!("https://www.linkedin.com/{}/{}", path[0], path[1]))
    })
}

/// Reads a home page: the name (picked by agreement and closeness to the domain) and the facts JSON-LD states.
pub fn read_home(html: &str, domain: &str) -> SiteFacts {
    let doc = Doc::parse(html);
    let mut cands: Vec<Candidate> = vec![];
    let mut facts = SiteFacts::default();
    let mut title: Option<String> = None;
    let mut copyright_texts: Vec<String> = vec![];
    let mut stack = vec![(doc.root(), false)];
    while let Some((n, hidden)) = stack.pop() {
        let name = doc.name(n).unwrap_or("");
        if let Some(t) = doc.text(n) {
            if !hidden && (t.contains('©') || t.to_lowercase().contains("copyright") || t.contains("(c)") || t.contains("(C)")) {
                copyright_texts.push(collapse(t));
            }
            continue;
        }
        match name {
            "meta" => {
                let key = doc.attr(n, "property").or_else(|| doc.attr(n, "name")).unwrap_or("").to_lowercase();
                let content = doc.attr(n, "content").unwrap_or("");
                match key.as_str() {
                    "og:site_name" => cands.push(Candidate { text: content.into(), source: "og:site_name", weight: 3.0 }),
                    "application-name" => cands.push(Candidate { text: content.into(), source: "application-name", weight: 2.0 }),
                    "apple-mobile-web-app-title" => cands.push(Candidate { text: content.into(), source: "apple-mobile-web-app-title", weight: 2.0 }),
                    _ => {}
                }
            }
            "title" if title.is_none() => {
                title = Some(doc.children(n).iter().filter_map(|&c| doc.text(c)).collect::<String>());
            }
            "script" => {
                if doc.attr(n, "type").is_some_and(|t| t.trim().eq_ignore_ascii_case("application/ld+json")) {
                    let body: String = doc.children(n).iter().filter_map(|&c| doc.text(c)).collect();
                    if let Ok(v) = serde_json::from_str::<Value>(body.trim()) {
                        let mut objs = vec![];
                        ld_objects(&v, &mut objs, 0);
                        for o in objs {
                            let types = types_of(o);
                            if types.iter().any(|t| is_org_type(t)) {
                                if let Some(nm) = text_of(o.get("name")) {
                                    cands.push(Candidate { text: nm, source: "json-ld", weight: 3.0 });
                                }
                                let addr = o.get("address");
                                let addr = match addr {
                                    Some(Value::Array(a)) => a.first(),
                                    other => other,
                                };
                                if let Some(Value::Object(a)) = addr {
                                    facts.city = facts.city.take().or_else(|| text_of(a.get("addressLocality")));
                                    facts.state = facts.state.take().or_else(|| text_of(a.get("addressRegion")));
                                    facts.country = facts.country.take().or_else(|| text_of(a.get("addressCountry")));
                                }
                                facts.founded = facts.founded.take().or_else(|| text_of(o.get("foundingDate")).and_then(|d| d.get(..4).filter(|y| y.chars().all(|c| c.is_ascii_digit())).map(str::to_string)));
                                facts.employees = facts.employees.take().or_else(|| text_of(o.get("numberOfEmployees")).filter(|e| e.chars().any(|c| c.is_ascii_digit())));
                                facts.industry = facts.industry.take().or_else(|| text_of(o.get("industry")));
                                facts.linkedin_url = facts.linkedin_url.take().or_else(|| linkedin_company(o.get("sameAs")));
                                facts.phone = facts.phone.take().or_else(|| text_of(o.get("telephone")));
                            } else if types.iter().any(|t| t.ends_with("WebSite")) {
                                if let Some(nm) = text_of(o.get("name")) {
                                    cands.push(Candidate { text: nm, source: "json-ld website", weight: 2.0 });
                                }
                            }
                        }
                    }
                }
                continue;
            }
            "style" | "noscript" | "template" => continue,
            "img" => {
                let marks = ["class", "id", "src", "alt"].iter().filter_map(|a| doc.attr(n, a)).collect::<Vec<_>>().join(" ").to_lowercase();
                if marks.contains("logo") {
                    if let Some(alt) = doc.attr(n, "alt") {
                        static LOGO: OnceLock<Regex> = OnceLock::new();
                        let alt = re(&LOGO, r"(?i)\s*[-|–]?\s*\b(logo|logotype|home)\b\s*").replace_all(alt, " ");
                        cands.push(Candidate { text: alt.into_owned(), source: "logo", weight: 1.5 });
                    }
                }
            }
            _ => {}
        }
        for &c in doc.children(n).iter().rev() {
            stack.push((c, hidden || name == "head"));
        }
    }
    if let Some(t) = title {
        static SEP: OnceLock<Regex> = OnceLock::new();
        let parts: Vec<String> = re(&SEP, r"\s*[|–—·•»]\s*|\s+-\s+|:\s+").split(&collapse(&t)).filter_map(clean_candidate).collect();
        let close: Vec<&String> = parts.iter().filter(|p| closeness(p, domain) >= 0.5 || from_domainish(p, domain).flatten().is_some()).collect();
        if !close.is_empty() {
            close.into_iter().for_each(|p| cands.push(Candidate { text: p.clone(), source: "title", weight: 1.5 }));
        } else if let Some(first) = parts.first() {
            cands.push(Candidate { text: first.clone(), source: "title", weight: 1.0 });
            if parts.len() > 1 {
                cands.push(Candidate { text: parts[parts.len() - 1].clone(), source: "title", weight: 1.0 });
            }
        }
    }
    static COPY: OnceLock<Regex> = OnceLock::new();
    let copy = re(
        &COPY,
        r"(?i)(?:©|\(c\)|copyright)(?:\s*©)?\s*(?:\d{4}(?:\s*[-–]\s*\d{2,4})?\s*,?\s*)?([\p{L}\p{N}][\p{L}\p{N}&'’ .-]{1,58}?)\s*(?:\d{4}\b|\.\s|\.$|,|\||all rights|-\s|–|$)",
    );
    for t in copyright_texts.iter().take(5) {
        if let Some(m) = copy.captures(t).and_then(|c| c.get(1)) {
            cands.push(Candidate { text: m.as_str().trim_end_matches('.').to_string(), source: "copyright", weight: 1.0 });
        }
    }
    facts.name = pick_name(&cands, domain);
    facts.country = facts.country.map(|c| if c.len() == 2 { c.to_uppercase() } else { c });
    facts
}

/// Groups candidates by key, scores agreement plus closeness, and picks the best group's name in the brand's casing.
fn pick_name(cands: &[Candidate], domain: &str) -> Option<NamePick> {
    struct Group {
        forms: Vec<(String, f64, &'static str)>,
        sources: Vec<&'static str>,
        weight: f64,
    }
    let label = domain_label(domain);
    let mut groups: Vec<(String, Group)> = vec![];
    for c in cands {
        let Some(mut text) = clean_candidate(&c.text) else { continue };
        let mut weight = c.weight;
        match from_domainish(&text, domain) {
            Some(Some(cased)) => {
                text = cased;
                weight /= 2.0;
            }
            Some(None) => continue,
            None => {}
        }
        let key = name_key(&text);
        if key.is_empty() {
            continue;
        }
        // A lowercase name that's only the domain's letters ("upmerch") agrees but can't show the name.
        let displayable = !(text == text.to_lowercase() && alnum(&text) == alnum(&label));
        let g = match groups.iter_mut().find(|(k, _)| *k == key) {
            Some((_, g)) => g,
            None => {
                groups.push((key.clone(), Group { forms: vec![], sources: vec![], weight: 0.0 }));
                &mut groups.last_mut().unwrap().1
            }
        };
        if displayable {
            g.forms.push((text, weight, c.source));
        }
        if !g.sources.contains(&c.source) {
            g.sources.push(c.source);
            g.weight += weight;
        }
    }
    let structured = ["og:site_name", "json-ld", "application-name", "apple-mobile-web-app-title", "json-ld website"];
    let mut best: Option<(f64, NamePick)> = None;
    for (_, g) in &groups {
        let Some(form) = g.forms.iter().max_by(|a, b| {
            let cased = |s: &str| s != s.to_lowercase() && s != s.to_uppercase();
            (cased(&a.0), a.1, std::cmp::Reverse(a.0.len())).partial_cmp(&(cased(&b.0), b.1, std::cmp::Reverse(b.0.len()))).unwrap_or(std::cmp::Ordering::Equal)
        }) else {
            continue;
        };
        let close = closeness(&form.0, domain);
        let agree = g.sources.len();
        let has_structured = g.sources.iter().any(|s| structured.contains(s));
        if close < 0.5 && agree < 2 && !has_structured {
            continue;
        }
        let score = g.weight + close * 3.0;
        let confidence = (0.5 + 0.1 * (agree.saturating_sub(1).min(3)) as f64 + if close >= 1.0 { 0.3 } else if close >= 0.6 { 0.15 } else { 0.0 }
            - if close < 0.5 && agree < 2 { 0.1 } else { 0.0 })
        .min(0.95);
        let pick = NamePick { name: form.0.clone(), confidence: (confidence * 100.0).round() / 100.0, sources: g.sources.iter().map(|s| s.to_string()).collect(), guess: false };
        if best.as_ref().is_none_or(|(s, _)| score > *s) {
            best = Some((score, pick));
        }
    }
    best.map(|(_, p)| p)
}

/// A guess from the domain alone, when its label splits on hyphens: "acme-tools.com" → "Acme Tools". None otherwise.
pub fn split_guess(domain: &str) -> Option<String> {
    let label = domain_label(domain);
    let words: Vec<&str> = label.split('-').filter(|w| !w.is_empty()).collect();
    if words.len() < 2 || words.iter().any(|w| w.chars().all(|c| c.is_ascii_digit())) {
        return None;
    }
    Some(words.iter().map(|w| w.chars().enumerate().map(|(i, c)| if i == 0 { c.to_ascii_uppercase() } else { c }).collect::<String>()).collect::<Vec<_>>().join(" "))
}

/// A recased domain is only the domain's own letters in another case (spaces allowed), with some capital: never a
/// different name.
pub fn valid_casing(guess: &str, domain: &str) -> bool {
    let g = guess.trim();
    !g.is_empty() && g.chars().count() <= 60 && g.chars().all(|c| c.is_alphanumeric() || c == ' ' || c == '-') && alnum(g) == alnum(&domain_label(domain)) && g != g.to_lowercase()
}

// ------------------------------------------------------------------------------------------------ the request

/// What asking a domain's home page gave.
#[derive(Clone, Debug, PartialEq)]
pub enum Fetched {
    Page(String),
    /// Down, an error page, a bot wall, or it sent us to another site.
    Unreachable(String),
    /// robots.txt asks bots to stay away from the home page.
    Robots,
    /// An address climbOS never reads (private, invalid).
    Blocked,
}

/// One polite look at https://<domain>/: robots.txt first, 8 s per request, at most 1.5 MB, redirects only within the
/// site.
pub async fn fetch_home(http: &dyn Http, domain: &str) -> Fetched {
    let Ok(start) = check_public_url(&format!("https://{domain}/")) else { return Fetched::Blocked };
    let robots = match load_robots(http, &start.origin().ascii_serialization(), TIMEOUT_MS).await {
        Ok(r) => r,
        Err(_) => return Fetched::Blocked,
    };
    if !robots.is_allowed(start.as_str()) {
        return match robots.unavailable() {
            Some(why) => Fetched::Unreachable(why.into()),
            None => Fetched::Robots,
        };
    }
    match safe_fetch(http, start.as_str(), &SafeOpts { timeout_ms: TIMEOUT_MS, max_bytes: MAX_PAGE_BYTES, ..Default::default() }).await {
        Ok(r) => {
            let moved = Url::parse(&r.url).map(|u| !same_site(&u, &start)).unwrap_or(true);
            if moved {
                Fetched::Unreachable("moved".into())
            } else if r.status >= 400 || !is_html(&r.headers, &r.body) || looks_like_bot_wall(r.status, &r.body) {
                Fetched::Unreachable(if r.status >= 500 && r.status != 503 { "down".into() } else { "blocked".into() })
            } else {
                Fetched::Page(r.body)
            }
        }
        Err(FetchError::Blocked(_)) => Fetched::Blocked,
        Err(FetchError::Failed(_)) => Fetched::Unreachable("down".into()),
    }
}

// ------------------------------------------------------------------------------------------------ deps

/// The home page of a domain (the app: fetch_home on the app's client).
pub type HomeFetch = Arc<dyn Fn(&str) -> Fetched + Send + Sync>;
/// The local language model's casing of a domain's letters ("upmerch" → "UpMerch"), or None.
pub type Caser = Arc<dyn Fn(&str) -> Option<String> + Send + Sync>;

#[derive(Clone)]
pub struct NameDeps {
    pub fetch: HomeFetch,
    pub caser: Option<Caser>,
    pub now: Arc<dyn Fn() -> i64 + Send + Sync>,
    /// The gap between two domains in one pass (polite to shared hosts).
    pub gap: Duration,
}

impl NameDeps {
    /// Deps that never leave this Mac: every site "down", no model (tests, and when nothing is set).
    pub fn offline() -> NameDeps {
        NameDeps { fetch: Arc::new(|_| Fetched::Unreachable("offline".into())), caser: None, now: Arc::new(|| chrono::Utc::now().timestamp_millis()), gap: Duration::ZERO }
    }
}

type DepsHook = Arc<dyn Fn() -> NameDeps + Send + Sync>;
static DEPS: Mutex<Option<DepsHook>> = Mutex::new(None);

/// Replaces the deps every caller gets (the app sets its own in wiring; tests set fakes). None: the default.
pub fn set_name_deps(f: Option<DepsHook>) {
    *DEPS.lock().unwrap_or_else(|e| e.into_inner()) = f;
}

/// The deps now: what was set, else offline (tests never reach the network by default).
pub fn name_deps() -> NameDeps {
    let hook = DEPS.lock().unwrap_or_else(|e| e.into_inner()).clone();
    hook.map(|f| f()).unwrap_or_else(NameDeps::offline)
}

/// The deps when someone set them (the app does at open), else None.
pub fn name_deps_if_set() -> Option<NameDeps> {
    let hook = DEPS.lock().unwrap_or_else(|e| e.into_inner()).clone();
    hook.map(|f| f())
}

/// The app's deps: the shared HTTP client and, while local models aren't paused, the language model the duplicate
/// check uses (only to recase the domain's own letters, checked by valid_casing).
pub fn app_deps() -> NameDeps {
    let fetch: HomeFetch = Arc::new(|domain: &str| {
        let http = crate::tasks::http::app_client();
        tauri::async_runtime::block_on(fetch_home(&*http, domain))
    });
    let caser: Caser = Arc::new(|label: &str| {
        let llm = super::dup_ai::active().pairs?;
        let p = super::dup_ai::provider()?;
        let schema = json!({ "type": "object", "properties": { "name": { "type": "string" } }, "required": ["name"] });
        let prompt = format!(
            "A company's website address is \"{label}\". Write the company's name the way the company itself would write it, using exactly these letters in this order and nothing else (you may change capitals and add spaces). If you can't tell, repeat it in lowercase.\nLetters: {label}"
        );
        let out = p.models.generate_json(&llm, &prompt, &schema, "You only recase words. Answer with JSON.", 40).ok()??;
        out.get("name").and_then(Value::as_str).map(str::to_string)
    });
    NameDeps { fetch, caser: Some(caser), now: Arc::new(|| chrono::Utc::now().timestamp_millis()), gap: Duration::from_secs(2) }
}

// ------------------------------------------------------------------------------------------------ storage

const NAMES_SQL: &str = "
create table if not exists climbos_local.directory_company_sites (
  domain text primary key,
  checked_at timestamptz not null default now(),
  outcome text not null,
  name text,
  confidence real,
  detail jsonb
);
grant select, insert, update, delete on climbos_local.directory_company_sites to service_role;";

/// One domain's last look on this Mac.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Checked {
    pub outcome: String,
    pub at_ms: i64,
    pub name: Option<String>,
}

/// The last look at each of these domains on this Mac.
pub fn checked(model: &DirectoryModel, domains: &[String]) -> Result<HashMap<String, Checked>, String> {
    if domains.is_empty() {
        return Ok(HashMap::new());
    }
    let rows = model
        .pg
        .query(
            "select domain, outcome, name, (extract(epoch from checked_at) * 1000)::bigint as at from climbos_local.directory_company_sites where domain = any($1::text[])",
            &[json!(domains)],
        )
        .map_err(|e| e.message)?;
    Ok(rows
        .into_iter()
        .filter_map(|r| {
            let at = r.get("at").and_then(|v| v.as_i64().or_else(|| v.as_str().and_then(|s| s.parse().ok()))).unwrap_or(0);
            Some((opt_str(r.get("domain"))?, Checked { outcome: opt_str(r.get("outcome")).unwrap_or_default(), at_ms: at, name: opt_str(r.get("name")) }))
        })
        .collect())
}

fn fresh(c: &Checked, now: i64) -> bool {
    let days = if matches!(c.outcome.as_str(), "unreachable" | "blocked") { RETRY_DAYS } else { FRESH_DAYS };
    now - c.at_ms < days * DAY_MS
}

/// A Directory company's name, its token's source and confidence, and whether the company exists.
#[derive(Clone, Debug, Default)]
struct Known {
    exists: bool,
    name: Option<String>,
    source: Option<String>,
    confidence: f64,
    filled: HashSet<String>,
}

fn known(model: &DirectoryModel, domains: &[String]) -> Result<HashMap<String, Known>, String> {
    if domains.is_empty() {
        return Ok(HashMap::new());
    }
    let c = model.connect()?;
    let keys = domains.iter().map(|d| lit(&format!("d:{d}"))).collect::<Vec<_>>().join(", ");
    let rows = c.rows(
        &format!(
            "select key, name, prov.name as tok, city is not null as has_city, country is not null as has_country, founded is not null as has_founded,
               employees is not null as has_employees, industry is not null as has_industry, linkedin_url is not null as has_linkedin_url, phone is not null as has_phone
             from {} where key in ({keys})",
            model.companies.sql()
        ),
        &[],
    )?;
    let mut out = HashMap::new();
    for r in rows {
        let Some(d) = opt_str(r.get("key")).and_then(|k| k.strip_prefix("d:").map(str::to_string)) else { continue };
        let tok = parse_token(opt_str(r.get("tok")).as_deref());
        let filled = ["city", "country", "founded", "employees", "industry", "linkedin_url", "phone"]
            .iter()
            .filter(|f| r.get(&format!("has_{f}")) == Some(&json!(true)))
            .map(|f| f.to_string())
            .collect();
        out.insert(d, Known { exists: true, name: opt_str(r.get("name")), source: tok.as_ref().map(|t| t.source.clone()), confidence: tok.map(|t| t.confidence).unwrap_or(1.0), filled });
    }
    Ok(out)
}

fn has_real_name(k: Option<&Known>, domain: &str) -> bool {
    k.is_some_and(|k| k.name.as_deref().is_some_and(|n| !n.trim().is_empty() && !weak_company_name(Some(n), Some(domain))) && k.source.as_deref() != Some(GUESS_SOURCE))
}

/// The Directory's name for workspace companies: never a guess, and a website's only when it's fairly sure.
fn workspace_name(k: &Known) -> Option<String> {
    k.name.clone().filter(|_| match k.source.as_deref() {
        Some(GUESS_SOURCE) => false,
        Some(SITE_SOURCE) => k.confidence >= WORKSPACE_MIN,
        _ => true,
    })
}

/// Workspace companies with this domain whose name is still the domain (or empty) take `name`. Returns how many.
pub fn update_workspace_companies(pg: &super::pg::Pg, domain: &str, name: &str) -> Result<u64, String> {
    let rows = pg.query("select id, name from public.companies where lower(domain) = $1", &[json!(domain)]).map_err(|e| e.message)?;
    let ids: Vec<String> = rows
        .into_iter()
        .filter(|r| {
            let n = opt_str(r.get("name"));
            n.as_deref().is_none_or(|n| n.trim().is_empty() || weak_company_name(Some(n), Some(domain))) && n.as_deref() != Some(name)
        })
        .filter_map(|r| opt_str(r.get("id")))
        .collect();
    if ids.is_empty() {
        return Ok(0);
    }
    pg.execute("update public.companies set name = left($2, 200), updated_at = now() where id = any($1::uuid[])", &[json!(ids), json!(name)]).map_err(|e| e.message)
}

// ------------------------------------------------------------------------------------------------ the run

/// What one domain came to.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct DomainResult {
    pub domain: String,
    /// "found", "guess", "nothing", "unreachable", "robots", "blocked", "fresh" (looked at recently), "has_name",
    /// "mail_host" (webmail or an internet provider: never a company).
    pub outcome: String,
    pub name: Option<String>,
    pub confidence: Option<f64>,
    pub sources: Vec<String>,
    /// Workspace companies whose name changed.
    pub workspace: u64,
}

impl DomainResult {
    fn new(domain: &str, outcome: &str) -> DomainResult {
        DomainResult { domain: domain.into(), outcome: outcome.into(), name: None, confidence: None, sources: vec![], workspace: 0 }
    }

    /// The person-facing sentence ("Company name found: UpMerch").
    pub fn sentence(&self) -> String {
        let d = &self.domain;
        match self.outcome.as_str() {
            "found" => format!("Company name found: {}", self.name.as_deref().unwrap_or("")),
            "guess" => format!("Company name guessed from the domain: {} (low confidence)", self.name.as_deref().unwrap_or("")),
            "nothing" => format!("{d}'s website doesn't give a company name"),
            "unreachable" => format!("{d}'s website didn't answer; tried again in a week"),
            "robots" => format!("{d}'s website asks bots not to read it"),
            "blocked" => format!("{d} can't be read"),
            "fresh" => match &self.name {
                Some(n) => format!("Company name {n} (website read recently)"),
                None => format!("{d}'s website was read recently: no name"),
            },
            "has_name" => format!("Company name already known: {}", self.name.as_deref().unwrap_or("")),
            "mail_host" => format!("{d} is an email provider, not a company"),
            _ => String::new(),
        }
    }

    pub fn changed(&self) -> bool {
        matches!(self.outcome.as_str(), "found" | "guess")
    }
}

#[derive(Clone, Default)]
pub struct FindOpts {
    /// Look again even when this Mac looked recently (the person pressed "Find company name").
    pub force: bool,
    pub made_by: Option<String>,
    pub workspace_id: Option<String>,
    /// Checked between domains: Some(why) stops the run (the background gate).
    pub stop: Option<Arc<dyn Fn() -> Option<String> + Send + Sync>>,
}

/// Finds names for these company domains: skips webmail, companies that already have a real name and domains looked
/// at recently (unless forced), reads each home page once, writes company change rows, folds them in and updates
/// workspace companies whose name is still the domain. In the order given.
pub fn find_names(model: &DirectoryModel, deps: &NameDeps, domains: &[String], o: &FindOpts) -> Result<Vec<DomainResult>, String> {
    let free: HashSet<String> = model.free_mail().into_iter().collect();
    let mut seen = HashSet::new();
    let list: Vec<String> = domains.iter().filter_map(|d| clean_domain(d)).filter(|d| seen.insert(d.clone())).collect();
    let know = known(model, &list)?;
    let looked = checked(model, &list)?;
    let mut out = vec![];
    let mut changes: Vec<ChangeInput> = vec![];
    let mut first = true;
    for d in &list {
        if is_mail_host(d) || free.contains(d) {
            out.push(DomainResult::new(d, "mail_host"));
            continue;
        }
        if has_real_name(know.get(d), d) {
            // Nothing to read: the Directory's name still goes to workspace companies named by the domain.
            let name = know.get(d).and_then(workspace_name);
            let workspace = match &name {
                Some(n) => update_workspace_companies(&model.pg, d, n)?,
                None => 0,
            };
            out.push(DomainResult { name: know.get(d).and_then(|k| k.name.clone()), workspace, ..DomainResult::new(d, "has_name") });
            continue;
        }
        if let Some(c) = looked.get(d).filter(|c| !o.force && fresh(c, (deps.now)())) {
            out.push(DomainResult { name: c.name.clone(), ..DomainResult::new(d, "fresh") });
            continue;
        }
        if let Some(why) = o.stop.as_ref().and_then(|s| s()) {
            return Err(why);
        }
        if !first && !deps.gap.is_zero() {
            std::thread::sleep(deps.gap);
        }
        first = false;
        let page = (deps.fetch)(d);
        let (mut r, facts) = match &page {
            Fetched::Page(html) => {
                let facts = read_home(html, d);
                (DomainResult::new(d, if facts.name.is_some() { "found" } else { "nothing" }), Some(facts))
            }
            Fetched::Unreachable(_) => (DomainResult::new(d, "unreachable"), None),
            Fetched::Robots => (DomainResult::new(d, "robots"), None),
            Fetched::Blocked => (DomainResult::new(d, "blocked"), None),
        };
        let mut pick = facts.as_ref().and_then(|f| f.name.clone());
        if pick.is_none() && r.outcome != "blocked" {
            // Nothing usable from the page: a guess only when the domain splits or the model recases its own letters.
            let guess = split_guess(d).or_else(|| deps.caser.as_ref().and_then(|c| c(&domain_label(d))).filter(|g| valid_casing(g, d)));
            if let Some(g) = guess {
                pick = Some(NamePick { name: collapse(&g), confidence: 0.3, sources: vec!["guess".into()], guess: true });
            }
        }
        // A site that didn't answer is tried again in a week, even when the domain gave a guess meanwhile.
        let cache_outcome = r.outcome.clone();
        if let Some(p) = &pick {
            if p.guess {
                r.outcome = "guess".into();
            }
            r.name = Some(p.name.clone());
            r.confidence = Some(p.confidence);
            r.sources = p.sources.clone();
        }
        let k = know.get(d);
        model
            .pg
            .execute(
                "insert into climbos_local.directory_company_sites (domain, checked_at, outcome, name, confidence, detail) values ($1, now(), $2, $3, $4, $5::jsonb)
                 on conflict (domain) do update set checked_at = excluded.checked_at, outcome = excluded.outcome, name = excluded.name, confidence = excluded.confidence, detail = excluded.detail",
                &[json!(d), json!(cache_outcome), json!(r.name), json!(r.confidence), json!(json!({ "sources": r.sources, "guess": pick.as_ref().map(|p| p.guess) }).to_string())],
            )
            .map_err(|e| e.message)?;
        // Change rows only for companies the Directory has (a workspace-only domain just gets its workspace name).
        if k.is_some_and(|k| k.exists) {
            let base = ChangeInput { record_type: Some("company".into()), record_key: format!("d:{d}"), kind: "finding".into(), made_by: o.made_by.clone(), workspace_id: o.workspace_id.clone(), ..Default::default() };
            if let Some(p) = &pick {
                // A guess never replaces another guess's or any real name (has_real_name already skipped real ones).
                let same_guess = p.guess && k.and_then(|k| k.name.as_deref()) == Some(p.name.as_str());
                if !same_guess {
                    changes.push(ChangeInput {
                        field: Some("name".into()),
                        value: Some(p.name.clone()),
                        source: if p.guess { GUESS_SOURCE.into() } else { SITE_SOURCE.into() },
                        confidence: Some(p.confidence),
                        detail: Some(json!({ "domain": d, "sources": p.sources, "guess": p.guess })),
                        ..base.clone()
                    });
                }
            }
            if let Some(f) = &facts {
                let filled = k.map(|k| k.filled.clone()).unwrap_or_default();
                for (field, v) in [("city", &f.city), ("state", &f.state), ("country", &f.country), ("founded", &f.founded), ("employees", &f.employees), ("industry", &f.industry), ("linkedin_url", &f.linkedin_url), ("phone", &f.phone)] {
                    if let Some(v) = v.as_ref().filter(|v| !v.trim().is_empty() && v.chars().count() <= 200) {
                        if !filled.contains(field) {
                            changes.push(ChangeInput { field: Some(field.into()), value: Some(v.trim().to_string()), source: SITE_SOURCE.into(), confidence: Some(0.6), detail: Some(json!({ "domain": d })), ..base.clone() });
                        }
                    }
                }
            }
        }
        out.push(r);
    }
    let mut applied = true;
    if !changes.is_empty() {
        model.add_changes(&changes)?;
        applied = model.apply_pending_now(None)?.is_some();
    }
    // Workspace companies: the merged name when it was folded in (an edit or a dataset's real name wins), else the
    // website's own unless someone typed one for the company.
    let after = if applied { known(model, &out.iter().filter(|r| r.changed()).map(|r| r.domain.clone()).collect::<Vec<_>>())? } else { HashMap::new() };
    for r in out.iter_mut().filter(|r| r.outcome == "found" && r.confidence.unwrap_or(0.0) >= WORKSPACE_MIN) {
        let name = match after.get(&r.domain) {
            Some(k) => workspace_name(k),
            _ if !applied => {
                let typed = model
                    .pg
                    .query("select 1 from public.directory_changes where record_type = 'company' and record_key = $1 and field = 'name' and kind = 'edit' limit 1", &[json!(format!("d:{}", r.domain))])
                    .map_err(|e| e.message)?;
                if typed.is_empty() { r.name.clone() } else { None }
            }
            // Not in the Directory: the website's name.
            _ => r.name.clone(),
        };
        if let Some(n) = name.filter(|n| !weak_company_name(Some(n), Some(&r.domain))) {
            r.workspace = update_workspace_companies(&model.pg, &r.domain, &n)?;
        }
    }
    Ok(out)
}

/// Company domains among these people whose company has no real name yet (in the order the people come).
pub fn weak_domains(model: &DirectoryModel, people: &[(Option<String>, Option<String>)]) -> Result<Vec<String>, String> {
    let mut seen = HashSet::new();
    let doms: Vec<(String, Option<String>)> = people
        .iter()
        .filter_map(|(name, d)| Some((clean_domain(d.as_deref()?)?, name.clone())))
        .filter(|(d, _)| seen.insert(d.clone()))
        .collect();
    let know = known(model, &doms.iter().map(|(d, _)| d.clone()).collect::<Vec<_>>())?;
    Ok(doms
        .into_iter()
        .filter(|(d, name)| {
            let k = know.get(d);
            !is_mail_host(d) && !has_real_name(k, d) && (k.is_some_and(|k| k.exists) || name.as_deref().is_none_or(|n| weak_company_name(Some(n), Some(d))))
        })
        .map(|(d, _)| d)
        .collect())
}

// ------------------------------------------------------------------------------------------------ the background pass

/// One background pass: up to `max` domains whose company name is still the domain (Directory companies first, then
/// workspace companies), skipping any looked at recently. Starts only when `gate` says the Mac may do background work
/// and stops at the first domain it says no. Returns the domains looked at.
pub fn background_pass(model: &DirectoryModel, deps: &NameDeps, gate: Arc<dyn Fn() -> Option<String> + Send + Sync>, max: usize) -> Result<usize, String> {
    if gate().is_some() || max == 0 {
        return Ok(0);
    }
    let mut cands: Vec<String> = vec![];
    if model.store.manifest().people.is_some() {
        let c = model.connect()?;
        let rows = c.rows(
            &format!("select domain from {} where domain is not null and (name is null or weak_co_name(name, domain)) and not mail_host_domain(domain) order by people desc, domain limit ?", model.companies.sql()),
            &[Param::Int((max * 20) as i64)],
        )?;
        cands.extend(rows.into_iter().filter_map(|r| opt_str(r.get("domain"))));
    }
    let ws = model.pg.query("select distinct lower(domain) as domain, name from public.companies where domain is not null limit 5000", &[]).map_err(|e| e.message)?;
    cands.extend(ws.into_iter().filter(|r| opt_str(r.get("name")).as_deref().is_none_or(|n| weak_company_name(Some(n), opt_str(r.get("domain")).as_deref()))).filter_map(|r| opt_str(r.get("domain"))));
    let mut seen = HashSet::new();
    let cands: Vec<String> = cands.into_iter().filter_map(|d| clean_domain(&d)).filter(|d| seen.insert(d.clone())).collect();
    let looked = checked(model, &cands)?;
    let now = (deps.now)();
    let todo: Vec<String> = cands.into_iter().filter(|d| looked.get(d).is_none_or(|c| !fresh(c, now))).take(max).collect();
    if todo.is_empty() {
        return Ok(0);
    }
    let n = todo.len();
    let o = FindOpts { stop: Some(gate), ..Default::default() };
    match find_names(model, deps, &todo, &o) {
        Ok(_) => Ok(n),
        // The gate closed part-way: what was done is saved.
        Err(e) if e.starts_with("Waits") || e.starts_with("Paused") => Ok(0),
        Err(e) => Err(e),
    }
}

/// The background gate: compute.status's answer (the idle rule: idle, plugged in, cool, not paused). The modes
/// behind it belong to the compute monitor; this only asks it.
pub fn app_gate() -> Option<String> {
    // Settings › This Mac › Background work: Paused stops the pass even when the Mac is idle.
    if crate::bgwork::mode() == crate::bgwork::Mode::Paused {
        return Some("Paused by you".into());
    }
    match crate::compute::handle("compute.status", &json!({})) {
        Ok(s) if s.get("may_work") == Some(&json!(true)) => None,
        Ok(_) => Some("Waits until the Mac may do background work".into()),
        Err(_) => Some("Waits for the idle monitor".into()),
    }
}

/// Starts the background pass for the app's Directory: every 10 minutes, 20 domains at most, only through app_gate.
pub fn install(dir: &Arc<LocalDirectory>) {
    let w = Arc::downgrade(dir);
    let _ = std::thread::Builder::new().name("climbos-company-names".into()).spawn(move || {
        std::thread::sleep(Duration::from_secs(300));
        loop {
            let Some(d) = w.upgrade() else { return };
            if let Err(e) = background_pass(&d.model, &name_deps(), Arc::new(app_gate), 20) {
                (d.log)("warn", "company names: background pass failed", &json!({ "error": e }));
            }
            drop(d);
            std::thread::sleep(Duration::from_secs(600));
        }
    });
}

/// After Add to my leads: names for the added people's companies (25 at most; the background pass does the rest), on
/// a thread of its own so the add doesn't wait, one run at a time.
pub fn after_add(model: Arc<DirectoryModel>, log: super::merged::ModelLog, people: Vec<(Option<String>, Option<String>)>, made_by: Option<String>, ws: Option<String>) {
    static ONE_AT_A_TIME: Mutex<()> = Mutex::new(());
    // Without deps set (a test that didn't ask for names) there's nothing to read with.
    if DEPS.lock().unwrap_or_else(|e| e.into_inner()).is_none() {
        return;
    }
    let _ = std::thread::Builder::new().name("climbos-company-names-add".into()).spawn(move || {
        let _one = ONE_AT_A_TIME.lock().unwrap_or_else(|e| e.into_inner());
        let run = || -> Result<(), String> {
            let doms: Vec<String> = weak_domains(&model, &people)?.into_iter().take(25).collect();
            if !doms.is_empty() {
                find_names(&model, &name_deps(), &doms, &FindOpts { made_by, workspace_id: ws, ..Default::default() })?;
            }
            Ok(())
        };
        if let Err(e) = run() {
            log("warn", "company names: after add failed", &json!({ "error": e }));
        }
    });
}

// ------------------------------------------------------------------------------------------------ the RPC

/// climbos_directory_company_name { ws, domain, quiet? }: "Find company name" (quiet: "Find everyone at", which doesn't
/// read again what was read recently). Editors only; returns the domain's result and its sentence.
pub fn company_name_rpc(dir: &Arc<LocalDirectory>, a: &Value, caller: &Caller) -> RpcResult {
    let ws = require_member(&dir.pg, caller, a.get("ws"))?;
    if !can_edit(&dir.pg, caller, &ws)? {
        return Err(RpcError::forbidden("Viewers can't change the Directory. Ask an owner or editor."));
    }
    let domain = str_arg(a.get("domain"), 300).and_then(|d| clean_domain(&d)).ok_or_else(|| RpcError::bad("Choose a company with a website."))?;
    let quiet = a.get("quiet") == Some(&json!(true));
    let o = FindOpts { force: !quiet, made_by: caller.sub().map(str::to_string), workspace_id: Some(ws), stop: None };
    let r = find_names(&dir.model, &name_deps(), std::slice::from_ref(&domain), &o)?;
    let r = r.into_iter().next().unwrap_or_else(|| DomainResult::new(&domain, "blocked"));
    let mut v = serde_json::to_value(&r).unwrap_or(Value::Null);
    v["message"] = json!(r.sentence());
    v["guess"] = json!(r.outcome == "guess");
    Ok(v)
}

pub fn register(r: &mut Router) {
    static ONCE: std::sync::Once = std::sync::Once::new();
    ONCE.call_once(|| super::local::add_local_sql(NAMES_SQL));
    route(r, "climbos_directory_company_name", company_name_rpc);
}

#[cfg(test)]
#[path = "company_names_tests.rs"]
mod tests;
