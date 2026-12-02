//! The `crtsh` free source: packages/leads/src/crtsh.ts (readCrtSh, crtShSignals, crtShState) and company-sources.ts runCrtShSource.
//! (intel2-C: not ported yet.)

use serde_json::Value;

use super::free_sources::{SiteInfo, SourceDeps, SourceRun};

pub async fn run(_site: &SiteInfo, _prev: Option<&Value>, _d: &SourceDeps<'_>) -> Result<SourceRun, String> {
    Err("This source isn't ported yet.".into())
}
