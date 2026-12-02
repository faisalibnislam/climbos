//! The parts of @climbos/insights that a Livoform import uses (packages/insights/src/{text,sentiment,themes,feedback}.ts):
//! text clean-up, lexicon sentiment with AFINN-165 and climbOS's feedback words, and one item's key phrases
//! (`analyseOne`). The word lists are read from the TypeScript when first used, so the two never differ.
//!
//! JavaScript's rules are kept where they change the answer: its `\s` (not Unicode's White_Space), its ASCII `\b` and
//! `\w`, UTF-16 lengths, `Math.round`, and `localeCompare` for ties.

use std::cmp::Ordering;
use std::collections::{BTreeMap, HashMap, HashSet};
use std::sync::OnceLock;

use regex::Regex;
use unicode_normalization::UnicodeNormalization;

use super::super::ads::rules::js_round;
use super::super::js;

fn re(cell: &'static OnceLock<Regex>, src: &str) -> &'static Regex {
    cell.get_or_init(|| Regex::new(src).unwrap())
}

/// JavaScript's `\s` as a character class body.
pub const JS_WS: &str = r"\t\n\x0B\x0C\r \x{A0}\x{1680}\x{2000}-\x{200A}\x{2028}\x{2029}\x{202F}\x{205F}\x{3000}\x{FEFF}";

pub fn is_js_ws(c: char) -> bool {
    matches!(c, '\t' | '\n' | '\x0B' | '\x0C' | '\r' | ' ' | '\u{A0}' | '\u{1680}' | '\u{2000}'..='\u{200A}' | '\u{2028}' | '\u{2029}' | '\u{202F}' | '\u{205F}' | '\u{3000}' | '\u{FEFF}')
}

/// `s.trim()`.
pub fn js_trim(s: &str) -> &str {
    s.trim_matches(is_js_ws)
}

/// `s.length` (UTF-16 units).
fn len16(s: &str) -> usize {
    s.encode_utf16().count()
}

// ---------------------------------------------------------------- the word lists, from the TypeScript

const AFINN_TS: &str = include_str!("../../../../../../packages/insights/src/afinn-165.ts");
const LEXICON_TS: &str = include_str!("../../../../../../packages/insights/src/feedback-lexicon.ts");
const TEXT_TS: &str = include_str!("../../../../../../packages/insights/src/text.ts");

fn table(ts: &str) -> HashMap<String, f64> {
    let line = Regex::new(r#"(?m)^\s+"?([^"\n:]+?)"?: (-?\d+),\s*$"#).unwrap();
    line.captures_iter(ts).map(|c| (c[1].to_string(), c[2].parse::<f64>().unwrap())).collect()
}

fn afinn() -> &'static HashMap<String, f64> {
    static T: OnceLock<HashMap<String, f64>> = OnceLock::new();
    T.get_or_init(|| table(AFINN_TS))
}

fn lexicon() -> &'static HashMap<String, f64> {
    static T: OnceLock<HashMap<String, f64>> = OnceLock::new();
    T.get_or_init(|| table(LEXICON_TS))
}

/// A `new Set(("…" + "…").split(" "))` list in text.ts, by its declaration.
fn ts_words(decl: &str) -> HashSet<String> {
    let start = TEXT_TS.find(decl).unwrap_or_else(|| panic!("{decl} not in text.ts"));
    let rest = &TEXT_TS[start..];
    let end = rest.find(").split(\" \")").unwrap();
    let lit = Regex::new(r#""([^"]*)""#).unwrap();
    let joined: String = lit.captures_iter(&rest[..end]).map(|c| c[1].to_string()).collect();
    joined.split(' ').map(String::from).collect()
}

pub fn stopwords() -> &'static HashSet<String> {
    static S: OnceLock<HashSet<String>> = OnceLock::new();
    S.get_or_init(|| ts_words("export const STOPWORDS"))
}

pub fn negators() -> &'static HashSet<String> {
    static S: OnceLock<HashSet<String>> = OnceLock::new();
    S.get_or_init(|| ts_words("export const NEGATORS"))
}

// ---------------------------------------------------------------- text.ts

/// text.ts `normalise`.
pub fn normalise(text: &str) -> String {
    static URL: OnceLock<Regex> = OnceLock::new();
    static EMAIL: OnceLock<Regex> = OnceLock::new();
    static HANDLE: OnceLock<Regex> = OnceLock::new();
    static SPACE: OnceLock<Regex> = OnceLock::new();
    let s: String = text.nfkc().collect::<String>().to_lowercase();
    let s: String = s
        .chars()
        .map(|c| match c {
            '\u{2018}' | '\u{2019}' | '\u{201B}' | '\u{2032}' | '`' | '\u{B4}' => '\'',
            '\u{201C}' | '\u{201D}' | '\u{201E}' | '\u{2033}' => '"',
            '\u{2010}' | '\u{2011}' => '-',
            '\u{2012}'..='\u{2015}' => ' ',
            c => c,
        })
        .collect();
    let s = re(&URL, &format!(r"(?-u:\b)https?://[^{JS_WS}]+|(?-u:\b)www\.[^{JS_WS}]+")).replace_all(&s, " ");
    let s = re(&EMAIL, r"[\p{L}\p{N}._%+-]+@[\p{L}\p{N}.-]+\.\p{L}{2,}").replace_all(&s, " ");
    let s = re(&HANDLE, &format!(r"(^|[{JS_WS}])@[A-Za-z0-9_]+")).replace_all(&s, " ");
    let s = re(&SPACE, &format!("[{JS_WS}]+")).replace_all(&s, " ");
    js_trim(&s).to_string()
}

/// text.ts `words`.
pub fn words(normalised: &str) -> Vec<String> {
    static WORD: OnceLock<Regex> = OnceLock::new();
    re(&WORD, r"[\p{L}\p{M}\p{N}]+(?:['-][\p{L}\p{M}\p{N}]+)*").find_iter(normalised).map(|m| m.as_str().to_string()).collect()
}

/// text.ts `sentences`: split on `(?<=[.!?;])\s+|[\r\n]+`, spaces collapsed, pieces without a letter or digit dropped.
pub fn sentences(text: &str) -> Vec<String> {
    static SPACE: OnceLock<Regex> = OnceLock::new();
    static ALNUM: OnceLock<Regex> = OnceLock::new();
    let chars: Vec<char> = text.chars().collect();
    let mut pieces: Vec<String> = Vec::new();
    let mut cur = String::new();
    let mut i = 0;
    while i < chars.len() {
        let c = chars[i];
        let after_end = i > 0 && matches!(chars[i - 1], '.' | '!' | '?' | ';');
        if after_end && is_js_ws(c) {
            while i < chars.len() && is_js_ws(chars[i]) {
                i += 1;
            }
            pieces.push(std::mem::take(&mut cur));
            continue;
        }
        if c == '\r' || c == '\n' {
            while i < chars.len() && (chars[i] == '\r' || chars[i] == '\n') {
                i += 1;
            }
            pieces.push(std::mem::take(&mut cur));
            continue;
        }
        cur.push(c);
        i += 1;
    }
    pieces.push(cur);
    let space = re(&SPACE, &format!("[{JS_WS}]+"));
    let alnum = re(&ALNUM, r"[\p{L}\p{N}]");
    pieces.into_iter().map(|s| js_trim(&space.replace_all(&s, " ")).to_string()).filter(|s| alnum.is_match(s)).collect()
}

/// text.ts `singular`.
pub fn singular(word: &str) -> String {
    if len16(word) <= 3 || !word.ends_with('s') {
        return word.to_string();
    }
    if len16(word) > 4 && word.ends_with("ies") {
        return format!("{}y", &word[..word.len() - 3]);
    }
    if ["sses", "shes", "ches", "xes", "zes"].iter().any(|e| word.ends_with(e)) {
        return word[..word.len() - 2].to_string();
    }
    if let Some(stem) = word.strip_suffix("'s") {
        return stem.to_string();
    }
    if ["ss", "us", "is"].iter().any(|e| word.ends_with(e)) {
        return word.to_string();
    }
    word[..word.len() - 1].to_string()
}

// ---------------------------------------------------------------- sentiment.ts

const MAX_PHRASE: usize = 3;
const NEGATION_WINDOW: usize = 3;
const ALPHA: f64 = 15.0;
pub const LABEL_THRESHOLD: f64 = 0.05;

/// `Math.round(v * 10 ** dp) / 10 ** dp`.
pub fn round(v: f64, dp: i32) -> f64 {
    let f = 10f64.powi(dp);
    js_round(v * f) / f
}

pub fn squash(score: f64) -> f64 {
    if score == 0.0 {
        0.0
    } else {
        round(score / (score * score + ALPHA).sqrt(), 4)
    }
}

pub fn label_of(normalised: f64) -> &'static str {
    if normalised >= LABEL_THRESHOLD {
        "positive"
    } else if normalised <= -LABEL_THRESHOLD {
        "negative"
    } else {
        "neutral"
    }
}

fn known(term: &str) -> Option<f64> {
    afinn().get(term).or_else(|| lexicon().get(term)).copied()
}

fn lookup(term: &str) -> Option<f64> {
    known(term).or_else(|| if term.contains('\'') { known(&term.replace('\'', "")) } else { None })
}

pub fn is_opinion_word(word: &str) -> bool {
    lookup(word).is_some()
}

#[derive(Debug, Clone, PartialEq)]
pub struct Hit {
    pub term: String,
    pub value: f64,
    pub negated: bool,
}

/// sentiment.ts `scoreWords`.
pub fn score_words(tokens: &[String]) -> (f64, Vec<Hit>) {
    let mut hits = Vec::new();
    let mut score = 0.0;
    let mut i = 0;
    while i < tokens.len() {
        let mut matched = 0;
        let mut n = MAX_PHRASE.min(tokens.len() - i);
        while n >= 1 {
            let term = tokens[i..i + n].join(" ");
            if let Some(v) = lookup(&term) {
                let negated = tokens[i.saturating_sub(NEGATION_WINDOW)..i].iter().any(|t| negators().contains(t));
                let value = if negated { -v } else { v };
                hits.push(Hit { term, value, negated });
                score += value;
                matched = n;
                break;
            }
            n -= 1;
        }
        i += if matched > 0 { matched } else { 1 };
    }
    (score, hits)
}

#[derive(Debug, Clone)]
pub struct Sentiment {
    pub score: f64,
    pub words: usize,
    pub comparative: f64,
    pub normalised: f64,
    pub label: &'static str,
    pub hits: Vec<Hit>,
}

/// sentiment.ts `sentiment`.
pub fn sentiment(text: &str) -> Sentiment {
    let mut score = 0.0;
    let mut count = 0;
    let mut hits = Vec::new();
    for s in sentences(text) {
        let tokens = words(&normalise(&s));
        count += tokens.len();
        let (sc, h) = score_words(&tokens);
        score += sc;
        hits.extend(h);
    }
    let normalised = squash(score);
    Sentiment { score, words: count, comparative: if count > 0 { round(score / count as f64, 4) } else { 0.0 }, normalised, label: label_of(normalised), hits }
}

/// sentiment.ts `ratingScore` on the 1–5 scale.
pub fn rating_score(rating: f64) -> f64 {
    round(((rating - 3.0) / 2.0).clamp(-1.0, 1.0), 4)
}

/// sentiment.ts `feedbackSentiment`: (value, label, the text's own sentiment).
pub fn feedback_sentiment(text: &str, rating: Option<f64>) -> (f64, &'static str, Sentiment) {
    let s = sentiment(text);
    let r = rating.filter(|r| r.is_finite()).map(rating_score);
    let value = if !s.hits.is_empty() {
        match r {
            None => s.normalised,
            Some(r) => round((s.normalised + r) / 2.0, 4),
        }
    } else {
        r.unwrap_or(0.0)
    };
    (value, label_of(value), s)
}

// ---------------------------------------------------------------- themes.ts (one item)

const MAX_N: usize = 3;

fn has_number(w: &str) -> bool {
    static N: OnceLock<Regex> = OnceLock::new();
    re(&N, r"\p{N}").is_match(w)
}

fn edge_blocked(w: &str) -> bool {
    stopwords().contains(w) || negators().contains(w) || is_opinion_word(w)
}

/// themes.ts `candidates`: key → surface wordings, in the order found.
pub fn candidates(tokens: &[String]) -> Vec<(String, Vec<String>)> {
    let mut out: Vec<(String, Vec<String>)> = Vec::new();
    for i in 0..tokens.len() {
        let mut n = 1;
        while n <= MAX_N && i + n <= tokens.len() {
            let run = &tokens[i..i + n];
            if run.iter().any(|w| has_number(w)) {
                break;
            }
            if edge_blocked(&run[0]) {
                break;
            }
            if n == 3 {
                let mid = &run[1];
                if (stopwords().contains(mid) && !["of", "for", "to"].contains(&mid.as_str())) || negators().contains(mid) || is_opinion_word(mid) {
                    break;
                }
            }
            if edge_blocked(&run[n - 1]) || (n == 1 && len16(&run[0]) < 2) {
                n += 1;
                continue;
            }
            let key = run.iter().map(|w| singular(w)).collect::<Vec<_>>().join(" ");
            let surface = run.join(" ");
            match out.iter_mut().find(|(k, _)| *k == key) {
                Some((_, list)) => list.push(surface),
                None => out.push((key, vec![surface])),
            }
            n += 1;
        }
    }
    out
}

/// The clause separators of themes.ts `prepare`: `/[,:()[\]"\u201C\u201D]+/`.
fn clauses(raw: &str) -> Vec<&str> {
    raw.split([',', ':', '(', ')', '[', ']', '"', '\u{201C}', '\u{201D}']).collect()
}

/// `a.localeCompare(b)` for theme keys: letters by their base letter (accents set aside, as ICU's root order does at
/// the first level), then the ASCII order of tasks/js.rs.
pub fn key_compare(a: &str, b: &str) -> Ordering {
    let base = |s: &str| -> String { s.nfd().filter(|c| !('\u{300}'..='\u{36F}').contains(c)).collect() };
    js::locale_compare(&base(a), &base(b)).then_with(|| js::locale_compare(a, b))
}

/// themes.ts `overlaps`.
pub fn overlaps(a: &str, b: &str) -> bool {
    let (short, long) = if len16(a) <= len16(b) { (a, b) } else { (b, a) };
    format!(" {long} ").contains(&format!(" {short} "))
}

/// feedback.ts `analyseOne(item, max)`: (sentiment, label, key phrases).
pub fn analyse_one(text: &str, rating: Option<f64>, max: usize) -> (f64, &'static str, Vec<String>) {
    let (value, label, _) = feedback_sentiment(text, rating);
    // prepare(): mentions per key across the item's sentences, each sentence's clauses read separately.
    let mut tf: BTreeMap<String, usize> = BTreeMap::new();
    for raw in sentences(text) {
        let mut keys: Vec<(String, Vec<String>)> = Vec::new();
        for clause in clauses(&raw) {
            for (k, v) in candidates(&words(&normalise(clause))) {
                match keys.iter_mut().find(|(x, _)| *x == k) {
                    Some((_, list)) => list.extend(v),
                    None => keys.push((k, v)),
                }
            }
        }
        for (k, v) in keys {
            *tf.entry(k).or_default() += v.len();
        }
    }
    // scoreKeys([d]): with one item idf is 1, so the score is mentions × the phrase-length weight.
    let mut ranked: Vec<(String, f64)> = tf.into_iter().map(|(k, c)| {
        let w = 1.0 + 0.25 * (k.split(' ').count() as f64 - 1.0);
        let s = round(c as f64 * w, 4);
        (k, s)
    }).collect();
    ranked.sort_by(|a, b| b.1.partial_cmp(&a.1).unwrap_or(Ordering::Equal).then_with(|| key_compare(&a.0, &b.0)));
    // pickKeys
    let mut chosen: Vec<String> = Vec::new();
    for (k, _) in ranked {
        if chosen.len() >= max {
            break;
        }
        if chosen.iter().any(|x| overlaps(x, &k)) {
            continue;
        }
        chosen.push(k);
    }
    (value, label, chosen)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn word_lists_are_read_from_the_typescript() {
        assert_eq!(afinn().len(), 3382);
        assert_eq!(afinn().get("abandon"), Some(&-2.0));
        assert_eq!(afinn().get("zealous"), Some(&2.0));
        assert_eq!(lexicon().get("rip off"), Some(&-3.0));
        assert_eq!(lexicon().get("smooth"), Some(&1.0));
        assert!(stopwords().contains("i'd") && stopwords().contains("months"));
        assert!(negators().contains("ain't") && negators().contains("not"));
    }
}
