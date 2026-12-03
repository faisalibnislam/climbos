//! Hacker News around a company (packages/leads/src/hackernews.ts, Algolia's free search): stories linking its site,
//! Launch HN posts by name, and its posts in the monthly "Who is hiring?" threads.

use std::collections::BTreeSet;

use serde_json::{json, Value};

use super::common::{bare_domain, cached, component, date_ms, fetch_trusted, iso, signal, sort_signals, DAY_MS};
use super::gov::gov_name_keys;
use super::SourceCtx;
use crate::tasks::intel::js_regex;
use crate::tasks::js::locale_compare;

pub const HN_API: &str = "https://hn.algolia.com/api/v1";
const HN_DAYS: f64 = 730.0;
const HN_FIRST_DAYS: f64 = 45.0;
const HN_POPULAR_POINTS: f64 = 100.0;
const HN_KEEP: usize = 150;

async fn algolia(ctx: &SourceCtx, path: &str) -> Result<Value, String> {
    let res = fetch_trusted(ctx, &format!("{HN_API}{path}"), "application/json", 15_000, 3_000_000).await?;
    if res.status == 429 {
        return Err("Hacker News search asked us to slow down (429).".into());
    }
    if res.status >= 500 {
        return Err(format!("Hacker News search is having trouble ({}).", res.status));
    }
    if res.status >= 400 {
        return Err(format!("Hacker News search refused the request ({}).", res.status));
    }
    serde_json::from_str(&res.body).map_err(|_| "Hacker News search sent an answer that isn't JSON.".to_string())
}

fn hits(body: &Value) -> Vec<Value> {
    body["hits"].as_array().cloned().unwrap_or_default()
}

fn decode(s: &str) -> String {
    let s = js_regex("<p>", true).replace_all(s, "\n");
    let s = js_regex("<[^>]+>", false).replace_all(&s, " ");
    let s = js_regex("&#x2F;", true).replace_all(&s, "/");
    let s = js_regex("&#x27;", true).replace_all(&s, "'");
    let s = js_regex("&quot;", true).replace_all(&s, "\"");
    let s = js_regex("&gt;", true).replace_all(&s, ">");
    let s = js_regex("&lt;", true).replace_all(&s, "<");
    js_regex("&amp;", true).replace_all(&s, "&").into_owned()
}

/// `onDomain(url, domain)`.
pub fn on_domain(url: Option<&str>, domain: &str) -> bool {
    let Some(u) = url.and_then(|u| url::Url::parse(u).ok()) else { return false };
    let host = u.host_str().unwrap_or("").to_lowercase();
    let host = host.strip_prefix("www.").unwrap_or(&host);
    host == domain || host.ends_with(&format!(".{domain}"))
}

fn story_from(h: &Value) -> Option<Value> {
    let id = h["objectID"].as_str()?;
    let title = h["title"].as_str().map(|t| crate::tasks::intel::trim(&decode(t)).to_string()).unwrap_or_default();
    let created = h["created_at"].as_str()?;
    if title.is_empty() {
        return None;
    }
    let tags = super::common::strings(&h["_tags"]);
    let kind = if tags.iter().any(|t| t == "launch_hn") || js_regex("^launch hn:", true).is_match(&title) {
        "launch"
    } else if tags.iter().any(|t| t == "show_hn") || js_regex("^show hn:", true).is_match(&title) {
        "show"
    } else {
        "story"
    };
    Some(json!({ "id": id, "title": title, "url": h["url"].as_str(), "points": h["points"].as_f64().map(crate::tasks::intel::jn).unwrap_or(json!(0)), "comments": h["num_comments"].as_f64().map(crate::tasks::intel::jn).unwrap_or(json!(0)), "createdAt": created, "kind": kind }))
}

/// `parseDomainStories(body, domain)`.
pub fn parse_domain_stories(body: &Value, domain: &str) -> Vec<Value> {
    hits(body).iter().filter_map(story_from).filter(|s| on_domain(s["url"].as_str(), domain)).collect()
}

/// `launchName(title)`.
pub fn launch_name(title: &str) -> Option<String> {
    let re = crate::tasks::outreach::js::regex(r"^(?:launch|show) hn:\s*(.+?)\s*(?:\((?:yc|ycombinator)[^)]*\)|[–—:-]\s|$)", "i");
    crate::tasks::outreach::js::group(&re, crate::tasks::intel::trim(title), 1).map(|g| crate::tasks::intel::trim(&g).to_string())
}

fn wanted(names: &[String]) -> BTreeSet<String> {
    names.iter().map(|n| gov_name_keys(n).1).filter(|n| n.replace(' ', "").len() >= 3).collect()
}

/// `parseNamedLaunches(body, names)`.
pub fn parse_named_launches(body: &Value, names: &[String]) -> Vec<Value> {
    let want = wanted(names);
    hits(body).iter().filter_map(story_from).filter(|s| s["kind"] == "launch" && want.contains(&gov_name_keys(&launch_name(s["title"].as_str().unwrap_or("")).unwrap_or_default()).1)).collect()
}

/// `parseHiringThreads(body)`.
pub fn parse_hiring_threads(body: &Value) -> Vec<Value> {
    let re = js_regex(r"^ask hn: who is hiring\?", true);
    let mut out: Vec<Value> = hits(body)
        .iter()
        .filter(|h| h["title"].as_str().is_some_and(|t| re.is_match(t)) && h["objectID"].is_string() && h["created_at"].is_string())
        .map(|h| json!({ "id": h["objectID"], "title": h["title"], "createdAt": h["created_at"] }))
        .collect();
    out.sort_by(|a, b| locale_compare(b["createdAt"].as_str().unwrap_or(""), a["createdAt"].as_str().unwrap_or("")));
    out
}

/// `parseHiringPosts(body, thread, company)`.
pub fn parse_hiring_posts(body: &Value, thread_id: &str, thread_title: &str, names: &[String], domain: &str) -> Vec<Value> {
    let want = wanted(names);
    let link_re = js_regex(r#"https?://[^\s<>"')]+"#, true);
    let bare_re = js_regex(r"\b((?:[a-z0-9-]+\.)+[a-z]{2,})\b", true);
    let pipe = js_regex(r"\s+\|\s*|\s*\|\s+|\|", false);
    let yc = js_regex(r"\s*\((?:yc|ycombinator)[^)]*\)\s*$", true);
    let mut out = Vec::new();
    for h in hits(body) {
        let Some(id) = h["objectID"].as_str() else { continue };
        let parent = match &h["parent_id"] {
            Value::Null => String::new(),
            v => super::common::js_string(v),
        };
        let (Some(comment), Some(created)) = (h["comment_text"].as_str(), h["created_at"].as_str()) else { continue };
        if parent != thread_id {
            continue;
        }
        let text = decode(comment);
        let first_line = text.split('\n').map(|l| crate::tasks::intel::trim(l).to_string()).find(|l| !l.is_empty()).unwrap_or_default();
        let first = pipe.split(&first_line).next().unwrap_or("").to_string();
        let first = crate::tasks::intel::trim(&yc.replace(&first, "")).to_string();
        let links: Vec<String> = link_re.find_iter(&text).map(|m| m.as_str().to_string()).collect();
        let bare: Vec<String> = bare_re.captures_iter(&text).filter_map(|c| bare_domain(&c[1])).collect();
        let named = want.contains(&gov_name_keys(&first).1);
        let links_domain = links.iter().any(|l| on_domain(Some(l), domain)) || bare.iter().any(|d| d == domain);
        if named || links_domain {
            out.push(json!({ "id": id, "threadId": thread_id, "thread": thread_title, "firstLine": crate::tasks::intel::cut(&first_line, 200), "createdAt": created }));
        }
    }
    out
}

/// `readHackerNews({ domain, names })` -> `{ stories, hiring }`.
pub async fn read_hacker_news(ctx: &SourceCtx, domain: &str, names: &[String]) -> Result<Value, String> {
    let now = (ctx.now)();
    let since = ((now - HN_DAYS * DAY_MS) / 1000.0).floor();
    let day = crate::tasks::intel::cut(&iso(now), 10);
    let fields = "attributesToRetrieve=title,url,points,num_comments,created_at,_tags&attributesToHighlight=none";
    let c = ctx.clone();
    let path = format!("/search_by_date?query={}&tags=story&restrictSearchableAttributes=url&typoTolerance=false&numericFilters={}&hitsPerPage=100&{fields}", component(domain), component(&format!("created_at_i>{since}")));
    let (stories_body, _) = cached(ctx, &format!("hn:stories:v1:{domain}:{day}"), DAY_MS, || async move { algolia(&c, &path).await }, None).await?;
    let mut stories = parse_domain_stories(&stories_body, domain);
    let name = names.iter().map(|n| gov_name_keys(n).1).find(|n| n.replace(' ', "").len() >= 3);
    if let Some(name) = &name {
        let c = ctx.clone();
        let path = format!("/search?query={}&tags=launch_hn&restrictSearchableAttributes=title&typoTolerance=false&hitsPerPage=20&{fields}", component(name));
        let (launch_body, _) = cached(ctx, &format!("hn:launch:v1:{name}:{day}"), DAY_MS, || async move { algolia(&c, &path).await }, None).await?;
        for s in parse_named_launches(&launch_body, names) {
            if !stories.iter().any(|x| x["id"] == s["id"]) {
                stories.push(s);
            }
        }
    }
    let mut hiring = Vec::new();
    if let Some(name) = &name {
        let c = ctx.clone();
        let (threads_body, _) = cached(ctx, &format!("hn:hiring-threads:v1:{day}"), DAY_MS, || async move { algolia(&c, "/search_by_date?tags=story,author_whoishiring&hitsPerPage=6&attributesToRetrieve=title,created_at&attributesToHighlight=none").await }, None).await?;
        for thread in parse_hiring_threads(&threads_body).into_iter().take(2) {
            let tid = thread["id"].as_str().unwrap_or("").to_string();
            let c = ctx.clone();
            let path = format!("/search?tags={}&query={}&hitsPerPage=50&attributesToRetrieve=comment_text,parent_id,created_at&attributesToHighlight=none", component(&format!("comment,story_{tid}")), component(name));
            let (value, _) = cached(ctx, &format!("hn:hiring:v1:{tid}:{name}:{day}"), DAY_MS, || async move { algolia(&c, &path).await }, None).await?;
            hiring.extend(parse_hiring_posts(&value, &tid, thread["title"].as_str().unwrap_or(""), names, domain));
        }
    }
    stories.sort_by(|a, b| locale_compare(b["createdAt"].as_str().unwrap_or(""), a["createdAt"].as_str().unwrap_or("")));
    Ok(json!({ "stories": stories, "hiring": hiring }))
}

/// `hackerNewsSignals(reading, prev, { now })`.
pub fn hacker_news_signals(r: &Value, prev: Option<&Value>, now: f64) -> Vec<Value> {
    let seen: BTreeSet<String> = prev.map(|p| super::common::strings(&p["seen"])).unwrap_or_default().into_iter().collect();
    let recent = |at: &str| prev.is_some() || date_ms(at).is_some_and(|t| now - t <= HN_FIRST_DAYS * DAY_MS);
    let item = |id: &str| format!("https://news.ycombinator.com/item?id={id}");
    let strip = js_regex(r"^(launch|show) hn:\s*", true);
    let mut out = Vec::new();
    for s in r["stories"].as_array().cloned().unwrap_or_default() {
        let id = s["id"].as_str().unwrap_or("");
        let at = s["createdAt"].as_str().unwrap_or("");
        if seen.contains(id) || !recent(at) {
            continue;
        }
        let kind = s["kind"].as_str().unwrap_or("story");
        let points = s["points"].as_f64().unwrap_or(0.0);
        if kind == "story" && points < HN_POPULAR_POINTS {
            continue;
        }
        let launch = kind != "story";
        let title = s["title"].as_str().unwrap_or("");
        let lead = if launch { if kind == "launch" { "Launched on Hacker News" } else { "Showed on Hacker News" } } else { "On Hacker News" };
        out.push(signal(
            if launch { "launch" } else { "news" },
            &crate::tasks::intel::cut(&format!("{lead}: {} ({points} points)", strip.replace(title, "")), 300),
            &if launch { format!("{} post", if kind == "launch" { "Launch HN" } else { "Show HN" }) } else { format!("Hacker News story with {points} points") },
            json!({ "item": id, "title": title, "url": s["url"], "points": s["points"], "comments": s["comments"], "kind": kind }),
            if kind == "launch" { 0.65 } else if kind == "show" { 0.55 } else { 0.45 },
            json!(at),
            "hackernews",
            json!(item(id)),
            &format!("hackernews:{id}"),
        ));
    }
    let month_re = js_regex(r"\(([^)]+)\)\s*$", false);
    for p in r["hiring"].as_array().cloned().unwrap_or_default() {
        let id = p["id"].as_str().unwrap_or("");
        let at = p["createdAt"].as_str().unwrap_or("");
        if seen.contains(id) || !recent(at) {
            continue;
        }
        let thread = p["thread"].as_str().unwrap_or("");
        let month = month_re.captures(thread).map(|c| c[1].to_string()).unwrap_or_else(|| crate::tasks::intel::cut(at, 7));
        let first = p["firstLine"].as_str().unwrap_or("");
        out.push(signal(
            "hiring",
            &crate::tasks::intel::cut(&format!("Hiring on Hacker News ({month}): {first}"), 300),
            &format!("Posted in \"Who is hiring?\" ({month})"),
            json!({ "item": id, "thread": thread, "thread_id": p["threadId"], "first_line": first }),
            0.65,
            json!(at),
            "hackernews",
            json!(item(id)),
            &format!("hackernews:{id}"),
        ));
    }
    sort_signals(&mut out);
    out.truncate(3);
    out
}

/// `hackerNewsState(reading, prev, at)`.
pub fn hacker_news_state(r: &Value, prev: Option<&Value>, at: &str) -> Value {
    let mut seen: Vec<String> = Vec::new();
    let ids = prev.map(|p| super::common::strings(&p["seen"])).unwrap_or_default().into_iter().chain(r["stories"].as_array().into_iter().flatten().chain(r["hiring"].as_array().into_iter().flatten()).filter_map(|x| x["id"].as_str().map(str::to_string)));
    for id in ids {
        if !seen.contains(&id) {
            seen.push(id);
        }
    }
    if seen.len() > HN_KEEP {
        seen = seen.split_off(seen.len() - HN_KEEP);
    }
    json!({ "seen": seen, "at": at })
}

/// `describeHackerNews(reading)`.
pub fn describe_hacker_news(r: &Value) -> String {
    let stories = r["stories"].as_array().map(|a| a.as_slice()).unwrap_or(&[]);
    let hiring = r["hiring"].as_array().map(|a| a.len()).unwrap_or(0);
    let launches = stories.iter().filter(|s| s["kind"] != "story").count();
    let mut parts = vec![format!("{} Hacker News stor{} linking their site in two years", stories.len(), if stories.len() == 1 { "y" } else { "ies" })];
    if launches > 0 {
        parts.push(format!("{launches} Show or Launch HN"));
    }
    if hiring > 0 {
        parts.push(format!("{hiring} post{} in recent \"Who is hiring?\" threads", if hiring == 1 { "" } else { "s" }));
    }
    format!("{}.", parts.join(", "))
}
