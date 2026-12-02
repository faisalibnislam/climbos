//! @climbos/seo audit.ts `auditSite`: the homepage first (it anchors the crawl if it redirects), robots.txt and the
//! sitemaps, then same-site pages with a small worker pool until the page limit or the time budget, then the checks
//! and the score. Failures of the site become issues; only an address that isn't a public website is an error.

use std::collections::{HashSet, VecDeque};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use regex::Regex;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};

use super::super::http::Http;
use super::super::js;
use super::analyzer::analyze_html;
use super::checks::{self, CrawledPage, Detected, Link};
use super::discovery::{self, Robots};
use super::fetch::{self, Fetcher, MAX_HTML_BYTES, PAGE_ACCEPT};
use super::urls::{self, is_auditable_page_url, is_same_origin, normalize_url};

pub const DEFAULT_MAX_PAGES: usize = 30;
pub const DEFAULT_TIME_BUDGET_MS: u64 = 45_000;
pub const DEFAULT_CONCURRENCY: usize = 4;
const MAX_PAGES_CEILING: usize = 500;
const MAX_CONCURRENCY: usize = 16;
const MAX_FRONTIER: usize = 5_000;
const DISCOVERY_SHARE: f64 = 0.25;
const MAX_DISCOVERY_MS: f64 = 10_000.0;

/// Progress after each page: (page URL, pages read, page limit).
pub type OnPage = Arc<dyn Fn(&str, usize, usize) + Send + Sync>;

/// audit.ts `AuditOptions` (the fetch is always the pinned one, so the DNS check is always on).
#[derive(Clone)]
pub struct AuditOptions {
    pub max_pages: usize,
    pub time_budget_ms: u64,
    pub concurrency: usize,
    pub user_agent: String,
    pub on_page: Option<OnPage>,
}

impl Default for AuditOptions {
    fn default() -> Self {
        AuditOptions { max_pages: DEFAULT_MAX_PAGES, time_budget_ms: DEFAULT_TIME_BUDGET_MS, concurrency: DEFAULT_CONCURRENCY, user_agent: fetch::DEFAULT_USER_AGENT.into(), on_page: None }
    }
}

fn ws() -> &'static str {
    super::super::livoform::insights::JS_WS
}

/// audit.ts `hasNoindex`.
pub fn has_noindex(v: Option<&str>) -> bool {
    static R: std::sync::OnceLock<Regex> = std::sync::OnceLock::new();
    v.is_some_and(|v| !v.is_empty() && R.get_or_init(|| Regex::new(r"(?i)(?-u:\b)(noindex|none)(?-u:\b)").unwrap()).is_match(v))
}

/// audit.ts `linkHeaderCanonicals`: the URLs of `Link: <url>; rel="canonical"` entries.
pub fn link_header_canonicals(header: Option<&str>) -> Vec<String> {
    static ENTRY: std::sync::OnceLock<Regex> = std::sync::OnceLock::new();
    static REL: std::sync::OnceLock<Regex> = std::sync::OnceLock::new();
    let Some(h) = header.filter(|h| !h.is_empty()) else { return vec![] };
    let entry = ENTRY.get_or_init(|| Regex::new(r"<([^>]*)>([^,]*)").unwrap());
    let rel = REL.get_or_init(|| Regex::new(&format!(r#"(?i)(?-u:\b)rel[{0}]*=[{0}]*"?[^"]*(?-u:\b)canonical(?-u:\b)"#, ws())).unwrap());
    entry.captures_iter(h).filter(|c| rel.is_match(&c[2])).map(|c| super::super::livoform::insights::js_trim(&c[1]).to_string()).collect()
}

fn html_content_type(ct: Option<&str>) -> Option<bool> {
    let t = ct.filter(|c| !c.is_empty())?.to_lowercase();
    Some(t.contains("text/html") || t.contains("application/xhtml+xml"))
}

fn looks_like_html(body: &str) -> bool {
    body.trim_start_matches(super::super::livoform::insights::is_js_ws).starts_with('<')
}

/// The crawl's shared state (the closure variables of audit.ts `runAudit`).
struct State {
    origin: String,
    home_url: String,
    robots: Robots,
    pages: Vec<CrawledPage>,
    frontier: VecDeque<String>,
    known: HashSet<String>,
    claimed: HashSet<String>,
    sitemap: HashSet<String>,
    fetched: usize,
    cut_by_deadline: bool,
    in_flight: usize,
}

struct Run {
    state: Mutex<State>,
    fetcher: Fetcher,
    max_pages: usize,
    user_agent: String,
}

impl Run {
    fn lock(&self) -> std::sync::MutexGuard<'_, State> {
        self.state.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// `enqueue`.
    fn enqueue(&self, s: &mut State, raw: &str) {
        let Some(next) = normalize_url(raw, Some(&s.origin), false) else { return };
        if s.known.contains(&next) || !is_same_origin(&next, &s.origin) || !is_auditable_page_url(&next) || !s.robots.is_allowed(&next, &self.user_agent) || s.frontier.len() >= MAX_FRONTIER {
            return;
        }
        s.known.insert(next.clone());
        s.frontier.push_back(next);
    }

    /// `crawlOne`: None when the deadline cut the fetch short.
    async fn crawl_one(&self, page_url: &str, anchor: bool) -> Option<CrawledPage> {
        let out = fetch::fetch_manual(&self.fetcher, page_url, PAGE_ACCEPT, MAX_HTML_BYTES).await;
        if out.deadline_hit {
            return None;
        }
        let mut s = self.lock();
        let mut page = CrawledPage::empty(page_url);
        let last = out.hops.last().cloned().unwrap_or_else(|| page_url.to_string());
        let final_url = normalize_url(&last, None, false).unwrap_or(last);
        page.final_url = final_url.clone();
        page.redirect_hops = out.hops.clone();
        page.redirect_loop = out.looped || out.too_many_redirects;
        page.response_time_ms = out.elapsed_ms;
        page.in_sitemap = s.sitemap.contains(page_url) || s.sitemap.contains(&final_url);
        if page.redirect_loop {
            page.status_code = out.statuses.last().copied().unwrap_or(0);
            page.fetch_class = "ok".into();
            page.alias_only = true;
            return Some(page);
        }
        let res = out.response?;
        page.status_code = res.status;
        if anchor && res.status < 400 {
            if let Some(anchored) = urls::origin_of(&final_url) {
                if anchored != s.origin {
                    s.origin = anchored;
                    s.home_url = format!("{}/", s.origin);
                }
            }
        }
        let off_site = !is_same_origin(&final_url, &s.origin);
        let is_ok = (200..300).contains(&res.status);
        let html_type = html_content_type(fetch::header(&res, "content-type").as_deref());
        let mitigated = fetch::header(&res, "cf-mitigated").is_some();
        let body = if off_site || (is_ok && html_type == Some(false)) { String::new() } else { fetch::text_up_to(&res, if is_ok { MAX_HTML_BYTES } else { 8 * 1024 }) };
        page.fetch_class = checks::classify_fetch(res.status, mitigated, &js::slice(&body, 4096)).into();
        page.is_html = is_ok && !off_site && html_type.unwrap_or_else(|| looks_like_html(&body));
        if off_site || s.claimed.contains(&final_url) {
            page.alias_only = true;
            return Some(page);
        }
        s.claimed.insert(final_url.clone());
        if final_url != page_url {
            // The redirect target is now covered; don't fetch it a second time.
            s.known.insert(final_url.clone());
            if let Some(i) = s.frontier.iter().position(|u| *u == final_url) {
                s.frontier.remove(i);
            }
            page.in_sitemap = page.in_sitemap || s.sitemap.contains(&final_url);
        }
        drop(s);
        if !page.is_html || page.fetch_class != "ok" {
            return Some(page);
        }
        let a = analyze_html(&body, &final_url);
        let header_canonicals = link_header_canonicals(fetch::header(&res, "link").as_deref());
        let canonical_urls: Vec<String> = a.canonicals.iter().chain(header_canonicals.iter()).filter_map(|h| normalize_url(h, Some(&final_url), true)).collect();
        page.title = a.title;
        page.meta_description = a.meta_description;
        page.h1s = a.h1s;
        page.heading_order = a.heading_order;
        page.word_count = a.word_count;
        page.content_hash = (a.word_count > 0).then(|| hex::encode(Sha256::digest(a.body_text.to_lowercase().as_bytes())));
        page.javascript_shell = a.javascript_shell;
        page.canonical_url = canonical_urls.first().cloned();
        page.canonical_urls = canonical_urls;
        page.is_indexable = !(has_noindex(a.robots_meta.as_deref()) || has_noindex(fetch::header(&res, "x-robots-tag").as_deref()));
        page.images_total = a.images.len();
        page.images_missing_alt = a.images.iter().filter(|i| i.alt.is_none()).count();
        page.links = a.links.into_iter().map(|l| Link { target_url: l.target_url, anchor: l.anchor, is_internal: l.is_internal, is_nofollow: l.is_nofollow }).collect();
        page.contact = Some(a.contact);
        Some(page)
    }

    /// One worker of the pool.
    async fn worker(&self, on_page: Option<OnPage>) {
        loop {
            let next = {
                let mut s = self.lock();
                if self.fetcher.deadline_passed() {
                    if !s.frontier.is_empty() {
                        s.cut_by_deadline = true;
                    }
                    return;
                }
                if s.fetched >= self.max_pages {
                    return;
                }
                match s.frontier.pop_front() {
                    Some(n) => {
                        s.fetched += 1;
                        s.in_flight += 1;
                        Some(n)
                    }
                    None if s.in_flight == 0 => return,
                    None => None,
                }
            };
            let Some(next) = next else {
                // Wait for a page in flight to add links (audit.ts waits on a promise the next page resolves).
                tokio::time::sleep(Duration::from_millis(20)).await;
                continue;
            };
            let page = self.crawl_one(&next, false).await;
            let mut s = self.lock();
            s.in_flight -= 1;
            match page {
                Some(page) => {
                    let links: Vec<String> = if page.alias_only { vec![] } else { page.links.iter().filter(|l| l.is_internal).map(|l| l.target_url.clone()).collect() };
                    let url = page.url.clone();
                    s.pages.push(page);
                    let n = s.pages.len();
                    for l in links {
                        self.enqueue(&mut s, &l);
                    }
                    drop(s);
                    if let Some(cb) = &on_page {
                        // A progress callback must never break the audit.
                        let _ = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| cb(&url, n, self.max_pages)));
                    }
                }
                None => s.cut_by_deadline = true,
            }
        }
    }
}

/// audit.ts `auditSite`: Err with the message shown when `url` isn't a public website.
pub async fn audit_site(http: Arc<dyn Http>, url: &str, opts: AuditOptions) -> Result<Value, String> {
    let started_at = js::now_iso();
    let start_origin = urls::normalise_site_url(url).ok_or("Enter a public website address, like acme.com.")?;
    let max_pages = opts.max_pages.clamp(1, MAX_PAGES_CEILING);
    let budget = opts.time_budget_ms.max(1);
    let concurrency = opts.concurrency.clamp(1, MAX_CONCURRENCY);
    let fetcher = Fetcher { http, user_agent: opts.user_agent.clone(), dns: Default::default(), deadline: Instant::now() + Duration::from_millis(budget), request_timeout_ms: fetch::REQUEST_TIMEOUT_MS };
    if !fetcher.is_allowed_target(&format!("{start_origin}/")).await {
        return Err("That address points to a private network, so we can't check it.".into());
    }
    let discovery_ms = MAX_DISCOVERY_MS.min(budget as f64 * DISCOVERY_SHARE) as u64;
    let ua = opts.user_agent.clone();

    let mut origin = start_origin.clone();
    let home = format!("{origin}/");
    let robots = discovery::parse_robots_txt(&origin, discovery::fetch_robots_txt(&fetcher.sliced(discovery_ms), &origin).await.as_deref());
    let finish = |origin: &str, pages: &[CrawledPage], site: &[Detected], stopped: &str, home_url: &str| -> Value {
        let mut v = checks::finish_parts(site, pages, stopped, home_url);
        v["url"] = json!(origin);
        v["startedAt"] = json!(started_at);
        v["finishedAt"] = json!(js::now_iso());
        v
    };
    if !robots.is_allowed(&home, &ua) {
        let site = vec![("robots-blocks-homepage".to_string(), home.clone())];
        return Ok(finish(&origin, &[], &site, "done", &home));
    }
    let run = Run {
        state: Mutex::new(State {
            origin: origin.clone(),
            home_url: home.clone(),
            robots,
            pages: vec![],
            frontier: VecDeque::new(),
            known: HashSet::new(),
            claimed: HashSet::new(),
            sitemap: HashSet::new(),
            fetched: 0,
            cut_by_deadline: false,
            in_flight: 0,
        }),
        fetcher: fetcher.clone(),
        max_pages,
        user_agent: ua.clone(),
    };

    // 1. The homepage anchors the crawl.
    {
        let mut s = run.lock();
        s.known.insert(home.clone());
        s.fetched += 1;
    }
    let Some(home_page) = run.crawl_one(&home, true).await else {
        let s = run.lock();
        return Ok(finish(&s.origin, &s.pages, &[], "time-limit", &format!("{}/", s.origin)));
    };
    let (new_home, new_origin) = {
        let mut s = run.lock();
        s.pages.push(home_page);
        (s.home_url.clone(), s.origin.clone())
    };
    if new_home != home {
        origin = new_origin;
        let text = discovery::fetch_robots_txt(&fetcher.sliced(discovery_ms), &origin).await;
        let mut s = run.lock();
        s.known.insert(new_home.clone());
        s.robots = discovery::parse_robots_txt(&origin, text.as_deref());
    }

    // 2. Sitemap URLs are seeds, and mark pages for the orphan check.
    let robots_now = run.lock().robots.clone();
    let found = discovery::discover_sitemap_urls(&fetcher.sliced(discovery_ms), &origin, &robots_now, 500.max(max_pages * 20)).await;
    {
        let mut s = run.lock();
        s.sitemap = found.iter().cloned().collect();
        let sitemap = s.sitemap.clone();
        for p in s.pages.iter_mut() {
            p.in_sitemap = sitemap.contains(&p.url) || sitemap.contains(&p.final_url);
        }
        let links: Vec<String> = s.pages.iter().flat_map(|p| p.links.iter().filter(|l| l.is_internal).map(|l| l.target_url.clone())).collect();
        for l in links {
            run.enqueue(&mut s, &l);
        }
        for u in &found {
            run.enqueue(&mut s, u);
        }
    }

    // 3. The worker pool.
    futures_util::future::join_all((0..concurrency).map(|_| run.worker(opts.on_page.clone()))).await;

    let s = run.lock();
    let stopped = if s.cut_by_deadline {
        "time-limit"
    } else if !s.frontier.is_empty() {
        "page-limit"
    } else {
        "done"
    };
    Ok(finish(&s.origin, &s.pages, &[], stopped, &s.home_url))
}
