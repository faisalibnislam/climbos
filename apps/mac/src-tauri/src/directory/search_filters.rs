//! Find's filters as SQL (search.ts compileFilters and its helpers from packages/leads): keywords with nicknames,
//! titles with their abbreviations written out, places, Time in role, distance from a place, company facts and bands;
//! plus the sort orders, the paging cursor and how a stored phone number is shown.

use std::collections::{HashMap, HashSet};
use std::sync::OnceLock;

use base64::Engine as _;
use serde_json::{json, Map, Value};

use climbos_directory::clean::js::{len16, lower, nfkd, slice16, trim};
use climbos_directory::local::fields::{js_number, round_coord};
use climbos_directory::local::names_data::{NICK_KEYS_SQL, NICK_VALUES_SQL};
use climbos_directory::local::sql::lit;
use climbos_directory::local::taxonomy::{employee_bands, revenue_bands};

use super::rpc::{js_num, js_str};

// ------------------------------------------------------------------------------------------------ values

/// search.ts strs(): unique trimmed texts of an array (empty and over 200 characters left out), at most `max`.
pub fn strs(v: Option<&Value>, max: usize) -> Vec<String> {
    let Some(Value::Array(a)) = v else { return vec![] };
    let mut seen = HashSet::new();
    let mut out = vec![];
    for x in a {
        let t = trim(&js_str(Some(x))).to_string();
        if t.is_empty() || len16(&t) > 200 {
            continue;
        }
        if seen.insert(t.clone()) {
            out.push(t);
        }
    }
    out.truncate(max);
    out
}

/// search.ts num(): a finite number, or a text that is one; else None.
pub fn num(v: Option<&Value>) -> Option<f64> {
    match v {
        Some(Value::Number(n)) => n.as_f64().filter(|x| x.is_finite()),
        Some(Value::String(s)) if !trim(s).is_empty() => Some(js_num(v)).filter(|x| x.is_finite()),
        _ => None,
    }
}

/// A list literal: ['a', 'b']::varchar[].
fn list(xs: &[String]) -> String {
    format!("[{}]::varchar[]", xs.iter().map(|x| lit(x)).collect::<Vec<_>>().join(", "))
}

/// JavaScript's Math.round.
fn js_round(x: f64) -> f64 {
    (x + 0.5).floor()
}

// ------------------------------------------------------------------------------------------------ dates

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

/// "YYYY-MM-DD" of a day number (days since 1970-01-01).
pub fn iso_day(days: i64) -> String {
    let (y, m, d) = civil_from_days(days);
    format!("{y:04}-{m:02}-{d:02}")
}

/// job-start.ts monthsBack(): Date.UTC(year, month - months, day), overflowing days as JavaScript does.
fn months_back(today: i64, months: i64) -> String {
    let (y, m, d) = civil_from_days(today);
    iso_day(days_from_civil(y, m - months, 1) + d - 1)
}

// ------------------------------------------------------------------------------------------------ Time in role

/// The Time in role presets (job-start.ts TIME_IN_ROLE_PRESETS).
pub const TIME_IN_ROLE_PRESETS: [&str; 5] = ["3m", "6m", "12m", "1-3y", "3y+"];

/// A Time in role filter: a preset, or a custom range of start days ("YYYY-MM-DD", either end open).
#[derive(Clone, Debug, PartialEq)]
pub enum TimeInRole {
    Preset(&'static str),
    Range { from: Option<String>, to: Option<String> },
}

fn iso_day_text(v: Option<&Value>) -> Option<String> {
    let s = v?.as_str()?;
    let b = s.as_bytes();
    (b.len() == 10 && b.iter().enumerate().all(|(i, c)| if i == 4 || i == 7 { *c == b'-' } else { c.is_ascii_digit() })).then(|| s.to_string())
}

/// cleanTimeInRole(): a Time in role value from untrusted input, or None.
pub fn clean_time_in_role(v: Option<&Value>) -> Option<TimeInRole> {
    let o = v?.as_object()?;
    if let Some(p) = o.get("preset").and_then(Value::as_str) {
        if let Some(p) = TIME_IN_ROLE_PRESETS.iter().find(|x| **x == p) {
            return Some(TimeInRole::Preset(p));
        }
    }
    let from = iso_day_text(o.get("from"));
    let to = iso_day_text(o.get("to"));
    match (from, to) {
        (None, None) => None,
        (Some(f), Some(t)) if f > t => Some(TimeInRole::Range { from: Some(t), to: Some(f) }),
        (from, to) => Some(TimeInRole::Range { from, to }),
    }
}

/// timeInRoleRange(): the start-day range a filter means on `today` (days since 1970): inclusive ends.
pub fn time_in_role_range(t: &TimeInRole, today: i64) -> (Option<String>, Option<String>) {
    match t {
        TimeInRole::Preset(p) => match *p {
            "3m" => (Some(months_back(today, 3)), Some(iso_day(today))),
            "6m" => (Some(months_back(today, 6)), Some(iso_day(today))),
            "12m" => (Some(months_back(today, 12)), Some(iso_day(today))),
            "1-3y" => (Some(months_back(today, 36)), Some(months_back(today, 12))),
            _ => (None, Some(months_back(today, 36))),
        },
        TimeInRole::Range { from, to } => (from.clone(), to.clone()),
    }
}

/// A Time in role filter on job_start_d (a month's 1st, a year's 1 January).
pub fn time_in_role_sql(t: &TimeInRole, today: i64) -> String {
    let (from, to) = time_in_role_range(t, today);
    let mut c = vec!["job_start_d is not null".to_string()];
    if let Some(f) = from {
        c.push(format!("job_start_d >= date {}", lit(&f)));
    }
    if let Some(t) = to {
        c.push(format!("job_start_d <= date {}", lit(&t)));
    }
    c.join(" and ")
}

/// Time in role counts: one count per preset (they overlap: the last 3 months are inside the last 12).
pub fn time_in_role_counts_sql(today: i64) -> String {
    TIME_IN_ROLE_PRESETS.iter().map(|p| format!("count(*) filter (where {}) as \"{p}\"", time_in_role_sql(&TimeInRole::Preset(p), today))).collect::<Vec<_>>().join(", ")
}

// ------------------------------------------------------------------------------------------------ distance

const EARTH_KM: f64 = 6371.0088;

/// A distance filter: within `km` of a point (geo.ts Near).
#[derive(Clone, Debug, PartialEq)]
pub struct Near {
    pub lat: f64,
    pub lng: f64,
    pub km: f64,
    pub label: String,
    pub unit: Option<String>,
}

/// cleanNear(): a distance filter from untrusted input, or None. The radius stays between 1 and 500 km.
pub fn clean_near(v: Option<&Value>) -> Option<Near> {
    let o = v?.as_object()?;
    let (lat, lng, km) = (js_num(o.get("lat")), js_num(o.get("lng")), js_num(o.get("km")));
    if !(lat.is_finite() && lat.abs() <= 90.0) || !(lng.is_finite() && lng.abs() <= 180.0) || !km.is_finite() || km <= 0.0 {
        return None;
    }
    let label = o.get("label").and_then(Value::as_str).map(|s| slice16(s, 80).into_owned()).unwrap_or_default();
    let unit = o.get("unit").and_then(Value::as_str).filter(|u| *u == "mi" || *u == "km").map(str::to_string);
    Some(Near { lat: round_coord(lat), lng: round_coord(lng), km: (js_round(km * 10.0) / 10.0).clamp(1.0, 500.0), label, unit })
}

struct GeoBox {
    s: f64,
    n: f64,
    w: f64,
    e: f64,
    wraps: bool,
}

/// boxAround(): a box holding every point within `km` (the prefilter before the exact distance).
fn box_around(lat: f64, lng: f64, km: f64) -> GeoBox {
    let d_lat = (km / EARTH_KM) * (180.0 / std::f64::consts::PI);
    let (s, n) = ((lat - d_lat).max(-90.0), (lat + d_lat).min(90.0));
    let cos = (s.abs().max(n.abs()) * std::f64::consts::PI / 180.0).cos();
    if cos < 1e-6 || n >= 89.9 || s <= -89.9 {
        return GeoBox { s, n, w: -180.0, e: 180.0, wraps: false };
    }
    let d_lng = (d_lat / cos).min(180.0);
    if d_lng >= 180.0 {
        return GeoBox { s, n, w: -180.0, e: 180.0, wraps: false };
    }
    let (mut w, mut e) = (lng - d_lng, lng + d_lng);
    if w < -180.0 {
        w += 360.0;
    }
    if e > 180.0 {
        e -= 360.0;
    }
    GeoBox { s, n, w, e, wraps: w > e }
}

fn haversine_sql(lat1: &str, lng1: &str, lat2: &str, lng2: &str) -> String {
    format!(
        "(2 * {} * asin(least(1, sqrt(power(sin(radians({lat2} - {lat1}) / 2), 2) + cos(radians({lat1})) * cos(radians({lat2})) * power(sin(radians({lng2} - {lng1}) / 2), 2)))))",
        js_number(EARTH_KM)
    )
}

/// nearSql(): a box prefilter over the rounded columns (cheap, prunes row groups), then the exact distance.
pub fn near_sql(near: &Near, lat_col: &str, lng_col: &str) -> String {
    let b = box_around(near.lat, near.lng, near.km);
    let n = js_number;
    let lng_cond = if b.wraps { format!("({lng_col} >= {} or {lng_col} <= {})", n(b.w), n(b.e)) } else { format!("{lng_col} between {} and {}", n(b.w), n(b.e)) };
    format!("({lat_col} between {} and {} and {lng_cond} and {} <= {})", n(b.s), n(b.n), haversine_sql(&n(near.lat), &n(near.lng), lat_col, lng_col), n(near.km))
}

// ------------------------------------------------------------------------------------------------ names and titles

/// normaliseNamePart(): lowercase, accents stripped, a-z only ("José-María" -> "josemaria").
pub fn normalise_name_part(s: &str) -> String {
    let d: String = nfkd(s).chars().filter(|c| !('\u{300}'..='\u{36f}').contains(c)).collect();
    let d = d.replace('ß', "ss").replace(['æ', 'Æ'], "ae").replace(['ø', 'Ø'], "o").replace(['ł', 'Ł'], "l");
    lower(&d).chars().filter(|c| c.is_ascii_lowercase()).collect()
}

/// The quoted texts of a SQL list ("['a', 'b']"), or of each inner list ("[['a', 'b'], ['c']]").
fn sql_lists(src: &str) -> Vec<Vec<String>> {
    let mut out: Vec<Vec<String>> = vec![];
    let mut cur: Vec<String> = vec![];
    let (mut depth, mut in_str, mut word) = (0, false, String::new());
    let mut chars = src.chars().peekable();
    while let Some(c) = chars.next() {
        if in_str {
            if c == '\'' {
                if chars.peek() == Some(&'\'') {
                    word.push('\'');
                    chars.next();
                } else {
                    in_str = false;
                    cur.push(std::mem::take(&mut word));
                }
            } else {
                word.push(c);
            }
            continue;
        }
        match c {
            '\'' => in_str = true,
            '[' => depth += 1,
            ']' => {
                depth -= 1;
                if depth <= 1 {
                    out.push(std::mem::take(&mut cur));
                }
            }
            _ => {}
        }
    }
    out
}

/// nameVariants(): a first name and its nicknames and the names it's short for ("bob": bob, rob, robert…).
pub fn name_variants(first: &str) -> Vec<String> {
    static MAP: OnceLock<HashMap<String, Vec<String>>> = OnceLock::new();
    let map = MAP.get_or_init(|| {
        let keys = sql_lists(NICK_KEYS_SQL).into_iter().next().unwrap_or_default();
        let values = sql_lists(NICK_VALUES_SQL);
        keys.into_iter().zip(values).collect()
    });
    let first_word = trim(first).split_whitespace().next().unwrap_or("").to_string();
    let n = normalise_name_part(&first_word);
    if n.is_empty() {
        return vec![];
    }
    map.get(&n).cloned().unwrap_or_else(|| vec![n])
}

/// TITLE_ABBREVIATIONS: "vp" -> "Vice President".
fn title_abbreviation(x: &str) -> Option<&'static String> {
    climbos_directory::clean::tables::tables().title_abbreviations.get(x)
}

// ------------------------------------------------------------------------------------------------ filters

/// A filter's facet group: a facet's counts leave out its own filter.
#[derive(Clone, Debug)]
pub struct Cond {
    pub group: &'static str,
    pub sql: String,
    pub company: bool,
}

/// One keyword for the search index: words starting with `prefix`, or first-name words in `exact` (nicknames).
#[derive(Clone, Debug, PartialEq)]
pub struct WordQuery {
    pub prefix: String,
    pub exact: Vec<String>,
}

pub struct Compiled {
    pub conds: Vec<Cond>,
    pub words: Vec<String>,
    pub word_queries: Vec<WordQuery>,
    pub needs_company: bool,
}

/// The keywords of a search: lower case, split at spaces, punctuation and symbols, at most 8.
pub fn keywords(v: Option<&Value>) -> Vec<String> {
    static SPLIT: OnceLock<regex::Regex> = OnceLock::new();
    let re = SPLIT.get_or_init(|| regex::Regex::new(r"[\s\p{P}\p{S}]+").unwrap());
    let t = js_str(v);
    let t = lower(&slice16(&t, 200));
    re.split(&t).filter(|w| !w.is_empty()).take(8).map(str::to_string).collect()
}

/// The keywords as one exact key: an email address ("email", "jane@acme.com") or a LinkedIn profile link
/// ("linkedin_url", "https://www.linkedin.com/in/jane-doe", as the Directory stores it). None for anything else.
pub fn exact_key(raw: &str) -> Option<(&'static str, String)> {
    static EMAIL: OnceLock<regex::Regex> = OnceLock::new();
    static LI: OnceLock<regex::Regex> = OnceLock::new();
    let t = lower(trim(&slice16(raw, 300))).trim_start_matches("mailto:").to_string();
    if t.contains(char::is_whitespace) {
        return None;
    }
    if EMAIL.get_or_init(|| regex::Regex::new(r"^[^@\s]+@[a-z0-9-]+(\.[a-z0-9-]+)+$").unwrap()).is_match(&t) {
        return Some(("lower(email)", t));
    }
    let li = LI.get_or_init(|| regex::Regex::new(r"^(?:https?://)?(?:[a-z]+\.)?linkedin\.com/in/([^/?#]+)").unwrap());
    let slug = li.captures(&t).and_then(|c| c.get(1)).map(|m| m.as_str().to_string())?;
    let slug = percent_decode(&slug);
    (slug.chars().count() >= 2).then(|| ("linkedin_url", format!("https://www.linkedin.com/in/{slug}")))
}

/// %xx escapes decoded (a LinkedIn slug with accents comes pasted as "jos%C3%A9"); the text as is when not UTF-8.
fn percent_decode(s: &str) -> String {
    let b = s.as_bytes();
    let mut out = Vec::with_capacity(b.len());
    let mut i = 0;
    while i < b.len() {
        if b[i] == b'%' && i + 2 < b.len() {
            let hex = |c: u8| (c as char).to_digit(16);
            if let (Some(h), Some(l)) = (hex(b[i + 1]), hex(b[i + 2])) {
                out.push((h * 16 + l) as u8);
                i += 3;
                continue;
            }
        }
        out.push(b[i]);
        i += 1;
    }
    String::from_utf8(out).unwrap_or_else(|_| s.to_string())
}

fn domain_of(d: &str) -> String {
    static RE: OnceLock<(regex::Regex, regex::Regex)> = OnceLock::new();
    let (a, b) = RE.get_or_init(|| (regex::Regex::new(r"^(https?://)?(www\.)?").unwrap(), regex::Regex::new(r"/.*$").unwrap()));
    let d = lower(d);
    let d = a.replace(&d, "");
    b.replace(&d, "").into_owned()
}

/// compileFilters(): the filters as SQL conditions, each tagged with the facet it narrows. With `text` (the search
/// table has its keyword index), keywords become one condition on `kw_hits`, the temp table match_words() fills on
/// the query's connection, instead of a scan of every person's words.
/// A search body's `newIds` ([from, to): people new since a saved search's alert last ran), when both are ids.
pub fn new_ids(b: &Value) -> Option<(i64, i64)> {
    let a = b.get("newIds")?.as_array()?;
    let from = a.first()?.as_i64().filter(|n| *n >= 0)?;
    let to = a.get(1)?.as_i64().filter(|n| *n > from)?;
    Some((from, to))
}

/// The "Data newer than" day of a search body (person.dataNewerThan, "YYYY-MM-DD"), when it's a real day.
pub fn data_newer_than(b: &Value) -> Option<String> {
    iso_day_text(b.get("person").and_then(|p| p.get("dataNewerThan")))
}

pub fn compile_filters(b: &Value, text: bool, today: i64) -> Compiled {
    let mut conds: Vec<Cond> = vec![];
    let mut add = |group: &'static str, sql: String, company: bool| conds.push(Cond { group, sql, company });
    if let Some(Value::Array(ids)) = b.get("ids") {
        let mut seen = HashSet::new();
        let ids: Vec<i64> = ids
            .iter()
            .filter_map(|x| super::rpc::safe_int(Some(x)))
            .filter(|n| *n > 0 && seen.insert(*n))
            .take(100)
            .collect();
        add("other", if ids.is_empty() { "false".into() } else { format!("id in ({})", ids.iter().map(i64::to_string).collect::<Vec<_>>().join(", ")) }, false);
    }
    // Only the people new since a saved search's alert last ran on this Mac (G9): ids from `from` up to `to`.
    if let Some((from, to)) = new_ids(b) {
        add("other", format!("id >= {from} and id < {to}"), false);
    }
    // A pasted email address or LinkedIn profile link is a key the Directory has: an exact lookup, not keywords.
    let key = exact_key(&js_str(b.get("keywords")));
    if let Some((col, v)) = &key {
        add("other", format!("{col} = {}", lit(v)), false);
    }
    let words = if key.is_some() { vec![] } else { keywords(b.get("keywords")) };
    let mut word_queries = vec![];
    static LETTERS: OnceLock<regex::Regex> = OnceLock::new();
    let letters = LETTERS.get_or_init(|| regex::Regex::new(r"^\p{L}{2,}$").unwrap());
    for w in &words {
        // A word of the name, title or company starting with the keyword (the search table keeps them as " word word ");
        // a first name also finds its nicknames and the names it's short for ("bob" finds Robert), as whole words.
        let alts: Vec<String> = if letters.is_match(w) { name_variants(w).into_iter().filter(|v| v != w).collect() } else { vec![] };
        if !text {
            let mut ors = vec![format!("contains(kn || kt || kc, {})", lit(&format!(" {w}")))];
            ors.extend(alts.iter().map(|v| format!("contains(kn, {})", lit(&format!(" {v} ")))));
            add("other", ors.join(" or "), false);
        }
        word_queries.push(WordQuery { prefix: w.clone(), exact: alts });
    }
    if text && !words.is_empty() {
        add("other", "id in (select id from kw_hits)".into(), false);
    }
    let empty = json!({});
    let p = b.get("person").filter(|x| x.is_object()).unwrap_or(&empty);
    let c = b.get("company").filter(|x| x.is_object()).unwrap_or(&empty);
    let incl = |add: &mut dyn FnMut(&'static str, String, bool), col: &str, l: Option<&Value>, group: &'static str, company: bool, exact: bool| {
        let inc: Vec<String> = strs(l.and_then(|l| l.get("include")), 50).iter().map(|x| lower(x)).collect();
        let exc: Vec<String> = strs(l.and_then(|l| l.get("exclude")), 50).iter().map(|x| lower(x)).collect();
        // Imported titles have their abbreviations written out (packages/leads clean-up), so "vp" also finds "vice president".
        let one = |x: &String| {
            if exact {
                return format!("lower({col}) = {}", lit(x));
            }
            match title_abbreviation(&x.replace('.', "")) {
                Some(long) => format!("(contains(lower({col}), {}) or contains(lower({col}), {}))", lit(x), lit(&lower(long))),
                None => format!("contains(lower({col}), {})", lit(x)),
            }
        };
        if !inc.is_empty() {
            add(group, format!("({})", inc.iter().map(one).collect::<Vec<_>>().join(" or ")), company);
        }
        if !exc.is_empty() {
            add(group, format!("({col} is null or not ({}))", exc.iter().map(one).collect::<Vec<_>>().join(" or ")), company);
        }
    };
    incl(&mut add, "title", p.get("titles"), "other", false, false);
    // As typed and as the import stores titles (abbreviations written out: "VP Sales" is "Vice President Sales").
    let mut exact_titles: Vec<String> = vec![];
    let mut seen = HashSet::new();
    for x in strs(p.get("titleValues"), 100) {
        let cleaned = climbos_directory::clean::titles::clean_title(&x).title.unwrap_or_else(|| x.clone());
        for t in [x, cleaned] {
            let t = lower(&t);
            if seen.insert(t.clone()) {
                exact_titles.push(t);
            }
        }
    }
    if !exact_titles.is_empty() {
        add("other", format!("lower(title) in ({})", exact_titles.iter().map(|x| lit(x)).collect::<Vec<_>>().join(", ")), false);
    }
    let in_list = |add: &mut dyn FnMut(&'static str, String, bool), col: &str, vals: &[String], group: &'static str| {
        if !vals.is_empty() {
            add(group, format!("lower({col}) in ({})", vals.iter().map(|v| lit(&lower(v))).collect::<Vec<_>>().join(", ")), false);
        }
    };
    in_list(&mut add, "seniority", &strs(p.get("seniority"), 50), "seniority");
    in_list(&mut add, "department", &strs(p.get("department"), 50), "department");
    let two = |x: &str| x.len() == 2 && x.chars().all(|c| c.is_ascii_alphabetic());
    let countries: Vec<String> = strs(p.get("countries"), 50).into_iter().filter(|x| two(x)).map(|x| x.to_ascii_uppercase()).collect();
    // part: the country folder of the search table, so only those folders are read.
    if !countries.is_empty() {
        let l = countries.iter().map(|x| lit(x)).collect::<Vec<_>>().join(", ");
        add("country", format!("part in ({l}) and country in ({l})"), false);
    }
    // "TX", "US:TX" or "US:TX:Austin" (country, state and city as the facets show them).
    let place = |add: &mut dyn FnMut(&'static str, String, bool), vals: &[String], group: &'static str, state: bool| {
        let one = |v: &String| {
            let ps: Vec<String> = v.split(':').map(|x| trim(x).to_string()).collect();
            let mut c: Vec<String> = vec![];
            if ps.len() > 1 && two(&ps[0]) {
                c.push(format!("country = {}", lit(&ps[0].to_ascii_uppercase())));
            }
            let last = ps.last().cloned().unwrap_or_default();
            if state {
                c.push(format!("lower(state) = {}", lit(&lower(&last))));
            } else {
                c.push(format!("lower(city) = {}", lit(&lower(&last))));
                if ps.len() == 3 {
                    c.push(format!("lower(state) = {}", lit(&lower(&ps[1]))));
                }
            }
            format!("({})", c.join(" and "))
        };
        if !vals.is_empty() {
            add(group, format!("({})", vals.iter().map(one).collect::<Vec<_>>().join(" or ")), false);
        }
    };
    place(&mut add, &strs(p.get("states"), 50), "state", true);
    place(&mut add, &strs(p.get("cities"), 50), "other", false);
    let statuses: Vec<String> = strs(p.get("emailStatus"), 50).into_iter().filter(|x| ["unverified", "valid", "risky", "catch_all"].contains(&x.as_str())).collect();
    in_list(&mut add, "email_status", &statuses, "email_status");
    if let Some(Value::Bool(v)) = p.get("hasEmail") {
        add("other", if *v { "email is not null" } else { "email is null" }.into(), false);
    }
    if let Some(Value::Bool(v)) = p.get("hasPhone") {
        add("other", if *v { "has_phone" } else { "not has_phone" }.into(), false);
    }
    if let Some(Value::Bool(v)) = p.get("hasLinkedin") {
        add("other", if *v { "linkedin_url is not null" } else { "linkedin_url is null" }.into(), false);
    }
    match p.get("hasWorkEmail") {
        Some(Value::Bool(true)) => add("email_class", "has_work_email".into(), false),
        Some(Value::Bool(false)) => add("email_class", "not has_work_email".into(), false),
        _ => {}
    }
    if p.get("personalEmailOnly") == Some(&json!(true)) {
        add("email_class", "email_class in ('personal', 'sole_trader') and not has_work_email".into(), false);
    }
    // Data newer than a day (G19): people seen in a dataset at least that recent (search.rs with_data_age() lists them).
    if data_newer_than(b).is_some() {
        let ids = strs(b.get("_fresh_datasets"), 100_000);
        add("other", if ids.is_empty() { "false".into() } else { format!("list_has_any(dataset_ids, {})", list(&ids)) }, false);
    }
    if let Some(t) = clean_time_in_role(p.get("timeInRole")) {
        add("time_in_role", time_in_role_sql(&t, today), false);
    }
    // A box on the rounded columns first (cheap, and row groups outside it are skipped), then the exact distance.
    if let Some(n) = clean_near(p.get("near")) {
        add("other", near_sql(&n, "geo_lat", "geo_lng"), false);
    }

    // The search rows' company name falls back to the merged company's (found on its website): read with the companies
    // when the rows are worked out on the fly (no search table yet).
    incl(&mut add, "company_name", c.get("names"), "other", true, false);
    let domains = |k: &str| -> Vec<String> { strs(c.get("domains").and_then(|d| d.get(k)), 50).iter().map(|d| domain_of(d)).collect() };
    let (di, de) = (domains("include"), domains("exclude"));
    if !di.is_empty() {
        add("other", format!("company_domain in ({})", di.iter().map(|x| lit(x)).collect::<Vec<_>>().join(", ")), false);
    }
    if !de.is_empty() {
        add("other", format!("(company_domain is null or company_domain not in ({}))", de.iter().map(|x| lit(x)).collect::<Vec<_>>().join(", ")), false);
    }
    incl(&mut add, "industry", c.get("industries"), "industry", true, false);
    let range = |add: &mut dyn FnMut(&'static str, String, bool), col: &str, r: Option<&Value>, group: &'static str| {
        if let Some(lo) = num(r.and_then(|r| r.get("min"))) {
            add(group, format!("{col} >= {}", js_number(lo)), true);
        }
        if let Some(hi) = num(r.and_then(|r| r.get("max"))) {
            add(group, format!("{col} <= {}", js_number(hi)), true);
        }
    };
    range(&mut add, "employees_n", c.get("employees"), "employees_band");
    range(&mut add, "revenue_n", c.get("revenue"), "revenue_band");
    let bands = |add: &mut dyn FnMut(&'static str, String, bool), expr: &str, vals: Vec<String>, allowed: Vec<String>, group: &'static str| {
        let ok: Vec<String> = vals.into_iter().filter(|v| allowed.contains(v)).collect();
        if !ok.is_empty() {
            add(group, format!("{expr} in ({})", ok.iter().map(|x| lit(x)).collect::<Vec<_>>().join(", ")), true);
        }
    };
    bands(&mut add, "employees_band(employees_n)", strs(c.get("employees").and_then(|e| e.get("bands")), 50), employee_bands(), "employees_band");
    bands(&mut add, "revenue_band(revenue_n)", strs(c.get("revenue").and_then(|e| e.get("bands")), 50), revenue_bands(), "revenue_band");
    range(&mut add, "founded_y", c.get("founded"), "other");
    // People the Directory has at the company: a lower bound on its size, for companies no file or website sized.
    range(&mut add, "company_people", c.get("peopleSeen"), "other");
    bands(&mut add, "employees_band(company_people)", strs(c.get("peopleSeen").and_then(|e| e.get("bands")), 50), employee_bands(), "other");
    let tech: Vec<String> = strs(c.get("technologies"), 50).iter().map(|t| lower(t)).collect();
    if !tech.is_empty() {
        add("technologies", format!("list_has_any(technologies, {})", list(&tech)), false);
    }
    let needs_company = conds.iter().any(|x| x.company);
    Compiled { conds, words, word_queries, needs_company }
}

// ------------------------------------------------------------------------------------------------ sorting and paging

/// A sort order: its expression, default direction, and whether it needs the companies.
pub struct Sort {
    pub expr: &'static str,
    pub dir: &'static str,
    pub company: bool,
}

pub const SORT_FIELDS: [&str; 6] = ["relevance", "name", "company", "employees", "revenue", "updated"];

pub fn sort_of(field: &str) -> Option<Sort> {
    Some(match field {
        "relevance" => Sort { expr: "score", dir: "desc", company: false },
        "name" => Sort { expr: "coalesce(lower(full_name), '')", dir: "asc", company: false },
        "company" => Sort { expr: "coalesce(lower(company_name), '')", dir: "asc", company: false },
        "employees" => Sort { expr: "coalesce(employees_n, -1)", dir: "desc", company: true },
        "revenue" => Sort { expr: "coalesce(revenue_n, -1)", dir: "desc", company: true },
        "updated" => Sort { expr: "epoch_ms(updated_at)", dir: "desc", company: false },
        _ => return None,
    })
}

/// Where a page ended: the sort, its direction, the last row's sort value and id.
#[derive(Clone, Debug, PartialEq)]
pub struct Cursor {
    pub s: String,
    pub d: String,
    pub v: Value,
    pub id: f64,
}

/// The cursor as base64url JSON ({"s","d","v","id"}, as Buffer.from(JSON.stringify(c)).toString("base64url")).
pub fn encode_cursor(c: &Cursor) -> String {
    let mut m = Map::new();
    m.insert("s".into(), json!(c.s));
    m.insert("d".into(), json!(c.d));
    m.insert("v".into(), c.v.clone());
    m.insert("id".into(), num_json(c.id));
    base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(Value::Object(m).to_string())
}

/// A whole number as a JSON integer (as JavaScript writes it), else a float.
pub fn num_json(x: f64) -> Value {
    if x.fract() == 0.0 && x.abs() < 9e15 {
        json!(x as i64)
    } else {
        json!(x)
    }
}

pub fn decode_cursor(s: Option<&Value>) -> Option<Cursor> {
    let s = s?.as_str().filter(|s| !s.is_empty() && s.len() <= 2000)?;
    // Node reads base64url with or without padding, and ignores what isn't base64.
    let clean: String = s.chars().filter(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '_').collect();
    let bytes = base64::engine::general_purpose::URL_SAFE_NO_PAD.decode(clean).ok()?;
    let v: Value = serde_json::from_slice(&bytes).ok()?;
    let id = v.get("id").and_then(Value::as_f64)?;
    let val = v.get("v").filter(|x| x.is_string() || x.is_number())?.clone();
    Some(Cursor { s: js_str(v.get("s")), d: js_str(v.get("d")), v: val, id })
}

/// A cursor's value as SQL: a number as written, text as a literal.
pub fn cursor_value_sql(v: &Value) -> String {
    match v {
        Value::Number(n) => js_number(n.as_f64().unwrap_or(0.0)),
        other => lit(&js_str(Some(other))),
    }
}

// ------------------------------------------------------------------------------------------------ phone numbers

/// phoneDisplay(): a stored number for people to read ("+1 512 555 0001", "+44 20 7946 0958"), as stored when it
/// can't be read. libphonenumber-js's formatInternational on its "max" metadata, as the TypeScript Directory did, through
/// the Rust port in tasks/enrich_sources/phones.rs (checkPhone with the person's country, when it is a 2-letter code).
pub fn phone_display(phone: Option<&str>, country: Option<&str>) -> Value {
    let Some(phone) = phone.filter(|p| !p.is_empty()) else { return Value::Null };
    let region = country.filter(|c| c.len() == 2 && c.chars().all(|x| x.is_ascii_uppercase()));
    let v = crate::tasks::enrich_sources::phones::check_phone(phone, region);
    match (v.get("valid").and_then(Value::as_bool), v.get("display").and_then(Value::as_str)) {
        (Some(true), Some(display)) => {
            // The TypeScript added " ext. <n>" after formatInternational, which already ends with it; shown once here.
            let ext = v.get("ext").and_then(Value::as_str).map(|e| format!(" ext. {e}")).unwrap_or_default();
            if ext.is_empty() || display.ends_with(&ext) { json!(display) } else { json!(format!("{display}{ext}")) }
        }
        _ => json!(phone),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn dates_and_time_in_role() {
        let d = |y, m, dd| days_from_civil(y, m, dd);
        assert_eq!(iso_day(d(2026, 12, 3)), "2026-12-03");
        // 31 May minus 3 months is 31 February: 3 March, as Date.UTC makes it.
        assert_eq!(months_back(d(2026, 5, 31), 3), "2026-03-03");
        assert_eq!(months_back(d(2026, 1, 15), 12), "2025-01-15");
        let today = d(2026, 12, 3);
        assert_eq!(time_in_role_range(&TimeInRole::Preset("3m"), today), (Some("2026-09-03".into()), Some("2026-12-03".into())));
        assert_eq!(time_in_role_range(&TimeInRole::Preset("3y+"), today), (None, Some("2023-12-03".into())));
        assert_eq!(clean_time_in_role(Some(&json!({ "from": "2024-06-30", "to": "2024-01-01" }))), Some(TimeInRole::Range { from: Some("2024-01-01".into()), to: Some("2024-06-30".into()) }));
        assert_eq!(clean_time_in_role(Some(&json!({ "preset": "nope" }))), None);
        assert_eq!(time_in_role_sql(&TimeInRole::Range { from: None, to: Some("2020-01-01".into()) }, today), "job_start_d is not null and job_start_d <= date '2020-01-01'");
    }

    #[test]
    fn distances_names_and_phones() {
        let n = clean_near(Some(&json!({ "lat": "30.271", "lng": -97.744, "km": 0.2, "label": "Austin, TX", "unit": "mi" }))).unwrap();
        assert_eq!((n.lat, n.lng, n.km, n.unit.as_deref()), (30.27, -97.74, 1.0, Some("mi")));
        assert!(clean_near(Some(&json!({ "lat": 999, "lng": 0, "km": 5 }))).is_none());
        assert!(near_sql(&n, "geo_lat", "geo_lng").starts_with("(geo_lat between 30.26"));
        let wrap = near_sql(&Near { lat: 0.0, lng: 179.9, km: 50.0, label: String::new(), unit: None }, "a", "b");
        assert!(wrap.contains("(b >= 179.4") && wrap.contains("or b <= -179."), "{wrap}");
        assert!(name_variants("Bob").contains(&"robert".to_string()));
        assert!(name_variants("benjamin").contains(&"ben".to_string()));
        assert_eq!(name_variants("zzqx"), vec!["zzqx".to_string()]);
        assert_eq!(normalise_name_part("José-María"), "josemaria");
        assert_eq!(phone_display(Some("+15125550001"), Some("US")), json!("+1 512 555 0001"));
        assert_eq!(phone_display(Some("+442079460958"), Some("GB")), json!("+44 20 7946 0958"));
        assert_eq!(phone_display(Some("not a number"), Some("GB")), json!("not a number"));
        assert_eq!(phone_display(None, None), Value::Null);
        assert_eq!(keywords(Some(&json!("O'Neill  x-ray, CHIEF"))), vec!["o", "neill", "x", "ray", "chief"]);
    }

    #[test]
    fn phone_display_matches_typescript() {
        // tasks/fixtures/phones.json "phoneDisplay": the TypeScript Directory's answers (rust-task-parity.test.ts).
        let f: Value = serde_json::from_str(include_str!("../tasks/fixtures/phones.json")).unwrap();
        let cases = f["phoneDisplay"].as_array().unwrap();
        assert!(cases.len() > 60);
        let bad: Vec<String> = cases
            .iter()
            .filter_map(|c| {
                let got = phone_display(c["in"]["phone"].as_str(), c["in"]["country"].as_str());
                (got != c["out"]).then(|| format!("phoneDisplay({}) = {got}, want {}", c["in"], c["out"]))
            })
            .collect();
        assert!(bad.is_empty(), "{} differ:\n{}", bad.len(), bad.join("\n"));
        // An extension shows once (the TypeScript repeated it after formatInternational's own).
        assert_eq!(phone_display(Some("+1 512 555 0123 ext. 45"), None), json!("+1 512 555 0123 ext. 45"));
    }

    #[test]
    fn cursors_round_trip() {
        let c = Cursor { s: "name".into(), d: "asc".into(), v: json!("amy ash"), id: 7.0 };
        let e = encode_cursor(&c);
        assert!(!e.contains('='));
        assert_eq!(decode_cursor(Some(&json!(e))), Some(c));
        assert_eq!(decode_cursor(Some(&json!("not base64 json"))), None);
        let f = compile_filters(&json!({ "keywords": "ben", "person": { "titles": { "include": ["VP"] }, "countries": ["us", "USA"] } }), false, 20_000);
        assert!(f.conds.iter().any(|c| c.sql.contains("contains(kn, ' benjamin ')")));
        assert!(f.conds.iter().any(|c| c.sql.contains("'vice president'")));
        assert!(f.conds.iter().any(|c| c.group == "country" && c.sql == "part in ('US') and country in ('US')"));
    }

    #[test]
    fn a_pasted_email_or_linkedin_link_is_an_exact_lookup() {
        assert_eq!(exact_key(" Jane.Doe@Acme.com "), Some(("lower(email)", "jane.doe@acme.com".into())));
        assert_eq!(exact_key("mailto:jane@acme.co.uk"), Some(("lower(email)", "jane@acme.co.uk".into())));
        assert_eq!(exact_key("https://uk.linkedin.com/in/Jane-Doe-12ab/?trk=x"), Some(("linkedin_url", "https://www.linkedin.com/in/jane-doe-12ab".into())));
        assert_eq!(exact_key("linkedin.com/in/jos%C3%A9-ruiz"), Some(("linkedin_url", "https://www.linkedin.com/in/josé-ruiz".into())));
        assert_eq!(exact_key("jane doe"), None);
        assert_eq!(exact_key("linkedin.com/company/acme"), None);
        assert_eq!(exact_key("jane@"), None);
        let f = compile_filters(&json!({ "keywords": "jane@acme.com" }), true, 20_000);
        assert!(f.words.is_empty() && f.word_queries.is_empty());
        assert_eq!(f.conds.iter().map(|c| c.sql.as_str()).collect::<Vec<_>>(), vec!["lower(email) = 'jane@acme.com'"]);
    }
}
