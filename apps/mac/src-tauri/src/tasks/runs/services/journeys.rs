//! The database side of this area's RunServices (apps/worker/src/playbook-services*.ts, playbook-site.ts).

use serde_json::Value;

use super::DbServices;
use crate::tasks::runs::types::OnProgress;

pub async fn call(_s: &DbServices, area: &str, verb: &str, _args: Vec<Value>, _progress: Option<OnProgress>) -> Result<Value, String> {
    Err(super::unknown(area, verb))
}
