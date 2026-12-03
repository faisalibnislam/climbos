//! The job board a company's site links, read for its open roles (packages/leads/src/hiring.ts fetchJobs and
//! findHiring): each ATS's public feed (Greenhouse, Lever, Ashby, Workable, SmartRecruiters, Recruitee, Personio,
//! Teamtailor, Workday, BambooHR, Breezy, Pinpoint) or the page's schema.org JobPosting data, within robots.txt
//! where the provider hosts the company's own subdomain. Detection and summaries are the watch's (intel/ats_boards.rs,
//! intel/watch.rs).

use std::collections::HashMap;
use std::sync::{Mutex, OnceLock};

use serde_json::{json, Value};

use super::common::component;
use super::SourceCtx;
use crate::tasks::intel::ats_boards::{parse_job_postings_json_ld, plain_text};
use crate::tasks::intel::js_regex;
use crate::tasks::intel::leads_http::Robots;
use crate::tasks::intel::sources::{safe_fetch, SafeOpts};
use crate::tasks::intel::watch::{provider_label, summarise_jobs, AtsBoard, Job};

pub const LEVER_PAGE: usize = 250;
pub const SMARTRECRUITERS_PAGE: usize = 100;
pub const WORKDAY_PAGE: usize = 20;
const MAX_API_BYTES: usize = 12_000_000;

fn s(v: &Value) -> Option<String> {
    let t = v.as_str()?;
    let t = crate::tasks::intel::trim(t);
    if t.is_empty() {
        return None;
    }
    Some(crate::tasks::intel::cut(&js_regex(r"\s+", false).replace_all(t, " "), 120))
}

fn arr(v: &Value) -> Vec<Value> {
    v.as_array().cloned().unwrap_or_default()
}

fn url_of(v: &Value) -> Option<String> {
    let t = v.as_str()?.trim();
    js_regex(r"^https?://", true).is_match(t).then(|| crate::tasks::intel::cut(t, 500))
}

fn job(title: String, department: Option<String>, location: Option<String>, text: Option<String>, url: Option<String>) -> Job {
    Job { title, department, location, text, url }
}

/// `decodeEntities(s)`.
pub fn decode_entities(x: &str) -> String {
    js_regex(r"&(#x[0-9a-f]+|#\d+|[a-z]+);", true)
        .replace_all(x, |c: &regex::Captures| {
            let e = &c[1];
            if let Some(rest) = e.strip_prefix('#') {
                let code = if rest.starts_with(['x', 'X']) { u32::from_str_radix(&rest[1..], 16).ok() } else { rest.parse::<u32>().ok() };
                return code.filter(|c| *c > 0 && *c < 0x110000).and_then(char::from_u32).map(|ch| ch.to_string()).unwrap_or_else(|| c[0].to_string());
            }
            match e.to_lowercase().as_str() {
                "amp" => "&".into(),
                "lt" => "<".into(),
                "gt" => ">".into(),
                "quot" => "\"".into(),
                "apos" => "'".into(),
                "nbsp" => "\u{a0}".into(),
                _ => c[0].to_string(),
            }
        })
        .into_owned()
}

fn join_place(parts: &[Option<String>]) -> Option<String> {
    let p: Vec<&str> = parts.iter().flatten().map(String::as_str).filter(|x| !x.is_empty()).collect();
    (!p.is_empty()).then(|| p.join(", "))
}

pub fn parse_greenhouse(jobs_body: &Value, departments: &Value) -> Vec<Job> {
    let mut dept_of: HashMap<String, String> = HashMap::new();
    for d in arr(&departments["departments"]) {
        let Some(name) = s(&d["name"]) else { continue };
        for j in arr(&d["jobs"]) {
            if j["id"].is_number() {
                dept_of.entry(j["id"].to_string()).or_insert(name.clone());
            }
        }
    }
    arr(&jobs_body["jobs"])
        .iter()
        .filter_map(|r| {
            let title = s(&r["title"])?;
            let dept = r["id"].is_number().then(|| dept_of.get(&r["id"].to_string()).cloned()).flatten().filter(|d| d != "No Department");
            Some(job(title, dept, s(&r["location"]["name"]), plain_text(&r["content"], 1500), url_of(&r["absolute_url"])))
        })
        .collect()
}

pub fn parse_lever(body: &Value) -> Vec<Job> {
    arr(body).iter().filter_map(|r| Some(job(s(&r["text"])?, s(&r["categories"]["department"]).or_else(|| s(&r["categories"]["team"])), s(&r["categories"]["location"]), plain_text(&r["descriptionPlain"], 1500), url_of(&r["hostedUrl"])))).collect()
}

pub fn parse_ashby(body: &Value) -> Vec<Job> {
    arr(&body["jobs"]).iter().filter(|r| r["isListed"] != json!(false)).filter_map(|r| Some(job(s(&r["title"])?, s(&r["department"]).or_else(|| s(&r["team"])), s(&r["location"]), plain_text(&r["descriptionPlain"], 1500), url_of(&r["jobUrl"])))).collect()
}

pub fn parse_workable(body: &Value) -> Vec<Job> {
    arr(&body["jobs"])
        .iter()
        .filter_map(|r| {
            let place = join_place(&[s(&r["city"]), s(&r["state"]), s(&r["country"])]).or_else(|| (r["telecommuting"] == json!(true)).then(|| "Remote".to_string()));
            let u = if r["url"].is_null() { &r["shortlink"] } else { &r["url"] };
            Some(job(s(&r["title"])?, s(&r["department"]), place, None, url_of(u)))
        })
        .collect()
}

pub fn parse_smart_recruiters(body: &Value) -> (Vec<Job>, f64) {
    let jobs: Vec<Job> = arr(&body["content"])
        .iter()
        .filter_map(|r| {
            let loc = &r["location"];
            let place = join_place(&[s(&loc["city"]), s(&loc["region"]), s(&loc["country"]).map(|c| c.to_uppercase())]).or_else(|| (loc["remote"] == json!(true)).then(|| "Remote".to_string()));
            Some(job(s(&r["name"])?, s(&r["department"]["label"]).or_else(|| s(&r["function"]["label"])), place, None, None))
        })
        .collect();
    let total = body["totalFound"].as_f64().unwrap_or(jobs.len() as f64);
    (jobs, total)
}

pub fn parse_recruitee(body: &Value) -> Vec<Job> {
    arr(&body["offers"])
        .iter()
        .filter(|r| r.get("status").is_none() || r["status"] == "published")
        .filter_map(|r| {
            let title = s(&r["title"]).or_else(|| s(&r["sharing_title"]))?;
            let place = s(&r["location"]).or_else(|| join_place(&[s(&r["city"]), s(&r["country"])]).or_else(|| (r["remote"] == json!(true)).then(|| "Remote".to_string())));
            Some(job(title, s(&r["department"]), place, plain_text(&r["description"], 1500), url_of(&r["careers_url"])))
        })
        .collect()
}

fn xml_text(xml: &str, tag: &str) -> Option<String> {
    let re = js_regex(&format!(r"<{}(?:\s[^>]*)?>([\s\S]*?)</{}>", regex::escape(tag), regex::escape(tag)), true);
    let m = re.captures(xml)?;
    let inner = js_regex(r"<!\[CDATA\[([\s\S]*?)\]\]>", false).replace_all(&m[1], "$1");
    let v = crate::tasks::intel::trim(&js_regex(r"\s+", false).replace_all(&decode_entities(&inner), " ")).to_string();
    (!v.is_empty()).then_some(v)
}

fn xml_blocks(xml: &str, tag: &str) -> Vec<String> {
    js_regex(&format!(r"<{}(?:\s[^>]*)?>([\s\S]*?)</{}>", regex::escape(tag), regex::escape(tag)), true).captures_iter(xml).map(|c| c[1].to_string()).collect()
}

fn sv(x: Option<String>) -> Option<String> {
    s(&json!(x))
}

pub fn parse_personio_xml(xml: &str) -> Vec<Job> {
    xml_blocks(xml, "position")
        .iter()
        .filter_map(|p| {
            let title = sv(xml_text(p, "name"))?;
            let descriptions: Vec<String> = xml_blocks(p, "value").iter().map(|v| plain_text(&json!(js_regex(r"<!\[CDATA\[([\s\S]*?)\]\]>", false).replace_all(v, "$1")), 800).unwrap_or_default()).collect();
            let d = descriptions.join(" ");
            let text = (!crate::tasks::intel::trim(&d).is_empty()).then(|| crate::tasks::intel::cut(&d, 1500));
            Some(job(title, sv(xml_text(p, "department")), sv(xml_text(p, "office")), text, None))
        })
        .collect()
}

pub fn parse_teamtailor_rss(xml: &str) -> Vec<Job> {
    xml_blocks(xml, "item")
        .iter()
        .filter_map(|item| {
            let title = sv(xml_text(item, "title"))?;
            let city = sv(xml_text(item, "tt:city")).or_else(|| sv(xml_text(item, "tt:name")));
            let remote = (xml_text(item, "remoteStatus").as_deref() == Some("fully")).then(|| "Remote".to_string());
            let text = plain_text(&json!(xml_text(item, "description")), 1500);
            Some(job(title, sv(xml_text(item, "tt:department")), city.or(remote), text, url_of(&json!(xml_text(item, "link")))))
        })
        .collect()
}

pub fn parse_workday(body: &Value) -> (Vec<Job>, f64) {
    let jobs: Vec<Job> = arr(&body["jobPostings"]).iter().filter_map(|r| Some(job(s(&r["title"])?, None, s(&r["locationsText"]), None, None))).collect();
    let total = body["total"].as_f64().unwrap_or(jobs.len() as f64);
    (jobs, total)
}

pub fn parse_bamboo_hr(body: &Value) -> Vec<Job> {
    arr(&body["result"])
        .iter()
        .filter_map(|r| {
            let title = s(&r["jobOpeningName"]).or_else(|| s(&r["title"]))?;
            let (loc, ats) = (&r["location"], &r["atsLocation"]);
            let place = join_place(&[s(&loc["city"]).or_else(|| s(&ats["city"])), s(&loc["state"]).or_else(|| s(&ats["state"])), s(&ats["country"])]).or_else(|| (r["isRemote"] == json!(true)).then(|| "Remote".to_string()));
            Some(job(title, s(&r["departmentLabel"]), place, None, None))
        })
        .collect()
}

pub fn parse_breezy(body: &Value) -> Vec<Job> {
    arr(body)
        .iter()
        .filter_map(|r| {
            let title = s(&r["name"])?;
            let loc = &r["location"];
            let place = s(&loc["name"]).or_else(|| join_place(&[s(&loc["city"]), s(&loc["country"]["name"]).or_else(|| s(&loc["country"]))]).or_else(|| (loc["is_remote"] == json!(true)).then(|| "Remote".to_string())));
            let dept = if r["department"].is_string() { s(&r["department"]) } else { s(&r["department"]["name"]) };
            Some(job(title, dept, place, None, None))
        })
        .collect()
}

pub fn parse_pinpoint(body: &Value) -> Vec<Job> {
    arr(&body["data"])
        .iter()
        .filter_map(|r| {
            let dept = s(&r["department"]["name"]).or_else(|| s(&r["job"]["department"]["name"]));
            Some(job(s(&r["title"])?, dept, s(&r["location"]["name"]), plain_text(&r["description"], 1500), url_of(&r["url"])))
        })
        .collect()
}

const ROBOTS_CHECKED: [&str; 12] = ["smartrecruiters", "recruitee", "personio", "teamtailor", "workday", "bamboohr", "breezy", "pinpoint", "rippling", "jazzhr", "homerun", "website"];

/// `feedUrl(board)`.
pub fn feed_url(b: &AtsBoard) -> String {
    let t = component(&b.token);
    match b.provider.as_str() {
        "greenhouse" => format!("https://boards-api.greenhouse.io/v1/boards/{t}/jobs?content=true"),
        "lever" => format!("https://{}/v0/postings/{t}?mode=json&limit={LEVER_PAGE}", if b.region.as_deref() == Some("eu") { "api.eu.lever.co" } else { "api.lever.co" }),
        "ashby" => format!("https://api.ashbyhq.com/posting-api/job-board/{t}"),
        "workable" => format!("https://apply.workable.com/api/v1/widget/accounts/{t}"),
        "smartrecruiters" => format!("https://api.smartrecruiters.com/v1/companies/{t}/postings?limit={SMARTRECRUITERS_PAGE}"),
        "recruitee" => format!("https://{}.recruitee.com/api/offers/", b.token),
        "personio" => format!("https://{}.jobs.personio.{}/xml", b.token, b.tld.as_deref().unwrap_or("de")),
        "teamtailor" => format!("https://{}.teamtailor.com/jobs.rss", b.token),
        "workday" => {
            let mut p = b.token.split('/');
            let (tenant, wd, site) = (p.next().unwrap_or(""), p.next().unwrap_or(""), p.next().unwrap_or(""));
            format!("https://{tenant}.{wd}.myworkdayjobs.com/wday/cxs/{tenant}/{}/jobs", component(site))
        }
        "bamboohr" => format!("https://{}.bamboohr.com/careers/list", b.token),
        "breezy" => format!("https://{}.breezy.hr/json", b.token),
        "pinpoint" => format!("https://{}.pinpointhq.com/postings.json", b.token),
        _ => b.url.clone(),
    }
}

async fn get_text(ctx: &SourceCtx, url: &str, accept: &str) -> Result<(u16, String), String> {
    let o = SafeOpts { accept: Some(accept.into()), timeout_ms: 15_000, max_bytes: MAX_API_BYTES, trusted: true, ..Default::default() };
    let res = safe_fetch(&*ctx.http, url, &o).await?;
    Ok((res.status, if res.status == 200 { res.body } else { String::new() }))
}

async fn get_json(ctx: &SourceCtx, url: &str) -> Result<(u16, Value), String> {
    let (status, body) = get_text(ctx, url, "application/json").await?;
    if status != 200 {
        return Ok((status, Value::Null));
    }
    let host = url::Url::parse(url).ok().and_then(|u| u.host_str().map(str::to_string)).unwrap_or_default();
    serde_json::from_str(&body).map(|v| (200, v)).map_err(|_| format!("The {host} job board couldn't be read (too large or not JSON)."))
}

/// `robotsAllowed(url)`, its answer per origin kept a day.
async fn robots_allowed(ctx: &SourceCtx, url: &str) -> bool {
    type Answers = Mutex<HashMap<String, (f64, Option<Robots>)>>;
    static CACHE: OnceLock<Answers> = OnceLock::new();
    let Ok(u) = url::Url::parse(url) else { return false };
    let origin = u.origin().ascii_serialization();
    let cache = CACHE.get_or_init(|| Mutex::new(HashMap::new()));
    let now = crate::tasks::intel::now_ms();
    if let Some((at, r)) = cache.lock().unwrap_or_else(|e| e.into_inner()).get(&origin).cloned() {
        if now - at <= 86_400_000.0 {
            return r.is_none_or(|r| r.is_allowed(url));
        }
    }
    let robots_url = format!("{origin}/robots.txt");
    let o = SafeOpts { accept: Some("text/plain,*/*;q=0.5".into()), timeout_ms: 10_000, max_bytes: 500_000, trusted: true, ..Default::default() };
    // None: everything allowed (no rules, or an HTML page where robots.txt should be).
    let r = match safe_fetch(&*ctx.http, &robots_url, &o).await {
        Err(_) => Some(Robots::DisallowAll("down")),
        Ok(res) if (400..500).contains(&res.status) => None,
        Ok(res) if res.status >= 500 => Some(Robots::DisallowAll("down")),
        Ok(res) if js_regex(r"^\s*<", false).is_match(&res.body) => None,
        Ok(res) => Some(Robots::from_answer(&robots_url, 200, &res.body)),
    };
    cache.lock().unwrap_or_else(|e| e.into_inner()).insert(origin, (now, r.clone()));
    r.is_none_or(|r| r.is_allowed(url))
}

/// A board's jobs: (jobs, more, total).
pub type BoardJobs = (Vec<Job>, bool, Option<f64>);

/// `fetchJobs(board)`, None when the board has none to read.
pub async fn fetch_jobs(ctx: &SourceCtx, b: &AtsBoard) -> Result<Option<BoardJobs>, String> {
    let url = feed_url(b);
    if ROBOTS_CHECKED.contains(&b.provider.as_str()) && !robots_allowed(ctx, &url).await {
        return Ok(None);
    }
    let missing = |status: u16| -> Result<Option<BoardJobs>, String> {
        if status == 404 || status == 410 {
            Ok(None)
        } else {
            Err(format!("The {} job board answered {status}.", provider_label(&b.provider)))
        }
    };
    let ok = |jobs: Vec<Job>| Ok(Some((jobs, false, None)));
    match b.provider.as_str() {
        "greenhouse" => {
            let (st, body) = get_json(ctx, &url).await?;
            if st != 200 {
                return missing(st);
            }
            let depts = get_json(ctx, &format!("https://boards-api.greenhouse.io/v1/boards/{}/departments", component(&b.token))).await.map(|(_, v)| v).unwrap_or(Value::Null);
            ok(parse_greenhouse(&body, &depts))
        }
        "lever" => {
            let (st, body) = get_json(ctx, &url).await?;
            if st != 200 {
                return missing(st);
            }
            let jobs = parse_lever(&body);
            let more = jobs.len() >= LEVER_PAGE;
            Ok(Some((jobs, more, None)))
        }
        "ashby" | "workable" | "recruitee" | "bamboohr" | "breezy" | "pinpoint" => {
            let (st, body) = get_json(ctx, &url).await?;
            if st != 200 {
                return missing(st);
            }
            ok(match b.provider.as_str() {
                "ashby" => parse_ashby(&body),
                "workable" => parse_workable(&body),
                "recruitee" => parse_recruitee(&body),
                "bamboohr" => parse_bamboo_hr(&body),
                "breezy" => parse_breezy(&body),
                _ => parse_pinpoint(&body),
            })
        }
        "smartrecruiters" => {
            let (st, body) = get_json(ctx, &url).await?;
            if st != 200 {
                return missing(st);
            }
            let (jobs, total) = parse_smart_recruiters(&body);
            if total == 0.0 && jobs.is_empty() {
                return Ok(None);
            }
            let more = total > jobs.len() as f64;
            Ok(Some((jobs, more, None)))
        }
        "personio" => {
            let (st, body) = get_text(ctx, &url, "application/xml,text/xml").await?;
            if st != 200 {
                return missing(st);
            }
            if !js_regex(r"<workzag-jobs[\s>]", true).is_match(&body) {
                return Ok(None);
            }
            ok(parse_personio_xml(&body))
        }
        "teamtailor" => {
            let (st, body) = get_text(ctx, &url, "application/rss+xml,application/xml,text/xml").await?;
            if st != 200 {
                return missing(st);
            }
            if !js_regex(r"<rss[\s>]", true).is_match(&body) {
                return Ok(None);
            }
            ok(parse_teamtailor_rss(&body))
        }
        "workday" => {
            let body = format!("{{\"appliedFacets\":{{}},\"limit\":{WORKDAY_PAGE},\"offset\":0,\"searchText\":\"\"}}");
            let o = SafeOpts { method: "POST", body: Some(body), content_type: Some("application/json".into()), accept: Some("application/json".into()), timeout_ms: 15_000, max_bytes: MAX_API_BYTES, trusted: true, ..Default::default() };
            let res = safe_fetch(&*ctx.http, &url, &o).await?;
            if res.status != 200 {
                return missing(if res.status == 422 || res.status == 400 { 404 } else { res.status });
            }
            let v: Value = serde_json::from_str(&res.body).map_err(|_| "The Workday job board couldn't be read (not JSON).".to_string())?;
            let (jobs, total) = parse_workday(&v);
            let more = total > jobs.len() as f64;
            Ok(Some((jobs, more, Some(total))))
        }
        _ => {
            let (st, body) = get_text(ctx, &url, "text/html,application/xhtml+xml").await?;
            if st != 200 {
                return missing(st);
            }
            Ok(parse_job_postings_json_ld(&body, (ctx.now)()).map(|jobs| (jobs, false, None)))
        }
    }
}

fn board_from(v: &Value) -> AtsBoard {
    let st = |k: &str| v[k].as_str().map(str::to_string);
    AtsBoard { provider: st("provider").unwrap_or_default(), token: st("token").unwrap_or_default(), url: st("url").unwrap_or_default(), region: st("region"), tld: st("tld") }
}

/// `findHiring(boards)` -> HiringSummary JSON for the first of (at most) two boards that answers.
pub async fn find_hiring(ctx: &SourceCtx, boards: &Value) -> Result<Option<Value>, String> {
    let at = super::common::iso((ctx.now)());
    for b in boards.as_array().into_iter().flatten().take(2) {
        let board = board_from(b);
        if let Some((jobs, more, total)) = fetch_jobs(ctx, &board).await? {
            return Ok(Some(summarise_jobs(&jobs, &board, &at, more, total).to_json()));
        }
    }
    Ok(None)
}

pub fn job_json(j: &Job) -> Value {
    let mut m = serde_json::Map::new();
    m.insert("title".into(), json!(j.title));
    m.insert("department".into(), json!(j.department));
    m.insert("location".into(), json!(j.location));
    if let Some(t) = &j.text {
        m.insert("text".into(), json!(t));
    }
    if let Some(u) = &j.url {
        m.insert("url".into(), json!(u));
    }
    Value::Object(m)
}
