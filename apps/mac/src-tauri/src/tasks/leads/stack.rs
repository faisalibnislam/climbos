//! A page's technology, the one detector enrichment and the weekly watch share (packages/leads/src/tools.ts
//! detectStack): climbOS's own rules (tech-rules.ts, through enrich/tech.rs, with their evidence: tech.ts
//! detectTechEvidence) and every webappanalyzer fingerprint (fingerprints.ts over packages/leads/data/webappanalyzer/
//! technologies.json, GPL-3.0 data, listed in NOTICE), then the versions the page shows (tech-versions.ts) and whether
//! each is current, outdated or past its end of life (tech-lifecycle.ts).
//!
//! The data file is read at compile time (include_str!) and parsed once, keeping JSON's key order (the TypeScript
//! walks the rules and their meta/header/cookie maps in that order). Each pattern's required text (fingerprints.ts
//! requiredText) is worked out when the rules load; a pattern runs only when that text is on the page (a bitmap of
//! the page's three-character sequences, then a substring test), and its regular expression is translated from
//! JavaScript and compiled on first use and kept. A pattern JavaScript itself can't compile is skipped, as the
//! TypeScript does; [`untranslatable`] lists the ones this translation can't read (a test keeps it equal to those).

use std::borrow::Cow;
use std::collections::{BTreeMap, HashMap, HashSet};
use std::fmt;
use std::sync::OnceLock;

use fancy_regex::Regex;
use serde::de::{Deserialize, Deserializer, MapAccess, SeqAccess, Visitor};
use serde_json::{json, Map, Value};

use crate::ejs;
use crate::tasks::intel::tools::{canonical_tool, group_category};
use crate::tasks::outreach::js;

// ---------------------------------------------------------------- JSON with its key order

/// A JSON value with objects in the file's key order (serde_json's Map sorts them).
#[derive(Debug, Clone)]
enum J {
    Null,
    Bool,
    Num(f64),
    Str(String),
    Arr(Vec<J>),
    Obj(Vec<(String, J)>),
}

impl<'de> Deserialize<'de> for J {
    fn deserialize<D: Deserializer<'de>>(d: D) -> Result<J, D::Error> {
        struct V;
        impl<'de> Visitor<'de> for V {
            type Value = J;
            fn expecting(&self, f: &mut fmt::Formatter) -> fmt::Result {
                f.write_str("JSON")
            }
            fn visit_unit<E>(self) -> Result<J, E> {
                Ok(J::Null)
            }
            fn visit_bool<E>(self, _: bool) -> Result<J, E> {
                Ok(J::Bool)
            }
            fn visit_i64<E>(self, v: i64) -> Result<J, E> {
                Ok(J::Num(v as f64))
            }
            fn visit_u64<E>(self, v: u64) -> Result<J, E> {
                Ok(J::Num(v as f64))
            }
            fn visit_f64<E>(self, v: f64) -> Result<J, E> {
                Ok(J::Num(v))
            }
            fn visit_str<E>(self, v: &str) -> Result<J, E> {
                Ok(J::Str(v.to_string()))
            }
            fn visit_string<E>(self, v: String) -> Result<J, E> {
                Ok(J::Str(v))
            }
            fn visit_seq<A: SeqAccess<'de>>(self, mut a: A) -> Result<J, A::Error> {
                let mut out = Vec::new();
                while let Some(x) = a.next_element()? {
                    out.push(x);
                }
                Ok(J::Arr(out))
            }
            fn visit_map<A: MapAccess<'de>>(self, mut a: A) -> Result<J, A::Error> {
                let mut out: Vec<(String, J)> = Vec::new();
                while let Some((k, v)) = a.next_entry::<String, J>()? {
                    // A repeated key keeps its first place and takes the last value, as JSON.parse does.
                    match out.iter_mut().find(|(x, _)| *x == k) {
                        Some(e) => e.1 = v,
                        None => out.push((k, v)),
                    }
                }
                Ok(J::Obj(out))
            }
        }
        d.deserialize_any(V)
    }
}

impl J {
    fn get(&self, k: &str) -> Option<&J> {
        match self {
            J::Obj(o) => o.iter().find(|(x, _)| x == k).map(|(_, v)| v),
            _ => None,
        }
    }
    fn str(&self) -> Option<&str> {
        match self {
            J::Str(s) => Some(s),
            _ => None,
        }
    }
    /// `String(x)` for the values the data holds.
    fn text(&self) -> String {
        match self {
            J::Str(s) => s.clone(),
            J::Num(n) => js_num(*n),
            J::Bool => "true".into(),
            J::Null => "null".into(),
            _ => String::new(),
        }
    }
}

fn js_num(n: f64) -> String {
    if n.fract() == 0.0 && n.abs() < 1e21 {
        format!("{}", n as i64)
    } else {
        format!("{n}")
    }
}

// ---------------------------------------------------------------- UTF-16 helpers

fn len16(s: &str) -> usize {
    s.encode_utf16().count()
}

/// `s.length > n ? s.slice(0, n) : s` (UTF-16 units).
fn cut16(s: &str, n: usize) -> Cow<'_, str> {
    if s.len() <= n {
        return Cow::Borrowed(s);
    }
    Cow::Owned(crate::tasks::js::slice(s, n))
}

fn slice16(s: &str, n: usize) -> String {
    crate::tasks::js::slice(s, n)
}

// ---------------------------------------------------------------- JavaScript regular expressions

/// A JavaScript regular expression (no `u` flag; flags `i`, `m`, `s`) as a fancy-regex, or why it can't be read.
/// Extends outreach/js.rs's translation with what webappanalyzer's patterns use: back-references, `\B`, `\D`/`\S`/`\W`
/// inside classes, identity escapes of letters (`\e` is "e" without the `u` flag), `\p{…}` read as "p{…}", a `{` that
/// isn't a quantifier read as itself, `[]` and `[^]`, `\cX`, `\f`, `\v`, `\0` and legacy octal escapes.
pub fn js_regex(source: &str, flags: &str) -> Result<Regex, String> {
    const WORD: &str = "0-9A-Za-z_";
    const BOUNDARY: &str = "(?:(?<=[0-9A-Za-z_])(?![0-9A-Za-z_])|(?<![0-9A-Za-z_])(?=[0-9A-Za-z_]))";
    const NOT_BOUNDARY: &str = "(?:(?<=[0-9A-Za-z_])(?=[0-9A-Za-z_])|(?<![0-9A-Za-z_])(?![0-9A-Za-z_]))";
    const SPACE_LIT: &str = "\t\n\u{b}\u{c}\r \u{a0}\u{1680}\u{2000}-\u{200a}\u{2028}\u{2029}\u{202f}\u{205f}\u{3000}\u{feff}";
    let chars: Vec<char> = source.chars().collect();
    // Capturing groups (for telling a back-reference from a legacy octal escape) and whether any is named.
    let (mut groups, mut named) = (0usize, false);
    {
        let (mut i, mut cls) = (0, false);
        while i < chars.len() {
            match chars[i] {
                '\\' => i += 1,
                '[' if !cls => cls = true,
                ']' if cls => cls = false,
                '(' if !cls => {
                    if chars.get(i + 1) != Some(&'?') {
                        groups += 1;
                    } else if chars.get(i + 2) == Some(&'<') && !matches!(chars.get(i + 3), Some('=') | Some('!')) {
                        groups += 1;
                        named = true;
                    }
                }
                _ => {}
            }
            i += 1;
        }
    }
    let lit = |out: &mut String, c: char, in_class: bool| {
        let special = if in_class { "\\]^-[&~" } else { "\\.+*?()|[]{}^$#&-~" };
        if special.contains(c) {
            out.push('\\');
        }
        out.push(c);
    };
    let mut out = String::with_capacity(source.len() * 2);
    if flags.contains('i') {
        out.push_str("(?i)");
    }
    if flags.contains('m') {
        out.push_str("(?m)");
    }
    let dot_all = flags.contains('s');
    let mut i = 0;
    let mut in_class = false;
    let hex = |s: &[char]| -> Option<u32> {
        let t: String = s.iter().collect();
        if t.chars().all(|c| c.is_ascii_hexdigit()) && !t.is_empty() {
            u32::from_str_radix(&t, 16).ok()
        } else {
            None
        }
    };
    while i < chars.len() {
        let c = chars[i];
        if c == '\\' {
            let Some(&n) = chars.get(i + 1) else { return Err("a pattern can't end with a backslash".into()) };
            i += 2;
            match n {
                'd' => out.push_str(if in_class { "0-9" } else { "[0-9]" }),
                'D' => out.push_str("[^0-9]"),
                'w' => out.push_str(&if in_class { WORD.to_string() } else { format!("[{WORD}]") }),
                'W' => out.push_str(&format!("[^{WORD}]")),
                's' => out.push_str(&if in_class { SPACE_LIT.to_string() } else { format!("[{SPACE_LIT}]") }),
                'S' => out.push_str(&format!("[^{SPACE_LIT}]")),
                'b' if in_class => lit(&mut out, '\u{8}', true),
                'b' => out.push_str(BOUNDARY),
                'B' if !in_class => out.push_str(NOT_BOUNDARY),
                'n' | 'r' | 't' => {
                    out.push('\\');
                    out.push(n);
                }
                'f' => lit(&mut out, '\u{c}', in_class),
                'v' => lit(&mut out, '\u{b}', in_class),
                'x' | 'u' => {
                    let len = if n == 'u' { 4 } else { 2 };
                    match chars.get(i..i + len).and_then(hex).and_then(char::from_u32) {
                        Some(ch) => {
                            i += len;
                            lit(&mut out, ch, in_class);
                        }
                        None => lit(&mut out, n, in_class),
                    }
                }
                'c' => match chars.get(i) {
                    Some(l) if l.is_ascii_alphabetic() => {
                        i += 1;
                        lit(&mut out, char::from_u32(*l as u32 % 32).unwrap_or('\0'), in_class);
                    }
                    _ => {
                        lit(&mut out, '\\', in_class);
                        lit(&mut out, 'c', in_class);
                    }
                },
                'k' if named && !in_class && chars.get(i) == Some(&'<') => {
                    let close = chars[i..].iter().position(|c| *c == '>').ok_or("bad \\k")?;
                    out.push_str("\\k");
                    out.extend(&chars[i..=i + close]);
                    i += close + 1;
                }
                '0'..='9' => {
                    let mut j = i;
                    while j < chars.len() && chars[j].is_ascii_digit() {
                        j += 1;
                    }
                    let digits: String = std::iter::once(n).chain(chars[i..j].iter().copied()).collect();
                    let num: usize = digits.parse().unwrap_or(usize::MAX);
                    if n != '0' && !in_class && num <= groups {
                        i = j;
                        out.push_str(&format!("(?:\\{num})"));
                    } else if n >= '8' {
                        // \8 and \9 without that many groups are the digits themselves.
                        lit(&mut out, n, in_class);
                    } else {
                        // A legacy octal escape: up to three octal digits, at most 0o377.
                        let mut v = n.to_digit(8).unwrap_or(0);
                        let mut k = i;
                        while k < chars.len() && k < i + 2 && chars[k].is_digit(8) && v * 8 + chars[k].to_digit(8).unwrap_or(0) <= 0o377 {
                            v = v * 8 + chars[k].to_digit(8).unwrap_or(0);
                            k += 1;
                        }
                        i = k;
                        lit(&mut out, char::from_u32(v).unwrap_or('\0'), in_class);
                    }
                }
                // Without the u flag any other escape is the character itself (\p{L} is "p{L}").
                other => lit(&mut out, other, in_class),
            }
            continue;
        }
        i += 1;
        if in_class {
            match c {
                ']' => {
                    in_class = false;
                    out.push(']');
                }
                '[' | '&' | '~' => {
                    out.push('\\');
                    out.push(c);
                }
                _ => out.push(c),
            }
            continue;
        }
        match c {
            '[' => {
                if chars.get(i) == Some(&']') {
                    // [] matches nothing.
                    i += 1;
                    out.push_str("(?!)");
                } else if chars.get(i) == Some(&'^') && chars.get(i + 1) == Some(&']') {
                    // [^] matches anything.
                    i += 2;
                    out.push_str("(?s:.)");
                } else {
                    in_class = true;
                    out.push('[');
                    if chars.get(i) == Some(&'^') {
                        out.push('^');
                        i += 1;
                    }
                }
            }
            '{' => {
                // A quantifier only when it reads as one ({n}, {n,}, {n,m}); otherwise a plain brace.
                let mut j = i;
                let digits = |j: &mut usize| {
                    let s = *j;
                    while *j < chars.len() && chars[*j].is_ascii_digit() {
                        *j += 1;
                    }
                    *j > s
                };
                let ok = digits(&mut j) && {
                    if chars.get(j) == Some(&',') {
                        j += 1;
                        digits(&mut j);
                    }
                    chars.get(j) == Some(&'}')
                };
                if ok {
                    out.push('{');
                    out.extend(&chars[i..=j]);
                    i = j + 1;
                } else {
                    out.push_str("\\{");
                }
            }
            '}' => out.push_str("\\}"),
            ']' => out.push_str("\\]"),
            '#' => out.push_str("\\#"),
            '.' if dot_all => out.push_str("(?s:.)"),
            '.' => out.push_str("[^\n\r\u{2028}\u{2029}]"),
            _ => out.push(c),
        }
    }
    if in_class {
        return Err("unterminated character class".into());
    }
    fancy_regex::RegexBuilder::new(&out).backtrack_limit(2_000_000).build().map_err(|e| e.to_string())
}

/// `re.exec(text)`: the match and its groups ("" for a group that took no part), or None.
fn exec(re: &Regex, text: &str) -> Option<Vec<String>> {
    let c = re.captures(text).ok().flatten()?;
    Some((0..c.len()).map(|n| c.get(n).map(|m| m.as_str().to_string()).unwrap_or_default()).collect())
}

// ---------------------------------------------------------------- required text (fingerprints.ts requiredText)

#[derive(Debug)]
enum Item {
    Lit { ch: String, opt: bool, rep: bool },
    Other { opt: bool },
    Group { alts: Vec<Vec<Item>>, opt: bool },
}

impl Item {
    fn set_opt(&mut self) {
        match self {
            Item::Lit { opt, .. } | Item::Other { opt } | Item::Group { opt, .. } => *opt = true,
        }
    }
    fn opt(&self) -> bool {
        match self {
            Item::Lit { opt, .. } | Item::Other { opt } | Item::Group { opt, .. } => *opt,
        }
    }
}

const ESCAPED_LITERAL: &str = "./\\-[]{}()*+?^$|:;,'\"=#&%!@~`<> _";

fn index_of(src: &[char], c: char, from: usize) -> isize {
    src.iter().skip(from).position(|x| *x == c).map(|p| (p + from) as isize).unwrap_or(-1)
}

fn lower_char(c: char) -> String {
    c.to_lowercase().collect()
}

fn parse_alts(src: &[char], at: &mut usize) -> Vec<Vec<Item>> {
    let mut alts: Vec<Vec<Item>> = vec![vec![]];
    while *at < src.len() {
        let ch = src[*at];
        if ch == ')' {
            break;
        }
        *at += 1;
        if ch == '|' {
            alts.push(vec![]);
            continue;
        }
        let mut item;
        if ch == '\\' {
            let Some(&next) = src.get(*at) else { break };
            *at += 1;
            item = if ESCAPED_LITERAL.contains(next) { Item::Lit { ch: lower_char(next), opt: false, rep: false } } else { Item::Other { opt: false } };
            if next == 'x' {
                *at += 2;
            } else if next == 'u' {
                if src.get(*at) == Some(&'{') {
                    // (a missing "}" would loop for ever in the TypeScript; the data has none)
                    let close = index_of(src, '}', *at);
                    *at = if close < 0 { src.len() } else { close as usize + 1 };
                } else {
                    *at += 4;
                }
            } else if (next == 'p' || next == 'P') && src.get(*at) == Some(&'{') {
                let close = index_of(src, '}', *at);
                *at = if close < 0 { src.len() } else { close as usize + 1 };
            }
        } else if ch == '[' {
            while *at < src.len() && src[*at] != ']' {
                *at += if src[*at] == '\\' { 2 } else { 1 };
            }
            *at += 1;
            item = Item::Other { opt: false };
        } else if ch == '(' {
            let rest = &src[(*at).min(src.len())..];
            let starts = |p: &str| p.chars().enumerate().all(|(k, c)| rest.get(k) == Some(&c));
            let look = starts("?=") || starts("?!") || starts("?<=") || starts("?<!");
            if src.get(*at) == Some(&'?') {
                // ^\?<[A-Za-z_]\w*>
                let mut named = 0;
                if rest.get(1) == Some(&'<') && rest.get(2).is_some_and(|c| c.is_ascii_alphabetic() || *c == '_') {
                    let mut k = 3;
                    while rest.get(k).is_some_and(|c| c.is_ascii_alphanumeric() || *c == '_') {
                        k += 1;
                    }
                    if rest.get(k) == Some(&'>') {
                        named = k + 1;
                    }
                }
                *at += if named > 0 {
                    named
                } else if look {
                    if src.get(*at + 1) == Some(&'<') {
                        3
                    } else {
                        2
                    }
                } else {
                    2
                };
            }
            let inner = parse_alts(src, at);
            *at += 1;
            item = if look { Item::Other { opt: true } } else { Item::Group { alts: inner, opt: false } };
        } else if ch == '.' || ch == '^' || ch == '$' {
            item = Item::Other { opt: false };
        } else {
            item = Item::Lit { ch: lower_char(ch), opt: false, rep: false };
        }
        let q = src.get(*at).copied();
        match q {
            Some('?') | Some('*') => {
                item.set_opt();
                *at += 1;
            }
            Some('+') => {
                if let Item::Lit { rep, .. } = &mut item {
                    *rep = true;
                }
                *at += 1;
            }
            Some('{') => {
                // ^\{(\d*)(,?)(\d*)\}
                let rest = &src[*at..];
                let mut k = 1;
                let d1s = k;
                while rest.get(k).is_some_and(|c| c.is_ascii_digit()) {
                    k += 1;
                }
                let d1: String = rest[d1s..k].iter().collect();
                if rest.get(k) == Some(&',') {
                    k += 1;
                }
                while rest.get(k).is_some_and(|c| c.is_ascii_digit()) {
                    k += 1;
                }
                if rest.get(k) == Some(&'}') {
                    if d1.is_empty() || d1 == "0" {
                        item.set_opt();
                    } else if let Item::Lit { rep, .. } = &mut item {
                        *rep = true;
                    }
                    *at += k + 1;
                }
            }
            _ => {}
        }
        if src.get(*at) == Some(&'?') && matches!(q, Some('?') | Some('*') | Some('+') | Some('{')) {
            *at += 1;
        }
        alts.last_mut().expect("alts").push(item);
    }
    alts
}

fn min_len(c: &[String]) -> usize {
    c.iter().map(|x| len16(x)).min().unwrap_or(usize::MAX)
}

/// A sequence's most selective clause (its shortest choice is the longest).
fn best_of(clauses: &[Vec<String>]) -> Option<Vec<String>> {
    let mut v: Vec<&Vec<String>> = clauses.iter().collect();
    v.sort_by_key(|c| std::cmp::Reverse(min_len(c)));
    v.first().map(|c| (*c).clone())
}

fn uniq(v: Vec<String>) -> Vec<String> {
    let mut seen = HashSet::new();
    v.into_iter().filter(|x| seen.insert(x.clone())).collect()
}

fn seq_clauses(items: &[Item]) -> Vec<Vec<String>> {
    let mut out: Vec<Vec<String>> = Vec::new();
    let mut run = String::new();
    let end = |run: &mut String, out: &mut Vec<Vec<String>>| {
        if len16(run) >= 3 {
            out.push(vec![run.clone()]);
        }
        run.clear();
    };
    for it in items {
        if it.opt() || matches!(it, Item::Other { .. }) {
            end(&mut run, &mut out);
            continue;
        }
        match it {
            Item::Lit { ch, rep, .. } => {
                run.push_str(ch);
                if *rep {
                    end(&mut run, &mut out);
                }
            }
            Item::Group { alts, .. } => {
                end(&mut run, &mut out);
                if alts.len() == 1 {
                    out.extend(seq_clauses(&alts[0]));
                } else {
                    let best: Vec<Option<Vec<String>>> = alts.iter().map(|a| best_of(&seq_clauses(a))).collect();
                    if best.iter().all(Option::is_some) {
                        out.push(uniq(best.into_iter().flatten().flatten().collect()));
                    }
                }
            }
            Item::Other { .. } => {}
        }
    }
    end(&mut run, &mut out);
    out
}

/// `requiredText(src)`: up to three clauses (all must hold), each any one of its strings; None when nothing could be
/// found (the expression then always runs).
pub fn required_text(src: &str) -> Option<Vec<Vec<String>>> {
    let chars: Vec<char> = src.chars().collect();
    let alts = parse_alts(&chars, &mut 0);
    let clauses: Vec<Vec<String>> = if alts.len() == 1 {
        seq_clauses(&alts[0])
    } else {
        let best: Vec<Option<Vec<String>>> = alts.iter().map(|a| best_of(&seq_clauses(a))).collect();
        if best.iter().all(Option::is_some) {
            vec![uniq(best.into_iter().flatten().flatten().collect())]
        } else {
            vec![]
        }
    };
    let mut picked: Vec<Vec<String>> = clauses;
    picked.sort_by_key(|c| std::cmp::Reverse(min_len(c)));
    picked.truncate(3);
    (!picked.is_empty()).then_some(picked)
}

// ---------------------------------------------------------------- the text index (fingerprints.ts textIndex)

/// A lower-cased text with a bitmap of its three-character sequences (UTF-16 units past Latin-1 share one slot).
pub struct TextIndex {
    pub lower: String,
    grams: Vec<u8>,
}

fn codes(s: &str) -> Vec<u32> {
    s.encode_utf16().map(|u| (u as u32).min(255)).collect()
}

impl TextIndex {
    pub fn new(lower: String) -> TextIndex {
        let mut grams = vec![0u8; 1 << 21];
        let c = codes(&lower);
        for w in c.windows(3) {
            let g = (w[0] << 16) | (w[1] << 8) | w[2];
            grams[(g >> 3) as usize] |= 1 << (g & 7);
        }
        TextIndex { lower, grams }
    }

    /// `indexHas(ix, s)`.
    pub fn has(&self, s: &str) -> bool {
        let c = codes(s);
        for w in c.windows(3) {
            let g = (w[0] << 16) | (w[1] << 8) | w[2];
            if self.grams[(g >> 3) as usize] & (1 << (g & 7)) == 0 {
                return false;
            }
        }
        self.lower.contains(s)
    }
}

fn has_required_str(need: &Option<Vec<Vec<String>>>, text: &str) -> bool {
    need.as_ref().is_none_or(|n| n.iter().all(|c| c.iter().any(|x| text.contains(x.as_str()))))
}

fn has_required_ix(need: &Option<Vec<Vec<String>>>, ix: &TextIndex) -> bool {
    need.as_ref().is_none_or(|n| n.iter().all(|c| c.iter().any(|x| ix.has(x))))
}

// ---------------------------------------------------------------- patterns and rules

/// A Wappalyzer pattern: its expression, the text a match needs, its version template and confidence.
pub struct Pattern {
    pub src: String,
    pub need: Option<Vec<Vec<String>>>,
    pub version: Option<String>,
    pub weight: f64,
    re: OnceLock<Option<Regex>>,
}

impl Pattern {
    fn compiled(&self) -> Option<&Regex> {
        self.re.get_or_init(|| js_regex(&self.src, "i").ok()).as_ref()
    }
}

/// `parsePattern(raw)`: the expression and its tags ("\;version:\1", "\;confidence:50").
pub fn parse_pattern(raw: &str) -> Pattern {
    let mut parts = raw.split("\\;");
    let src = parts.next().unwrap_or("").to_string();
    let (mut version, mut weight) = (None, 1.0);
    for t in parts {
        let Some(i) = t.find(':') else { continue };
        let k = js::trim(&t[..i]);
        let v = &t[i + 1..];
        let vt = js::trim(v);
        if k == "version" && !v.is_empty() {
            version = Some(v.to_string());
        } else if k == "confidence" && (1..=3).contains(&vt.len()) && vt.chars().all(|c| c.is_ascii_digit()) {
            weight = (vt.parse::<f64>().unwrap_or(0.0) / 100.0).clamp(0.0, 1.0);
        }
    }
    let need = required_text(&src);
    Pattern { src, need, version, weight, re: OnceLock::new() }
}

pub struct FingerprintRule {
    pub name: String,
    pub cats: Vec<i64>,
    /// Main group first.
    pub groups: Vec<&'static str>,
    pub category: Option<String>,
    pub html: Vec<Pattern>,
    pub script_src: Vec<Pattern>,
    pub scripts: Vec<Pattern>,
    pub url: Vec<Pattern>,
    pub meta: Vec<(String, Pattern)>,
    pub headers: Vec<(String, Pattern)>,
    pub cookies: Vec<(String, Pattern)>,
    pub js: Vec<String>,
    pub implies: Vec<(String, f64)>,
    pub excludes: Vec<String>,
    pub requires: Vec<String>,
    pub requires_category: Vec<i64>,
}

const GROUP_ORDER: [&str; 15] = ["crm", "ecommerce", "booking", "analytics", "ads", "email", "chat", "hosting", "cms", "payments", "cdn", "security", "consent", "support", "other"];

fn category_group(c: i64) -> Option<&'static str> {
    Some(match c {
        53 => "crm",
        6 | 108 => "ecommerce",
        72 | 93 | 104 => "booking",
        10 => "analytics",
        36 | 77 => "ads",
        32 | 75 => "email",
        52 => "chat",
        62 | 63 | 88 => "hosting",
        1 | 11 | 51 => "cms",
        41 | 91 => "payments",
        31 => "cdn",
        16 => "security",
        67 => "consent",
        _ => return None,
    })
}

/// `groupsFor(cats)`: the climbOS groups, main group first ("other" when none applies).
pub fn groups_for(cats: &[i64]) -> Vec<&'static str> {
    let set: HashSet<&str> = cats.iter().filter_map(|c| category_group(*c)).collect();
    let out: Vec<&'static str> = GROUP_ORDER.iter().copied().filter(|g| set.contains(g)).collect();
    if out.is_empty() {
        vec!["other"]
    } else {
        out
    }
}

/// `jsReadable(key)`: a dotted path, or a single name of at least five characters.
fn js_readable(key: &str) -> bool {
    let ident = |s: &str| {
        let mut c = s.chars();
        c.next().is_some_and(|f| f.is_ascii_alphabetic() || f == '_' || f == '$') && c.all(|x| x.is_ascii_alphanumeric() || x == '_' || x == '$')
    };
    if !key.split('.').all(ident) {
        return false;
    }
    key.contains('.') || len16(key) >= 5
}

fn list_of(v: Option<&J>) -> Vec<&J> {
    match v {
        Some(J::Arr(a)) => a.iter().collect(),
        Some(x @ J::Str(_)) => vec![x],
        _ => vec![],
    }
}

fn ints(v: Option<&J>) -> Vec<i64> {
    match v {
        Some(J::Arr(a)) => a.iter().filter_map(|x| if let J::Num(n) = x { (n.fract() == 0.0).then_some(*n as i64) } else { None }).collect(),
        _ => vec![],
    }
}

const WEAK_HEADERS: [&str; 3] = ["content-security-policy", "content-security-policy-report-only", "link"];

fn build_rule(name: &str, t: &J, categories: Option<&J>) -> FingerprintRule {
    let ids = ints(t.get("cats"));
    let pats = |k: &str| list_of(t.get(k)).into_iter().filter_map(J::str).map(parse_pattern).collect::<Vec<_>>();
    let pairs = |k: &str, skip: &[&str]| match t.get(k) {
        Some(J::Obj(o)) => o.iter().filter(|(k, _)| !skip.contains(&k.to_lowercase().as_str())).map(|(k, p)| (k.to_lowercase(), parse_pattern(&p.text()))).collect(),
        _ => vec![],
    };
    let names = |k: &str| list_of(t.get(k)).into_iter().map(|x| parse_pattern(&x.text())).collect::<Vec<_>>();
    FingerprintRule {
        name: name.to_string(),
        groups: groups_for(&ids),
        category: ids.first().and_then(|c| categories?.get(&js_num(*c as f64))?.str().map(str::to_string)),
        cats: ids,
        html: pats("html"),
        script_src: pats("scriptSrc"),
        scripts: pats("scripts"),
        url: pats("url"),
        meta: pairs("meta", &[]),
        headers: pairs("headers", &WEAK_HEADERS),
        cookies: pairs("cookies", &[]),
        js: match t.get("js") {
            Some(J::Obj(o)) => o.iter().map(|(k, _)| k.clone()).filter(|k| js_readable(k)).collect(),
            _ => vec![],
        },
        implies: names("implies").into_iter().map(|p| (p.src, p.weight)).collect(),
        excludes: names("excludes").into_iter().map(|p| p.src).collect(),
        requires: names("requires").into_iter().map(|p| p.src).collect(),
        requires_category: ints(t.get("requiresCategory")),
    }
}

/// The bundled rules, indexed by name and by canonical name.
pub struct Rules {
    pub rules: Vec<FingerprintRule>,
    pub commit: String,
    by_name: HashMap<String, usize>,
    by_canonical: HashMap<String, usize>,
}

/// The webappanalyzer rules, built once (~7,700; their expressions compile on first use).
pub fn rules() -> &'static Rules {
    static R: OnceLock<Rules> = OnceLock::new();
    R.get_or_init(|| {
        let data: J = serde_json::from_str(include_str!("../../../../../../packages/leads/data/webappanalyzer/technologies.json")).expect("technologies.json");
        let cats = data.get("categories");
        let rules: Vec<FingerprintRule> = match data.get("technologies") {
            Some(J::Obj(o)) => o.iter().map(|(n, t)| build_rule(n, t, cats)).collect(),
            _ => vec![],
        };
        let mut by_name = HashMap::new();
        let mut by_canonical = HashMap::new();
        for (i, r) in rules.iter().enumerate() {
            by_name.insert(r.name.clone(), i);
            by_canonical.insert(canonical_tool(&r.name).to_lowercase(), i);
        }
        Rules { commit: data.get("commit").and_then(J::str).unwrap_or("").to_string(), rules, by_name, by_canonical }
    })
}

/// tools.ts RULESET_VERSION.
pub fn ruleset_version() -> String {
    format!("2026-12-01:{}", rules().commit.chars().take(12).collect::<String>())
}

/// Every pattern this translation can't compile (the data's `src`), for the test that keeps the list equal to the
/// patterns JavaScript itself can't compile.
pub fn untranslatable() -> Vec<String> {
    let mut out = Vec::new();
    for r in &rules().rules {
        let all = r.html.iter().chain(&r.script_src).chain(&r.scripts).chain(&r.url).chain(r.meta.iter().map(|(_, p)| p)).chain(r.headers.iter().map(|(_, p)| p)).chain(r.cookies.iter().map(|(_, p)| p));
        for p in all {
            if let Err(e) = js_regex(&p.src, "i") {
                out.push(format!("{} :: {} :: {e}", r.name, p.src));
            }
        }
    }
    out
}

// ---------------------------------------------------------------- the page (fingerprints.ts pageParts)

const MAX_FINGERPRINT_HTML: usize = 600_000;
const MAX_INLINE: usize = 300_000;
const MAX_INDEXED_HTML: usize = 2_000_000;

struct PageParts<'a> {
    page: Cow<'a, str>,
    index: &'a TextIndex,
    url: &'a str,
    script_src: Vec<String>,
    script_src_lower: String,
    inline: String,
    meta: Vec<(String, Vec<String>)>,
    headers: BTreeMap<String, String>,
    cookies: Vec<(String, String)>,
    paths: HashSet<String>,
    defined: HashSet<String>,
}

fn collect_meta(page: &str) -> Vec<(String, Vec<String>)> {
    let mut meta: Vec<(String, Vec<String>)> = Vec::new();
    for m in ejs!(r"<meta\b[^>]*>", "gi").find_iter(page).filter_map(|m| m.ok()) {
        let tag = m.as_str();
        let key = js::group(ejs!(r#"\b(?:name|property|http-equiv)\s*=\s*["']([^"']+)["']"#, "i"), tag, 1).map(|k| k.to_lowercase());
        let content = ejs!(r#"\bcontent\s*=\s*["']([^"']*)["']"#, "i").captures(tag).ok().flatten().and_then(|c| c.get(1).map(|m| m.as_str().to_string()));
        if let (Some(k), Some(c)) = (key.filter(|k| !k.is_empty()), content) {
            match meta.iter_mut().find(|(x, _)| *x == k) {
                Some(e) => e.1.push(c),
                None => meta.push((k, vec![c])),
            }
        }
    }
    meta
}

fn lower_headers(headers: &BTreeMap<String, String>) -> BTreeMap<String, String> {
    headers.iter().map(|(k, v)| (k.to_lowercase(), v.clone())).collect()
}

fn script_srcs(page: &str) -> Vec<String> {
    ejs!(r#"<script\b[^>]*\bsrc\s*=\s*["']?([^"'\s>]+)"#, "gi").captures_iter(page).filter_map(|c| c.ok()).map(|c| c[1].to_string()).collect()
}

/// The script addresses and meta tags of a page, read once and shared by the three readers when they read the same
/// text (a page up to 600,000 characters).
struct Scan {
    len: usize,
    scripts: Vec<String>,
    meta: Vec<(String, Vec<String>)>,
}

impl Scan {
    fn of(page: &str) -> Scan {
        Scan { len: page.len(), scripts: script_srcs(page), meta: collect_meta(page) }
    }
}

/// `[...page.matchAll(/<script\b(?![^>]*\bsrc\s*=)[^>]*>([\s\S]*?)<\/script>/gi)].map((m) => m[1])`, without a
/// backtracking engine over the whole page: each "<script" is tried in turn as the expression would.
fn inline_scripts(page: &str) -> Vec<String> {
    let b = page.as_bytes();
    let lower = page.to_ascii_lowercase();
    let lb = lower.as_bytes();
    let word = |c: u8| c.is_ascii_alphanumeric() || c == b'_';
    let space = |s: &str| s.chars().next().is_some_and(js::is_space);
    let mut out = Vec::new();
    let mut from = 0;
    while let Some(p) = lower[from..].find("<script").map(|p| p + from) {
        let after = p + 7;
        if after < b.len() && word(b[after]) {
            from = p + 1;
            continue;
        }
        // [^>]* then ">": the tag's attributes.
        let Some(gt) = lower[after..].find('>').map(|g| g + after) else { break };
        let attrs = &lower[after..gt];
        // \bsrc\s*= anywhere in them.
        let has_src = attrs.match_indices("src").any(|(i, _)| {
            let abs = after + i;
            let before_ok = !word(lb[abs - 1]);
            let mut rest = &page[abs + 3..gt];
            while space(rest) {
                rest = &rest[rest.chars().next().map_or(1, char::len_utf8)..];
            }
            before_ok && rest.starts_with('=')
        });
        if has_src {
            from = p + 1;
            continue;
        }
        let Some(end) = lower[gt + 1..].find("</script>").map(|e| e + gt + 1) else {
            from = p + 1;
            continue;
        };
        out.push(page[gt + 1..end].to_string());
        from = end + 9;
    }
    out
}

fn page_parts<'a>(html: &'a str, headers: &BTreeMap<String, String>, url: &'a str, index: &'a TextIndex, scan: &Scan) -> PageParts<'a> {
    let page = cut16(html, MAX_FINGERPRINT_HTML);
    let shared = page.len() == scan.len;
    let script_src = if shared { scan.scripts.clone() } else { script_srcs(&page) };
    let inline_all = inline_scripts(&page);
    let inline = slice16(&inline_all.join("\n"), MAX_INLINE);
    let meta = if shared { scan.meta.clone() } else { collect_meta(&page) };
    let lower = lower_headers(headers);
    let mut cookies: Vec<(String, String)> = Vec::new();
    for c in ejs!(r"(?:^|,\s*)([^=;,\s]+)=([^;,]*)", "g").captures_iter(lower.get("set-cookie").map(String::as_str).unwrap_or("")).filter_map(|c| c.ok()) {
        let (k, v) = (c[1].to_lowercase(), c[2].to_string());
        match cookies.iter_mut().find(|(x, _)| *x == k) {
            Some(e) => e.1 = v,
            None => cookies.push((k, v)),
        }
    }
    let mut paths = HashSet::new();
    for m in ejs!(r"[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)+", "g").find_iter(&inline).filter_map(|m| m.ok()) {
        let parts: Vec<&str> = m.as_str().split('.').collect();
        for i in 2..=parts.len() {
            paths.insert(parts[..i].join("."));
        }
    }
    let defined = ejs!(r"(?:\bwindow\.|\bself\.|\bvar\s+|\blet\s+|\bconst\s+)([A-Za-z_$][\w$]*)\s*=[^=]", "g").captures_iter(&inline).filter_map(|c| c.ok()).map(|c| c[1].to_string()).collect();
    let script_src_lower = script_src.join("\n").to_lowercase();
    PageParts { page, index, url, script_src, script_src_lower, inline, meta, headers: lower, cookies, paths, defined }
}

// ---------------------------------------------------------------- matching

/// `versionFrom(template, m)`: a version from a match and a Wappalyzer template; None unless it looks like one.
fn version_from(template: Option<&str>, m: &[String]) -> Option<String> {
    let template = template?;
    let group = |n: &str| n.parse::<usize>().ok().and_then(|n| m.get(n)).cloned().unwrap_or_default();
    let mut out = template.to_string();
    if let Some(c) = ejs!(r"\\(\d)\?([^:]*):(.*)$").captures(&out).ok().flatten() {
        let whole = c.get(0).expect("match");
        let pick = if group(&c[1]).is_empty() { c[3].to_string() } else { c[2].to_string() };
        out = format!("{}{}{}", &out[..whole.start()], pick, &out[whole.end()..]);
    }
    let out = ejs!(r"\\(\d)").replace_all(&out, |c: &fancy_regex::Captures| group(&c[1])).into_owned();
    let out = js::trim(&out).to_string();
    (js::test(ejs!(r"^\d+(?:\.\d+){0,3}(?:[-.]?[a-z0-9]+)?$", "i"), &out) && len16(&out) <= 30).then_some(out)
}

#[derive(Debug, Clone)]
struct Hit {
    evidence: String,
    confidence: f64,
    version: Option<String>,
}

fn test(p: &Pattern, text: &str, filter: Option<&TextIndex>) -> Option<Vec<String>> {
    if let Some(ix) = filter {
        if !has_required_ix(&p.need, ix) {
            return None;
        }
    }
    exec(p.compiled()?, text)
}

fn take(hit: &mut Option<Hit>, evidence: String, base: f64, pat: &Pattern, m: &[String]) {
    let version = version_from(pat.version.as_deref(), m);
    match hit {
        None => *hit = Some(Hit { evidence, confidence: base * pat.weight, version }),
        Some(h) if h.version.is_none() && version.is_some() => h.version = version,
        _ => {}
    }
}

fn match_rule(r: &FingerprintRule, p: &PageParts) -> Option<Hit> {
    let mut hit: Option<Hit> = None;
    for pat in &r.script_src {
        if !has_required_str(&pat.need, &p.script_src_lower) {
            continue;
        }
        for s in &p.script_src {
            if let Some(m) = test(pat, s, None) {
                take(&mut hit, format!("script {}", slice16(s, 200)), 0.85, pat, &m);
                break;
            }
        }
        if hit.as_ref().is_some_and(|h| h.version.is_some()) {
            return hit;
        }
    }
    for pat in &r.html {
        if let Some(m) = test(pat, &p.page, Some(p.index)) {
            take(&mut hit, format!("page contains {}", slice16(&m[0], 120)), 0.7, pat, &m);
        }
    }
    if !p.inline.is_empty() {
        for pat in &r.scripts {
            if let Some(m) = test(pat, &p.inline, Some(p.index)) {
                take(&mut hit, "inline script".into(), 0.65, pat, &m);
            }
        }
    }
    for (k, pat) in &r.meta {
        let Some((_, vals)) = p.meta.iter().find(|(x, _)| x == k) else { continue };
        for v in vals {
            if let Some(m) = test(pat, v, None) {
                take(&mut hit, format!("meta {k}=\"{}\"", slice16(v, 120)), 0.85, pat, &m);
                break;
            }
        }
    }
    for (k, pat) in &r.headers {
        let Some(v) = p.headers.get(k) else { continue };
        if let Some(m) = test(pat, v, None) {
            take(&mut hit, format!("header {k}: {}", slice16(v, 120)), 0.85, pat, &m);
        }
    }
    for (k, pat) in &r.cookies {
        let Some((_, v)) = p.cookies.iter().find(|(x, _)| x == k) else { continue };
        if let Some(m) = test(pat, v, None) {
            take(&mut hit, format!("cookie {k}"), 0.8, pat, &m);
        }
    }
    if hit.is_none() && !p.url.is_empty() {
        for pat in &r.url {
            if let Some(m) = test(pat, p.url, None) {
                take(&mut hit, format!("address {}", slice16(p.url, 120)), 0.7, pat, &m);
            }
        }
    }
    if hit.is_none() {
        for key in &r.js {
            if if key.contains('.') { p.paths.contains(key) } else { p.defined.contains(key) } {
                hit = Some(Hit { evidence: format!("inline script mentions {key}"), confidence: 0.5, version: None });
                break;
            }
        }
    }
    hit
}

struct Fingerprinted {
    rule: usize,
    evidence: String,
    confidence: f64,
    version: Option<String>,
}

/// `fingerprint(rules, parts)`: every technology seen, after implies, requires, requiresCategory and excludes.
fn fingerprint(set: &Rules, parts: &PageParts) -> Vec<Fingerprinted> {
    let rules = &set.rules;
    // Insertion order, with deletions (a slot set to None).
    let mut found: Vec<Option<Fingerprinted>> = Vec::new();
    let mut at: HashMap<usize, usize> = HashMap::new();
    for (i, r) in rules.iter().enumerate() {
        if let Some(h) = match_rule(r, parts) {
            at.insert(i, found.len());
            found.push(Some(Fingerprinted { rule: i, evidence: h.evidence, confidence: h.confidence, version: h.version }));
        }
    }
    // Implies (transitively), first in first out.
    let mut queue: std::collections::VecDeque<usize> = (0..found.len()).collect();
    while let Some(slot) = queue.pop_front() {
        let (ri, conf) = {
            let t = found[slot].as_ref().expect("found");
            (t.rule, t.confidence)
        };
        for (imp, w) in &rules[ri].implies {
            let Some(&ix) = set.by_name.get(imp) else { continue };
            if at.contains_key(&ix) {
                continue;
            }
            at.insert(ix, found.len());
            found.push(Some(Fingerprinted { rule: ix, evidence: format!("implied by {}", rules[ri].name), confidence: conf.min(0.6) * w, version: None }));
            queue.push_back(found.len() - 1);
        }
    }
    // Requires: drop until nothing changes.
    loop {
        let mut changed = false;
        let cats: HashSet<i64> = found.iter().flatten().flat_map(|t| rules[t.rule].cats.iter().copied()).collect();
        let snapshot: Vec<usize> = found.iter().enumerate().filter(|(_, t)| t.is_some()).map(|(i, _)| i).collect();
        for slot in snapshot {
            let Some(t) = &found[slot] else { continue };
            let r = &rules[t.rule];
            let missing = r.requires.iter().any(|n| set.by_name.get(n).is_none_or(|ix| !at.contains_key(ix)))
                || (!r.requires_category.is_empty() && !r.requires_category.iter().any(|c| cats.contains(c)));
            if missing {
                at.remove(&t.rule);
                found[slot] = None;
                changed = true;
            }
        }
        if !changed {
            break;
        }
    }
    let snapshot: Vec<usize> = found.iter().flatten().map(|t| t.rule).collect();
    for ri in snapshot {
        for x in &rules[ri].excludes {
            if let Some(&ix) = set.by_name.get(x) {
                if let Some(slot) = at.remove(&ix) {
                    found[slot] = None;
                }
            }
        }
    }
    found.into_iter().flatten().collect()
}

// ---------------------------------------------------------------- climbOS's own rules with evidence (tech.ts)

/// tech-rules.ts TECH_VENDOR: the fixed entries, then each rule's own vendor.
fn tech_vendor() -> &'static HashMap<String, String> {
    static V: OnceLock<HashMap<String, String>> = OnceLock::new();
    V.get_or_init(|| {
        let ts = include_str!("../../../../../../packages/leads/src/tech-rules.ts");
        let start = ts.find("export const TECH_VENDOR").expect("TECH_VENDOR");
        let end = start + ts[start..].find("...Object.fromEntries").expect("TECH_VENDOR's rules");
        let mut out = HashMap::new();
        for c in ejs!(r#"^\s*(?:"([^"]+)"|([A-Za-z_][\w]*)):\s*"([^"]*)",?\s*$"#, "m").captures_iter(&ts[start..end]).filter_map(|c| c.ok()) {
            let k = c.get(1).or(c.get(2)).map(|m| m.as_str().to_string()).unwrap_or_default();
            out.insert(k, c[3].to_string());
        }
        for r in super::super::enrich::tech::rules() {
            if let Some(v) = &r.vendor {
                out.insert(r.name.clone(), v.clone());
            }
        }
        out
    })
}

/// The own html patterns' required text, worked out once.
/// A pattern's required text (clauses of alternatives), None when nothing could be found.
type Need = Option<Vec<Vec<String>>>;

fn own_needs() -> &'static Vec<Vec<Need>> {
    static N: OnceLock<Vec<Vec<Need>>> = OnceLock::new();
    N.get_or_init(|| super::super::enrich::tech::rules().iter().map(|r| r.html_src.iter().map(|s| required_text(s)).collect()).collect())
}

struct OwnTech {
    name: String,
    category: String,
    vendor: Option<String>,
    evidence: String,
    confidence: f64,
}

fn cookie_names(set_cookie: Option<&str>) -> Vec<String> {
    let Some(s) = set_cookie.filter(|s| !s.is_empty()) else { return vec![] };
    ejs!(r"(?:^|,\s*)([^=;,\s]+)=", "g").captures_iter(s).filter_map(|c| c.ok()).map(|c| c[1].to_string()).collect()
}

/// `detectTechEvidence(html, headers, index)`.
fn detect_tech_evidence(html: &str, headers: &BTreeMap<String, String>, ix: &TextIndex, scan: &Scan) -> Vec<OwnTech> {
    use super::super::enrich::tech::{rules as own_rules, TechRule};
    let page = cut16(html, MAX_INDEXED_HTML);
    let lower = lower_headers(headers);
    let (scripts, meta) = (&scan.scripts, &scan.meta);
    let cookies = cookie_names(lower.get("set-cookie").map(String::as_str));
    let all = own_rules();
    let needs = own_needs();
    let evidence = |ri: usize, rule: &TechRule| -> Option<(String, f64)> {
        for re in &rule.scripts {
            if let Some(s) = scripts.iter().find(|x| js::test(re, x)) {
                return Some((format!("script {}", slice16(s, 200)), 0.9));
            }
        }
        for (k, re) in rule.html.iter().enumerate() {
            if !has_required_ix(&needs[ri][k], ix) {
                continue;
            }
            if let Some(m) = exec(re, &page) {
                return Some((format!("page contains {}", slice16(&m[0], 120)), 0.75));
            }
        }
        for (k, re) in &rule.meta {
            if let Some(v) = meta.iter().find(|(x, _)| x == k).and_then(|(_, v)| v.iter().find(|x| js::test(re, x))) {
                return Some((format!("meta {k}=\"{}\"", slice16(v, 120)), 0.9));
            }
        }
        for (k, re) in &rule.headers {
            if let Some(v) = lower.get(k).filter(|v| js::test(re, v)) {
                return Some((format!("header {k}: {}", slice16(v, 120)), 0.9));
            }
        }
        for re in &rule.cookies {
            if let Some(c) = cookies.iter().find(|x| js::test(re, x)) {
                return Some((format!("cookie {}", slice16(c, 80)), 0.85));
            }
        }
        None
    };
    fn add(ri: usize, ev: (String, f64), all: &[TechRule], found: &mut Vec<OwnTech>) {
        let rule = &all[ri];
        if found.iter().any(|t| t.name == rule.name) {
            return;
        }
        let conf = ev.1;
        found.push(OwnTech { name: rule.name.clone(), category: rule.category.clone(), vendor: tech_vendor().get(&rule.name).cloned(), evidence: ev.0, confidence: conf });
        for implied in &rule.implies {
            if let Some(j) = all.iter().rposition(|r| r.name == *implied) {
                add(j, (format!("implied by {}", rule.name), conf.min(0.7)), all, found);
            }
        }
    }
    let mut found = Vec::new();
    for (ri, rule) in all.iter().enumerate() {
        if let Some(ev) = evidence(ri, rule) {
            add(ri, ev, all, &mut found);
        }
    }
    found
}

// ---------------------------------------------------------------- versions (tech-versions.ts)

struct VersionReading {
    name: String,
    version: String,
    evidence: String,
    confidence: f64,
}

const V: &str = r"(\d+\.\d+(?:\.\d+){0,2})";

fn decode_amp(u: &str) -> String {
    js::replace_all(ejs!("&#0?38;", "g"), &u.replace("&amp;", "&"), "&")
}

fn ver_param(u: &str) -> Option<String> {
    js::group(ejs!(r"[?&]ver=(\d+\.\d+(?:\.\d+){0,2})(?:&|$)"), &decode_amp(u), 1)
}

fn wp_plugin(slug: &str) -> Option<&'static str> {
    Some(match slug {
        "woocommerce" => "WooCommerce",
        "elementor" => "Elementor",
        "elementor-pro" => "Elementor Pro",
        "contact-form-7" => "Contact Form 7",
        "wordpress-seo" => "Yoast SEO",
        "gravityforms" => "Gravity Forms",
        "wpforms-lite" | "wpforms" => "WPForms",
        "revslider" => "Slider Revolution",
        "jetpack" => "Jetpack",
        "complianz-gdpr" => "Complianz",
        "js_composer" => "wpBakery",
        _ => return None,
    })
}

/// `extractVersions(html, headers)`: every version the page shows reliably, one per technology.
fn extract_versions(html: &str, headers: &BTreeMap<String, String>, ix: &TextIndex, scan: &Scan) -> Vec<VersionReading> {
    let html = cut16(html, 2_000_000);
    let html: &str = &html;
    let (scripts, meta) = (&scan.scripts, &scan.meta);
    // A link tag needs "<link" on the page; each scan below first checks the index for text its match must contain.
    let links: Vec<String> = if ix.has("<link") { ejs!(r#"<link\b[^>]*\bhref\s*=\s*["']?([^"'\s>]+)"#, "gi").captures_iter(html).filter_map(|c| c.ok()).map(|c| c[1].to_string()).collect() } else { vec![] };
    let headers = lower_headers(headers);
    let mut out: Vec<VersionReading> = Vec::new();
    let mut add = |name: &str, version: Option<String>, evidence: &str, confidence: f64| {
        let Some(version) = version.filter(|v| !v.is_empty()) else { return };
        let key = name.to_lowercase();
        let r = VersionReading { name: name.into(), version, evidence: slice16(evidence, 200), confidence };
        match out.iter_mut().find(|x| x.name.to_lowercase() == key) {
            Some(prev) if prev.confidence < confidence => *prev = r,
            Some(_) => {}
            None => out.push(r),
        }
    };
    let generators: Vec<String> = meta.iter().find(|(k, _)| k == "generator").map(|(_, v)| v.clone()).unwrap_or_default();
    let g1 = |re: &Regex, s: &str| js::group(re, s, 1);

    // WordPress
    let mut wp: Option<String> = None;
    for g in &generators {
        if let Some(v) = g1(ejs!(&format!("^WordPress {V}"), "i"), g) {
            wp = Some(v.clone());
            add("WordPress", Some(v), &format!("meta generator=\"{g}\""), 0.95);
        }
    }
    let assets: Vec<&String> = links.iter().chain(scripts.iter()).collect();
    let core = assets.iter().find(|u| js::test(ejs!(r"\/wp-includes\/(?:css\/dist\/block-library\/style(?:\.min)?\.css|js\/wp-emoji-release\.min\.js)", "i"), u) && ver_param(u).is_some());
    if let Some(c) = core {
        if wp.is_none() {
            add("WordPress", ver_param(c), &format!("asset {c}"), 0.8);
        }
    }
    let wp_version = wp.clone().or_else(|| core.and_then(|c| ver_param(c)));

    // WordPress plugins
    for g in &generators {
        if let Some(v) = g1(ejs!(&format!("^WooCommerce {V}"), "i"), g) {
            add("WooCommerce", Some(v), &format!("meta generator=\"{g}\""), 0.95);
        }
        if let Some(v) = g1(ejs!(&format!("^Elementor {V}"), "i"), g) {
            add("Elementor", Some(v), &format!("meta generator=\"{g}\""), 0.95);
        }
        if let Some(v) = g1(ejs!(&format!("Slider Revolution {V}"), "i"), g) {
            add("Slider Revolution", Some(v), &format!("meta generator=\"{g}\""), 0.9);
        }
    }
    if let Some(m) = ix.has("optimized with the yoast seo").then(|| exec(ejs!(&format!("optimized with the Yoast SEO(?: Premium)? plugin v{V}"), "i"), html)).flatten() {
        add("Yoast SEO", Some(m[1].clone()), &m[0], 0.9);
    }
    for u in &assets {
        let plugin = js::group(ejs!(r"\/wp-content\/plugins\/([a-z0-9_-]+)\/", "i"), u, 1).and_then(|s| wp_plugin(&s.to_lowercase()));
        if let Some(plugin) = plugin {
            if let Some(ver) = ver_param(u) {
                if Some(&ver) != wp_version.as_ref() {
                    add(plugin, Some(ver), &format!("asset {u}"), 0.7);
                }
            }
        }
    }

    // jQuery
    for u in scripts {
        let d = decode_amp(u);
        if js::test(ejs!(r"jquery[-.]?(?:migrate|ui|mobile|cookie|validate|form|easing)", "i"), &d) {
            continue;
        }
        let file = g1(ejs!(&format!(r"/jquery-{V}(?:\.slim)?(?:\.min)?\.js"), "i"), &d);
        let cdn = g1(ejs!(&format!(r"/(?:ajax/libs/)?jquery/{V}/jquery(?:\.slim)?(?:\.min)?\.js"), "i"), &d).or_else(|| g1(ejs!(&format!(r"/jquery@{V}/"), "i"), &d));
        let wp_jq = if js::test(ejs!(r"\/wp-includes\/js\/jquery\/jquery(?:\.min)?\.js", "i"), &d) { ver_param(&d) } else { None };
        if file.is_some() {
            add("jQuery", file, &format!("script {u}"), 0.9);
        } else if cdn.is_some() {
            add("jQuery", cdn, &format!("script {u}"), 0.9);
        } else if wp_jq.is_some() {
            add("jQuery", wp_jq, &format!("script {u}"), 0.85);
        }
    }

    // Bootstrap
    for u in &assets {
        let d = decode_amp(u);
        let m = g1(ejs!(&format!(r"/bootstrap@{V}/dist/"), "i"), &d).or_else(|| g1(ejs!(&format!(r"/(?:twitter-)?bootstrap/{V}/(?:css|js)/bootstrap"), "i"), &d));
        if m.is_some() {
            add("Bootstrap", m, &format!("asset {u}"), 0.9);
        }
    }
    if let Some(m) = ix.has("getbootstrap.com").then(|| exec(ejs!(&format!(r"Bootstrap v{V} \(https?://getbootstrap\.com"), "i"), html)).flatten() {
        add("Bootstrap", Some(m[1].clone()), &m[0], 0.85);
    }

    // PHP and the web server
    let powered = headers.get("x-powered-by").cloned().unwrap_or_default();
    if let Some(v) = g1(ejs!(&format!("PHP/{V}"), "i"), &powered) {
        add("PHP", Some(v), &format!("header x-powered-by: {powered}"), 0.95);
    }
    let server = headers.get("server").cloned().unwrap_or_default();
    for (re, name) in [
        (ejs!(&format!("^Apache/{V}"), "i"), "Apache"),
        (ejs!(&format!("^nginx/{V}"), "i"), "Nginx"),
        (ejs!(&format!("^Microsoft-IIS/{V}"), "i"), "IIS"),
        (ejs!(&format!("^openresty/{V}"), "i"), "OpenResty"),
    ] {
        if let Some(v) = g1(re, &server) {
            add(name, Some(v), &format!("header server: {server}"), 0.95);
        }
    }
    if let Some(v) = g1(ejs!(&format!("PHP/{V}"), "i"), &server) {
        add("PHP", Some(v), &format!("header server: {server}"), 0.9);
    }

    // Magento
    if (ix.has("/static/") && ix.has("frontend/") && js::test(ejs!(r#"\/static\/(?:version\d+\/)?frontend\/[^"'\s]+\/[a-z]{2}_[A-Z]{2}\/"#), html)) || ix.has("data-mage-init=") {
        add("Magento", Some("2".into()), "Magento 2 static files (static/…/frontend/…)", 0.8);
    } else if ix.has("/skin/frontend/") && js::test(ejs!(r"\bMage\.Cookies\b|\/js\/mage\/"), html) {
        add("Magento", Some("1".into()), "Magento 1 skin and Mage scripts (skin/frontend/, Mage.Cookies)", 0.8);
    }

    // Drupal and Joomla
    let xgen = headers.get("x-generator").cloned().unwrap_or_default();
    for g in generators.iter().chain(std::iter::once(&xgen)) {
        if let Some(v) = g1(ejs!(r"^Drupal (\d{1,2})(?:\s|$|\()", "i"), g) {
            let ev = if *g == xgen { format!("header x-generator: {g}") } else { format!("meta generator=\"{g}\"") };
            add("Drupal", Some(v), &ev, 0.9);
        }
        if let Some(v) = g1(ejs!(&format!("^Joomla!? {V}"), "i"), g) {
            add("Joomla", Some(v), &format!("meta generator=\"{g}\""), 0.9);
        }
    }

    // React and Next.js
    for u in scripts {
        let d = decode_amp(u);
        let m = g1(ejs!(&format!(r"/react@{V}/umd/react"), "i"), &d).or_else(|| g1(ejs!(&format!(r"/react/{V}/umd/react"), "i"), &d));
        if m.is_some() {
            add("React", m, &format!("script {u}"), 0.9);
        }
    }
    for g in &generators {
        if let Some(v) = g1(ejs!(&format!(r"^Next\.js {V}"), "i"), g) {
            add("Next.js", Some(v), &format!("meta generator=\"{g}\""), 0.9);
        }
    }
    if let Some(v) = g1(ejs!(&format!(r"Next\.js {V}"), "i"), &powered) {
        add("Next.js", Some(v), &format!("header x-powered-by: {powered}"), 0.9);
    }
    out
}

// ---------------------------------------------------------------- lifecycle (tech-lifecycle.ts)

pub const LIFECYCLE_AS_OF: &str = "2026-12-01";
pub const LIFECYCLE_SOURCE: &str = "endoflife.date";

type Row = (String, Option<String>, String);

/// tech-lifecycle.ts TABLE, read from the file itself (so the two never differ).
fn table() -> &'static HashMap<String, Vec<Row>> {
    static T: OnceLock<HashMap<String, Vec<Row>>> = OnceLock::new();
    T.get_or_init(|| {
        let ts = include_str!("../../../../../../packages/leads/src/tech-lifecycle.ts");
        let start = ts.find("const TABLE: Record<string, Row[]> = {").expect("TABLE");
        let end = start + ts[start..].find("\n};").expect("end of TABLE");
        let mut out = HashMap::new();
        for line in ts[start..end].lines() {
            let Some(c) = ejs!(r#"^\s*"([^"]+)": \[(.*)\],?\s*$"#).captures(line).ok().flatten() else { continue };
            let rows = ejs!(r#"\["([^"]*)", (null|"[^"]*"), "([^"]*)"\]"#, "g")
                .captures_iter(&c[2])
                .filter_map(|r| r.ok())
                .map(|r| (r[1].to_string(), (&r[2] != "null").then(|| r[2].trim_matches('"').to_string()), r[3].to_string()))
                .collect();
            out.insert(c[1].to_string(), rows);
        }
        out
    })
}

fn lifecycle_product(name: &str) -> Option<&'static str> {
    Some(match name.to_lowercase().as_str() {
        "wordpress" => "wordpress",
        "php" => "php",
        "jquery" => "jquery",
        "bootstrap" => "bootstrap",
        "magento" => "magento",
        "drupal" => "drupal",
        "joomla" => "joomla",
        "react" => "react",
        "next.js" => "nextjs",
        "nginx" => "nginx",
        "apache" | "apache http server" => "apache-http-server",
        _ => return None,
    })
}

fn parse_int(x: &str) -> Option<i64> {
    let d: String = x.chars().take_while(|c| c.is_ascii_digit()).collect();
    d.parse().ok()
}

/// `compareVersions(a, b)`.
pub fn compare_versions(a: &str, b: &str) -> std::cmp::Ordering {
    let split = |s: &str| s.split(['.', '-']).map(parse_int).collect::<Vec<_>>();
    let (pa, pb) = (split(a), split(b));
    for i in 0..pa.len().max(pb.len()) {
        let x = pa.get(i).copied().flatten().unwrap_or(0);
        let y = pb.get(i).copied().flatten().unwrap_or(0);
        if x != y {
            return x.cmp(&y);
        }
    }
    std::cmp::Ordering::Equal
}

pub struct VersionVerdict {
    pub status: &'static str,
    pub confidence: f64,
    pub latest: String,
    pub eol: Option<String>,
    pub why: String,
}

/// `Math.round(x * 100) / 100`.
fn round2(x: f64) -> f64 {
    (x * 100.0 + 0.5).floor() / 100.0
}

/// `versionStatus(name, version, confidence, now)`.
pub fn version_status(name: &str, version: &str, confidence: f64, now_ms: f64) -> Option<VersionVerdict> {
    let rows = table().get(lifecycle_product(name)?)?;
    let v = js::group(ejs!(r"^(\d+(?:\.\d+)*)"), version, 1).unwrap_or_default();
    if rows.is_empty() || v.is_empty() {
        return None;
    }
    let today = crate::tasks::js::iso(now_ms)[..10].to_string();
    let ended = |r: &Row| r.1.as_deref() == Some("yes") || r.1.as_deref().is_some_and(|d| d <= today.as_str());
    let exact: Vec<&Row> = rows.iter().filter(|r| v == r.0 || v.starts_with(&format!("{}.", r.0))).collect();
    let vague: Vec<&Row> = if exact.is_empty() { rows.iter().filter(|r| r.0.starts_with(&format!("{v}."))).collect() } else { vec![] };
    let matched: Vec<&Row> = if !exact.is_empty() { exact[..1].to_vec() } else { vague };
    if matched.is_empty() {
        return None;
    }
    let mut sorted: Vec<&Row> = rows.iter().collect();
    sorted.sort_by(|a, b| compare_versions(&b.0, &a.0));
    let newest = sorted[0];
    let latest = newest.2.clone();
    let as_of = format!("({LIFECYCLE_SOURCE}, {LIFECYCLE_AS_OF})");
    let conf = round2(confidence * if exact.is_empty() { 0.8 } else { 1.0 });
    let eol_of = |r: &Row| if r.1.as_deref() == Some("yes") { None } else { r.1.clone() };
    if matched.iter().all(|r| ended(r)) {
        let mut dates: Vec<&str> = matched.iter().filter_map(|r| r.1.as_deref()).filter(|d| *d != "yes").collect();
        dates.sort();
        let eol = dates.last().map(|d| d.to_string());
        let why = format!("{name} {version} is past its end of life{} {as_of}", eol.as_ref().map(|e| format!(" ({e})")).unwrap_or_default());
        return Some(VersionVerdict { status: "eol", confidence: conf, latest, eol, why });
    }
    if !matched.iter().any(|r| std::ptr::eq(*r, newest)) {
        return Some(VersionVerdict { status: "outdated", confidence: conf, eol: eol_of(matched[0]), why: format!("{name} {version} is behind the newest release, {latest} {as_of}"), latest });
    }
    if exact.is_empty() {
        return None;
    }
    let row = exact[0];
    if v.split('.').count() > row.0.split('.').count() && compare_versions(&v, &row.2) == std::cmp::Ordering::Less {
        return Some(VersionVerdict { status: "outdated", confidence: conf, eol: eol_of(row), why: format!("{name} {version} is behind the newest release, {latest} {as_of}"), latest });
    }
    Some(VersionVerdict { status: "current", confidence: conf, eol: eol_of(row), why: format!("{name} {version} is the newest release line {as_of}"), latest })
}

// ---------------------------------------------------------------- detectStack

const AD_TAGS: [&str; 8] = ["google ads", "google ads conversion tracking", "google adsense", "meta pixel", "facebook pixel", "linkedin insight tag", "linkedin ads", "tiktok pixel"];

fn is_ad_tag(name: &str) -> bool {
    AD_TAGS.contains(&name.to_lowercase().as_str())
}

fn own_group(category: &str) -> Option<&'static str> {
    Some(match category {
        "CRM" => "crm",
        "Ecommerce" => "ecommerce",
        "Scheduling" | "Reservations" => "booking",
        "Analytics" => "analytics",
        "Advertising" => "ads",
        "Email marketing" | "Marketing automation" => "email",
        "Live chat" => "chat",
        "Hosting" => "hosting",
        "CMS" | "Website builder" | "Page builder" => "cms",
        "Payments" => "payments",
        "CDN" => "cdn",
        "Security" => "security",
        "Cookie consent" => "consent",
        "Helpdesk" => "support",
        _ => return None,
    })
}

fn uniq_strs(v: impl IntoIterator<Item = String>) -> Vec<String> {
    let mut seen = HashSet::new();
    v.into_iter().filter(|x| seen.insert(x.clone())).collect()
}

/// `detectStack(html, headers, undefined, { url, now })` -> `{ tools, tech }` (SiteStack) as the TypeScript's JSON.
pub fn detect_stack(html: &str, headers: &BTreeMap<String, String>, url: Option<&str>, now_ms: f64) -> Value {
    let set = rules();
    let page = cut16(html, MAX_INDEXED_HTML);
    let index = TextIndex::new(page.to_lowercase());
    let scan = Scan::of(&page);
    let own = detect_tech_evidence(html, headers, &index, &scan);
    // Keyed by the canonical name in lower case, in insertion order.
    let mut found: Vec<(String, Map<String, Value>)> = Vec::new();
    let add = |found: &mut Vec<(String, Map<String, Value>)>, name: &str, group: &str, source: &str, extra: Map<String, Value>| {
        let canonical = canonical_tool(name);
        let key = canonical.to_lowercase();
        let extra_groups: Vec<String> = extra.get("groups").and_then(Value::as_array).map(|a| a.iter().filter_map(|g| g.as_str().map(str::to_string)).collect()).unwrap_or_default();
        if let Some((_, prev)) = found.iter_mut().find(|(k, _)| *k == key) {
            let prev_groups: Vec<String> = match prev.get("groups").and_then(Value::as_array) {
                Some(a) => a.iter().filter_map(|g| g.as_str().map(str::to_string)).collect(),
                None => vec![prev["group"].as_str().unwrap_or("").to_string()],
            };
            prev.insert("groups".into(), json!(uniq_strs(prev_groups.into_iter().chain(extra_groups))));
            for k in ["version", "versionEvidence", "versionConfidence"] {
                let v = prev.get(k).filter(|v| !v.is_null()).cloned().or_else(|| extra.get(k).filter(|v| !v.is_null()).cloned()).unwrap_or(Value::Null);
                prev.insert(k.into(), v);
            }
            return;
        }
        let g = if is_ad_tag(name) { "ads" } else { group };
        let mut t = Map::new();
        t.insert("name".into(), json!(canonical));
        t.insert("group".into(), json!(g));
        t.insert("source".into(), json!(source));
        for (k, v) in extra {
            t.insert(k, v);
        }
        t.insert("groups".into(), json!(uniq_strs(std::iter::once(g.to_string()).chain(extra_groups))));
        found.push((key, t));
    };
    for t in &own {
        let g = own_group(&t.category).unwrap_or("other");
        let wapp = set.by_canonical.get(&canonical_tool(&t.name).to_lowercase()).map(|i| &set.rules[*i]);
        let mut groups = vec![g.to_string()];
        groups.extend(wapp.map(|r| r.groups.iter().filter(|x| **x != "other").map(|x| x.to_string()).collect::<Vec<_>>()).unwrap_or_default());
        let mut extra = Map::new();
        extra.insert("category".into(), json!(t.category));
        extra.insert("vendor".into(), json!(t.vendor));
        extra.insert("evidence".into(), json!(t.evidence));
        extra.insert("confidence".into(), num(t.confidence));
        extra.insert("groups".into(), json!(groups));
        add(&mut found, &t.name, g, "climbos", extra);
    }
    let parts = page_parts(html, headers, url.unwrap_or(""), &index, &scan);
    for f in fingerprint(set, &parts) {
        let r = &set.rules[f.rule];
        let conf = round2(f.confidence);
        let g0 = r.groups.first().copied();
        let category = match g0 {
            Some("other") | None => r.category.clone().unwrap_or_else(|| "Other".into()),
            Some(g) => group_category(g).to_string(),
        };
        let mut extra = Map::new();
        extra.insert("category".into(), json!(category));
        extra.insert("vendor".into(), Value::Null);
        extra.insert("evidence".into(), json!(f.evidence));
        extra.insert("confidence".into(), num(conf));
        extra.insert("groups".into(), json!(r.groups));
        extra.insert("version".into(), json!(f.version));
        extra.insert("versionEvidence".into(), if f.version.is_some() { json!(f.evidence) } else { Value::Null });
        extra.insert("versionConfidence".into(), if f.version.is_some() { num(conf.min(0.7)) } else { Value::Null });
        add(&mut found, &r.name, g0.unwrap_or("other"), "webappanalyzer", extra);
    }
    for v in extract_versions(html, headers, &index, &scan) {
        let key = canonical_tool(&v.name).to_lowercase();
        if let Some((_, t)) = found.iter_mut().find(|(k, _)| *k == key) {
            t.insert("version".into(), json!(v.version));
            t.insert("versionEvidence".into(), json!(v.evidence));
            t.insert("versionConfidence".into(), num(v.confidence));
        }
    }
    for (_, t) in found.iter_mut() {
        let Some(version) = t.get("version").and_then(Value::as_str).filter(|v| !v.is_empty()).map(str::to_string) else { continue };
        let name = t["name"].as_str().unwrap_or("").to_string();
        let vc = t.get("versionConfidence").and_then(Value::as_f64);
        let verdict = version_status(&name, &version, vc.unwrap_or(0.5), now_ms);
        t.insert("versionStatus".into(), verdict.as_ref().map(|v| json!(v.status)).unwrap_or(Value::Null));
        t.insert("versionWhy".into(), verdict.as_ref().map(|v| json!(v.why)).unwrap_or(Value::Null));
        let c = match &verdict {
            Some(v) => num(v.confidence),
            None => t.get("versionConfidence").cloned().unwrap_or(Value::Null),
        };
        t.insert("versionConfidence".into(), c);
    }
    let mut tools: Vec<Map<String, Value>> = found.into_iter().map(|(_, t)| t).collect();
    let s = |t: &Map<String, Value>, k: &str| t.get(k).and_then(Value::as_str).unwrap_or("").to_string();
    tools.sort_by(|a, b| crate::tasks::js::locale_compare(&s(a, "group"), &s(b, "group")).then_with(|| crate::tasks::js::locale_compare(&s(a, "name"), &s(b, "name"))));
    let tech = stack_tech(&own, &tools);
    json!({ "tools": tools, "tech": tech })
}

fn num(x: f64) -> Value {
    serde_json::Number::from_f64(x).map(Value::Number).unwrap_or(Value::Null)
}

/// `stackTech(own, tools)`: companies.tech from the detector's answer.
fn stack_tech(own: &[OwnTech], tools: &[Map<String, Value>]) -> Vec<Value> {
    let s = |t: &Map<String, Value>, k: &str| t.get(k).and_then(Value::as_str).map(str::to_string);
    let with_version = |name: &str, category: &str| -> Value {
        let mut out = Map::new();
        out.insert("name".into(), json!(name));
        out.insert("category".into(), json!(category));
        if let Some(v) = tools.iter().filter(|t| s(t, "version").is_some_and(|v| !v.is_empty())).rev().find(|t| s(t, "name").unwrap_or_default().to_lowercase() == name.to_lowercase()) {
            out.insert("version".into(), v["version"].clone());
            if s(v, "versionStatus").is_some_and(|x| !x.is_empty()) {
                out.insert("versionStatus".into(), v["versionStatus"].clone());
            }
            if v.get("versionConfidence").is_some_and(|c| !c.is_null()) {
                out.insert("versionConfidence".into(), v["versionConfidence"].clone());
            }
        }
        Value::Object(out)
    };
    let mut tech: Vec<(String, Value)> = Vec::new();
    for t in own {
        let c = canonical_tool(&t.name);
        let key = c.to_lowercase();
        let v = with_version(&c, &t.category);
        match tech.iter_mut().find(|(k, _)| *k == key) {
            Some(e) => e.1 = v,
            None => tech.push((key, v)),
        }
    }
    for t in tools {
        let name = s(t, "name").unwrap_or_default();
        let key = name.to_lowercase();
        if tech.iter().any(|(k, _)| *k == key) {
            continue;
        }
        let group = s(t, "group").unwrap_or_default();
        let category = match s(t, "category").filter(|c| group == "other" && !c.is_empty()) {
            Some(c) => c,
            None => group_category(&group).to_string(),
        };
        tech.push((key, with_version(&name, &category)));
    }
    tech.into_iter().map(|(_, v)| v).collect()
}

/// detectStack as the website reader's StackFn (`(html, headers) => detectStack(html, headers)`).
pub fn stack_fn() -> crate::tasks::enrich_sources::StackFn {
    std::sync::Arc::new(|html: &str, headers: &BTreeMap<String, String>| detect_stack(html, headers, None, chrono::Utc::now().timestamp_millis() as f64))
}

#[cfg(test)]
mod tests;
