//! A company-only dataset into the Directory (src/engine/directory/company-import.ts, 1.1.02): People Data Labs' free
//! company dataset, one click from Admin › Directory. The job kind is directory_company_import, on the Directory's
//! long lane like every import.
//!
//! People Data Labs, checked 2026-12-01 (https://docs.peopledatalabs.com/docs/free-company-dataset): CC BY 4.0, "you
//! may use this data for any purpose", crediting People Data Labs; about 22 to 24 million companies with id, name,
//! website, industry, size, founded, locality, region, country and linkedin_url; CSV or JSON, compressed. It's handed
//! out through a form, so there is no fixed address: the admin pastes the link the form gave them.
//!
//! Steps, each resumable after climbOS quits:
//!   1. Downloading: the size is shown before anything starts (pdl_check); the file is fetched with HTTP ranges into a
//!      .part file, so a stopped download carries on.
//!   2. Unpacking: gzip and zip (both with the zip crate, in Rust); a 7-Zip archive is refused with what to do instead.
//!   3. Reading companies: DuckDB reads the file where it is (never whole into memory) into one Parquet file sorted by
//!      company key, under the Directory's memory cap.
//!   4. Building companies: the Directory's companies are rebuilt with these rows as company rows (no people), lowest
//!      priority below anything people or edits say.
//!
//! Companies are keyed by their domain (else name, country and town) like every other Directory company.

use std::fs::File;
use std::io::{BufReader, Cursor, Read, Seek, SeekFrom, Write};
use std::net::{IpAddr, ToSocketAddrs};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use serde_json::{json, Map, Value};

use climbos_directory::clean::places::country_code;
use climbos_directory::local::model::{dataset_source, token, COMPANY_FIELDS};
use climbos_directory::local::sql::{first_num, lit, lit_path};
use climbos_directory::local::store::DirectoryStore;
use climbos_directory::local::DuckConn;

use super::import::{history_of, is_uuid, js_num, Ticker};
use super::local::text;
use super::merged::{DirectoryModel, ModelLog};
use super::pg::{Pg, PgError, Tx};
use super::types::{en_gb, iso_now, JobCtx, Task};

pub const PDL_DATASET_URL: &str = "https://www.peopledatalabs.com/company-dataset";
pub const PDL_LICENCE: &str = "CC BY 4.0: People Data Labs Free Company Dataset (peopledatalabs.com). Credit People Data Labs wherever it is shown.";

pub const COMPANY_IMPORT_STAGES: [&str; 4] = ["Downloading", "Unpacking", "Reading companies", "Building companies"];
const ORDER: [&str; 4] = ["download", "unpack", "read", "build"];

fn stage_of(phase: &str) -> &'static str {
    ORDER.iter().position(|p| *p == phase).map(|i| COMPANY_IMPORT_STAGES[i]).unwrap_or(COMPANY_IMPORT_STAGES[0])
}

/// "1.2 GB", "45.3 MB" (company-import.ts size(): at least 0.1 MB).
pub fn size(b: f64) -> String {
    if b >= 1e9 {
        format!("{:.1} GB", b / 1e9)
    } else {
        format!("{:.1} MB", (b / 1e6).max(0.1))
    }
}

// ------------------------------------------------------------------------------------------------ the network

/// An HTTP answer: status, headers (lower-case names), the final URL after redirects, and the body.
pub struct HttpResponse {
    pub status: u16,
    pub headers: Vec<(String, String)>,
    pub url: String,
    pub body: Box<dyn Read + Send>,
}

impl HttpResponse {
    pub fn header(&self, name: &str) -> Option<&str> {
        self.headers.iter().find(|(k, _)| k.eq_ignore_ascii_case(name)).map(|(_, v)| v.as_str())
    }
    fn ok(&self) -> bool {
        (200..300).contains(&self.status)
    }
}

/// A request: (url, method, Range header). Tests answer from memory; the app uses reqwest.
pub type Fetch = Arc<dyn Fn(&str, &str, Option<&str>) -> Result<HttpResponse, String> + Send + Sync>;

/// The app's fetch: redirects followed, no timeout on the body (a 5 GB file takes a while).
pub fn http_fetch() -> Fetch {
    Arc::new(|url: &str, method: &str, range: Option<&str>| {
        if crate::linkedin_guard::refuses(url) {
            return Err(crate::linkedin_guard::REFUSED.into());
        }
        let client = reqwest::blocking::Client::builder()
            .redirect(crate::linkedin_guard::redirect_policy(10))
            .connect_timeout(Duration::from_secs(30))
            .timeout(None)
            .build()
            .map_err(|e| e.to_string())?;
        let m = reqwest::Method::from_bytes(method.as_bytes()).map_err(|e| e.to_string())?;
        let mut req = client.request(m, url);
        if let Some(r) = range {
            req = req.header("Range", r);
        }
        let res = req.send().map_err(|e| format!("fetch failed: {e}"))?;
        let headers = res.headers().iter().map(|(k, v)| (k.as_str().to_lowercase(), v.to_str().unwrap_or("").to_string())).collect();
        Ok(HttpResponse { status: res.status().as_u16(), headers, url: res.url().to_string(), body: Box::new(res) })
    })
}

const NEVER_FETCH_HOSTS: [&str; 11] = ["linkedin.com", "facebook.com", "fb.com", "instagram.com", "twitter.com", "x.com", "tiktok.com", "youtube.com", "youtu.be", "threads.net", "pinterest.com"];
const INTERNAL_SUFFIXES: [&str; 7] = [".localhost", ".local", ".internal", ".lan", ".home.arpa", ".intranet", ".corp"];

/// packages/leads assertPublicUrl(url, true): http(s) only, no credentials or odd ports, never social networks, and
/// never a private or internal address (the name is looked up).
pub fn assert_public_url(raw: &str) -> Result<(), String> {
    let url = url::Url::parse(raw).map_err(|_| format!("Not a valid URL: {raw}"))?;
    if url.scheme() != "http" && url.scheme() != "https" {
        return Err(format!("Only http and https are allowed: {url}"));
    }
    if !url.username().is_empty() || url.password().is_some() {
        return Err("URLs with credentials are not allowed".into());
    }
    if let Some(p) = url.port() {
        if p != 80 && p != 443 {
            return Err(format!("Non-standard port blocked: {p}"));
        }
    }
    let host = url.host_str().unwrap_or("").trim_start_matches('[').trim_end_matches(']').to_string();
    let h = host.to_lowercase().trim_end_matches('.').to_string();
    if NEVER_FETCH_HOSTS.iter().any(|s| h == *s || h.ends_with(&format!(".{s}"))) {
        return Err(format!("Social networks are never fetched: {host}"));
    }
    if let Ok(ip) = host.parse::<IpAddr>() {
        if crate::net::is_private(ip) {
            return Err(format!("Private or internal address blocked: {host}"));
        }
        return Ok(());
    }
    if h == "localhost" || h == "metadata" || h == "metadata.google.internal" || !h.contains('.') || INTERNAL_SUFFIXES.iter().any(|s| h.ends_with(s)) {
        return Err(format!("Internal hostname blocked: {host}"));
    }
    let addrs: Vec<IpAddr> = (host.as_str(), 443).to_socket_addrs().map_err(|_| format!("Could not resolve {host}"))?.map(|a| a.ip()).collect();
    if addrs.is_empty() || addrs.iter().any(|a| crate::net::is_private(*a)) {
        return Err(format!("{host} resolves to a private or internal address"));
    }
    Ok(())
}

pub type CheckUrl = Arc<dyn Fn(&str) -> Result<(), String> + Send + Sync>;

/// Unzips an archive into a folder.
pub type Unzip = Arc<dyn Fn(&Path, &Path) -> Result<(), String> + Send + Sync>;

/// The link's file, before anything is downloaded.
#[derive(Clone, Debug, PartialEq)]
pub struct PdlFile {
    /// Its size when the server says.
    pub bytes: Option<u64>,
    pub filename: String,
    /// Whether a stopped download can carry on.
    pub resumable: bool,
}

impl PdlFile {
    pub fn json(&self) -> Value {
        json!({ "bytes": self.bytes, "filename": self.filename, "resumable": self.resumable })
    }
}

fn percent_decode(s: &str) -> String {
    let b = s.as_bytes();
    let mut out = Vec::with_capacity(b.len());
    let mut i = 0;
    while i < b.len() {
        if b[i] == b'%' && i + 2 < b.len() {
            if let Ok(v) = u8::from_str_radix(&s[i + 1..i + 3], 16) {
                out.push(v);
                i += 3;
                continue;
            }
        }
        out.push(b[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

fn total_of_range(v: Option<&str>) -> Option<String> {
    let v = v?;
    let (_, n) = v.rsplit_once('/')?;
    (!n.is_empty() && n.bytes().all(|c| c.is_ascii_digit())).then(|| n.to_string())
}

/// The link's file: its size (when the server says), name and whether a stopped download can carry on.
pub fn pdl_check(url: &str, fetch: &Fetch, check_url: &CheckUrl) -> Result<PdlFile, String> {
    if !url.to_lowercase().starts_with("https://") {
        return Err("Paste the https download link People Data Labs gave you.".into());
    }
    check_url(url)?;
    // Some storage links refuse HEAD: a one-byte range answers the same questions.
    let mut res = fetch(url, "HEAD", None)?;
    if !res.ok() {
        res = fetch(url, "GET", Some("bytes=0-0"))?;
    }
    if !res.ok() && res.status != 206 {
        return Err(format!("The link answered {}. Links from People Data Labs expire: get a new one from their form.", res.status));
    }
    let length = total_of_range(res.header("content-range")).or_else(|| if res.status == 200 { res.header("content-length").map(str::to_string) } else { None });
    let disposition = res.header("content-disposition").and_then(|d| {
        regex::Regex::new(r#"(?i)filename\*?=(?:UTF-8'')?"?([^";]+)"?"#).ok()?.captures(d).map(|c| c[1].to_string())
    });
    let path = disposition.unwrap_or_else(|| url::Url::parse(if res.url.is_empty() { url } else { &res.url }).map(|u| u.path().to_string()).unwrap_or_default());
    let decoded = percent_decode(&path);
    let base = decoded.rsplit('/').next().unwrap_or("").chars().take(200).collect::<String>();
    let filename = if base.is_empty() { "pdl-company-dataset".to_string() } else { base };
    Ok(PdlFile {
        bytes: length.filter(|l| !l.is_empty() && l.bytes().all(|c| c.is_ascii_digit())).and_then(|l| l.parse().ok()),
        filename,
        resumable: res.status == 206 || res.header("accept-ranges").is_some_and(|a| a.to_lowercase().contains("bytes")),
    })
}

/// Queues a People Data Labs import (climbos_directory_pdl_import's insert), in the caller's transaction as the checker
/// (`me` from public.require_platform_admin()). Refuses while another runs. Returns (dataset id, job id).
pub fn queue_company_import(tx: &Tx, me: &str, url: &str, name: Option<&str>, bytes: Option<u64>) -> Result<Result<(String, String), String>, PgError> {
    if !tx.query("select 1 as x from public.directory_jobs where kind = 'directory_company_import' and status in ('queued', 'running')", &[])?.is_empty() {
        return Ok(Err("A company dataset is already being imported. Wait for it to finish.".into()));
    }
    let name = name.unwrap_or("People Data Labs companies");
    let filename = url::Url::parse(url)
        .ok()
        .map(|u| u.path().rsplit('/').next().unwrap_or("").chars().take(200).collect::<String>())
        .filter(|f| !f.is_empty())
        .unwrap_or_else(|| "pdl-company-dataset".into());
    let ds = text(&tx.value(
        "insert into public.directory_datasets (name, source, licence, filename, file_bytes, headers, mapping, keep_blocked, status, created_by)
           values ($1, $2, $3, $4, $5, '[]', '{}', true, 'importing', $6) returning id::text as id",
        &[json!(name), json!(format!("People Data Labs Free Company Dataset ({PDL_DATASET_URL})")), json!(PDL_LICENCE), json!(filename), json!(bytes.unwrap_or(0)), json!(me)],
        "id",
    )?);
    let detail = match bytes {
        Some(b) => format!("{:.1} GB to download", b as f64 / 1e9),
        None => "Size not given by the server".into(),
    };
    let job = text(&tx.value(
        "insert into public.directory_jobs (kind, dataset_id, requested_by, payload, progress)
           values ('directory_company_import', $1, $2, $3::jsonb, $4::jsonb) returning id::text as id",
        &[
            json!(ds),
            json!(me),
            json!(json!({ "url": url, "dataset_name": name, "bytes": bytes }).to_string()),
            json!(json!({ "stage": "Waiting to start", "detail": detail, "bytes_total": bytes }).to_string()),
        ],
        "id",
    )?);
    // The audit row names the host only: the link may carry a temporary token.
    let host = url::Url::parse(url).ok().map(|u| u.host_str().map(|h| match u.port() { Some(p) => format!("{h}:{p}"), None => h.to_string() }).unwrap_or_default()).unwrap_or_default();
    tx.query(
        "select public.write_platform_audit(null, 'admin.directory_import_started', 'directory_dataset', $1, $2::jsonb)",
        &[json!(ds), json!(json!({ "job_id": job, "source": "people_data_labs", "host": host, "bytes": bytes }).to_string())],
    )?;
    tx.query("select public.dispatch_directory_job($1::uuid)", &[json!(job)])?;
    Ok(Ok((ds, job)))
}

// ------------------------------------------------------------------------------------------------ files

/// What kind of file this is, from its first bytes: "gzip", "zip", "7z", "json" or "csv".
pub fn sniff(file: &Path) -> &'static str {
    let mut buf = [0u8; 8];
    let n = File::open(file).and_then(|mut f| f.read(&mut buf)).unwrap_or(0);
    let b = &buf[..n];
    if b.len() >= 2 && b[0] == 0x1f && b[1] == 0x8b {
        return "gzip";
    }
    if b.len() >= 4 && b[..4] == [0x50, 0x4b, 0x03, 0x04] {
        return "zip";
    }
    if b.len() >= 6 && b[..6] == [0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c] {
        return "7z";
    }
    let first = String::from_utf8_lossy(b).trim_start().chars().next();
    if matches!(first, Some('{') | Some('[')) {
        "json"
    } else {
        "csv"
    }
}

fn is_data_file(name: &str) -> bool {
    let l = name.to_lowercase();
    [".csv", ".tsv", ".txt", ".json", ".jsonl", ".ndjson"].iter().any(|e| l.ends_with(e))
}

/// The biggest data file in a folder (an archive's contents).
pub fn biggest_data_file(dir: &Path) -> Option<PathBuf> {
    let mut best: Option<(PathBuf, u64)> = None;
    fn walk(d: &Path, best: &mut Option<(PathBuf, u64)>) {
        let Ok(rd) = std::fs::read_dir(d) else { return };
        let mut entries: Vec<_> = rd.flatten().collect();
        entries.sort_by_key(|e| e.file_name());
        for e in entries {
            let name = e.file_name().to_string_lossy().into_owned();
            if name.starts_with('.') || name == "__MACOSX" {
                continue;
            }
            let p = e.path();
            if p.is_dir() {
                walk(&p, best);
            } else if is_data_file(&name) {
                let bytes = e.metadata().map(|m| m.len()).unwrap_or(0);
                if best.as_ref().is_none_or(|b| bytes > b.1) {
                    *best = Some((p, bytes));
                }
            }
        }
    }
    walk(dir, &mut best);
    best.map(|b| b.0)
}

/// Unpacks a zip archive into a folder (names that would leave it are refused by the zip crate).
pub fn unzip(file: &Path, into: &Path) -> Result<(), String> {
    let f = File::open(file).map_err(|e| format!("Unzipping failed: {e}"))?;
    let mut a = zip::ZipArchive::new(BufReader::new(f)).map_err(|e| format!("Unzipping failed: {}", e.to_string().chars().take(200).collect::<String>()))?;
    a.extract(into).map_err(|e| format!("Unzipping failed: {}", e.to_string().chars().take(200).collect::<String>()))
}

/// Unpacks a gzip file (one member, as gzip and PDL write them) with the zip crate's inflater: the gzip header is
/// skipped and its deflate data read as a zip entry, with the gzip trailer's CRC-32 checked at the end.
pub fn gunzip(src: &Path, dst: &Path, stop: &dyn Fn() -> bool) -> Result<(), String> {
    let bad = |what: &str| format!("Unpacking (gzip) failed: {what}");
    let mut f = File::open(src).map_err(|e| bad(&e.to_string()))?;
    let len = f.metadata().map_err(|e| bad(&e.to_string()))?.len();
    let mut h = [0u8; 10];
    f.read_exact(&mut h).map_err(|_| bad("the file is too short"))?;
    if h[0] != 0x1f || h[1] != 0x8b || h[2] != 8 {
        return Err(bad("not a gzip file"));
    }
    let flg = h[3];
    let mut pos: u64 = 10;
    let byte = |f: &mut File, pos: &mut u64| -> Result<u8, String> {
        let mut b = [0u8; 1];
        f.read_exact(&mut b).map_err(|_| bad("its header ends early"))?;
        *pos += 1;
        Ok(b[0])
    };
    if flg & 4 != 0 {
        let lo = byte(&mut f, &mut pos)? as u64;
        let hi = byte(&mut f, &mut pos)? as u64;
        let xlen = lo | (hi << 8);
        f.seek(SeekFrom::Current(xlen as i64)).map_err(|e| bad(&e.to_string()))?;
        pos += xlen;
    }
    for flag in [8u8, 16] {
        if flg & flag != 0 {
            while byte(&mut f, &mut pos)? != 0 {}
        }
    }
    if flg & 2 != 0 {
        byte(&mut f, &mut pos)?;
        byte(&mut f, &mut pos)?;
    }
    if len < pos + 8 {
        return Err(bad("the file is too short"));
    }
    let mut trailer = [0u8; 8];
    f.seek(SeekFrom::End(-8)).map_err(|e| bad(&e.to_string()))?;
    f.read_exact(&mut trailer).map_err(|e| bad(&e.to_string()))?;
    let crc = u32::from_le_bytes(trailer[..4].try_into().unwrap());
    let isize = u32::from_le_bytes(trailer[4..].try_into().unwrap());
    let comp = len - 8 - pos;
    f.seek(SeekFrom::Start(pos)).map_err(|e| bad(&e.to_string()))?;
    // A zip local file header for the same deflate data: version 20, sizes after the data (bit 3), deflated.
    let mut hdr: Vec<u8> = vec![];
    hdr.extend(0x0403_4b50u32.to_le_bytes());
    for v in [20u16, 0x0008, 8, 0, 0x0021] {
        hdr.extend(v.to_le_bytes());
    }
    hdr.extend(crc.to_le_bytes());
    hdr.extend(0u32.to_le_bytes());
    hdr.extend(0u32.to_le_bytes());
    hdr.extend(1u16.to_le_bytes());
    hdr.extend(0u16.to_le_bytes());
    hdr.push(b'd');
    let mut reader = Cursor::new(hdr).chain(BufReader::with_capacity(1 << 20, f).take(comp));
    let opts = zip::ZipReadOptions::new().override_compressed_size(comp).override_crc(crc);
    let mut entry = zip::read::read_zipfile_from_stream_with_options(&mut reader, opts).map_err(|e| bad(&e.to_string()))?.ok_or_else(|| bad("no data"))?;
    let mut out = std::io::BufWriter::with_capacity(1 << 20, File::create(dst).map_err(|e| bad(&e.to_string()))?);
    let mut buf = vec![0u8; 1 << 20];
    let mut total: u64 = 0;
    loop {
        if stop() {
            return Err("interrupted".into());
        }
        let n = entry.read(&mut buf).map_err(|e| bad(&e.to_string()))?;
        if n == 0 {
            break;
        }
        out.write_all(&buf[..n]).map_err(|e| bad(&e.to_string()))?;
        total += n as u64;
    }
    out.flush().map_err(|e| bad(&e.to_string()))?;
    if (total & 0xffff_ffff) as u32 != isize {
        return Err(bad("its size doesn't match (a gzip file of several parts isn't supported)"));
    }
    Ok(())
}

/// The columns PDL's dataset has; a file without a name and a website or LinkedIn page isn't it.
const PDL_COLUMNS: [&str; 10] = ["id", "name", "website", "industry", "size", "founded", "locality", "region", "country", "linkedin_url"];

/// The SELECT that turns PDL rows (a relation with PDL's columns as text) into the Directory's company rows.
pub fn pdl_company_rows_sql(relation: &str, tok: &str) -> String {
    let domain = r"nullif(regexp_replace(regexp_replace(lower(trim(coalesce(website, ''))), '^(https?://)?(www\.)?', ''), '[/?#:].*$', ''), '')";
    let t = |c: &str| format!("nullif(trim({c}), '')");
    format!(
        r"
    select key, 0::bigint as sk, {} as tok, {} from (
      select
        case when domain is not null and contains(domain, '.') then 'd:' || domain
             when co_key(name) is not null then 'n:' || co_key(name) || '|' || coalesce(country, '') || '|' || coalesce(lower(city), '') end as key,
        name, case when contains(coalesce(domain, ''), '.') then domain end as domain,
        case when contains(coalesce(domain, ''), '.') then 'https://' || domain end as website,
        null::varchar as phone, city, state, country, industry, employees, null::varchar as revenue, founded, linkedin_url
      from (
        select {} as name, {domain} as domain, {} as city, {} as state,
          m.code as country, {} as industry, {} as employees,
          case when regexp_full_match(trim(coalesce(founded, '')), '[0-9]{{4}}(\.0)?') then left(trim(founded), 4) end as founded,
          case when nullif(trim(linkedin_url), '') is not null then 'https://www.' || regexp_replace(lower(trim(linkedin_url)), '^(https?://)?(www\.)?', '') end as linkedin_url
        from {relation} r left join m_pdl_country m on m.cname = lower(trim(r.country))
      )
    ) where key is not null and name is not null",
        lit(tok),
        COMPANY_FIELDS.join(", "),
        t("name"),
        t("locality"),
        t("region"),
        t("industry"),
        t("size")
    )
}

// ------------------------------------------------------------------------------------------------ the job

/// What the company import needs.
#[derive(Clone)]
pub struct CompanyImportDeps {
    pub pg: Pg,
    pub store: Arc<DirectoryStore>,
    pub model: Arc<DirectoryModel>,
    pub log: ModelLog,
    pub every: Duration,
    pub fetch: Fetch,
    /// Unzips an archive into a folder (default: the zip crate).
    pub unzip: Unzip,
    /// Public-address check of the download link (tests replace it).
    pub check_url: CheckUrl,
}

impl CompanyImportDeps {
    pub fn new(pg: Pg, store: Arc<DirectoryStore>, model: Arc<DirectoryModel>, log: ModelLog) -> CompanyImportDeps {
        CompanyImportDeps {
            pg,
            store,
            model,
            log,
            every: Duration::from_millis(500),
            fetch: http_fetch(),
            unzip: Arc::new(|f: &Path, d: &Path| unzip(f, d)),
            check_url: Arc::new(assert_public_url),
        }
    }
}

/// The directory_company_import task.
pub fn make_company_import(deps: CompanyImportDeps) -> Task {
    Arc::new(move |payload: &Value, ctx: &JobCtx| run_company_import(&deps, payload, ctx))
}

struct St {
    phase: String,
    file: Option<String>,
    history: Vec<String>,
    stage: String,
    detail: String,
    percent: f64,
    bytes_read: f64,
    bytes_total: Option<f64>,
    companies: u64,
}

impl St {
    fn snapshot(&self, with_checkpoint: bool) -> Value {
        let mut o = Map::new();
        o.insert("stage".into(), json!(self.stage));
        o.insert("detail".into(), json!(self.detail));
        o.insert("percent".into(), js_num(self.percent));
        o.insert("bytes_read".into(), js_num(self.bytes_read));
        o.insert("bytes_total".into(), self.bytes_total.map(js_num).unwrap_or(Value::Null));
        o.insert("companies".into(), json!(self.companies));
        o.insert("history".into(), json!(self.history));
        if with_checkpoint {
            o.insert("checkpoint".into(), json!({ "phase": self.phase, "file": self.file }));
        }
        o.insert("at".into(), json!(iso_now()));
        Value::Object(o)
    }
    fn stage(&mut self, phase: &str, detail: &str, percent: f64) {
        let name = stage_of(phase);
        if self.stage != name && !self.history.contains(&self.stage) {
            self.history.push(self.stage.clone());
        }
        self.stage = name.into();
        self.detail = detail.into();
        self.percent = ((percent * 10.0).round() / 10.0).clamp(0.0, 100.0);
    }
}

#[derive(Debug)]
enum Fail {
    Stopped,
    Paused,
    Permanent(String),
    Other(String),
}
impl From<String> for Fail {
    fn from(m: String) -> Self {
        Fail::Other(m)
    }
}
impl From<PgError> for Fail {
    fn from(e: PgError) -> Self {
        Fail::Other(e.message)
    }
}

fn at(phase: &str, within: f64) -> f64 {
    ORDER.iter().position(|p| *p == phase).unwrap_or(0) as f64 * 25.0 + within * 25.0
}

fn run_company_import(d: &CompanyImportDeps, payload: &Value, ctx: &JobCtx) -> Result<(), String> {
    let Some(id) = payload.get("directory_job_id").and_then(Value::as_str).filter(|s| is_uuid(s)) else { return Ok(()) };
    let pg = &d.pg;
    let Some(job) = pg
        .query(
            "update public.directory_jobs set status = 'running', attempts = attempts + 1, started_at = coalesce(started_at, now()), updated_at = now()
          where id = $1 and kind = 'directory_company_import' and status in ('queued', 'running')
          returning id::text as id, dataset_id::text as dataset_id, payload, progress",
            &[json!(id)],
        )
        .map_err(|e| e.message)?
        .into_iter()
        .next()
    else {
        return Ok(());
    };
    let job_id = text(&job["id"]);
    let ds = job["dataset_id"].as_str().unwrap_or("").to_string();
    let work = d.store.root.join("downloads").join(&job_id);
    std::fs::create_dir_all(&work).map_err(|e| e.to_string())?;
    let prev = if job["progress"].is_object() { job["progress"].clone() } else { json!({}) };
    let cpv = prev.get("checkpoint");
    let phase = cpv.and_then(|c| c.get("phase")).and_then(Value::as_str).unwrap_or("download").to_string();
    let st = St {
        stage: stage_of(&phase).into(),
        file: cpv.and_then(|c| c.get("file")).and_then(Value::as_str).map(str::to_string),
        phase,
        history: history_of(&prev),
        detail: "Starting".into(),
        percent: 0.0,
        bytes_read: 0.0,
        bytes_total: job["payload"].get("bytes").and_then(Value::as_f64),
        companies: prev.get("companies").and_then(Value::as_f64).filter(|n| n.is_finite() && *n > 0.0).unwrap_or(0.0) as u64,
    };
    let st = Arc::new(Mutex::new(st));
    let stopped = Arc::new(AtomicBool::new(false));
    let write = Arc::new(Mutex::new(()));
    let save = {
        let (pg, st, stopped, write, job_id) = (pg.clone(), st.clone(), stopped.clone(), write.clone(), job_id.clone());
        move || -> Result<(), PgError> {
            let _w = write.lock().unwrap_or_else(|e| e.into_inner());
            let snap = st.lock().unwrap().snapshot(true);
            let s = pg.value("update public.directory_jobs set progress = $2::jsonb, updated_at = now() where id = $1 returning status", &[json!(job_id), json!(snap.to_string())], "status")?;
            if s.as_str() != Some("running") {
                stopped.store(true, Ordering::SeqCst);
            }
            Ok(())
        }
    };
    let mut ticker = {
        let save = save.clone();
        Ticker::start(d.every, move || {
            let _ = save();
        })
    };
    let halted = || stopped.load(Ordering::SeqCst) || ctx.aborted();
    let check = || -> Result<(), Fail> {
        if stopped.load(Ordering::SeqCst) {
            return Err(Fail::Stopped);
        }
        if ctx.aborted() {
            return Err(Fail::Paused);
        }
        Ok(())
    };
    let stage = |phase: &str, detail: &str, percent: f64| st.lock().unwrap().stage(phase, detail, percent);
    let mut c: Option<DuckConn> = None;

    let out = (|| -> Result<(), Fail> {
        let url = job["payload"].get("url").and_then(Value::as_str).map(str::to_string);
        let download = work.join("download.part");
        let done = work.join("download.bin");

        // ------------------------------------------------------------ 1. download
        if st.lock().unwrap().phase == "download" {
            let Some(url) = url else { return Err(Fail::Permanent("The download link is gone. Start the import again with a new link.".into())) };
            if !done.exists() {
                (d.check_url)(&url).map_err(Fail::Other)?;
                let have = std::fs::metadata(&download).map(|m| m.len()).unwrap_or(0);
                stage("download", &if have > 0 { format!("Carrying on from {}", size(have as f64)) } else { "Connecting".into() }, at("download", 0.0));
                let range = (have > 0).then(|| format!("bytes={have}-"));
                let mut res = (d.fetch)(&url, "GET", range.as_deref()).map_err(Fail::Other)?;
                if res.status == 416 {
                    // Already whole.
                } else if !res.ok() {
                    return Err(Fail::Permanent(format!("The link answered {}. Links from People Data Labs expire: get a new one from their form.", res.status)));
                } else {
                    let resumed = res.status == 206;
                    if have > 0 && !resumed {
                        let _ = std::fs::remove_file(&download);
                    }
                    let from_range = total_of_range(res.header("content-range")).and_then(|n| n.parse::<f64>().ok()).unwrap_or(0.0);
                    let cl = res.header("content-length").and_then(|n| n.parse::<f64>().ok()).unwrap_or(0.0);
                    let base = if resumed { have as f64 } else { 0.0 };
                    let total = if from_range != 0.0 {
                        from_range
                    } else if cl + base != 0.0 {
                        cl + base
                    } else {
                        st.lock().unwrap().bytes_total.unwrap_or(0.0)
                    };
                    st.lock().unwrap().bytes_total = (total != 0.0).then_some(total);
                    let mut got = base;
                    let started = Instant::now();
                    let mut out = std::fs::OpenOptions::new()
                        .create(true)
                        .append(resumed)
                        .write(true)
                        .truncate(!resumed)
                        .open(&download)
                        .map_err(|e| Fail::Other(e.to_string()))?;
                    let mut buf = vec![0u8; 256 * 1024];
                    loop {
                        let n = match res.body.read(&mut buf) {
                            Ok(n) => n,
                            Err(e) => {
                                check()?;
                                return Err(Fail::Other(e.to_string()));
                            }
                        };
                        if n == 0 {
                            break;
                        }
                        out.write_all(&buf[..n]).map_err(|e| Fail::Other(e.to_string()))?;
                        got += n as f64;
                        let rate = (got - base) / started.elapsed().as_secs_f64().max(1.0);
                        let left = (total != 0.0 && rate > 0.0).then(|| ((total - got) / rate / 60.0).round() as i64);
                        {
                            let mut s = st.lock().unwrap();
                            s.bytes_read = got;
                            let detail = format!(
                                "{}{}{}; the size of the file is what's slow",
                                size(got),
                                if total != 0.0 { format!(" of {}", size(total)) } else { String::new() },
                                left.map(|l| format!(", about {l} min left")).unwrap_or_default()
                            );
                            s.stage("download", &detail, at("download", if total != 0.0 { got / total } else { 0.0 }));
                        }
                        if halted() {
                            check()?;
                        }
                    }
                    out.flush().map_err(|e| Fail::Other(e.to_string()))?;
                    drop(out);
                    if total != 0.0 && (std::fs::metadata(&download).map(|m| m.len()).unwrap_or(0) as f64) < total {
                        return Err(Fail::Other("The download ended early; it carries on from here on the next try.".into()));
                    }
                }
                std::fs::rename(&download, &done).map_err(|e| Fail::Other(e.to_string()))?;
            }
            // The link (which may carry a temporary token) isn't kept once the file is here.
            pg.execute("update public.directory_jobs set payload = payload - 'url', updated_at = now() where id = $1", &[json!(job_id)])?;
            st.lock().unwrap().phase = "unpack".into();
            save()?;
        }
        check()?;

        // ------------------------------------------------------------ 2. unpack
        if st.lock().unwrap().phase == "unpack" {
            stage("unpack", "Looking at the file", at("unpack", 0.0));
            let kind = sniff(&done);
            if kind == "7z" {
                return Err(Fail::Permanent(
                    "This is a 7-Zip archive, which climbOS can't unpack. Unpack it with 7-Zip or The Unarchiver, then import the file from Upload a dataset.".into(),
                ));
            }
            let mut data = done.clone();
            if kind == "gzip" {
                stage("unpack", "Unpacking (gzip)", at("unpack", 0.1));
                data = work.join("data");
                if let Err(e) = gunzip(&done, &data, &halted) {
                    check()?;
                    return Err(Fail::Other(e));
                }
            } else if kind == "zip" {
                stage("unpack", "Unpacking (zip); a big archive takes a few minutes", at("unpack", 0.1));
                let dir = work.join("unzipped");
                let _ = std::fs::remove_dir_all(&dir);
                std::fs::create_dir_all(&dir).map_err(|e| Fail::Other(e.to_string()))?;
                (d.unzip)(&done, &dir).map_err(Fail::Other)?;
                data = biggest_data_file(&dir).ok_or_else(|| Fail::Permanent("The archive has no CSV or JSON file in it.".into()))?;
            }
            if data != done {
                let _ = std::fs::remove_file(&done);
            }
            {
                let mut s = st.lock().unwrap();
                s.file = Some(data.to_string_lossy().into_owned());
                s.phase = "read".into();
            }
            save()?;
        }
        check()?;

        // ------------------------------------------------------------ 3. read
        let out_dir = d.model.company_source_root();
        let out_file = out_dir.join(format!("{ds}.parquet"));
        if st.lock().unwrap().phase == "read" {
            let file = st.lock().unwrap().file.clone().map(PathBuf::from);
            let Some(file) = file.filter(|f| f.exists()) else { return Err(Fail::Permanent("The downloaded file is gone. Start the import again.".into())) };
            stage("read", "Reading the file's columns", at("read", 0.0));
            c = Some(d.model.connect()?);
            let cn = c.as_ref().unwrap();
            let source = if sniff(&file) == "json" {
                format!("(select * from read_json({}, format = 'auto', records = true, maximum_object_size = 16777216, ignore_errors = true))", lit_path(&file))
            } else {
                format!("(select * from read_csv({}, header = true, all_varchar = true, sample_size = 20000, ignore_errors = true, max_line_size = 4194304))", lit_path(&file))
            };
            let cols: Vec<String> = cn.rows(&format!("describe select * from {source} limit 0"), &[])?.iter().map(|r| text(&r["column_name"]).to_lowercase()).collect();
            let has = |k: &str| cols.iter().any(|c| c == k);
            if !has("name") || !(has("website") || has("linkedin_url")) {
                return Err(Fail::Permanent(format!(
                    "This doesn't look like People Data Labs' company dataset (columns: {}).",
                    cols.iter().take(12).cloned().collect::<Vec<_>>().join(", ")
                )));
            }
            let relation = format!(
                "(select {} from {source})",
                PDL_COLUMNS.iter().map(|k| if has(k) { format!("cast({k} as varchar) as {k}") } else { format!("null::varchar as {k}") }).collect::<Vec<_>>().join(", ")
            );
            // Countries as the Directory writes them (two-letter codes).
            let countries: Vec<String> =
                cn.rows(&format!("select distinct lower(trim(country)) as v from {relation} where country is not null"), &[])?.iter().map(|r| text(&r["v"])).take(2000).collect();
            cn.run("create or replace temp table m_pdl_country (cname varchar, code varchar)")?;
            let pairs: Vec<String> = countries.iter().filter_map(|n| country_code(Some(n)).map(|code| format!("({}, {})", lit(n), lit(&code)))).collect();
            if !pairs.is_empty() {
                cn.run(&format!("insert into m_pdl_country values {}", pairs.join(", ")))?;
            }
            stage("read", "Writing companies to Parquet, sorted by company; DuckDB spills to disk to stay within its memory cap", at("read", 0.2));
            std::fs::create_dir_all(&out_dir).map_err(|e| Fail::Other(e.to_string()))?;
            let tok = token(&dataset_source(&ds), now_ms() as f64, false, Some(0.6), Some(&ds));
            let tmp = PathBuf::from(format!("{}.tmp", out_file.to_string_lossy()));
            cn.run(&format!("copy ({} order by key) to {} (format parquet, compression zstd, row_group_size 100000)", pdl_company_rows_sql(&relation, &tok), lit_path(&tmp)))?;
            std::fs::rename(&tmp, &out_file).map_err(|e| Fail::Other(e.to_string()))?;
            let n = first_num(&cn.rows(&format!("select count(*)::bigint as n from read_parquet({})", lit_path(&out_file)), &[])?, "n") as u64;
            std::fs::write(out_dir.join(format!("{ds}.rows")), n.to_string()).map_err(|e| Fail::Other(e.to_string()))?;
            c = None;
            let _ = std::fs::remove_file(&file);
            pg.execute("update public.directory_datasets set rows_read = $2, rows_imported = $2, updated_at = now() where id = $1", &[json!(ds), json!(n)])?;
            {
                let mut s = st.lock().unwrap();
                s.companies = n;
                s.phase = "build".into();
            }
            save()?;
        }
        check()?;

        // ------------------------------------------------------------ 4. build
        let companies = st.lock().unwrap().companies;
        stage(
            "build",
            &format!("Building {} companies with the Directory's people; done in batches so memory stays within its cap", en_gb(companies as f64)),
            at("build", 0.1),
        );
        d.store.with_lock(|| -> Result<(), String> {
            let conn = d.model.connect()?;
            d.model.build_companies(&conn)
        })?;
        pg.execute("update public.directory_datasets set status = 'ready', error = null, imported_at = now(), updated_at = now() where id = $1", &[json!(ds)])?;
        ticker.stop();
        let fin = {
            let mut s = st.lock().unwrap();
            if !s.history.iter().any(|h| h == COMPANY_IMPORT_STAGES[3]) {
                s.history.push(COMPANY_IMPORT_STAGES[3].into());
            }
            s.stage = "Done".into();
            s.detail = format!("{} companies from People Data Labs", en_gb(companies as f64));
            s.percent = 100.0;
            s.snapshot(false)
        };
        pg.execute(
            "update public.directory_jobs set status = 'done', result = $2::jsonb, progress = $2::jsonb, error = null, finished_at = now(), updated_at = now() where id = $1 and status = 'running'",
            &[json!(job_id), json!(fin.to_string())],
        )?;
        let _ = std::fs::remove_dir_all(&work);
        (d.log)("info", "directory company import done", &json!({ "job": job_id, "companies": companies }));
        Ok(())
    })();
    ticker.stop();
    drop(c);
    match out {
        Ok(()) => Ok(()),
        Err(e) => {
            let message = match &e {
                Fail::Stopped => "Stopped by staff.".to_string(),
                Fail::Paused => "climbOS is closing.".to_string(),
                Fail::Permanent(m) | Fail::Other(m) => m.clone(),
            };
            if matches!(e, Fail::Stopped) || (stopped.load(Ordering::SeqCst) && message.to_lowercase().contains("interrupt")) {
                return Ok(());
            }
            if matches!(e, Fail::Paused) || ctx.aborted() {
                let snap = {
                    let mut s = st.lock().unwrap();
                    s.stage = "Paused".into();
                    s.detail = "climbOS closed. It carries on from here when climbOS opens again.".into();
                    s.snapshot(true)
                };
                let _ = pg.execute("update public.directory_jobs set status = 'queued', progress = $2::jsonb, updated_at = now() where id = $1 and status = 'running'", &[json!(job_id), json!(snap.to_string())]);
                return Err("Paused while climbOS closes; it carries on at the next launch.".into());
            }
            let fin = matches!(e, Fail::Permanent(_)) || ctx.attempts >= ctx.max_attempts;
            (d.log)("warn", "directory company import failed", &json!({ "job": job_id, "final": fin, "error": message }));
            let snap = st.lock().unwrap().snapshot(true);
            let _ = pg.execute(
                "update public.directory_jobs set status = $2, error = left($3, 1000), progress = $4::jsonb,
           finished_at = case when $2 = 'failed' then now() end, updated_at = now() where id = $1 and status = 'running'",
                &[json!(job_id), json!(if fin { "failed" } else { "queued" }), json!(message), json!(snap.to_string())],
            );
            if fin {
                let _ = pg.execute("update public.directory_datasets set status = 'failed', error = left($2, 1000), updated_at = now() where id = $1 and status = 'importing'", &[json!(ds), json!(message)]);
                let _ = std::fs::remove_dir_all(&work);
                return Ok(());
            }
            Err(message)
        }
    }
}

fn now_ms() -> i64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis() as i64).unwrap_or(0)
}
