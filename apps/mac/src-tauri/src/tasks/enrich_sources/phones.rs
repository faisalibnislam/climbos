//! Phone numbers checked locally (packages/leads/src/phones.ts on libphonenumber-js/max): parsed with the company's
//! country as the default region, validated, typed (mobile, landline, ...) and formatted (E.164 and international).
//!
//! libphonenumber-js 1.13.16's parsing path for `parsePhoneNumberFromString(text, { defaultCountry, extract: false })`
//! is ported here line by line (parse.js, the RFC 3966 and extension helpers, extractCountryCallingCode with the IDD
//! prefix and the number-without-plus case, extractNationalNumber with the national prefix rules,
//! getCountryByCallingCode, checkNumberLength, getNumberType, isValid/isPossible and format's INTERNATIONAL), on the
//! package's "max" metadata, copied as it is into data/libphonenumber-max.json (MIT; Google's libphonenumber metadata,
//! Apache-2.0). Refresh that file when the package version changes (the parity fixture catches a mismatch).

use std::collections::HashMap;
use std::sync::{Mutex, OnceLock};

use regex::Regex;
use serde_json::{json, Map, Value};

use crate::tasks::outreach::js;

fn meta() -> &'static Value {
    static M: OnceLock<Value> = OnceLock::new();
    M.get_or_init(|| serde_json::from_str(include_str!("data/libphonenumber-max.json")).expect("phone metadata"))
}

/// A compiled pattern, cached (the metadata's patterns are used again and again).
fn re(pattern: &str) -> Regex {
    static CACHE: OnceLock<Mutex<HashMap<String, Regex>>> = OnceLock::new();
    let cache = CACHE.get_or_init(|| Mutex::new(HashMap::new()));
    let mut c = cache.lock().unwrap_or_else(|e| e.into_inner());
    if let Some(r) = c.get(pattern) {
        return r.clone();
    }
    let r = Regex::new(pattern).unwrap_or_else(|_| Regex::new("[^\\s\\S]").unwrap());
    c.insert(pattern.to_string(), r.clone());
    r
}

/// `matchesEntirely(text, pattern)`.
fn matches_entirely(text: &str, pattern: &str) -> bool {
    re(&format!("^(?:{pattern})$")).is_match(text)
}

/// `text.search(pattern) === 0`.
fn starts_with_match(text: &str, pattern: &str) -> bool {
    re(&format!("^(?:{pattern})")).is_match(text)
}

/// JavaScript's truthiness for a metadata slot (0, "", null and missing are "not set").
fn set(v: Option<&Value>) -> Option<&Value> {
    v.filter(|v| match v {
        Value::Null => false,
        Value::Bool(b) => *b,
        Value::Number(n) => n.as_f64() != Some(0.0),
        Value::String(s) => !s.is_empty(),
        _ => true,
    })
}

fn s_of(v: Option<&Value>) -> Option<&str> {
    set(v).and_then(Value::as_str)
}

// ------------------------------------------------------------------------------------------------ metadata

type Plan = &'static Value;

fn country_meta(country: &str) -> Option<Plan> {
    meta()["countries"].get(country)
}

fn is_calling_code(s: &str) -> bool {
    !s.is_empty() && s.bytes().all(|b| b.is_ascii_digit())
}

/// `getCountryCodesForCallingCode`.
fn countries_for_calling_code(code: &str) -> Option<Vec<&'static str>> {
    let list = meta()["country_calling_codes"].get(code)?.as_array()?;
    if list.len() == 1 && list[0].as_str().is_some_and(|c| c.len() == 3) {
        return None;
    }
    Some(list.iter().filter_map(Value::as_str).collect())
}

fn non_geographic(code: &str) -> Option<Plan> {
    meta()["nonGeographic"].get(code)
}

fn has_calling_code(code: &str) -> bool {
    countries_for_calling_code(code).is_some() || non_geographic(code).is_some()
}

/// `getNumberingPlanMetadata(callingCode)`.
fn plan_for_calling_code(code: &str) -> Option<Plan> {
    if let Some(c) = countries_for_calling_code(code).and_then(|l| l.first().copied()) {
        return country_meta(c);
    }
    non_geographic(code)
}

/// `selectNumberingPlan(countryOrCallingCode)`.
fn select(arg: &str) -> Option<Plan> {
    if is_calling_code(arg) {
        plan_for_calling_code(arg)
    } else {
        country_meta(arg)
    }
}

fn calling_code(p: Plan) -> &'static str {
    p[0].as_str().unwrap_or("")
}

fn default_plan(p: Plan) -> Option<Plan> {
    plan_for_calling_code(calling_code(p))
}

fn national_number_pattern(p: Plan) -> &'static str {
    s_of(p.get(2)).unwrap_or("")
}

fn lengths_of(v: Option<&Value>) -> Option<Vec<usize>> {
    set(v).and_then(Value::as_array).map(|a| a.iter().filter_map(Value::as_u64).map(|n| n as usize).collect())
}

fn possible_lengths(p: Plan) -> Option<Vec<usize>> {
    lengths_of(p.get(3))
}

fn formats(p: Plan) -> Vec<&'static Value> {
    let own = set(p.get(4)).and_then(Value::as_array);
    let list = own.or_else(|| default_plan(p).and_then(|d| set(d.get(4))).and_then(Value::as_array));
    list.map(|l| l.iter().collect()).unwrap_or_default()
}

fn national_prefix_for_parsing(p: Plan) -> Option<&'static str> {
    s_of(p.get(7)).or_else(|| s_of(p.get(5)))
}

fn has_types(p: Plan) -> bool {
    match p.get(11) {
        Some(Value::Array(a)) => !a.is_empty(),
        other => set(other).is_some(),
    }
}

const TYPES: [&str; 10] = ["FIXED_LINE", "MOBILE", "TOLL_FREE", "PREMIUM_RATE", "PERSONAL_NUMBER", "VOICEMAIL", "UAN", "PAGER", "VOIP", "SHARED_COST"];

/// `metadata.type(name)`: (pattern, possible lengths).
fn number_type(p: Plan, name: &str) -> Option<(&'static str, Option<Vec<usize>>)> {
    if !has_types(p) {
        return None;
    }
    let i = TYPES.iter().position(|t| *t == name)?;
    let entry = set(p[11].get(i))?;
    let pattern = entry.get(0).and_then(Value::as_str).unwrap_or("");
    Some((pattern, lengths_of(entry.get(1)).or_else(|| possible_lengths(p))))
}

// ------------------------------------------------------------------------------------------------ constants

const VALID_DIGITS: &str = "0-9\u{FF10}-\u{FF19}\u{0660}-\u{0669}\u{06F0}-\u{06F9}";
const VALID_PUNCTUATION: &str = "\\-\u{2010}-\u{2015}\u{2212}\u{30FC}\u{FF0D}\u{FF0F}/\u{FF0E}. \u{00A0}\u{00AD}\u{200B}\u{2060}\u{3000}()\u{FF08}\u{FF09}\u{FF3B}\u{FF3D}\\[\\]~\u{2053}\u{223C}\u{FF5E}";
const PLUS_CHARS: &str = "+\u{FF0B}";
const MIN_LENGTH_FOR_NSN: usize = 2;
const MAX_LENGTH_FOR_NSN: usize = 17;

fn extension_pattern() -> String {
    let digits = |max: &str| format!("([{VALID_DIGITS}]{{1,{max}}})");
    let seps = "[ \u{00A0}\\t,]*";
    let after_label = "[:\\.\u{FF0E}]?[ \u{00A0}\\t,\\-]*";
    let suffix = "#?";
    let explicit = "(?:e?xt(?:ensi(?:o\u{0301}?|\u{00F3}))?n?|\u{FF45}?\u{FF58}\u{FF54}\u{FF4E}?|\u{0434}\u{043E}\u{0431}|anexo)";
    let ambiguous = "(?:[x\u{FF58}#\u{FF03}~\u{FF5E}]|int|\u{FF49}\u{FF4E}\u{FF54})";
    let ambiguous_sep = "[\\- ]+";
    let seps_no_comma = "[ \u{00A0}\\t]*";
    let auto_dial = "(?:,{2}|;)";
    let rfc = format!(";ext={}", digits("20"));
    let explicit_extn = format!("{seps}{explicit}{after_label}{}{suffix}", digits("20"));
    let ambiguous_extn = format!("{seps}{ambiguous}{after_label}{}{suffix}", digits("9"));
    let american = format!("{ambiguous_sep}{}#", digits("6"));
    let auto_extn = format!("{seps_no_comma}{auto_dial}{after_label}{}{suffix}", digits("15"));
    let commas = format!("{seps_no_comma}(?:,)+{after_label}{}{suffix}", digits("9"));
    format!("{rfc}|{explicit_extn}|{ambiguous_extn}|{american}|{auto_extn}|{commas}")
}

fn valid_phone_number_pattern() -> &'static Regex {
    static R: OnceLock<Regex> = OnceLock::new();
    R.get_or_init(|| {
        let valid = format!("[{PLUS_CHARS}]{{0,1}}(?:[{VALID_PUNCTUATION}]*[{VALID_DIGITS}]){{3,}}[{VALID_PUNCTUATION}{VALID_DIGITS}]*");
        Regex::new(&format!("(?i)^[{VALID_DIGITS}]{{{MIN_LENGTH_FOR_NSN}}}$|^{valid}(?:{})?$", extension_pattern())).unwrap()
    })
}

fn extension_regex() -> &'static Regex {
    static R: OnceLock<Regex> = OnceLock::new();
    R.get_or_init(|| Regex::new(&format!("(?i)(?:{})$", extension_pattern())).unwrap())
}

fn utf16_len(s: &str) -> usize {
    s.encode_utf16().count()
}

fn parse_digit(c: char) -> Option<char> {
    let n = c as u32;
    let d = match n {
        0x30..=0x39 => n - 0x30,
        0xFF10..=0xFF19 => n - 0xFF10,
        0x0660..=0x0669 => n - 0x0660,
        0x06F0..=0x06F9 => n - 0x06F0,
        _ => return None,
    };
    char::from_digit(d, 10)
}

/// `parseIncompletePhoneNumber`: digits, and a leading plus.
fn parse_incomplete(s: &str) -> String {
    let mut out = String::new();
    for c in s.chars() {
        if c == '+' {
            if out.is_empty() {
                out.push('+');
            }
            continue;
        }
        if let Some(d) = parse_digit(c) {
            out.push(d);
        }
    }
    out
}

// ------------------------------------------------------------------------------------------------ input

const RFC3966_PHONE_CONTEXT: &str = ";phone-context=";

fn phone_context(s: &str) -> Option<String> {
    let i = s.find(RFC3966_PHONE_CONTEXT)?;
    let start = i + RFC3966_PHONE_CONTEXT.len();
    if start >= s.len() {
        return Some(String::new());
    }
    Some(match s[start..].find(';') {
        Some(end) => s[start..start + end].to_string(),
        None => s[start..].to_string(),
    })
}

fn phone_context_valid(c: &str) -> bool {
    if c.is_empty() {
        return false;
    }
    let digit = format!("([{VALID_DIGITS}]|[\\-\\.\\(\\)]?)");
    let global = format!("^\\+{digit}*[{VALID_DIGITS}]{digit}*$");
    let label = format!("[{VALID_DIGITS}]+((\\-)*[{VALID_DIGITS}])*");
    let domain = format!("^({label}\\.)*[a-zA-Z]+((\\-)*[{VALID_DIGITS}])*\\.?$");
    re(&global).is_match(c) || re(&domain).is_match(c)
}

/// parse.js parseInput (with extract: false, v2): the number and its extension; None when it isn't one.
fn parse_input(text: &str) -> Option<(String, Option<String>)> {
    let mut number = match phone_context(text) {
        Some(c) if !phone_context_valid(&c) => return None,
        Some(c) => {
            let mut s = String::new();
            if c.starts_with('+') {
                s.push_str(&c);
            }
            let from = text.find("tel:").map(|i| i + 4).unwrap_or(0);
            let to = text.find(RFC3966_PHONE_CONTEXT).unwrap_or(text.len());
            if from < to {
                s.push_str(&text[from..to]);
            }
            s
        }
        None if utf16_len(text) > 250 => return None,
        None => text.to_string(),
    };
    if let Some(i) = number.find(";isub=") {
        if i > 0 {
            number.truncate(i);
        }
    }
    if number.is_empty() || utf16_len(&number) < MIN_LENGTH_FOR_NSN || !valid_phone_number_pattern().is_match(&number) {
        return None;
    }
    if let Some(c) = extension_regex().captures(&number) {
        let start = c.get(0).map(|m| m.start()).unwrap_or(0);
        if let Some(ext) = (1..c.len()).filter_map(|i| c.get(i)).map(|m| m.as_str()).find(|s| !s.is_empty()) {
            return Some((number[..start].to_string(), Some(ext.to_string())));
        }
    }
    Some((number, None))
}

// ------------------------------------------------------------------------------------------------ numbers

/// `checkNumberLength(nationalNumber, country, metadata)` (no type).
fn check_number_length(nn: &str, country: Option<&str>, plan: Plan) -> &'static str {
    let plan = country.and_then(country_meta).unwrap_or(plan);
    let Some(lengths) = possible_lengths(plan).filter(|l| !l.is_empty()) else {
        return "IS_POSSIBLE";
    };
    let actual = nn.chars().count();
    let min = lengths[0];
    if min == actual {
        return "IS_POSSIBLE";
    }
    if min > actual {
        return "TOO_SHORT";
    }
    if lengths[lengths.len() - 1] < actual {
        return "TOO_LONG";
    }
    if lengths[1..].contains(&actual) {
        "IS_POSSIBLE"
    } else {
        "INVALID_LENGTH"
    }
}

fn is_number_type(nn: &str, name: &str, plan: Plan) -> bool {
    let Some((pattern, lengths)) = number_type(plan, name) else { return false };
    if pattern.is_empty() {
        return false;
    }
    if let Some(l) = lengths {
        if !l.contains(&nn.chars().count()) {
            return false;
        }
    }
    matches_entirely(nn, pattern)
}

const NON_FIXED_LINE: [&str; 9] = ["MOBILE", "PREMIUM_RATE", "TOLL_FREE", "SHARED_COST", "VOIP", "PERSONAL_NUMBER", "PAGER", "UAN", "VOICEMAIL"];

/// `getNumberType` on a selected plan.
fn get_number_type(nn: &str, plan: Plan) -> Option<&'static str> {
    if !matches_entirely(nn, national_number_pattern(plan)) {
        return None;
    }
    if is_number_type(nn, "FIXED_LINE", plan) {
        return match number_type(plan, "MOBILE") {
            Some(("", _)) | None => Some("FIXED_LINE_OR_MOBILE"),
            Some(_) if is_number_type(nn, "MOBILE", plan) => Some("FIXED_LINE_OR_MOBILE"),
            Some(_) => Some("FIXED_LINE"),
        };
    }
    NON_FIXED_LINE.iter().copied().find(|t| is_number_type(nn, t, plan))
}

fn country_by_national_number(nn: &str, countries: &[&'static str]) -> Option<&'static str> {
    for &c in countries {
        let Some(plan) = country_meta(c) else { continue };
        if let Some(ld) = s_of(plan.get(10)) {
            if !nn.is_empty() && starts_with_match(nn, ld) {
                return Some(c);
            }
        } else if get_number_type(nn, plan).is_some() {
            return Some(c);
        }
    }
    None
}

fn country_by_calling_code(code: &str, nn: &str) -> Option<&'static str> {
    let list = countries_for_calling_code(code)?;
    if list.len() == 1 {
        return Some(list[0]);
    }
    country_by_national_number(nn, &list)
}

/// JavaScript's `$n` replacement syntax for the regex crate.
fn js_replacement(rule: &str) -> String {
    let mut out = String::new();
    let mut chars = rule.chars().peekable();
    while let Some(c) = chars.next() {
        if c == '$' {
            if let Some(d) = chars.peek().copied().filter(char::is_ascii_digit) {
                chars.next();
                out.push_str(&format!("${{{d}}}"));
                continue;
            }
            out.push_str("$$");
            continue;
        }
        out.push(c);
    }
    out
}

/// extractNationalNumberFromPossiblyIncompleteNumber: the national number (the carrier code isn't read here).
fn strip_national_prefix(number: &str, plan: Plan) -> String {
    let Some(npfp) = national_prefix_for_parsing(plan).filter(|_| !number.is_empty()) else {
        return number.to_string();
    };
    let pattern = re(&format!("^(?:{npfp})"));
    let Some(m) = pattern.captures(number) else {
        return number.to_string();
    };
    let groups = m.len() - 1;
    let has_groups = groups > 0 && m.get(groups).is_some_and(|g| !g.as_str().is_empty());
    match s_of(plan.get(8)) {
        Some(rule) if has_groups => pattern.replacen(number, 1, js_replacement(rule).as_str()).into_owned(),
        _ => number[m.get(0).map(|g| g.end()).unwrap_or(0)..].to_string(),
    }
}

/// `extractNationalNumber(number, undefined, metadata)`.
fn extract_national_number(number: &str, plan: Plan) -> String {
    let nn = strip_national_prefix(number, plan);
    if nn != number {
        let pattern = national_number_pattern(plan);
        if matches_entirely(number, pattern) && !matches_entirely(&nn, pattern) {
            return number.to_string();
        }
        if possible_lengths(plan).is_some() {
            let country = country_by_calling_code(calling_code(plan), &nn);
            if matches!(check_number_length(&nn, country, plan), "TOO_SHORT" | "INVALID_LENGTH") {
                return number.to_string();
            }
        }
    }
    nn
}

/// stripIddPrefix(number, country): the number after the international dialling prefix, None when it has none.
fn strip_idd_prefix(number: &str, country: &str) -> Option<String> {
    let plan = select(country)?;
    let idd = s_of(plan.get(1)).unwrap_or("");
    let m = re(idd).find(number).filter(|m| m.start() == 0)?;
    let rest = &number[m.end()..];
    if rest.chars().find(|c| parse_digit(*c).is_some()) == Some('0') {
        return None;
    }
    Some(rest.to_string())
}

/// extractCountryCallingCodeFromInternationalNumberWithoutPlusSign.
fn calling_code_without_plus(number: &str, country: &str) -> Option<(String, String)> {
    let plan = country_meta(country)?;
    let cc = calling_code(plan);
    if !number.starts_with(cc) {
        return None;
    }
    let shorter = &number[cc.len()..];
    let nn_short = extract_national_number(shorter, plan);
    let nn = extract_national_number(number, plan);
    let pattern = national_number_pattern(plan);
    if (!matches_entirely(&nn, pattern) && matches_entirely(&nn_short, pattern)) || check_number_length(&nn, None, plan) == "TOO_LONG" {
        return Some((cc.to_string(), shorter.to_string()));
    }
    None
}

/// extractCountryCallingCode: (calling code, rest of the number).
fn extract_calling_code(number: &str, default_country: Option<&str>) -> (Option<String>, Option<String>) {
    if number.is_empty() {
        return (None, None);
    }
    let mut number = number.to_string();
    if !number.starts_with('+') {
        match default_country.and_then(|c| strip_idd_prefix(&number, c)) {
            Some(s) if s != number => number = format!("+{s}"),
            _ => {
                if let Some((cc, rest)) = default_country.and_then(|c| calling_code_without_plus(&number, c)) {
                    return (Some(cc), Some(rest));
                }
                return (None, Some(number));
            }
        }
    }
    if number.as_bytes().get(1) == Some(&b'0') {
        return (None, None);
    }
    let mut i = 2;
    while i - 1 <= 3 && i <= number.len() {
        let cc = &number[1..i];
        if has_calling_code(cc) {
            return (Some(cc.to_string()), Some(number[i..].to_string()));
        }
        i += 1;
    }
    (None, None)
}

/// A parsed number (PhoneNumber.js, as far as phones.ts reads it).
#[derive(Debug, Clone, PartialEq)]
pub struct ParsedPhone {
    pub calling_code: String,
    pub national_number: String,
    pub country: Option<String>,
    pub ext: Option<String>,
}

impl ParsedPhone {
    fn plan(&self) -> Option<Plan> {
        select(self.country.as_deref().unwrap_or(&self.calling_code))
    }

    pub fn number(&self) -> String {
        format!("+{}{}", self.calling_code, self.national_number)
    }

    pub fn is_valid(&self) -> bool {
        let Some(plan) = self.plan() else { return false };
        if has_types(plan) {
            return get_number_type(&self.national_number, plan).is_some();
        }
        matches_entirely(&self.national_number, national_number_pattern(plan))
    }

    pub fn is_possible(&self) -> bool {
        let Some(plan) = self.plan() else { return false };
        if possible_lengths(plan).is_some() {
            return check_number_length(&self.national_number, None, plan) == "IS_POSSIBLE";
        }
        non_geographic(&self.calling_code).is_some()
    }

    pub fn number_type(&self) -> Option<&'static str> {
        get_number_type(&self.national_number, self.plan()?)
    }

    /// `formatInternational()`.
    pub fn format_international(&self) -> String {
        let Some(plan) = self.plan() else { return String::new() };
        let cc = calling_code(plan);
        let nn = &self.national_number;
        let chosen = formats(plan).into_iter().find(|f| {
            if let Some(last) = f.get(2).and_then(Value::as_array).and_then(|l| l.last()).and_then(Value::as_str) {
                if !starts_with_match(nn, last) {
                    return false;
                }
            }
            matches_entirely(nn, f[0].as_str().unwrap_or(""))
        });
        let national = match chosen {
            None => nn.clone(),
            Some(f) => {
                let pattern = f[0].as_str().unwrap_or("");
                let intl = s_of(f.get(5)).or_else(|| s_of(f.get(1))).unwrap_or("");
                let formatted = re(pattern).replacen(nn, 1, js_replacement(intl).as_str()).into_owned();
                let spaced = re(&format!("[{VALID_PUNCTUATION}]+")).replace_all(&formatted, " ").into_owned();
                js::trim(&spaced).to_string()
            }
        };
        let out = format!("+{cc} {national}");
        match &self.ext {
            Some(e) => format!("{out}{}{e}", s_of(plan.get(13)).unwrap_or(" ext. ")),
            None => out,
        }
    }
}

/// `parsePhoneNumberFromString(text, { defaultCountry, extract: false })`: None where it would give undefined.
pub fn parse_phone(text: &str, default_country: Option<&str>) -> Option<ParsedPhone> {
    let default_country = default_country.filter(|c| !c.is_empty() && country_meta(c).is_some());
    let (formatted, ext) = parse_input(text)?;
    let (cc, number) = extract_calling_code(&parse_incomplete(&formatted), default_country);
    let mut country: Option<String> = None;
    let (cc, plan) = match cc {
        Some(cc) => {
            let plan = select(&cc)?;
            (cc, plan)
        }
        None => {
            let c = default_country.filter(|_| number.as_deref().is_some_and(|n| !n.is_empty()))?;
            let plan = country_meta(c)?;
            country = Some(c.to_string());
            (calling_code(plan).to_string(), plan)
        }
    };
    let number = number.filter(|n| !n.is_empty())?;
    let nn = extract_national_number(&parse_incomplete(&number), plan);
    if let Some(exact) = country_by_calling_code(&cc, &nn) {
        country = Some(exact.to_string());
    }
    let len = nn.chars().count();
    if !(MIN_LENGTH_FOR_NSN..=MAX_LENGTH_FOR_NSN).contains(&len) {
        return None;
    }
    Some(ParsedPhone { calling_code: cc, national_number: nn, country, ext })
}

// ------------------------------------------------------------------------------------------------ phones.ts

/// extract.ts `countryFromHost`.
pub fn country_from_host(host: &str) -> Option<String> {
    let lower = host.to_lowercase();
    let code = match lower.rsplit('.').next().unwrap_or("") {
        "uk" => "GB",
        "ie" => "IE",
        "au" => "AU",
        "nz" => "NZ",
        "de" => "DE",
        "at" => "AT",
        "ch" => "CH",
        "fr" => "FR",
        "nl" => "NL",
        "be" => "BE",
        "es" => "ES",
        "it" => "IT",
        "us" => "US",
        "ca" => "CA",
        _ => return None,
    };
    Some(code.into())
}

/// extract.ts `normaliseCountry`.
pub fn normalise_country(raw: Option<&str>) -> Option<String> {
    let s = js::trim(raw.filter(|r| !r.is_empty())?);
    if s.chars().count() == 2 && s.chars().all(|c| c.is_ascii_alphabetic()) {
        let up = s.to_ascii_uppercase();
        return Some(if up == "UK" { "GB".into() } else { up });
    }
    let code = match s.to_lowercase().as_str() {
        "united kingdom" | "uk" | "great britain" | "england" | "scotland" | "wales" | "northern ireland" => "GB",
        "ireland" => "IE",
        "australia" => "AU",
        "new zealand" => "NZ",
        "germany" | "deutschland" => "DE",
        "austria" => "AT",
        "switzerland" => "CH",
        "france" => "FR",
        "netherlands" => "NL",
        "belgium" => "BE",
        "spain" => "ES",
        "italy" => "IT",
        "united states" | "usa" | "us" => "US",
        "canada" => "CA",
        _ => return None,
    };
    Some(code.into())
}

/// `phoneRegion(country, domain)`: the default region for reading numbers, None when unknown.
pub fn phone_region(country: Option<&str>, domain: Option<&str>) -> Option<String> {
    let c = normalise_country(country).or_else(|| domain.filter(|d| !d.is_empty()).and_then(country_from_host))?;
    (c.len() == 2 && c.bytes().all(|b| b.is_ascii_uppercase())).then_some(c)
}

fn phone_type(t: &str) -> &'static str {
    match t {
        "MOBILE" => "mobile",
        "FIXED_LINE" => "fixed_line",
        "FIXED_LINE_OR_MOBILE" => "fixed_line_or_mobile",
        "TOLL_FREE" => "toll_free",
        "VOIP" => "voip",
        "SHARED_COST" => "shared_cost",
        "PREMIUM_RATE" => "premium_rate",
        _ => "other",
    }
}

/// `PHONE_TYPE_LABEL`.
pub fn phone_type_label(t: &str) -> &'static str {
    match t {
        "mobile" => "Mobile",
        "fixed_line" => "Landline",
        "fixed_line_or_mobile" => "Landline or mobile",
        "toll_free" => "Toll-free",
        "voip" => "Internet phone",
        "shared_cost" => "Shared cost",
        "premium_rate" => "Premium rate",
        _ => "Other",
    }
}

/// `checkPhone(raw, region)` -> PhoneVerdict JSON (`{ valid: true, e164, display, country, type, ext? }` or
/// `{ valid: false, raw, reason }`).
pub fn check_phone(raw: &str, region: Option<&str>) -> Value {
    let tel = raw.get(..4).is_some_and(|s| s.eq_ignore_ascii_case("tel:"));
    let text = js::trim(if tel { &raw[4..] } else { raw });
    if !text.bytes().any(|b| b.is_ascii_digit()) {
        return json!({ "valid": false, "raw": raw, "reason": "no digits" });
    }
    let region = region.filter(|r| !r.is_empty());
    let Some(p) = parse_phone(text, region) else {
        let reason = match region {
            Some(r) => format!("not a phone number in {r}"),
            None => "no country to read it by".to_string(),
        };
        return json!({ "valid": false, "raw": raw, "reason": reason });
    };
    if !p.is_valid() {
        let reason = if p.is_possible() { "not a number in use in its country's plan" } else { "wrong length for its country" };
        return json!({ "valid": false, "raw": raw, "reason": reason });
    }
    let mut out = Map::new();
    out.insert("valid".into(), json!(true));
    out.insert("e164".into(), json!(p.number()));
    out.insert("display".into(), json!(p.format_international()));
    out.insert("country".into(), json!(p.country));
    out.insert("type".into(), json!(p.number_type().map(phone_type)));
    if let Some(e) = &p.ext {
        out.insert("ext".into(), json!(e));
    }
    Value::Object(out)
}

/// `checkPhones(raws, region)` -> PhoneCheck JSON (`{ valid: [{ e164, display, country, type, ext?, raw }], invalid:
/// [{ raw, reason }] }`).
pub fn check_phones(raws: &[String], region: Option<&str>) -> Value {
    let mut valid = Vec::new();
    let mut invalid = Vec::new();
    let mut seen = std::collections::HashSet::new();
    for raw in raws {
        let v = check_phone(raw, region);
        if v["valid"] != json!(true) {
            invalid.push(json!({ "raw": v["raw"], "reason": v["reason"] }));
            continue;
        }
        if !seen.insert(v["e164"].as_str().unwrap_or("").to_string()) {
            continue;
        }
        let mut phone = v.as_object().cloned().unwrap_or_default();
        phone.remove("valid");
        phone.insert("raw".into(), json!(raw));
        valid.push(Value::Object(phone));
    }
    json!({ "valid": valid, "invalid": invalid })
}

/// `describePhoneCheck(c)`: "3 phones checked: 2 valid (1 mobile, 1 landline), 1 dropped as invalid."
pub fn describe_phone_check(c: &Value) -> String {
    let empty = Vec::new();
    let valid = c["valid"].as_array().unwrap_or(&empty);
    let invalid = c["invalid"].as_array().unwrap_or(&empty);
    let total = valid.len() + invalid.len();
    if total == 0 {
        return "No phone numbers to check.".into();
    }
    let mut kinds: Vec<(String, usize)> = Vec::new();
    for p in valid {
        if let Some(t) = p["type"].as_str() {
            let k = phone_type_label(t).to_lowercase();
            match kinds.iter_mut().find(|(n, _)| *n == k) {
                Some(e) => e.1 += 1,
                None => kinds.push((k, 1)),
            }
        }
    }
    let kinds = kinds.iter().map(|(k, n)| format!("{n} {k}")).collect::<Vec<_>>().join(", ");
    let plural = if total == 1 { "phone" } else { "phones" };
    format!(
        "{total} {plural} checked: {} valid{}{}.",
        valid.len(),
        if kinds.is_empty() { String::new() } else { format!(" ({kinds})") },
        if invalid.is_empty() { String::new() } else { format!(", {} dropped as invalid", invalid.len()) }
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fixture() -> Value {
        serde_json::from_str(include_str!("../fixtures/phones.json")).unwrap()
    }

    #[test]
    fn check_phone_matches_typescript() {
        let f = fixture();
        let mut bad = Vec::new();
        for c in f["checkPhone"].as_array().unwrap() {
            let got = check_phone(c["in"]["raw"].as_str().unwrap(), c["in"]["region"].as_str());
            if got != c["out"] {
                bad.push(format!("checkPhone({}) = {got}, want {}", c["in"], c["out"]));
            }
        }
        assert!(bad.is_empty(), "{} differ:\n{}", bad.len(), bad.join("\n"));
    }

    #[test]
    fn the_rest_matches_typescript() {
        let f = fixture();
        for c in f["checkPhones"].as_array().unwrap() {
            let raws: Vec<String> = c["in"]["raws"].as_array().unwrap().iter().map(|v| v.as_str().unwrap().to_string()).collect();
            let got = check_phones(&raws, c["in"]["region"].as_str());
            assert_eq!(got, c["out"]["check"], "checkPhones({})", c["in"]);
            assert_eq!(json!(describe_phone_check(&got)), c["out"]["text"], "describePhoneCheck({})", c["in"]);
        }
        for c in f["phoneRegion"].as_array().unwrap() {
            assert_eq!(json!(phone_region(c["in"]["country"].as_str(), c["in"]["domain"].as_str())), c["out"], "phoneRegion({})", c["in"]);
        }
    }
}
