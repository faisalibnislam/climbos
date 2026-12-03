//! Common Crawl's copy of a site, read when the live site turns the reader away or doesn't answer (packages/leads/src/
//! commoncrawl.ts): the newest crawls' index for the domain, WARC records fetched by byte range and unpacked, and an
//! `Http` that answers the website reader from the archive (robots.txt from the live site), so the same reader runs.
//!
//! The website reader itself (website.ts enrichFromWebsite) is enrichment's: it is handed in once with
//! [`set_website_reader`]. Without one, `read_archived_site` has nothing to read with and answers None.

use std::collections::HashMap;
use std::io::Read;
use std::net::IpAddr;
use std::sync::{Arc, Mutex};

use serde_json::{json, Value};

use super::common::{bare_domain, cached, sleep, DAY_MS};
use super::{BoxFut, SourceCtx, StackFn};
use crate::tasks::http::{Http, HttpError, HttpErrorKind, HttpFuture, HttpRequest, HttpResponse};
use crate::tasks::intel::js_regex;
use crate::tasks::intel::sources::BOT_USER_AGENT;
use crate::tasks::js::locale_compare;

pub const CC_INDEX: &str = "https://index.commoncrawl.org";
pub const CC_DATA: &str = "https://data.commoncrawl.org";
const CC_CRAWLS_TRIED: usize = 3;
const CC_PAGE_LIMIT: usize = 400;
const CC_PAGE_GAP_MS: f64 = 500.0;

/// website.ts `enrichFromWebsite(start, { fetch, maxPages, timeBudgetMs, detectStack })` -> WebsiteFacts JSON.
pub type WebsiteReader = Arc<dyn Fn(String, Arc<dyn Http>, usize, u64, Option<StackFn>) -> BoxFut<Result<Value, String>> + Send + Sync>;

static READER: Mutex<Option<WebsiteReader>> = Mutex::new(None);

/// Set once by enrichment (its enrichFromWebsite port).
pub fn set_website_reader(f: Option<WebsiteReader>) {
    *READER.lock().unwrap_or_else(|e| e.into_inner()) = f;
}

/// The reader set with [`set_website_reader`] (tests), else enrichment's own enrichFromWebsite.
fn reader() -> Option<WebsiteReader> {
    let set = READER.lock().unwrap_or_else(|e| e.into_inner()).clone();
    Some(set.unwrap_or_else(|| {
        Arc::new(|start: String, http: Arc<dyn Http>, max_pages: usize, budget_ms: u64, detect: Option<StackFn>| {
            Box::pin(async move {
                let o = crate::tasks::enrich::website::CrawlOpts { max_pages, time_budget_ms: budget_ms as f64, detect_stack: detect, ..Default::default() };
                crate::tasks::enrich::website::enrich_from_website(&*http, &start, &o).await
            }) as BoxFut<Result<Value, String>>
        })
    }))
}

async fn cc_get(ctx: &SourceCtx, url: &str, accept: &str, range: Option<(u64, u64)>, timeout_ms: u64) -> Result<HttpResponse, String> {
    let tries = 4;
    for i in 0..tries {
        let mut headers = vec![("user-agent".to_string(), BOT_USER_AGENT.to_string()), ("accept".to_string(), accept.to_string())];
        if let Some((a, b)) = range {
            headers.push(("range".into(), format!("bytes={a}-{b}")));
        }
        let req = HttpRequest { method: "GET".into(), url: url.into(), headers, body: vec![], timeout_ms, pinned: None, max_bytes: 0 };
        let res = ctx.http.send(req).await.map_err(|e| if e.kind == HttpErrorKind::Timeout { "The operation was aborted due to timeout".to_string() } else { "fetch failed".to_string() })?;
        if [503, 429, 502, 504].contains(&res.status) && i < tries - 1 {
            sleep(2_000 * (1u64 << i)).await;
            continue;
        }
        return Ok(res);
    }
    Err("Common Crawl asked us to slow down; tried again next time.".into())
}

/// `parseCollinfo(body)` -> `[{ id, name, cdxApi, from, to }]`, newest first.
pub fn parse_collinfo(body: &str) -> Result<Vec<Value>, String> {
    let rows: Value = serde_json::from_str(body).map_err(|e| e.to_string())?;
    let re = js_regex(r"^CC-MAIN-\d{4}-\d{2}$", false);
    let mut out: Vec<Value> = rows
        .as_array()
        .into_iter()
        .flatten()
        .filter(|r| r["id"].as_str().is_some_and(|i| re.is_match(i)) && r["cdx-api"].is_string())
        .map(|r| json!({ "id": r["id"], "name": r["name"].as_str().unwrap_or(r["id"].as_str().unwrap_or("")), "cdxApi": r["cdx-api"], "from": r["from"].as_str(), "to": r["to"].as_str() }))
        .collect();
    out.sort_by(|a, b| locale_compare(b["id"].as_str().unwrap_or(""), a["id"].as_str().unwrap_or("")));
    Ok(out)
}

async fn latest_crawls(ctx: &SourceCtx) -> Result<Vec<Value>, String> {
    let c = ctx.clone();
    let (value, _) = cached(
        ctx,
        "cc:collinfo:v1",
        DAY_MS,
        || async move {
            let r = cc_get(&c, &format!("{CC_INDEX}/collinfo.json"), "application/json", None, 20_000).await?;
            if r.status != 200 {
                return Err(format!("Common Crawl's index list answered {}.", r.status));
            }
            let mut v = parse_collinfo(&String::from_utf8_lossy(&r.body))?;
            v.truncate(6);
            Ok(Value::Array(v))
        },
        None,
    )
    .await?;
    Ok(value.as_array().cloned().unwrap_or_default())
}

/// `cdxQueryUrl(crawl, domain)`.
pub fn cdx_query_url(cdx_api: &str, domain: &str) -> String {
    let Ok(mut u) = url::Url::parse(cdx_api) else { return cdx_api.to_string() };
    let mut pairs: Vec<(String, String)> = u.query_pairs().map(|(k, v)| (k.into_owned(), v.into_owned())).collect();
    for (k, v) in [("url", domain), ("matchType", "domain"), ("output", "json")] {
        qs_set(&mut pairs, k, v);
    }
    pairs.push(("filter".into(), "=status:200".into()));
    pairs.push(("filter".into(), "~mime:text/html".into()));
    let limit = CC_PAGE_LIMIT.to_string();
    for (k, v) in [("collapse", "urlkey"), ("fl", "url,timestamp,filename,offset,length,mime,status,encoding"), ("limit", limit.as_str())] {
        qs_set(&mut pairs, k, v);
    }
    u.query_pairs_mut().clear().extend_pairs(pairs.iter().map(|(k, v)| (k.as_str(), v.as_str())));
    u.to_string()
}

/// `URLSearchParams#set`: the first pair with that name takes the value and the others go; else it is appended.
fn qs_set(pairs: &mut Vec<(String, String)>, k: &str, v: &str) {
    match pairs.iter().position(|(x, _)| x == k) {
        Some(i) => {
            pairs[i].1 = v.into();
            let mut j = 0;
            pairs.retain(|(x, _)| {
                let keep = x != k || j == i;
                j += 1;
                keep
            });
        }
        None => pairs.push((k.into(), v.into())),
    }
}

/// `parseCdxLines(body)` -> Capture[].
pub fn parse_cdx_lines(body: &str) -> Vec<Value> {
    let ts = js_regex(r"^\d{14}$", false);
    let file = js_regex(r"^crawl-data/CC-MAIN-[\w./-]+\.warc\.gz$", false);
    let mut out = Vec::new();
    for line in body.split('\n') {
        if crate::tasks::intel::trim(line).is_empty() {
            continue;
        }
        let Ok(r) = serde_json::from_str::<Value>(line) else { continue };
        let st = |k: &str| r[k].as_str().map(str::to_string);
        let num = |k: &str| match &r[k] {
            Value::Null => f64::NAN,
            v => crate::tasks::js::number(Some(v)),
        };
        let (offset, length) = (num("offset"), num("length"));
        let (Some(url), Some(filename)) = (st("url").filter(|u| !u.is_empty()), st("filename").filter(|f| !f.is_empty())) else { continue };
        if !ts.is_match(r["timestamp"].as_str().unwrap_or("")) || !offset.is_finite() || !length.is_finite() || length <= 0.0 || length > 5_000_000.0 || !file.is_match(&filename) {
            continue;
        }
        let status = if r["status"].is_null() { 200.0 } else { num("status") };
        out.push(json!({ "url": url, "timestamp": r["timestamp"], "filename": filename, "offset": crate::tasks::intel::jn(offset), "length": crate::tasks::intel::jn(length), "mime": st("mime"), "status": crate::tasks::intel::jn(status), "encoding": st("encoding") }));
    }
    out
}

async fn find_captures(ctx: &SourceCtx, website: &str) -> Result<Option<(Value, Vec<Value>)>, String> {
    let Some(domain) = bare_domain(website) else { return Ok(None) };
    let (c, d2) = (ctx.clone(), domain.clone());
    let ttl = |v: &Value| if v.is_null() { DAY_MS } else { 7.0 * DAY_MS };
    let (value, _) = cached(
        ctx,
        &format!("cc:pages:v1:{domain}"),
        7.0 * DAY_MS,
        || async move {
            for crawl in latest_crawls(&c).await?.into_iter().take(CC_CRAWLS_TRIED) {
                let r = cc_get(&c, &cdx_query_url(crawl["cdxApi"].as_str().unwrap_or(""), &d2), "*/*", None, 45_000).await?;
                if r.status == 404 {
                    continue;
                }
                if r.status != 200 {
                    return Err(format!("Common Crawl's index answered {}.", r.status));
                }
                let captures: Vec<Value> = parse_cdx_lines(&String::from_utf8_lossy(&r.body))
                    .into_iter()
                    .filter(|x| bare_domain(x["url"].as_str().unwrap_or("")).is_some_and(|b| b == d2 || b.ends_with(&format!(".{d2}"))))
                    .collect();
                if !captures.is_empty() {
                    return Ok(json!({ "crawl": crawl, "captures": captures }));
                }
            }
            Ok(Value::Null)
        },
        Some(&ttl),
    )
    .await?;
    if value.is_null() {
        return Ok(None);
    }
    Ok(Some((value["crawl"].clone(), value["captures"].as_array().cloned().unwrap_or_default())))
}

/// A WARC response record: (target URI, status, headers, body).
#[derive(Debug)]
pub struct WarcRecord {
    pub target_uri: Option<String>,
    pub status: u16,
    pub headers: Vec<(String, String)>,
    pub body: Vec<u8>,
}

fn find(hay: &[u8], needle: &[u8], from: usize) -> Option<usize> {
    if from > hay.len() {
        return None;
    }
    hay[from..].windows(needle.len()).position(|w| w == needle).map(|i| i + from)
}

/// `parseWarcRecord(data)` (headers read as Latin-1).
pub fn parse_warc_record(data: &[u8]) -> Result<WarcRecord, String> {
    let head = &data[..data.len().min(64 * 1024)];
    let latin1 = |b: &[u8]| b.iter().map(|c| *c as char).collect::<String>();
    let warc_end = find(head, b"\r\n\r\n", 0);
    let (true, Some(warc_end)) = (head.starts_with(b"WARC/"), warc_end) else { return Err("Not a WARC record.".into()) };
    let mut warc: HashMap<String, String> = HashMap::new();
    for line in latin1(&head[..warc_end]).split("\r\n").skip(1) {
        if let Some(i) = line.find(':').filter(|i| *i > 0) {
            warc.insert(line[..i].trim().to_lowercase(), line[i + 1..].trim().to_string());
        }
    }
    if warc.get("warc-type").map(String::as_str) != Some("response") {
        return Err(format!("Not a response record ({}).", warc.get("warc-type").map(String::as_str).unwrap_or("unknown")));
    }
    let http_start = warc_end + 4;
    let http_end = find(head, b"\r\n\r\n", http_start).ok_or("The WARC record has no HTTP headers.")?;
    let text = latin1(&head[http_start..http_end]);
    let mut lines = text.split("\r\n");
    let status = js_regex(r"^HTTP/[\d.]+\s+(\d{3})", false).captures(lines.next().unwrap_or("")).and_then(|c| c[1].parse::<u16>().ok()).unwrap_or(0);
    let mut headers: Vec<(String, String)> = Vec::new();
    for line in lines {
        if let Some(i) = line.find(':').filter(|i| *i > 0) {
            let k = line[..i].trim().to_lowercase();
            if k == "content-encoding" || k == "transfer-encoding" {
                continue;
            }
            let v = line[i + 1..].trim().to_string();
            match headers.iter_mut().find(|(x, _)| *x == k) {
                Some(e) => e.1 = v,
                None => headers.push((k, v)),
            }
        }
    }
    Ok(WarcRecord { target_uri: warc.get("warc-target-uri").cloned(), status, headers, body: data[http_end + 4..].to_vec() })
}

async fn fetch_capture(ctx: &SourceCtx, c: &Value) -> Result<WarcRecord, String> {
    let (offset, length) = (c["offset"].as_f64().unwrap_or(0.0) as u64, c["length"].as_f64().unwrap_or(0.0) as u64);
    let r = cc_get(ctx, &format!("{CC_DATA}/{}", c["filename"].as_str().unwrap_or("")), "*/*", Some((offset, offset + length - 1)), 30_000).await?;
    if r.status != 206 && r.status != 200 {
        return Err(format!("Common Crawl's data answered {}.", r.status));
    }
    let mut raw = Vec::new();
    flate2::read::MultiGzDecoder::new(&r.body[..]).read_to_end(&mut raw).map_err(|_| "The archived page couldn't be unpacked.".to_string())?;
    parse_warc_record(&raw)
}

/// `decodeBody(rec, fallback)`: the body in its declared charset (TextDecoder's labels), else UTF-8.
pub fn decode_body(rec: &WarcRecord, fallback: Option<&str>) -> String {
    let ct = rec.headers.iter().find(|(k, _)| k == "content-type").map(|(_, v)| v.as_str()).unwrap_or("");
    let charset = js_regex(r#"charset=["']?([\w-]+)"#, true).captures(ct).map(|c| c[1].to_string()).or_else(|| fallback.map(str::to_string)).unwrap_or_else(|| "utf-8".into());
    let enc = encoding_rs::Encoding::for_label(charset.to_lowercase().as_bytes()).unwrap_or(encoding_rs::UTF_8);
    enc.decode_with_bom_removal(&rec.body).0.into_owned()
}

/// `pageKey(url)`.
pub fn page_key(url: &str) -> Option<String> {
    let u = url::Url::parse(url).ok()?;
    let path = u.path().trim_end_matches('/');
    let path = if path.is_empty() { "/" } else { path };
    let host = u.host_str()?.to_lowercase();
    let host = host.strip_prefix("www.").unwrap_or(&host);
    Some(format!("{host}{path}{}", u.query().map(|q| format!("?{q}")).unwrap_or_default()))
}

/// `ccDate(ts)`.
pub fn cc_date(ts: &str) -> String {
    let g = |a: usize, b: usize| ts.get(a..b).unwrap_or("");
    format!("{}-{}-{}T{}:{}:{}Z", g(0, 4), g(4, 6), g(6, 8), g(8, 10), g(10, 12), g(12, 14))
}

/// `archiveFetch(captures, { onPage })` as an `Http`: pages from the archive, robots.txt from the live site.
struct ArchiveHttp {
    ctx: SourceCtx,
    by_key: HashMap<String, Value>,
    last: Mutex<f64>,
    pages: Arc<Mutex<Vec<Value>>>,
}

fn answer(status: u16, headers: Vec<(String, String)>, body: Vec<u8>) -> HttpResponse {
    HttpResponse { status, headers, body }
}

impl Http for ArchiveHttp {
    fn send(&self, req: HttpRequest) -> HttpFuture<'_, HttpResponse> {
        Box::pin(async move {
            let not_found = || answer(404, vec![("content-type".into(), "text/plain".into())], b"Not in the archive".to_vec());
            let u = url::Url::parse(&req.url).map_err(|e| HttpError { kind: HttpErrorKind::Failed, message: e.to_string() })?;
            if u.path() == "/robots.txt" {
                return Ok(match super::common::fetch_page(&self.ctx, &req.url, Some("text/plain,*/*;q=0.5"), 5_000, 300_000).await {
                    Ok(r) => answer(if r.status == 200 { 200 } else { 404 }, vec![("content-type".into(), "text/plain".into())], if r.status == 200 { r.body.into_bytes() } else { vec![] }),
                    Err(_) => not_found(),
                });
            }
            let Some(hit) = page_key(&req.url).and_then(|k| self.by_key.get(&k).cloned()) else { return Ok(not_found()) };
            let hit_url = hit["url"].as_str().unwrap_or("").to_string();
            let hit_href = url::Url::parse(&hit_url).map(|x| x.to_string()).unwrap_or_default();
            let href = u.to_string();
            if hit_href != href && hit_href.trim_end_matches('/') != href.trim_end_matches('/') {
                return Ok(answer(301, vec![("location".into(), hit_url)], vec![]));
            }
            let wait = {
                let now = (self.ctx.now)();
                *self.last.lock().unwrap_or_else(|e| e.into_inner()) + CC_PAGE_GAP_MS - now
            };
            if wait > 0.0 {
                sleep(wait as u64).await;
            }
            *self.last.lock().unwrap_or_else(|e| e.into_inner()) = (self.ctx.now)();
            let rec = fetch_capture(&self.ctx, &hit).await.map_err(|m| HttpError { kind: HttpErrorKind::Failed, message: m })?;
            self.pages.lock().unwrap_or_else(|e| e.into_inner()).push(json!({ "url": hit_url, "capturedAt": cc_date(hit["timestamp"].as_str().unwrap_or("")) }));
            let mut headers: Vec<(String, String)> = rec.headers.iter().filter(|(k, _)| k != "content-length" && k != "set-cookie" && k != "content-type").cloned().collect();
            headers.push(("content-type".into(), rec.headers.iter().find(|(k, _)| k == "content-type").map(|(_, v)| v.clone()).unwrap_or_else(|| "text/html; charset=utf-8".into())));
            let body = decode_body(&rec, hit["encoding"].as_str());
            Ok(answer(if rec.status == 0 { 200 } else { rec.status }, headers, body.into_bytes()))
        })
    }

    /// Archived pages never reach the network: any name answers with a public documentation address so the reader's
    /// address checks pass.
    fn lookup(&self, _host: String) -> HttpFuture<'_, Vec<IpAddr>> {
        Box::pin(async { Ok(vec!["93.184.216.34".parse().expect("ip")]) })
    }
}

/// `readArchivedSite(website, reason, { cache, detectStack })` -> `{ facts, archive }` or None.
pub async fn read_archived_site(ctx: &SourceCtx, website: &str, reason: &str, detect_stack: StackFn) -> Result<Option<Value>, String> {
    let Some(read) = reader() else { return Ok(None) };
    let Some((crawl, captures)) = find_captures(ctx, website).await? else { return Ok(None) };
    let mut sorted = captures.clone();
    sorted.sort_by(|a, b| locale_compare(b["timestamp"].as_str().unwrap_or(""), a["timestamp"].as_str().unwrap_or("")));
    let mut by_key = HashMap::new();
    for c in sorted {
        if let Some(k) = page_key(c["url"].as_str().unwrap_or("")) {
            by_key.entry(k).or_insert(c);
        }
    }
    let pages = Arc::new(Mutex::new(Vec::new()));
    let http: Arc<dyn Http> = Arc::new(ArchiveHttp { ctx: ctx.clone(), by_key, last: Mutex::new(0.0), pages: pages.clone() });
    let domain = bare_domain(website).unwrap_or_default();
    let home = captures.iter().find(|c| page_key(c["url"].as_str().unwrap_or("")).as_deref() == Some(&format!("{domain}/"))).or_else(|| captures.iter().find(|c| page_key(c["url"].as_str().unwrap_or("")).as_deref() == Some(&format!("www.{domain}/"))));
    let start = home.and_then(|h| h["url"].as_str()).map(str::to_string).unwrap_or_else(|| format!("https://{domain}/"));
    let mut facts = read(start, http, 8, 60_000, Some(detect_stack)).await?;
    let pages = pages.lock().unwrap_or_else(|e| e.into_inner()).clone();
    if pages.is_empty() {
        return Ok(None);
    }
    let mut dates: Vec<String> = pages.iter().map(|p| p["capturedAt"].as_str().unwrap_or("").to_string()).collect();
    dates.sort();
    let newest = dates.last().cloned().unwrap_or_default();
    let archive = json!({ "source": "commoncrawl", "crawl": crawl["id"], "crawlName": crawl["name"], "capturedAt": newest, "pages": pages.iter().take(20).cloned().collect::<Vec<_>>(), "reason": reason });
    if let Some(o) = facts.as_object_mut() {
        o.remove("unreachable");
        o.insert("archived".into(), archive.clone());
    }
    Ok(Some(json!({ "facts": facts, "archive": archive })))
}

/// `describeArchive(a)`.
pub fn describe_archive(a: &Value) -> String {
    let why = if a["reason"] == "blocked" { "the site turned our reader away" } else { "the site didn't answer" };
    let n = a["pages"].as_array().map(|p| p.len()).unwrap_or(0);
    let name = js_regex(r" Index$", false).replace(a["crawlName"].as_str().unwrap_or(""), " crawl").into_owned();
    format!("Read from Common Crawl's copy ({name}, {n} page{}) because {why}.", if n == 1 { "" } else { "s" })
}
