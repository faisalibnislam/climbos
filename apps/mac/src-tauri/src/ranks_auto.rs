//! Common Crawl's link ranks on their own (climbOS for Mac 1.5.01, owner's decisions 2026-12-03).
//!
//! Every team Mac keeps its own copy of the rank file (api/endpoints/ranks.rs `RankStore`) and fetches it on a network
//! macOS doesn't call expensive or constrained (NWPathMonitor, read by compute.rs: an iPhone hotspot or a cellular
//! link counts as metered), at this Mac's Background work pace (bgwork.rs, since 2026-12-06: slowly while the Mac is
//! in use, at full speed when it's idle and plugged in). Moving to a metered network, or Background work stopping
//! (paused, too hot, battery under 10%), pauses the download; it resumes where it stopped (an HTTP range). A new release, which Common Crawl publishes a few times a year, is looked for weekly with one small
//! request, downloaded by the same rules beside the old index, checked, swapped in with one rename, and the old one
//! deleted. Nothing starts while the disk can't hold the download, the unpacking and the Directory's 10 GB floor.
//!
//! The team shares the switch (platform setting `source_common_crawl_ranks`, on unless set false) and each Mac's
//! status (its capability report, compute_api.rs), never the file. Switching it off stops a download at once and
//! removes the copy on every Mac.

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Condvar, Mutex};
use std::time::{Duration, Instant};

use serde_json::{json, Value};

use crate::api::endpoints::ranks::{Outcome, RankStore, RunOpts};

/// The platform setting the switch writes.
pub const SWITCH: &str = "source_common_crawl_ranks";
/// How often the loop looks again while nothing is happening.
const EVERY: Duration = Duration::from_secs(30);
/// The first look after launch (climbOS has other things to do first).
const FIRST: Duration = Duration::from_secs(90);

/// What the loop reads from the Mac and the team.
pub trait Env: Send + Sync {
    /// The team's switch: Some(true) unless set false; None while the database can't say.
    fn switch_on(&self) -> Option<bool>;
    /// compute.rs's reasons this Mac may not do background work now (empty: it may).
    fn blockers(&self) -> Vec<String>;
    /// Free bytes on the disk holding `dir`.
    fn free_bytes(&self, dir: &Path) -> Option<u64>;
    /// What must stay free: the Directory's floor (10 GB).
    fn floor(&self) -> u64;
    /// Called each time the work may go on (after every read): rests as this Mac's Background work pace says.
    fn pace(&self) {}
}

/// compute.rs's reasons with this Mac's Background work setting applied (bgwork.rs, owner 2026-12-06): the network
/// rules stay as they were (a metered network or a hotspot waits, whatever the mode) and so does Admin › Devices'
/// pause; using the Mac, battery and heat are the setting's to judge, and only stop the download when it says stop.
pub fn with_mode(reasons: Vec<String>, decision: &crate::bgwork::Decision) -> Vec<String> {
    const NETWORK: [&str; 5] = ["metered", "constrained", "offline", "network_unknown", "paused"];
    let mut out: Vec<String> = reasons.into_iter().filter(|r| NETWORK.contains(&r.as_str())).collect();
    if decision.speed == crate::bgwork::Speed::Stopped && decision.code != "device_paused" {
        out.push(format!("bg:{}", decision.why));
    }
    out
}

/// Why the Mac may not fetch now, in words (None: it may). compute.rs's reasons, most useful first.
pub fn why_not(reasons: &[String]) -> Option<String> {
    let has = |r: &str| reasons.iter().any(|x| x == r);
    let mut out: Vec<&str> = Vec::new();
    if has("paused") {
        out.push("Background work is paused for this Mac (Admin › Devices)");
    }
    if has("on_battery") || has("power_unknown") {
        out.push("Waits for power (pauses on battery)");
    }
    if has("offline") || has("network_unknown") {
        out.push("Waits for a network connection");
    } else if has("metered") || has("constrained") {
        out.push("Waits for Wi-Fi or Ethernet (this network is metered or a hotspot)");
    }
    if has("in_use") || has("settling") || has("idle_unknown") {
        out.push("Waits until the Mac is idle");
    }
    if has("low_power") {
        out.push("Waits while Low Power Mode is on");
    }
    if has("hot") || has("thermal_unknown") {
        out.push("Waits for the Mac to cool down");
    }
    // Background work's own reason ("Paused by you"), from with_mode.
    let mode_why: Vec<&str> = reasons.iter().filter_map(|r| r.strip_prefix("bg:")).collect();
    out.extend(mode_why);
    if out.is_empty() && !reasons.is_empty() {
        out.push("Waits until the Mac can do background work");
    }
    (!out.is_empty()).then(|| out.join("; "))
}

/// What one look did.
#[derive(Debug, Clone, PartialEq)]
pub enum Tick {
    /// The database can't say whether it's on yet.
    Unknown,
    /// Switched off: the copy on this Mac is gone.
    Off,
    Ran(Outcome),
    Failed(String),
}

/// One look: off → remove this Mac's copy; on → keep it current (`RankStore::run`), stopping the moment the Mac is
/// needed or the switch goes off.
pub fn tick(store: &RankStore, env: &dyn Env, force_check: bool) -> Tick {
    match env.switch_on() {
        None => return Tick::Unknown,
        Some(false) => {
            if store.status()["state"] != "off" {
                if store.remove().is_err() {
                    return Tick::Unknown;
                }
                store.write_off();
            }
            return Tick::Off;
        }
        Some(true) => {}
    }
    let gate = || {
        if CANCEL.load(Ordering::SeqCst) || env.switch_on() == Some(false) {
            return Some("Turned off".to_string());
        }
        let why = why_not(&env.blockers());
        if why.is_none() {
            env.pace();
        }
        why
    };
    let free = |p: &Path| env.free_bytes(p);
    match store.run(&RunOpts { gate: &gate, free_bytes: &free, floor: env.floor(), force_check }) {
        Ok(o) => Tick::Ran(o),
        Err(e) => Tick::Failed(e),
    }
}

/// Each Mac's status for the team (its capability report): coarse, so it changes, and syncs, rarely.
pub fn team_summary(data_dir: &Path) -> Value {
    summary(&RankStore::for_data(data_dir))
}

fn summary(store: &RankStore) -> Value {
    let s = store.status();
    let release = s.get("current").and_then(|c| c.get("release")).or_else(|| s.get("release")).cloned().unwrap_or(Value::Null);
    json!({ "state": s["state"], "release": release })
}

// ------------------------------------------------------------------------------------------------ the loop

static CANCEL: AtomicBool = AtomicBool::new(false);
static WAKE: (Mutex<bool>, Condvar) = (Mutex::new(false), Condvar::new());
static SWITCH_STALE: AtomicBool = AtomicBool::new(true);

/// Look now (the switch changed): stops a download within a moment when it was turned off.
pub fn nudge() {
    SWITCH_STALE.store(true, Ordering::SeqCst);
    let (m, c) = &WAKE;
    *m.lock().unwrap_or_else(|e| e.into_inner()) = true;
    c.notify_all();
}

fn sleep_until(t: Instant) {
    let (m, c) = &WAKE;
    let mut woken = m.lock().unwrap_or_else(|e| e.into_inner());
    while !*woken {
        let now = Instant::now();
        if now >= t {
            break;
        }
        woken = c.wait_timeout(woken, t - now).unwrap_or_else(|e| e.into_inner()).0;
    }
    *woken = false;
}

/// The app's readings: the switch from the database (cached 10 s, or until `nudge`), compute.rs's idle monitor, the
/// disk, and the Directory's floor.
struct AppEnv {
    switch: Mutex<(Option<bool>, Option<Instant>)>,
    pacer: crate::bgwork::Pacer,
}

impl Env for AppEnv {
    fn switch_on(&self) -> Option<bool> {
        let mut c = self.switch.lock().unwrap_or_else(|e| e.into_inner());
        let fresh = c.1.is_some_and(|at| at.elapsed() < Duration::from_secs(10));
        if fresh && !SWITCH_STALE.load(Ordering::SeqCst) {
            return c.0;
        }
        SWITCH_STALE.store(false, Ordering::SeqCst);
        let read = crate::query::app_db().ok().and_then(|db| {
            tauri::async_runtime::block_on(async move { crate::query::rows(db.as_ref(), "select value from public.platform_settings where key = $1", vec![json!(SWITCH)]).await.ok() })
        });
        let on = read.map(|rows| crate::query::first(&rows, "value") != json!(false));
        *c = (on.or(c.0), Some(Instant::now()));
        c.0
    }

    fn blockers(&self) -> Vec<String> {
        let reasons = match crate::compute::handle("compute.status", &json!({})) {
            Ok(s) => s.get("reasons").and_then(Value::as_array).map(|a| a.iter().filter_map(|x| x.as_str().map(str::to_string)).collect()).unwrap_or_default(),
            Err(_) => vec!["network_unknown".into()],
        };
        with_mode(reasons, &crate::bgwork::now().0)
    }

    fn pace(&self) {
        // This loop has its own thread: its QoS follows the pace (background while slowed).
        let (_, pace) = crate::bgwork::now();
        crate::bgwork::set_thread_qos(&pace);
        self.pacer.rest(&pace, &|| CANCEL.load(Ordering::SeqCst));
    }

    fn free_bytes(&self, dir: &Path) -> Option<u64> {
        let f = crate::data::util::free_bytes(dir);
        f.is_finite().then_some(f as u64)
    }

    fn floor(&self) -> u64 {
        crate::data::util::free_floor() as u64
    }
}

/// Starts the loop (once PostgreSQL is ready). A failure waits 5 minutes, then longer each time, up to 6 hours.
pub fn start(data_dir: PathBuf) {
    let spawned = std::thread::Builder::new().name("ranks-auto".into()).spawn(move || {
        let store = RankStore::for_data(&data_dir);
        let env = AppEnv { switch: Mutex::new((None, None)), pacer: crate::bgwork::Pacer::new() };
        let mut failures: u32 = 0;
        let mut next = Instant::now() + FIRST;
        loop {
            sleep_until(next);
            CANCEL.store(false, Ordering::SeqCst);
            match tick(&store, &env, false) {
                Tick::Failed(e) => {
                    eprintln!("[ranks] {e}");
                    failures = (failures + 1).min(7);
                    next = Instant::now() + (Duration::from_secs(300) * 2u32.pow(failures - 1)).min(Duration::from_secs(6 * 3600));
                }
                _ => {
                    failures = 0;
                    next = Instant::now() + EVERY;
                }
            }
        }
    });
    if let Err(e) = spawned {
        eprintln!("[ranks] couldn't start: {e}");
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::api::endpoints::ranks::fake::{rank_file, store, url, FakeHttp};
    use std::sync::atomic::AtomicU64;
    use std::sync::Arc;

    struct FakeEnv {
        on: Mutex<Option<bool>>,
        reasons: Mutex<Vec<String>>,
        /// The switch goes off once this many bytes have been served.
        off_after: Option<(Arc<AtomicU64>, u64)>,
    }

    impl Env for FakeEnv {
        fn switch_on(&self) -> Option<bool> {
            if let Some((served, n)) = &self.off_after {
                if served.load(Ordering::SeqCst) >= *n {
                    return Some(false);
                }
            }
            *self.on.lock().unwrap()
        }
        fn blockers(&self) -> Vec<String> {
            self.reasons.lock().unwrap().clone()
        }
        fn free_bytes(&self, _: &Path) -> Option<u64> {
            Some(1 << 40)
        }
        fn floor(&self) -> u64 {
            10_000_000_000
        }
    }

    fn env(on: Option<bool>, reasons: &[&str]) -> FakeEnv {
        FakeEnv { on: Mutex::new(on), reasons: Mutex::new(reasons.iter().map(|r| r.to_string()).collect()), off_after: None }
    }

    #[test]
    fn reasons_read_as_people_would_say_them() {
        let r = |v: &[&str]| why_not(&v.iter().map(|s| s.to_string()).collect::<Vec<_>>());
        assert_eq!(r(&[]), None);
        assert_eq!(r(&["in_use"]).as_deref(), Some("Waits until the Mac is idle"));
        assert_eq!(r(&["on_battery", "settling"]).as_deref(), Some("Waits for power (pauses on battery); Waits until the Mac is idle"));
        assert_eq!(r(&["metered"]).as_deref(), Some("Waits for Wi-Fi or Ethernet (this network is metered or a hotspot)"));
        assert_eq!(r(&["offline", "metered"]).as_deref(), Some("Waits for a network connection"));
        assert_eq!(r(&["something_new"]).as_deref(), Some("Waits until the Mac can do background work"));
    }

    #[test]
    fn the_background_work_setting_replaces_the_idle_rule_but_not_the_network_rules() {
        use crate::bgwork::{Decision, Speed};
        let r = |v: &[&str]| v.iter().map(|s| s.to_string()).collect::<Vec<_>>();
        let slow = Decision { speed: Speed::Slow, code: "in_use", why: "Slowed: you're using the Mac".into() };
        // In use, on battery, hot: slowed, not stopped, so it goes on.
        assert_eq!(why_not(&with_mode(r(&["in_use", "settling", "on_battery", "hot", "low_power"]), &slow)), None);
        // A metered network or a hotspot still waits, whatever the mode.
        let full = Decision { speed: Speed::Full, code: "high", why: "Full speed: high priority".into() };
        assert_eq!(why_not(&with_mode(r(&["in_use", "metered"]), &full)).as_deref(), Some("Waits for Wi-Fi or Ethernet (this network is metered or a hotspot)"));
        assert_eq!(why_not(&with_mode(r(&["offline"]), &full)).as_deref(), Some("Waits for a network connection"));
        // Stopped by the setting: its reason.
        let paused = Decision { speed: Speed::Stopped, code: "paused", why: "Paused by you".into() };
        assert_eq!(why_not(&with_mode(r(&[]), &paused)).as_deref(), Some("Paused by you"));
        // Admin › Devices' pause says so once.
        let device = Decision { speed: Speed::Stopped, code: "device_paused", why: "Paused in Admin › Devices".into() };
        assert_eq!(why_not(&with_mode(r(&["paused", "in_use"]), &device)).as_deref(), Some("Background work is paused for this Mac (Admin › Devices)"));
    }

    #[test]
    fn it_downloads_only_while_the_mac_is_idle_plugged_in_and_unmetered() {
        let http = FakeHttp::new();
        let r = "cc-main-2026-jan-feb-mar";
        http.publish(r, &url(r), rank_file(&["com.acme"], 50));
        let s = store("auto-idle", http.clone());
        let e = env(Some(true), &["on_battery", "metered"]);
        assert_eq!(tick(&s, &e, false), Tick::Ran(Outcome::Waiting("Waits for power (pauses on battery); Waits for Wi-Fi or Ethernet (this network is metered or a hotspot)".into())));
        assert!(http.log().is_empty());
        *e.reasons.lock().unwrap() = vec![];
        assert_eq!(tick(&s, &e, false), Tick::Ran(Outcome::Ready));
        assert_eq!(tick(&s, &e, false), Tick::Ran(Outcome::UpToDate));
        assert_eq!(summary(&s), json!({ "state": "ready", "release": r }));
        // The database can't say yet: nothing happens.
        let unknown = env(None, &[]);
        assert_eq!(tick(&s, &unknown, false), Tick::Unknown);
        let _ = std::fs::remove_dir_all(&s.dir);
    }

    #[test]
    fn switching_off_stops_the_download_and_removes_the_copy() {
        let http = FakeHttp::new();
        let r = "cc-main-2026-jan-feb-mar";
        let body = rank_file(&["com.acme"], 20_000);
        http.publish(r, &url(r), body.clone());
        let s = store("auto-off", http.clone());
        let mut e = env(Some(true), &[]);
        e.off_after = Some((http.served.clone(), body.len() as u64 / 4));
        // Someone turns the switch off a quarter of the way through: the download stops there.
        assert_eq!(tick(&s, &e, false), Tick::Ran(Outcome::Paused("Turned off".into())));
        assert!(http.served.load(Ordering::SeqCst) < body.len() as u64 / 2);
        // The next look removes what's here and says it's off.
        assert_eq!(tick(&s, &e, false), Tick::Off);
        assert_eq!(s.status(), json!({ "state": "off", "updatedAt": s.status()["updatedAt"] }));
        let left: Vec<String> = std::fs::read_dir(&s.dir).unwrap().flatten().map(|d| d.file_name().to_string_lossy().to_string()).filter(|n| !n.starts_with("status-")).collect();
        assert!(left.is_empty(), "nothing of the rank file is left: {left:?}");
        assert_eq!(s.lookup("acme.com"), None);
        // On again: it downloads from the start on the next idle look.
        let on = env(Some(true), &[]);
        assert_eq!(tick(&s, &on, false), Tick::Ran(Outcome::Ready));
        assert_eq!(s.lookup("acme.com").unwrap()["rank"], json!(1));
        let _ = std::fs::remove_dir_all(&s.dir);
    }
}
