//! JavaScript's rules where the ported tasks depend on them: `Number(x)`, `Date#toISOString`, `localeCompare` and
//! slicing by UTF-16 units, so the Rust ports read and write exactly what the TypeScript did.

use std::cmp::Ordering;

use serde_json::Value;

/// `Number(v)`: numbers as they are, numeric text (trimmed; empty is 0), true/false as 1/0, null as 0; anything else
/// (a missing value, an object, text that isn't a number) is NaN.
pub fn number(v: Option<&Value>) -> f64 {
    match v {
        Some(Value::Number(n)) => n.as_f64().unwrap_or(f64::NAN),
        Some(Value::String(s)) => {
            let t = s.trim();
            if t.is_empty() {
                return 0.0;
            }
            match t {
                "Infinity" | "+Infinity" => f64::INFINITY,
                "-Infinity" => f64::NEG_INFINITY,
                _ if t.starts_with("0x") || t.starts_with("0X") => i64::from_str_radix(&t[2..], 16).map(|n| n as f64).unwrap_or(f64::NAN),
                // Rust also reads "inf" and "nan", which JavaScript doesn't.
                _ if t.bytes().any(|b| b.is_ascii_alphabetic() && b != b'e' && b != b'E') => f64::NAN,
                _ => t.parse::<f64>().unwrap_or(f64::NAN),
            }
        }
        Some(Value::Bool(b)) => f64::from(u8::from(*b)),
        Some(Value::Null) => 0.0,
        _ => f64::NAN,
    }
}

/// `Number.isSafeInteger(n)`.
pub fn is_safe_integer(n: f64) -> bool {
    n.is_finite() && n.fract() == 0.0 && n.abs() <= 9_007_199_254_740_991.0
}

/// `new Date(ms).toISOString()`: milliseconds since 1970 (fractions dropped toward zero) as `YYYY-MM-DDTHH:MM:SS.sssZ`.
pub fn iso(ms: f64) -> String {
    let ms = ms.trunc() as i64;
    chrono::DateTime::from_timestamp_millis(ms).map(|d| d.format("%Y-%m-%dT%H:%M:%S%.3fZ").to_string()).unwrap_or_default()
}

/// `new Date().toISOString()`.
pub fn now_iso() -> String {
    iso(chrono::Utc::now().timestamp_millis() as f64)
}

/// `s.slice(0, n)`: the first `n` UTF-16 units (a split pair is dropped whole).
pub fn slice(s: &str, n: usize) -> String {
    super::notification_emails::js_slice(s, n)
}

/// Where an ASCII character sorts in ICU's root collation (what `localeCompare` uses): spaces, then punctuation and
/// symbols in their collation order, then digits, then letters with case set aside.
fn primary(c: char) -> (u32, u32) {
    const PUNCT: &str = "\t\n\r _-,;:!?.'\"()[]{}@*/\\&#%`^+<=>|~$";
    if let Some(i) = PUNCT.find(c) {
        return (0, i as u32);
    }
    if c.is_ascii_digit() {
        return (1, c as u32);
    }
    if c.is_ascii_alphabetic() {
        return (2, c.to_ascii_lowercase() as u32);
    }
    (3, c as u32)
}

/// `a.localeCompare(b)` for the text the tasks compare (paths, ISO dates, names): letters before case, case after
/// (lowercase first), then code points. Close to ICU's root order for ASCII; other characters sort after it by code point.
pub fn locale_compare(a: &str, b: &str) -> Ordering {
    let pa: Vec<(u32, u32)> = a.chars().map(primary).collect();
    let pb: Vec<(u32, u32)> = b.chars().map(primary).collect();
    pa.cmp(&pb)
        .then_with(|| {
            // Lowercase before uppercase at the first difference in case.
            let ca = a.chars().map(|c| c.is_ascii_uppercase());
            let cb = b.chars().map(|c| c.is_ascii_uppercase());
            ca.cmp(cb)
        })
        .then_with(|| a.cmp(b))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn javascript_numbers_dates_and_order() {
        assert_eq!(number(Some(&json!("12"))), 12.0);
        assert_eq!(number(Some(&json!(""))), 0.0);
        assert!(number(Some(&json!("inf"))).is_nan());
        assert!(number(None).is_nan());
        assert_eq!(number(Some(&json!(null))), 0.0);
        assert_eq!(iso(1_764_720_000_123.9), "2025-12-03T00:00:00.123Z");
        assert_eq!(locale_compare("/a-b", "/ab"), Ordering::Less);
        assert_eq!(locale_compare("/B", "/a"), Ordering::Greater);
        assert_eq!(locale_compare("/a", "/A"), Ordering::Less);
        assert_eq!(locale_compare("/pricing", "/pricing/team"), Ordering::Less);
    }
}
