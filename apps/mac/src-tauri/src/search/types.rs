//! A smart-search reading as JSON (packages/leads/src/search/types.ts): chips, questions, notes and the phrases left
//! for meaning. Field names, value shapes and number text match what the TypeScript wrote, so the window reads the
//! same JSON from either.

use serde::{Deserialize, Serialize};

use super::js;

/// Applied at this confidence and above.
pub const APPLY_AT: f64 = 0.8;
/// Asked between this and APPLY_AT; below it the words stay keywords.
pub const ASK_AT: f64 = 0.5;

#[derive(Clone, Copy, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct Range {
    #[serde(default, serialize_with = "js::opt", skip_serializing_if = "Option::is_none")]
    pub min: Option<f64>,
    #[serde(default, serialize_with = "js::opt", skip_serializing_if = "Option::is_none")]
    pub max: Option<f64>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Chip {
    /// Stable for the same field and values: what edits and removals are keyed by.
    pub id: String,
    pub field: String,
    pub values: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub range: Option<Range>,
    pub labels: Vec<String>,
    /// [start, end) in the query, in UTF-16 units.
    pub span: [usize; 2],
    #[serde(serialize_with = "js::num")]
    pub confidence: f64,
    /// "rule", "model" or "meaning".
    pub source: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub summary: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Choice {
    pub id: String,
    pub label: String,
    pub chips: Vec<Chip>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub keywords: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Ambiguity {
    pub id: String,
    pub span: [usize; 2],
    pub text: String,
    pub question: String,
    pub choices: Vec<Choice>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct MeaningRequest {
    /// "role" or "unknown".
    pub kind: String,
    pub text: String,
    pub span: [usize; 2],
    pub summary: String,
    pub replaces: Vec<String>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct ParseResult {
    pub text: String,
    pub page: String,
    pub chips: Vec<Chip>,
    pub keywords: String,
    pub ambiguities: Vec<Ambiguity>,
    pub notes: Vec<String>,
    pub by: Vec<String>,
    pub meaning: Vec<MeaningRequest>,
    #[serde(serialize_with = "js::num")]
    pub ms: f64,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct Topic {
    pub id: String,
    pub name: String,
}

/// Values that differ per workspace: its topics, technologies seen on its companies.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct DynamicVocab {
    #[serde(default)]
    pub topics: Vec<Topic>,
    #[serde(default)]
    pub technologies: Vec<String>,
}

/// `${field}:${min}-${max}` for a range, else the values sorted, joined with "|" and lowercased.
pub fn chip_id(field: &str, values: &[String], range: Option<&Range>) -> String {
    match range {
        Some(r) => format!("{field}:{}-{}", r.min.map(js::num_str).unwrap_or_default(), r.max.map(js::num_str).unwrap_or_default()),
        None => {
            let mut v: Vec<&String> = values.iter().collect();
            v.sort_by(|a, b| js::cmp16(a, b));
            format!("{field}:{}", v.iter().map(|s| s.as_str()).collect::<Vec<_>>().join("|").to_lowercase())
        }
    }
}
