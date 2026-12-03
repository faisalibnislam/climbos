//! The `wayback` free source: packages/leads/src/wayback.ts (readWayback, waybackSignals, waybackState) and
//! company-sources.ts runWaybackSource. The Internet Archive's history of a company's pricing, careers, team and about
//! pages (CDX API, free, no key): how often the archive saw them, when their content changed (a new digest), a
//! careers page first archived recently, and the team page a year back against today's. Dynamic pricing and careers
//! pages are compared by their archived text without the site's frame (contentText/withoutSiteWide, read with
//! html.rs). Gentle: one CDX request per page, answers cached (history 3 days, archived copies 6 months), requests
//! paced by the caller, a 429 or server trouble stops the run.

use std::collections::HashSet;

use serde_json::{json, Value};
use url::Url;

use super::extract::{extract_page, SKIP_TAGS};
use super::free_sources::{cached_lookup, SiteInfo, SourceDeps, SourceRun, WatchedPages, DAY_MS};
use super::html::{parse_document, Dom, Kind};
use super::signals::SignalDraft;
use super::sources::{safe_fetch, SafeOpts};
use super::watch::{change_snippet, clean_page_text, hash_text};
use super::{cut, date_parse, jn, len16, trim};
use crate::js_re;
use crate::tasks::js::iso;

pub const CDX_API: &str = "https://web.archive.org/cdx/search/cdx";
pub const WAYBACK_GAP_MS: f64 = 1_500.0;
/// History reaches back this far.
pub const WAYBACK_YEARS: f64 = 3.0;
/// A change this recent is news.
pub const WAYBACK_CHANGE_DAYS: f64 = 45.0;
/// A careers page first archived this recently "appeared".
pub const WAYBACK_APPEARED_DAYS: f64 = 120.0;
pub const WATCHED_PAGES: [&str; 4] = ["pricing", "careers", "team", "about"];
/// Pages whose archived text is compared when their digest says nothing (dynamic pages).
pub const TEXT_COMPARED: [&str; 2] = ["pricing", "careers"];
/// On the first comparison, the older copy is the newest one at least this old relative to the newest.
pub const TEXT_BASELINE_DAYS: f64 = 30.0;
/// A page whose digest changes on more than this share of captures is dynamic.
pub const DYNAMIC_SHARE: f64 = 0.4;

#[derive(Debug, Clone, PartialEq)]
pub struct Capture {
    pub timestamp: String,
    pub digest: String,
}

impl Capture {
    pub fn to_json(&self) -> Value {
        json!({ "timestamp": self.timestamp, "digest": self.digest })
    }
    pub fn from_json(v: &Value) -> Capture {
        Capture { timestamp: v["timestamp"].as_str().unwrap_or_default().into(), digest: v["digest"].as_str().unwrap_or_default().into() }
    }
}

/// A dynamic pricing or careers page's archived text compared (PageHistory.text).
#[derive(Debug, Clone, PartialEq)]
pub struct TextCompare {
    pub at: String,
    pub since: Option<String>,
    pub changed: Option<(String, String)>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct PageHistory {
    pub kind: &'static str,
    pub url: String,
    pub captures: usize,
    pub first: Option<String>,
    pub last: Option<String>,
    pub changes: Vec<String>,
    pub latest: Option<Capture>,
    pub year_ago: Option<Capture>,
    pub dynamic: bool,
    pub text: Option<TextCompare>,
}

impl PageHistory {
    /// As the TypeScript's PageHistory (`text` left out when there is none).
    pub fn to_json(&self) -> Value {
        let mut v = json!({
            "kind": self.kind, "url": self.url, "captures": self.captures, "first": self.first, "last": self.last, "changes": self.changes,
            "latest": self.latest.as_ref().map(Capture::to_json), "yearAgo": self.year_ago.as_ref().map(Capture::to_json), "dynamic": self.dynamic,
        });
        if let Some(t) = &self.text {
            v["text"] = json!({ "at": t.at, "since": t.since, "changed": t.changed.as_ref().map(|(b, a)| json!({ "before": b, "after": a })) });
        }
        v
    }
}

/// The team page then and now ("team page grew").
#[derive(Debug, Clone, PartialEq)]
pub struct TeamGrowth {
    pub before: f64,
    pub after: f64,
    pub since: String,
}

impl TeamGrowth {
    pub fn to_json(&self) -> Value {
        json!({ "before": jn(self.before), "after": jn(self.after), "since": self.since })
    }
}

fn no_scheme(url: &str) -> &str {
    url.strip_prefix("https://").or_else(|| url.strip_prefix("http://")).unwrap_or(url)
}

fn ms(iso: Option<&str>) -> f64 {
    iso.and_then(date_parse).unwrap_or(f64::NAN)
}

/// waybackDate: "20261103120000" -> ISO (None when it isn't a date).
pub fn wayback_date(ts: &str) -> Option<String> {
    let m = js_re!(r"^(\d{4})(\d{2})(\d{2})(\d{2})?(\d{2})?(\d{2})?$").captures(ts)?;
    let g = |i: usize| m.get(i).map(|x| x.as_str()).unwrap_or("00");
    let iso = format!("{}-{}-{}T{}:{}:{}Z", &m[1], &m[2], &m[3], g(4), g(5), g(6));
    // V8's ISO reader: any day 01-31 in any month (Feb 31 rolls over), 24:00:00 allowed.
    let n = |s: &str| s.parse::<u32>().unwrap_or(99);
    let (mo, d, h, mi, se) = (n(&m[2]), n(&m[3]), n(g(4)), n(g(5)), n(g(6)));
    let ok = (1..=12).contains(&mo) && (1..=31).contains(&d) && mi <= 59 && se <= 59 && (h < 24 || (h == 24 && mi == 0 && se == 0));
    ok.then_some(iso)
}

/// cdxUrl: the CDX query for one page: 200 answers only, one capture a day, the last WAYBACK_YEARS years.
pub fn cdx_url(page_url: &str, now: f64) -> String {
    let from = cut(&iso(now - WAYBACK_YEARS * 365.0 * DAY_MS), 10).replace('-', "");
    let page = no_scheme(page_url);
    let page = page.strip_suffix('/').unwrap_or(page);
    let mut u = Url::parse(CDX_API).expect("CDX_API is a URL");
    u.query_pairs_mut()
        .append_pair("url", page)
        .append_pair("output", "json")
        .append_pair("fl", "timestamp,digest,statuscode")
        .append_pair("filter", "statuscode:200")
        .append_pair("collapse", "timestamp:8")
        .append_pair("from", &from)
        .append_pair("limit", "1500");
    u.to_string()
}

/// parseCdx: CDX JSON rows (the first is the header) as captures, oldest first.
pub fn parse_cdx(body: &str) -> Result<Vec<Capture>, String> {
    let t = trim(body);
    let rows: Value = serde_json::from_str(if t.is_empty() { "[]" } else { t }).map_err(|_| "The Wayback Machine sent an answer that isn't JSON.".to_string())?;
    let Some(rows) = rows.as_array().filter(|r| !r.is_empty()) else { return Ok(vec![]) };
    let header: Vec<&str> = rows[0].as_array().map(|h| h.iter().map(|x| x.as_str().unwrap_or("")).collect()).unwrap_or_default();
    let (Some(ti), Some(di)) = (header.iter().position(|h| *h == "timestamp"), header.iter().position(|h| *h == "digest")) else { return Ok(vec![]) };
    let mut caps: Vec<Capture> = rows[1..]
        .iter()
        .filter_map(|r| {
            let r = r.as_array()?;
            let ts = r.get(ti)?.as_str().filter(|s| js_re!(r"^\d{14}$").is_match(s))?;
            let digest = r.get(di)?.as_str().filter(|s| !s.is_empty())?;
            Some(Capture { timestamp: ts.into(), digest: digest.into() })
        })
        .collect();
    caps.sort_by(|a, b| a.timestamp.cmp(&b.timestamp));
    Ok(caps)
}

/// summariseCaptures: counts, first and last dates, and digest changes from a page's captures.
pub fn summarise_captures(kind: &'static str, url: &str, caps: &[Capture]) -> PageHistory {
    let changes: Vec<String> = caps.windows(2).filter(|w| w[1].digest != w[0].digest).map(|w| w[1].timestamp.clone()).collect();
    let latest = caps.last().cloned();
    let mut year_ago: Option<Capture> = None;
    if let Some(l) = &latest {
        let at = |c: &Capture| ms(wayback_date(&c.timestamp).as_deref());
        let newest = at(l);
        let target = newest - 365.0 * DAY_MS;
        let mut best = f64::INFINITY;
        for c in caps {
            let d = (at(c) - target).abs();
            // Only a copy at least 6 months older than the newest says anything about growth.
            if d < best && newest - at(c) >= 182.0 * DAY_MS {
                best = d;
                year_ago = Some(c.clone());
            }
        }
    }
    let dynamic = caps.len() >= 6 && changes.len() as f64 / (caps.len() - 1) as f64 > DYNAMIC_SHARE;
    PageHistory {
        kind,
        url: url.into(),
        captures: caps.len(),
        first: caps.first().and_then(|c| wayback_date(&c.timestamp)),
        last: latest.as_ref().and_then(|c| wayback_date(&c.timestamp)),
        changes,
        latest,
        year_ago,
        dynamic,
        text: None,
    }
}

/// archiveGet: paced, the bot's user agent, a 429 or 5xx refuses the run, another 4xx is an empty page.
async fn archive_get(url: &str, d: &SourceDeps<'_>, accept: &str) -> Result<String, String> {
    d.pace.pace().await;
    let o = SafeOpts { timeout_ms: 15_000, max_bytes: 3_000_000, accept: Some(accept.into()), trusted: url.starts_with("https://web.archive.org/"), ..Default::default() };
    let res = safe_fetch(d.http, url, &o).await?;
    if res.status == 429 {
        return Err("The Wayback Machine asked us to slow down (429).".into());
    }
    if res.status >= 500 {
        return Err(format!("The Wayback Machine is having trouble ({}).", res.status));
    }
    Ok(if res.status >= 400 { String::new() } else { res.body })
}

/// pageCaptures: one page's captures (cached 3 days) and their summary.
async fn page_captures(kind: &'static str, url: &str, d: &SourceDeps<'_>) -> Result<(PageHistory, Vec<Capture>), String> {
    let now = (d.now)();
    let key = no_scheme(url);
    let key = format!("wayback:v1:{}", key.strip_suffix('/').unwrap_or(key));
    let load = || async { Ok(Value::Array(parse_cdx(&archive_get(&cdx_url(url, now), d, "application/json").await?)?.iter().map(Capture::to_json).collect())) };
    let (v, _) = cached_lookup(d.db, &key, 3.0 * DAY_MS, load, None).await?;
    let caps: Vec<Capture> = v.as_array().map(|a| a.iter().map(Capture::from_json).collect()).unwrap_or_default();
    Ok((summarise_captures(kind, url, &caps), caps))
}

// ---------------------------------------------------------------- archived text

const FRAME_TAGS: [&str; 3] = ["nav", "header", "footer"];
const FRAME_ROLES: [&str; 3] = ["navigation", "banner", "contentinfo"];
/// A repeated list is at least this many links, with this much text.
const LIST_MIN_LINKS: usize = 3;
const LIST_CHARS: (usize, usize) = (30, 8_000);

/// A page's content text (without its frame) and the link lists in it that could be repeated on every page.
#[derive(Debug, Clone, PartialEq)]
pub struct PageText {
    pub text: String,
    pub lists: Vec<String>,
}

impl PageText {
    pub fn to_json(&self) -> Value {
        json!({ "text": self.text, "lists": self.lists })
    }
    pub fn from_json(v: &Value) -> Option<PageText> {
        v.is_object().then(|| PageText { text: v["text"].as_str().unwrap_or_default().into(), lists: super::strings(&v["lists"]) })
    }
}

fn skipped(dom: &Dom, id: usize) -> bool {
    let name = dom.name(id);
    SKIP_TAGS.contains(&name) || FRAME_TAGS.contains(&name) || FRAME_ROLES.contains(&dom.attr(id, "role").unwrap_or("").to_lowercase().as_str())
}

/// contentText: a page's visible text without its frame (nav, header, footer and their ARIA roles), normalised as
/// the site watch does, and the text of each link list in it (an element with at least 3 links and no price).
pub fn content_text(html: &str) -> PageText {
    let dom = parse_document(html);
    let mut parts: Vec<&str> = Vec::new();
    let mut lists: Vec<String> = Vec::new();
    let mut listed: HashSet<String> = HashSet::new();
    // (node, where its text starts in `parts`, links under it, next child): a walk without recursion.
    let mut stack: Vec<(usize, usize, usize, usize)> = vec![(Dom::ROOT, 0, 0, 0)];
    while let Some(top) = stack.len().checked_sub(1) {
        let (id, _, _, next) = stack[top];
        let children = dom.children(id);
        if next < children.len() {
            stack[top].3 += 1;
            let c = children[next];
            match dom.kind(c) {
                Kind::Text => parts.push(dom.data(c)),
                Kind::Element if !skipped(&dom, c) => stack.push((c, parts.len(), usize::from(dom.name(c) == "a"), 0)),
                _ => {}
            }
            continue;
        }
        let (id, start, links, _) = stack.pop().unwrap_or_default();
        if id != Dom::ROOT && links >= LIST_MIN_LINKS {
            let t = clean_page_text(&parts[start..].join(" "));
            let n = len16(&t);
            let price = js_re!(r"[$£€¥]\s?\d|\d\s?(?:usd|eur|gbp)\b|\/\s?(?:mo|month|yr|year|user|seat)\b|per (?:month|year|user|seat)", i).is_match(&t);
            if n >= LIST_CHARS.0 && n <= LIST_CHARS.1 && !price && listed.insert(t.clone()) {
                lists.push(t);
            }
        }
        if let Some(parent) = stack.last_mut() {
            parent.2 += links;
        }
    }
    // Bounded for the cache: the text and the longest lists first, up to about 40 KB each.
    lists.sort_by_key(|t| std::cmp::Reverse(len16(t)));
    let mut room = 40_000i64;
    let kept = lists
        .into_iter()
        .filter(|t| {
            room -= len16(t) as i64;
            room >= 0
        })
        .collect();
    PageText { text: cut(&clean_page_text(&parts.join(" ")), 60_000), lists: kept }
}

/// withoutSiteWide: a page's text without the link lists the site's home page (archived at the same time) also has.
pub fn without_site_wide(page: &PageText, home: Option<&PageText>) -> String {
    let Some(home) = home else { return page.text.clone() };
    let shared: HashSet<&str> = home.lists.iter().map(String::as_str).collect();
    let mut repeated: Vec<&String> = page.lists.iter().filter(|x| shared.contains(x.as_str())).collect();
    repeated.sort_by_key(|t| std::cmp::Reverse(len16(t)));
    let mut text = page.text.clone();
    for l in repeated {
        if !l.is_empty() {
            text = text.replace(l.as_str(), " ");
        }
    }
    trim(&js_re!(r"\s+").replace_all(&text, " ")).to_string()
}

/// archivedText: an archived copy's content text and link lists (cached 6 months: a copy never changes).
async fn archived_text(url: &str, capture: &Capture, d: &SourceDeps<'_>) -> Result<Option<PageText>, String> {
    let key = format!("wayback:text:v2:{}:{}", capture.timestamp, no_scheme(url));
    let load = || async {
        // For a page the archive doesn't hold at that moment it answers with the nearest copy.
        let html = archive_get(&format!("https://web.archive.org/web/{}id_/{url}", capture.timestamp), d, "text/html").await?;
        Ok(json!({ "page": if html.is_empty() { Value::Null } else { content_text(&html).to_json() } }))
    };
    let (v, _) = cached_lookup(d.db, &key, 180.0 * DAY_MS, load, None).await?;
    Ok(PageText::from_json(&v["page"]))
}

/// The site's home page for a page URL (None when it is the home page).
fn home_of(url: &str) -> Option<String> {
    let u = Url::parse(url).ok()?;
    (!u.path().trim_end_matches('/').is_empty()).then(|| format!("{}/", u.origin().ascii_serialization()))
}

/// compareArchivedText: a dynamic page's newest archived copy against the one compared last time (`last_at`), else
/// against the newest copy at least TEXT_BASELINE_DAYS older; the menus and footers the home page shares set aside.
async fn compare_archived_text(h: &PageHistory, caps: &[Capture], last_at: Option<&str>, d: &SourceDeps<'_>) -> Result<Option<TextCompare>, String> {
    let Some(latest) = &h.latest else { return Ok(None) };
    let at = |c: &Capture| ms(wayback_date(&c.timestamp).as_deref());
    let mut older: Option<Capture> = last_at.filter(|s| !s.is_empty()).map(|l| caps.iter().find(|c| c.timestamp == l).cloned().unwrap_or(Capture { timestamp: l.into(), digest: String::new() }));
    if older.is_none() {
        let cutoff = at(latest) - TEXT_BASELINE_DAYS * DAY_MS;
        older = caps.iter().rev().find(|c| at(c) <= cutoff).cloned();
    }
    let Some(older) = older.clone().filter(|o| o.timestamp != latest.timestamp) else {
        return Ok(Some(TextCompare { at: latest.timestamp.clone(), since: older.map(|o| o.timestamp), changed: None }));
    };
    let after = archived_text(&h.url, latest, d).await?;
    let before = match &after {
        Some(_) => archived_text(&h.url, &older, d).await?,
        None => None,
    };
    let (Some(after), Some(before)) = (after, before) else { return Ok(Some(TextCompare { at: latest.timestamp.clone(), since: Some(older.timestamp), changed: None })) };
    let (mut a, mut b) = (after.text.clone(), before.text.clone());
    if let Some(home) = home_of(&h.url).filter(|_| hash_text(&a) != hash_text(&b)) {
        a = without_site_wide(&after, archived_text(&home, latest, d).await?.as_ref());
        b = without_site_wide(&before, archived_text(&home, &older, d).await?.as_ref());
    }
    // On a pricing page any edit to the text counts (a price is a couple of characters); careers pages need a real edit.
    let changed = if hash_text(&b) == hash_text(&a) { None } else { change_snippet(&b, &a, if h.kind == "pricing" { 1 } else { 20 }) };
    Ok(Some(TextCompare { at: latest.timestamp.clone(), since: Some(older.timestamp), changed }))
}

/// archivedPeopleCount: people listed on an archived copy of a page (cached 6 months).
async fn archived_people_count(url: &str, capture: &Capture, d: &SourceDeps<'_>) -> Result<Option<f64>, String> {
    let key = format!("wayback:people:v1:{}:{}", capture.timestamp, no_scheme(url));
    let load = || async {
        // "id_" asks for the page as it was archived, without the archive's own toolbar and rewriting.
        let html = archive_get(&format!("https://web.archive.org/web/{}id_/{url}", capture.timestamp), d, "text/html").await?;
        Ok(json!({ "people": if html.is_empty() { -1i64 } else { extract_page(&html, url, None).people.len() as i64 } }))
    };
    let (v, _) = cached_lookup(d.db, &key, 180.0 * DAY_MS, load, None).await?;
    Ok(v["people"].as_f64().filter(|n| *n >= 0.0))
}

fn page_of<'a>(pages: &'a WatchedPages, kind: &str) -> Option<&'a str> {
    match kind {
        "pricing" => pages.pricing.as_deref(),
        "careers" => pages.careers.as_deref(),
        "team" => pages.team.as_deref(),
        _ => pages.about.as_deref(),
    }
    .filter(|s| !s.is_empty())
}

/// readWayback: one history per watched page, then (with a team page, a copy at least 6 months old and today's
/// people count) one archived copy for the growth comparison. Stops at the first refusal.
pub async fn read_wayback(pages: &WatchedPages, d: &SourceDeps<'_>, team_people_now: Option<f64>, prev: Option<&Value>) -> Result<(Vec<PageHistory>, Option<TeamGrowth>), String> {
    let mut histories = Vec::new();
    for kind in WATCHED_PAGES {
        let Some(url) = page_of(pages, kind) else { continue };
        let (mut history, caps) = page_captures(kind, url, d).await?;
        if history.dynamic && TEXT_COMPARED.contains(&kind) {
            let last = prev.map(|p| &p["pages"][kind]);
            let last_at = last.filter(|l| l["url"].as_str() == Some(url)).and_then(|l| l["text_at"].as_str());
            history.text = compare_archived_text(&history, &caps, last_at, d).await?;
        }
        histories.push(history);
    }
    let mut team = None;
    if let Some(t) = histories.iter().find(|h| h.kind == "team") {
        if let (Some(year_ago), Some(now)) = (&t.year_ago, team_people_now.filter(|n| *n > 0.0)) {
            if let Some(before) = archived_people_count(&t.url, year_ago, d).await? {
                team = Some(TeamGrowth { before, after: now, since: wayback_date(&year_ago.timestamp).unwrap_or_default() });
            }
        }
    }
    Ok((histories, team))
}

fn label(kind: &str) -> &'static str {
    match kind {
        "pricing" => "Pricing",
        "careers" => "Careers",
        "team" => "Team",
        _ => "About",
    }
}

fn change_strength(kind: &str) -> f64 {
    match kind {
        "pricing" => 0.55,
        "careers" => 0.5,
        "team" => 0.45,
        _ => 0.35,
    }
}

fn day(iso: Option<&str>) -> String {
    iso.map(|s| cut(s, 10)).unwrap_or_default()
}

#[allow(clippy::too_many_arguments)] // one per field of the TypeScript's signal literal
fn wayback_signal(kind: &str, title: String, reason: String, detail: Value, strength: f64, event_at: String, source_url: Option<String>, key: String) -> SignalDraft {
    let mut s = SignalDraft::new(kind, title, detail);
    s.reason = Some(reason);
    s.strength = Some(strength);
    s.event_at = Some(event_at);
    s.source = Some("wayback".into());
    s.source_url = source_url;
    s.dedupe_key = Some(key);
    s
}

/// waybackSignals: a change archived in the last 45 days (one per page, the newest), a dynamic page whose archived
/// text changed, a careers page first archived in the last 120 days, and the team page growing.
pub fn wayback_signals(histories: &[PageHistory], now: f64, team: Option<&TeamGrowth>) -> Vec<SignalDraft> {
    let mut out = Vec::new();
    for h in histories {
        let lbl = label(h.kind);
        let last = h.changes.last();
        let changed = last.and_then(|l| wayback_date(l));
        if let (Some(last), Some(changed)) = (last, changed.as_deref()) {
            if !h.dynamic && now - ms(Some(changed)) <= WAYBACK_CHANGE_DAYS * DAY_MS {
                out.push(wayback_signal(
                    "website_change",
                    format!("{lbl} page changed (archived {}, Wayback Machine)", day(Some(changed))),
                    format!("{lbl} page changed"),
                    json!({ "page": h.kind, "url": h.url, "changed": changed, "changes": h.changes.len(), "captures": h.captures, "first": h.first, "last": h.last }),
                    change_strength(h.kind),
                    changed.into(),
                    Some(format!("https://web.archive.org/web/{last}/{}", h.url)),
                    format!("wayback:{}:{last}", h.kind),
                ));
            }
        }
        if let Some(text) = &h.text {
            let text_at = wayback_date(&text.at);
            if let (true, Some((before, after)), Some(text_at)) = (h.dynamic, &text.changed, text_at.as_deref()) {
                if now - ms(Some(text_at)) <= WAYBACK_CHANGE_DAYS * DAY_MS {
                    let since = text.since.as_deref().filter(|s| !s.is_empty()).and_then(wayback_date);
                    out.push(wayback_signal(
                        "website_change",
                        format!("{lbl} page changed (archived copies of {} and {}, Wayback Machine)", day(since.as_deref()), day(Some(text_at))),
                        format!("{lbl} page changed"),
                        json!({ "page": h.kind, "url": h.url, "since": since, "changed": text_at, "before": before, "after": after, "captures": h.captures }),
                        change_strength(h.kind),
                        text_at.into(),
                        Some(format!("https://web.archive.org/web/{}/{}", text.at, h.url)),
                        format!("wayback:{}:text:{}", h.kind, text.at),
                    ));
                }
            }
        }
        if let Some(first) = h.first.as_deref().filter(|f| h.kind == "careers" && !f.is_empty()) {
            if now - ms(Some(first)) <= WAYBACK_APPEARED_DAYS * DAY_MS {
                out.push(wayback_signal(
                    "hiring",
                    format!("Careers page appeared (first archived {}, Wayback Machine)", day(Some(first))),
                    "Careers page appeared".into(),
                    json!({ "page": "careers", "url": h.url, "first": first, "captures": h.captures }),
                    0.6,
                    first.into(),
                    Some(h.url.clone()),
                    format!("wayback:careers_appeared:{}", no_scheme(&h.url).to_lowercase()),
                ));
            }
        }
    }
    // A real change: at least 2 more people and a fifth more than before.
    if let Some(t) = team.filter(|t| t.before > 0.0 && t.after >= t.before + 2.0 && t.after >= t.before * 1.2) {
        let page = histories.iter().find(|h| h.kind == "team").map(|h| h.url.clone());
        out.push(wayback_signal(
            "hiring",
            format!("Team page grew from {} to {} people since {} (Wayback Machine)", t.before, t.after, day(Some(&t.since))),
            format!("Team page grew from {} to {} people", t.before, t.after),
            json!({ "page": "team", "url": page, "before": jn(t.before), "after": jn(t.after), "since": t.since }),
            0.65,
            iso(now),
            page,
            format!("wayback:team_grew:{}-{}", t.before, t.after),
        ));
    }
    out
}

/// waybackState: per page its URL, captures, changes and last change (dynamic and text_at when so), the team growth.
pub fn wayback_state(histories: &[PageHistory], team: Option<&TeamGrowth>, at: &str) -> Value {
    let mut pages = serde_json::Map::new();
    for h in histories {
        let mut p = json!({ "url": cut(&h.url, 300), "captures": h.captures, "changes": h.changes.len(), "last_change": h.changes.last().and_then(|l| wayback_date(l)) });
        if h.dynamic {
            p["dynamic"] = json!(true);
        }
        if let Some(t) = &h.text {
            p["text_at"] = json!(t.at);
        }
        pages.insert(h.kind.into(), p);
    }
    let mut v = json!({ "pages": pages, "at": at });
    if let Some(t) = team {
        v["team"] = t.to_json();
    }
    v
}

/// company-sources.ts runWaybackSource.
pub async fn run(site: &SiteInfo, prev: Option<&Value>, d: &SourceDeps<'_>) -> Result<SourceRun, String> {
    // `typeof prev.pages === "object"` (null included).
    let prev = prev.filter(|p| p.get("pages").is_some_and(|x| x.is_object() || x.is_array() || x.is_null()));
    let (histories, team) = read_wayback(&site.pages, d, site.team_people_now, prev).await?;
    let now = (d.now)();
    let signals = wayback_signals(&histories, now, team.as_ref());
    Ok(SourceRun { signals, state: wayback_state(&histories, team.as_ref(), &iso(now)), ..Default::default() })
}
