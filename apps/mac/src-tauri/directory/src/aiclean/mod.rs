//! The Directory's AI clean-up pass (packages/leads/src/directory-clean and the Parquet parts of
//! apps/mac/src/engine/directory/ai-clean in Rust): after an import, the values the import's rules left unresolved are
//! collected once each (never per row), run through more rules, then the smallest local model that is good enough
//! (e5 for titles and industries, GLiNER for places), and Qwen only for the few still ambiguous. Each result is a
//! value-level fact with no personal data, so it can be cached, reused by later imports and shared with the team.
//!
//! This crate has the pure parts: the rules (titles, industries, places, companies, junk), the thresholds, the model
//! steps over a [`models::CleanModels`] the app supplies, the value cache on disk (cache.rs) and the files searches
//! join (overlay.rs). The app (src/directory/ai_clean) has the job, the RPCs and people's decisions in Postgres.

use serde_json::Value;

pub mod cache;
pub mod companies;
pub mod effective;
pub mod industries;
pub mod junk;
pub mod labelled;
pub mod models;
pub mod overlay;
pub mod pipeline;
pub mod places;
pub mod text;
pub mod thresholds;
pub mod titles;
#[cfg(test)]
mod tests;

/// The value-level fields the pass cleans. Junk rows are person-level and stay in the Directory (junk.rs).
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub enum Field {
    Title,
    Company,
    Industry,
    Place,
}

pub const CLEAN_FIELDS: [Field; 4] = [Field::Title, Field::Company, Field::Industry, Field::Place];

impl Field {
    pub fn as_str(self) -> &'static str {
        match self {
            Field::Title => "title",
            Field::Company => "company",
            Field::Industry => "industry",
            Field::Place => "place",
        }
    }

    pub fn parse(s: &str) -> Option<Field> {
        CLEAN_FIELDS.into_iter().find(|f| f.as_str() == s)
    }
}

impl std::fmt::Display for Field {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(self.as_str())
    }
}

/// Who made a suggestion, kept with it as `cleaned_by`: "rule", "e5", "gliner", "qwen".
pub type Method = &'static str;

/// A place's three parts.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Place {
    pub city: Option<String>,
    pub state: Option<String>,
    pub country: Option<String>,
}

impl Place {
    pub fn to_json(&self) -> Value {
        serde_json::json!({ "city": self.city, "state": self.state, "country": self.country })
    }

    pub fn from_json(v: &Value) -> Place {
        let s = |k: &str| v.get(k).and_then(Value::as_str).map(str::to_string);
        Place { city: s("city"), state: s("state"), country: s("country") }
    }

    /// "City, State, Country" without the empty parts.
    pub fn joined(&self) -> String {
        [&self.city, &self.state, &self.country].into_iter().flatten().filter(|s| !s.is_empty()).cloned().collect::<Vec<_>>().join(", ")
    }
}

/// One name of a company group.
#[derive(Clone, Debug, PartialEq)]
pub struct GroupName {
    pub key: String,
    pub value: String,
    pub rows: i64,
}

/// The group of names a company name was found with and the evidence for the group ("domain" or "place").
#[derive(Clone, Debug, PartialEq)]
pub struct CompanyGroup {
    pub group: String,
    pub evidence: String,
    pub names: Vec<GroupName>,
}

/// One distinct value to clean, as the Directory collected it: its key (aic_key()), the text as written, how many
/// rows have it, and context the rules may use (never personal data).
#[derive(Clone, Debug, Default, PartialEq)]
pub struct CleanItem {
    pub key: String,
    pub value: String,
    pub rows: i64,
    /// Places: the row's own columns.
    pub place: Option<Place>,
    /// Company names: the group of names it was found with.
    pub company: Option<CompanyGroup>,
    /// Company names the rules couldn't call the same as their group's name: that name (for e5).
    pub canonical: Option<String>,
}

/// A result for one value: the suggestion (None when nothing could be said; a JSON object otherwise), who made it
/// and how sure it is.
#[derive(Clone, Debug, PartialEq)]
pub struct Verdict {
    pub key: String,
    pub field: Field,
    pub suggestion: Option<Value>,
    pub method: Method,
    /// 0-1, comparable within a field and method (thresholds.rs sets what applies on its own).
    pub confidence: f64,
    /// The model and its pinned version ("e5-small@614241f"), or "rules@<version>".
    pub model: String,
    /// Why, in a few words.
    pub reason: String,
}

/// The rules' own version: bump it when a rule changes, so cached results are worked out again.
pub const RULES_VERSION: u32 = 1;
pub const RULES_MODEL: &str = "rules@1";

/// The longest value key (directory-clean/keys.ts MAX_VALUE_CHARS).
pub const MAX_VALUE_CHARS: usize = 300;

/// valueKey(): runs of RE2 spaces made one, trimmed, lower case, cut to 300 (UTF-16 units). DuckDB's aic_key() makes
/// the same keys; the Directory always takes keys from DuckDB, so this copy is for tests.
pub fn value_key(raw: Option<&str>) -> Option<String> {
    let raw = raw?;
    let mut out = String::with_capacity(raw.len());
    let mut space = false;
    for c in raw.chars() {
        if matches!(c, '\t' | '\n' | '\x0C' | '\r' | ' ') {
            if !space {
                out.push(' ');
            }
            space = true;
        } else {
            space = false;
            out.push(c);
        }
    }
    let k = crate::clean::js::slice16(&crate::clean::js::lower(crate::clean::js::trim(&out)), MAX_VALUE_CHARS).into_owned();
    (!k.is_empty()).then_some(k)
}

/// Math.round(x * 1000) / 1000.
pub fn round3(x: f64) -> f64 {
    crate::clean::js::round(x * 1000.0) / 1000.0
}

/// The departments and levels of the title rules (packages/leads/src/clean/titles.ts).
pub const DEPARTMENTS: [&str; 15] = [
    "executive", "sales", "marketing", "engineering", "product", "design", "operations", "finance", "human_resources", "information_technology",
    "customer_success", "legal", "education", "medical", "other",
];
pub const SENIORITIES: [&str; 12] = ["owner", "founder", "c_suite", "partner", "vp", "head", "director", "manager", "senior", "staff", "entry", "intern"];
