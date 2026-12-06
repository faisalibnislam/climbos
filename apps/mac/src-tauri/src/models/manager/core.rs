//! The model manager itself (src/engine/models/manager.ts): its state, the background loop, and every action.
//!
//! - Catalogue: every model with its active pinned version (the manifest's, or a newer one this Mac switched to).
//! - Updates: at most daily (and "Check now"), Hugging Face is asked for each pinned repository's newest commit and
//!   the watched families' new models (`UpdateChecker`). A candidate downloads to models/staging/, is checked against
//!   its SHA-256, and runs the same per-feature gate on this Mac (`GateRunner`). Only when it did at least as well as
//!   the current one does it switch, automatically when the team's auto-update is on. The previous version stays for
//!   one-click rollback until the new one ran cleanly for 7 days; three local errors in that time put it back.
//! - Every switch: the audit log and a notification to Owners and Admins (bell and Mac).
//! - Pins with a SHA-256 for every file are mandatory.
//!
//! State lives in climbos_local.settings ("model_manager", this Mac only), as the same JSON the engine kept.

use std::collections::{BTreeMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde::Serialize;
use serde_json::{json, Value};

use crate::models::catalog::{catalog, is_sha256, model_file_url, short_version, tier_rank, tier_words, version_key, GateResults, ModelEntry, ModelResult};
use crate::query::{first, rows, BoxFut, Db};

use super::background_gate::{background_wait, BACKGROUND_AFTER_LAUNCH_MS};
use super::decide::{auto_rollback_due, check_override, gb, merge_gate, pick_for, plan_switch, retention_over};
use super::downloads::{stop_reason, DownloadError, DownloadFile, Priority};
use super::families::memory_for;
use super::iso;
use super::service::Service;
use super::types::*;

pub const MANAGER_KEY: &str = "model_manager";
/// At most one automatic check a day.
pub const CHECK_EVERY_MS: i64 = 24 * 3_600_000;
const TICK: Duration = Duration::from_secs(10 * 60);
/// After people's downloads finish, background work is looked at again this soon.
const RESUME_AFTER: Duration = Duration::from_secs(2);
/// A trial download that broke off is tried again this many times, then it waits for Retry or Remove.
const MAX_TRIAL_RETRIES: u32 = 3;
/// A recommended model whose download failed is tried again on its own after a day.
const AUTO_RETRY_MS: i64 = 86_400_000;

/// 1st, 2nd, 3rd, 4th… for a place in line.
pub fn ordinal(n: u64) -> String {
    let suffix = if (11..=13).contains(&(n % 100)) {
        "th"
    } else {
        match n % 10 {
            1 => "st",
            2 => "nd",
            3 => "rd",
            _ => "th",
        }
    };
    format!("{n}{suffix}")
}

/// `Date.now().toString(36)`.
pub fn base36(mut n: u64) -> String {
    const D: &[u8] = b"0123456789abcdefghijklmnopqrstuvwxyz";
    if n == 0 {
        return "0".into();
    }
    let mut out = vec![];
    while n > 0 {
        out.push(D[(n % 36) as usize]);
        n /= 36;
    }
    out.reverse();
    String::from_utf8(out).unwrap()
}

/// What the manager is doing now, for the page's progress bar.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Work {
    /// check, download, verify, gate, switch.
    pub kind: &'static str,
    pub name: String,
    pub label: String,
    pub done: u64,
    pub total: u64,
    pub started_at: i64,
    pub what: String,
    pub slow: Option<String>,
}

/// The update check's answer (packages/plan/src/ai/manager/updates.ts UpdateCheck).
#[derive(Clone, Debug, Default)]
pub struct UpdateCheck {
    pub candidates: Vec<Candidate>,
    pub unchanged: Vec<String>,
    pub errors: Vec<String>,
    pub requests: u64,
}

/// A catalogue model as the update check sees it: its kind, size facts and active pin.
#[derive(Clone, Debug)]
pub struct CheckModel {
    pub name: String,
    pub label: String,
    pub kind: String,
    pub licence: String,
    pub params: f64,
    pub active_params: f64,
    pub min_tier: String,
    pub pin: Pin,
}

/// Asks Hugging Face for new versions and models (updates.rs).
pub trait UpdateChecker: Send + Sync {
    fn check<'a>(&'a self, models: Vec<CheckModel>, known: &'a BTreeMap<String, Candidate>, now: &'a str) -> BoxFut<'a, UpdateCheck>;
}

/// What a quality check runs on: a model file and its facts; the features to check (None: every one with cases).
/// The gate's progress: done, total, what it is doing, and why it is slow.
pub type GateProgress = Arc<dyn Fn(u64, u64, &str, Option<&str>) + Send + Sync>;

pub struct GateRunInput {
    pub name: String,
    pub tier: String,
    pub bytes: u64,
    pub params: f64,
    pub active_params: f64,
    pub gguf: PathBuf,
    pub features: Option<Vec<String>>,
    pub progress: GateProgress,
    pub stopped: Arc<dyn Fn() -> bool + Send + Sync>,
    /// Why the run has to wait before its next example (background work stopped, or on battery for one asked for), or
    /// None when it may go on.
    pub ready: Arc<dyn Fn() -> Option<String> + Send + Sync>,
    /// A candidate's own check (not "Re-run quality gate"): its examples go at the Background work pace (bgwork.rs).
    pub background: bool,
}

pub enum GateError {
    /// Stopped (the app is closing): it runs again next time.
    Stopped,
    Failed(String),
}

/// Runs the AI features' quality gate on a language model (the features' own code and labelled cases: gate/).
pub trait GateRunner: Send + Sync {
    /// The features this Mac can gate (every AI feature with labelled cases).
    fn gated(&self) -> BoxFut<'_, Vec<String>>;
    fn run(&self, input: GateRunInput) -> BoxFut<'_, Result<BTreeMap<String, ModelResult>, GateError>>;
}

pub type Notify = Arc<dyn Fn(&str, &str, &str) + Send + Sync>;

pub struct Deps {
    pub service: Arc<Service>,
    pub db: Db,
    pub device_id: Arc<dyn Fn() -> Option<String> + Send + Sync>,
    /// A notification on this Mac (title, body, link).
    pub notify: Option<Notify>,
    pub log: Arc<dyn Fn(&str) + Send + Sync>,
    pub now: Arc<dyn Fn() -> i64 + Send + Sync>,
    /// When climbOS opened: background downloads wait the first minutes after it.
    pub launched_at: i64,
    pub updates: Option<Arc<dyn UpdateChecker>>,
    pub gate: Option<Arc<dyn GateRunner>>,
}

/// This Mac's recommended models under a mode: each feature's pick (or an Admin's override), the tier's enrichment
/// models, voice once in use.
#[derive(Clone, Debug, Default)]
pub struct Recommended {
    pub names: Vec<String>,
    pub features: BTreeMap<String, Vec<String>>,
    pub extra: BTreeMap<String, Vec<String>>,
    pub local: Vec<String>,
}

pub struct Manager {
    pub d: Deps,
    me: std::sync::Weak<Manager>,
    pub(super) state: Mutex<ManagerState>,
    pub(super) work: Mutex<Option<Work>>,
    ticking: AtomicBool,
    pub(super) stopping: AtomicBool,
    checking: AtomicBool,
    dirty: AtomicBool,
    published: Mutex<Option<String>>,
    /// Why the automatic download of the recommended models waits now, or None.
    pub(super) auto_why: Mutex<Option<String>>,
}

fn err_text(e: impl std::fmt::Display) -> String {
    e.to_string()
}

/// What the tier's enrichment models do, by kind.
fn enrich_power(kind: &str) -> Option<&'static str> {
    Some(match kind {
        "embed" => "Search by meaning, similar companies, titles and industries.",
        "entities" => "Finds people and job titles on company websites.",
        "llm" => "Reads company websites for people, summaries and labels.",
        "speech" => "Turns your voice into text in the assistant; your voice never leaves this Mac.",
        _ => return None,
    })
}

/// The catalogue: the manifest with each model's active pin, plus the new models this Mac switched to.
pub fn apply_catalog(base: &[ModelEntry], state: &ManagerState) -> Vec<ModelEntry> {
    let mut out: Vec<ModelEntry> = base
        .iter()
        .map(|m| match state.active.get(&m.name).filter(|p| !p.files.is_empty()) {
            None => m.clone(),
            Some(pin) => ModelEntry { files: pin.files.clone(), source: format!("https://huggingface.co/{}/tree/{}", pin.files[0].hf.repo, pin.revision), ..m.clone() },
        })
        .collect();
    for x in state.extras.values() {
        if !out.iter().any(|m| m.name == x.name) {
            out.push(x.clone());
        }
    }
    out
}

/// A new model's catalogue entry once switched in (updates.ts catalogEntry).
pub fn catalog_entry(c: &Candidate) -> ModelEntry {
    let licence = match c.licence.as_str() {
        "mit" => "MIT".to_string(),
        "apache-2.0" => "Apache-2.0".to_string(),
        other => other.to_string(),
    };
    ModelEntry {
        name: c.name.clone(),
        label: c.label.clone(),
        purpose: format!("New {} model ({}), switched in after passing its gate on this Mac.", c.family, c.repo),
        kind: c.role.clone(),
        licence,
        source: format!("https://huggingface.co/{}/tree/{}", c.repo, c.pin.revision),
        files: c.pin.files.clone(),
        min_tier: c.min_tier.clone(),
        default_for: vec![],
        params: c.params,
        active_params: c.active_params,
        memory: memory_for(&c.role, c.bytes),
    }
}

impl Manager {
    pub fn new(d: Deps) -> Arc<Manager> {
        Arc::new_cyclic(|me| Manager {
            d,
            me: me.clone(),
            state: Mutex::new(ManagerState::default()),
            work: Mutex::new(None),
            ticking: AtomicBool::new(false),
            stopping: AtomicBool::new(false),
            checking: AtomicBool::new(false),
            dirty: AtomicBool::new(false),
            published: Mutex::new(None),
            auto_why: Mutex::new(None),
        })
    }

    pub(super) fn now(&self) -> i64 {
        (self.d.now)()
    }

    pub(super) fn now_iso(&self) -> String {
        iso::format(self.now())
    }

    fn log(&self, m: &str) {
        (self.d.log)(m)
    }

    pub(super) fn st(&self) -> std::sync::MutexGuard<'_, ManagerState> {
        self.state.lock().unwrap_or_else(|p| p.into_inner())
    }

    pub(super) fn mark_dirty(&self) {
        self.dirty.store(true, Ordering::Relaxed);
    }

    pub fn work(&self) -> Option<Work> {
        self.work.lock().unwrap().clone()
    }

    fn set_work(&self, w: Option<Work>) {
        *self.work.lock().unwrap() = w;
    }

    // ------------------------------------------------------------------ state

    pub async fn load(&self) {
        let v = rows(self.d.db.as_ref(), "select value from climbos_local.settings where key = $1", vec![json!(MANAGER_KEY)]).await.map(|r| first(&r, "value")).unwrap_or(Value::Null);
        *self.st() = parse_state(&v);
        self.refresh_entries();
    }

    /// A copy of the state (tests and diagnostics).
    pub fn snapshot(&self) -> ManagerState {
        self.st().clone()
    }

    pub async fn save(&self) {
        self.dirty.store(false, Ordering::Relaxed);
        self.refresh_entries();
        let text = serde_json::to_string(&*self.st()).unwrap();
        if let Err(e) = rows(self.d.db.as_ref(), "insert into climbos_local.settings (key, value) values ($1, $2) on conflict (key) do update set value = excluded.value", vec![json!(MANAGER_KEY), json!(text)]).await {
            self.log(&format!("model manager state not saved: {}", e.message));
        }
    }

    pub(crate) async fn save_if_dirty(&self) {
        if self.dirty.load(Ordering::Relaxed) {
            self.save().await;
        }
    }

    /// Tells the service the catalogue (the manifest with active pins and switched-in models).
    fn refresh_entries(&self) {
        let entries = self.entries();
        self.d.service.set_entries(entries);
    }

    // ------------------------------------------------------------------ the catalogue

    pub fn entries(&self) -> Vec<ModelEntry> {
        apply_catalog(&catalog().models, &self.st())
    }

    /// Each model's active version (versionKey).
    pub fn active_versions(&self) -> BTreeMap<String, String> {
        self.entries().into_iter().map(|m| (m.name.clone(), version_key(&m.name, m.revision()))).collect()
    }

    /// The gate in force on this Mac: `base` with this Mac's measurements and switches.
    pub fn gate(&self, base: &GateResults) -> GateResults {
        let active = self.active_versions();
        merge_gate(base, &self.st(), &active)
    }

    pub fn note_used(&self, name: &str) {
        let at = self.now_iso();
        self.st().last_used.insert(name.into(), at);
        self.mark_dirty();
    }

    pub fn note_error(&self, name: &str, error: &str) {
        // Not the model's fault: memory, a missing pin, a stopped request.
        let lower = error.to_lowercase();
        if ["not enough free memory", "no recorded checksum", "stopped", "timed out"].iter().any(|x| lower.contains(x)) {
            return;
        }
        let at = self.now_iso();
        if let Some(rb) = self.st().rollbacks.get_mut(name) {
            rb.errors += 1;
            rb.last_error_at = Some(at);
            self.mark_dirty();
        }
    }

    /// Why a model's files can't be removed right now (being checked or switched), or None.
    pub fn busy(&self, name: &str) -> Option<String> {
        self.work().filter(|w| w.name == name).map(|w| format!("{} is busy ({}); remove it when that's done.", w.label, w.what.to_lowercase()))
    }

    // ------------------------------------------------------------------ the loop

    /// Starts the background work: after the first minutes, files downloaded before checksums were recorded are
    /// adopted; then every 10 minutes, and soon after people's downloads finish.
    pub fn start(self: &Arc<Self>) {
        let me = Arc::clone(self);
        self.d.service.downloads.on_idle(Arc::new(move || {
            if me.stopping.load(Ordering::Relaxed) {
                return;
            }
            let me = Arc::clone(&me);
            tauri::async_runtime::spawn(async move {
                tokio::time::sleep(RESUME_AFTER).await;
                me.tick().await;
            });
        }));
        let wait = (self.d.launched_at + BACKGROUND_AFTER_LAUNCH_MS - self.now()).max(0) as u64;
        let me = Arc::clone(self);
        tauri::async_runtime::spawn(async move {
            tokio::time::sleep(Duration::from_millis(wait)).await;
            me.adopt().await;
            me.tick().await;
        });
        let me = Arc::clone(self);
        tauri::async_runtime::spawn(async move {
            let mut every = tokio::time::interval(TICK);
            loop {
                every.tick().await;
                if me.stopping.load(Ordering::Relaxed) {
                    return;
                }
                me.tick().await;
            }
        });
    }

    pub async fn stop(&self) {
        self.stopping.store(true, Ordering::Relaxed);
        self.save_if_dirty().await;
    }

    /// Files downloaded before checksums were recorded: each is hashed once and pinned when it matches.
    pub async fn adopt(&self) {
        for m in self.entries() {
            if self.stopping.load(Ordering::Relaxed) {
                return;
            }
            if !self.d.service.present(&m) || self.d.service.installed(&m) {
                continue;
            }
            if let Err(e) = self.recheck(&m.name, "auto").await {
                self.log(&format!("checking {} failed: {e}", m.name));
            }
        }
    }

    pub async fn tick(&self) {
        if self.stopping.load(Ordering::Relaxed) || self.ticking.swap(true, Ordering::SeqCst) {
            return;
        }
        self.housekeeping().await;
        let policy = self.d.service.policy().await;
        let last = self.st().last_check.as_ref().and_then(|c| iso::parse(&c.at)).unwrap_or(0);
        if policy.auto_update && self.now() - last >= CHECK_EVERY_MS {
            if let Err(e) = self.check("auto").await {
                self.log(&format!("model manager: {e}"));
            }
        }
        self.advance().await;
        self.publish_report().await;
        self.ticking.store(false, Ordering::SeqCst);
        self.save_if_dirty().await;
    }

    /// Rollbacks due (errors after a switch) and previous versions kept long enough.
    pub async fn housekeeping(&self) {
        let now = self.now();
        let rbs: Vec<Rollback> = self.st().rollbacks.values().cloned().collect();
        for rb in rbs {
            if auto_rollback_due(&rb, now) {
                let _ = self.rollback(&rb.model, "auto", &format!("{} errors with the new version since the switch", rb.errors)).await;
                continue;
            }
            if retention_over(&rb, now) {
                // Ran cleanly for 7 days: the previous version's files go.
                if let Some(prev) = &rb.previous {
                    let keep = self.entries().into_iter().find(|m| m.name == rb.model);
                    self.delete_version(prev, keep.as_ref());
                }
                self.st().rollbacks.remove(&rb.model);
                self.mark_dirty();
            }
        }
    }

    // ------------------------------------------------------------------ updates

    /// Asks Hugging Face for new versions and models. Ok(found, errors).
    pub async fn check(&self, by: &str) -> Result<(u64, Vec<String>), String> {
        let Some(updates) = self.d.updates.clone() else { return Err("Update checks aren't available in this build.".into()) };
        if self.checking.swap(true, Ordering::SeqCst) {
            return Err("An update check is already running.".into());
        }
        // Shown only when nothing else is (a download or a quality check keeps its own bar).
        let mine = Work { kind: "check", name: String::new(), label: "Update check".into(), done: 0, total: 1, started_at: iso::now_ms(), what: "Asking Hugging Face for new versions and models".into(), slow: None };
        let shown = {
            let mut w = self.work.lock().unwrap();
            if w.is_none() {
                *w = Some(mine.clone());
                true
            } else {
                false
            }
        };
        let models: Vec<CheckModel> = {
            // The catalogue first: entries() takes the state lock itself, and the lock isn't re-entrant.
            let entries = self.entries();
            let st = self.st();
            entries
                .into_iter()
                .map(|m| CheckModel { pin: st.active.get(&m.name).cloned().unwrap_or_else(|| Pin::of(&m)), name: m.name, label: m.label, kind: m.kind, licence: m.licence, params: m.params, active_params: m.active_params, min_tier: m.min_tier })
                .collect()
        };
        let known = self.st().candidates.clone();
        let now = self.now_iso();
        let r = updates.check(models, &known, &now).await;
        let tier = self.d.service.tier();
        let mut found = 0u64;
        {
            let mut st = self.st();
            for mut c in r.candidates {
                if st.candidates.contains_key(&c.key) {
                    continue;
                }
                // An older candidate of the same model and kind is superseded by the newer commit.
                st.candidates.retain(|_, old| !(old.name == c.name && old.kind == c.kind && (old.status == "found" || old.status == "held")));
                if c.status == "found" {
                    if let Some(removed) = st.removed.get(&c.name) {
                        c.status = "held".into();
                        c.why = format!("Removed on this Mac by {}; it isn't downloaded again until someone does", removed.by);
                    }
                }
                if c.status == "found" && tier_rank(&c.min_tier) > tier_rank(&tier) {
                    c.status = "held".into();
                    c.why = format!("Needs a Mac with {} or more; this one is {}", tier_words(&c.min_tier), tier_words(&tier));
                }
                st.candidates.insert(c.key.clone(), c);
                found += 1;
            }
            st.last_check = Some(LastCheck { at: now, ok: r.errors.is_empty(), error: r.errors.first().cloned(), found });
        }
        let errs = if r.errors.is_empty() { String::new() } else { format!(", {} errors", r.errors.len()) };
        self.log(&format!("update check ({by}): {found} new, {} unchanged, {} requests{errs}", r.unchanged.len(), r.requests));
        self.mark_dirty();
        self.checking.store(false, Ordering::SeqCst);
        if shown {
            let mut w = self.work.lock().unwrap();
            if w.as_ref() == Some(&mine) {
                *w = None;
            }
        }
        self.save_if_dirty().await;
        Ok((found, r.errors))
    }

    /// Why a background download has to wait now (battery, metered network, the Mac's own pause), or None.
    pub async fn download_wait(&self, policy: &TeamModelPolicy) -> Option<String> {
        if let Some(p) = self.d.service.paused_because() {
            return Some(p);
        }
        let s = self.d.service.read_status(5_000);
        if policy.pause_on_battery && s.as_ref().is_some_and(|s| s.on_battery) {
            return Some("Waits for power (downloads pause on battery)".into());
        }
        let reading = self.d.service.machine.reading();
        // Background work only: never in the first minutes after launch, then at this Mac's Background work setting. A
        // download can't be slowed, so it needs more than "slow" (it waits while the Mac is in use under "Keep my Mac
        // fast").
        if let Some(g) = background_wait(self.d.launched_at, self.now(), Some(&crate::bgwork::now().0), crate::bgwork::Speed::Moderate) {
            return Some(g);
        }
        if policy.pause_on_metered {
            let n = reading.as_ref().and_then(|r| r.get("network"));
            let flag = |k: &str| n.and_then(|n| n.get(k)).and_then(Value::as_bool).unwrap_or(false);
            if flag("expensive") || flag("constrained") {
                return Some("Waits for a network that isn't metered".into());
            }
        }
        None
    }

    /// The largest model a feature runs on here now, and whether a feature has no local model.
    async fn in_use_here(&self) -> (u64, bool) {
        let tier = self.d.service.tier();
        let mode = self.d.service.mode().await;
        let gate = self.gate(&catalog().local_ai_gate);
        let (mut largest, mut some_cloud) = (0u64, false);
        for f in catalog().local_feature_names() {
            match pick_for(&gate, f, &tier, &mode) {
                None => some_cloud = true,
                Some(p) => {
                    if self.d.service.entry(&p.name).is_some_and(|m| self.d.service.installed(&m)) {
                        largest = largest.max(p.r.bytes);
                    }
                }
            }
        }
        (largest, some_cloud)
    }

    /// One step for one candidate: download to staging, then the gate, then the switch.
    pub async fn advance(&self) {
        if self.stopping.load(Ordering::Relaxed) {
            return;
        }
        let policy = self.d.service.policy().await;
        let passed = self.st().candidates.values().find(|c| c.status == "passed" && !c.needs_approval.unwrap_or(false)).map(|c| c.key.clone());
        if let (Some(key), true) = (passed, policy.auto_update) {
            if let Err(e) = self.switch_to(&key, "auto").await {
                self.log(&format!("switch failed: {e}"));
            }
            return;
        }
        // This Mac's recommended models come first (local AI first), then update candidates.
        if policy.auto_download {
            if self.auto_download(&policy).await {
                return;
            }
        } else {
            *self.auto_why.lock().unwrap() = None;
        }
        // One trial at a time: the one already under way, else the smallest; never a model someone removed here.
        let next = {
            let st = self.st();
            let mut v: Vec<&Candidate> = st.candidates.values().filter(|c| matches!(c.status.as_str(), "found" | "downloading" | "checking" | "gating") && !st.removed.contains_key(&c.name)).collect();
            v.sort_by_key(|c| (u8::from(c.status == "found"), c.bytes));
            v.first().map(|c| (*c).clone())
        };
        let Some(next) = next else { return };
        let tier = self.d.service.tier();
        if !catalog().gated_roles.contains(&next.role) {
            return self.hold(&next.key, "No quality check runs on a Mac for this kind of model yet");
        }
        if tier_rank(&next.min_tier) > tier_rank(&tier) {
            return self.hold(&next.key, &format!("Needs a Mac with {} or more", tier_words(&next.min_tier)));
        }
        if next.kind == "update" {
            let cur = self.d.service.entry(&next.name);
            if !cur.as_ref().is_some_and(|m| self.d.service.installed(m)) {
                let label = cur.map_or(next.name.clone(), |m| m.label);
                self.with_candidate(&next.key, |c| c.why = format!("Checked once {label} is downloaded on this Mac"));
                return;
            }
        } else {
            let (largest, some_cloud) = self.in_use_here().await;
            if !some_cloud && next.bytes > largest {
                return self.hold(&next.key, &format!("Bigger than every model in use here ({}), and every feature already runs locally", gb(largest)));
            }
        }
        if let Some(wait) = self.download_wait(&policy).await {
            self.with_candidate(&next.key, |c| c.why = wait);
            return;
        }
        // Background downloads start only when no download runs or waits (people's requests go first).
        if self.d.service.downloads.busy() {
            return;
        }
        self.stage(&next.key, Priority::Background).await;
        if self.st().candidates.get(&next.key).is_some_and(|c| c.status == "checking") {
            self.gate_candidate(&next.key).await;
        }
    }

    pub(super) fn with_candidate(&self, key: &str, f: impl FnOnce(&mut Candidate)) {
        if let Some(c) = self.st().candidates.get_mut(key) {
            f(c);
        }
        self.mark_dirty();
    }

    /// The recommended models for this Mac now (the team's mode, overrides, this Mac's tier).
    pub async fn recommended(&self) -> (Recommended, String, String) {
        let tier = self.d.service.read_status(30_000).map_or_else(|| "8gb".to_string(), |s| s.tier);
        let mode = self.d.service.mode().await;
        let policy = self.d.service.policy().await;
        (self.recommended_for(&tier, &mode, &policy), tier, mode)
    }

    pub fn recommended_for(&self, tier: &str, mode: &str, policy: &TeamModelPolicy) -> Recommended {
        let entries = self.entries();
        let by_name = |n: &str| entries.iter().find(|m| m.name == n);
        let fits = |n: &str| by_name(n).is_some_and(|m| tier_rank(&m.min_tier) <= tier_rank(tier));
        let ai_gate = self.gate(&catalog().local_ai_gate);
        let job_gate = self.gate(&catalog().model_job_gate);
        let mut r = Recommended::default();
        for f in catalog().all_features() {
            let gate = if catalog().is_job_feature(f) { &job_gate } else { &ai_gate };
            let pick = match policy.overrides.get(f).filter(|o| fits(o)) {
                Some(o) => Some(o.clone()),
                None => pick_for(gate, f, tier, mode).map(|p| p.name),
            };
            let Some(pick) = pick.filter(|p| by_name(p).is_some()) else { continue };
            r.local.push(f.to_string());
            r.features.entry(pick).or_default().push(f.to_string());
        }
        for m in self.d.service.for_tier_entries(tier) {
            let power = enrich_power(&m.kind).map_or(m.purpose.clone(), str::to_string);
            r.extra.entry(m.name.clone()).or_default().push(power);
        }
        // Voice once it is used or about to be (downloaded, downloading or waiting to).
        let speech = &catalog().speech_model;
        if let Some(s) = by_name(speech) {
            if self.d.service.present(s) || self.d.service.downloads.downloads().iter().any(|d| &d.name == speech) {
                r.extra.insert(speech.clone(), vec![enrich_power("speech").unwrap().to_string()]);
            }
        }
        r.names = entries.iter().map(|m| m.name.clone()).filter(|n| r.features.contains_key(n) || r.extra.contains_key(n)).collect();
        r
    }

    /// The recommended models not downloaded yet, smallest enrichment models first.
    async fn missing_recommended(&self) -> Vec<ModelEntry> {
        let (rec, _, _) = self.recommended().await;
        let mut v: Vec<ModelEntry> = rec.names.iter().filter_map(|n| self.d.service.entry(n)).filter(|m| !self.d.service.present(m)).collect();
        v.sort_by_key(|m| (u8::from(m.kind == "llm"), m.bytes()));
        v
    }

    /// One recommended model this Mac lacks, downloaded as background work. True when it downloaded or has to wait,
    /// so update candidates wait their turn.
    async fn auto_download(&self, policy: &TeamModelPolicy) -> bool {
        let now = self.now();
        let missing: Vec<ModelEntry> = {
            let all = self.missing_recommended().await;
            let st = self.st();
            all.into_iter()
                .filter(|m| m.name != catalog().speech_model && !st.removed.contains_key(&m.name) && !st.failures.get(&m.name).is_some_and(|f| now - iso::parse(&f.at).unwrap_or(0) < AUTO_RETRY_MS))
                .collect()
        };
        let Some(m) = missing.into_iter().next() else {
            *self.auto_why.lock().unwrap() = None;
            return false;
        };
        if let Some(wait) = self.download_wait(policy).await {
            *self.auto_why.lock().unwrap() = Some(wait);
            return true;
        }
        if self.d.service.downloads.busy() {
            return true;
        }
        *self.auto_why.lock().unwrap() = None;
        self.log(&format!("downloading {}, recommended for this Mac", m.name));
        let outcome = match self.d.service.install(&m.name, Priority::Background) {
            Ok(rx) => rx.await.unwrap_or(Err(DownloadError::Stopped)),
            Err(e) => Err(e),
        };
        if let Err(e) = outcome {
            let msg = e.to_string();
            if matches!(e, DownloadError::Paused { .. } | DownloadError::Stopped) || msg.contains("keeps at least") {
                *self.auto_why.lock().unwrap() = Some(msg);
            } else {
                let at = self.now_iso();
                self.st().failures.insert(m.name.clone(), Failure { at, what: format!("Download failed: {msg}") });
                self.mark_dirty();
            }
        }
        true
    }

    /// "Download recommended": every recommended model not here yet, as someone's request, in line.
    pub async fn download_recommended(&self, by: &str) -> (Vec<String>, u64, Vec<Value>) {
        let mut queued = vec![];
        let mut skipped = vec![];
        let mut bytes = 0;
        for m in self.missing_recommended().await {
            match self.d.service.install(&m.name, Priority::Person) {
                Ok(_) => {
                    queued.push(m.label.clone());
                    bytes += m.bytes();
                    let mut st = self.st();
                    st.failures.remove(&m.name);
                    st.removed.remove(&m.name);
                }
                Err(e) => skipped.push(json!({ "label": m.label, "why": e.to_string() })),
            }
        }
        if !queued.is_empty() {
            self.mark_dirty();
            let detail = json!({ "models": queued, "bytes": bytes, "by": by }).to_string();
            let _ = rows(self.d.db.as_ref(), "select public.write_platform_audit(null, $1, 'setting', $2, $3::jsonb)", vec![json!("local_ai.download_recommended"), json!(catalog().model_policy_setting), json!(detail)]).await;
        }
        (queued, bytes, skipped)
    }

    fn hold(&self, key: &str, why: &str) {
        let at = self.now_iso();
        self.with_candidate(key, |c| {
            c.status = "held".into();
            c.why = why.into();
            c.updated_at = at;
        });
    }

    fn fail(&self, key: &str, why: &str) {
        let at = self.now_iso();
        let c = {
            let mut st = self.st();
            let Some(c) = st.candidates.get_mut(key) else { return };
            c.status = "failed".into();
            c.why = why.into();
            c.updated_at = at.clone();
            let c = c.clone();
            st.failures.insert(c.name.clone(), Failure { at, what: why.into() });
            c
        };
        self.delete_staged(&c);
        self.mark_dirty();
    }

    /// Where a candidate's file waits until it switches: models/staging/<name>/<sha256>/<file>.
    pub fn staged_path(&self, name: &str, f: &PinFile) -> PathBuf {
        self.d.service.data_dir.join("models").join("staging").join(name).join(&f.sha256).join(&f.path)
    }

    /// Where a version's file lives once it is in use: models/<name>/<sha256>/<file>.
    pub fn live_path(&self, name: &str, f: &PinFile) -> PathBuf {
        self.d.service.data_dir.join("models").join(name).join(&f.sha256).join(&f.path)
    }

    fn pinned(p: &Path) -> bool {
        PathBuf::from(format!("{}.sha256", p.display())).exists()
    }

    /// Downloads a candidate to staging (each file checked against its SHA-256, which is recorded).
    pub async fn stage(&self, key: &str, priority: Priority) {
        let Some(c) = self.st().candidates.get(key).cloned() else { return };
        if c.pin.files.iter().any(|f| !is_sha256(&f.sha256)) {
            return self.fail(key, "A file has no SHA-256 recorded, so it is never downloaded");
        }
        let files: Vec<DownloadFile> = c
            .pin
            .files
            .iter()
            .map(|f| {
                let live = self.live_path(&c.name, f);
                // A file already in use (the same checksum) isn't downloaded twice.
                let dest = if Self::pinned(&live) { live } else { self.staged_path(&c.name, f) };
                DownloadFile { url: model_file_url(&self.d.service.base_url, &c.name, f), sha256: f.sha256.clone(), size: f.size, dest }
            })
            .collect();
        let at = self.now_iso();
        self.with_candidate(key, |x| {
            x.status = "downloading".into();
            x.why = format!("Downloading {} to staging", gb(c.bytes));
            x.updated_at = at;
        });
        self.save().await;
        self.set_work(Some(Work { kind: "download", name: c.name.clone(), label: c.label.clone(), done: 0, total: c.bytes, started_at: iso::now_ms(), what: format!("Downloading {} to staging", c.label), slow: None }));
        let outcome = match self.d.service.downloads.download(&c.name, &c.label, files, true, priority) {
            Ok(rx) => rx.await.unwrap_or(Err(DownloadError::Stopped)),
            Err(e) => Err(e),
        };
        let at = self.now_iso();
        match outcome {
            Ok(()) => self.with_candidate(key, |x| {
                x.status = "checking".into();
                x.why = "Downloaded and its checksum matched; its quality check comes next".into();
                x.retries = Some(0);
                x.updated_at = at;
            }),
            Err(e) => {
                let msg = e.to_string();
                let reason = stop_reason(&msg);
                match e {
                    // Stepped aside for someone's download: the partial file stays and it resumes later.
                    DownloadError::Paused { .. } => self.with_candidate(key, |x| {
                        x.status = "found".into();
                        x.why = msg;
                        x.updated_at = at;
                    }),
                    // Someone pressed Stop: it waits for Retry or Remove.
                    DownloadError::Stopped => self.with_candidate(key, |x| {
                        x.status = "stopped".into();
                        x.why = "Download stopped by an Owner or Admin".into();
                        x.updated_at = at;
                    }),
                    _ if msg.contains("keeps at least") => {
                        let detail = msg.find(": ").map_or(reason.clone(), |i| msg[i + 2..].trim_end_matches('.').to_string());
                        self.with_candidate(key, |x| {
                            x.status = "found".into();
                            x.why = format!("Waits for disk space: {detail}");
                            x.updated_at = at;
                        })
                    }
                    _ if reason == "the connection dropped" => self.with_candidate(key, |x| {
                        let n = x.retries.unwrap_or(0) + 1;
                        x.retries = Some(n);
                        x.status = if n < MAX_TRIAL_RETRIES { "found" } else { "stopped" }.into();
                        x.why = if n < MAX_TRIAL_RETRIES { "Download stopped: the connection dropped. It tries again on its own" } else { "Download stopped: the connection dropped" }.into();
                        x.updated_at = at;
                    }),
                    _ => self.fail(key, &format!("Download stopped: {reason}")),
                }
            }
        }
        self.set_work(None);
        self.mark_dirty();
    }

    /// Runs the per-feature gate on this Mac for a staged candidate, then decides (planSwitch).
    pub async fn gate_candidate(&self, key: &str) {
        let Some(c) = self.st().candidates.get(key).cloned() else { return };
        let Some(file) = c.pin.files.iter().find(|f| f.path == "model.gguf").cloned() else { return self.fail(key, "No language-model file to check") };
        let Some(runner) = self.d.gate.clone() else {
            // The gate runs the AI features' own code, which isn't connected in this build: it waits, staged.
            self.with_candidate(key, |x| x.why = "Its quality check runs once the app's AI features are ready".into());
            return;
        };
        let live = self.live_path(&c.name, &file);
        let gguf = if Self::pinned(&live) { live } else { self.staged_path(&c.name, &file) };
        self.with_candidate(key, |x| {
            x.status = "gating".into();
            x.why = "Its quality check is running on this Mac".into();
        });
        self.save().await;
        let tier = self.d.service.tier();
        let mode = self.d.service.mode().await;
        let gated = runner.gated().await;
        self.set_work(Some(Work { kind: "gate", name: c.name.clone(), label: c.label.clone(), done: 0, total: 1, started_at: iso::now_ms(), what: format!("Quality check for {}", c.label), slow: None }));
        let features = (c.kind == "update").then(|| self.gate(&catalog().local_ai_gate).features.iter().filter(|(_, g)| g.models.contains_key(&c.name)).map(|(f, _)| f.clone()).collect());
        let input = self.gate_input(&c.name, &c.min_tier, c.bytes, c.params, c.active_params, gguf, features, true);
        let out = runner.run(input).await;
        match out {
            Ok(results) => {
                // Both gates in force: the AI features' and the model features' (a version update must keep those too).
                let mut gate = self.gate(&catalog().local_ai_gate);
                let job = self.gate(&catalog().model_job_gate);
                for (f, g) in job.features {
                    gate.features.entry(f).or_insert(g);
                }
                let plan = plan_switch(&c, &results, &gate, &tier, &mode, &gated);
                if plan.ok {
                    let needs = c.kind == "new_model" && !self.family_in_use(&c.family);
                    let why = if needs { format!("Ready to switch: {}. {} is a new family on this Mac, so an Owner or Admin decides", plan.why, c.family) } else { plan.why.clone() };
                    self.with_candidate(key, |x| {
                        x.plan = Some(plan.changes.clone());
                        x.gate = Some(plan.results.clone());
                        x.status = "passed".into();
                        x.needs_approval = Some(needs);
                        x.why = why;
                    });
                    let ready = if needs { self.st().candidates.get(key).cloned() } else { None };
                    if let Some(c) = ready {
                        self.tell_ready(&c).await;
                    }
                } else {
                    self.with_candidate(key, |x| {
                        x.plan = Some(plan.changes.clone());
                        x.gate = Some(plan.results.clone());
                    });
                    self.fail(key, &plan.why);
                }
            }
            Err(GateError::Stopped) => self.with_candidate(key, |x| {
                x.status = "checking".into();
                x.why = "Its quality check was stopped; it runs again next time".into();
            }),
            Err(GateError::Failed(e)) => self.fail(key, &format!("Its quality check couldn't run: {e}")),
        }
        self.set_work(None);
        let at = self.now_iso();
        self.with_candidate(key, |x| x.updated_at = at);
        self.save().await;
    }

    #[allow(clippy::too_many_arguments)]
    /// `background`: a candidate's check, which runs only while the Mac is idle and plugged in; "Re-run quality gate"
    /// (someone asked, at the Mac) waits only for power.
    fn gate_input(&self, name: &str, tier: &str, bytes: u64, params: f64, active_params: f64, gguf: PathBuf, features: Option<Vec<String>>, background: bool) -> GateRunInput {
        // The gate's progress moves this manager's bar; its stop is the app closing.
        let me = self.me.clone();
        let progress: GateProgress = Arc::new(move |done, total, what, slow| {
            if let Some(m) = me.upgrade() {
                if let Some(x) = m.work.lock().unwrap().as_mut() {
                    x.done = done;
                    x.total = total;
                    x.what = what.to_string();
                    x.slow = slow.map(str::to_string);
                }
            }
        });
        let me = self.me.clone();
        let stopped: Arc<dyn Fn() -> bool + Send + Sync> = Arc::new(move || me.upgrade().is_none_or(|m| m.stopping.load(Ordering::Relaxed)));
        let me = self.me.clone();
        let ready: Arc<dyn Fn() -> Option<String> + Send + Sync> = Arc::new(move || me.upgrade().and_then(|m| m.gate_wait(background)));
        GateRunInput { name: name.into(), tier: tier.into(), bytes, params, active_params, gguf, features, progress, stopped, ready, background }
    }

    /// Why a quality check waits before its next example now, or None: (asked for) the models' own rules and power;
    /// (a candidate's own check) memory, then this Mac's Background work setting.
    pub fn gate_wait(&self, background: bool) -> Option<String> {
        if !background {
            if let Some(p) = self.d.service.paused_because() {
                return Some(p);
            }
            let s = self.d.service.read_status(5_000);
            return s.is_some_and(|s| s.on_battery).then(|| "Waits for power (quality checks pause on battery)".to_string());
        }
        // A candidate's check: at this Mac's Background work pace (slowly while the Mac is in use; AppGate paces it).
        if let Some(why) = self.d.service.memory_paused() {
            return Some(why);
        }
        background_wait(self.d.launched_at, self.now(), Some(&crate::bgwork::now().0), crate::bgwork::Speed::Slow)
    }

    /// Whether this Mac already runs a model of this family (its downloaded models' names start with the family's).
    pub fn family_in_use(&self, family: &str) -> bool {
        let f = family.to_lowercase();
        self.entries().iter().any(|m| m.name.to_lowercase().starts_with(&f) && self.d.service.installed(m))
    }

    async fn workspaces(&self) -> Vec<Value> {
        rows(self.d.db.as_ref(), "select id from public.workspaces order by created_at", vec![]).await.unwrap_or_default().into_iter().map(|r| r.get("id").cloned().unwrap_or(Value::Null)).collect()
    }

    /// A new family passed its gate: Owners and Admins are told it is ready to switch (bell and Mac).
    async fn tell_ready(&self, c: &Candidate) {
        let title = format!("{} is ready to switch", c.label);
        let features: Vec<String> = c.plan.iter().flatten().map(|p| p.feature.replace('_', " ")).collect();
        let body = js_slice(&format!("It passed its quality check on this Mac: {}. Switch it in Admin › Local AI models.", features.join(", ")), 900);
        for w in self.workspaces().await {
            let _ = rows(self.d.db.as_ref(), "select public.notify($1, 'ai.model_ready', $2, $3, '/admin/models', 'owners')", vec![w, json!(title), json!(body)]).await;
        }
        if let Some(n) = &self.d.notify {
            n(&title, &body, "/admin/models");
        }
    }

    /// Moves a passed candidate's files into place and switches to it; recorded with its reason.
    pub async fn switch_to(&self, key: &str, by: &str) -> Result<SwitchRecord, String> {
        let c = self.st().candidates.get(key).cloned().ok_or("No such candidate.")?;
        if c.status != "passed" {
            return Err(format!("{} hasn't passed its quality check on this Mac.", c.label));
        }
        if c.pin.files.iter().any(|f| !is_sha256(&f.sha256)) {
            return Err("A file has no SHA-256 recorded, so it isn't used.".into());
        }
        self.set_work(Some(Work { kind: "switch", name: c.name.clone(), label: c.label.clone(), done: 0, total: 1, started_at: iso::now_ms(), what: format!("Switching to {}", c.label), slow: None }));
        let out = self.switch_inner(&c, by).await;
        self.set_work(None);
        out
    }

    async fn switch_inner(&self, c: &Candidate, by: &str) -> Result<SwitchRecord, String> {
        // Promote: staging → models/<name>/<sha256>/ (the checksum record moves with it).
        for f in &c.pin.files {
            let live = self.live_path(&c.name, f);
            if Self::pinned(&live) {
                continue;
            }
            let staged = self.staged_path(&c.name, f);
            if !Self::pinned(&staged) {
                return Err(format!("{} isn't in staging with its checksum; it downloads again.", f.path));
            }
            std::fs::create_dir_all(live.parent().unwrap()).map_err(err_text)?;
            std::fs::rename(&staged, &live).map_err(err_text)?;
            std::fs::rename(format!("{}.sha256", staged.display()), format!("{}.sha256", live.display())).map_err(err_text)?;
        }
        self.delete_staged(c);
        let current = self.d.service.entry(&c.name);
        let at = self.now_iso();
        let mut record = SwitchRecord {
            id: format!("{}-{}", base36(iso::now_ms() as u64), c.name),
            at: at.clone(),
            kind: c.kind.clone(),
            model: c.name.clone(),
            from: current.as_ref().map(|m| short_version(m.repo(), m.revision())),
            to: short_version(&c.repo, &c.pin.revision),
            features: c.plan.clone().unwrap_or_default(),
            reason: format!("{}{}", c.why, if by == "auto" { " (auto-update)" } else { "" }),
            by: by.into(),
        };
        let new_key = version_key(&c.name, &c.pin.revision);
        if c.kind == "update" {
            let mut st = self.st();
            let prev = current.as_ref().map(|m| st.active.get(&c.name).cloned().unwrap_or_else(|| Pin::of(m)));
            let prev_measured = prev.as_ref().and_then(|p| st.measured.get(&version_key(&c.name, &p.revision)).map(|m| m.features.clone()));
            st.rollbacks.insert(c.name.clone(), Rollback { switch_id: record.id.clone(), model: c.name.clone(), at: at.clone(), previous: prev, previous_measured: prev_measured, superseded: vec![], errors: 0, last_error_at: None });
            st.active.insert(c.name.clone(), Pin { recorded_at: at.clone(), ..c.pin.clone() });
        } else {
            let tier = self.d.service.tier();
            let mode = self.d.service.mode().await;
            let gated = match &self.d.gate {
                Some(g) => g.gated().await,
                None => vec![],
            };
            let gate = self.gate(&catalog().local_ai_gate);
            let plan = plan_switch(c, c.gate.as_ref().unwrap_or(&BTreeMap::new()), &gate, &tier, &mode, &gated);
            let mut st = self.st();
            st.extras.insert(c.name.clone(), catalog_entry(c));
            for s in &plan.supersede {
                st.superseded.entry(s.feature.clone()).or_default().push(SupersededBy { model: s.model.clone(), by: c.name.clone(), at: at.clone() });
            }
            st.rollbacks.insert(c.name.clone(), Rollback { switch_id: record.id.clone(), model: c.name.clone(), at: at.clone(), previous: None, previous_measured: None, superseded: plan.supersede, errors: 0, last_error_at: None });
        }
        {
            let mut st = self.st();
            st.measured.insert(new_key, Measured { at: at.clone(), features: c.gate.clone().unwrap_or_default() });
            if let Some(x) = st.candidates.get_mut(&c.key) {
                x.status = "switched".into();
                x.updated_at = at.clone();
            }
            st.history.push(record.clone());
            let n = st.history.len();
            if n > 100 {
                st.history.drain(..n - 100);
            }
        }
        self.save().await;
        let title = if c.kind == "update" {
            format!("{} updated", c.label.split(" (").next().unwrap_or(&c.label))
        } else {
            let names: Vec<String> = record.features.iter().take(3).map(|x| catalog().feature_label(&x.feature)).collect();
            format!("{} now runs {}", c.label, names.join(", "))
        };
        self.announce(&record, &title).await;
        self.publish_report().await;
        record.features = c.plan.clone().unwrap_or_default();
        Ok(record)
    }

    /// Puts the previous version back (one click within 7 days of a switch, or on its own after repeated errors).
    pub async fn rollback(&self, name: &str, by: &str, reason: &str) -> Result<SwitchRecord, String> {
        let rb = self.st().rollbacks.get(name).cloned().ok_or("Nothing to roll back: the previous version is kept for 7 days after a switch.")?;
        let current = self.d.service.entry(name);
        let from = current.as_ref().map_or(name.to_string(), |m| short_version(m.repo(), m.revision()));
        let mut to = "not used".to_string();
        {
            let mut st = self.st();
            if let Some(prev) = &rb.previous {
                if prev.origin == "manifest" {
                    st.active.remove(name);
                } else {
                    st.active.insert(name.into(), prev.clone());
                }
                to = short_version(prev.files.first().map_or(name, |f| f.hf.repo.as_str()), &prev.revision);
            } else {
                st.extras.remove(name);
                for s in &rb.superseded {
                    if let Some(list) = st.superseded.get_mut(&s.feature) {
                        list.retain(|x| !(x.model == s.model && x.by == name));
                        if list.is_empty() {
                            st.superseded.remove(&s.feature);
                        }
                    }
                }
            }
        }
        // The rolled-back version isn't tried again; its files go (the previous version's stay).
        let rolled = self.st().candidates.values().find(|c| c.name == name && c.status == "switched").map(|c| c.key.clone());
        if let Some(k) = rolled {
            self.with_candidate(&k, |c| {
                c.status = "failed".into();
                c.why = format!("Rolled back: {reason}");
            });
            if let Some(cur) = &current {
                let differs = rb.previous.as_ref().is_some_and(|p| cur.files.first().map(|f| &f.sha256) != p.files.first().map(|f| &f.sha256));
                if differs || rb.previous.is_none() {
                    self.delete_version(&Pin::of(cur), None);
                }
            }
        }
        let record = SwitchRecord { id: format!("{}-{name}-rb", base36(iso::now_ms() as u64)), at: self.now_iso(), kind: "rollback".into(), model: name.into(), from: Some(from), to, features: vec![], reason: reason.into(), by: by.into() };
        {
            let mut st = self.st();
            st.rollbacks.remove(name);
            st.history.push(record.clone());
        }
        self.save().await;
        let label = current.map_or(name.to_string(), |m| m.label);
        self.announce(&record, &format!("{label} rolled back")).await;
        self.publish_report().await;
        Ok(record)
    }

    /// Deletes one version's files, unless the model in use has the same file.
    fn delete_version(&self, pin: &Pin, keep: Option<&ModelEntry>) {
        for f in &pin.files {
            if keep.is_some_and(|k| k.files.iter().any(|x| x.sha256 == f.sha256)) {
                continue;
            }
            if let Some(dir) = self.live_path(&pin.name, f).parent() {
                let _ = std::fs::remove_dir_all(dir);
            }
        }
    }

    fn delete_staged(&self, c: &Candidate) {
        for f in &c.pin.files {
            if is_sha256(&f.sha256) {
                if let Some(dir) = self.staged_path(&c.name, f).parent() {
                    let _ = std::fs::remove_dir_all(dir);
                }
            }
        }
    }

    /// Audit log (platform) and a notification to Owners and Admins in every workspace, plus one on this Mac.
    async fn announce(&self, r: &SwitchRecord, title: &str) {
        let body = js_slice(&format!("{} → {}. {}.", r.from.as_deref().unwrap_or("—"), r.to, r.reason), 900);
        let action = format!("local_ai.model_{}", if r.kind == "rollback" { "rollback" } else { "switch" });
        if let Err(e) = rows(self.d.db.as_ref(), "select public.write_platform_audit(null, $1, 'local_model', $2, $3::jsonb)", vec![json!(action), json!(r.model), json!(serde_json::to_string(r).unwrap())]).await {
            self.log(&format!("audit not written: {}", e.message));
        }
        for w in self.workspaces().await {
            let _ = rows(self.d.db.as_ref(), "select public.notify($1, 'ai.model_switch', $2, $3, '/admin/models', 'owners')", vec![w, json!(title), json!(body)]).await;
        }
        if let Some(n) = &self.d.notify {
            n(title, &body, "/admin/models");
        }
    }

    // ------------------------------------------------------------------ actions

    /// Re-check: hashes every file of the model's active version and records each checksum that matches.
    pub async fn recheck(&self, name: &str, by: &str) -> Result<(bool, Vec<(String, bool)>), String> {
        let m = self.d.service.entry(name).ok_or("No such model.")?;
        if !self.d.service.present(&m) {
            return Err(format!("{} isn't downloaded.", m.label));
        }
        if let Some(w) = self.work() {
            return Err(format!("Wait for {} to finish.", w.what.to_lowercase()));
        }
        let total = m.bytes();
        self.set_work(Some(Work { kind: "verify", name: name.into(), label: m.label.clone(), done: 0, total, started_at: iso::now_ms(), what: format!("Checking {}'s checksum", m.label), slow: (total > 4_000_000_000).then(|| "A big file: hashing takes a while".into()) }));
        let mut files = vec![];
        let mut before = 0u64;
        for f in &m.files {
            let path = self.d.service.path(&m, f);
            let machine = Arc::clone(&self.d.service.machine);
            let (sha, size) = (f.sha256.clone(), f.size);
            let work = &self.work;
            let base = before;
            let ok = tokio::task::block_in_place(|| {
                machine.verify(&path, &sha, size, &|got| {
                    if let Some(w) = work.lock().unwrap().as_mut().filter(|w| w.kind == "verify") {
                        w.done = base + got;
                    }
                })
            })
            .unwrap_or(false);
            files.push((f.path.clone(), ok));
            before += f.size;
        }
        self.set_work(None);
        let ok = files.iter().all(|f| f.1);
        let at = self.now_iso();
        {
            let mut st = self.st();
            if ok {
                st.failures.remove(name);
            } else {
                let bad: Vec<&str> = files.iter().filter(|f| !f.1).map(|f| f.0.as_str()).collect();
                st.failures.insert(name.into(), Failure { at, what: format!("Checksum didn't match ({}); it isn't loaded. Remove it and download it again.", bad.join(", ")) });
            }
        }
        self.log(&format!("re-check {name} ({by}): {}", if ok { "ok" } else { "mismatch" }));
        self.mark_dirty();
        self.save().await;
        Ok((ok, files))
    }

    /// Re-runs the AI features' gate on this Mac for an installed language model; its results replace the shipped ones.
    pub async fn regate(&self, name: &str, by: &str) -> Result<BTreeMap<String, ModelResult>, String> {
        let m = self.d.service.entry(name).ok_or("No such model.")?;
        if m.kind != "llm" {
            return Err(format!("No quality check runs on a Mac for {} yet (only the language models).", m.label));
        }
        if !self.d.service.installed(&m) {
            return Err(format!("Download {} first.", m.label));
        }
        if let Some(w) = self.work() {
            return Err(format!("Wait for {} to finish.", w.what.to_lowercase()));
        }
        let runner = self.d.gate.clone().ok_or("Quality checks run once the app's AI features are ready.")?;
        self.set_work(Some(Work { kind: "gate", name: name.into(), label: m.label.clone(), done: 0, total: 1, started_at: iso::now_ms(), what: format!("Quality check for {}", m.label), slow: None }));
        let input = self.gate_input(name, &m.min_tier, m.bytes(), m.params, m.active_params, self.d.service.path(&m, &m.files[0]), None, false);
        let out = runner.run(input).await;
        self.set_work(None);
        let results = match out {
            Ok(r) => r,
            Err(GateError::Stopped) => return Err("The quality check was stopped.".into()),
            Err(GateError::Failed(e)) => return Err(e),
        };
        let at = self.now_iso();
        self.st().measured.insert(version_key(name, m.revision()), Measured { at, features: results.clone() });
        self.log(&format!("re-gate {name} by {by}: {} features passed", results.values().filter(|r| r.approved).count()));
        self.mark_dirty();
        self.save().await;
        Ok(results)
    }

    /// Removes a model's files (refused while it answers or is busy here); remembered on this Mac.
    pub async fn remove(&self, name: &str, by: &str) -> Result<u64, String> {
        let freed = self.d.service.remove(name, self.busy(name))?;
        let at = self.now_iso();
        let staged: Vec<Candidate> = {
            let mut st = self.st();
            st.removed.insert(name.into(), Removed { by: by.into(), at });
            st.failures.remove(name);
            st.rollbacks.remove(name);
            st.candidates.values_mut().filter(|c| c.name == name && matches!(c.status.as_str(), "downloading" | "checking" | "gating" | "passed")).map(|c| {
                c.status = "found".into();
                c.why = format!("Checked once {name} is downloaded on this Mac");
                c.clone()
            }).collect()
        };
        for c in &staged {
            self.delete_staged(c);
        }
        self.mark_dirty();
        self.save().await;
        self.publish_report().await;
        Ok(freed)
    }

    /// Someone downloads a model again (Download, the mic): automatic downloads and updates may bring it back.
    pub async fn forget_removed(&self, name: &str) {
        let changed = {
            let mut st = self.st();
            let a = st.removed.remove(name).is_some();
            let b = st.failures.remove(name).is_some();
            a || b
        };
        if changed {
            self.save().await;
        }
    }

    /// Removes a model's previous version, kept for rollback (no rollback afterwards).
    pub async fn remove_previous(&self, name: &str) -> Result<u64, String> {
        let prev = self.st().rollbacks.get(name).and_then(|r| r.previous.clone()).ok_or("No previous version is kept for this model.")?;
        let before = self.models_dir_bytes();
        let keep = self.entries().into_iter().find(|m| m.name == name);
        self.delete_version(&prev, keep.as_ref());
        self.st().rollbacks.remove(name);
        self.mark_dirty();
        self.save().await;
        Ok(before.saturating_sub(self.models_dir_bytes()))
    }

    /// Removes a trial: its download stops, its files go, and it isn't tried again.
    pub async fn remove_candidate(&self, key: &str, by: &str) -> Result<u64, String> {
        let c = self.st().candidates.get(key).cloned().ok_or("No such candidate.")?;
        if let Some(w) = self.work().filter(|w| w.name == c.name && w.kind != "download") {
            return Err(format!("Wait for {} to finish.", w.what.to_lowercase()));
        }
        if self.d.service.downloads.downloads().iter().any(|d| d.name == c.name && d.staging == Some(true)) {
            self.d.service.downloads.cancel(Some(&c.name));
        }
        let before = self.models_dir_bytes();
        self.delete_staged(&c);
        self.d.service.downloads.forget_failure(&c.name, &c.label);
        let at = self.now_iso();
        let tail = if c.kind == "new_model" { "; it isn't tried again" } else { "; a newer version is still tried" };
        self.with_candidate(key, |x| {
            x.status = "held".into();
            x.why = format!("Removed by {by}{tail}");
            x.updated_at = at.clone();
        });
        if c.kind == "new_model" {
            self.st().removed.insert(c.name.clone(), Removed { by: by.into(), at });
        }
        self.save().await;
        Ok(before.saturating_sub(self.models_dir_bytes()))
    }

    /// Retry for a trial whose download stopped: it starts again now, ahead of background work.
    pub async fn retry_candidate(self: &Arc<Self>, key: &str) -> Result<(), String> {
        let c = self.st().candidates.get(key).cloned().ok_or("No such candidate.")?;
        if !matches!(c.status.as_str(), "stopped" | "failed" | "found") {
            return Err(format!("{} isn't stopped.", c.label));
        }
        self.with_candidate(key, |x| x.retries = Some(0));
        self.st().failures.remove(&c.name);
        let me = Arc::clone(self);
        let key = key.to_string();
        tauri::async_runtime::spawn(async move {
            me.stage(&key, Priority::Person).await;
            me.mark_dirty();
            if me.st().candidates.get(&key).is_some_and(|c| c.status == "checking") {
                me.tick().await;
            }
        });
        tokio::time::sleep(Duration::from_millis(20)).await;
        Ok(())
    }

    pub fn models_dir_bytes(&self) -> u64 {
        crate::models::download::dir_size(&self.d.service.data_dir.join("models"))
    }

    /// The models on this Mac that no feature uses in the current mode.
    pub async fn unused(&self) -> Vec<ModelEntry> {
        let (rec, _, _) = self.recommended().await;
        self.entries().into_iter().filter(|m| !rec.names.contains(&m.name) && self.d.service.present(m)).collect()
    }

    /// Remove unused: every model no feature on this Mac uses in the current mode; one answering now is left.
    pub async fn remove_unused(&self, by: &str) -> (Vec<String>, u64, Vec<Value>) {
        let (mut removed, mut refused, mut freed) = (vec![], vec![], 0);
        for m in self.unused().await {
            match self.remove(&m.name, by).await {
                Ok(n) => {
                    freed += n;
                    removed.push(m.label);
                }
                Err(e) => refused.push(json!({ "label": m.label, "why": e })),
            }
        }
        (removed, freed, refused)
    }

    /// The team's policy (Owners and Admins). Autosaved one switch at a time.
    pub async fn set_policy(&self, change: &Value, actor: Option<&str>) -> Result<TeamModelPolicy, String> {
        let mut next = self.d.service.policy().await;
        let get = |k: &str| change.get(k).and_then(Value::as_bool);
        if let Some(b) = get("autoUpdate") {
            next.auto_update = b;
        }
        if let Some(b) = get("autoDownload") {
            next.auto_download = b;
        }
        if let Some(b) = get("pauseOnMetered") {
            next.pause_on_metered = b;
        }
        if let Some(b) = get("pauseOnBattery") {
            next.pause_on_battery = b;
        }
        self.put_policy(&next, actor).await?;
        let mut detail = serde_json::Map::new();
        for k in ["autoUpdate", "autoDownload", "pauseOnMetered", "pauseOnBattery"] {
            if let Some(v) = change.get(k) {
                detail.insert(k.into(), v.clone());
            }
        }
        detail.insert("by".into(), json!(actor));
        let _ = rows(self.d.db.as_ref(), "select public.write_platform_audit(null, $1, 'setting', $2, $3::jsonb)", vec![json!("local_ai.model_policy"), json!(catalog().model_policy_setting), json!(Value::Object(detail).to_string())]).await;
        Ok(next)
    }

    /// An Admin's model for one feature (None: back to the mode's choice). Ok(policy, warning).
    pub async fn set_override(&self, feature: &str, model: Option<&str>, actor: Option<&str>) -> Result<(TeamModelPolicy, Option<String>), String> {
        if !catalog().local_feature_names().contains(&feature) && !catalog().is_job_feature(feature) {
            return Err("No such feature.".into());
        }
        let cur = self.d.service.policy().await;
        let mut next = cur.clone();
        let mut warning = None;
        match model {
            None => {
                next.overrides.remove(feature);
            }
            Some(m) => {
                let gate = if catalog().is_job_feature(feature) { self.gate(&catalog().model_job_gate) } else { self.gate(&catalog().local_ai_gate) };
                warning = check_override(feature, m, &gate, &self.d.service.tier())?;
                next.overrides.insert(feature.into(), m.into());
            }
        }
        self.put_policy(&next, actor).await?;
        let _ = rows(self.d.db.as_ref(), "select public.write_platform_audit(null, $1, 'feature', $2, $3::jsonb)", vec![json!("local_ai.model_override"), json!(feature), json!(json!({ "model": model, "warning": warning, "by": actor }).to_string())]).await;
        let label = catalog().feature_label(feature);
        let reason = format!("{label}: {}{}", model.map_or("back to the mode's choice".to_string(), |m| format!("set to {m} by an Admin")), warning.as_ref().map_or(String::new(), |w| format!(". {w}")));
        let record = SwitchRecord {
            id: format!("{}-{feature}-ov", base36(iso::now_ms() as u64)),
            at: self.now_iso(),
            kind: "override".into(),
            model: model.unwrap_or("(mode's choice)").into(),
            from: cur.overrides.get(feature).cloned(),
            to: model.unwrap_or("mode's choice").into(),
            features: vec![],
            reason,
            by: actor.unwrap_or("admin").into(),
        };
        self.st().history.push(record);
        self.save().await;
        Ok((next, warning))
    }

    async fn put_policy(&self, p: &TeamModelPolicy, actor: Option<&str>) -> Result<(), String> {
        rows(
            self.d.db.as_ref(),
            "insert into public.platform_settings (key, value, updated_by) values ($1, $2::jsonb, $3)
       on conflict (key) do update set value = excluded.value, updated_by = excluded.updated_by, updated_at = now()",
            vec![json!(catalog().model_policy_setting), json!(serde_json::to_string(p).unwrap()), json!(actor)],
        )
        .await
        .map_err(|e| e.message)?;
        self.d.service.forget_policy();
        Ok(())
    }

    /// Stops a staged download (it resumes next time).
    pub fn cancel_download(&self) {
        self.d.service.downloads.cancel(None);
    }

    /// Adds a candidate by hand (tests, and a check that ran elsewhere).
    pub fn put_candidate(&self, c: Candidate) {
        self.st().candidates.insert(c.key.clone(), c);
        self.mark_dirty();
    }

    pub fn candidate(&self, key: &str) -> Option<Candidate> {
        self.st().candidates.get(key).cloned()
    }

    /// This Mac's report for the team (synced), written only when it changed.
    pub async fn publish_report(&self) {
        let Some(id) = (self.d.device_id)() else { return };
        let r = self.report().await;
        let key = serde_json::to_string(&r).unwrap();
        if self.published.lock().unwrap().as_deref() == Some(key.as_str()) {
            return;
        }
        match rows(
            self.d.db.as_ref(),
            "insert into climbos_team.device_models (device_id, report, report_hash, updated_at) values ($1, $2::jsonb, md5($3), now())
         on conflict (device_id) do update set report = excluded.report, report_hash = excluded.report_hash, updated_at = now()
         where device_models.report_hash <> excluded.report_hash",
            vec![json!(id), json!(key), json!(key)],
        )
        .await
        {
            Ok(_) => *self.published.lock().unwrap() = Some(key),
            Err(e) => self.log(&format!("model report not written: {}", e.message)),
        }
    }

    /// The names of the models this Mac has removed (automatic downloads skip them).
    pub fn removed_names(&self) -> HashSet<String> {
        self.st().removed.keys().cloned().collect()
    }
}

/// `s.slice(0, n)` in JavaScript (UTF-16 units).
pub fn js_slice(s: &str, n: usize) -> String {
    let u: Vec<u16> = s.encode_utf16().take(n).collect();
    String::from_utf16_lossy(&u)
}
