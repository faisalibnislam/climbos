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
pub mod dup_ai;
pub mod junk;
pub mod keys;
pub mod mail_hosts_data;
pub mod matching;
pub mod merged;
pub mod searchtable;
pub mod taxonomy;
#[cfg(test)]
mod model_tests;
#[cfg(test)]
pub mod testkit;

// Readers, sources and databases (src/engine/directory/{normalise,chunks,sources,pg-restore,overture,working-space,
// xlsx-write}.ts): the import's row clean-up and the fields it reads value by value, chunk files and file sources,
// pg_restore, Overture, the working space, and the small .xlsx writer for tests.
pub mod chunks;
pub mod fields;
pub mod normalise;
pub mod normalise_data;
pub mod overture;
pub mod pg_restore;
pub mod places;
pub mod sources;
pub mod working_space;
#[cfg(any(test, feature = "xlsx-write"))]
pub mod xlsx_write;

pub use duckdb::{Boost, Duck, DuckConn, DuckOptions};
pub use store::{DirectoryStore, Manifest, Totals};
