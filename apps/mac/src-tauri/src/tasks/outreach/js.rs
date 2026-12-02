//! JavaScript's string rules, where the outreach engine's output depends on them: `trim()`, the `\s` and `\w` classes,
//! `toLowerCase()`/`toUpperCase()` on the text the engine compares, and FNV-1a over UTF-16 units.

/// JavaScript's whitespace (`String.prototype.trim` and the regex class `\s`): WhiteSpace and LineTerminator.
pub fn is_space(c: char) -> bool {
    matches!(c, '\t' | '\n' | '\u{b}' | '\u{c}' | '\r' | ' ' | '\u{a0}' | '\u{1680}' | '\u{2000}'..='\u{200a}' | '\u{2028}' | '\u{2029}' | '\u{202f}' | '\u{205f}' | '\u{3000}' | '\u{feff}')
}

/// The regex class for JavaScript's `\s`, to put inside `[...]`.
pub const SPACE: &str = r"\t\n\x0B\x0C\r \u{a0}\u{1680}\u{2000}-\u{200a}\u{2028}\u{2029}\u{202f}\u{205f}\u{3000}\u{feff}";

/// `s.trim()`.
pub fn trim(s: &str) -> &str {
    s.trim_matches(is_space)
}

/// `/[A-Za-z0-9_]/`: JavaScript's `\w`.
pub fn is_word(c: char) -> bool {
    c.is_ascii_alphanumeric() || c == '_'
}

/// `s.replace(/\s+/g, " ")`.
pub fn collapse_spaces(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut in_space = false;
    for c in s.chars() {
        if is_space(c) {
            if !in_space {
                out.push(' ');
            }
            in_space = true;
        } else {
            out.push(c);
            in_space = false;
        }
    }
    out
}

/// `s.replace(/[\r\n]+/g, " ")`.
pub fn one_line(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut in_break = false;
    for c in s.chars() {
        if c == '\r' || c == '\n' {
            if !in_break {
                out.push(' ');
            }
            in_break = true;
        } else {
            out.push(c);
            in_break = false;
        }
    }
    out
}

/// FNV-1a, 32 bits, over UTF-16 code units (packages/outreach/src/hash.ts `fnv1a32`).
pub fn fnv1a32(s: &str) -> u32 {
    let mut h: u32 = 0x811c_9dc5;
    for u in s.encode_utf16() {
        h ^= u as u32;
        h = h.wrapping_mul(0x0100_0193);
    }
    h
}

/// `s.split(sep)[1]` (the part between the first and the second separator), or None.
pub fn second_part(s: &str, sep: char) -> Option<&str> {
    s.split(sep).nth(1)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn javascript_string_rules() {
        assert_eq!(trim("\u{feff} a b \u{a0}\n"), "a b");
        // NEL isn't JavaScript whitespace.
        assert_eq!(trim("\u{85}a"), "\u{85}a");
        assert_eq!(collapse_spaces("a \n\t b  c"), "a b c");
        assert_eq!(one_line("a\r\n\nb\rc"), "a b c");
        assert_eq!(fnv1a32(""), 0x811c_9dc5);
        assert_eq!(fnv1a32("a"), 0xe40c_292c);
        assert_eq!(second_part("a@b@c", '@'), Some("b"));
        assert_eq!(second_part("ab", '@'), None);
    }
}
