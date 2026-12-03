//! A website for a company saved without one (packages/leads/src/website-fallback.ts websiteFromKnownPlaces: its
//! email domain, its people's, its OpenStreetMap tag, the Directory, Wikidata) and by one web search
//! (web-discovery.ts findCompanyWebsite), plus web discovery for lead search (discoverCompaniesOnWeb).

use std::sync::OnceLock;

use serde_json::{json, Value};

use super::common::{component, fetch_trusted};
use super::registry::{name_similarity, WIKIDATA_SPARQL};
use super::{DirectoryDomainFn, SourceCtx, WebSearchFn};
use crate::tasks::intel::filings::{domain_matches_name, us_state_code};
use crate::tasks::intel::{js_regex, len16, trim};
use crate::tasks::site_rules::company_domain_from_email;

const NOT_A_COMPANY_LIST: &[&str] = &[
    r"linkedin\.com", r"facebook\.com", r"instagram\.com", r"twitter\.com", r"x\.com", r"youtube\.com", r"tiktok\.com", r"pinterest\.com", r"reddit\.com", r"quora\.com", r"medium\.com", r"wikipedia\.org", r"wikidata\.org",
    r"yelp\.[a-z.]+", r"tripadvisor\.[a-z.]+", r"yellowpages\.[a-z.]+", r"yell\.com", r"bbb\.org", r"angi\.com", r"angieslist\.com", r"thumbtack\.com", r"houzz\.[a-z.]+", r"nextdoor\.com", r"foursquare\.com", r"mapquest\.com",
    r"manta\.com", r"chamberofcommerce\.com", r"trustpilot\.com", r"glassdoor\.[a-z.]+", r"indeed\.[a-z.]+", r"ziprecruiter\.com", r"monster\.com", r"builtin[a-z]*\.com", r"wellfound\.com", r"angel\.co", r"crunchbase\.com",
    r"pitchbook\.com", r"zoominfo\.com", r"apollo\.io", r"rocketreach\.co", r"dnb\.com", r"bloomberg\.com", r"clutch\.co", r"goodfirms\.co", r"designrush\.com", r"upcity\.com", r"sortlist\.[a-z.]+", r"g2\.com", r"capterra\.[a-z.]+",
    r"getapp\.com", r"softwareadvice\.com", r"trustradius\.com", r"producthunt\.com", r"expertise\.com", r"upwork\.com", r"fiverr\.com", r"freelancer\.com", r"amazon\.[a-z.]+", r"ebay\.[a-z.]+", r"etsy\.com", r"google\.[a-z.]+",
    r"apple\.com", r"forbes\.com", r"inc\.com", r"techcrunch\.com", r"businessinsider\.com", r"nytimes\.com", r"bbc\.co\.uk", r"theguardian\.com", r"github\.com", r"gitlab\.com", r"medium\.com", r"companieshouse\.gov\.uk",
    r"find-and-update\.company-information\.service\.gov\.uk", r"opencorporates\.com", r"sec\.gov",
];

fn not_a_company(domain: &str) -> bool {
    static R: OnceLock<regex::Regex> = OnceLock::new();
    R.get_or_init(|| {
        js_regex(&format!(r"(^|\.)({})$", NOT_A_COMPANY_LIST.join("|")), true)
    })
    .is_match(domain)
}

fn listicle(title: &str) -> bool {
    js_regex(r"^\s*(the\s+)?(\d+|top|best|list of|leading|a guide|how to|what is|why )\b|\b(top \d+|best \d+|companies in|firms in|agencies in|near me|reviews?)\b", true).is_match(title)
}

const NAME_WORDS: &[&str] = &[
    "logistics", "freight", "trucking", "transport", "transportation", "express", "delivery", "shipping", "couriers", "courier", "moving", "movers", "services", "service", "solutions", "group", "partners", "consulting", "consultants",
    "agency", "studio", "studios", "labs", "media", "digital", "marketing", "design", "software", "systems", "tech", "technologies", "dental", "dentistry", "clinic", "health", "care", "law", "legal", "plumbing", "roofing", "electric",
    "electrical", "construction", "builders", "realty", "homes", "capital", "financial", "insurance", "accounting", "landscaping", "cleaning", "auto", "motors", "warehouse", "warehousing", "supply", "distribution", "global",
    "international", "worldwide", "forwarding", "forwarders", "forwarder", "cargo", "carriers", "lines", "company", "plus", "ww",
];

fn name_words() -> Vec<&'static str> {
    NAME_WORDS.to_vec()
}

const MORE_GENERIC: &[&str] = &[
    "and", "of", "the", "a", "inc", "llc", "ltd", "co", "companies", "provider", "providers", "chain", "management", "full", "truckload", "3pl", "ltl", "ftl", "air", "ocean", "sea", "road", "rail", "local", "national", "professional",
    "commercial", "residential", "best",
];

fn generic(w: &str) -> bool {
    name_words().contains(&w) || MORE_GENERIC.contains(&w)
}

const UPPER_WORDS: [&str; 13] = ["cpa", "hvac", "llc", "usa", "us", "uk", "it", "ai", "seo", "pr", "ltl", "3pl", "ww"];

fn title_case(x: &str) -> String {
    x.split(|c: char| crate::tasks::outreach::js::is_space(c))
        .filter(|w| !w.is_empty())
        .map(|w| {
            if UPPER_WORDS.contains(&w.to_lowercase().as_str()) {
                w.to_uppercase()
            } else {
                let mut c = w.chars();
                match c.next() {
                    Some(f) => f.to_uppercase().collect::<String>() + c.as_str(),
                    None => String::new(),
                }
            }
        })
        .collect::<Vec<_>>()
        .join(" ")
}

/// `nameFromDomain(domain)`: "smithlogistics.com" -> "Smith Logistics".
pub fn name_from_domain(domain: &str) -> String {
    let no_www = js_regex(r"^www\.", true).replace(domain, "").into_owned();
    let root = no_www.split('.').next().unwrap_or(domain).to_lowercase();
    if root.contains(['-', '_']) {
        return title_case(&js_regex(r"[-_]+", false).replace_all(&root, " "));
    }
    let mut longest = name_words();
    longest.sort_by_key(|w| std::cmp::Reverse(w.len()));
    let mut tail: Vec<&str> = Vec::new();
    let mut head = root.clone();
    for _ in 0..3 {
        let Some(w) = longest.iter().find(|x| head.ends_with(*x) && head.len() >= x.len() + 2) else { break };
        tail.insert(0, w);
        head.truncate(head.len() - w.len());
    }
    let head_word = if !tail.is_empty() && head.len() <= 3 { head.to_uppercase() } else { head };
    title_case(&std::iter::once(head_word.as_str()).chain(tail.iter().copied()).collect::<Vec<_>>().join(" "))
}

const PLACE_FILLER: [&str; 12] = ["and", "the", "area", "areas", "metro", "greater", "city", "county", "usa", "us", "uk", "united"];

fn filler(w: &str) -> bool {
    PLACE_FILLER.contains(&w) || w == "states"
}

fn words_of(p: &str) -> Vec<String> {
    js_regex(r"[^a-z0-9]+", false).split(&p.to_lowercase()).filter(|w| !w.is_empty()).map(str::to_string).collect()
}

fn only_place(p: &str, place: &[String]) -> bool {
    let w = words_of(p);
    !w.is_empty() && w.iter().all(|x| place.contains(x) || filler(x) || us_state_code(x).is_some())
}

fn only_description(p: &str, place: &[String]) -> bool {
    let w = words_of(p);
    !w.is_empty() && w.iter().all(|x| generic(x) || place.contains(x) || filler(x))
}

fn without_trailing_place(name: &str, place: &[String]) -> String {
    let mut tokens: Vec<&str> = name.split(|c: char| crate::tasks::outreach::js::is_space(c)).collect();
    while tokens.len() > 1 {
        let last = tokens[tokens.len() - 1];
        let w: String = last.to_lowercase().chars().filter(|c| c.is_ascii_lowercase() || c.is_ascii_digit()).collect();
        let is_state = if w.chars().count() == 2 { tokens[tokens.len() - 2].ends_with(',') && us_state_code(&w).is_some() } else { us_state_code(&w).is_some() };
        if w.is_empty() || place.contains(&w) || is_state {
            tokens.pop();
        } else {
            break;
        }
    }
    js_regex(r"[\s,–—-]+$", false).replace(&tokens.join(" "), "").into_owned()
}

/// `companyNameFromTitle(title, domain, { place })`.
pub fn company_name_from_title(title: &str, domain: &str, place: Option<&str>) -> String {
    let place_words: Vec<String> = js_regex(r"[^a-z0-9]+", false).split(&place.unwrap_or("").to_lowercase()).filter(|w| w.len() > 1).map(str::to_string).collect();
    let strip = js_regex(r"^(home|welcome to|homepage)\s*[|:-]?\s*", true);
    let parts: Vec<String> = js_regex(r"\s+[|–—\-:·•]\s+|\s*[|–—·•]\s*", false).split(title).map(|p| trim(&strip.replace(p, "")).to_string()).filter(|p| !p.is_empty()).collect();
    let page_words = js_regex(r"^(home|homepage|home page|welcome|about|about us|contact|contact us|services|our services|official site|official website|website)$", true);
    let tagline = js_regex(r"\b(in|near|serving|across|throughout|for)\s+(the\s+)?[A-Z]?[a-z]+|\b(surrounding areas?|near me|best|top|leading|affordable|trusted|#1)\b", true);
    let mut best: Option<(String, f64)> = None;
    for (i, p) in parts.iter().enumerate() {
        let n = len16(p);
        if !(2..=80).contains(&n) || page_words.is_match(p) || only_place(p, &place_words) {
            continue;
        }
        let by_domain = domain_matches_name(Some(domain), p);
        if by_domain < 0.5 && only_description(p, &place_words) {
            continue;
        }
        let words = p.split(|c: char| crate::tasks::outreach::js::is_space(c)).filter(|w| !w.is_empty()).count();
        let mut score = 2.0 - i as f64 * 0.25;
        score += by_domain * 4.0;
        if tagline.is_match(p) {
            score -= 3.0;
        }
        if words > 6 {
            score -= 2.0;
        }
        if n > 45 {
            score -= 1.0;
        }
        if js_regex(r"[^A-Za-z0-9]+", false).split(p).any(|w| place_words.contains(&w.to_lowercase())) {
            score -= 1.0;
        }
        let name = without_trailing_place(p, &place_words);
        if best.as_ref().is_none_or(|(_, s)| score > *s) {
            best = Some((name, score));
        }
    }
    match best {
        Some((name, score)) if score > 0.5 => name,
        _ => name_from_domain(domain),
    }
}

/// osm.ts `domainFromUrl(url)`.
pub fn domain_from_url(url: Option<&str>) -> Option<String> {
    let u = url.filter(|u| !u.is_empty())?;
    let with = if js_regex(r"^https?://", true).is_match(u) { u.to_string() } else { format!("https://{u}") };
    let host = url::Url::parse(&with).ok()?.host_str()?.to_lowercase();
    let host = host.strip_prefix("www.").map(str::to_string).unwrap_or(host);
    (!host.is_empty()).then_some(host)
}

fn origin_slash(u: &str) -> Option<String> {
    url::Url::parse(u).ok().map(|x| format!("{}/", x.origin().ascii_serialization()))
}

/// `discoverCompaniesOnWeb(category, place, search, limit)` -> Company[] JSON.
pub async fn discover_companies_on_web(category: &str, place: &str, search: &WebSearchFn, limit: usize) -> Result<Vec<Value>, String> {
    let query = format!("{} in {}", trim(category), trim(place));
    let results = search(query).await?;
    let mut seen: Vec<String> = Vec::new();
    let mut out = Vec::new();
    let cat = crate::tasks::intel::cut(&trim(category).to_lowercase(), 60);
    for r in results {
        let Some(domain) = domain_from_url(Some(&r.url)) else { continue };
        if not_a_company(&domain) || seen.contains(&domain) || listicle(&r.title) {
            continue;
        }
        seen.push(domain.clone());
        let Some(website) = origin_slash(&r.url) else { continue };
        out.push(json!({
            "name": company_name_from_title(&r.title, &domain, Some(place)),
            "website": website,
            "domain": domain,
            "phone": null, "email": null, "address": null, "city": null, "postcode": null, "country": null, "lat": null, "lon": null,
            "category": if cat.is_empty() { Value::Null } else { json!(cat) },
            "source": { "kind": "web", "url": r.url },
        }));
        if out.len() >= limit {
            break;
        }
    }
    Ok(out)
}

pub const WEB_ATTRIBUTION: &str = "Some businesses were found by web search; their details come from their own websites.";

fn strip_legal(name: &str, re: &str) -> String {
    let r = js_regex(re, true);
    let mut core = trim(name).to_string();
    for _ in 0..2 {
        core = trim(&r.replace(&core, "")).to_string();
    }
    core
}

/// `findCompanyWebsite(company, search)` -> `{ website, domain, url, confidence }` or None.
pub async fn find_company_website(name: &str, city: Option<&str>, region: Option<&str>, search: &WebSearchFn) -> Result<Option<Value>, String> {
    let core = strip_legal(name, r"[,\s]+(inc|incorporated|llc|l\.l\.c|ltd|limited|corp|corporation|co|company|lp|l\.p|llp|plc|pbc)\.?$");
    if len16(&core) < 2 {
        return Ok(None);
    }
    let parts: Vec<String> = [Some(format!("\"{core}\"")), city.map(|c| trim(c).to_string()), region.map(|r| trim(r).to_string())].into_iter().flatten().filter(|x| !x.is_empty()).collect();
    let results = search(parts.join(" ")).await?;
    for r in results.iter().take(8) {
        let Some(domain) = domain_from_url(Some(&r.url)) else { continue };
        if not_a_company(&domain) || listicle(&r.title) {
            continue;
        }
        let by_domain = domain_matches_name(Some(&domain), name);
        let by_title = name_similarity(&company_name_from_title(&r.title, &domain, None), name);
        if by_domain < 0.5 && by_title < 0.85 {
            continue;
        }
        let Some(website) = origin_slash(&r.url) else { continue };
        let confidence = if by_domain == 1.0 {
            0.85
        } else if by_domain >= 0.5 && by_title >= 0.85 {
            0.8
        } else {
            0.6
        };
        return Ok(Some(json!({ "website": website, "domain": domain, "url": r.url, "confidence": confidence })));
    }
    Ok(None)
}

/// `websiteFromValue(raw)` -> (website, domain).
pub fn website_from_value(raw: Option<&str>) -> Option<(String, String)> {
    let v = js_regex(r"[;\s]", false).split(trim(raw?)).next().unwrap_or("").to_string();
    if v.is_empty() {
        return None;
    }
    let with = if js_regex(r"^https?://", true).is_match(&v) { v } else { format!("https://{v}") };
    let u = url::Url::parse(&with).ok()?;
    let host = u.host_str()?.to_lowercase();
    let domain = host.strip_prefix("www.").map(str::to_string).unwrap_or(host.clone());
    if !js_regex(r"^[a-z0-9.-]+\.[a-z]{2,}$", false).is_match(&domain) {
        return None;
    }
    Some((format!("{}://{host}/", u.scheme()), domain))
}

fn not_own_site(domain: &str) -> bool {
    js_regex(r"(^|\.)(facebook|instagram|linkedin|twitter|x|tiktok|youtube|yelp|tripadvisor|google|wix|squarespace|godaddysites|business\.site|linktr)\.(com|ee|site)$", true).is_match(domain)
}

async fn osm_website(ctx: &SourceCtx, osm_id: &str) -> Option<(String, String)> {
    let c = js_regex(r"^(node|way|relation)/(\d{1,15})$", false).captures(osm_id)?;
    let res = fetch_trusted(ctx, &format!("https://api.openstreetmap.org/api/0.6/{}/{}.json", &c[1], &c[2]), "application/json", 10_000, 500_000).await.ok()?;
    if res.status != 200 {
        return None;
    }
    let v: Value = serde_json::from_str(&res.body).ok()?;
    let t = &v["elements"][0]["tags"];
    let raw = t["website"].as_str().or(t["contact:website"].as_str()).or(t["url"].as_str());
    website_from_value(raw).filter(|(_, d)| !not_own_site(d))
}

/// `wikidataWebsiteQuery({ qid, name })`.
pub fn wikidata_website_query(qid: Option<&str>, name: Option<&str>) -> Option<String> {
    if let Some(q) = qid.filter(|q| js_regex(r"^Q\d{1,12}$", false).is_match(q)) {
        return Some(format!("SELECT ?website WHERE {{ wd:{q} wdt:P856 ?website . }} LIMIT 3"));
    }
    let full = trim(name.unwrap_or("")).to_string();
    let stripped = strip_legal(&full, r"[,\s]+(inc|incorporated|llc|l\.l\.c|ltd|limited|corp|corporation|co|company|lp|llp|plc|gmbh|ag|sa|sas|bv|pty)\.?$");
    if len16(&stripped) < 3 {
        return None;
    }
    let sparql = |x: &str| format!("\"{}\"", trim(&js_regex(r#"["\\\n\r]"#, false).replace_all(x, " ")));
    Some(format!(
        "SELECT DISTINCT ?item ?website WHERE {{\n  VALUES ?label {{ {}@en {}@en }}\n  ?item rdfs:label ?label ; wdt:P856 ?website ; wdt:P31/wdt:P279* wd:Q43229 .\n}} LIMIT 5",
        sparql(&stripped),
        sparql(&full)
    ))
}

async fn wikidata_website(ctx: &SourceCtx, qid: Option<&str>, name: Option<&str>) -> Option<(String, String)> {
    let query = wikidata_website_query(qid, name)?;
    let res = fetch_trusted(ctx, &format!("{WIKIDATA_SPARQL}?format=json&query={}", component(&query)), "application/sparql-results+json", 20_000, 1_000_000).await.ok()?;
    if res.status != 200 {
        return None;
    }
    let v: Value = serde_json::from_str(&res.body).ok()?;
    let rows = v["results"]["bindings"].as_array().cloned().unwrap_or_default();
    let mut items: Vec<String> = rows.iter().map(|r| r["item"]["value"].as_str().unwrap_or("id").to_string()).collect();
    items.sort();
    items.dedup();
    let mut sites: Vec<String> = Vec::new();
    for r in &rows {
        if let Some((_, d)) = website_from_value(r["website"]["value"].as_str()) {
            if !sites.contains(&d) {
                sites.push(d);
            }
        }
    }
    if items.len() != 1 || sites.len() != 1 {
        return None;
    }
    Some((format!("https://{}/", sites[0]), sites[0].clone()))
}

/// `domainFromEmails(emails)`: the most common business domain among addresses.
pub fn domain_from_emails(emails: &[Option<String>]) -> Option<String> {
    let mut counts: Vec<(String, usize)> = Vec::new();
    for e in emails.iter().flatten() {
        if let Some(d) = company_domain_from_email(e) {
            match counts.iter_mut().find(|(k, _)| *k == d) {
                Some(x) => x.1 += 1,
                None => counts.push((d, 1)),
            }
        }
    }
    counts.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| crate::tasks::js::locale_compare(&a.0, &b.0)));
    counts.into_iter().next().map(|(d, _)| d)
}

fn candidate(domain: &str, source: &str, note: String) -> Value {
    json!({ "website": format!("https://{domain}/"), "domain": domain, "source": source, "note": note })
}

/// `websiteFromKnownPlaces(c, { directoryDomain, offline })`.
pub async fn website_from_known_places(ctx: &SourceCtx, c: &Value, directory_domain: Option<DirectoryDomainFn>, offline: bool) -> Option<Value> {
    if let Some(own) = c["email"].as_str().and_then(company_domain_from_email) {
        return Some(candidate(&own, "company_email", format!("From the company's email address (@{own}).")));
    }
    let emails: Vec<Option<String>> = c["contactEmails"].as_array().map(|a| a.iter().map(|e| e.as_str().map(str::to_string)).collect()).unwrap_or_default();
    if let Some(people) = domain_from_emails(&emails) {
        return Some(candidate(&people, "contact_email", format!("From its people's work email addresses (@{people}).")));
    }
    let name = c["name"].as_str().unwrap_or("");
    if !offline && c["source"]["kind"] == "openstreetmap" {
        if let Some(id) = c["source"]["id"].as_str().filter(|i| !i.is_empty()) {
            if let Some((website, domain)) = osm_website(ctx, id).await {
                return Some(json!({ "website": website, "domain": domain, "source": "openstreetmap", "note": format!("From its OpenStreetMap listing's website tag ({domain}).") }));
            }
        }
    }
    if let Some(f) = directory_domain {
        if let Some(d) = f(name.to_string()).await {
            if let Some((_, domain)) = website_from_value(Some(&d)) {
                if !not_own_site(&domain) && company_domain_from_email(&format!("x@{domain}")).is_some() {
                    return Some(candidate(&domain, "directory", format!("From the Directory (people at {name} use {domain}).")));
                }
            }
        }
    }
    if !offline {
        if let Some((website, domain)) = wikidata_website(ctx, c["wikidataId"].as_str(), Some(name)).await {
            if !not_own_site(&domain) {
                return Some(json!({ "website": website, "domain": domain, "source": "wikidata", "note": format!("From Wikidata's official website ({domain}).") }));
            }
        }
    }
    None
}
