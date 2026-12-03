//! A company profile from its own website (packages/leads/src/profile/profile.ts): rules first, then the local
//! models where the gate lets them, then the quality gate decides which values are shown; values from a step the
//! gate holds back for that field are left out and listed in `held`.

use serde_json::{json, Value};

use super::evidence::sourced_field;
use super::models::{qwen_profile, TextModels};
use super::rules::rule_profile;
use super::types::{Fields, ProfileField, ProfilePage, PROFILE_FIELDS};

/// Bump when the recipe changes: stored profiles from an older version are refreshed.
pub const PROFILE_VERSION: &str = "profile:v1";

/// PROFILE_GATE (packages/leads/quality/profiles.ts' verdict): which step may supply each field.
pub fn gate_allows(field: &str, method: &str) -> bool {
    matches!((field, method), ("summary", "rules") | ("summary", "qwen") | ("certifications", "rules") | ("languages", "rules"))
}

/// Cancelling stops a profile between steps; nothing is written.
#[derive(Debug, Clone, PartialEq)]
pub struct Cancelled;

impl std::fmt::Display for Cancelled {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("Cancelled.")
    }
}

const SINGLE: [&str; 3] = ["summary", "audience", "business_model"];

/// Fields by the step that made them.
#[derive(Debug, Clone, Default)]
pub struct ByMethod {
    pub rules: Option<Fields>,
    pub qwen: Option<Fields>,
    pub e5: Option<Fields>,
    pub gliner: Option<Fields>,
}

impl ByMethod {
    fn get(&self, method: &str, key: &str) -> Option<ProfileField> {
        let by = match method {
            "rules" => &self.rules,
            "qwen" => &self.qwen,
            "e5" => &self.e5,
            _ => &self.gliner,
        };
        sourced_field(by.as_ref().and_then(|f| f.get(key)))
    }
}

/// `mergeProfileFields(by, PROFILE_GATE)`.
pub fn merge_profile_fields(by: &ByMethod) -> (Fields, Vec<String>) {
    let mut fields = Fields::new();
    let mut held = Vec::new();
    for key in PROFILE_FIELDS {
        let order: &[&str] = if key == "summary" {
            &["qwen", "rules"]
        } else if SINGLE.contains(&key) {
            &["rules", "qwen", "e5"]
        } else {
            &["rules", "qwen", "e5", "gliner"]
        };
        let mut chosen = None;
        for m in order {
            let Some(f) = (if gate_allows(key, m) { by.get(m, key) } else { None }) else { continue };
            if !SINGLE.contains(&key) && *m == "rules" && f.items.len() < 2 && gate_allows(key, "qwen") && by.get("qwen", key).is_some_and(|q| q.items.len() >= 2) {
                continue;
            }
            chosen = Some(f);
            break;
        }
        match chosen {
            Some(f) => {
                fields.insert(key.into(), f);
            }
            None if order.iter().any(|m| !gate_allows(key, m) && by.get(m, key).is_some()) => held.push(key.to_string()),
            None => {}
        }
    }
    (fields, held)
}

/// Which model steps may run (the Mac's switches).
#[derive(Debug, Clone, Copy)]
pub struct Steps {
    pub e5: bool,
    pub gliner: bool,
    pub qwen: bool,
}

pub struct BuildOpts<'a> {
    pub models: Option<&'a dyn TextModels>,
    pub steps: Steps,
    pub name: Option<&'a str>,
    pub cancelled: &'a (dyn Fn() -> bool + Sync),
    /// ISO time of the profile.
    pub at: String,
    pub on_step: &'a (dyn Fn(&str) + Sync),
}

/// `buildCompanyProfile(read, opts)`: the profile as stored on companies.profile.
pub async fn build_company_profile(url: &str, pages: &[ProfilePage], o: BuildOpts<'_>) -> Result<Value, Cancelled> {
    let t0 = std::time::Instant::now();
    let check = || if (o.cancelled)() { Err(Cancelled) } else { Ok(()) };
    let mut by = ByMethod::default();
    (o.on_step)("Reading what the pages say");
    by.rules = Some(rule_profile(pages).0);
    check()?;
    // e5 and GLiNER: no field's gate lets them supply a value (PROFILE_GATE), so the TypeScript never runs them.
    let qwen_keys: Vec<&str> = ["summary", "sells", "customer_types", "industries_served", "business_model"].into_iter().filter(|k| gate_allows(k, "qwen")).collect();
    if let Some(m) = o.models.filter(|m| o.steps.qwen && m.has_llm() && !qwen_keys.is_empty()) {
        (o.on_step)("Writing the summary and lists (Qwen)");
        by.qwen = Some(qwen_profile(m, pages, o.name, &qwen_keys).await);
        check()?;
    }
    let (fields, held) = merge_profile_fields(&by);
    Ok(json!({
        "version": PROFILE_VERSION,
        "at": o.at,
        "url": url,
        "pages": pages.iter().map(|p| json!({ "url": p.url, "kind": p.kind })).collect::<Vec<_>>(),
        "fields": fields,
        "held": held,
        "tier": o.models.map(|m| m.tier()).unwrap_or_else(|| "rules".into()),
        "ms": t0.elapsed().as_millis() as u64,
    }))
}

/// `profileFresh(p, now, maxAgeDays)`: the same recipe and younger than `max_age_days`.
pub fn profile_fresh(p: &Value, now_ms: f64, max_age_days: f64) -> bool {
    let Some(at) = p.get("at").and_then(Value::as_str).filter(|a| !a.is_empty()) else { return false };
    if p.get("version").and_then(Value::as_str) != Some(PROFILE_VERSION) {
        return false;
    }
    crate::tasks::intel::sources::js_date(at).is_some_and(|t| now_ms - t < max_age_days * 86_400_000.0)
}
