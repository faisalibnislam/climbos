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

/// A JavaScript regular expression (source and flags `i`, `m`, `s`, `u`, `g`) as a fancy-regex: `.` leaves out the four
/// line terminators, `\s` is JavaScript's whitespace, `\d`, `\w` and `\b` are ASCII, `[\s\S]` is any character, and an
/// unescaped `[` inside a class is a plain bracket (Rust would read a nested class). Panics on a pattern it can't
/// read, so a bad one fails the tests rather than the engine.
pub fn regex(source: &str, flags: &str) -> fancy_regex::Regex {
    const WORD: &str = "0-9A-Za-z_";
    const BOUNDARY: &str = "(?:(?<=[0-9A-Za-z_])(?![0-9A-Za-z_])|(?<![0-9A-Za-z_])(?=[0-9A-Za-z_]))";
    let dot_all = flags.contains('s');
    let mut out = String::with_capacity(source.len() * 2);
    if flags.contains('i') {
        out.push_str("(?i)");
    }
    if flags.contains('m') {
        out.push_str("(?m)");
    }
    let chars: Vec<char> = source.chars().collect();
    let mut i = 0;
    let mut in_class = false;
    // Real characters rather than escapes, so both regex parsers read them alike.
    const SPACE_LIT: &str = "\t\n\u{b}\u{c}\r \u{a0}\u{1680}\u{2000}-\u{200a}\u{2028}\u{2029}\u{202f}\u{205f}\u{3000}\u{feff}";
    let push_char = |out: &mut String, c: char| {
        if "\\.+*?()|[]{}^$#&-~".contains(c) {
            out.push('\\');
        }
        out.push(c);
    };
    while i < chars.len() {
        let c = chars[i];
        if !in_class && chars[i..].starts_with(&['[', '\\', 's', '\\', 'S', ']']) {
            out.push_str("(?s:.)");
            i += 6;
            continue;
        }
        if c == '\\' {
            let n = chars.get(i + 1).copied().unwrap_or('\\');
            i += 2;
            match n {
                's' if in_class => out.push_str(SPACE_LIT),
                's' => out.push_str(&format!("[{SPACE_LIT}]")),
                'S' if !in_class => out.push_str(&format!("[^{SPACE_LIT}]")),
                'd' if in_class => out.push_str("0-9"),
                'd' => out.push_str("[0-9]"),
                'D' if !in_class => out.push_str("[^0-9]"),
                'w' if in_class => out.push_str(WORD),
                'w' => out.push_str(&format!("[{WORD}]")),
                'W' if !in_class => out.push_str(&format!("[^{WORD}]")),
                'b' if !in_class => out.push_str(BOUNDARY),
                'u' | 'x' => {
                    let len = if n == 'u' { 4 } else { 2 };
                    let hex: String = chars[i..(i + len).min(chars.len())].iter().collect();
                    let code = u32::from_str_radix(&hex, 16).unwrap_or_else(|_| panic!("bad escape in {source}"));
                    i += len;
                    push_char(&mut out, char::from_u32(code).unwrap_or_else(|| panic!("bad escape in {source}")));
                }
                // Unicode properties (`u` flag): `\p{L}`, `\P{Lu}` as written.
                'p' | 'P' if chars.get(i) == Some(&'{') => {
                    let close = chars[i..].iter().position(|c| *c == '}').unwrap_or_else(|| panic!("bad escape in {source}"));
                    out.push('\\');
                    out.push(n);
                    out.extend(&chars[i..=i + close]);
                    i += close + 1;
                }
                'n' | 'r' | 't' | 'A' | 'z' => {
                    out.push('\\');
                    out.push(n);
                }
                'S' | 'D' | 'W' | 'B' => panic!("unsupported escape \\{n} in {source}"),
                other if other.is_ascii_alphanumeric() => panic!("unsupported escape \\{other} in {source}"),
                other => push_char(&mut out, other),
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
                in_class = true;
                out.push('[');
                if chars.get(i) == Some(&'^') {
                    out.push('^');
                    i += 1;
                }
            }
            '.' if dot_all => out.push_str("(?s:.)"),
            '.' => out.push_str("[^\n\r\u{2028}\u{2029}]"),
            _ => out.push(c),
        }
    }
    fancy_regex::RegexBuilder::new(&out).backtrack_limit(2_000_000).build().unwrap_or_else(|e| panic!("bad pattern {source}: {e}"))
}

/// `re.test(s)` (a pattern that gives up counts as no match).
pub fn test(re: &fancy_regex::Regex, s: &str) -> bool {
    re.is_match(s).unwrap_or(false)
}

/// `re.exec(s)?.[n]`.
pub fn group(re: &fancy_regex::Regex, s: &str, n: usize) -> Option<String> {
    re.captures(s).ok().flatten().and_then(|c| c.get(n).map(|m| m.as_str().to_string()))
}

/// `s.replace(re, with)` for every match (`/g`), the replacement taken literally.
pub fn replace_all(re: &fancy_regex::Regex, s: &str, with: &str) -> String {
    re.replace_all(s, fancy_regex::NoExpand(with)).into_owned()
}

/// String.prototype.replace's replacement patterns for a string search (`$$`, `$&`, `` $` ``, `$'`).
pub fn substitution(with: &str, matched: &str, before: &str, after: &str) -> String {
    let mut out = String::with_capacity(with.len());
    let mut it = with.chars().peekable();
    while let Some(c) = it.next() {
        if c != '$' {
            out.push(c);
            continue;
        }
        match it.peek() {
            Some('$') => {
                out.push('$');
                it.next();
            }
            Some('&') => {
                out.push_str(matched);
                it.next();
            }
            Some('`') => {
                out.push_str(before);
                it.next();
            }
            Some('\'') => {
                out.push_str(after);
                it.next();
            }
            _ => out.push('$'),
        }
    }
    out
}

/// `s.replace(find, with)`: the first occurrence of a string, with JavaScript's replacement patterns.
pub fn replace_first(s: &str, find: &str, with: &str) -> String {
    match s.find(find) {
        Some(at) => format!("{}{}{}", &s[..at], substitution(with, find, &s[..at], &s[at + find.len()..]), &s[at + find.len()..]),
        None => s.to_string(),
    }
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
