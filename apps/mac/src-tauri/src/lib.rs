//! climbOS for Mac: one Rust process, native PostgreSQL and the web interface (docs/native-rust-plan.md, 1.5.00).
//!
//! The app starts PostgreSQL (postgres.rs; the one-time move from PGlite's folder is postgres_move.rs), then the
//! runtime (runtime/: team sync, sign-in, the launch steps), the job runner (api/jobs.rs, tasks/), the models manager
//! (native_models.rs) and the rest. The main window shows the launch screen (apps/mac/src/ui, on tauri://) until
//! someone is signed in, then the interface on the app's own `climbos://` scheme (app_scheme.rs): its files from the
//! bundle, `/rest`, `/auth` and `/storage` from the Rust gateway (gateway/), and every `/__climbos/…` endpoint and RPC
//! override from the Rust API (api/). The web interface draws the whole window; native code does menus, window
//! buttons, drag, the menu bar icon, panels and OS services (desktop/). No Node process and no background window.

// The Mac app's shell (Tauri window, start-up and quit), and its entry point.
#[cfg(feature = "app")]
mod shell;
#[cfg(feature = "app")]
pub use shell::run;
#[cfg(feature = "app")]
pub(crate) use shell::{quit_cleanly, window_event};

/// The app's handle: Tauri's in the Mac app. The headless engine has no app, so its stand-in has no values: every
/// `Option<AppHandle>` there is None and code that needs a real app is only built with feature `app`.
#[cfg(feature = "app")]
pub use tauri::AppHandle;
#[cfg(not(feature = "app"))]
#[derive(Clone, Debug)]
pub enum AppHandle {}

// The async runtime (Tauri's in the app, its own in the engine).
pub mod rt;
// JavaScript number rules (Math.round, toFixed, JSON numbers) shared by the job kinds.
pub mod jsnum;
// The headless cloud engine (src/bin/climbos-engine.rs, feature `engine`): PostgreSQL, team sync as the cloud device,
// the sending lease and the cloud job kinds, without Tauri. Built in the app too, so its tests run with the others.
pub mod engine;

#[cfg(feature = "app")]
mod alerts;
// climbOS's API in Rust: the climbos:// endpoints, caller auth, the job runner (api/, native-api).
pub mod api;
// Keeps macOS from napping the app while work the person started runs (NSProcessInfo activity).
pub mod activity;
pub mod fd_limit;
#[cfg(feature = "app")]
mod app_feel;
#[cfg(feature = "app")]
mod app_scheme;
#[cfg(feature = "app")]
pub mod bgwork;
#[cfg(feature = "app")]
mod compute;
mod datalock;
// Admin › Data in Rust (src/data/, native-data branch).
#[cfg(feature = "app")]
pub mod data;
// Native PostgreSQL: the server (postgres.rs), the one-time move from PGlite (postgres_move.rs) and the database
// service everything else uses (db/).
pub mod db;
// The Directory in Rust (src/directory/, native-directory).
#[cfg(feature = "app")]
pub mod directory;
// The local Supabase stand-in in Rust (/rest/v1, /auth/v1, /storage/v1; gateway/mod.rs), native-gateway.
pub mod gateway;
mod postgres;
mod postgres_move;
/// The interface track (docs/native-rust-plan.md section 5): menus, window chrome, the bridge, menu bar icon, Quick Add,
/// Share and drag-out. Its hooks below are marked "desktop".
#[cfg(feature = "app")]
mod desktop;
// climbOS never loads LinkedIn pages (G17): the one check every web request asks.
pub mod linkedin_guard;
mod logfile;
mod mdns;
mod mail;
mod net;
#[cfg(feature = "app")]
mod net_tls;
/// Local AI models for enrichment (stage 2b); public for the models CLI (src/bin/climbos-models.rs).
#[cfg(feature = "app")]
pub mod models;
#[cfg(feature = "app")]
mod page_reader;
mod perf;
#[cfg(feature = "app")]
mod updates;
// The job kinds in Rust (native/1.5 Phase 3b-2, native-jobs): tasks/, registered with the job runner.
pub mod tasks;
// Team sync, sign-in and the runtime's lifecycle in Rust (docs/native-rust-plan.md Phase 3b-1, branch native-sync).
pub mod sync;
pub mod account;
pub mod runtime;
// --- native-models slice: error tracking, alerts notifier, smart search (docs/native-rust-plan.md section 3) ---
#[cfg(feature = "app")]
mod alert_notifier;
#[cfg(feature = "app")]
pub mod compute_api;
#[cfg(feature = "app")]
mod error_tracking;
#[cfg(feature = "app")]
pub mod native_models;
#[cfg(feature = "app")]
pub mod query;
#[cfg(feature = "app")]
pub mod ranks_auto;
#[cfg(feature = "app")]
pub mod search;
// Connect Claude: the local MCP server and its `climbOS mcp` bridge (G37).
#[cfg(feature = "app")]
pub mod mcp;
// --- end native-models slice ---

