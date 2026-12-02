//! directory-clean/thresholds.ts: when a suggestion applies on its own and when it waits for review, per field and
//! method, set from the labelled quality set's tuning half (the gate of 2026-12-01). Below `review` a suggestion isn't
//! shown at all; a method with no auto threshold never applies on its own.

use super::junk::JunkReason;
use super::Field;

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Thresholds {
    pub auto: Option<f64>,
    pub review: f64,
}

const fn t(auto: Option<f64>, review: f64) -> Option<Thresholds> {
    Some(Thresholds { auto, review })
}

/// THRESHOLDS[field][method].
pub fn thresholds(field: Field, method: &str) -> Option<Thresholds> {
    match (field, method) {
        // Rules 97.4% precise on the tuning half; e5 never reached 70% (review only, from 0.94); Qwen review only.
        (Field::Title, "rule") => t(Some(0.8), 0.7),
        (Field::Title, "e5") => t(None, 0.94),
        (Field::Title, "qwen") => t(None, 0.0),
        (Field::Industry, "rule") => t(Some(0.7), 0.7),
        (Field::Industry, "e5") => t(None, 0.86),
        (Field::Industry, "qwen") => t(None, 0.0),
        (Field::Place, "rule") => t(Some(0.7), 0.6),
        (Field::Place, "gliner") => t(None, 0.5),
        (Field::Place, "qwen") => t(None, 0.0),
        // Rules: 100% from 0.87 on both halves. e5 on pairs the rules couldn't call: not used.
        (Field::Company, "rule") => t(Some(0.87), 0.7),
        _ => None,
    }
}

/// THRESHOLDS.company.e5: off since the gate (e5 judged name pairs worse than chance).
pub const COMPANY_E5: bool = false;

/// Junk rules: at or above `auto` a row is flagged on its own, else it waits for review.
pub fn junk_thresholds(reason: JunkReason) -> Thresholds {
    let (auto, review) = match reason {
        JunkReason::RoleOnly => (Some(0.9), 0.0),
        JunkReason::RoleNamed => (Some(0.7), 0.0),
        JunkReason::TestName => (Some(0.85), 0.0),
        JunkReason::Digits => (Some(0.85), 0.0),
        JunkReason::NoLetters => (Some(0.95), 0.0),
        JunkReason::Repeated => (Some(0.9), 0.0),
        JunkReason::NoVowels => (None, 0.0),
        // The duplicate-matching junk-name rule (a placeholder name): review only.
        JunkReason::JunkName => (None, 0.0),
    };
    Thresholds { auto, review }
}

/// GLiNER letting go of a name the junk rules flagged: off (all three it let go on the labelled set were junk).
pub const JUNK_GLINER_RESCUE: bool = false;

/// "auto", "review" or "none".
pub fn status_for(field: Field, method: &str, confidence: f64) -> &'static str {
    let Some(th) = thresholds(field, method) else { return "none" };
    if th.auto.is_some_and(|a| confidence >= a) {
        return "auto";
    }
    if confidence >= th.review {
        "review"
    } else {
        "none"
    }
}

pub fn junk_status(reason: JunkReason, confidence: f64) -> &'static str {
    let th = junk_thresholds(reason);
    if th.auto.is_some_and(|a| confidence >= a) {
        return "auto";
    }
    if confidence >= th.review {
        "review"
    } else {
        "none"
    }
}
