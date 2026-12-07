//! JavaScript's number rules the ported TypeScript relies on: `Math.round`, `toFixed` and how `JSON.stringify` writes a
//! number. Shared by the job kinds of the app and of the headless engine (no Tauri, no models).

use serde_json::{json, Value};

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

/// JavaScript's `n.toFixed(d)`: the exact value rounded half away from zero (Rust's own formatting rounds half to even).
pub fn to_fixed(n: f64, d: usize) -> String {
    if !n.is_finite() {
        return n.to_string();
    }
    let exact = format!("{:.40}", n.abs());
    let (int, frac) = exact.split_once('.').unwrap_or((&exact, ""));
    let mut digits: Vec<u8> = int.bytes().chain(frac.bytes().take(d)).map(|b| b - b'0').collect();
    let next = frac.as_bytes().get(d).map_or(0, |b| b - b'0');
    if next >= 5 {
        let mut i = digits.len();
        loop {
            if i == 0 {
                digits.insert(0, 1);
                break;
            }
            i -= 1;
            if digits[i] == 9 {
                digits[i] = 0;
            } else {
                digits[i] += 1;
                break;
            }
        }
    }
    let split = digits.len() - d;
    let s: String = digits.iter().map(|x| (x + b'0') as char).collect();
    let body = if d == 0 { s } else { format!("{}.{}", &s[..split], &s[split..]) };
    // As JavaScript: (-0.004).toFixed(2) is "-0.00".
    if n < 0.0 { format!("-{body}") } else { body }
}
