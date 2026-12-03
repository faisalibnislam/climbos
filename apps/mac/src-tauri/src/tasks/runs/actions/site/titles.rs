//! packages/runs/src/site/titles.ts: the rules a new page title and description must pass (length, the searcher's own
//! words, no invented claims) and the plain version written by code when AI isn't available.

use std::sync::OnceLock;

use regex::Regex;
use serde_json::Value;

use crate::tasks::runs::schemas::{arr, collapse_spaces, len16, opt, s, slice, slice_range, strings, trim};

pub const TITLE_MIN: usize = 50;
pub const TITLE_MAX: usize = 60;
pub const DESCRIPTION_MIN: usize = 120;
pub const DESCRIPTION_MAX: usize = 160;

const STOP: &[&str] = &["the", "and", "for", "near", "with", "from", "your", "you", "best", "how", "what", "where", "who", "in", "of", "to", "a", "an", "me", "my", "is", "on", "at", "by"];

fn re(cell: &'static OnceLock<Regex>, src: &str) -> &'static Regex {
    cell.get_or_init(|| Regex::new(src).unwrap())
}

fn words(t: &str) -> Vec<String> {
    static W: OnceLock<Regex> = OnceLock::new();
    re(&W, r"[\p{L}\p{N}][\p{L}\p{N}'-]*").find_iter(&t.to_lowercase()).map(|m| m.as_str().to_string()).collect()
}

fn meaningful(t: &str) -> Vec<String> {
    words(t).into_iter().filter(|w| len16(w) >= 3 && !STOP.contains(&w.as_str())).collect()
}

/// sourceText(): everything a title may draw on.
pub fn source_text(i: &Value) -> String {
    let c = &i["current"];
    let b = &i["business"];
    let mut parts: Vec<String> = vec![];
    for x in [opt(c, "title"), opt(c, "description"), opt(c, "h1")] {
        parts.extend(x.filter(|x| !x.is_empty()).map(String::from));
    }
    for q in arr(i, "queries") {
        parts.extend(opt(q, "query").filter(|x| !x.is_empty()).map(String::from));
    }
    for x in [opt(b, "name"), opt(b, "offerings"), opt(b, "customers")] {
        parts.extend(x.filter(|x| !x.is_empty()).map(String::from));
    }
    parts.extend(strings(b.get("locations")).into_iter().filter(|x| !x.is_empty()));
    parts.join("\n")
}

/// checkTitles(): Ok((title, description)) or the reasons it fails.
pub fn check_titles(title: &str, description: &str, i: &Value) -> Result<(String, String), Vec<String>> {
    static PLACEHOLDER: OnceLock<Regex> = OnceLock::new();
    static CLAIMS: OnceLock<Regex> = OnceLock::new();
    let title = trim(&collapse_spaces(title)).to_string();
    let description = trim(&collapse_spaces(description)).to_string();
    let mut reasons: Vec<String> = vec![];
    let (tl, dl) = (len16(&title), len16(&description));
    if !(TITLE_MIN..=TITLE_MAX).contains(&tl) {
        reasons.push(format!("title is {tl} characters"));
    }
    if !(DESCRIPTION_MIN..=DESCRIPTION_MAX).contains(&dl) {
        reasons.push(format!("description is {dl} characters"));
    }
    let both = format!("{title} {description}");
    if re(&PLACEHOLDER, r"\{\{|\}\}|\[[A-Z _]+\]|<|>").is_match(&both) {
        reasons.push("placeholder or markup".into());
    }
    if let Some(echo) = crate::api::ai::check::injection_echo(&format!("{title}\n{description}")) {
        reasons.push(format!("echoes \"{echo}\""));
    }
    let source = source_text(i);
    let invented = crate::api::ai::check::invented_quantities(&format!("{title}\n{description}"), &source, &[]);
    if !invented.is_empty() {
        reasons.push(format!("invented {}", invented.iter().take(3).cloned().collect::<Vec<_>>().join(", ")));
    }
    if let Some(m) = re(&CLAIMS, r"(?i-u)\b(best|#1|number one|top[- ]rated|award[- ]winning|cheapest|lowest price|guaranteed?|free|official|leading|no\.? ?1|certified|accredited|24/7|same[- ]day)\b").find(&both) {
        let claim = m.as_str();
        let again = Regex::new(&format!(r"(?i-u)\b{}\b", regex::escape(claim))).map(|r| r.is_match(&source)).unwrap_or(false);
        if !again {
            reasons.push(format!("claims \"{claim}\""));
        }
    }
    let top: Vec<String> = arr(i, "queries").iter().take(3).flat_map(|q| meaningful(s(q, "query"))).collect();
    if !top.is_empty() {
        let have = meaningful(&both);
        let has = |w: &str| have.iter().any(|h| h == w);
        if !top.iter().any(|w| has(w) || has(w.strip_suffix('s').unwrap_or(w)) || has(&format!("{w}s"))) {
            reasons.push("doesn't use what people search for".into());
        }
    }
    if reasons.is_empty() {
        Ok((title, description))
    } else {
        Err(reasons)
    }
}

fn cap(t: &str) -> String {
    let units: Vec<u16> = t.encode_utf16().collect();
    if units.is_empty() {
        return String::new();
    }
    let first = String::from_utf16_lossy(&units[..1]).to_uppercase();
    first + &String::from_utf16_lossy(&units[1..])
}

/// fit(): cuts at a word boundary to at most `max` characters, without a dangling separator.
pub fn fit(t: &str, max: usize) -> String {
    static TAIL: OnceLock<Regex> = OnceLock::new();
    if len16(t) <= max {
        return t.to_string();
    }
    let cut = slice(t, max + 1);
    let units: Vec<u16> = cut.encode_utf16().collect();
    let at = units.iter().rposition(|u| *u == b' ' as u16);
    let base = match at {
        Some(a) if a as f64 > max as f64 * 0.6 => slice_range(&cut, 0, a),
        _ => slice(t, max),
    };
    trim(&re(&TAIL, r"[\s,;:|–-]+$").replace(&base, "")).to_string()
}

fn first_phrase(t: Option<&str>) -> String {
    static SPLIT: OnceLock<Regex> = OnceLock::new();
    let t = t.unwrap_or_default();
    re(&SPLIT, r"[,;.\n]|\band\b").split(t).next().map(|x| trim(x).to_string()).unwrap_or_default()
}

/// topicOf(): the page's best search, else its heading, else the business's main offering.
pub fn topic_of(i: &Value) -> String {
    static HOME: OnceLock<Regex> = OnceLock::new();
    if let Some(q) = arr(i, "queries").iter().map(|q| s(q, "query")).find(|q| (4..=40).contains(&len16(q))) {
        return q.to_string();
    }
    if let Some(h1) = opt(&i["current"], "h1").map(trim).filter(|h| !h.is_empty()) {
        if len16(h1) <= 45 && !re(&HOME, r"(?i)^(home|welcome)").is_match(h1) {
            return h1.to_string();
        }
    }
    let f = first_phrase(opt(&i["business"], "offerings"));
    if f.is_empty() {
        s(&i["business"], "name").to_string()
    } else {
        f
    }
}

/// templateTitles(): a plain title and description from the page's topic, the place and the name.
pub fn template_titles(i: &Value) -> (String, String) {
    let b = &i["business"];
    let name = s(b, "name");
    let topic = cap(trim(&collapse_spaces(&topic_of(i))));
    let place = strings(b.get("locations")).first().map(|l| trim(l.split(',').next().unwrap_or_default()).to_string()).unwrap_or_default();
    let with_place = if !place.is_empty() && !topic.to_lowercase().contains(&place.to_lowercase()) { format!("{topic} in {place}") } else { topic.clone() };
    let named = if topic.to_lowercase().contains(&name.to_lowercase()) { with_place.clone() } else { format!("{with_place} | {name}") };
    let title = fit(if len16(&named) <= TITLE_MAX { &named } else { &with_place }, TITLE_MAX);
    let offer = match opt(b, "offerings").filter(|x| !x.is_empty()) {
        Some(o) => first_phrase(Some(o)).to_lowercase(),
        None => topic.to_lowercase(),
    };
    let who = opt(b, "customers").filter(|x| !x.is_empty()).map(|c| format!(" for {}", first_phrase(Some(c)).to_lowercase())).unwrap_or_default();
    let sentence = format!("{name} offers {offer}{who}{}.", if place.is_empty() { String::new() } else { format!(" in {place}") });
    let next = " See what we do and get in touch today.";
    let description = fit(&if len16(&sentence) + len16(next) <= DESCRIPTION_MAX { format!("{sentence}{next}") } else { sentence }, DESCRIPTION_MAX);
    (title, description)
}

/// counted(): "Title before (23 characters): Home".
pub fn counted(label: &str, t: Option<&str>) -> String {
    let t = t.unwrap_or_default();
    format!("{label} ({} characters): {}", len16(t), if t.is_empty() { "none" } else { t })
}
