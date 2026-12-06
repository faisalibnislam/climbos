//! This Mac's models as the engine's LocalModelsService saw them (src/engine/models/service.ts), for the manager and
//! the `/__climbos/models` answers: where files live, which are present and installed (checksum recorded), the team's
//! policy and enrichment switches, the Mac's status, the voice model, and Remove. Downloads are downloads.rs.
//!
//! The window keeps its own LocalModelsService (TypeScript) for the model calls it makes; it reaches the same Rust
//! runtimes through the same `models.*` shell commands, which stay as they are.

use std::collections::{BTreeMap, HashMap};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

use serde::Serialize;
use serde_json::{json, Value};

use crate::models::catalog::{catalog, js, model_file_path, model_file_url, tier_rank, ModelEntry, ModelFile};
use crate::query::{first, rows, Db};

use super::downloads::{DownloadError, DownloadFile, Downloads, Install, Pace, Priority};
use super::iso::now_ms;
use super::types::{parse_policy, TeamModelPolicy};

pub const LOCAL_AI_SETTING: &str = "local_ai";
pub const LOCAL_MODELS_SETTING: &str = "local_models";
/// Two minutes of 16 kHz PCM16, as base64.
const MAX_SPEECH_BASE64: usize = (120usize * 16_000 * 2 * 4).div_ceil(3) + 4;

/// What only the running app can answer or do: the models runtime's status, the idle monitor's reading, free disk,
/// checksums, unloading, removing a folder and transcribing. The app's is `AppMachine`; tests pass a fake.
pub trait Machine: Send + Sync {
    /// models::status(): tier, chip, totalMemory, memoryPressure, onBattery, batteryPercent, loaded[{kind,key}].
    fn status(&self) -> Option<Value>;
    /// compute.rs's reading: {hidIdleMs, network:{expensive, constrained}, …}.
    fn reading(&self) -> Option<Value>;
    fn free_bytes(&self, data_dir: &Path) -> Option<u64>;
    /// Hashes a file and records its checksum when it matches.
    fn verify(&self, path: &Path, sha256: &str, size: u64, progress: &dyn Fn(u64)) -> Result<bool, String>;
    fn unload(&self);
    /// Deletes a model's folder; the bytes freed.
    fn remove(&self, path: &Path) -> Result<u64, String>;
    fn transcribe(&self, params: Value) -> Result<Value, String>;
}

pub struct AppMachine;

impl Machine for AppMachine {
    fn status(&self) -> Option<Value> {
        Some(crate::models::status())
    }
    fn reading(&self) -> Option<Value> {
        crate::compute::handle("compute.status", &json!({})).ok().and_then(|s| s.get("reading").cloned())
    }
    fn free_bytes(&self, data_dir: &Path) -> Option<u64> {
        crate::compute::free_disk(data_dir)
    }
    fn verify(&self, path: &Path, sha256: &str, size: u64, progress: &dyn Fn(u64)) -> Result<bool, String> {
        let r = crate::models::download::verify(path, size, sha256, &|got, _| progress(got))?;
        Ok(r.get("ok").and_then(Value::as_bool).unwrap_or(false))
    }
    fn unload(&self) {
        crate::models::unload_all();
    }
    fn remove(&self, path: &Path) -> Result<u64, String> {
        let r = crate::models::download::remove(path)?;
        Ok(r.get("freed").and_then(Value::as_u64).unwrap_or(0))
    }
    fn transcribe(&self, params: Value) -> Result<Value, String> {
        crate::models::handle("models.transcribe", &params, &|_| {})
    }
}

/// The Mac's status as the service reads it.
#[derive(Clone, Debug, Default)]
pub struct Status {
    pub tier: String,
    pub chip: Option<String>,
    pub total_memory: u64,
    pub memory_pressure: String,
    pub on_battery: bool,
    pub battery_percent: Option<u64>,
    /// (kind, key) of each loaded model.
    pub loaded: Vec<(String, String)>,
}

fn read_status(v: &Value) -> Status {
    Status {
        tier: v.get("tier").and_then(Value::as_str).unwrap_or("8gb").to_string(),
        chip: v.get("chip").and_then(Value::as_str).map(str::to_string),
        total_memory: v.get("totalMemory").and_then(Value::as_u64).unwrap_or(0),
        memory_pressure: v.get("memoryPressure").and_then(Value::as_str).unwrap_or("normal").to_string(),
        on_battery: v.get("onBattery").and_then(Value::as_bool).unwrap_or(false),
        battery_percent: v.get("batteryPercent").and_then(Value::as_u64),
        loaded: v
            .get("loaded")
            .and_then(Value::as_array)
            .map(|a| a.iter().map(|l| (l.get("kind").and_then(Value::as_str).unwrap_or("").to_string(), l.get("key").and_then(Value::as_str).unwrap_or("").to_string())).collect())
            .unwrap_or_default(),
    }
}

/// Where models download from: CLIMBOS_MODELS_URL (https, http, file://, or a folder path), else Hugging Face.
pub fn models_base_url(env: Option<&str>) -> String {
    let base = &catalog().models_base_url;
    let Some(v) = env.map(str::trim).filter(|v| !v.is_empty()) else { return base.clone() };
    let lower = v.to_ascii_lowercase();
    if lower.starts_with("https://") || lower.starts_with("http://") || lower.starts_with("file://") {
        return v.trim_end_matches('/').to_string();
    }
    if v.starts_with('/') {
        let enc: Vec<String> = v.split('/').map(|p| url::form_urlencoded::byte_serialize(p.as_bytes()).collect::<String>().replace('+', "%20")).collect();
        return format!("file://{}", enc.join("/")).trim_end_matches('/').to_string();
    }
    base.clone()
}

struct Cached<T> {
    at: i64,
    value: Option<T>,
}

impl<T> Default for Cached<T> {
    fn default() -> Self {
        Cached { at: 0, value: None }
    }
}

/// The models part of `GET /__climbos/models` (service.ts ModelsView).
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelsView {
    pub tier: String,
    pub total_memory: u64,
    pub paused: Option<String>,
    pub installing: Option<Value>,
    pub downloads: Vec<Install>,
    pub source: String,
    pub models: Vec<ModelRow>,
    pub steps: Vec<StepRow>,
    pub used_bytes: u64,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelRow {
    pub name: String,
    pub label: String,
    pub purpose: String,
    pub licence: String,
    pub bytes: u64,
    pub installed: bool,
    pub present: bool,
    pub for_this_mac: bool,
    pub memory: u64,
    pub source: String,
    pub sha256: String,
    pub kind: String,
    pub min_tier: String,
    #[serde(serialize_with = "js::num")]
    pub params: f64,
    #[serde(serialize_with = "js::num")]
    pub active_params: f64,
    pub version: String,
}

#[derive(Clone, Debug, Serialize)]
pub struct StepRow {
    pub step: String,
    pub label: String,
    pub description: String,
    pub on: bool,
    pub ready: bool,
}

/// The voice model's state for the assistant's panel (GET /__climbos/models/voice).
#[derive(Clone, Debug, Serialize)]
pub struct SpeechStatus {
    pub available: bool,
    pub installed: bool,
    pub download: Option<Value>,
    pub queued: Option<Value>,
    pub size: u64,
    pub error: Option<String>,
}

pub struct Service {
    pub db: Db,
    pub data_dir: PathBuf,
    pub base_url: String,
    pub machine: Arc<dyn Machine>,
    pub downloads: Arc<Downloads>,
    pub log: Arc<dyn Fn(&str) + Send + Sync>,
    status: Mutex<Cached<Status>>,
    policy: Mutex<Cached<TeamModelPolicy>>,
    switches: Mutex<Cached<BTreeMap<String, bool>>>,
    in_flight: Mutex<HashMap<String, u32>>,
    /// The catalogue's entries (the manager sets them: the manifest with each model's active pin).
    entries: Mutex<Arc<Vec<ModelEntry>>>,
}

impl Service {
    pub fn new(db: Db, data_dir: PathBuf, base_url: String, machine: Arc<dyn Machine>, downloads: Arc<Downloads>, log: Arc<dyn Fn(&str) + Send + Sync>) -> Service {
        Service {
            db,
            data_dir,
            base_url,
            machine,
            downloads,
            log,
            status: Mutex::default(),
            policy: Mutex::default(),
            switches: Mutex::default(),
            in_flight: Mutex::default(),
            entries: Mutex::new(Arc::new(catalog().models.clone())),
        }
    }

    pub fn set_entries(&self, entries: Vec<ModelEntry>) {
        *self.entries.lock().unwrap() = Arc::new(entries);
    }

    pub fn entries(&self) -> Arc<Vec<ModelEntry>> {
        self.entries.lock().unwrap().clone()
    }

    pub fn entry(&self, name: &str) -> Option<ModelEntry> {
        self.entries().iter().find(|m| m.name == name).cloned()
    }

    pub fn path(&self, m: &ModelEntry, f: &ModelFile) -> PathBuf {
        self.data_dir.join(model_file_path(&m.name, f))
    }

    /// The tier's enrichment models, at their active versions.
    pub fn for_tier_entries(&self, tier: &str) -> Vec<ModelEntry> {
        self.entries().iter().filter(|m| m.default_for.iter().any(|t| t == tier)).cloned().collect()
    }

    /// Every language model this tier may load, smallest first.
    pub fn llms_within(&self, tier: &str) -> Vec<ModelEntry> {
        let mut v: Vec<ModelEntry> = self.entries().iter().filter(|m| m.kind == "llm" && tier_rank(&m.min_tier) <= tier_rank(tier)).cloned().collect();
        v.sort_by_key(ModelEntry::bytes);
        v
    }

    /// Every file there at its pinned size.
    pub fn present(&self, m: &ModelEntry) -> bool {
        m.files.iter().all(|f| std::fs::metadata(self.path(m, f)).map(|x| x.len()).ok() == Some(f.size))
    }

    /// Present with each file's checksum recorded (`<file>.sha256`); nothing else is ever loaded.
    pub fn installed(&self, m: &ModelEntry) -> bool {
        self.present(m) && m.files.iter().all(|f| PathBuf::from(format!("{}.sha256", self.path(m, f).display())).exists())
    }

    pub fn free_bytes(&self) -> Option<u64> {
        self.machine.free_bytes(&self.data_dir)
    }

    /// Counts a model call, so Remove waits for it.
    pub fn track_start(&self, name: &str) {
        *self.in_flight.lock().unwrap().entry(name.into()).or_insert(0) += 1;
    }

    pub fn track_end(&self, name: &str) {
        let mut m = self.in_flight.lock().unwrap();
        if let Some(n) = m.get_mut(name) {
            *n -= 1;
            if *n == 0 {
                m.remove(name);
            }
        }
    }

    pub fn in_use(&self, name: &str) -> bool {
        self.in_flight.lock().unwrap().get(name).copied().unwrap_or(0) > 0
    }

    async fn setting(&self, key: &str) -> Value {
        rows(self.db.as_ref(), "select value from public.platform_settings where key = $1", vec![json!(key)]).await.map(|r| first(&r, "value")).unwrap_or(Value::Null)
    }

    /// The team's model policy, read at most every 30 seconds.
    pub async fn policy(&self) -> TeamModelPolicy {
        {
            let c = self.policy.lock().unwrap();
            if let Some(v) = c.value.as_ref().filter(|_| now_ms() - c.at < 30_000) {
                return v.clone();
            }
        }
        let v = parse_policy(&self.setting(&catalog().model_policy_setting).await);
        *self.policy.lock().unwrap() = Cached { at: now_ms(), value: Some(v.clone()) };
        v
    }

    pub fn forget_policy(&self) {
        *self.policy.lock().unwrap() = Cached::default();
    }

    /// The team's mode for the AI features (platform setting local_ai), "balanced" unless set.
    pub async fn mode(&self) -> String {
        match self.setting(LOCAL_AI_SETTING).await.get("mode").and_then(Value::as_str) {
            Some(m @ ("balanced" | "faster" | "quality")) => m.to_string(),
            _ => "balanced".into(),
        }
    }

    /// The Mac's status, at most `max_age_ms` old.
    pub fn read_status(&self, max_age_ms: i64) -> Option<Status> {
        let mut c = self.status.lock().unwrap();
        if c.value.is_some() && now_ms() - c.at < max_age_ms {
            return c.value.clone();
        }
        if let Some(v) = self.machine.status() {
            *c = Cached { at: now_ms(), value: Some(read_status(&v)) };
        }
        c.value.clone()
    }

    pub fn tier(&self) -> String {
        self.read_status(30_000).map_or_else(|| "8gb".into(), |s| s.tier)
    }

    /// Why model work is paused right now, or None.
    /// Why model work must wait whatever the Background work setting says: outside the app, or short of memory.
    /// (Battery is the Background work setting's to judge for background work: bgwork.rs.)
    pub fn memory_paused(&self) -> Option<String> {
        let Some(s) = self.read_status(30_000) else { return Some("The models run in the climbOS app only.".into()) };
        (s.memory_pressure != "normal").then(|| "The Mac is short of memory: model work waits.".to_string())
    }

    pub fn paused_because(&self) -> Option<String> {
        let Some(s) = self.read_status(30_000) else { return Some("The models run in the climbOS app only.".into()) };
        if s.on_battery {
            if let Some(p) = s.battery_percent.filter(|p| *p < 20) {
                return Some(format!("On battery at {p}%: model work waits for power."));
            }
        }
        if s.memory_pressure != "normal" {
            return Some("The Mac is short of memory: model work waits.".into());
        }
        None
    }

    /// Enrichment's model switches (platform setting local_models), read at most every 30 seconds.
    pub async fn switches(&self) -> BTreeMap<String, bool> {
        {
            let c = self.switches.lock().unwrap();
            if let Some(v) = c.value.as_ref().filter(|_| now_ms() - c.at < 30_000) {
                return v.clone();
            }
        }
        let raw = self.setting(LOCAL_MODELS_SETTING).await;
        let mut out = catalog().default_switches.clone();
        for s in &catalog().model_steps {
            if let Some(b) = raw.get(&s.step).and_then(Value::as_bool) {
                out.insert(s.step.clone(), b);
            }
        }
        *self.switches.lock().unwrap() = Cached { at: now_ms(), value: Some(out.clone()) };
        out
    }

    pub async fn set_switches(&self, change: &Value) -> Result<BTreeMap<String, bool>, String> {
        let mut next = self.switches().await;
        for s in &catalog().model_steps {
            if let Some(b) = change.get(&s.step).and_then(Value::as_bool) {
                next.insert(s.step.clone(), b);
            }
        }
        rows(
            self.db.as_ref(),
            "insert into public.platform_settings (key, value) values ($1, $2::jsonb)
       on conflict (key) do update set value = excluded.value, updated_at = now()",
            vec![json!(LOCAL_MODELS_SETTING), json!(serde_json::to_string(&next).unwrap())],
        )
        .await
        .map_err(|e| e.message)?;
        *self.switches.lock().unwrap() = Cached { at: now_ms(), value: Some(next.clone()) };
        Ok(next)
    }

    pub fn has(&self, tier: &str) -> (bool, bool, bool) {
        let mine = self.for_tier_entries(tier);
        let ok = |kind: &str| mine.iter().any(|m| m.kind == kind && self.installed(m));
        (ok("embed"), ok("entities"), ok("llm"))
    }

    pub async fn view(&self) -> ModelsView {
        let s = self.read_status(5_000);
        let tier = s.as_ref().map_or_else(|| "8gb".to_string(), |s| s.tier.clone());
        let mine: Vec<String> = self.for_tier_entries(&tier).into_iter().map(|m| m.name).collect();
        let within: Vec<String> = self.llms_within(&tier).into_iter().map(|m| m.name).collect();
        let sw = self.switches().await;
        let (embed, entities, llm) = self.has(&tier);
        let models: Vec<ModelRow> = self
            .entries()
            .iter()
            .map(|m| ModelRow {
                name: m.name.clone(),
                label: m.label.clone(),
                purpose: m.purpose.clone(),
                licence: m.licence.clone(),
                bytes: m.bytes(),
                installed: self.installed(m),
                present: self.present(m),
                for_this_mac: mine.contains(&m.name) || within.contains(&m.name) || m.kind == "speech",
                memory: m.memory,
                source: m.source.clone(),
                sha256: m.files.first().map(|f| f.sha256.clone()).unwrap_or_default(),
                kind: m.kind.clone(),
                min_tier: m.min_tier.clone(),
                params: m.params,
                active_params: m.active_params,
                version: format!("{}@{}", m.repo(), m.files.first().map_or("", |f| if f.hf.revision.is_empty() { &f.sha256 } else { &f.hf.revision }).chars().take(8).collect::<String>()),
            })
            .collect();
        let installing = self.downloads.downloading().map(|d| serde_json::to_value(d).unwrap()).or_else(|| self.downloads.last_error().map(|e| json!({ "name": "", "received": 0, "total": 0, "startedAt": 0, "file": "", "error": e })));
        let source = if self.base_url.starts_with("file:") { "a folder on this Mac".to_string() } else { url::Url::parse(&self.base_url).ok().and_then(|u| u.host_str().map(|h| match u.port() { Some(p) => format!("{h}:{p}"), None => h.to_string() })).unwrap_or_default() };
        let used = models.iter().filter(|m| m.installed).map(|m| m.bytes).sum();
        ModelsView {
            tier,
            total_memory: s.as_ref().map_or(0, |s| s.total_memory),
            paused: self.paused_because(),
            installing,
            downloads: self.downloads.downloads(),
            source,
            steps: catalog()
                .model_steps
                .iter()
                .map(|st| StepRow {
                    step: st.step.clone(),
                    label: st.label.clone(),
                    description: st.description.clone(),
                    on: sw.get(&st.step).copied().unwrap_or(false),
                    ready: st.needs.iter().all(|n| match n.as_str() {
                        "embed" => embed,
                        "entities" => entities,
                        "llm" => llm,
                        _ => false,
                    }),
                })
                .collect(),
            models,
            used_bytes: used,
        }
    }

    /// The files of a model's active version, to download.
    pub fn files_of(&self, m: &ModelEntry) -> Vec<DownloadFile> {
        m.files.iter().map(|f| DownloadFile { url: model_file_url(&self.base_url, &m.name, f), sha256: f.sha256.clone(), size: f.size, dest: self.path(m, f) }).collect()
    }

    /// Starts a model's download (someone's request by default: ahead of background work).
    pub fn install(&self, name: &str, priority: Priority) -> Result<super::downloads::Waiter, DownloadError> {
        let m = self.entry(name).ok_or_else(|| DownloadError::Failed("No such model.".into()))?;
        std::fs::create_dir_all(self.data_dir.join("models")).ok();
        let downloads = Arc::clone(&self.downloads);
        downloads.download(name, &m.label, self.files_of(&m), false, priority)
    }

    /// Deletes a model's files (every version on this Mac). Refused while it answers or downloads; `busy` is the
    /// manager's own reason (being checked or switched).
    pub fn remove(&self, name: &str, busy: Option<String>) -> Result<u64, String> {
        let m = self.entry(name).ok_or("No such model.")?;
        if self.downloads.has(name) {
            return Err("It's downloading; stop the download first.".into());
        }
        if self.in_use(name) {
            return Err(format!("{} is answering right now; remove it when it's done.", m.label));
        }
        if let Some(b) = busy {
            return Err(b);
        }
        self.machine.unload();
        let freed = self.machine.remove(&self.data_dir.join("models").join(&m.name))?;
        self.downloads.forget_failure(name, &m.label);
        Ok(freed)
    }

    fn pace_json(p: &Pace) -> serde_json::Map<String, Value> {
        match serde_json::to_value(p) {
            Ok(Value::Object(o)) => o,
            _ => serde_json::Map::new(),
        }
    }

    /// Whether voice works here, whether the speech model is installed, its download, and its place in line.
    pub fn speech_status(&self) -> SpeechStatus {
        let speech = &catalog().speech_model;
        let m = self.entry(speech).expect("the speech model is in the manifest");
        let current = self.downloads.current_pace();
        let download = current.as_ref().filter(|c| &c.0 == speech).map(|(_, _, _, received, total, pace)| {
            let mut o = serde_json::Map::new();
            o.insert("received".into(), json!(received));
            o.insert("total".into(), json!(total));
            o.extend(Self::pace_json(pace));
            Value::Object(o)
        });
        let queued = self.downloads.place_of(speech).map(|position| {
            let ahead = current.as_ref().filter(|c| c.2 == Priority::Person).map(|(_, label, _, received, total, pace)| {
                let mut o = serde_json::Map::new();
                o.insert("label".into(), json!(label));
                o.insert("received".into(), json!(received));
                o.insert("total".into(), json!(total));
                o.extend(Self::pace_json(pace));
                Value::Object(o)
            });
            json!({ "position": position, "total": m.bytes(), "ahead": ahead })
        });
        let prefix = format!("{}: ", m.label);
        SpeechStatus {
            available: true,
            installed: self.installed(&m),
            download,
            queued,
            size: m.bytes(),
            error: self.downloads.last_error().and_then(|e| e.strip_prefix(&prefix).map(str::to_string)),
        }
    }

    /// Starts the speech model's download, ahead of background work. Nothing when it's there.
    pub fn install_speech(&self) {
        let speech = catalog().speech_model.clone();
        if let Some(m) = self.entry(&speech) {
            if !self.installed(&m) {
                let _ = self.install(&speech, Priority::Person);
            }
        }
    }

    /// Text from 16 kHz mono PCM16 (base64), on this Mac. The audio goes to the models runtime and nowhere else.
    pub fn transcribe(&self, audio: &str) -> Result<Value, String> {
        let speech = catalog().speech_model.clone();
        let m = self.entry(&speech).ok_or("No speech model.")?;
        if !self.installed(&m) {
            return Err(if self.present(&m) { "The speech model's checksum is being checked; try again in a moment." } else { "The speech model isn't downloaded yet." }.into());
        }
        let b64 = audio.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'+' || b == b'/' || b == b'=') && audio.trim_end_matches('=').len() + 2 >= audio.len();
        if !b64 || audio.len() > MAX_SPEECH_BASE64 {
            return Err("That recording can't be read (two minutes at most).".into());
        }
        let file = |p: &str| m.files.iter().find(|f| f.path == p).map(|f| self.path(&m, f).display().to_string()).unwrap_or_default();
        self.track_start(&speech);
        let r = self.machine.transcribe(json!({ "preprocessor": file("preprocessor.onnx"), "encoder": file("encoder.onnx"), "decoder": file("decoder.onnx"), "vocab": file("vocab.txt"), "audio": audio }));
        self.track_end(&speech);
        r
    }
}

#[cfg(test)]
pub mod tests {
    use super::*;
    use crate::query::fake::{block_on, Fake};

    /// A Mac for tests: a 16 GB tier, normal memory, on power, plenty of disk.
    pub struct FakeMachine {
        pub status: Mutex<Value>,
        pub reading: Mutex<Option<Value>>,
        pub free: Mutex<Option<u64>>,
        pub removed: Mutex<Vec<PathBuf>>,
    }

    impl FakeMachine {
        pub fn new(tier: &str) -> Arc<FakeMachine> {
            Arc::new(FakeMachine {
                status: Mutex::new(json!({ "tier": tier, "chip": "Apple M5", "totalMemory": 17_179_869_184u64, "memoryPressure": "normal", "onBattery": false, "batteryPercent": 100, "loaded": [] })),
                reading: Mutex::new(Some(json!({ "hidIdleMs": 3_600_000, "network": { "expensive": false, "constrained": false } }))),
                free: Mutex::new(Some(500_000_000_000)),
                removed: Mutex::new(vec![]),
            })
        }
    }

    impl Machine for FakeMachine {
        fn status(&self) -> Option<Value> {
            Some(self.status.lock().unwrap().clone())
        }
        fn reading(&self) -> Option<Value> {
            self.reading.lock().unwrap().clone()
        }
        fn free_bytes(&self, _: &Path) -> Option<u64> {
            *self.free.lock().unwrap()
        }
        fn verify(&self, path: &Path, sha256: &str, _size: u64, _p: &dyn Fn(u64)) -> Result<bool, String> {
            let ok = std::fs::read_to_string(path).map(|s| s.trim() == sha256).unwrap_or(false);
            if ok {
                std::fs::write(format!("{}.sha256", path.display()), sha256).unwrap();
            }
            Ok(ok)
        }
        fn unload(&self) {}
        fn remove(&self, path: &Path) -> Result<u64, String> {
            self.removed.lock().unwrap().push(path.to_path_buf());
            let freed = crate::models::download::dir_size(path);
            let _ = std::fs::remove_dir_all(path);
            Ok(freed)
        }
        fn transcribe(&self, _: Value) -> Result<Value, String> {
            Ok(json!({ "text": "hello", "ms": 1, "audioMs": 1000 }))
        }
    }

    pub fn temp_dir(tag: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("climbos-models-{tag}-{}-{}", std::process::id(), now_ms()));
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    /// Writes a model's files at their pinned sizes (sparse), with or without the checksum records.
    pub fn put_files(data: &Path, m: &ModelEntry, checksums: bool) {
        for f in &m.files {
            let p = data.join(model_file_path(&m.name, f));
            std::fs::create_dir_all(p.parent().unwrap()).unwrap();
            let file = std::fs::File::create(&p).unwrap();
            file.set_len(f.size).unwrap();
            if checksums {
                std::fs::write(format!("{}.sha256", p.display()), &f.sha256).unwrap();
            }
        }
    }

    pub fn service(dir: &Path, machine: Arc<FakeMachine>, db: Db) -> Service {
        let downloads = Downloads::new(Arc::new(super::super::downloads::RealFetch), Arc::new(|| None), Arc::new(|_| {}));
        Service::new(db, dir.to_path_buf(), "https://huggingface.co".into(), machine, downloads, Arc::new(|_| {}))
    }

    pub fn empty_db() -> Db {
        Fake::new(|_, _, _| Ok(vec![]))
    }

    #[test]
    fn present_installed_and_the_view() {
        let dir = temp_dir("view");
        let s = service(&dir, FakeMachine::new("16gb"), empty_db());
        let e5 = s.entry("e5-small").unwrap();
        assert!(!s.present(&e5));
        put_files(&dir, &e5, false);
        assert!(s.present(&e5) && !s.installed(&e5));
        put_files(&dir, &e5, true);
        assert!(s.installed(&e5));
        let v = serde_json::to_value(block_on(s.view())).unwrap();
        assert_eq!(v["tier"], "16gb");
        assert_eq!(v["source"], "huggingface.co");
        let row = v["models"].as_array().unwrap().iter().find(|m| m["name"] == "e5-small").unwrap();
        assert_eq!(row["installed"], true);
        assert_eq!(row["forThisMac"], true);
        assert_eq!(v["usedBytes"], json!(e5.bytes()));
        assert!(v["steps"].as_array().unwrap().iter().any(|st| st["step"] == "titles" && st["ready"] == true));
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn paused_on_low_battery_or_memory_pressure() {
        let dir = temp_dir("paused");
        let m = FakeMachine::new("16gb");
        let s = service(&dir, m.clone(), empty_db());
        assert_eq!(s.paused_because(), None);
        *m.status.lock().unwrap() = json!({ "tier": "16gb", "onBattery": true, "batteryPercent": 12, "memoryPressure": "normal", "loaded": [] });
        // Status is cached for 30 s; a fresh service reads it again.
        let s = service(&dir, m.clone(), empty_db());
        assert_eq!(s.paused_because().as_deref(), Some("On battery at 12%: model work waits for power."));
        *m.status.lock().unwrap() = json!({ "tier": "16gb", "onBattery": false, "memoryPressure": "warning", "loaded": [] });
        let s = service(&dir, m, empty_db());
        assert_eq!(s.paused_because().as_deref(), Some("The Mac is short of memory: model work waits."));
    }

    #[test]
    fn remove_is_refused_while_a_model_answers() {
        let dir = temp_dir("remove");
        let m = FakeMachine::new("16gb");
        let s = service(&dir, m.clone(), empty_db());
        let e5 = s.entry("e5-small").unwrap();
        put_files(&dir, &e5, true);
        s.track_start("e5-small");
        assert_eq!(s.remove("e5-small", None).unwrap_err(), format!("{} is answering right now; remove it when it's done.", e5.label));
        s.track_end("e5-small");
        assert_eq!(s.remove("e5-small", Some("busy".into())).unwrap_err(), "busy");
        // The files and their checksum records.
        assert_eq!(s.remove("e5-small", None).unwrap(), e5.bytes() + 64 * e5.files.len() as u64);
        assert!(!s.present(&e5));
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn mode_switches_and_policy_come_from_platform_settings() {
        let dir = temp_dir("settings");
        let db: Db = Fake::new(|sql, p, _| {
            if sql.contains("platform_settings where key") {
                return Ok(match p[0].as_str().unwrap() {
                    "local_ai" => vec![json!({ "value": { "mode": "quality" } })],
                    "local_models" => vec![json!({ "value": { "people": false } })],
                    "local_ai_models" => vec![json!({ "value": { "autoUpdate": false } })],
                    _ => vec![],
                });
            }
            Ok(vec![])
        });
        let s = service(&dir, FakeMachine::new("16gb"), db);
        assert_eq!(block_on(s.mode()), "quality");
        assert!(!block_on(s.switches())["people"]);
        assert!(block_on(s.switches())["titles"]);
        assert!(!block_on(s.policy()).auto_update);
    }

    #[test]
    fn the_models_source_address() {
        assert_eq!(models_base_url(None), "https://huggingface.co");
        assert_eq!(models_base_url(Some("https://mirror.example/models/")), "https://mirror.example/models");
        assert_eq!(models_base_url(Some("/Volumes/My Disk/models")), "file:///Volumes/My%20Disk/models");
        assert_eq!(models_base_url(Some("ftp://x")), "https://huggingface.co");
    }
}
