//! sizes.ts: company size and revenue as files write them, as numbers and standard bands.

use super::js::{lower, round, trim};
use super::tables::{tables, Band};

/// A matched number's value: separators out of thousands, a decimal comma read as a point, times its unit.
fn value_of(num: &str, unit: Option<&str>) -> f64 {
    let t = tables();
    let n = if t.size_thousands_whole.is_match(num) {
        num.chars().filter(|c| !(*c == ',' || *c == '.' || super::js::is_ws(*c))).collect::<String>()
    } else {
        num.replacen(',', ".", 1)
    };
    // The patterns only let digits and one point through, which Number() and Rust read alike.
    let v: f64 = n.parse().unwrap_or(f64::NAN);
    v * unit.map_or(1.0, |u| t.size_units.get(u).copied().unwrap_or(f64::NAN))
}

pub struct Range {
    pub min: f64,
    pub max: Option<f64>,
}

fn to_range(raw: Option<&str>) -> Option<Range> {
    let raw = raw?;
    if trim(raw).is_empty() {
        return None;
    }
    let t = tables();
    let s = t.size_currency.replace_all(&lower(raw), " ").into_owned();
    let mut values: Vec<f64> = t
        .size_number
        .captures_iter(&s)
        .map(|m| value_of(&m[1], m.get(2).map(|u| u.as_str())))
        .filter(|v| v.is_finite())
        .collect();
    let units: Vec<String> = t.size_unit_after.captures_iter(&s).map(|m| m[1].to_string()).collect();
    if values.len() == 2 && units.len() == 1 && t.size_shared_unit.is_match(&s) && values[0] < values[1] / 100.0 {
        values[0] *= t.size_units.get(&units[0]).copied().unwrap_or(f64::NAN);
    }
    match values.as_slice() {
        [] => None,
        [a, b, ..] => Some(Range { min: a.min(*b), max: Some(a.max(*b)) }),
        [v] if t.size_plus.is_match(&s) => Some(Range { min: *v, max: None }),
        [v] if t.size_under.is_match(&s) => Some(Range { min: 0.0, max: Some(*v) }),
        [v] => Some(Range { min: *v, max: Some(*v) }),
    }
}

/// sizePoint(): one number for a range (geometric middle; just past the start of an open one), rounded.
fn size_point(min: f64, max: Option<f64>, open: bool) -> f64 {
    let p = match max {
        None if open => min + 1.0,
        None => min,
        Some(m) if m == min => min,
        Some(m) if min > 0.0 => (min * m).sqrt(),
        Some(m) => m / 2.0,
    };
    round(p)
}

fn band_of(bands: &'static [Band], point: f64, inclusive: bool) -> Option<&'static str> {
    bands.iter().find(|b| b.max.is_none_or(|m| if inclusive { point <= m } else { point < m })).map(|b| b.id.as_str())
}

pub struct Size {
    pub min: f64,
    pub max: Option<f64>,
    pub point: f64,
    pub band: Option<&'static str>,
}

/// parseEmployees(): "51 to 200" -> 51..200, point 101, band 51-200; "Self-employed" -> 1.
pub fn parse_employees(raw: Option<&str>) -> Option<Size> {
    let raw = raw.filter(|r| !r.is_empty())?;
    let t = tables();
    if t.size_self_employed.is_match(&lower(raw)) {
        return Some(Size { min: 1.0, max: Some(1.0), point: 1.0, band: Some("1-10") });
    }
    let r = to_range(Some(raw))?;
    if r.min.is_nan() || r.min < 0.0 || r.min > 5e6 || r.max.is_some_and(|m| m > 5e6) {
        return None;
    }
    let min = round(r.min);
    let max = r.max.map(round);
    let point = size_point(min, max, true);
    Some(Size { min, max, point, band: band_of(&t.employee_bands, point, true) })
}

/// parseRevenue(): "$10M" -> 1e7, band 10M-50M; amounts at face value whatever the currency.
pub fn parse_revenue(raw: Option<&str>) -> Option<Size> {
    let r = to_range(raw)?;
    if r.min.is_nan() || r.min < 0.0 || r.min > 1e13 {
        return None;
    }
    let point = size_point(r.min, r.max, false);
    Some(Size { min: r.min, max: r.max, point, band: band_of(&tables().revenue_bands, point, false) })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_sizes() {
        let e = parse_employees(Some("51 to 200")).unwrap();
        assert_eq!((e.min, e.max, e.point, e.band), (51.0, Some(200.0), 101.0, Some("51-200")));
        let e = parse_employees(Some("10,000+")).unwrap();
        assert_eq!((e.min, e.max, e.band), (10000.0, None, Some("10001+")));
        assert_eq!(parse_employees(Some("1-5k")).unwrap().min, 1000.0);
        assert_eq!(parse_employees(Some("Self-employed")).unwrap().point, 1.0);
        let r = parse_revenue(Some("£2.5m")).unwrap();
        assert_eq!((r.min, r.band), (2.5e6, Some("1M-10M")));
        assert_eq!(parse_revenue(Some("1B")).unwrap().band, Some("1B+"));
        assert!(parse_revenue(Some("lots")).is_none());
    }
}
