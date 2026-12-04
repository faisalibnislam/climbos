//! Recent people-search answers, so going back, re-opening a search or loading a prefetched page is instant.
//!
//! Keyed by the normalised request (filters, sort, cursor, page size, facets asked for) plus everything that changes
//! an answer: the Directory's version (imports, edits, erasures, the AI clean-up's flags), the workspace's suppression
//! lists and, for counts, which people it already holds as leads. When any of those changes the key changes, so an
//! old answer is never served; entries also expire after a few minutes. Only the expensive DuckDB parts are kept: the
//! page's rows (before the per-page details, read fresh each time) and the counts.

use std::collections::hash_map::DefaultHasher;
use std::collections::{HashMap, VecDeque};
use std::hash::{Hash, Hasher};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

use serde_json::Value;

/// How many answers are kept (pages and counts together).
pub const CAPACITY: usize = 96;
/// How long an answer is kept.
pub const TTL: Duration = Duration::from_secs(10 * 60);

pub struct Lru<V: Clone> {
    cap: usize,
    ttl: Duration,
    map: HashMap<u64, (Instant, V)>,
    order: VecDeque<u64>,
}

impl<V: Clone> Lru<V> {
    pub fn new(cap: usize, ttl: Duration) -> Lru<V> {
        Lru { cap, ttl, map: HashMap::new(), order: VecDeque::new() }
    }

    pub fn get(&mut self, k: u64) -> Option<V> {
        let fresh = self.map.get(&k).is_some_and(|(at, _)| at.elapsed() < self.ttl);
        if !fresh {
            self.map.remove(&k);
            self.order.retain(|x| *x != k);
            return None;
        }
        self.order.retain(|x| *x != k);
        self.order.push_back(k);
        self.map.get(&k).map(|(_, v)| v.clone())
    }

    pub fn put(&mut self, k: u64, v: V) {
        self.order.retain(|x| *x != k);
        self.order.push_back(k);
        self.map.insert(k, (Instant::now(), v));
        while self.order.len() > self.cap {
            if let Some(old) = self.order.pop_front() {
                self.map.remove(&old);
            }
        }
    }

    pub fn clear(&mut self) {
        self.map.clear();
        self.order.clear();
    }

    pub fn len(&self) -> usize {
        self.map.len()
    }

    pub fn is_empty(&self) -> bool {
        self.map.is_empty()
    }
}

/// The app's search answers: a JSON value per key.
pub fn cache() -> &'static Mutex<Lru<Value>> {
    static C: OnceLock<Mutex<Lru<Value>>> = OnceLock::new();
    C.get_or_init(|| Mutex::new(Lru::new(CAPACITY, TTL)))
}

pub fn get(k: u64) -> Option<Value> {
    cache().lock().unwrap_or_else(|e| e.into_inner()).get(k)
}

pub fn put(k: u64, v: Value) {
    cache().lock().unwrap_or_else(|e| e.into_inner()).put(k, v);
}

pub fn clear() {
    cache().lock().unwrap_or_else(|e| e.into_inner()).clear();
}

/// A key from its parts (each part already normalised by the caller).
pub fn key(parts: &[&str]) -> u64 {
    let mut h = DefaultHasher::new();
    for p in parts {
        p.hash(&mut h);
        0xffu8.hash(&mut h);
    }
    h.finish()
}

/// JSON with object keys sorted, so the same filters in another order are the same search.
pub fn canonical(v: &Value) -> String {
    match v {
        Value::Object(o) => {
            let mut ks: Vec<&String> = o.keys().collect();
            ks.sort();
            let inner: Vec<String> = ks.into_iter().filter(|k| !o[*k].is_null()).map(|k| format!("{}:{}", Value::String(k.clone()), canonical(&o[k]))).collect();
            format!("{{{}}}", inner.join(","))
        }
        Value::Array(a) => format!("[{}]", a.iter().map(canonical).collect::<Vec<_>>().join(",")),
        other => other.to_string(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn keeps_the_newest_and_forgets_the_oldest() {
        let mut l: Lru<i32> = Lru::new(2, TTL);
        l.put(1, 10);
        l.put(2, 20);
        assert_eq!(l.get(1), Some(10));
        l.put(3, 30);
        assert_eq!(l.get(2), None, "least recently used goes first");
        assert_eq!(l.get(1), Some(10));
        assert_eq!(l.get(3), Some(30));
        assert_eq!(l.len(), 2);
    }

    #[test]
    fn expires() {
        let mut l: Lru<i32> = Lru::new(4, Duration::from_millis(0));
        l.put(1, 10);
        assert_eq!(l.get(1), None);
        assert!(l.is_empty());
    }

    #[test]
    fn canonical_ignores_key_order_and_nulls() {
        assert_eq!(canonical(&json!({ "b": 1, "a": { "y": [1, 2], "x": null } })), canonical(&json!({ "a": { "y": [1, 2] }, "b": 1 })));
        assert_ne!(canonical(&json!({ "a": [1, 2] })), canonical(&json!({ "a": [2, 1] })));
        assert_ne!(key(&["a", "bc"]), key(&["ab", "c"]));
    }
}
