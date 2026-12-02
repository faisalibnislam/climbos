//! The `hn` free source: packages/leads/src/hackernews.ts (readHackerNews, hackerNewsSignals, hackerNewsState) and company-sources.ts runHackerNewsSource.
//! (intel2-C: not ported yet.)

use serde_json::Value;

use super::free_sources::{SiteInfo, SourceDeps, SourceRun};

pub async fn run(_site: &SiteInfo, _prev: Option<&Value>, _d: &SourceDeps<'_>) -> Result<SourceRun, String> {
    Err("This source isn't ported yet.".into())
}
