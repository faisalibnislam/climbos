//! `lead_search` (apps/worker/src/tasks/lead-search.ts with lead-find.ts makeFindBusinesses and lead-sources.ts
//! makeCombinedFind): OpenStreetMap and Overture asked for the same boxes, web search, the NPI registry and city
//! licences when they apply, merged and de-duplicated, and the answer kept for 7 days (public.worker_cache, the key
//! cache-keys.ts leadSearchCacheKey writes). One source failing or running out of time never fails the search.

use std::future::Future;
use std::sync::Arc;
use std::time::Duration;

use serde_json::{json, Value};

use super::lead_merge::merge_companies;
use super::lead_osm::{resolve_search_area, search_open_street_map, Bbox, OsmUrls, SearchArea, OSM_ATTRIBUTION};
use super::lead_overture::{overture_query, search_overture, OvertureQueryFn, OVERTURE_ATTRIBUTION};
use super::lead_registers::{licence_applies, npi_applies, search_licences, search_npi, NPI_ATTRIBUTION};
use super::website::discover_companies_on_web;
use super::{SourceCtx, WebSearchFn};
use crate::tasks::intel::search::{load_search_keys, SearchResult, WebSearch};
use crate::tasks::intel::sources::real_now;
use crate::tasks::outreach::js;
use crate::tasks::request::{run_request, ReqError};
use crate::tasks::{TaskCtx, TaskFuture};

pub const LEAD_SEARCH_TTL_MS: f64 = 7.0 * 24.0 * 60.0 * 60.0 * 1000.0;
pub const LEAD_SEARCH_LIMIT: usize = 60;
pub const OVERTURE_MAX_BOXES: usize = 3;
pub const REGISTER_TIMEOUT_MS: u64 = 20_000;
pub const REGISTER_SHARE: f64 = 0.25;
pub const OVERTURE_TIMEOUT_MS: f64 = 40_000.0;
pub const OVERTURE_CITY_SPAN_DEG: f64 = 0.2;
/// web-discovery.ts WEB_ATTRIBUTION.
pub const WEB_ATTRIBUTION: &str = "Some businesses were found by web search; their details come from their own websites.";

/// cache-keys.ts `leadSearchCacheKey(category, place)` (public.lead_search_cache_key()).
pub fn lead_search_cache_key(category: &str, place: &str) -> String {
    let norm = |s: &str| js::collapse_spaces(&js::trim(s).to_lowercase());
    format!("lead_search:v6:{}|{}", norm(category), norm(place))
}

fn round6(x: f64) -> f64 {
    (x * 1e6 + 0.5).floor() / 1e6
}

/// lead-sources.ts `centreOf(box, span)`.
pub fn centre_of([s, w, n, e]: Bbox, span: f64) -> Bbox {
    let lat = (s + n) / 2.0;
    let lon = (w + e) / 2.0;
    let h = span / 2.0;
    [round6(s.max(lat - h)), round6(w.max(lon - h)), round6(n.min(lat + h)), round6(e.min(lon + h))]
}

/// What the search is doing, for the progress bar: (stage, detail, percent).
pub type FindProgress = Arc<dyn Fn(&str, Option<&str>, Option<f64>) + Send + Sync>;

/// Runs `work` while `tick` is called every 2 s (the TypeScript's setInterval tickers).
async fn with_ticker<T>(work: impl Future<Output = T>, mut tick: impl FnMut()) -> T {
    tokio::pin!(work);
    let mut every = tokio::time::interval_at(tokio::time::Instant::now() + Duration::from_secs(2), Duration::from_secs(2));
    loop {
        tokio::select! {
            out = &mut work => return out,
            _ = every.tick() => tick(),
        }
    }
}

async fn timed<T>(work: impl Future<Output = Result<T, String>>, ms: u64, what: &str) -> Result<T, String> {
    match tokio::time::timeout(Duration::from_millis(ms), work).await {
        Ok(r) => r,
        Err(_) => Err(format!("{what} took longer than {} s", (ms as f64 / 1000.0).round())),
    }
}

/// The combined finder's sources (CombinedFindDeps as lead-find.ts builds them).
#[derive(Clone)]
pub struct FindDeps {
    pub urls: OsmUrls,
    /// None turns Overture off.
    pub overture: Option<OvertureQueryFn>,
    /// The workspace's web search ("discovery"), when search keys are set up; None skips it.
    pub web: Option<WebSearchFn>,
    pub socrata_app_token: Option<String>,
    pub overture_max_boxes: usize,
    pub overture_timeout_ms: f64,
    pub register_timeout_ms: u64,
}

/// `makeCombinedFind(deps)(input, onProgress)` -> FoundBusinesses JSON (`{ place, areas?, notice?, companies, sources, attributions }`).
pub async fn combined_find(ctx: &SourceCtx, d: &FindDeps, category: &str, place: &str, limit: usize, report: &FindProgress, log: &(dyn Fn(&str, &str) + Sync)) -> Result<Value, String> {
    report("Looking up the place", Some(place), Some(5.0));
    let mut lookup = 5.0_f64;
    let area: SearchArea = with_ticker(resolve_search_area(ctx, category, place, &d.urls), || {
        lookup = (lookup + (14.0 - lookup) * 0.2).min(14.0);
        report("Looking up the place", Some(place), Some(lookup));
    })
    .await?;
    if let Some(a) = area.areas.as_ref().filter(|a| !a.is_empty()) {
        report("Picking the largest cities", Some(&a.join(", ")), Some(15.0));
    }
    let mut base = json!({ "place": area.place_json() });
    if let Some(a) = &area.areas {
        base["areas"] = json!(a);
    }
    if let Some(n) = &area.notice {
        base["notice"] = json!(n);
    }
    if area.boxes.is_empty() {
        base["companies"] = json!([]);
        base["sources"] = json!([]);
        base["attributions"] = json!([]);
        return Ok(base);
    }
    let overture_boxes: Vec<Bbox> = if area.boxes.len() > 1 { area.boxes.iter().take(d.overture_max_boxes).map(|b| centre_of(*b, OVERTURE_CITY_SPAN_DEG)).collect() } else { area.boxes.clone() };
    let per_box = (limit as f64 / overture_boxes.len() as f64).ceil() + 10.0;
    let where_ = match area.areas.as_ref().filter(|a| !a.is_empty()) {
        Some(a) => format!("{} cities", a.len()),
        None => area.place_name.split(',').next().unwrap_or(place).to_string(),
    };
    let npi = npi_applies(category, &area);
    let licences = licence_applies(category, &area);
    let mut names = vec!["OpenStreetMap"];
    if d.overture.is_some() {
        names.push("Overture Maps");
    }
    if npi {
        names.push("the NPI registry");
    }
    if licences {
        names.push("city licences");
    }
    let joined = if names.len() > 1 { format!("{} and {}", names[..names.len() - 1].join(", "), names[names.len() - 1]) } else { names[0].to_string() };
    let detail = format!("{joined} · {where_}");
    report("Searching the map", Some(&detail), Some(25.0));
    let register_limit = 5usize.max((limit as f64 * REGISTER_SHARE).ceil() as usize);
    let mut creep = 25.0_f64;
    let (osm, overture, web, npi_answer, licence_answer) = with_ticker(
        async {
            tokio::join!(
                search_open_street_map(ctx, category, &area, limit, &d.urls),
                async {
                    match &d.overture {
                        Some(q) => timed(search_overture(ctx, category, &overture_boxes, per_box, q, d.overture_timeout_ms), (d.overture_timeout_ms + 5_000.0) as u64, "Overture").await,
                        None => Err("Overture is off".to_string()),
                    }
                },
                async {
                    match &d.web {
                        Some(w) => timed(discover_companies_on_web(category, place, w, 20), 20_000, "Web search").await,
                        None => Err("Web search is off".to_string()),
                    }
                },
                async {
                    if npi {
                        timed(search_npi(ctx, category, &area, register_limit), d.register_timeout_ms, "NPI registry").await.map(|c| (c, vec![NPI_ATTRIBUTION.to_string()]))
                    } else {
                        Err("NPI registry doesn't apply".to_string())
                    }
                },
                async {
                    if licences {
                        timed(search_licences(ctx, category, &area, register_limit, d.socrata_app_token.as_deref()), d.register_timeout_ms, "Licence data").await
                    } else {
                        Err("Licence data doesn't apply".to_string())
                    }
                },
            )
        },
        || {
            creep = (creep + (85.0 - creep) * 0.12).min(85.0);
            report("Searching the map", Some(&detail), Some(creep));
        },
    )
    .await;
    if let (Err(e), true) = (&npi_answer, npi) {
        log("npi", e);
    }
    if let (Err(e), true) = (&licence_answer, licences) {
        log("licence", e);
    }
    if let (Err(e), true) = (&web, d.web.is_some()) {
        log("web", e);
    }
    if let Err(e) = &osm {
        log("openstreetmap", e);
    }
    if let (Err(e), true) = (&overture, d.overture.is_some()) {
        log("overture", e);
    }
    if osm.is_err() && overture.is_err() && web.is_err() && npi_answer.is_err() && licence_answer.is_err() {
        return Err(osm.err().unwrap_or_default());
    }
    report("Tidying the results", Some("merging sources and removing duplicates"), Some(92.0));
    let mut sources: Vec<&str> = Vec::new();
    let mut lists: Vec<Vec<Value>> = Vec::new();
    if let Ok(c) = osm {
        sources.push("openstreetmap");
        lists.push(c);
    }
    if let Ok(c) = overture {
        sources.push("overture");
        lists.push(c.into_iter().flatten().collect());
    }
    if let Ok(c) = web.as_ref().map(Clone::clone) {
        if !c.is_empty() {
            sources.push("web");
            lists.push(c);
        }
    }
    let mut register_credits: Vec<String> = Vec::new();
    for (kind, answer) in [("npi", npi_answer), ("licence", licence_answer)] {
        let Ok((companies, credits)) = answer else { continue };
        if companies.is_empty() {
            continue;
        }
        sources.push(kind);
        lists.push(companies);
        register_credits.extend(credits);
    }
    let mut attributions: Vec<String> = Vec::new();
    for s in &sources {
        let a = match *s {
            "openstreetmap" => OSM_ATTRIBUTION,
            "overture" => OVERTURE_ATTRIBUTION,
            "web" => WEB_ATTRIBUTION,
            _ => "",
        };
        if !a.is_empty() && !attributions.iter().any(|x| x == a) {
            attributions.push(a.to_string());
        }
    }
    for c in register_credits {
        if !attributions.contains(&c) {
            attributions.push(c);
        }
    }
    base["companies"] = Value::Array(merge_companies(&lists, &area.boxes, limit, area.areas.as_deref()));
    base["sources"] = json!(sources);
    base["attributions"] = json!(attributions);
    Ok(base)
}

/// The workspace's web search for discovery (searchFor(db)(workspaceId).forPurpose("discovery")), None without keys.
async fn discovery_search(ctx: &TaskCtx, ws: &str) -> Option<WebSearchFn> {
    let keys = {
        let q = ctx.db.as_service().await.ok()?;
        load_search_keys(&q, &ctx.env).await.ok()?
    };
    if !keys.any() {
        return None;
    }
    let (db, http, ws) = (ctx.db.clone(), ctx.http.clone(), ws.to_string());
    let keys = Arc::new(keys);
    Some(Arc::new(move |query: String| {
        let (db, http, keys, ws) = (db.clone(), http.clone(), keys.clone(), ws.clone());
        Box::pin(async move {
            let s = WebSearch { db: &db, http: &*http, keys: &keys, workspace: ws, now: real_now() };
            s.web(&query, "discovery").await.map_err(|e| e.message())
        }) as super::BoxFut<Result<Vec<SearchResult>, String>>
    }))
}

/// The finder's sources from the environment (config.ts: SOCRATA_APP_TOKEN, OVERTURE_*).
pub async fn find_deps(ctx: &TaskCtx, ws: &str) -> FindDeps {
    let max_boxes = ctx.env.get("OVERTURE_MAX_BOXES").and_then(|v| v.parse::<usize>().ok()).filter(|v| (1..=5).contains(v)).unwrap_or(OVERTURE_MAX_BOXES);
    FindDeps {
        urls: OsmUrls::default(),
        overture: overture_query(&ctx.env),
        web: discovery_search(ctx, ws).await,
        socrata_app_token: ctx.env.get("SOCRATA_APP_TOKEN"),
        overture_max_boxes: max_boxes,
        overture_timeout_ms: OVERTURE_TIMEOUT_MS,
        register_timeout_ms: REGISTER_TIMEOUT_MS,
    }
}

/// lead-search.ts `searchCached(deps, category, place, onProgress, workspaceId)` -> LeadSearchResult JSON.
pub async fn search_cached(ctx: &TaskCtx, d: &FindDeps, category: &str, place: &str, report: &FindProgress) -> Result<Value, String> {
    let key = lead_search_cache_key(category, place);
    let hit = ctx.db.service_row("select value from public.worker_cache where key = $1 and expires_at > now()", &[json!(key)]).await.map_err(|e| e.message)?;
    if let Some(mut v) = hit.map(|r| r["value"].clone()).filter(|v| !v.is_null()) {
        v["cached"] = json!(true);
        return Ok(v);
    }
    let sctx = SourceCtx::new(ctx.http.clone(), Some(ctx.db.clone()));
    let log = |source: &str, error: &str| ctx.log.warn("lead source failed", Some(json!({ "source": source, "error": error })));
    let found = combined_find(&sctx, d, category, place, LEAD_SEARCH_LIMIT, report, &log).await?;
    let attributions: Vec<Value> = found["attributions"].as_array().cloned().unwrap_or_else(|| vec![json!(OSM_ATTRIBUTION)]);
    let mut value = json!({ "companies": found["companies"], "place": found["place"] });
    if let Some(a) = found.get("areas") {
        value["areas"] = a.clone();
    }
    if let Some(n) = found.get("notice") {
        value["notice"] = n.clone();
    }
    value["sources"] = found.get("sources").cloned().unwrap_or_else(|| json!(["openstreetmap"]));
    value["attribution"] = json!(attributions.iter().filter_map(Value::as_str).collect::<Vec<_>>().join(" "));
    value["attributions"] = Value::Array(attributions);
    value["fetchedAt"] = json!(crate::tasks::js::iso((sctx.now)()));
    // An empty answer is often a busy map server or a too-narrow search: don't keep it.
    if found["companies"].as_array().is_some_and(|c| !c.is_empty()) {
        ctx.db
            .service_rows(
                "insert into public.worker_cache (key, value, expires_at)
     values ($1, $2::jsonb, now() + make_interval(secs => $3))
     on conflict (key) do update set value = excluded.value, expires_at = excluded.expires_at, created_at = now()",
                &[json!(key), json!(value.to_string()), json!((LEAD_SEARCH_TTL_MS / 1000.0).round() as i64)],
            )
            .await
            .map_err(|e| e.message)?;
    }
    value["cached"] = json!(false);
    Ok(value)
}

/// context.ts `stringField(payload, name, max)`.
pub fn string_field(payload: &Value, name: &str, max: usize) -> Result<String, ReqError> {
    let s = payload.get(name).and_then(Value::as_str).map(|s| js::trim(s).to_string()).unwrap_or_default();
    if s.is_empty() {
        return Err(ReqError::permanent(format!("{name} is required.")));
    }
    if s.encode_utf16().count() > max {
        return Err(ReqError::permanent(format!("{name} is too long (at most {max} characters).")));
    }
    Ok(s)
}

/// `lead_search`.
pub fn lead_search(ctx: TaskCtx, payload: Value) -> TaskFuture {
    Box::pin(async move { run_lead_search(&ctx, &payload, None).await })
}

/// lead_search with the finder's sources given (tests), else from the environment.
pub async fn run_lead_search(ctx: &TaskCtx, payload: &Value, deps: Option<FindDeps>) -> crate::tasks::TaskResult {
    run_request(ctx, "lead_search", payload, |request, progress| async move {
        let category = string_field(&request.payload, "category", 60)?;
        let place = string_field(&request.payload, "place", 120)?;
        let d = match deps {
            Some(d) => d,
            None => find_deps(ctx, &request.workspace_id).await,
        };
        let p = progress.clone();
        let report: FindProgress = Arc::new(move |stage: &str, detail: Option<&str>, percent: Option<f64>| p.report(stage, detail, percent));
        let result = search_cached(ctx, &d, &category, &place, &report).await.map_err(ReqError::retry)?;
        if result["cached"] != json!(true) {
            ctx.log.info("lead search fetched", Some(json!({ "companies": result["companies"].as_array().map_or(0, Vec::len), "sources": result["sources"] })));
        }
        Ok(result)
    })
    .await
}
