//! Admin › Data sources › Link ranks (Common Crawl): the rank file on this Mac (engine-api.ts `rank-file` and
//! @climbos/seo cc-ranks.ts `RankStore`), in Rust. Since 1.5.01 it comes on its own (ranks_auto.rs): each Mac
//! downloads its own copy while it's idle, plugged in and on Wi-Fi or Ethernet, pauses and resumes with a range, and
//! swaps in a new release once it's built and checked. The team syncs only the switch and each Mac's status.
//!
//!   GET  /__climbos/admin/rank-file          → { available, switchOn, status, team }   (Owners and Admins)
//!   POST /__climbos/admin/rank-file/download → { ok: "On" }    (the switch on; each Mac downloads when idle)
//!   POST /__climbos/admin/rank-file/remove   → { ok: "Off" }   (the switch off; each Mac removes its copy)
//!
//! The index is the TypeScript's, byte for byte, in `<data>/commoncrawl/<release>-<level>/` (ranks.bin, ranks.idx,
//! meta.json) with `current-<level>.json`, `status-<level>.json`, `release-check.json` and the `build-<level>.lock`
//! beside it, so the window's lookups (background.rs `ranks_read`) read what this writes. Lookups stay where they are.

use std::fs;
use std::io::{BufRead, BufReader, Read, Write};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{Duration, Instant, SystemTime};

use serde_json::{json, Value};

use crate::api::{ApiError, Caller, Ctx, Reply, Request, Router};

pub const WEBGRAPH_PAGE: &str = "https://commoncrawl.org/web-graphs";
pub const WEBGRAPH_DATA: &str = "https://data.commoncrawl.org/projects/hyperlinkgraph";
pub const DEFAULT_RELEASE: &str = "cc-main-2026-sep-oct-nov";
const USER_AGENT: &str = "ClimbosBot/1.0 (+https://climbos.app/bot)";
const BUCKETS: usize = 65_536;
const PARTITIONS: usize = 256;
const TEMP_RECORD: usize = 12;
const RECORD: usize = 8;
const INDEX_VERSION: u64 = 1;
const RELEASE_CHECK: Duration = Duration::from_secs(7 * 24 * 3600);
const STALE: Duration = Duration::from_secs(10 * 60);
/// The setting the switch writes (site-metrics.ts SITE_METRIC_SETTINGS.ranks).
const RANKS_SETTING: &str = "source_common_crawl_ranks";

pub fn register(r: &mut Router) {
    r.any("/__climbos/admin/rank-file", rank_file);
    r.prefix("/__climbos/admin/rank-file/", rank_file);
}

// ------------------------------------------------------------------------------------------------ the format

/// Two independent 32-bit hashes (FNV-1a and a murmur-mixed djb2) of a byte string (cc-ranks-core.ts fingerprint).
pub fn fingerprint(bytes: &[u8]) -> (u32, u32) {
    let mut a: u32 = 0x811c9dc5;
    let mut b: u32 = 5381;
    for &c in bytes {
        a = (a ^ c as u32).wrapping_mul(0x01000193);
        b = b.wrapping_mul(33) ^ c as u32;
    }
    b ^= b >> 16;
    b = b.wrapping_mul(0x85ebca6b);
    b ^= b >> 13;
    b = b.wrapping_mul(0xc2b2ae35);
    b ^= b >> 16;
    (a, b)
}

/// The newest release named in the web graph page ("cc-main-2026-sep-oct-nov").
pub fn newest_release(html: &str) -> Option<String> {
    const MONTHS: [&str; 12] = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
    let re = regex::Regex::new(r"cc-main-\d{4}-[a-z]{3}-[a-z]{3}-[a-z]{3}").expect("pattern");
    let order = |r: &str| {
        let parts: Vec<&str> = r.split('-').collect();
        let y: i64 = parts.get(2).and_then(|y| y.parse().ok()).unwrap_or(0);
        let m = parts.get(5).and_then(|l| MONTHS.iter().position(|m| m == l)).unwrap_or(0) as i64;
        y * 12 + m
    };
    re.find_iter(html).map(|m| m.as_str().to_string()).max_by_key(|r| order(r))
}

pub fn rank_file_url(release: &str, level: &str) -> String {
    format!("{WEBGRAPH_DATA}/{release}/{level}/{release}-{level}-ranks.txt.gz")
}

/// Turns a gzipped rank file into the index in `out_dir` (cc-ranks.ts buildRankIndex): 256 partition files by the
/// top byte, then each sorted into ranks.bin with the 65,537 bucket offsets in ranks.idx. `progress(lines, read,
/// total, partition)`; partition is None while reading. It returns false to stop: then Ok(None), and the folder is
/// left half built for the caller to delete.
pub fn build_index(gz: &Path, out_dir: &Path, release: &str, level: &str, mut progress: impl FnMut(u64, u64, u64, Option<usize>) -> bool) -> Result<Option<(u64, u64)>, String> {
    let e = |x: std::io::Error| x.to_string();
    fs::create_dir_all(out_dir).map_err(e)?;
    let tmp = out_dir.join("tmp");
    let _ = fs::remove_dir_all(&tmp);
    fs::create_dir_all(&tmp).map_err(e)?;
    let total = fs::metadata(gz).map_err(e)?.len();
    let mut parts: Vec<std::io::BufWriter<fs::File>> = (0..PARTITIONS).map(|i| fs::File::create(tmp.join(format!("p{i}"))).map(|f| std::io::BufWriter::with_capacity(64 * 1024, f))).collect::<Result<_, _>>().map_err(e)?;
    struct Counted<R> {
        inner: R,
        read: std::sync::Arc<std::sync::atomic::AtomicU64>,
    }
    impl<R: Read> Read for Counted<R> {
        fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
            let n = self.inner.read(buf)?;
            self.read.fetch_add(n as u64, std::sync::atomic::Ordering::Relaxed);
            Ok(n)
        }
    }
    let read = std::sync::Arc::new(std::sync::atomic::AtomicU64::new(0));
    let file = Counted { inner: fs::File::open(gz).map_err(e)?, read: read.clone() };
    let mut lines_in = BufReader::with_capacity(1 << 20, flate2::read::MultiGzDecoder::new(file));
    let (mut lines, mut count, mut last) = (0u64, 0u64, 0u64);
    let mut line = Vec::with_capacity(256);
    loop {
        line.clear();
        if lines_in.read_until(b'\n', &mut line).map_err(e)? == 0 {
            break;
        }
        lines += 1;
        let l = line.strip_suffix(b"\n").unwrap_or(&line);
        if l.is_empty() || l[0] == b'#' {
            continue;
        }
        // hc_pos \t hc_val \t pr_pos \t pr_val \t host_rev [\t n_hosts]
        let mut fields = l.split(|c| *c == b'\t');
        let rank_text = fields.next().unwrap_or(&[]);
        let rank = rank_text.iter().fold(0u64, |r, c| r.wrapping_mul(10).wrapping_add(c.wrapping_sub(b'0') as u64)) as u32;
        let host = fields.nth(3).unwrap_or(&[]);
        let host = host.split(|c| *c == b'\r').next().unwrap_or(&[]);
        if host.is_empty() || rank == 0 {
            continue;
        }
        let (h1, h2) = fingerprint(host);
        let w = &mut parts[(h1 >> 24) as usize];
        w.write_all(&h1.to_le_bytes()).map_err(e)?;
        w.write_all(&h2.to_le_bytes()).map_err(e)?;
        w.write_all(&rank.to_le_bytes()).map_err(e)?;
        count += 1;
        if lines - last > 2_000_000 {
            last = lines;
            if !progress(lines, read.load(std::sync::atomic::Ordering::Relaxed), total, None) {
                return Ok(None);
            }
        }
    }
    for p in parts.iter_mut() {
        p.flush().map_err(e)?;
    }
    drop(parts);
    let _ = count;
    let mut offsets = vec![0u32; BUCKETS + 1];
    let bin_tmp = out_dir.join("ranks.bin.tmp");
    let mut out = std::io::BufWriter::new(fs::File::create(&bin_tmp).map_err(e)?);
    let mut written: u64 = 0;
    for p in 0..PARTITIONS {
        if !progress(lines, total, total, Some(p)) {
            return Ok(None);
        }
        let path = tmp.join(format!("p{p}"));
        let data = fs::read(&path).map_err(e)?;
        let n = data.len() / TEMP_RECORD;
        let rec = |i: usize, k: usize| u32::from_le_bytes(data[i * TEMP_RECORD + k..i * TEMP_RECORD + k + 4].try_into().unwrap_or([0; 4]));
        let mut order: Vec<usize> = (0..n).collect();
        // Key: the second byte of h1 (the bucket within the partition), then h2. A stable sort, as Array.sort is.
        order.sort_by_key(|&i| (((rec(i, 0) >> 16) & 0xff) as u64) << 32 | rec(i, 4) as u64);
        for i in order {
            let h1 = rec(i, 0);
            offsets[(h1 >> 16) as usize + 1] += 1;
            out.write_all(&rec(i, 4).to_le_bytes()).map_err(e)?;
            out.write_all(&rec(i, 8).to_le_bytes()).map_err(e)?;
        }
        written += n as u64;
        let _ = fs::remove_file(&path);
    }
    out.flush().map_err(e)?;
    drop(out);
    for b in 1..=BUCKETS {
        offsets[b] += offsets[b - 1];
    }
    if offsets[BUCKETS] as u64 != written {
        return Err("The rank index came out inconsistent; build it again.".into());
    }
    let idx: Vec<u8> = offsets.iter().flat_map(|o| o.to_le_bytes()).collect();
    fs::write(out_dir.join("ranks.idx"), &idx).map_err(e)?;
    fs::rename(&bin_tmp, out_dir.join("ranks.bin")).map_err(e)?;
    let _ = fs::remove_dir_all(&tmp);
    let index_bytes = written * RECORD as u64 + idx.len() as u64;
    let meta = json!({ "version": INDEX_VERSION, "release": release, "level": level, "count": written, "sourceBytes": total, "indexBytes": index_bytes, "builtAt": now_iso() });
    fs::write(out_dir.join("meta.json"), serde_json::to_string_pretty(&meta).unwrap_or_default()).map_err(e)?;
    Ok(Some((written, index_bytes)))
}

/// A name's rank in an index folder (the reverse form, "com.acme"), as RankIndex.rankOfReversed reads it (tests and
/// checks).
pub fn rank_of_reversed(dir: &Path, rev: &str) -> Option<u32> {
    let idx = fs::read(dir.join("ranks.idx")).ok()?;
    let off = |b: usize| u32::from_le_bytes(idx[b * 4..b * 4 + 4].try_into().unwrap_or([0; 4])) as u64;
    let (h1, h2) = fingerprint(rev.as_bytes());
    let b = (h1 >> 16) as usize;
    let (start, end) = (off(b), off(b + 1));
    if end <= start {
        return None;
    }
    let mut f = fs::File::open(dir.join("ranks.bin")).ok()?;
    use std::io::Seek;
    f.seek(std::io::SeekFrom::Start(start * RECORD as u64)).ok()?;
    let mut buf = vec![0u8; ((end - start) as usize) * RECORD];
    f.read_exact(&mut buf).ok()?;
    let at = |i: usize, k: usize| u32::from_le_bytes(buf[i * RECORD + k..i * RECORD + k + 4].try_into().unwrap_or([0; 4]));
    let (mut lo, mut hi) = (0i64, (end - start) as i64 - 1);
    while lo <= hi {
        let mid = ((lo + hi) / 2) as usize;
        let v = at(mid, 0);
        if v == h2 {
            return Some(at(mid, 4));
        }
        if v < h2 {
            lo = mid as i64 + 1;
        } else {
            hi = mid as i64 - 1;
        }
    }
    None
}

/// cc-ranks-core.ts reverseHost: "www.acme.com" -> "com.acme.www", the form the rank files use.
pub fn reverse_host(name: &str) -> String {
    name.split('.').rev().collect::<Vec<_>>().join(".")
}

/// The site's host as `new URL` reads it (lower case, no trailing dot), when it's a plain host name.
fn plain_host(site: &str) -> Option<String> {
    let t = site.trim();
    let lower = t.to_ascii_lowercase();
    let full = if lower.starts_with("http://") || lower.starts_with("https://") { t.to_string() } else { format!("https://{t}") };
    let host = url::Url::parse(&full).ok()?.host_str()?.to_lowercase();
    let host = host.strip_suffix('.').unwrap_or(&host).to_string();
    let labels: Vec<&str> = host.split('.').collect();
    let ok = labels.len() >= 2 && labels.iter().all(|l| !l.is_empty() && l.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-'));
    ok.then_some(host)
}

/// cc-ranks-core.ts rankCandidates: the names a site may be ranked under, longest first (at the domain level every
/// suffix of two labels or more, "www." dropped; at the host level the host with and without "www.").
pub fn rank_candidates(site: &str, level: &str) -> Vec<String> {
    let Some(host) = plain_host(site) else { return vec![] };
    if level == "host" {
        return match host.strip_prefix("www.") {
            Some(rest) => vec![host.clone(), rest.to_string()],
            None => vec![host.clone(), format!("www.{host}")],
        };
    }
    let labels: Vec<&str> = host.strip_prefix("www.").unwrap_or(&host).split('.').collect();
    (0..labels.len()).take_while(|i| labels.len() - i >= 2).map(|i| labels[i..].join(".")).collect()
}

/// @climbos/seo site-metrics.ts siteDomain: the site's bare host ("www." dropped), or None when it isn't a website
/// address.
pub fn site_domain(raw: &str) -> Option<String> {
    let s = raw.trim().to_lowercase();
    if s.is_empty() {
        return None;
    }
    let full = if s.starts_with("http://") || s.starts_with("https://") { s } else { format!("https://{s}") };
    let host = url::Url::parse(&full).ok()?.host_str()?.to_string();
    let host = host.strip_prefix("www.").unwrap_or(&host);
    let host = host.strip_suffix('.').unwrap_or(host).to_string();
    let labels: Vec<&str> = host.split('.').collect();
    let ok = labels.len() >= 2 && labels.iter().all(|l| !l.is_empty() && l.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')) && host.len() <= 253;
    ok.then_some(host)
}

fn now_iso() -> String {
    chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Millis, true)
}

fn now_ms() -> i64 {
    chrono::Utc::now().timestamp_millis()
}

fn read_json(path: &Path) -> Option<Value> {
    serde_json::from_str(&fs::read_to_string(path).ok()?).ok()
}

// ------------------------------------------------------------------------------------------------ Common Crawl

/// The answer to a HEAD request for a rank file.
#[derive(Debug, Clone, Default)]
pub struct HeadInfo {
    pub status: u16,
    pub length: Option<u64>,
    pub etag: Option<String>,
}

/// A (ranged) GET: its status, the body's length as sent, and the body to stream.
pub struct RangeBody {
    pub status: u16,
    pub length: Option<u64>,
    pub body: Box<dyn Read + Send>,
}

/// Common Crawl's side, behind a trait so tests answer from memory (`tests::FakeHttp`): no test downloads anything.
pub trait RankHttp: Send + Sync {
    /// The web graph page (the release listing).
    fn get_text(&self, url: &str) -> Result<(u16, String), String>;
    fn head(&self, url: &str) -> Result<HeadInfo, String>;
    /// The file from byte `offset` on (`Range: bytes=offset-`, with `If-Range` when a tag is known).
    fn get_from(&self, url: &str, offset: u64, if_range: Option<&str>) -> Result<RangeBody, String>;
}

/// The real requests (blocking reqwest; run off the async runtime).
pub struct WebHttp;

fn header_u64(h: &reqwest::header::HeaderMap, name: &str) -> Option<u64> {
    h.get(name)?.to_str().ok()?.trim().parse().ok()
}

impl RankHttp for WebHttp {
    fn get_text(&self, url: &str) -> Result<(u16, String), String> {
        let c = reqwest::blocking::Client::builder().timeout(Duration::from_secs(15)).build().map_err(|e| e.to_string())?;
        let r = c.get(url).header("user-agent", USER_AGENT).send().map_err(|e| e.to_string())?;
        let status = r.status().as_u16();
        Ok((status, r.text().unwrap_or_default()))
    }

    fn head(&self, url: &str) -> Result<HeadInfo, String> {
        let c = reqwest::blocking::Client::builder().timeout(Duration::from_secs(15)).build().map_err(|e| e.to_string())?;
        let r = c.head(url).header("user-agent", USER_AGENT).send().map_err(|e| e.to_string())?;
        let etag = r.headers().get("etag").and_then(|v| v.to_str().ok()).map(str::to_string);
        Ok(HeadInfo { status: r.status().as_u16(), length: header_u64(r.headers(), "content-length"), etag })
    }

    fn get_from(&self, url: &str, offset: u64, if_range: Option<&str>) -> Result<RangeBody, String> {
        // Blocking reqwest applies the timeout to each read, so 60 s without a byte ends the request and the
        // download resumes from where it got to instead of hanging.
        let c = reqwest::blocking::Client::builder().connect_timeout(Duration::from_secs(30)).timeout(Duration::from_secs(60)).build().map_err(|e| e.to_string())?;
        let mut req = c.get(url).header("user-agent", USER_AGENT);
        if offset > 0 {
            req = req.header("range", format!("bytes={offset}-"));
            if let Some(tag) = if_range {
                req = req.header("if-range", tag);
            }
        }
        let r = req.send().map_err(|e| e.to_string())?;
        Ok(RangeBody { status: r.status().as_u16(), length: header_u64(r.headers(), "content-length"), body: Box::new(r) })
    }
}

// ------------------------------------------------------------------------------------------------ the store

/// Where a run stopped.
#[derive(Debug, Clone, PartialEq)]
pub enum Outcome {
    /// A new index was built, checked and swapped in.
    Ready,
    /// Nothing to do: the newest release is here (or was checked this week).
    UpToDate,
    /// Another run (this process or another) is on it.
    Busy,
    /// Stopped part-way (in use, on battery, a metered network, switched off); the next run resumes.
    Paused(String),
    /// Didn't start (the same reasons, or too little disk space).
    Waiting(String),
}

/// What a run may do.
pub struct RunOpts<'a> {
    /// A reason to stop now, or None to carry on (asked after every read while downloading, and often while indexing).
    pub gate: &'a dyn Fn() -> Option<String>,
    /// Free bytes on the disk holding `dir` (None: unknown, the guard lets it go).
    pub free_bytes: &'a dyn Fn(&Path) -> Option<u64>,
    /// What must stay free besides: the Directory's 10 GB floor.
    pub floor: u64,
    /// Look for a new release even when one was looked for this week.
    pub force_check: bool,
}

/// The release being fetched (`pending-<level>.json`), so a paused download resumes without asking again.
#[derive(Debug, Clone)]
struct Target {
    release: String,
    url: String,
    length: Option<u64>,
    etag: Option<String>,
    started_at: String,
}

/// Space the index needs while it's built, for a rank file of `gz` bytes: the 256 partition files (12 bytes a name)
/// and the sorted index (8 bytes a name) next to each other at the peak; 2.5 GB down made 1.2 GB of index.
pub fn unpack_need(gz: u64) -> u64 {
    gz / 4 * 5
}

fn gb(b: u64) -> String {
    format!("{:.1} GB", b as f64 / 1e9)
}

fn gb2(b: u64) -> String {
    format!("{:.2}", b as f64 / 1e9)
}

/// "1.20 of 2.50 GB, 8.4 MB/s, about 3 min left", and why it's slow when it is.
pub fn download_detail(got: u64, total: Option<u64>, rate: Option<f64>) -> String {
    let mut s = match total {
        Some(t) => format!("Downloading Common Crawl's rank file: {} of {} GB", gb2(got), gb2(t)),
        None => format!("Downloading Common Crawl's rank file: {} GB", gb2(got)),
    };
    if let Some(r) = rate.filter(|r| *r > 0.0) {
        s.push_str(&format!(", {:.1} MB/s", r / 1e6));
        if let Some(t) = total {
            let left = (t.saturating_sub(got) as f64 / r).round() as u64;
            s.push_str(&if left < 90 { format!(", about {left} s left") } else { format!(", about {} min left", (left + 30) / 60) });
        }
        if r < 1e6 {
            s.push_str(". Slow: Common Crawl is sending under 1 MB/s");
        }
    }
    s
}

/// The rank file on this Mac (RankStore), at the domain level.
pub struct RankStore {
    pub dir: PathBuf,
    pub level: &'static str,
    /// Where the release page and files are (tests point them elsewhere).
    pub page_url: String,
    pub data_url: Option<String>,
    /// Waits between retries (tests make them short).
    pub retry_base: Duration,
    pub http: std::sync::Arc<dyn RankHttp>,
}

/// Folders a run is working in (this process); another process is kept out by the lock file.
static PREPARING: Mutex<Vec<PathBuf>> = Mutex::new(Vec::new());

impl RankStore {
    pub fn for_data(data_dir: &Path) -> RankStore {
        let dir = std::env::var("COMMONCRAWL_DIR").ok().filter(|d| !d.trim().is_empty()).map(PathBuf::from).unwrap_or_else(|| data_dir.join("commoncrawl"));
        RankStore { dir, level: "domain", page_url: WEBGRAPH_PAGE.into(), data_url: None, retry_base: Duration::from_secs(2), http: std::sync::Arc::new(WebHttp) }
    }

    fn file(&self, name: &str) -> PathBuf {
        self.dir.join(name.replace("{level}", self.level))
    }

    fn current_meta(&self) -> Option<Value> {
        let pointer = read_json(&self.file("current-{level}.json"))?;
        let dir = self.dir.join(pointer.get("dir")?.as_str()?);
        let meta = read_json(&dir.join("meta.json"))?;
        let ok = meta.get("version").and_then(Value::as_u64) == Some(INDEX_VERSION) && fs::metadata(dir.join("ranks.idx")).map(|m| m.len() as usize == (BUCKETS + 1) * 4).unwrap_or(false) && dir.join("ranks.bin").is_file();
        ok.then_some(meta)
    }

    /// The current index's folder and its meta, when a whole index is there.
    fn current_index(&self) -> Option<(PathBuf, Value)> {
        let pointer = read_json(&self.file("current-{level}.json"))?;
        let dir = self.dir.join(pointer.get("dir")?.as_str()?);
        let meta = self.current_meta()?;
        Some((dir, meta))
    }

    /// RankStore.lookup: None while the index isn't on this Mac ("missing"; a lookup never downloads), else the site's
    /// rank (HostRank: the longest of its candidate names that's in the graph) or null.
    pub fn lookup(&self, site: &str) -> Option<Value> {
        let (dir, meta) = self.current_index()?;
        let release = meta.get("release").and_then(Value::as_str).unwrap_or("").to_string();
        let level = meta.get("level").and_then(Value::as_str).unwrap_or(self.level).to_string();
        let count = meta.get("count").and_then(Value::as_f64).unwrap_or(0.0);
        for name in rank_candidates(site, &level) {
            if let Some(rank) = rank_of_reversed(&dir, &reverse_host(&name)) {
                let top = ((rank as f64 / count) * 1_000_000.0).round() / 10_000.0;
                return Some(json!({ "source": "Common Crawl", "release": release, "level": level, "name": name, "rank": rank, "of": count as u64, "topPercent": top.max(0.0001) }));
            }
        }
        Some(Value::Null)
    }

    /// The index in use, for the status: release, names, size on disk, when it was built.
    fn current_summary(&self) -> Option<Value> {
        let m = self.current_meta()?;
        Some(json!({ "release": m["release"], "count": m["count"], "indexBytes": m["indexBytes"], "builtAt": m["builtAt"] }))
    }

    /// The Data sources card's status. While a new release downloads, the one in use is under `current`.
    pub fn status(&self) -> Value {
        let live = read_json(&self.file("status-{level}.json"));
        let state = live.as_ref().and_then(|v| v.get("state")).and_then(Value::as_str).map(str::to_string);
        let current = self.current_summary();
        if let (Some(s), Some(v)) = (state.as_deref(), &live) {
            if s == "off" {
                return v.clone();
            }
            let fresh = v.get("updatedAt").and_then(Value::as_str).and_then(|t| chrono::DateTime::parse_from_rfc3339(t).ok()).is_some_and(|t| now_ms() - t.timestamp_millis() < STALE.as_millis() as i64);
            if matches!(s, "downloading" | "building" | "checking" | "paused" | "waiting") && fresh {
                let mut out = v.clone();
                if let Some(c) = &current {
                    out["current"] = c.clone();
                }
                return out;
            }
        }
        if let Some(meta) = self.current_meta() {
            let mut out = json!({ "state": "ready", "release": meta["release"], "level": meta["level"], "count": meta["count"], "indexBytes": meta["indexBytes"], "builtAt": meta["builtAt"] });
            if let Some(v) = &live {
                if v["state"] == "ready" && v["release"] == meta["release"] && v.get("tookSeconds").is_some() {
                    out["tookSeconds"] = v["tookSeconds"].clone();
                }
            }
            if let Some(at) = read_json(&self.dir.join("release-check.json")).and_then(|c| c["at"].as_i64()).and_then(chrono::DateTime::from_timestamp_millis) {
                out["checkedAt"] = json!(at.to_rfc3339_opts(chrono::SecondsFormat::Millis, true));
            }
            return out;
        }
        if state.as_deref() == Some("failed") {
            return live.unwrap_or(Value::Null);
        }
        json!({ "state": "missing" })
    }

    fn write_status(&self, v: Value) {
        let _ = fs::create_dir_all(&self.dir);
        let _ = fs::write(self.file("status-{level}.json"), v.to_string());
    }

    /// The switch is off: the status says so (the files are gone, `remove`).
    pub fn write_off(&self) {
        self.write_status(json!({ "state": "off", "updatedAt": now_iso() }));
    }

    fn lock_path(&self) -> PathBuf {
        self.file("build-{level}.lock")
    }

    fn lock_busy(&self) -> bool {
        fs::metadata(self.lock_path()).and_then(|m| m.modified()).ok().and_then(|t| SystemTime::now().duration_since(t).ok()).is_some_and(|age| age < STALE)
    }

    /// Takes the lock file, or reports that a live process holds it (stale after 10 quiet minutes).
    fn take_lock(&self) -> bool {
        let path = self.lock_path();
        let create = || fs::OpenOptions::new().write(true).create_new(true).open(&path).and_then(|mut f| f.write_all(std::process::id().to_string().as_bytes()));
        if create().is_ok() {
            return true;
        }
        if !self.lock_busy() {
            let _ = fs::remove_file(&path);
            return create().is_ok();
        }
        false
    }

    fn touch_lock(&self) {
        let _ = fs::File::options().write(true).open(self.lock_path()).and_then(|f| f.set_modified(SystemTime::now()));
    }

    /// Deletes the index and any partial download; refused while a download or indexing is under way.
    pub fn remove(&self) -> Result<(), String> {
        if PREPARING.lock().unwrap_or_else(|e| e.into_inner()).contains(&self.dir) || self.lock_busy() {
            return Err("The rank file is being prepared; remove it once that's done.".into());
        }
        let Ok(rd) = fs::read_dir(&self.dir) else { return Ok(()) };
        for entry in rd.flatten() {
            let name = entry.file_name().to_string_lossy().to_string();
            if name == "release-check.json" || name.contains(&format!("-{}", self.level)) {
                let p = entry.path();
                let _ = if p.is_dir() { fs::remove_dir_all(&p) } else { fs::remove_file(&p) };
            }
        }
        Ok(())
    }

    fn find_release(&self) -> String {
        let got = self.http.get_text(&self.page_url).ok().filter(|(s, _)| (200..300).contains(s)).map(|(_, t)| t);
        got.and_then(|html| newest_release(&html)).unwrap_or_else(|| DEFAULT_RELEASE.into())
    }

    fn url_for(&self, release: &str) -> String {
        match &self.data_url {
            Some(base) => format!("{base}/{release}/{l}/{release}-{l}-ranks.txt.gz", l = self.level),
            None => rank_file_url(release, self.level),
        }
    }

    fn pending(&self) -> Option<Target> {
        let p = read_json(&self.file("pending-{level}.json"))?;
        Some(Target {
            release: p.get("release")?.as_str()?.to_string(),
            url: p.get("url")?.as_str()?.to_string(),
            length: p.get("length").and_then(Value::as_u64),
            etag: p.get("etag").and_then(Value::as_str).map(str::to_string),
            started_at: p.get("startedAt").and_then(Value::as_str).map(str::to_string).unwrap_or_else(now_iso),
        })
    }

    fn write_pending(&self, t: &Target) {
        let _ = fs::write(self.file("pending-{level}.json"), json!({ "release": t.release, "url": t.url, "length": t.length, "etag": t.etag, "startedAt": t.started_at }).to_string());
    }

    fn clear_download(&self, t: &Target) {
        let gz = self.gz_path(&t.release);
        let _ = fs::remove_file(PathBuf::from(format!("{}.part", gz.display())));
        let _ = fs::remove_file(&gz);
        let _ = fs::remove_file(self.file("pending-{level}.json"));
    }

    fn gz_path(&self, release: &str) -> PathBuf {
        self.dir.join(format!("{release}-{}-ranks.txt.gz", self.level))
    }

    /// Downloads the newest release now, whatever the Mac is doing (the old manual download; tests).
    pub fn download(&self) -> Result<(), String> {
        let gate = || None;
        let free = |_: &Path| None;
        self.run(&RunOpts { gate: &gate, free_bytes: &free, floor: 0, force_check: false }).map(|_| ())
    }

    /// One go at keeping the rank file current (blocking; run it off the async runtime): looks for a new release at
    /// most weekly, downloads it (resuming a partial download), builds and checks the index, then swaps it in for
    /// the old one in one rename and deletes the old one. Stops the moment `gate` gives a reason.
    pub fn run(&self, o: &RunOpts) -> Result<Outcome, String> {
        {
            let mut busy = PREPARING.lock().unwrap_or_else(|e| e.into_inner());
            if busy.contains(&self.dir) {
                return Ok(Outcome::Busy);
            }
            busy.push(self.dir.clone());
        }
        let out = self.run_inner(o);
        PREPARING.lock().unwrap_or_else(|e| e.into_inner()).retain(|d| d != &self.dir);
        out
    }

    fn run_inner(&self, o: &RunOpts) -> Result<Outcome, String> {
        fs::create_dir_all(&self.dir).map_err(|e| e.to_string())?;
        let current = self.current_meta();
        let target = match self.pending() {
            Some(t) => t,
            None => {
                let checked = read_json(&self.dir.join("release-check.json"));
                let checked_lately = checked.as_ref().is_some_and(|c| now_ms() - c.get("at").and_then(Value::as_i64).unwrap_or(0) < RELEASE_CHECK.as_millis() as i64);
                if current.is_some() && checked_lately && !o.force_check {
                    return Ok(Outcome::UpToDate);
                }
                if let Some(why) = (o.gate)() {
                    if current.is_none() {
                        self.write_status(json!({ "state": "waiting", "reason": why, "detail": why, "updatedAt": now_iso() }));
                    }
                    return Ok(Outcome::Waiting(why));
                }
                let before = read_json(&self.file("status-{level}.json"));
                self.write_status(json!({ "state": "checking", "percent": null, "detail": "Checking Common Crawl for a new rank file", "updatedAt": now_iso(), "startedAt": now_iso() }));
                let release = self.find_release();
                let _ = fs::write(self.dir.join("release-check.json"), json!({ "at": now_ms(), "release": release }).to_string());
                if current.as_ref().and_then(|m| m["release"].as_str()) == Some(release.as_str()) {
                    match before {
                        Some(b) => self.write_status(b),
                        None => {
                            let _ = fs::remove_file(self.file("status-{level}.json"));
                        }
                    }
                    return Ok(Outcome::UpToDate);
                }
                let url = self.url_for(&release);
                // Common Crawl's "slow down" answers come to HEAD requests too: waited out like the download's.
                let mut head = self.http.head(&url).map_err(|e| format!("Couldn't reach Common Crawl: {e}"))?;
                for attempt in 0..5u32 {
                    if !(head.status == 429 || head.status >= 500) {
                        break;
                    }
                    if let Some(why) = self.wait_or_stop((self.retry_base * 2u32.pow(attempt)).min(Duration::from_secs(60)), o) {
                        return Ok(Outcome::Waiting(why));
                    }
                    head = self.http.head(&url).map_err(|e| format!("Couldn't reach Common Crawl: {e}"))?;
                }
                if head.status == 404 {
                    return Err(format!("Common Crawl lists {release}, but its rank file isn't there yet; climbOS looks again next week."));
                }
                if !(200..300).contains(&head.status) {
                    return Err(format!("Common Crawl answered {} for the rank file.", head.status));
                }
                let t = Target { release, url, length: head.length, etag: head.etag, started_at: now_iso() };
                self.write_pending(&t);
                t
            }
        };
        if !self.take_lock() {
            return Ok(Outcome::Busy);
        }
        let started = Instant::now();
        let out = self.fetch_and_build(&target, o, current.as_ref());
        match &out {
            Ok(Outcome::Ready) => {
                if let Some(m) = self.current_meta() {
                    self.write_status(json!({ "state": "ready", "release": target.release, "level": self.level, "count": m["count"], "indexBytes": m["indexBytes"], "builtAt": m["builtAt"], "tookSeconds": started.elapsed().as_secs() }));
                }
            }
            Ok(_) => {}
            Err(e) => self.write_status(json!({ "state": "failed", "release": target.release, "error": e.chars().take(200).collect::<String>(), "updatedAt": now_iso() })),
        }
        let _ = fs::remove_file(self.lock_path());
        out
    }

    fn paused(&self, t: &Target, percent: Option<i64>, detail: String, why: &str) -> Outcome {
        self.write_status(json!({ "state": "paused", "release": t.release, "percent": percent, "detail": detail, "reason": why, "updatedAt": now_iso(), "startedAt": t.started_at }));
        Outcome::Paused(why.to_string())
    }

    /// The disk guard: the rest of the download, unpacking and the Directory's floor must fit.
    fn disk_short(&self, o: &RunOpts, download_left: u64, gz_total: u64) -> Option<String> {
        let free = (o.free_bytes)(&self.dir)?;
        let unpack = unpack_need(gz_total);
        let need = download_left + unpack + o.floor;
        (free < need).then(|| {
            let parts = if download_left > 0 { format!("{} to download, {} to unpack", gb(download_left), gb(unpack)) } else { format!("{} to unpack", gb(unpack)) };
            format!("Waits for disk space: needs {} free ({parts}, and the Directory's {} reserve); {} free", gb(need), gb(o.floor), gb(free))
        })
    }

    fn fetch_and_build(&self, t: &Target, o: &RunOpts, old: Option<&Value>) -> Result<Outcome, String> {
        let gz = self.gz_path(&t.release);
        if !gz.is_file() {
            if let Some(stop) = self.fetch_file(t, &gz, o)? {
                return Ok(stop);
            }
        }
        let gz_len = fs::metadata(&gz).map(|m| m.len()).unwrap_or(0);
        if let Some(why) = (o.gate)() {
            return Ok(self.paused(t, Some(100), format!("Downloaded; indexing waits: {why}"), &why));
        }
        if let Some(why) = self.disk_short(o, 0, gz_len) {
            self.write_status(json!({ "state": "waiting", "reason": why, "detail": why, "release": t.release, "updatedAt": now_iso() }));
            return Ok(Outcome::Waiting(why));
        }
        let out_name = format!("{}-{}", t.release, self.level);
        let new_dir = self.dir.join(&out_name);
        self.write_status(json!({ "state": "building", "release": t.release, "percent": 0, "detail": "Indexing the rank file", "updatedAt": now_iso(), "startedAt": t.started_at }));
        let mut last = Instant::now();
        let mut stopped: Option<String> = None;
        let mut pct = 0i64;
        let built = build_index(&gz, &new_dir, &t.release, self.level, |lines, read, total, partition| {
            if let Some(why) = (o.gate)() {
                stopped = Some(why);
                return false;
            }
            if last.elapsed() < Duration::from_secs(2) {
                return true;
            }
            last = Instant::now();
            self.touch_lock();
            let (percent, detail) = match partition {
                None => (if total > 0 { read as f64 / total as f64 * 80.0 } else { 40.0 }, format!("Indexing the rank file: {:.0} million names read", lines as f64 / 1e6)),
                Some(p) => (80.0 + p as f64 / PARTITIONS as f64 * 20.0, "Sorting the index (the slowest step; it reads and writes about 2 GB)".to_string()),
            };
            pct = percent.round() as i64;
            self.write_status(json!({ "state": "building", "release": t.release, "percent": pct, "detail": detail, "updatedAt": now_iso(), "startedAt": t.started_at }));
            true
        });
        let built = match built {
            Ok(b) => b,
            Err(e) => {
                // A broken download can't be indexed: it starts again from nothing next time.
                let _ = fs::remove_dir_all(&new_dir);
                self.clear_download(t);
                return Err(e);
            }
        };
        if built.is_none() {
            let _ = fs::remove_dir_all(&new_dir);
            let why = stopped.unwrap_or_else(|| "Stopped".into());
            return Ok(self.paused(t, Some(pct), format!("Indexing paused (starts over when it resumes): {why}"), &why));
        }
        if let Err(e) = verify_index(&new_dir, &t.release) {
            let _ = fs::remove_dir_all(&new_dir);
            self.clear_download(t);
            return Err(e);
        }
        // The swap: one rename of the pointer, so lookups see the old index or the new one, never half of either.
        let pointer = self.file("current-{level}.json");
        let tmp = self.file("current-{level}.json.tmp");
        fs::write(&tmp, json!({ "dir": out_name }).to_string()).map_err(|e| e.to_string())?;
        fs::rename(&tmp, &pointer).map_err(|e| e.to_string())?;
        // The download isn't needed once indexed; the older release's index goes too.
        let _ = fs::remove_file(&gz);
        let _ = fs::remove_file(self.file("pending-{level}.json"));
        if let Some(old_release) = old.and_then(|m| m["release"].as_str()).filter(|r| *r != t.release) {
            let _ = fs::remove_dir_all(self.dir.join(format!("{old_release}-{}", self.level)));
        }
        Ok(Outcome::Ready)
    }

    /// Sleeps `d` in quarter seconds, or stops early with the gate's reason.
    fn wait_or_stop(&self, d: Duration, o: &RunOpts) -> Option<String> {
        let until = Instant::now() + d;
        loop {
            if let Some(why) = (o.gate)() {
                return Some(why);
            }
            let now = Instant::now();
            if now >= until {
                return None;
            }
            std::thread::sleep((until - now).min(Duration::from_millis(250)));
        }
    }

    /// Downloads to `<file>.part`, resuming where it stopped (Range, with If-Range on the file's tag); Common Crawl's
    /// "slow down" answers are waited out. Some(outcome) when it stopped short (paused, or too little disk space).
    fn fetch_file(&self, t: &Target, file: &Path, o: &RunOpts) -> Result<Option<Outcome>, String> {
        let part = PathBuf::from(format!("{}.part", file.display()));
        let mut total = t.length;
        let have0 = fs::metadata(&part).map(|m| m.len()).unwrap_or(0);
        let size = total.unwrap_or(0);
        let percent_of = |got: u64, total: Option<u64>| total.filter(|t| *t > 0).map(|t| (got as f64 / t as f64 * 100.0).floor() as i64);
        if let Some(why) = self.disk_short(o, size.saturating_sub(have0), size) {
            self.write_status(json!({ "state": "waiting", "reason": why, "detail": why, "release": t.release, "percent": percent_of(have0, total), "updatedAt": now_iso() }));
            return Ok(Some(Outcome::Waiting(why)));
        }
        let mut attempt: u32 = 0;
        while attempt < 12 {
            let have = fs::metadata(&part).map(|m| m.len()).unwrap_or(0);
            if let Some(why) = (o.gate)() {
                return Ok(Some(self.paused(t, percent_of(have, total), format!("Paused at {} of {} GB: {why}", gb2(have), total.map(gb2).unwrap_or_else(|| "?".into())), &why)));
            }
            if total.is_some_and(|n| n > 0 && have >= n) {
                break;
            }
            self.write_status(json!({ "state": "downloading", "release": t.release, "percent": percent_of(have, total), "detail": if have > 0 { format!("Resuming at {} GB", gb2(have)) } else { "Connecting to Common Crawl".to_string() }, "updatedAt": now_iso(), "startedAt": t.started_at }));
            let backoff = (self.retry_base * 2u32.pow(attempt)).min(Duration::from_secs(60));
            let retry = |detail: &str, at: u64, total: Option<u64>| {
                self.write_status(json!({ "state": "downloading", "release": t.release, "percent": percent_of(at, total), "detail": format!("{detail}; trying again in {} s", backoff.as_secs().max(1)), "updatedAt": now_iso(), "startedAt": t.started_at }));
            };
            let res = match self.http.get_from(&t.url, have, t.etag.as_deref()) {
                Ok(r) => r,
                Err(_) => {
                    retry("Couldn't reach Common Crawl", have, total);
                    attempt += 1;
                    if let Some(why) = self.wait_or_stop(backoff, o) {
                        return Ok(Some(self.paused(t, percent_of(have, total), format!("Paused at {} GB: {why}", gb2(have)), &why)));
                    }
                    continue;
                }
            };
            if res.status == 503 || res.status == 429 || res.status >= 500 {
                retry("Common Crawl asked to slow down", have, total);
                attempt += 1;
                if let Some(why) = self.wait_or_stop(backoff, o) {
                    return Ok(Some(self.paused(t, percent_of(have, total), format!("Paused at {} GB: {why}", gb2(have)), &why)));
                }
                continue;
            }
            if res.status == 416 {
                if total.is_some_and(|n| have >= n) {
                    break;
                }
                // The range was past the end of a different file: start again.
                let _ = fs::remove_file(&part);
                attempt += 1;
                continue;
            }
            if res.status != 200 && res.status != 206 {
                return Err(format!("Common Crawl answered {} for the rank file.", res.status));
            }
            // 206 continues the partial file; a 200 is the whole file (the server ignored the range, or the file
            // changed and If-Range sent all of it), so the partial file starts over.
            let resumed = res.status == 206 && have > 0;
            let length = res.length;
            total = match (resumed, length) {
                (true, Some(l)) => Some(have + l),
                (false, Some(l)) => Some(l),
                _ => total,
            };
            let mut out = fs::OpenOptions::new().create(true).write(true).append(resumed).truncate(!resumed).open(&part).map_err(|e| e.to_string())?;
            let seg_start = if resumed { have } else { 0 };
            let mut got = seg_start;
            let mut buf = vec![0u8; 256 * 1024];
            let began = Instant::now();
            let mut last = Instant::now();
            let mut body = res.body;
            let mut broke = false;
            loop {
                match body.read(&mut buf) {
                    Ok(0) => break,
                    Ok(n) => {
                        if out.write_all(&buf[..n]).is_err() {
                            return Err("Couldn't write the rank file to disk.".into());
                        }
                        got += n as u64;
                        // Asked after every read (it's a few memory reads), so using the Mac stops it at once.
                        if let Some(why) = (o.gate)() {
                            let _ = out.flush();
                            return Ok(Some(self.paused(t, percent_of(got, total), format!("Paused at {} of {} GB: {why}", gb2(got), total.map(gb2).unwrap_or_else(|| "?".into())), &why)));
                        }
                        if last.elapsed() >= Duration::from_secs(2) {
                            last = Instant::now();
                            self.touch_lock();
                            let secs = began.elapsed().as_secs_f64();
                            let rate = (secs >= 3.0).then(|| (got - seg_start) as f64 / secs);
                            self.write_status(json!({ "state": "downloading", "release": t.release, "percent": percent_of(got, total), "detail": download_detail(got, total, rate), "bytes": got, "total": total, "updatedAt": now_iso(), "startedAt": t.started_at }));
                        }
                    }
                    Err(_) => {
                        broke = true;
                        break;
                    }
                }
            }
            let _ = out.flush();
            drop(out);
            if broke {
                if got > have {
                    attempt = 0; // progress was made: a dropped connection isn't a failed attempt
                }
                retry("The connection dropped", got, total);
                attempt += 1;
                if let Some(why) = self.wait_or_stop(backoff, o) {
                    return Ok(Some(self.paused(t, percent_of(got, total), format!("Paused at {} GB: {why}", gb2(got)), &why)));
                }
                continue;
            }
            if total.is_none() || fs::metadata(&part).map(|m| m.len()).unwrap_or(0) >= total.unwrap_or(0) {
                break;
            }
            if got > have {
                attempt = 0;
            }
            attempt += 1;
        }
        let size = fs::metadata(&part).map(|m| m.len()).ok();
        match (size, total) {
            (None, _) => return Err("The rank file download didn't finish.".into()),
            (Some(s), Some(t)) if s != t => return Err(format!("The rank file download didn't finish ({} of {} GB).", gb2(s), gb2(t))),
            _ => {}
        }
        fs::rename(&part, file).map_err(|e| e.to_string())?;
        Ok(None)
    }
}

/// Checks a freshly built index before it's swapped in: its meta, the bucket table's size and last offset, and the
/// sorted file's size all agree, and it has names in it.
pub fn verify_index(dir: &Path, release: &str) -> Result<(), String> {
    let bad = |why: &str| Err(format!("The new rank index failed its check ({why}); it will be downloaded again."));
    let Some(meta) = read_json(&dir.join("meta.json")) else { return bad("no meta") };
    let count = meta.get("count").and_then(Value::as_u64).unwrap_or(0);
    if meta.get("version").and_then(Value::as_u64) != Some(INDEX_VERSION) || meta.get("release").and_then(Value::as_str) != Some(release) {
        return bad("meta");
    }
    if count == 0 {
        return bad("no names");
    }
    let idx = fs::read(dir.join("ranks.idx")).map_err(|e| e.to_string())?;
    if idx.len() != (BUCKETS + 1) * 4 {
        return bad("bucket table");
    }
    let last = u32::from_le_bytes(idx[BUCKETS * 4..].try_into().unwrap_or([0; 4])) as u64;
    let bin = fs::metadata(dir.join("ranks.bin")).map(|m| m.len()).unwrap_or(0);
    if last != count || bin != count * RECORD as u64 {
        return bad("sizes");
    }
    Ok(())
}

// ------------------------------------------------------------------------------------------------ the endpoint

async fn is_team_admin(ctx: &Ctx, caller: &Caller) -> bool {
    ctx.query_as(caller, "select public.is_team_admin() as ok", &[]).await.ok().and_then(|r| r.first().and_then(|r| r.get("ok")).and_then(Value::as_bool)) == Some(true)
}

async fn set_switch(ctx: &Ctx, caller: &Caller, on: bool) -> Result<(), ApiError> {
    ctx.query_as(caller, "select public.admin_set_setting($1, to_jsonb($2::boolean))", &[json!(RANKS_SETTING), json!(on)]).await.map(|_| ())
}

/// The switch as the team set it: on unless set false (1.5.01: the rank file comes on its own).
async fn switch_on(ctx: &Ctx) -> bool {
    ctx.query("select value from public.platform_settings where key = $1", &[json!(RANKS_SETTING)]).await.ok().and_then(|r| r.first().and_then(|r| r.get("value")).cloned()) != Some(json!(false))
}

/// Every team Mac's own copy, from the capability reports they sync (compute_api.rs adds `ranks`).
async fn team_copies(ctx: &Ctx) -> Value {
    let me = crate::runtime::get().and_then(|r| r.team()).map(|t| t.device_id);
    let rows = ctx
        .query("select d.device_id, d.name, c.report->'ranks' as ranks, c.updated_at::text as at from climbos_team.devices d left join climbos_team.device_capabilities c using (device_id) order by d.added_at", &[])
        .await
        .unwrap_or_default();
    Value::Array(
        rows.iter()
            .map(|r| json!({ "deviceId": r["device_id"], "name": r["name"], "thisMac": me.as_deref().is_some_and(|m| r["device_id"] == json!(m)), "state": r["ranks"]["state"], "release": r["ranks"]["release"], "reportedAt": r["at"] }))
            .collect(),
    )
}

async fn rank_file(req: Request) -> Result<Reply, ApiError> {
    req.caller.signed_in()?;
    let (ctx, caller) = (&req.ctx, &req.caller);
    let admin = is_team_admin(ctx, caller).await;
    let store = RankStore::for_data(&ctx.data_dir);
    if req.method == "GET" {
        if !admin {
            return Ok(Reply::ok(json!({ "available": false, "status": { "state": "missing" } })));
        }
        let on = switch_on(ctx).await;
        let mut status = store.status();
        let off = status["state"] == "off";
        // The switch changed since the loop last looked: it looks now.
        if on == off {
            crate::ranks_auto::nudge();
        }
        if on && off {
            status = json!({ "state": "waiting", "reason": "starting", "detail": "Starting: downloads when this Mac is idle, plugged in and on Wi-Fi or Ethernet" });
        } else if !on && !off {
            status = json!({ "state": "off" });
        }
        return Ok(Reply::ok(json!({ "available": true, "switchOn": on, "status": status, "team": team_copies(ctx).await })));
    }
    if !admin {
        return Ok(Reply::message(403, "Only an Owner or Admin can change link ranks."));
    }
    match req.path.as_str() {
        // Turns it on (each Mac downloads on its own idle time) or off (each Mac removes its copy).
        "/__climbos/admin/rank-file/download" => {
            set_switch(ctx, caller, true).await?;
            crate::ranks_auto::nudge();
            Ok(Reply::ok(json!({ "ok": "On" })))
        }
        "/__climbos/admin/rank-file/remove" => {
            set_switch(ctx, caller, false).await?;
            crate::ranks_auto::nudge();
            Ok(Reply::ok(json!({ "ok": "Off" })))
        }
        _ => Ok(Reply::message(404, "Not found.")),
    }
}

/// A rank store in `dir` whose index ranks `names` (reverse form, "com.acme") 1, 2, 3… (other modules' tests).
#[cfg(test)]
pub fn test_store(dir: &Path, names: &[&str]) -> RankStore {
    let release = "cc-main-test";
    fs::create_dir_all(dir).unwrap();
    let gz = dir.join("src.gz");
    let mut enc = flate2::write::GzEncoder::new(fs::File::create(&gz).unwrap(), flate2::Compression::fast());
    enc.write_all(b"#harmonicc_pos\t#harmonicc_val\t#pr_pos\t#pr_val\t#host_rev\n").unwrap();
    for (i, n) in names.iter().enumerate() {
        writeln!(enc, "{}\t1\t{}\t1\t{n}", i + 1, i + 1).unwrap();
    }
    enc.finish().unwrap();
    build_index(&gz, &dir.join(format!("{release}-domain")), release, "domain", |_, _, _, _| true).unwrap();
    fs::write(dir.join("current-domain.json"), json!({ "dir": format!("{release}-domain") }).to_string()).unwrap();
    RankStore { dir: dir.to_path_buf(), level: "domain", page_url: WEBGRAPH_PAGE.into(), data_url: None, retry_base: Duration::from_millis(1), http: std::sync::Arc::new(WebHttp) }
}

/// Common Crawl from memory for tests: the release page and rank files, with ranges, dropped connections and
/// "slow down" answers on request, and a log of every request. Nothing leaves the machine.
#[cfg(test)]
pub mod fake {
    use super::*;
    use std::collections::HashMap;
    use std::sync::atomic::{AtomicU64, AtomicUsize, Ordering};
    use std::sync::Arc;

    #[derive(Default)]
    pub struct FakeHttp {
        pub page: Mutex<String>,
        /// url -> (bytes, etag)
        pub files: Mutex<HashMap<String, (Vec<u8>, String)>>,
        /// The next N file requests answer 503.
        pub slow_downs: AtomicUsize,
        /// The next body ends with an error after this many bytes (a dropped connection), once.
        pub drop_after: Mutex<Option<u64>>,
        /// Answer ranges (false: always the whole file, as a server without range support does).
        pub no_ranges: std::sync::atomic::AtomicBool,
        /// Body bytes served so far, across requests.
        pub served: Arc<AtomicU64>,
        /// "GET page", "HEAD <url>", "GET <url> @<offset>".
        pub log: Mutex<Vec<String>>,
    }

    impl FakeHttp {
        pub fn new() -> Arc<FakeHttp> {
            Arc::new(FakeHttp::default())
        }
        pub fn publish(&self, release: &str, url: &str, body: Vec<u8>) {
            *self.page.lock().unwrap() = format!("<a href='x'>{release}</a>");
            self.files.lock().unwrap().insert(url.to_string(), (body, format!("\"{release}\"")));
        }
        pub fn log(&self) -> Vec<String> {
            self.log.lock().unwrap().clone()
        }
    }

    struct Body {
        data: Vec<u8>,
        at: usize,
        fail_at: Option<usize>,
        served: Arc<AtomicU64>,
    }

    impl Read for Body {
        fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
            if self.fail_at.is_some_and(|f| self.at >= f) {
                return Err(std::io::Error::new(std::io::ErrorKind::ConnectionReset, "reset"));
            }
            let end = self.data.len().min(self.at + buf.len().min(4096)).min(self.fail_at.unwrap_or(usize::MAX));
            let n = end - self.at;
            buf[..n].copy_from_slice(&self.data[self.at..end]);
            self.at = end;
            self.served.fetch_add(n as u64, Ordering::SeqCst);
            Ok(n)
        }
    }

    impl RankHttp for FakeHttp {
        fn get_text(&self, url: &str) -> Result<(u16, String), String> {
            self.log.lock().unwrap().push(format!("GET page {url}"));
            Ok((200, self.page.lock().unwrap().clone()))
        }
        fn head(&self, url: &str) -> Result<HeadInfo, String> {
            self.log.lock().unwrap().push(format!("HEAD {url}"));
            Ok(match self.files.lock().unwrap().get(url) {
                Some((b, tag)) => HeadInfo { status: 200, length: Some(b.len() as u64), etag: Some(tag.clone()) },
                None => HeadInfo { status: 404, length: None, etag: None },
            })
        }
        fn get_from(&self, url: &str, offset: u64, if_range: Option<&str>) -> Result<RangeBody, String> {
            self.log.lock().unwrap().push(format!("GET {url} @{offset}"));
            if self.slow_downs.load(Ordering::SeqCst) > 0 {
                self.slow_downs.fetch_sub(1, Ordering::SeqCst);
                return Ok(RangeBody { status: 503, length: Some(0), body: Box::new(std::io::empty()) });
            }
            let Some((bytes, tag)) = self.files.lock().unwrap().get(url).cloned() else {
                return Ok(RangeBody { status: 404, length: Some(0), body: Box::new(std::io::empty()) });
            };
            let ranged = offset > 0 && !self.no_ranges.load(Ordering::SeqCst) && if_range.is_none_or(|t| t == tag);
            let (status, data) = if ranged { (206, bytes[offset as usize..].to_vec()) } else { (200, bytes) };
            let fail_at = self.drop_after.lock().unwrap().take().map(|n| n as usize);
            Ok(RangeBody { status, length: Some(data.len() as u64), body: Box::new(Body { data, at: 0, fail_at, served: self.served.clone() }) })
        }
    }

    /// A gzipped rank file naming `names` (reverse form) 1, 2, 3…, padded with `filler` more names.
    pub fn rank_file(names: &[&str], filler: usize) -> Vec<u8> {
        let mut e = flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::none());
        e.write_all(b"#harmonicc_pos\t#harmonicc_val\t#pr_pos\t#pr_val\t#host_rev\n").unwrap();
        for (i, n) in names.iter().enumerate() {
            writeln!(e, "{}\t1\t{}\t1\t{n}", i + 1, i + 1).unwrap();
        }
        for i in 0..filler {
            writeln!(e, "{}\t1\t{}\t1\tcom.filler{i}", names.len() + i + 1, names.len() + i + 1).unwrap();
        }
        e.finish().unwrap()
    }

    /// A store in a fresh folder that asks `http` for everything.
    pub fn store(name: &str, http: Arc<FakeHttp>) -> RankStore {
        let dir = std::env::temp_dir().join(format!("climbos-ranks-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        RankStore { dir, level: "domain", page_url: "https://cc.test/web-graphs".into(), data_url: Some("https://cc.test/data".into()), retry_base: Duration::from_millis(1), http }
    }

    pub fn url(release: &str) -> String {
        format!("https://cc.test/data/{release}/domain/{release}-domain-ranks.txt.gz")
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use flate2::write::GzEncoder;

    #[test]
    fn fingerprints_match_the_typescript() {
        // Values from cc-ranks-core.ts fingerprint (node -e).
        assert_eq!(fingerprint(b"com.example"), FP_EXAMPLE);
        assert_eq!(newest_release("x cc-main-2026-jan-feb-mar y cc-main-2025-sep-oct-nov cc-main-2026-sep-oct-nov"), Some("cc-main-2026-sep-oct-nov".into()));
        assert_eq!(rank_file_url("r", "domain"), "https://data.commoncrawl.org/projects/hyperlinkgraph/r/domain/r-domain-ranks.txt.gz");
    }

    const FP_EXAMPLE: (u32, u32) = (2309349742, 2916562978);

    fn gz_file(path: &Path, lines: &[String]) {
        let mut e = GzEncoder::new(fs::File::create(path).unwrap(), flate2::Compression::fast());
        e.write_all(b"#harmonicc_pos\t#harmonicc_val\t#pr_pos\t#pr_val\t#host_rev\n").unwrap();
        for l in lines {
            e.write_all(l.as_bytes()).unwrap();
            e.write_all(b"\n").unwrap();
        }
        e.finish().unwrap();
    }

    #[test]
    fn builds_an_index_the_window_can_read() {
        let dir = std::env::temp_dir().join(format!("climbos-ranks-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let lines: Vec<String> = (1..=5000).map(|i| format!("{i}\t1.0\t{i}\t0.1\tcom.site{i}")).collect();
        let gz = dir.join("r.gz");
        gz_file(&gz, &lines);
        let (count, bytes) = build_index(&gz, &dir.join("idx"), "cc-main-test", "domain", |_, _, _, _| true).unwrap().unwrap();
        assert_eq!(count, 5000);
        assert_eq!(bytes, 5000 * 8 + (BUCKETS as u64 + 1) * 4);
        assert_eq!(rank_of_reversed(&dir.join("idx"), "com.site1"), Some(1));
        assert_eq!(rank_of_reversed(&dir.join("idx"), "com.site4321"), Some(4321));
        assert_eq!(rank_of_reversed(&dir.join("idx"), "com.nowhere"), None);
        let meta = read_json(&dir.join("idx/meta.json")).unwrap();
        assert_eq!((meta["version"].clone(), meta["count"].clone(), meta["level"].clone()), (json!(1), json!(5000), json!("domain")));
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn downloads_indexes_and_removes() {
        // A local stand-in for Common Crawl: the release page and the rank file (with one "slow down" first).
        let dir = std::env::temp_dir().join(format!("climbos-ranks-dl-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let src = dir.join("src.gz");
        gz_file(&src, &(1..=300).map(|i| format!("{i}\t1\t{i}\t1\tcom.x{i}")).collect::<Vec<_>>());
        let body = fs::read(&src).unwrap();
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        std::thread::spawn(move || {
            let mut served_503 = false;
            for s in listener.incoming().flatten() {
                let mut s = s;
                let mut head = [0u8; 4096];
                let n = s.read(&mut head).unwrap_or(0);
                let req = String::from_utf8_lossy(&head[..n]).to_string();
                let path = req.split_whitespace().nth(1).unwrap_or("").to_string();
                let reply = if path == "/page" {
                    let html = "<a>cc-main-2026-jan-feb-mar</a>";
                    format!("HTTP/1.1 200 OK\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{html}", html.len()).into_bytes()
                } else if !served_503 {
                    served_503 = true;
                    b"HTTP/1.1 503 Slow Down\r\ncontent-length: 0\r\nconnection: close\r\n\r\n".to_vec()
                } else {
                    let mut r = format!("HTTP/1.1 200 OK\r\ncontent-length: {}\r\nconnection: close\r\n\r\n", body.len()).into_bytes();
                    r.extend_from_slice(&body);
                    r
                };
                let _ = s.write_all(&reply);
            }
        });
        let store = RankStore { dir: dir.join("cc"), level: "domain", page_url: format!("http://127.0.0.1:{port}/page"), data_url: Some(format!("http://127.0.0.1:{port}/data")), retry_base: Duration::from_millis(10), http: std::sync::Arc::new(WebHttp) };
        assert_eq!(store.status(), json!({ "state": "missing" }));
        store.download().unwrap();
        let st = store.status();
        assert_eq!((st["state"].clone(), st["release"].clone(), st["count"].clone()), (json!("ready"), json!("cc-main-2026-jan-feb-mar"), json!(300)));
        assert!(st.get("tookSeconds").is_some());
        assert_eq!(rank_of_reversed(&store.dir.join("cc-main-2026-jan-feb-mar-domain"), "com.x7"), Some(7));
        assert!(!store.dir.join("cc-main-2026-jan-feb-mar-domain-ranks.txt.gz").exists(), "the download goes once indexed");
        // Lookups: the longest candidate name in the graph; null when it isn't ranked.
        let hit = store.lookup("https://shop.x7.com/page").unwrap();
        assert_eq!(hit, json!({ "source": "Common Crawl", "release": "cc-main-2026-jan-feb-mar", "level": "domain", "name": "x7.com", "rank": 7, "of": 300, "topPercent": 2.3333 }));
        assert_eq!(store.lookup("nobody-ranks-this.example"), Some(Value::Null));
        assert_eq!(rank_candidates("https://WWW.Shop.Acme.co.uk./x", "domain"), vec!["shop.acme.co.uk", "acme.co.uk", "co.uk"]);
        assert_eq!(rank_candidates("acme.com", "host"), vec!["acme.com", "www.acme.com"]);
        assert_eq!(rank_candidates("localhost", "domain"), Vec::<String>::new());
        assert_eq!(site_domain(" https://www.Acme.com/about "), Some("acme.com".into()));
        assert_eq!(site_domain("not a site"), None);
        // Checked this week already: nothing more to do.
        store.download().unwrap();
        // Refused while another process holds a fresh lock.
        fs::write(store.lock_path(), "1").unwrap();
        assert!(store.remove().is_err());
        fs::remove_file(store.lock_path()).unwrap();
        store.remove().unwrap();
        assert_eq!(store.status(), json!({ "state": "missing" }));
        assert_eq!(store.lookup("x7.com"), None);
        let _ = fs::remove_dir_all(&dir);
    }

    // ---------------------------------------------------------------- 1.5.01: automatic, resumable, kept current

    use super::fake::{rank_file, store as fake_store, url, FakeHttp};
    use std::sync::atomic::Ordering;

    fn opts<'a>(gate: &'a dyn Fn() -> Option<String>, free: &'a dyn Fn(&Path) -> Option<u64>) -> RunOpts<'a> {
        RunOpts { gate, free_bytes: free, floor: 10_000_000_000, force_check: false }
    }
    const PLENTY: Option<u64> = Some(1_000_000_000_000);

    #[test]
    fn a_dropped_connection_resumes_with_a_range() {
        let http = FakeHttp::new();
        let body = rank_file(&["com.acme"], 20_000);
        http.publish("cc-main-2026-jan-feb-mar", &url("cc-main-2026-jan-feb-mar"), body.clone());
        *http.drop_after.lock().unwrap() = Some(body.len() as u64 / 3);
        http.slow_downs.store(1, Ordering::SeqCst);
        let s = fake_store("resume", http.clone());
        let (go, free) = (|| None, |_: &Path| PLENTY);
        assert_eq!(s.run(&opts(&go, &free)).unwrap(), Outcome::Ready);
        let gets: Vec<String> = http.log().into_iter().filter(|l| l.starts_with("GET https")).collect();
        let third = body.len() / 3;
        // A "slow down", then the whole file from 0 dropping a third of the way, then the rest from there.
        assert_eq!(gets, vec![format!("GET {} @0", url("cc-main-2026-jan-feb-mar")), format!("GET {} @0", url("cc-main-2026-jan-feb-mar")), format!("GET {} @{third}", url("cc-main-2026-jan-feb-mar"))]);
        assert_eq!(http.served.load(Ordering::SeqCst), body.len() as u64, "no byte is downloaded twice");
        assert_eq!(s.lookup("acme.com").unwrap()["rank"], json!(1));
        assert!(!s.file("pending-{level}.json").exists() && !s.gz_path("cc-main-2026-jan-feb-mar").exists());
        let _ = fs::remove_dir_all(&s.dir);
    }

    #[test]
    fn using_the_mac_pauses_and_idle_resumes_where_it_stopped() {
        let http = FakeHttp::new();
        let body = rank_file(&["com.acme"], 20_000);
        let r = "cc-main-2026-jan-feb-mar";
        http.publish(r, &url(r), body.clone());
        let s = fake_store("pause", http.clone());
        let served = http.served.clone();
        let half = body.len() as u64 / 2;
        // Someone touches the keyboard halfway through.
        let in_use = move || (served.load(Ordering::SeqCst) >= half).then(|| "Waits until the Mac is idle".to_string());
        let free = |_: &Path| PLENTY;
        let got = s.run(&opts(&in_use, &free)).unwrap();
        assert_eq!(got, Outcome::Paused("Waits until the Mac is idle".into()));
        let part = PathBuf::from(format!("{}.part", s.gz_path(r).display()));
        let kept = fs::metadata(&part).unwrap().len();
        assert!(kept >= half && kept < body.len() as u64, "the partial download is kept ({kept} of {})", body.len());
        let st = s.status();
        assert_eq!((st["state"].clone(), st["reason"].clone()), (json!("paused"), json!("Waits until the Mac is idle")));
        assert!(st["detail"].as_str().unwrap().starts_with("Paused at"), "{st}");
        assert!(st["percent"].as_i64().unwrap() >= 50);
        // Idle again: it carries on from the partial file, without asking Common Crawl for the release again.
        let go = || None;
        assert_eq!(s.run(&opts(&go, &free)).unwrap(), Outcome::Ready);
        let log = http.log();
        assert_eq!(log.iter().filter(|l| l.starts_with("GET page")).count(), 1);
        assert_eq!(log.last().unwrap(), &format!("GET {} @{kept}", url(r)));
        assert_eq!(s.status()["state"], json!("ready"));
        let _ = fs::remove_dir_all(&s.dir);
    }

    #[test]
    fn a_new_release_downloads_beside_the_old_one_and_swaps_in() {
        let http = FakeHttp::new();
        let (a, b) = ("cc-main-2026-jan-feb-mar", "cc-main-2026-sep-oct-nov");
        http.publish(a, &url(a), rank_file(&["com.acme", "com.beta"], 100));
        let s = fake_store("swap", http.clone());
        let (go, free) = (|| None, |_: &Path| PLENTY);
        assert_eq!(s.run(&opts(&go, &free)).unwrap(), Outcome::Ready);
        assert_eq!(s.lookup("beta.com").unwrap()["rank"], json!(2));
        // Checked this week: no request at all.
        let before = http.log().len();
        assert_eq!(s.run(&opts(&go, &free)).unwrap(), Outcome::UpToDate);
        assert_eq!(http.log().len(), before);
        // Common Crawl publishes a new file; the weekly check finds it.
        http.publish(b, &url(b), rank_file(&["com.beta", "com.acme"], 20_000));
        let served = http.served.clone();
        let start = served.load(Ordering::SeqCst);
        let stop_soon = move || (served.load(Ordering::SeqCst) > start + 50_000).then(|| "Waits for power (pauses on battery)".to_string());
        let o = RunOpts { gate: &stop_soon, free_bytes: &free, floor: 0, force_check: true };
        assert!(matches!(s.run(&o).unwrap(), Outcome::Paused(_)));
        // While the new one is half there, the old index still answers, and the status shows both.
        assert_eq!(s.lookup("beta.com").unwrap()["release"], json!(a));
        let st = s.status();
        assert_eq!((st["state"].clone(), st["release"].clone(), st["current"]["release"].clone()), (json!("paused"), json!(b), json!(a)));
        assert_eq!(s.run(&opts(&go, &free)).unwrap(), Outcome::Ready);
        assert_eq!(s.lookup("beta.com").unwrap(), json!({ "source": "Common Crawl", "release": b, "level": "domain", "name": "beta.com", "rank": 1, "of": 20_002, "topPercent": 0.005 }));
        assert!(!s.dir.join(format!("{a}-domain")).exists(), "the old index is deleted after the swap");
        assert!(!s.file("current-{level}.json.tmp").exists());
        assert!(!s.gz_path(b).exists() && !s.file("pending-{level}.json").exists());
        assert_eq!(s.status()["release"], json!(b));
        let _ = fs::remove_dir_all(&s.dir);
    }

    #[test]
    fn a_broken_file_never_replaces_the_index_in_use() {
        let http = FakeHttp::new();
        let (a, b) = ("cc-main-2026-jan-feb-mar", "cc-main-2026-sep-oct-nov");
        http.publish(a, &url(a), rank_file(&["com.acme"], 10));
        let s = fake_store("broken", http.clone());
        let (go, free) = (|| None, |_: &Path| PLENTY);
        s.run(&opts(&go, &free)).unwrap();
        let mut junk = rank_file(&["com.acme"], 1000);
        junk.truncate(junk.len() / 2);
        http.publish(b, &url(b), junk);
        let o = RunOpts { gate: &go, free_bytes: &free, floor: 0, force_check: true };
        assert!(s.run(&o).is_err());
        assert_eq!(s.lookup("acme.com").unwrap()["release"], json!(a));
        assert_eq!(s.status()["state"], json!("ready"), "the index in use still shows");
        assert!(!s.file("pending-{level}.json").exists() && !s.gz_path(b).exists(), "a broken download starts again from nothing");
        assert!(verify_index(&s.dir.join(format!("{a}-domain")), a).is_ok());
        assert!(verify_index(&s.dir.join(format!("{a}-domain")), b).is_err());
        let _ = fs::remove_dir_all(&s.dir);
    }

    #[test]
    fn too_little_disk_space_waits_and_says_why() {
        let http = FakeHttp::new();
        let r = "cc-main-2026-jan-feb-mar";
        let body = rank_file(&["com.acme"], 100);
        http.publish(r, &url(r), body.clone());
        let s = fake_store("disk", http.clone());
        let go = || None;
        let tight = |_: &Path| Some(9_000_000_000u64);
        let got = s.run(&opts(&go, &tight)).unwrap();
        let Outcome::Waiting(why) = got else { panic!("{got:?}") };
        assert!(why.starts_with("Waits for disk space: needs 10.0 GB free") && why.contains("the Directory's 10.0 GB reserve") && why.ends_with("9.0 GB free"), "{why}");
        assert!(http.log().iter().all(|l| !l.starts_with("GET https")), "nothing downloads");
        let st = s.status();
        assert_eq!((st["state"].clone(), st["reason"].clone()), (json!("waiting"), json!(why)));
        // Space freed: it goes.
        let free = |_: &Path| PLENTY;
        assert_eq!(s.run(&opts(&go, &free)).unwrap(), Outcome::Ready);
        assert_eq!(unpack_need(2_500_000_000), 3_125_000_000);
        let _ = fs::remove_dir_all(&s.dir);
    }

    #[test]
    fn waiting_before_anything_is_here_says_why() {
        let http = FakeHttp::new();
        http.publish("cc-main-2026-jan-feb-mar", &url("cc-main-2026-jan-feb-mar"), rank_file(&["com.acme"], 10));
        let s = fake_store("wait", http.clone());
        let metered = || Some("Waits for Wi-Fi or Ethernet (this network is metered or a hotspot)".to_string());
        let free = |_: &Path| PLENTY;
        assert!(matches!(s.run(&opts(&metered, &free)).unwrap(), Outcome::Waiting(_)));
        assert!(http.log().is_empty(), "not even the release check on a metered network");
        assert_eq!(s.status()["state"], json!("waiting"));
        let _ = fs::remove_dir_all(&s.dir);
    }

    #[test]
    fn download_details_say_what_is_slow() {
        assert_eq!(download_detail(1_200_000_000, Some(2_500_000_000), Some(8_400_000.0)), "Downloading Common Crawl's rank file: 1.20 of 2.50 GB, 8.4 MB/s, about 3 min left");
        assert_eq!(download_detail(2_400_000_000, Some(2_500_000_000), Some(5_000_000.0)), "Downloading Common Crawl's rank file: 2.40 of 2.50 GB, 5.0 MB/s, about 20 s left");
        assert!(download_detail(0, Some(2_500_000_000), Some(400_000.0)).ends_with("Slow: Common Crawl is sending under 1 MB/s"));
        assert_eq!(download_detail(5_000_000, None, None), "Downloading Common Crawl's rank file: 0.01 GB");
    }
}
