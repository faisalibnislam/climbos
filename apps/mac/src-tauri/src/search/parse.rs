//! The fast, deterministic reading of a smart-search query (packages/leads/src/search/parse.ts): patterns first
//! (sizes, revenue, founding years, dates, scores, time in role, distance, "at <company>", "using <tool>",
//! "without <tool>", flags), then the longest known phrases (lexicon.rs) with context rules deciding between
//! readings. What it is sure of becomes chips; what it isn't becomes a question with its best guess first; the rest
//! stays keywords. Its JSON is the TypeScript's, checked against data/parse-golden.json.
//!
//! JavaScript's look-aheads have no place in Rust's regex crate: the four patterns that use them (the place after
//! "near", a role in words, and the two readings of "new") match their fixed part with a regex and the rest by hand,
//! in the order a backtracking engine would try it.

use std::collections::{HashMap, HashSet};
use std::sync::OnceLock;
use std::time::Instant;

use regex::{Captures, Regex};

use super::js::{self, re, Day};
use super::lexicon::{self, base, fields_for, field_label, norm, page_label, tables, tech_key, Entry};
use super::places;
use super::types::{chip_id, Ambiguity, Chip, Choice, DynamicVocab, MeaningRequest, ParseResult, Range, APPLY_AT, ASK_AT};

#[derive(Clone, Copy, Debug, PartialEq, Eq, Default)]
pub enum Unit {
    #[default]
    Km,
    Mi,
}

impl Unit {
    pub fn name(self) -> &'static str {
        match self {
            Unit::Km => "km",
            Unit::Mi => "mi",
        }
    }
}

pub const KM_PER_MILE: f64 = 1.609344;
fn to_km(v: f64, u: Unit) -> f64 {
    if u == Unit::Mi {
        v * KM_PER_MILE
    } else {
        v
    }
}
fn from_km(km: f64, u: Unit) -> f64 {
    if u == Unit::Mi {
        km / KM_PER_MILE
    } else {
        km
    }
}

pub struct ParseOptions<'a> {
    pub page: &'a str,
    pub vocab: Option<&'a DynamicVocab>,
    /// "Now" in milliseconds since 1970 (UTC).
    pub now_ms: i64,
    /// Miles or kilometres for "near X" (the Mac's region).
    pub unit: Unit,
}

#[derive(Clone, Debug)]
pub struct Token {
    pub raw: String,
    pub n: String,
    /// Byte offsets of the whole word in the text.
    pub start: usize,
    pub end: usize,
    pub upper: bool,
    pub cap: bool,
}

/// Words with their places in the text. Hyphens and slashes split words ("C-suite" is "c suite").
pub fn tokenize(text: &str) -> Vec<Token> {
    static RES: OnceLock<(Regex, Regex, Regex, Regex)> = OnceLock::new();
    let (word, initials, has_upper, starts_upper) = RES.get_or_init(|| {
        (Regex::new(r"[\p{L}\p{N}][\p{L}\p{N}+#.'’]*").unwrap(), Regex::new(r"^(\p{L}\.)+$").unwrap(), Regex::new(r"\p{Lu}").unwrap(), Regex::new(r"^\p{Lu}").unwrap())
    });
    let mut out = Vec::new();
    for m in word.find_iter(text) {
        let mut raw = m.as_str();
        // A sentence's full stop isn't part of the word; "U.S." and "node.js" keep theirs.
        while raw.ends_with('.') && !initials.is_match(raw) {
            raw = &raw[..raw.len() - 1];
        }
        while raw.ends_with('\'') || raw.ends_with('’') {
            raw = &raw[..raw.len() - raw.chars().last().map_or(0, char::len_utf8)];
        }
        let n = norm(raw);
        if n.is_empty() {
            continue;
        }
        let upper = js::len16(raw) >= 2 && raw == raw.to_uppercase() && has_upper.is_match(raw);
        let cap = starts_upper.is_match(raw);
        for (i, part) in n.split(' ').enumerate() {
            out.push(Token { raw: if i == 0 { raw.to_string() } else { part.to_string() }, n: part.to_string(), start: m.start(), end: m.start() + raw.len(), upper, cap });
        }
    }
    out
}

const DAYS_WINDOWS: [f64; 5] = [7.0, 30.0, 90.0, 180.0, 365.0];
/// Signals keep these windows: a date phrase snaps up to the next one.
pub fn snap_days(d: f64) -> f64 {
    DAYS_WINDOWS.iter().copied().find(|w| d <= *w).unwrap_or(365.0)
}

// Pattern pieces over normalised words (lexicon.ts norm: no punctuation, lowercase, accents off).
const GT: &str = r"(?:more than|over|above|at least|greater than|min|minimum|mehr als|uber|ab|mindestens|plus de|au moins|mas de|al menos|piu di|almeno|meer dan|minstens|mais de|pelo menos|fler an|gt)";
const LT: &str = r"(?:under|less than|fewer than|below|up to|at most|max|maximum|weniger als|unter|bis zu|hochstens|moins de|jusqu a|menos de|hasta|meno di|fino a|minder dan|tot|ate|farre an|lt)";
const NUM: &str = r"(\d{1,3}(?: \d{3})+|\d+(?:\.\d+)?)(k|m|mm|mn|b|bn|thousand|million|millions|billion|billions|mio|mrd)?";
const EMP: &str = r"(?:employees|employee|staff|people|workers|headcount|emp|fte|ftes|mitarbeiter|mitarbeitern|mitarbeitende|angestellte|beschaftigte|salaries|employes|empleados|trabajadores|dipendenti|medewerkers|werknemers|funcionarios|empregados|anstallda)";
const REV: &str = r"(?:revenue|revenues|turnover|annual revenue|arr|umsatz|jahresumsatz|chiffre d affaires|facturacion|fatturato|omzet|faturamento|omsattning|sales)";
const YEAR: &str = r"((?:19|20)\d\d)";
const FOUNDED: &str = r"(?:founded|established|started|incorporated|gegrundet|fondee|fonde|fundada|fundado|fondata|fondato|opgericht|grundat)";
/// A window of time phrase (normalised words).
const WINDOW: &str = r"(this year|this month|this quarter|last year|last month|recently|lately|(?:the )?(?:last|past) (\d{1,3}) (days?|weeks?|months?|years?)|((?:19|20)\d\d))";
const NOT_AFTER_NEW: [&str; 24] = [
    "york", "zealand", "jersey", "orleans", "mexico", "hampshire", "delhi", "south wales", "brunswick", "haven", "caledonia", "compan", "business", "startup", "product", "office", "location", "website", "stack", "leadership", "executive", "hire at", "funding", "round",
];

fn unit_mult(u: &str) -> f64 {
    match u {
        "k" | "thousand" => 1e3,
        "m" | "mm" | "mn" | "million" | "millions" | "mio" => 1e6,
        "b" | "bn" | "billion" | "billions" | "mrd" => 1e9,
        _ => 1.0,
    }
}
fn num(n: &str, unit: Option<&str>) -> f64 {
    n.replace(' ', "").parse::<f64>().unwrap_or(f64::NAN) * unit.map_or(1.0, unit_mult)
}

/// A chip before it has its id, span and source.
#[derive(Clone, Debug)]
struct Part {
    field: &'static str,
    values: Vec<String>,
    range: Option<Range>,
    labels: Vec<String>,
    confidence: f64,
}

struct Ask {
    question: String,
    choices: Vec<(String, Vec<Part>)>,
}

#[derive(Default)]
struct Made {
    chips: Vec<Part>,
    ask: Option<Ask>,
}

fn made(chips: Vec<Part>) -> Option<Made> {
    Some(Made { chips, ask: None })
}

fn flag(field: &'static str, value: &str, label: &str, conf: f64) -> Part {
    Part { field, values: vec![value.into()], range: None, labels: vec![label.into()], confidence: conf }
}

#[derive(Clone, Copy)]
enum Fmt {
    Compact,
    Money,
    Plain,
}

fn compact(n: f64) -> String {
    if n >= 1e9 {
        format!("{}B", js::fixed_num(n / 1e9, 1))
    } else if n >= 1e6 {
        format!("{}M", js::fixed_num(n / 1e6, 1))
    } else if n >= 1e3 {
        format!("{}k", js::fixed_num(n / 1e3, 1))
    } else {
        js::num_str(n)
    }
}

fn fmt(n: f64, f: Fmt) -> String {
    match f {
        Fmt::Compact => compact(n),
        Fmt::Money => format!("${}", compact(n)),
        Fmt::Plain => js::num_str(n),
    }
}

fn range_label(r: &Range, f: Fmt) -> String {
    match (r.min, r.max) {
        (Some(a), Some(b)) if a == b => fmt(a, f),
        (Some(a), Some(b)) => format!("{}–{}", fmt(a, f), fmt(b, f)),
        (Some(a), None) => format!("{}+", fmt(a, f)),
        (None, b) => format!("Up to {}", fmt(b.unwrap_or(f64::NAN), f)),
    }
}

fn range_chip(field: &'static str, r: Range, conf: f64, f: Fmt) -> Part {
    Part { field, values: vec![], range: Some(r), labels: vec![range_label(&r, f)], confidence: conf }
}

fn min(v: f64) -> Range {
    Range { min: Some(v), max: None }
}
fn max(v: f64) -> Range {
    Range { min: None, max: Some(v) }
}
fn between(a: f64, b: f64) -> Range {
    Range { min: Some(a), max: Some(b) }
}

fn since_chip(d: f64, conf: f64) -> Part {
    let s = snap_days(d);
    Part { field: "since_days", values: vec![js::num_str(s)], range: None, labels: vec![if d <= 1.0 { "Today".into() } else { format!("Last {} days", js::num_str(s)) }], confidence: conf }
}

fn days(n: f64, unit: &str) -> f64 {
    let starts = |list: &[&str]| list.iter().any(|p| unit.starts_with(p));
    n * if starts(&["day", "tag", "jour", "dia", "giorn", "dag"]) {
        1.0
    } else if starts(&["week", "woche", "wochen", "semaine", "semana", "settiman", "weken"]) {
        7.0
    } else if starts(&["month", "monat", "mois", "mes", "mesi", "maand", "mese"]) {
        30.0
    } else {
        365.0
    }
}

// ------------------------------------------------------------------------------------------------ time in role

#[derive(Clone, Debug, PartialEq)]
enum TimeInRole {
    Preset(&'static str),
    Range { from: Option<String>, to: Option<String> },
}

const SHORT_MONTH: [&str; 12] = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/// formatJobStart(day, { full: true }): "1 Jan 2026".
fn full_day(d: &str) -> String {
    let p: Vec<&str> = d.split('-').collect();
    let n = |i: usize| p.get(i).and_then(|x| x.parse::<i64>().ok()).unwrap_or(0);
    format!("{} {} {}", n(2), SHORT_MONTH.get((n(1) - 1).clamp(0, 11) as usize).unwrap_or(&""), n(0))
}

fn time_in_role_param(t: &TimeInRole) -> String {
    match t {
        TimeInRole::Preset(p) => (*p).into(),
        TimeInRole::Range { from, to } => format!("{}..{}", from.as_deref().unwrap_or(""), to.as_deref().unwrap_or("")),
    }
}

fn time_in_role_label(t: &TimeInRole) -> String {
    match t {
        TimeInRole::Preset(p) => match *p {
            "3m" => "Last 3 months",
            "6m" => "Last 6 months",
            "12m" => "Last 12 months",
            "1-3y" => "1–3 years",
            _ => "3+ years",
        }
        .into(),
        TimeInRole::Range { from: Some(f), to: Some(t) } => format!("Started {} – {}", full_day(f), full_day(t)),
        TimeInRole::Range { from: Some(f), to: None } => format!("Started since {}", full_day(f)),
        TimeInRole::Range { to, .. } => format!("Started before {}", full_day(to.as_deref().unwrap_or(""))),
    }
}

fn role_chip(t: TimeInRole, confidence: f64) -> Part {
    Part { field: "time_in_role", values: vec![time_in_role_param(&t)], range: None, labels: vec![time_in_role_label(&t)], confidence }
}

fn window_to_role(m: &Captures, at: usize, now: Day) -> Option<TimeInRole> {
    let w = m.get(at).map_or("", |x| x.as_str());
    let (y, mo) = (now.year, now.month0);
    let range = |from: String, to: Option<String>| Some(TimeInRole::Range { from: Some(from), to });
    match w {
        "this year" => return range(format!("{y}-01-01"), None),
        "last year" => return range(format!("{}-01-01", y - 1), Some(format!("{}-12-31", y - 1))),
        "this month" => return range(format!("{y}-{:02}-01", mo + 1), None),
        "last month" => return range(Day::utc(y, mo - 1, 1).ymd(), Some(Day::utc(y, mo, 0).ymd())),
        "this quarter" => return range(Day::utc(y, (mo / 3) * 3, 1).ymd(), None),
        "recently" | "lately" => return Some(TimeInRole::Preset("3m")),
        _ => {}
    }
    if let Some(year) = m.get(at + 3) {
        return range(format!("{}-01-01", year.as_str()), Some(format!("{}-12-31", year.as_str())));
    }
    let n: f64 = m.get(at + 1).and_then(|x| x.as_str().parse().ok()).unwrap_or(0.0);
    let u = m.get(at + 2).map_or("", |x| x.as_str());
    if n == 0.0 {
        return None;
    }
    let months = if u.starts_with("day") {
        n / 30.0
    } else if u.starts_with("week") {
        n * 7.0 / 30.0
    } else if u.starts_with("month") {
        n
    } else {
        n * 12.0
    };
    if months <= 3.0 {
        return Some(TimeInRole::Preset("3m"));
    }
    if months <= 6.0 {
        return Some(TimeInRole::Preset("6m"));
    }
    if months <= 12.0 {
        return Some(TimeInRole::Preset("12m"));
    }
    range(Day::utc(y, mo - js::round(months) as i64, now.day).ymd(), None)
}

// ------------------------------------------------------------------------------------------------ the patterns

/// What a pattern's match makes, given the page and options.
type Make = fn(&Captures, Option<&str>, &Ctx) -> Option<Made>;

struct Ctx<'a> {
    page: &'a str,
    now: Day,
    unit: Unit,
    has_window: bool,
}

/// How a pattern is matched: a whole regex, or a regex for its fixed part and the rest by hand.
enum Matcher {
    Plain(Regex),
    /// "new …" not followed by a place or company word: the regex matches "new " and the rest is checked here.
    NewRole(Regex),
    /// The place after "near" / "within N miles of": up to 40 letters and spaces, the shortest followed by a stop word or the end.
    Place(Regex),
}

struct Pat {
    m: Matcher,
    make: Make,
}

fn pat(src: &str, make: Make) -> Pat {
    Pat { m: Matcher::Plain(re(src)), make }
}

/// A match: its whole extent in the normalised text and its groups (`extra` is the hand-matched place, when any).
struct Hit<'t> {
    start: usize,
    end: usize,
    caps: Captures<'t>,
    extra: Option<&'t str>,
}

/// After "new ": not one of the words that make it a place or a company word ("New York", "new companies").
fn new_ok(rest: &str) -> bool {
    for w in NOT_AFTER_NEW {
        if rest.starts_with(w) {
            return false;
        }
    }
    // ads?\b
    for w in ["ads", "ad"] {
        if rest.starts_with(w) && !js::word_byte(rest, w.len()) {
            return false;
        }
    }
    true
}

/// STOP_AFTER_PLACE / the role's end: " <stop word>" with a word boundary after it, or the end.
fn stop_at(s: &str, i: usize, words: &[&str]) -> bool {
    if i == s.len() {
        return true;
    }
    let Some(rest) = s[i..].strip_prefix(' ') else { return false };
    words.iter().any(|w| rest.starts_with(w) && !js::word_byte(rest, w.len()))
}

const PLACE_STOPS: [&str; 13] = ["in", "at", "with", "who", "that", "and", "working", "from", "using", "on", "for", "whose", "which"];
const ROLE_STOPS: [&str; 12] = ["in", "at", "with", "from", "bei", "chez", "en", "im", "from", "and", "using", "on"];

/// `([a-z][a-z ]{1,40}?)(?= stop\b|$)` at byte `q`: the end of the shortest place.
fn place_end(s: &str, q: usize) -> Option<usize> {
    let b = s.as_bytes();
    if !b.get(q).is_some_and(u8::is_ascii_lowercase) {
        return None;
    }
    for len in 2..=41 {
        let e = q + len;
        if e > b.len() {
            return None;
        }
        let c = b[e - 1];
        if !(c.is_ascii_lowercase() || c == b' ') {
            return None;
        }
        if stop_at(s, e, &PLACE_STOPS) {
            return Some(e);
        }
    }
    None
}

fn hits<'t>(p: &Pat, s: &'t str) -> Vec<Hit<'t>> {
    let mut out = Vec::new();
    match &p.m {
        Matcher::Plain(r) => {
            for c in r.captures_iter(s) {
                let m = c.get(0).unwrap();
                out.push(Hit { start: m.start(), end: m.end(), caps: c, extra: None });
            }
        }
        Matcher::NewRole(r) => {
            let mut at = 0;
            while at <= s.len() {
                let Some(c) = r.captures_at(s, at) else { break };
                let m = c.get(0).unwrap();
                // The "new " reading needs a word after it that isn't a place or company word; else try further on.
                if m.as_str() == "new " && !(new_ok(&s[m.end()..]) && js::word_byte(s, m.end())) {
                    at = m.start() + 1;
                    continue;
                }
                at = m.end().max(m.start() + 1);
                out.push(Hit { start: m.start(), end: m.end(), caps: c, extra: None });
            }
        }
        Matcher::Place(r) => {
            let mut at = 0;
            while at <= s.len() {
                let Some(c) = r.captures_at(s, at) else { break };
                let m = c.get(0).unwrap();
                match place_end(s, m.end()) {
                    Some(e) => {
                        at = e;
                        out.push(Hit { start: m.start(), end: e, extra: Some(&s[m.end()..e]), caps: c });
                    }
                    None => at = m.start() + 1,
                }
            }
        }
    }
    out
}

fn g<'a>(c: &'a Captures, i: usize) -> Option<&'a str> {
    c.get(i).map(|m| m.as_str())
}
fn gn(c: &Captures, i: usize) -> f64 {
    g(c, i).and_then(|x| x.parse::<f64>().ok()).unwrap_or(f64::NAN)
}

/// ROLE_CUE: words that make the words around them about starting a role.
fn role_cue(ntext: &str) -> bool {
    static RES: OnceLock<(Regex, Regex)> = OnceLock::new();
    let (cue, new) = RES.get_or_init(|| {
        (
            re(r"\b(?:years? in (?:the |their )?(?:role|job|post|position)|in (?:the |their )?(?:role|job|post|position) (?:for )?(?:more|over|less|under|at least)|(?:who|that|they)(?: (?:have|has|recently|just))? (?:started|joined|began)|started (?:as|in (?:a|the|their|this) (?:new )?(?:role|job|position|post))|newly (?:appointed|hired)|recently (?:appointed|hired)|new in (?:their |the )?role)\b"),
            re(r"\bnew "),
        )
    });
    cue.is_match(ntext) || new.find_iter(ntext).any(|m| new_ok(&ntext[m.end()..]) && js::word_byte(ntext, m.end()))
}

fn role_patterns() -> &'static Vec<Pat> {
    static P: OnceLock<Vec<Pat>> = OnceLock::new();
    P.get_or_init(|| {
        vec![
            // "who started this year", "who joined in the last 6 months", "started in a new role in 2025".
            pat(
                &format!(r"\b(?:(?:who|that|they) )?(?:(?:have|has|recently|just) )?(?:started|joined|began)(?: (?:as|in) (?:a |the |their |this )?(?:new )?(?:role|job|position|post))?(?: (?:in|during|within|over|since))? {WINDOW}\b"),
                |m, _, c| window_to_role(m, 1, c.now).map(|t| Made { chips: vec![role_chip(t, 0.95)], ask: None }),
            ),
            // "over 3 years in role", "in their role for more than 5 years".
            pat(&format!(r"\b(?:{GT} (\d{{1,2}}) years? in (?:the |their )?(?:role|job|post|position)|in (?:the |their )?(?:role|job|post|position) (?:for )?{GT} (\d{{1,2}}) years?)\b"), |m, _, c| {
                let n: i64 = g(m, 1).or(g(m, 2)).and_then(|x| x.parse().ok()).unwrap_or(0);
                if n >= 3 {
                    return made(vec![role_chip(TimeInRole::Preset("3y+"), 0.9)]);
                }
                made(vec![role_chip(TimeInRole::Range { from: None, to: Some(Day::utc(c.now.year - n, c.now.month0, c.now.day).ymd()) }, 0.9)])
            }),
            pat(r"\b(?:less than|under|fewer than) (?:a|one|1) years? in (?:the |their )?(?:role|job|post|position)\b", |_, _, _| made(vec![role_chip(TimeInRole::Preset("12m"), 0.9)])),
            // "new VPs", "newly appointed CFOs", "new in role": the last 3 months, unless a window says otherwise.
            Pat {
                m: Matcher::NewRole(re(r"\b(?:new in (?:their |the )?role|newly (?:appointed|hired)|recently (?:appointed|hired)|new )")),
                make: |m, _, c| {
                    // "new" itself is used up (it isn't a keyword); the chip comes from the window when there is one.
                    let words = m.get(0).unwrap().as_str().trim();
                    if c.has_window {
                        made(vec![])
                    } else if words == "new" || words.starts_with("new") || words.starts_with("newly") || words.starts_with("recently") {
                        made(vec![role_chip(TimeInRole::Preset("3m"), 0.85)])
                    } else {
                        None
                    }
                },
            },
            // The window after "new VPs of sales …".
            pat(&format!(r"\b(?:(?:in|during|within|over|since) )?{WINDOW}\b"), |m, _, c| window_to_role(m, 1, c.now).map(|t| Made { chips: vec![role_chip(t, 0.9)], ask: None })),
        ]
    })
}

fn near_chip(place_words: &str, km: f64, u: Unit) -> Option<Made> {
    let words: Vec<&str> = place_words.trim().split(' ').collect();
    // The longest run of words that names a place ("new york" before "new").
    for n in (1..=words.len().min(4)).rev() {
        let Some(place) = places::place_by_name(&words[..n].join(" ")) else { continue };
        if n < words.len() {
            return None;
        }
        let km = js::round(km * 10.0) / 10.0;
        let label = places::place_label(&place);
        let param = format!("{},{},{}|{},{}", js::num_str(place.lat), js::num_str(place.lng), js::num_str(km), u.name(), label);
        let text = format!("Within {} {} of {}", js::num_str(js::round(from_km(km, u))), u.name(), if label.is_empty() { "a place" } else { &label });
        return made(vec![Part { field: "near", values: vec![param], range: None, labels: vec![text], confidence: 0.95 }]);
    }
    None
}

fn near_patterns() -> &'static Vec<Pat> {
    static P: OnceLock<Vec<Pat>> = OnceLock::new();
    P.get_or_init(|| {
        vec![
            Pat {
                m: Matcher::Place(re(r"\bwithin (\d{1,3}) ?(miles?|mi|km|kms|kilometers?|kilometres?) (?:of|from|around) ")),
                make: |m, place, _| {
                    let u = if g(m, 2).unwrap_or("").starts_with("mi") { Unit::Mi } else { Unit::Km };
                    near_chip(place.unwrap_or(""), to_km(gn(m, 1), u), u)
                },
            },
            // "near Chicago": 50 km, or 30 miles where miles are used.
            Pat { m: Matcher::Place(re(r"\b(?:near|close to|nearby|around) ")), make: |_, place, c| near_chip(place.unwrap_or(""), if c.unit == Unit::Mi { to_km(30.0, Unit::Mi) } else { 50.0 }, c.unit) },
        ]
    })
}

fn patterns() -> &'static Vec<Pat> {
    static P: OnceLock<Vec<Pat>> = OnceLock::new();
    P.get_or_init(|| {
        vec![
            // Employees.
            pat(&format!(r"\b(?:with )?{GT} {NUM} {EMP}\b"), |m, _, _| made(vec![range_chip("employees", min((num(&m[1], g(m, 2))).floor() + 1.0), 0.95, Fmt::Compact)])),
            pat(&format!(r"\b{NUM}\+ {EMP}\b|\b{NUM} (?:plus|or more) {EMP}\b"), |m, _, _| {
                made(vec![range_chip("employees", min(num(g(m, 1).or(g(m, 3)).unwrap_or(""), g(m, 2).or(g(m, 4))).floor()), 0.95, Fmt::Compact)])
            }),
            pat(&format!(r"\b(?:with )?{LT} {NUM} {EMP}\b"), |m, _, _| made(vec![range_chip("employees", max(num(&m[1], g(m, 2)).floor()), 0.95, Fmt::Compact)])),
            pat(&format!(r"\b{EMP} (?:of )?{GT} {NUM}\b"), |m, _, _| made(vec![range_chip("employees", min(num(&m[1], g(m, 2)).floor() + 1.0), 0.95, Fmt::Compact)])),
            pat(&format!(r"\b{EMP} (?:of )?{LT} {NUM}\b"), |m, _, _| made(vec![range_chip("employees", max(num(&m[1], g(m, 2)).floor()), 0.95, Fmt::Compact)])),
            pat(&format!(r"\b(?:between )?{NUM} (?:to |and |bis |a |et |y |e |tot |till )?{NUM} {EMP}\b"), |m, _, _| {
                let lo = num(&m[1], g(m, 2).or(g(m, 4)));
                let hi = num(&m[3], g(m, 4));
                if lo <= hi {
                    made(vec![range_chip("employees", between(lo.floor(), hi.floor()), 0.95, Fmt::Compact)])
                } else {
                    None
                }
            }),
            // "50 employees": about that many, asked.
            pat(&format!(r"\b{NUM} {EMP}\b"), |m, _, _| {
                let n = num(&m[1], g(m, 2)).floor();
                const BANDS: [f64; 7] = [10.0, 50.0, 200.0, 500.0, 1000.0, 5000.0, 10000.0];
                const LOWS: [f64; 7] = [1.0, 11.0, 51.0, 201.0, 501.0, 1001.0, 5001.0];
                let band = BANDS.iter().position(|b| n <= *b);
                let about = match band {
                    None => range_chip("employees", min(10001.0), 0.7, Fmt::Compact),
                    Some(i) => range_chip("employees", between(LOWS[i], BANDS[i]), 0.7, Fmt::Compact),
                };
                let at_least = range_chip("employees", min(n), 0.6, Fmt::Compact);
                let ns = js::num_str(n);
                Some(Made {
                    chips: vec![],
                    ask: Some(Ask {
                        question: format!("Did you mean companies of about {ns} people, or at least {ns}?"),
                        choices: vec![(format!("Employees {}", about.labels[0]), vec![about]), (format!("Employees {}", at_least.labels[0]), vec![at_least])],
                    }),
                })
            }),
            // Revenue.
            pat(&format!(r"\b{REV} (?:of )?{GT} {NUM}\b"), |m, _, _| made(vec![range_chip("revenue", min(num(&m[1], g(m, 2))), 0.95, Fmt::Money)])),
            pat(&format!(r"\b{REV} (?:of )?{LT} {NUM}\b"), |m, _, _| made(vec![range_chip("revenue", max(num(&m[1], g(m, 2))), 0.95, Fmt::Money)])),
            pat(&format!(r"\b(?:making|earning|doing|with) {GT} {NUM}(?: (?:in )?{REV})?\b"), |m, _, _| {
                static R: OnceLock<Regex> = OnceLock::new();
                let says = R.get_or_init(|| Regex::new("revenue|turnover|arr|umsatz|sales").unwrap()).is_match(&m[0]);
                if g(m, 2).is_some_and(|u| !u.is_empty()) || says {
                    made(vec![range_chip("revenue", min(num(&m[1], g(m, 2))), 0.9, Fmt::Money)])
                } else {
                    None
                }
            }),
            pat(&format!(r"\b{GT} {NUM} (?:in |of )?{REV}\b"), |m, _, _| made(vec![range_chip("revenue", min(num(&m[1], g(m, 2))), 0.95, Fmt::Money)])),
            pat(&format!(r"\b{LT} {NUM} (?:in |of )?{REV}\b"), |m, _, _| made(vec![range_chip("revenue", max(num(&m[1], g(m, 2))), 0.95, Fmt::Money)])),
            pat(&format!(r"\b{NUM}\+ {REV}\b"), |m, _, _| made(vec![range_chip("revenue", min(num(&m[1], g(m, 2))), 0.95, Fmt::Money)])),
            pat(&format!(r"\b{REV} (?:between |of )?{NUM} (?:to |and |-)?{NUM}\b"), |m, _, _| {
                let lo = num(&m[1], g(m, 2).or(g(m, 4)));
                let hi = num(&m[3], g(m, 4));
                if lo < hi {
                    made(vec![range_chip("revenue", between(lo, hi), 0.95, Fmt::Money)])
                } else {
                    None
                }
            }),
            // Founded.
            pat(&format!(r"\b{FOUNDED} (?:after|since|ab|seit|nach|apres|depuis|despues de|desde|dopo|dal|na|sinds|apos|efter) {YEAR}\b"), |m, _, _| {
                static R: OnceLock<Regex> = OnceLock::new();
                let after = R.get_or_init(|| re(r"after|nach|apres|despues|dopo|na\b|apos|efter")).is_match(&m[0]);
                made(vec![range_chip("founded", min(gn(m, 1) + if after { 1.0 } else { 0.0 }), 0.95, Fmt::Plain)])
            }),
            pat(&format!(r"\b{FOUNDED} (?:before|vor|avant|antes de|prima del|voor|antes|fore) {YEAR}\b"), |m, _, _| made(vec![range_chip("founded", max(gn(m, 1) - 1.0), 0.95, Fmt::Plain)])),
            pat(&format!(r"\b{FOUNDED} (?:in )?{YEAR}\b"), |m, _, _| made(vec![range_chip("founded", between(gn(m, 1), gn(m, 1)), 0.95, Fmt::Plain)])),
            pat(&format!(r"\b{FOUNDED} (?:in )?(?:the )?(?:last|past|letzten|derniers|ultimos|ultimi|laatste) (\d{{1,2}}) (?:years|year|jahren|jahre|ans|annees|anos|anni|jaar)\b"), |m, _, c| {
                made(vec![range_chip("founded", min(c.now.year as f64 - gn(m, 1)), 0.95, Fmt::Plain)])
            }),
            pat(r"\b(?:newly founded|recently founded|young companies|new companies)\b", |_, _, c| made(vec![range_chip("founded", min(c.now.year as f64 - 3.0), 0.8, Fmt::Plain)])),
            // Dates (Signals: how recent).
            pat(r"\b(?:today|heute|aujourd hui|hoy|oggi|vandaag|hoje|idag|yesterday|gestern|hier|ayer|ieri|gisteren|ontem|igar)\b", |_, _, _| made(vec![since_chip(1.0, 0.9)])),
            pat(r"\b(?:this week|past week|last week|diese woche|letzte woche|cette semaine|la semaine derniere|esta semana|la semana pasada|questa settimana|la settimana scorsa|deze week|vorige week|denna vecka)\b", |_, _, _| made(vec![since_chip(7.0, 0.9)])),
            pat(r"\b(?:this month|past month|last month|diesen monat|letzten monat|im letzten monat|ce mois ci|ce mois|le mois dernier|este mes|el mes pasado|questo mese|il mese scorso|deze maand|vorige maand|este mes|o mes passado|denna manad)\b", |_, _, _| made(vec![since_chip(30.0, 0.9)])),
            pat(r"\b(?:this quarter|past quarter|last quarter|dieses quartal|letztes quartal|ce trimestre|este trimestre|questo trimestre|dit kwartaal)\b", |_, _, _| made(vec![since_chip(90.0, 0.9)])),
            pat(r"\b(?:this year|past year|last year|dieses jahr|letztes jahr|cette annee|l annee derniere|este ano|el ano pasado|quest anno|l anno scorso|dit jaar|vorig jaar|i ar)\b", |_, _, _| made(vec![since_chip(365.0, 0.9)])),
            pat(
                r"\b(?:in )?(?:the )?(?:last|past|previous|letzten|derniers|dernieres|ultimos|ultimas|ultimi|ultime|laatste|afgelopen|senaste) (\d{1,3}) (days|day|weeks|week|months|month|years|year|tagen|tage|wochen|monaten|monate|jours|semaines|mois|dias|semanas|meses|giorni|settimane|mesi|dagen|weken|maanden|dagar|veckor|manader)\b",
                |m, _, _| made(vec![since_chip(days(gn(m, 1), g(m, 2).unwrap_or("")), 0.9)]),
            ),
            pat(r"\b(?:recent|recently|lately|kurzlich|recemment|recientes|reciente|recenti|recente|onlangs)\b", |_, _, _| made(vec![since_chip(30.0, 0.8)])),
            // Scores.
            pat(&format!(r"\b(?:fit )?(?:score|scored|scoring)(?: of)? {GT} (\d{{1,3}})\b"), |m, _, _| {
                if gn(m, 1) <= 100.0 {
                    made(vec![Part { field: "min_score", values: vec![m[1].to_string()], range: None, labels: vec![format!("{}+", &m[1])], confidence: 0.95 }])
                } else {
                    None
                }
            }),
            pat(&format!(r"\b(?:intent|intent score)(?: of)? {GT} (\d{{1,3}})\b"), |m, _, c| {
                if gn(m, 1) <= 100.0 && c.page == "intent" {
                    made(vec![Part { field: "min_score", values: vec![m[1].to_string()], range: None, labels: vec![format!("Intent {}+", &m[1])], confidence: 0.95 }])
                } else {
                    None
                }
            }),
            pat(&format!(r"\b(?:strength|stronger than|strength of) (?:{GT} )?(\d{{1,3}})\b"), |m, _, c| {
                if gn(m, 1) <= 100.0 && c.page == "signals" {
                    made(vec![Part { field: "min_score", values: vec![m[1].to_string()], range: None, labels: vec![format!("Strength {}+", &m[1])], confidence: 0.95 }])
                } else {
                    None
                }
            }),
            // Flags.
            pat(r"\b(?:verified|valid|deliverable) (?:emails?|e mails?|email address(?:es)?)\b|\bverifizierte e mails?\b|\bemails? (?:verifies|verifiees|verificados)\b", |_, _, _| made(vec![flag("email_verified", "true", "Verified", 0.95)])),
            pat(r"\b(?:with|has|have|having|mit|avec|con|met|com) (?:an |a |)(?:emails?|e mails?|email address(?:es)?|correo|correos)\b", |_, _, _| made(vec![flag("has_email", "true", "Has email", 0.95)])),
            pat(r"\b(?:with|has|have|having|mit|avec|con|met|com) (?:a |)(?:phones?|phone numbers?|mobile numbers?|telefon|telefonnummer|telephone|telefono|telefoon)\b", |_, _, _| made(vec![flag("has_phone", "true", "Has phone", 0.95)])),
            pat(r"\b(?:with|has|have|on|having|mit|avec|con|met|com) (?:a |)linkedin(?: profiles?)?\b|\blinkedin profiles?\b", |_, _, _| made(vec![flag("has_linkedin", "true", "Has LinkedIn", 0.95)])),
            pat(r"\b(?:not enriched|unenriched|not yet enriched|never enriched)\b", |_, _, _| made(vec![flag("enriched", "no", "Not yet", 0.95)])),
            pat(r"\benriched\b", |_, _, _| made(vec![flag("enriched", "yes", "Yes", 0.9)])),
            pat(r"\b(?:still open|open only|only open|closing soon|open tenders?|currently open|offen|ouverts?|abiertas?|aperti|open aanbestedingen)\b", |_, _, _| made(vec![flag("open_only", "true", "Open only", 0.9)])),
            pat(r"\b(?:closed ones too|including closed|closed too|and closed)\b", |_, _, _| made(vec![flag("open_only", "false", "Closed ones too", 0.9)])),
            // Intent tiers (Companies) and bands (Intent).
            pat(r"\b(?:very high intent|very hot)\b", |_, _, _| made(vec![flag("intent", "very_high", "Very high", 0.95)])),
            pat(r"\b(?:high intent|hot)\b", |_, _, _| made(vec![flag("intent", "high", "High", 0.9)])),
            pat(r"\b(?:medium intent|warm)\b", |_, _, _| made(vec![flag("intent", "medium", "Medium", 0.9)])),
            pat(r"\b(?:low intent|cold)\b", |_, _, _| made(vec![flag("intent", "low", "Low", 0.9)])),
            pat(r"\b(?:spiking|spike|spikes|surging|surge)\b", |_, _, _| made(vec![flag("trend", "spike", "Spike", 0.9)])),
            pat(r"\b(?:rising|growing intent|increasing|heating up|steigend|en hausse|en aumento|in crescita|stijgend)\b", |_, _, _| made(vec![flag("trend", "rising", "Rising", 0.9)])),
            pat(r"\b(?:falling|cooling|cooling off|declining|dropping|fallend|en baisse|en descenso|in calo|dalend)\b", |_, _, _| made(vec![flag("trend", "falling", "Falling", 0.9)])),
            // Statuses (Opportunities and Tenders).
            pat(r"\b(?:saved|bookmarked)\b", |_, _, _| made(vec![flag("status", "saved", "Saved", 0.9)])),
            pat(r"\b(?:dismissed|ignored)\b", |_, _, _| made(vec![flag("status", "dismissed", "Dismissed", 0.9)])),
            pat(r"\b(?:won)\b", |_, _, _| made(vec![flag("status", "won", "Won", 0.9)])),
            pat(r"\b(?:lost)\b", |_, _, _| made(vec![flag("status", "lost", "Lost", 0.9)])),
            pat(r"\b(?:reviewed)\b", |_, _, _| made(vec![flag("status", "reviewed", "Reviewed", 0.9)])),
            // Tender sources.
            pat(r"\b(?:ted|tenders electronic daily)\b", |_, _, c| if c.page == "tenders" { made(vec![flag("source", "ted", "TED", 0.85)]) } else { None }),
            pat(r"\b(?:sam\.gov|sam gov|sam)\b", |_, _, c| if c.page == "tenders" { made(vec![flag("source", "sam_gov", "SAM.gov", 0.85)]) } else { None }),
            pat(r"\bfind a tender\b", |_, _, _| made(vec![flag("source", "find_a_tender", "Find a Tender", 0.9)])),
            pat(r"\bcontracts finder\b", |_, _, _| made(vec![flag("source", "contracts_finder", "Contracts Finder", 0.9)])),
        ]
    })
}

/// A role in words ("people who run IT"): (start, end, verb, start of what they do) over the normalised text.
fn role_hits(s: &str) -> Vec<(usize, usize, String, usize)> {
    static R: OnceLock<Regex> = OnceLock::new();
    let r = R.get_or_init(|| {
        re(r"\b(?:who|that|people who|folks who|those who|person who|wer|qui|que|chi|die)(?: s| is| are)? (run|runs|running|lead|leads|leading|head|heads|manage|manages|managing|own|owns|oversee|oversees|overseeing|handle|handles|look after|looks after|are in charge of|is in charge of|in charge of|are responsible for|is responsible for|responsible for|work in|works in|working in|work on|works on|leiten|leitet|dirigent|dirigen|gestiscono) ")
    });
    let mut out = Vec::new();
    let mut at = 0;
    while at < s.len() {
        let Some(c) = r.captures_at(s, at) else { break };
        let m = c.get(0).unwrap();
        let q = m.end();
        // (.+?) up to " <stop word>" or the end: at least one character.
        let end = s[q..].char_indices().skip(1).map(|(i, _)| q + i).chain(std::iter::once(s.len())).find(|&e| e > q && stop_at(s, e, &ROLE_STOPS));
        match end {
            Some(e) if q < s.len() => {
                out.push((m.start(), e, c[1].to_string(), q));
                at = e;
            }
            _ => at = m.start() + 1,
        }
    }
    out
}

/// Fields whose words are everyday words elsewhere: no note when the page lacks them.
const QUIET: [&str; 7] = ["status", "intent", "trend", "open_only", "enriched", "source", "min_score"];

/// Words that make the words before or after them a place ("in Berlin", "based in Ohio").
const PLACE_CUES: [&str; 21] = ["in", "from", "based", "located", "near", "around", "aus", "im", "en", "de", "a", "au", "aux", "da", "di", "nel", "nella", "uit", "i", "fran", "dans"];
const TECH_CUES: [&str; 24] = [
    "using", "uses", "use", "used", "on", "runs", "running", "with", "built", "powered", "nutzen", "nutzt", "mit", "utilisant", "utilisent", "avec", "usando", "usan", "con", "utilizzano", "met", "gebruiken", "som", "anvander",
];
const NOT_CUES: [&str; 20] = [
    "without", "not using", "not on", "no", "dont use", "don t use", "doesnt use", "doesn t use", "do not use", "does not use", "that dont use", "not", "ohne", "nicht", "sans", "sin", "senza", "zonder", "sem", "utan",
];
const AND_WORDS: [&str; 12] = ["or", "and", "oder", "und", "ou", "et", "o", "y", "of", "en", "eller", "och"];

/// The technologies the parser knows, by normalised name: the common list plus the workspace's own.
fn tech_index(vocab: Option<&DynamicVocab>) -> HashMap<String, String> {
    static BASE: OnceLock<HashMap<String, String>> = OnceLock::new();
    let mut m = BASE
        .get_or_init(|| {
            let lx = base();
            let mut m = HashMap::new();
            for k in &lx.order {
                for e in lx.get(k) {
                    if e.field == "technology" {
                        m.insert(k.clone(), e.values[0].clone());
                    }
                }
            }
            m
        })
        .clone();
    for t in vocab.map(|v| v.technologies.as_slice()).unwrap_or(&[]) {
        if !t.trim().is_empty() {
            m.insert(tech_key(t), t.trim().to_string());
        }
    }
    m
}

/// The workspace's topics and technologies as lexicon entries.
fn dynamic_index(vocab: Option<&DynamicVocab>) -> HashMap<String, Vec<Entry>> {
    let mut m: HashMap<String, Vec<Entry>> = HashMap::new();
    let Some(v) = vocab else { return m };
    let mut add = |k: String, e: Entry| {
        if !k.is_empty() {
            m.entry(k).or_default().push(e);
        }
    };
    let entry = |field: &str, value: &str, label: &str, conf: f64, kind: Option<&str>| Entry {
        field: field.into(),
        values: vec![value.into()],
        labels: vec![label.into()],
        conf,
        kind: kind.map(str::to_string),
        upper: false,
        compound: false,
        range: None,
    };
    for t in &v.topics {
        add(norm(&t.name), entry("topic", &t.id, &t.name, 0.9, None));
    }
    for t in &v.technologies {
        let k = tech_key(t);
        if base().get(&k).is_empty() {
            let conf = if tables().common_word_tech.contains(&k) { 0.6 } else { 0.85 };
            add(k, entry("technology", t, t, conf, Some("tech")));
        }
    }
    m
}

/// `/(ies)$/ → "y"` then `/(es|s)$/ → ""`: a plural's singular.
fn singular(k: &str) -> String {
    let k = match k.strip_suffix("ies") {
        Some(s) => format!("{s}y"),
        None => k.to_string(),
    };
    if let Some(s) = k.strip_suffix("es") {
        s.to_string()
    } else if let Some(s) = k.strip_suffix('s') {
        s.to_string()
    } else {
        k
    }
}

/// Reads a query the fast way: patterns and known words only.
pub fn parse_query(text: &str, opts: &ParseOptions) -> ParseResult {
    let t0 = Instant::now();
    let page = opts.page;
    let fields = fields_for(page);
    let has = |f: &str| fields.contains(f);
    let tb = tables();
    let lx = base();
    let now = Day::of_ms(opts.now_ms);
    let src = js::cut16(text, 300);
    let toks = tokenize(src);
    let mut used = vec![false; toks.len()];
    let mut chips: Vec<Chip> = Vec::new();
    let mut ambiguities: Vec<Ambiguity> = Vec::new();
    let mut notes: Vec<String> = Vec::new();
    let mut meaning: Vec<MeaningRequest> = Vec::new();
    // Words that stay keywords even though recognised (asked, or not a filter here).
    let mut keep: HashSet<usize> = HashSet::new();

    // Normalised text with each word's place in it.
    let mut at: Vec<(usize, usize)> = Vec::with_capacity(toks.len());
    let mut ntext = String::new();
    for t in &toks {
        if !ntext.is_empty() {
            ntext.push(' ');
        }
        at.push((ntext.len(), ntext.len() + t.n.len()));
        ntext.push_str(&t.n);
    }
    let words_in = |a: usize, b: usize| -> Vec<usize> { at.iter().enumerate().filter(|(_, (s, e))| *s >= a && *e <= b).map(|(i, _)| i).collect() };
    let span_of = |ws: &[usize]| -> [usize; 2] {
        match (ws.first(), ws.last()) {
            (Some(&a), Some(&b)) => [js::at16(src, toks[a].start), js::at16(src, toks[b].end)],
            _ => [0, 0],
        }
    };
    let text_of = |ws: &[usize]| -> String {
        match (ws.first(), ws.last()) {
            (Some(&a), Some(&b)) => src[toks[a].start..toks[b].end.max(toks[a].start)].to_string(),
            _ => String::new(),
        }
    };
    let finish = |p: &Part, ws: &[usize], source: &str| -> Chip {
        Chip { id: chip_id(p.field, &p.values, p.range.as_ref()), field: p.field.into(), values: p.values.clone(), range: p.range, labels: p.labels.clone(), span: span_of(ws), confidence: p.confidence, source: source.into(), summary: None }
    };
    let kw_label = |words: &str| if page == "find" || page == "people" { format!("Keyword “{words}”") } else { format!("Records that mention “{words}”") };

    macro_rules! unsupported {
        ($f:expr) => {{
            let n = format!("{} isn't a filter on {}: those words are searched as keywords.", field_label($f), page_label(page));
            if !notes.contains(&n) {
                notes.push(n);
            }
        }};
    }
    macro_rules! add_ask {
        ($ws:expr, $question:expr, $choices:expr) => {{
            let ws: &[usize] = $ws;
            let words = text_of(ws);
            let sp = span_of(ws);
            let id = format!("ask:{}-{}", sp[0], sp[1]);
            let mut all: Vec<Choice> = $choices.into_iter().enumerate().map(|(i, (label, chips, keywords)): (usize, (String, Vec<Chip>, Option<String>))| Choice { id: format!("{id}:{i}"), label, chips, keywords }).collect();
            all.push(Choice { id: format!("{id}:kw"), label: kw_label(&words), chips: vec![], keywords: Some(words.clone()) });
            ambiguities.push(Ambiguity { id, span: sp, text: words, question: $question, choices: all });
            for &w in ws {
                keep.insert(w);
            }
        }};
    }
    macro_rules! place {
        ($ws:expr, $c:expr, $ask:expr) => {{
            let ws: &[usize] = $ws;
            let c: Vec<Part> = $c;
            let ask: Option<Ask> = $ask;
            let ok: Vec<&Part> = c.iter().filter(|x| has(x.field)).collect();
            if !c.is_empty() && ok.is_empty() && ask.is_none() && c.iter().all(|x| QUIET.contains(&x.field)) {
                // Everyday words ("saved", "hot", "lost") only mean a filter on pages that have it.
            } else if !c.is_empty() && ok.is_empty() && ask.is_none() {
                for x in &c {
                    unsupported!(x.field);
                }
                for &w in ws {
                    keep.insert(w);
                    used[w] = true;
                }
            } else {
                for &w in ws {
                    used[w] = true;
                }
                if let Some(ask) = ask {
                    let choices: Vec<(String, Vec<Chip>, Option<String>)> = ask
                        .choices
                        .iter()
                        .map(|(label, chips)| (label.clone(), chips.iter().filter(|x| has(x.field)).map(|x| finish(x, ws, "rule")).collect::<Vec<_>>(), None))
                        .filter(|(_, chips, _)| !chips.is_empty())
                        .collect();
                    if !choices.is_empty() {
                        add_ask!(ws, ask.question, choices);
                    } else {
                        for &w in ws {
                            keep.insert(w);
                        }
                    }
                }
                for x in ok {
                    chips.push(finish(x, ws, "rule"));
                }
            }
        }};
    }

    // 1. Patterns: time in role and distance first (only on pages with those filters), then the rest.
    static WINDOW_RE: OnceLock<Regex> = OnceLock::new();
    let has_window = WINDOW_RE.get_or_init(|| re(&format!(r"\b{WINDOW}\b"))).is_match(&ntext);
    let ctx = Ctx { page, now, unit: opts.unit, has_window };
    let mut list: Vec<&Pat> = Vec::new();
    if has("time_in_role") && role_cue(&ntext) {
        list.extend(role_patterns().iter());
    }
    if has("near") {
        list.extend(near_patterns().iter());
    }
    list.extend(patterns().iter());
    for p in list {
        for h in hits(p, &ntext) {
            let ws = words_in(h.start, h.end);
            if ws.is_empty() || ws.iter().any(|&w| used[w]) {
                continue;
            }
            let Some(m) = (p.make)(&h.caps, h.extra, &ctx) else { continue };
            place!(&ws, m.chips, m.ask);
        }
    }

    // 2. A role in words ("people who run IT"): the rules' reading now, meaning's later.
    if has("title_like") || has("seniority") {
        static LEADS: OnceLock<Regex> = OnceLock::new();
        let leads_verb = LEADS.get_or_init(|| Regex::new("run|lead|head|charge|own|oversee|leiten|leitet|dirig|gestisc").unwrap());
        for (start, end, verb, obj_start) in role_hits(&ntext) {
            let all = words_in(start, end);
            if all.is_empty() || all.iter().any(|&w| used[w]) {
                continue;
            }
            let obj = words_in(obj_start, end);
            let what = text_of(&obj);
            let leads = leads_verb.is_match(&verb);
            let dept = lx.get(&norm(&what)).iter().find(|e| e.field == "department");
            let mut fallback: Vec<Part> = Vec::new();
            if leads && has("seniority") {
                fallback.push(Part { field: "seniority", values: ["c_suite", "vp", "head", "director"].map(String::from).to_vec(), range: None, labels: vec!["Leadership".into()], confidence: 0.85 });
            }
            if let Some(d) = dept.filter(|_| has("department")) {
                fallback.push(Part { field: "department", values: d.values.clone(), range: None, labels: d.labels.clone(), confidence: 0.85 });
            }
            for &w in &all {
                used[w] = true;
            }
            let placed: Vec<Chip> = fallback.iter().map(|x| finish(x, &all, "rule")).collect();
            let replaces = placed.iter().map(|c| c.id.clone()).collect();
            chips.extend(placed);
            if dept.is_none() {
                keep.extend(obj.iter().copied());
            }
            let summary = if leads {
                format!("{what} leadership")
            } else if verb.contains("manag") {
                format!("{what} management")
            } else {
                what.clone()
            };
            meaning.push(MeaningRequest { kind: "role".into(), text: ntext[start..end].to_string(), span: span_of(&all), summary: upper_first(&summary), replaces });
        }
    }

    // 3. "at <Company>" (capitalised words or a domain), before places so "at Berlin Partner" is a company.
    static DOMAIN: OnceLock<(Regex, Regex)> = OnceLock::new();
    let (domain_re, compound_cue) = DOMAIN.get_or_init(|| (Regex::new(r"^[a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z]{2,}$").unwrap(), Regex::new(r"(firmen|unternehmen|agenturen|betriebe|hersteller|kanzleien|praxen)$").unwrap()));
    for i in 0..toks.len() {
        if used[i] || !["at", "bei", "chez", "presso"].contains(&toks[i].n.as_str()) || !has("company") {
            continue;
        }
        let mut ws: Vec<usize> = Vec::new();
        let mut j = i + 1;
        while j < toks.len() && ws.len() < 5 {
            let w = &toks[j];
            let domain = domain_re.is_match(&w.n);
            if used[j] || (!w.cap && !domain && !w.raw.bytes().any(|b| b.is_ascii_digit())) {
                break;
            }
            if !ws.is_empty() && tb.stopwords.contains(&w.n) && !w.cap {
                break;
            }
            ws.push(j);
            if domain {
                break;
            }
            j += 1;
        }
        if ws.is_empty() {
            continue;
        }
        let phrase = ws.iter().map(|&w| toks[w].n.as_str()).collect::<Vec<_>>().join(" ");
        // A known place or industry right after "at" isn't a company name ("at SaaS companies"); a technology's name is.
        if lx.get(&phrase).iter().any(|e| e.kind_is("place") || e.kind_is("industry")) {
            continue;
        }
        let last = *ws.last().unwrap();
        let next_is_company = toks.get(last + 1).is_some_and(|t| tb.company_nouns.contains(&t.n));
        if ws.iter().any(|&w| lx.get(&toks[w].n).iter().any(|e| e.kind_is("industry"))) && next_is_company {
            continue;
        }
        if next_is_company {
            continue;
        }
        if ws.len() == 1 && compound_cue.is_match(&toks[ws[0]].n) {
            continue;
        }
        let value = ws.iter().map(|&w| toks[w].raw.as_str()).collect::<Vec<_>>().join(" ");
        used[i] = true;
        place!(&ws, vec![Part { field: "company", values: vec![value.clone()], range: None, labels: vec![value], confidence: 0.9 }], None);
    }

    // 4. Technologies after a cue, lists included ("using Shopify or WooCommerce"), and their negations.
    let techs = tech_index(opts.vocab);
    let tech_at = |i: usize| -> Option<(usize, String)> {
        for len in (1..=4.min(toks.len().saturating_sub(i))).rev() {
            let k = toks[i..i + len].iter().map(|x| x.n.as_str()).collect::<Vec<_>>().join(" ");
            if let Some(name) = techs.get(&k) {
                return Some((len, name.clone()));
            }
        }
        None
    };
    let mut i = 0;
    while i < toks.len() {
        if used[i] {
            i += 1;
            continue;
        }
        let tn = |k: usize| toks.get(k).map(|t| t.n.as_str());
        let neg = NOT_CUES.iter().map(|c| c.split(' ').collect::<Vec<_>>()).find(|c| c.iter().enumerate().all(|(k, w)| tn(i + k) == Some(*w)) && !(0..c.len()).any(|k| used.get(i + k).copied().unwrap_or(false)));
        let cue = match &neg {
            Some(c) => c.len(),
            None if TECH_CUES.contains(&toks[i].n.as_str()) => 1 + usize::from(["built", "powered"].contains(&toks[i].n.as_str()) && tn(i + 1).is_some_and(|x| ["on", "with", "by"].contains(&x))),
            None => 0,
        };
        if cue == 0 {
            i += 1;
            continue;
        }
        let mut j = i + cue;
        let mut names: Vec<String> = Vec::new();
        let mut ws: Vec<usize> = Vec::new();
        while j < toks.len() && !used[j] {
            let Some((len, name)) = tech_at(j) else { break };
            names.push(name);
            ws.extend(j..j + len);
            j += len;
            if tn(j).is_some_and(|x| AND_WORDS.contains(&x)) && tech_at(j + 1).is_some() {
                ws.push(j);
                j += 1;
            } else {
                break;
            }
        }
        if names.is_empty() {
            i += 1;
            continue;
        }
        ws.extend(i..i + cue);
        ws.sort_unstable();
        let field = if neg.is_some() { "technology_not" } else { "technology" };
        place!(&ws, vec![Part { field, values: names.clone(), range: None, labels: names, confidence: 0.95 }], None);
        i = j;
    }

    // 5. Known phrases, longest first.
    let dyn_ix = dynamic_index(opts.vocab);
    struct PhraseHit {
        a: usize,
        b: usize,
        entries: Vec<Entry>,
    }
    static GERMAN: OnceLock<Regex> = OnceLock::new();
    let german = GERMAN.get_or_init(|| Regex::new(r"^(\p{L}{3,}?)(firmen|firma|unternehmen|agenturen|agentur|betriebe|branche|hersteller|handler|dienstleister|kanzleien|praxen)$").unwrap());
    let mut phrase_hits: Vec<PhraseHit> = Vec::new();
    let mut i = 0;
    while i < toks.len() {
        if used[i] {
            i += 1;
            continue;
        }
        let mut advanced = false;
        for len in (1..=lx.max_words.min(toks.len() - i)).rev() {
            let ws: Vec<usize> = (i..i + len).collect();
            if ws.iter().any(|&w| used[w]) {
                continue;
            }
            let k = ws.iter().map(|&w| toks[w].n.as_str()).collect::<Vec<_>>().join(" ");
            let mut entries: Vec<Entry> = lx.get(&k).iter().chain(dyn_ix.get(&k).map(Vec::as_slice).unwrap_or(&[])).filter(|e| !e.upper || ws.iter().all(|&w| toks[w].upper)).cloned().collect();
            if entries.is_empty() && len == 1 && js::len16(&k) > 4 && k.ends_with('s') {
                entries = lx.get(&singular(&k)).iter().filter(|e| e.kind_is("industry") || e.kind_is("dept")).cloned().collect();
            }
            // "law firms", "nursing homes": the last word singular.
            if entries.is_empty() && len > 1 && k.ends_with('s') {
                entries = lx.get(&singular(&k)).iter().filter(|e| e.kind_is("industry")).cloned().collect();
            }
            if entries.is_empty() && len > 1 && k.ends_with('s') {
                entries = lx.get(&k[..k.len() - 1]).iter().filter(|e| e.kind_is("industry")).cloned().collect();
            }
            // German compounds: "Softwarefirmen", "Logistikunternehmen".
            if entries.is_empty() && len == 1 {
                if let Some(m) = german.captures(&k) {
                    entries = lx
                        .get(&m[1])
                        .iter()
                        .filter(|e| e.kind_is("industry"))
                        .map(|e| Entry { conf: 0.9, kind: Some("industry".into()), compound: true, ..e.clone() })
                        .collect();
                }
            }
            // Size words ("small businesses") carry their range.
            for e in entries.iter_mut() {
                if e.kind_is("size") {
                    e.range = lexicon::size_word(&k).map(|s| s.range);
                }
            }
            if entries.is_empty() {
                continue;
            }
            phrase_hits.push(PhraseHit { a: i, b: i + len, entries });
            i += len;
            advanced = true;
            break;
        }
        if !advanced {
            i += 1;
        }
    }

    let prev_word = |a: usize| if a > 0 { toks[a - 1].n.as_str() } else { "" };
    let next_word = |b: usize| if b < toks.len() { toks[b].n.as_str() } else { "" };
    let is_people_page = page == "find" || page == "people";
    let hit_fields = |h: Option<&PhraseHit>| -> HashSet<String> { h.map(|h| h.entries.iter().map(|e| e.field.clone()).collect()).unwrap_or_default() };
    for (hi, h) in phrase_hits.iter().enumerate() {
        let mut ws: Vec<usize> = (h.a..h.b).collect();
        let phrase = ws.iter().map(|&w| toks[w].n.as_str()).collect::<Vec<_>>().join(" ");
        let multi = ws.len() > 1;
        let before = prev_word(h.a);
        let after = next_word(h.b);
        let two_before = if h.a > 1 { toks[h.a - 2].n.as_str() } else { "" };
        let prev_hit = if hi > 0 { phrase_hits.get(hi - 1) } else { None };
        let mut neighbour = hit_fields(prev_hit);
        neighbour.extend(hit_fields(phrase_hits.get(hi + 1)));
        let prev_has = |f: &[&str]| prev_hit.is_some_and(|p| p.entries.iter().any(|e| f.contains(&e.field.as_str())));
        let company_cue = tb.company_nouns.contains(after) || (before == "the" && ["industry", "sector", "space"].contains(&after)) || (tb.company_nouns.contains(two_before) && PLACE_CUES.contains(&before));
        let people_cue = tb.people_nouns.contains(after) || neighbour.contains("seniority") || (["of", "in"].contains(&before) && prev_has(&["seniority"]));
        let place_cue = PLACE_CUES.contains(&before);
        // "stores", "agencies" on their own are the kind of record, not an industry.
        if !multi && tb.company_nouns.contains(&phrase) && h.entries.iter().all(|e| e.kind_is("industry")) {
            for &w in &ws {
                used[w] = true;
            }
            continue;
        }
        let cap = toks[h.a].cap;
        let mut cands: Vec<(Part, f64)> = Vec::new();
        for e in &h.entries {
            let mut conf = e.conf;
            match e.field.as_str() {
                "industry" => {
                    if !e.compound {
                        let generic = !multi && !tb.sector_jargon.contains(&phrase) && (tb.generic_industry_words.contains(&phrase) || js::len16(&phrase) <= 4);
                        // A plural naming a kind of business ("hotels", "dentists"), not a field ("logistics").
                        let businesses = !multi && !generic && phrase.ends_with('s');
                        let org_cue = ["at", "for", "bei", "chez", "presso", "para", "fur", "pour", "per"].contains(&before)
                            || (["of", "de", "von", "di", "van", "do", "da", "des", "del"].contains(&before) && prev_has(&["seniority", "title"]));
                        conf = if company_cue {
                            0.93
                        } else if org_cue && !generic {
                            0.9
                        } else if tb.sector_jargon.contains(&phrase) {
                            0.88
                        } else if businesses && !is_people_page {
                            0.85
                        } else if place_cue && !is_people_page {
                            0.9
                        } else if is_people_page && (people_cue || (place_cue && h.entries.iter().any(|x| x.field == "department"))) {
                            0.3
                        } else if multi {
                            0.85
                        } else if generic {
                            0.6
                        } else {
                            0.7
                        };
                    }
                }
                "department" => {
                    if people_cue || (place_cue && is_people_page) {
                        conf = 0.93;
                    } else if company_cue {
                        conf = 0.3;
                    } else if h.entries.iter().any(|x| x.field == "industry") {
                        conf = 0.75;
                    }
                }
                "country" => {
                    conf = if tb.nameish_countries.contains(&phrase) && !place_cue {
                        0.6
                    } else if place_cue || e.kind_is("demonym") || multi || cap {
                        conf.max(0.9)
                    } else {
                        0.85
                    };
                }
                "city" => {
                    conf = if tb.state_or_city.contains(&phrase) {
                        0.75
                    } else if !cap && !place_cue {
                        0.4
                    } else if place_cue {
                        0.93
                    } else {
                        0.85
                    };
                }
                "state" => {
                    conf = if tb.state_or_city.contains(&phrase) {
                        0.7
                    } else if place_cue || cap {
                        0.9
                    } else {
                        0.75
                    };
                }
                "technology" => {
                    if tb.common_word_tech.contains(&phrase) {
                        conf = if cap { 0.65 } else { 0.35 };
                    }
                }
                "seniority" => {
                    // "partners" next to a company word is a kind of company ("agency partners").
                    if company_cue && !e.kind_is("group") {
                        conf = 0.4;
                    }
                }
                "signal_kind" if phrase == "news" || phrase == "press" || phrase == "ads" => conf = 0.75,
                _ => {}
            }
            let field = field_static(&e.field);
            cands.push((Part { field, values: if e.range.is_some() { vec![] } else { e.values.clone() }, range: e.range, labels: e.labels.clone(), confidence: conf }, conf));
        }
        // Readings this page can use; the others make a note and leave the words as keywords.
        let mut usable: Vec<&(Part, f64)> = cands.iter().filter(|c| has(c.0.field)).collect();
        usable.sort_by(|x, y| y.1.partial_cmp(&x.1).unwrap_or(std::cmp::Ordering::Equal));
        for &w in &ws {
            used[w] = true;
        }
        if usable.is_empty() {
            let mut sorted: Vec<&(Part, f64)> = cands.iter().collect();
            sorted.sort_by(|x, y| y.1.partial_cmp(&x.1).unwrap_or(std::cmp::Ordering::Equal));
            if let Some(best) = sorted.first() {
                if best.1 >= ASK_AT {
                    unsupported!(best.0.field);
                }
            }
            keep.extend(ws.iter().copied());
            continue;
        }
        // Same field, several values (an industry spelling shared by two names): one chip.
        let top = usable[0];
        let second = usable.iter().find(|c| c.0.field != top.0.field || c.0.values.join(",") != top.0.values.join(","));
        if top.1 >= APPLY_AT && second.is_none_or(|s| top.1 - s.1 >= 0.15) {
            // "logistics companies": the company word belongs to the chip.
            if top.0.field == "industry" && tb.company_nouns.contains(after) && !used.get(h.b).copied().unwrap_or(true) {
                used[h.b] = true;
                ws.push(h.b);
            }
            chips.push(finish(&Part { confidence: top.1, ..top.0.clone() }, &ws, "rule"));
            continue;
        }
        if top.1 >= ASK_AT {
            let options: Vec<&&(Part, f64)> = usable.iter().filter(|c| c.1 >= ASK_AT).take(3).collect();
            let describe = |c: &Part| format!("{} = {}", field_label(c.field).to_lowercase(), c.labels.join(", "));
            let words = text_of(&ws);
            let question = if options.len() > 1 {
                format!("Did you mean {}?", options.iter().map(|o| describe(&o.0)).collect::<Vec<_>>().join(", or "))
            } else {
                format!("Did you mean {}, or {} “{words}”?", describe(&options[0].0), if is_people_page { "the keyword" } else { "records that mention" })
            };
            let choices: Vec<(String, Vec<Chip>, Option<String>)> =
                options.iter().map(|o| (format!("{}: {}", field_label(o.0.field), o.0.labels.join(", ")), vec![finish(&Part { confidence: o.1, ..o.0.clone() }, &ws, "rule")], None)).collect();
            add_ask!(&ws, question, choices);
            continue;
        }
        keep.extend(ws.iter().copied());
    }

    // "Startups": small or young? Asked.
    for i in 0..toks.len() {
        let n = toks[i].n.as_str();
        if used[i] || !["startup", "startups", "start", "scaleups", "scale"].contains(&n) {
            continue;
        }
        let ws: Vec<usize> = if n == "start" || n == "scale" {
            if toks.get(i + 1).is_some_and(|t| t.n == "up" || t.n == "ups") {
                vec![i, i + 1]
            } else {
                vec![]
            }
        } else {
            vec![i]
        };
        if ws.is_empty() {
            continue;
        }
        for &w in &ws {
            used[w] = true;
        }
        let year = now.year as f64;
        let small = finish(&range_chip("employees", max(50.0), 0.7, Fmt::Compact), &ws, "rule");
        let young = finish(&range_chip("founded", min(year - 5.0), 0.7, Fmt::Plain), &ws, "rule");
        let mut choices: Vec<(String, Vec<Chip>, Option<String>)> = Vec::new();
        if has("employees") {
            choices.push(("Employees: up to 50".into(), vec![small], None));
        }
        if has("founded") {
            choices.push((format!("Founded {} or later", js::num_str(year - 5.0)), vec![young], None));
        }
        if !choices.is_empty() {
            add_ask!(&ws, "Did you mean small companies (up to 50 people), or young ones (founded in the last five years)?".to_string(), choices);
        } else {
            keep.extend(ws.iter().copied());
        }
    }

    // Same field twice ("VPs and directors", "Germany or Austria"): one chip with both.
    const MERGE: [&str; 11] = ["seniority", "department", "country", "state", "city", "industry", "title", "technology", "technology_not", "signal_kind", "topic"];
    let mut merged: Vec<Chip> = Vec::new();
    for c in chips {
        let same = merged.iter_mut().find(|m| m.field == c.field && m.range.is_none() && c.range.is_none() && m.source == c.source && MERGE.contains(&m.field.as_str()));
        match same {
            Some(s) => {
                let mut values = s.values.clone();
                for v in &c.values {
                    if !values.contains(v) {
                        values.push(v.clone());
                    }
                }
                let mut labels = s.labels.clone();
                for v in &c.labels {
                    if !labels.contains(v) {
                        labels.push(v.clone());
                    }
                }
                s.id = chip_id(&s.field, &values, None);
                s.values = values;
                s.labels = labels;
                s.span = [s.span[0].min(c.span[0]), s.span[1].max(c.span[1])];
                s.confidence = s.confidence.min(c.confidence);
            }
            None => merged.push(c),
        }
    }
    // A later range on the same field wins over an earlier one.
    let final_chips: Vec<Chip> = merged.iter().enumerate().filter(|(i, c)| c.range.is_none() || !merged[i + 1..].iter().any(|m| m.field == c.field && m.range.is_some())).map(|(_, c)| c.clone()).collect();

    // 6. What's left: the keywords (stopwords and cue words dropped).
    let kept: Vec<usize> = (0..toks.len()).filter(|&i| (!used[i] || keep.contains(&i)) && !(tb.stopwords.contains(&toks[i].n) && !keep.contains(&i))).collect();
    let joined = kept.iter().map(|&i| toks[i].raw.as_str()).collect::<Vec<_>>().join(" ");
    let keywords = js::cut16(&joined, 200).to_string();
    // Unknown words on people pages: meaning may know them as titles ("plumbers") or industries.
    if (has("title_like") || has("industry")) && !kept.is_empty() && kept.len() <= 4 {
        let unknown: Vec<usize> = kept.iter().copied().filter(|&i| !keep.contains(&i) && !toks[i].cap && !toks[i].raw.bytes().any(|b| b.is_ascii_digit())).collect();
        if !unknown.is_empty() && unknown.len() == kept.len() {
            let words = unknown.iter().map(|&i| toks[i].raw.as_str()).collect::<Vec<_>>().join(" ");
            let span = [js::at16(src, toks[unknown[0]].start), js::at16(src, toks[*unknown.last().unwrap()].end)];
            meaning.push(MeaningRequest { kind: "unknown".into(), text: words.clone(), span, summary: words, replaces: vec![] });
        }
    }
    let ms = t0.elapsed().as_secs_f64() * 1000.0;
    ParseResult { text: text.to_string(), page: page.to_string(), chips: final_chips, keywords, ambiguities, notes, by: vec!["rule".into()], meaning, ms: js::round(ms * 100.0) / 100.0 }
}

/// `s.replace(/^\p{L}/u, (c) => c.toUpperCase())`.
fn upper_first(s: &str) -> String {
    static L: OnceLock<Regex> = OnceLock::new();
    let mut chars = s.chars();
    match chars.next() {
        Some(c) if L.get_or_init(|| Regex::new(r"^\p{L}$").unwrap()).is_match(c.encode_utf8(&mut [0; 4])) => c.to_uppercase().chain(chars).collect(),
        _ => s.to_string(),
    }
}

/// A field name with a static lifetime (the field list is fixed).
fn field_static(f: &str) -> &'static str {
    tables().fields.iter().find(|x| *x == f).map(String::as_str).unwrap_or("")
}
