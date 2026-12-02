//! STUB for the HTML fork's page analyser (page-analyzer.ts with htmlparser2's rules): a few regular expressions so the
//! crawler and its tests run. Replaced at merge by the real port, with the same API.

use std::sync::OnceLock;

use regex::Regex;
use serde_json::{json, Value};

/// One outgoing link edge, deduped by target URL within a page.
#[derive(Debug, Clone, PartialEq)]
pub struct PageLink {
    pub target_url: String,
    pub anchor: Option<String>,
    pub is_internal: bool,
    pub is_nofollow: bool,
}

#[derive(Debug, Clone, PartialEq)]
pub struct Image {
    pub src: Option<String>,
    pub alt: Option<String>,
}

/// Data extracted from a single page's HTML.
#[derive(Debug, Clone, PartialEq)]
pub struct PageAnalysis {
    pub url: String,
    pub title: String,
    pub meta_description: String,
    pub canonical: Option<String>,
    pub canonicals: Vec<String>,
    pub robots_meta: Option<String>,
    pub h1s: Vec<String>,
    pub heading_order: Vec<u8>,
    pub word_count: usize,
    pub body_text: String,
    pub javascript_shell: bool,
    pub images: Vec<Image>,
    pub links: Vec<PageLink>,
    pub contact: Value,
}

fn re(cell: &'static OnceLock<Regex>, src: &str) -> &'static Regex {
    cell.get_or_init(|| Regex::new(src).unwrap())
}

fn strip(s: &str) -> String {
    static TAG: OnceLock<Regex> = OnceLock::new();
    let t = re(&TAG, r"<[^>]*>").replace_all(s, " ");
    t.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// STUB: title, description, canonical, robots meta, h1–h6, images, links and the body's words.
pub fn analyze_html(html: &str, page_url: &str) -> PageAnalysis {
    static TITLE: OnceLock<Regex> = OnceLock::new();
    static META: OnceLock<Regex> = OnceLock::new();
    static CANON: OnceLock<Regex> = OnceLock::new();
    static HEAD: OnceLock<Regex> = OnceLock::new();
    static IMG: OnceLock<Regex> = OnceLock::new();
    static ALT: OnceLock<Regex> = OnceLock::new();
    static A: OnceLock<Regex> = OnceLock::new();
    static BODY: OnceLock<Regex> = OnceLock::new();
    let title = re(&TITLE, r"(?is)<title>(.*?)</title>").captures(html).map(|c| c[1].trim().to_string()).unwrap_or_default();
    let mut meta_description = String::new();
    let mut robots_meta = None;
    for c in re(&META, r#"(?i)<meta\s+name="([^"]*)"\s+content="([^"]*)""#).captures_iter(html) {
        match c[1].to_lowercase().as_str() {
            "description" if meta_description.is_empty() => meta_description = c[2].trim().to_string(),
            "robots" if robots_meta.is_none() => robots_meta = Some(c[2].to_string()),
            _ => {}
        }
    }
    let canonicals: Vec<String> = re(&CANON, r#"(?i)<link\s+rel="canonical"\s+href="([^"]*)""#).captures_iter(html).map(|c| c[1].trim().to_string()).collect();
    let mut h1s = Vec::new();
    let mut heading_order = Vec::new();
    for c in re(&HEAD, r"(?is)<h([1-6])[^>]*>(.*?)</h[1-6]>").captures_iter(html) {
        let level: u8 = c[1].parse().unwrap();
        heading_order.push(level);
        if level == 1 {
            h1s.push(strip(&c[2]));
        }
    }
    let images = re(&IMG, r"(?i)<img\b[^>]*>").find_iter(html).map(|m| Image { src: None, alt: re(&ALT, r#"alt="([^"]*)""#).captures(m.as_str()).map(|c| c[1].to_string()) }).collect::<Vec<_>>();
    let mut links: Vec<PageLink> = Vec::new();
    for c in re(&A, r#"(?is)<a\s+href="([^"]*)"[^>]*>(.*?)</a>"#).captures_iter(html) {
        let href = &c[1];
        if href.starts_with("mailto:") || href.starts_with("tel:") || href.starts_with('#') || href.starts_with("javascript:") {
            continue;
        }
        let Some(target) = super::urls::normalize_url(href, Some(page_url), false) else { continue };
        if links.iter().any(|l| l.target_url == target) {
            continue;
        }
        let anchor = strip(&c[2]);
        links.push(PageLink { is_internal: super::urls::is_same_origin(&target, page_url), target_url: target, anchor: (!anchor.is_empty()).then_some(anchor), is_nofollow: false });
    }
    let body_text = re(&BODY, r"(?is)<body[^>]*>(.*)</body>").captures(html).map(|c| strip(&c[1])).unwrap_or_default();
    let word_count = body_text.split_whitespace().count();
    PageAnalysis {
        url: page_url.into(),
        title,
        meta_description,
        canonical: canonicals.first().cloned(),
        canonicals,
        robots_meta,
        h1s,
        heading_order,
        word_count,
        body_text,
        javascript_shell: false,
        images,
        links,
        contact: json!({ "phones": [], "emails": [], "addresses": [] }),
    }
}

/// STUB: contact.ts `contactIsEmpty`.
pub fn contact_is_empty(c: &Value) -> bool {
    c.as_object().is_none_or(|o| o.values().all(|v| v.is_null() || v.as_array().is_some_and(Vec::is_empty)))
}
