//! The Wayback Machine's history of a company's team, about, careers and pricing pages (packages/leads/src/
//! wayback.ts): CDX captures over three years, when each page last changed, the archived text of pages that change
//! on most captures (pricing and careers), and the team page's size a year ago.

use std::collections::BTreeSet;

use serde_json::{json, Map, Value};

use super::common::{cached, date_ms, fetch_trusted, iso, people_counter, signal, DAY_MS};
use super::SourceCtx;
use crate::tasks::intel::watch::{change_snippet, clean_page_text, hash_text};
use crate::tasks::intel::{js_regex, len16};
use crate::tasks::site_audit::html::{self, Handler};

pub const CDX_API: &str = "https://web.archive.org/cdx/search/cdx";
pub const WAYBACK_YEARS: f64 = 3.0;
pub const WAYBACK_CHANGE_DAYS: f64 = 45.0;
pub const WAYBACK_APPEARED_DAYS: f64 = 120.0;
pub const WATCHED_PAGES: [&str; 4] = ["pricing", "careers", "team", "about"];
const TEXT_COMPARED: [&str; 2] = ["pricing", "careers"];
const TEXT_BASELINE_DAYS: f64 = 30.0;
const DYNAMIC_SHARE: f64 = 0.4;

/// `waybackDate(ts)`: "20240501120000" -> "2024-05-01T12:00:00Z".
pub fn wayback_date(ts: &str) -> Option<String> {
    let c = js_regex(r"^(\d{4})(\d{2})(\d{2})(\d{2})?(\d{2})?(\d{2})?$", false).captures(ts)?;
    let g = |i: usize| c.get(i).map(|m| m.as_str()).unwrap_or("00");
    let s = format!("{}-{}-{}T{}:{}:{}Z", &c[1], &c[2], &c[3], g(4), g(5), g(6));
    date_ms(&s).map(|_| s)
}

fn wb_ms(ts: &str) -> f64 {
    wayback_date(ts).and_then(|d| date_ms(&d)).unwrap_or(f64::NAN)
}

/// `cdxUrl(pageUrl, now)`.
pub fn cdx_url(page_url: &str, now: f64) -> String {
    let from = iso(now - WAYBACK_YEARS * 365.0 * DAY_MS);
    let from = crate::tasks::intel::cut(&from, 10).replace('-', "");
    let stripped = strip_scheme(page_url);
    let stripped = stripped.strip_suffix('/').unwrap_or(&stripped).to_string();
    let mut u = url::Url::parse(CDX_API).expect("cdx");
    u.query_pairs_mut()
        .append_pair("url", &stripped)
        .append_pair("output", "json")
        .append_pair("fl", "timestamp,digest,statuscode")
        .append_pair("filter", "statuscode:200")
        .append_pair("collapse", "timestamp:8")
        .append_pair("from", &from)
        .append_pair("limit", "1500");
    u.to_string()
}

fn strip_scheme(u: &str) -> String {
    js_regex(r"^https?://", false).replace(u, "").into_owned()
}

/// `parseCdx(body)` -> Capture[] (`{ timestamp, digest }`), oldest first.
pub fn parse_cdx(body: &str) -> Result<Vec<Value>, String> {
    let t = crate::tasks::intel::trim(body);
    let rows: Value = serde_json::from_str(if t.is_empty() { "[]" } else { t }).map_err(|_| "The Wayback Machine sent an answer that isn't JSON.".to_string())?;
    let Some(rows) = rows.as_array().filter(|r| !r.is_empty()) else { return Ok(vec![]) };
    let header: Vec<&str> = rows[0].as_array().map(|a| a.iter().map(|x| x.as_str().unwrap_or("")).collect()).unwrap_or_default();
    let (Some(ti), Some(di)) = (header.iter().position(|h| *h == "timestamp"), header.iter().position(|h| *h == "digest")) else { return Ok(vec![]) };
    let ts_ok = js_regex(r"^\d{14}$", false);
    let mut out: Vec<Value> = rows[1..]
        .iter()
        .filter_map(|r| {
            let a = r.as_array()?;
            let ts = a.get(ti)?.as_str()?;
            let dg = a.get(di)?.as_str().filter(|d| !d.is_empty())?;
            ts_ok.is_match(ts).then(|| json!({ "timestamp": ts, "digest": dg }))
        })
        .collect();
    out.sort_by(|a, b| crate::tasks::js::locale_compare(a["timestamp"].as_str().unwrap_or(""), b["timestamp"].as_str().unwrap_or("")));
    Ok(out)
}

/// `summariseCaptures(kind, url, caps)` -> PageHistory JSON.
pub fn summarise_captures(kind: &str, url: &str, caps: &[Value]) -> Value {
    let ts = |c: &Value| c["timestamp"].as_str().unwrap_or("").to_string();
    let mut changes: Vec<String> = Vec::new();
    for i in 1..caps.len() {
        if caps[i]["digest"] != caps[i - 1]["digest"] {
            changes.push(ts(&caps[i]));
        }
    }
    let latest = caps.last();
    let mut year_ago = Value::Null;
    if let Some(l) = latest {
        let lt = wb_ms(&ts(l));
        let target = lt - 365.0 * DAY_MS;
        let mut best = f64::INFINITY;
        for c in caps {
            let ct = wb_ms(&ts(c));
            let d = (ct - target).abs();
            if d < best && lt - ct >= 182.0 * DAY_MS {
                best = d;
                year_ago = c.clone();
            }
        }
    }
    let dynamic = caps.len() >= 6 && changes.len() as f64 / (caps.len() - 1) as f64 > DYNAMIC_SHARE;
    json!({
        "kind": kind,
        "url": url,
        "captures": caps.len(),
        "first": caps.first().and_then(|c| wayback_date(&ts(c))),
        "last": latest.and_then(|c| wayback_date(&ts(c))),
        "changes": changes,
        "latest": latest.cloned().unwrap_or(Value::Null),
        "yearAgo": year_ago,
        "dynamic": dynamic,
    })
}

async fn archive_get(ctx: &SourceCtx, url: &str, accept: &str) -> Result<String, String> {
    let res = if url.starts_with("https://web.archive.org/") {
        fetch_trusted(ctx, url, accept, 15_000, 3_000_000).await?
    } else {
        super::common::fetch_page(ctx, url, Some(accept), 15_000, 3_000_000).await?
    };
    if res.status == 429 {
        return Err("The Wayback Machine asked us to slow down (429).".into());
    }
    if res.status >= 500 {
        return Err(format!("The Wayback Machine is having trouble ({}).", res.status));
    }
    if res.status >= 400 {
        return Ok(String::new());
    }
    Ok(res.body)
}

async fn page_captures(ctx: &SourceCtx, kind: &str, url: &str) -> Result<(Value, Vec<Value>), String> {
    let now = (ctx.now)();
    let key = format!("wayback:v1:{}", { let s = strip_scheme(url); s.strip_suffix('/').unwrap_or(&s).to_string() });
    let c2 = ctx.clone();
    let u2 = url.to_string();
    let (value, _) = cached(ctx, &key, 3.0 * DAY_MS, || async move { Ok(Value::Array(parse_cdx(&archive_get(&c2, &cdx_url(&u2, now), "application/json").await?)?)) }, None).await?;
    let caps = value.as_array().cloned().unwrap_or_default();
    Ok((summarise_captures(kind, url, &caps), caps))
}

// ------------------------------------------------------------------------------------------------ archived text

enum Node {
    Text(String),
    Other,
    El { name: String, role: String, children: Vec<Node> },
}

#[derive(Default)]
struct Tree {
    stack: Vec<(String, String, Vec<Node>)>,
    root: Vec<Node>,
}

impl Tree {
    fn kids(&mut self) -> &mut Vec<Node> {
        match self.stack.last_mut() {
            Some((_, _, c)) => c,
            None => &mut self.root,
        }
    }
}

impl Handler for Tree {
    fn open_tag(&mut self, name: &str, attribs: &[(String, String)]) {
        let role = attribs.iter().find(|(k, _)| k == "role").map(|(_, v)| v.clone()).unwrap_or_default();
        self.stack.push((name.into(), role, vec![]));
    }
    fn text(&mut self, t: &str) {
        let k = self.kids();
        if let Some(Node::Text(s)) = k.last_mut() {
            s.push_str(t);
        } else {
            k.push(Node::Text(t.into()));
        }
    }
    fn close_tag(&mut self, _name: &str) {
        if let Some((name, role, children)) = self.stack.pop() {
            self.kids().push(Node::El { name, role, children });
        }
    }
    fn node(&mut self) {
        self.kids().push(Node::Other);
    }
}

const SKIP_TAGS: [&str; 9] = ["script", "style", "noscript", "svg", "template", "head", "iframe", "object", "canvas"];
const FRAME_TAGS: [&str; 3] = ["nav", "header", "footer"];
const FRAME_ROLES: [&str; 3] = ["navigation", "banner", "contentinfo"];

/// `contentText(html)` -> `{ text, lists }`: the page's text without its frame, and the link lists in it (menus
/// repeated across the site).
pub fn content_text(html_text: &str) -> Value {
    let mut t = Tree::default();
    html::parse(html_text, &mut t);
    while !t.stack.is_empty() {
        t.close_tag("");
    }
    let price = js_regex(r"[$£€¥]\s?\d|\d\s?(?:usd|eur|gbp)\b|/\s?(?:mo|month|yr|year|user|seat)\b|per (?:month|year|user|seat)", true);
    let mut lists: Vec<String> = Vec::new();
    fn walk(n: &Node, out: &mut Vec<String>, lists: &mut Vec<String>, price: &regex::Regex) -> usize {
        match n {
            Node::Text(s) => {
                out.push(s.clone());
                0
            }
            Node::Other => 0,
            Node::El { name, role, children } => {
                if SKIP_TAGS.contains(&name.as_str()) || FRAME_TAGS.contains(&name.as_str()) || FRAME_ROLES.contains(&role.to_lowercase().as_str()) {
                    return 0;
                }
                let mut mine = Vec::new();
                let mut links = usize::from(name == "a");
                for c in children {
                    links += walk(c, &mut mine, lists, price);
                }
                out.extend(mine.iter().cloned());
                if links >= 3 {
                    let t = clean_page_text(&mine.join(" "));
                    let n = len16(&t);
                    if (30..=8_000).contains(&n) && !price.is_match(&t) && !lists.contains(&t) {
                        lists.push(t);
                    }
                }
                links
            }
        }
    }
    let mut parts = Vec::new();
    for n in &t.root {
        walk(n, &mut parts, &mut lists, &price);
    }
    let mut sorted = lists.clone();
    sorted.sort_by_key(|b| std::cmp::Reverse(len16(b)));
    let mut room: i64 = 40_000;
    let kept: Vec<String> = sorted
        .into_iter()
        .filter(|t| {
            room -= len16(t) as i64;
            room >= 0
        })
        .collect();
    json!({ "text": crate::tasks::intel::cut(&clean_page_text(&parts.join(" ")), 60_000), "lists": kept })
}

/// `withoutSiteWide(page, home)`.
pub fn without_site_wide(page: &Value, home: Option<&Value>) -> String {
    let text0 = page["text"].as_str().unwrap_or("").to_string();
    let Some(home) = home.filter(|h| !h.is_null()) else { return text0 };
    let shared: BTreeSet<String> = super::common::strings(&home["lists"]).into_iter().collect();
    let mut ls: Vec<String> = super::common::strings(&page["lists"]).into_iter().filter(|x| shared.contains(x)).collect();
    ls.sort_by_key(|b| std::cmp::Reverse(len16(b)));
    let mut text = text0;
    for l in ls {
        if !l.is_empty() {
            text = text.replace(&l, " ");
        }
    }
    crate::tasks::intel::trim(&js_regex(r"\s+", false).replace_all(&text, " ")).to_string()
}

async fn archived_text(ctx: &SourceCtx, url: &str, ts: &str) -> Result<Value, String> {
    let key = format!("wayback:text:v2:{ts}:{}", strip_scheme(url));
    let (c2, u2, t2) = (ctx.clone(), url.to_string(), ts.to_string());
    let (value, _) = cached(
        ctx,
        &key,
        180.0 * DAY_MS,
        || async move {
            let html = archive_get(&c2, &format!("https://web.archive.org/web/{t2}id_/{u2}"), "text/html").await?;
            Ok(json!({ "page": if html.is_empty() { Value::Null } else { content_text(&html) } }))
        },
        None,
    )
    .await?;
    Ok(value["page"].clone())
}

fn home_of(url: &str) -> Option<String> {
    let u = url::Url::parse(url).ok()?;
    let path = u.path().trim_end_matches('/');
    (!path.is_empty()).then(|| format!("{}/", u.origin().ascii_serialization()))
}

async fn compare_archived_text(ctx: &SourceCtx, h: &Value, caps: &[Value], last_at: Option<&str>) -> Result<Value, String> {
    let Some(latest) = h["latest"]["timestamp"].as_str().map(str::to_string) else { return Ok(Value::Null) };
    let url = h["url"].as_str().unwrap_or("");
    // A capture found by its timestamp has that timestamp, so the last one compared is used as it is.
    let mut older: Option<String> = last_at.map(str::to_string);
    if older.is_none() {
        let cutoff = wb_ms(&latest) - TEXT_BASELINE_DAYS * DAY_MS;
        older = caps.iter().rev().find(|c| wb_ms(c["timestamp"].as_str().unwrap_or("")) <= cutoff).map(|c| c["timestamp"].as_str().unwrap_or("").to_string());
    }
    let older = match older {
        None => return Ok(json!({ "at": latest, "since": null, "changed": null })),
        Some(o) if o == latest => return Ok(json!({ "at": latest, "since": o, "changed": null })),
        Some(o) => o,
    };
    let after = archived_text(ctx, url, &latest).await?;
    let before = if after.is_null() { Value::Null } else { archived_text(ctx, url, &older).await? };
    if after.is_null() || before.is_null() {
        return Ok(json!({ "at": latest, "since": older, "changed": null }));
    }
    let mut a = after["text"].as_str().unwrap_or("").to_string();
    let mut b = before["text"].as_str().unwrap_or("").to_string();
    if let Some(home) = home_of(url).filter(|_| hash_text(&a) != hash_text(&b)) {
        let ha = archived_text(ctx, &home, &latest).await?;
        a = without_site_wide(&after, Some(&ha));
        let hb = archived_text(ctx, &home, &older).await?;
        b = without_site_wide(&before, Some(&hb));
    }
    let min = if h["kind"] == "pricing" { 1 } else { 20 };
    let changed = if hash_text(&b) == hash_text(&a) { Value::Null } else { change_snippet(&b, &a, min).map(|(x, y)| json!({ "before": x, "after": y })).unwrap_or(Value::Null) };
    Ok(json!({ "at": latest, "since": older, "changed": changed }))
}

async fn archived_people_count(ctx: &SourceCtx, url: &str, ts: &str) -> Result<Option<i64>, String> {
    let Some(count) = people_counter() else { return Ok(None) };
    let key = format!("wayback:people:v1:{ts}:{}", strip_scheme(url));
    let (c2, u2, t2) = (ctx.clone(), url.to_string(), ts.to_string());
    let (value, _) = cached(
        ctx,
        &key,
        180.0 * DAY_MS,
        || async move {
            let html = archive_get(&c2, &format!("https://web.archive.org/web/{t2}id_/{u2}"), "text/html").await?;
            Ok(json!({ "people": if html.is_empty() { -1 } else { count(&html, &u2) as i64 } }))
        },
        None,
    )
    .await?;
    let n = value["people"].as_i64().unwrap_or(-1);
    Ok((n >= 0).then_some(n))
}

fn day(iso: Option<&str>) -> String {
    iso.map(|s| crate::tasks::intel::cut(s, 10)).unwrap_or_default()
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

/// `waybackSignals(histories, { now, team })`.
pub fn wayback_signals(histories: &[Value], now: f64, team: Option<&Value>) -> Vec<Value> {
    let mut out = Vec::new();
    for h in histories {
        let kind = h["kind"].as_str().unwrap_or("");
        let url = h["url"].as_str().unwrap_or("");
        let changes = super::common::strings(&h["changes"]);
        let dynamic = h["dynamic"] == json!(true);
        let last = changes.last();
        let changed = last.and_then(|l| wayback_date(l));
        if let (Some(changed), Some(last)) = (&changed, last) {
            if !dynamic && date_ms(changed).is_some_and(|t| now - t <= WAYBACK_CHANGE_DAYS * DAY_MS) {
                out.push(signal(
                    "website_change",
                    &format!("{} page changed (archived {}, Wayback Machine)", label(kind), day(Some(changed))),
                    &format!("{} page changed", label(kind)),
                    json!({ "page": kind, "url": url, "changed": changed, "changes": changes.len(), "captures": h["captures"], "first": h["first"], "last": h["last"] }),
                    change_strength(kind),
                    json!(changed),
                    "wayback",
                    json!(format!("https://web.archive.org/web/{last}/{url}")),
                    &format!("wayback:{kind}:{last}"),
                ));
            }
        }
        let text = &h["text"];
        let text_at_raw = text["at"].as_str().filter(|s| !s.is_empty());
        let text_at = text_at_raw.and_then(wayback_date);
        if dynamic && text["changed"].is_object() {
            if let Some(ta) = text_at.as_ref().filter(|ta| date_ms(ta).is_some_and(|t| now - t <= WAYBACK_CHANGE_DAYS * DAY_MS)) {
                let since = text["since"].as_str().filter(|s| !s.is_empty()).and_then(wayback_date);
                out.push(signal(
                    "website_change",
                    &format!("{} page changed (archived copies of {} and {}, Wayback Machine)", label(kind), day(since.as_deref()), day(Some(ta))),
                    &format!("{} page changed", label(kind)),
                    json!({ "page": kind, "url": url, "since": since, "changed": ta, "before": text["changed"]["before"], "after": text["changed"]["after"], "captures": h["captures"] }),
                    change_strength(kind),
                    json!(ta),
                    "wayback",
                    json!(format!("https://web.archive.org/web/{}/{url}", text_at_raw.unwrap_or(""))),
                    &format!("wayback:{kind}:text:{}", text_at_raw.unwrap_or("")),
                ));
            }
        }
        if kind == "careers" {
            if let Some(first) = h["first"].as_str().filter(|f| date_ms(f).is_some_and(|t| now - t <= WAYBACK_APPEARED_DAYS * DAY_MS)) {
                out.push(signal(
                    "hiring",
                    &format!("Careers page appeared (first archived {}, Wayback Machine)", day(Some(first))),
                    "Careers page appeared",
                    json!({ "page": "careers", "url": url, "first": first, "captures": h["captures"] }),
                    0.6,
                    json!(first),
                    "wayback",
                    json!(url),
                    &format!("wayback:careers_appeared:{}", strip_scheme(url).to_lowercase()),
                ));
            }
        }
    }
    if let Some(t) = team.filter(|t| t.is_object()) {
        let (b, a) = (t["before"].as_f64().unwrap_or(0.0), t["after"].as_f64().unwrap_or(0.0));
        if b > 0.0 && a >= b + 2.0 && a >= b * 1.2 {
            let page = histories.iter().find(|h| h["kind"] == "team");
            let url = page.map(|p| p["url"].clone()).unwrap_or(Value::Null);
            out.push(signal(
                "hiring",
                &format!("Team page grew from {b} to {a} people since {} (Wayback Machine)", day(t["since"].as_str())),
                &format!("Team page grew from {b} to {a} people"),
                json!({ "page": "team", "url": url, "before": t["before"], "after": t["after"], "since": t["since"] }),
                0.65,
                json!(iso(now)),
                "wayback",
                url,
                &format!("wayback:team_grew:{b}-{a}"),
            ));
        }
    }
    out
}

/// `describeHistories(histories)`.
pub fn describe_histories(histories: &[Value]) -> String {
    if histories.is_empty() {
        return "No team, about, careers or pricing page to look up.".into();
    }
    let parts: Vec<String> = histories
        .iter()
        .map(|h| {
            let kind = h["kind"].as_str().unwrap_or("");
            let caps = h["captures"].as_u64().unwrap_or(0);
            if caps == 0 {
                return format!("{} page: not archived", label(kind));
            }
            let changes = super::common::strings(&h["changes"]);
            let tail = if h["dynamic"] == json!(true) {
                let text = &h["text"];
                let extra = if text.is_object() {
                    if text["changed"].is_object() {
                        format!("; its text changed between {} and {}", day(wayback_date(text["since"].as_str().unwrap_or("")).as_deref()), day(wayback_date(text["at"].as_str().unwrap_or("")).as_deref()))
                    } else if text["since"].as_str().is_some_and(|s| !s.is_empty()) {
                        "; its text hasn't changed".into()
                    } else {
                        String::new()
                    }
                } else {
                    String::new()
                };
                format!("different on most captures (changing content){extra}")
            } else {
                format!(
                    "changed {} time{}{}",
                    changes.len(),
                    if changes.len() == 1 { "" } else { "s" },
                    changes.last().map(|l| format!(" (last {})", day(wayback_date(l).as_deref()))).unwrap_or_default()
                )
            };
            format!("{} page: {caps} capture{} since {}, {tail}", label(kind), if caps == 1 { "" } else { "s" }, day(h["first"].as_str()))
        })
        .collect();
    format!("{}.", parts.join("; "))
}

/// `waybackState(histories, team, at)`.
pub fn wayback_state(histories: &[Value], team: Option<&Value>, at: &str) -> Value {
    let mut pages = Map::new();
    for h in histories {
        let changes = super::common::strings(&h["changes"]);
        let mut p = Map::new();
        p.insert("url".into(), json!(crate::tasks::intel::cut(h["url"].as_str().unwrap_or(""), 300)));
        p.insert("captures".into(), h["captures"].clone());
        p.insert("changes".into(), json!(changes.len()));
        p.insert("last_change".into(), json!(changes.last().and_then(|l| wayback_date(l))));
        if h["dynamic"] == json!(true) {
            p.insert("dynamic".into(), json!(true));
        }
        if h["text"].is_object() {
            p.insert("text_at".into(), h["text"]["at"].clone());
        }
        pages.insert(h["kind"].as_str().unwrap_or("").into(), Value::Object(p));
    }
    let mut out = Map::new();
    out.insert("pages".into(), Value::Object(pages));
    if let Some(t) = team.filter(|t| t.is_object()) {
        out.insert("team".into(), t.clone());
    }
    out.insert("at".into(), json!(at));
    Value::Object(out)
}

/// `readWayback(pages, { teamPeopleNow, prev })` -> (histories, team).
pub async fn read_wayback(ctx: &SourceCtx, pages: &std::collections::BTreeMap<String, Option<String>>, team_people_now: Option<i64>, prev: Option<&Value>) -> Result<(Vec<Value>, Option<Value>), String> {
    let mut histories = Vec::new();
    for kind in WATCHED_PAGES {
        let Some(url) = pages.get(kind).cloned().flatten().filter(|u| !u.is_empty()) else { continue };
        let (mut history, caps) = page_captures(ctx, kind, &url).await?;
        if history["dynamic"] == json!(true) && TEXT_COMPARED.contains(&kind) {
            let last = prev.map(|p| &p["pages"][kind]).filter(|l| l.is_object());
            let last_at = last.filter(|l| l["url"] == url.as_str()).and_then(|l| l["text_at"].as_str());
            let text = compare_archived_text(ctx, &history, &caps, last_at).await?;
            if !text.is_null() {
                history["text"] = text;
            }
        }
        histories.push(history);
    }
    let mut team = None;
    if let Some(t) = histories.iter().find(|h| h["kind"] == "team") {
        if let (Some(ts), Some(now_people)) = (t["yearAgo"]["timestamp"].as_str(), team_people_now.filter(|n| *n > 0)) {
            if let Some(before) = archived_people_count(ctx, t["url"].as_str().unwrap_or(""), ts).await? {
                team = Some(json!({ "before": before, "after": now_people, "since": wayback_date(ts) }));
            }
        }
    }
    Ok((histories, team))
}
