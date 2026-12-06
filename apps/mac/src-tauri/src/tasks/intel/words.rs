//! What the engine's rules read words and numbers by: a team's terms (packages/leads/src/intent/terms.ts), the
//! signal kinds and their weights (intent/kinds.ts, intent/learn.ts), freshness decay (intel/decay.ts), bands and
//! trends (intel/bands.ts) and verification (intel/taxonomy.ts).

use std::collections::{BTreeMap, HashMap, HashSet};

use serde_json::{json, Map, Value};

use super::{date_parse, jn, len16, round, round2, squash, trim};
use crate::js_re;
use crate::tasks::js;

// ---------------------------------------------------------------- terms (intent/terms.ts)

/// A phrase and its stemmed words.
#[derive(Debug, Clone, PartialEq)]
pub struct Term {
    pub phrase: String,
    pub words: Vec<String>,
}

const STOP: &str = "a an and or the of for to in on at by with from our your we you us it its is are be as that this these those all any per via plus more most new other others etc services service solutions solution small business businesses company companies help helping people team local software platform platforms app apps tool tools consulting consultancy agency system systems product products online digital";

fn stop() -> &'static HashSet<&'static str> {
    static S: std::sync::OnceLock<HashSet<&'static str>> = std::sync::OnceLock::new();
    S.get_or_init(|| STOP.split(' ').collect())
}

/// A rough English stem, so "returns" matches "return" and "bookkeepers" matches "bookkeeper".
pub fn stem(word: &str) -> String {
    let w = word.to_lowercase();
    let n = len16(&w);
    if n > 5 && w.ends_with("ies") {
        return format!("{}y", &w[..w.len() - 3]);
    }
    if n > 4 && ["ches", "shes", "xes", "sses"].iter().any(|s| w.ends_with(s)) {
        return w[..w.len() - 2].to_string();
    }
    if n > 3 && w.ends_with('s') && !w.ends_with("ss") && !w.ends_with("us") && !w.ends_with("is") {
        return w[..w.len() - 1].to_string();
    }
    w
}

/// `text.match(/[\p{L}\p{N}][\p{L}\p{N}+#&.-]*/gu)`.
pub fn word_tokens(text: &str) -> Vec<&str> {
    js_re!(r"[\p{L}\p{N}][\p{L}\p{N}+#&.-]*").find_iter(text).map(|m| m.as_str()).collect()
}

/// A token without trailing dots and hyphens.
pub fn untail(t: &str) -> &str {
    t.trim_end_matches(['.', '-'])
}

fn words_of(text: &str) -> Vec<String> {
    word_tokens(&text.to_lowercase()).into_iter().map(|w| untail(w).to_string()).collect()
}

/// The phrase as typed, cleaned: one space, no leading bullets or trailing punctuation, at most 60 characters.
pub fn clean_phrase(raw: &str) -> String {
    let s = squash(raw);
    let s = js_re!(r"^[\s\-–•*·:]+|[\s.;:,]+$").replace_all(&s, "");
    super::cut(trim(&s), 60)
}

/// An acronym as typed ("HR", "IT"): 2 to 5 characters, all capitals, with a letter.
pub fn is_acronym(t: &str) -> bool {
    let n = len16(t);
    (2..=5).contains(&n) && t == t.to_uppercase() && t.chars().any(char::is_alphabetic)
}

fn term_from(raw: &str) -> Option<Term> {
    let phrase = clean_phrase(raw);
    if len16(&phrase) < 2 {
        return None;
    }
    let mut words: Vec<String> = Vec::new();
    let mut acronyms = 0;
    for tok in word_tokens(&phrase) {
        let t = untail(tok);
        let w = t.to_lowercase();
        if is_acronym(t) {
            acronyms += 1;
            words.push(w);
        } else if len16(&w) >= 2 && !stop().contains(w.as_str()) {
            words.push(stem(&w));
        }
    }
    let unique = dedupe(words);
    if unique.is_empty() || unique.len() > 4 {
        return None;
    }
    if unique.len() == 1 && len16(&unique[0]) < 3 && acronyms == 0 {
        return None;
    }
    Some(Term { phrase, words: unique })
}

/// `[...new Set(xs)]`.
pub fn dedupe(xs: Vec<String>) -> Vec<String> {
    let mut seen = HashSet::new();
    xs.into_iter().filter(|x| seen.insert(x.clone())).collect()
}

/// Offerings from the business profile's free text: one per line, comma, semicolon or "and".
pub fn offerings_from(text: Option<&str>) -> Vec<String> {
    let Some(text) = text.filter(|t| !trim(t).is_empty()) else { return vec![] };
    let mut order: Vec<String> = Vec::new();
    let mut last: HashMap<String, String> = HashMap::new();
    for part in js_re!(r"\r?\n|[;,•·]|\s+(?:and|&)\s+|\.\s+", i).split(text) {
        let p = js_re!(r"^\s*(we\s+(offer|do|provide|sell)|offering|offerings)\s*:?\s*", i).replace(part, "");
        let p = js_re!(r"\s*\bfor\b.*$", i).replace(&p, "");
        let p = trim(&p).to_string();
        let n = len16(&p);
        if !(2..=60).contains(&n) {
            continue;
        }
        let key = p.to_lowercase();
        if !last.contains_key(&key) {
            order.push(key.clone());
        }
        last.insert(key, p);
    }
    order.into_iter().take(20).map(|k| last.remove(&k).unwrap_or_default()).collect()
}

/// The workspace's terms: its keywords first, then its offerings, at most 40.
pub fn intent_terms(keywords: &[String], offerings: Option<&str>) -> Vec<Term> {
    let mut seen = HashSet::new();
    let mut out = Vec::new();
    for raw in keywords.iter().cloned().chain(offerings_from(offerings)) {
        let Some(t) = term_from(&raw) else { continue };
        if !seen.insert(t.words.join(" ")) {
            continue;
        }
        out.push(t);
        if out.len() >= 40 {
            break;
        }
    }
    out
}

/// True when every word of the term appears in the text (as whole words, roughly stemmed).
pub fn term_matches(term: &Term, text: &str) -> bool {
    if text.is_empty() {
        return false;
    }
    let have: HashSet<String> = words_of(text).iter().map(|w| stem(w)).collect();
    term.words.iter().all(|w| have.contains(w))
}

/// Whether any of one phrase's terms is in the text (`intentTerms({ keywords: [p] }).some(termMatches)`).
pub fn phrase_matches(phrase: &str, text: &str) -> bool {
    intent_terms(&[phrase.to_string()], None).iter().any(|t| term_matches(t, text))
}

// ---------------------------------------------------------------- kinds and weights (intent/kinds.ts, learn.ts)

pub const SIGNAL_KINDS: [&str; 19] = [
    "funding",
    "leadership",
    "expansion",
    "budget",
    "hiring",
    "launch",
    "advertising",
    "tool_change",
    "engagement",
    "news",
    "website_change",
    "registry",
    "tender",
    "financials",
    "mention",
    "compliance",
    "competitor",
    "new_in_role",
    "job_change",
];

pub fn is_signal_kind(k: &str) -> bool {
    SIGNAL_KINDS.contains(&k)
}

/// Base intent strength per kind (0..1); None for a kind this list doesn't know.
pub fn default_strength(kind: &str) -> Option<f64> {
    Some(match kind {
        "funding" => 0.95,
        "leadership" => 0.85,
        "expansion" | "budget" => 0.8,
        "hiring" | "advertising" => 0.7,
        "launch" => 0.55,
        "tool_change" => 0.65,
        "engagement" | "competitor" => 0.6,
        "news" | "mention" => 0.45,
        "website_change" => 0.4,
        "registry" => 0.3,
        "tender" => 0.9,
        "financials" => 0.5,
        "compliance" => 0.35,
        "new_in_role" => 0.75,
        "job_change" => 0.8,
        _ => return None,
    })
}

pub fn clamp01(n: f64) -> f64 {
    if n.is_finite() {
        n.clamp(0.0, 1.0)
    } else {
        0.0
    }
}

/// A workspace's weights per kind.
pub type Weights = BTreeMap<String, f64>;

/// The weight in force for a kind: the workspace's own, then a learned one, then the default.
pub fn weight_for(kind: &str, manual: &Weights, learned: &Weights) -> f64 {
    if let Some(m) = manual.get(kind).filter(|m| m.is_finite()) {
        return clamp01(*m);
    }
    if let Some(l) = learned.get(kind).filter(|l| l.is_finite()) {
        return clamp01(*l);
    }
    default_strength(kind).unwrap_or(0.5)
}

/// `typeof v === "string" && v.trim() ? Number(v) : v`, as a finite number.
pub fn num_or_text(v: &Value) -> Option<f64> {
    let n = match v {
        Value::String(s) if !trim(s).is_empty() => js::number(Some(v)),
        Value::Number(n) => n.as_f64()?,
        _ => return None,
    };
    let _ = v;
    n.is_finite().then_some(n)
}

/// A weights object from a form or the database: known kinds, numbers 0..1, rounded to 2 places.
pub fn clean_weights(raw: &Value) -> Weights {
    let mut out = Weights::new();
    let Some(o) = raw.as_object() else { return out };
    for (k, v) in o {
        if let (true, Some(n)) = (is_signal_kind(k), num_or_text(v)) {
            out.insert(k.clone(), round2(clamp01(n)));
        }
    }
    out
}

pub fn weights_json(w: &Weights) -> Value {
    Value::Object(w.iter().map(|(k, v)| (k.clone(), jn(*v))).collect())
}

pub const MIN_DEALS: usize = 20;
pub const MIN_EACH_OUTCOME: usize = 3;
pub const MIN_KIND_DEALS: usize = 3;
pub const LOOKBACK_DAYS: f64 = 180.0;

/// Weights learned from a workspace's own won and lost deals (learn.ts learnWeights): Ok(learned JSON) or
/// Err((reason, deals)).
pub fn learn_weights(deals: &[(String, bool, String)], signals: &[(String, String, String)], now_ms: f64) -> Result<Value, (String, usize)> {
    let closed: Vec<(&str, bool, f64)> = deals.iter().filter_map(|(c, w, at)| date_parse(at).map(|t| (c.as_str(), *w, t))).collect();
    let won = closed.iter().filter(|d| d.1).count();
    let lost = closed.len() - won;
    if closed.len() < MIN_DEALS {
        return Err((format!("Needs {MIN_DEALS} won or lost deals; there are {}.", closed.len()), closed.len()));
    }
    if won < MIN_EACH_OUTCOME || lost < MIN_EACH_OUTCOME {
        return Err((format!("Needs at least {MIN_EACH_OUTCOME} won and {MIN_EACH_OUTCOME} lost deals."), closed.len()));
    }
    let mut by_company: HashMap<&str, Vec<(&str, f64)>> = HashMap::new();
    for (c, k, at) in signals {
        let Some(t) = date_parse(at) else { continue };
        if !is_signal_kind(k) {
            continue;
        }
        by_company.entry(c.as_str()).or_default().push((k.as_str(), t));
    }
    let mut counts: BTreeMap<&str, (usize, usize)> = BTreeMap::new();
    for (c, w, end) in &closed {
        let start = end - LOOKBACK_DAYS * 86_400_000.0;
        let kinds: HashSet<&str> = by_company.get(c).map(|v| v.iter().filter(|s| s.1 >= start && s.1 <= *end).map(|s| s.0).collect()).unwrap_or_default();
        for k in kinds {
            let e = counts.entry(k).or_default();
            e.0 += 1;
            if *w {
                e.1 += 1;
            }
        }
    }
    let base = (won as f64 + 1.0) / (closed.len() as f64 + 2.0);
    let mut weights = Map::new();
    let mut kinds = Map::new();
    // Kinds are lower-case words with underscores: localeCompare and byte order agree on them.
    for (k, (n, w)) in counts {
        if n < MIN_KIND_DEALS {
            continue;
        }
        let raw = (w as f64 + 1.0) / (n as f64 + 2.0) / base;
        let shrunk = 1.0 + (raw - 1.0) * (n as f64 / (n as f64 + 5.0));
        let lift = round2(shrunk.clamp(0.5, 1.5));
        kinds.insert(k.into(), json!({ "deals": n, "won": w, "lift": jn(lift) }));
        weights.insert(k.into(), jn(round2(clamp01(default_strength(k).unwrap_or(0.5) * lift).max(0.05))));
    }
    Ok(json!({ "weights": weights, "deals": closed.len(), "won": won, "lost": lost, "kinds": kinds, "at": js::iso(now_ms) }))
}

// ---------------------------------------------------------------- decay (intel/decay.ts)

pub const DECAY_BUCKETS: [f64; 5] = [7.0, 30.0, 60.0, 90.0, 180.0];
pub const DEFAULT_DECAY: [f64; 6] = [100.0, 85.0, 65.0, 40.0, 20.0, 5.0];
pub type Profiles = BTreeMap<String, Vec<f64>>;

fn is_profile(v: &[Option<f64>]) -> bool {
    if v.len() != 6 {
        return false;
    }
    let mut prev = 101.0;
    for x in v {
        let Some(x) = x else { return false };
        if !x.is_finite() || *x < 0.0 || *x > 100.0 || *x > prev {
            return false;
        }
        prev = *x;
    }
    true
}

/// Valid profiles only (six never-rising percentages under a kind-like key).
pub fn clean_profiles(raw: &Value) -> Profiles {
    let mut out = Profiles::new();
    let Some(o) = raw.as_object() else { return out };
    for (k, v) in o {
        let Some(a) = v.as_array() else { continue };
        let nums: Vec<Option<f64>> = a
            .iter()
            .map(|x| match x {
                Value::String(s) if !trim(s).is_empty() => Some(js::number(Some(x))),
                Value::Number(n) => n.as_f64(),
                _ => None,
            })
            .collect();
        if js_re!(r"^[a-z_]{1,40}$").is_match(k) && is_profile(&nums) {
            out.insert(k.clone(), nums.into_iter().map(|x| round(x.unwrap_or(0.0))).collect());
        }
    }
    out
}

pub fn kind_decay(kind: &str) -> Option<[f64; 6]> {
    Some(match kind {
        "financials" | "compliance" => [100.0, 100.0, 95.0, 90.0, 80.0, 60.0],
        "competitor" => [100.0, 95.0, 90.0, 85.0, 70.0, 50.0],
        "tender" => [100.0, 100.0, 95.0, 85.0, 50.0, 10.0],
        "mention" => [100.0, 80.0, 50.0, 30.0, 10.0, 5.0],
        "new_in_role" | "job_change" => [100.0, 100.0, 85.0, 60.0, 10.0, 0.0],
        _ => return None,
    })
}

pub fn profile_for(kind: &str, profiles: &Profiles) -> Vec<f64> {
    if let Some(p) = profiles.get(kind) {
        return p.clone();
    }
    if let Some(p) = kind_decay(kind) {
        return p.to_vec();
    }
    profiles.get("default").cloned().unwrap_or_else(|| DEFAULT_DECAY.to_vec())
}

pub fn age_days(at: Option<&str>, now_ms: f64) -> Option<f64> {
    let t = date_parse(at.filter(|a| !a.is_empty())?)?;
    Some((now_ms - t) / 86_400_000.0)
}

pub fn bucket_of(days: f64) -> usize {
    if days < -1.0 {
        return 5;
    }
    DECAY_BUCKETS.iter().position(|b| days <= *b).unwrap_or(5)
}

pub fn decay_factor(at: Option<&str>, now_ms: f64, profile: &[f64]) -> f64 {
    match age_days(at, now_ms) {
        None => 0.5,
        Some(days) => profile.get(bucket_of(days)).copied().unwrap_or(0.0) / 100.0,
    }
}

/// How much a signal still counts: fully until a known end date (a tender's deadline), else the profile's decay.
pub fn signal_freshness(at: Option<&str>, now_ms: f64, profile: &[f64], fresh_until: Option<&str>) -> f64 {
    if let Some(until) = fresh_until.filter(|u| !u.is_empty()).and_then(date_parse) {
        return if now_ms <= until { 1.0 } else { 0.0 };
    }
    decay_factor(at, now_ms, profile)
}

pub fn freshness_label(days: Option<f64>) -> String {
    let Some(days) = days else { return "No dated evidence".into() };
    if days < 1.0 {
        "Today".into()
    } else if days < 2.0 {
        "Yesterday".into()
    } else if days <= 30.0 {
        format!("{} days ago", days.floor())
    } else if days <= 180.0 {
        format!("{} month{} ago", (days / 30.0).floor(), if days >= 60.0 { "s" } else { "" })
    } else {
        "Over six months ago".into()
    }
}

// ---------------------------------------------------------------- bands and trends (intel/bands.ts)

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Bands {
    pub very_high: f64,
    pub high: f64,
    pub medium: f64,
    pub low: f64,
}

pub const DEFAULT_BANDS: Bands = Bands { very_high: 80.0, high: 60.0, medium: 40.0, low: 20.0 };

pub fn clean_bands(raw: &Value) -> Bands {
    let mut out = DEFAULT_BANDS;
    if let Some(o) = raw.as_object() {
        for (k, slot) in [("very_high", &mut out.very_high), ("high", &mut out.high), ("medium", &mut out.medium), ("low", &mut out.low)] {
            let v = match o.get(k) {
                Some(Value::String(_)) => Some(js::number(o.get(k))),
                Some(Value::Number(n)) => n.as_f64(),
                _ => None,
            };
            if let Some(v) = v.filter(|v| v.is_finite() && *v >= 1.0 && *v <= 100.0) {
                *slot = round(v);
            }
        }
    }
    if out.very_high > out.high && out.high > out.medium && out.medium > out.low {
        out
    } else {
        DEFAULT_BANDS
    }
}

pub fn band_of(score: Option<f64>, t: &Bands) -> Option<&'static str> {
    let s = score.filter(|s| s.is_finite())?;
    Some(if s >= t.very_high {
        "very_high"
    } else if s >= t.high {
        "high"
    } else if s >= t.medium {
        "medium"
    } else if s >= t.low {
        "low"
    } else {
        "very_low"
    })
}

pub const SPIKE_POINTS: f64 = 25.0;
pub const MOVE_POINTS: f64 = 5.0;

/// The trend of today's intent score against the daily history (today's own row ignored). None without a score.
pub fn trend_of(history: &[(String, Option<f64>)], current: Option<f64>, now_ms: f64) -> Option<&'static str> {
    let current = current.filter(|c| c.is_finite())?;
    let today = &js::iso(now_ms)[..10];
    let mut past: Vec<(f64, f64)> = history
        .iter()
        .filter(|(d, _)| super::cmp16(d, today).is_lt())
        .filter_map(|(d, v)| date_parse(&format!("{d}T00:00:00Z")).map(|t| (t, v.filter(|v| *v > 0.0).unwrap_or(0.0))))
        .collect();
    past.sort_by(|a, b| a.0.partial_cmp(&b.0).unwrap_or(std::cmp::Ordering::Equal));
    let ago = |t: f64| (now_ms - t) / 86_400_000.0;
    if !past.iter().any(|h| h.1 > 0.0) {
        return Some(if current > 0.0 { "new" } else { "stable" });
    }
    let last_positive = past.iter().rev().find(|h| h.1 > 0.0);
    if current > 0.0 && last_positive.is_some_and(|h| ago(h.0) >= 30.0) {
        return Some("renewed");
    }
    let week: Vec<f64> = past.iter().filter(|h| ago(h.0) <= 7.0).map(|h| h.1).collect();
    if let Some(min) = week.iter().copied().reduce(f64::min) {
        if current - min >= SPIKE_POINTS {
            return Some("spike");
        }
    }
    let r = past.iter().rev().find(|h| ago(h.0) >= 14.0).unwrap_or(&past[0]);
    let delta = current - r.1;
    Some(if delta >= MOVE_POINTS {
        "rising"
    } else if delta <= -MOVE_POINTS {
        "falling"
    } else {
        "stable"
    })
}

// ---------------------------------------------------------------- verification (intel/taxonomy.ts)

pub fn is_verification(v: &str) -> bool {
    matches!(v, "verified" | "reported" | "estimated" | "inferred" | "unverified")
}

pub fn verification_confidence(v: &str) -> f64 {
    match v {
        "verified" => 0.9,
        "reported" => 0.7,
        "estimated" | "inferred" => 0.5,
        _ => 0.3,
    }
}

pub fn is_category(v: &str) -> bool {
    matches!(
        v,
        "funding" | "procurement" | "leadership" | "hiring" | "growth" | "product" | "marketing" | "technology" | "engagement" | "news" | "web" | "registry" | "financials" | "social" | "compliance" | "competition" | "other"
    )
}

pub use crate::tasks::intel_alerts::category_of;
