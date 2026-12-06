//! Background work on this Mac (owner's request 2026-12-06: "don't completely pause; give options").
//!
//! Until 1.5.08 every background loop stopped outright whenever the Mac was in use (compute.rs's idle rule). Now one
//! per-Mac setting, Settings › This Mac › Background work, decides how fast they go:
//!
//! - **Paused**: background work doesn't run. Jobs the person starts still run (at full speed, as before).
//! - **Keep my Mac fast** (default): never fully stops while the Mac is in use; it carries on slowly (one worker,
//!   small batches, two model threads, background QoS so macOS keeps it on the efficiency cores, and a rest three
//!   times as long as each piece of work: at most a quarter of one core on average). Idle and plugged in: full speed
//!   (the boost governor's limits). Low Power Mode, battery under 20% or a hot Mac: slow, not stopped.
//! - **Balanced**: about half the cores while the Mac is in use, full speed when idle and plugged in.
//! - **High priority**: full speed even while the Mac is in use.
//!
//! In every mode work stops when the Mac is critically hot or on battery under 10%, and while Admin › Devices pauses
//! this Mac (the team's control). Downloads keep their own network rules (metered or hotspot networks wait) whatever
//! the mode, and no paid outside call is ever started by it.
//!
//! The setting lives in `<data>/background-work.json`: this Mac only, never synced. Each Mac's mode and current speed
//! go in its coarse capability report (compute_api.rs) so Admin › Devices can show them.
//!
//! The loops it covers (each asks [`now`] before a piece of work, and paces with [`Pacer`] and [`scoped`]):
//! the Directory AI clean-up's model phases (directory/ai_clean/job.rs), the local-AI duplicate check and its quality
//! checks (directory/dup_ai), Common Crawl's rank file (ranks_auto.rs), the weekly test restore (data/routes.rs),
//! background model downloads and quality checks (models/manager/core.rs) and smart search's value indexer
//! (native_models.rs).

use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock, RwLock};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::compute::{PowerSource, Thermal};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum Mode {
    Paused,
    #[default]
    KeepFast,
    Balanced,
    High,
}

impl Mode {
    pub fn as_str(self) -> &'static str {
        match self {
            Mode::Paused => "paused",
            Mode::KeepFast => "keep_fast",
            Mode::Balanced => "balanced",
            Mode::High => "high",
        }
    }

    pub fn parse(s: &str) -> Option<Mode> {
        serde_json::from_value(json!(s)).ok()
    }
}

/// How fast background work may go now, slowest first.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Speed {
    Stopped,
    Slow,
    Moderate,
    Full,
}

/// What the decision looks at: compute.rs's latest reading, plus Admin › Devices' pause.
#[derive(Debug, Clone, PartialEq)]
pub struct Inputs {
    /// Milliseconds since the last keyboard, mouse or trackpad input (None: unknown, counts as in use).
    pub idle_ms: Option<u64>,
    /// Seconds without input or another disturbance (a power or lid change, heat).
    pub calm_secs: u64,
    /// How long without input counts as idle (compute.rs's 3 minutes).
    pub idle_after_secs: u64,
    pub power: PowerSource,
    pub battery_percent: Option<u8>,
    pub low_power: bool,
    pub thermal: Thermal,
    /// Admin › Devices paused this Mac or the whole team.
    pub device_paused: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Decision {
    pub speed: Speed,
    /// A short code for tests and the team report.
    pub code: &'static str,
    /// The reason in the owner's words ("Slowed: you're using the Mac").
    pub why: String,
}

fn d(speed: Speed, code: &'static str, why: &str) -> Decision {
    Decision { speed, code, why: why.to_string() }
}

/// The rule (see the top of this file). Pure, so every case is a unit test.
pub fn decide(mode: Mode, i: &Inputs) -> Decision {
    if i.device_paused {
        return d(Speed::Stopped, "device_paused", "Paused in Admin › Devices");
    }
    if mode == Mode::Paused {
        return d(Speed::Stopped, "paused", "Paused by you");
    }
    if i.thermal == Thermal::Critical {
        return d(Speed::Stopped, "too_hot", "Stopped: the Mac is too hot");
    }
    let on_battery = matches!(i.power, PowerSource::Battery | PowerSource::Ups);
    let pct = i.battery_percent.unwrap_or(100);
    if on_battery && pct < 10 {
        return d(Speed::Stopped, "battery_10", "Stopped: battery below 10%");
    }
    if mode == Mode::High {
        return d(Speed::Full, "high", "Full speed: high priority");
    }
    if i.low_power {
        return d(Speed::Slow, "low_power", "Slowed: Low Power Mode is on");
    }
    if i.thermal == Thermal::Serious {
        return d(Speed::Slow, "hot", "Slowed: the Mac is running hot");
    }
    if on_battery && pct < 20 {
        return d(Speed::Slow, "battery_20", "Slowed: battery below 20%");
    }
    let wait = i.idle_after_secs.max(1);
    let idle = i.idle_ms.is_some_and(|ms| ms / 1000 >= wait) && i.calm_secs >= wait;
    match i.power {
        PowerSource::Ac => {}
        PowerSource::Battery | PowerSource::Ups => return d(Speed::Slow, "battery", "Slowed: on battery"),
        PowerSource::Unknown => return d(Speed::Slow, "power_unknown", "Slowed: can't tell if the Mac is plugged in"),
    }
    if idle {
        return d(Speed::Full, "idle", "Full speed: idle and plugged in");
    }
    match mode {
        Mode::Balanced => d(Speed::Moderate, "in_use", "Half speed: you're using the Mac"),
        _ => d(Speed::Slow, "in_use", "Slowed: you're using the Mac"),
    }
}

/// How a loop works at a speed.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Pace {
    pub speed: Speed,
    /// Parallel workers (None: the loop's own number).
    pub workers: Option<usize>,
    /// Model threads (ONNX intra-op, llama.cpp) for its model calls (None: the app's current limit).
    pub model_threads: Option<usize>,
    /// Share of the loop's usual batch size.
    pub batch_share: f64,
    /// Rest after each piece of work, as a multiple of the time it took.
    pub rest: f64,
    /// Background QoS (efficiency cores, lowest priority) instead of utility.
    pub background_qos: bool,
}

impl Pace {
    pub fn for_speed(speed: Speed, cores: usize) -> Pace {
        let cores = cores.max(1);
        match speed {
            Speed::Stopped | Speed::Slow => Pace { speed, workers: Some(1), model_threads: Some(2.min(cores)), batch_share: 0.125, rest: 3.0, background_qos: true },
            Speed::Moderate => Pace { speed, workers: Some((cores / 2).max(1)), model_threads: Some((cores / 2).clamp(1, 4)), batch_share: 0.5, rest: 0.25, background_qos: false },
            Speed::Full => Pace::full(),
        }
    }

    /// Full speed, nothing held back (jobs the person started, and tests).
    pub fn full() -> Pace {
        Pace { speed: Speed::Full, workers: None, model_threads: None, batch_share: 1.0, rest: 0.0, background_qos: false }
    }

    /// The batch to use instead of `usual` (at least 1).
    pub fn batch(&self, usual: usize) -> usize {
        ((usual as f64 * self.batch_share).round() as usize).clamp(1, usual.max(1))
    }
}

/// The rest after `work` at `rest` times its length: at most 15 s, so a stop or a change of mode is noticed soon.
pub fn rest_time(work: Duration, rest: f64) -> Duration {
    if rest <= 0.0 {
        return Duration::ZERO;
    }
    work.mul_f64(rest).min(Duration::from_secs(15))
}

/// Paces a loop that can't time its own pieces of work: the time since the last call counts as the work. A gap of a
/// minute or more counts as a fresh start (no rest), so an occasional caller never waits.
pub struct Pacer {
    last: Mutex<Option<Instant>>,
}

impl Default for Pacer {
    fn default() -> Self {
        Pacer::new()
    }
}

impl Pacer {
    pub const fn new() -> Pacer {
        Pacer { last: Mutex::new(None) }
    }

    /// How long to rest now at `pace`; the next piece of work is timed from the end of that rest.
    pub fn rest_for(&self, pace: &Pace) -> Duration {
        let now = Instant::now();
        let mut last = self.last.lock().unwrap_or_else(|e| e.into_inner());
        let work = last.map(|t| now.saturating_duration_since(t)).filter(|w| *w < Duration::from_secs(60)).unwrap_or_default();
        let r = rest_time(work, pace.rest);
        *last = Some(now + r);
        r
    }

    /// Rests (in short slices, so `stop` is noticed at once).
    pub fn rest(&self, pace: &Pace, stop: &dyn Fn() -> bool) {
        sleep_unless(self.rest_for(pace), stop);
    }
}

/// Sleeps `d` in slices of 100 ms, returning early when `stop` says so.
pub fn sleep_unless(d: Duration, stop: &dyn Fn() -> bool) {
    let until = Instant::now() + d;
    while !stop() {
        let left = until.saturating_duration_since(Instant::now());
        if left.is_zero() {
            return;
        }
        std::thread::sleep(left.min(Duration::from_millis(100)));
    }
}

// ------------------------------------------------------------------------------------------------ the thread's priority

/// Runs `f` at `pace`: background or utility QoS for this thread (macOS), and at most `pace.model_threads` model
/// threads for the model calls it makes; both are put back afterwards.
pub fn scoped<R>(pace: &Pace, f: impl FnOnce() -> R) -> R {
    let before = qos::get();
    qos::set(if pace.background_qos { qos::Class::Background } else { qos::Class::Utility });
    let out = crate::models::with_thread_cap(pace.model_threads, f);
    qos::restore(before);
    out
}

/// Sets this thread's QoS for a loop's thread of its own (ranks_auto.rs).
pub fn set_thread_qos(pace: &Pace) {
    qos::set(if pace.background_qos { qos::Class::Background } else { qos::Class::Utility });
}

mod qos {
    #[derive(Clone, Copy)]
    pub enum Class {
        Background,
        Utility,
    }

    #[cfg(target_os = "macos")]
    pub type Saved = Option<libc::qos_class_t>;
    #[cfg(not(target_os = "macos"))]
    pub type Saved = ();

    #[cfg(target_os = "macos")]
    pub fn get() -> Saved {
        let mut class = libc::qos_class_t::QOS_CLASS_UNSPECIFIED;
        let mut prio: libc::c_int = 0;
        // SAFETY: reads this thread's QoS into the two locals.
        let ok = unsafe { libc::pthread_get_qos_class_np(libc::pthread_self(), &mut class, &mut prio) } == 0;
        ok.then_some(class)
    }

    #[cfg(target_os = "macos")]
    pub fn set(c: Class) {
        let class = match c {
            Class::Background => libc::qos_class_t::QOS_CLASS_BACKGROUND,
            Class::Utility => libc::qos_class_t::QOS_CLASS_UTILITY,
        };
        // SAFETY: changes only the calling thread's QoS.
        unsafe { libc::pthread_set_qos_class_self_np(class, 0) };
    }

    /// Puts the thread's QoS back. A thread that had none (UNSPECIFIED: its plain priority) goes to DEFAULT, the same
    /// priority, so a shared thread (a job runner's) never stays slowed for the next job.
    #[cfg(target_os = "macos")]
    pub fn restore(s: Saved) {
        let class = match s {
            Some(libc::qos_class_t::QOS_CLASS_UNSPECIFIED) | None => libc::qos_class_t::QOS_CLASS_DEFAULT,
            Some(c) => c,
        };
        // SAFETY: as in set.
        unsafe { libc::pthread_set_qos_class_self_np(class, 0) };
    }

    #[cfg(all(test, target_os = "macos"))]
    pub fn now_background() -> bool {
        matches!(get(), Some(libc::qos_class_t::QOS_CLASS_BACKGROUND))
    }

    #[cfg(not(target_os = "macos"))]
    pub fn get() -> Saved {}
    #[cfg(not(target_os = "macos"))]
    pub fn set(_c: Class) {}
    #[cfg(not(target_os = "macos"))]
    pub fn restore(_s: Saved) {}
}

// ------------------------------------------------------------------------------------------------ the setting

static MODE: RwLock<Mode> = RwLock::new(Mode::KeepFast);
static FILE: OnceLock<PathBuf> = OnceLock::new();

fn file_in(data: &Path) -> PathBuf {
    data.join("background-work.json")
}

/// Reads this Mac's setting (lib.rs, once the data folder is known). A missing or unreadable file: Keep my Mac fast.
pub fn install(data: &Path) {
    let f = file_in(data);
    let mode = read_mode(&f).unwrap_or_default();
    let _ = FILE.set(f);
    *MODE.write().unwrap_or_else(|e| e.into_inner()) = mode;
}

fn read_mode(f: &Path) -> Option<Mode> {
    let v: Value = serde_json::from_slice(&std::fs::read(f).ok()?).ok()?;
    Mode::parse(v.get("mode")?.as_str()?)
}

pub fn mode() -> Mode {
    *MODE.read().unwrap_or_else(|e| e.into_inner())
}

/// Saves this Mac's setting (written to a temporary file, then renamed into place) and applies it at once.
pub fn set_mode(m: Mode) -> Result<(), String> {
    if let Some(f) = FILE.get() {
        let tmp = f.with_extension("json.tmp");
        std::fs::write(&tmp, json!({ "mode": m.as_str() }).to_string()).map_err(|e| format!("Couldn't save the setting: {e}"))?;
        std::fs::rename(&tmp, f).map_err(|e| format!("Couldn't save the setting: {e}"))?;
    }
    *MODE.write().unwrap_or_else(|e| e.into_inner()) = m;
    // The rank file's loop looks again at once (a pause stops its download, a faster mode starts it).
    crate::ranks_auto::nudge();
    Ok(())
}

// ------------------------------------------------------------------------------------------------ now

/// compute.rs's latest reading as the rule's inputs.
pub fn inputs_of(s: &crate::compute::Status) -> Inputs {
    let r = &s.reading;
    Inputs {
        idle_ms: r.hid_idle_ms,
        calm_secs: s.calm_secs,
        idle_after_secs: s.controls.idle_secs,
        power: r.power,
        battery_percent: r.battery_percent,
        low_power: r.low_power,
        thermal: r.thermal,
        device_paused: s.controls.paused,
    }
}

fn cores() -> usize {
    std::thread::available_parallelism().map(|n| n.get()).unwrap_or(4)
}

/// The decision and pace for background work now, from this Mac's setting and compute.rs's monitor.
pub fn now() -> (Decision, Pace) {
    let dec = decide(mode(), &inputs_of(&crate::compute::status()));
    let pace = Pace::for_speed(dec.speed, cores());
    (dec, pace)
}

/// The pace for a job: full for one the person started, else the background rule's.
pub fn for_job(person_started: bool) -> (Decision, Pace) {
    if person_started {
        return (d(Speed::Full, "started", "Full speed: you started it"), Pace::full());
    }
    now()
}

/// Each Mac's coarse status for the team (its capability report): the mode only, which changes rarely (the speed
/// changes whenever someone touches the Mac, and would make the report sync every time).
pub fn team_summary() -> Value {
    json!({ "mode": mode().as_str() })
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A plugged-in, cool Mac nobody has touched for an hour.
    fn idle() -> Inputs {
        Inputs { idle_ms: Some(3_600_000), calm_secs: 3_600, idle_after_secs: 180, power: PowerSource::Ac, battery_percent: Some(100), low_power: false, thermal: Thermal::Nominal, device_paused: false }
    }

    fn in_use() -> Inputs {
        Inputs { idle_ms: Some(400), calm_secs: 0, ..idle() }
    }

    fn speed(m: Mode, i: &Inputs) -> (Speed, &'static str) {
        let x = decide(m, i);
        (x.speed, x.code)
    }

    #[test]
    fn keep_my_mac_fast_slows_while_in_use_and_goes_full_when_idle_and_plugged_in() {
        assert_eq!(decide(Mode::KeepFast, &in_use()), d(Speed::Slow, "in_use", "Slowed: you're using the Mac"));
        assert_eq!(decide(Mode::KeepFast, &idle()), d(Speed::Full, "idle", "Full speed: idle and plugged in"));
        // Idle but just disturbed (a power change): not yet.
        assert_eq!(speed(Mode::KeepFast, &Inputs { calm_secs: 30, ..idle() }), (Speed::Slow, "in_use"));
        // Unknown input time counts as in use.
        assert_eq!(speed(Mode::KeepFast, &Inputs { idle_ms: None, ..idle() }), (Speed::Slow, "in_use"));
        // Idle on battery: slow, never stopped.
        assert_eq!(speed(Mode::KeepFast, &Inputs { power: PowerSource::Battery, battery_percent: Some(80), ..idle() }), (Speed::Slow, "battery"));
        assert_eq!(speed(Mode::KeepFast, &Inputs { power: PowerSource::Unknown, ..idle() }), (Speed::Slow, "power_unknown"));
    }

    #[test]
    fn keep_my_mac_fast_backs_off_but_never_stops_except_when_critical() {
        assert_eq!(speed(Mode::KeepFast, &Inputs { low_power: true, ..idle() }), (Speed::Slow, "low_power"));
        assert_eq!(speed(Mode::KeepFast, &Inputs { thermal: Thermal::Serious, ..idle() }), (Speed::Slow, "hot"));
        assert_eq!(speed(Mode::KeepFast, &Inputs { power: PowerSource::Battery, battery_percent: Some(15), ..in_use() }), (Speed::Slow, "battery_20"));
        assert_eq!(speed(Mode::KeepFast, &Inputs { thermal: Thermal::Critical, ..idle() }), (Speed::Stopped, "too_hot"));
        assert_eq!(speed(Mode::KeepFast, &Inputs { power: PowerSource::Battery, battery_percent: Some(9), ..idle() }), (Speed::Stopped, "battery_10"));
        // Fair heat and unknown heat are ignored.
        assert_eq!(speed(Mode::KeepFast, &Inputs { thermal: Thermal::Fair, ..idle() }), (Speed::Full, "idle"));
        assert_eq!(speed(Mode::KeepFast, &Inputs { thermal: Thermal::Unknown, ..idle() }), (Speed::Full, "idle"));
    }

    #[test]
    fn balanced_uses_half_the_mac_while_in_use() {
        assert_eq!(decide(Mode::Balanced, &in_use()), d(Speed::Moderate, "in_use", "Half speed: you're using the Mac"));
        assert_eq!(speed(Mode::Balanced, &idle()), (Speed::Full, "idle"));
        assert_eq!(speed(Mode::Balanced, &Inputs { power: PowerSource::Battery, battery_percent: Some(70), ..in_use() }), (Speed::Slow, "battery"));
        assert_eq!(speed(Mode::Balanced, &Inputs { low_power: true, ..in_use() }), (Speed::Slow, "low_power"));
    }

    #[test]
    fn high_priority_runs_at_full_speed_while_in_use_until_critical_or_battery_under_10() {
        assert_eq!(decide(Mode::High, &in_use()), d(Speed::Full, "high", "Full speed: high priority"));
        assert_eq!(speed(Mode::High, &Inputs { low_power: true, thermal: Thermal::Serious, ..in_use() }), (Speed::Full, "high"));
        assert_eq!(speed(Mode::High, &Inputs { power: PowerSource::Battery, battery_percent: Some(12), ..in_use() }), (Speed::Full, "high"));
        assert_eq!(speed(Mode::High, &Inputs { power: PowerSource::Battery, battery_percent: Some(9), ..in_use() }), (Speed::Stopped, "battery_10"));
        assert_eq!(speed(Mode::High, &Inputs { thermal: Thermal::Critical, ..in_use() }), (Speed::Stopped, "too_hot"));
    }

    #[test]
    fn paused_stops_everything_and_admin_devices_wins() {
        assert_eq!(decide(Mode::Paused, &idle()), d(Speed::Stopped, "paused", "Paused by you"));
        for m in [Mode::KeepFast, Mode::Balanced, Mode::High, Mode::Paused] {
            assert_eq!(decide(m, &Inputs { device_paused: true, ..idle() }), d(Speed::Stopped, "device_paused", "Paused in Admin › Devices"));
        }
    }

    #[test]
    fn the_pace_at_each_speed() {
        let slow = Pace::for_speed(Speed::Slow, 18);
        assert_eq!((slow.workers, slow.model_threads, slow.background_qos), (Some(1), Some(2), true));
        assert_eq!((slow.batch(256), slow.batch(16), slow.batch(1)), (32, 2, 1));
        // At most a quarter of the time working.
        assert_eq!(rest_time(Duration::from_millis(200), slow.rest), Duration::from_millis(600));
        let half = Pace::for_speed(Speed::Moderate, 18);
        assert_eq!((half.workers, half.model_threads, half.batch(256), half.background_qos), (Some(9), Some(4), 128, false));
        assert_eq!(Pace::for_speed(Speed::Moderate, 1).workers, Some(1));
        let full = Pace::for_speed(Speed::Full, 18);
        assert_eq!((full.workers, full.model_threads, full.batch(256)), (None, None, 256));
        assert_eq!(rest_time(Duration::from_secs(10), full.rest), Duration::ZERO);
        // Never more than 15 s at a time.
        assert_eq!(rest_time(Duration::from_secs(60), slow.rest), Duration::from_secs(15));
    }

    #[test]
    fn the_pacer_counts_the_time_since_the_last_call_as_work() {
        let p = Pacer::new();
        let slow = Pace::for_speed(Speed::Slow, 8);
        // The first call: nothing to rest after.
        assert_eq!(p.rest_for(&slow), Duration::ZERO);
        std::thread::sleep(Duration::from_millis(30));
        let r = p.rest_for(&slow);
        assert!(r >= Duration::from_millis(90) && r < Duration::from_millis(400), "{r:?}");
        // Full speed: never.
        assert_eq!(Pacer::new().rest_for(&Pace::full()), Duration::ZERO);
    }

    #[test]
    fn the_setting_is_saved_on_this_mac_and_read_back() {
        let dir = std::env::temp_dir().join(format!("climbos-bgwork-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let f = file_in(&dir);
        assert_eq!(read_mode(&f), None);
        std::fs::write(&f, r#"{"mode":"high"}"#).unwrap();
        assert_eq!(read_mode(&f), Some(Mode::High));
        std::fs::write(&f, r#"{"mode":"turbo"}"#).unwrap();
        assert_eq!(read_mode(&f), None);
        assert_eq!(Mode::parse("keep_fast"), Some(Mode::KeepFast));
        assert_eq!(Mode::default(), Mode::KeepFast);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_scoped_call_caps_model_threads_and_puts_them_back() {
        let slow = Pace::for_speed(Speed::Slow, 8);
        let inside = scoped(&slow, crate::models::thread_cap);
        assert_eq!(inside, Some(2));
        assert_eq!(crate::models::thread_cap(), None);
        assert_eq!(scoped(&Pace::full(), crate::models::thread_cap), None);
        // The thread runs at background QoS inside, and not after.
        #[cfg(target_os = "macos")]
        std::thread::spawn(move || {
            assert!(scoped(&slow, qos::now_background));
            assert!(!qos::now_background());
        })
        .join()
        .unwrap();
    }

    /// Measures what "Keep my Mac fast" costs while the Mac is in use (run by hand:
    /// `cargo test --lib bgwork::tests::measure_ -- --ignored --nocapture`): a stand-in for the interface (a thread that
    /// wakes every 8 ms and notes how late it was) beside background work done three ways: none, every core flat out at
    /// the default priority (the old full-speed work), and the slow pace (one worker, background QoS, a rest three times
    /// each 40 ms piece). Prints the cores used and the interface thread's 99th-percentile and worst lateness.
    #[test]
    #[ignore]
    fn measure_the_slow_pace_beside_an_interface_thread() {
        use std::sync::atomic::{AtomicBool, Ordering};
        use std::sync::Arc;
        fn spin(d: Duration) {
            let t = Instant::now();
            let mut x = 0u64;
            while t.elapsed() < d {
                x = x.wrapping_mul(6364136223846793005).wrapping_add(1);
                std::hint::black_box(x);
            }
        }
        fn cpu_secs() -> f64 {
            // SAFETY: getrusage fills the struct it is given.
            let mut u: libc::rusage = unsafe { std::mem::zeroed() };
            unsafe { libc::getrusage(libc::RUSAGE_SELF, &mut u) };
            let tv = |t: libc::timeval| t.tv_sec as f64 + t.tv_usec as f64 / 1e6;
            tv(u.ru_utime) + tv(u.ru_stime)
        }
        let run = |name: &str, workers: usize, pace: Option<Pace>| {
            let stop = Arc::new(AtomicBool::new(false));
            let handles: Vec<_> = (0..workers)
                .map(|_| {
                    let stop = stop.clone();
                    std::thread::spawn(move || {
                        let pacer = Pacer::new();
                        while !stop.load(Ordering::Relaxed) {
                            match &pace {
                                Some(p) => {
                                    scoped(p, || spin(Duration::from_millis(40)));
                                    pacer.rest(p, &|| stop.load(Ordering::Relaxed));
                                }
                                None => spin(Duration::from_millis(40)),
                            }
                        }
                    })
                })
                .collect();
            let (c0, t0) = (cpu_secs(), Instant::now());
            let mut late: Vec<f64> = vec![];
            while t0.elapsed() < Duration::from_secs(4) {
                let t = Instant::now();
                std::thread::sleep(Duration::from_millis(8));
                late.push((t.elapsed().as_secs_f64() * 1000.0 - 8.0).max(0.0));
            }
            let cores = (cpu_secs() - c0) / t0.elapsed().as_secs_f64();
            stop.store(true, Ordering::Relaxed);
            for h in handles {
                let _ = h.join();
            }
            late.sort_by(|a, b| a.partial_cmp(b).unwrap());
            let p99 = late[(late.len() as f64 * 0.99) as usize];
            println!("[measure] {name}: {cores:.2} cores busy; interface thread late by {p99:.2} ms (p99), {:.2} ms (worst)", late.last().unwrap());
            cores
        };
        let n = cores();
        run("nothing in the background", 0, None);
        run(&format!("full speed, {n} threads at default priority"), n, None);
        let slow = run("Keep my Mac fast while in use (slow pace)", 1, Some(Pace::for_speed(Speed::Slow, n)));
        run(&format!("Balanced while in use ({} threads)", (n / 2).max(1)), (n / 2).max(1), Some(Pace::for_speed(Speed::Moderate, n)));
        assert!(slow < 0.5, "the slow pace used {slow:.2} cores");
    }
}
