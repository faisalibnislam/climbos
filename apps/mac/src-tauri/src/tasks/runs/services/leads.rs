//! The database side of this area's RunServices (apps/worker/src/playbook-services*.ts, playbook-site.ts).

use serde_json::Value;

use super::DbServices;
use crate::tasks::runs::types::OnProgress;

pub async fn call(_s: &DbServices, area: &str, verb: &str, _args: Vec<Value>, _progress: Option<OnProgress>) -> Result<Value, String> {
    Err(super::unknown(area, verb))
}

/// bulk-enrich.ts BULK_DOMAIN_GAP_MS: the pause between two requests to one domain.
pub const ENRICH_GAP_MS: u64 = 5_000;
/// bulk-enrich.ts BULK_CONCURRENCY.
pub const ENRICH_CONCURRENCY: usize = 3;
