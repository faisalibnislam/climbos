//! The line of model downloads (src/engine/models/service.ts, `download` and friends), now beside the downloader
//! itself (models/download.rs): one file at a time, each checked against its size and SHA-256 (the checksum is
//! recorded next to the file), and none that would leave less than 10 GB free.
//!
//! The order: the download running now, then people's requests in the order they came, each with its place in line.
//! Background work (update staging, recommended models) never waits in line: while anything downloads it is refused
//! with `Paused`, and a background download running when someone asks for a model stops at once (its `.part` file
//! stays, so it resumes with a Range request) and ends with `Paused`. When the line empties the idle listeners run
//! (the manager decides when background work resumes). Someone's request is never refused because another runs.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::Instant;

use serde::Serialize;
use tokio::sync::oneshot;

use crate::models::download;

use super::decide::{disk_allows, MIN_FREE_BYTES};
use super::iso::now_ms;

/// One file to download: from where, its checksum and size, and where it goes.
#[derive(Clone, Debug, PartialEq)]
pub struct DownloadFile {
    pub url: String,
    pub sha256: String,
    pub size: u64,
    pub dest: PathBuf,
}

/// Who a download is for: someone waiting for it, or background work.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Priority {
    Person,
    Background,
}

/// How a download ended, when it didn't finish.
#[derive(Clone, Debug, PartialEq)]
pub enum DownloadError {
    /// Background work that stepped aside (or waits) for another download; never shown to a person.
    Paused { paused_for: String, for_person: bool, started: bool },
    /// Someone pressed Stop.
    Stopped,
    /// Anything else, with the downloader's message.
    Failed(String),
}

impl std::fmt::Display for DownloadError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            DownloadError::Paused { paused_for, started: true, .. } => write!(f, "Paused for {paused_for}, which someone asked for; it resumes where it stopped after that"),
            DownloadError::Paused { paused_for, for_person: true, .. } => write!(f, "Waits for {paused_for}, which someone asked for"),
            DownloadError::Paused { paused_for, .. } => write!(f, "Waits for {paused_for} to finish downloading"),
            DownloadError::Stopped => write!(f, "Download stopped."),
            DownloadError::Failed(m) => write!(f, "{m}"),
        }
    }
}

/// Why a download stopped, in plain words: "the connection dropped", never the raw error or a model id.
pub fn stop_reason(message: &str) -> String {
    let lower = message.to_lowercase();
    if lower.contains("stopped") {
        return "it was stopped".into();
    }
    if lower.contains("keeps at least") {
        return "there isn't enough free disk space (climbOS keeps 10 GB free)".into();
    }
    if lower.contains("checksum") {
        return "the file didn't match its checksum, so it was deleted".into();
    }
    if let Some(code) = regex::Regex::new(r"HTTP (\d{3})").unwrap().captures(message).map(|c| c[1].to_string()) {
        return format!("the server answered with an error (HTTP {code})");
    }
    if lower.contains("bigger than the manifest") {
        return "the file was bigger than expected, so it was deleted".into();
    }
    if regex::Regex::new(r"(?i)broke off|couldn't start|connect|timed? ?out|network|dns|reset|refused|unreachable|didn't answer|in time").unwrap().is_match(message) {
        return "the connection dropped".into();
    }
    if message.contains("in the climbOS app only") {
        return "downloads work in the climbOS app only".into();
    }
    let s = message.strip_suffix('.').unwrap_or(message);
    let mut c = s.chars();
    match c.next() {
        Some(first) if first.is_alphanumeric() || first == '_' => first.to_lowercase().chain(c).collect(),
        _ => s.to_string(),
    }
}

/// "Download stopped: the connection dropped."
pub fn stop_line(message: &str) -> String {
    format!("Download stopped: {}.", stop_reason(message))
}

/// Speed over this window; slow when under 1 MB/s for 8 s or more.
const SPEED_WINDOW_MS: i64 = 10_000;
const SLOW_AFTER_MS: i64 = 8_000;
const SLOW_BYTES_PER_SECOND: f64 = 1_000_000.0;

/// Speed over the last ~10 s, time left at it, and whether it stays slow.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Pace {
    #[serde(serialize_with = "crate::models::catalog::js::opt")]
    pub bytes_per_second: Option<f64>,
    pub seconds_left: Option<u64>,
    pub slow: bool,
}

impl Pace {
    fn none() -> Pace {
        Pace { bytes_per_second: None, seconds_left: None, slow: false }
    }
}

/// A download as the views show it (service.ts Install).
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Install {
    pub name: String,
    pub label: String,
    pub received: u64,
    pub total: u64,
    pub started_at: i64,
    pub file: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub staging: Option<bool>,
    pub priority: Priority,
    /// running, queued or paused.
    pub state: &'static str,
    pub position: Option<u64>,
    pub paused_for: Option<String>,
    #[serde(flatten)]
    pub pace: Pace,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Failed {
    pub name: String,
    pub label: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub staging: Option<bool>,
    pub reason: String,
    pub at: i64,
}

/// What actually moves bytes: models/download.rs in the app, a fake in tests.
pub trait Fetch: Send + Sync {
    fn install(&self, req: &download::Request, progress: &dyn Fn(u64, u64)) -> Result<(), String>;
    fn cancel(&self, dest: &Path);
}

pub struct RealFetch;

impl Fetch for RealFetch {
    fn install(&self, req: &download::Request, progress: &dyn Fn(u64, u64)) -> Result<(), String> {
        download::install(req, progress).map(|_| ())
    }
    fn cancel(&self, dest: &Path) {
        download::cancel(dest);
    }
}

type Done = oneshot::Sender<Result<(), DownloadError>>;

struct Job {
    id: u64,
    name: String,
    label: String,
    files: Vec<DownloadFile>,
    staging: bool,
    priority: Priority,
    total: u64,
    received: u64,
    done_before: u64,
    started_at: i64,
    file: String,
    samples: Vec<(i64, u64)>,
    stop: Option<&'static str>,
    paused_for: Option<String>,
    waiters: Vec<Done>,
}

struct PausedJob {
    name: String,
    label: String,
    received: u64,
    total: u64,
    staging: bool,
    paused_for: String,
}

#[derive(Default)]
struct Line {
    current: Option<Job>,
    queue: Vec<Job>,
    paused: Vec<PausedJob>,
    failed: BTreeMap<String, Failed>,
    last_error: Option<String>,
    next_id: u64,
}

pub type IdleListener = Arc<dyn Fn() + Send + Sync>;

pub struct Downloads {
    line: Mutex<Line>,
    fetch: Arc<dyn Fetch>,
    /// Free space on the data folder's disk (None: unknown).
    free: Arc<dyn Fn() -> Option<u64> + Send + Sync>,
    idle: Mutex<Vec<IdleListener>>,
    log: Arc<dyn Fn(&str) + Send + Sync>,
    clock: Arc<dyn Fn() -> i64 + Send + Sync>,
    started: Instant,
}

pub type Waiter = oneshot::Receiver<Result<(), DownloadError>>;

fn done(tx: Done, r: Result<(), DownloadError>) {
    let _ = tx.send(r);
}

impl Downloads {
    pub fn new(fetch: Arc<dyn Fetch>, free: Arc<dyn Fn() -> Option<u64> + Send + Sync>, log: Arc<dyn Fn(&str) + Send + Sync>) -> Arc<Downloads> {
        Arc::new(Downloads { line: Mutex::new(Line::default()), fetch, free, idle: Mutex::new(Vec::new()), log, clock: Arc::new(now_ms), started: Instant::now() })
    }

    #[cfg(test)]
    pub fn with_clock(fetch: Arc<dyn Fetch>, free: Arc<dyn Fn() -> Option<u64> + Send + Sync>, clock: Arc<dyn Fn() -> i64 + Send + Sync>) -> Arc<Downloads> {
        Arc::new(Downloads { line: Mutex::new(Line::default()), fetch, free, idle: Mutex::new(Vec::new()), log: Arc::new(|_| {}), clock, started: Instant::now() })
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, Line> {
        self.line.lock().unwrap_or_else(|p| p.into_inner())
    }

    fn now(&self) -> i64 {
        let _ = self.started;
        (self.clock)()
    }

    /// Runs `h` whenever the line of downloads empties.
    pub fn on_idle(&self, h: IdleListener) {
        self.idle.lock().unwrap().push(h);
    }

    /// Queues a download. The receiver answers when every file is in place, or why not. An immediate refusal (a file
    /// without a checksum, no disk room, background work while something downloads) is the Err.
    pub fn download(self: &Arc<Self>, name: &str, label: &str, files: Vec<DownloadFile>, staging: bool, priority: Priority) -> Result<Waiter, DownloadError> {
        if files.iter().any(|f| !crate::models::catalog::is_sha256(&f.sha256) || f.size == 0) {
            return Err(DownloadError::Failed(format!("{label} has a file without a recorded SHA-256, so it isn't downloaded.")));
        }
        let (tx, rx) = oneshot::channel();
        let mut l = self.lock();
        // Asked again: the same download, and a person's request lifts a background one to the people's line.
        let same_current = l.current.as_ref().is_some_and(|j| j.name == name && j.staging == staging);
        if same_current {
            let j = l.current.as_mut().unwrap();
            if priority == Priority::Person {
                j.priority = Priority::Person;
            }
            j.waiters.push(tx);
            return Ok(rx);
        }
        if let Some(i) = l.queue.iter().position(|j| j.name == name && j.staging == staging) {
            if priority == Priority::Person && l.queue[i].priority == Priority::Background {
                let mut j = l.queue.remove(i);
                j.priority = Priority::Person;
                j.waiters.push(tx);
                enqueue_person(&mut l.queue, j);
            } else {
                l.queue[i].waiters.push(tx);
            }
            return Ok(rx);
        }
        if priority == Priority::Background {
            if let Some(first) = l.current.as_ref().or(l.queue.first()) {
                return Err(DownloadError::Paused { paused_for: first.label.clone(), for_person: first.priority == Priority::Person, started: false });
            }
        }
        let missing: u64 = files.iter().filter(|f| std::fs::metadata(&f.dest).map(|m| m.len()).ok() != Some(f.size)).map(|f| f.size).sum();
        // Room for this one and for everything ahead of it in line.
        let ahead: u64 = l.current.iter().chain(l.queue.iter()).map(|j| j.total.saturating_sub(j.received)).sum();
        let free = (self.free)().map(|f| f.saturating_sub(ahead));
        if let Err(why) = disk_allows(free, missing, MIN_FREE_BYTES) {
            return Err(DownloadError::Failed(format!("{label} isn't downloaded: {why}")));
        }
        l.next_id += 1;
        let job = Job {
            id: l.next_id,
            name: name.into(),
            label: label.into(),
            total: files.iter().map(|f| f.size).sum(),
            files,
            staging,
            priority,
            received: 0,
            done_before: 0,
            started_at: 0,
            file: String::new(),
            samples: vec![],
            stop: None,
            paused_for: None,
            waiters: vec![tx],
        };
        if priority == Priority::Person {
            if l.last_error.as_deref().is_some_and(|e| e.starts_with(&format!("{label}:"))) {
                l.last_error = None;
            }
            enqueue_person(&mut l.queue, job);
            // Background work steps aside at once.
            let preempt = l.current.as_mut().filter(|c| c.priority == Priority::Background && c.stop.is_none()).map(|c| {
                c.stop = Some("preempt");
                c.paused_for = Some(label.to_string());
                (c.name.clone(), c.file.clone())
            });
            if let Some((who, file)) = preempt {
                (self.log)(&format!("download {who} paused for {label}, which someone asked for"));
                if !file.is_empty() {
                    self.fetch.cancel(Path::new(&file));
                }
            }
        } else {
            l.queue.push(job);
        }
        drop(l);
        self.pump();
        Ok(rx)
    }

    fn pump(self: &Arc<Self>) {
        let mut l = self.lock();
        if l.current.is_some() {
            return;
        }
        if l.queue.is_empty() {
            // Nothing waiting: whatever paused for people's downloads may decide to resume.
            l.paused.clear();
            drop(l);
            for h in self.idle.lock().unwrap().clone() {
                h();
            }
            return;
        }
        let mut job = l.queue.remove(0);
        job.started_at = self.now();
        let name = job.name.clone();
        l.paused.retain(|p| p.name != name);
        l.failed.remove(&name);
        let id = job.id;
        let files = job.files.clone();
        l.current = Some(job);
        drop(l);
        let me = Arc::clone(self);
        std::thread::Builder::new().name("model-download".into()).spawn(move || me.run(id, files)).expect("download thread");
    }

    fn run(self: &Arc<Self>, id: u64, files: Vec<DownloadFile>) {
        let mut outcome: Result<(), String> = Ok(());
        for f in &files {
            {
                let mut l = self.lock();
                let Some(j) = l.current.as_mut().filter(|j| j.id == id) else { return };
                if j.stop.is_some() {
                    outcome = Err("Download stopped.".into());
                    break;
                }
                j.file = f.dest.display().to_string();
                j.samples.clear();
            }
            let me = Arc::clone(self);
            let progress = move |got: u64, _total: u64| me.progress(id, got);
            let req = download::Request { url: f.url.clone(), sha256: f.sha256.clone(), size: f.size, dest: f.dest.clone() };
            if let Err(e) = self.fetch.install(&req, &progress) {
                outcome = Err(e);
                break;
            }
            let now = self.now();
            let mut l = self.lock();
            if let Some(j) = l.current.as_mut().filter(|j| j.id == id) {
                j.done_before += f.size;
                j.received = j.done_before.min(j.total);
                sample(j, now);
            }
        }
        let mut l = self.lock();
        let Some(mut job) = l.current.take().filter(|j| j.id == id) else { return };
        if outcome.is_ok() && job.stop == Some("preempt") && job.done_before < job.total {
            outcome = Err("Download stopped.".into());
        }
        let result = match (outcome, job.stop) {
            (Ok(()), _) => Ok(()),
            (Err(_), Some("preempt")) => {
                let paused_for = job.paused_for.clone().unwrap_or_default();
                l.paused.push(PausedJob { name: job.name.clone(), label: job.label.clone(), received: job.received, total: job.total, staging: job.staging, paused_for: paused_for.clone() });
                Err(DownloadError::Paused { paused_for: if paused_for.is_empty() { "a download".into() } else { paused_for }, for_person: true, started: true })
            }
            (Err(_), Some(_)) => Err(DownloadError::Stopped),
            (Err(msg), None) => {
                (self.log)(&format!("download {} failed: {msg}", job.name));
                let reason = stop_line(&msg);
                l.failed.insert(job.name.clone(), Failed { name: job.name.clone(), label: job.label.clone(), staging: job.staging.then_some(true), reason: reason.clone(), at: self.now() });
                if job.priority == Priority::Person {
                    l.last_error = Some(format!("{}: {reason}", job.label));
                }
                Err(DownloadError::Failed(msg))
            }
        };
        drop(l);
        for w in job.waiters.drain(..) {
            done(w, result.clone());
        }
        self.pump();
    }

    /// `in_file`: the bytes of the file downloading now (the downloader's count), added to the files already done.
    fn progress(&self, id: u64, in_file: u64) {
        let now = self.now();
        let mut l = self.lock();
        if let Some(j) = l.current.as_mut().filter(|j| j.id == id) {
            j.received = (j.done_before + in_file).min(j.total);
            sample(j, now);
        }
    }

    fn pace(&self, j: &Job) -> Pace {
        let s = &j.samples;
        if s.len() < 2 {
            return Pace::none();
        }
        let (t0, b0) = s[0];
        let (t1, b1) = s[s.len() - 1];
        let dt = (t1 - t0) as f64 / 1000.0;
        if dt < 1.0 {
            return Pace::none();
        }
        let bps = ((b1 as f64 - b0 as f64) / dt).max(0.0);
        let left = (bps > 0.0).then(|| ((j.total - j.received) as f64 / bps).ceil() as u64);
        let slow = dt >= SLOW_AFTER_MS as f64 / 1000.0 && self.now() - j.started_at >= SLOW_AFTER_MS && bps < SLOW_BYTES_PER_SECOND;
        Pace { bytes_per_second: Some(bps), seconds_left: left, slow }
    }

    fn snapshot(&self, j: &Job, state: &'static str, position: Option<u64>) -> Install {
        Install {
            name: j.name.clone(),
            label: j.label.clone(),
            received: j.received,
            total: j.total,
            started_at: j.started_at,
            file: j.file.clone(),
            staging: j.staging.then_some(true),
            priority: j.priority,
            state,
            position,
            paused_for: j.paused_for.clone(),
            pace: if state == "running" { self.pace(j) } else { Pace::none() },
        }
    }

    /// The download running now, if any.
    pub fn downloading(&self) -> Option<Install> {
        let l = self.lock();
        l.current.as_ref().map(|j| self.snapshot(j, "running", None))
    }

    /// Every download: the one running, people's requests waiting (with their place), background work paused for them.
    pub fn downloads(&self) -> Vec<Install> {
        let l = self.lock();
        let mut out: Vec<Install> = l.current.iter().map(|j| self.snapshot(j, "running", None)).collect();
        for (i, j) in l.queue.iter().enumerate() {
            out.push(self.snapshot(j, "queued", Some(i as u64 + 1)));
        }
        for p in &l.paused {
            if out.iter().any(|d| d.name == p.name) {
                continue;
            }
            out.push(Install { name: p.name.clone(), label: p.label.clone(), received: p.received, total: p.total, started_at: 0, file: String::new(), staging: p.staging.then_some(true), priority: Priority::Background, state: "paused", position: None, paused_for: Some(p.paused_for.clone()), pace: Pace::none() });
        }
        out
    }

    /// The pace of the download running now, with its label and bytes (the voice panel's "ahead of you").
    pub fn current_pace(&self) -> Option<(String, String, Priority, u64, u64, Pace)> {
        let l = self.lock();
        l.current.as_ref().map(|j| (j.name.clone(), j.label.clone(), j.priority, j.received, j.total, self.pace(j)))
    }

    /// A model's place in the waiting line (1 = next).
    pub fn place_of(&self, name: &str) -> Option<u64> {
        self.lock().queue.iter().position(|j| j.name == name).map(|i| i as u64 + 1)
    }

    /// Downloads that stopped on an error, by model, in plain words.
    pub fn failures(&self) -> Vec<Failed> {
        self.lock().failed.values().cloned().collect()
    }

    /// Forgets a model's stopped download (it was removed, or its files cleaned up).
    pub fn forget_failure(&self, name: &str, label: &str) {
        let mut l = self.lock();
        l.failed.remove(name);
        if l.last_error.as_deref().is_some_and(|e| e.starts_with(&format!("{label}:"))) {
            l.last_error = None;
        }
    }

    pub fn last_error(&self) -> Option<String> {
        self.lock().last_error.clone()
    }

    /// Whether anything downloads or waits to (background work starts only when this is false).
    pub fn busy(&self) -> bool {
        let l = self.lock();
        l.current.is_some() || !l.queue.is_empty()
    }

    /// Whether `name` downloads or waits to (Remove is refused then).
    pub fn has(&self, name: &str) -> bool {
        let l = self.lock();
        l.current.as_ref().is_some_and(|j| j.name == name) || l.queue.iter().any(|j| j.name == name)
    }

    /// Stops a download: `name`'s (waiting or running), or the one running. It keeps its partial file and resumes.
    pub fn cancel(self: &Arc<Self>, name: Option<&str>) {
        let mut l = self.lock();
        if let Some(n) = name {
            if let Some(i) = l.queue.iter().position(|j| j.name == n) {
                let mut j = l.queue.remove(i);
                for w in j.waiters.drain(..) {
                    done(w, Err(DownloadError::Stopped));
                }
                if l.current.is_none() {
                    drop(l);
                    self.pump();
                    return;
                }
            }
        }
        let Some(job) = l.current.as_mut().filter(|j| name.is_none_or(|n| j.name == n)) else { return };
        job.stop = Some("cancel");
        let file = job.file.clone();
        drop(l);
        if !file.is_empty() {
            self.fetch.cancel(Path::new(&file));
        }
    }

    /// The bytes received so far by the running download of `name` (tests).
    #[cfg(test)]
    pub fn received(&self, name: &str) -> Option<u64> {
        self.lock().current.as_ref().filter(|j| j.name == name).map(|j| j.received)
    }
}

fn enqueue_person(queue: &mut Vec<Job>, job: Job) {
    match queue.iter().position(|j| j.priority == Priority::Background) {
        Some(i) => queue.insert(i, job),
        None => queue.push(job),
    }
}

fn sample(j: &mut Job, now: i64) {
    j.samples.push((now, j.received));
    while j.samples.len() > 2 && now - j.samples[1].0 >= SPEED_WINDOW_MS {
        j.samples.remove(0);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::query::fake::block_on;
    use std::sync::atomic::{AtomicI64, Ordering};
    use std::sync::Condvar;

    /// A fetcher whose downloads wait until released (or cancelled); each records its file.
    #[derive(Default)]
    pub struct Gate {
        state: Mutex<(Vec<PathBuf>, Vec<PathBuf>, Vec<PathBuf>)>, // started, released, cancelled
        cv: Condvar,
    }

    impl Gate {
        pub fn release(&self, dest: &Path) {
            self.state.lock().unwrap().1.push(dest.to_path_buf());
            self.cv.notify_all();
        }
        pub fn started(&self) -> Vec<PathBuf> {
            self.state.lock().unwrap().0.clone()
        }
        pub fn wait_started(&self, n: usize) {
            let mut s = self.state.lock().unwrap();
            while s.0.len() < n {
                s = self.cv.wait_timeout(s, std::time::Duration::from_millis(50)).unwrap().0;
            }
        }
    }

    impl Fetch for Gate {
        fn install(&self, req: &download::Request, progress: &dyn Fn(u64, u64)) -> Result<(), String> {
            {
                self.state.lock().unwrap().0.push(req.dest.clone());
                self.cv.notify_all();
            }
            progress(req.size / 2, req.size);
            let mut s = self.state.lock().unwrap();
            loop {
                if let Some(i) = s.2.iter().position(|d| d == &req.dest) {
                    s.2.remove(i);
                    return Err("Download stopped.".into());
                }
                if let Some(i) = s.1.iter().position(|d| d == &req.dest) {
                    s.1.remove(i);
                    break;
                }
                s = self.cv.wait_timeout(s, std::time::Duration::from_millis(50)).unwrap().0;
            }
            drop(s);
            progress(req.size, req.size);
            Ok(())
        }
        fn cancel(&self, dest: &Path) {
            self.state.lock().unwrap().2.push(dest.to_path_buf());
            self.cv.notify_all();
        }
    }

    fn file(name: &str, size: u64) -> Vec<DownloadFile> {
        vec![DownloadFile { url: format!("https://huggingface.co/x/{name}"), sha256: "a".repeat(64), size, dest: PathBuf::from(format!("/nonexistent/models/{name}/f")) }]
    }

    fn line(gate: &Arc<Gate>, free: Option<u64>) -> Arc<Downloads> {
        let clock = Arc::new(AtomicI64::new(1_000));
        let c = clock.clone();
        Downloads::with_clock(gate.clone(), Arc::new(move || free), Arc::new(move || c.load(Ordering::Relaxed)))
    }

    #[test]
    fn peoples_downloads_go_first_and_background_steps_aside() {
        let gate = Arc::new(Gate::default());
        let d = line(&gate, None);
        let bg = d.download("trial", "Trial", file("trial", 100), true, Priority::Background).unwrap();
        gate.wait_started(1);
        // Background work is refused while anything downloads.
        assert_eq!(d.download("other", "Other", file("other", 10), true, Priority::Background).unwrap_err(), DownloadError::Paused { paused_for: "Trial".into(), for_person: false, started: false });
        let a = d.download("a", "Model A", file("a", 10), false, Priority::Person).unwrap();
        let b = d.download("b", "Model B", file("b", 10), false, Priority::Person).unwrap();
        // The background download stopped at once and says why; its place in line is for people only.
        assert_eq!(block_on(bg).unwrap(), Err(DownloadError::Paused { paused_for: "Model A".into(), for_person: true, started: true }));
        gate.wait_started(2);
        let list = d.downloads();
        assert_eq!(list.iter().map(|x| (x.name.as_str(), x.state, x.position)).collect::<Vec<_>>(), vec![("a", "running", None), ("b", "queued", Some(1)), ("trial", "paused", None)]);
        assert_eq!(list[2].paused_for.as_deref(), Some("Model A"));
        gate.release(Path::new("/nonexistent/models/a/f"));
        assert_eq!(block_on(a).unwrap(), Ok(()));
        gate.wait_started(3);
        gate.release(Path::new("/nonexistent/models/b/f"));
        assert_eq!(block_on(b).unwrap(), Ok(()));
        assert!(!d.busy());
        // The line emptied: nothing is left paused.
        assert!(d.downloads().is_empty());
        assert_eq!(gate.started().len(), 3);
    }

    #[test]
    fn asked_again_is_the_same_download_and_a_person_lifts_background_work() {
        let gate = Arc::new(Gate::default());
        let d = line(&gate, None);
        let first = d.download("a", "Model A", file("a", 10), false, Priority::Person).unwrap();
        gate.wait_started(1);
        let bg = d.download("c", "Model C", file("c", 10), false, Priority::Person).unwrap();
        let again = d.download("a", "Model A", file("a", 10), false, Priority::Person).unwrap();
        assert_eq!(d.downloads().len(), 2);
        d.cancel(Some("c"));
        assert_eq!(block_on(bg).unwrap(), Err(DownloadError::Stopped));
        d.cancel(None);
        assert_eq!(block_on(first).unwrap(), Err(DownloadError::Stopped));
        assert_eq!(block_on(again).unwrap(), Err(DownloadError::Stopped));
    }

    #[test]
    fn refused_without_a_checksum_or_disk_room() {
        let gate = Arc::new(Gate::default());
        let d = line(&gate, Some(12_000_000_000));
        let mut bad = file("a", 10);
        bad[0].sha256 = "nope".into();
        assert_eq!(d.download("a", "Model A", bad, false, Priority::Person).unwrap_err(), DownloadError::Failed("Model A has a file without a recorded SHA-256, so it isn't downloaded.".into()));
        let e = d.download("big", "Big", file("big", 4_000_000_000), false, Priority::Person).unwrap_err();
        assert_eq!(e, DownloadError::Failed("Big isn't downloaded: It needs 4.0 GB and would leave 8.0 GB free; climbOS keeps at least 10.0 GB free. Remove a model or free some space.".into()));
    }

    #[test]
    fn a_failed_download_is_remembered_in_plain_words() {
        struct Broken;
        impl Fetch for Broken {
            fn install(&self, _: &download::Request, _: &dyn Fn(u64, u64)) -> Result<(), String> {
                Err("The model download broke off: connection reset".into())
            }
            fn cancel(&self, _: &Path) {}
        }
        let d = Downloads::with_clock(Arc::new(Broken), Arc::new(|| None), Arc::new(|| 5));
        let r = d.download("a", "Model A", file("a", 10), false, Priority::Person).unwrap();
        assert!(matches!(block_on(r).unwrap(), Err(DownloadError::Failed(_))));
        assert_eq!(d.failures()[0].reason, "Download stopped: the connection dropped.");
        assert_eq!(d.last_error().as_deref(), Some("Model A: Download stopped: the connection dropped."));
        d.forget_failure("a", "Model A");
        assert!(d.failures().is_empty() && d.last_error().is_none());
    }

    #[test]
    fn stop_reasons_are_plain_words() {
        assert_eq!(stop_reason("Download stopped."), "it was stopped");
        assert_eq!(stop_reason("The model download failed (HTTP 404)."), "the server answered with an error (HTTP 404)");
        assert_eq!(stop_reason("The model download didn't match its checksum (1 of 2 bytes); it was deleted."), "the file didn't match its checksum, so it was deleted");
        assert_eq!(stop_reason("X isn't downloaded: … climbOS keeps at least 10.0 GB free."), "there isn't enough free disk space (climbOS keeps 10 GB free)");
        assert_eq!(stop_reason("Something Else."), "something Else");
    }
}
