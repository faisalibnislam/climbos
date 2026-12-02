//! The Directory itself, in Rust (src/engine/directory/*, moving off Node for 1.5.00, docs/native-rust-plan.md
//! section 3): the DuckDB manager with its caps, boost and disk watch (duckdb.rs), shared SQL (sql.rs), the people's
//! files and manifest (store.rs), the merge model (model.rs) and the schema stubs (schema.rs). The parts that need
//! Postgres (jobs, change rows, RPCs) live in the app (src-tauri/src/directory/) and build on these.

pub mod duckdb;
pub mod limits;
pub mod model;
pub mod names_data;
pub mod schema;
pub mod sql;
pub mod store;

// Model (merged.ts and its parts)
pub mod companies;
pub mod keys;
pub mod matching;
pub mod merged;
pub mod searchtable;
pub mod taxonomy;
#[cfg(test)]
mod model_tests;
#[cfg(test)]
pub mod testkit;

pub use duckdb::{Boost, Duck, DuckConn, DuckOptions};
pub use store::{DirectoryStore, Manifest, Totals};
