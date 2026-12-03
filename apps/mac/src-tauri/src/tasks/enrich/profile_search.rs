//! LinkedIn profiles and company pages through a web search, never by visiting LinkedIn
//! (packages/leads/src/profile-search.ts pickProfile, findLinkedInProfile, findLinkedInCompany).

use serde_json::{json, Value};
use unicode_normalization::UnicodeNormalization;

use crate::ejs;
use crate::tasks::enrich_sources::WebSearchFn;
use crate::tasks::intel::search::SearchResult;
use crate::tasks::outreach::js;

/// Lowercase, accents and punctuation removed: "Zoë O'Brien" -> "zoe obrien".
pub fn fold(s: &str) -> String {
    let d: String = s.nfkd().filter(|c| !('\u{300}'..='\u{36f}').contains(c)).collect();
    let d = d.to_lowercase();
    let d = js::replace_all(ejs!(r"[^a-z0-9 ]+", "g"), &d, "");
    js::trim(&js::collapse_spaces(&d)).to_string()
}

fn company_core(name: Option<&str>, domain: Option<&str>) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    let mut add = |s: String| {
        if !out.contains(&s) {
            out.push(s);
        }
    };
    let from = js::replace_all(ejs!(r"\b(ltd|limited|llc|inc|incorporated|plc|gmbh|co|corp|corporation|company|group|holdings|the)\b", "g"), &fold(name.unwrap_or("")), " ");
    let from = js::trim(&js::replace_all(ejs!(r"\s+", "g"), &from, " ")).to_string();
    if from.encode_utf16().count() >= 3 {
        add(from.clone());
    }
    let d = domain.unwrap_or("").to_lowercase();
    let d = d.strip_prefix("www.").unwrap_or(&d);
    let root = d.split('.').next().unwrap_or("");
    if root.encode_utf16().count() >= 3 {
        add(root.replace('-', " "));
    }
    if from.contains(' ') && from.replace(' ', "").encode_utf16().count() >= 4 {
        add(from.replace(' ', ""));
    }
    out
}

fn linkedin_url(raw: &str, kind: &str) -> Option<String> {
    let u = url::Url::parse(raw).ok()?;
    let host = u.host_str()?.to_lowercase();
    if host != "linkedin.com" && !host.ends_with(".linkedin.com") {
        return None;
    }
    let re = if kind == "in" { ejs!(r"^/in/([^/?#]+)/?$", "i") } else { ejs!(r"^/company/([^/?#]+)/?$", "i") };
    let slug = js::group(re, u.path(), 1)?;
    let slug = super::extract::decode_uri_component(&slug)?.to_lowercase();
    Some(format!("https://www.linkedin.com/{kind}/{slug}"))
}

/// A personal profile URL normalised to https://www.linkedin.com/in/<slug>.
pub fn linkedin_profile_url(raw: &str) -> Option<String> {
    linkedin_url(raw, "in")
}

pub fn linkedin_company_url(raw: &str) -> Option<String> {
    linkedin_url(raw, "company")
}

#[derive(Debug, Clone, PartialEq)]
pub struct ProfileMatch {
    pub url: String,
    pub confidence: f64,
    pub title: String,
}

impl ProfileMatch {
    pub fn to_json(&self) -> Value {
        json!({ "url": self.url, "confidence": super::jn(self.confidence), "title": self.title })
    }
}

pub fn pick_profile(results: &[SearchResult], first: &str, last: Option<&str>, company: Option<&str>, domain: Option<&str>) -> Option<ProfileMatch> {
    let f = fold(first);
    let l = last.map(fold);
    let cores = company_core(company, domain);
    if f.is_empty() || cores.is_empty() {
        return None;
    }
    let mut best: Option<ProfileMatch> = None;
    for r in results {
        let Some(url) = linkedin_profile_url(&r.url) else { continue };
        let title = fold(&r.title);
        let head = ejs!(r" [-–|] ").find(&r.title).ok().flatten().map(|m| &r.title[..m.start()]).unwrap_or(&r.title);
        let name_bit = fold(head);
        let words: std::collections::HashSet<&str> = name_bit.split(' ').collect();
        let name_ok = words.contains(f.as_str()) && l.as_deref().is_none_or(|l| words.contains(l));
        if !name_ok {
            continue;
        }
        let text = format!("{title} {}", fold(&r.snippet));
        let at = cores.iter().any(|c| format!(" {text} ").contains(&format!(" {c} ")) || text.replace(' ', "").contains(&c.replace(' ', "")));
        if !at {
            continue;
        }
        let confidence = if l.is_some() { 0.8 } else { 0.55 };
        if best.as_ref().is_none_or(|b| confidence > b.confidence) {
            best = Some(ProfileMatch { url, confidence, title: super::cut(&r.title, 200) });
        }
    }
    best
}

pub async fn find_linkedin_profile(full_name: &str, first: &str, last: Option<&str>, company: Option<&str>, domain: Option<&str>, search: &WebSearchFn) -> Result<Option<ProfileMatch>, String> {
    let name = company.map(js::trim).filter(|s| !s.is_empty()).map(str::to_string).or_else(|| {
        let d = domain?;
        let d = d.strip_prefix("www.").unwrap_or(d);
        Some(d.split('.').next().unwrap_or("").to_string()).filter(|s| !s.is_empty())
    });
    let Some(name) = name else { return Ok(None) };
    let results = search(format!("\"{full_name}\" \"{name}\" site:linkedin.com/in")).await?;
    Ok(pick_profile(&results, first, last, company, domain))
}

pub async fn find_linkedin_company(company: Option<&str>, domain: Option<&str>, search: &WebSearchFn) -> Result<Option<String>, String> {
    let cores = company_core(company, domain);
    let name = company.map(js::trim).filter(|s| !s.is_empty()).map(str::to_string).or_else(|| cores.first().cloned());
    let Some(name) = name.filter(|_| !cores.is_empty()) else { return Ok(None) };
    let results = search(format!("\"{name}\" site:linkedin.com/company")).await?;
    for r in results {
        let Some(url) = linkedin_company_url(&r.url) else { continue };
        let text = fold(&format!("{} {}", r.title, r.snippet));
        let slug = url.split("/company/").nth(1).unwrap_or("").replace('-', " ");
        if cores.iter().any(|c| text.contains(c.as_str()) || slug.contains(c.as_str()) || slug.replace(' ', "") == c.replace(' ', "")) {
            return Ok(Some(url));
        }
    }
    Ok(None)
}
