//! @climbos/seo's checks on a finished crawl: crawled-page.ts (the page record), classify-fetch.ts, issues.ts (the
//! issue list, read from the TypeScript so its wording never drifts), page-reporters.ts, multipage-checks.ts,
//! score.ts, and the grouping and ordering in audit.ts `finish`.

use std::collections::HashSet;
use std::sync::OnceLock;

use regex::Regex;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use super::super::ads::rules::js_round;
use super::super::js;

fn len16(s: &str) -> usize {
    s.encode_utf16().count()
}

/// One outgoing link of a page (page-analyzer.ts PageLink).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Link {
    pub target_url: String,
    pub anchor: Option<String>,
    pub is_internal: bool,
    pub is_nofollow: bool,
}

/// crawled-page.ts `CrawledPage`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CrawledPage {
    pub url: String,
    pub status_code: u16,
    pub final_url: String,
    pub fetch_class: String,
    pub redirect_hops: Vec<String>,
    pub redirect_loop: bool,
    pub alias_only: bool,
    pub is_html: bool,
    pub response_time_ms: f64,
    pub title: String,
    pub meta_description: String,
    pub h1s: Vec<String>,
    pub heading_order: Vec<u8>,
    pub word_count: usize,
    pub content_hash: Option<String>,
    pub javascript_shell: bool,
    pub canonical_url: Option<String>,
    pub canonical_urls: Vec<String>,
    pub is_indexable: bool,
    pub images_total: usize,
    pub images_missing_alt: usize,
    pub links: Vec<Link>,
    pub in_sitemap: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub contact: Option<Value>,
}

impl CrawledPage {
    /// audit.ts `emptyPage`.
    pub fn empty(url: &str) -> Self {
        CrawledPage {
            url: url.into(),
            status_code: 0,
            final_url: url.into(),
            fetch_class: "error".into(),
            redirect_hops: vec![url.into()],
            redirect_loop: false,
            alias_only: false,
            is_html: false,
            response_time_ms: 0.0,
            title: String::new(),
            meta_description: String::new(),
            h1s: vec![],
            heading_order: vec![],
            word_count: 0,
            content_hash: None,
            javascript_shell: false,
            canonical_url: None,
            canonical_urls: vec![],
            is_indexable: true,
            images_total: 0,
            images_missing_alt: 0,
            links: vec![],
            in_sitemap: false,
            contact: None,
        }
    }
}

/// crawled-page.ts `DetectedIssue`: (issue type, page URL).
pub type Detected = (String, String);

// ---------------------------------------------------------------- classify-fetch.ts

/// classify-fetch.ts `classifyFetch`: "ok", "blocked", "rate_limited" or "error".
pub fn classify_fetch(status: u16, mitigated: bool, snippet: &str) -> &'static str {
    static CHALLENGE: OnceLock<Regex> = OnceLock::new();
    if status == 0 {
        return "error";
    }
    if status == 429 {
        return "rate_limited";
    }
    if mitigated || status == 401 || status == 403 || status == 202 {
        return "blocked";
    }
    let ws = super::super::livoform::insights::JS_WS;
    let challenge = CHALLENGE.get_or_init(|| {
        Regex::new(&format!(r"(?i)<title>[{ws}]*(?:just a moment\.\.\.|attention required! \| cloudflare|one moment, please\.\.\.|checking your browser)[{ws}]*</title>|/\.well-known/sgcaptcha/")).unwrap()
    });
    if (200..300).contains(&status) && challenge.is_match(snippet) {
        return "blocked";
    }
    if status == 503 {
        let s = snippet.to_lowercase();
        if ["just a moment...", "challenge-platform", "cf-browser-verification", "attention required! | cloudflare", "verifying you are human"].iter().any(|m| s.contains(m)) {
            return "blocked";
        }
    }
    "ok"
}

// ---------------------------------------------------------------- issues.ts

/// The issue list: code → (severity, title, description, howToFix), in the TypeScript's order.
pub fn issues() -> &'static Vec<(String, [String; 4])> {
    static T: OnceLock<Vec<(String, [String; 4])>> = OnceLock::new();
    T.get_or_init(|| {
        let ts = include_str!("../../../../../../packages/seo/src/issues.ts");
        let s = r#""((?:[^"\\]|\\.)*)""#;
        let entry = Regex::new(&format!(r#""([a-z0-9-]+)": \{{\s*severity: {s},\s*title:\s*{s},\s*description:\s*{s},\s*howToFix:\s*{s},\s*\}}"#)).unwrap();
        let unq = |x: &str| -> String { serde_json::from_str(&format!("\"{x}\"")).unwrap() };
        entry.captures_iter(ts).map(|c| (c[1].to_string(), [unq(&c[2]), unq(&c[3]), unq(&c[4]), unq(&c[5])])).collect()
    })
}

fn issue(code: &str) -> Option<&'static [String; 4]> {
    issues().iter().find(|(c, _)| c == code).map(|(_, d)| d)
}

// ---------------------------------------------------------------- page-reporters.ts

pub const TITLE_MAX_CHARS: usize = 60;
pub const TITLE_MIN_CHARS: usize = 10;
pub const META_DESCRIPTION_MAX_CHARS: usize = 160;
pub const META_DESCRIPTION_MIN_CHARS: usize = 70;
pub const THIN_CONTENT_WORDS: usize = 150;
pub const SLOW_RESPONSE_MS: f64 = 1500.0;

/// page-reporters.ts `runPageReporters`.
pub fn run_page_reporters(page: &CrawledPage) -> Vec<Detected> {
    let mut out: Vec<Detected> = Vec::new();
    let mut report = |t: &str| out.push((t.to_string(), page.url.clone()));
    if page.redirect_loop {
        report("redirect-loop");
        return out;
    }
    if page.redirect_hops.len() > 2 {
        report("redirect-chain");
    }
    match page.fetch_class.as_str() {
        "blocked" => {
            report("blocked-page");
            return out;
        }
        "rate_limited" => {
            report("rate-limited-page");
            return out;
        }
        "error" => {
            report("fetch-failed");
            return out;
        }
        _ => {}
    }
    if page.status_code >= 500 {
        report("server-error");
        return out;
    }
    if page.status_code >= 400 {
        report("broken-page");
        return out;
    }
    if page.alias_only || page.status_code >= 300 {
        return out;
    }
    if page.response_time_ms > SLOW_RESPONSE_MS {
        report("slow-response");
    }
    if !page.is_html {
        return out;
    }
    if !page.is_indexable {
        report("noindex-page");
    }
    if page.canonical_urls.iter().collect::<HashSet<_>>().len() > 1 {
        report("canonical-conflict");
    } else if page.canonical_url.as_ref().is_some_and(|c| !c.is_empty() && *c != page.final_url) {
        report("canonical-points-elsewhere");
    }
    if page.javascript_shell {
        report("javascript-rendering-suspected");
        return out;
    }
    let tl = len16(&page.title);
    if page.title.is_empty() {
        report("missing-title");
    } else if tl > TITLE_MAX_CHARS {
        report("title-too-long");
    } else if tl < TITLE_MIN_CHARS {
        report("title-too-short");
    }
    let ml = len16(&page.meta_description);
    if page.meta_description.is_empty() {
        report("missing-meta-description");
    } else if ml > META_DESCRIPTION_MAX_CHARS {
        report("meta-description-too-long");
    } else if ml < META_DESCRIPTION_MIN_CHARS {
        report("meta-description-too-short");
    }
    if page.h1s.is_empty() {
        report("missing-h1");
    } else if page.h1s.len() > 1 {
        report("multiple-h1");
    }
    if page.heading_order.windows(2).any(|w| w[1] > w[0] + 1) {
        report("heading-order-skip");
    }
    if page.is_indexable && page.word_count < THIN_CONTENT_WORDS {
        report("thin-content");
    }
    if page.images_missing_alt > 0 {
        report("images-missing-alt");
    }
    if page.is_indexable && page.links.is_empty() {
        report("no-outgoing-links");
    }
    out
}

// ---------------------------------------------------------------- multipage-checks.ts

fn ok_html(p: &CrawledPage) -> bool {
    p.fetch_class == "ok" && p.is_html && !p.alias_only && (200..300).contains(&p.status_code)
}

fn duplicate_candidate(p: &CrawledPage) -> bool {
    ok_html(p) && p.is_indexable && !p.javascript_shell && p.canonical_url.as_ref().is_none_or(|c| c.is_empty() || *c == p.final_url)
}

/// multipage-checks.ts `findDuplicates`.
pub fn find_duplicates(pages: &[CrawledPage]) -> Vec<Detected> {
    let ok: Vec<&CrawledPage> = pages.iter().filter(|p| duplicate_candidate(p)).collect();
    let mut out = Vec::new();
    let mut emit = |key: &dyn Fn(&CrawledPage) -> Option<String>, kind: &str| {
        let mut groups: Vec<(String, Vec<&CrawledPage>)> = Vec::new();
        for p in &ok {
            let Some(k) = key(p) else { continue };
            match groups.iter_mut().find(|(g, _)| *g == k) {
                Some((_, list)) => list.push(p),
                None => groups.push((k, vec![p])),
            }
        }
        for (_, g) in groups {
            if g.len() >= 2 {
                out.extend(g.iter().map(|p| (kind.to_string(), p.url.clone())));
            }
        }
    };
    let trim_lower = |s: &str| super::super::livoform::insights::js_trim(s).to_lowercase();
    emit(&|p| Some(trim_lower(&p.title)).filter(|s| !s.is_empty()), "duplicate-title");
    emit(&|p| Some(trim_lower(&p.meta_description)).filter(|s| !s.is_empty()), "duplicate-meta-description");
    emit(&|p| if p.word_count > 0 { p.content_hash.clone().filter(|h| !h.is_empty()) } else { None }, "duplicate-content");
    out
}

fn broken_target<'a>(pages: &'a [CrawledPage], url: &str) -> Option<&'a CrawledPage> {
    // `new Map(pages by url)`: the last page with that URL wins.
    let t = pages.iter().rev().find(|p| p.url == url)?;
    (!t.redirect_loop && (t.status_code >= 400 || (t.fetch_class == "error" && t.status_code == 0))).then_some(t)
}

/// multipage-checks.ts `findBrokenInternalLinks`.
pub fn find_broken_internal_links(pages: &[CrawledPage]) -> Vec<Detected> {
    let mut out = Vec::new();
    for p in pages.iter().filter(|p| ok_html(p)) {
        for l in p.links.iter().filter(|l| l.is_internal) {
            if broken_target(pages, &l.target_url).is_some() {
                out.push(("broken-internal-link".to_string(), p.url.clone()));
            }
        }
    }
    out
}

/// multipage-checks.ts `brokenLinkDetails` (at most 200).
pub fn broken_link_details(pages: &[CrawledPage]) -> Vec<Value> {
    let mut out = Vec::new();
    for p in pages.iter().filter(|p| ok_html(p)) {
        for l in p.links.iter().filter(|l| l.is_internal) {
            if let Some(t) = broken_target(pages, &l.target_url) {
                out.push(json!({ "from": p.url, "to": l.target_url, "text": l.anchor, "status": t.status_code }));
                if out.len() >= 200 {
                    return out;
                }
            }
        }
    }
    out
}

/// multipage-checks.ts `findOrphans`.
pub fn find_orphans(pages: &[CrawledPage], home_url: &str) -> Vec<Detected> {
    let final_of = |u: &str| pages.iter().rev().find(|p| p.url == u).map(|p| p.final_url.clone());
    let mut linked: HashSet<String> = HashSet::new();
    for p in pages.iter().filter(|p| ok_html(p)) {
        for l in p.links.iter().filter(|l| l.is_internal) {
            let target = final_of(&l.target_url).unwrap_or_else(|| l.target_url.clone());
            if target != p.final_url {
                linked.insert(target);
            }
        }
    }
    pages
        .iter()
        .filter(|p| p.in_sitemap && ok_html(p) && p.final_url != home_url && p.url != home_url && !linked.contains(&p.final_url))
        .map(|p| ("orphan-page".to_string(), p.url.clone()))
        .collect()
}

// ---------------------------------------------------------------- score.ts and audit.ts finish

fn weight(severity: &str) -> f64 {
    match severity {
        "critical" => 8.0,
        "warning" => 3.0,
        _ => 1.0,
    }
}

/// score.ts `scoreSite` over issues as stored ({ severity, pages }).
pub fn score_site(issues: &[Value], pages_crawled: usize) -> i64 {
    let mut penalty = 0.0;
    for i in issues {
        let n = i["pages"].as_array().map(Vec::len).unwrap_or(0);
        let share = if pages_crawled > 0 && n > 0 { (n as f64 / pages_crawled as f64).min(1.0) } else { 1.0 };
        penalty += weight(i["severity"].as_str().unwrap_or("")) * (0.5 + 0.5 * share);
    }
    js_round(100.0 - penalty).clamp(0.0, 100.0) as i64
}

fn severity_order(s: &str) -> u8 {
    match s {
        "critical" => 0,
        "warning" => 1,
        _ => 2,
    }
}

/// audit.ts `finish`'s issue list: every finding grouped by code (pages once each, finds counted), described,
/// broken links listed, ordered by severity, then pages affected, then code.
pub fn group_issues(detected: &[Detected], pages: &[CrawledPage]) -> Vec<Value> {
    let mut grouped: Vec<(String, Vec<String>, usize)> = Vec::new();
    for (code, page) in detected {
        if issue(code).is_none() {
            continue;
        }
        let i = match grouped.iter().position(|(c, _, _)| c == code) {
            Some(i) => i,
            None => {
                grouped.push((code.clone(), vec![], 0));
                grouped.len() - 1
            }
        };
        grouped[i].2 += 1;
        if !grouped[i].1.contains(page) {
            grouped[i].1.push(page.clone());
        }
    }
    let broken = if grouped.iter().any(|(c, _, _)| c == "broken-internal-link") { broken_link_details(pages) } else { vec![] };
    let mut out: Vec<Value> = grouped
        .into_iter()
        .map(|(code, ps, count)| {
            let d = issue(&code).unwrap();
            let mut v = json!({ "code": code, "severity": d[0], "title": d[1], "description": d[2], "howToFix": d[3], "pages": ps, "count": count });
            if code == "broken-internal-link" && !broken.is_empty() {
                v["links"] = json!(broken);
            }
            v
        })
        .collect();
    out.sort_by(|a, b| {
        let sa = severity_order(a["severity"].as_str().unwrap_or(""));
        let sb = severity_order(b["severity"].as_str().unwrap_or(""));
        let pa = a["pages"].as_array().map(Vec::len).unwrap_or(0);
        let pb = b["pages"].as_array().map(Vec::len).unwrap_or(0);
        sa.cmp(&sb).then(pb.cmp(&pa)).then_with(|| js::locale_compare(a["code"].as_str().unwrap_or(""), b["code"].as_str().unwrap_or("")))
    });
    out
}

/// Every finding of a finished crawl, in audit.ts `finish`'s order.
pub fn detect(site_issues: &[Detected], pages: &[CrawledPage], stopped: &str, home_url: &str) -> Vec<Detected> {
    let mut d: Vec<Detected> = site_issues.to_vec();
    for p in pages {
        d.extend(run_page_reporters(p));
    }
    d.extend(find_duplicates(pages));
    d.extend(find_broken_internal_links(pages));
    if stopped == "done" {
        d.extend(find_orphans(pages, home_url));
    }
    d
}

/// audit.ts `toPageResult`.
pub fn page_result(p: &CrawledPage) -> Value {
    let mut v = json!({
        "url": p.url, "status": p.status_code, "finalUrl": p.final_url,
        "title": if p.title.is_empty() { Value::Null } else { json!(p.title) },
        "metaDescription": if p.meta_description.is_empty() { Value::Null } else { json!(p.meta_description) },
        "h1": p.h1s, "wordCount": p.word_count, "canonical": p.canonical_url, "noindex": !p.is_indexable,
        "internalLinks": p.links.iter().filter(|l| l.is_internal).count(), "responseMs": super::super::ads::rules::jnum(p.response_time_ms),
    });
    if let Some(c) = p.contact.as_ref().filter(|c| !super::analyzer::contact_is_empty(c)) {
        v["contact"] = c.clone();
    }
    if p.in_sitemap {
        v["inSitemap"] = json!(true);
    }
    v
}

/// audit.ts `finish` without the times: { issues, pages, stats }.
pub fn finish_parts(site_issues: &[Detected], pages: &[CrawledPage], stopped: &str, home_url: &str) -> Value {
    let issues = group_issues(&detect(site_issues, pages, stopped, home_url), pages);
    let crawled: HashSet<&str> = pages.iter().map(|p| p.url.as_str()).collect();
    let with_issues: HashSet<&str> = issues.iter().flat_map(|i| i["pages"].as_array().cloned().unwrap_or_default()).filter_map(|u| u.as_str().map(String::from)).filter(|u| crawled.contains(u.as_str())).map(|u| crawled.get(u.as_str()).copied().unwrap()).collect();
    json!({
        "pages": pages.iter().map(page_result).collect::<Vec<_>>(),
        "stats": { "pagesCrawled": pages.len(), "pagesWithIssues": with_issues.len(), "score": score_site(&issues, pages.len()), "stoppedBecause": stopped },
        "issues": issues,
    })
}
