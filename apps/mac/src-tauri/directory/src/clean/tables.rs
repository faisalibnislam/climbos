//! The rules' word lists and patterns (data.rs, generated from the TypeScript)
//! read once, with the regular expressions compiled.

use std::collections::{HashMap, HashSet};
use std::sync::OnceLock;

use regex::Regex;
use serde::Deserialize;

use super::js::re;

type Pairs = Vec<(String, String)>;

#[derive(Deserialize)]
struct RawRule {
    value: String,
    any: Vec<String>,
    none: Vec<String>,
}

#[derive(Deserialize)]
pub struct Band {
    pub id: String,
    pub min: f64,
    pub max: Option<f64>,
}

#[derive(Deserialize)]
struct Raw {
    cp1252: Vec<(String, u8)>,
    mojibake_hint: String,
    honorifics: Pairs,
    ambiguous_honorifics: Vec<String>,
    suffixes: Pairs,
    bare_suffixes: Vec<String>,
    name_particles: Vec<String>,
    mac_names: Vec<String>,
    title_abbreviations: Pairs,
    at_end: Pairs,
    title_acronyms: Vec<String>,
    area_words: Vec<String>,
    title_small_words: Vec<String>,
    seniority_rules: Vec<RawRule>,
    department_rules: Vec<RawRule>,
    legal_suffixes: Pairs,
    company_key_suffix: String,
    company_acronyms: Vec<String>,
    company_small: Vec<String>,
    us_states: Pairs,
    ca_provinces: Pairs,
    au_states: Pairs,
    state_short: Pairs,
    city_aliases: Pairs,
    city_small: Vec<String>,
    iso2: Vec<String>,
    country_names: Pairs,
    industry_table: Vec<(String, String, Vec<String>)>,
    industry_keywords: Pairs,
    industry_filler: String,
    industry_singular: String,
    size_currency: String,
    size_units: Vec<(String, f64)>,
    size_number: String,
    size_thousands: String,
    size_unit_after: String,
    size_shared_unit: String,
    size_plus: String,
    size_under: String,
    size_self_employed: String,
    employee_bands: Vec<Band>,
    revenue_bands: Vec<Band>,
}

/// A title rule: matches when any of `any` appears as a whole word or phrase and none of `none` does.
pub struct Rule {
    pub value: String,
    pub any: Regex,
    pub none: Option<Regex>,
}

pub struct Tables {
    pub cp1252: HashMap<char, u8>,
    pub mojibake_hint: String,
    pub mojibake: Regex,
    pub mojibake_run: Regex,
    /// In the TypeScript's key order (nameNeedsWorkSql lists them in it).
    pub honorific_keys: Vec<String>,
    pub honorifics: HashMap<String, String>,
    pub ambiguous_honorifics: HashSet<String>,
    pub suffix_keys: Vec<String>,
    pub suffixes: HashMap<String, String>,
    pub bare_suffixes: HashSet<String>,
    pub name_particles: HashSet<String>,
    pub mac_names: HashSet<String>,
    pub title_abbreviations: HashMap<String, String>,
    pub at_end: HashMap<String, String>,
    pub title_acronyms: HashSet<String>,
    pub area_words: HashSet<String>,
    pub title_small_words: HashSet<String>,
    pub seniority_rules: Vec<Rule>,
    pub department_rules: Vec<Rule>,
    pub legal_suffixes: HashMap<String, String>,
    pub company_key_suffix: Regex,
    pub company_acronyms: HashSet<String>,
    pub company_small: HashSet<String>,
    pub us_states: HashMap<String, String>,
    pub ca_provinces: HashMap<String, String>,
    pub au_states: HashMap<String, String>,
    pub us_codes: HashSet<String>,
    pub ca_codes: HashSet<String>,
    pub au_codes: HashSet<String>,
    pub state_short: HashMap<String, String>,
    pub city_aliases: HashMap<String, String>,
    pub city_small: HashSet<String>,
    pub iso2: HashSet<String>,
    pub country_names: HashMap<String, String>,
    /// [name, group] in list order (INDUSTRIES).
    pub industries: Vec<(String, String)>,
    pub industry_table: Vec<(String, Vec<String>)>,
    pub industry_keywords: Vec<(Regex, String)>,
    pub industry_filler: Regex,
    pub industry_singular: Regex,
    pub size_currency: Regex,
    pub size_units: HashMap<String, f64>,
    pub size_number: Regex,
    pub size_thousands_whole: Regex,
    pub size_unit_after: Regex,
    pub size_shared_unit: Regex,
    pub size_plus: Regex,
    pub size_under: Regex,
    pub size_self_employed: Regex,
    pub employee_bands: Vec<Band>,
    pub revenue_bands: Vec<Band>,
}

fn map(p: Pairs) -> HashMap<String, String> {
    p.into_iter().collect()
}

fn set(v: Vec<String>) -> HashSet<String> {
    v.into_iter().collect()
}

/// titles.ts's wordsRe(): any of the words as a whole word or phrase; an accented letter is part of a word.
fn words_re(words: &[String]) -> Regex {
    re(&format!(r"(^|[^\p{{L}}])({})([^\p{{L}}]|$)", words.join("|")))
}

fn rules(raw: Vec<RawRule>) -> Vec<Rule> {
    raw.into_iter()
        .map(|r| Rule { any: words_re(&r.any), none: (!r.none.is_empty()).then(|| words_re(&r.none)), value: r.value })
        .collect()
}

fn build() -> Tables {
    let r: Raw = serde_json::from_str(super::data::JSON).expect("clean-up data (data.rs) doesn't parse");
    let hint = r.mojibake_hint.clone();
    let codes = |p: &Pairs| p.iter().map(|(_, c)| c.clone()).collect::<HashSet<_>>();
    Tables {
        cp1252: r.cp1252.iter().filter_map(|(c, b)| Some((c.chars().next()?, *b))).collect(),
        mojibake: re(&hint),
        mojibake_run: re(&format!("(?:{hint})+")),
        mojibake_hint: hint,
        honorific_keys: r.honorifics.iter().map(|(k, _)| k.clone()).collect(),
        honorifics: map(r.honorifics),
        ambiguous_honorifics: set(r.ambiguous_honorifics),
        suffix_keys: r.suffixes.iter().map(|(k, _)| k.clone()).collect(),
        suffixes: map(r.suffixes),
        bare_suffixes: set(r.bare_suffixes),
        name_particles: set(r.name_particles),
        mac_names: set(r.mac_names),
        title_abbreviations: map(r.title_abbreviations),
        at_end: map(r.at_end),
        title_acronyms: set(r.title_acronyms),
        area_words: set(r.area_words),
        title_small_words: set(r.title_small_words),
        seniority_rules: rules(r.seniority_rules),
        department_rules: rules(r.department_rules),
        legal_suffixes: map(r.legal_suffixes),
        company_key_suffix: re(&r.company_key_suffix),
        company_acronyms: set(r.company_acronyms),
        company_small: set(r.company_small),
        us_codes: codes(&r.us_states),
        ca_codes: codes(&r.ca_provinces),
        au_codes: codes(&r.au_states),
        us_states: map(r.us_states),
        ca_provinces: map(r.ca_provinces),
        au_states: map(r.au_states),
        state_short: map(r.state_short),
        city_aliases: map(r.city_aliases),
        city_small: set(r.city_small),
        iso2: set(r.iso2),
        country_names: map(r.country_names),
        industries: r.industry_table.iter().map(|(n, g, _)| (n.clone(), g.clone())).collect(),
        industry_table: r.industry_table.into_iter().map(|(n, _, s)| (n, s)).collect(),
        industry_keywords: r.industry_keywords.iter().map(|(p, n)| (re(p), n.clone())).collect(),
        industry_filler: re(&r.industry_filler),
        industry_singular: re(&r.industry_singular),
        size_currency: re(&r.size_currency),
        size_units: r.size_units.into_iter().collect(),
        size_number: re(&r.size_number),
        size_thousands_whole: re(&format!("^{}$", r.size_thousands)),
        size_unit_after: re(&r.size_unit_after),
        size_shared_unit: re(&r.size_shared_unit),
        size_plus: re(&r.size_plus),
        size_under: re(&r.size_under),
        size_self_employed: re(&r.size_self_employed),
        employee_bands: r.employee_bands,
        revenue_bands: r.revenue_bands,
    }
}

/// The tables, built on first use.
pub fn tables() -> &'static Tables {
    static T: OnceLock<Tables> = OnceLock::new();
    T.get_or_init(build)
}

/// A fixed pattern of the rules' own code, compiled once: `static_re!(r"...")` (JavaScript syntax).
macro_rules! static_re {
    ($src:expr) => {{
        static R: std::sync::OnceLock<regex::Regex> = std::sync::OnceLock::new();
        R.get_or_init(|| $crate::clean::js::re($src))
    }};
}
pub(crate) use static_re;
