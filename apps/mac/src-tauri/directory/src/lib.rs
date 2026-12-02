//! climbOS Directory in Rust (docs/mac-architecture-plan.md stage 2): the
//! engine's DuckDB (duck.rs, on duckdb-rs), the import readers, the clean-up
//! rules and the Tantivy search index. The Tauri shell answers these commands
//! for the engine over its stdin/stdout (`{"event":"shell",…}`, see
//! src/engine/shell.ts); `climbos-dirhost` answers the same lines on its own
//! for the engine's tests and the bench.

use std::sync::Arc;

use serde_json::Value;

pub mod aiclean;
pub mod boost;
pub mod clean;
pub mod duck;
pub mod engine;
pub mod local;
pub mod sources;
pub mod text_index;

/// Sends a streamed event to the engine (`shell.event` with a `topic`).
pub type Emit = Arc<dyn Fn(Value) + Send + Sync>;

/// True for the commands this module answers.
pub fn handles(command: &str) -> bool {
    command.starts_with("duck.") || command.starts_with("dir.")
}

/// Answers one command (on the caller's thread: a statement can take minutes).
pub fn handle(command: &str, params: &Value, emit: &Emit) -> Result<Value, String> {
    match command.split_once('.') {
        Some(("duck", op)) => duck::handle(op, params),
        Some(("dir", rest)) => match rest.split_once('.').map_or(rest, |(group, _)| group) {
            // The clean-up rules (packages/leads/src/clean in Rust): dir.fill_lookups, dir.clean.*.
            "clean" | "fill_lookups" => clean::handle(rest, params),
            // Import readers: dir.source.preview|open|next|close.
            "source" => sources::handle(rest, params, emit),
            // The Tantivy keyword and name index: dir.index.*.
            "index" => text_index::handle(rest, params, emit),
            _ => Err(format!("The app doesn't know {command:?}.")),
        },
        _ => Err(format!("The app doesn't know {command:?}.")),
    }
}
