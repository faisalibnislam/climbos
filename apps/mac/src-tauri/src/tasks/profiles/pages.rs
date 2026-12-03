//! The pages a profile reads (packages/leads/src/profile/pages.ts): the home page, then a few same-site pages chosen
//! by their link text or path, one per kind. Polite like the website reader: robots.txt and its crawl delay (at least
//! half a second between pages), the site's own host only, size and time caps, ClimbosBot's user agent.

use std::collections::HashSet;
use std::time::{Duration, Instant};

use url::Url;

use super::evidence::len16;
use super::types::ProfilePage;
use super::words::jre;
use crate::tasks::http::Http;
use crate::tasks::intel::leads_http::{load_robots, normalise_start, safe_fetch, same_site, FetchError, SafeOpts};
use crate::tasks::leads::page_facts::{collapse, is_html, looks_like_bot_wall, page_basics, PageLink};
use crate::tasks::leads::text::page_text;
use crate::tasks::outreach::js;

fn kind_rules() -> [(&'static str, &'static fancy_regex::Regex); 9] {
    [
        ("products", jre!(r"^(our[- ]?)?products?$|^produ(kte|its?|ctos|tti|ten|kter)$|^shop$|^catalog(ue)?$|^sortiment$|^range$", "i")),
        (
            "services",
            jre!(
                r"^(our[- ]?)?services?$|^what[- ]we[- ]do$|^leistungen$|^dienstleistungen$|^unsere[- ]leistungen$|^servic(es|ios|i|os)$|^nos[- ]services$|^diensten$|^expertise$|^practice[- ]areas$|^capabilities$|^rechtsgebiete$|^treatments?$|^behandlungen$",
                "i"
            ),
        ),
        ("solutions", jre!(r"^(our[- ]?)?solutions?$|^l[öo]sungen$|^solu(ciones|zioni|tions)$|^oplossingen$|^platform$|^features$", "i")),
        ("industries", jre!(r"^(industries|sectors|markets|who[- ]we[- ]serve|branchen|secteurs|sectores|settori|branches|industrie[ën]n?)$", "i")),
        ("customers", jre!(r"^(customers|clients|case[- ]studies|references|referenzen|kunden|r[ée]f[ée]rences|clientes|klanten|casos[- ]de[- ][ée]xito|our[- ]work|portfolio|projects|projekte|projets)$", "i")),
        ("locations", jre!(r"^(locations?|offices?|our[- ]offices|where[- ]we[- ]are|standorte?|implantations|agences|sedi|oficinas|vestigingen|kontor|stores?|find[- ]a[- ]store|branches[- ]locator)$", "i")),
        ("contact", jre!(r"^(contact([- ]us)?|kontakt|get[- ]in[- ]touch|nous[- ]contacter|contacto|contatti|contacteer[- ]ons|impressum|imprint)$", "i")),
        ("about", jre!(r"^(about([- ]us)?|who[- ]we[- ]are|our[- ]story|company|über[- ]uns|ueber[- ]uns|unternehmen|qui[- ]sommes[- ]nous|[àa][- ]propos|sobre[- ]nosotros|chi[- ]siamo|over[- ]ons|om[- ]oss)$", "i")),
        ("certifications", jre!(r"^(certifications?|accreditations?|quality|qualit[äa]t|zertifi(kate|zierungen)|certificats?|certificaciones|compliance|trust|security)$", "i")),
    ]
}

fn test(re: &fancy_regex::Regex, s: &str) -> bool {
    re.is_match(s).unwrap_or(false)
}

fn last_segment(path: &str) -> String {
    let seg = path.split('/').filter(|s| !s.is_empty()).last().unwrap_or("");
    js::replace_all(jre!(r"\.(html?|php|aspx?)$", "i"), seg, "")
}

/// `linkKind({ href, text })`: by its text first, then its path's last segment.
pub fn link_kind(href: &str, text: &str) -> Option<&'static str> {
    let t = js::trim(&js::replace_all(jre!(r"[›»→>]+$", ""), &collapse(text), "")).to_string();
    let path = last_segment(Url::parse(href).ok()?.path());
    let rules = kind_rules();
    if len16(&t) <= 40 {
        if let Some((k, _)) = rules.iter().find(|(_, re)| test(re, &t)) {
            return Some(k);
        }
    }
    let p = path.replace('_', "-");
    rules.iter().find(|(_, re)| test(re, &p)).map(|(k, _)| *k)
}

fn host_key(u: &Url) -> String {
    let h = u.host_str().unwrap_or("");
    let h = h.strip_prefix("www.").unwrap_or(h);
    format!("{h}{}", u.path().trim_end_matches('/'))
}

/// `pickProfileLinks(links, home, max)`: (url, kind), one per kind, in the profile's order.
pub fn pick_profile_links(links: &[PageLink], home: &Url, max: usize) -> Vec<(String, &'static str)> {
    let mut by_kind: Vec<(&'static str, String)> = Vec::new();
    let home_key = host_key(home);
    let origin = home.origin().ascii_serialization();
    for l in links {
        let Ok(u) = home.join(&l.href) else { continue };
        if !matches!(u.scheme(), "https" | "http") || !same_site(&u, home) {
            continue;
        }
        if host_key(&u) == home_key || u.path() == "/" {
            continue;
        }
        if let Some(kind) = link_kind(u.as_str(), &l.text) {
            if !by_kind.iter().any(|(k, _)| *k == kind) {
                by_kind.push((kind, format!("{origin}{}", u.path())));
            }
        }
    }
    let mut seen = HashSet::new();
    kind_rules()
        .iter()
        .filter_map(|(k, _)| by_kind.iter().find(|(x, _)| x == k).map(|(_, u)| (u.clone(), *k)))
        .filter(|(u, _)| seen.insert(u.clone()))
        .take(max)
        .collect()
}

/// `profilePage(url, html, kind)`: a page as the profile steps read it, and its links.
pub fn profile_page(url: &str, html: &str, kind: &str) -> (ProfilePage, Vec<PageLink>) {
    let t = page_text(html);
    let foot: Vec<String> = jre!(r"<footer\b[^>]*>([\s\S]*?)<\/footer>", "gi")
        .captures_iter(html)
        .filter_map(|c| c.ok().and_then(|c| c.get(1).map(|m| m.as_str().to_string())))
        .collect();
    let foot = foot.join("<br>");
    let footer = if foot.is_empty() { vec![] } else { page_text(&format!("<div>{}</div>", crate::tasks::js::slice(&foot, 200_000))).lines.into_iter().take(200).collect() };
    let facts = page_basics(html, url);
    let head = crate::tasks::js::slice(html, 200_000);
    let lang = jre!(r#"<html\b[^>]*\blang\s*=\s*["']?([A-Za-z]{2,3}(?:[-_][A-Za-z0-9]{2,8})?)"#, "i")
        .captures(&head)
        .ok()
        .flatten()
        .and_then(|c| c.get(1).map(|m| js::trim(m.as_str()).to_string()));
    let mut hreflang: Vec<String> = Vec::new();
    for c in jre!(r#"<link\b[^>]*\bhreflang\s*=\s*["']?([A-Za-z]{2,3}(?:[-_][A-Za-z0-9]{2,8})?|x-default)"#, "gi").captures_iter(&head).flatten() {
        if let Some(m) = c.get(1) {
            if !hreflang.iter().any(|h| h == m.as_str()) {
                hreflang.push(m.as_str().to_string());
            }
        }
    }
    let page = ProfilePage {
        url: url.to_string(),
        kind: kind.to_string(),
        lines: t.lines.into_iter().take(1500).collect(),
        headings: t.headings.into_iter().take(300).collect(),
        footer: Some(footer),
        title: facts.title,
        description: facts.description,
        lang,
        hreflang,
        address: facts.address,
    };
    (page, facts.links)
}

#[derive(Debug, Clone, PartialEq)]
pub struct ReadPages {
    pub pages: Vec<ProfilePage>,
    pub url: String,
    /// "down", "blocked" or "robots".
    pub unreachable: Option<String>,
}

pub struct ReadOpts<'a> {
    pub max_extra: usize,
    pub time_budget_ms: u64,
    pub min_gap_ms: f64,
    pub cancelled: &'a (dyn Fn() -> bool + Sync),
    pub on_page: &'a (dyn Fn(&str, usize, usize) + Sync),
    pub sleep: crate::tasks::intel::sources::Sleep,
}

/// `readProfilePages(website)`. Err only for an address climbOS never reads (BlockedUrlError).
pub async fn read_profile_pages(http: &dyn Http, website: &str, o: ReadOpts<'_>) -> Result<ReadPages, String> {
    let start = Url::parse(&normalise_start(website)).map_err(|_| "Invalid URL".to_string())?;
    let deadline = Instant::now() + Duration::from_millis(o.time_budget_ms);
    let left = || deadline.saturating_duration_since(Instant::now()).as_millis() as u64;
    let timeout = || left().clamp(1, 8_000);
    let origin = start.origin().ascii_serialization();
    let robots = match load_robots(http, &origin, timeout()).await {
        Ok(r) => r,
        Err(e) => return Err(e.message().to_string()),
    };
    if !robots.is_allowed(start.as_str()) {
        return Ok(ReadPages { pages: vec![], url: start.to_string(), unreachable: Some(robots.unavailable().unwrap_or("robots").into()) });
    }
    let fetch_opts = |t: u64| SafeOpts { timeout_ms: t, max_bytes: 1_500_000, ..Default::default() };
    let home = match safe_fetch(http, start.as_str(), &fetch_opts(timeout())).await {
        Ok(h) => h,
        Err(FetchError::Blocked(m)) => return Err(m),
        Err(FetchError::Failed(_)) => return Ok(ReadPages { pages: vec![], url: start.to_string(), unreachable: Some("down".into()) }),
    };
    let home_url = Url::parse(&home.url).map_err(|_| "Invalid URL".to_string())?;
    if !same_site(&home_url, &start) || home.status >= 400 || !is_html(&home.headers, &home.body) || looks_like_bot_wall(home.status, &home.body) {
        return Ok(ReadPages { pages: vec![], url: home_url.to_string(), unreachable: Some(if home.status >= 500 { "down" } else { "blocked" }.into()) });
    }
    let (first, links) = profile_page(home_url.as_str(), &home.body, "home");
    let mut pages = vec![first];
    let picks = pick_profile_links(&links, &home_url, o.max_extra.min(6));
    let gap = o.min_gap_ms.max(robots.crawl_delay_ms());
    let mut done = 0;
    for (url, kind) in &picks {
        if (o.cancelled)() || left() < 1000 {
            break;
        }
        if !robots.is_allowed(url) {
            continue;
        }
        (o.sleep)(gap.min(left() as f64) as u64).await;
        done += 1;
        (o.on_page)(url, done, picks.len());
        let Ok(res) = safe_fetch(http, url, &fetch_opts(timeout())).await else { continue };
        let Ok(fin) = Url::parse(&res.url) else { continue };
        if res.status >= 400 || !same_site(&fin, &home_url) || !is_html(&res.headers, &res.body) || !robots.is_allowed(fin.as_str()) {
            continue;
        }
        pages.push(profile_page(fin.as_str(), &res.body, kind).0);
    }
    Ok(ReadPages { pages, url: home_url.to_string(), unreachable: None })
}
