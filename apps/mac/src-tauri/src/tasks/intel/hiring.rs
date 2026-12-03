//! Reading a company's job board (packages/leads/src/hiring.ts findHiringJobs, fetchJobs, feedUrl, the providers'
//! parsers, robotsAllowed). Board detection, the JobPosting reader and the summary are in ats_boards.rs and watch.rs.
//!
//! Each provider publishes a board's open roles through a public, unauthenticated feed meant for careers pages (JSON,
//! Personio's XML feed, Teamtailor's RSS feed, Workday's "cxs" search). For every provider but the first four the feed
//! host's robots.txt is read first (once a day per host) and obeyed. Rippling, JazzHR, Homerun and a company's own
//! careers page ("website") are read for their schema.org JobPosting data.

use std::collections::HashMap;
use std::sync::{Arc, Mutex, OnceLock};

use serde_json::{json, Value};
use tokio::sync::OnceCell;
use url::Url;

use super::ats_boards::{decode_entities, encode_uri_component, parse_job_postings_json_ld, plain_text, short};
use super::leads_http::{safe_fetch, Robots, RobotsTxt, SafeOpts};
use super::watch::{provider_label, summarise_jobs, AtsBoard, HiringSummary, Job};
use super::{cut, trim};
use crate::js_re;
use crate::tasks::http::Http;

/// Most roles read from a Lever board in one request (the count is a floor beyond this).
pub const LEVER_PAGE: usize = 250;
/// Most roles read from a SmartRecruiters board in one request.
pub const SMARTRECRUITERS_PAGE: usize = 100;
/// Most roles read from a Workday board in one request (Workday's own page size).
pub const WORKDAY_PAGE: usize = 20;
const MAX_API_BYTES: usize = 12_000_000;

/// Providers whose feeds are read only where robots.txt allows.
const ROBOTS_CHECKED: [&str; 12] = ["smartrecruiters", "recruitee", "personio", "teamtailor", "workday", "bamboohr", "breezy", "pinpoint", "rippling", "jazzhr", "homerun", "website"];

// ---------------------------------------------------------------- parsers (one per provider's public API)

fn arr(v: &Value) -> &[Value] {
    v.as_array().map(Vec::as_slice).unwrap_or(&[])
}

/// `str(v)` for a string that may be missing.
fn short_str(s: Option<&str>) -> Option<String> {
    s.and_then(|s| short(&Value::String(s.to_string())))
}

/// The post's own page, when it is an http(s) link.
fn with_url(v: &Value) -> Option<String> {
    let s = trim(v.as_str()?);
    js_re!(r"^https?://", i).is_match(s).then(|| cut(s, 500))
}

/// `[a, b, c].filter(Boolean).join(", ") || (remote ? "Remote" : null)`.
fn place(parts: Vec<Option<String>>, remote: bool) -> Option<String> {
    let joined = parts.into_iter().flatten().collect::<Vec<_>>().join(", ");
    if !joined.is_empty() {
        Some(joined)
    } else {
        remote.then(|| "Remote".to_string())
    }
}

fn is_true(v: &Value) -> bool {
    v == &Value::Bool(true)
}

/// Greenhouse: GET /v1/boards/{token}/jobs, plus /departments to name each job's department.
pub fn parse_greenhouse(jobs_body: &Value, departments_body: &Value) -> Vec<Job> {
    let mut dept_of: HashMap<u64, String> = HashMap::new();
    for d in arr(&departments_body["departments"]) {
        let Some(name) = short(&d["name"]) else { continue };
        for j in arr(&d["jobs"]) {
            if let Some(id) = j["id"].as_f64() {
                dept_of.entry(id.to_bits()).or_insert_with(|| name.clone());
            }
        }
    }
    arr(&jobs_body["jobs"])
        .iter()
        .filter_map(|r| {
            let title = short(&r["title"])?;
            let dept = r["id"].as_f64().and_then(|id| dept_of.get(&id.to_bits()).cloned()).filter(|d| d != "No Department");
            Some(Job { title, department: dept, location: short(&r["location"]["name"]), text: plain_text(&r["content"], 1500), url: with_url(&r["absolute_url"]) })
        })
        .collect()
}

/// Lever: GET /v0/postings/{site}?mode=json (an array of postings).
pub fn parse_lever(body: &Value) -> Vec<Job> {
    arr(body)
        .iter()
        .filter_map(|r| {
            let c = &r["categories"];
            let title = short(&r["text"])?;
            Some(Job { title, department: short(&c["department"]).or_else(|| short(&c["team"])), location: short(&c["location"]), text: plain_text(&r["descriptionPlain"], 1500), url: with_url(&r["hostedUrl"]) })
        })
        .collect()
}

/// Ashby: GET /posting-api/job-board/{name}. Unlisted postings are skipped.
pub fn parse_ashby(body: &Value) -> Vec<Job> {
    arr(&body["jobs"])
        .iter()
        .filter_map(|r| {
            if r["isListed"] == Value::Bool(false) {
                return None;
            }
            let title = short(&r["title"])?;
            Some(Job { title, department: short(&r["department"]).or_else(|| short(&r["team"])), location: short(&r["location"]), text: plain_text(&r["descriptionPlain"], 1500), url: with_url(&r["jobUrl"]) })
        })
        .collect()
}

/// Workable: GET /api/v1/widget/accounts/{subdomain}.
pub fn parse_workable(body: &Value) -> Vec<Job> {
    arr(&body["jobs"])
        .iter()
        .filter_map(|r| {
            let title = short(&r["title"])?;
            let location = place(vec![short(&r["city"]), short(&r["state"]), short(&r["country"])], is_true(&r["telecommuting"]));
            // `r.url ?? r.shortlink`
            let link = if r["url"].is_null() { &r["shortlink"] } else { &r["url"] };
            Some(Job { title, department: short(&r["department"]), location, text: None, url: with_url(link) })
        })
        .collect()
}

/// SmartRecruiters Posting API: GET /v1/companies/{id}/postings (content[], totalFound).
pub fn parse_smart_recruiters(body: &Value) -> (Vec<Job>, f64) {
    let jobs: Vec<Job> = arr(&body["content"])
        .iter()
        .filter_map(|r| {
            let title = short(&r["name"])?;
            let loc = &r["location"];
            let location = place(vec![short(&loc["city"]), short(&loc["region"]), short(&loc["country"]).map(|c| c.to_uppercase())], is_true(&loc["remote"]));
            Some(Job { title, department: short(&r["department"]["label"]).or_else(|| short(&r["function"]["label"])), location, text: None, url: None })
        })
        .collect();
    let total = body["totalFound"].as_f64().unwrap_or(jobs.len() as f64);
    (jobs, total)
}

/// Recruitee Careers Site API: GET https://{company}.recruitee.com/api/offers/ (offers[]).
pub fn parse_recruitee(body: &Value) -> Vec<Job> {
    arr(&body["offers"])
        .iter()
        .filter_map(|r| {
            if r.get("status").is_some_and(|s| s.as_str() != Some("published")) {
                return None;
            }
            let title = short(&r["title"]).or_else(|| short(&r["sharing_title"]))?;
            let location = short(&r["location"]).or_else(|| place(vec![short(&r["city"]), short(&r["country"])], is_true(&r["remote"])));
            Some(Job { title, department: short(&r["department"]), location, text: plain_text(&r["description"], 1500), url: with_url(&r["careers_url"]) })
        })
        .collect()
}

/// `<tag ...>(inner)</tag>`, case-insensitive (one compiled pattern per tag).
fn tag_re(tag: &str) -> &'static regex::Regex {
    static CACHE: OnceLock<Mutex<HashMap<String, &'static regex::Regex>>> = OnceLock::new();
    let mut cache = CACHE.get_or_init(Default::default).lock().unwrap_or_else(|e| e.into_inner());
    cache.entry(tag.to_string()).or_insert_with(|| Box::leak(Box::new(super::js_regex(&format!(r"<{tag}(?:\s[^>]*)?>([\s\S]*?)</{tag}>"), true))))
}

fn strip_cdata(s: &str) -> String {
    js_re!(r"<!\[CDATA\[([\s\S]*?)\]\]>").replace_all(s, "$1").into_owned()
}

/// The text inside the first <tag>...</tag> of an XML fragment (CDATA and entities decoded).
fn xml_text(xml: &str, tag: &str) -> Option<String> {
    let m = tag_re(tag).captures(xml)?;
    let v = super::squash(&decode_entities(&strip_cdata(&m[1])));
    let v = trim(&v);
    (!v.is_empty()).then(|| v.to_string())
}

fn xml_blocks(xml: &str, tag: &str) -> Vec<String> {
    tag_re(tag).captures_iter(xml).map(|m| m[1].to_string()).collect()
}

/// Personio's public XML feed: GET https://{company}.jobs.personio.de/xml (<position> elements).
pub fn parse_personio_xml(xml: &str) -> Vec<Job> {
    xml_blocks(xml, "position")
        .iter()
        .filter_map(|p| {
            let title = short_str(xml_text(p, "name").as_deref())?;
            let descriptions = xml_blocks(p, "value").iter().map(|v| plain_text(&Value::String(strip_cdata(v)), 800).unwrap_or_default()).collect::<Vec<_>>().join(" ");
            let text = (!trim(&descriptions).is_empty()).then(|| cut(&descriptions, 1500));
            Some(Job { title, department: short_str(xml_text(p, "department").as_deref()), location: short_str(xml_text(p, "office").as_deref()), text, url: None })
        })
        .collect()
}

/// Teamtailor's public jobs RSS feed: GET https://{company}.teamtailor.com/jobs.rss (<item> elements).
pub fn parse_teamtailor_rss(xml: &str) -> Vec<Job> {
    xml_blocks(xml, "item")
        .iter()
        .filter_map(|item| {
            let title = short_str(xml_text(item, "title").as_deref())?;
            let city = short_str(xml_text(item, "tt:city").as_deref()).or_else(|| short_str(xml_text(item, "tt:name").as_deref()));
            let remote = (xml_text(item, "remoteStatus").as_deref() == Some("fully")).then(|| "Remote".to_string());
            let text = xml_text(item, "description").and_then(|d| plain_text(&Value::String(d), 1500));
            let url = xml_text(item, "link").and_then(|l| with_url(&Value::String(l)));
            Some(Job { title, department: short_str(xml_text(item, "tt:department").as_deref()), location: city.or(remote), text, url })
        })
        .collect()
}

/// Workday's cxs search: POST .../wday/cxs/{tenant}/{site}/jobs -> { total, jobPostings[] }.
pub fn parse_workday(body: &Value) -> (Vec<Job>, f64) {
    let jobs: Vec<Job> = arr(&body["jobPostings"]).iter().filter_map(|r| Some(Job { title: short(&r["title"])?, department: None, location: short(&r["locationsText"]), text: None, url: None })).collect();
    let total = body["total"].as_f64().unwrap_or(jobs.len() as f64);
    (jobs, total)
}

/// BambooHR's careers list: GET https://{company}.bamboohr.com/careers/list -> { result[] }.
pub fn parse_bamboo_hr(body: &Value) -> Vec<Job> {
    arr(&body["result"])
        .iter()
        .filter_map(|r| {
            let title = short(&r["jobOpeningName"]).or_else(|| short(&r["title"]))?;
            let (loc, ats) = (&r["location"], &r["atsLocation"]);
            let location = place(vec![short(&loc["city"]).or_else(|| short(&ats["city"])), short(&loc["state"]).or_else(|| short(&ats["state"])), short(&ats["country"])], is_true(&r["isRemote"]));
            Some(Job { title, department: short(&r["departmentLabel"]), location, text: None, url: None })
        })
        .collect()
}

/// Breezy HR's public board feed: GET https://{company}.breezy.hr/json -> [ ... ].
pub fn parse_breezy(body: &Value) -> Vec<Job> {
    arr(body)
        .iter()
        .filter_map(|r| {
            let title = short(&r["name"])?;
            let loc = &r["location"];
            let location = short(&loc["name"]).or_else(|| place(vec![short(&loc["city"]), short(&loc["country"]["name"]).or_else(|| short(&loc["country"]))], is_true(&loc["is_remote"])));
            let department = if r["department"].is_string() { short(&r["department"]) } else { short(&r["department"]["name"]) };
            Some(Job { title, department, location, text: None, url: None })
        })
        .collect()
}

/// Pinpoint's postings feed: GET https://{company}.pinpointhq.com/postings.json -> { data[] }.
pub fn parse_pinpoint(body: &Value) -> Vec<Job> {
    arr(&body["data"])
        .iter()
        .filter_map(|r| {
            let title = short(&r["title"])?;
            let department = short(&r["department"]["name"]).or_else(|| short(&r["job"]["department"]["name"]));
            Some(Job { title, department, location: short(&r["location"]["name"]), text: plain_text(&r["description"], 1500), url: with_url(&r["url"]) })
        })
        .collect()
}

// ---------------------------------------------------------------- feed addresses

/// The feed URL climbOS reads for a board (None for a provider climbOS doesn't know).
pub fn feed_url(board: &AtsBoard) -> Option<String> {
    let t = encode_uri_component(&board.token);
    let raw = &board.token;
    Some(match board.provider.as_str() {
        "greenhouse" => format!("https://boards-api.greenhouse.io/v1/boards/{t}/jobs?content=true"),
        "lever" => format!("https://{}/v0/postings/{t}?mode=json&limit={LEVER_PAGE}", if board.region.as_deref() == Some("eu") { "api.eu.lever.co" } else { "api.lever.co" }),
        "ashby" => format!("https://api.ashbyhq.com/posting-api/job-board/{t}"),
        "workable" => format!("https://apply.workable.com/api/v1/widget/accounts/{t}"),
        "smartrecruiters" => format!("https://api.smartrecruiters.com/v1/companies/{t}/postings?limit={SMARTRECRUITERS_PAGE}"),
        "recruitee" => format!("https://{raw}.recruitee.com/api/offers/"),
        "personio" => format!("https://{raw}.jobs.personio.{}/xml", board.tld.as_deref().unwrap_or("de")),
        "teamtailor" => format!("https://{raw}.teamtailor.com/jobs.rss"),
        "workday" => {
            // `const [tenant, wd, site] = token.split("/")`: a missing part prints "undefined", as in JavaScript.
            let parts: Vec<&str> = raw.split('/').collect();
            let part = |i: usize| parts.get(i).copied().unwrap_or("undefined");
            format!("https://{}.{}.myworkdayjobs.com/wday/cxs/{}/{}/jobs", part(0), part(1), part(0), encode_uri_component(parts.get(2).copied().unwrap_or("")))
        }
        "bamboohr" => format!("https://{raw}.bamboohr.com/careers/list"),
        "breezy" => format!("https://{raw}.breezy.hr/json"),
        "pinpoint" => format!("https://{raw}.pinpointhq.com/postings.json"),
        "rippling" | "jazzhr" | "homerun" | "website" => board.url.clone(),
        _ => return None,
    })
}

// ---------------------------------------------------------------- robots.txt

type RobotsCell = Arc<OnceCell<Robots>>;

/// robots.txt answers per feed host, each read at most once a day (hiring.ts robotsCache).
#[derive(Default)]
pub struct RobotsCache {
    hosts: Mutex<HashMap<String, (f64, RobotsCell)>>,
}

impl RobotsCache {
    /// The process's cache.
    pub fn shared() -> &'static RobotsCache {
        static C: OnceLock<RobotsCache> = OnceLock::new();
        C.get_or_init(RobotsCache::default)
    }

    /// `robotsAllowed(url)`: robots.txt for the URL's host (unreadable, 5xx or a network error means not allowed; 4xx
    /// or an HTML page means no rules).
    pub async fn allowed(&self, http: &dyn Http, url: &str, timeout_ms: Option<u64>, now_ms: f64) -> bool {
        let Ok(u) = Url::parse(url) else { return false };
        let origin = u.origin().ascii_serialization();
        let cell = {
            let mut hosts = self.hosts.lock().unwrap_or_else(|e| e.into_inner());
            match hosts.get(&origin) {
                Some((at, cell)) if now_ms - at <= 86_400_000.0 => cell.clone(),
                _ => {
                    let cell: RobotsCell = Arc::new(OnceCell::new());
                    hosts.insert(origin.clone(), (now_ms, cell.clone()));
                    cell
                }
            }
        };
        let robots = cell
            .get_or_init(|| async {
                let robots_url = format!("{origin}/robots.txt");
                let o = SafeOpts { trusted: true, timeout_ms: timeout_ms.unwrap_or(10_000), max_bytes: 500_000, accept: Some("text/plain,*/*;q=0.5".into()), ..Default::default() };
                match safe_fetch(http, &robots_url, &o).await {
                    Ok(res) if (400..500).contains(&res.status) => Robots::AllowAll,
                    Ok(res) if res.status >= 500 => Robots::DisallowAll("down"),
                    // Some hosts answer robots.txt with an HTML page: no rules.
                    Ok(res) if js_re!(r"^\s*<").is_match(&res.body) => Robots::AllowAll,
                    Ok(res) => Robots::Rules(RobotsTxt::parse(&robots_url, &res.body)),
                    Err(_) => Robots::DisallowAll("down"),
                }
            })
            .await;
        robots.is_allowed(url)
    }
}

// ---------------------------------------------------------------- fetching

/// How the boards are read (hiring.ts HiringOptions).
pub struct HiringOpts<'a> {
    pub timeout_ms: Option<u64>,
    /// The clock (milliseconds); None reads the system clock.
    pub now_ms: Option<f64>,
    pub robots: &'a RobotsCache,
}

impl Default for HiringOpts<'static> {
    fn default() -> Self {
        HiringOpts { timeout_ms: None, now_ms: None, robots: RobotsCache::shared() }
    }
}

impl HiringOpts<'_> {
    fn now(&self) -> f64 {
        self.now_ms.unwrap_or_else(super::now_ms)
    }
}

/// The roles read, whether the board has more than were read, and its own total when it says.
#[derive(Debug, Clone, PartialEq)]
pub struct BoardJobs {
    pub jobs: Vec<Job>,
    pub more: bool,
    pub total: Option<f64>,
}

fn api_opts(o: &HiringOpts, accept: &str) -> SafeOpts {
    SafeOpts { trusted: true, timeout_ms: o.timeout_ms.unwrap_or(15_000), max_bytes: MAX_API_BYTES, accept: Some(accept.into()), ..Default::default() }
}

async fn get_text(http: &dyn Http, url: &str, o: &HiringOpts<'_>, accept: &str) -> Result<(u16, String), String> {
    let res = safe_fetch(http, url, &api_opts(o, accept)).await.map_err(|e| e.message().to_string())?;
    Ok((res.status, if res.status == 200 { res.body } else { String::new() }))
}

async fn get_json(http: &dyn Http, url: &str, o: &HiringOpts<'_>) -> Result<(u16, Value), String> {
    let (status, body) = get_text(http, url, o, "application/json").await?;
    if status != 200 {
        return Ok((status, Value::Null));
    }
    serde_json::from_str(&body).map(|v| (200, v)).map_err(|_| format!("The {} job board couldn't be read (too large or not JSON).", Url::parse(url).ok().and_then(|u| u.host_str().map(str::to_string)).unwrap_or_default()))
}

fn plain(jobs: Vec<Job>, more: bool) -> Option<BoardJobs> {
    Some(BoardJobs { jobs, more, total: None })
}

/// Reads one board's open roles. None when the board doesn't exist (any more) or its robots.txt says no; an error
/// for any other answer that isn't the roles.
pub async fn fetch_jobs(http: &dyn Http, board: &AtsBoard, o: &HiringOpts<'_>) -> Result<Option<BoardJobs>, String> {
    let Some(url) = feed_url(board) else { return Ok(None) };
    let p = board.provider.as_str();
    if ROBOTS_CHECKED.contains(&p) && !o.robots.allowed(http, &url, o.timeout_ms, o.now()).await {
        return Ok(None);
    }
    // A board that doesn't exist (any more) is None; any other answer is an error.
    let missing = |status: u16| -> Result<Option<BoardJobs>, String> {
        if status == 404 || status == 410 {
            Ok(None)
        } else {
            Err(format!("The {} job board answered {status}.", provider_label(p)))
        }
    };
    match p {
        "greenhouse" => {
            let (status, jobs) = get_json(http, &url, o).await?;
            if status != 200 {
                return missing(status);
            }
            let departments = get_json(http, &format!("https://boards-api.greenhouse.io/v1/boards/{}/departments", encode_uri_component(&board.token)), o).await.map(|(_, b)| b).unwrap_or(Value::Null);
            Ok(plain(parse_greenhouse(&jobs, &departments), false))
        }
        "lever" => {
            let (status, body) = get_json(http, &url, o).await?;
            if status != 200 {
                return missing(status);
            }
            let jobs = parse_lever(&body);
            let more = jobs.len() >= LEVER_PAGE;
            Ok(plain(jobs, more))
        }
        "ashby" | "workable" | "recruitee" | "bamboohr" | "breezy" | "pinpoint" => {
            let (status, body) = get_json(http, &url, o).await?;
            if status != 200 {
                return missing(status);
            }
            let jobs = match p {
                "ashby" => parse_ashby(&body),
                "workable" => parse_workable(&body),
                "recruitee" => parse_recruitee(&body),
                "bamboohr" => parse_bamboo_hr(&body),
                "breezy" => parse_breezy(&body),
                _ => parse_pinpoint(&body),
            };
            Ok(plain(jobs, false))
        }
        "smartrecruiters" => {
            let (status, body) = get_json(http, &url, o).await?;
            if status != 200 {
                return missing(status);
            }
            let (jobs, total) = parse_smart_recruiters(&body);
            // SmartRecruiters answers 200 with no roles for an unknown company: no board.
            if total == 0.0 && jobs.is_empty() {
                return Ok(None);
            }
            let more = total > jobs.len() as f64;
            Ok(plain(jobs, more))
        }
        "personio" => {
            let (status, body) = get_text(http, &url, o, "application/xml,text/xml").await?;
            if status != 200 {
                return missing(status);
            }
            if !js_re!(r"<workzag-jobs[\s>]", i).is_match(&body) {
                return Ok(None);
            }
            Ok(plain(parse_personio_xml(&body), false))
        }
        "teamtailor" => {
            let (status, body) = get_text(http, &url, o, "application/rss+xml,application/xml,text/xml").await?;
            if status != 200 {
                return missing(status);
            }
            if !js_re!(r"<rss[\s>]", i).is_match(&body) {
                return Ok(None);
            }
            Ok(plain(parse_teamtailor_rss(&body), false))
        }
        "workday" => {
            let mut so = api_opts(o, "application/json");
            so.method = "POST".into();
            so.body = Some(json!({ "appliedFacets": {}, "limit": WORKDAY_PAGE, "offset": 0, "searchText": "" }).to_string());
            so.content_type = Some("application/json".into());
            let res = safe_fetch(http, &url, &so).await.map_err(|e| e.message().to_string())?;
            if res.status != 200 {
                return missing(if res.status == 422 || res.status == 400 { 404 } else { res.status });
            }
            let body: Value = serde_json::from_str(&res.body).map_err(|_| "The Workday job board couldn't be read (not JSON).".to_string())?;
            let (jobs, total) = parse_workday(&body);
            let more = total > jobs.len() as f64;
            Ok(Some(BoardJobs { jobs, more, total: Some(total) }))
        }
        _ => {
            // rippling, jazzhr, homerun, website: the page's JobPosting data.
            let (status, body) = get_text(http, &url, o, "text/html,application/xhtml+xml").await?;
            if status != 200 {
                return missing(status);
            }
            // A page without JobPosting data says nothing about how many roles are open.
            Ok(parse_job_postings_json_ld(&body, o.now()).map(|jobs| BoardJobs { jobs, more: false, total: None }))
        }
    }
}

/// hiring.ts findHiringJobs: the first board that answers (at most two are tried), its summary and roles; None when
/// none did. A board that is gone or refused by robots.txt falls through to the next; any other failure is the
/// whole read's error (the watch then keeps last week's summary).
pub async fn find_hiring_jobs(http: &dyn Http, boards: &[AtsBoard]) -> Result<Option<(HiringSummary, Vec<Job>)>, String> {
    find_hiring_jobs_with(http, boards, &HiringOpts::default()).await
}

/// [`find_hiring_jobs`] with its options (a clock, a timeout, a robots.txt cache).
pub async fn find_hiring_jobs_with(http: &dyn Http, boards: &[AtsBoard], o: &HiringOpts<'_>) -> Result<Option<(HiringSummary, Vec<Job>)>, String> {
    let at = crate::tasks::js::iso(o.now());
    for b in boards.iter().take(2) {
        if let Some(r) = fetch_jobs(http, b, o).await? {
            return Ok(Some((summarise_jobs(&r.jobs, b, &at, r.more, r.total), r.jobs)));
        }
    }
    Ok(None)
}

#[cfg(test)]
mod tests;
