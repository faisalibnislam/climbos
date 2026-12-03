//! The zod building blocks that clamp instead of failing (packages/runs/src/schemas.ts and limits.ts), and the
//! JavaScript rules they depend on, so a recipe's params come out of Rust exactly as zod gives them (parity fixtures
//! in fixtures/runs.json).
//!
//! Each block takes the field's raw value (None when the key is missing: zod's `undefined`) and gives the clamped
//! JSON. [`object`] is `z.object({...})`: an object in, the declared keys out (unknown keys dropped).

use std::collections::HashSet;

use serde_json::{json, Map, Value};

use crate::tasks::js;

// ---------------------------------------------------------------- JavaScript text

/// JavaScript's `\s` (and what `trim()` removes).
pub fn is_js_space(c: char) -> bool {
    matches!(c, '\t' | '\n' | '\u{b}' | '\u{c}' | '\r' | ' ' | '\u{a0}' | '\u{1680}' | '\u{2000}'..='\u{200a}' | '\u{2028}' | '\u{2029}' | '\u{202f}' | '\u{205f}' | '\u{3000}' | '\u{feff}')
}

/// `s.trim()`.
pub fn trim(s: &str) -> &str {
    s.trim_matches(is_js_space)
}

/// UTF-16 length (`s.length`).
pub fn len16(s: &str) -> usize {
    s.encode_utf16().count()
}

/// `s.slice(0, n)` by UTF-16 units.
pub fn slice(s: &str, n: usize) -> String {
    js::slice(s, n)
}

/// `s.slice(a, b)` by UTF-16 units (b clamped to the length).
pub fn slice_range(s: &str, a: usize, b: usize) -> String {
    let units: Vec<u16> = s.encode_utf16().collect();
    let b = b.min(units.len());
    if a >= b {
        return String::new();
    }
    String::from_utf16_lossy(&units[a..b])
}

/// `s.replace(/\s+/g, " ")`.
pub fn collapse_spaces(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut space = false;
    for c in s.chars() {
        if is_js_space(c) {
            if !space {
                out.push(' ');
            }
            space = true;
        } else {
            out.push(c);
            space = false;
        }
    }
    out
}

/// cleanText(): plain one-line text: no control characters, markup or template braces; at most `max` characters.
pub fn clean_text(v: Option<&Value>, max: usize) -> String {
    let Some(Value::String(s)) = v else { return String::new() };
    clean_str(s, max)
}

pub fn clean_str(s: &str, max: usize) -> String {
    let no_controls: String = s.chars().map(|c| if (c as u32) < 0x20 || c as u32 == 0x7f { ' ' } else { c }).filter(|c| !matches!(c, '<' | '>' | '{' | '}' | '\\')).collect();
    let collapsed = collapse_spaces(&no_controls);
    trim(&slice(trim(&collapsed), max)).to_string()
}

/// `Math.round(x)`.
pub fn js_round(x: f64) -> f64 {
    (x + 0.5).floor()
}

/// limits.ts clamp(): a whole number in [min, max]; NaN becomes min.
pub fn clamp(n: f64, min: f64, max: f64) -> f64 {
    let v = js_round(if n.is_finite() { n } else { min });
    min.max(max.min(v))
}

/// A number as JSON the way JavaScript writes it: whole numbers without a fraction.
pub fn num(n: f64) -> Value {
    if n.is_finite() && n.fract() == 0.0 && n.abs() < 9.0e15 {
        json!(n as i64)
    } else if n.is_finite() {
        json!(n)
    } else {
        Value::Null
    }
}

/// `n.toLocaleString("en-US")` for whole numbers (and up to three decimals otherwise).
pub fn locale_num(n: f64) -> String {
    if !n.is_finite() {
        return if n.is_nan() { "NaN".into() } else if n > 0.0 { "∞".into() } else { "-∞".into() };
    }
    let neg = n < 0.0;
    let r = (n.abs() * 1000.0).round() / 1000.0;
    let whole = r.trunc() as u64;
    let frac = r - r.trunc();
    let mut s = crate::tasks::social::text::grouped(whole as usize);
    if frac > 0.0 {
        let f = format!("{:.3}", frac);
        let f = f.trim_start_matches('0').trim_end_matches('0');
        s.push_str(f);
    }
    if neg && r != 0.0 {
        s.insert(0, '-');
    }
    s
}

// ---------------------------------------------------------------- the blocks

/// count(min, max, fallback): a whole number clamped to [min, max]; anything unreadable becomes `fallback`.
pub fn count(v: Option<&Value>, min: f64, max: f64, fallback: f64) -> Value {
    let n = match v {
        Some(Value::Number(x)) => x.as_f64().unwrap_or(f64::NAN),
        Some(Value::String(s)) if !trim(s).is_empty() => {
            let cleaned: String = s.chars().filter(|c| *c != ',' && *c != ' ').collect();
            js::number(Some(&Value::String(cleaned)))
        }
        _ => f64::NAN,
    };
    num(clamp(if n.is_finite() { n } else { fallback }, min, max))
}

/// line(max, fallback) and prose(max, fallback).
pub fn line(v: Option<&Value>, max: usize, fallback: &str) -> Value {
    let s = clean_text(v, max);
    json!(if s.is_empty() { fallback.to_string() } else { s })
}

/// phrases(items, len): a short list of distinct phrases.
pub fn phrases(v: Option<&Value>, items: usize, len: usize) -> Value {
    json!(phrase_list(v, items, len))
}

pub fn phrase_list(v: Option<&Value>, items: usize, len: usize) -> Vec<String> {
    let raw: Vec<Value> = match v {
        Some(Value::Array(a)) => a.clone(),
        Some(Value::String(s)) => s.split([',', '\n']).map(|x| json!(x)).collect(),
        _ => vec![],
    };
    let mut out = vec![];
    let mut seen = HashSet::new();
    for x in &raw {
        let s = clean_text(Some(x), len);
        let k = s.to_lowercase();
        if !s.is_empty() && seen.insert(k) {
            out.push(s);
        }
        if out.len() >= items {
            break;
        }
    }
    out
}

/// flag(fallback).
pub fn flag(v: Option<&Value>, fallback: bool) -> Value {
    json!(match v {
        Some(Value::Bool(b)) => *b,
        Some(Value::String(s)) if s == "true" || s == "on" || s == "yes" => true,
        Some(Value::String(s)) if s == "false" || s == "off" || s == "no" => false,
        _ => fallback,
    })
}

/// oneOf(values, fallback).
pub fn one_of(v: Option<&Value>, values: &[&str], fallback: &str) -> Value {
    json!(match v {
        Some(Value::String(s)) if values.contains(&s.as_str()) => s.clone(),
        _ => fallback.to_string(),
    })
}

pub fn is_uuid(v: &Value) -> bool {
    crate::tasks::request::is_uuid(v)
}

/// ids(max): distinct uuids (lowercased), at most `max`.
pub fn ids(v: Option<&Value>, max: usize) -> Value {
    let mut out: Vec<String> = vec![];
    if let Some(Value::Array(a)) = v {
        for x in a {
            if is_uuid(x) {
                let s = x.as_str().unwrap_or_default().to_lowercase();
                if !out.contains(&s) {
                    out.push(s);
                }
            }
        }
    }
    out.truncate(max);
    json!(out)
}

/// day(): a YYYY-MM-DD date that exists, or null.
pub fn day(v: Option<&Value>) -> Value {
    let Some(Value::String(s)) = v else { return Value::Null };
    let b = s.as_bytes();
    let shape = b.len() == 10 && b.iter().enumerate().all(|(i, c)| if i == 4 || i == 7 { *c == b'-' } else { c.is_ascii_digit() });
    if !shape {
        return Value::Null;
    }
    match chrono::NaiveDate::parse_from_str(s, "%Y-%m-%d") {
        Ok(d) if d.format("%Y-%m-%d").to_string() == *s => json!(s),
        _ => Value::Null,
    }
}

/// url(): an http(s) URL (as `new URL(...).toString()`, at most 500 characters), or null.
pub fn url(v: Option<&Value>) -> Value {
    let Some(Value::String(s)) = v else { return Value::Null };
    let t = trim(s);
    if t.is_empty() {
        return Value::Null;
    }
    let has_scheme = {
        let mut chars = t.chars();
        chars.next().is_some_and(|c| c.is_ascii_alphabetic()) && {
            let rest: String = t.chars().skip(1).take_while(|c| *c != ':').collect();
            t.len() > rest.len() + 1 && rest.chars().all(|c| c.is_ascii_alphanumeric() || c == '+' || c == '.' || c == '-') && t[1 + rest.len()..].starts_with(':')
        }
    };
    let full = if has_scheme { t.to_string() } else { format!("https://{t}") };
    match url::Url::parse(&full) {
        Ok(u) if u.scheme() == "https" || u.scheme() == "http" => json!(slice(u.as_str(), 500)),
        _ => Value::Null,
    }
}

/// decisions(values, max): row id -> one of `values`.
pub fn decisions(v: Option<&Value>, values: &[&str], max: usize) -> Value {
    let mut out = Map::new();
    if let Some(Value::Object(o)) = v {
        for (k, val) in o.iter().take(max) {
            if is_uuid(&json!(k)) {
                if let Some(s) = val.as_str().filter(|s| values.contains(s)) {
                    out.insert(k.to_lowercase(), json!(s));
                }
            }
        }
    }
    Value::Object(out)
}

/// zod's name for a value's type in "expected object, received …".
pub fn zod_type(v: Option<&Value>) -> &'static str {
    match v {
        None => "undefined",
        Some(Value::Null) => "null",
        Some(Value::Array(_)) => "array",
        Some(Value::String(_)) => "string",
        Some(Value::Number(_)) => "number",
        Some(Value::Bool(_)) => "boolean",
        Some(Value::Object(_)) => "object",
    }
}

/// `z.object(...)`'s check: the raw params as an object, or zod's first issue as (path, message).
pub fn object(v: &Value) -> Result<&Map<String, Value>, (String, String)> {
    match v {
        Value::Object(o) => Ok(o),
        other => Err((String::new(), format!("Invalid input: expected object, received {}", zod_type(Some(other))))),
    }
}

/// engine.ts parseParams's message for a recipe's params that don't fit.
pub fn settings_error(issue: (String, String)) -> String {
    let (path, message) = issue;
    format!("These settings don't work: {} {}.", if path.is_empty() { "value".to_string() } else { path }, message.to_lowercase())
}

/// A recipe's or action's object schema: `fields` builds the output from the input object.
pub fn parse_object(v: &Value, fields: impl FnOnce(&Map<String, Value>) -> Map<String, Value>) -> Result<Value, String> {
    match object(v) {
        Ok(o) => Ok(Value::Object(fields(o))),
        Err((_, m)) => Err(m),
    }
}

/// Builds a JSON object from (key, value) pairs.
pub fn obj(pairs: Vec<(&str, Value)>) -> Map<String, Value> {
    pairs.into_iter().map(|(k, v)| (k.to_string(), v)).collect()
}

// ---------------------------------------------------------------- limits.ts

pub mod limits {
    pub const FOUND: f64 = 200.0;
    pub const PER_SEARCH: f64 = 60.0;
    pub const KINDS: usize = 5;
    pub const PLACES: usize = 5;
    pub const KEEP: f64 = 100.0;
    pub const ENRICH: f64 = 50.0;
    pub const PIPELINE: f64 = 50.0;
    pub const EMAILS: f64 = 25.0;
    pub const DEALS: f64 = 50.0;
    pub const CLIENTS: f64 = 25.0;
    pub const PARTNERS: f64 = 15.0;
    pub const NAME: usize = 80;
    pub const ANGLE: usize = 300;

    pub const DRAFT_CREDITS: f64 = 1.0;
    pub const PLAN_CREDITS: f64 = 1.0;

    pub const SECONDS_SEARCH: f64 = 15.0;
    pub const SECONDS_ENRICH_EACH: f64 = 25.0;
    pub const SECONDS_ENRICH_PARALLEL: f64 = 3.0;
    pub const SECONDS_DRAFT_EACH: f64 = 6.0;
    pub const SECONDS_DRAFT_PARALLEL: f64 = 3.0;
    pub const SECONDS_WRITE: f64 = 2.0;
}

// ---------------------------------------------------------------- define.ts helpers

/// plural(n, one, many): "1 company", "1,200 companies".
pub fn plural(n: f64, one: &str, many: &str) -> String {
    format!("{} {}", locale_num(n), if n == 1.0 { one } else { many })
}

/// quoted(xs): “a”, “b”.
pub fn quoted(xs: &[String]) -> String {
    xs.iter().map(|x| format!("“{x}”")).collect::<Vec<_>>().join(", ")
}

/// joined(xs): "Austin, Dallas and Houston".
pub fn joined(xs: &[String]) -> String {
    match xs.len() {
        0 => String::new(),
        1 => xs[0].clone(),
        n => format!("{} and {}", xs[..n - 1].join(", "), xs[n - 1]),
    }
}

/// A JSON array of strings as a Vec (non-strings dropped).
pub fn strings(v: Option<&Value>) -> Vec<String> {
    v.and_then(Value::as_array).map(|a| a.iter().filter_map(|x| x.as_str().map(String::from)).collect()).unwrap_or_default()
}

/// A field as text ("" when missing or not text).
pub fn s<'a>(v: &'a Value, key: &str) -> &'a str {
    v.get(key).and_then(Value::as_str).unwrap_or_default()
}

/// A field as a number (NaN when missing or not a number).
pub fn n(v: &Value, key: &str) -> f64 {
    v.get(key).and_then(Value::as_f64).unwrap_or(f64::NAN)
}

/// A field as a bool (false when missing).
pub fn b(v: &Value, key: &str) -> bool {
    v.get(key).and_then(Value::as_bool).unwrap_or(false)
}

/// A field as optional text (None when null or missing).
pub fn opt<'a>(v: &'a Value, key: &str) -> Option<&'a str> {
    v.get(key).and_then(Value::as_str)
}

/// A field as an array (empty when missing).
pub fn arr<'a>(v: &'a Value, key: &str) -> &'a [Value] {
    v.get(key).and_then(Value::as_array).map(Vec::as_slice).unwrap_or(&[])
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn blocks_clamp_like_zod() {
        assert_eq!(count(Some(&json!("1,200")), 1.0, 2000.0, 5.0), json!(1200));
        assert_eq!(count(Some(&json!("x")), 1.0, 20.0, 5.0), json!(5));
        assert_eq!(count(Some(&json!(2.5)), 1.0, 20.0, 5.0), json!(3));
        assert_eq!(line(Some(&json!("  a <b>\n c ")), 10, "x"), json!("a b c"));
        assert_eq!(phrases(Some(&json!("Austin, austin,\nDallas")), 5, 60), json!(["Austin", "Dallas"]));
        assert_eq!(day(Some(&json!("2026-02-30"))), Value::Null);
        assert_eq!(url(Some(&json!("example.com/a"))), json!("https://example.com/a"));
        assert_eq!(plural(1200.0, "company", "companies"), "1,200 companies");
        assert_eq!(joined(&["a".into(), "b".into(), "c".into()]), "a, b and c");
    }
}
