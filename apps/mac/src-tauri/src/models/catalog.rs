//! The models manager's data, read from catalog.json: the shipped model manifest (packages/leads/src/models/
//! manifest.ts), the AI features and their gate results (packages/plan/src/ai/local, .../manager/model-features.ts),
//! enrichment's model steps, the watched model families and the manager's constants. The JSON is generated from that
//! TypeScript by apps/mac/src/engine/models/catalog-export.test.ts, which fails when it is out of date.
//!
//! Numbers keep JavaScript's form when written back out (2, not 2.0: `js`), so the JSON the interface gets is the
//! engine's.

use std::collections::BTreeMap;
use std::sync::OnceLock;

use serde::{Deserialize, Serialize};
use serde_json::Value;

/// f64 written as JavaScript writes numbers: whole numbers without ".0".
pub mod js {
    use serde::Serializer;

    pub fn num<S: Serializer>(v: &f64, s: S) -> Result<S::Ok, S::Error> {
        if v.is_finite() && v.fract() == 0.0 && v.abs() < 9.007_199_254_740_992e15 {
            s.serialize_i64(*v as i64)
        } else if v.is_finite() {
            s.serialize_f64(*v)
        } else {
            s.serialize_none()
        }
    }

    pub fn opt<S: Serializer>(v: &Option<f64>, s: S) -> Result<S::Ok, S::Error> {
        match v {
            Some(v) => num(v, s),
            None => s.serialize_none(),
        }
    }
}

pub type Tier = String;

pub const MEMORY_TIERS: [&str; 4] = ["8gb", "16gb", "24gb", "32gb"];

/// A tier's place (8gb 0 … 32gb 3); an unknown one ranks below all (-1, as indexOf).
pub fn tier_rank(t: &str) -> i32 {
    MEMORY_TIERS.iter().position(|x| *x == t).map_or(-1, |i| i as i32)
}

/// "16gb" → "16 GB".
pub fn tier_words(t: &str) -> String {
    t.replacen("gb", " GB", 1)
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct HfRef {
    pub repo: String,
    pub revision: String,
    pub file: String,
}

/// One file of a pinned model version (manifest ModelFile, manager PinFile).
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct ModelFile {
    pub path: String,
    pub sha256: String,
    pub size: u64,
    pub hf: HfRef,
}

/// A model the catalogue knows (manifest ModelEntry, manager CatalogModel).
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelEntry {
    pub name: String,
    pub label: String,
    pub purpose: String,
    pub kind: String,
    pub licence: String,
    pub source: String,
    pub files: Vec<ModelFile>,
    pub min_tier: Tier,
    pub default_for: Vec<Tier>,
    #[serde(serialize_with = "js::num")]
    pub params: f64,
    #[serde(serialize_with = "js::num")]
    pub active_params: f64,
    pub memory: u64,
}

impl ModelEntry {
    pub fn bytes(&self) -> u64 {
        self.files.iter().map(|f| f.size).sum()
    }
    pub fn repo(&self) -> &str {
        self.files.first().map_or(self.name.as_str(), |f| f.hf.repo.as_str())
    }
    pub fn revision(&self) -> &str {
        self.files.first().map_or("", |f| f.hf.revision.as_str())
    }
}

/// One model's result in a feature's quality check (approvals.ts ModelResult).
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelResult {
    pub tier: Tier,
    pub bytes: u64,
    #[serde(serialize_with = "js::num")]
    pub params: f64,
    #[serde(serialize_with = "js::num")]
    pub active_params: f64,
    pub examples: u64,
    #[serde(serialize_with = "js::num")]
    pub pass_rate: f64,
    #[serde(serialize_with = "js::num")]
    pub score: f64,
    #[serde(serialize_with = "js::num")]
    pub first_token_ms: f64,
    #[serde(serialize_with = "js::num")]
    pub total_ms: f64,
    #[serde(serialize_with = "js::num")]
    pub tokens_per_second: f64,
    #[serde(serialize_with = "js::num")]
    pub memory_mb: f64,
    pub approved: bool,
    pub why: String,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FeatureGate {
    #[serde(serialize_with = "js::num")]
    pub baseline_score: f64,
    pub baseline: String,
    pub models: BTreeMap<String, ModelResult>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GateBar {
    #[serde(serialize_with = "js::num")]
    pub pass_rate: f64,
    #[serde(serialize_with = "js::num")]
    pub score: f64,
    #[serde(serialize_with = "js::num")]
    pub meaningful_gain: f64,
}

/// A gate's results (approvals.ts GateResults): the bar and each feature's models.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GateResults {
    pub generated_at: Option<String>,
    pub machine: Option<String>,
    pub bar: GateBar,
    pub features: BTreeMap<String, FeatureGate>,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalFeature {
    pub kind: String,
    pub max_chars: u64,
    pub max_tokens: u64,
}

#[derive(Clone, Debug, Deserialize)]
pub struct JobFeature {
    pub label: String,
    pub kind: String,
    pub switch: String,
    pub uses: String,
}

#[derive(Clone, Debug, Deserialize)]
pub struct RoleFeature {
    pub feature: String,
    pub label: String,
    pub step: String,
    pub why: String,
}

#[derive(Clone, Debug, Deserialize)]
pub struct ModelStep {
    pub step: String,
    pub label: String,
    pub description: String,
    pub needs: Vec<String>,
}

#[derive(Clone, Debug, Deserialize)]
pub struct Label {
    pub label: String,
}

#[derive(Clone, Debug, Deserialize)]
pub struct Mode {
    pub mode: String,
    pub label: String,
    pub description: String,
}

#[derive(Clone, Debug, Deserialize)]
pub struct Search {
    pub author: String,
    pub search: String,
}

/// A JavaScript regular expression as the export wrote it.
#[derive(Clone, Debug, Deserialize)]
pub struct JsRegex {
    #[serde(rename = "$regex")]
    pub source: String,
    pub flags: String,
}

impl JsRegex {
    pub fn compile(&self) -> regex::Regex {
        let prefix = if self.flags.contains('i') { "(?i)" } else { "" };
        regex::Regex::new(&format!("{prefix}{}", self.source)).expect("a family's pattern")
    }
}

#[derive(Clone, Debug, Deserialize)]
pub struct Family {
    pub family: String,
    pub role: String,
    pub searches: Vec<Search>,
    #[serde(rename = "match")]
    pub matches: JsRegex,
    pub exclude: Option<JsRegex>,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Catalog {
    pub models_base_url: String,
    pub models: Vec<ModelEntry>,
    pub speech_model: String,
    pub model_steps: Vec<ModelStep>,
    pub default_switches: BTreeMap<String, bool>,
    pub ai_features: BTreeMap<String, Label>,
    pub local_features: serde_json::Map<String, Value>,
    /// The features in the TypeScript's order (the order they are shown and routed in).
    pub local_feature_names: Vec<String>,
    pub job_feature_names: Vec<String>,
    pub memory_tiers: Vec<String>,
    pub local_ai_modes: Vec<Mode>,
    pub fallback_reasons: BTreeMap<String, String>,
    pub local_ai_gate: GateResults,
    pub model_job_features: serde_json::Map<String, Value>,
    pub model_job_gate: GateResults,
    pub role_features: BTreeMap<String, Vec<RoleFeature>>,
    pub gated_roles: Vec<String>,
    pub families: Vec<Family>,
    pub allowed_licences: Vec<String>,
    pub default_policy: Value,
    pub model_policy_setting: String,
    pub rollback_days: u64,
    pub auto_rollback_errors: u64,
    #[serde(deserialize_with = "u64_from_number")]
    pub min_free_bytes: u64,
}

fn u64_from_number<'de, D: serde::Deserializer<'de>>(d: D) -> Result<u64, D::Error> {
    let v = f64::deserialize(d)?;
    Ok(v as u64)
}

pub fn catalog() -> &'static Catalog {
    static C: OnceLock<Catalog> = OnceLock::new();
    C.get_or_init(|| serde_json::from_str(include_str!("catalog.json")).expect("models/catalog.json"))
}

impl Catalog {
    /// The AI features that run on local models, in order.
    pub fn local_feature_names(&self) -> Vec<&str> {
        self.local_feature_names.iter().map(String::as_str).collect()
    }

    pub fn local_feature(&self, f: &str) -> Option<LocalFeature> {
        self.local_features.get(f).and_then(|v| serde_json::from_value(v.clone()).ok())
    }

    /// The model features of background jobs (company_profile, job_needs, directory_clean), in order.
    pub fn job_feature_names(&self) -> Vec<&str> {
        self.job_feature_names.iter().map(String::as_str).collect()
    }

    pub fn job_feature(&self, f: &str) -> Option<JobFeature> {
        self.model_job_features.get(f).and_then(|v| serde_json::from_value(v.clone()).ok())
    }

    pub fn is_job_feature(&self, f: &str) -> bool {
        self.model_job_features.contains_key(f)
    }

    /// Every feature with a model: the AI features, then the jobs' model features.
    pub fn all_features(&self) -> Vec<&str> {
        let mut v = self.local_feature_names();
        v.extend(self.job_feature_names());
        v
    }

    /// A feature's name in words (AI_FEATURES, then MODEL_JOB_FEATURES, else its id with spaces).
    pub fn feature_label(&self, f: &str) -> String {
        self.ai_features.get(f).map(|l| l.label.clone()).or_else(|| self.job_feature(f).map(|j| j.label)).unwrap_or_else(|| f.replace('_', " "))
    }

    pub fn model(&self, name: &str) -> Option<&ModelEntry> {
        self.models.iter().find(|m| m.name == name)
    }

    pub fn step_label(&self, step: &str) -> Option<&str> {
        self.model_steps.iter().find(|s| s.step == step).map(|s| s.label.as_str())
    }
}

/// `name@revision`: one version of one model.
pub fn version_key(name: &str, revision: &str) -> String {
    format!("{name}@{revision}")
}

/// `repo@first 8 of the revision`.
pub fn short_version(repo: &str, revision: &str) -> String {
    format!("{repo}@{}", revision.chars().take(8).collect::<String>())
}

/// Where a file is downloaded from: Hugging Face pinned to a commit, or a mirror (`<base>/<name>/<sha256>/<file>`).
pub fn model_file_url(base: &str, model: &str, file: &ModelFile) -> String {
    let b = base.trim_end_matches('/');
    if b == catalog().models_base_url {
        format!("{b}/{}/resolve/{}/{}", file.hf.repo, file.hf.revision, file.hf.file)
    } else {
        format!("{b}/{model}/{}/{}", file.sha256, file.path)
    }
}

/// Where a file is kept, relative to the data folder: models/<name>/<sha256>/<file>.
pub fn model_file_path(model: &str, file: &ModelFile) -> String {
    format!("models/{model}/{}/{}", file.sha256, file.path)
}

pub fn is_sha256(s: &str) -> bool {
    s.len() == 64 && s.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

/// The models a tier downloads for enrichment.
pub fn models_for_tier<'a>(models: &'a [ModelEntry], tier: &str) -> Vec<&'a ModelEntry> {
    models.iter().filter(|m| m.default_for.iter().any(|t| t == tier)).collect()
}

/// Every language model this tier may load, smallest first.
pub fn llms_within<'a>(models: &'a [ModelEntry], tier: &str) -> Vec<&'a ModelEntry> {
    let t = tier_rank(tier);
    let mut v: Vec<&ModelEntry> = models.iter().filter(|m| m.kind == "llm" && tier_rank(&m.min_tier) <= t).collect();
    v.sort_by_key(|m| m.bytes());
    v
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_catalogue_reads_and_writes_back_as_javascript_did() {
        let c = catalog();
        assert!(c.models.iter().any(|m| m.name == c.speech_model));
        assert!(c.models.iter().all(|m| m.files.iter().all(|f| is_sha256(&f.sha256))));
        // Every model and gate result round-trips to the exported JSON exactly (numbers without ".0").
        let raw: Value = serde_json::from_str(include_str!("catalog.json")).unwrap();
        assert_eq!(serde_json::to_value(&c.models).unwrap(), raw["models"]);
        assert_eq!(serde_json::to_value(&c.local_ai_gate).unwrap(), raw["localAiGate"]);
        assert_eq!(serde_json::to_value(&c.model_job_gate).unwrap(), raw["modelJobGate"]);
        for f in &c.families {
            f.matches.compile();
            if let Some(x) = &f.exclude {
                x.compile();
            }
        }
        assert_eq!(c.min_free_bytes, 10_000_000_000);
        assert_eq!(c.local_feature_names()[0], "plan_explain");
        assert_eq!(c.job_feature_names(), vec!["company_profile", "job_needs", "directory_clean"]);
    }

    #[test]
    fn tiers_versions_and_addresses() {
        assert_eq!(tier_rank("16gb"), 1);
        assert_eq!(tier_rank("nope"), -1);
        assert_eq!(tier_words("24gb"), "24 GB");
        assert_eq!(short_version("Qwen/Qwen3-4B-GGUF", "0123456789abcdef"), "Qwen/Qwen3-4B-GGUF@01234567");
        let m = &catalog().models[0];
        let f = &m.files[0];
        assert_eq!(model_file_url("https://huggingface.co/", &m.name, f), format!("https://huggingface.co/{}/resolve/{}/{}", f.hf.repo, f.hf.revision, f.hf.file));
        assert_eq!(model_file_url("https://mirror.example", &m.name, f), format!("https://mirror.example/{}/{}/{}", m.name, f.sha256, f.path));
        let within = llms_within(&catalog().models, "16gb");
        assert!(within.windows(2).all(|w| w[0].bytes() <= w[1].bytes()));
    }
}
