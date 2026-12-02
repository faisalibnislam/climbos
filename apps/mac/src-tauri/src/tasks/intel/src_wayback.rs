//! The `wayback` free source: packages/leads/src/wayback.ts (readWayback, waybackSignals, waybackState) and company-sources.ts runWaybackSource.
//! (intel2-F: not ported yet.)

use serde_json::Value;

use super::free_sources::{SiteInfo, SourceDeps, SourceRun};

pub async fn run(_site: &SiteInfo, _prev: Option<&Value>, _d: &SourceDeps<'_>) -> Result<SourceRun, String> {
    Err("This source isn't ported yet.".into())
}
