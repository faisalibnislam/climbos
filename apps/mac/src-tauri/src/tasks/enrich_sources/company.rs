//! The free public sources around a company, run together (packages/leads/src/company-sources.ts): DNS tools,
//! feeds, the Wayback Machine, crt.sh, government awards, GitHub and Hacker News, side by side, each within its time
//! limit; a source that fails leaves its state alone so it's tried again next time.

use std::time::Duration;

use serde_json::{json, Map, Value};

use super::common::{iso, ok_log};
use super::{gov, SiteInfo, SourceCtx};
use crate::tasks::intel::leads_http::load_robots;

pub const SOURCE_IDS: [&str; 7] = ["dns", "feeds", "wayback", "crtsh", "gov_contracts", "github", "hackernews"];

fn limit_ms(id: &str) -> u64 {
    match id {
        "dns" => 10_000,
        "feeds" => 25_000,
        "wayback" => 45_000,
        "crtsh" => 60_000,
        "gov_contracts" => 45_000,
        "github" => 30_000,
        _ => 25_000,
    }
}

fn label(id: &str) -> &'static str {
    match id {
        "dns" => "The DNS lookup",
        "feeds" => "Reading their feeds",
        "wayback" => "The Wayback Machine",
        "crtsh" => "crt.sh",
        "gov_contracts" => "The government awards search",
        "github" => "GitHub",
        _ => "Hacker News search",
    }
}

fn company_field(site: &SiteInfo, k: &str) -> Option<String> {
    site.company.as_ref().and_then(|c| c[k].as_str()).map(str::to_string)
}

/// `applies(id, site)`.
pub fn applies(id: &str, site: &SiteInfo) -> bool {
    match id {
        "wayback" => site.pages.values().any(|v| v.as_deref().is_some_and(|s| !s.is_empty())),
        "feeds" => site.home_url.as_deref().is_some_and(|s| !s.is_empty()),
        "github" => !site.github_links.is_empty(),
        "gov_contracts" => !gov::gov_names(company_field(site, "name").as_deref(), company_field(site, "legalName").as_deref()).is_empty(),
        _ => true,
    }
}

struct Run {
    signals: Vec<Value>,
    state: Value,
    log: Value,
    dns_tools: Option<Value>,
    github_tech: Option<Value>,
}

fn prev_obj(prev: &Value) -> Option<&Value> {
    prev.is_object().then_some(prev)
}

async fn run_dns(ctx: &SourceCtx, site: &SiteInfo, prev: Option<&Value>) -> Result<Run, String> {
    let t0 = (ctx.now)();
    let reading = super::dns::read_dns_tools(ctx, &site.domain).await?;
    let at = iso((ctx.now)());
    let before: Option<Vec<String>> = prev.filter(|p| p["tools"].is_array()).map(|p| super::common::strings(&p["tools"]));
    let tools = reading["tools"].as_array().cloned().unwrap_or_default();
    let records = reading["records"].as_u64().unwrap_or(0) as usize;
    let domain = reading["domain"].as_str().unwrap_or("");
    let signals = super::dns::dns_tool_signals(before.as_deref(), &tools, records, &at, domain);
    let names: Vec<Value> = if records > 0 || before.is_none() { tools.iter().map(|t| t["name"].clone()).collect() } else { before.clone().unwrap_or_default().into_iter().map(Value::String).collect() };
    let mut state = Map::new();
    state.insert("tools".into(), Value::Array(names));
    state.insert("at".into(), json!(at));
    if reading["hosts"].as_array().is_some_and(|h| !h.is_empty()) {
        state.insert("hosts".into(), reading["hosts"].clone());
    }
    let log = ok_log("dns", (ctx.now)() - t0, if tools.is_empty() { &[] } else { &["tech"] }, &super::dns::describe_dns_tools(&tools), signals.len());
    Ok(Run { signals, state: Value::Object(state), log, dns_tools: Some(Value::Array(tools)), github_tech: None })
}

async fn run_feeds(ctx: &SourceCtx, site: &SiteInfo, prev: Option<&Value>) -> Result<Run, String> {
    let t0 = (ctx.now)();
    let known: Vec<String> = prev.map(|p| super::common::strings(&p["feeds"])).unwrap_or_default();
    let recently_none = prev.is_some_and(|p| known.is_empty() && p["at"].as_str().and_then(super::common::date_ms).is_some_and(|t| (ctx.now)() - t < 30.0 * super::common::DAY_MS));
    let Some(home_url) = site.home_url.clone().filter(|h| !h.is_empty() && !recently_none) else {
        let state = prev.cloned().unwrap_or_else(|| json!({ "feeds": [], "latest": null, "recent": [], "at": iso((ctx.now)()) }));
        return Ok(Run { signals: vec![], state, log: ok_log("feeds", 0.0, &[], "No blog or press feed found on their site.", 0), dns_tools: None, github_tech: None });
    };
    let linked: Vec<String> = known.iter().cloned().chain(site.feeds.iter().cloned()).collect();
    let mut robots = site.robots.clone();
    let html_links = site.home_html.as_deref().map(|h| super::feeds::feed_links_from_html(h, &home_url)).unwrap_or_default();
    if robots.is_none() && linked.is_empty() && html_links.is_empty() {
        let origin = url::Url::parse(&home_url).map(|u| u.origin().ascii_serialization()).unwrap_or_default();
        robots = Some(std::sync::Arc::new(load_robots(&*ctx.http, &origin, 5_000).await.map_err(|e| e.message().to_string())?));
    }
    let allowed = robots.clone().map(|r| move |u: &str| r.is_allowed(u));
    let feeds = super::feeds::discover_feeds(ctx, &home_url, site.home_html.as_deref(), &linked, allowed.as_ref().map(|f| f as &(dyn Fn(&str) -> bool + Sync))).await;
    let now = (ctx.now)();
    let signals = super::feeds::feed_signals(&feeds, prev.map(|p| p["latest"].as_str()), now);
    let state = super::feeds::feed_state(&feeds, &iso(now));
    let log = ok_log("feeds", now - t0, &[], &super::feeds::describe_feeds(&feeds), signals.len());
    Ok(Run { signals, state, log, dns_tools: None, github_tech: None })
}

async fn run_wayback(ctx: &SourceCtx, site: &SiteInfo, prev: Option<&Value>) -> Result<Run, String> {
    let t0 = (ctx.now)();
    let prev_state = prev.filter(|p| p["pages"].is_object());
    let (histories, team) = super::wayback::read_wayback(ctx, &site.pages, site.team_people_now, prev_state).await?;
    let now = (ctx.now)();
    let signals = super::wayback::wayback_signals(&histories, now, team.as_ref());
    let state = super::wayback::wayback_state(&histories, team.as_ref(), &iso(now));
    let log = ok_log("wayback", now - t0, &[], &super::wayback::describe_histories(&histories), signals.len());
    Ok(Run { signals, state, log, dns_tools: None, github_tech: None })
}

async fn run_crtsh(ctx: &SourceCtx, site: &SiteInfo, prev: Option<&Value>) -> Result<Run, String> {
    let t0 = (ctx.now)();
    let names = super::crtsh::read_crtsh(ctx, &site.domain).await?;
    let now = (ctx.now)();
    let before: Option<Vec<String>> = prev.filter(|p| p["names"].is_array()).map(|p| super::common::strings(&p["names"]));
    let signals = super::crtsh::crtsh_signals(&names, before.as_deref(), &site.domain, now);
    let fresh = before.as_ref().map(|b| names.iter().filter(|n| !b.iter().any(|x| Some(x.as_str()) == n["name"].as_str())).count()).unwrap_or(0);
    let state = super::crtsh::crtsh_state(&names, before.as_deref(), &iso(now));
    let log = ok_log("crtsh", now - t0, &[], &super::crtsh::describe_crtsh(&names, fresh), signals.len());
    Ok(Run { signals, state, log, dns_tools: None, github_tech: None })
}

async fn run_gov(ctx: &SourceCtx, site: &SiteInfo, prev: Option<&Value>) -> Result<Run, String> {
    let t0 = (ctx.now)();
    let before = prev.filter(|p| p["awards"].is_array());
    let (name, legal, country) = (company_field(site, "name"), company_field(site, "legalName"), company_field(site, "country"));
    let (awards, us, checked) = gov::read_gov_awards(ctx, name.as_deref(), legal.as_deref(), country.as_deref(), before).await?;
    let now = (ctx.now)();
    let signals = gov::gov_signals(&awards, before, now);
    let us_state = match &us {
        Some(u) if !u.is_null() => Some(u.clone()),
        _ => Some(before.map(|b| b["us"].clone()).filter(|u| !u.is_null()).unwrap_or(Value::Null)),
    };
    let state = gov::gov_state(&awards, before, us_state, &iso(now));
    let log = ok_log("gov_contracts", now - t0, &[], &gov::describe_gov(&awards, &checked, us.as_ref().unwrap_or(&Value::Null)), signals.len());
    Ok(Run { signals, state, log, dns_tools: None, github_tech: None })
}

async fn run_github(ctx: &SourceCtx, site: &SiteInfo, prev: Option<&Value>) -> Result<Run, String> {
    let t0 = (ctx.now)();
    let links = &site.github_links;
    let name = company_field(site, "name");
    let reading = if links.is_empty() { Value::Null } else { super::github::read_github(ctx, links, &site.domain, name.as_deref()).await? };
    let now = (ctx.now)();
    let before = prev.filter(|p| p.get("login").is_some());
    let signals = if reading.is_null() { vec![] } else { super::github::github_signals(&reading, before, now) };
    let state = super::github::github_state(&reading, before, &iso(now));
    let has_langs = reading["languages"].as_array().is_some_and(|l| !l.is_empty());
    let log = ok_log("github", now - t0, if has_langs { &["tech"] } else { &[] }, &super::github::describe_github(&reading, !links.is_empty()), signals.len());
    let github_tech = (!reading.is_null()).then(|| super::github::github_tech(&reading));
    Ok(Run { signals, state, log, dns_tools: None, github_tech })
}

async fn run_hacker_news(ctx: &SourceCtx, site: &SiteInfo, prev: Option<&Value>) -> Result<Run, String> {
    let t0 = (ctx.now)();
    let names = gov::gov_names(company_field(site, "name").as_deref(), company_field(site, "legalName").as_deref());
    let reading = super::hackernews::read_hacker_news(ctx, &site.domain, &names).await?;
    let now = (ctx.now)();
    let before = prev.filter(|p| p["seen"].is_array());
    let signals = super::hackernews::hacker_news_signals(&reading, before, now);
    let state = super::hackernews::hacker_news_state(&reading, before, &iso(now));
    let log = ok_log("hackernews", now - t0, &[], &super::hackernews::describe_hacker_news(&reading), signals.len());
    Ok(Run { signals, state, log, dns_tools: None, github_tech: None })
}

async fn run_one(ctx: &SourceCtx, id: &str, site: &SiteInfo, prev: Option<&Value>) -> Result<Run, String> {
    match id {
        "dns" => run_dns(ctx, site, prev).await,
        "feeds" => run_feeds(ctx, site, prev).await,
        "wayback" => run_wayback(ctx, site, prev).await,
        "crtsh" => run_crtsh(ctx, site, prev).await,
        "gov_contracts" => run_gov(ctx, site, prev).await,
        "github" => run_github(ctx, site, prev).await,
        _ => run_hacker_news(ctx, site, prev).await,
    }
}

/// `runCompanySources(site, { enabled, prev })` -> SourcesOutcome JSON. Never fails.
pub async fn run(ctx: &SourceCtx, site: &SiteInfo, enabled: &Value, prev: &Value) -> Value {
    let ids: Vec<&str> = SOURCE_IDS.iter().copied().filter(|id| enabled[*id] != json!(false) && applies(id, site)).collect();
    let runs = futures_util::future::join_all(ids.iter().map(|id| async move {
        let t0 = (ctx.now)();
        let p = prev_obj(&prev[*id]);
        let r = match tokio::time::timeout(Duration::from_millis(limit_ms(id)), run_one(ctx, id, site, p)).await {
            Ok(Ok(r)) => Ok(r),
            Ok(Err(e)) => Err(crate::tasks::intel::cut(&e, 300)),
            Err(_) => Err(format!("{} took too long; tried again next time.", label(id))),
        };
        (*id, r.map_err(|e| json!({ "source": id, "ok": false, "fields": [], "confidence": null, "costCredits": 0, "ms": crate::tasks::intel::jn((ctx.now)() - t0), "error": e })))
    }))
    .await;
    let mut log = Vec::new();
    let mut signals = Vec::new();
    let mut states = Map::new();
    let mut out = Map::new();
    out.insert("dnsTools".into(), Value::Null);
    for (id, r) in runs {
        match r {
            Err(e) => log.push(e),
            Ok(r) => {
                log.push(r.log);
                signals.extend(r.signals);
                states.insert(id.into(), r.state);
                if id == "dns" {
                    out.insert("dnsTools".into(), r.dns_tools.unwrap_or(json!([])));
                }
                if id == "github" {
                    out.insert("githubTech".into(), r.github_tech.unwrap_or(Value::Null));
                }
            }
        }
    }
    out.insert("log".into(), Value::Array(log));
    out.insert("signals".into(), Value::Array(signals));
    out.insert("states".into(), Value::Object(states));
    Value::Object(out)
}

/// `siteInfoFromFacts(facts, domain, company?)`.
pub fn site_info_from_facts(facts: &Value, domain: &str, company: Option<Value>) -> SiteInfo {
    let team = facts["teamPage"].as_str().map(str::to_string);
    let key = |u: &str| {
        let s = crate::tasks::intel::js_regex(r"[?#].*$", false).replace(u, "").into_owned();
        s.strip_suffix('/').unwrap_or(&s).to_lowercase()
    };
    let mut pages = std::collections::BTreeMap::new();
    pages.insert("team".to_string(), team.clone());
    pages.insert("about".to_string(), facts["aboutPage"].as_str().map(str::to_string));
    pages.insert("careers".to_string(), facts["careersPage"].as_str().map(str::to_string));
    pages.insert("pricing".to_string(), facts["pricingPage"].as_str().map(str::to_string));
    let team_people_now = team.as_ref().and_then(|t| {
        let n = facts["people"].as_array().map(|ps| ps.iter().filter(|p| key(p["foundOn"].as_str().unwrap_or("")) == key(t)).count()).unwrap_or(0);
        (n > 0).then_some(n as i64)
    });
    SiteInfo {
        domain: domain.to_string(),
        home_url: facts["url"].as_str().map(str::to_string),
        home_html: None,
        feeds: super::common::strings(&facts["feeds"]),
        pages,
        team_people_now,
        team_execs: None,
        robots: None,
        github_links: super::common::strings(&facts["githubLinks"]),
        company,
    }
}
