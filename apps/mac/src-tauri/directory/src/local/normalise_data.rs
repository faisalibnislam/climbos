//! The lists and patterns the import's clean-up SQL is built from (data/normalise.json), generated from the
//! TypeScript clean-up rules by scripts/normalise-data.mjs so the two never drift apart. Read once.

use std::collections::{HashMap, HashSet};
use std::sync::OnceLock;

use serde::Deserialize;

const JSON: &str = include_str!("data/normalise.json");

#[derive(Deserialize)]
pub struct PostcodeRules {
    pub us5: String,
    pub us4: String,
    pub us9: String,
    pub ca: String,
    pub gb: String,
    pub au4: String,
    pub au3: String,
}

#[derive(Deserialize)]
pub struct SocialRule {
    pub path: String,
    pub query: Option<String>,
    pub lower: bool,
    pub url: String,
}

#[derive(Deserialize)]
pub struct SocialSpec {
    pub hosts: String,
    pub bare: Option<String>,
    pub bare_url: Option<String>,
    pub reserved: Vec<String>,
    pub rules: Vec<SocialRule>,
}

/// One run of five-digit phone starts with the same answer: first start, how many, country, blocked, type, the
/// shortest and longest number (with the country code) and the country code's length.
pub type PhoneRun = (u32, u32, Option<String>, bool, Option<String>, i32, i32, i32);

#[derive(Deserialize)]
pub struct Data {
    pub directory_fields: Vec<String>,
    pub directory_extra_fields: Vec<String>,
    pub strict_fields: Vec<String>,
    pub blocked_countries: Vec<String>,
    pub geo_fill_km: f64,
    pub invisible_class: String,
    pub junk_any: Vec<String>,
    pub junk_strict: Vec<String>,
    pub postcode_rules: PostcodeRules,
    pub handle_of_url: String,
    pub url_parts: String,
    pub host_prefixes: String,
    pub tld_typos: Vec<(String, String)>,
    pub social_nets: Vec<String>,
    pub social_specs: Vec<(String, SocialSpec)>,
    pub clean_rule_keys: Vec<String>,
    pub company_key_suffix: String,
    pub mash_prefixes: Vec<String>,
    pub mash_sql: String,
    pub placeholder_names: Vec<String>,
    pub test_tlds: Vec<String>,
    pub reject_reasons: Vec<(String, String)>,
    /// cc, dial, trunk, min, max.
    pub dial_plans: Vec<(String, String, String, i32, i32)>,
    pub phone_prefixes: Vec<PhoneRun>,
    /// tld, country, blocked.
    pub tlds: Vec<(String, Option<String>, bool)>,
    pub email_typos: Vec<(String, String)>,
    pub role_locals: Vec<String>,
    pub test_domains: Vec<String>,
    pub placeholder_locals: Vec<String>,
    pub throwaway_domains: Vec<String>,
    pub website_kinds: Vec<(String, String)>,
    pub free_mail_domains: Vec<String>,
    pub nick_vars: Vec<(String, Vec<String>)>,
    pub seniorities: Vec<String>,
    pub seniority_labels: Vec<(String, String)>,
    pub departments: Vec<String>,
    pub department_labels: Vec<(String, String)>,
    pub seniority_words: Vec<(String, String)>,
    pub department_words: Vec<(String, String)>,
    pub months: Vec<(String, u32)>,
    pub job_start_min_year: i32,
}

/// The data, with a few lookups built once.
pub struct Lists {
    pub d: Data,
    pub fields: HashSet<String>,
    pub extra_fields: HashSet<String>,
    pub strict: HashSet<String>,
    pub seniority_words: HashMap<String, String>,
    pub department_words: HashMap<String, String>,
    pub months: HashMap<String, u32>,
}

pub fn lists() -> &'static Lists {
    static L: OnceLock<Lists> = OnceLock::new();
    L.get_or_init(|| {
        let d: Data = serde_json::from_str(JSON).expect("data/normalise.json reads");
        Lists {
            fields: d.directory_fields.iter().cloned().collect(),
            extra_fields: d.directory_extra_fields.iter().cloned().collect(),
            strict: d.strict_fields.iter().cloned().collect(),
            seniority_words: d.seniority_words.iter().cloned().collect(),
            department_words: d.department_words.iter().cloned().collect(),
            months: d.months.iter().cloned().collect(),
            d,
        }
    })
}
