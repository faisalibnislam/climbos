//! Value-vector stores for smart search (apps/mac/src/engine/search/values.ts): e5 vectors of distinct values in
//! one mapped file per kind under <data>/search/values/<kind>/ (models/values.rs, called directly), never one per
//! Directory person. Values are embedded as e5 "query:" text, int8 like the topic groups, a few dozen at a time in
//! the background ([`ValueIndexer`]).
//!
//! Shared with the Directory's AI clean-up: same model (e5-small), same text ("query: <value>", trimmed), same int8
//! scale (x127). The clean-up hands the title vectors it works out to [`ValueVectors::add_embedded`], so a title is
//! embedded once for both.

use std::path::PathBuf;
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};

use base64::Engine as _;
use regex::Regex;
use serde_json::{json, Value};

use crate::api::BoxFuture;
use crate::models::values as store;

use super::js;
use super::meaning::{Nearest, NearestValue};
use super::topics::{quantize, TOPIC_DIMS};

/// Embeds texts with e5 (unit vectors); None when the model isn't installed or the step is off.
pub type Embed = Arc<dyn Fn(Vec<String>) -> BoxFuture<Option<Vec<Vec<f32>>>> + Send + Sync>;

/// e5 through the models module (models.embed), on a blocking thread: the embedder the search and the indexer use
/// once the models manager has found the installed e5-small files.
pub fn e5_embed(onnx: PathBuf, tokenizer: PathBuf) -> Embed {
    Arc::new(move |texts: Vec<String>| {
        let (onnx, tokenizer) = (onnx.clone(), tokenizer.clone());
        Box::pin(async move {
            let params = json!({ "onnx": onnx, "tokenizer": tokenizer, "texts": texts });
            let out = tokio::task::spawn_blocking(move || crate::models::handle("models.embed", &params, &|_| {})).await.ok()?.ok()?;
            serde_json::from_value(out.get("vectors")?.clone()).ok()
        })
    })
}

/// Runs a value store call (file reads and writes under a lock) off the async threads.
async fn blocking<F: FnOnce() -> Result<Value, String> + Send + 'static>(f: F) -> Result<Value, String> {
    tokio::task::spawn_blocking(f).await.map_err(|e| e.to_string())?
}

/// "  a   b " → "a b" (values.ts: `v.replace(/\s+/g, " ").trim()`).
fn tidy(v: &str) -> String {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"\s+").unwrap()).replace_all(v, " ").trim().to_string()
}

fn int8_base64(vectors: &[Vec<f32>]) -> String {
    let bytes: Vec<u8> = vectors.iter().flat_map(|v| quantize(v)).map(|x| x as u8).collect();
    base64::engine::general_purpose::STANDARD.encode(bytes)
}

/// Where the indexer and the search RPCs write what went wrong.
pub type Log = Arc<dyn Fn(&str) + Send + Sync>;

/// The paused signal a pause hook returns: the pass stops quietly.
#[derive(Debug)]
pub struct Paused;

pub struct ValueVectors {
    data_dir: PathBuf,
    embed: Embed,
}

impl ValueVectors {
    pub fn new(data_dir: PathBuf, embed: Embed) -> ValueVectors {
        ValueVectors { data_dir, embed }
    }

    pub fn dir(&self, kind: &str) -> PathBuf {
        self.data_dir.join("search").join("values").join(kind)
    }

    /// The nearest stored values of each query, best first, at least `floor` similar.
    pub async fn nearest(&self, kind: &str, queries: &[String], k: usize, floor: f64) -> Result<Vec<Vec<NearestValue>>, String> {
        let texts: Vec<String> = queries.iter().map(|q| format!("query: {}", js::cut16(q.trim(), 200))).collect();
        let Some(vectors) = (self.embed)(texts).await else { return Ok(queries.iter().map(|_| vec![]).collect()) };
        let params = json!({ "dir": self.dir(kind), "dims": TOPIC_DIMS, "queries": int8_base64(&vectors), "k": k, "floor": floor });
        let r = blocking(move || store::search(&params)).await?;
        Ok(r["hits"]
            .as_array()
            .map(|lists| {
                lists.iter().map(|l| l.as_array().map(|hs| hs.iter().map(|h| NearestValue { value: h["value"].as_str().unwrap_or("").to_string(), score: h["score"].as_f64().unwrap_or(0.0) }).collect()).unwrap_or_default()).collect()
            })
            .unwrap_or_default())
    }

    /// This store's nearest, as smart search's meaning step calls it.
    pub fn nearest_fn(self: &Arc<Self>) -> Nearest {
        let me = self.clone();
        Arc::new(move |kind, queries, k, floor| {
            let me = me.clone();
            Box::pin(async move { me.nearest(kind, &queries, k, floor).await })
        })
    }

    async fn has(&self, kind: &str, values: &[String]) -> Result<Vec<bool>, String> {
        let params = json!({ "dir": self.dir(kind), "dims": TOPIC_DIMS, "values": values });
        let r = blocking(move || store::has(&params)).await?;
        Ok(r["has"].as_array().map(|a| a.iter().map(|b| b.as_bool().unwrap_or(false)).collect()).unwrap_or_default())
    }

    async fn append(&self, kind: &str, values: &[String], vectors: &[Vec<f32>]) -> Result<(), String> {
        let params = json!({ "dir": self.dir(kind), "dims": TOPIC_DIMS, "values": values, "vectors": int8_base64(vectors) });
        blocking(move || store::append(&params)).await.map(|_| ())
    }

    /// Adds the values not stored yet; returns how many were embedded. `pause` runs after each batch (Err stops).
    pub async fn add<P>(&self, kind: &str, values: &[String], batch: usize, mut pause: P) -> Result<usize, AddError>
    where
        P: FnMut() -> BoxFuture<Result<(), Paused>>,
    {
        let mut clean: Vec<String> = Vec::new();
        let mut seen = std::collections::HashSet::new();
        for v in values {
            let t = tidy(v);
            if !t.is_empty() && js::len16(&t) <= 300 && seen.insert(t.clone()) {
                clean.push(t);
            }
        }
        let mut added = 0;
        for page in clean.chunks(2_000) {
            let has = self.has(kind, page).await.map_err(AddError::Failed)?;
            let missing: Vec<String> = page.iter().enumerate().filter(|(j, _)| !has.get(*j).copied().unwrap_or(false)).map(|(_, v)| v.clone()).collect();
            for part in missing.chunks(batch.max(1)) {
                let Some(vectors) = (self.embed)(part.iter().map(|v| format!("query: {v}")).collect()).await else { return Ok(added) };
                self.append(kind, part, &vectors).await.map_err(AddError::Failed)?;
                added += part.len();
                pause().await.map_err(|_| AddError::Paused)?;
            }
        }
        Ok(added)
    }

    /// Adds values someone else already embedded the same way (e5-small, "query: <value>", unit vectors). Values
    /// already stored, or not written as this store keeps them (trimmed, single spaces, 300 characters at most), are
    /// left out.
    pub async fn add_embedded(&self, kind: &str, values: &[String], vectors: &[Vec<f32>]) -> Result<usize, String> {
        let mut seen = std::collections::HashSet::new();
        let unique: Vec<(String, Vec<f32>)> = values
            .iter()
            .zip(vectors.iter())
            .filter(|(v, _)| **v == tidy(v) && !v.is_empty() && js::len16(v) <= 300)
            .filter(|(v, _)| seen.insert((*v).clone()))
            .map(|(v, x)| (v.clone(), x.clone()))
            .collect();
        if unique.is_empty() {
            return Ok(0);
        }
        let names: Vec<String> = unique.iter().map(|(v, _)| v.clone()).collect();
        let has = self.has(kind, &names).await?;
        let missing: Vec<&(String, Vec<f32>)> = unique.iter().enumerate().filter(|(j, _)| !has.get(*j).copied().unwrap_or(false)).map(|(_, p)| p).collect();
        if missing.is_empty() {
            return Ok(0);
        }
        let vs: Vec<String> = missing.iter().map(|p| p.0.clone()).collect();
        let xs: Vec<Vec<f32>> = missing.iter().map(|p| p.1.clone()).collect();
        self.append(kind, &vs, &xs).await?;
        Ok(missing.len())
    }

    /// Lets the open stores go (the hashes of every value they keep while values are added).
    pub fn close(&self) {
        store::close(&json!({}));
    }

    /// {count, bytes, …} of one kind's store.
    pub async fn stats(&self, kind: &str) -> Result<Value, String> {
        let params = json!({ "dir": self.dir(kind), "dims": TOPIC_DIMS });
        blocking(move || store::stats(&params)).await
    }
}

#[derive(Debug)]
pub enum AddError {
    Paused,
    Failed(String),
}

// ------------------------------------------------------------------------------------------------ the indexer

/// One page of the Directory's distinct titles, most common first; `next` is the next page's cursor.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct TitlePage {
    pub values: Vec<String>,
    pub next: Option<usize>,
}

/// The Directory's distinct job titles (directory_titles.rs), read in pages, never all at once.
pub trait TitleSource: Send + Sync {
    /// Changes when the Directory's titles change: a full pass runs again.
    fn version(&self) -> String;
    fn titles(&self, after: usize, limit: usize) -> BoxFuture<Result<TitlePage, String>>;
}

/// The workspace data's distinct values by kind ("title", "signal", "tender"), in the order they're stored.
pub type SmallSource = Arc<dyn Fn() -> BoxFuture<Result<Vec<(String, Vec<String>)>, String>> + Send + Sync>;

/// Whether background model work may run now: the background gate (models/manager/background_gate.rs) lets it, the
/// models aren't paused (battery, memory pressure), smart search's step is on and e5 is installed.
pub type CanRun = Arc<dyn Fn() -> BoxFuture<bool> + Send + Sync>;

#[derive(Default)]
pub struct ValueSources {
    pub titles: Option<Arc<dyn TitleSource>>,
    pub small: Option<SmallSource>,
}

/// The standard industries and labelled titles (data/seed-values.json, exported from the TypeScript).
pub fn seed_values() -> &'static (Vec<String>, Vec<String>) {
    static S: OnceLock<(Vec<String>, Vec<String>)> = OnceLock::new();
    S.get_or_init(|| {
        let v: Value = serde_json::from_str(include_str!("data/seed-values.json")).expect("search/data/seed-values.json");
        (serde_json::from_value(v["industries"].clone()).unwrap_or_default(), serde_json::from_value(v["titles"].clone()).unwrap_or_default())
    })
}

#[derive(Default)]
struct IndexerState {
    running: bool,
    stopped: bool,
    done_version: Option<String>,
    last_pass: Option<Value>,
    generation: u64,
}

/// Fills the stores in the background: the standard industries and labelled titles once, then the workspaces' small
/// lists and the Directory's distinct titles, again when they change. A batch at a time with a pause as long as the
/// batch took (half duty), and not at all while [`CanRun`] says no.
pub struct ValueIndexer {
    vv: Arc<ValueVectors>,
    sources: ValueSources,
    can_run: CanRun,
    every: Duration,
    log: Option<Log>,
    state: Mutex<IndexerState>,
}

impl ValueIndexer {
    pub fn new(vv: Arc<ValueVectors>, sources: ValueSources, can_run: CanRun, every: Option<Duration>, log: Option<Log>) -> Arc<ValueIndexer> {
        Arc::new(ValueIndexer { vv, sources, can_run, every: every.unwrap_or(Duration::from_secs(15 * 60)), log, state: Mutex::new(IndexerState::default()) })
    }

    fn st(&self) -> std::sync::MutexGuard<'_, IndexerState> {
        self.state.lock().unwrap_or_else(|p| p.into_inner())
    }

    /// Passes now and then: the first after `delay` (a minute in the app), then every 15 minutes, until [`stop`].
    pub fn start(self: &Arc<Self>, delay: Duration) {
        let generation = {
            let mut s = self.st();
            s.stopped = false;
            s.generation += 1;
            s.generation
        };
        let me = self.clone();
        tauri::async_runtime::spawn(async move {
            tokio::time::sleep(delay).await;
            loop {
                if me.st().stopped || me.st().generation != generation {
                    return;
                }
                me.pass().await;
                tokio::time::sleep(me.every).await;
            }
        });
    }

    pub fn stop(&self) {
        let mut s = self.st();
        s.stopped = true;
        s.generation += 1;
    }

    /// The last pass: {at, added, ms, error?}.
    pub fn last_pass(&self) -> Option<Value> {
        self.st().last_pass.clone()
    }

    /// One pass; true when everything known is stored.
    pub async fn pass(&self) -> bool {
        {
            let mut s = self.st();
            if s.running {
                return false;
            }
            s.running = true;
        }
        let t0 = Instant::now();
        let mut added = 0usize;
        let out = self.pass_inner(&mut added).await;
        let now = chrono::Utc::now().timestamp_millis();
        let ms = t0.elapsed().as_millis() as u64;
        let done = match out {
            Ok(()) => {
                self.st().last_pass = Some(json!({ "at": now, "added": added, "ms": ms }));
                if added > 0 {
                    self.say(&format!("stored {added} new values in {ms} ms"));
                }
                true
            }
            Err(AddError::Paused) => false,
            Err(AddError::Failed(e)) => {
                self.st().last_pass = Some(json!({ "at": now, "added": added, "ms": ms, "error": e }));
                self.say(&format!("value indexing stopped: {e}"));
                false
            }
        };
        // The stores keep every stored value's hash while adding: let them go between passes.
        self.vv.close();
        self.st().running = false;
        done
    }

    fn say(&self, m: &str) {
        if let Some(log) = &self.log {
            log(m);
        }
    }

    async fn pass_inner(&self, added: &mut usize) -> Result<(), AddError> {
        if !(self.can_run)().await {
            return Err(AddError::Paused);
        }
        // Half duty: wait as long as the last batch took.
        let last = Arc::new(Mutex::new(Instant::now()));
        let can_run = self.can_run.clone();
        let pause = move || -> BoxFuture<Result<(), Paused>> {
            let (last, can_run) = (last.clone(), can_run.clone());
            Box::pin(async move {
                let took = last.lock().map(|l| l.elapsed()).unwrap_or_default();
                tokio::time::sleep(took.clamp(Duration::from_millis(20), Duration::from_secs(2))).await;
                if !can_run().await {
                    return Err(Paused);
                }
                if let Ok(mut l) = last.lock() {
                    *l = Instant::now();
                }
                Ok(())
            })
        };
        let (industries, titles) = seed_values();
        *added += self.vv.add("industry", industries, 64, pause.clone()).await?;
        *added += self.vv.add("title", titles, 64, pause.clone()).await?;
        if let Some(small) = &self.sources.small {
            for (kind, values) in small().await.map_err(AddError::Failed)? {
                *added += self.vv.add(&kind, &values, 64, pause.clone()).await?;
            }
        }
        if let Some(src) = &self.sources.titles {
            let version = src.version();
            if self.st().done_version.as_deref() != Some(version.as_str()) {
                let mut after = 0;
                loop {
                    let page = src.titles(after, 5_000).await.map_err(AddError::Failed)?;
                    *added += self.vv.add("title", &page.values, 64, pause.clone()).await?;
                    match page.next {
                        Some(n) => after = n,
                        None => break,
                    }
                }
                self.st().done_version = Some(version);
            }
        }
        Ok(())
    }
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use crate::search::tests::{block, scratch};

    /// A fake e5: one dimension per known word ("cio" is IT and information).
    pub fn fake_embed() -> Embed {
        const WORDS: [&str; 8] = ["it", "head", "director", "information", "plumber", "leadership", "signal", "funding"];
        Arc::new(|texts: Vec<String>| {
            Box::pin(async move {
                Some(
                    texts
                        .iter()
                        .map(|t| {
                            let mut v = vec![0f32; TOPIC_DIMS];
                            let lower = t.strip_prefix("query: ").unwrap_or(t).to_lowercase();
                            let words: Vec<&str> = lower.split(|c: char| !c.is_ascii_alphanumeric() && c != '_').collect();
                            for (i, w) in WORDS.iter().enumerate() {
                                if words.contains(w) {
                                    v[i] = 1.0;
                                }
                            }
                            if words.contains(&"cio") {
                                v[0] = 1.0;
                                v[3] = 1.0;
                            }
                            let n = v.iter().map(|x| x * x).sum::<f32>().sqrt();
                            let n = if n == 0.0 { 1.0 } else { n };
                            v.iter().map(|x| x / n).collect()
                        })
                        .collect(),
                )
            })
        })
    }

    fn no_pause() -> impl FnMut() -> BoxFuture<Result<(), Paused>> + Clone {
        || Box::pin(async { Ok(()) })
    }

    #[test]
    fn stores_distinct_values_once_and_finds_the_nearest_above_the_floor() {
        let dir = scratch("search-values");
        let vv = Arc::new(ValueVectors::new(dir.clone(), fake_embed()));
        block(async {
            let v = |s: &[&str]| s.iter().map(|x| x.to_string()).collect::<Vec<_>>();
            assert_eq!(vv.add("title", &v(&["Head of IT", "IT Director", "Head of IT", " Plumber ", "CIO"]), 64, no_pause()).await.unwrap(), 4);
            assert_eq!(vv.add("title", &v(&["Head of IT"]), 64, no_pause()).await.unwrap(), 0);
            let hits = vv.nearest("title", &v(&["IT leadership"]), 10, 0.4).await.unwrap();
            let names: Vec<&str> = hits[0].iter().map(|h| h.value.as_str()).collect();
            for want in ["Head of IT", "IT Director", "CIO"] {
                assert!(names.contains(&want), "{names:?}");
            }
            assert!(!names.contains(&"Plumber"));
            assert_eq!(vv.stats("title").await.unwrap()["count"], 4);
            // Already embedded elsewhere (the Directory's clean-up): stored without embedding again.
            let shared = ValueVectors::new(dir.clone(), Arc::new(|_| Box::pin(async { None })));
            let x = (fake_embed())(vec!["query: Funding director".into()]).await.unwrap();
            assert_eq!(shared.add_embedded("title", &v(&["Funding director", " untidy "]), &[x[0].clone(), x[0].clone()]).await.unwrap(), 1);
            assert_eq!(shared.add_embedded("title", &v(&["Funding director"]), &x).await.unwrap(), 0);
            // Without the model: nothing found, nothing added.
            assert_eq!(shared.nearest("title", &v(&["x"]), 5, 0.0).await.unwrap(), vec![Vec::<NearestValue>::new()]);
            assert_eq!(shared.add("title", &v(&["a"]), 64, no_pause()).await.unwrap(), 0);
        });
        vv.close();
        let _ = std::fs::remove_dir_all(dir);
    }

    struct Pages(Mutex<Vec<usize>>);
    impl TitleSource for Pages {
        fn version(&self) -> String {
            "v1".into()
        }
        fn titles(&self, after: usize, limit: usize) -> BoxFuture<Result<TitlePage, String>> {
            self.0.lock().unwrap().push(after);
            Box::pin(async move { Ok(if after == 0 { TitlePage { values: vec!["Head of Funding".into()], next: Some(limit) } } else { TitlePage { values: vec!["Plumber".into()], next: None } }) })
        }
    }

    #[test]
    fn indexes_only_when_the_models_may_run_and_pages_through_the_directorys_titles() {
        let dir = scratch("search-indexer");
        let vv = Arc::new(ValueVectors::new(dir.clone(), fake_embed()));
        let may = Arc::new(std::sync::atomic::AtomicBool::new(false));
        let pages = Arc::new(Pages(Mutex::new(vec![])));
        let may2 = may.clone();
        let small: SmallSource = Arc::new(|| Box::pin(async { Ok(vec![("signal".to_string(), vec!["Acme raised funding".to_string()])]) }));
        let ix = ValueIndexer::new(
            vv.clone(),
            ValueSources { titles: Some(pages.clone()), small: Some(small) },
            Arc::new(move || {
                let m = may2.load(std::sync::atomic::Ordering::Relaxed);
                Box::pin(async move { m })
            }),
            None,
            None,
        );
        block(async {
            assert!(!ix.pass().await);
            assert!(!vv.dir("title").exists());
            may.store(true, std::sync::atomic::Ordering::Relaxed);
            assert!(ix.pass().await);
            assert_eq!(*pages.0.lock().unwrap(), vec![0, 5000]);
            let values = |k: &str| std::fs::read_to_string(vv.dir(k).join("values.txt")).unwrap_or_default();
            assert!(values("title").contains("Head of Funding\n") && values("title").contains("Plumber\n"));
            assert_eq!(values("signal"), "Acme raised funding\n");
            assert!(values("industry").lines().count() > 100);
            // Same Directory version: not read again.
            assert!(ix.pass().await);
            assert_eq!(*pages.0.lock().unwrap(), vec![0, 5000]);
            assert_eq!(ix.last_pass().unwrap()["added"], 0);
        });
        ix.stop();
        let _ = std::fs::remove_dir_all(dir);
    }
}
