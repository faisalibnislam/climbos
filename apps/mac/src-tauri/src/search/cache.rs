//! Parses are cached (packages/leads/src/search/cache.ts): the same words on the same page (and the same workspace
//! vocabulary) read the same way, so typing back and forth costs nothing and the model is never asked twice. A
//! small LRU.

use std::collections::{HashMap, VecDeque};

use super::lexicon::norm;

pub fn cache_key(page: &str, text: &str, vocab_version: &str) -> String {
    format!("{page}\u{0}{vocab_version}\u{0}{}\u{0}{}", norm(text), text.trim())
}

pub struct ParseCache<T> {
    map: HashMap<String, T>,
    /// Least recently used first.
    order: VecDeque<String>,
    max: usize,
}

impl<T: Clone> ParseCache<T> {
    pub fn new(max: usize) -> Self {
        ParseCache { map: HashMap::new(), order: VecDeque::new(), max }
    }

    fn touch(&mut self, k: &str) {
        if let Some(i) = self.order.iter().position(|x| x == k) {
            self.order.remove(i);
        }
        self.order.push_back(k.to_string());
    }

    pub fn get(&mut self, k: &str) -> Option<T> {
        let v = self.map.get(k).cloned()?;
        self.touch(k);
        Some(v)
    }

    pub fn set(&mut self, k: &str, v: T) {
        self.map.insert(k.to_string(), v);
        self.touch(k);
        while self.map.len() > self.max {
            let Some(old) = self.order.pop_front() else { break };
            self.map.remove(&old);
        }
    }

    pub fn len(&self) -> usize {
        self.map.len()
    }

    pub fn is_empty(&self) -> bool {
        self.map.is_empty()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keeps_the_most_recently_used() {
        let mut c = ParseCache::new(2);
        c.set("a", 1);
        c.set("b", 2);
        assert_eq!(c.get("a"), Some(1));
        c.set("c", 3);
        assert_eq!(c.get("b"), None);
        assert_eq!((c.get("a"), c.get("c"), c.len()), (Some(1), Some(3), 2));
        assert_eq!(cache_key("find", " VPs ", "v1"), "find\u{0}v1\u{0}vps\u{0}VPs");
    }
}
