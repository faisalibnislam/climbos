//! The Directory's AI clean-up in the Mac app (src/engine/directory/ai-clean/*): the directory_ai_clean job, the
//! one-time move of machine results out of Postgres, Admin › Directory › AI clean-up's RPCs, the schema, and the
//! search overlay (flagged rows hidden by default; the clean-up's company names and industries used).
//!
//! The rules, the value cache and the overlay files are the crate's (climbos_directory::aiclean); this part has what
//! needs Postgres and the app: people's decisions, the job's progress, the RPCs and the hooks into search.

use std::path::PathBuf;
use std::sync::{Arc, Mutex, Once};

use climbos_directory::aiclean::models::{CleanModels, Has};
use climbos_directory::aiclean::overlay::AiCleanLayer;
use climbos_directory::aiclean::Field;

use super::local::{add_local_sql, add_open_hook, LocalDirectory};
use super::merged::DirectoryModel;
use super::search::{set_overlay, SearchOverlay};

pub mod effective;
pub mod job;
pub mod models;
pub mod moves;
pub mod rpc;
pub mod schema;
#[cfg(test)]
mod move_tests;
#[cfg(test)]
mod tests;

/// The local models for a run (None when they can't run here: the rules' answers stand).
pub type ModelsFn = Arc<dyn Fn() -> Option<Arc<dyn CleanModels>> + Send + Sync>;
/// Why model work should wait right now (in use, battery, memory), or None.
pub type ThrottleFn = Arc<dyn Fn() -> Option<String> + Send + Sync>;
/// The Background work pace for a run (bgwork.rs): `true` when the person started it (full speed), `false` for the
/// run queued after an import (this Mac's Background work setting).
pub type PaceFn = Arc<dyn Fn(bool) -> (crate::bgwork::Decision, crate::bgwork::Pace) + Send + Sync>;
/// Hands on the e5 title vectors a run works out (titles without "query: "), for smart search's title store.
pub type ShareFn = Arc<dyn Fn(&[String], &[Vec<f32>]) + Send + Sync>;

/// What the job and the RPCs use from the rest of the app (the TypeScript AiCleanDeps and AiCleanRpcDeps).
#[derive(Clone)]
pub struct AiCleanDeps {
    pub models: Option<ModelsFn>,
    pub throttle: Option<ThrottleFn>,
    /// How fast the model phases go (None: full speed, never slowed).
    pub pace: Option<PaceFn>,
    pub share_title_vectors: Option<ShareFn>,
    /// Which local models this Mac has (for the page's note), when known.
    pub models_installed: Option<Arc<dyn Fn() -> Option<Has> + Send + Sync>>,
    pub progress_every_ms: u64,
    /// Values Qwen looks at per field and run (the most-used ones).
    pub qwen_max: Option<usize>,
    /// Values per chunk read from the collected files.
    pub chunk: Option<usize>,
    /// How long to wait between throttle checks while paused.
    pub pause_ms: Option<u64>,
    /// Values per model batch (default 256 for e5, 16 for GLiNER).
    pub model_batch: Option<usize>,
    /// Values per model batch for a field, asked before every batch (the "plugged in and idle" profile's seam).
    pub batch_for: Option<Arc<dyn Fn(Field) -> Option<usize> + Send + Sync>>,
    /// Values per cache file in the rules phase (default 50,000) and in the models phase (default 5,000).
    pub flush_rules: Option<usize>,
    pub flush_models: Option<usize>,
}

impl Default for AiCleanDeps {
    fn default() -> Self {
        AiCleanDeps {
            models: None,
            throttle: None,
            pace: None,
            share_title_vectors: None,
            models_installed: None,
            progress_every_ms: 2000,
            qwen_max: None,
            chunk: None,
            pause_ms: None,
            model_batch: None,
            batch_for: None,
            flush_rules: None,
            flush_models: None,
        }
    }
}

static DEPS: Mutex<Option<AiCleanDeps>> = Mutex::new(None);

/// The app's models, throttle and title-vector hand-off for the clean-up (until set: rules only, never paused).
pub fn set_deps(d: AiCleanDeps) {
    *DEPS.lock().unwrap_or_else(|e| e.into_inner()) = Some(d);
}

pub fn deps() -> AiCleanDeps {
    DEPS.lock().unwrap_or_else(|e| e.into_inner()).clone().unwrap_or_default()
}

// ------------------------------------------------------------------------------------------------ the layer

static LAYERS: Mutex<Vec<(PathBuf, Arc<AiCleanLayer>)>> = Mutex::new(Vec::new());

/// The clean-up's files beside a Directory (<directory>/aiclean; merged.ts `dm.clean`), attached to the model's search
/// table and reload on first use.
pub fn layer_of(model: &DirectoryModel) -> Arc<AiCleanLayer> {
    let root = model.store.root.join("aiclean");
    let layer = {
        let mut list = LAYERS.lock().unwrap_or_else(|e| e.into_inner());
        match list.iter().find(|(r, _)| *r == root) {
            Some((_, l)) => l.clone(),
            None => {
                let l = Arc::new(AiCleanLayer::new(&root));
                list.push((root, l.clone()));
                l
            }
        }
    };
    let mut overlay = model.search.overlay.lock().unwrap_or_else(|e| e.into_inner());
    if overlay.is_none() {
        // The applied suggestions reach searches through the search table's rows; a backup restore reloads the files.
        let l = layer.clone();
        *overlay = Some(Arc::new(move || l.sql()));
        let l = layer.clone();
        *model.on_reload.lock().unwrap_or_else(|e| e.into_inner()) = Some(Arc::new(move || l.reload()));
    }
    layer
}

/// At open: the layer attached, and a job queued when Postgres still holds machine results (moves.rs).
fn on_open(dir: &Arc<LocalDirectory>) {
    layer_of(&dir.model);
    if let Err(e) = moves::queue_ai_clean_move(&dir.pg, true) {
        (dir.log)("warn", "ai clean-up move: not queued", &serde_json::json!({ "error": e.message }));
    }
}

/// Searches: flagged rows left out unless asked for, and the clean-up's company names and industries.
fn search_overlay(model: &DirectoryModel) -> SearchOverlay {
    let l = layer_of(model);
    let o = l.sql();
    SearchOverlay { flags: l.flags_sql(), company: o.as_ref().and_then(|o| o.company.clone()), industry: o.and_then(|o| o.industry) }
}

/// The schema, the open hook, the search overlay, the directory_ai_clean job and the RPCs (one line in routes.rs).
pub fn register(r: &mut crate::api::Router) {
    static ONCE: Once = Once::new();
    ONCE.call_once(|| {
        add_local_sql(&format!("{}\n{}", schema::AI_CLEAN_SQL, schema::AI_CLEAN_GRANTS_SQL));
        add_open_hook(on_open);
        set_overlay(Some(Arc::new(search_overlay)));
    });
    super::rpc::register_job("directory_ai_clean", true, |dir, payload, ctx| job::run(dir, payload, ctx, &deps()));
    rpc::register(r);
}
