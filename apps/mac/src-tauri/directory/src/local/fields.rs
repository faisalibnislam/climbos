//! The newer Directory fields the import reads value by value (packages/leads/src/directory-fields, ported for the
//! import's clean-up, normalise.rs): job start dates (job-start.ts), seniority and department columns (values.ts)
//! and geo locations (geo.ts). Same answers as the TypeScript; the word lists come from data/normalise.json.

use std::time::{SystemTime, UNIX_EPOCH};

use serde_json::Value;
use unicode_normalization::UnicodeNormalization;

use super::normalise_data::lists;
use super::places::{country_box, nearest_place};
use crate::clean::js::{lower, round, trim};
use crate::clean::tables::static_re;
use crate::clean::titles::{department_of_title, seniority_of_title};

// ---------------------------------------------------------------- seniority and department (values.ts)

/// values.ts's key(): accents off (NFD), lower case, anything but letters and digits as one space.
fn key(s: &str) -> String {
    let d: String = s.nfd().collect();
    let d = static_re!(r"\p{M}").replace_all(&d, "");
    let l = lower(&d);
    let k = static_re!(r"[^a-z0-9]+").replace_all(&l, " ");
    trim(&k).to_string()
}

/// `String(x)` of a JSON value, as the TypeScript's `j.map(String)` writes it.
fn js_string(v: &Value) -> String {
    match v {
        Value::String(s) => s.clone(),
        Value::Null => "null".into(),
        Value::Bool(b) => b.to_string(),
        Value::Number(n) => n.as_f64().map(js_number).unwrap_or_default(),
        Value::Array(a) => a.iter().map(|x| if x.is_null() { String::new() } else { js_string(x) }).collect::<Vec<_>>().join(","),
        Value::Object(_) => "[object Object]".into(),
    }
}

/// A number as JavaScript prints it (the ranges these fields see).
pub fn js_number(x: f64) -> String {
    if x == 0.0 {
        return "0".into();
    }
    if x.is_nan() {
        return "NaN".into();
    }
    if x.is_infinite() {
        return if x > 0.0 { "Infinity".into() } else { "-Infinity".into() };
    }
    let a = x.abs();
    if (1e-6..1e21).contains(&a) {
        format!("{x}")
    } else {
        // Exponent form, as JavaScript writes very large and very small numbers: 1e+21, 1.5e-7.
        let s = format!("{x:e}");
        match s.split_once('e') {
            Some((m, e)) if !e.starts_with('-') => format!("{m}e+{e}"),
            _ => s,
        }
    }
}

/// The parts of a multi-value cell: "['sales', 'marketing']", "sales; marketing", "sales|marketing".
fn parts_of(raw: &str) -> Vec<String> {
    let mut s = trim(raw).to_string();
    if s.starts_with('[') {
        match serde_json::from_str::<Value>(&s.replace('\'', "\"")) {
            Ok(Value::Array(a)) => return a.iter().map(js_string).filter(|x| !x.is_empty()).collect(),
            Ok(_) => {}
            Err(_) => s = static_re!(r"^\[|\]$").replace_all(&s, "").into_owned(),
        }
    }
    static_re!(r"\s*[;|,/]\s*")
        .split(&s)
        .map(|x| trim(&static_re!(r#"^["']|["']$"#).replace_all(x, "")).to_string())
        .filter(|x| !x.is_empty())
        .collect()
}

/// mapSeniorityValue(): a seniority cell to a standard value (the first part that maps), or None.
pub fn map_seniority_value(raw: Option<&str>, strict: bool) -> Option<&'static str> {
    let raw = raw.filter(|r| !r.is_empty())?;
    let l = lists();
    for part in parts_of(raw) {
        let k = key(&part);
        if k.is_empty() {
            continue;
        }
        let underscored = k.replace(' ', "_");
        if let Some(s) = l.d.seniorities.iter().find(|s| **s == underscored) {
            return Some(s.as_str());
        }
        if let Some((s, _)) = l.d.seniority_labels.iter().find(|(_, label)| key(label) == k) {
            return Some(s.as_str());
        }
        if let Some(v) = l.seniority_words.get(&k) {
            return Some(v.as_str());
        }
        if strict {
            continue;
        }
        // Anything else through the title rules ("Senior Manager" -> manager); their fallback "staff" isn't a match here.
        if let Some(t) = seniority_of_title(&part).filter(|t| *t != "staff") {
            return Some(t);
        }
    }
    None
}

/// mapDepartmentValue(): a department or function cell to a standard department (the first part that maps), or None.
pub fn map_department_value(raw: Option<&str>, strict: bool) -> Option<&'static str> {
    let raw = raw.filter(|r| !r.is_empty())?;
    let l = lists();
    for part in parts_of(raw) {
        let k = key(&part);
        if k.is_empty() {
            continue;
        }
        let underscored = k.replace(' ', "_");
        if underscored != "other" {
            if let Some(d) = l.d.departments.iter().find(|d| **d == underscored) {
                return Some(d.as_str());
            }
        }
        if let Some((d, _)) = l.d.department_labels.iter().find(|(d, label)| d != "other" && key(label) == k) {
            return Some(d.as_str());
        }
        if let Some(v) = l.department_words.get(&k) {
            return Some(v.as_str());
        }
        if strict {
            continue;
        }
        if let Some(t) = department_of_title(&part).filter(|t| *t != "other") {
            return Some(t);
        }
    }
    None
}

// ---------------------------------------------------------------- job start dates (job-start.ts)

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum JobStartPrecision {
    Day,
    Month,
    Year,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum JobStart {
    /// "2017-06-01", "2017-06" or "2017".
    Ok { value: String, precision: JobStartPrecision },
    /// "unreadable", "future" or "too_old".
    Bad(&'static str),
}

/// Days since 1970-01-01 of a (proleptic Gregorian) date; months and days out of range roll over as Date.UTC's do.
fn days_from_civil(y: i64, m: i64, d: i64) -> i64 {
    // Months out of 1..12 move the year, as Date.UTC does.
    let y = y + (m - 1).div_euclid(12);
    let m = (m - 1).rem_euclid(12) + 1;
    let y = if m <= 2 { y - 1 } else { y };
    let era = y.div_euclid(400);
    let yoe = y - era * 400;
    let mp = (m + 9) % 12;
    let doy = (153 * mp + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146_097 + doe - 719_468
}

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

/// Today (UTC) as days since 1970-01-01.
pub fn today_days() -> i64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs() as i64 / 86_400).unwrap_or(0)
}

fn days_in(y: i64, m: i64) -> i64 {
    days_from_civil(y, m + 1, 1) - days_from_civil(y, m, 1)
}

fn build(y: f64, m: Option<f64>, d: Option<f64>, today: i64) -> JobStart {
    if y.fract() != 0.0 || !(1000.0..=9999.0).contains(&y) {
        return JobStart::Bad("unreadable");
    }
    let y = y as i64;
    if let Some(m) = m {
        if !(1.0..=12.0).contains(&m) {
            return JobStart::Bad("unreadable");
        }
    }
    let (m, d) = (m.map(|x| x as i64), d.map(|x| x as i64));
    if let Some(d) = d {
        match m {
            Some(m) if d >= 1 && d <= days_in(y, m) => {}
            _ => return JobStart::Bad("unreadable"),
        }
    }
    if y < lists().d.job_start_min_year as i64 {
        return JobStart::Bad("too_old");
    }
    // A value is in the future when its earliest possible day is after today.
    if days_from_civil(y, m.unwrap_or(1), d.unwrap_or(1)) > today {
        return JobStart::Bad("future");
    }
    match (m, d) {
        (Some(m), Some(d)) => JobStart::Ok { value: format!("{y}-{m:02}-{d:02}"), precision: JobStartPrecision::Day },
        (Some(m), None) => JobStart::Ok { value: format!("{y}-{m:02}"), precision: JobStartPrecision::Month },
        _ => JobStart::Ok { value: y.to_string(), precision: JobStartPrecision::Year },
    }
}

fn n(s: &str) -> f64 {
    s.parse().unwrap_or(f64::NAN)
}

/// parseJobStart(): a job start date as a file writes it ("2017-06-01", "2017-06", "06/2017", "Jun 2017",
/// "2017", "6/1/2017", an ISO timestamp or an Excel day number), None for an empty cell. `today` is days since
/// 1970-01-01 (today_days()).
pub fn parse_job_start(raw: Option<&str>, today: i64) -> Option<JobStart> {
    let raw = raw?;
    let s = trim(raw);
    let s = static_re!(r#"^["']|["']$"#).replace_all(s, "");
    let s = trim(&s).to_string();
    if s.is_empty() || static_re!(r"^(?i:n/?a|null|none|-+|unknown|present|current)$").is_match(&s) {
        return None;
    }
    // ISO: 2017-06-01, 2017-06-01T00:00:00Z, 2017/06/01, 2017.06.01, 2017-06, 2017/6
    if let Some(m) = static_re!(r"^(\d{4})[-/.](\d{1,2})(?:[-/.](\d{1,2}))?(?:[T ][\d:.]+(?:Z|[+-]\d{2}:?\d{2})?)?$").captures(&s) {
        return Some(build(n(&m[1]), Some(n(&m[2])), m.get(3).map(|x| n(x.as_str())), today));
    }
    // 20170601
    if let Some(m) = static_re!(r"^(\d{4})(\d{2})(\d{2})$").captures(&s) {
        return Some(build(n(&m[1]), Some(n(&m[2])), Some(n(&m[3])), today));
    }
    // A year alone.
    if let Some(m) = static_re!(r"^(\d{4})$").captures(&s) {
        return Some(build(n(&m[1]), None, None, today));
    }
    // An Excel day number (whole or with a time part): 1950 is 18,264; 2100 is 73,051.
    if let Some(m) = static_re!(r"^(\d{5})(?:\.\d+)?$").captures(&s) {
        let v = n(&m[1]) as i64;
        if !(10_000..=80_000).contains(&v) {
            return Some(JobStart::Bad("unreadable"));
        }
        // Excel's 1900 system counts from 1899-12-30.
        let (y, mo, d) = civil_from_days(days_from_civil(1899, 12, 30) + v);
        return Some(build(y as f64, Some(mo as f64), Some(d as f64), today));
    }
    // 06/2017, 6-2017, 06.2017
    if let Some(m) = static_re!(r"^(\d{1,2})[-/.](\d{4})$").captures(&s) {
        return Some(build(n(&m[2]), Some(n(&m[1])), None, today));
    }
    // 6/1/2017 or 25/12/2017 (US order unless the first number is over 12), 2-digit years refused.
    if let Some(m) = static_re!(r"^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$").captures(&s) {
        let (a, b, y) = (n(&m[1]), n(&m[2]), n(&m[3]));
        return Some(if a > 12.0 { build(y, Some(b), Some(a), today) } else { build(y, Some(a), Some(b), today) });
    }
    // Jun 2017, June 2017, Jun-2017, 1 Jun 2017, June 1, 2017
    let words = lower(&s).replace(',', " ");
    let words = static_re!(r"\s+").replace_all(&words, " ");
    let words = trim(&words);
    let months = &lists().months;
    if let Some(m) = static_re!(r"^([a-z]+)\.?[ -](\d{4})$").captures(words) {
        if let Some(&mo) = months.get(&m[1]) {
            return Some(build(n(&m[2]), Some(mo as f64), None, today));
        }
    }
    if let Some(m) = static_re!(r"^(\d{1,2})(?:st|nd|rd|th)? ([a-z]+)\.? (\d{4})$").captures(words) {
        if let Some(&mo) = months.get(&m[2]) {
            return Some(build(n(&m[3]), Some(mo as f64), Some(n(&m[1])), today));
        }
    }
    if let Some(m) = static_re!(r"^([a-z]+)\.? (\d{1,2})(?:st|nd|rd|th)? (\d{4})$").captures(words) {
        if let Some(&mo) = months.get(&m[1]) {
            return Some(build(n(&m[3]), Some(mo as f64), Some(n(&m[2])), today));
        }
    }
    Some(JobStart::Bad("unreadable"))
}

// ---------------------------------------------------------------- geo locations (geo.ts)

/// A point (s = n, w = e) or an area, rounded to two decimals (about 1 km).
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Geo {
    pub lat: f64,
    pub lng: f64,
    pub s: f64,
    pub w: f64,
    pub n: f64,
    pub e: f64,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum GeoOrder {
    LatLng,
    LngLat,
    GeoJson,
}

/// roundCoord(): two decimal places, never -0.
pub fn round_coord(x: f64) -> f64 {
    let r = round(x * 100.0) / 100.0;
    if r == 0.0 {
        0.0
    } else {
        r
    }
}

fn ok_lat(x: f64) -> bool {
    x.is_finite() && x.abs() <= 90.0
}

fn ok_lng(x: f64) -> bool {
    x.is_finite() && x.abs() <= 180.0
}

fn from_box(s: f64, w: f64, n: f64, e: f64, lat: Option<f64>, lng: Option<f64>) -> Geo {
    Geo {
        lat: round_coord(lat.unwrap_or((s + n) / 2.0)),
        lng: round_coord(lng.unwrap_or((w + e) / 2.0)),
        s: round_coord(s.min(n)),
        n: round_coord(s.max(n)),
        w: round_coord(w.min(e)),
        e: round_coord(w.max(e)),
    }
}

fn point(lat: f64, lng: f64) -> Geo {
    from_box(lat, lng, lat, lng, Some(lat), Some(lng))
}

/// How well a (lat, lng) reading fits: inside the hinted country's box, then the distance to the nearest known place.
fn fit(lat: f64, lng: f64, country: Option<&str>) -> (Option<bool>, f64) {
    let inside = country.and_then(country_box).map(|b| lat >= b.s && lat <= b.n && lng >= b.w && lng <= b.e);
    let km = nearest_place(lat, lng, 2000.0).map(|(_, km)| km).unwrap_or(f64::INFINITY);
    (inside, km)
}

/// Which order pairs of two numbers are in: decided by range, then the country column, then the nearest known place.
fn choose_order(pairs: &[(f64, f64)], country: Option<&str>, fallback: GeoOrder) -> Option<GeoOrder> {
    let can_lat_lng = pairs.iter().all(|&(a, b)| ok_lat(a) && ok_lng(b));
    let can_lng_lat = pairs.iter().all(|&(a, b)| ok_lng(a) && ok_lat(b));
    if can_lat_lng && !can_lng_lat {
        return Some(GeoOrder::LatLng);
    }
    if can_lng_lat && !can_lat_lng {
        return Some(GeoOrder::LngLat);
    }
    if !can_lat_lng && !can_lng_lat {
        return None;
    }
    let len = pairs.len() as f64;
    let (a, b) = pairs.iter().fold((0.0, 0.0), |(x, y), &(p, q)| (x + p / len, y + q / len));
    let (in1, km1) = fit(a, b, country);
    let (in2, km2) = fit(b, a, country);
    if let Some(i) = in1 {
        if Some(i) != in2 {
            return Some(if i { GeoOrder::LatLng } else { GeoOrder::LngLat });
        }
    }
    if km1 < 300.0 && km1 * 3.0 < km2 {
        return Some(GeoOrder::LatLng);
    }
    if km2 < 300.0 && km2 * 3.0 < km1 {
        return Some(GeoOrder::LngLat);
    }
    Some(fallback)
}

fn positions(g: &Value, out: &mut Vec<(f64, f64)>) {
    let Value::Object(o) = g else { return };
    match o.get("type").and_then(Value::as_str) {
        Some("Feature") => {
            if let Some(x) = o.get("geometry") {
                positions(x, out)
            }
        }
        Some("FeatureCollection") => o.get("features").and_then(Value::as_array).into_iter().flatten().for_each(|f| positions(f, out)),
        Some("GeometryCollection") => o.get("geometries").and_then(Value::as_array).into_iter().flatten().for_each(|f| positions(f, out)),
        _ => {
            fn walk(c: &Value, out: &mut Vec<(f64, f64)>) {
                if let Value::Array(a) = c {
                    if let (Some(x), Some(y)) = (a.first().and_then(Value::as_f64), a.get(1).and_then(Value::as_f64)) {
                        if a[0].is_number() && a[1].is_number() {
                            out.push((x, y));
                            return;
                        }
                    }
                    a.iter().for_each(|x| walk(x, out));
                }
            }
            if let Some(c) = o.get("coordinates") {
                walk(c, out)
            }
        }
    }
}

/// JavaScript's Number() of text (what geo.ts reads "LL:" pairs with): empty is 0, words are NaN.
fn js_to_number(s: &str) -> f64 {
    let t = trim(s);
    if t.is_empty() {
        return 0.0;
    }
    match t {
        "Infinity" | "+Infinity" => return f64::INFINITY,
        "-Infinity" => return f64::NEG_INFINITY,
        _ => {}
    }
    let lower = t.to_ascii_lowercase();
    for (p, radix) in [("0x", 16), ("0o", 8), ("0b", 2)] {
        if let Some(rest) = lower.strip_prefix(p) {
            return u64::from_str_radix(rest, radix).map(|v| v as f64).unwrap_or(f64::NAN);
        }
    }
    if t.bytes().any(|b| b.is_ascii_alphabetic() && b != b'e' && b != b'E') {
        return f64::NAN;
    }
    t.parse().unwrap_or(f64::NAN)
}

/// parseGeo(): a geo location cell (a point, an area's two corners "lng,lat; lng,lat", GeoJSON, WKT POINT, or a
/// "LL:<lat>,<lng>" pair from separate columns). None for an empty cell, Some(None) for one that can't be read.
/// `country` is the row's country column (a hint for which way round the numbers are).
pub fn parse_geo(raw: Option<&str>, country: Option<&str>) -> Option<Option<(Geo, GeoOrder)>> {
    let s = trim(raw?);
    if s.is_empty() || static_re!(r"^(?i:null|n/?a|none|-+|\[\]|\{\})$").is_match(s) {
        return None;
    }
    if let Some(rest) = s.strip_prefix("LL:") {
        let v: Vec<f64> = rest.split(',').map(js_to_number).collect();
        let (la, ln) = (v.first().copied().unwrap_or(f64::NAN), v.get(1).copied().unwrap_or(f64::NAN));
        return Some((ok_lat(la) && ok_lng(ln) && !(la == 0.0 && ln == 0.0)).then(|| (point(la, ln), GeoOrder::LatLng)));
    }
    if s.starts_with('{') {
        let Ok(j) = serde_json::from_str::<Value>(s) else { return Some(None) };
        let mut pos = Vec::new();
        positions(&j, &mut pos);
        pos.retain(|&(lng, lat)| ok_lng(lng) && ok_lat(lat));
        if pos.is_empty() {
            return Some(None);
        }
        if pos.len() == 1 {
            return Some(Some((point(pos[0].1, pos[0].0), GeoOrder::GeoJson)));
        }
        let len = pos.len() as f64;
        let lat = pos.iter().fold(0.0, |a, p| a + p.1) / len;
        let lng = pos.iter().fold(0.0, |a, p| a + p.0) / len;
        let min = |f: fn(&(f64, f64)) -> f64| pos.iter().map(f).fold(f64::INFINITY, f64::min);
        let max = |f: fn(&(f64, f64)) -> f64| pos.iter().map(f).fold(f64::NEG_INFINITY, f64::max);
        let g = from_box(min(|p| p.1), min(|p| p.0), max(|p| p.1), max(|p| p.0), Some(lat), Some(lng));
        return Some(Some((g, GeoOrder::GeoJson)));
    }
    // "POINT(lng lat)" (WKT) reads as GeoJSON order.
    if let Some(m) = static_re!(r"^(?i:POINT)\s*\(\s*([-+]?\d{1,3}(?:\.\d+)?)\s+([-+]?\d{1,3}(?:\.\d+)?)\s*\)$").captures(s) {
        let (lng, lat) = (n(&m[1]), n(&m[2]));
        return Some((ok_lat(lat) && ok_lng(lng)).then(|| (point(lat, lng), GeoOrder::LngLat)));
    }
    let mut pairs = Vec::new();
    for p in static_re!(r"\s*[;|]\s*").split(s).filter(|p| !p.is_empty()) {
        let Some(m) = static_re!(r"^\s*\(?\s*([-+]?\d{1,3}(?:\.\d+)?)\s*[,\s]\s*([-+]?\d{1,3}(?:\.\d+)?)\s*\)?\s*$").captures(p) else {
            return Some(None);
        };
        pairs.push((n(&m[1]), n(&m[2])));
    }
    // A list of four numbers ("w,s,e,n" bbox) isn't guessed at: too many orders.
    if pairs.is_empty() || pairs.len() > 2 || pairs.iter().all(|&(a, b)| a == 0.0 && b == 0.0) {
        return Some(None);
    }
    // A single point is usually written lat, lng; an area's corners lng,lat (GeoJSON's order, as Apollo writes them).
    let fallback = if pairs.len() == 1 { GeoOrder::LatLng } else { GeoOrder::LngLat };
    let Some(order) = choose_order(&pairs, country, fallback) else { return Some(None) };
    let ll: Vec<(f64, f64)> = pairs.iter().map(|&(a, b)| if order == GeoOrder::LatLng { (a, b) } else { (b, a) }).collect();
    if ll.len() == 1 {
        return Some(Some((point(ll[0].0, ll[0].1), order)));
    }
    let (p, q) = (ll[0], ll[1]);
    Some(Some((from_box(p.0.min(q.0), p.1.min(q.1), p.0.max(q.0), p.1.max(q.1), None, None), order)))
}

/// formatGeoValue(): "lat,lng" for a point, "lat,lng;s,w,n,e" for an area.
pub fn format_geo_value(g: &Geo) -> String {
    let c = format!("{},{}", js_number(round_coord(g.lat)), js_number(round_coord(g.lng)));
    if g.s == g.n && g.w == g.e {
        c
    } else {
        format!("{c};{},{},{},{}", js_number(round_coord(g.s)), js_number(round_coord(g.w)), js_number(round_coord(g.n)), js_number(round_coord(g.e)))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn today() -> i64 {
        days_from_civil(2026, 12, 3)
    }

    fn ok(v: &str) -> Option<String> {
        match parse_job_start(Some(v), today()) {
            Some(JobStart::Ok { value, .. }) => Some(value),
            _ => None,
        }
    }

    #[test]
    fn job_start_dates() {
        assert_eq!(ok("2017-06-01").as_deref(), Some("2017-06-01"));
        assert_eq!(ok("2017-06-01T00:00:00Z").as_deref(), Some("2017-06-01"));
        assert_eq!(ok("2017/6").as_deref(), Some("2017-06"));
        assert_eq!(ok("20170601").as_deref(), Some("2017-06-01"));
        assert_eq!(ok("2017").as_deref(), Some("2017"));
        assert_eq!(ok("25569").as_deref(), Some("1970-01-01"));
        assert_eq!(ok("06/2017").as_deref(), Some("2017-06"));
        assert_eq!(ok("6/1/2017").as_deref(), Some("2017-06-01"));
        assert_eq!(ok("25/12/2017").as_deref(), Some("2017-12-25"));
        assert_eq!(ok("Jun 2017").as_deref(), Some("2017-06"));
        assert_eq!(ok("June 1, 2017").as_deref(), Some("2017-06-01"));
        assert_eq!(ok("1st Jun 2017").as_deref(), Some("2017-06-01"));
        assert_eq!(parse_job_start(Some("2031-01-01"), today()), Some(JobStart::Bad("future")));
        assert_eq!(parse_job_start(Some("1940"), today()), Some(JobStart::Bad("too_old")));
        assert_eq!(parse_job_start(Some("2017-02-30"), today()), Some(JobStart::Bad("unreadable")));
        assert_eq!(parse_job_start(Some("Jun '17"), today()), Some(JobStart::Bad("unreadable")));
        assert_eq!(parse_job_start(Some(" n/a "), today()), None);
        assert_eq!(parse_job_start(Some("present"), today()), None);
        assert_eq!(civil_from_days(days_from_civil(2024, 2, 29)), (2024, 2, 29));
        assert_eq!(days_in(2024, 2), 29);
        assert_eq!(days_in(2023, 12), 31);
    }

    #[test]
    fn seniority_and_department_columns() {
        assert_eq!(map_seniority_value(Some("entry"), false), Some("entry"));
        assert_eq!(map_seniority_value(Some("c_suite"), false), Some("c_suite"));
        assert_eq!(map_seniority_value(Some("Vice President"), false), Some("vp"));
        assert_eq!(map_seniority_value(Some("Senior Manager"), false), Some("manager"));
        assert_eq!(map_seniority_value(Some("Entry Level"), false), Some("entry"));
        assert_eq!(map_department_value(Some("['engineering']"), false), Some("engineering"));
        assert_eq!(map_department_value(Some("human_resources"), false), Some("human_resources"));
        assert_eq!(map_department_value(Some("sales; marketing"), false), Some("sales"));
        assert_eq!(map_department_value(Some("other"), true), None);
        assert_eq!(map_seniority_value(Some(""), false), None);
    }

    #[test]
    fn geo_locations() {
        let g = |s: &str| parse_geo(Some(s), None).flatten().map(|(g, _)| format_geo_value(&g));
        assert_eq!(g("40.7128, -74.0060").as_deref(), Some("40.71,-74.01"));
        assert_eq!(g("LL:30.2672,-97.7431").as_deref(), Some("30.27,-97.74"));
        assert_eq!(g("POINT(-97.7431 30.2672)").as_deref(), Some("30.27,-97.74"));
        assert_eq!(g(r#"{"type":"Point","coordinates":[-97.7431,30.2672]}"#).as_deref(), Some("30.27,-97.74"));
        assert_eq!(g("-74.255735, 40.9152555; -73.7002721, 40.4961154").as_deref(), Some("40.71,-73.98;40.5,-74.26,40.92,-73.7"));
        // Out of latitude's range only one way round.
        assert_eq!(g("-97.75, 30.26").as_deref(), Some("30.26,-97.75"));
        assert_eq!(parse_geo(Some("nowhere"), None), Some(None));
        assert_eq!(parse_geo(Some("0, 0"), None), Some(None));
        assert_eq!(parse_geo(Some("n/a"), None), None);
        assert_eq!(js_number(-0.0), "0");
        assert_eq!(js_number(40.5), "40.5");
        assert_eq!(js_to_number(" 12.5 "), 12.5);
        assert!(js_to_number("abc").is_nan());
    }
}
