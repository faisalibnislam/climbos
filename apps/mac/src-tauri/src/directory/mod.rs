//! The Directory in Rust, the app's side (src/engine/directory/*, moving off Node for 1.5.00,
//! docs/native-rust-plan.md section 3): the parts that need Postgres (jobs, change rows, datasets, RPCs) on top of the
//! DuckDB, Parquet and model code in the directory crate (climbos_directory::local).
//!
//! Everything here is blocking: jobs run on their own threads and RPCs in spawn_blocking (pg.rs).

pub mod local;
pub mod pg;
pub mod routes;
pub mod types;

pub use local::LocalDirectory;

// Model (merged.ts and its parts)
pub mod linkedin_review;
pub mod links;
pub mod merged;
#[cfg(test)]
mod model_tests;

// Readers, sources and databases (src/engine/directory/{databases,secrets,sources}.ts): saved live-database
// connections and their reading, Keychain passwords, and the entry point that opens any source.
pub mod databases;
pub mod secrets;
pub mod sources;

#[cfg(test)]
pub mod testing;

// Import and the other jobs (src/engine/directory/{import,lanes,delete-job,promote,company-import,check}.ts and
// index.ts's tasks): the directory_import, directory_delete, directory_promote_extras and directory_company_import
// jobs on the Rust job runner, their two lanes, and the launch check.
pub mod check;
pub mod company_import;
pub mod delete_job;
pub mod import;
pub mod jobs;
pub mod lanes;
pub mod promote;
#[cfg(test)]
mod import_tests;
