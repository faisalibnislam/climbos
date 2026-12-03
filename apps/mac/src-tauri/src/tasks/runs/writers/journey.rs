//! packages/runs/src/ai/journey-draft.ts: the feature call (prompt, model call and checks) for this writer.

use std::sync::Arc;

use serde_json::Value;

use crate::api::ai::data::TokenUsage;
use crate::api::ai::run::{Call, Outcome};

pub fn call(_input: Value) -> Call {
    Arc::new(|_model| Box::pin(async { Outcome::failed("call failed: not ported yet", TokenUsage::default()) }))
}
