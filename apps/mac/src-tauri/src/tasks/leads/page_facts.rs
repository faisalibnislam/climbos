//! The page facts a company profile reads (packages/leads/src/extract.ts `extractPage`'s title, description, links and
//! postal address, from the one shared extractor in extract.rs) and website.ts's `isHtml` and `looksLikeBotWall`
//! (enrichment's website reader uses the same two).

use serde_json::Value;

pub use super::extract::PageLink;
use crate::tasks::outreach::js;

#[derive(Debug, Clone, Default, PartialEq)]
pub struct PageBasics {
    pub title: Option<String>,
    pub description: Option<String>,
    pub links: Vec<PageLink>,
    pub address: Option<String>,
}

/// `s.replace(/\s+/g, " ").trim()`.
pub fn collapse(s: &str) -> String {
    js::trim(&js::collapse_spaces(s)).to_string()
}

fn utf16_len(s: &str) -> usize {
    s.encode_utf16().count()
}

/// `extractPage(html, pageUrl, null)`'s title, description, links and address.
pub fn page_basics(html_text: &str, page_url: &str) -> PageBasics {
    let f = super::extract::extract_page(html_text, page_url, None);
    PageBasics { title: f.title, description: f.description, links: f.links, address: f.address }
}

/// website.ts `isHtml(headers, body)`: an empty content-type counts as none.
pub fn is_html(headers: &std::collections::BTreeMap<String, String>, body: &str) -> bool {
    match headers.get("content-type") {
        Some(ct) if !ct.is_empty() => crate::js_re!(r"html|xml", i).is_match(ct),
        _ => crate::js_re!(r"<html|<body|<!doctype html", i).is_match(&crate::tasks::js::slice(body, 2000)),
    }
}

/// website.ts `looksLikeBotWall(status, html)`: a firewall's challenge page in place of the site.
pub fn looks_like_bot_wall(status: u16, html_text: &str) -> bool {
    if utf16_len(html_text) > 60_000 {
        return false;
    }
    let head = crate::tasks::js::slice(html_text, 6000);
    crate::js_re!(r"<title>\s*(just a moment|attention required|access denied|checking your browser|please wait|security check|ddos-guard)", i).is_match(&head)
        || (status == 202 && crate::js_re!(r"captcha|challenge", i).is_match(&head))
        || crate::js_re!(r"cf-browser-verification|_cf_chl_opt|perimeterx|px-captcha|datadome", i).is_match(&head)
}

/// The JSON values the parity fixture compares.
pub fn basics_json(b: &PageBasics) -> Value {
    serde_json::json!({ "title": b.title, "description": b.description, "links": b.links, "address": b.address })
}
