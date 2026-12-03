//! This area's part of the in-memory workspace (packages/runs/src/testing*.ts).

use serde_json::{Map, Value};

use super::{FakeServices, FakeWorld};
use crate::tasks::runs::types::OnProgress;

/// fakeWorld()'s defaults for this area's keys (a seed's keys replace them).
pub fn defaults(_d: &mut Map<String, Value>) {}

/// What the scenario transcript shows of this area's world after the run.
pub fn snapshot(_w: &FakeWorld, _out: &mut Map<String, Value>) {}

pub fn call(_s: &FakeServices, area: &str, verb: &str, _args: Vec<Value>, _progress: Option<OnProgress>) -> Result<Value, String> {
    // native-runs-d: testing.ts `sender` until the leads fakes land (keep theirs on merge).
    if area == "sender" {
        return Ok(super::content::sender());
    }
    Err(crate::tasks::runs::services::unknown(area, verb))
}
