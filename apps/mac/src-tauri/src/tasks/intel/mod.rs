//! The intelligence engine in Rust (docs/intelligence-plan.md, step 1): a port of apps/worker/src/tasks/intel.ts and
//! the pure parts of @climbos/leads it runs on, for the job kinds `intel_refresh` (hourly), `intent_daily` (the
//! daily intent pass, whose last steps are the engine's decay and AI explanations, then the weekly digest) and
//! `rescore_companies` (a person asked: fit scores, then the engine for those companies).
//!
//! - `words`: intent/terms.ts, intent/kinds.ts, intent/learn.ts, intel/decay.ts, intel/bands.ts and taxonomy.
//! - `topics`: intel/topics.ts (placing a signal under a topic), intel/titles.ts and intel/offers.ts.
//! - `fit`: score.ts (the fit score), clean/industries.ts, clean/sizes.ts and business-profile (the team's targets,
//!   signal relevance and the "buyers only" switch).
//! - `scores`: intel/scores.ts (the four scores and their explanations).
//! - `opps`: intel/opportunities.ts and models/problems.ts (Qwen's candidate problems, checked in code).
//! - `explain`: runs/ai/opportunity-explain.ts (the cloud explanation, through native-api's AI runner).
//! - `engine`: the database work and the three kinds.
//!
//! Parity: fixtures/intel-engine.json (the TypeScript's answers, checked by both sides).

pub mod engine;
pub mod explain;
pub mod filings;
pub mod financials;
pub mod fit;
pub mod intent_watch;
pub mod opps;
pub mod registers;
pub mod scores;
pub mod signals;
pub mod topics;
// --- native-topics: topic groups and look-alikes (topic_refresh, topic_rebuild) and the profile re-rank.
pub mod topic_groups;
pub mod topic_task;
pub mod rerank;
#[cfg(test)]
mod topic_parity;
// --- end native-topics
pub mod watch_http;
// --- native-intel-D: watch_signals' rules and writes.
pub mod ats_boards;
pub mod tools;
pub mod watch;
pub mod watch_task;
#[cfg(test)]
mod watch_signals_parity;
// --- end native-intel-D
pub mod words;
// --- native-intel2: intent_watch's last detectors and watch_signals' reading side (one owner per file).
pub mod compliance; // intel2-G
pub mod extract; // intel2-A
pub mod free_sources; // dispatcher; saves: intel2-C
pub mod hiring; // intel2-E
pub mod html; // intel2-A
pub mod intent_news; // intel2-B
pub mod job_needs; // intel2-E
pub mod site_pages; // intel2-F
pub mod snapshot; // intel2-H
pub mod src_crtsh; // intel2-C
pub mod src_dns; // intel2-C
pub mod src_feeds; // intel2-F
pub mod src_github; // intel2-G
pub mod src_gov; // intel2-C
pub mod src_hn; // intel2-C
pub mod src_wayback; // intel2-F
pub mod tech_detect; // intel2-D
#[cfg(test)]
mod parity_intel2_a;
#[cfg(test)]
mod parity_intel2_b;
#[cfg(test)]
mod parity_intel2_c;
#[cfg(test)]
mod parity_intel2_d;
#[cfg(test)]
mod parity_intel2_e;
#[cfg(test)]
mod parity_intel2_f;
#[cfg(test)]
mod parity_intel2_g;
#[cfg(test)]
mod parity_intel2_h;
// --- end native-intel2
// --- native-intel-A: the news, job board, tender and mention watches.
pub mod boards;
pub mod feeds;
pub mod mentions;
pub mod news;
pub mod search;
pub mod sources;
pub mod tenders;
#[cfg(test)]
mod watch_parity;
// --- end native-intel-A
// --- native-intel-B: infra_check, funding_search, digital_estimates.
pub mod digital;
pub mod form_d;
pub mod infra;
pub mod leads_http;
// --- end native-intel-B

#[cfg(test)]
mod parity_tests;
#[cfg(test)]
mod watch_parity_tests;

use std::cmp::Ordering;
use std::sync::OnceLock;

use regex::Regex;
use serde_json::{json, Value};

/// JavaScript's whitespace (`\s`: WhiteSpace and LineTerminator), as a regex class body.
pub const JS_WS: &str = r"\t\n\x0B\x0C\r \x{A0}\x{1680}\x{2000}-\x{200A}\x{2028}\x{2029}\x{202F}\x{205F}\x{3000}\x{FEFF}";

/// A regex written as the TypeScript's: `\s` is JavaScript's whitespace, `\d` ASCII digits, `\w` ASCII word
/// characters and `\b` an ASCII word boundary (JavaScript's, with or without the `u` flag).
pub fn js_regex(pattern: &str, ignore_case: bool) -> Regex {
    let mut out = String::with_capacity(pattern.len() + 16);
    let mut chars = pattern.chars().peekable();
    let mut in_class = false;
    while let Some(c) = chars.next() {
        if c == '\\' {
            let Some(n) = chars.next() else { break };
            match n {
                's' if in_class => out.push_str(JS_WS),
                's' => out.push_str(&format!("[{JS_WS}]")),
                'd' if in_class => out.push_str("0-9"),
                'd' => out.push_str("[0-9]"),
                'w' if in_class => out.push_str("0-9A-Za-z_"),
                'w' => out.push_str("[0-9A-Za-z_]"),
                'b' if !in_class => out.push_str(r"(?-u:\b)"),
                _ => {
                    out.push('\\');
                    out.push(n);
                }
            }
            continue;
        }
        if c == '[' && !in_class {
            in_class = true;
        } else if c == ']' && in_class {
            in_class = false;
        }
        out.push(c);
    }
    let src = if ignore_case { format!("(?i){out}") } else { out };
    Regex::new(&src).unwrap_or_else(|e| panic!("regex {pattern}: {e}"))
}

/// A cached [`js_regex`].
#[macro_export]
macro_rules! js_re {
    ($pat:expr) => {{
        static R: std::sync::OnceLock<regex::Regex> = std::sync::OnceLock::new();
        R.get_or_init(|| $crate::tasks::intel::js_regex($pat, false))
    }};
    ($pat:expr, i) => {{
        static R: std::sync::OnceLock<regex::Regex> = std::sync::OnceLock::new();
        R.get_or_init(|| $crate::tasks::intel::js_regex($pat, true))
    }};
}

fn is_js_ws(c: char) -> bool {
    matches!(c, '\t' | '\n' | '\x0B' | '\x0C' | '\r' | ' ' | '\u{A0}' | '\u{1680}' | '\u{2000}'..='\u{200A}' | '\u{2028}' | '\u{2029}' | '\u{202F}' | '\u{205F}' | '\u{3000}' | '\u{FEFF}')
}

/// `String#trim`.
pub fn trim(s: &str) -> &str {
    s.trim_matches(is_js_ws)
}

/// `s.length`: UTF-16 units.
pub fn len16(s: &str) -> usize {
    s.encode_utf16().count()
}

/// `s.slice(0, n)` (UTF-16 units).
pub fn cut(s: &str, n: usize) -> String {
    super::js::slice(s, n)
}

/// `s.replace(/\s+/g, " ")`.
pub fn squash(s: &str) -> String {
    js_re!(r"\s+").replace_all(s, " ").into_owned()
}

/// `Math.round`: halves go up.
pub fn round(x: f64) -> f64 {
    if !x.is_finite() {
        return x;
    }
    let f = x.floor();
    if x - f >= 0.5 {
        f + 1.0
    } else {
        f
    }
}

pub fn round3(x: f64) -> f64 {
    round(x * 1000.0) / 1000.0
}

pub fn round2(x: f64) -> f64 {
    round(x * 100.0) / 100.0
}

/// A number as JSON.stringify writes it: whole numbers without a fraction, -0 as 0, NaN and infinities as null.
pub fn jn(x: f64) -> Value {
    if !x.is_finite() {
        return Value::Null;
    }
    if x.fract() == 0.0 && x.abs() < 9_007_199_254_740_992.0 {
        return json!(x as i64);
    }
    json!(x)
}

pub fn jn_opt(x: Option<f64>) -> Value {
    x.map(jn).unwrap_or(Value::Null)
}

/// `Number#toFixed(digits)`: the nearer of the two neighbours, ties to the larger.
pub fn to_fixed(x: f64, digits: usize) -> String {
    if !x.is_finite() {
        return if x.is_nan() { "NaN".into() } else if x > 0.0 { "Infinity".into() } else { "-Infinity".into() };
    }
    // The exact decimal expansion, then round half up by hand (Rust's formatting rounds ties to even).
    let exact = format!("{:.*}", digits + 40, x.abs());
    let (int, frac) = exact.split_once('.').unwrap_or((&exact, ""));
    let keep = &frac[..digits];
    let rest = &frac[digits..];
    let mut digits_all: Vec<u8> = format!("{int}{keep}").bytes().map(|b| b - b'0').collect();
    if rest.as_bytes().first().is_some_and(|d| *d >= b'5') {
        let mut i = digits_all.len();
        loop {
            if i == 0 {
                digits_all.insert(0, 1);
                break;
            }
            i -= 1;
            if digits_all[i] == 9 {
                digits_all[i] = 0;
            } else {
                digits_all[i] += 1;
                break;
            }
        }
    }
    let s: String = digits_all.iter().map(|d| (b'0' + d) as char).collect();
    let (i, f) = s.split_at(s.len() - digits);
    let neg = x < 0.0 && s.bytes().any(|b| b != b'0');
    let body = if digits == 0 { i.to_string() } else { format!("{i}.{f}") };
    if neg {
        format!("-{body}")
    } else {
        body
    }
}

/// `n.toLocaleString("en")` for whole numbers: thousands with commas.
pub fn thousands(n: f64) -> String {
    let neg = n < 0.0;
    let digits = format!("{}", n.abs() as u64);
    let mut out = String::new();
    for (i, c) in digits.chars().enumerate() {
        if i > 0 && (digits.len() - i) % 3 == 0 {
            out.push(',');
        }
        out.push(c);
    }
    if neg {
        format!("-{out}")
    } else {
        out
    }
}

/// `Date.now()`.
pub fn now_ms() -> f64 {
    chrono::Utc::now().timestamp_millis() as f64
}

/// `Date.parse` for the dates these tasks read: Postgres's timestamp text ("2026-11-01 12:34:56.789+00"),
/// `toISOString` and plain dates (UTC). A date and time without an offset is the Mac's local time, as in JavaScript.
pub fn date_parse(s: &str) -> Option<f64> {
    static RE: OnceLock<Regex> = OnceLock::new();
    let re = RE.get_or_init(|| {
        Regex::new(r"^([+-]\d{6}|\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d+))?)?(Z|[+-]\d{2}(?::?\d{2})?)?)?$").unwrap()
    });
    let c = re.captures(trim(s))?;
    let num = |i: usize| c.get(i).map(|m| m.as_str().parse::<i64>().unwrap_or(0));
    let (y, mo, d) = (num(1)?, num(2)?, num(3)?);
    let date = chrono::NaiveDate::from_ymd_opt(y as i32, mo as u32, d as u32)?;
    let Some(h) = num(4) else {
        return Some(date.and_hms_opt(0, 0, 0)?.and_utc().timestamp_millis() as f64);
    };
    let (mi, se) = (num(5)?, num(6).unwrap_or(0));
    let ms = c.get(7).map(|m| format!("{:0<3}", &m.as_str()[..m.as_str().len().min(3)]).parse::<i64>().unwrap_or(0)).unwrap_or(0);
    let t = date.and_hms_milli_opt(h as u32, mi as u32, se as u32, ms as u32)?;
    match c.get(8).map(|m| m.as_str()) {
        Some("Z") => Some(t.and_utc().timestamp_millis() as f64),
        Some(off) => {
            let sign = if off.starts_with('-') { -1 } else { 1 };
            let digits: String = off[1..].chars().filter(char::is_ascii_digit).collect();
            let oh: i64 = digits.get(0..2)?.parse().ok()?;
            let om: i64 = digits.get(2..4).map(|x| x.parse().unwrap_or(0)).unwrap_or(0);
            Some((t.and_utc().timestamp_millis() - sign * (oh * 3_600_000 + om * 60_000)) as f64)
        }
        None => {
            use chrono::TimeZone;
            chrono::Local.from_local_datetime(&t).earliest().map(|x| x.timestamp_millis() as f64)
        }
    }
}

/// Strings in JavaScript's default sort order (UTF-16 code units).
pub fn cmp16(a: &str, b: &str) -> Ordering {
    a.encode_utf16().cmp(b.encode_utf16())
}

/// A JSON value as text: strings as they are, others as JSON (`String(x)` for what the rows hold).
pub fn text_of(v: &Value) -> Option<String> {
    match v {
        Value::Null => None,
        Value::String(s) => Some(s.clone()),
        Value::Object(o) if o.len() == 1 && (o.contains_key("$date") || o.contains_key("$bigint")) => o.values().next().and_then(|v| v.as_str()).map(String::from),
        other => Some(other.to_string()),
    }
}

/// An array of strings from JSON (anything else left out).
pub fn strings(v: &Value) -> Vec<String> {
    v.as_array().map(|a| a.iter().filter_map(|x| x.as_str().map(str::to_string)).collect()).unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn javascript_numbers_and_dates() {
        assert_eq!(to_fixed(0.125, 2), "0.13");
        assert_eq!(to_fixed(0.2, 2), "0.20");
        assert_eq!(to_fixed(1.005, 2), "1.00");
        assert_eq!(to_fixed(0.999, 2), "1.00");
        assert_eq!(round(-2.5), -2.0);
        assert_eq!(round(0.49999999999999994), 0.0);
        assert_eq!(thousands(1234567.0), "1,234,567");
        assert_eq!(thousands(12.0), "12");
        assert_eq!(jn(30.0), json!(30));
        assert_eq!(jn(-0.0), json!(0));
        assert_eq!(jn(0.25), json!(0.25));
        assert_eq!(date_parse("2026-11-01 12:34:56.789+00"), Some(1793536496789.0));
        assert_eq!(date_parse("2026-11-01 12:34:56+05:30"), Some(1793516696000.0));
        assert_eq!(date_parse("2026-11-01"), Some(1793491200000.0));
        assert_eq!(date_parse("2026-11-01T00:00:00Z"), Some(1793491200000.0));
        assert_eq!(date_parse("2026-11-01 12:34:56.789123+00"), Some(1793536496789.0));
        assert_eq!(date_parse("nope"), None);
        assert!(js_regex(r"\bclos(ed|ure)\b", true).is_match("Site Closed"));
        assert!(!js_regex(r"\bcat\b", false).is_match("concat"));
        assert_eq!(trim("\u{FEFF} a \u{A0}"), "a");
    }
}
