//! packages/leads/src/polite.ts politeMap: many jobs with a concurrency cap and politeness per key (a domain): jobs
//! for the same key run one at a time with a gap between them, in the order given.

use std::collections::VecDeque;
use std::future::Future;
use std::sync::Mutex;

use super::super::sources::Sleep;

/// One job's outcome: its value, its error's message, or not run (stopped first).
#[derive(Debug, Clone, PartialEq)]
pub enum PoliteResult<R> {
    Ok(R),
    Err(String),
    Skipped,
}

impl<R> PoliteResult<R> {
    pub fn is_ok(&self) -> bool {
        matches!(self, PoliteResult::Ok(_))
    }
}

/// politeMap's options. `key_of` is lowercased; `should_stop` is asked before each job.
pub struct PoliteOptions<K, S> {
    pub concurrency: usize,
    pub key_of: K,
    /// Wait between two jobs for the same key (0: none).
    pub gap_ms: u64,
    /// None sleeps for real.
    pub sleep: Option<Sleep>,
    pub should_stop: S,
}

/// politeMap: each item's result in the items' order. Groups (by key, in first-seen order) are taken by up to
/// `concurrency` workers; a worker runs its group's jobs in order with `gap_ms` between them, and stops when
/// `should_stop` says so (the jobs not started stay Skipped).
pub async fn polite_map<T, R, F, Fut, K, S>(items: &[T], f: F, o: PoliteOptions<K, S>) -> Vec<PoliteResult<R>>
where
    F: Fn(&T) -> Fut,
    Fut: Future<Output = Result<R, String>>,
    K: Fn(&T) -> String,
    S: Fn() -> bool,
{
    let sleep = o.sleep.clone().unwrap_or_else(super::super::sources::real_sleep);
    let mut groups: Vec<(String, Vec<usize>)> = Vec::new();
    for (i, item) in items.iter().enumerate() {
        let k = (o.key_of)(item).to_lowercase();
        match groups.iter_mut().find(|g| g.0 == k) {
            Some(g) => g.1.push(i),
            None => groups.push((k, vec![i])),
        }
    }
    let n = o.concurrency.min(groups.len()).max(1);
    let queue: Mutex<VecDeque<Vec<usize>>> = Mutex::new(groups.into_iter().map(|g| g.1).collect());
    let results: Mutex<Vec<PoliteResult<R>>> = Mutex::new(items.iter().map(|_| PoliteResult::Skipped).collect());
    let worker = || async {
        loop {
            let Some(group) = queue.lock().unwrap_or_else(|e| e.into_inner()).pop_front() else { return };
            for (j, i) in group.into_iter().enumerate() {
                if (o.should_stop)() {
                    return;
                }
                if j > 0 && o.gap_ms > 0 {
                    sleep(o.gap_ms).await;
                }
                let r = match f(&items[i]).await {
                    Ok(v) => PoliteResult::Ok(v),
                    Err(e) => PoliteResult::Err(e),
                };
                results.lock().unwrap_or_else(|e| e.into_inner())[i] = r;
            }
        }
    };
    futures_util::future::join_all((0..n).map(|_| worker())).await;
    results.into_inner().unwrap_or_else(|e| e.into_inner())
}
