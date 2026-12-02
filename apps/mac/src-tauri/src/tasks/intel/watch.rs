//! The weekly site and job-board watch's rules (packages/leads/src/watch.ts change detection, hiring.ts summaries
//! and signals, intent/terms.ts matchJobs). Pure: the reading of sites and boards lives elsewhere.

use std::collections::HashSet;

use serde_json::{json, Value};
use sha2::{Digest, Sha256};

use super::signals::SignalDraft;
use super::words::{dedupe, term_matches, Term};
use super::{cmp16, cut, jn, len16, trim};
use crate::js_re;
use crate::tasks::js::locale_compare;

// ---------------------------------------------------------------- page snapshots (watch.ts)

/// Longest normalised text kept per page (the hash covers all of it).
pub const SNAPSHOT_CHARS: usize = 20_000;

#[derive(Debug, Clone, PartialEq)]
pub struct PageSnapshot {
    /// "home", "pricing" or "careers".
    pub kind: String,
    pub url: String,
    pub hash: String,
    pub content: String,
}

/// The clean-up applied to a page's joined text nodes: no-break and zero-width spaces, copyright years and long
/// random tokens out, whitespace collapsed.
pub fn clean_page_text(joined: &str) -> String {
    let s = js_re!("[\u{A0}\u{200B}]").replace_all(joined, " ");
    let s = js_re!(r"(©|&copy;|copyright)\s*(\d{4}\s*[-–]\s*)?\d{4}", i).replace_all(&s, "©");
    let s = js_re!(r"\b[A-Za-z0-9+/_=-]{32,}\b").replace_all(&s, " ");
    let s = js_re!(r"\s+").replace_all(&s, " ");
    trim(&s).to_string()
}

/// What a page's hash covers: its text, without numbers for the home page (counters and dates change every visit).
pub fn hash_basis(kind: &str, text: &str) -> String {
    if kind == "home" {
        js_re!(r"\d+").replace_all(text, "#").into_owned()
    } else {
        text.to_string()
    }
}

/// SHA-256 of the text, in lower-case hex.
pub fn hash_text(text: &str) -> String {
    Sha256::digest(text.as_bytes()).iter().map(|b| format!("{b:02x}")).collect()
}

/// What changed between two texts: the differing middle with a little context either side, or None when fewer than
/// `min_chars` characters changed. Counts in UTF-16 units, as JavaScript does.
pub fn change_snippet(before: &str, after: &str, min_chars: usize) -> Option<(String, String)> {
    let (context, max) = (60usize, 280usize);
    let b: Vec<u16> = before.encode_utf16().collect();
    let a: Vec<u16> = after.encode_utf16().collect();
    let mut p = 0;
    while p < b.len() && p < a.len() && b[p] == a[p] {
        p += 1;
    }
    let mut s = 0;
    while s < b.len() - p && s < a.len() - p && b[b.len() - 1 - s] == a[a.len() - 1 - s] {
        s += 1;
    }
    let changed = (b.len() - p - s) + (a.len() - p - s);
    if changed < min_chars {
        return None;
    }
    let cut_of = |t: &[u16]| {
        let from = p.saturating_sub(context);
        let to = t.len().min(t.len() - s + context);
        let mid = String::from_utf16_lossy(&t[from..to]);
        let mut mid = trim(&mid).to_string();
        let mut short = to < t.len();
        if len16(&mid) > max {
            mid = js_re!(r"\s+\S*$").replace(&cut(&mid, max), "").into_owned();
            short = true;
        }
        format!("{}{mid}{}", if from > 0 { "…" } else { "" }, if short { "…" } else { "" })
    };
    Some((cut_of(&b), cut_of(&a)))
}

fn page_title(kind: &str) -> &'static str {
    match kind {
        "home" => "Home page changed",
        "pricing" => "Pricing page changed",
        _ => "Careers page changed",
    }
}

fn page_reason(kind: &str) -> &'static str {
    match kind {
        "home" => "Changed their home page",
        "pricing" => "Changed their pricing page",
        _ => "Changed their careers page",
    }
}

/// A pricing change says more about buying than a home-page edit.
fn page_strength(kind: &str) -> f64 {
    match kind {
        "home" => 0.3,
        "pricing" => 0.5,
        _ => 0.45,
    }
}

/// Smallest change worth a signal: home pages shift a little all the time.
fn min_change(kind: &str) -> usize {
    match kind {
        "home" => 40,
        "pricing" => 12,
        _ => 20,
    }
}

/// A website-change signal when a watched page's text changed since the last snapshot (`prev`: hash and content).
/// The first snapshot of a page is no signal.
pub fn page_change_signal(prev: Option<(&str, &str)>, next: &PageSnapshot) -> Option<SignalDraft> {
    let (prev_hash, prev_content) = prev?;
    if prev_hash == next.hash {
        return None;
    }
    let snippet = change_snippet(prev_content, &next.content, min_change(&next.kind));
    if snippet.is_none() && len16(prev_content) < SNAPSHOT_CHARS && len16(&next.content) < SNAPSHOT_CHARS {
        return None;
    }
    let mut detail = json!({ "page": next.kind, "url": next.url });
    if let Some((b, a)) = snippet {
        detail["before"] = json!(b);
        detail["after"] = json!(a);
    }
    let mut s = SignalDraft::new("website_change", page_title(&next.kind), detail);
    s.reason = Some(page_reason(&next.kind).into());
    s.strength = Some(page_strength(&next.kind));
    s.source = Some("website".into());
    s.source_url = js_re!(r"^https?://").is_match(&next.url).then(|| next.url.clone());
    s.dedupe_key = Some(format!("page:{}:{}", next.kind, cut(&next.hash, 16)));
    Some(s)
}

// ---------------------------------------------------------------- hiring (hiring.ts)

/// One open role. `text` is a short excerpt of the description (never stored).
#[derive(Debug, Clone, PartialEq, Default)]
pub struct Job {
    pub title: String,
    pub department: Option<String>,
    pub location: Option<String>,
    pub text: Option<String>,
    pub url: Option<String>,
}

impl Job {
    pub fn from_json(v: &Value) -> Job {
        let s = |k: &str| v[k].as_str().map(str::to_string);
        Job { title: s("title").unwrap_or_default(), department: s("department"), location: s("location"), text: s("text"), url: s("url") }
    }
}

/// A job board (hiring.ts AtsBoard).
#[derive(Debug, Clone, PartialEq, Default)]
pub struct AtsBoard {
    pub provider: String,
    pub token: String,
    pub url: String,
    pub region: Option<String>,
    pub tld: Option<String>,
}

/// schema.org JobPosting data on the company's own careers page, as a board.
pub fn website_board(url: &str) -> AtsBoard {
    AtsBoard { provider: "website".into(), token: url.into(), url: url.into(), region: None, tld: None }
}

#[derive(Debug, Clone, PartialEq)]
pub struct Count {
    pub name: String,
    pub count: f64,
}

/// A company's job board, summarised (companies.hiring).
#[derive(Debug, Clone, PartialEq)]
pub struct HiringSummary {
    pub provider: String,
    pub board_url: String,
    pub open_roles: f64,
    /// True when the board has more roles than one read returns (counts are a floor).
    pub more: bool,
    pub departments: Vec<Count>,
    pub titles: Vec<String>,
    pub locations: Vec<Count>,
    /// Every distinct location of the open roles (up to 30), to spot new cities.
    pub cities: Option<Vec<String>>,
    pub checked_at: String,
}

fn counts_json(c: &[Count]) -> Value {
    Value::Array(c.iter().map(|c| json!({ "name": c.name, "count": jn(c.count) })).collect())
}

fn counts_of(v: &Value) -> Vec<Count> {
    v.as_array().map(|a| a.iter().map(|c| Count { name: c["name"].as_str().unwrap_or_default().into(), count: c["count"].as_f64().unwrap_or(0.0) }).collect()).unwrap_or_default()
}

impl HiringSummary {
    /// From companies.hiring (null or not an object: none).
    pub fn from_json(v: &Value) -> Option<HiringSummary> {
        if !v.is_object() {
            return None;
        }
        let s = |k: &str| v[k].as_str().unwrap_or_default().to_string();
        Some(HiringSummary {
            provider: s("provider"),
            board_url: s("board_url"),
            open_roles: v["open_roles"].as_f64().unwrap_or(0.0),
            more: v["more"].as_bool().unwrap_or(false),
            departments: counts_of(&v["departments"]),
            titles: super::strings(&v["titles"]),
            locations: counts_of(&v["locations"]),
            cities: v["cities"].as_array().map(|_| super::strings(&v["cities"])),
            checked_at: s("checked_at"),
        })
    }

    pub fn to_json(&self) -> Value {
        let mut v = json!({
            "provider": self.provider, "board_url": self.board_url, "open_roles": jn(self.open_roles), "more": self.more,
            "departments": counts_json(&self.departments), "titles": self.titles, "locations": counts_json(&self.locations),
        });
        if let Some(c) = &self.cities {
            v["cities"] = json!(c);
        }
        v["checked_at"] = json!(self.checked_at);
        v
    }
}

/// The `n` most common values (case aside, first spelling kept), most first, then by name.
fn top(values: &[Option<&str>], n: usize) -> Vec<Count> {
    let mut order: Vec<String> = Vec::new();
    let mut counts: std::collections::HashMap<String, Count> = std::collections::HashMap::new();
    for v in values.iter().flatten().filter(|v| !v.is_empty()) {
        let k = v.to_lowercase();
        match counts.get_mut(&k) {
            Some(c) => c.count += 1.0,
            None => {
                order.push(k.clone());
                counts.insert(k, Count { name: v.to_string(), count: 1.0 });
            }
        }
    }
    let mut out: Vec<Count> = order.into_iter().filter_map(|k| counts.remove(&k)).collect();
    out.sort_by(|a, b| b.count.total_cmp(&a.count).then_with(|| locale_compare(&a.name, &b.name)));
    out.truncate(n);
    out
}

pub fn summarise_jobs(jobs: &[Job], board: &AtsBoard, at: &str, more: bool, total: Option<f64>) -> HiringSummary {
    let depts: Vec<Option<&str>> = jobs.iter().map(|j| j.department.as_deref()).collect();
    let places: Vec<Option<&str>> = jobs.iter().map(|j| j.location.as_deref()).collect();
    let mut titles = dedupe(jobs.iter().map(|j| j.title.clone()).collect());
    titles.truncate(6);
    HiringSummary {
        provider: board.provider.clone(),
        board_url: board.url.clone(),
        open_roles: (jobs.len() as f64).max(total.unwrap_or(0.0)),
        more,
        departments: top(&depts, 5),
        titles,
        locations: top(&places, 5),
        cities: Some(top(&places, 30).into_iter().map(|c| c.name).collect()),
        checked_at: at.into(),
    }
}

pub fn provider_label(p: &str) -> &'static str {
    match p {
        "greenhouse" => "Greenhouse",
        "lever" => "Lever",
        "ashby" => "Ashby",
        "workable" => "Workable",
        "smartrecruiters" => "SmartRecruiters",
        "recruitee" => "Recruitee",
        "personio" => "Personio",
        "teamtailor" => "Teamtailor",
        "workday" => "Workday",
        "bamboohr" => "BambooHR",
        "breezy" => "Breezy HR",
        "pinpoint" => "Pinpoint",
        "rippling" => "Rippling",
        "jazzhr" => "JazzHR",
        "homerun" => "Homerun",
        "website" => "their careers page",
        _ => "undefined",
    }
}

fn roles(n: f64, more: bool) -> String {
    format!("{}{} open role{}", jn(n), if more { "+" } else { "" }, if n == 1.0 && !more { "" } else { "s" })
}

/// "12 open roles on Greenhouse (Engineering, Sales)."
pub fn describe_hiring(h: &HiringSummary) -> String {
    if h.open_roles == 0.0 {
        return format!("No open roles on their {} job board.", provider_label(&h.provider));
    }
    let depts: Vec<&str> = h.departments.iter().take(3).map(|d| d.name.as_str()).collect();
    let tail = if depts.is_empty() { String::new() } else { format!(" ({})", depts.join(", ")) };
    format!("{} on {}{tail}.", roles(h.open_roles, h.more), provider_label(&h.provider))
}

/// "Hiring 3 sales roles" when one department has most of the roles, else "Hiring: 12 open roles".
pub fn hiring_reason(h: &HiringSummary) -> String {
    if let Some(d) = h.departments.first() {
        if d.count >= 2.0 && d.count * 2.0 >= h.open_roles && len16(&d.name) <= 40 {
            return format!("Hiring {} {} roles", jn(d.count), d.name.to_lowercase());
        }
    }
    format!("Hiring: {}", roles(h.open_roles, h.more))
}

fn with_board(mut s: SignalDraft, next: &HiringSummary, key: String) -> SignalDraft {
    s.source = Some(next.provider.clone());
    s.source_url = Some(next.board_url.clone());
    s.event_at = Some(next.checked_at.clone());
    s.dedupe_key = Some(key);
    s
}

/// A hiring signal when a company starts hiring or clearly hires more (a surge is stronger). None otherwise.
pub fn hiring_signal(prev: Option<&HiringSummary>, next: Option<&HiringSummary>) -> Option<SignalDraft> {
    let next = next.filter(|n| n.open_roles > 0.0)?;
    let before = prev.map(|p| p.open_roles).unwrap_or(0.0);
    let detail = json!({
        "provider": next.provider, "board_url": next.board_url, "open_roles": jn(next.open_roles),
        "previous_open_roles": if prev.is_some() { jn(before) } else { Value::Null },
        "departments": counts_json(&next.departments[..next.departments.len().min(3)]),
        "titles": next.titles.iter().take(5).collect::<Vec<_>>(),
        "locations": counts_json(&next.locations[..next.locations.len().min(3)]),
    });
    let key = format!("hiring:{}:{}:{}", next.provider, cut(&next.checked_at, 10), jn(next.open_roles));
    let make = |title: String, reason: String, strength: f64| {
        let mut s = SignalDraft::new("hiring", title, detail.clone());
        s.reason = Some(reason);
        s.strength = Some(strength);
        with_board(s, next, key.clone())
    };
    if before <= 0.0 {
        let d = describe_hiring(next);
        let d = d.strip_suffix('.').unwrap_or(&d);
        return Some(make(format!("Hiring: {d}"), hiring_reason(next), 0.7));
    }
    let n = jn(next.open_roles);
    let b = jn(before);
    if next.open_roles >= before + 5f64.max((before * 0.5).ceil()) {
        return Some(make(format!("Hiring surge: {}, up from {b}", roles(next.open_roles, next.more)), format!("Hiring surge: {n} open roles, up from {b}"), 0.8));
    }
    if next.open_roles >= before + 3f64.max((before * 0.25).ceil()) {
        return Some(make(format!("Hiring more: {}, up from {b}", roles(next.open_roles, next.more)), format!("Hiring more: {n} open roles, up from {b}"), 0.7));
    }
    None
}

/// Job posts in cities the company didn't hire in before (at most 3; remote roles don't count), when last time's
/// cities are known.
pub fn new_city_signals(prev: Option<&HiringSummary>, next: Option<&HiringSummary>) -> Vec<SignalDraft> {
    let (Some(prev_cities), Some(next)) = (prev.and_then(|p| p.cities.as_ref()).filter(|c| !c.is_empty()), next) else { return vec![] };
    let Some(cities) = next.cities.as_ref().filter(|c| !c.is_empty()) else { return vec![] };
    let known: HashSet<String> = prev_cities.iter().map(|c| c.to_lowercase()).collect();
    cities
        .iter()
        .filter(|c| !known.contains(&c.to_lowercase()) && !js_re!(r"\b(remote|anywhere|hybrid|worldwide)\b", i).is_match(c))
        .take(3)
        .map(|city| {
            let mut s = SignalDraft::new("expansion", format!("Job posts in a new city: {city}"), json!({ "city": city, "board_url": next.board_url, "provider": next.provider }));
            s.reason = Some(format!("Hiring in a new city: {city}"));
            s.strength = Some(0.75);
            with_board(s, next, format!("jobs_city:{}", cut(&city.to_lowercase(), 120)))
        })
        .collect()
}

/// Job posts that mention a term (intent/terms.ts TermMatch).
#[derive(Debug, Clone, PartialEq)]
pub struct TermMatch {
    pub term: String,
    pub titles: Vec<String>,
    pub in_title: usize,
    pub roles: usize,
}

/// Per term, the posts that mention it: in a title or department, or in the descriptions of at least two posts
/// (unless nearly every post says it: that's how the company describes itself).
pub fn match_jobs(jobs: &[Job], terms: &[Term]) -> Vec<TermMatch> {
    let mut out = Vec::new();
    for term in terms {
        let in_title: Vec<usize> = (0..jobs.len()).filter(|&i| term_matches(term, &format!("{} {}", jobs[i].title, jobs[i].department.as_deref().unwrap_or("")))).collect();
        let in_text: Vec<usize> = (0..jobs.len()).filter(|i| !in_title.contains(i) && jobs[*i].text.as_deref().is_some_and(|t| !t.is_empty() && term_matches(term, t))).collect();
        let self_described = jobs.len() >= 4 && in_text.len() as f64 >= jobs.len() as f64 * 0.8;
        let hits: Vec<usize> = if !in_title.is_empty() {
            in_title.iter().copied().chain(if self_described { vec![] } else { in_text.clone() }).collect()
        } else if in_text.len() >= 2 && !self_described {
            in_text.clone()
        } else {
            vec![]
        };
        if !hits.is_empty() {
            let mut titles = dedupe(hits.iter().map(|&i| jobs[i].title.clone()).collect());
            titles.truncate(5);
            out.push(TermMatch { term: term.phrase.clone(), titles, in_title: in_title.len(), roles: hits.len() });
        }
    }
    out
}

/// Job posts that mention the problem the workspace solves: one hiring signal per matching term (at most 3).
pub fn problem_match_signals(matches: &[TermMatch], next: Option<&HiringSummary>) -> Vec<SignalDraft> {
    let Some(next) = next else { return vec![] };
    let mut sorted: Vec<&TermMatch> = matches.iter().collect();
    sorted.sort_by(|a, b| b.in_title.cmp(&a.in_title).then(b.roles.cmp(&a.roles)));
    sorted
        .into_iter()
        .take(3)
        .map(|m| {
            let n = m.roles;
            let plural = if n == 1 { "" } else { "s" };
            let shown = m.titles.iter().take(2).cloned().collect::<Vec<_>>().join(", ");
            let more = if m.titles.len() > 2 { ", …" } else { "" };
            let mut keys = m.titles.clone();
            keys.sort_by(|a, b| cmp16(a, b));
            let detail = json!({ "term": m.term, "titles": m.titles, "roles": n, "in_title": m.in_title, "board_url": next.board_url, "provider": next.provider });
            let mut s = SignalDraft::new("hiring", cut(&format!("Hiring for {}: {n} role{plural} ({shown}{more})", m.term), 300), detail);
            s.reason = Some(cut(&format!("Hiring for {}: {n} role{plural}", m.term), 200));
            s.strength = Some(if m.in_title > 0 { 0.85 } else { 0.7 });
            with_board(s, next, format!("hiring_match:{}:{}", cut(&m.term.to_lowercase(), 60), cut(&keys.join("|").to_lowercase(), 200)))
        })
        .collect()
}
