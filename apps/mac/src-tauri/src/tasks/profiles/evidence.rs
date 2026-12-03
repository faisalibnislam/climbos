//! Quotes (packages/leads/src/profile/evidence.ts): a snippet around a match, and checks that a model's quote is
//! really in the page text (case, spacing and quote marks ignored). Lengths and positions are UTF-16 units, as in
//! JavaScript.

use std::collections::HashSet;

use unicode_normalization::UnicodeNormalization;

use super::types::{ProfileField, SourcedItem};
use crate::tasks::outreach::js;

pub const MAX_QUOTE: usize = 180;

/// `looseText(s)`.
pub fn loose_text(s: &str) -> String {
    let lower: String = s.nfkc().collect::<String>().to_lowercase();
    let mapped: String = lower
        .chars()
        .map(|c| match c {
            '‘' | '’' | '‚' | '‛' | '`' | '´' => '\'',
            '“' | '”' | '„' | '‟' | '«' | '»' => '"',
            '‐' | '‑' | '‒' | '–' | '—' | '―' => '-',
            c => c,
        })
        .collect();
    js::trim(&js::collapse_spaces(&mapped)).to_string()
}

pub fn u16s(s: &str) -> Vec<u16> {
    s.encode_utf16().collect()
}

pub fn len16(s: &str) -> usize {
    s.encode_utf16().count()
}

/// UTF-16 index of a byte offset.
pub fn at16(s: &str, byte: usize) -> usize {
    s[..byte].encode_utf16().count()
}

/// `a.indexOf(b)` in UTF-16 units.
pub fn index_of(a: &str, b: &str) -> Option<usize> {
    a.find(b).map(|i| at16(a, i))
}

fn index_from(t: &[u16], c: u16, from: usize) -> Option<usize> {
    (from..t.len()).find(|&i| t[i] == c)
}

fn last_index_at_or_before(t: &[u16], c: u16, at: usize) -> Option<usize> {
    if t.is_empty() {
        return None;
    }
    (0..=at.min(t.len() - 1)).rev().find(|&i| t[i] == c)
}

/// `snippet(line, start, end)` (positions in UTF-16 units; `end` defaults to the line's length).
pub fn snippet(line: &str, start: usize, end: Option<usize>) -> String {
    let text = js::trim(&js::collapse_spaces(line)).to_string();
    let t = u16s(&text);
    if t.len() <= MAX_QUOTE {
        return text;
    }
    let end = end.unwrap_or_else(|| len16(line));
    let mid = (start + end) / 2;
    let mut a = mid.saturating_sub(MAX_QUOTE / 2);
    let mut b = t.len().min(a + MAX_QUOTE);
    a = b.saturating_sub(MAX_QUOTE);
    if a > 0 {
        a = index_from(&t, b' ' as u16, a).map(|i| i + 1).unwrap_or(a);
    }
    if b < t.len() {
        b = match last_index_at_or_before(&t, b' ' as u16, b) {
            Some(i) if i > a => i,
            _ => b,
        };
    }
    js::trim(&String::from_utf16_lossy(&t[a..b.max(a)])).to_string()
}

fn strip_quote_ends(s: &str) -> &str {
    let edge = |c: char| c == '"' || c == '\'' || c == '.' || c == '…' || js::is_space(c);
    s.trim_matches(edge)
}

/// `findQuote(lines, quote)`: the line holding `quote` (loosely), as written, or None for short quotes.
pub fn find_quote(lines: &[String], quote: &str) -> Option<String> {
    let lq = loose_text(quote);
    let q = strip_quote_ends(&lq);
    if len16(q) < 12 || q.split(' ').count() < 3 {
        return None;
    }
    let n = len16(q);
    for l in lines {
        if let Some(i) = index_of(&loose_text(l), q) {
            return Some(snippet(&js::trim(&js::collapse_spaces(l)), i, Some(i + n)));
        }
    }
    for k in 0..lines.len().saturating_sub(1) {
        let joined = format!("{} {}", lines[k], lines[k + 1]);
        if let Some(i) = index_of(&loose_text(&joined), q) {
            return Some(snippet(&js::trim(&js::collapse_spaces(&joined)), i, Some(i + n)));
        }
    }
    None
}

/// `isSourced(i)`.
pub fn is_sourced(i: &SourcedItem) -> bool {
    !js::trim(&i.value).is_empty() && (i.url.starts_with("http://") || i.url.starts_with("https://")) && !js::trim(&i.quote).is_empty()
}

/// `sourcedField(f)`.
pub fn sourced_field(f: Option<&ProfileField>) -> Option<ProfileField> {
    let f = f?;
    let items: Vec<SourcedItem> = f
        .items
        .iter()
        .filter(|i| is_sourced(i))
        .map(|i| SourcedItem { value: js::trim(&i.value).to_string(), url: i.url.clone(), quote: crate::tasks::js::slice(js::trim(&i.quote), MAX_QUOTE + 20) })
        .collect();
    (!items.is_empty()).then(|| ProfileField { items, ..f.clone() })
}

/// `uniqueItems(items)`: by value, loosely, first kept.
pub fn unique_items(items: &[SourcedItem]) -> Vec<SourcedItem> {
    let mut seen = HashSet::new();
    items.iter().filter(|i| seen.insert(loose_text(&i.value))).cloned().collect()
}
