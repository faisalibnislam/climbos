//! packages/runs/src/site/links.ts: a suggested replacement for each broken link (a working page from the crawl whose
//! address or title matches best), what changed since the last check, and HTML escaping.

use std::collections::HashSet;

use serde_json::Value;

use crate::tasks::runs::schemas::{b, n, opt, s};

const STOP: &[&str] = &["www", "html", "htm", "php", "aspx", "index", "page", "pages", "the", "and", "for", "our", "your", "you", "with", "from", "read", "more", "here", "click", "new", "old", "http", "https", "com", "net", "org"];

/// Words of a URL path or link text, lowercased, singular, without stop words.
pub fn tokens(text: Option<&str>) -> Vec<String> {
    let lower = text.unwrap_or_default().to_lowercase();
    let mut out: Vec<String> = vec![];
    for w in lower.split(|c: char| !(c.is_ascii_lowercase() || c.is_ascii_digit())) {
        let w = if w.len() > 3 && w.ends_with('s') { &w[..w.len() - 1] } else { w };
        if w.len() >= 3 && !STOP.contains(&w) && !w.chars().all(|c| c.is_ascii_digit()) && !out.iter().any(|x| x == w) {
            out.push(w.to_string());
        }
    }
    out
}

/// `new URL(u)`'s pathname + search.
fn path_and_search(u: &url::Url) -> String {
    format!("{}{}", u.path(), u.query().filter(|q| !q.is_empty()).map(|q| format!("?{q}")).unwrap_or_default())
}

fn path_of(u: &str) -> String {
    url::Url::parse(u).map(|x| path_and_search(&x)).unwrap_or_else(|_| u.to_string())
}

/// The path to show people ("/services/boiler"), or the full URL for another site.
pub fn short_url(u: &str, origin: Option<&str>) -> String {
    let Ok(x) = url::Url::parse(u) else { return u.to_string() };
    let same = match origin {
        None => true,
        Some(o) => match url::Url::parse(o) {
            Ok(ou) => x.origin() == ou.origin(),
            Err(_) => return u.to_string(),
        },
    };
    if same {
        let p = path_and_search(&x);
        if p.is_empty() {
            "/".into()
        } else {
            p
        }
    } else {
        u.to_string()
    }
}

/// Working pages a link could point to instead.
pub fn working_pages(pages: &[Value]) -> Vec<&Value> {
    pages.iter().filter(|p| (200.0..300.0).contains(&n(p, "status")) && !b(p, "noindex")).collect()
}

/// The working page that best matches a broken link, or None when nothing shares a meaningful word.
pub fn suggest_replacement(to: &str, text: Option<&str>, pages: &[Value]) -> Option<String> {
    let mut want: Vec<String> = tokens(Some(&path_of(to)));
    for t in tokens(text) {
        if !want.contains(&t) {
            want.push(t);
        }
    }
    if want.is_empty() {
        return None;
    }
    let mut best: Option<(String, f64)> = None;
    for p in working_pages(pages) {
        let final_url = s(p, "finalUrl");
        if final_url == to || s(p, "url") == to {
            continue;
        }
        let path_words = tokens(Some(&path_of(final_url)));
        let title_words = tokens(opt(p, "title"));
        let mut have: Vec<String> = path_words.clone();
        for w in title_words {
            if !have.contains(&w) {
                have.push(w);
            }
        }
        let shared = want.iter().filter(|w| have.contains(w)).count();
        if shared == 0 {
            continue;
        }
        let path_shared = want.iter().filter(|w| path_words.contains(w)).count();
        let score = (shared + path_shared) as f64 / (want.len() as f64 + have.len() as f64 / 4.0) + if b(p, "inSitemap") { 0.05 } else { 0.0 };
        let better = match &best {
            None => true,
            Some((u, sc)) => score > *sc || (score == *sc && crate::tasks::runs::schemas::len16(final_url) < crate::tasks::runs::schemas::len16(u)),
        };
        if better {
            best = Some((final_url.to_string(), score));
        }
    }
    best.filter(|(_, sc)| *sc >= 0.3).map(|(u, _)| u)
}

fn key(l: &Value) -> String {
    format!("{} -> {}", s(l, "from"), s(l, "to"))
}

/// What changed since the last check: (fixed, still, added).
pub fn link_changes(previous: &[Value], now: &[Value]) -> (usize, usize, usize) {
    let before: HashSet<String> = previous.iter().map(key).collect();
    let after: HashSet<String> = now.iter().map(key).collect();
    (previous.iter().filter(|l| !after.contains(&key(l))).count(), now.iter().filter(|l| before.contains(&key(l))).count(), now.iter().filter(|l| !before.contains(&key(l))).count())
}

/// Groups items by their `from`, pages in first-seen order.
pub fn by_page(items: &[Value]) -> Vec<(String, Vec<Value>)> {
    let mut out: Vec<(String, Vec<Value>)> = vec![];
    for i in items {
        let f = s(i, "from").to_string();
        match out.iter_mut().find(|(k, _)| *k == f) {
            Some((_, l)) => l.push(i.clone()),
            None => out.push((f, vec![i.clone()])),
        }
    }
    out
}

/// A plain description of an HTTP status.
pub fn status_text(status: f64) -> String {
    let st = crate::tasks::social::text::num_str(status);
    if status == 0.0 {
        "doesn't load at all".into()
    } else if status == 404.0 {
        "is missing (404)".into()
    } else if status == 410.0 {
        "was removed (410)".into()
    } else if status >= 500.0 {
        format!("fails with a server error ({st})")
    } else if status == 401.0 || status == 403.0 {
        format!("is blocked ({st})")
    } else {
        format!("answers with an error ({st})")
    }
}

/// Escapes text for an HTML snippet.
pub fn escape_html(t: &str) -> String {
    t.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;").replace('"', "&quot;")
}
