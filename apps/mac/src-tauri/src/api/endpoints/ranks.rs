//! Admin › Settings › Free data sources: Common Crawl's link rank file on this Mac (engine-api.ts `rank-file` and
//! @climbos/seo cc-ranks.ts `RankStore`), in Rust:
//!
//!   GET  /__climbos/admin/rank-file          → { available, status }   (Owners and Admins see the real status)
//!   POST /__climbos/admin/rank-file/download → { ok: "Downloading" }   (switch on, download and index in the background)
//!   POST /__climbos/admin/rank-file/remove   → { ok: "Removed" }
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
/// total, partition)`; partition is None while reading.
pub fn build_index(gz: &Path, out_dir: &Path, release: &str, level: &str, mut progress: impl FnMut(u64, u64, u64, Option<usize>)) -> Result<(u64, u64), String> {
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
            progress(lines, read.load(std::sync::atomic::Ordering::Relaxed), total, None);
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
        progress(lines, total, total, Some(p));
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
    Ok((written, index_bytes))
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

// ------------------------------------------------------------------------------------------------ the store

/// The rank file on this Mac (RankStore), at the domain level.
pub struct RankStore {
    pub dir: PathBuf,
    pub level: &'static str,
    /// Where the release page and files are (tests point them at a local server).
    pub page_url: String,
    pub data_url: Option<String>,
    /// Waits between retries (tests make them short).
    pub retry_base: Duration,
}

static PREPARING: Mutex<bool> = Mutex::new(false);

impl RankStore {
    pub fn for_data(data_dir: &Path) -> RankStore {
        let dir = std::env::var("COMMONCRAWL_DIR").ok().filter(|d| !d.trim().is_empty()).map(PathBuf::from).unwrap_or_else(|| data_dir.join("commoncrawl"));
        RankStore { dir, level: "domain", page_url: WEBGRAPH_PAGE.into(), data_url: None, retry_base: Duration::from_secs(2) }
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

    /// The Admin control's status (RankStore.status).
    pub fn status(&self) -> Value {
        let live = read_json(&self.file("status-{level}.json"));
        let state = |v: &Option<Value>| v.as_ref().and_then(|v| v.get("state")).and_then(Value::as_str).map(str::to_string);
        if let (Some(s), Some(v)) = (state(&live), &live) {
            let fresh = v.get("updatedAt").and_then(Value::as_str).and_then(|t| chrono::DateTime::parse_from_rfc3339(t).ok()).is_some_and(|t| now_ms() - t.timestamp_millis() < STALE.as_millis() as i64);
            if (s == "downloading" || s == "building") && fresh {
                return v.clone();
            }
        }
        if let Some(meta) = self.current_meta() {
            let mut out = json!({ "state": "ready", "release": meta["release"], "level": meta["level"], "count": meta["count"], "indexBytes": meta["indexBytes"], "builtAt": meta["builtAt"] });
            if let Some(v) = &live {
                if v["state"] == "ready" && v["release"] == meta["release"] && v.get("tookSeconds").is_some() {
                    out["tookSeconds"] = v["tookSeconds"].clone();
                }
            }
            return out;
        }
        if state(&live).as_deref() == Some("failed") {
            return live.unwrap_or(Value::Null);
        }
        json!({ "state": "missing" })
    }

    fn write_status(&self, v: Value) {
        let _ = fs::write(self.file("status-{level}.json"), v.to_string());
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
        if *PREPARING.lock().unwrap_or_else(|e| e.into_inner()) || self.lock_busy() {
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
        let got = reqwest::blocking::Client::builder().timeout(Duration::from_secs(15)).build().ok().and_then(|c| c.get(&self.page_url).header("user-agent", USER_AGENT).send().ok()).filter(|r| r.status().is_success()).and_then(|r| r.text().ok());
        got.and_then(|html| newest_release(&html)).unwrap_or_else(|| DEFAULT_RELEASE.into())
    }

    /// Downloads the newest release's rank file and indexes it (blocking; run it off the async runtime). Returns at
    /// once when another process is on it, or when this release is already here (checked at most weekly).
    pub fn download(&self) -> Result<(), String> {
        {
            let mut busy = PREPARING.lock().unwrap_or_else(|e| e.into_inner());
            if *busy {
                return Ok(());
            }
            *busy = true;
        }
        let out = self.prepare();
        *PREPARING.lock().unwrap_or_else(|e| e.into_inner()) = false;
        out
    }

    fn prepare(&self) -> Result<(), String> {
        fs::create_dir_all(&self.dir).map_err(|e| e.to_string())?;
        let current = self.current_meta();
        let checked = read_json(&self.dir.join("release-check.json"));
        if let (Some(_), Some(c)) = (&current, &checked) {
            if now_ms() - c.get("at").and_then(Value::as_i64).unwrap_or(0) < RELEASE_CHECK.as_millis() as i64 {
                return Ok(());
            }
        }
        let release = self.find_release();
        let _ = fs::write(self.dir.join("release-check.json"), json!({ "at": now_ms(), "release": release }).to_string());
        if current.as_ref().and_then(|m| m["release"].as_str()) == Some(release.as_str()) {
            return Ok(());
        }
        if !self.take_lock() {
            return Ok(());
        }
        let started = Instant::now();
        let started_at = now_iso();
        let out = self.fetch_and_build(&release, &started_at, current.as_ref());
        match &out {
            Ok(()) => {
                if let Some(m) = self.current_meta() {
                    self.write_status(json!({ "state": "ready", "release": release, "level": self.level, "count": m["count"], "indexBytes": m["indexBytes"], "builtAt": m["builtAt"], "tookSeconds": started.elapsed().as_secs() }));
                }
            }
            Err(e) => self.write_status(json!({ "state": "failed", "release": release, "error": e.chars().take(200).collect::<String>(), "updatedAt": now_iso() })),
        }
        let _ = fs::remove_file(self.lock_path());
        out
    }

    fn fetch_and_build(&self, release: &str, started_at: &str, old: Option<&Value>) -> Result<(), String> {
        let gz = self.dir.join(format!("{release}-{}-ranks.txt.gz", self.level));
        if !gz.is_file() {
            let url = match &self.data_url {
                Some(base) => format!("{base}/{release}/{l}/{release}-{l}-ranks.txt.gz", l = self.level),
                None => rank_file_url(release, self.level),
            };
            self.fetch_file(&url, &gz, release, started_at)?;
        }
        let out_name = format!("{release}-{}", self.level);
        self.write_status(json!({ "state": "building", "release": release, "percent": 0, "detail": "Indexing the rank file", "updatedAt": now_iso(), "startedAt": started_at }));
        let mut last = Instant::now();
        build_index(&gz, &self.dir.join(&out_name), release, self.level, |lines, read, total, partition| {
            if last.elapsed() < Duration::from_secs(2) {
                return;
            }
            last = Instant::now();
            self.touch_lock();
            let (percent, detail) = match partition {
                None => (if total > 0 { read as f64 / total as f64 * 80.0 } else { 40.0 }, format!("Indexing the rank file: {:.0} million names read", lines as f64 / 1e6)),
                Some(p) => (80.0 + p as f64 / PARTITIONS as f64 * 20.0, "Sorting the index".to_string()),
            };
            self.write_status(json!({ "state": "building", "release": release, "percent": percent.round() as i64, "detail": detail, "updatedAt": now_iso(), "startedAt": started_at }));
        })?;
        fs::write(self.file("current-{level}.json"), json!({ "dir": out_name }).to_string()).map_err(|e| e.to_string())?;
        // The download isn't needed once indexed; an older release's index goes too.
        let _ = fs::remove_file(&gz);
        if let Some(old_release) = old.and_then(|m| m["release"].as_str()).filter(|r| *r != release) {
            let _ = fs::remove_dir_all(self.dir.join(format!("{old_release}-{}", self.level)));
        }
        Ok(())
    }

    /// Downloads to `<file>.part`, resuming where it stopped; Common Crawl's "slow down" answers are waited out.
    fn fetch_file(&self, url: &str, file: &Path, release: &str, started_at: &str) -> Result<(), String> {
        let part = PathBuf::from(format!("{}.part", file.display()));
        let client = reqwest::blocking::Client::builder().timeout(None).build().map_err(|e| e.to_string())?;
        let mut total: u64 = 0;
        let wait = |attempt: u32| std::thread::sleep((self.retry_base * 2u32.pow(attempt)).min(Duration::from_secs(60)));
        for attempt in 0..12 {
            let have = fs::metadata(&part).map(|m| m.len()).unwrap_or(0);
            if total > 0 && have >= total {
                break;
            }
            let mut req = client.get(url).header("user-agent", USER_AGENT);
            if have > 0 {
                req = req.header("range", format!("bytes={have}-"));
            }
            let Ok(mut res) = req.send() else {
                wait(attempt);
                continue;
            };
            let status = res.status().as_u16();
            if status == 503 || status == 429 || status >= 500 {
                wait(attempt);
                continue;
            }
            if status == 416 {
                break;
            }
            if status != 200 && status != 206 {
                return Err(format!("Common Crawl answered {status} for the rank file."));
            }
            let resumed = status == 206;
            let length = res.content_length().unwrap_or(0);
            total = if resumed { have + length } else { length };
            let mut out = fs::OpenOptions::new().create(true).write(true).append(resumed).truncate(!resumed).open(&part).map_err(|e| e.to_string())?;
            let mut got = if resumed { have } else { 0 };
            let mut buf = vec![0u8; 1 << 20];
            let mut last = Instant::now();
            let mut broke = false;
            loop {
                match res.read(&mut buf) {
                    Ok(0) => break,
                    Ok(n) => {
                        if out.write_all(&buf[..n]).is_err() {
                            broke = true;
                            break;
                        }
                        got += n as u64;
                        if last.elapsed() > Duration::from_secs(2) {
                            last = Instant::now();
                            self.touch_lock();
                            let percent = if total > 0 { (got as f64 / total as f64 * 100.0).round() as i64 } else { 0 };
                            let gb = |b: u64| b as f64 / (1u64 << 30) as f64;
                            self.write_status(json!({ "state": "downloading", "release": release, "percent": percent, "detail": format!("Downloading Common Crawl's rank file: {:.2} of {:.1} GB", gb(got), gb(total)), "updatedAt": now_iso(), "startedAt": started_at }));
                        }
                    }
                    Err(_) => {
                        broke = true;
                        break;
                    }
                }
            }
            if broke {
                wait(attempt);
                continue;
            }
            if total == 0 || fs::metadata(&part).map(|m| m.len()).unwrap_or(0) >= total {
                break;
            }
        }
        let size = fs::metadata(&part).map(|m| m.len()).ok();
        if size.is_none() || (total > 0 && size.unwrap_or(0) < total) {
            return Err("The rank file download didn't finish.".into());
        }
        fs::rename(&part, file).map_err(|e| e.to_string())
    }
}

// ------------------------------------------------------------------------------------------------ the endpoint

async fn is_team_admin(ctx: &Ctx, caller: &Caller) -> bool {
    ctx.query_as(caller, "select public.is_team_admin() as ok", &[]).await.ok().and_then(|r| r.first().and_then(|r| r.get("ok")).and_then(Value::as_bool)) == Some(true)
}

async fn set_switch(ctx: &Ctx, caller: &Caller, on: bool) -> Result<(), ApiError> {
    ctx.query_as(caller, "select public.admin_set_setting($1, to_jsonb($2::boolean))", &[json!(RANKS_SETTING), json!(on)]).await.map(|_| ())
}

async fn rank_file(req: Request) -> Result<Reply, ApiError> {
    req.caller.signed_in()?;
    let (ctx, caller) = (&req.ctx, &req.caller);
    let admin = is_team_admin(ctx, caller).await;
    let store = RankStore::for_data(&ctx.data_dir);
    if req.method == "GET" {
        let body = if admin { json!({ "available": true, "status": store.status() }) } else { json!({ "available": false, "status": { "state": "missing" } }) };
        return Ok(Reply::ok(body));
    }
    if !admin {
        return Ok(Reply::message(403, "Only an Owner or Admin can change the rank file."));
    }
    match req.path.as_str() {
        "/__climbos/admin/rank-file/download" => {
            set_switch(ctx, caller, true).await?;
            // Progress and failures go to the status file the control reads.
            std::thread::spawn(move || {
                if let Err(e) = store.download() {
                    eprintln!("[ranks] {e}");
                }
            });
            Ok(Reply::ok(json!({ "ok": "Downloading" })))
        }
        "/__climbos/admin/rank-file/remove" => {
            store.remove().map_err(|e| ApiError::message(503, e))?;
            set_switch(ctx, caller, false).await?;
            Ok(Reply::ok(json!({ "ok": "Removed" })))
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
    build_index(&gz, &dir.join(format!("{release}-domain")), release, "domain", |_, _, _, _| {}).unwrap();
    fs::write(dir.join("current-domain.json"), json!({ "dir": format!("{release}-domain") }).to_string()).unwrap();
    RankStore { dir: dir.to_path_buf(), level: "domain", page_url: WEBGRAPH_PAGE.into(), data_url: None, retry_base: Duration::from_millis(1) }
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
        let (count, bytes) = build_index(&gz, &dir.join("idx"), "cc-main-test", "domain", |_, _, _, _| {}).unwrap();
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
        let store = RankStore { dir: dir.join("cc"), level: "domain", page_url: format!("http://127.0.0.1:{port}/page"), data_url: Some(format!("http://127.0.0.1:{port}/data")), retry_base: Duration::from_millis(10) };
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
}
