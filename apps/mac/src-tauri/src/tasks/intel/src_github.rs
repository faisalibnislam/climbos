//! The `github` free source: packages/leads/src/github-org.ts (readGitHub, githubSignals, githubState, githubTech) and company-sources.ts runGitHubSource.
//! (intel2-G: not ported yet.)

use serde_json::Value;

use super::free_sources::{SiteInfo, SourceDeps, SourceRun};

pub async fn run(_site: &SiteInfo, _prev: Option<&Value>, _d: &SourceDeps<'_>) -> Result<SourceRun, String> {
    Err("This source isn't ported yet.".into())
}
