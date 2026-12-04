//! Boost (owner, 2026-12-02), ported from src/engine/compute/boost.ts: heavy Directory work (imports and their merge,
//! search table and keyword index builds, deletes, rebuilds, the AI clean-up's DuckDB steps, enrichment runs) uses much
//! more of the Mac while it is plugged in and nobody has touched it for a few minutes, and drops back to the everyday
//! limits the moment someone uses it, so the Mac stays smooth. This file is the one place that decides which limits
//! apply now.
//!
//! - `decide_boost` / `limits_for` / `profile_for`: plain functions (cores, memory, power, idle time -> limits).
//! - Jobs the person started (owner, 2026-12-04) run at full speed even while the Mac is in use or on battery:
//!   `started()` (taken by the job runner, api/jobs.rs) gives `limits_for_started` (every core but four, boost memory)
//!   unless Low Power Mode is on or the Mac is hot; an idle, plugged-in Mac still gets the full boost.
//! - `BoostGovernor`: holds the current profile while heavy jobs run. The Directory's DuckDB holds it during heavy jobs
//!   (local::duckdb); it reads the Mac's state again every 15 s (every 5 s while boosted), and at once when told someone
//!   touched the Mac (`input()`, which the shell's idle monitor in compute.rs calls).
//! - `StepTime`: "merge 12.3M rows in 4m12s (boost: 16 threads, 20 GB)" lines for climbOS's log.
//!
//! Boost never changes how work is split into batches: batch sizes and partition budgets are still worked out from the
//! everyday caps, so dropping back in the middle of a step is always safe. It adds threads, and memory room before
//! DuckDB spills to disk. The 10 GB free-disk floor and the spill rules stay as they are.
//!
//! The governor is given plain values (`Conditions`: power, Low Power Mode, thermal state, idle time; `Machine`: cores
//! and memory) by whoever reads them, so the models side can feed it from compute.rs and follow `on_change` to set its
//! own ONNX Runtime and Tantivy threads.

use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Condvar, Mutex, OnceLock};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

/// The Mac counts as idle for boost after this long without keyboard, mouse or trackpad input (as compute.rs).
pub const BOOST_IDLE_MS: u64 = 3 * 60_000;
/// No boost on Macs with less memory than this (an 8 GB Mac has no room to spare).
pub const BOOST_MIN_MEMORY: u64 = 16 * GB;
/// How often the Mac's state is read again while heavy jobs run on the everyday limits.
pub const CHECK_EVERY_MS: u64 = 15_000;
/// And while boosted (the shell's input event usually comes first; this covers when it can't).
pub const CHECK_BOOSTED_EVERY_MS: u64 = 5_000;

const GB: u64 = 1024 * 1024 * 1024;
const MB: u64 = 1024 * 1024;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Machine {
    pub cores: u64,
    /// Bytes.
    pub memory: u64,
}

impl Machine {
    /// This computer.
    pub fn this() -> Machine {
        Machine { cores: std::thread::available_parallelism().map(|n| n.get() as u64).unwrap_or(1).max(1), memory: total_memory() }
    }
}

/// Physical memory in bytes (0 when it can't be read).
pub fn total_memory() -> u64 {
    #[cfg(target_os = "macos")]
    unsafe {
        let mut v: u64 = 0;
        let mut len = std::mem::size_of::<u64>();
        let name = b"hw.memsize\0";
        if libc::sysctlbyname(name.as_ptr().cast(), (&mut v as *mut u64).cast(), &mut len, std::ptr::null_mut(), 0) == 0 {
            return v;
        }
        0
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    unsafe {
        let pages = libc::sysconf(libc::_SC_PHYS_PAGES);
        let size = libc::sysconf(libc::_SC_PAGESIZE);
        if pages > 0 && size > 0 {
            return pages as u64 * size as u64;
        }
        0
    }
    #[cfg(not(unix))]
    {
        0
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Power {
    Ac,
    Battery,
    Ups,
    Unknown,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Thermal {
    Nominal,
    Fair,
    Serious,
    Critical,
    Unknown,
}

/// What the shell's idle monitor reads. `None` where a `Conditions` is taken means it couldn't be read.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Conditions {
    pub power: Power,
    /// Time since the last keyboard, mouse or trackpad input; None when it can't be read.
    pub hid_idle_ms: Option<u64>,
    pub low_power: bool,
    pub thermal: Thermal,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Profile {
    Everyday,
    Boost,
}

impl Profile {
    pub fn as_str(self) -> &'static str {
        match self {
            Profile::Everyday => "everyday",
            Profile::Boost => "boost",
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Limits {
    pub profile: Profile,
    /// DuckDB threads for heavy jobs.
    pub duck_threads: u64,
    /// DuckDB's memory cap for heavy jobs, in bytes.
    pub duck_memory: u64,
    /// ONNX Runtime intra-op threads for the embedding and people models (e5, GLiNER).
    pub model_threads: u64,
    /// Tantivy writer threads for a keyword index build, and its memory in bytes.
    pub index_threads: u64,
    pub index_memory: u64,
}

/// Today's heavy-job DuckDB cap: an eighth of memory, 1-8 GB (local::duckdb::default_memory_limit).
fn everyday_duck_memory(memory: u64) -> u64 {
    ((memory as f64 / GB as f64 * 0.125).floor() as u64).clamp(1, 8) * GB
}

pub fn limits_for(m: Machine, boost: bool) -> Limits {
    let cores = m.cores.max(1);
    let everyday = Limits {
        profile: Profile::Everyday,
        duck_threads: cores.saturating_sub(2).clamp(1, 8),
        duck_memory: everyday_duck_memory(m.memory),
        model_threads: (cores / 2).clamp(1, 4),
        index_threads: cores.min(4),
        index_memory: 256 * MB,
    };
    if !boost {
        return everyday;
    }
    Limits {
        profile: Profile::Boost,
        // A couple of cores stay free for the interface; at most 16 (each thread keeps Parquet buffers outside the cap).
        duck_threads: everyday.duck_threads.max(cores.saturating_sub(2).clamp(1, 16)),
        // Five twelfths of memory (20 GB on a 48 GB Mac), at most 24 GB, never below the everyday cap.
        duck_memory: everyday.duck_memory.max((m.memory / GB * 5 / 12).min(24) * GB),
        model_threads: everyday.model_threads.max((cores / 2).clamp(1, 8)),
        index_threads: everyday.index_threads.max((cores / 2).clamp(1, 8)),
        index_memory: 512 * MB,
    }
}

/// Limits for a job the person started (activity::PERSON_STARTED_KINDS) while they may be using the Mac: boost
/// memory and model threads, and every core but four for DuckDB (14 on an 18-core Mac), so the interface stays smooth.
pub fn limits_for_started(m: Machine) -> Limits {
    let (e, b) = (limits_for(m, false), limits_for(m, true));
    Limits { duck_threads: e.duck_threads.max(m.cores.max(1).saturating_sub(4).clamp(1, 16)), ..b }
}

/// Whether a job the person started may run at full speed now (the owner's decision, 2026-12-04: even while the Mac is
/// in use or on battery). Only Low Power Mode, heat or a small Mac keep it on everyday limits.
pub fn decide_started(m: Machine, c: Option<Conditions>) -> (bool, String) {
    let no = |why: &str| (false, why.to_string());
    if m.memory < BOOST_MIN_MEMORY {
        return no("this Mac has less than 16 GB of memory");
    }
    if let Some(c) = c {
        if c.low_power {
            return no("Low Power Mode is on");
        }
        if matches!(c.thermal, Thermal::Serious | Thermal::Critical) {
            return no("the Mac is running hot");
        }
    }
    (true, "you started this job, so it runs at full speed".to_string())
}

/// The limits for a heavy job now: an idle, plugged-in Mac boosts fully; otherwise a job the person started still runs
/// at full speed (`limits_for_started`); anything else stays everyday.
pub fn profile_for_job(m: Machine, c: Option<Conditions>, idle_ms: u64, started: bool) -> (Limits, String) {
    let (boost, why) = decide_boost(m, c, idle_ms);
    if boost || !started {
        return (limits_for(m, boost), why);
    }
    let (go, why) = decide_started(m, c);
    (if go { limits_for_started(m) } else { limits_for(m, false) }, why)
}

/// Whether to boost now, and why (or why not) in plain words. Anything that can't be read counts as "don't".
pub fn decide_boost(m: Machine, c: Option<Conditions>, idle_ms: u64) -> (bool, String) {
    let no = |why: &str| (false, why.to_string());
    if m.memory < BOOST_MIN_MEMORY {
        return no("this Mac has less than 16 GB of memory");
    }
    let (b, e) = (limits_for(m, true), limits_for(m, false));
    if b.duck_threads <= e.duck_threads && b.duck_memory <= e.duck_memory {
        return no("this Mac has nothing more to give");
    }
    let Some(c) = c else { return no("can't read whether the Mac is plugged in and idle") };
    if c.power != Power::Ac {
        return no(if c.power == Power::Unknown { "can't tell whether the Mac is plugged in" } else { "the Mac is on battery" });
    }
    if c.low_power {
        return no("Low Power Mode is on");
    }
    if matches!(c.thermal, Thermal::Serious | Thermal::Critical) {
        return no("the Mac is running hot");
    }
    let Some(idle) = c.hid_idle_ms else { return no("can't tell when the Mac was last used") };
    if idle < idle_ms {
        return no("someone is using the Mac");
    }
    (true, format!("plugged in and nobody has used the Mac for {} min", idle / 60_000))
}

/// The limits that apply, and why.
pub fn profile_for(m: Machine, c: Option<Conditions>, idle_ms: u64) -> (Limits, String) {
    let (boost, why) = decide_boost(m, c, idle_ms);
    (limits_for(m, boost), why)
}

/// JavaScript's Math.round(x * 10) / 10, printed the way JavaScript prints numbers ("12", "12.3").
fn tenths(x: f64) -> String {
    let v = (x * 10.0 + 0.5).floor() / 10.0;
    format!("{v}")
}

/// "16 GB", "512 MB".
pub fn bytes_text(b: u64) -> String {
    if b >= GB {
        format!("{} GB", tenths(b as f64 / GB as f64))
    } else {
        format!("{} MB", ((b as f64 / MB as f64) + 0.5).floor() as u64)
    }
}

/// "DuckDB 16 threads, 20 GB; AI models 8 threads; keyword index 8 threads, 512 MB".
pub fn limits_text(l: &Limits) -> String {
    format!(
        "DuckDB {} threads, {}; AI models {} threads; keyword index {} threads, {}",
        l.duck_threads,
        bytes_text(l.duck_memory),
        l.model_threads,
        l.index_threads,
        bytes_text(l.index_memory)
    )
}

/// "4m12s", "12.3s", "1h04m".
pub fn duration_text(ms: u64) -> String {
    if ms < 60_000 {
        return format!("{}s", tenths(ms as f64 / 1000.0));
    }
    let s = (ms + 500) / 1000;
    if s < 3600 {
        return format!("{}m{:02}s", s / 60, s % 60);
    }
    format!("{}h{:02}m", s / 3600, (s % 3600) / 60)
}

/// "12.3M", "900".
pub fn rows_text(n: u64) -> String {
    let n = n as f64;
    if n >= 1e9 {
        format!("{}B", tenths(n / 1e9))
    } else if n >= 1e6 {
        format!("{}M", tenths(n / 1e6))
    } else if n >= 1e4 {
        format!("{}k", (n / 1e3 + 0.5).floor() as u64)
    } else {
        format!("{}", n as u64)
    }
}

/// While a `Hold` is alive (a heavy job running) the governor follows the Mac's state; dropping it releases it.
pub struct Hold(Option<Box<dyn FnOnce() + Send>>);

impl Hold {
    pub fn new(release: impl FnOnce() + Send + 'static) -> Hold {
        Hold(Some(Box::new(release)))
    }
    /// A hold that does nothing (no boost source).
    pub fn none() -> Hold {
        Hold(None)
    }
    /// Releases now (a second release changes nothing).
    pub fn release(&mut self) {
        if let Some(f) = self.0.take() {
            f();
        }
    }
}

impl Drop for Hold {
    fn drop(&mut self) {
        self.release();
    }
}

/// An `on_change` subscription; dropping it unsubscribes.
pub struct Subscription(Option<Box<dyn FnOnce() + Send>>);

impl Subscription {
    pub fn new(off: impl FnOnce() + Send + 'static) -> Subscription {
        Subscription(Some(Box::new(off)))
    }
    pub fn none() -> Subscription {
        Subscription(None)
    }
}

impl Drop for Subscription {
    fn drop(&mut self) {
        if let Some(f) = self.0.take() {
            f();
        }
    }
}

pub type Listener = Arc<dyn Fn(&Limits) + Send + Sync>;

/// Who says whether heavy jobs may boost now. The Directory's DuckDB takes one (`governor()` by default).
pub trait BoostSource: Send + Sync {
    fn current(&self) -> Limits;
    /// While held (heavy jobs running) the source follows the Mac's state.
    fn hold(&self) -> Hold;
    fn on_change(&self, f: Listener) -> Subscription;
}

/// How the governor reads the Mac (given by the app: compute.rs's idle and power monitor).
#[derive(Clone)]
pub struct BoostWiring {
    /// The Mac's power and idle time now, or None when it can't be read.
    pub read: Arc<dyn Fn() -> Option<Conditions> + Send + Sync>,
    /// Tells the shell's model runtimes the new limits (ONNX Runtime threads for sessions loaded from now on).
    pub apply_shell: Option<ApplyShell>,
}

pub type ApplyShell = Arc<dyn Fn(&Limits) -> Result<(), String> + Send + Sync>;
pub type Clock = Arc<dyn Fn() -> u64 + Send + Sync>;
pub type LogFn = Arc<dyn Fn(&str) + Send + Sync>;

#[derive(Clone, Default)]
pub struct GovernorOptions {
    pub machine: Option<Machine>,
    /// Milliseconds (Unix time by default).
    pub now: Option<Clock>,
    pub log: Option<LogFn>,
    pub every_ms: Option<u64>,
    pub boosted_every_ms: Option<u64>,
    pub idle_ms: Option<u64>,
}

struct State {
    limits: Limits,
    wiring: Option<BoostWiring>,
    holds: u64,
    /// Holds taken for jobs the person started (`started()`); also counted in `holds`.
    started: u64,
    listeners: HashMap<u64, Listener>,
    /// When each profile started (the last few hundred changes), for "boost for 3m of it" in the step log.
    history: Vec<(u64, Limits)>,
    last_why: String,
    /// Bumped on every hold, release and input, so the timer thread wakes and re-reads.
    wake: u64,
    timer_running: bool,
}

struct Inner {
    o: GovernorOptions,
    machine: Machine,
    state: Mutex<State>,
    cv: Condvar,
    /// One check at a time.
    serial: Mutex<()>,
    next_id: AtomicU64,
}

/// The one place that decides which limits apply now (see the top of this file).
#[derive(Clone)]
pub struct BoostGovernor(Arc<Inner>);

pub fn now_ms() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0)
}

/// climbOS's log (stderr, which lands in <data>/logs/climbos.log).
pub fn boost_log(line: &str) {
    if std::env::var_os("CLIMBOS_QUIET_LOG").is_none() {
        eprintln!("{line}");
    }
}

impl BoostGovernor {
    pub fn new(o: GovernorOptions) -> BoostGovernor {
        let machine = o.machine.unwrap_or_else(Machine::this);
        let now = o.now.as_ref().map(|f| f()).unwrap_or_else(now_ms);
        let limits = limits_for(machine, false);
        BoostGovernor(Arc::new(Inner {
            o,
            machine,
            state: Mutex::new(State {
                limits,
                wiring: None,
                holds: 0,
                started: 0,
                listeners: HashMap::new(),
                history: vec![(now, limits)],
                last_why: String::new(),
                wake: 0,
                timer_running: false,
            }),
            cv: Condvar::new(),
            serial: Mutex::new(()),
            next_id: AtomicU64::new(1),
        }))
    }

    fn now(&self) -> u64 {
        self.0.o.now.as_ref().map(|f| f()).unwrap_or_else(now_ms)
    }

    fn log(&self, m: &str) {
        match &self.0.o.log {
            Some(f) => f(m),
            None => boost_log(m),
        }
    }

    pub fn machine(&self) -> Machine {
        self.0.machine
    }

    /// Connects the governor to the shell's idle monitor; None disconnects it (everyday only).
    pub fn configure(&self, w: Option<BoostWiring>) {
        {
            let mut s = self.0.state.lock().unwrap();
            s.wiring = w;
            s.wake += 1;
        }
        self.0.cv.notify_all();
        self.check();
    }

    pub fn everyday(&self) -> Limits {
        limits_for(self.0.machine, false)
    }

    /// Someone touched the Mac (the shell's idle monitor says so within a quarter of a second): while boosted and held,
    /// read the Mac's state again at once.
    pub fn input(&self) {
        let boosted = {
            let s = self.0.state.lock().unwrap();
            s.holds > 0 && s.limits.profile == Profile::Boost
        };
        if boosted {
            self.check();
        }
    }

    /// Whether a heavy job holds the governor now.
    pub fn held(&self) -> bool {
        self.0.state.lock().unwrap().holds > 0
    }

    /// Reads the Mac's state now and switches when the decision changed.
    pub fn check(&self) -> Limits {
        let _turn = self.0.serial.lock().unwrap_or_else(|e| e.into_inner());
        let (holds, started, wiring) = {
            let s = self.0.state.lock().unwrap();
            (s.holds, s.started > 0, s.wiring.clone())
        };
        if holds == 0 || (wiring.is_none() && !started) {
            let why = if holds == 0 { "no heavy job is running" } else { "the Mac's state can't be read here" };
            self.set(self.everyday(), why);
            return self.current();
        }
        let c = wiring.and_then(|w| (w.read)());
        // Released while reading: stays everyday.
        if self.0.state.lock().unwrap().holds == 0 {
            return self.current();
        }
        let (limits, why) = profile_for_job(self.0.machine, c, self.0.o.idle_ms.unwrap_or(BOOST_IDLE_MS), started);
        self.set(limits, &why);
        self.current()
    }

    /// Milliseconds spent boosted between `since` and `until`.
    pub fn boosted_ms(&self, since: u64, until: u64) -> u64 {
        let s = self.0.state.lock().unwrap();
        let mut total = 0;
        for (i, (at, l)) in s.history.iter().enumerate() {
            if l.profile != Profile::Boost {
                continue;
            }
            let end = s.history.get(i + 1).map(|h| h.0).unwrap_or(until);
            let from = (*at).max(since);
            let to = end.min(until);
            if to > from {
                total += to - from;
            }
        }
        total
    }

    /// "boost: 16 threads, 20 GB", "everyday: 8 threads, 6 GB", or "boost for 3m10s of it: ...; else ..." since `since`.
    pub fn describe(&self, since: u64, until: u64) -> String {
        let e = limits_for(self.0.machine, false);
        let boosted = self.boosted_ms(since, until);
        // The boost limits last used in the span (an idle boost, or a started job's full speed).
        let b = {
            let s = self.0.state.lock().unwrap();
            let h = &s.history;
            (0..h.len())
                .rev()
                .find(|&i| h[i].1.profile == Profile::Boost && h[i].0 < until && h.get(i + 1).map(|n| n.0).unwrap_or(until) > since)
                .map(|i| h[i].1)
                .unwrap_or_else(|| limits_for(self.0.machine, true))
        };
        let span = until.saturating_sub(since);
        let of = |l: &Limits| format!("{} threads, {}", l.duck_threads, bytes_text(l.duck_memory));
        if boosted == 0 {
            return format!("everyday: {}", of(&e));
        }
        if boosted + 1000 >= span {
            return format!("boost: {}", of(&b));
        }
        format!("boost for {} of it: {}; else {}", duration_text(boosted), of(&b), of(&e))
    }

    /// Why the current profile applies (for status views and tests).
    pub fn why(&self) -> String {
        self.0.state.lock().unwrap().last_why.clone()
    }

    fn set(&self, next: Limits, why: &str) {
        let (listeners, wiring) = {
            let mut s = self.0.state.lock().unwrap();
            if next == s.limits {
                s.last_why = why.to_string();
                return;
            }
            s.limits = next;
            let at = self.now();
            s.history.push((at, next));
            if s.history.len() > 300 {
                let cut = s.history.len() - 300;
                s.history.drain(..cut);
            }
            s.last_why = why.to_string();
            s.wake += 1;
            (s.listeners.values().cloned().collect::<Vec<_>>(), s.wiring.clone())
        };
        self.0.cv.notify_all();
        self.log(&if next.profile == Profile::Boost {
            format!("[boost] Boost on ({why}): {}", limits_text(&next))
        } else {
            format!("[boost] Back to everyday limits ({why}): {}", limits_text(&next))
        });
        if let Some(apply) = wiring.and_then(|w| w.apply_shell) {
            if let Err(e) = apply(&next) {
                self.log(&format!("[boost] couldn't tell the app's shell: {e}"));
            }
        }
        for f in listeners {
            // A listener's failure is its own.
            let _ = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| f(&next)));
        }
    }

    /// Reads again on a timer while held: every 15 s on everyday limits, every 5 s while boosted.
    fn start_timer(&self) {
        {
            let mut s = self.0.state.lock().unwrap();
            if s.timer_running {
                return;
            }
            s.timer_running = true;
        }
        let g = self.clone();
        std::thread::Builder::new()
            .name("climbos-boost".into())
            .spawn(move || loop {
                let mut s = g.0.state.lock().unwrap();
                if s.holds == 0 {
                    s.timer_running = false;
                    return;
                }
                let ms = if s.limits.profile == Profile::Boost {
                    g.0.o.boosted_every_ms.unwrap_or(CHECK_BOOSTED_EVERY_MS)
                } else {
                    g.0.o.every_ms.unwrap_or(CHECK_EVERY_MS)
                };
                let wake = s.wake;
                let (s2, timeout) = g.0.cv.wait_timeout_while(s, Duration::from_millis(ms), |s| s.wake == wake && s.holds > 0).unwrap();
                let held = s2.holds > 0;
                drop(s2);
                if held && timeout.timed_out() {
                    g.check();
                }
            })
            .ok();
    }
}

impl BoostSource for BoostGovernor {
    fn current(&self) -> Limits {
        self.0.state.lock().unwrap().limits
    }

    fn hold(&self) -> Hold {
        self.take(false)
    }

    fn on_change(&self, f: Listener) -> Subscription {
        let id = self.0.next_id.fetch_add(1, Ordering::Relaxed);
        self.0.state.lock().unwrap().listeners.insert(id, f);
        let g = self.clone();
        Subscription::new(move || {
            g.0.state.lock().unwrap().listeners.remove(&id);
        })
    }
}

impl BoostGovernor {
    pub fn current(&self) -> Limits {
        BoostSource::current(self)
    }

    /// Held for as long as a job the person started runs (api/jobs.rs, activity::PERSON_STARTED_KINDS): its work runs at
    /// full speed (`limits_for_started`) even while the Mac is in use. Also counts as a hold.
    pub fn started(&self) -> Hold {
        self.take(true)
    }

    fn take(&self, started: bool) -> Hold {
        let (first, recheck) = {
            let mut s = self.0.state.lock().unwrap();
            s.holds += 1;
            s.started += started as u64;
            s.wake += 1;
            (s.holds == 1, started && s.started == 1)
        };
        self.0.cv.notify_all();
        if first || recheck {
            self.check();
        }
        if first {
            self.start_timer();
        }
        let g = self.clone();
        Hold::new(move || {
            let (last, recheck) = {
                let mut s = g.0.state.lock().unwrap();
                s.holds -= 1;
                s.started -= started as u64;
                s.wake += 1;
                (s.holds == 0, started && s.started == 0 && s.holds > 0)
            };
            g.0.cv.notify_all();
            if last {
                // No heavy job left: back to everyday at once.
                let _turn = g.0.serial.lock().unwrap_or_else(|e| e.into_inner());
                g.set(g.everyday(), "no heavy job is running");
            } else if recheck {
                g.check();
            }
        })
    }
}

/// The app's one governor (the Directory's DuckDB uses it unless given another).
pub fn governor() -> &'static BoostGovernor {
    static G: OnceLock<BoostGovernor> = OnceLock::new();
    G.get_or_init(|| BoostGovernor::new(GovernorOptions::default()))
}

/// Threads and memory for a keyword index build (dir.index.build, text_index.rs): more while boosted, nothing extra
/// otherwise (the everyday 4 threads and 256 MB).
pub fn index_resources(g: &dyn BoostSource) -> (Option<u64>, Option<u64>) {
    let l = g.current();
    if l.profile == Profile::Boost {
        (Some(l.index_threads), Some(l.index_memory))
    } else {
        (None, None)
    }
}

/// A timer for one step of a job: `done("merge", Some(rows))` gives "merge 12.3M rows in 4m12s (boost: 16 threads, 20 GB)".
pub struct StepTime {
    governor: BoostGovernor,
    now: Clock,
    t0: u64,
}

impl StepTime {
    pub fn new(governor: &BoostGovernor) -> StepTime {
        let now: Clock = governor.0.o.now.clone().unwrap_or_else(|| Arc::new(now_ms));
        StepTime { t0: now(), governor: governor.clone(), now }
    }

    pub fn with_clock(governor: &BoostGovernor, now: Clock) -> StepTime {
        StepTime { t0: now(), governor: governor.clone(), now }
    }

    pub fn done(&mut self, what: &str, rows: Option<u64>) -> String {
        let t = (self.now)();
        let rows = rows.map(|r| format!(" {} rows", rows_text(r))).unwrap_or_default();
        let line = format!("{what}{rows} in {} ({})", duration_text(t.saturating_sub(self.t0)), self.governor.describe(self.t0, t));
        self.t0 = t;
        line
    }

    pub fn restart(&mut self) {
        self.t0 = (self.now)();
    }
}

/// A step timer on the app's governor.
pub fn step_time() -> StepTime {
    StepTime::new(governor())
}

#[cfg(test)]
mod tests {
    use super::*;

    const OWNERS: Machine = Machine { cores: 18, memory: 48 * GB };
    const IDLE: Conditions = Conditions { power: Power::Ac, hid_idle_ms: Some(10 * 60_000), low_power: false, thermal: Thermal::Nominal };

    #[test]
    fn boosts_the_owners_mac_to_the_agreed_limits() {
        let (p, why) = profile_for(OWNERS, Some(IDLE), BOOST_IDLE_MS);
        assert_eq!(p.profile, Profile::Boost);
        assert_eq!(why, "plugged in and nobody has used the Mac for 10 min");
        assert_eq!((p.duck_threads, p.duck_memory, p.model_threads, p.index_threads, p.index_memory), (16, 20 * GB, 8, 8, 512 * MB));
        assert_eq!(
            limits_for(OWNERS, false),
            Limits { profile: Profile::Everyday, duck_threads: 8, duck_memory: 6 * GB, model_threads: 4, index_threads: 4, index_memory: 256 * MB }
        );
    }

    #[test]
    fn keeps_everyday_unless_sure() {
        let cases: Vec<(Option<Conditions>, &str)> = vec![
            (None, "can't read whether the Mac is plugged in and idle"),
            (Some(Conditions { power: Power::Battery, ..IDLE }), "the Mac is on battery"),
            (Some(Conditions { power: Power::Ups, ..IDLE }), "the Mac is on battery"),
            (Some(Conditions { power: Power::Unknown, ..IDLE }), "can't tell whether the Mac is plugged in"),
            (Some(Conditions { low_power: true, ..IDLE }), "Low Power Mode is on"),
            (Some(Conditions { thermal: Thermal::Serious, ..IDLE }), "the Mac is running hot"),
            (Some(Conditions { thermal: Thermal::Critical, ..IDLE }), "the Mac is running hot"),
            (Some(Conditions { hid_idle_ms: None, ..IDLE }), "can't tell when the Mac was last used"),
            (Some(Conditions { hid_idle_ms: Some(2_000), ..IDLE }), "someone is using the Mac"),
            (Some(Conditions { hid_idle_ms: Some(3 * 60_000 - 1), ..IDLE }), "someone is using the Mac"),
        ];
        for (c, why) in cases {
            let (p, w) = profile_for(OWNERS, c, BOOST_IDLE_MS);
            assert_eq!(p.profile, Profile::Everyday, "{why}");
            assert_eq!(w, why);
            assert_eq!(p.duck_threads, 8);
        }
        assert!(decide_boost(OWNERS, Some(Conditions { hid_idle_ms: Some(3 * 60_000), ..IDLE }), BOOST_IDLE_MS).0);
        assert!(decide_boost(OWNERS, Some(Conditions { thermal: Thermal::Fair, ..IDLE }), BOOST_IDLE_MS).0);
    }

    #[test]
    fn scales_with_the_mac() {
        assert_eq!(
            decide_boost(Machine { cores: 8, memory: 8 * GB }, Some(IDLE), BOOST_IDLE_MS),
            (false, "this Mac has less than 16 GB of memory".to_string())
        );
        let m = Machine { cores: 10, memory: 16 * GB };
        let (e, b) = (limits_for(m, false), limits_for(m, true));
        assert_eq!((e.duck_threads, e.duck_memory, e.model_threads), (8, 2 * GB, 4));
        assert_eq!((b.duck_threads, b.duck_memory, b.model_threads, b.index_threads), (8, 6 * GB, 5, 5));
        let big = Machine { cores: 32, memory: 128 * GB };
        let b = limits_for(big, true);
        assert_eq!((b.duck_threads, b.duck_memory, b.model_threads, b.index_threads), (16, 24 * GB, 8, 8));
        let e = limits_for(big, false);
        assert_eq!((e.duck_threads, e.duck_memory), (8, 8 * GB));
        for m in [Machine { cores: 1, memory: 16 * GB }, Machine { cores: 4, memory: 64 * GB }, Machine { cores: 64, memory: 512 * GB }] {
            let (e, b) = (limits_for(m, false), limits_for(m, true));
            assert!(b.duck_threads >= e.duck_threads && b.duck_memory >= e.duck_memory && b.model_threads >= e.model_threads);
            assert!(e.duck_threads >= 1 && b.duck_threads <= 16 && b.duck_memory <= 24 * GB && b.model_threads <= 8);
        }
    }

    struct Setup {
        g: BoostGovernor,
        lines: Arc<Mutex<Vec<String>>>,
        shell: Arc<Mutex<Vec<u64>>>,
        now: Arc<AtomicU64>,
        reading: Arc<Mutex<Option<Conditions>>>,
    }

    fn setup(first: Option<Conditions>, every: u64, boosted_every: u64) -> Setup {
        let now = Arc::new(AtomicU64::new(1_000_000));
        let reading = Arc::new(Mutex::new(first));
        let lines = Arc::new(Mutex::new(Vec::new()));
        let shell = Arc::new(Mutex::new(Vec::new()));
        let (n, l) = (now.clone(), lines.clone());
        let g = BoostGovernor::new(GovernorOptions {
            machine: Some(OWNERS),
            now: Some(Arc::new(move || n.load(Ordering::SeqCst))),
            log: Some(Arc::new(move |m: &str| l.lock().unwrap().push(m.to_string()))),
            every_ms: Some(every),
            boosted_every_ms: Some(boosted_every),
            idle_ms: None,
        });
        let (r, sh) = (reading.clone(), shell.clone());
        g.configure(Some(BoostWiring {
            read: Arc::new(move || *r.lock().unwrap()),
            apply_shell: Some(Arc::new(move |l: &Limits| {
                sh.lock().unwrap().push(l.model_threads);
                Ok(())
            })),
        }));
        Setup { g, lines, shell, now, reading }
    }

    #[test]
    fn stays_everyday_while_not_held() {
        let t = setup(Some(IDLE), 15_000, 5_000);
        assert_eq!(t.g.check().profile, Profile::Everyday);
        assert!(t.lines.lock().unwrap().is_empty());
        assert_eq!(index_resources(&t.g), (None, None));
    }

    #[test]
    fn boosts_while_held_and_drops_back() {
        let t = setup(Some(IDLE), 15_000, 5_000);
        let changes = Arc::new(Mutex::new(Vec::<&'static str>::new()));
        let c2 = changes.clone();
        let _sub = t.g.on_change(Arc::new(move |l: &Limits| c2.lock().unwrap().push(l.profile.as_str())));
        let mut hold = t.g.hold();
        assert_eq!(t.g.current().profile, Profile::Boost);
        assert_eq!(
            t.lines.lock().unwrap().last().unwrap(),
            "[boost] Boost on (plugged in and nobody has used the Mac for 10 min): DuckDB 16 threads, 20 GB; AI models 8 threads; keyword index 8 threads, 512 MB"
        );
        assert_eq!(*t.shell.lock().unwrap(), vec![8]);
        assert_eq!(index_resources(&t.g), (Some(8), Some(512 * MB)));
        *t.reading.lock().unwrap() = Some(Conditions { hid_idle_ms: Some(200), ..IDLE });
        t.g.input();
        assert_eq!(t.g.current().profile, Profile::Everyday);
        assert_eq!(
            t.lines.lock().unwrap().last().unwrap(),
            "[boost] Back to everyday limits (someone is using the Mac): DuckDB 8 threads, 6 GB; AI models 4 threads; keyword index 4 threads, 256 MB"
        );
        assert_eq!(*t.shell.lock().unwrap(), vec![8, 4]);
        *t.reading.lock().unwrap() = Some(IDLE);
        t.g.check();
        assert_eq!(t.g.current().profile, Profile::Boost);
        hold.release();
        t.g.check();
        assert_eq!(t.g.current().profile, Profile::Everyday);
        assert_eq!(t.g.why(), "no heavy job is running");
        assert_eq!(*changes.lock().unwrap(), vec!["boost", "everyday", "boost", "everyday"]);
        hold.release();
        drop(hold);
        assert_eq!(t.lines.lock().unwrap().iter().filter(|l| l.starts_with("[boost]")).count(), 4);
    }

    #[test]
    fn checks_again_on_a_timer() {
        let t = setup(Some(Conditions { hid_idle_ms: Some(1_000), ..IDLE }), 150, 50);
        let hold = t.g.hold();
        assert_eq!(t.g.current().profile, Profile::Everyday);
        *t.reading.lock().unwrap() = Some(IDLE);
        std::thread::sleep(Duration::from_millis(60));
        assert_eq!(t.g.current().profile, Profile::Everyday);
        std::thread::sleep(Duration::from_millis(250));
        assert_eq!(t.g.current().profile, Profile::Boost);
        *t.reading.lock().unwrap() = Some(Conditions { hid_idle_ms: Some(500), ..IDLE });
        std::thread::sleep(Duration::from_millis(200));
        assert_eq!(t.g.current().profile, Profile::Everyday);
        drop(hold);
        *t.reading.lock().unwrap() = Some(IDLE);
        std::thread::sleep(Duration::from_millis(300));
        assert_eq!(t.g.current().profile, Profile::Everyday);
    }

    #[test]
    fn unreadable_means_everyday() {
        let g = BoostGovernor::new(GovernorOptions { machine: Some(OWNERS), log: Some(Arc::new(|_: &str| {})), ..Default::default() });
        g.configure(Some(BoostWiring { read: Arc::new(|| None), apply_shell: None }));
        let h = g.hold();
        assert_eq!(g.check().profile, Profile::Everyday);
        drop(h);
        let bare = BoostGovernor::new(GovernorOptions { machine: Some(OWNERS), log: Some(Arc::new(|_: &str| {})), ..Default::default() });
        let h2 = bare.hold();
        assert_eq!(bare.check().profile, Profile::Everyday);
        drop(h2);
    }

    #[test]
    fn says_how_long_a_step_ran_boosted() {
        let t = setup(Some(Conditions { hid_idle_ms: Some(1_000), ..IDLE }), 600_000, 600_000);
        let hold = t.g.hold();
        let n = t.now.clone();
        let mut step = StepTime::with_clock(&t.g, Arc::new(move || n.load(Ordering::SeqCst)));
        t.now.fetch_add(60_000, Ordering::SeqCst);
        *t.reading.lock().unwrap() = Some(IDLE);
        t.g.check();
        t.now.fetch_add(3 * 60_000 + 12_000, Ordering::SeqCst);
        assert_eq!(
            step.done("merging people found more than once", Some(12_300_000)),
            "merging people found more than once 12.3M rows in 4m12s (boost for 3m12s of it: 16 threads, 20 GB; else 8 threads, 6 GB)"
        );
        t.now.fetch_add(30_000, Ordering::SeqCst);
        assert_eq!(step.done("writing the directory", None), "writing the directory in 30s (boost: 16 threads, 20 GB)");
        drop(hold);
        t.g.check();
        t.now.fetch_add(1_500, Ordering::SeqCst);
        assert_eq!(step.done("finding people", Some(900)), "finding people 900 rows in 1.5s (everyday: 8 threads, 6 GB)");
    }

    #[test]
    fn jobs_the_person_started_run_at_full_speed_while_the_mac_is_in_use() {
        let busy = Conditions { hid_idle_ms: Some(2_000), power: Power::Battery, ..IDLE };
        let (p, why) = profile_for_job(OWNERS, Some(busy), BOOST_IDLE_MS, true);
        assert_eq!(why, "you started this job, so it runs at full speed");
        assert_eq!((p.profile, p.duck_threads, p.duck_memory, p.model_threads, p.index_threads), (Profile::Boost, 14, 20 * GB, 8, 8));
        // Idle and plugged in: the full boost (16 threads).
        assert_eq!(profile_for_job(OWNERS, Some(IDLE), BOOST_IDLE_MS, true).0.duck_threads, 16);
        // Unreadable state still runs at full speed; Low Power Mode, heat and small Macs don't.
        assert_eq!(profile_for_job(OWNERS, None, BOOST_IDLE_MS, true).0.duck_threads, 14);
        for (c, m, why) in [
            (Conditions { low_power: true, ..busy }, OWNERS, "Low Power Mode is on"),
            (Conditions { thermal: Thermal::Serious, ..busy }, OWNERS, "the Mac is running hot"),
            (busy, Machine { cores: 8, memory: 8 * GB }, "this Mac has less than 16 GB of memory"),
        ] {
            let (p, w) = profile_for_job(m, Some(c), BOOST_IDLE_MS, true);
            assert_eq!((p.profile, w.as_str()), (Profile::Everyday, why));
        }
        // Not started by the person: the old rule.
        assert_eq!(profile_for_job(OWNERS, Some(busy), BOOST_IDLE_MS, false).0.profile, Profile::Everyday);
        for m in [Machine { cores: 1, memory: 16 * GB }, Machine { cores: 4, memory: 16 * GB }, Machine { cores: 64, memory: 512 * GB }] {
            let (e, f) = (limits_for(m, false), limits_for_started(m));
            assert!(f.duck_threads >= e.duck_threads && f.duck_threads <= 16 && f.duck_memory >= e.duck_memory);
        }
    }

    #[test]
    fn a_started_job_holds_full_speed_until_it_ends() {
        let t = setup(Some(Conditions { hid_idle_ms: Some(1_000), ..IDLE }), 600_000, 600_000);
        let heavy = t.g.hold();
        assert_eq!(t.g.current().profile, Profile::Everyday);
        let mut started = t.g.started();
        assert_eq!((t.g.current().profile, t.g.current().duck_threads), (Profile::Boost, 14));
        assert_eq!(
            t.lines.lock().unwrap().last().unwrap(),
            "[boost] Boost on (you started this job, so it runs at full speed): DuckDB 14 threads, 20 GB; AI models 8 threads; keyword index 8 threads, 512 MB"
        );
        // Touching the Mac keeps it.
        t.g.input();
        assert_eq!(t.g.current().duck_threads, 14);
        // The started job ends; the other heavy job falls back to the idle rule.
        started.release();
        assert_eq!(t.g.current().profile, Profile::Everyday);
        drop(heavy);
        // A started job alone is a hold too.
        let s2 = t.g.started();
        assert_eq!(t.g.current().duck_threads, 14);
        drop(s2);
        assert_eq!((t.g.current().profile, t.g.why().as_str()), (Profile::Everyday, "no heavy job is running"));
        // Without wiring (the Mac's state unknown) it still runs at full speed.
        let bare = BoostGovernor::new(GovernorOptions { machine: Some(OWNERS), log: Some(Arc::new(|_: &str| {})), ..Default::default() });
        let h = bare.started();
        assert_eq!(bare.current().duck_threads, 14);
        drop(h);
        assert_eq!(bare.current().profile, Profile::Everyday);
    }

    #[test]
    fn durations() {
        assert_eq!(duration_text(12_345), "12.3s");
        assert_eq!(duration_text(252_000), "4m12s");
        assert_eq!(duration_text(3_840_000), "1h04m");
    }
}
