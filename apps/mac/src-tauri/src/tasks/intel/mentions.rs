//! Reddit and LinkedIn mentions through web search: packages/leads/src/intel-sources/mentions.ts (the searches, the
//! company signals from their results, the posts that are about switching or looking for a provider), intel/monitor.ts
//! cleanMonitor's competitors and competitorsToWatch, and apps/worker/src/tasks/mention-watch.ts (the `mention_watch`
//! kind). Search-result titles, snippets, links and dates only: Reddit's API is never used and LinkedIn pages are
//! never fetched. Every search goes through the one web-search service (search.rs: shared cache, the workspace's
//! monthly cap and the mentions' daily cap).

use serde_json::{json, Value};

use super::news::{filer_key, headline_names, monitor_words, news_date};
use super::search::{load_search_keys, SearchFail, WebSearch};
use super::signals::{insert_signals, load_intel_flags, load_intent_context, mark_checked, mention_searches_left, record_source_run, track_source_run, workspace_competitors, SignalDraft, SourceRun};
use super::sources::{iso, js_date, real_now, Now};
use super::words::{term_matches, Term};
use super::{cut, squash, text_of, trim};
use crate::js_re;
use crate::tasks::{TaskCtx, TaskError, TaskFuture, TaskResult};

fn quote(s: &str) -> String {
    let s = js_re!(r#"["\\]"#).replace_all(s, " ");
    format!("\"{}\"", trim(&squash(&s)))
}

/// The `after:` date: the first day of the month `days` ago, so a query stays the same (and cached) for weeks.
pub fn after_date(now: f64, days: f64) -> String {
    let d = iso(now - days * 86_400_000.0);
    format!("{}-01", &d[..7])
}

#[derive(Debug, Clone, PartialEq)]
pub struct CompanyQuery {
    pub use_: &'static str,
    pub kind: &'static str,
    pub query: String,
}

/// The four searches for one company: Reddit, LinkedIn jobs, LinkedIn appointment posts, appointment news.
pub fn company_mention_queries(name: &str, now: f64) -> Vec<CompanyQuery> {
    let n = quote(name);
    let after = format!("after:{}", after_date(now, 90.0));
    vec![
        CompanyQuery { use_: "reddit", kind: "web", query: format!("site:reddit.com {n} {after}") },
        CompanyQuery { use_: "linkedin_jobs", kind: "web", query: format!("site:linkedin.com/jobs {n} {after}") },
        CompanyQuery { use_: "linkedin_posts", kind: "web", query: format!("site:linkedin.com/posts {n} (appointed OR \"joins as\" OR \"joined\" OR \"new role\" OR \"excited to announce\") {after}") },
        CompanyQuery { use_: "news", kind: "news", query: format!("{n} (appoints OR appointed OR names OR hires) (CEO OR CFO OR CTO OR COO OR CMO OR chief OR president OR \"vice president\")") },
    ]
}

#[derive(Debug, Clone, PartialEq)]
pub struct TopicQuery {
    pub platform: &'static str,
    pub kind: &'static str,
    pub topic: String,
    pub query: String,
}

/// The workspace's topic searches: switching away from each competitor (Reddit), and asking for a provider of each
/// offer term (Reddit and LinkedIn posts).
pub fn topic_queries(competitors: &[String], terms: &[Term], now: f64) -> Vec<TopicQuery> {
    let after = format!("after:{}", after_date(now, 60.0));
    let mut out = Vec::new();
    for c in competitors.iter().take(5) {
        let full = quote(c);
        let q = &full[1..full.len() - 1];
        if super::len16(q) < 3 {
            continue;
        }
        out.push(TopicQuery { platform: "reddit", kind: "switching", topic: c.clone(), query: format!("site:reddit.com (\"alternative to {q}\" OR \"switching from {q}\" OR \"{q} alternatives\" OR \"moving away from {q}\" OR \"replace {q}\") {after}") });
    }
    for t in terms.iter().take(4) {
        let p = quote(&t.phrase);
        out.push(TopicQuery { platform: "reddit", kind: "looking", topic: t.phrase.clone(), query: format!("site:reddit.com (\"looking for\" OR \"recommend\" OR \"recommendations\" OR \"any suggestions\") {p} {after}") });
        out.push(TopicQuery { platform: "linkedin", kind: "looking", topic: t.phrase.clone(), query: format!("site:linkedin.com/posts (\"looking for\" OR \"recommendations for\" OR \"can anyone recommend\") {p} {after}") });
    }
    out
}

/// A result's link without tracking parts, for de-duplication (Reddit and LinkedIn only).
pub fn mention_url_key(url: &str) -> Option<String> {
    let u = url::Url::parse(url).ok()?;
    let host = u.host_str()?.to_lowercase();
    let host = js_re!(r"^(www|old|new|[a-z]{2})\.(reddit\.com|linkedin\.com)$").replace(&host, "$2").into_owned();
    if !js_re!(r"(^|\.)(reddit\.com|linkedin\.com)$").is_match(&host) {
        return None;
    }
    Some(format!("{host}{}", js_re!(r"/+$").replace(u.path(), "").to_lowercase()))
}

fn platform_of(url: &str) -> Option<&'static str> {
    let k = mention_url_key(url)?;
    if k.starts_with("reddit.com") {
        Some("reddit")
    } else if k.starts_with("linkedin.com") {
        Some("linkedin")
    } else {
        None
    }
}

const MAX_AGE_DAYS: f64 = 180.0;

fn recent(iso: Option<&str>, now: f64) -> bool {
    match iso {
        None => true,
        Some(d) => js_date(d).is_some_and(|t| now - t <= MAX_AGE_DAYS * 86_400_000.0),
    }
}

/// True when a result names the company (title or snippet) and its name is distinctive enough to trust.
pub fn names_company(title: &str, snippet: &str, name: &str) -> bool {
    let key = filer_key(name);
    if key.is_empty() || key.replace(' ', "").len() < 4 {
        return false;
    }
    headline_names(title, name) || headline_names(snippet, name)
}

fn appointment(s: &str) -> bool {
    js_re!(r"\b(appoint(s|ed|ment)?|names?|named|hires?|hired|joins? as|joined .* as|welcomes?|promoted|new (ceo|cfo|cto|coo|cmo|chief|president))\b", i).is_match(s)
}

fn exec(s: &str) -> bool {
    js_re!(r"\b(ceo|cfo|cto|coo|cmo|cro|cio|ciso|chief|president|vice[- ]president|vp|managing director|head of|director)\b", i).is_match(s)
}

/// A batch of results for one of the company's searches.
pub struct Batch {
    pub use_: String,
    pub query: String,
    /// Search results or news articles, as JSON.
    pub results: Vec<Value>,
}

/// Company signals from the results of the company's searches: observed mentions with their links and dates.
pub fn company_mention_signals(name: &str, batches: &[Batch], now: f64, terms: &[Term]) -> Vec<SignalDraft> {
    let mut out = Vec::new();
    let mut seen = std::collections::HashSet::new();
    for b in batches {
        for r in &b.results {
            let url = r["url"].as_str().unwrap_or("");
            let raw_date = r["date"].as_str().or(r["at"].as_str());
            let date = news_date(raw_date, now);
            if url.is_empty() || !recent(date.as_deref(), now) {
                continue;
            }
            let title = r["title"].as_str().unwrap_or("");
            let snippet = r["snippet"].as_str().unwrap_or("");
            let mut detail = json!({ "title": cut(title, 200), "snippet": cut(snippet, 300), "result_date": r["date"].as_str(), "query": cut(&b.query, 300), "verification": "observed" });
            let mut add = |kind: &str, title_: String, reason: String, extra: Value, strength: f64, source: &str, key: String| {
                if let (Some(d), Some(x)) = (detail.as_object_mut(), extra.as_object()) {
                    for (k, v) in x {
                        d.insert(k.clone(), v.clone());
                    }
                }
                let mut s = SignalDraft::new(kind, cut(&title_, 300), detail.clone());
                s.reason = Some(reason);
                s.strength = Some(strength);
                s.event_at = date.clone();
                s.source = Some(source.into());
                s.source_url = Some(url.into());
                s.dedupe_key = Some(cut(&key, 300));
                out.push(s);
            };
            if b.use_ == "news" {
                if !headline_names(title, name) || !appointment(title) || !exec(title) {
                    continue;
                }
                let key = format!("news:{}", js_re!(r"[?#].*$").replace(&url.to_lowercase(), ""));
                if !seen.insert(key.clone()) {
                    continue;
                }
                add("leadership", format!("Appointment news: {title}"), "Leadership appointment in the news".into(), json!({ "platform": "news", "publisher": r["publisher"].as_str() }), 0.75, "serper_news", key);
                continue;
            }
            let (Some(platform), Some(key)) = (platform_of(url), mention_url_key(url)) else { continue };
            if seen.contains(&key) || !names_company(title, snippet, name) {
                continue;
            }
            match b.use_.as_str() {
                "reddit" => {
                    if platform != "reddit" {
                        continue;
                    }
                    let complaint = js_re!(r"\b(scam|terrible|awful|worst|horrible|nightmare|complain(t|ts|ed|ing)?|disappointed|frustrat(ed|ing)|avoid|rip[- ]?off|refund|cancel(l?ed|l?ing)? (my|our) (subscription|account|plan)|support (is|was) (useless|terrible|awful|non[- ]existent)|outage|down again|switching (from|away)|alternative to|moving away from|leaving)\b", i).is_match(&format!("{title} {snippet}"));
                    seen.insert(key.clone());
                    let (t, reason) = if complaint { ("Complaint on Reddit", "Complaint about them on Reddit") } else { ("Mentioned on Reddit", "Discussed on Reddit") };
                    add("mention", format!("{t}: {title}"), reason.into(), json!({ "platform": platform, "complaint": complaint }), if complaint { 0.55 } else { 0.35 }, "serper_reddit", format!("mention:{key}"));
                }
                "linkedin_jobs" => {
                    let Some(m) = js_re!(r"^(.{2,120}?)\s+hiring\s+(.{2,140}?)(?:\s+in\s+(.{2,120}?))?\s*(?:\|\s*LinkedIn)?$", i).captures(title) else { continue };
                    if platform != "linkedin" || !headline_names(&m[1], name) {
                        continue;
                    }
                    let role = trim(&m[2]).to_string();
                    let place = m.get(3).map(|x| trim(x.as_str()).to_string());
                    let fits: Vec<String> = terms.iter().filter(|t| term_matches(t, &format!("{role} {snippet}"))).map(|t| t.phrase.clone()).collect();
                    seen.insert(key.clone());
                    let title_ = format!("LinkedIn job post: {role}{}", place.as_ref().map(|p| format!(" ({p})")).unwrap_or_default());
                    let reason = if fits.is_empty() { cut(&format!("Hiring: {role}"), 200) } else { format!("Hiring for a role that mentions {}", fits.iter().take(2).cloned().collect::<Vec<_>>().join(", ")) };
                    let strength = if fits.is_empty() { 0.55 } else { 0.75 };
                    add("hiring", title_, reason, json!({ "platform": platform, "role": role, "location": place, "matched_terms": fits }), strength, "serper_linkedin", format!("linkedin_job:{key}"));
                }
                "linkedin_posts" => {
                    let all = format!("{title} {snippet}");
                    if platform != "linkedin" || !appointment(&all) || !exec(&all) {
                        continue;
                    }
                    seen.insert(key.clone());
                    add("leadership", format!("Appointment post on LinkedIn: {title}"), "Leadership appointment posted on LinkedIn".into(), json!({ "platform": platform }), 0.6, "serper_linkedin", format!("linkedin_post:{key}"));
                }
                _ => {}
            }
        }
    }
    out
}

#[derive(Debug, Clone, PartialEq)]
pub struct MarketMention {
    pub platform: &'static str,
    pub kind: &'static str,
    pub topic: String,
    pub title: String,
    pub snippet: String,
    pub url: String,
    pub url_key: String,
    pub posted_at: Option<String>,
    pub query: String,
}

impl MarketMention {
    pub fn to_json(&self) -> Value {
        json!({ "platform": self.platform, "kind": self.kind, "topic": self.topic, "title": self.title, "snippet": self.snippet, "url": self.url, "urlKey": self.url_key, "postedAt": self.posted_at, "query": self.query })
    }
}

/// The posts in a topic search that really are about switching or looking for a provider.
pub fn market_mentions(q: &TopicQuery, results: &[Value], now: f64, terms: &[Term]) -> Vec<MarketMention> {
    let mut out = Vec::new();
    for r in results {
        let url = r["url"].as_str().unwrap_or("");
        let (title, snippet) = (r["title"].as_str().unwrap_or(""), r["snippet"].as_str().unwrap_or(""));
        let posted_at = news_date(r["date"].as_str(), now);
        let (Some(platform), Some(url_key)) = (platform_of(url), mention_url_key(url)) else { continue };
        if platform != q.platform || !recent(posted_at.as_deref(), now) {
            continue;
        }
        let all = format!("{title} {snippet}");
        if q.kind == "switching" {
            let switching = js_re!(r"\b(alternative(s)? to|alternatives\b|switch(ing|ed)? (from|away)|moving (away )?from|migrat(e|ing) (from|away)|replace|replacing|leaving|ditch(ing)?|cancel(l?ing|l?ed))\b", i);
            if !switching.is_match(&all) || !super::js_regex(&format!(r"\b{}\b", regex::escape(&q.topic)), true).is_match(&all) {
                continue;
            }
        } else {
            let looking = js_re!(r"\b(looking for|recommend(ation|ations|ed)?|any suggestions|suggest(ions)?|can anyone|who do you use|what do you use|need (a|an)|searching for|in the market for)\b", i);
            let term = terms.iter().find(|t| t.phrase == q.topic);
            if !looking.is_match(&all) || !term.is_some_and(|t| term_matches(t, &all)) {
                continue;
            }
        }
        out.push(MarketMention { platform, kind: q.kind, topic: cut(&q.topic, 120), title: cut(title, 300), snippet: cut(snippet, 500), url: cut(url, 2000), url_key, posted_at, query: cut(&q.query, 500) });
    }
    out
}

/// The competitors to use: the monitoring rules' choice (by domain), else every one the workspace has.
pub fn competitors_to_watch(monitor: &Value, all: &[(String, String)]) -> Vec<(String, String)> {
    let chosen = monitor_words(&monitor["competitors"], false, true);
    if chosen.is_empty() {
        return all.to_vec();
    }
    let strip = |d: &str| d.strip_prefix("www.").unwrap_or(d).to_string();
    let wanted: std::collections::HashSet<String> = chosen.iter().map(|d| strip(d)).collect();
    all.iter().filter(|(d, _)| wanted.contains(&strip(&d.to_lowercase()))).cloned().collect()
}

// ---------------------------------------------------------------- the task (apps/worker/src/tasks/mention-watch.ts)

pub const MENTION_COMPANIES_PER_WORKSPACE: i64 = 50;
pub const MENTION_STALE: &str = "6 days";

#[derive(Clone)]
pub struct MentionOpts {
    pub now: Now,
}

impl Default for MentionOpts {
    fn default() -> Self {
        MentionOpts { now: real_now() }
    }
}

pub fn mention_watch(ctx: TaskCtx, payload: Value) -> TaskFuture {
    Box::pin(async move {
        let c = ctx.clone();
        track_source_run(&c, "mention_watch", &payload.clone(), |run| run_mention_watch(ctx, run, MentionOpts::default())).await
    })
}

async fn left(ctx: &TaskCtx, ws: &str) -> Result<f64, TaskError> {
    let mut q = ctx.db.as_service().await?;
    let n = mention_searches_left(&q, ws).await?;
    q.commit().await?;
    Ok(n)
}

pub(crate) async fn run_mention_watch(ctx: TaskCtx, run: SourceRun, o: MentionOpts) -> TaskResult {
    let now = || (o.now)();
    let (on, keys) = {
        let mut q = ctx.db.as_service().await?;
        let on = load_intel_flags(&q).await?.contains("social");
        q.commit().await?;
        let mut q = ctx.db.as_service().await?;
        let keys = load_search_keys(&q, &ctx.env).await?;
        q.commit().await?;
        (on, keys)
    };
    if !on || !keys.any() {
        ctx.log.info("mention watch: off (switch off or no search key)", None);
        run.report("Nothing to do", Some(if on { "No web search key is set." } else { "Reddit and LinkedIn mentions are switched off." }), None).await;
        return Ok(());
    }
    let (mut n_ws, mut left_at_end, mut topic_posts, mut companies, mut signals, mut stopped) = (0u64, 0f64, 0u64, 0u64, 0u64, 0u64);
    let workspaces: Vec<String> = ctx.db.service_rows("select id from public.workspaces where suspended_at is null order by id", &[]).await?.iter().filter_map(|r| text_of(&r["id"])).collect();
    let share = 100.0 / workspaces.len().max(1) as f64;
    for (wi, ws) in workspaces.iter().enumerate() {
        if ctx.stopping() {
            break;
        }
        run.report("Searching Reddit and LinkedIn for your topics", Some(&format!("Workspace {} of {}; each search waits for Google's answer", wi + 1, workspaces.len())), Some(wi as f64 * share)).await;
        let intent = {
            let mut q = ctx.db.as_service().await?;
            let i = load_intent_context(&q, ws).await?;
            q.commit().await?;
            i
        };
        let want_companies = !(intent.off.contains("mention") && intent.off.contains("hiring") && intent.off.contains("leadership"));
        if left(&ctx, ws).await? < 1.0 {
            stopped += 1;
            continue;
        }
        n_ws += 1;
        let search = WebSearch { db: &ctx.db, http: &*ctx.http, keys: &keys, workspace: ws.clone(), now: o.now.clone() };
        let mut capped = false;

        // 1. Topics (third-party intent); the monitoring rules may narrow the competitors watched.
        let competitors: Vec<String> = {
            let mut q = ctx.db.as_service().await?;
            let monitor = q.row("select monitor from public.intent_settings where workspace_id = $1", &[json!(ws)]).await?.map(|r| r["monitor"].clone()).unwrap_or(Value::Null);
            let all = workspace_competitors(&q, ws).await?;
            q.commit().await?;
            competitors_to_watch(&monitor, &all).into_iter().map(|c| c.1).collect()
        };
        for tq in topic_queries(&competitors, &intent.terms, now()) {
            if capped || ctx.stopping() {
                break;
            }
            let results = match search.run(super::search::Kind::Web, &tq.query, "mentions").await {
                Ok(r) => r,
                Err(SearchFail::Budget) => {
                    capped = true;
                    continue;
                }
                Err(SearchFail::Failed(e)) => {
                    ctx.log.warn("mention watch: topic search failed", Some(json!({ "error": cut(&e, 200) })));
                    continue;
                }
            };
            let posts = market_mentions(&tq, &results, now(), &intent.terms);
            let mut q = ctx.db.as_service().await?;
            for m in &posts {
                let r = q
                    .query(
                        "insert into public.market_mentions (workspace_id, platform, kind, topic, title, snippet, url, url_key, posted_at, query)
               values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) on conflict (workspace_id, url_key) do nothing returning id",
                        &[json!(ws), json!(m.platform), json!(m.kind), json!(m.topic), json!(m.title), json!(m.snippet), json!(m.url), json!(cut(&m.url_key, 500)), json!(m.posted_at), json!(m.query)],
                    )
                    .await?;
                topic_posts += r.len() as u64;
            }
            q.commit().await?;
        }
        if !want_companies {
            continue;
        }

        // 2. Watched companies, least recently checked first, while the day's searches last.
        let targets = ctx
            .db
            .service_rows("select workspace_id, company_id, name, state from public.intent_watch_targets('social', $1, $1, $2::interval) where workspace_id = $3", &[json!(MENTION_COMPANIES_PER_WORKSPACE), json!(MENTION_STALE), json!(ws)])
            .await?;
        let nt = targets.len();
        for (ti, t) in targets.iter().enumerate() {
            if capped || ctx.stopping() {
                break;
            }
            let name = t["name"].as_str().unwrap_or("").to_string();
            let company = text_of(&t["company_id"]).unwrap_or_default();
            run.report("Searching for mentions of watched companies", Some(&format!("{name}, {} of {nt} (four searches a company, within the daily cap)", ti + 1)), Some((wi as f64 + (ti + 1) as f64 / nt.max(1) as f64) * share)).await;
            if super::len16(trim(&name)) < 3 {
                let mut q = ctx.db.as_service().await?;
                mark_checked(&q, ws, &company, "social", &t["state"], None).await?;
                q.commit().await?;
                continue;
            }
            let mut batches: Vec<Batch> = Vec::new();
            let mut failed: Option<String> = None;
            for cq in company_mention_queries(&name, now()) {
                if capped {
                    break;
                }
                let kind = if cq.kind == "news" { super::search::Kind::News } else { super::search::Kind::Web };
                match search.run(kind, &cq.query, "mentions").await {
                    Ok(results) => batches.push(Batch { use_: cq.use_.into(), query: cq.query.clone(), results }),
                    Err(SearchFail::Budget) => capped = true,
                    Err(SearchFail::Failed(e)) => failed = Some(e),
                }
            }
            // Cut short by the cap: not checked, so it's first in line tomorrow (its searches so far are cached).
            if capped && batches.len() < 4 {
                break;
            }
            companies += 1;
            let found = company_mention_signals(&name, &batches, now(), &intent.terms);
            let mut q = ctx.db.as_service().await?;
            signals += insert_signals(&q, ws, Some(&company), None, &found, &intent.off).await?.len() as u64;
            mark_checked(&q, ws, &company, "social", &json!({ "at": iso(now()), "searches": batches.len() }), failed.as_deref()).await?;
            q.commit().await?;
        }
        if capped {
            stopped += 1;
        }
        left_at_end += left(&ctx, ws).await?;
    }
    let mut q = ctx.db.as_service().await?;
    record_source_run(&q, "serper_mentions", true, None, None, &json!({ "items": companies, "kept": signals })).await?;
    q.commit().await?;
    ctx.log.info("mention watch done", Some(json!({ "workspaces": n_ws, "searches_left_at_end": super::jn(left_at_end), "topic_posts": topic_posts, "companies": companies, "signals": signals, "stopped_by_cap": stopped })));
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::super::super::http::fake::FakeHttp;
    use super::super::super::http::HttpResponse;
    use super::super::super::testkit::{workspace, Kit};
    use super::*;

    fn serper() -> std::sync::Arc<FakeHttp> {
        FakeHttp::new(|r| {
            let body = String::from_utf8(r.body.clone()).unwrap_or_default();
            let organic = if body.contains("site:reddit.com (\\\"looking for\\\"") {
                json!([{ "title": "Looking for payroll software recommendations", "link": "https://www.reddit.com/r/smallbusiness/comments/3/", "snippet": "Need a payroll provider", "date": "1 day ago" }])
            } else if body.contains("site:reddit.com \\\"Acme Robotics Inc\\\"") {
                json!([{ "title": "Acme Robotics support is terrible", "link": "https://www.reddit.com/r/robots/comments/abc/", "snippet": "avoid", "date": "2 days ago" }])
            } else {
                json!([])
            };
            let answer = if r.url.ends_with("/news") { json!({ "news": [] }) } else { json!({ "organic": organic }) };
            Ok(HttpResponse { status: 200, headers: vec![], body: answer.to_string().into_bytes() })
        })
    }

    #[test]
    fn searches_topics_and_companies_once_within_the_caps() {
        let Some(kit) = Kit::start() else { return };
        tauri::async_runtime::block_on(async {
            let (ws, _) = workspace(&kit, "mentions").await;
            kit.owner("insert into public.intent_settings (workspace_id, keywords) values ($1::uuid, '{payroll}')", &[json!(ws)]).await;
            kit.owner("insert into public.companies (workspace_id, name, intent_score) values ($1::uuid, 'Acme Robotics Inc', 40)", &[json!(ws)]).await;
            let http = serper();
            let (ctx, log) = kit.ctx("mention_watch", http.clone(), &[("SERPER_API_KEY", "serper-key")]);
            let run = || {
                let ctx = ctx.clone();
                async move { track_source_run(&ctx.clone(), "mention_watch", &json!({}), |r| run_mention_watch(ctx, r, MentionOpts::default())).await }
            };
            run().await.unwrap();

            let sent = http.requests();
            assert_eq!(sent.len(), 6, "two topic searches and four for the company");
            assert_eq!(sent[0].url, "https://google.serper.dev/search");
            assert!(sent[0].headers.contains(&("x-api-key".into(), "serper-key".into())));
            let first = String::from_utf8(sent[0].body.clone()).unwrap();
            assert!(first.starts_with(r#"{"q":"site:reddit.com ("#) && first.ends_with(r#","num":10}"#), "{first}");
            assert_eq!(sent[5].url, "https://google.serper.dev/news");
            let posts = kit.owner("select platform, kind, topic, url_key from public.market_mentions", &[]).await;
            assert_eq!(posts, vec![json!({ "platform": "reddit", "kind": "looking", "topic": "payroll", "url_key": "reddit.com/r/smallbusiness/comments/3" })]);
            let signals = kit.owner("select kind, source, detail ->> 'complaint' as complaint from public.company_signals", &[]).await;
            assert_eq!(signals, vec![json!({ "kind": "mention", "source": "serper_reddit", "complaint": "true" })]);
            let usage = kit.owner("select purpose, provider, kind, mode, count(*)::int as n from public.web_search_usage group by 1, 2, 3, 4 order by kind", &[]).await;
            assert_eq!(usage, vec![json!({ "purpose": "mentions", "provider": "serper", "kind": "news", "mode": "live", "n": 1 }), json!({ "purpose": "mentions", "provider": "serper", "kind": "web", "mode": "live", "n": 5 })]);
            assert_eq!(kit.owner("select count(*)::int as n from public.web_search_cache", &[]).await[0]["n"], 6);
            assert_eq!(kit.owner("select state ->> 'searches' as n, error from public.company_intent_checks where detector = 'social'", &[]).await, vec![json!({ "n": "4", "error": null })]);
            assert_eq!(kit.owner("select usage from public.intel_source_status where source = 'serper_mentions'", &[]).await, vec![json!({ "usage": { "items": 1, "kept": 1 } })]);
            assert_eq!(log.lock().unwrap().last().unwrap(), r#"info mention_watch: mention watch done {"companies":1,"searches_left_at_end":19,"signals":1,"stopped_by_cap":0,"topic_posts":1,"workspaces":1}"#);

            // Again: the topics come from the cache and the company isn't due: nothing is paid twice.
            run().await.unwrap();
            assert_eq!(http.requests().len(), 6);
            assert_eq!(kit.owner("select count(*)::int as n from public.web_search_usage", &[]).await[0]["n"], 6);
        });
    }

    #[test]
    fn the_daily_cap_stops_a_company_before_it_is_checked() {
        let Some(kit) = Kit::start() else { return };
        tauri::async_runtime::block_on(async {
            let (ws, _) = workspace(&kit, "mentions2").await;
            kit.owner("insert into public.intent_settings (workspace_id, keywords) values ($1::uuid, '{payroll}')", &[json!(ws)]).await;
            kit.owner("insert into public.lead_settings (workspace_id, mention_searches_daily_cap) values ($1::uuid, 3)", &[json!(ws)]).await;
            kit.owner("insert into public.companies (workspace_id, name, intent_score) values ($1::uuid, 'Acme Robotics Inc', 40)", &[json!(ws)]).await;
            let http = serper();
            let (ctx, log) = kit.ctx("mention_watch", http.clone(), &[("SERPER_API_KEY", "serper-key")]);
            track_source_run(&ctx.clone(), "mention_watch", &json!({}), |r| run_mention_watch(ctx.clone(), r, MentionOpts::default())).await.unwrap();
            assert_eq!(http.requests().len(), 3, "the cap is checked before each paid search");
            assert!(kit.owner("select 1 from public.company_intent_checks", &[]).await.is_empty(), "cut short: first in line tomorrow");
            assert!(log.lock().unwrap().last().unwrap().contains(r#""stopped_by_cap":1"#));

            let (ctx, log) = kit.ctx("mention_watch", http.clone(), &[]);
            track_source_run(&ctx.clone(), "mention_watch", &json!({}), |r| run_mention_watch(ctx.clone(), r, MentionOpts::default())).await.unwrap();
            assert_eq!(log.lock().unwrap().clone(), vec!["info mention_watch: mention watch: off (switch off or no search key)".to_string()]);
        });
    }
}
