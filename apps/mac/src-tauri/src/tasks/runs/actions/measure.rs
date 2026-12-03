//! packages/runs/src/actions/measure.ts: read Search Console (through the workspace's Google connection) to find the
//! searches behind each page, and the pages losing clicks between the last 28 days and the 28 before, with why.

use serde_json::{json, Map, Value};

use super::site::links::{short_url, status_text, working_pages};
use super::site::search::{change, compare_pages, pct, round1, totals, windows, Numbers};
use crate::tasks::runs::schemas::{arr, b, count, flag, line, n, num, obj, opt, parse_object, plural, s, strings};
use crate::tasks::runs::types::{ActionCtx, ActionDef, ActionResult, Estimate, NewItem, StepError, StepResult};

/// Most rows read per window.
const MAX_ROWS: f64 = 100_000.0;
/// The rewrite-titles playbook's title (packages/plan's PLAYBOOKS).
pub const REWRITE_TITLE: &str = "Rewrite page titles so searchers see what you offer";

/// `Math.round(x).toLocaleString("en-US")`.
fn nn(x: f64) -> String {
    crate::tasks::runs::schemas::locale_num(crate::tasks::runs::schemas::js_round(x))
}

fn js(x: f64) -> String {
    crate::tasks::social::text::num_str(x)
}

fn field<'a>(o: &'a Map<String, Value>, k: &str) -> Option<&'a Value> {
    o.get(k)
}

/// The crawled page for a Search Console URL (ignores a trailing slash and http/https).
fn crawled_page<'a>(pages: &'a [Value], u: &str) -> Option<&'a Value> {
    let norm = |x: &str| {
        let t = x.strip_prefix("https://").or_else(|| x.strip_prefix("http://")).map(|r| r.strip_prefix("www.").unwrap_or(r)).unwrap_or(x);
        t.strip_suffix('/').unwrap_or(t).to_string()
    };
    let k = norm(u);
    pages.iter().find(|p| norm(s(p, "url")) == k || norm(s(p, "finalUrl")) == k)
}

// ---------------------------------------------------------------- measure.page_queries

const TITLE_ISSUES: &[&str] = &["missing-title", "title-too-long", "title-too-short", "duplicate-title", "missing-meta-description", "meta-description-too-long", "meta-description-too-short", "duplicate-meta-description"];

fn parse_queries(v: &Value) -> Result<Value, String> {
    parse_object(v, |o| obj(vec![("from", line(field(o, "from"), 40, "audit")), ("pages", count(field(o, "pages"), 1.0, 20.0, 10.0)), ("useSearch", flag(field(o, "useSearch"), true))]))
}

/// The run's facts never say Search Console is connected (engine.ts EMPTY_FACTS).
fn estimate_queries(p: &Value) -> Estimate {
    Estimate::new(0.0, 0.0, 1.0, format!("Pick {} pages from your audit, starting with weak or missing titles (Search Console isn't connected)", js(n(p, "pages"))))
}

fn query(window: &Value, dims: &str, page: Option<&str>, max: f64) -> Value {
    let mut q = json!({ "start": window["start"], "end": window["end"], "dimensions": [dims] });
    if let Some(pg) = page {
        q["page"] = json!(pg);
    }
    q["max"] = num(max);
    q
}

fn rows_of(v: Value) -> Vec<Value> {
    v.as_array().cloned().unwrap_or_default()
}

fn by_impressions(a: &Value, c: &Value) -> std::cmp::Ordering {
    n(c, "impressions").partial_cmp(&n(a, "impressions")).unwrap_or(std::cmp::Ordering::Equal)
}

fn path_is_root(u: &str) -> bool {
    url::Url::parse(u).map(|x| x.path() == "/").unwrap_or(false)
}

async fn queries_run(p: Value, ctx: ActionCtx) -> StepResult {
    ctx.output_of(s(&p, "from"))?;
    let a = ctx.call("site.latestAudit", vec![]).await?;
    if a.is_null() {
        return Err("The website audit isn't there any more. Run this again.".into());
    }
    let status = if b(&p, "useSearch") { ctx.call("searchConsole.status", vec![]).await? } else { json!({ "ok": false, "reason": "" }) };
    let pages_n = n(&p, "pages") as usize;
    if b(&status, "ok") {
        let w = windows(ctx.now_ms, 28.0);
        ctx.progress("reading Search Console", Some(20.0));
        let mut rows = rows_of(ctx.call("searchConsole.query", vec![query(&w["current"], "page", None, MAX_ROWS)]).await?);
        rows.sort_by(by_impressions);
        let top: Vec<Value> = rows.into_iter().take(pages_n).collect();
        let mut targets = vec![];
        for (i, r) in top.iter().enumerate() {
            let url = strings(r.get("keys")).into_iter().next().unwrap_or_default();
            let mut qs = rows_of(ctx.call("searchConsole.query", vec![query(&w["current"], "query", Some(&url), 10.0)]).await?);
            ctx.progress(&format!("searches for {} of {} pages", i + 1, top.len()), Some(20.0 + (i + 1) as f64 / top.len() as f64 * 80.0));
            let pg = crawled_page(arr(&a, "pages"), &url);
            qs.sort_by(by_impressions);
            targets.push(json!({
                "url": url,
                "current": { "title": pg.and_then(|x| opt(x, "title")), "description": pg.and_then(|x| opt(x, "metaDescription")), "h1": pg.and_then(|x| arr(x, "h1").first().cloned()) },
                "queries": qs.iter().take(8).map(|q| json!({ "query": strings(q.get("keys")).into_iter().next(), "clicks": q["clicks"], "impressions": q["impressions"], "position": num(round1(n(q, "position"))) })).collect::<Vec<_>>(),
            }));
        }
        let count = targets.len();
        return Ok(ActionResult::new(json!({ "targets": targets, "source": "search_console", "notice": null }), format!("Picked the {} with the most search impressions, each with its top searches from Search Console.", plural(count as f64, "page", "pages"))));
    }
    let flagged: Vec<String> = arr(&a, "issues").iter().filter(|i| TITLE_ISSUES.contains(&s(i, "code"))).flat_map(|i| strings(i.get("pages"))).collect();
    let is_flagged = |u: &str| flagged.iter().any(|f| f == u);
    let all_pages = arr(&a, "pages");
    let mut pages: Vec<&Value> = working_pages(all_pages).into_iter().filter(|pg| n(pg, "wordCount") > 0.0).collect();
    pages.sort_by(|x, y| {
        let k = |v: &Value| (path_is_root(s(v, "url")) as i32, is_flagged(s(v, "url")) as i32, b(v, "inSitemap") as i32);
        let (kx, ky) = (k(x), k(y));
        ky.0.cmp(&kx.0).then(ky.1.cmp(&kx.1)).then(ky.2.cmp(&kx.2))
    });
    pages.truncate(pages_n);
    let targets: Vec<Value> = pages.iter().map(|pg| json!({ "url": pg["finalUrl"], "current": { "title": pg["title"], "description": pg["metaDescription"], "h1": arr(pg, "h1").first().cloned() }, "queries": [] })).collect();
    let notice = if b(&p, "useSearch") {
        let reason = if b(&status, "ok") { "" } else { s(&status, "reason") };
        Value::String(crate::tasks::runs::schemas::trim(&format!("{reason} Without Search Console, titles come from each page and your business profile rather than real searches.")).to_string())
    } else {
        Value::Null
    };
    let weak = pages.iter().filter(|pg| is_flagged(s(pg, "url"))).count();
    let summary = format!(
        "Picked {} from your audit ({}).{}",
        plural(targets.len() as f64, "page", "pages"),
        plural(weak as f64, "with a weak or missing title", "with weak or missing titles"),
        if b(&p, "useSearch") { " Search Console wasn't available, so there are no real searches to work from." } else { "" }
    );
    Ok(ActionResult::new(json!({ "targets": targets, "source": "crawl", "notice": notice }), summary))
}

// ---------------------------------------------------------------- measure.compare_pages

/// lostQueries(): which searches lost the most clicks on a page.
pub fn lost_queries(now: &[Value], before: &[Value], max: usize) -> Vec<Value> {
    let key = |r: &Value| strings(r.get("keys")).into_iter().next().unwrap_or_default();
    // (query, before, now, positionBefore, positionNow)
    type Q = (String, f64, f64, Option<f64>, Option<f64>);
    let mut m: Vec<Q> = vec![];
    for r in before {
        let k = key(r);
        let e = (k.clone(), n(r, "clicks"), 0.0, Some(round1(n(r, "position"))), None);
        match m.iter_mut().find(|x| x.0 == k) {
            Some(x) => *x = e,
            None => m.push(e),
        }
    }
    for r in now {
        let k = key(r);
        match m.iter_mut().find(|x| x.0 == k) {
            Some(x) => {
                x.2 = n(r, "clicks");
                x.4 = Some(round1(n(r, "position")));
            }
            None => m.push((k, 0.0, n(r, "clicks"), None, Some(round1(n(r, "position"))))),
        }
    }
    let mut out: Vec<Q> = m.into_iter().filter(|q| q.2 < q.1).collect();
    out.sort_by(|a, c| (a.2 - a.1).partial_cmp(&(c.2 - c.1)).unwrap_or(std::cmp::Ordering::Equal));
    out.into_iter().take(max).map(|q| json!({ "query": q.0, "before": num(q.1), "now": num(q.2), "positionBefore": q.3.map(num), "positionNow": q.4.map(num) })).collect()
}

async fn search_ready(ctx: &ActionCtx) -> Result<(), StepError> {
    let st = ctx.call("searchConsole.status", vec![]).await?;
    if !b(&st, "ok") {
        return Err(StepError::Failed(s(&st, "reason").to_string()));
    }
    Ok(())
}

fn parse_compare(v: &Value) -> Result<Value, String> {
    parse_object(v, |o| obj(vec![("minClicks", count(field(o, "minClicks"), 1.0, 1000.0, 5.0)), ("maxPages", count(field(o, "maxPages"), 1.0, 25.0, 10.0)), ("playbook", line(field(o, "playbook"), 80, ""))]))
}

/// The estimate on a given day (the TypeScript's `new Date()`).
pub fn estimate_compare_at(p: &Value, now_ms: f64) -> Estimate {
    let w = windows(now_ms, 28.0);
    Estimate::new(
        0.0,
        0.0,
        15.0 + n(p, "maxPages") * 2.0,
        format!(
            "Compare search clicks page by page: {} to {} against {} to {} (pages with at least {} before)",
            s(&w["current"], "start"),
            s(&w["current"], "end"),
            s(&w["previous"], "start"),
            s(&w["previous"], "end"),
            plural(n(p, "minClicks"), "click", "clicks")
        ),
    )
}

fn estimate_compare(p: &Value) -> Estimate {
    estimate_compare_at(p, chrono::Utc::now().timestamp_millis() as f64)
}

async fn compare_run(p: Value, ctx: ActionCtx) -> StepResult {
    search_ready(&ctx).await?;
    let w = windows(ctx.now_ms, 28.0);
    ctx.progress("reading the last 28 days", Some(10.0));
    let now = rows_of(ctx.call("searchConsole.query", vec![query(&w["current"], "page", None, MAX_ROWS)]).await?);
    ctx.progress("reading the 28 days before", Some(30.0));
    let before = rows_of(ctx.call("searchConsole.query", vec![query(&w["previous"], "page", None, MAX_ROWS)]).await?);
    let changes = compare_pages(&now, &before, n(&p, "minClicks"));
    let losing: Vec<&Value> = changes.iter().filter(|c| n(c, "clicks") < 0.0).collect();
    let max = n(&p, "maxPages") as usize;
    let mut losers: Vec<Value> = vec![];
    let todo = max.min(losing.len());
    for (i, c) in losing.iter().take(max).enumerate() {
        let url = s(c, "url");
        let qn = rows_of(ctx.call("searchConsole.query", vec![query(&w["current"], "query", Some(url), 200.0)]).await?);
        let qb = rows_of(ctx.call("searchConsole.query", vec![query(&w["previous"], "query", Some(url), 200.0)]).await?);
        ctx.progress(&format!("searches for {} of {todo} pages", i + 1), Some(30.0 + (i + 1) as f64 / todo.max(1) as f64 * 70.0));
        let mut l = (*c).clone();
        l["queries"] = json!(lost_queries(&qn, &qb, 5));
        losers.push(l);
    }
    let t_now = totals(&now);
    let t_before = totals(&before);
    let last = if s(&p, "playbook").is_empty() { Value::Null } else { ctx.call("site.lastRun", vec![json!(s(&p, "playbook"))]).await? };
    let prev = last.get("outputs").and_then(|o| o.get("compare")).filter(|x| !x.is_null());
    let last_week = prev.map(|pv| json!({ "losing": pv["losing"], "clicks": pv["totals"]["now"]["clicks"] })).unwrap_or(Value::Null);
    let output = json!({
        "windows": w,
        "totals": { "before": { "clicks": num(t_before.clicks), "impressions": num(t_before.impressions) }, "now": { "clicks": num(t_now.clicks), "impressions": num(t_now.impressions) } },
        "compared": changes.len(),
        "losing": losing.len(),
        "losers": losers,
        "lastWeek": last_week,
    });
    let ch = change(t_before.clicks, t_now.clicks);
    let site = format!(
        "Search clicks: {} in the last 28 days{}.",
        nn(t_now.clicks),
        ch.map(|c| format!(", {} {} from {}", if c < 0.0 { "down" } else { "up" }, pct(c.abs()), nn(t_before.clicks))).unwrap_or_default()
    );
    let pages = match losers.first() {
        Some(top) if !losing.is_empty() => format!(" {} lost clicks; the biggest drop is {} ({}).", plural(losing.len() as f64, "page", "pages"), short_url(s(top, "url"), None), nn(n(top, "clicks"))),
        _ => " No page lost clicks.".into(),
    };
    let week = if last_week.is_null() { String::new() } else { format!(" A week ago {} losing clicks.", plural(n(&last_week, "losing"), "page was", "pages were")) };
    Ok(ActionResult::new(output, site + &pages + &week))
}

// ---------------------------------------------------------------- measure.losing_brief

fn reason_text(c: &Value) -> String {
    let (bf, nw) = (Numbers::read(&c["before"]), Numbers::read(&c["now"]));
    match s(c, "reason") {
        "gone" => "It no longer shows up in Google's results at all.".into(),
        "position" => format!("It slipped from position {} to {} in Google's results, so fewer people see it.", js(round1(bf.position)), js(round1(nw.position))),
        "impressions" => format!(
            "It showed up in searches {} less often ({} to {}) at about the same position, so fewer people searched for it.",
            pct(change(bf.impressions, nw.impressions).unwrap_or(0.0).abs()),
            nn(bf.impressions),
            nn(nw.impressions)
        ),
        _ => format!("It showed up about as often, but fewer people clicked: {} of searchers before, {} now.", pct(bf.ctr), pct(nw.ctr)),
    }
}

fn pos_text(v: &Value) -> String {
    v.as_f64().map(js).unwrap_or_else(|| "none".into())
}

fn queries_text(l: &Value) -> String {
    let qs = arr(l, "queries");
    if qs.is_empty() {
        return String::new();
    }
    let mut lines = vec!["Searches that lost the most clicks:".to_string()];
    for q in qs {
        let pos = if !q["positionBefore"].is_null() || !q["positionNow"].is_null() { format!(", position {} to {}", pos_text(&q["positionBefore"]), pos_text(&q["positionNow"])) } else { String::new() };
        lines.push(format!("  “{}”: {} to {} clicks{pos}", s(q, "query"), nn(n(q, "before")), nn(n(q, "now"))));
    }
    lines.join("\n")
}

/// loserFix(): fixes for a page losing clicks, by why, with anything the latest audit found on it.
pub fn loser_fix(l: &Value, audit: &Value) -> Value {
    let top = arr(l, "queries").first().map(|q| s(q, "query").to_string());
    let url = s(l, "url");
    let pg = if audit.is_null() { None } else { crawled_page(arr(audit, "pages"), url) };
    let mut found: Vec<String> = vec![];
    if let Some(p) = pg {
        let st = n(p, "status");
        if st == 0.0 || st >= 400.0 {
            found.push(format!("the page {}", status_text(st)));
        }
        if b(p, "noindex") {
            found.push("the page tells search engines not to list it (noindex)".into());
        }
        for i in arr(audit, "issues") {
            if strings(i.get("pages")).iter().any(|x| x == s(p, "url")) && ["broken-internal-link", "missing-title", "title-too-long", "title-too-short", "thin-content", "slow-response", "missing-meta-description"].contains(&s(i, "code")) {
                found.push(s(i, "title").to_lowercase());
            }
        }
    }
    let audited = if found.is_empty() { String::new() } else { format!(" Your last audit found: {}.", found.join("; ")) };
    match s(l, "reason") {
        "gone" => json!({ "what": "Check the page still loads and isn't hidden from search", "where": url, "why": format!("It stopped showing in Google.{audited} Check it loads, isn't set to noindex, and wasn't moved without a redirect.") }),
        "ctr" => json!({ "what": format!("Rewrite the title and description so searchers see what they get{}", top.as_ref().map(|t| format!(" for “{t}”")).unwrap_or_default()), "where": url, "why": format!("People still see it but click less often, so the title is the place to start.{audited} The playbook “{REWRITE_TITLE}” writes new ones from these searches.") }),
        "position" => json!({ "what": format!("Refresh the page so it answers {} more fully than before", top.as_ref().map(|t| format!("“{t}”")).unwrap_or_else(|| "its main search".into())), "where": url, "why": format!("It ranks lower than it did.{audited} Update outdated details, add what a searcher would ask next, and link to it from related pages.") }),
        _ => json!({ "what": "Nothing may be wrong with the page: fewer people searched for this", "where": url, "why": format!("Its position held but searches fell, which is often seasonal.{audited} Check again in a few weeks, and cover related searches on the page.") }),
    }
}

fn parse_losing(v: &Value) -> Result<Value, String> {
    parse_object(v, |o| obj(vec![("from", line(field(o, "from"), 40, "compare"))]))
}

fn estimate_losing(_p: &Value) -> Estimate {
    Estimate::new(0.0, 0.0, 1.0, "Write a report of the pages losing clicks and why, and a fix brief for each")
}

async fn losing_run(p: Value, ctx: ActionCtx) -> StepResult {
    let c = ctx.output_of(s(&p, "from"))?;
    let losers = arr(&c, "losers").to_vec();
    if losers.is_empty() {
        return Ok(ActionResult::new(json!({ "pages": 0, "ctr": 0 }), "No page lost search clicks, so there's nothing to fix."));
    }
    let audit = ctx.call("site.latestAudit", vec![]).await?;
    let w = &c["windows"];
    let items: Vec<Value> = losers
        .iter()
        .map(|l| {
            let (bc, nc, cl) = (n(&l["before"], "clicks"), n(&l["now"], "clicks"), n(l, "clicks"));
            let mut it = json!({
                "what": format!("{}: {} to {} clicks ({})", short_url(s(l, "url"), None), nn(bc), nn(nc), if bc != 0.0 { format!("-{}", pct(cl.abs() / bc)) } else { nn(cl) }),
                "where": l["url"],
                "why": reason_text(l),
            });
            if !arr(l, "queries").is_empty() {
                it["language"] = json!("text");
                it["snippet"] = json!(queries_text(l));
            }
            it
        })
        .collect();
    let report = json!({
        "kind": "report",
        "title": "Pages losing search clicks",
        "summary": format!(
            "Search clicks {} to {} against {} to {}, from Search Console: {} then, {} now. {} of {} lost clicks.",
            s(&w["previous"], "start"), s(&w["previous"], "end"), s(&w["current"], "start"), s(&w["current"], "end"),
            nn(n(&c["totals"]["before"], "clicks")), nn(n(&c["totals"]["now"], "clicks")), plural(n(&c, "losing"), "page", "pages"), nn(n(&c, "compared"))
        ),
        "items": items,
    });
    let fixes = json!({ "title": "Fixes for pages losing search clicks", "summary": "One change per page, from why it lost clicks.", "items": losers.iter().map(|l| loser_fix(l, &audit)).collect::<Vec<_>>() });
    ctx.record(NewItem::new("fix_brief", &ctx.run.id, "Pages losing search clicks")).await?;
    let ctr = losers.iter().filter(|l| s(l, "reason") == "ctr").count();
    Ok(ActionResult::new(
        json!({ "pages": losers.len(), "ctr": ctr }),
        format!("Wrote a report and a fix brief for {}{}.", plural(losers.len() as f64, "page", "pages"), if ctr > 0 { format!("; {} a new title", plural(ctr as f64, "needs", "need")) } else { String::new() }),
    )
    .briefs(vec![report, fixes]))
}

pub static ACTIONS: &[ActionDef] = &[
    ActionDef { key: "measure.page_queries", parse: parse_queries, estimate: estimate_queries, run: |p, c| Box::pin(queries_run(p, c)) },
    ActionDef { key: "measure.compare_pages", parse: parse_compare, estimate: estimate_compare, run: |p, c| Box::pin(compare_run(p, c)) },
    ActionDef { key: "measure.losing_brief", parse: parse_losing, estimate: estimate_losing, run: |p, c| Box::pin(losing_run(p, c)) },
];
