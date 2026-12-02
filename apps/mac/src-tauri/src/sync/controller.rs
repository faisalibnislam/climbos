//! The sync loop's state machine behind the sync indicator: the Rust side of apps/mac/src/engine/sync.ts and
//! backoff.ts. One round at a time; a failed round is retried after 1 s, 2 s, 4 s … up to 60 s with ±20% jitter, and
//! "Retry now" (or the runtime's 3-second tick) skips the wait.

use std::future::Future;
use std::pin::Pin;
use std::sync::atomic::{AtomicBool, AtomicU32, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use serde::Serialize;

pub const MAX_RETRY_MS: u64 = 60_000;

/// What the sync indicator shows (protocol.ts `SyncState`, the same JSON).
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum SyncState {
    /// No sync service configured yet: everything is saved on this Mac.
    NotSetUp { pending: i64 },
    Synced { at: u64 },
    Syncing { done: u64, total: u64, label: String },
    Offline { pending: i64 },
    #[serde(rename_all = "camelCase")]
    Retrying { pending: i64, attempt: u32, next_at: u64, last_error: String },
    Attention { rejected: i64, reason: String },
    UpdateRequired { minimum: String },
    SignedOut,
}

pub fn now_ms() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0)
}

/// Wait before retry number `attempt` (1-based); `random` is in [0, 1).
pub fn retry_delay_ms(attempt: u32, random: f64) -> u64 {
    let base = (1000.0 * 2f64.powi(attempt.saturating_sub(1).min(30) as i32)).min(MAX_RETRY_MS as f64);
    let jitter = 1.0 + (random * 2.0 - 1.0) * 0.2;
    ((base * jitter).round() as u64).min(MAX_RETRY_MS)
}

fn random_unit() -> f64 {
    let b = super::crypto::random_bytes(8);
    (u64::from_le_bytes(b.try_into().expect("8 bytes")) >> 11) as f64 / (1u64 << 53) as f64
}

pub type RoundFn = Arc<dyn Fn() -> Pin<Box<dyn Future<Output = Result<(), String>> + Send>> + Send + Sync>;
pub type PendingFn = Arc<dyn Fn() -> i64 + Send + Sync>;
pub type Listener = Arc<dyn Fn(&SyncState) + Send + Sync>;

pub struct SyncController {
    round: Option<RoundFn>,
    pending: PendingFn,
    state: Mutex<SyncState>,
    attempt: AtomicU32,
    running: AtomicBool,
    stopped: AtomicBool,
    /// Bumped by every start, so a stale retry timer does nothing.
    timer: AtomicU64,
    listeners: Mutex<Vec<Listener>>,
}

impl SyncController {
    pub fn new(round: Option<RoundFn>, pending: PendingFn) -> Arc<SyncController> {
        let p = pending();
        let state = if round.is_some() { SyncState::Offline { pending: p } } else { SyncState::NotSetUp { pending: p } };
        Arc::new(SyncController { round, pending, state: Mutex::new(state), attempt: AtomicU32::new(0), running: AtomicBool::new(false), stopped: AtomicBool::new(false), timer: AtomicU64::new(0), listeners: Mutex::new(Vec::new()) })
    }

    pub fn current(&self) -> SyncState {
        self.state.lock().unwrap_or_else(|e| e.into_inner()).clone()
    }

    pub fn on_change(&self, f: Listener) {
        self.listeners.lock().unwrap_or_else(|e| e.into_inner()).push(f);
    }

    fn set(&self, next: SyncState) {
        *self.state.lock().unwrap_or_else(|e| e.into_inner()) = next.clone();
        let ls = self.listeners.lock().unwrap_or_else(|e| e.into_inner()).clone();
        for l in ls {
            l(&next);
        }
    }

    /// Starts a round if a transport is set; otherwise just reports local-only.
    pub fn start(self: &Arc<Self>) {
        if self.round.is_none() {
            self.set(SyncState::NotSetUp { pending: (self.pending)() });
            return;
        }
        let me = self.clone();
        tauri::async_runtime::spawn(async move { me.run().await });
    }

    /// "Retry now": skips the wait.
    pub fn retry_now(self: &Arc<Self>) {
        self.timer.fetch_add(1, Ordering::SeqCst);
        self.start();
    }

    pub fn stop(&self) {
        self.stopped.store(true, Ordering::SeqCst);
        self.timer.fetch_add(1, Ordering::SeqCst);
    }

    /// One round now (tests and the runtime's first round wait on it).
    pub fn run(self: &Arc<Self>) -> Pin<Box<dyn Future<Output = ()> + Send>> {
        let me = self.clone();
        Box::pin(async move { me.run_once().await })
    }

    async fn run_once(self: Arc<Self>) {
        let Some(round) = self.round.clone() else { return };
        if self.stopped.load(Ordering::SeqCst) || self.running.swap(true, Ordering::SeqCst) {
            return;
        }
        let result = round().await;
        match result {
            Ok(()) => {
                self.attempt.store(0, Ordering::SeqCst);
                let pending = (self.pending)();
                // "Synced" only once every local change is acknowledged.
                if pending == 0 {
                    self.set(SyncState::Synced { at: now_ms() });
                } else {
                    self.set(SyncState::Offline { pending });
                }
            }
            Err(e) => {
                let attempt = self.attempt.fetch_add(1, Ordering::SeqCst) + 1;
                let wait = retry_delay_ms(attempt, random_unit());
                self.set(SyncState::Retrying { pending: (self.pending)(), attempt, next_at: now_ms() + wait, last_error: e });
                if !self.stopped.load(Ordering::SeqCst) {
                    let generation = self.timer.load(Ordering::SeqCst);
                    let me = self.clone();
                    tauri::async_runtime::spawn(async move {
                        tokio::time::sleep(Duration::from_millis(wait)).await;
                        if me.timer.load(Ordering::SeqCst) == generation {
                            me.run().await;
                        }
                    });
                }
            }
        }
        self.running.store(false, Ordering::SeqCst);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn waits_like_backoff_ts() {
        assert_eq!(retry_delay_ms(1, 0.5), 1000);
        assert_eq!(retry_delay_ms(3, 0.5), 4000);
        assert_eq!(retry_delay_ms(20, 0.5), 60_000);
        assert_eq!(retry_delay_ms(1, 0.0), 800);
        assert_eq!(retry_delay_ms(7, 0.999), 60_000);
    }

    #[test]
    fn states_serialise_as_the_typescript_does() {
        assert_eq!(serde_json::to_value(SyncState::NotSetUp { pending: 2 }).unwrap(), json!({ "kind": "not_set_up", "pending": 2 }));
        assert_eq!(serde_json::to_value(SyncState::SignedOut).unwrap(), json!({ "kind": "signed_out" }));
        assert_eq!(
            serde_json::to_value(SyncState::Retrying { pending: 1, attempt: 2, next_at: 5, last_error: "x".into() }).unwrap(),
            json!({ "kind": "retrying", "pending": 1, "attempt": 2, "nextAt": 5, "lastError": "x" })
        );
    }

    #[test]
    fn a_round_sets_the_state() {
        tauri::async_runtime::block_on(async {
            let ok = Arc::new(AtomicBool::new(false));
            let o = ok.clone();
            let round: RoundFn = Arc::new(move || {
                let o = o.clone();
                Box::pin(async move { if o.load(Ordering::SeqCst) { Ok(()) } else { Err("climbOS cloud answered 503".to_string()) } })
            });
            let c = SyncController::new(Some(round), Arc::new(|| 0));
            c.run().await;
            assert!(matches!(c.current(), SyncState::Retrying { attempt: 1, .. }));
            ok.store(true, Ordering::SeqCst);
            c.timer.fetch_add(1, Ordering::SeqCst);
            c.run().await;
            assert!(matches!(c.current(), SyncState::Synced { .. }));
            c.stop();
        });
    }
}
