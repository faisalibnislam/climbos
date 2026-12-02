//! The `compliance` detector (packages/leads/src/intel-sources/compliance.ts readCompliance, complianceSignals,
//! competitorToolSignals; the worker's intel-sources.ts workspaceCompetitors).
//! (intel2-G: not ported yet.)

use serde_json::Value;

use super::intent_watch::{DetectResult, Target};
use super::watch_http::Sleep;
use crate::db::DbError;
use crate::tasks::db::{Db, Tx};
use crate::tasks::http::Http;

/// intel-sources.ts workspaceCompetitors: the workspace's competitors as `{domain, name}`.
pub async fn workspace_competitors(_q: &Tx, _ws: &str) -> Result<Vec<Value>, DbError> {
    Ok(Vec::new())
}

/// One company's compliance check: certifications on its site, and competitors' products in its stack.
pub async fn detect(_db: &Db, _http: &dyn Http, _t: &Target, _competitors: &[Value], _sleep: &Sleep, _now: f64) -> Result<DetectResult, String> {
    Err("This detector isn't ported yet.".into())
}
