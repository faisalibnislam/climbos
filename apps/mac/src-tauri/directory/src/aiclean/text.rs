//! directory-clean/text.ts: accents folded, lower case, and phrase matching on word boundaries or, for languages that
//! build compounds (German "Vertriebsleiterin"), inside words.

use std::sync::OnceLock;

use regex::Regex;
use unicode_normalization::UnicodeNormalization;

use crate::clean::js::lower;

/// Lower case without accents: "Geschäftsführerin" -> "geschaftsfuhrerin"; ß -> ss.
pub fn fold(s: &str) -> String {
    static MARKS: OnceLock<Regex> = OnceLock::new();
    let d: String = s.nfd().collect();
    let d = MARKS.get_or_init(|| Regex::new(r"\p{M}").unwrap()).replace_all(&d, "");
    let mut out = String::with_capacity(d.len());
    for c in d.chars() {
        match c {
            'ß' => out.push_str("ss"),
            'ø' | 'Ø' => out.push('o'),
            'æ' | 'Æ' => out.push_str("ae"),
            'œ' | 'Œ' => out.push_str("oe"),
            'ł' | 'Ł' => out.push('l'),
            'đ' | 'Đ' => out.push('d'),
            'ı' => out.push('i'),
            '’' | '`' | '´' => out.push('\''),
            c => out.push(c),
        }
    }
    lower(&out)
}

/// A phrase hit: where it starts and ends in the folded text (bytes), and what it says.
#[derive(Clone, Debug, PartialEq)]
pub struct Hit<T> {
    pub start: usize,
    pub end: usize,
    pub value: T,
    pub phrase: String,
}

fn is_word_char(c: char) -> bool {
    c.is_alphabetic() || c.is_numeric()
}

/// A matcher over folded text (phraseMatcher()). `words` must stand as whole words; `stems` may sit inside a word
/// (compounds). Longer phrases hide shorter ones they cover.
pub struct PhraseMatcher<T: Clone> {
    all: Vec<(String, T, bool)>,
}

impl<T: Clone> PhraseMatcher<T> {
    pub fn new(words: Vec<(String, T)>, stems: Vec<(String, T)>) -> PhraseMatcher<T> {
        let mut all: Vec<(String, T, bool)> = words.into_iter().map(|(p, v)| (p, v, true)).collect();
        all.extend(stems.into_iter().map(|(p, v)| (p, v, false)));
        PhraseMatcher { all }
    }

    pub fn hits(&self, folded: &str) -> Vec<Hit<T>> {
        let mut hits: Vec<Hit<T>> = vec![];
        for (p, v, whole) in &self.all {
            if p.is_empty() {
                continue;
            }
            // A global regex's scan: from each position on, the first place the phrase stands (with its boundaries).
            let mut i = 0;
            while i <= folded.len() {
                let Some(off) = folded[i..].find(p.as_str()) else { break };
                let at = i + off;
                let end = at + p.len();
                let ok = !*whole || (!folded[..at].chars().next_back().is_some_and(is_word_char) && !folded[end..].chars().next().is_some_and(is_word_char));
                if ok {
                    hits.push(Hit { start: at, end, value: v.clone(), phrase: p.clone() });
                    i = end;
                } else {
                    i = at + folded[at..].chars().next().map_or(1, char::len_utf8);
                }
            }
        }
        // Longer phrases win over the ones inside them ("ingenieur commercial" over "ingenieur").
        hits.sort_by(|a, b| a.start.cmp(&b.start).then((b.end - b.start).cmp(&(a.end - a.start))));
        let keep: Vec<bool> = hits
            .iter()
            .enumerate()
            .map(|(i, h)| !hits.iter().enumerate().any(|(j, o)| j != i && o.start <= h.start && o.end >= h.end && o.end - o.start > h.end - h.start))
            .collect();
        hits.into_iter().zip(keep).filter(|(_, k)| *k).map(|(h, _)| h).collect()
    }
}

/// Distinct values in order of first appearance.
pub fn distinct<T: PartialEq + Clone>(xs: &[T]) -> Vec<T> {
    let mut out: Vec<T> = vec![];
    for x in xs {
        if !out.contains(x) {
            out.push(x.clone());
        }
    }
    out
}

/// Pairs of string slices to owned pairs.
pub fn owned<T: Clone>(list: &[(&str, T)]) -> Vec<(String, T)> {
    list.iter().map(|(p, v)| (p.to_string(), v.clone())).collect()
}
