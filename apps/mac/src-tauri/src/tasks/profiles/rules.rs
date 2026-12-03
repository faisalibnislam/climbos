//! The profile's rules (packages/leads/src/profile/rules.ts): what the pages say in so many words. Each value keeps
//! the line it was read from as its quote.

use fancy_regex::Regex;

use super::evidence::{at16, index_of, len16, snippet, unique_items};
use super::types::{Fields, ProfileField, ProfilePage, SourcedItem, CUSTOMER_SIZES, SERVED_INDUSTRIES};
use super::words::*;
use crate::tasks::intel::topic_groups::text_language;
use crate::tasks::outreach::js;

#[derive(Debug, Clone)]
pub struct Line {
    pub text: String,
    pub url: String,
    pub kind: String,
    pub weight: f64,
}

fn kind_weight(kind: &str) -> f64 {
    match kind {
        "home" | "about" => 1.5,
        "products" | "services" | "solutions" => 1.2,
        "contact" => 0.6,
        "other" => 0.8,
        _ => 1.0,
    }
}

/// A match as JavaScript reports it: (index, length) in UTF-16 units.
pub fn find(re: &Regex, s: &str) -> Option<(usize, usize)> {
    let m = re.find(s).ok().flatten()?;
    Some((at16(s, m.start()), len16(m.as_str())))
}

pub fn test(re: &Regex, s: &str) -> bool {
    re.is_match(s).unwrap_or(false)
}

/// `profileLines(pages)`.
pub fn profile_lines(pages: &[ProfilePage]) -> Vec<Line> {
    let mut out = Vec::new();
    for p in pages {
        let w = kind_weight(&p.kind);
        let mk = |text: &str, weight: f64| Line { text: text.to_string(), url: p.url.clone(), kind: p.kind.clone(), weight };
        if let Some(t) = p.title.as_deref().filter(|t| !t.is_empty()) {
            out.push(mk(t, w * 1.5));
        }
        if let Some(d) = p.description.as_deref().filter(|d| !d.is_empty()) {
            out.push(mk(d, w * 1.5));
        }
        for l in &p.lines {
            if (3..=2000).contains(&len16(l)) {
                out.push(mk(l, w));
            }
        }
    }
    out
}

fn item(value: &str, l: &Line, m: Option<(usize, usize)>) -> SourcedItem {
    let (start, end) = match m {
        Some((i, n)) => (i, i + n),
        None => (0, len16(&l.text)),
    };
    SourcedItem { value: value.to_string(), url: l.url.clone(), quote: snippet(&l.text, start, Some(end)) }
}

fn round2(x: f64) -> f64 {
    (x * 100.0 + 0.5).floor() / 100.0
}

fn field(items: Vec<SourcedItem>, confidence: f64, stated: bool) -> Option<ProfileField> {
    (!items.is_empty()).then(|| ProfileField { items: unique_items(&items), confidence: round2(confidence), method: "rules".into(), model: None, stated })
}

// ---------------------------------------------------------------- languages

fn lang_code(v: &str) -> String {
    let lower = v.to_lowercase();
    let c = lower.split(['-', '_']).next().unwrap_or("").to_string();
    if c == "nb" || c == "nn" {
        "no".into()
    } else {
        c
    }
}

pub fn rule_languages(pages: &[ProfilePage]) -> Option<ProfileField> {
    let mut items = Vec::new();
    for p in pages {
        if let Some(lang) = p.lang.as_deref().filter(|l| l.len() >= 2 && l.chars().take(2).all(|c| c.is_ascii_alphabetic())) {
            items.push(SourcedItem { value: lang_code(lang), url: p.url.clone(), quote: format!("<html lang=\"{lang}\">") });
        }
        for h in &p.hreflang {
            if h.to_lowercase() != "x-default" {
                items.push(SourcedItem { value: lang_code(h), url: p.url.clone(), quote: format!("hreflang=\"{h}\"") });
            }
        }
    }
    if !items.is_empty() {
        return field(items, 0.95, true);
    }
    let home = pages.first()?;
    let text = home.lines.join(" ");
    if len16(&text) < 200 {
        return None;
    }
    let line = home.lines.iter().find(|l| len16(l) >= 40).or(home.lines.first())?;
    Some(ProfileField { items: vec![SourcedItem { value: text_language(&text), url: home.url.clone(), quote: snippet(line, 0, None) }], confidence: 0.6, method: "rules".into(), model: None, stated: false })
}

// ---------------------------------------------------------------- certifications

pub fn rule_certifications(lines: &[Line], pages: &[ProfilePage]) -> Option<ProfileField> {
    let mut items = Vec::new();
    let footers: Vec<Line> = pages.iter().flat_map(|p| p.footer.iter().flatten().map(|t| Line { text: t.clone(), url: p.url.clone(), kind: p.kind.clone(), weight: 0.5 })).collect();
    for l in lines.iter().chain(footers.iter()) {
        if len16(&l.text) > 600 {
            continue;
        }
        for (name, re) in certifications() {
            let Some(m) = find(re, &l.text) else { continue };
            if test(service_cue(), &l.text) {
                continue;
            }
            if !test(hold_cue(), &l.text) && l.kind != "certifications" {
                continue;
            }
            items.push(item(name, l, Some(m)));
        }
    }
    let plus = items.iter().any(|i| i.value == "Cyber Essentials Plus");
    field(items.into_iter().filter(|i| !(i.value == "Cyber Essentials" && plus)).collect(), 0.85, true)
}

// ---------------------------------------------------------------- business model

#[derive(Debug, Clone)]
pub struct ModelVote {
    pub model: &'static str,
    pub score: f64,
    pub line: usize,
    pub m: (usize, usize),
}

/// `businessModelVotes(lines)`.
pub fn business_model_votes(lines: &[Line]) -> Vec<ModelVote> {
    let mut votes: Vec<ModelVote> = Vec::new();
    for (li, l) in lines.iter().enumerate() {
        if len16(&l.text) > 800 || l.kind == "customers" || l.kind == "industries" {
            continue;
        }
        for (model, strong, weak) in model_cues() {
            let s = find(strong, &l.text);
            let w = if s.is_some() { None } else { weak.as_ref().and_then(|w| find(w, &l.text)) };
            let Some(m) = s.or(w) else { continue };
            let add = (if s.is_some() { 2.0 } else { 0.5 }) * l.weight;
            match votes.iter_mut().find(|v| v.model == *model) {
                None => votes.push(ModelVote { model, score: add, line: li, m }),
                Some(v) => {
                    v.score += add;
                    if s.is_some() && find(strong, &lines[v.line].text).is_none() {
                        v.line = li;
                        v.m = m;
                    }
                }
            }
        }
    }
    votes.sort_by(|a, b| b.score.partial_cmp(&a.score).unwrap_or(std::cmp::Ordering::Equal));
    votes
}

fn self_re() -> &'static Regex {
    jre!(r"\b(we are|we're|is an?|are an?|as an?|wir sind|ist ein|nous sommes|est une?|somos|es una?|wij zijn|is een|siamo)\b", "i")
}

pub fn rule_business_model(lines: &[Line]) -> (Option<ProfileField>, Vec<ModelVote>) {
    let votes = business_model_votes(lines);
    let (Some(top), second) = (votes.first(), votes.get(1)) else { return (None, votes) };
    if top.score < 3.0 || second.is_some_and(|s| top.score < s.score * 1.6) {
        return (None, votes);
    }
    let conf = 0.9f64.min(0.5 + 0.1 * (top.score - second.map(|s| s.score).unwrap_or(0.0)));
    let l = &lines[top.line];
    let f = field(vec![item(top.model, l, Some(top.m))], conf, test(self_re(), &l.text));
    (f, votes)
}

// ---------------------------------------------------------------- audience and sizes

pub fn rule_audience(lines: &[Line]) -> Option<ProfileField> {
    let (mut b2b, mut b2c): (Vec<usize>, Vec<usize>) = (vec![], vec![]);
    for (i, l) in lines.iter().enumerate() {
        if len16(&l.text) > 600 {
            continue;
        }
        if test(audience_b2b(), &l.text) {
            b2b.push(i);
        }
        if test(audience_b2c(), &l.text) {
            b2c.push(i);
        }
    }
    let b: f64 = b2b.iter().map(|i| lines[*i].weight).sum();
    let c: f64 = b2c.iter().map(|i| lines[*i].weight).sum();
    if b < 1.5 && c < 1.5 {
        return None;
    }
    let value = if b >= 1.5 && c >= 1.5 && b.min(c) >= b.max(c) * 0.4 {
        "both"
    } else if b > c {
        "b2b"
    } else {
        "b2c"
    };
    let picked: Vec<usize> = match value {
        "both" => vec![b2b[0], b2c[0]],
        "b2b" => vec![b2b[0]],
        _ => vec![b2c[0]],
    };
    let items = picked
        .into_iter()
        .map(|i| {
            let l = &lines[i];
            let re = if value == "b2c" || (value == "both" && Some(&i) == b2c.first()) { audience_b2c() } else { audience_b2b() };
            item(value, l, find(re, &l.text))
        })
        .collect();
    Some(ProfileField { items, confidence: 0.65, method: "rules".into(), model: None, stated: false })
}

pub fn rule_sizes(lines: &[Line]) -> Option<ProfileField> {
    let mut items = Vec::new();
    for size in CUSTOMER_SIZES {
        let re = &size_cues().iter().find(|(n, _)| *n == size).expect("size cue").1;
        if let Some(l) = lines.iter().find(|x| len16(&x.text) <= 600 && test(re, &x.text) && (size == "consumers" || test(serve_context(), &x.text))) {
            items.push(item(size, l, find(re, &l.text)));
        }
    }
    field(items, 0.65, true)
}

// ---------------------------------------------------------------- industries served

pub fn rule_industries_served(lines: &[Line]) -> Option<ProfileField> {
    let mut counts: Vec<(&str, f64, usize, (usize, usize))> = Vec::new();
    for (li, l) in lines.iter().enumerate() {
        if len16(&l.text) > 400 {
            continue;
        }
        let list_page = l.kind == "industries" || l.kind == "customers";
        if !list_page && !test(serve_context(), &l.text) {
            continue;
        }
        for ind in SERVED_INDUSTRIES {
            let re = &served_cues().iter().find(|(n, _)| *n == ind).expect("served cue").1;
            let Some(m) = find(re, &l.text) else { continue };
            match counts.iter_mut().find(|c| c.0 == ind) {
                Some(c) => c.1 += l.weight,
                None => counts.push((ind, l.weight, li, m)),
            }
        }
    }
    let items: Vec<SourcedItem> = counts.iter().filter(|c| c.1 >= 1.5 || lines[c.2].kind == "industries").map(|c| item(c.0, &lines[c.2], Some(c.3))).collect();
    field(items.into_iter().take(10).collect(), 0.6, true)
}

// ---------------------------------------------------------------- customer types

fn who_re() -> &'static Regex {
    jre!(
        r"\b(?:for|serving|we (?:help|serve|support|work with)|helping|trusted by|our clients (?:are|include)|clients include|designed for|built for|made for|dedicated to)\s+((?:(?:small|local|independent|growing|ambitious|busy|modern|global|leading|national|international|private|public|medium|mid-?sized|large|the|and|&|of)\s+){0,3}(?:[a-z][a-z-]+s)(?:\s+(?:and|&)\s+[a-z][a-z-]+s)?)\b",
        "i"
    )
}

fn not_customers() -> &'static Regex {
    jre!(r"^(years|days|months|hours|us|ourselves|details|more|questions|results|services|products|solutions|reasons|things|ways|tips|news|updates|cookies|purposes|this|those|these|others|all|everyone|decades|generations|less|ages)$", "i")
}

pub fn rule_customer_types(lines: &[Line]) -> Option<ProfileField> {
    let mut items = Vec::new();
    for l in lines {
        if len16(&l.text) > 400 {
            continue;
        }
        let Ok(Some(c)) = who_re().captures(&l.text) else { continue };
        let whole = c.get(0).expect("match");
        let lower = c.get(1).map(|g| g.as_str()).unwrap_or("").to_lowercase();
        let phrase = js::trim(&js::replace_all(jre!(r"^(the|and|&|of)\s+", ""), &lower, "")).to_string();
        let last = phrase.split(js::is_space).next_back().unwrap_or("").to_string();
        if test(not_customers(), &last) || len16(&phrase) < 4 {
            continue;
        }
        items.push(item(&phrase, l, Some((at16(&l.text, whole.start()), len16(whole.as_str())))));
    }
    field(items.into_iter().take(6).collect(), 0.55, true)
}

// ---------------------------------------------------------------- what they sell

fn not_offer() -> &'static Regex {
    jre!(
        r"\b(contact|about|team|news|blog|cookie|privacy|login|cart|search|subscribe|follow|career|job|testimonial|review|faq|copyright|rights reserved|newsletter|address|phone|email|award|partner|client|customer|story|mission|vision|values|history|welcome|hello)\b",
        "i"
    )
}

pub fn rule_sells(pages: &[ProfilePage]) -> Option<ProfileField> {
    let mut items = Vec::new();
    for p in pages {
        if !matches!(p.kind.as_str(), "products" | "services" | "solutions") {
            continue;
        }
        for h in &p.headings {
            let t0 = js::trim(&js::collapse_spaces(h)).to_string();
            let t = t0.strip_suffix(':').or_else(|| t0.strip_suffix('.')).unwrap_or(&t0).to_string();
            let words = t.split(' ').count();
            let n = len16(&t);
            if !(1..=7).contains(&words) || !(4..=60).contains(&n) || test(jre!(r"[?!@|©]|\d{3,}", ""), &t) {
                continue;
            }
            if test(generic_heading(), &t) || test(not_offer(), &t) {
                continue;
            }
            let line = p.lines.iter().find(|x| x.contains(t.as_str())).cloned().unwrap_or_else(|| t.clone());
            items.push(SourcedItem { value: t, url: p.url.clone(), quote: snippet(&line, 0, None) });
        }
    }
    field(unique_items(&items).into_iter().take(8).collect(), 0.55, true)
}

// ---------------------------------------------------------------- locations and markets

pub fn rule_locations(pages: &[ProfilePage]) -> Option<ProfileField> {
    let mut items = Vec::new();
    for p in pages {
        let Some(addr) = p.address.as_deref().filter(|a| !a.is_empty()) else { continue };
        let a = crate::tasks::js::slice(js::trim(&js::collapse_spaces(addr)), 120);
        if len16(&a) < 6 {
            continue;
        }
        let first = js::trim(a.split(',').next().unwrap_or("")).to_string();
        if len16(&first) < 3 {
            continue;
        }
        let footer = p.footer.clone().unwrap_or_default();
        if let Some(line) = p.lines.iter().chain(footer.iter()).find(|l| len16(l) <= 300 && l.contains(first.as_str())) {
            let i = index_of(line, &first).unwrap_or(0);
            items.push(SourcedItem { value: a.clone(), url: p.url.clone(), quote: snippet(line, i, Some(i + len16(&first))) });
        }
    }
    field(items.into_iter().take(8).collect(), 0.8, true)
}

pub fn rule_markets(lines: &[Line]) -> Option<ProfileField> {
    let mut items = Vec::new();
    for l in lines {
        if len16(&l.text) > 400 || !test(market_cue(), &l.text) {
            continue;
        }
        for (name, re) in regions() {
            if let Some(m) = find(re, &l.text) {
                items.push(item(name, l, Some(m)));
            }
        }
        for (name, re) in countries() {
            if let Some(m) = find(re, &l.text) {
                items.push(item(name, l, Some(m)));
            }
        }
    }
    field(items.into_iter().take(10).collect(), 0.6, true)
}

// ---------------------------------------------------------------- summary

pub fn rule_summary(pages: &[ProfilePage]) -> Option<ProfileField> {
    for p in pages {
        if p.kind != "home" && p.kind != "about" {
            continue;
        }
        let Some(d) = p.description.as_deref().map(|d| js::trim(&js::collapse_spaces(d)).to_string()).filter(|d| !d.is_empty()) else { continue };
        if (50..=300).contains(&len16(&d)) && d.split(' ').count() >= 8 {
            return Some(ProfileField { items: vec![SourcedItem { value: d.clone(), url: p.url.clone(), quote: snippet(&d, 0, None) }], confidence: 0.7, method: "rules".into(), model: None, stated: true });
        }
    }
    None
}

/// `ruleProfile(pages)`: every rule-based field, and the business model's votes.
pub fn rule_profile(pages: &[ProfilePage]) -> (Fields, Vec<ModelVote>) {
    let lines = profile_lines(pages);
    let (bm, votes) = rule_business_model(&lines);
    let all = [
        ("summary", rule_summary(pages)),
        ("sells", rule_sells(pages)),
        ("customer_types", rule_customer_types(&lines)),
        ("industries_served", rule_industries_served(&lines)),
        ("audience", rule_audience(&lines)),
        ("sizes", rule_sizes(&lines)),
        ("business_model", bm),
        ("locations", rule_locations(pages)),
        ("markets", rule_markets(&lines)),
        ("certifications", rule_certifications(&lines, pages)),
        ("languages", rule_languages(pages)),
    ];
    (all.into_iter().filter_map(|(k, v)| v.map(|f| (k.to_string(), f))).collect(), votes)
}
