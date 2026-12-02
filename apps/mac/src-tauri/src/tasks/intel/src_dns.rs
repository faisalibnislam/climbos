//! The `dns` free source: packages/leads/src/dns-tools.ts (readDnsTools, dnsToolSignals) and company-sources.ts runDnsSource.
//! (intel2-C: not ported yet.)

use serde_json::Value;

use super::free_sources::{SiteInfo, SourceDeps, SourceRun};

pub async fn run(_site: &SiteInfo, _prev: Option<&Value>, _d: &SourceDeps<'_>) -> Result<SourceRun, String> {
    Err("This source isn't ported yet.".into())
}
