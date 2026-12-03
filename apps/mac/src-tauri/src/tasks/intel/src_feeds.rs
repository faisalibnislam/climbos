//! The `feeds` free source: packages/leads/src/feeds.ts (feedLinksFromHtml, readFeed, discoverFeeds, feedSignals,
//! feedState) and company-sources.ts runFeedsSource. A company's own blog and press feeds: the links its home page
//! gives, else the first common path that answers with a feed (within robots.txt); new posts whose titles match the
//! news categories, or any post in a press feed, become signals. Feeds are parsed by feeds.rs `parse_feed`.

use serde_json::{json, Value};
use url::Url;

use super::feeds::{parse_feed, Feed, FEED_TTL_MS};
use super::free_sources::{cached_lookup, SiteInfo, SourceDeps, SourceRun, DAY_MS, HOUR_MS};
use super::leads_http::load_robots;
use super::news::{classify_headline, news_class_signal};
use super::signals::SignalDraft;
use super::sources::{safe_fetch, SafeOpts};
use super::{cut, date_parse, len16, round, trim};
use crate::tasks::db::Db;
use crate::js_re;
use crate::tasks::crypto::sha256_hex;
use crate::tasks::http::Http;
use crate::tasks::js::{iso, locale_compare};

/// Paths tried when the home page links no feed (the usual WordPress, Ghost, Hugo and Jekyll ones), stopping at the first.
pub const COMMON_FEED_PATHS: [&str; 8] = ["/feed", "/rss.xml", "/feed.xml", "/blog/feed", "/atom.xml", "/news/feed", "/index.xml", "/blog/rss.xml"];
/// At most this many common paths are tried per site.
pub const MAX_FEED_PROBES: usize = 4;
/// Posts older than this are history, not news.
pub const FEED_MAX_AGE_DAYS: f64 = 60.0;
/// On the first reading, only posts this recent count as new.
pub const FEED_FIRST_DAYS: f64 = 14.0;

/// The first value of `<name>=...` in a tag (`"..."`, `'...'` or bare), as feedLinksFromHtml's `attr(name)`.
fn attr<'a>(re: &regex::Regex, tag: &'a str) -> (Option<&'a str>, &'a str) {
    match re.captures(tag) {
        Some(c) => {
            let dq = c.get(1).map(|m| m.as_str());
            (dq, dq.or_else(|| c.get(2).map(|m| m.as_str())).or_else(|| c.get(3).map(|m| m.as_str())).unwrap_or(""))
        }
        None => (None, ""),
    }
}

/// feedLinksFromHtml: feed URLs a page links in its <head> (`<link rel="alternate" type="application/rss+xml">`),
/// at most 3; comment feeds left out.
pub fn feed_links_from_html(html: &str, page_url: &str) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    let base = Url::parse(page_url).ok();
    for m in js_re!(r"<link\b[^>]*>", i).find_iter(html) {
        let tag = m.as_str();
        let rel = attr(js_re!(r#"\brel\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))"#, i), tag).1.to_lowercase();
        let ty = attr(js_re!(r#"\btype\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))"#, i), tag).1;
        let href_raw = attr(js_re!(r#"\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))"#, i), tag).1.replace("&amp;", "&");
        let href = trim(&href_raw);
        if !js_re!(r"\s+").split(&rel).any(|r| r == "alternate") || !js_re!(r"rss|atom", i).is_match(ty) || href.is_empty() {
            continue;
        }
        // Comment feeds aren't announcements.
        let title = attr(js_re!(r#"\btitle\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))"#, i), tag).0.unwrap_or("");
        if js_re!(r"comments?", i).is_match(href) || js_re!(r"comments?", i).is_match(title) {
            continue;
        }
        let joined = match &base {
            Some(b) => b.join(href).ok(),
            None => Url::parse(href).ok(),
        };
        if let Some(u) = joined {
            if (u.scheme() == "https" || u.scheme() == "http") && !out.iter().any(|x| x == u.as_str()) {
                out.push(u.to_string());
            }
        }
        if out.len() >= 3 {
            break;
        }
    }
    out
}

/// readFeed: one feed through the shared cache (6 hours; a feed that isn't there is remembered for a day).
pub async fn read_feed(http: &dyn Http, db: Option<&Db>, url: &str) -> Result<Option<Feed>, String> {
    let ttl_for = |v: &Value| if v.get("missing").is_some() { 24.0 * HOUR_MS } else { FEED_TTL_MS };
    let load = || async {
        let o = SafeOpts { timeout_ms: 8_000, max_bytes: 2_000_000, accept: Some("application/rss+xml,application/atom+xml,application/xml;q=0.9,text/xml;q=0.8,*/*;q=0.1".into()), ..Default::default() };
        let res = safe_fetch(http, url, &o).await?;
        Ok(if res.status >= 400 { None } else { parse_feed(&res.body, &res.url) }.map(|f| f.to_json()).unwrap_or(json!({ "missing": true })))
    };
    let (v, _) = cached_lookup(db, &format!("feed:v1:{url}"), FEED_TTL_MS, load, Some(&ttl_for)).await?;
    Ok(if v.get("missing").is_some() { None } else { Some(Feed::from_json(&v)) })
}

/// discoverFeeds: the links the home page gives (and the ones known), else the first common path that answers with a
/// feed (at most MAX_FEED_PROBES tries, only paths `is_allowed` lets through). At most 2 feeds; a feed that can't be
/// read is skipped.
pub async fn discover_feeds(http: &dyn Http, db: Option<&Db>, home_url: &str, html: Option<&str>, linked: &[String], is_allowed: Option<&(dyn Fn(&str) -> bool + Sync)>) -> Vec<Feed> {
    let mut all: Vec<String> = Vec::new();
    for u in linked.iter().cloned().chain(html.map(|h| feed_links_from_html(h, home_url)).unwrap_or_default()) {
        if !all.contains(&u) {
            all.push(u);
        }
    }
    all.truncate(3);
    let mut out = Vec::new();
    for url in &all {
        if let Ok(Some(f)) = read_feed(http, db, url).await {
            out.push(f);
        }
        if out.len() >= 2 {
            return out;
        }
    }
    if !out.is_empty() || !all.is_empty() {
        return out;
    }
    let Some(origin) = Url::parse(home_url).ok().map(|u| u.origin().ascii_serialization()) else { return out };
    for path in &COMMON_FEED_PATHS[..MAX_FEED_PROBES] {
        let url = format!("{origin}{path}");
        if is_allowed.is_some_and(|ok| !ok(&url)) {
            continue;
        }
        if let Ok(Some(f)) = read_feed(http, db, &url).await {
            return vec![f];
        }
    }
    out
}

fn press(s: &str) -> bool {
    js_re!(r"press|news|announce|media", i).is_match(s)
}

fn time_of(s: Option<&str>) -> f64 {
    s.and_then(date_parse).unwrap_or(f64::NAN)
}

/// feedSignals: posts published since the last reading (`prev_latest`: None on the first, when the last 14 days
/// count), never older than 60 days. A title in the news categories becomes that kind; any other post in a press or
/// news feed is plain news; ordinary blog posts aren't signals. At most 3.
pub fn feed_signals(feeds: &[Feed], prev: Option<Option<&str>>, now: f64) -> Vec<SignalDraft> {
    let oldest = now - FEED_MAX_AGE_DAYS * 86_400_000.0;
    let since = match prev {
        Some(Some(latest)) => time_of(Some(latest)),
        Some(None) => oldest,
        None => now - FEED_FIRST_DAYS * 86_400_000.0,
    };
    let mut out: Vec<SignalDraft> = Vec::new();
    let mut seen: Vec<&str> = Vec::new();
    for feed in feeds {
        let is_press = press(&feed.url) || press(feed.title.as_deref().unwrap_or(""));
        for p in &feed.posts {
            let Some(published) = p.published.as_deref() else { continue };
            let t = time_of(Some(published));
            if t <= since || t < oldest || t > now + 86_400_000.0 {
                continue;
            }
            if seen.contains(&p.link.as_str()) {
                continue;
            }
            seen.push(&p.link);
            let classes = classify_headline(&p.title);
            if classes.is_empty() && !is_press {
                continue;
            }
            // Their own post is about them, so a title in two categories takes the stronger one.
            let mut ks: Vec<(&str, f64, &str)> = classes.iter().map(|c| news_class_signal(c)).collect();
            ks.sort_by(|a, b| b.1.partial_cmp(&a.1).unwrap_or(std::cmp::Ordering::Equal));
            let (kind, strength, reason) = ks.first().copied().unwrap_or_else(|| news_class_signal("other"));
            let headline = if len16(&p.title) > 140 { format!("{}…", js_re!(r"\s+\S*$").replace(&cut(&p.title, 139), "")) } else { p.title.clone() };
            let mut s = SignalDraft::new(
                kind,
                cut(&format!("{}: {headline}", if is_press { "In their newsroom" } else { "On their blog" }), 300),
                json!({ "post_title": p.title, "link": p.link, "published": published, "feed": feed.url, "feed_title": feed.title, "classes": classes }),
            );
            let reason = if classes.is_empty() { "Announced on their site".to_string() } else { js_re!(r"^In the news").replace(reason, "Announced").into_owned() };
            s.reason = Some(cut(&reason, 200));
            // Their own announcement: a little weaker than independent news of the same kind.
            s.strength = Some(0.35f64.max(round((strength - 0.05) * 100.0) / 100.0));
            s.event_at = Some(published.to_string());
            s.source = Some("rss".into());
            s.source_url = Some(p.link.clone());
            s.dedupe_key = Some(format!("feed:{}", cut(&sha256_hex(p.link.as_bytes()), 24)));
            out.push(s);
        }
    }
    out.sort_by(|a, b| {
        let (sa, sb) = (a.strength.unwrap_or(0.0), b.strength.unwrap_or(0.0));
        sb.partial_cmp(&sa).unwrap_or(std::cmp::Ordering::Equal).then_with(|| locale_compare(b.event_at.as_deref().unwrap_or("undefined"), a.event_at.as_deref().unwrap_or("undefined")))
    });
    out.truncate(3);
    out
}

/// feedState: the feeds, the newest post date and the 5 latest posts (title, link, date).
pub fn feed_state(feeds: &[Feed], at: &str) -> Value {
    let mut posts: Vec<&super::feeds::FeedPost> = feeds.iter().flat_map(|f| f.posts.iter()).filter(|p| p.published.is_some()).collect();
    posts.sort_by(|a, b| locale_compare(b.published.as_deref().unwrap_or(""), a.published.as_deref().unwrap_or("")));
    json!({
        "feeds": feeds.iter().map(|f| f.url.clone()).collect::<Vec<_>>(),
        "latest": posts.first().and_then(|p| p.published.clone()),
        "recent": posts.iter().take(5).map(|p| json!({ "title": cut(&p.title, 120), "link": cut(&p.link, 300), "published": p.published })).collect::<Vec<_>>(),
        "at": at,
    })
}

/// company-sources.ts runFeedsSource.
pub async fn run(site: &SiteInfo, prev: Option<&Value>, d: &SourceDeps<'_>) -> Result<SourceRun, String> {
    let known: Vec<String> = prev.and_then(|p| p["feeds"].as_array()).map(|a| a.iter().filter_map(|x| x.as_str().map(str::to_string)).collect()).unwrap_or_default();
    // A site with no feed is looked at again after a month, not every week.
    let recently_none = prev.is_some_and(|p| known.is_empty() && p["at"].as_str().is_some_and(|at| (d.now)() - time_of(Some(at)) < 30.0 * DAY_MS));
    let Some(home_url) = site.home_url.as_deref().filter(|h| !h.is_empty() && !recently_none) else {
        let state = prev.cloned().unwrap_or_else(|| json!({ "feeds": [], "latest": null, "recent": [], "at": iso((d.now)()) }));
        return Ok(SourceRun { state, ..Default::default() });
    };
    d.pace.pace().await;
    let linked: Vec<String> = known.iter().chain(site.feeds.iter()).cloned().collect();
    // Common paths are only tried where robots.txt allows (read here when the caller hasn't).
    let robots = if !site.robots_known && linked.is_empty() && !site.home_html.as_deref().is_some_and(|h| !h.is_empty() && !feed_links_from_html(h, home_url).is_empty()) {
        let origin = Url::parse(home_url).map_err(|_| "Invalid URL".to_string())?.origin().ascii_serialization();
        Some(load_robots(d.http, &origin, 5_000).await.map_err(|e| e.message().to_string())?)
    } else {
        None
    };
    let site_allowed = |u: &str| site.is_allowed(u);
    let robots_allowed = |u: &str| robots.as_ref().is_none_or(|r| r.is_allowed(u));
    let is_allowed: Option<&(dyn Fn(&str) -> bool + Sync)> = if site.robots_known { Some(&site_allowed) } else if robots.is_some() { Some(&robots_allowed) } else { None };
    let feeds = discover_feeds(d.http, d.db, home_url, site.home_html.as_deref().filter(|h| !h.is_empty()), &linked, is_allowed).await;
    let now = (d.now)();
    let signals = feed_signals(&feeds, prev.map(|p| p["latest"].as_str()), now);
    Ok(SourceRun { signals, state: feed_state(&feeds, &iso(now)), ..Default::default() })
}
