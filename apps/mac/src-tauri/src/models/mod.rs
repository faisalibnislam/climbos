//! Local AI models for enrichment (docs/mac-architecture-plan.md stage 2b).
//!
//! The engine asks for these over the shell request channel (lib.rs):
//!   models.embed            {onnx, tokenizer, texts, maxTokens?}            -> {vectors, dims, ms}
//!   models.extract_entities {onnx, tokenizer, text, labels, threshold?}     -> {entities, ms}
//!   models.generate_json    {gguf, prompt, schema, system?, maxTokens?, ctx?} -> {json, text, tokens, ms}
//!   models.generate         {gguf, messages: [{role, content}], schema?, maxTokens?, ctx?}
//!                           -> {text, promptTokens, tokens, cut, loadMs, firstTokenMs, tokensPerSecond, ms, peakMemory}
//!   models.status           {}                                              -> tier, memory, power, loaded
//!   models.unload           {kind?}                                         -> frees memory
//!   models.install          {url, sha256, size, dest}                       -> streams models.progress events
//!   models.verify           {path, sha256, size}                            -> {ok, sha256, bytes} (Re-check; records the pin)
//!   models.cancel           {dest}  /  models.remove {path}
//!   models.knn              {vectors (base64 int8), dims, k, threads?}       -> {neighbours, scores (base64 u32/f32 LE), ms}
//!   models.values_*         value-vector stores for smart search: append, search (models.knn's query mode), has, stats, close (values.rs)
//!
//! The engine owns the manifest, the data folder and which model is used for
//! what; this module only loads files it is pointed at and runs them, and only
//! files whose checksum was recorded when they were downloaded or re-checked
//! (download.rs `check_pinned`). Loaded
//! models stay in memory between calls and are let go after five idle minutes.

pub mod download;
mod embed;
mod gliner;
pub mod knn;
#[cfg(target_os = "macos")]
mod llm;
pub mod system;
mod values;

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Mutex, Once, OnceLock};
use std::time::{Duration, Instant};

use serde_json::{json, Value};

/// Unloaded after this long without a call.
const IDLE: Duration = Duration::from_secs(300);

static ENV: OnceLock<Result<ort::environment::Environment, String>> = OnceLock::new();

fn ort_env() -> Result<&'static ort::environment::Environment, String> {
    ENV.get_or_init(|| ort::init().with_name("climbos").build().map_err(|e| format!("ONNX Runtime couldn't start: {e}")))
        .as_ref()
        .map_err(|e| e.clone())
}

/// Sessions use a few cores, never all of them, so the app stays responsive.
fn session_builder(env: &ort::environment::Environment) -> Result<ort::session::builder::SessionBuilder, String> {
    let threads = std::thread::available_parallelism().map(|n| (n.get() / 2).clamp(1, 4)).unwrap_or(2);
    // No arena and no memory pattern: inputs differ in length every call, so ONNX Runtime's arena only kept
    // its largest-ever buffers. Measured with the models CLI (64 page texts, then GLiNER on a team page): e5 655 →
    // 561 MB, e5 + GLiNER 1,268 → 1,030 MB, no slower.
    ort::session::Session::builder(env)
        .map_err(|e| e.to_string())?
        .with_intra_threads(threads)
        .map_err(|e| e.to_string())?
        .with_inter_threads(1)
        .map_err(|e| e.to_string())?
        .with_memory_pattern(false)
        .map_err(|e| e.to_string())?
        .with_execution_providers([ort::ep::CPU::default().with_arena_allocator(false).build()])
        .map_err(|e| e.to_string())
}

struct Slot<T> {
    key: String,
    model: T,
    used: Instant,
}

static EMBEDDER: Mutex<Option<Slot<embed::Embedder>>> = Mutex::new(None);
static GLINER: Mutex<Option<Slot<gliner::Gliner>>> = Mutex::new(None);
#[cfg(target_os = "macos")]
static LLM: Mutex<Option<Slot<llm::Llm>>> = Mutex::new(None);
static REAPER: Once = Once::new();

/// Under memory pressure, models unused for this long are let go at once instead of after `IDLE`.
const IDLE_UNDER_PRESSURE: Duration = Duration::from_secs(30);

fn start_reaper() {
    REAPER.call_once(|| {
        std::thread::spawn(|| loop {
            std::thread::sleep(Duration::from_secs(30));
            // macOS says memory is short (warning or critical): give it back now. Model work waits anyway while
            // the pressure lasts (the engine checks models.status), so nothing reloads straight away.
            reap(if system::memory_pressure() == "normal" { IDLE } else { IDLE_UNDER_PRESSURE });
        });
    });
}

/// Lets go of every loaded model not running right now (to make room for another).
fn free_idle() {
    reap(Duration::ZERO);
}

/// Memory to keep free for macOS, the window and the engine whatever a model needs.
const HEADROOM: u64 = 1 << 30;

/// About how much memory loading `files` takes: ONNX models measured at about twice their file size plus their
/// 250,000-word tokenizer (~350 MB); a GGUF language model its file (it is read into memory to run) plus its
/// context (~0.5 GB at 4,096 tokens).
fn memory_needed(kind: &str, files: &[&Path]) -> u64 {
    let size: u64 = files.iter().filter_map(|f| std::fs::metadata(f).ok()).map(|m| m.len()).sum();
    // A language model: its file, its context (~0.5 GB at 4,096 tokens) and llama.cpp's working buffers, which grow with
    // the model (about a sixteenth of the file).
    if kind == "llm" { size + (512 << 20) + size / 16 } else { size * 2 + (350 << 20) }
}

/// Ok when `need` bytes fit in the memory macOS says is available, keeping `HEADROOM`; otherwise frees idle models
/// and checks again, then refuses with a message people can read (the step is skipped and tried again later).
fn ensure_room(label: &str, need: u64, available: &dyn Fn() -> u64) -> Result<(), String> {
    if available() >= need + HEADROOM {
        return Ok(());
    }
    free_idle();
    let free = available();
    if free >= need + HEADROOM {
        return Ok(());
    }
    let gb = |b: u64| format!("{:.1} GB", b as f64 / (1u64 << 30) as f64);
    Err(format!("Not enough free memory to load the {label} right now (it needs about {}, {} is free). Model work waits and tries again later.", gb(need + HEADROOM), gb(free)))
}

fn reap(idle: Duration) {
    fn drop_idle<T>(m: &Mutex<Option<Slot<T>>>, idle: Duration) {
        // try_lock: a slot in use isn't idle.
        if let Ok(mut g) = m.try_lock() {
            if g.as_ref().is_some_and(|s| s.used.elapsed() >= idle) {
                *g = None;
            }
        }
    }
    drop_idle(&EMBEDDER, idle);
    drop_idle(&GLINER, idle);
    #[cfg(target_os = "macos")]
    drop_idle(&LLM, idle);
}

fn path_param(params: &Value, key: &str) -> Result<PathBuf, String> {
    let p = params.get(key).and_then(Value::as_str).ok_or_else(|| format!("Missing {key}."))?;
    let path = PathBuf::from(p);
    if !path.is_file() {
        return Err(format!("The model file {key} isn't installed ({p})."));
    }
    Ok(path)
}

/// On in the app: model files load only with a recorded checksum. The models CLI turns it off (the quality gates point
/// at a cache folder they check themselves).
static REQUIRE_PINS: AtomicBool = AtomicBool::new(true);

pub fn set_require_pins(on: bool) {
    REQUIRE_PINS.store(on, Ordering::Relaxed);
}

/// A model file to load: it must be there and, when pins are required, its checksum recorded.
fn model_path(params: &Value, key: &str) -> Result<PathBuf, String> {
    model_path_with(params, key, REQUIRE_PINS.load(Ordering::Relaxed))
}

fn model_path_with(params: &Value, key: &str, require_pin: bool) -> Result<PathBuf, String> {
    let path = path_param(params, key)?;
    if require_pin {
        download::check_pinned(&path)?;
    }
    Ok(path)
}

fn strings(params: &Value, key: &str) -> Result<Vec<String>, String> {
    params
        .get(key)
        .and_then(Value::as_array)
        .ok_or_else(|| format!("Missing {key}."))?
        .iter()
        .map(|v| v.as_str().map(str::to_string).ok_or_else(|| format!("{key} must be text.")))
        .collect()
}

/// What a slot loads: its key, a label for messages and the memory it needs.
struct Want<'a> {
    key: String,
    label: &'a str,
    need: u64,
}

/// The loaded model in `slot` for `want.key`, loading it first when needed: the previous one in the slot is let go
/// first (so only one language model is ever loaded), and the load waits for nothing: it is refused when the Mac
/// hasn't the memory (`ensure_room`).
fn with_slot<T, R>(slot: &Mutex<Option<Slot<T>>>, want: Want, load: impl FnOnce() -> Result<T, String>, run: impl FnOnce(&mut T) -> Result<R, String>) -> Result<R, String> {
    start_reaper();
    let mut g = slot.lock().unwrap_or_else(|p| p.into_inner());
    if g.as_ref().is_none_or(|s| s.key != want.key) {
        *g = None;
        ensure_room(want.label, want.need, &system::available_memory)?;
        *g = Some(Slot { key: want.key, model: load()?, used: Instant::now() });
    }
    let s = g.as_mut().expect("loaded");
    s.used = Instant::now();
    let r = run(&mut s.model);
    s.used = Instant::now();
    r
}

fn embed(params: &Value) -> Result<Value, String> {
    let onnx = model_path(params, "onnx")?;
    let tok = model_path(params, "tokenizer")?;
    let texts = strings(params, "texts")?;
    if texts.len() > 4096 {
        return Err("At most 4,096 texts at a time.".into());
    }
    let max_tokens = params.get("maxTokens").and_then(Value::as_u64).unwrap_or(256) as usize;
    let started = Instant::now();
    let want = Want { key: format!("{}|{}|{max_tokens}", onnx.display(), tok.display()), label: "embedding model", need: memory_needed("onnx", &[&onnx, &tok]) };
    let (vectors, dims) = with_slot(&EMBEDDER, want, || embed::Embedder::load(&onnx, &tok, max_tokens), |m| Ok((m.embed(&texts)?, m.dims)))?;
    Ok(json!({ "vectors": vectors, "dims": dims, "ms": started.elapsed().as_millis() as u64 }))
}

fn extract_entities(params: &Value) -> Result<Value, String> {
    let onnx = model_path(params, "onnx")?;
    let tok = model_path(params, "tokenizer")?;
    let text = params.get("text").and_then(Value::as_str).ok_or("Missing text.")?;
    let labels = strings(params, "labels")?;
    if labels.len() > 25 {
        return Err("At most 25 labels.".into());
    }
    if text.len() > 200_000 {
        return Err("The text is too long (200,000 characters at most).".into());
    }
    let threshold = params.get("threshold").and_then(Value::as_f64).unwrap_or(0.5) as f32;
    let started = Instant::now();
    let want = Want { key: format!("{}|{}", onnx.display(), tok.display()), label: "people model (GLiNER)", need: memory_needed("onnx", &[&onnx, &tok]) };
    let entities = with_slot(&GLINER, want, || gliner::Gliner::load(&onnx, &tok), |m| m.extract(text, &labels, threshold))?;
    Ok(json!({ "entities": entities, "ms": started.elapsed().as_millis() as u64 }))
}

#[cfg(target_os = "macos")]
fn generate_json(params: &Value) -> Result<Value, String> {
    let gguf = model_path(params, "gguf")?;
    let prompt = params.get("prompt").and_then(Value::as_str).ok_or("Missing prompt.")?;
    let schema = params.get("schema").filter(|s| s.is_object()).ok_or("Missing schema (a JSON Schema object).")?;
    let system = params.get("system").and_then(Value::as_str).unwrap_or("You extract facts from text. Answer only with JSON that matches the schema. Never invent facts that aren't in the text.");
    let max_tokens = params.get("maxTokens").and_then(Value::as_u64).unwrap_or(512) as usize;
    let n_ctx = params.get("ctx").and_then(Value::as_u64).unwrap_or(4096) as u32;
    let started = Instant::now();
    let want = Want { key: gguf.display().to_string(), label: "language model", need: memory_needed("llm", &[&gguf]) };
    let out = with_slot(&LLM, want, || llm::Llm::load(&gguf), |m| m.generate_json(system, prompt, &schema.to_string(), max_tokens, n_ctx))?;
    // The grammar keeps the text valid JSON unless the token limit cut it short.
    let parsed: Value = serde_json::from_str(out.text.trim()).map_err(|_| "The language model's answer was cut off before it finished.".to_string())?;
    Ok(json!({ "json": parsed, "text": out.text, "promptTokens": out.prompt_tokens, "tokens": out.tokens, "ms": started.elapsed().as_millis() as u64 }))
}

#[cfg(not(target_os = "macos"))]
fn generate_json(_params: &Value) -> Result<Value, String> {
    Err("The language model runs on the Mac app only for now.".into())
}

#[cfg(target_os = "macos")]
fn generate(params: &Value) -> Result<Value, String> {
    let gguf = model_path(params, "gguf")?;
    let messages = params.get("messages").and_then(Value::as_array).ok_or("Missing messages.")?;
    let turns: Vec<llm::Turn> = messages
        .iter()
        .map(|m| {
            let role = m.get("role").and_then(Value::as_str).unwrap_or("user").to_string();
            let content = m.get("content").and_then(Value::as_str).ok_or("Each message needs its text.")?.to_string();
            Ok(llm::Turn { role, content })
        })
        .collect::<Result<_, String>>()?;
    if turns.is_empty() || turns.len() > 64 {
        return Err("Between 1 and 64 messages.".into());
    }
    if turns.iter().map(|t| t.content.len()).sum::<usize>() > 200_000 {
        return Err("The text is too long (200,000 characters at most).".into());
    }
    let schema = params.get("schema").filter(|s| s.is_object()).map(Value::to_string);
    let max_tokens = params.get("maxTokens").and_then(Value::as_u64).unwrap_or(512) as usize;
    let n_ctx = params.get("ctx").and_then(Value::as_u64).unwrap_or(8192) as u32;
    let started = Instant::now();
    let want = Want { key: gguf.display().to_string(), label: "language model", need: memory_needed("llm", &[&gguf]) };
    let mut load_ms = 0u64;
    let out = with_slot(
        &LLM,
        want,
        || {
            let t = Instant::now();
            let m = llm::Llm::load(&gguf);
            load_ms = t.elapsed().as_millis() as u64;
            m
        },
        |m| m.generate(&turns, schema.as_deref(), max_tokens, n_ctx),
    )?;
    let per_second = if out.answer_ms > 0 { out.tokens as f64 * 1000.0 / out.answer_ms as f64 } else { 0.0 };
    Ok(json!({
        "text": out.text,
        "promptTokens": out.prompt_tokens,
        "tokens": out.tokens,
        "cut": out.cut,
        "loadMs": load_ms,
        "firstTokenMs": out.first_token_ms,
        "tokensPerSecond": (per_second * 10.0).round() / 10.0,
        "ms": started.elapsed().as_millis() as u64,
        "peakMemory": system::peak_rss(),
    }))
}

#[cfg(not(target_os = "macos"))]
fn generate(_params: &Value) -> Result<Value, String> {
    Err("The language model runs on the Mac app only for now.".into())
}

fn loaded() -> Vec<Value> {
    fn one<T>(kind: &str, m: &Mutex<Option<Slot<T>>>) -> Option<Value> {
        let g = m.try_lock().ok()?;
        g.as_ref().map(|s| json!({ "kind": kind, "key": s.key, "idleSeconds": s.used.elapsed().as_secs() }))
    }
    let mut v: Vec<Value> = [one("embed", &EMBEDDER), one("entities", &GLINER)].into_iter().flatten().collect();
    #[cfg(target_os = "macos")]
    v.extend(one("llm", &LLM));
    v
}

pub fn status() -> Value {
    let power = system::power();
    json!({
        "tier": system::tier(),
        "totalMemory": system::total_memory(),
        "memoryPressure": system::memory_pressure(),
        "availableMemory": system::available_memory(),
        "onBattery": power.on_battery,
        "batteryPercent": power.battery_percent,
        "peakMemory": system::peak_rss(),
        "loaded": loaded(),
        "runtimes": { "onnx": true, "llama": cfg!(target_os = "macos"), "metal": cfg!(target_os = "macos") },
    })
}

fn unload(params: &Value) -> Value {
    let kind = params.get("kind").and_then(Value::as_str);
    if kind.is_none_or(|k| k == "embed") {
        *EMBEDDER.lock().unwrap_or_else(|p| p.into_inner()) = None;
    }
    if kind.is_none_or(|k| k == "entities") {
        *GLINER.lock().unwrap_or_else(|p| p.into_inner()) = None;
    }
    #[cfg(target_os = "macos")]
    if kind.is_none_or(|k| k == "llm") {
        *LLM.lock().unwrap_or_else(|p| p.into_inner()) = None;
    }
    json!({ "loaded": loaded() })
}

/// Lets every model go. Called before the process exits: llama.cpp's Metal device asserts (SIGABRT, a crash
/// report on quit) when its static teardown finds a model still loaded.
pub fn unload_all() {
    let _ = unload(&json!({}));
}

fn install(params: &Value, emit: &dyn Fn(Value)) -> Result<Value, String> {
    let s = |k: &str| params.get(k).and_then(Value::as_str).map(str::to_string).ok_or_else(|| format!("Missing {k}."));
    let req = download::Request {
        url: s("url")?,
        sha256: s("sha256")?,
        size: params.get("size").and_then(Value::as_u64).ok_or("Missing size.")?,
        dest: PathBuf::from(s("dest")?),
    };
    if !req.dest.is_absolute() || !req.dest.components().any(|c| c.as_os_str() == "models") {
        return Err("Models are saved in the data folder's models folder only.".into());
    }
    let dest = req.dest.display().to_string();
    download::install(&req, &|received, total| emit(json!({ "topic": "models.progress", "dest": dest, "received": received, "total": total })))
}

/// Re-check: hashes an installed file again and records its pin when it matches.
fn verify(params: &Value, emit: &dyn Fn(Value)) -> Result<Value, String> {
    let path = PathBuf::from(params.get("path").and_then(Value::as_str).ok_or("Missing path.")?);
    if !path.is_absolute() || !path.components().any(|c| c.as_os_str() == "models") {
        return Err("Only files in the data folder's models folder can be checked.".into());
    }
    let sha = params.get("sha256").and_then(Value::as_str).ok_or("Missing sha256.")?;
    let size = params.get("size").and_then(Value::as_u64).ok_or("Missing size.")?;
    let dest = path.display().to_string();
    download::verify(&path, size, sha, &|received, total| emit(json!({ "topic": "models.progress", "dest": dest, "received": received, "total": total })))
}

/// Each company's nearest companies for topic clusters (no model involved: int8 vectors in, neighbours out).
fn nearest_rows(params: &Value) -> Result<Value, String> {
    use base64::Engine as _;
    let b64 = base64::engine::general_purpose::STANDARD;
    let dims = params.get("dims").and_then(Value::as_u64).ok_or("Missing dims.")? as usize;
    let k = params.get("k").and_then(Value::as_u64).unwrap_or(15).clamp(1, 64) as usize;
    let raw = b64.decode(params.get("vectors").and_then(Value::as_str).ok_or("Missing vectors.")?).map_err(|e| format!("The vectors aren't base64: {e}"))?;
    if dims == 0 || dims > 4096 || raw.len() % dims != 0 {
        return Err("The vectors don't divide into rows of that many numbers.".into());
    }
    if raw.len() / dims > 2_000_000 {
        return Err("At most 2,000,000 rows at a time.".into());
    }
    let threads = params.get("threads").and_then(Value::as_u64).map(|t| t as usize).unwrap_or_else(knn::default_threads);
    let started = Instant::now();
    let data: Vec<i8> = raw.into_iter().map(|b| b as i8).collect();
    let (idx, score) = knn::knn(&data, dims, k, threads);
    let idx_bytes: Vec<u8> = idx.iter().flat_map(|i| i.to_le_bytes()).collect();
    let score_bytes: Vec<u8> = score.iter().flat_map(|s| s.to_le_bytes()).collect();
    Ok(json!({ "neighbours": b64.encode(idx_bytes), "scores": b64.encode(score_bytes), "k": k, "rows": data.len() / dims, "ms": started.elapsed().as_millis() as u64 }))
}

/// Runs one models.* command; `emit` sends streamed events (download progress) to the engine.
pub fn handle(command: &str, params: &Value, emit: &dyn Fn(Value)) -> Result<Value, String> {
    match command {
        "models.embed" => embed(params),
        "models.extract_entities" => extract_entities(params),
        "models.generate_json" => generate_json(params),
        "models.generate" => generate(params),
        "models.status" => Ok(status()),
        "models.knn" => nearest_rows(params),
        "models.values_append" => values::append(params),
        "models.values_search" => values::search(params),
        "models.values_has" => values::has(params),
        "models.values_stats" => values::stats(params),
        "models.values_close" => Ok(values::close(params)),
        "models.unload" => Ok(unload(params)),
        "models.install" => install(params, emit),
        "models.verify" => verify(params, emit),
        "models.cancel" => {
            download::cancel(Path::new(params.get("dest").and_then(Value::as_str).ok_or("Missing dest.")?));
            Ok(json!({}))
        }
        "models.remove" => download::remove(Path::new(params.get("path").and_then(Value::as_str).ok_or("Missing path.")?)),
        other => Err(format!("The app doesn't know {other:?}.")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn status_reports_tier_memory_and_runtimes() {
        let s = handle("models.status", &json!({}), &|_| {}).unwrap();
        assert!(["8gb", "16gb", "24gb", "32gb"].contains(&s["tier"].as_str().unwrap()));
        assert!(s["totalMemory"].as_u64().unwrap() > 0);
        assert_eq!(s["runtimes"]["onnx"], true);
    }

    #[test]
    fn refuses_to_load_without_room() {
        assert!(ensure_room("embedding model", 1 << 30, &|| 8 << 30).is_ok());
        let e = ensure_room("language model", 3 << 30, &|| 2 << 30).unwrap_err();
        assert!(e.contains("Not enough free memory to load the language model") && e.contains("4.0 GB") && e.contains("2.0 GB is free"), "{e}");
    }

    #[test]
    fn the_35b_model_waits_for_room_on_a_busy_mac() {
        // Qwen3.6 35B-A3B (20.5 GB file): its need, with the context and buffers, is refused with 16 GB free and loads
        // with 26 GB free (the 1 GB headroom kept for macOS, the window and the engine).
        let file: u64 = 20_542_732_576;
        let need = file + (512 << 20) + file / 16;
        assert!(ensure_room("language model", need, &|| 16 << 30).unwrap_err().contains("Not enough free memory"));
        assert!(ensure_room("language model", need, &|| 26 << 30).is_ok());
    }

    #[test]
    fn memory_needed_follows_the_files() {
        let f = std::env::temp_dir().join(format!("climbos-model-size-{}", std::process::id()));
        std::fs::write(&f, vec![0u8; 1 << 20]).unwrap();
        assert_eq!(memory_needed("llm", &[f.as_path()]), (1 << 20) + (512 << 20) + (1 << 16));
        assert_eq!(memory_needed("onnx", &[f.as_path()]), (2 << 20) + (350 << 20));
        let _ = std::fs::remove_file(&f);
    }

    #[test]
    fn knn_round_trips_through_base64() {
        use base64::Engine as _;
        let b64 = base64::engine::general_purpose::STANDARD;
        let rows: [[i8; 2]; 3] = [[127, 0], [120, 30], [0, 127]];
        let bytes: Vec<u8> = rows.iter().flatten().map(|&x| x as u8).collect();
        let r = handle("models.knn", &json!({ "vectors": b64.encode(&bytes), "dims": 2, "k": 1, "threads": 2 }), &|_| {}).unwrap();
        let idx: Vec<u32> = b64.decode(r["neighbours"].as_str().unwrap()).unwrap().chunks(4).map(|c| u32::from_le_bytes(c.try_into().unwrap())).collect();
        assert_eq!(idx, vec![1, 0, 1]);
        assert_eq!(r["rows"], 3);
        assert!(handle("models.knn", &json!({ "vectors": b64.encode([1u8, 2, 3]), "dims": 2 }), &|_| {}).is_err());
    }

    #[test]
    fn refuses_missing_files_and_bad_destinations() {
        let e = handle("models.embed", &json!({ "onnx": "/nope/model.onnx", "tokenizer": "/nope/t.json", "texts": ["a"] }), &|_| {}).unwrap_err();
        assert!(e.contains("isn't installed"), "{e}");
        let e = handle("models.install", &json!({ "url": "https://x/y", "sha256": "0".repeat(64), "size": 1, "dest": "/tmp/elsewhere/file" }), &|_| {}).unwrap_err();
        assert!(e.contains("models folder"), "{e}");
        assert!(handle("models.nope", &json!({}), &|_| {}).is_err());
        let e = handle("models.verify", &json!({ "path": "/tmp/elsewhere/file", "sha256": "0".repeat(64), "size": 1 }), &|_| {}).unwrap_err();
        assert!(e.contains("models folder"), "{e}");
    }

    #[test]
    fn model_files_need_a_recorded_checksum() {
        let d = std::env::temp_dir().join(format!("climbos-pin-test-{}", std::process::id()));
        let file = d.join("models/x").join("b".repeat(64)).join("model.gguf");
        std::fs::create_dir_all(file.parent().unwrap()).unwrap();
        std::fs::write(&file, b"x").unwrap();
        let p = json!({ "gguf": file.display().to_string() });
        let e = model_path_with(&p, "gguf", true).unwrap_err();
        assert!(e.contains("no recorded checksum"), "{e}");
        // The models CLI (quality gates) reads its own cache without pins.
        assert!(model_path_with(&p, "gguf", false).is_ok());
        let _ = std::fs::remove_dir_all(&d);
    }

    /// With the real models downloaded (CLIMBOS_TEST_MODELS=<folder with <name>/<sha>/files>), checks each runs.
    #[test]
    fn real_models_when_available() {
        let Some(root) = std::env::var_os("CLIMBOS_TEST_MODELS").map(PathBuf::from) else { return };
        // The test cache has no pins (as for the models CLI).
        set_require_pins(false);
        let find = |name: &str, file: &str| -> Option<String> {
            std::fs::read_dir(root.join(name)).ok()?.flatten().map(|d| d.path().join(file)).find(|p| p.is_file()).map(|p| p.display().to_string())
        };
        if let (Some(onnx), Some(tok)) = (find("e5-small", "model.onnx"), find("e5-small", "tokenizer.json")) {
            let r = handle("models.embed", &json!({ "onnx": onnx, "tokenizer": tok, "texts": ["query: chief executive officer", "passage: CEO", "passage: dental hygienist"] }), &|_| {}).unwrap();
            let v: Vec<Vec<f64>> = serde_json::from_value(r["vectors"].clone()).unwrap();
            let dot = |a: &[f64], b: &[f64]| a.iter().zip(b).map(|(x, y)| x * y).sum::<f64>();
            assert_eq!(v[0].len(), 384);
            assert!(dot(&v[0], &v[1]) > dot(&v[0], &v[2]), "CEO is nearer chief executive than a hygienist is");
        }
        if let (Some(onnx), Some(tok)) = (find("gliner-multi", "model.onnx"), find("gliner-multi", "tokenizer.json")) {
            let r = handle(
                "models.extract_entities",
                &json!({ "onnx": onnx, "tokenizer": tok, "text": "Our team: Mandy Lam, Chief Financial Officer, and Mark Krog, Vice President of Sales.", "labels": ["person", "job title"] }),
                &|_| {},
            )
            .unwrap();
            let names: Vec<&str> = r["entities"].as_array().unwrap().iter().filter(|e| e["label"] == "person").map(|e| e["text"].as_str().unwrap()).collect();
            assert!(names.contains(&"Mandy Lam") && names.contains(&"Mark Krog"), "{r}");
        }
        #[cfg(target_os = "macos")]
        if let Some(gguf) = find("qwen3-1.7b", "model.gguf") {
            let schema = json!({ "type": "object", "properties": { "people": { "type": "array", "items": { "type": "object", "properties": { "name": { "type": "string" }, "title": { "type": "string" } }, "required": ["name", "title"] } } }, "required": ["people"] });
            let r = handle("models.generate_json", &json!({ "gguf": gguf, "prompt": "List the people and their job titles.\n\nText: Jane Roe is our CEO. John Doe leads sales as Head of Sales.", "schema": schema, "maxTokens": 128 }), &|_| {}).unwrap();
            let people = r["json"]["people"].as_array().unwrap();
            assert!(people.iter().any(|p| p["name"] == "Jane Roe"), "{r}");
        }
        // A chat answer with timings from a Qwen3.5 model, then unloading gives the slot back.
        #[cfg(target_os = "macos")]
        if let Some(gguf) = find("qwen3.5-2b", "model.gguf") {
            let r = handle("models.generate", &json!({ "gguf": gguf, "messages": [{ "role": "user", "content": "Name one colour." }], "maxTokens": 16 }), &|_| {}).unwrap();
            assert!(!r["text"].as_str().unwrap().trim().is_empty(), "{r}");
            assert!(r["firstTokenMs"].as_u64().unwrap() > 0 && r["tokens"].as_u64().unwrap() > 0, "{r}");
            assert!(loaded().iter().any(|l| l["kind"] == "llm"));
            unload(&json!({ "kind": "llm" }));
            assert!(!loaded().iter().any(|l| l["kind"] == "llm"));
        }
        // As the app does on quit (lib.rs): with a model still loaded, the process aborts as it exits.
        unload_all();
    }
}
