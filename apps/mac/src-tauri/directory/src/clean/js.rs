//! JavaScript's string semantics, where the TypeScript rules depend on them:
//! what `\s` and `trim()` count as space, lengths and cuts in UTF-16 units,
//! and the rules' regular expressions read the way JavaScript reads them
//! (`\d`, `\w` and `\b` are ASCII there, `.` stops at four line breaks,
//! and `\p{…}` and NFKD follow Node's Unicode version, from data.rs).

use std::borrow::Cow;
use std::collections::HashMap;
use std::sync::OnceLock;

use regex::Regex;
use serde::Deserialize;
use serde_json::Value;
use unicode_normalization::UnicodeNormalization;

#[derive(Deserialize)]
struct UnicodeFile {
    unicode: HashMap<String, Value>,
}

/// Node's Unicode data (scripts/clean-data.mjs): the regex properties the rules use, as classes, and what NFKD changes.
struct Unicode {
    classes: HashMap<String, String>,
    nfkd: Vec<(u32, u32)>,
}

fn unicode() -> &'static Unicode {
    static U: OnceLock<Unicode> = OnceLock::new();
    U.get_or_init(|| {
        let f: UnicodeFile = serde_json::from_str(super::data::JSON).expect("clean-up data (data.rs) doesn't parse");
        let pairs = |v: &Value| -> Vec<(u32, u32)> {
            let flat: Vec<u32> = v.as_array().into_iter().flatten().filter_map(|n| n.as_u64().map(|n| n as u32)).collect();
            flat.chunks(2).map(|p| (p[0], p[1])).collect()
        };
        let mut classes = HashMap::new();
        let mut nfkd = Vec::new();
        for (name, v) in &f.unicode {
            if name == "nfkd" {
                nfkd = pairs(v);
            } else if v.is_array() {
                let inner: String = pairs(v).iter().map(|(a, b)| format!(r"\x{{{a:X}}}-\x{{{b:X}}}")).collect();
                classes.insert(name.clone(), inner);
            }
        }
        Unicode { classes, nfkd }
    })
}

/// Whether Node's NFKD changes this character.
fn node_decomposes(c: char) -> bool {
    let c = c as u32;
    let r = &unicode().nfkd;
    let i = r.partition_point(|&(_, last)| last < c);
    i < r.len() && r[i].0 <= c
}

/// `s.normalize("NFKD")` as Node does it. Rust's tables can know newer compatibility characters Node leaves alone;
/// those stand in as private-use characters (which never decompose) while the rest is decomposed.
pub fn nfkd(s: &str) -> String {
    if s.is_ascii() {
        return s.to_string();
    }
    let mut held: Vec<char> = Vec::new();
    let mut tmp = String::with_capacity(s.len());
    for c in s.chars() {
        let pua = c as u32 >= 0xF0000;
        if pua || (!node_decomposes(c) && c.nfkd().ne(std::iter::once(c))) {
            tmp.push(char::from_u32(0xF0000 + held.len() as u32).unwrap_or('\u{FFFD}'));
            held.push(c);
        } else {
            tmp.push(c);
        }
    }
    if held.is_empty() {
        return s.nfkd().collect();
    }
    tmp.nfkd().map(|c| if c as u32 >= 0xF0000 { held.get(c as usize - 0xF0000).copied().unwrap_or(c) } else { c }).collect()
}

/// JavaScript's `\s` (and what `trim()` removes): Unicode's spaces, the line breaks, and the byte-order mark.
pub const WS_CLASS: &str = r"[\t\n\x0B\x0C\r \x{A0}\x{1680}\x{2000}-\x{200A}\x{2028}\x{2029}\x{202F}\x{205F}\x{3000}\x{FEFF}]";

pub fn is_ws(c: char) -> bool {
    matches!(
        c,
        '\t' | '\n' | '\u{B}' | '\u{C}' | '\r' | ' ' | '\u{A0}' | '\u{1680}' | '\u{2000}'..='\u{200A}' | '\u{2028}' | '\u{2029}' | '\u{202F}' | '\u{205F}' | '\u{3000}' | '\u{FEFF}'
    )
}

/// `s.trim()`.
pub fn trim(s: &str) -> &str {
    s.trim_matches(is_ws)
}

/// `s.replace(/\s+/g, " ").trim()`.
pub fn squish(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut space = false;
    for c in s.chars() {
        if is_ws(c) {
            space = true;
        } else {
            if space && !out.is_empty() {
                out.push(' ');
            }
            space = false;
            out.push(c);
        }
    }
    out
}

/// `s.toLowerCase()` and `s.toUpperCase()`: both take Unicode's full mappings (ß → SS, final sigma), as Rust's do.
pub fn lower(s: &str) -> String {
    s.to_lowercase()
}

pub fn upper(s: &str) -> String {
    s.to_uppercase()
}

/// `s.length`: UTF-16 units.
pub fn len16(s: &str) -> usize {
    s.chars().map(char::len_utf16).sum()
}

/// `s.slice(0, n)`. JavaScript can cut an emoji in half; the lone half becomes U+FFFD once the text is stored
/// (or compared well-formed), so that's what a cut pair ends in here.
pub fn slice16(s: &str, n: usize) -> Cow<'_, str> {
    let mut units = 0;
    for (i, c) in s.char_indices() {
        let w = c.len_utf16();
        if units + w > n {
            let mut out = s[..i].to_string();
            if units < n {
                out.push('\u{FFFD}');
            }
            return Cow::Owned(out);
        }
        units += w;
    }
    Cow::Borrowed(s)
}

/// `s.slice(n)` (UTF-16 units; a pair cut in half starts with U+FFFD).
pub fn slice16_from(s: &str, n: usize) -> String {
    let mut units = 0;
    for (i, c) in s.char_indices() {
        if units >= n {
            return s[i..].to_string();
        }
        let w = c.len_utf16();
        if units + w > n {
            return format!("\u{FFFD}{}", &s[i + c.len_utf8()..]);
        }
        units += w;
    }
    String::new()
}

/// `s.slice(0, i) + s[i].toUpperCase() + s.slice(i + 1)`: the UTF-16 unit at `i` in capitals. Half of an
/// emoji has no capital, and the two halves join up again, so a pair is left as it is.
pub fn upper_unit_at(s: &str, i: usize) -> String {
    let mut units = 0;
    for (b, c) in s.char_indices() {
        if units == i {
            if c.len_utf16() == 2 {
                return s.to_string();
            }
            return format!("{}{}{}", &s[..b], c.to_uppercase(), &s[b + c.len_utf8()..]);
        }
        units += c.len_utf16();
        if units > i {
            return s.to_string();
        }
    }
    s.to_string()
}

/// A JavaScript pattern (non-Unicode or `u` mode, no lookaround) in the regex crate's syntax, matching the same
/// text. The regex crate's leftmost-first matching finds what JavaScript's backtracking finds for such patterns.
pub fn translate(src: &str) -> String {
    const DIGIT: &str = "0-9";
    const WORD: &str = "0-9A-Za-z_";
    let ws_inner = &WS_CLASS[1..WS_CLASS.len() - 1];
    let mut out = String::with_capacity(src.len() * 2);
    let mut class = false;
    let mut it = src.chars().peekable();
    while let Some(c) = it.next() {
        match c {
            '\\' => {
                let Some(e) = it.next() else {
                    out.push_str(r"\\");
                    break;
                };
                match e {
                    'd' if class => out.push_str(DIGIT),
                    'd' => out.push_str("[0-9]"),
                    'D' => out.push_str("[^0-9]"),
                    'w' if class => out.push_str(WORD),
                    'w' => out.push_str("[0-9A-Za-z_]"),
                    'W' => out.push_str("[^0-9A-Za-z_]"),
                    's' if class => out.push_str(ws_inner),
                    's' => out.push_str(WS_CLASS),
                    'S' => {
                        out.push_str("[^");
                        out.push_str(ws_inner);
                        out.push(']');
                    }
                    'b' if class => out.push_str(r"\x08"),
                    'b' => out.push_str(r"(?-u:\b)"),
                    'B' => out.push_str(r"(?-u:\B)"),
                    'u' => {
                        // \uXXXX and \u{X...}.
                        let mut hex = String::new();
                        if it.peek() == Some(&'{') {
                            it.next();
                            for h in it.by_ref() {
                                if h == '}' {
                                    break;
                                }
                                hex.push(h);
                            }
                        } else {
                            for _ in 0..4 {
                                if let Some(h) = it.next() {
                                    hex.push(h);
                                }
                            }
                        }
                        out.push_str(&format!(r"\x{{{hex}}}"));
                    }
                    'p' | 'P' if it.peek() == Some(&'{') => {
                        it.next();
                        let name: String = it.by_ref().take_while(|&h| h != '}').collect();
                        match unicode().classes.get(&name) {
                            Some(inner) => {
                                out.push_str(if e == 'p' { "[" } else { "[^" });
                                out.push_str(inner);
                                out.push(']');
                            }
                            None => out.push_str(&format!(r"\{e}{{{name}}}")),
                        }
                    }
                    '/' => out.push('/'),
                    _ => {
                        out.push('\\');
                        out.push(e);
                    }
                }
            }
            '[' if !class => {
                class = true;
                out.push('[');
                if it.peek() == Some(&'^') {
                    out.push('^');
                    it.next();
                }
            }
            // The regex crate reads these as nested classes and set operations inside a class; JavaScript as letters.
            '[' | '&' | '~' if class => {
                out.push('\\');
                out.push(c);
            }
            ']' if class => {
                class = false;
                out.push(']');
            }
            '.' if !class => out.push_str(r"[^\n\r\x{2028}\x{2029}]"),
            _ => out.push(c),
        }
    }
    out
}

/// A JavaScript pattern compiled (the patterns are fixed: a bad one is a bug, found by the tests).
pub fn re(src: &str) -> Regex {
    let t = translate(src);
    Regex::new(&t).unwrap_or_else(|e| panic!("clean-up pattern /{src}/ ({t}): {e}"))
}

/// `Math.round`: halves go up (towards +∞).
pub fn round(x: f64) -> f64 {
    let f = x.floor();
    if x - f >= 0.5 {
        f + 1.0
    } else {
        f
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn slices_by_utf16_units() {
        assert_eq!(slice16("ab😀c", 3), "ab\u{FFFD}");
        assert_eq!(slice16("ab😀c", 4), "ab😀");
        assert_eq!(slice16("abc", 10), "abc");
        assert_eq!(slice16_from("ab😀c", 3), "\u{FFFD}c");
        assert_eq!(upper_unit_at("mcdonald", 2), "mcDonald");
        assert_eq!(upper_unit_at("Mc𐐨x", 2), "Mc𐐨x");
        assert_eq!(len16("a😀"), 3);
    }

    #[test]
    fn reads_patterns_as_javascript_does() {
        assert!(re(r"\bab\b").is_match("é ab"));
        assert!(!re(r"\d").is_match("٣"));
        assert!(re(r"^\s$").is_match("\u{FEFF}"));
        assert!(!re(r"^\s$").is_match("\u{85}"));
        assert!(re(r"[,.\s]x").is_match("\u{A0}x"));
        assert!(re(r"[\p{L}\p{N}&']+").is_match("&"));
        // Node's Unicode 17: ★ and ♭ aren't pictographs any more.
        assert!(!re(r"\p{Extended_Pictographic}").is_match("★♭"));
        assert!(re(r"^\P{L}$").is_match("1"));
        assert_eq!(nfkd("ﬁ é\u{209D}"), "fi e\u{301}\u{209D}");
        assert_eq!(squish("  a \u{A0} b\u{FEFF}"), "a b");
        assert_eq!(round(2.5), 3.0);
        assert_eq!(round(0.49999999999999994), 0.0);
    }
}
