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

// Search, RPCs, enrichment, bulk and undo (search.ts, rpc.ts, enrich.ts, enrich-now.ts, bulk.ts, unmerge.ts, disk.ts,
// remove-empty.ts, import-space.ts): the Directory's RPC overrides and the jobs they queue.
pub mod bulk;
// Company names from the company's own website (owner's report 2026-12-06): Enrich, Find company name, add to leads, background.
pub mod company_names;
pub mod saved_alerts;
pub mod disk;
pub mod edit_values;
pub mod enrich;
pub mod enrich_now;
pub mod import_space;
pub mod remove_empty;
pub mod rpc;
pub mod rpc_admin;
#[cfg(test)]
mod rpc_admin_tests;
pub mod rpc_import;
// The app's wiring for an open Directory: AI clean-up models, enrichment helpers, the run gate, the launch check.
pub mod wiring;
pub mod rpc_merge;
#[cfg(test)]
pub mod rpc_testkit;
pub mod search;
#[cfg(test)]
mod search_legacy;
#[cfg(test)]
mod search_bench;
pub mod search_cache;
pub mod search_counts;
pub mod search_gate;
pub mod search_filters;
pub mod unmerge;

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
pub mod recheck;
pub mod dup_ai;
#[cfg(test)]
mod import_tests;

// AI clean-up (src/engine/directory/ai-clean/*): the directory_ai_clean job, the move of machine results out of
// Postgres, Admin › Directory › AI clean-up's RPCs and the search overlay.
pub mod ai_clean;
