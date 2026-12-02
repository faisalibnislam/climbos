//! What the models manager keeps (packages/plan/src/ai/manager/types.ts): pinned versions, candidates, rollbacks,
//! switches, the team's policy and each Mac's report. Stored as JSON in climbos_local.settings ("model_manager"), the
//! same JSON the engine stored, so a Mac keeps its state across the move from Node.

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::models::catalog::{js, ModelEntry, ModelFile, ModelResult};

pub type PinFile = ModelFile;

/// A model version: every file, pinned to a commit with its checksum.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Pin {
    pub name: String,
    pub revision: String,
    pub files: Vec<PinFile>,
    /// "manifest", "update" or "new_model".
    pub origin: String,
    pub recorded_at: String,
}

impl Pin {
    /// The manifest's own pin of a model.
    pub fn of(m: &ModelEntry) -> Pin {
        Pin { name: m.name.clone(), revision: m.revision().to_string(), files: m.files.clone(), origin: "manifest".into(), recorded_at: String::new() }
    }
}

/// One feature's model before and after a switch.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FeatureSwitch {
    pub feature: String,
    pub from: Option<String>,
    pub to: String,
    #[serde(serialize_with = "js::opt")]
    pub from_score: Option<f64>,
    #[serde(serialize_with = "js::num")]
    pub to_score: f64,
    pub from_bytes: Option<u64>,
    pub to_bytes: u64,
}

/// A newer version of a pinned model, or a new model from a watched family.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Candidate {
    pub key: String,
    /// "update" or "new_model".
    pub kind: String,
    pub name: String,
    pub label: String,
    pub role: String,
    pub family: String,
    pub repo: String,
    pub licence: String,
    pub pin: Pin,
    pub bytes: u64,
    #[serde(serialize_with = "js::num")]
    pub params: f64,
    #[serde(serialize_with = "js::num")]
    pub active_params: f64,
    pub min_tier: String,
    /// found, downloading, checking, gating, passed, switched, failed, stopped, held.
    pub status: String,
    pub why: String,
    pub found_at: String,
    pub updated_at: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub received: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub retries: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub gate: Option<BTreeMap<String, ModelResult>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub plan: Option<Vec<FeatureSwitch>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub needs_approval: Option<bool>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SwitchRecord {
    pub id: String,
    pub at: String,
    /// update, new_model, rollback, override.
    pub kind: String,
    pub model: String,
    pub from: Option<String>,
    pub to: String,
    pub features: Vec<FeatureSwitch>,
    pub reason: String,
    pub by: String,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Superseded {
    pub feature: String,
    pub model: String,
}

/// What a switch replaced, so one click puts it back (kept until the new one ran cleanly for 7 days).
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Rollback {
    pub switch_id: String,
    pub model: String,
    pub at: String,
    pub previous: Option<Pin>,
    pub previous_measured: Option<BTreeMap<String, ModelResult>>,
    pub superseded: Vec<Superseded>,
    pub errors: u32,
    pub last_error_at: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Measured {
    pub at: String,
    pub features: BTreeMap<String, ModelResult>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct SupersededBy {
    pub model: String,
    pub by: String,
    pub at: String,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct LastCheck {
    pub at: String,
    pub ok: bool,
    pub error: Option<String>,
    pub found: u64,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Failure {
    pub at: String,
    pub what: String,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Removed {
    pub by: String,
    pub at: String,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ManagerState {
    pub version: u8,
    pub active: BTreeMap<String, Pin>,
    pub extras: BTreeMap<String, ModelEntry>,
    pub measured: BTreeMap<String, Measured>,
    pub superseded: BTreeMap<String, Vec<SupersededBy>>,
    pub candidates: BTreeMap<String, Candidate>,
    pub rollbacks: BTreeMap<String, Rollback>,
    pub history: Vec<SwitchRecord>,
    pub last_check: Option<LastCheck>,
    pub last_used: BTreeMap<String, String>,
    pub failures: BTreeMap<String, Failure>,
    pub removed: BTreeMap<String, Removed>,
}

impl Default for ManagerState {
    fn default() -> Self {
        ManagerState {
            version: 1,
            active: BTreeMap::new(),
            extras: BTreeMap::new(),
            measured: BTreeMap::new(),
            superseded: BTreeMap::new(),
            candidates: BTreeMap::new(),
            rollbacks: BTreeMap::new(),
            history: Vec::new(),
            last_check: None,
            last_used: BTreeMap::new(),
            failures: BTreeMap::new(),
            removed: BTreeMap::new(),
        }
    }
}

/// Each entry of a map read on its own: a malformed one is dropped, never the whole state.
fn map_of<T: serde::de::DeserializeOwned>(v: Option<&Value>) -> BTreeMap<String, T> {
    match v {
        Some(Value::Object(o)) => o.iter().filter_map(|(k, x)| serde_json::from_value(x.clone()).ok().map(|t| (k.clone(), t))).collect(),
        _ => BTreeMap::new(),
    }
}

/// Reads a stored state, dropping anything malformed (a bad row never stops the app).
pub fn parse_state(raw: &Value) -> ManagerState {
    let parsed;
    let v = match raw {
        Value::String(s) => {
            parsed = serde_json::from_str::<Value>(s).unwrap_or(Value::Null);
            &parsed
        }
        other => other,
    };
    let Value::Object(o) = v else { return ManagerState::default() };
    if o.get("version").and_then(Value::as_u64) != Some(1) {
        return ManagerState::default();
    }
    let mut history: Vec<SwitchRecord> = match o.get("history") {
        Some(Value::Array(a)) => a.iter().filter_map(|x| serde_json::from_value(x.clone()).ok()).collect(),
        _ => Vec::new(),
    };
    if history.len() > 100 {
        history.drain(..history.len() - 100);
    }
    ManagerState {
        version: 1,
        active: map_of(o.get("active")),
        extras: map_of(o.get("extras")),
        measured: map_of(o.get("measured")),
        superseded: map_of(o.get("superseded")),
        candidates: map_of(o.get("candidates")),
        rollbacks: map_of(o.get("rollbacks")),
        history,
        last_check: o.get("lastCheck").and_then(|x| serde_json::from_value(x.clone()).ok()),
        last_used: map_of(o.get("lastUsed")),
        failures: map_of(o.get("failures")),
        removed: map_of(o.get("removed")),
    }
}

/// The team's model policy (platform setting `local_ai_models`, synced to every Mac).
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TeamModelPolicy {
    pub auto_update: bool,
    pub auto_download: bool,
    pub pause_on_metered: bool,
    pub pause_on_battery: bool,
    pub overrides: BTreeMap<String, String>,
}

impl Default for TeamModelPolicy {
    fn default() -> Self {
        TeamModelPolicy { auto_update: true, auto_download: true, pause_on_metered: true, pause_on_battery: true, overrides: BTreeMap::new() }
    }
}

/// parsePolicy: booleans that aren't booleans keep the default; overrides keep short names only.
pub fn parse_policy(raw: &Value) -> TeamModelPolicy {
    let d = TeamModelPolicy::default();
    let Value::Object(v) = raw else { return d };
    let b = |k: &str, def: bool| v.get(k).and_then(Value::as_bool).unwrap_or(def);
    let mut overrides = BTreeMap::new();
    if let Some(Value::Object(o)) = v.get("overrides") {
        for (f, m) in o {
            if let Some(m) = m.as_str().filter(|m| !m.is_empty()) {
                if f.encode_utf16().count() <= 60 {
                    overrides.insert(f.clone(), m.chars().take(80).collect());
                }
            }
        }
    }
    TeamModelPolicy { auto_update: b("autoUpdate", d.auto_update), auto_download: b("autoDownload", d.auto_download), pause_on_metered: b("pauseOnMetered", d.pause_on_metered), pause_on_battery: b("pauseOnBattery", d.pause_on_battery), overrides }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct ReportModel {
    pub name: String,
    pub version: String,
    pub status: String,
}

/// What each Mac reports to the team (synced climbos_team.device_models).
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DeviceModelReport {
    pub tier: String,
    pub mode: String,
    pub auto_update: bool,
    pub disk_used_mb: u64,
    pub disk_free_gb: Option<u64>,
    pub models: Vec<ReportModel>,
    /// In the order of the features (a map that keeps insertion order).
    pub features: serde_json::Map<String, Value>,
    pub last_check: Option<String>,
    pub switches: u64,
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn a_bad_row_never_stops_the_manager() {
        assert_eq!(parse_state(&Value::Null), ManagerState::default());
        assert_eq!(parse_state(&json!("not json")), ManagerState::default());
        assert_eq!(parse_state(&json!({ "version": 2 })), ManagerState::default());
        let s = parse_state(&json!({ "version": 1, "removed": { "qwen3-4b": { "by": "Ann", "at": "2026-12-01T00:00:00.000Z" }, "bad": 3 }, "failures": [] }));
        assert_eq!(s.removed.len(), 1);
        assert!(s.failures.is_empty());
        // Stored as text, as the engine did.
        let again = parse_state(&Value::String(serde_json::to_string(&s).unwrap()));
        assert_eq!(again, s);
    }

    #[test]
    fn the_policy_keeps_its_defaults_and_short_overrides() {
        assert_eq!(parse_policy(&Value::Null), TeamModelPolicy::default());
        let p = parse_policy(&json!({ "autoUpdate": false, "pauseOnBattery": "no", "overrides": { "plan_explain": "qwen3-4b", "x": "", "y": 3 } }));
        assert!(!p.auto_update && p.pause_on_battery);
        assert_eq!(p.overrides.len(), 1);
        assert_eq!(serde_json::to_value(&p).unwrap(), json!({ "autoUpdate": false, "autoDownload": true, "pauseOnMetered": true, "pauseOnBattery": true, "overrides": { "plan_explain": "qwen3-4b" } }));
    }
}
