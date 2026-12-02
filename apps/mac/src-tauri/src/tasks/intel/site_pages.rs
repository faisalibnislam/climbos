//! The weekly watch's site reader (packages/leads/src/company-sources.ts readSitePages, website.ts
//! watchPagesFromLinks/isHtml, intel-sources/leadership.ts teamExecs/teamChanges) and the `team_page` detector.
//! (intel2-F: not ported yet.)

use super::free_sources::SiteInfo;
use super::intent_watch::{DetectResult, Target};
use super::watch_http::Sleep;
use crate::tasks::db::Db;
use crate::tasks::http::Http;

/// company-sources.ts readSitePages: the home page, the team, about, careers and pricing pages it links, its feed
/// links, the team page's people and executives, within robots.txt; cached a week (`site:v3:<domain>`).
pub async fn read_site_pages(_http: &dyn Http, _db: Option<&Db>, _website: &str, _sleep: &Sleep) -> Result<SiteInfo, String> {
    Err("The site reader isn't ported yet.".into())
}

/// intent-watch.ts `team_page`: executives on the team page against last week's (teamChanges).
pub async fn team_page(_http: &dyn Http, _db: Option<&Db>, _t: &Target, _sleep: &Sleep, _now: f64) -> Result<DetectResult, String> {
    Err("This detector isn't ported yet.".into())
}
