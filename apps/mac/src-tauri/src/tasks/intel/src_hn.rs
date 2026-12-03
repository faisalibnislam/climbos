//! The `hackernews` free source: packages/leads/src/hackernews.ts (readHackerNews, hackerNewsSignals,
//! hackerNewsState) and company-sources.ts runHackerNewsSource. Hacker News through its Algolia search API (free, no
//! key): stories linking the company's site, its Show HN and Launch HN posts, and its posts in the latest two
//! "Ask HN: Who is hiring?" threads. Matching never guesses: every link is checked against the domain.

use serde_json::{json, Value};

use super::free_sources::{bare_domain, cached_lookup, SiteInfo, SourceDeps, SourceRun, DAY_MS};
use super::leads_http::{safe_fetch, SafeOpts};
use super::signals::SignalDraft;
use super::src_gov::{gov_name_keys, gov_names};
use super::{cut, date_parse, jn, len16, trim};
use crate::js_re;
use crate::tasks::js::{iso, locale_compare};
use crate::tasks::outreach::mail::encode_uri_component;

pub const HN_API: &str = "https://hn.algolia.com/api/v1";
pub const HN_DAYS: f64 = 730.0;
pub const HN_FIRST_DAYS: f64 = 45.0;
pub const HN_POPULAR_POINTS: f64 = 100.0;
pub const HN_KEEP: usize = 150;

#[derive(Debug, Clone, PartialEq)]
pub struct HnStory {
    pub id: String,
    pub title: String,
    pub url: Option<String>,
    pub points: f64,
    pub comments: f64,
    pub created_at: String,
    /// "show", "launch" or "story".
    pub kind: String,
}

impl HnStory {
    pub fn to_json(&self) -> Value {
        json!({ "id": self.id, "title": self.title, "url": self.url, "points": jn(self.points), "comments": jn(self.comments), "createdAt": self.created_at, "kind": self.kind })
    }
    pub fn from_json(v: &Value) -> HnStory {
        let s = |k: &str| v[k].as_str().unwrap_or_default().to_string();
        HnStory { id: s("id"), title: s("title"), url: v["url"].as_str().map(str::to_string), points: v["points"].as_f64().unwrap_or(0.0), comments: v["comments"].as_f64().unwrap_or(0.0), created_at: s("createdAt"), kind: s("kind") }
    }
}

#[derive(Debug, Clone, PartialEq)]
pub struct HnHiringPost {
    pub id: String,
    pub thread_id: String,
    pub thread: String,
    pub first_line: String,
    pub created_at: String,
}

impl HnHiringPost {
    pub fn to_json(&self) -> Value {
        json!({ "id": self.id, "threadId": self.thread_id, "thread": self.thread, "firstLine": self.first_line, "createdAt": self.created_at })
    }
    pub fn from_json(v: &Value) -> HnHiringPost {
        let s = |k: &str| v[k].as_str().unwrap_or_default().to_string();
        HnHiringPost { id: s("id"), thread_id: s("threadId"), thread: s("thread"), first_line: s("firstLine"), created_at: s("createdAt") }
    }
}

#[derive(Debug, Clone, Default, PartialEq)]
pub struct HnReading {
    pub stories: Vec<HnStory>,
    pub hiring: Vec<HnHiringPost>,
}

impl HnReading {
    pub fn from_json(v: &Value) -> HnReading {
        let list = |k: &str| v[k].as_array().cloned().unwrap_or_default();
        HnReading { stories: list("stories").iter().map(HnStory::from_json).collect(), hiring: list("hiring").iter().map(HnHiringPost::from_json).collect() }
    }
}

async fn algolia(path: &str, d: &SourceDeps<'_>) -> Result<Value, String> {
    d.pace.pace().await;
    let o = SafeOpts { timeout_ms: 15_000, max_bytes: 3_000_000, accept: Some("application/json".into()), trusted: true, ..Default::default() };
    let res = safe_fetch(d.http, &format!("{HN_API}{path}"), &o).await.map_err(|e| e.message().to_string())?;
    match res.status {
        429 => return Err("Hacker News search asked us to slow down (429).".into()),
        s if s >= 500 => return Err(format!("Hacker News search is having trouble ({s}).")),
        s if s >= 400 => return Err(format!("Hacker News search refused the request ({s}).")),
        _ => {}
    }
    serde_json::from_str(&res.body).map_err(|_| "Hacker News search sent an answer that isn't JSON.".to_string())
}

fn hits(body: &Value) -> &[Value] {
    body["hits"].as_array().map(Vec::as_slice).unwrap_or(&[])
}

fn decode(s: &str) -> String {
    let s = js_re!(r"<p>", i).replace_all(s, "\n");
    let s = js_re!(r"<[^>]+>").replace_all(&s, " ");
    let s = js_re!(r"&#x2F;", i).replace_all(&s, "/");
    let s = js_re!(r"&#x27;", i).replace_all(&s, "'");
    let s = js_re!(r"&quot;", i).replace_all(&s, "\"");
    let s = js_re!(r"&gt;", i).replace_all(&s, ">");
    let s = js_re!(r"&lt;", i).replace_all(&s, "<");
    js_re!(r"&amp;", i).replace_all(&s, "&").into_owned()
}

/// onDomain: a link on the domain or one of its subdomains.
pub fn on_domain(url: Option<&str>, domain: &str) -> bool {
    let Some(u) = url.filter(|u| !u.is_empty()).and_then(|u| url::Url::parse(u).ok()) else { return false };
    let host = u.host_str().unwrap_or_default().to_lowercase();
    let host = host.strip_prefix("www.").unwrap_or(&host);
    host == domain || host.ends_with(&format!(".{domain}"))
}

fn story_from(h: &Value) -> Option<HnStory> {
    let id = h["objectID"].as_str()?.to_string();
    let title = h["title"].as_str().map(|t| trim(&decode(t)).to_string()).unwrap_or_default();
    let created_at = h["created_at"].as_str()?.to_string();
    if title.is_empty() {
        return None;
    }
    let tags = super::strings(&h["_tags"]);
    let has = |t: &str| tags.iter().any(|x| x == t);
    let kind = if has("launch_hn") || js_re!(r"^launch hn:", i).is_match(&title) {
        "launch"
    } else if has("show_hn") || js_re!(r"^show hn:", i).is_match(&title) {
        "show"
    } else {
        "story"
    };
    Some(HnStory { id, title, url: h["url"].as_str().map(str::to_string), points: h["points"].as_f64().unwrap_or(0.0), comments: h["num_comments"].as_f64().unwrap_or(0.0), created_at, kind: kind.into() })
}

/// parseDomainStories: stories whose link is on the domain.
pub fn parse_domain_stories(body: &Value, domain: &str) -> Vec<HnStory> {
    hits(body).iter().filter_map(story_from).filter(|s| on_domain(s.url.as_deref(), domain)).collect()
}

/// launchName: "Launch HN: Acme (YC W25) – ..." -> "Acme".
pub fn launch_name(title: &str) -> Option<String> {
    js_re!(r"^(?:launch|show) hn:\s*(.+?)\s*(?:\((?:yc|ycombinator)[^)]*\)|[–—:-]\s|$)", i).captures(trim(title)).map(|c| trim(&c[1]).to_string())
}

fn wanted(names: &[String]) -> Vec<String> {
    names.iter().map(|n| gov_name_keys(n).1).filter(|n| len16(&n.replace(' ', "")) >= 3).collect()
}

/// parseNamedLaunches: Launch HN posts that name the company exactly.
pub fn parse_named_launches(body: &Value, names: &[String]) -> Vec<HnStory> {
    let want = wanted(names);
    hits(body).iter().filter_map(story_from).filter(|s| s.kind == "launch" && want.contains(&gov_name_keys(&launch_name(&s.title).unwrap_or_default()).1)).collect()
}

/// A hiring thread: (id, title, createdAt).
#[derive(Debug, Clone, PartialEq)]
pub struct HnThread {
    pub id: String,
    pub title: String,
    pub created_at: String,
}

/// parseHiringThreads: the monthly "Ask HN: Who is hiring?" threads, newest first.
pub fn parse_hiring_threads(body: &Value) -> Vec<HnThread> {
    let mut out: Vec<HnThread> = hits(body)
        .iter()
        .filter_map(|h| {
            let title = h["title"].as_str().filter(|t| js_re!(r"^ask hn: who is hiring\?", i).is_match(t))?;
            Some(HnThread { id: h["objectID"].as_str()?.into(), title: title.into(), created_at: h["created_at"].as_str()?.into() })
        })
        .collect();
    out.sort_by(|a, b| locale_compare(&b.created_at, &a.created_at));
    out
}

/// `String(x ?? "")`.
fn js_string(v: &Value) -> String {
    match v {
        Value::Null => String::new(),
        Value::String(s) => s.clone(),
        Value::Number(n) => n.as_f64().map(|x| super::text_of(&jn(x)).unwrap_or_default()).unwrap_or_default(),
        other => other.to_string(),
    }
}

/// parseHiringPosts: top-level posts in a hiring thread that are the company's (first field is its name, or it
/// links its domain).
pub fn parse_hiring_posts(body: &Value, thread: &HnThread, names: &[String], domain: &str) -> Vec<HnHiringPost> {
    let want = wanted(names);
    let mut out = Vec::new();
    for h in hits(body) {
        let Some(id) = h["objectID"].as_str() else { continue };
        if js_string(&h["parent_id"]) != thread.id {
            continue;
        }
        let (Some(comment), Some(created_at)) = (h["comment_text"].as_str(), h["created_at"].as_str()) else { continue };
        let text = decode(comment);
        let first_line = text.split('\n').map(trim).find(|l| !l.is_empty()).unwrap_or_default().to_string();
        let first_field = js_re!(r"\s+\|\s*|\s*\|\s+|\|").split(&first_line).next().unwrap_or_default().to_string();
        let first = trim(&js_re!(r"\s*\((?:yc|ycombinator)[^)]*\)\s*$", i).replace(&first_field, "")).to_string();
        let links_domain = js_re!(r#"https?://[^\s<>"')]+"#, i).find_iter(&text).any(|m| on_domain(Some(m.as_str()), domain))
            || js_re!(r"\b((?:[a-z0-9-]+\.)+[a-z]{2,})\b", i).captures_iter(&text).filter_map(|c| bare_domain(&c[1])).any(|d| d == domain);
        if want.contains(&gov_name_keys(&first).1) || links_domain {
            out.push(HnHiringPost { id: id.into(), thread_id: thread.id.clone(), thread: thread.title.clone(), first_line: cut(&first_line, 200), created_at: created_at.into() });
        }
    }
    out
}

/// readHackerNews: stories linking the domain in the last two years, Launch HN posts naming the company, and its
/// posts in the latest two hiring threads.
pub async fn read_hacker_news(domain: &str, names: &[String], d: &SourceDeps<'_>) -> Result<HnReading, String> {
    let now = (d.now)();
    let since = ((now - HN_DAYS * DAY_MS) / 1000.0).floor() as i64;
    let day: String = iso(now).chars().take(10).collect();
    let fields = "attributesToRetrieve=title,url,points,num_comments,created_at,_tags&attributesToHighlight=none";
    let path = format!("/search_by_date?query={}&tags=story&restrictSearchableAttributes=url&typoTolerance=false&numericFilters={}&hitsPerPage=100&{fields}", encode_uri_component(domain), encode_uri_component(&format!("created_at_i>{since}")));
    let (stories_body, _) = cached_lookup(d.db, &format!("hn:stories:v1:{domain}:{day}"), DAY_MS, || algolia(&path, d), None).await?;
    let mut stories = parse_domain_stories(&stories_body, domain);
    let name = wanted(names).into_iter().next();
    let mut hiring = Vec::new();
    if let Some(name) = &name {
        let path = format!("/search?query={}&tags=launch_hn&restrictSearchableAttributes=title&typoTolerance=false&hitsPerPage=20&{fields}", encode_uri_component(name));
        let (launch_body, _) = cached_lookup(d.db, &format!("hn:launch:v1:{name}:{day}"), DAY_MS, || algolia(&path, d), None).await?;
        for s in parse_named_launches(&launch_body, names) {
            if !stories.iter().any(|x| x.id == s.id) {
                stories.push(s);
            }
        }
        let threads_path = "/search_by_date?tags=story,author_whoishiring&hitsPerPage=6&attributesToRetrieve=title,created_at&attributesToHighlight=none";
        let (threads_body, _) = cached_lookup(d.db, &format!("hn:hiring-threads:v1:{day}"), DAY_MS, || algolia(threads_path, d), None).await?;
        for thread in parse_hiring_threads(&threads_body).into_iter().take(2) {
            let path = format!("/search?tags={}&query={}&hitsPerPage=50&attributesToRetrieve=comment_text,parent_id,created_at&attributesToHighlight=none", encode_uri_component(&format!("comment,story_{}", thread.id)), encode_uri_component(name));
            let (value, _) = cached_lookup(d.db, &format!("hn:hiring:v1:{}:{name}:{day}", thread.id), DAY_MS, || algolia(&path, d), None).await?;
            hiring.extend(parse_hiring_posts(&value, &thread, names, domain));
        }
    }
    stories.sort_by(|a, b| locale_compare(&b.created_at, &a.created_at));
    Ok(HnReading { stories, hiring })
}

fn item_url(id: &str) -> String {
    format!("https://news.ycombinator.com/item?id={id}")
}

fn seen_of(prev: Option<&Value>) -> Vec<String> {
    prev.map(|p| super::strings(&p["seen"])).unwrap_or_default()
}

/// A number as JavaScript writes it in text.
fn num_text(x: f64) -> String {
    super::text_of(&jn(x)).unwrap_or_else(|| "NaN".into())
}

/// hackerNewsSignals: launches, hiring posts and popular stories not seen before (on the first look, from the last
/// 45 days); at most 3.
pub fn hacker_news_signals(r: &HnReading, prev: Option<&Value>, now: f64) -> Vec<SignalDraft> {
    let seen = seen_of(prev);
    let recent = |at: &str| prev.is_some() || date_parse(at).is_some_and(|t| now - t <= HN_FIRST_DAYS * DAY_MS);
    let mut out: Vec<SignalDraft> = Vec::new();
    for s in &r.stories {
        if seen.contains(&s.id) || !recent(&s.created_at) {
            continue;
        }
        if s.kind == "story" && s.points < HN_POPULAR_POINTS {
            continue;
        }
        let launch = s.kind != "story";
        let lead = if !launch {
            "On Hacker News"
        } else if s.kind == "launch" {
            "Launched on Hacker News"
        } else {
            "Showed on Hacker News"
        };
        let bare_title = js_re!(r"^(launch|show) hn:\s*", i).replace(&s.title, "");
        let mut sig = SignalDraft::new(
            if launch { "launch" } else { "news" },
            cut(&format!("{lead}: {bare_title} ({} points)", num_text(s.points)), 300),
            json!({ "item": s.id, "title": s.title, "url": s.url, "points": jn(s.points), "comments": jn(s.comments), "kind": s.kind }),
        );
        sig.reason = Some(if launch { format!("{} post", if s.kind == "launch" { "Launch HN" } else { "Show HN" }) } else { format!("Hacker News story with {} points", num_text(s.points)) });
        sig.strength = Some(match s.kind.as_str() {
            "launch" => 0.65,
            "show" => 0.55,
            _ => 0.45,
        });
        sig.event_at = Some(s.created_at.clone());
        sig.source = Some("hackernews".into());
        sig.source_url = Some(item_url(&s.id));
        sig.dedupe_key = Some(format!("hackernews:{}", s.id));
        out.push(sig);
    }
    for p in &r.hiring {
        if seen.contains(&p.id) || !recent(&p.created_at) {
            continue;
        }
        let month = js_re!(r"\(([^)]+)\)\s*$").captures(&p.thread).map(|c| c[1].to_string()).unwrap_or_else(|| p.created_at.chars().take(7).collect());
        let mut sig = SignalDraft::new("hiring", cut(&format!("Hiring on Hacker News ({month}): {}", p.first_line), 300), json!({ "item": p.id, "thread": p.thread, "thread_id": p.thread_id, "first_line": p.first_line }));
        sig.reason = Some(format!("Posted in \"Who is hiring?\" ({month})"));
        sig.strength = Some(0.65);
        sig.event_at = Some(p.created_at.clone());
        sig.source = Some("hackernews".into());
        sig.source_url = Some(item_url(&p.id));
        sig.dedupe_key = Some(format!("hackernews:{}", p.id));
        out.push(sig);
    }
    out.sort_by(|a, b| {
        let (sa, sb) = (a.strength.unwrap_or(0.0), b.strength.unwrap_or(0.0));
        sb.partial_cmp(&sa).unwrap_or(std::cmp::Ordering::Equal).then_with(|| locale_compare(b.event_at.as_deref().unwrap_or("null"), a.event_at.as_deref().unwrap_or("null")))
    });
    out.truncate(3);
    out
}

/// hackerNewsState: every item id seen so far (capped).
pub fn hacker_news_state(r: &HnReading, prev: Option<&Value>, at: &str) -> Value {
    let mut seen: Vec<String> = Vec::new();
    for id in seen_of(prev).into_iter().chain(r.stories.iter().map(|s| s.id.clone())).chain(r.hiring.iter().map(|h| h.id.clone())) {
        if !seen.contains(&id) {
            seen.push(id);
        }
    }
    json!({ "seen": seen[seen.len().saturating_sub(HN_KEEP)..], "at": at })
}

/// company-sources.ts runHackerNewsSource.
pub async fn run(site: &SiteInfo, prev: Option<&Value>, d: &SourceDeps<'_>) -> Result<SourceRun, String> {
    let names = gov_names(site.company.name.as_deref(), site.company.legal_name.as_deref());
    let reading = read_hacker_news(&site.domain, &names, d).await?;
    let now = (d.now)();
    let before = prev.filter(|p| p["seen"].is_array());
    Ok(SourceRun { signals: hacker_news_signals(&reading, before, now), state: hacker_news_state(&reading, before, &iso(now)), ..Default::default() })
}

#[cfg(test)]
mod tests {
    use std::sync::Arc;

    use super::super::free_sources::SiteCompany;
    use super::super::intent_watch::Pacer;
    use super::*;
    use crate::tasks::http::fake::FakeHttp;
    use crate::tasks::http::{HttpRequest, HttpResponse};

    const NOW: f64 = 1_795_000_000_000.0; // 2026-11-18

    fn answer(r: &HttpRequest) -> Value {
        if r.url.contains("restrictSearchableAttributes=url") {
            json!({ "hits": [
                { "objectID": "1", "title": "Acme 2.0 is out", "url": "https://www.acme.io/blog/2", "points": 250, "num_comments": 80, "created_at": "2026-11-10T10:00:00.000Z", "_tags": ["story"] },
                { "objectID": "2", "title": "Lorekit", "url": "https://lorekit.io/", "points": 500, "created_at": "2026-11-10T10:00:00.000Z" },
                { "objectID": "3", "title": "Small story", "url": "https://acme.io/x", "points": 3, "created_at": "2026-11-11T10:00:00.000Z" }
            ] })
        } else if r.url.contains("tags=launch_hn") {
            json!({ "hits": [{ "objectID": "4", "title": "Launch HN: Acme (YC W25) – Robots for everyone", "points": 90, "created_at": "2026-11-12T10:00:00.000Z", "_tags": ["story", "launch_hn"] }] })
        } else if r.url.contains("author_whoishiring") {
            json!({ "hits": [{ "objectID": "900", "title": "Ask HN: Who is hiring? (November 2026)", "created_at": "2026-11-01T15:00:00.000Z" }, { "objectID": "800", "title": "Ask HN: Who wants to be hired? (November 2026)", "created_at": "2026-11-01T15:00:00.000Z" }] })
        } else if r.url.contains("story_900") {
            json!({ "hits": [
                { "objectID": "901", "parent_id": 900, "comment_text": "Acme | Robotics engineer | Remote<p>We build robots.", "created_at": "2026-11-02T10:00:00.000Z" },
                { "objectID": "902", "parent_id": 901, "comment_text": "Acme | reply", "created_at": "2026-11-02T11:00:00.000Z" }
            ] })
        } else {
            json!({ "hits": [] })
        }
    }

    #[test]
    fn launches_hiring_and_popular_stories_are_signals_once() {
        tauri::async_runtime::block_on(async {
            let http = FakeHttp::new(|r| Ok(HttpResponse { status: 200, headers: vec![], body: answer(r).to_string().into_bytes() }));
            let pace = Pacer::instant();
            let d = SourceDeps { http: &*http, db: None, sleep: Arc::new(|_| Box::pin(async {})), now: Arc::new(|| NOW), pace: &pace };
            let site = SiteInfo { domain: "acme.io".into(), company: SiteCompany { name: Some("Acme".into()), ..Default::default() }, ..Default::default() };
            let r = run(&site, None, &d).await.unwrap();
            let keys: Vec<_> = r.signals.iter().map(|s| (s.kind.clone(), s.dedupe_key.clone().unwrap())).collect();
            assert_eq!(keys, vec![("launch".into(), "hackernews:4".into()), ("hiring".into(), "hackernews:901".into()), ("news".into(), "hackernews:1".into())]);
            assert_eq!(r.signals[0].title, "Launched on Hacker News: Acme (YC W25) – Robots for everyone (90 points)");
            assert_eq!(r.signals[1].title, "Hiring on Hacker News (November 2026): Acme | Robotics engineer | Remote");
            assert_eq!(r.state["seen"], json!(["4", "3", "1", "901"]));
            // Next week nothing is new.
            let again = run(&site, Some(&r.state), &d).await.unwrap();
            assert!(again.signals.is_empty());
            assert_eq!(again.state["seen"], r.state["seen"]);
        });
    }

    #[test]
    fn a_refusal_is_an_error() {
        tauri::async_runtime::block_on(async {
            let http = FakeHttp::status(429);
            let pace = Pacer::instant();
            let d = SourceDeps { http: &*http, db: None, sleep: Arc::new(|_| Box::pin(async {})), now: Arc::new(|| NOW), pace: &pace };
            let site = SiteInfo { domain: "acme.io".into(), ..Default::default() };
            assert_eq!(run(&site, None, &d).await.unwrap_err(), "Hacker News search asked us to slow down (429).");
        });
    }
}
