//! Local compute, phase 1 (docs/local-compute-plan.md): what this Mac can do and whether it may do the team's
//! background work right now.
//!
//! The idle rule: start only after 3 minutes without input and without any other disturbance, on mains power,
//! with the thermal state nominal or fair, on a network that isn't metered or constrained, outside Low Power Mode,
//! and not paused. Any input, a power change, a lid change, heat or Low Power Mode stops it at once: a monitor
//! thread polls every 2 s while the Mac may not work and every 250 ms while it may, and sends the engine
//! `{topic:"compute", kind:"stop"|"start", reasons}` the moment the answer changes.
//!
//! The readings come from native/Capability.swift (IOKit's HIDIdleTime, IOPowerSources, ProcessInfo, the
//! clamshell state, NWPathMonitor); each costs microseconds, and the monitor measures its own CPU time.
//!
//! Engine commands (src/engine/compute/capability.ts):
//!   compute.configure {paused, idleSecs}       starts the monitor; returns compute.status
//!   compute.status                             the rule's answer, the latest reading, the monitor's cost
//!   compute.capability {dataDir, testPort25}   status plus memory tier, free disk, and the port-25 test
//!   compute.inject {…reading fields} | {}      development builds (or CLIMBOS_COMPUTE_INJECT=1) only: pretend
//!                                              readings, to test the rule end to end; {} goes back to real ones

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::io::Read;
use std::net::{TcpStream, ToSocketAddrs};
use std::sync::{Arc, Condvar, Mutex, OnceLock};
use std::thread;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use crate::models::system;

/// The idle rule's default wait (owner's plan: 3 minutes).
pub const DEFAULT_IDLE_SECS: u64 = 180;
/// Polling while the Mac may not work, and while it may (how fast a stop is noticed).
pub const SLOW_POLL: Duration = Duration::from_secs(2);
pub const FAST_POLL: Duration = Duration::from_millis(250);
/// The port-25 test runs at most once a day.
pub const PORT25_MAX_AGE: Duration = Duration::from_secs(24 * 3600);

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum PowerSource {
    Ac,
    Battery,
    Ups,
    Unknown,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Thermal {
    Nominal,
    Fair,
    Serious,
    Critical,
    Unknown,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct NetworkPath {
    pub known: bool,
    pub online: bool,
    pub expensive: bool,
    pub constrained: bool,
}

/// One reading of everything the rule looks at.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Reading {
    /// Milliseconds since the last input; None when macOS doesn't say.
    pub hid_idle_ms: Option<u64>,
    pub power: PowerSource,
    pub battery_percent: Option<u8>,
    pub low_power: bool,
    pub thermal: Thermal,
    pub network: NetworkPath,
    /// None: no lid (a desktop Mac) or not known.
    pub lid_closed: Option<bool>,
}

#[cfg(test)]
impl Reading {
    /// A plugged-in, cool, idle-for-an-hour Mac on an ordinary network (tests start from it).
    pub fn calm() -> Reading {
        Reading {
            hid_idle_ms: Some(3_600_000),
            power: PowerSource::Ac,
            battery_percent: Some(100),
            low_power: false,
            thermal: Thermal::Nominal,
            network: NetworkPath { known: true, online: true, expensive: false, constrained: false },
            lid_closed: Some(false),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Controls {
    pub paused: bool,
    pub idle_secs: u64,
}

impl Default for Controls {
    fn default() -> Self {
        Controls { paused: false, idle_secs: DEFAULT_IDLE_SECS }
    }
}

/// Why the Mac may not work now (empty when it may).
pub fn blockers(r: &Reading, c: &Controls, calm_for: Duration) -> Vec<&'static str> {
    let mut out = Vec::new();
    let wait = Duration::from_secs(c.idle_secs.max(1));
    if c.paused {
        out.push("paused");
    }
    match r.hid_idle_ms {
        None => out.push("idle_unknown"),
        Some(ms) if Duration::from_millis(ms) < wait => out.push("in_use"),
        Some(_) if calm_for < wait => out.push("settling"),
        Some(_) => {}
    }
    match r.power {
        PowerSource::Ac => {}
        PowerSource::Battery | PowerSource::Ups => out.push("on_battery"),
        PowerSource::Unknown => out.push("power_unknown"),
    }
    if r.low_power {
        out.push("low_power");
    }
    match r.thermal {
        Thermal::Nominal | Thermal::Fair => {}
        Thermal::Serious | Thermal::Critical => out.push("hot"),
        Thermal::Unknown => out.push("thermal_unknown"),
    }
    if !r.network.known {
        out.push("network_unknown");
    } else if !r.network.online {
        out.push("offline");
    } else {
        if r.network.expensive {
            out.push("metered");
        }
        if r.network.constrained {
            out.push("constrained");
        }
    }
    out
}

/// Something happened that restarts the 3-minute wait: input, a power or lid change, heat, Low Power Mode.
pub fn disturbed(before: &Reading, now: &Reading) -> bool {
    let input = match (before.hid_idle_ms, now.hid_idle_ms) {
        (Some(a), Some(b)) => b < a,
        _ => false,
    };
    let hotter = now.thermal > before.thermal && now.thermal != Thermal::Unknown;
    input || before.power != now.power || before.lid_closed != now.lid_closed || hotter || (now.low_power && !before.low_power)
}

// ------------------------------------------------------------------------------------------------ readings

pub trait Source: Send + Sync {
    fn read(&self) -> Reading;
}

#[cfg(target_os = "macos")]
mod native {
    extern "C" {
        fn climbos_cap_hid_idle_ns() -> u64;
        fn climbos_cap_lid() -> i32;
        fn climbos_cap_power() -> i32;
        fn climbos_cap_thermal() -> i32;
        fn climbos_cap_low_power() -> bool;
        fn climbos_cap_network() -> i32;
    }
    // SAFETY (all below): no arguments; each Swift function reads one system value under its own lock.
    pub fn hid_idle_ns() -> u64 {
        unsafe { climbos_cap_hid_idle_ns() }
    }
    pub fn lid() -> i32 {
        unsafe { climbos_cap_lid() }
    }
    pub fn power() -> i32 {
        unsafe { climbos_cap_power() }
    }
    pub fn thermal() -> i32 {
        unsafe { climbos_cap_thermal() }
    }
    pub fn low_power() -> bool {
        unsafe { climbos_cap_low_power() }
    }
    pub fn network() -> i32 {
        unsafe { climbos_cap_network() }
    }
}

/// The real readings (macOS); elsewhere everything is unknown, so the rule never says yes.
pub struct System;

impl Source for System {
    #[cfg(target_os = "macos")]
    fn read(&self) -> Reading {
        let idle = native::hid_idle_ns();
        let power = native::power();
        let net = native::network();
        Reading {
            hid_idle_ms: (idle != u64::MAX).then_some(idle / 1_000_000),
            power: match power & 0x3 {
                1 => PowerSource::Ac,
                2 => PowerSource::Battery,
                3 => PowerSource::Ups,
                _ => PowerSource::Unknown,
            },
            battery_percent: match (power >> 8) & 0xff {
                0 => None,
                p => Some((p - 1).clamp(0, 100) as u8),
            },
            low_power: native::low_power(),
            thermal: match native::thermal() {
                0 => Thermal::Nominal,
                1 => Thermal::Fair,
                2 => Thermal::Serious,
                3 => Thermal::Critical,
                _ => Thermal::Unknown,
            },
            network: NetworkPath { known: net & 8 != 0, online: net & 1 != 0, expensive: net & 2 != 0, constrained: net & 4 != 0 },
            lid_closed: match native::lid() {
                0 => Some(false),
                1 => Some(true),
                _ => None,
            },
        }
    }

    #[cfg(not(target_os = "macos"))]
    fn read(&self) -> Reading {
        Reading {
            hid_idle_ms: None,
            power: PowerSource::Unknown,
            battery_percent: None,
            low_power: false,
            thermal: Thermal::Unknown,
            network: NetworkPath::default(),
            lid_closed: None,
        }
    }
}

/// Real readings with fields overridden (compute.inject), for testing the rule on a real Mac.
struct Injectable {
    inner: Box<dyn Source>,
    over: Mutex<Option<serde_json::Map<String, Value>>>,
}

impl Source for Injectable {
    fn read(&self) -> Reading {
        let real = self.inner.read();
        let over = self.over.lock().unwrap_or_else(|p| p.into_inner()).clone();
        match over {
            Some(fields) if !fields.is_empty() => {
                let mut v = serde_json::to_value(&real).unwrap_or(Value::Null);
                if let Value::Object(map) = &mut v {
                    for (k, x) in fields {
                        map.insert(k, x);
                    }
                }
                serde_json::from_value(v).unwrap_or(real)
            }
            _ => real,
        }
    }
}

// ------------------------------------------------------------------------------------------------ the monitor

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    pub may_work: bool,
    pub reasons: Vec<&'static str>,
    /// Seconds without input or another disturbance.
    pub calm_secs: u64,
    pub reading: Reading,
    pub controls: Controls,
    pub monitor: Cost,
}

#[derive(Debug, Clone, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct Cost {
    pub samples: u64,
    /// CPU time the monitor thread has used, and its share of the time it has run.
    pub cpu_us: u64,
    pub cpu_share: f64,
    pub avg_sample_us: f64,
    pub interval_ms: u64,
    pub running_secs: u64,
}

struct State {
    controls: Controls,
    last: Option<Reading>,
    calm_since: Instant,
    may_work: bool,
    reasons: Vec<&'static str>,
    samples: u64,
    cpu_ns: u64,
    started: Instant,
    interval: Duration,
    stop: bool,
}

pub struct Monitor {
    source: Arc<dyn Source>,
    state: Mutex<State>,
    wake: Condvar,
}

/// One step of the monitor: read, update the calm time, decide. Returns the change to announce, if any.
fn step(source: &dyn Source, st: &mut State, now: Instant) -> Option<(bool, Vec<&'static str>)> {
    let r = source.read();
    if st.last.as_ref().is_none_or(|before| disturbed(before, &r)) {
        st.calm_since = now;
    }
    let reasons = blockers(&r, &st.controls, now.saturating_duration_since(st.calm_since));
    let may = reasons.is_empty();
    st.last = Some(r);
    st.samples += 1;
    let changed = may != st.may_work || (!may && st.reasons.is_empty());
    st.may_work = may;
    st.reasons = reasons.clone();
    st.interval = if may { FAST_POLL } else { SLOW_POLL };
    changed.then_some((may, reasons))
}

fn thread_cpu_ns() -> u64 {
    #[cfg(unix)]
    {
        // SAFETY: clock_gettime fills the timespec it is given.
        let mut ts: libc::timespec = unsafe { std::mem::zeroed() };
        if unsafe { libc::clock_gettime(libc::CLOCK_THREAD_CPUTIME_ID, &mut ts) } == 0 {
            return ts.tv_sec as u64 * 1_000_000_000 + ts.tv_nsec as u64;
        }
        0
    }
    #[cfg(not(unix))]
    {
        0
    }
}

impl Monitor {
    pub fn new(source: Arc<dyn Source>) -> Arc<Monitor> {
        let now = Instant::now();
        Arc::new(Monitor {
            source,
            state: Mutex::new(State {
                controls: Controls::default(),
                last: None,
                calm_since: now,
                may_work: false,
                reasons: vec![],
                samples: 0,
                cpu_ns: 0,
                started: now,
                interval: SLOW_POLL,
                stop: false,
            }),
            wake: Condvar::new(),
        })
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, State> {
        self.state.lock().unwrap_or_else(|p| p.into_inner())
    }

    /// Runs the polling thread; `emit` gets each start/stop.
    pub fn spawn(self: &Arc<Self>, emit: Arc<dyn Fn(Value) + Send + Sync>) {
        let me = Arc::clone(self);
        let _ = thread::Builder::new().name("compute-monitor".into()).spawn(move || loop {
            let before = thread_cpu_ns();
            let mut st = me.lock();
            if st.stop {
                return;
            }
            let change = step(me.source.as_ref(), &mut st, Instant::now());
            st.cpu_ns += thread_cpu_ns().saturating_sub(before);
            let interval = st.interval;
            if let Some((may, reasons)) = change {
                // Without the lock: a listener reads the status (a stop tells the boost governor, which reads it again),
                // and holding it here left this thread waiting on itself, with every job that asks the status behind it.
                drop(st);
                emit(json!({ "topic": "compute", "kind": if may { "start" } else { "stop" }, "reasons": reasons }));
                st = me.lock();
                if st.stop {
                    return;
                }
            }
            // Sleeps until the next poll, or until configure() wakes it.
            let _ = me.wake.wait_timeout(st, interval);
        });
    }

    pub fn configure(&self, controls: Controls) {
        self.lock().controls = controls;
        self.wake.notify_all();
    }

    pub fn shutdown(&self) {
        self.lock().stop = true;
        self.wake.notify_all();
    }

    pub fn status(&self) -> Status {
        let st = self.lock();
        let now = Instant::now();
        let running = now.saturating_duration_since(st.started);
        Status {
            may_work: st.may_work,
            reasons: st.reasons.clone(),
            calm_secs: now.saturating_duration_since(st.calm_since).as_secs(),
            reading: st.last.clone().unwrap_or_else(|| self.source.read()),
            controls: st.controls.clone(),
            monitor: Cost {
                samples: st.samples,
                cpu_us: st.cpu_ns / 1_000,
                cpu_share: if running.as_nanos() > 0 { st.cpu_ns as f64 / running.as_nanos() as f64 } else { 0.0 },
                avg_sample_us: if st.samples > 0 { st.cpu_ns as f64 / st.samples as f64 / 1_000.0 } else { 0.0 },
                interval_ms: st.interval.as_millis() as u64,
                running_secs: running.as_secs(),
            },
        }
    }
}

// ------------------------------------------------------------------------------------------------ port 25

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Port25 {
    pub ok: bool,
    pub host: String,
    /// The server's first line ("220 mx.example ESMTP"), at most 120 characters.
    pub banner: Option<String>,
    pub error: Option<String>,
    /// When the test ran (ms since 1970).
    pub at: u64,
}

fn now_ms() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0)
}

/// Whether this network lets mail servers be reached on port 25: connect, read the greeting, close. Nothing is sent.
pub fn test_port25(host: &str, port: u16, timeout: Duration) -> Port25 {
    let fail = |e: String| Port25 { ok: false, host: host.to_string(), banner: None, error: Some(e), at: now_ms() };
    let addrs = match (host, port).to_socket_addrs() {
        Ok(a) => a.collect::<Vec<_>>(),
        Err(e) => return fail(format!("Couldn't look up {host}: {e}")),
    };
    let Some(addr) = addrs.first() else { return fail(format!("{host} has no address")) };
    let mut stream = match TcpStream::connect_timeout(addr, timeout) {
        Ok(s) => s,
        Err(e) => return fail(format!("Couldn't connect to {host} on port {port}: {e}")),
    };
    let _ = stream.set_read_timeout(Some(timeout));
    let mut buf = [0u8; 512];
    let mut got = Vec::new();
    while !got.contains(&b'\n') && got.len() < 512 {
        match stream.read(&mut buf) {
            Ok(0) => break,
            Ok(n) => got.extend_from_slice(&buf[..n]),
            Err(e) => return fail(format!("Connected, but {host} sent no greeting: {e}")),
        }
    }
    drop(stream);
    let line = String::from_utf8_lossy(&got).lines().next().unwrap_or("").trim().chars().take(120).collect::<String>();
    if line.starts_with("220") {
        Port25 { ok: true, host: host.to_string(), banner: Some(line), error: None, at: now_ms() }
    } else {
        Port25 { ok: false, host: host.to_string(), banner: (!line.is_empty()).then_some(line), error: Some("The greeting wasn't a mail server's".into()), at: now_ms() }
    }
}

/// The mail server tested: CLIMBOS_PORT25_HOST, else a large provider's inbound MX.
fn port25_host() -> String {
    std::env::var("CLIMBOS_PORT25_HOST").ok().filter(|h| !h.trim().is_empty()).unwrap_or_else(|| "gmail-smtp-in.l.google.com".into())
}

fn port25_cached(run: bool) -> Option<Port25> {
    static CACHE: Mutex<Option<Port25>> = Mutex::new(None);
    let mut cache = CACHE.lock().unwrap_or_else(|p| p.into_inner());
    let fresh = cache.as_ref().is_some_and(|p| now_ms().saturating_sub(p.at) < PORT25_MAX_AGE.as_millis() as u64);
    if run && !fresh {
        let (host, port) = match port25_host().rsplit_once(':') {
            Some((h, p)) if p.parse::<u16>().is_ok() => (h.to_string(), p.parse().unwrap_or(25)),
            _ => (port25_host(), 25),
        };
        *cache = Some(test_port25(&host, port, Duration::from_secs(8)));
    }
    cache.clone()
}

// ------------------------------------------------------------------------------------------------ disk

/// Bytes free for this user on the volume holding `path`.
pub fn free_disk(path: &std::path::Path) -> Option<u64> {
    #[cfg(unix)]
    {
        use std::os::unix::ffi::OsStrExt;
        let c = std::ffi::CString::new(path.as_os_str().as_bytes()).ok()?;
        // SAFETY: statvfs fills the struct it is given; the path is NUL-terminated.
        let mut s: libc::statvfs = unsafe { std::mem::zeroed() };
        if unsafe { libc::statvfs(c.as_ptr(), &mut s) } != 0 {
            return None;
        }
        Some(s.f_bavail as u64 * s.f_frsize as u64)
    }
    #[cfg(not(unix))]
    {
        let _ = path;
        None
    }
}

// ------------------------------------------------------------------------------------------------ commands

struct Shared {
    monitor: Arc<Monitor>,
    source: Arc<Injectable>,
}

static SHARED: OnceLock<Shared> = OnceLock::new();

fn shared() -> &'static Shared {
    SHARED.get_or_init(|| {
        let source = Arc::new(Injectable { inner: Box::new(System), over: Mutex::new(None) });
        let monitor = Monitor::new(source.clone());
        let emitter: Arc<dyn Fn(Value) + Send + Sync> = EMITTER.get().cloned().unwrap_or_else(|| Arc::new(|_| {}));
        monitor.spawn(emitter);
        Shared { monitor, source }
    })
}

static EMITTER: OnceLock<Arc<dyn Fn(Value) + Send + Sync>> = OnceLock::new();

/// Where start/stop events go (lib.rs: to the engine as shell events). Set once, before the first command.
pub fn set_emitter(emit: Arc<dyn Fn(Value) + Send + Sync>) {
    let _ = EMITTER.set(emit);
}

fn inject_allowed() -> bool {
    cfg!(debug_assertions) || std::env::var("CLIMBOS_COMPUTE_INJECT").as_deref() == Ok("1")
}

pub fn handle(command: &str, params: &Value) -> Result<Value, String> {
    let s = shared();
    match command {
        "compute.configure" => {
            let controls: Controls = serde_json::from_value(params.clone()).map_err(|e| format!("Bad controls: {e}"))?;
            s.monitor.configure(controls);
            Ok(json!(s.monitor.status()))
        }
        "compute.status" => Ok(json!(s.monitor.status())),
        "compute.capability" => {
            let data_dir = params.get("dataDir").and_then(Value::as_str).map(std::path::PathBuf::from);
            let port25 = port25_cached(params.get("testPort25").and_then(Value::as_bool).unwrap_or(false));
            Ok(json!({
                "status": s.monitor.status(),
                "memory": { "tier": system::tier(), "total": system::total_memory(), "available": system::available_memory(), "pressure": system::memory_pressure() },
                "diskFree": data_dir.as_deref().and_then(free_disk),
                "port25": port25,
                "cores": thread::available_parallelism().map(|n| n.get()).unwrap_or(1),
            }))
        }
        "compute.inject" => {
            if !inject_allowed() {
                return Err("Pretend readings are for development builds only.".into());
            }
            let fields = params.as_object().cloned().unwrap_or_default();
            *s.source.over.lock().unwrap_or_else(|p| p.into_inner()) = (!fields.is_empty()).then_some(fields);
            s.monitor.wake.notify_all();
            Ok(json!({ "ok": true }))
        }
        other => Err(format!("The app doesn't know {other:?}.")),
    }
}

/// The monitor's status now (starts the monitor on first use), for bgwork.rs.
pub fn status() -> Status {
    shared().monitor.status()
}

/// Stops the monitor thread (the app is quitting); nothing when it never started.
pub fn shutdown() {
    if let Some(s) = SHARED.get() {
        s.monitor.shutdown();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::net::TcpListener;
    use std::sync::atomic::{AtomicUsize, Ordering};

    struct Fake(Mutex<Reading>);
    impl Source for Fake {
        fn read(&self) -> Reading {
            self.0.lock().unwrap().clone()
        }
    }

    #[test]
    fn a_calm_plugged_in_mac_may_work_after_the_wait() {
        let c = Controls::default();
        let r = Reading::calm();
        assert!(blockers(&r, &c, Duration::from_secs(181)).is_empty());
        assert_eq!(blockers(&r, &c, Duration::from_secs(60)), vec!["settling"]);
        let mut busy = r.clone();
        busy.hid_idle_ms = Some(5_000);
        assert_eq!(blockers(&busy, &c, Duration::from_secs(600)), vec!["in_use"]);
    }

    #[test]
    fn each_rule_blocks_on_its_own() {
        let c = Controls::default();
        let long = Duration::from_secs(600);
        let with = |f: &dyn Fn(&mut Reading)| {
            let mut r = Reading::calm();
            f(&mut r);
            blockers(&r, &c, long)
        };
        assert_eq!(with(&|r| r.power = PowerSource::Battery), vec!["on_battery"]);
        assert_eq!(with(&|r| r.power = PowerSource::Unknown), vec!["power_unknown"]);
        assert_eq!(with(&|r| r.low_power = true), vec!["low_power"]);
        assert_eq!(with(&|r| r.thermal = Thermal::Fair), Vec::<&str>::new());
        assert_eq!(with(&|r| r.thermal = Thermal::Serious), vec!["hot"]);
        assert_eq!(with(&|r| r.thermal = Thermal::Critical), vec!["hot"]);
        assert_eq!(with(&|r| r.network.expensive = true), vec!["metered"]);
        assert_eq!(with(&|r| r.network.constrained = true), vec!["constrained"]);
        assert_eq!(with(&|r| r.network.online = false), vec!["offline"]);
        assert_eq!(with(&|r| r.network = NetworkPath::default()), vec!["network_unknown"]);
        assert_eq!(with(&|r| r.hid_idle_ms = None), vec!["idle_unknown"]);
        assert_eq!(blockers(&Reading::calm(), &Controls { paused: true, idle_secs: 180 }, long), vec!["paused"]);
        // A shorter wait (Admin › Devices could offer it later) is honoured.
        let mut r = Reading::calm();
        r.hid_idle_ms = Some(61_000);
        assert!(blockers(&r, &Controls { paused: false, idle_secs: 60 }, Duration::from_secs(61)).is_empty());
    }

    #[test]
    fn disturbances_restart_the_wait() {
        let a = Reading::calm();
        let mut b = a.clone();
        assert!(!disturbed(&a, &b));
        b.hid_idle_ms = Some(10);
        assert!(disturbed(&a, &b), "input");
        let mut b = a.clone();
        b.power = PowerSource::Battery;
        assert!(disturbed(&a, &b), "power change");
        let mut b = a.clone();
        b.lid_closed = Some(true);
        assert!(disturbed(&a, &b), "lid");
        let mut b = a.clone();
        b.thermal = Thermal::Fair;
        assert!(disturbed(&a, &b), "warmer");
        assert!(!disturbed(&b, &a), "cooler isn't a disturbance");
        let mut b = a.clone();
        b.low_power = true;
        assert!(disturbed(&a, &b), "low power on");
        let mut b = a.clone();
        b.hid_idle_ms = Some(3_600_250);
        assert!(!disturbed(&a, &b), "idle keeps growing");
    }

    fn state() -> State {
        let now = Instant::now();
        State { controls: Controls::default(), last: None, calm_since: now, may_work: false, reasons: vec![], samples: 0, cpu_ns: 0, started: now, interval: SLOW_POLL, stop: false }
    }

    #[test]
    fn steps_announce_start_and_stop_once() {
        let fake = Fake(Mutex::new(Reading::calm()));
        let mut st = state();
        let t0 = Instant::now();
        // First reading: calm starts now, so it waits ("settling") and says so once.
        assert_eq!(step(&fake, &mut st, t0), Some((false, vec!["settling"])));
        assert_eq!(step(&fake, &mut st, t0 + Duration::from_secs(60)), None);
        // After 3 minutes of calm: start, and poll fast.
        assert_eq!(step(&fake, &mut st, t0 + Duration::from_secs(181)), Some((true, vec![])));
        assert_eq!(st.interval, FAST_POLL);
        assert_eq!(step(&fake, &mut st, t0 + Duration::from_secs(182)), None);
        // Someone touches the trackpad: stop at once, and the wait starts again.
        fake.0.lock().unwrap().hid_idle_ms = Some(200);
        assert_eq!(step(&fake, &mut st, t0 + Duration::from_secs(183)), Some((false, vec!["in_use"])));
        assert_eq!(st.interval, SLOW_POLL);
        fake.0.lock().unwrap().hid_idle_ms = Some(181_000);
        assert_eq!(step(&fake, &mut st, t0 + Duration::from_secs(362)), None, "idle long enough, but calm only since the touch");
        assert_eq!(st.reasons, vec!["settling"]);
        assert_eq!(step(&fake, &mut st, t0 + Duration::from_secs(365)), Some((true, vec![])));
        // Unplugged: stop.
        fake.0.lock().unwrap().power = PowerSource::Battery;
        assert_eq!(step(&fake, &mut st, t0 + Duration::from_secs(366)), Some((false, vec!["settling", "on_battery"])));
    }

    #[test]
    fn the_monitor_thread_stops_within_a_poll_of_input() {
        let fake = Arc::new(Fake(Mutex::new(Reading::calm())));
        let m = Monitor::new(fake.clone());
        m.configure(Controls { paused: false, idle_secs: 1 });
        let events: Arc<Mutex<Vec<(Instant, String)>>> = Arc::new(Mutex::new(vec![]));
        let sink = events.clone();
        m.spawn(Arc::new(move |v: Value| sink.lock().unwrap().push((Instant::now(), v["kind"].as_str().unwrap_or("").to_string()))));
        // Calm for a second (idle_secs 1): starts within the slow poll.
        let deadline = Instant::now() + Duration::from_secs(5);
        while !m.status().may_work && Instant::now() < deadline {
            thread::sleep(Duration::from_millis(20));
        }
        assert!(m.status().may_work, "{:?}", m.status());
        let touched = Instant::now();
        fake.0.lock().unwrap().hid_idle_ms = Some(0);
        while m.status().may_work && touched.elapsed() < Duration::from_secs(2) {
            thread::sleep(Duration::from_millis(5));
        }
        let ev = events.lock().unwrap().clone();
        let stop = ev.iter().rev().find(|(_, k)| k == "stop").expect("a stop event");
        let latency = stop.0.saturating_duration_since(touched);
        assert!(latency <= FAST_POLL + Duration::from_millis(100), "stopped after {latency:?}");
        m.shutdown();
    }

    #[test]
    fn a_listener_may_read_the_status_while_told() {
        // native_models::input() reads compute.status again on a stop (boost governor): that must not wait on the monitor.
        let fake = Arc::new(Fake(Mutex::new(Reading::calm())));
        let m = Monitor::new(fake.clone());
        m.configure(Controls { paused: false, idle_secs: 1 });
        let seen = Arc::new(AtomicUsize::new(0));
        let (m2, s2) = (m.clone(), seen.clone());
        m.spawn(Arc::new(move |_v: Value| {
            let _ = m2.status();
            s2.fetch_add(1, Ordering::SeqCst);
        }));
        let deadline = Instant::now() + Duration::from_secs(5);
        while !m.status().may_work && Instant::now() < deadline {
            thread::sleep(Duration::from_millis(20));
        }
        assert!(m.status().may_work, "started");
        let before = seen.load(Ordering::SeqCst);
        fake.0.lock().unwrap().hid_idle_ms = Some(0);
        let touched = Instant::now();
        while seen.load(Ordering::SeqCst) == before && touched.elapsed() < Duration::from_secs(3) {
            thread::sleep(Duration::from_millis(20));
        }
        assert!(seen.load(Ordering::SeqCst) > before, "the stop never reached the listener");
        // And the monitor still answers.
        assert!(!m.status().may_work);
        m.shutdown();
    }

    #[test]
    fn the_port25_test_reads_the_greeting_and_sends_nothing() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let received = Arc::new(AtomicUsize::new(0));
        let got = received.clone();
        let server = thread::spawn(move || {
            let (mut s, _) = listener.accept().unwrap();
            use std::io::Write;
            s.write_all(b"220 mx.test ESMTP ready\r\n").unwrap();
            let mut buf = [0u8; 64];
            s.set_read_timeout(Some(Duration::from_millis(300))).unwrap();
            if let Ok(n) = s.read(&mut buf) {
                got.store(n, Ordering::SeqCst);
            }
        });
        let r = test_port25("127.0.0.1", port, Duration::from_secs(2));
        server.join().unwrap();
        assert!(r.ok, "{r:?}");
        assert_eq!(r.banner.as_deref(), Some("220 mx.test ESMTP ready"));
        assert_eq!(received.load(Ordering::SeqCst), 0, "nothing was sent");
        // A closed port fails with a reason.
        let closed = TcpListener::bind("127.0.0.1:0").unwrap().local_addr().unwrap().port();
        let r = test_port25("127.0.0.1", closed, Duration::from_millis(500));
        assert!(!r.ok && r.error.unwrap().contains("Couldn't connect"));
    }

    #[test]
    fn reads_this_macs_disk_and_readings() {
        assert!(free_disk(std::path::Path::new("/")).unwrap_or(0) > 0);
        let r = System.read();
        if cfg!(target_os = "macos") {
            assert!(r.hid_idle_ms.is_some(), "{r:?}");
            assert_ne!(r.thermal, Thermal::Unknown);
        }
    }

    /// The cost of one reading on this Mac (`cargo test --lib compute -- --ignored --nocapture`).
    #[test]
    #[ignore]
    fn measure_reading_cost() {
        let _ = System.read();
        thread::sleep(Duration::from_millis(200)); // the network monitor's first answer
        let n = 2_000;
        let cpu0 = thread_cpu_ns();
        let t0 = Instant::now();
        for _ in 0..n {
            std::hint::black_box(System.read());
        }
        let wall = t0.elapsed();
        let cpu = thread_cpu_ns() - cpu0;
        let per_us = cpu as f64 / n as f64 / 1_000.0;
        println!(
            "[compute] reading: {per_us:.1} µs CPU each ({:.1} µs wall); polling cost {:.4}% of one core at 2 s, {:.4}% at 250 ms; {:?}",
            wall.as_secs_f64() * 1e6 / n as f64,
            per_us / 2_000_000.0 * 100.0,
            per_us / 250_000.0 * 100.0,
            System.read()
        );
    }
}
