//! What smart search needs to read and write exactly as the TypeScript did: JavaScript's rounding and number text,
//! string lengths and slices in UTF-16 units (the window's spans index the query that way), its regular expressions'
//! ASCII `\b`, `\d` and `\w`, and `Date.UTC`'s calendar sums.

use regex::Regex;

pub use crate::models::catalog::js::{num, opt};

/// `Math.round`: halves go up (-2.5 is -2), unlike Rust's `round`.
pub fn round(x: f64) -> f64 {
    let f = x.floor();
    if x - f >= 0.5 {
        f + 1.0
    } else {
        f
    }
}

/// `String(n)` for the numbers smart search writes (no exponents at these sizes).
pub fn num_str(n: f64) -> String {
    if n.is_finite() && n.fract() == 0.0 && n.abs() < 1e21 {
        format!("{:.0}", if n == 0.0 { 0.0 } else { n })
    } else if n.is_nan() {
        "NaN".into()
    } else {
        format!("{n}")
    }
}

/// A number as JavaScript writes it in JSON (2, not 2.0).
pub fn value(n: f64) -> serde_json::Value {
    if n.is_finite() && n.fract() == 0.0 && n.abs() < 9.007_199_254_740_992e15 {
        serde_json::json!(n as i64)
    } else if n.is_finite() {
        serde_json::json!(n)
    } else {
        serde_json::Value::Null
    }
}

/// `+n.toFixed(d)` as text: "1.0" reads back as 1, so "1".
pub fn fixed_num(n: f64, d: usize) -> String {
    num_str(crate::models::manager::decide::to_fixed(n, d).parse::<f64>().unwrap_or(n))
}

/// `String(v ?? "")` for a JSON value.
pub fn string(v: Option<&serde_json::Value>) -> String {
    use serde_json::Value;
    match v {
        None | Some(Value::Null) => String::new(),
        Some(Value::String(s)) => s.clone(),
        Some(Value::Number(n)) => n.as_f64().map(num_str).unwrap_or_default(),
        Some(Value::Bool(b)) => b.to_string(),
        Some(Value::Array(a)) => a.iter().map(|x| string(Some(x))).collect::<Vec<_>>().join(","),
        Some(Value::Object(_)) => "[object Object]".into(),
    }
}

/// `s.length`.
pub fn len16(s: &str) -> usize {
    s.encode_utf16().count()
}

/// The byte index where the first `units` UTF-16 units of `s` end (`s.slice(0, units)`).
pub fn cut16(s: &str, units: usize) -> &str {
    let mut n = 0;
    for (i, c) in s.char_indices() {
        n += c.len_utf16();
        if n > units {
            return &s[..i];
        }
    }
    s
}

/// A byte offset as a UTF-16 offset.
pub fn at16(s: &str, byte: usize) -> usize {
    len16(&s[..byte.min(s.len())])
}

/// JavaScript's default sort: by UTF-16 code units.
pub fn cmp16(a: &str, b: &str) -> std::cmp::Ordering {
    a.encode_utf16().cmp(b.encode_utf16())
}

/// A JavaScript regular expression's source as Rust's: `\b`, `\d` and `\w` are ASCII-only there.
pub fn re(source: &str) -> Regex {
    let mut out = String::with_capacity(source.len() + 32);
    let mut chars = source.chars().peekable();
    while let Some(c) = chars.next() {
        if c == '\\' {
            match chars.next() {
                Some('b') => out.push_str(r"(?-u:\b)"),
                Some('d') => out.push_str("[0-9]"),
                Some('w') => out.push_str("[0-9A-Za-z_]"),
                Some(o) => {
                    out.push('\\');
                    out.push(o);
                }
                None => out.push('\\'),
            }
        } else {
            out.push(c);
        }
    }
    Regex::new(&out).unwrap_or_else(|e| panic!("bad pattern {source}: {e}"))
}

/// Whether `s[i]` is a JavaScript word character (`\w`, ASCII).
pub fn word_byte(s: &str, i: usize) -> bool {
    s.as_bytes().get(i).is_some_and(|b| b.is_ascii_alphanumeric() || *b == b'_')
}

/// JavaScript's `\b` at byte `i` of `s`.
pub fn boundary(s: &str, i: usize) -> bool {
    let before = i > 0 && word_byte(s, i - 1);
    before != word_byte(s, i)
}

// ------------------------------------------------------------------------------------------------ dates

/// Days since 1970-01-01 of a proleptic Gregorian date (month 1-12).
fn days_from_civil(y: i64, m: i64, d: i64) -> i64 {
    let y = if m <= 2 { y - 1 } else { y };
    let era = y.div_euclid(400);
    let yoe = y - era * 400;
    let mp = (m + 9) % 12;
    let doy = (153 * mp + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146_097 + doe - 719_468
}

/// The date of a day number: (year, month 1-12, day 1-31).
fn civil_from_days(z: i64) -> (i64, i64, i64) {
    let z = z + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let y = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    (if m <= 2 { y + 1 } else { y }, m, d)
}

/// A UTC calendar day, read as `new Date(ms)` would be.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Day {
    pub year: i64,
    /// 0-11, as getUTCMonth().
    pub month0: i64,
    pub day: i64,
}

impl Day {
    pub fn of_ms(ms: i64) -> Day {
        let (y, m, d) = civil_from_days(ms.div_euclid(86_400_000));
        Day { year: y, month0: m - 1, day: d }
    }

    /// `new Date(Date.UTC(y, month0, day))`: months and days past their ends roll over, as JavaScript's do.
    pub fn utc(y: i64, month0: i64, day: i64) -> Day {
        let y = y + month0.div_euclid(12);
        let m = month0.rem_euclid(12) + 1;
        let (y, m, d) = civil_from_days(days_from_civil(y, m, 1) + day - 1);
        Day { year: y, month0: m - 1, day: d }
    }

    /// "2026-01-05".
    pub fn ymd(self) -> String {
        format!("{}-{:02}-{:02}", self.year, self.month0 + 1, self.day)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rounds_and_writes_numbers_as_javascript() {
        assert_eq!(round(-2.5), -2.0);
        assert_eq!(round(2.5), 3.0);
        assert_eq!(num_str(2.0), "2");
        assert_eq!(num_str(-0.0), "0");
        assert_eq!(num_str(41.85), "41.85");
        assert_eq!(fixed_num(1.04, 1), "1");
        assert_eq!(fixed_num(2.25, 1), "2.3");
        assert_eq!(len16("a😀"), 3);
        assert_eq!(cut16("ab😀c", 3), "ab");
        assert!(re(r"\bnear\b").is_match("x near y"));
        assert!(!re(r"\bnear\b").is_match("xnear"));
        // A non-ASCII letter isn't a word character in JavaScript.
        assert!(re(r"\bk\b").is_match("københavn"));
    }

    #[test]
    fn rolls_dates_over_as_date_utc_does() {
        assert_eq!(Day::utc(2026, -1, 1).ymd(), "2025-12-01");
        assert_eq!(Day::utc(2026, 11, 0).ymd(), "2026-11-30");
        assert_eq!(Day::utc(2025, 1, 29).ymd(), "2025-03-01");
        assert_eq!(Day::utc(2026, 11 - 18, 1).ymd(), "2025-06-01");
        assert_eq!(Day::of_ms(1_796_126_400_000), Day { year: 2026, month0: 11, day: 1 });
    }
}
