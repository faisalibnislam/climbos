//! People's names, role addresses and work-email patterns: packages/leads/src/emails.ts (classifyEmail,
//! normaliseNamePart, PATTERNS, shapesFor), names.ts (splitName, seniorityOf, bySeniority) and pattern.ts (hostOf,
//! buildEmail, patternsMatching, inferEmailPattern, candidateEmails).

use std::cmp::Ordering;
use std::collections::HashSet;
use std::sync::OnceLock;

use serde_json::{json, Value};
use unicode_normalization::UnicodeNormalization;

use super::{jn, round2};
use crate::ejs;
use crate::tasks::outreach::js;

// ---------------------------------------------------------------- emails.ts

/// "generic" (a role or team address) or "personal".
pub fn classify_email(address: &str) -> &'static str {
    if crate::directory::enrich::is_role_address(address) {
        "generic"
    } else {
        "personal"
    }
}

/// Lowercase, accents and everything but a-z removed: "José-María" -> "josemaria".
pub fn normalise_name_part(s: &str) -> String {
    let d: String = s.nfkd().filter(|c| !('\u{300}'..='\u{36f}').contains(c)).collect();
    let d = d.replace('ß', "ss").replace(['æ', 'Æ'], "ae").replace(['ø', 'Ø'], "o").replace(['ł', 'Ł'], "l");
    d.to_lowercase().chars().filter(|c| c.is_ascii_lowercase()).collect()
}

/// The patterns, most common first (emails.ts PATTERNS order, with each one's prior).
pub const PATTERNS: &[(&str, f64)] = &[
    ("first.last", 10.0),
    ("first", 9.0),
    ("flast", 8.0),
    ("firstl", 6.0),
    ("firstlast", 5.0),
    ("f.last", 5.0),
    ("first_last", 4.0),
    ("last.first", 3.0),
    ("last", 2.0),
    ("first-last", 1.5),
    ("lastf", 1.2),
    ("fl", 1.0),
];

fn first_char(s: &str) -> String {
    // `f[0]`: the first UTF-16 unit; the parts are a-z only here.
    s.chars().next().map(String::from).unwrap_or_default()
}

/// A pattern's local part for normalised first and last names.
pub fn build_local(id: &str, f: &str, l: &str) -> String {
    match id {
        "first.last" => format!("{f}.{l}"),
        "first" => f.to_string(),
        "flast" => format!("{}{l}", first_char(f)),
        "firstl" => format!("{f}{}", first_char(l)),
        "firstlast" => format!("{f}{l}"),
        "f.last" => format!("{}.{l}", first_char(f)),
        "first_last" => format!("{f}_{l}"),
        "last.first" => format!("{l}.{f}"),
        "last" => l.to_string(),
        "first-last" => format!("{f}-{l}"),
        "lastf" => format!("{l}{}", first_char(f)),
        "fl" => format!("{}{}", first_char(f), first_char(l)),
        _ => String::new(),
    }
}

pub fn prior(id: &str) -> f64 {
    PATTERNS.iter().find(|(p, _)| *p == id).map(|(_, n)| *n).unwrap_or(0.0)
}

const COMMON_FIRST_NAMES: &str = "aaron adam adrian aidan alan albert alex alexander alice alison amanda amber amelia amy andrea andrew angela anna \
anne anthony antonio ben benjamin beth bethany bill bob brian bruce carl carla carlos caroline carol catherine charles \
charlie charlotte chloe chris christian christina christine christopher claire clare craig daniel danny david dean \
deborah diana dominic donna dylan ed edward elaine eleanor elena eliza elizabeth ella ellie emily emma eric erin \
ethan eva faisal fiona frank fred gary gavin george georgia grace graham hannah harry hayley heather helen henry holly \
ian isaac isabel isabella jack jackie jacob jake james jamie jane janet jason jay jean jen jennifer jenny jess jessica \
jim joan joanna joe joel john jon jonathan jordan jose joseph josh joshua julia julie justin karen kate katherine kathy \
katie kelly kevin kim laura lauren lee leo liam lily linda lisa liz louise lucas lucy luke maria mark martin mary matt \
matthew megan melissa michael michelle mike mohammed muhammad nancy natalie nathan neil nicholas nick nicola nicole \
noah oliver olivia owen pam patricia patrick paul paula peter phil philip rachel rebecca richard rob robert ross ruth \
ryan sally sam samantha samuel sandra sara sarah scott sean simon sophie stephen steve steven stuart sue susan tom thomas \
tim timothy tina tony victoria will william zoe ahmed ali omar fatima priya raj rahul sanjay wei li juan luis ana sofia";

fn common_first(s: &str) -> bool {
    static SET: OnceLock<HashSet<&'static str>> = OnceLock::new();
    SET.get_or_init(|| COMMON_FIRST_NAMES.split(' ').collect()).contains(s)
}

/// The patterns a known local part's shape allows (emails.ts shapesFor).
pub fn shapes_for(local: &str) -> Vec<&'static str> {
    if ejs!(r"^[a-z]{2,}\.[a-z]{2,}$").is_match(local).unwrap_or(false) {
        return vec!["first.last", "last.first"];
    }
    if ejs!(r"^[a-z]\.[a-z]{2,}$").is_match(local).unwrap_or(false) {
        return vec!["f.last"];
    }
    if ejs!(r"^[a-z]{2,}_[a-z]{2,}$").is_match(local).unwrap_or(false) {
        return vec!["first_last"];
    }
    if ejs!(r"^[a-z]{2,}$").is_match(local).unwrap_or(false) {
        if common_first(local) {
            return vec!["first"];
        }
        // ASCII only here, so byte positions are characters.
        let mut i = local.len() - 1;
        while i >= 2 {
            if common_first(&local[..i]) {
                return if local.len() - i == 1 { vec!["firstl"] } else { vec!["firstlast"] };
            }
            i -= 1;
        }
        return vec!["flast", "last"];
    }
    vec![]
}

// ---------------------------------------------------------------- names.ts

const TITLES: &[&str] = &[
    "dr", "mr", "mrs", "ms", "miss", "mx", "prof", "professor", "sir", "dame", "rev", "gov", "sen", "rep", "hon", "col", "gen", "lt", "ret", "capt", "cpt", "maj", "sgt", "adm", "cmdr", "fr", "judge", "amb",
];
const SUFFIXES: &[&str] = &["jr", "sr", "ii", "iii", "iv"];

/// names.ts PersonName.
#[derive(Debug, Clone, PartialEq)]
pub struct PersonName {
    pub display: String,
    pub first: String,
    pub last: Option<String>,
}

impl PersonName {
    pub fn to_json(&self) -> Value {
        json!({ "display": self.display, "first": self.first, "last": self.last })
    }
}

fn no_dot(w: &str) -> String {
    w.to_lowercase().strip_suffix('.').map(str::to_string).unwrap_or_else(|| w.to_lowercase())
}

/// "Dr Sarah O'Neill, BDS" -> Sarah O'Neill.
pub fn split_name(raw: &str) -> Option<PersonName> {
    let s = js::replace_all(ejs!(r"\s*\([^)]*\)"), raw, "");
    let s = ejs!(r",\s*(jr|sr)\.?\b", "i").replace(&s, "").into_owned();
    let s = ejs!(r",.*$").replace(&s, "").into_owned();
    let s = js::collapse_spaces(&s);
    let s = js::trim(&s);
    let mut words: Vec<&str> = s.split(' ').filter(|w| !w.is_empty() && !TITLES.contains(&no_dot(w).as_str())).collect();
    while words.len() > 1 && SUFFIXES.contains(&no_dot(words[words.len() - 1]).as_str()) {
        words.pop();
    }
    static INITIAL: OnceLock<regex::Regex> = OnceLock::new();
    let initial = INITIAL.get_or_init(|| regex::Regex::new(r"^\p{Lu}\.?$").unwrap());
    let n = words.len();
    let kept: Vec<&str> = words.iter().enumerate().filter(|(i, w)| *i == 0 || *i == n - 1 || !initial.is_match(w)).map(|(_, w)| *w).collect();
    if kept.is_empty() || normalise_name_part(kept[0]).is_empty() {
        return None;
    }
    let first = kept[0].to_string();
    let last = if kept.len() > 1 { Some(kept[kept.len() - 1].to_string()) } else { None };
    Some(PersonName { display: kept.join(" "), first, last: last.filter(|l| !normalise_name_part(l).is_empty()) })
}

/// Rough seniority from a job title (owner, director, manager, staff); None without a title.
pub fn seniority_of(role: Option<&str>) -> Option<&'static str> {
    let role = role?;
    if js::trim(role).is_empty() {
        return None;
    }
    if js::test(ejs!(r"\b(owner|co-?founder|founder|proprietor|ceo|chief executive|managing director|md|principal|managing partner|partner|president)\b", "i"), role) {
        return Some("owner");
    }
    if js::test(ejs!(r"\b(director|head of|vp|vice president|chief|cto|cfo|coo|cmo|general manager)\b", "i"), role) {
        return Some("director");
    }
    if js::test(ejs!(r"\b(manager|lead|supervisor|coordinator|head)\b", "i"), role) {
        return Some("manager");
    }
    Some("staff")
}

fn rank(s: Option<&str>) -> i32 {
    match s {
        Some("owner") => 0,
        Some("director") => 1,
        Some("manager") => 2,
        Some("staff") => 3,
        _ => 4,
    }
}

/// Decision makers first, then people with a known role (a stable sort's comparator).
pub fn by_seniority(a: Option<&str>, b: Option<&str>) -> Ordering {
    rank(seniority_of(a)).cmp(&rank(seniority_of(b)))
}

// ---------------------------------------------------------------- pattern.ts

/// pattern.ts InferredPattern.
#[derive(Debug, Clone, PartialEq)]
pub struct InferredPattern {
    pub pattern: String,
    pub confidence: f64,
    pub examples: Vec<String>,
    pub evidence: f64,
    pub conflicts: f64,
}

impl InferredPattern {
    pub fn to_json(&self) -> Value {
        json!({ "pattern": self.pattern, "confidence": jn(self.confidence), "examples": self.examples, "evidence": jn(self.evidence), "conflicts": jn(self.conflicts) })
    }
    pub fn from_json(v: &Value) -> Option<InferredPattern> {
        Some(InferredPattern {
            pattern: v["pattern"].as_str()?.into(),
            confidence: v["confidence"].as_f64().unwrap_or(0.0),
            examples: super::strs(&v["examples"]),
            evidence: v["evidence"].as_f64().unwrap_or(0.0),
            conflicts: v["conflicts"].as_f64().unwrap_or(0.0),
        })
    }
}

/// "https://www.Acme.com/x" -> "acme.com".
pub fn host_of(domain: &str) -> String {
    let s = js::trim(domain).to_lowercase();
    let s = ejs!(r"^https?://").replace(&s, "").into_owned();
    let s = ejs!(r"^www\.").replace(&s, "").into_owned();
    ejs!(r"[/:].*$").replace(&s, "").into_owned()
}

/// An address from a pattern, or None when the name doesn't allow it.
pub fn build_email(pattern: &str, first: &str, last: Option<&str>, domain: &str) -> Option<String> {
    let f = normalise_name_part(first);
    let l = last.map(normalise_name_part).unwrap_or_default();
    let host = host_of(domain);
    if f.is_empty() || !host.contains('.') {
        return None;
    }
    if l.is_empty() && pattern != "first" {
        return None;
    }
    Some(format!("{}@{host}", build_local(pattern, &f, &l)))
}

/// Every pattern that would produce this address for this name.
pub fn patterns_matching(first: &str, last: Option<&str>, email: &str) -> Vec<&'static str> {
    let Some(at) = email.rfind('@').filter(|a| *a >= 1) else { return vec![] };
    let domain = &email[at + 1..];
    let target = email.to_lowercase();
    PATTERNS.iter().filter(|(p, _)| build_email(p, first, last, domain).as_deref() == Some(target.as_str())).map(|(p, _)| *p).collect()
}

fn at_company(email: &str, host: &str) -> bool {
    let d = &email[email.rfind('@').map(|i| i + 1).unwrap_or(0)..];
    d == host || (d.contains('.') && host.ends_with(&format!(".{d}")))
}

/// The company's pattern from named pairs (strong) and loose personal addresses (half weight, by shape).
pub fn infer_email_pattern(pairs: &[(String, String)], domain: &str, loose: &[String]) -> Option<InferredPattern> {
    let host = host_of(domain);
    let mut votes: Vec<(&'static str, f64)> = Vec::new();
    let mut examples: Vec<(&'static str, Vec<String>)> = Vec::new();
    let mut evidence = 0.0;
    let mut seen: HashSet<String> = HashSet::new();
    let mut vote = |ids: &[&'static str], weight: f64, email: &str, votes: &mut Vec<(&'static str, f64)>, examples: &mut Vec<(&'static str, Vec<String>)>| {
        if ids.is_empty() {
            return;
        }
        evidence += 1.0;
        for id in ids {
            match votes.iter_mut().find(|(k, _)| k == id) {
                Some(v) => v.1 += weight / ids.len() as f64,
                None => votes.push((id, weight / ids.len() as f64)),
            }
            match examples.iter_mut().find(|(k, _)| k == id) {
                Some(v) => v.1.push(email.to_string()),
                None => examples.push((id, vec![email.to_string()])),
            }
        }
    };
    for (name, email) in pairs {
        let email = js::trim(email).to_lowercase();
        if !at_company(&email, &host) || classify_email(&email) == "generic" || seen.contains(&email) {
            continue;
        }
        let Some(n) = split_name(name) else { continue };
        seen.insert(email.clone());
        vote(&patterns_matching(&n.first, n.last.as_deref(), &email), 1.0, &email, &mut votes, &mut examples);
    }
    for raw in loose {
        let email = js::trim(raw).to_lowercase();
        if !at_company(&email, &host) || classify_email(&email) == "generic" || seen.contains(&email) {
            continue;
        }
        seen.insert(email.clone());
        let local = &email[..email.rfind('@').unwrap_or(0)];
        vote(&shapes_for(local), 0.5, &email, &mut votes, &mut examples);
    }
    let mut best: Option<&'static str> = None;
    let mut best_votes = 0.0;
    let mut total = 0.0;
    for (id, v) in &votes {
        total += v;
        if *v > best_votes || (*v == best_votes && best.is_some_and(|b| prior(id) > prior(b))) {
            best = Some(id);
            best_votes = *v;
        }
    }
    let best = best?;
    let share = best_votes / total;
    let confidence = crate::tasks::intel::round(share * (0.6 + 0.1 * best_votes).min(0.9) * 100.0) / 100.0;
    let support = examples.iter().find(|(k, _)| *k == best).map(|(_, e)| e.clone()).unwrap_or_default();
    let conflicts = evidence - support.len() as f64;
    Some(InferredPattern { pattern: best.into(), confidence, examples: support, evidence, conflicts })
}

/// Candidate addresses for one person, best first: the inferred pattern, then the most common ones.
pub fn candidate_emails(first: &str, last: Option<&str>, domain: &str, inferred: Option<&InferredPattern>, max: usize) -> Vec<(String, &'static str, f64)> {
    let mut out: Vec<(String, &'static str, f64)> = Vec::new();
    let mut seen = HashSet::new();
    let mut push = |pattern: &'static str, confidence: f64, out: &mut Vec<(String, &'static str, f64)>| {
        let Some(address) = build_email(pattern, first, last, domain) else { return };
        if !seen.insert(address.clone()) {
            return;
        }
        out.push((address, pattern, confidence));
    };
    if let Some(p) = inferred {
        if let Some((id, _)) = PATTERNS.iter().find(|(id, _)| *id == p.pattern) {
            push(id, round2(p.confidence * 0.85), &mut out);
        }
    }
    let mut sorted: Vec<&(&'static str, f64)> = PATTERNS.iter().collect();
    sorted.sort_by(|a, b| b.1.total_cmp(&a.1));
    for (id, p) in sorted {
        push(id, round2((p / 10.0) * 0.35), &mut out);
    }
    out.truncate(max);
    out
}
