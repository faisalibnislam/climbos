//! The free website reader (packages/leads/src/website.ts enrichFromWebsite): the home page plus a few likely pages
//! on the same site (linked contact, about and team pages first, then the sitemap's or the standard guesses, then
//! legal pages), as ClimbosBot, obeying robots.txt, never leaving the company's own host, every address checked and
//! every size and time capped. Only business facts: emails and phones the business publishes, staff it lists.
//! There is no page renderer in Rust: pages scripts build are read as served (the TypeScript without a browser).

use std::collections::{BTreeMap, HashSet};
use std::sync::Arc;

use serde_json::{json, Map, Value};
use url::Url;

use super::emails::classify_email;
use super::extract::{country_from_host, extract_page, PageLink};
use super::NowFn;
use crate::ejs;
use crate::tasks::enrich_sources::StackFn;
use crate::tasks::http::Http;
use crate::tasks::intel::ats_boards::{detect_ats_boards, parse_job_postings_json_ld};
use crate::tasks::intel::leads_http::{check_public_url, load_robots, normalise_start, safe_fetch, same_site, FetchError, Robots, SafeOpts};
use crate::tasks::outreach::js;

const LIKELY_PATHS: &[&str] = &["/contact", "/about", "/team", "/our-team", "/people", "/staff", "/impressum"];
const PER_REQUEST_TIMEOUT_MS: f64 = 8_000.0;
const MAX_PAGE_BYTES: usize = 1_500_000;

fn likely_segment(s: &str) -> bool {
    js::test(ejs!(r"^(contact|contact-us|contacts|kontakt|get-in-touch|reach-us|about|about-us|aboutus|our-story|story|who-we-are|company|team|our-team|the-team|meet-the-team|meet-us|people|our-people|staff|leadership|founders?|management|impressum|imprint)$", "i"), s)
}
fn likely_text(s: &str) -> bool {
    js::test(ejs!(r"^\s*(contact( us)?|get in touch|about( us)?|our story|who we are|(meet )?(the |our )?team|our people|people|leadership|founders?|impressum|imprint)\s*$", "i"), s)
}
fn legal_segment(s: &str) -> bool {
    js::test(ejs!(r"^(terms|terms-and-conditions|terms-conditions|terms-of-service|tos|privacy|privacy-policy|legal|legal-notice|faq|faqs|support|help)$", "i"), s)
}
fn contact_link(s: &str) -> bool {
    js::test(ejs!(r"\b(contact|kontakt|get-in-touch|impressum|imprint)\b", "i"), s)
}
fn team_segment(s: &str) -> bool {
    js::test(ejs!(r"^(team|our-team|the-team|meet-the-team|meet-us|people|our-people|staff|leadership|founders?|management)$", "i"), s)
}

fn segments(path: &str) -> Vec<String> {
    path.split('/').filter(|s| !s.is_empty()).map(|s| ejs!(r"\.(html?|php|aspx?)$", "i").replace(s, "").into_owned()).collect()
}
fn is_likely_path(p: &str) -> bool {
    segments(p).iter().any(|s| likely_segment(s))
}
fn is_legal_path(p: &str) -> bool {
    segments(p).iter().any(|s| legal_segment(s))
}

fn page_kind(path: &str) -> String {
    if js::test(ejs!("contact|kontakt|get-in-touch", "i"), path) {
        "contact".into()
    } else if js::test(ejs!("impressum|imprint", "i"), path) {
        "impressum".into()
    } else if js::test(ejs!("team|people|staff|meet|leadership", "i"), path) {
        "team".into()
    } else if js::test(ejs!("about|who-we-are", "i"), path) {
        "about".into()
    } else {
        path.into()
    }
}

/// `${u.origin}${u.pathname}`.
fn origin_path(u: &Url) -> String {
    format!("{}{}", u.origin().ascii_serialization(), u.path())
}

/// watchPagesFromLinks: the site's own pricing, careers, team and about pages among a page's links.
pub fn watch_pages_from_links(links: &[PageLink], home: &Url) -> [Option<String>; 4] {
    let (mut pricing, mut careers, mut team, mut about) = (None, None, None, None);
    for l in links {
        let Ok(u) = Url::parse(&l.href) else { continue };
        if (u.scheme() != "https" && u.scheme() != "http") || !same_site(&u, home) || u.path() == "/" {
            continue;
        }
        let segs = segments(u.path());
        let at = format!("{}{}", home.origin().ascii_serialization(), u.path());
        let any = |re: &fancy_regex::Regex| segs.iter().any(|s| js::test(re, s));
        if pricing.is_none() && (any(ejs!(r"^(pricing|prices|plans|plans-and-pricing|plans-pricing|price-list|pricelist|fees|our-fees|rates|tariffs?)$", "i")) || js::test(ejs!(r"^\s*(pricing|prices|plans( (and|&) pricing)?|price list|fees|our fees|rates)\s*$", "i"), &l.text)) {
            pricing = Some(at.clone());
        }
        if careers.is_none() && (any(ejs!(r"^(careers?|jobs|join-us|join-our-team|work-with-us|work-for-us|vacancies|hiring|open-positions)$", "i")) || js::test(ejs!(r"^\s*(careers?|jobs|join (us|our team)|work with us|we'?re hiring|vacancies|open (positions|roles))\s*$", "i"), &l.text)) {
            careers = Some(at.clone());
        }
        let last = segs.last().cloned().unwrap_or_default();
        if team.is_none() && (team_segment(&last) || js::test(ejs!(r"^\s*((meet )?(the |our )?team|our people|people|leadership|founders?|staff)\s*$", "i"), &l.text)) {
            team = Some(at.clone());
        }
        if about.is_none() && (js::test(ejs!(r"^(about|about-us|aboutus|our-story|story|who-we-are|company)$", "i"), &last) || js::test(ejs!(r"^\s*(about( us)?|our story|who we are|company)\s*$", "i"), &l.text)) {
            about = Some(at.clone());
        }
    }
    [pricing, careers, team, about]
}

fn page_key(u: &Url) -> String {
    let h = u.host_str().unwrap_or("");
    let h = h.strip_prefix("www.").unwrap_or(h);
    let p = u.path().trim_end_matches('/');
    format!("{h}{}", if p.is_empty() { "/" } else { p })
}

fn empty_facts(url: &str) -> Map<String, Value> {
    let v = json!({ "url": url, "title": null, "description": null, "emails": [], "phones": [], "socials": [], "people": [], "tech": [], "contactPage": null, "address": null, "atsBoards": [], "careersPage": null, "pricingPage": null });
    v.as_object().cloned().unwrap_or_default()
}

pub fn is_html(headers: &BTreeMap<String, String>, body: &str) -> bool {
    match headers.get("content-type") {
        Some(ct) => js::test(ejs!("html|xml", "i"), ct),
        None => js::test(ejs!("<html|<body|<!doctype html", "i"), &super::cut(body, 2000)),
    }
}

/// A firewall's challenge page in place of the site.
pub fn looks_like_bot_wall(status: u16, html: &str) -> bool {
    if html.encode_utf16().count() > 60_000 {
        return false;
    }
    let head = super::cut(html, 6_000);
    js::test(ejs!(r"<title>\s*(just a moment|attention required|access denied|checking your browser|please wait|security check|ddos-guard)", "i"), &head)
        || (status == 202 && js::test(ejs!("captcha|challenge", "i"), &head))
        || js::test(ejs!("cf-browser-verification|_cf_chl_opt|perimeterx|px-captcha|datadome", "i"), &head)
}

/// RSS or Atom feeds a page links (feeds.ts feedLinksFromHtml), at most three.
pub fn feed_links_from_html(html: &str, page_url: &str) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for m in ejs!(r"<link\b[^>]*>", "gi").find_iter(html).filter_map(|m| m.ok()) {
        let tag = m.as_str();
        let attr = |name: &str| -> Option<String> {
            let re = js::regex(&format!(r#"\b{name}\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))"#), "i");
            let c = re.captures(tag).ok().flatten()?;
            Some(c.get(1).or(c.get(2)).or(c.get(3)).map(|x| x.as_str().to_string()).unwrap_or_default())
        };
        let rel = attr("rel").unwrap_or_default().to_lowercase();
        let typ = attr("type").unwrap_or_default();
        let href = js::trim(&attr("href").unwrap_or_default().replace("&amp;", "&")).to_string();
        if !rel.split(js::is_space).any(|r| r == "alternate") || !js::test(ejs!("rss|atom", "i"), &typ) || href.is_empty() {
            continue;
        }
        let title = js::regex(r#"\btitle\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))"#, "i").captures(tag).ok().flatten().and_then(|c| c.get(1).map(|x| x.as_str().to_string())).unwrap_or_default();
        if js::test(ejs!("comments?", "i"), &href) || js::test(ejs!("comments?", "i"), &title) {
            continue;
        }
        if let Ok(u) = Url::parse(page_url).and_then(|b| b.join(&href)) {
            if (u.scheme() == "https" || u.scheme() == "http") && !out.contains(&u.to_string()) {
                out.push(u.to_string());
            }
        }
        if out.len() >= 3 {
            break;
        }
    }
    out
}

/// The same-site pages /sitemap.xml lists (one level of index), so the reader visits pages that exist.
async fn sitemap_pages(http: &dyn Http, home: &Url, timeout_ms: u64) -> Vec<Url> {
    async fn read(http: &dyn Http, u: &str, timeout_ms: u64) -> Vec<String> {
        let o = SafeOpts { timeout_ms, max_bytes: 2_000_000, accept: Some("application/xml,text/xml,*/*;q=0.5".into()), ..Default::default() };
        match safe_fetch(http, u, &o).await {
            Ok(r) if r.status == 200 => ejs!(r"<loc>\s*([^<\s]+)\s*</loc>", "gi").captures_iter(&r.body).filter_map(|c| c.ok()).map(|c| c[1].replace("&amp;", "&")).collect(),
            _ => vec![],
        }
    }
    let origin = home.origin().ascii_serialization();
    let mut locs = read(http, &format!("{origin}/sitemap.xml"), timeout_ms).await;
    let is_xml = |l: &String| js::test(ejs!(r"\.xml(\?|$)", "i"), l);
    let nested: Vec<String> = locs.iter().filter(|l| is_xml(l)).take(2).cloned().collect();
    if !nested.is_empty() {
        let mut next: Vec<String> = locs.iter().filter(|l| !is_xml(l)).cloned().collect();
        for n in &nested {
            next.extend(read(http, n, timeout_ms).await);
        }
        locs = next;
    }
    let mut out = Vec::new();
    for l in locs.iter().take(5000) {
        if let Ok(u) = Url::parse(l) {
            if (u.scheme() == "https" || u.scheme() == "http") && same_site(&u, home) {
                if let Ok(x) = Url::parse(&format!("{origin}{}", u.path())) {
                    out.push(x);
                }
            }
        }
    }
    out
}

/// Told each page read: (address, pages so far, most pages).
pub type PageFn = Arc<dyn Fn(&str, usize, usize) + Send + Sync>;

/// enrichFromWebsite's options.
#[derive(Clone)]
pub struct CrawlOpts {
    pub max_pages: usize,
    pub time_budget_ms: f64,
    pub on_page: Option<PageFn>,
    pub detect_stack: Option<StackFn>,
    pub keep_pages: bool,
    pub now: NowFn,
}

impl Default for CrawlOpts {
    fn default() -> Self {
        CrawlOpts { max_pages: 8, time_budget_ms: 20_000.0, on_page: None, detect_stack: None, keep_pages: false, now: super::real_now() }
    }
}

fn s(v: &Option<String>) -> Value {
    json!(v)
}

/// `enrichFromWebsite(url)`: WebsiteFacts as JSON. Err for an address climbOS never reads (BlockedUrlError).
pub async fn enrich_from_website(http: &dyn Http, url: &str, o: &CrawlOpts) -> Result<Value, String> {
    let start = check_public_url(&normalise_start(url)).map_err(|e| e.message().to_string())?;
    let max_pages = o.max_pages.clamp(1, 20);
    let deadline = (o.now)() + o.time_budget_ms.max(1000.0);
    let remaining = || deadline - (o.now)();
    let timeout = || PER_REQUEST_TIMEOUT_MS.min(remaining()).max(1.0) as u64;
    let mut facts = empty_facts(start.as_str());
    let origin = start.origin().ascii_serialization();
    let mut robots = load_robots(http, &origin, timeout()).await.map_err(|e| e.message().to_string())?;
    if !robots.is_allowed(start.as_str()) {
        if let Some(u) = robots.unavailable() {
            facts.insert("unreachable".into(), json!(u));
        }
        return Ok(Value::Object(facts));
    }
    let home = match safe_fetch(http, start.as_str(), &SafeOpts { timeout_ms: timeout(), max_bytes: MAX_PAGE_BYTES, ..Default::default() }).await {
        Ok(h) => h,
        Err(FetchError::Blocked(m)) => return Err(m),
        Err(FetchError::Failed(_)) => {
            facts.insert("unreachable".into(), json!("down"));
            return Ok(Value::Object(facts));
        }
    };
    let home_url = Url::parse(&home.url).map_err(|e| e.to_string())?;
    if !same_site(&home_url, &start) {
        return Ok(Value::Object(facts));
    }
    if home_url.origin() != start.origin() {
        robots = load_robots(http, &home_url.origin().ascii_serialization(), timeout()).await.map_err(|e| e.message().to_string())?;
        if !robots.is_allowed(home_url.as_str()) {
            return Ok(Value::Object(facts));
        }
    }
    facts.insert("url".into(), json!(home_url.as_str()));
    if home.status >= 400 || !is_html(&home.headers, &home.body) || looks_like_bot_wall(home.status, &home.body) {
        facts.insert("unreachable".into(), json!(if home.status >= 500 && home.status != 503 { "down" } else { "blocked" }));
        return Ok(Value::Object(facts));
    }
    let mut st = Absorb {
        country: country_from_host(home_url.host_str().unwrap_or("")),
        page_country: None,
        emails: Vec::new(),
        phones: Vec::new(),
        socials: Vec::new(),
        people: Vec::new(),
        tech: Vec::new(),
        boards: Vec::new(),
        tools: Vec::new(),
        job_postings: None,
        kept: Vec::new(),
        github: Vec::new(),
        absorbed: 0,
        title: None,
        description: None,
        address: None,
    };
    let now_ms = (o.now)();
    let home_links = st.absorb(home_url.as_str(), &home.body, &home.headers, o, &home_url, now_ms);
    facts.insert("feeds".into(), json!(feed_links_from_html(&home.body, home_url.as_str())));

    let mut visited: HashSet<String> = HashSet::from([page_key(&home_url)]);
    let mut queue: Vec<Url> = Vec::new();
    let mut queued: HashSet<String> = HashSet::new();
    let enqueue = |mut u: Url, visited: &HashSet<String>, queue: &mut Vec<Url>, queued: &mut HashSet<String>| {
        u.set_fragment(None);
        let k = page_key(&u);
        if visited.contains(&k) || queued.contains(&k) {
            return;
        }
        queued.insert(k);
        queue.push(u);
    };
    let same_site_links = |links: &[PageLink]| -> Vec<(Url, String)> {
        links.iter().filter_map(|l| Url::parse(&l.href).ok().map(|u| (u, l.text.clone()))).filter(|(u, _)| (u.scheme() == "https" || u.scheme() == "http") && same_site(u, &home_url)).collect()
    };
    let home_origin = home_url.origin().ascii_serialization();
    let mut contact_page: Option<String> = None;
    let mut legal: Vec<Url> = Vec::new();
    for (u, text) in same_site_links(&home_links) {
        if contact_page.is_none() && (contact_link(u.path()) || js::test(ejs!(r"^\s*contact", "i"), &text)) {
            contact_page = Some(origin_path(&u));
        }
        let at = Url::parse(&format!("{home_origin}{}", u.path()));
        if is_likely_path(u.path()) || likely_text(&text) {
            if let Ok(a) = at {
                enqueue(a, &visited, &mut queue, &mut queued);
            }
        } else if is_legal_path(u.path()) {
            if let Ok(a) = at {
                legal.push(a);
            }
        }
    }
    let [pricing, careers, team, about] = watch_pages_from_links(&home_links, &home_url);
    facts.insert("pricingPage".into(), s(&pricing));
    facts.insert("careersPage".into(), s(&careers));
    facts.insert("teamPage".into(), s(&team));
    facts.insert("aboutPage".into(), s(&about));
    if let (Some(c), true) = (&careers, st.boards.is_empty()) {
        if let Ok(u) = Url::parse(c) {
            enqueue(u, &visited, &mut queue, &mut queued);
        }
    }
    let linked_kinds: HashSet<String> = queue.iter().map(|u| page_kind(u.path())).collect();
    let listed = if max_pages > 1 { sitemap_pages(http, &home_url, timeout().min(5_000)).await } else { vec![] };
    for u in &listed {
        if is_likely_path(u.path()) {
            enqueue(u.clone(), &visited, &mut queue, &mut queued);
        } else if is_legal_path(u.path()) {
            legal.push(u.clone());
        }
    }
    if listed.is_empty() {
        for p in LIKELY_PATHS {
            if !linked_kinds.contains(&page_kind(p)) {
                if let Ok(u) = Url::parse(&home_origin).and_then(|b| b.join(p)) {
                    enqueue(u, &visited, &mut queue, &mut queued);
                }
            }
        }
    }
    for u in legal.into_iter().take(3) {
        enqueue(u, &visited, &mut queue, &mut queued);
    }

    let mut fetched = 1usize;
    while !queue.is_empty() && fetched < max_pages && remaining() > 500.0 {
        let next = queue.remove(0);
        visited.insert(page_key(&next));
        if !robots.is_allowed(next.as_str()) {
            continue;
        }
        if robots.crawl_delay_ms() > 0.0 {
            tokio::time::sleep(std::time::Duration::from_millis(robots.crawl_delay_ms().min(remaining()).max(0.0) as u64)).await;
        }
        fetched += 1;
        if let Some(f) = &o.on_page {
            f(next.as_str(), fetched, max_pages);
        }
        let Ok(res) = safe_fetch(http, next.as_str(), &SafeOpts { timeout_ms: timeout(), max_bytes: MAX_PAGE_BYTES, ..Default::default() }).await else { continue };
        let Ok(final_url) = Url::parse(&res.url) else { continue };
        if res.status >= 400 || !same_site(&final_url, &home_url) || !is_html(&res.headers, &res.body) {
            continue;
        }
        if final_url.as_str() != next.as_str() {
            if !robots.is_allowed(final_url.as_str()) || visited.contains(&page_key(&final_url)) {
                continue;
            }
            visited.insert(page_key(&final_url));
        }
        if contact_page.is_none() && contact_link(final_url.path()) {
            contact_page = Some(origin_path(&final_url));
        }
        let links = st.absorb(final_url.as_str(), &res.body, &res.headers, o, &home_url, now_ms);
        for (u, _) in same_site_links(&links) {
            if segments(u.path()).iter().any(|s| js::test(ejs!(r"^(team|our-team|the-team|meet-the-team|people|our-people|staff|leadership|founders?)$", "i"), s)) {
                if let Ok(a) = Url::parse(&format!("{home_origin}{}", u.path())) {
                    enqueue(a, &visited, &mut queue, &mut queued);
                }
            }
        }
    }
    let _ = &robots as &Robots;
    if let Some(c) = contact_page {
        facts.insert("contactPage".into(), json!(c));
    }
    facts.insert("title".into(), s(&st.title));
    facts.insert("description".into(), s(&st.description));
    facts.insert("address".into(), s(&st.address));
    // Generic addresses first (a stable sort).
    let mut emails = st.emails.clone();
    emails.sort_by_key(|e| e["kind"] == "personal");
    facts.insert("emails".into(), Value::Array(emails));
    facts.insert("phones".into(), Value::Array(st.phones.clone()));
    facts.insert("socials".into(), Value::Array(st.socials.iter().map(|(_, v)| v.clone()).collect()));
    let people: Vec<Value> = st.people.iter().map(|(_, v)| v.clone()).collect();
    if team.is_none() {
        let mut counts: Vec<(String, usize)> = Vec::new();
        for p in &people {
            let on = p["foundOn"].as_str().unwrap_or("");
            if Url::parse(on).map(|u| segments(u.path()).iter().any(|s| team_segment(s))).unwrap_or(false) {
                match counts.iter_mut().find(|(k, _)| k == on) {
                    Some(c) => c.1 += 1,
                    None => counts.push((on.to_string(), 1)),
                }
            }
        }
        counts.sort_by_key(|c| std::cmp::Reverse(c.1));
        if let Some((page, n)) = counts.first() {
            if *n >= 2 {
                facts.insert("teamPage".into(), json!(page));
            }
        }
    }
    facts.insert("people".into(), Value::Array(people));
    facts.insert("tech".into(), Value::Array(st.tech.iter().map(|(_, v)| v.clone()).collect()));
    facts.insert("atsBoards".into(), Value::Array(st.boards.iter().map(|(_, v)| v.clone()).collect()));
    if !st.github.is_empty() {
        facts.insert("githubLinks".into(), json!(st.github));
    }
    if o.detect_stack.is_some() {
        facts.insert("tools".into(), Value::Array(st.tools.iter().map(|(_, v)| v.clone()).collect()));
    }
    if let Some(j) = st.job_postings {
        facts.insert("jobPostings".into(), j);
    }
    if o.keep_pages {
        facts.insert("pages".into(), Value::Array(st.kept.iter().map(|(u, h)| json!({ "url": u, "html": h })).collect()));
    }
    facts.insert("pagesRead".into(), json!(st.absorbed));
    Ok(Value::Object(facts))
}

struct Absorb {
    country: Option<String>,
    page_country: Option<String>,
    emails: Vec<Value>,
    phones: Vec<Value>,
    socials: Vec<(String, Value)>,
    people: Vec<(String, Value)>,
    tech: Vec<(String, Value)>,
    boards: Vec<(String, Value)>,
    tools: Vec<(String, Value)>,
    job_postings: Option<Value>,
    kept: Vec<(String, String)>,
    github: Vec<String>,
    absorbed: usize,
    title: Option<String>,
    description: Option<String>,
    address: Option<String>,
}

impl Absorb {
    fn absorb(&mut self, page_url: &str, html: &str, headers: &BTreeMap<String, String>, o: &CrawlOpts, home_url: &Url, now_ms: f64) -> Vec<PageLink> {
        self.absorbed += 1;
        if o.keep_pages && self.kept.len() < 6 {
            let kind = Url::parse(page_url).map(|u| page_kind(u.path())).unwrap_or_default();
            if page_url == home_url.as_str() || kind == "team" || kind == "about" || kind == "impressum" {
                self.kept.push((page_url.to_string(), super::cut(html, 600_000)));
            }
        }
        let page = extract_page(html, page_url, self.page_country.as_deref().or(self.country.as_deref()));
        for l in &page.links {
            if self.github.len() < 20 && js::test(ejs!(r"^https?://(www\.)?github\.com/[^/?#]+", "i"), &l.href) && !self.github.contains(&l.href) {
                self.github.push(l.href.clone());
            }
        }
        if self.page_country.is_none() {
            self.page_country = page.country.clone();
        }
        if self.title.is_none() && page.title.is_some() {
            self.title = page.title.clone();
        }
        if self.description.is_none() && page.description.is_some() {
            self.description = page.description.clone();
        }
        if self.address.is_none() && page.address.is_some() {
            self.address = page.address.clone();
        }
        for a in &page.emails {
            if !self.emails.iter().any(|e| e["address"] == json!(a)) {
                self.emails.push(json!({ "address": a, "kind": classify_email(a), "foundOn": page_url }));
            }
        }
        for n in &page.phones {
            if !self.phones.iter().any(|p| p["number"] == json!(n)) {
                self.phones.push(json!({ "number": n, "foundOn": page_url }));
            }
        }
        for sc in &page.socials {
            let k = sc.url.to_lowercase();
            if !self.socials.iter().any(|(x, _)| *x == k) {
                self.socials.push((k, sc.to_json()));
            }
        }
        for p in &page.people {
            let key = p.name.to_lowercase();
            match self.people.iter_mut().find(|(k, _)| *k == key) {
                Some((_, prev)) => {
                    let or = |a: &Value, b: &Option<String>| if a.is_null() { json!(b) } else { a.clone() };
                    *prev = json!({ "name": prev["name"], "role": or(&prev["role"], &p.role), "foundOn": prev["foundOn"], "email": or(&prev["email"], &p.email), "linkedin": or(&prev["linkedin"], &p.linkedin) });
                }
                None => self.people.push((key, json!({ "name": p.name, "role": p.role, "foundOn": page_url, "email": p.email, "linkedin": p.linkedin }))),
            }
        }
        let stack = match &o.detect_stack {
            Some(f) => f(html, headers),
            None => super::tech::detect_tech_stack(html, headers),
        };
        for t in stack["tech"].as_array().into_iter().flatten() {
            let n = t["name"].as_str().unwrap_or("").to_string();
            if !self.tech.iter().any(|(x, _)| *x == n) {
                self.tech.push((n, t.clone()));
            }
        }
        for t in stack["tools"].as_array().into_iter().flatten() {
            let n = t["name"].as_str().unwrap_or("").to_lowercase();
            if !self.tools.iter().any(|(x, _)| *x == n) {
                self.tools.push((n, t.clone()));
            }
        }
        if self.job_postings.is_none() {
            if let Some(jobs) = parse_job_postings_json_ld(html, now_ms) {
                self.job_postings = Some(json!({ "url": page_url, "jobs": jobs.iter().map(job_json).collect::<Vec<_>>() }));
            }
        }
        for b in detect_ats_boards(html) {
            let k = format!("{}:{}", b.provider, b.token.to_lowercase());
            if !self.boards.iter().any(|(x, _)| *x == k) {
                self.boards.push((k, board_json(&b)));
            }
        }
        page.links
    }
}

pub fn job_json(j: &crate::tasks::intel::watch::Job) -> Value {
    let mut v = json!({ "title": j.title, "department": j.department, "location": j.location });
    if let Some(t) = &j.text {
        v["text"] = json!(t);
    }
    if let Some(u) = &j.url {
        v["url"] = json!(u);
    }
    v
}

pub fn board_json(b: &crate::tasks::intel::watch::AtsBoard) -> Value {
    let mut v = json!({ "provider": b.provider, "token": b.token, "url": b.url });
    if let Some(r) = &b.region {
        v["region"] = json!(r);
    }
    if let Some(t) = &b.tld {
        v["tld"] = json!(t);
    }
    v
}

pub fn board_of(v: &Value) -> crate::tasks::intel::watch::AtsBoard {
    let s = |k: &str| v[k].as_str().map(str::to_string);
    crate::tasks::intel::watch::AtsBoard { provider: s("provider").unwrap_or_default(), token: s("token").unwrap_or_default(), url: s("url").unwrap_or_default(), region: s("region"), tld: s("tld") }
}
