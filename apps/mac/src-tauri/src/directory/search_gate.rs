//! How much of the Mac the people search may use at once, and stopping searches nobody waits for any more.
//!
//! - The gate: at most N DuckDB queries of interactive searches run at once (N by the Mac's size), the page before
//!   counts, so a small Mac never thrashes and the people show first.
//! - Sessions: the search screen tags its requests; a newer request of the same session and part stops the older one's
//!   running queries (the filters changed, nobody wants those counts any more).

use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Condvar, Mutex, OnceLock};

use climbos_directory::boost::Machine;
use climbos_directory::engine::ConnHandle;

const GB: u64 = 1024 * 1024 * 1024;

/// A small Mac: at most 8 cores or at most 16 GB of memory. Searches there estimate big totals from the 1% sample and
/// run fewer queries at once.
pub fn is_small(m: Machine) -> bool {
    m.cores <= 8 || m.memory <= 16 * GB
}

/// How many search queries may run at once on this Mac: 2 on a small Mac, then one per 4 cores up to 4.
pub fn concurrency_for(m: Machine) -> usize {
    if is_small(m) {
        2
    } else {
        ((m.cores / 4) as usize).clamp(2, 4)
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Priority {
    /// The page of people (someone is looking at an empty table).
    Page,
    /// Totals and filter counts (they fill in after).
    Counts,
}

#[derive(Default)]
struct GateState {
    running: usize,
    pages_waiting: usize,
}

pub struct Gate {
    st: Mutex<GateState>,
    cv: Condvar,
}

pub struct Permit<'a>(&'a Gate);

impl Drop for Permit<'_> {
    fn drop(&mut self) {
        let mut st = self.0.st.lock().unwrap_or_else(|e| e.into_inner());
        st.running -= 1;
        self.0.cv.notify_all();
    }
}

impl Gate {
    pub fn new() -> Gate {
        Gate { st: Mutex::new(GateState::default()), cv: Condvar::new() }
    }

    /// Waits for a slot (pages go first), or None when `cancel` says nobody wants the answer any more.
    pub fn enter(&self, cap: usize, p: Priority, cancel: Option<&Cancel>) -> Option<Permit<'_>> {
        let mut st = self.st.lock().unwrap_or_else(|e| e.into_inner());
        if p == Priority::Page {
            st.pages_waiting += 1;
        }
        loop {
            if cancel.is_some_and(Cancel::cancelled) {
                if p == Priority::Page {
                    st.pages_waiting -= 1;
                }
                return None;
            }
            let free = st.running < cap.max(1);
            let turn = p == Priority::Page || st.pages_waiting == 0;
            if free && turn {
                if p == Priority::Page {
                    st.pages_waiting -= 1;
                }
                st.running += 1;
                return Some(Permit(self));
            }
            // Woken when a slot frees up; a cancelled waiter notices within 50 ms.
            st = self.cv.wait_timeout(st, std::time::Duration::from_millis(50)).unwrap_or_else(|e| e.into_inner()).0;
        }
    }

    pub fn running(&self) -> usize {
        self.st.lock().unwrap_or_else(|e| e.into_inner()).running
    }
}

impl Default for Gate {
    fn default() -> Self {
        Gate::new()
    }
}

/// The search gate of this app.
pub fn gate() -> &'static Gate {
    static G: OnceLock<Gate> = OnceLock::new();
    G.get_or_init(Gate::new)
}

// ------------------------------------------------------------------------------------------------ cancelling

/// One request's queries: cancelling stops the running ones and keeps new ones from starting.
#[derive(Default)]
pub struct Cancel {
    flag: AtomicBool,
    running: Mutex<HashMap<u64, ConnHandle>>,
    seq: AtomicU64,
}

impl Cancel {
    pub fn new() -> Arc<Cancel> {
        Arc::new(Cancel::default())
    }

    pub fn cancelled(&self) -> bool {
        self.flag.load(Ordering::SeqCst)
    }

    /// Stops the running queries (each fails with DuckDB's "Interrupted").
    pub fn cancel(&self) {
        self.flag.store(true, Ordering::SeqCst);
        // Under the lock: a query unregisters (under the same lock) before its connection closes.
        for h in self.running.lock().unwrap_or_else(|e| e.into_inner()).values() {
            h.interrupt();
        }
    }

    /// Registers a running query's connection until the returned guard drops (drop it before the connection).
    pub fn watch(self: &Arc<Self>, h: ConnHandle) -> Watch {
        let id = self.seq.fetch_add(1, Ordering::Relaxed);
        self.running.lock().unwrap_or_else(|e| e.into_inner()).insert(id, h);
        if self.cancelled() {
            h.interrupt();
        }
        Watch { cancel: self.clone(), id }
    }
}

pub struct Watch {
    cancel: Arc<Cancel>,
    id: u64,
}

impl Drop for Watch {
    fn drop(&mut self) {
        self.cancel.running.lock().unwrap_or_else(|e| e.into_inner()).remove(&self.id);
    }
}

/// The latest request of each (session, part): starting a new one cancels the one before.
pub fn supersede(session: &str, part: &str) -> Arc<Cancel> {
    static LATEST: OnceLock<Mutex<HashMap<String, Arc<Cancel>>>> = OnceLock::new();
    let mut m = LATEST.get_or_init(Default::default).lock().unwrap_or_else(|e| e.into_inner());
    let c = Cancel::new();
    if let Some(old) = m.insert(format!("{session}\u{1}{part}"), c.clone()) {
        old.cancel();
    }
    // Sessions of closed windows: keep the map small.
    if m.len() > 256 {
        m.retain(|_, v| !v.cancelled() && Arc::strong_count(v) > 1);
    }
    c
}

/// The message a cancelled search answers with (the screen has already moved on and ignores it).
pub const CANCELLED: &str = "A newer search replaced this one.";

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn small_macs_and_their_concurrency() {
        assert!(is_small(Machine { cores: 8, memory: 32 * GB }));
        assert!(is_small(Machine { cores: 12, memory: 16 * GB }));
        assert!(!is_small(Machine { cores: 18, memory: 48 * GB }));
        assert_eq!(concurrency_for(Machine { cores: 4, memory: 8 * GB }), 2);
        assert_eq!(concurrency_for(Machine { cores: 12, memory: 32 * GB }), 3);
        assert_eq!(concurrency_for(Machine { cores: 18, memory: 48 * GB }), 4);
    }

    #[test]
    fn pages_go_before_counts_and_cancelled_waiters_leave() {
        let g = Arc::new(Gate::new());
        let a = g.enter(1, Priority::Counts, None).unwrap();
        assert_eq!(g.running(), 1);
        let c = Cancel::new();
        let (g2, c2) = (g.clone(), c.clone());
        let waiting = std::thread::spawn(move || g2.enter(1, Priority::Counts, Some(&c2)).is_none());
        std::thread::sleep(std::time::Duration::from_millis(30));
        c.cancel();
        assert!(waiting.join().unwrap(), "a cancelled waiter gives up");
        // A page waiting goes ahead of counts that arrive later.
        let order = Arc::new(Mutex::new(vec![]));
        let (g3, o3) = (g.clone(), order.clone());
        let page = std::thread::spawn(move || {
            let _p = g3.enter(1, Priority::Page, None).unwrap();
            o3.lock().unwrap().push("page");
        });
        std::thread::sleep(std::time::Duration::from_millis(30));
        let (g4, o4) = (g.clone(), order.clone());
        let counts = std::thread::spawn(move || {
            let _p = g4.enter(1, Priority::Counts, None).unwrap();
            o4.lock().unwrap().push("counts");
        });
        std::thread::sleep(std::time::Duration::from_millis(30));
        drop(a);
        page.join().unwrap();
        counts.join().unwrap();
        assert_eq!(*order.lock().unwrap(), vec!["page", "counts"]);
        assert_eq!(g.running(), 0);
    }

    #[test]
    fn a_newer_request_cancels_the_older_one() {
        let a = supersede("tab-1", "counts");
        let b = supersede("tab-1", "page");
        assert!(!a.cancelled() && !b.cancelled());
        let a2 = supersede("tab-1", "counts");
        assert!(a.cancelled());
        assert!(!a2.cancelled() && !b.cancelled());
    }
}
