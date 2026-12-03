//! The weekly watch's site reader (packages/leads/src/company-sources.ts readSitePages) and the `team_page` detector
//! (apps/worker/src/tasks/intent-watch.ts, with intel-sources/leadership.ts teamExecs/teamChanges in leadership.rs).
//! The site's answer is cached a week in the worker cache under the TypeScript's key and JSON shape
//! (`site:v3:<domain>`), so the feeds, archive, GitHub and team page detectors read the site once between them, in
//! either runtime.

pub mod leadership;

use serde_json::{json, Value};
use url::Url;

use super::extract::{extract_page, github_links_in, is_html, watch_pages_from_links};
use super::free_sources::{bare_domain, cached_lookup, SiteInfo, WatchedPages, DAY_MS};
use super::intent_watch::{DetectResult, Target};
use super::leads_http::{load_robots, normalise_start, safe_fetch, same_site, FetchError, Robots, SafeOpts};
use super::watch_http::Sleep;
use super::{cut, strings};
use crate::tasks::db::Db;
use crate::tasks::http::Http;
use crate::tasks::js::iso;
use leadership::{team_changes, team_execs, TeamExec, TeamState};

/// Common feed paths robots.txt is asked about (remembered so the cached answer can still say no).
const FEED_PATHS: [&str; 5] = ["/feed", "/rss.xml", "/feed.xml", "/blog/feed", "/atom.xml"];
const TIMEOUT_MS: u64 = 10_000;

fn empty() -> Value {
    json!({ "homeUrl": null, "homeHtml": null, "feeds": [], "pages": {}, "teamPeopleNow": null, "teamExecs": null, "disallowed": [], "github": [] })
}

async fn robots_of(http: &dyn Http, origin: &str) -> Result<Robots, String> {
    load_robots(http, origin, TIMEOUT_MS).await.map_err(|e| e.message().to_string())
}

/// What readSitePages caches: the home page (its head), the pages it links, the team page's people and executives.
async fn read_site(http: &dyn Http, website: &str, domain: &str, sleep: &Sleep) -> Result<Value, String> {
    let start = Url::parse(&normalise_start(website)).map_err(|_| "Invalid URL".to_string())?;
    let start_origin = start.origin().ascii_serialization();
    let mut robots = robots_of(http, &start_origin).await?;
    if !robots.is_allowed(start.as_str()) {
        return Ok(empty());
    }
    let o = SafeOpts { timeout_ms: TIMEOUT_MS, max_bytes: 1_500_000, ..Default::default() };
    let home = match safe_fetch(http, start.as_str(), &o).await {
        Ok(h) => h,
        Err(FetchError::Blocked(m)) => return Err(m),
        Err(FetchError::Failed(_)) => return Ok(empty()),
    };
    let Ok(home_url) = Url::parse(&home.url) else { return Ok(empty()) };
    if !same_site(&home_url, &start) || home.status >= 400 || !is_html(&home.headers, &home.body) {
        return Ok(empty());
    }
    let home_origin = home_url.origin().ascii_serialization();
    if home_origin != start_origin {
        robots = robots_of(http, &home_origin).await?;
    }
    let page = extract_page(&home.body, home_url.as_str(), None);
    let w = watch_pages_from_links(&page.links, &home_url);
    let mut team_people_now: Option<usize> = None;
    let mut execs: Option<Vec<TeamExec>> = None;
    if let Some(team) = w.team.as_deref().filter(|t| robots.is_allowed(t)) {
        sleep(robots.crawl_delay_ms().max(1_000.0) as u64).await;
        // The team page didn't answer: no growth comparison this time.
        if let Ok(t) = safe_fetch(http, team, &o).await {
            if t.status < 400 && is_html(&t.headers, &t.body) {
                let people = extract_page(&t.body, &t.url, None).people;
                team_people_now = Some(people.len());
                let named: Vec<(String, Option<String>)> = people.into_iter().map(|p| (p.name, p.role)).collect();
                execs = Some(team_execs(&named, domain));
            }
        }
    }
    let disallowed: Vec<&str> = FEED_PATHS.iter().copied().filter(|p| !robots.is_allowed(&format!("{home_origin}{p}"))).collect();
    Ok(json!({
        "homeUrl": home_url.as_str(),
        // Only the head of the home page is kept: enough for its feed links.
        "homeHtml": cut(&home.body, 20_000),
        "feeds": super::src_feeds::feed_links_from_html(&home.body, home_url.as_str()),
        "pages": w.to_json(),
        "teamPeopleNow": team_people_now,
        "teamExecs": execs.map(|e| e.iter().map(TeamExec::to_json).collect::<Vec<_>>()),
        "disallowed": disallowed,
        "github": github_links_in(&page.links),
    }))
}

/// readSitePages' answer (the cached JSON) as SiteInfo.
pub fn site_info_from_cache(domain: &str, v: &Value) -> SiteInfo {
    let page = |k: &str| v["pages"][k].as_str().filter(|s| !s.is_empty()).map(str::to_string);
    SiteInfo {
        domain: domain.into(),
        home_url: v["homeUrl"].as_str().map(str::to_string),
        home_html: v["homeHtml"].as_str().map(str::to_string),
        feeds: strings(&v["feeds"]),
        pages: WatchedPages { pricing: page("pricing"), careers: page("careers"), team: page("team"), about: page("about") },
        team_people_now: v["teamPeopleNow"].as_f64(),
        team_execs: v["teamExecs"].as_array().cloned(),
        disallowed: strings(&v["disallowed"]),
        robots_known: true,
        github_links: strings(&v["github"]),
        company: Default::default(),
    }
}

/// company-sources.ts readSitePages: the home page, the team, about, careers and pricing pages it links, its feed
/// links, the team page's people and executives, within robots.txt; cached a week (`site:v3:<domain>`). An address
/// climbOS never reads is an error; a site that doesn't answer is an empty reading (cached too).
pub async fn read_site_pages(http: &dyn Http, db: Option<&Db>, website: &str, sleep: &Sleep) -> Result<SiteInfo, String> {
    let Some(domain) = bare_domain(website) else { return Err("No website to read.".into()) };
    // v3: the team page's executives too (hashed names and roles).
    let (value, _) = cached_lookup(db, &format!("site:v3:{domain}"), 7.0 * DAY_MS, || read_site(http, website, &domain, sleep), None).await?;
    Ok(site_info_from_cache(&domain, &value))
}

/// intent-watch.ts `team_page`: executives on the team page against last week's (teamChanges). The caller paces.
pub async fn team_page(http: &dyn Http, db: Option<&Db>, t: &Target, sleep: &Sleep, now: f64) -> Result<DetectResult, String> {
    let site = read_site_pages(http, db, t.website.as_deref().unwrap_or_default(), sleep).await?;
    // The team page wasn't found or read this time: nothing to compare, the last state stays.
    let Some(execs) = site.team_execs else { return Ok(DetectResult { state: Some(t.state.clone()), ..Default::default() }) };
    let execs: Vec<TeamExec> = execs.iter().map(TeamExec::from_json).collect();
    let prev = TeamState::from_json(&t.state);
    let (signals, state) = team_changes(prev.as_ref(), &execs, &iso(now), site.pages.team.as_deref(), site.team_people_now.unwrap_or(0.0));
    Ok(DetectResult { signals, state: Some(state.to_json()), ..Default::default() })
}

#[cfg(test)]
mod tests;
