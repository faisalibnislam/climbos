//! Team sync in Rust (docs/native-rust-plan.md Phase 3, "sync with the team and cloud"): the port of the background
//! window's apps/mac/src/engine/sync/*. Same wire formats as 1.2.x, so a Mac on 1.5 syncs with teammates still on
//! 1.2.x and with the relay (apps/relay):
//! - [`crypto`]: the team, its keys, seal/open (team-core.ts);
//! - [`store`]: capture triggers, the change log, applying a peer's changes (store.ts);
//! - [`lan`]: sync over the local network, its HTTP server and client, mDNS (lan-core.ts, window/lan.ts);
//! - [`cloud`]: the cloud relay's push, pull and sending lease, and pairing offers (cloud.ts);
//! - [`controller`]: the sync loop's state machine behind the indicator (engine/sync.ts, backoff.ts);
//! - [`center_core`] and [`center`]: the sync center behind the top bar's sync icon (center-core.ts, center.ts).
//!
//! The runtime (src/runtime/) starts and stops them; compat.rs checks the wire formats against the TypeScript.

pub mod center;
pub mod center_core;
pub mod cloud;
pub mod controller;
pub mod crypto;
pub mod lan;
pub mod store;

#[cfg(test)]
pub(crate) mod testing;

#[cfg(test)]
mod compat;

/// Rows from elsewhere were written into this Mac's data (a teammate's changes, or Directory change rows folded in by
/// auto-apply): the sync center's `receive.lastAppliedAt` moves, and the window's sync icon reloads open views. The
/// hook for the Directory's Rust port; the TypeScript reaches it through `sync.note_arrived` (shell) and `rt_call`.
pub fn note_arrived(count: usize) {
    center::note_arrived(count, controller::now_ms());
}
