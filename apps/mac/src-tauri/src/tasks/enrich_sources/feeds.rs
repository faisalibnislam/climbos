//! A company's blog and press feeds (packages/leads/src/feeds.ts discoverFeeds, feedLinksFromHtml, feedSignals,
//! feedState, describeFeeds), read with the watches' feed parser (intel/feeds.rs) through the shared cache.

use std::collections::BTreeSet;

use serde_json::{json, Value};

use super::common::{cached, date_ms, fetch_page, signal, sort_signals, HOUR_MS};
use super::SourceCtx;
use crate::tasks::intel::feeds::{parse_feed, Feed, FEED_TTL_MS};
use crate::tasks::intel::js_regex;
use crate::tasks::intel::news::{classify_headline, news_class_signal};
use crate::tasks::intel::sources::sha256_hex;

pub const COMMON_FEED_PATHS: [&str; 8] = ["/feed", "/rss.xml", "/feed.xml", "/blog/feed", "/atom.xml", "/news/feed", "/index.xml", "/blog/rss.xml"];
const MAX_FEED_PROBES: usize = 4;
const FEED_MAX_AGE_DAYS: f64 = 60.0;
const FEED_FIRST_DAYS: f64 = 14.0;

/// `feedLinksFromHtml(html, pageUrl)`: at most 3 RSS/Atom links from `<link rel="alternate">`.
pub fn feed_links_from_html(html: &str, page_url: &str) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    let base = url::Url::parse(page_url).ok();
    let comments = js_regex("comments?", true);
    let rss = js_regex("rss|atom", true);
    for m in js_regex(r"<link\b[^>]*>", true).find_iter(html) {
        let tag = m.as_str();
        let attr = |name: &str| -> Option<String> {
            let c = js_regex(&format!(r#"\b{name}\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))"#), true).captures(tag)?;
            Some(c.get(1).or(c.get(2)).or(c.get(3)).map(|m| m.as_str().to_string()).unwrap_or_default())
        };
        let rel = attr("rel").unwrap_or_default().to_lowercase();
        let typ = attr("type").unwrap_or_default();
        let href = crate::tasks::intel::trim(&attr("href").unwrap_or_default().replace("&amp;", "&")).to_string();
        if !rel.split(|c: char| crate::tasks::outreach::js::is_space(c)).any(|r| r == "alternate") || !rss.is_match(&typ) || href.is_empty() {
            continue;
        }
        // The title test reads only a double-quoted title, as the TypeScript's first group does.
        let title = js_regex(r#"\btitle\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))"#, true).captures(tag).and_then(|c| c.get(1).map(|m| m.as_str().to_string())).unwrap_or_default();
        if comments.is_match(&href) || comments.is_match(&title) {
            continue;
        }
        let joined = match &base {
            Some(b) => b.join(&href).ok(),
            None => url::Url::parse(&href).ok(),
        };
        if let Some(u) = joined {
            if (u.scheme() == "https" || u.scheme() == "http") && !out.contains(&u.to_string()) {
                out.push(u.to_string());
            }
        }
        if out.len() >= 3 {
            break;
        }
    }
    out
}

/// `readFeed(url, { cache })` (6 hours; a missing feed remembered a day).
pub async fn read_feed(ctx: &SourceCtx, url: &str) -> Result<Option<Feed>, String> {
    let (c2, u2) = (ctx.clone(), url.to_string());
    let ttl = |v: &Value| if v.get("missing").is_some() { 24.0 * HOUR_MS } else { FEED_TTL_MS };
    let (value, _) = cached(
        ctx,
        &format!("feed:v1:{url}"),
        FEED_TTL_MS,
        || async move {
            let res = fetch_page(&c2, &u2, Some("application/rss+xml,application/atom+xml,application/xml;q=0.9,text/xml;q=0.8,*/*;q=0.1"), 8_000, 2_000_000).await?;
            Ok(if res.status >= 400 { None } else { parse_feed(&res.body, &res.url) }.map(|f| f.to_json()).unwrap_or(json!({ "missing": true })))
        },
        Some(&ttl),
    )
    .await?;
    Ok(if value.get("missing").is_some() { None } else { Some(Feed::from_json(&value)) })
}

/// `discoverFeeds({ url, html, linked }, { cache, isAllowed })`.
pub async fn discover_feeds(ctx: &SourceCtx, home_url: &str, html: Option<&str>, linked: &[String], is_allowed: Option<&(dyn Fn(&str) -> bool + Sync)>) -> Vec<Feed> {
    let mut all: Vec<String> = Vec::new();
    for l in linked.iter().cloned().chain(html.map(|h| feed_links_from_html(h, home_url)).unwrap_or_default()) {
        if !all.contains(&l) {
            all.push(l);
        }
    }
    all.truncate(3);
    let mut out = Vec::new();
    for url in &all {
        if let Ok(Some(f)) = read_feed(ctx, url).await {
            out.push(f);
        }
        if out.len() >= 2 {
            return out;
        }
    }
    if !out.is_empty() || !all.is_empty() {
        return out;
    }
    let Ok(origin) = url::Url::parse(home_url).map(|u| u.origin().ascii_serialization()) else { return out };
    for path in COMMON_FEED_PATHS.iter().take(MAX_FEED_PROBES) {
        let url = format!("{origin}{path}");
        if is_allowed.is_some_and(|f| !f(&url)) {
            continue;
        }
        if let Ok(Some(f)) = read_feed(ctx, &url).await {
            return vec![f];
        }
    }
    out
}

/// `feedSignals(feeds, prev, { now })`; `prev` is `{ latest }` or None.
pub fn feed_signals(feeds: &[Feed], prev: Option<Option<&str>>, now: f64) -> Vec<Value> {
    let oldest = now - FEED_MAX_AGE_DAYS * 86_400_000.0;
    let since = match prev {
        Some(latest) => match latest.filter(|l| !l.is_empty()) {
            Some(l) => date_ms(l).unwrap_or(f64::NAN),
            None => oldest,
        },
        None => now - FEED_FIRST_DAYS * 86_400_000.0,
    };
    let press_re = js_regex("press|news|announce|media", true);
    let mut out = Vec::new();
    let mut seen: BTreeSet<String> = BTreeSet::new();
    for feed in feeds {
        let press = press_re.is_match(&feed.url) || press_re.is_match(feed.title.as_deref().unwrap_or(""));
        for p in &feed.posts {
            let Some(published) = p.published.as_deref().filter(|s| !s.is_empty()) else { continue };
            let t = date_ms(published).unwrap_or(f64::NAN);
            // NaN comparisons are false in JavaScript, so an unreadable date passes these checks.
            if t <= since || t < oldest || t > now + 86_400_000.0 {
                continue;
            }
            if !seen.insert(p.link.clone()) {
                continue;
            }
            let classes = classify_headline(&p.title);
            if classes.is_empty() && !press {
                continue;
            }
            let (kind, strength, reason) = if classes.is_empty() {
                news_class_signal("other")
            } else {
                let mut ks: Vec<(&str, f64, &str)> = classes.iter().map(|c| news_class_signal(c)).collect();
                ks.sort_by(|a, b| b.1.partial_cmp(&a.1).unwrap_or(std::cmp::Ordering::Equal));
                ks[0]
            };
            let headline = if crate::tasks::intel::len16(&p.title) > 140 {
                let h = crate::tasks::intel::cut(&p.title, 139);
                format!("{}…", js_regex(r"\s+\S*$", false).replace(&h, ""))
            } else {
                p.title.clone()
            };
            let reason = if classes.is_empty() { "Announced on their site".to_string() } else { js_regex("^In the news", false).replace(reason, "Announced").into_owned() };
            out.push(signal(
                kind,
                &crate::tasks::intel::cut(&format!("{}: {headline}", if press { "In their newsroom" } else { "On their blog" }), 300),
                &crate::tasks::intel::cut(&reason, 200),
                json!({ "post_title": p.title, "link": p.link, "published": published, "feed": feed.url, "feed_title": feed.title, "classes": classes }),
                (crate::tasks::intel::round((strength - 0.05) * 100.0) / 100.0).max(0.35),
                json!(published),
                "rss",
                json!(p.link),
                &format!("feed:{}", &sha256_hex(&p.link)[..24]),
            ));
        }
    }
    sort_signals(&mut out);
    out.truncate(3);
    out
}

fn dated_posts(feeds: &[Feed]) -> Vec<&crate::tasks::intel::feeds::FeedPost> {
    let mut posts: Vec<_> = feeds.iter().flat_map(|f| f.posts.iter()).filter(|p| p.published.as_deref().is_some_and(|s| !s.is_empty())).collect();
    posts.sort_by(|a, b| crate::tasks::js::locale_compare(b.published.as_deref().unwrap_or(""), a.published.as_deref().unwrap_or("")));
    posts
}

/// `feedState(feeds, at)`.
pub fn feed_state(feeds: &[Feed], at: &str) -> Value {
    let posts = dated_posts(feeds);
    json!({
        "feeds": feeds.iter().map(|f| f.url.clone()).collect::<Vec<_>>(),
        "latest": posts.first().and_then(|p| p.published.clone()),
        "recent": posts.iter().take(5).map(|p| json!({ "title": crate::tasks::intel::cut(&p.title, 120), "link": crate::tasks::intel::cut(&p.link, 300), "published": p.published })).collect::<Vec<_>>(),
        "at": at,
    })
}

/// `describeFeeds(feeds)`.
pub fn describe_feeds(feeds: &[Feed]) -> String {
    if feeds.is_empty() {
        return "No blog or press feed found on their site.".into();
    }
    let posts = dated_posts(feeds);
    let count: usize = feeds.iter().map(|f| f.posts.len()).sum();
    let newest = posts.first().map(|p| format!(", newest {}: \"{}\"", crate::tasks::intel::cut(p.published.as_deref().unwrap_or(""), 10), crate::tasks::intel::cut(&p.title, 100))).unwrap_or_default();
    format!("{} feed{} ({count} posts){newest}.", feeds.len(), if feeds.len() == 1 { "" } else { "s" })
}
