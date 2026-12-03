//! JavaScript regular expressions (as `new RegExp(src, flags)` reads them, without the `u` flag) for Rust: the
//! source is translated to the `regex` crate's syntax (`\d \w \s \b` as JavaScript reads them, `.` stopping at
//! JavaScript's line terminators, literal `{ } ]`, identity escapes), and compiled with `regex` when it can be,
//! with `fancy-regex` only when the pattern needs lookaround or backreferences. A pattern neither can compile is
//! `None` (the TypeScript skips a pattern that throws).

use crate::tasks::intel::JS_WS;

/// A compiled JavaScript regular expression.
pub enum JsRe {
    Plain(regex::Regex),
    Fancy(fancy_regex::Regex),
}

impl JsRe {
    /// `re.test(text)`.
    pub fn is_match(&self, text: &str) -> bool {
        match self {
            JsRe::Plain(r) => r.is_match(text),
            JsRe::Fancy(r) => r.is_match(text).unwrap_or(false),
        }
    }

    /// `re.exec(text)`: the match and its groups (`None` for a group that took no part), or `None`.
    pub fn exec(&self, text: &str) -> Option<Vec<Option<String>>> {
        match self {
            JsRe::Plain(r) => {
                if !r.is_match(text) {
                    return None;
                }
                let c = r.captures(text)?;
                Some(c.iter().map(|g| g.map(|m| m.as_str().to_string())).collect())
            }
            JsRe::Fancy(r) => {
                let c = r.captures(text).ok()??;
                Some(c.iter().map(|g| g.map(|m| m.as_str().to_string())).collect())
            }
        }
    }

    /// Whether it needed fancy-regex.
    pub fn is_fancy(&self) -> bool {
        matches!(self, JsRe::Fancy(_))
    }
}

/// JavaScript's `.` without the `s` flag.
const DOT: &str = r"[^\n\r\x{2028}\x{2029}]";

fn hex_at(c: &[char], i: usize, n: usize) -> Option<u32> {
    if i + n > c.len() {
        return None;
    }
    let s: String = c[i..i + n].iter().collect();
    if s.chars().all(|x| x.is_ascii_hexdigit()) {
        u32::from_str_radix(&s, 16).ok()
    } else {
        None
    }
}

fn char_escape(code: u32) -> String {
    format!(r"\x{{{code:X}}}")
}

/// The length of a JavaScript quantifier `{n}`, `{n,}` or `{n,m}` starting at `c[i]` (a `{`).
fn quantifier_len(c: &[char], i: usize) -> Option<usize> {
    let mut j = i + 1;
    let digits = |j: &mut usize| {
        let s = *j;
        while *j < c.len() && c[*j].is_ascii_digit() {
            *j += 1;
        }
        *j > s
    };
    if !digits(&mut j) {
        return None;
    }
    if c.get(j) == Some(&',') {
        j += 1;
        digits(&mut j);
    }
    (c.get(j) == Some(&'}')).then_some(j + 1 - i)
}

/// Escapes shared by the inside and outside of a class (`\t`, `\x41`, `\u0041`, `\cJ`, `\0`); `None` for others.
fn common_escape(e: char, c: &[char], i: &mut usize) -> Option<String> {
    Some(match e {
        't' => r"\t".into(),
        'n' => r"\n".into(),
        'r' => r"\r".into(),
        'f' => r"\x0C".into(),
        'v' => r"\x0B".into(),
        '0' => r"\x00".into(),
        'x' => match hex_at(c, *i, 2) {
            Some(v) => {
                *i += 2;
                char_escape(v)
            }
            None => "x".into(),
        },
        'u' => match hex_at(c, *i, 4) {
            Some(v) => {
                *i += 4;
                // A lone surrogate half can't be written for UTF-8 text: no match is possible, as for most pages.
                if (0xD800..=0xDFFF).contains(&v) {
                    r"[^\x00-\x{10FFFF}]".into()
                } else {
                    char_escape(v)
                }
            }
            None => "u".into(),
        },
        'c' => match c.get(*i) {
            Some(l) if l.is_ascii_alphabetic() => {
                *i += 1;
                char_escape(*l as u32 % 32)
            }
            _ => r"\\c".into(),
        },
        _ => return None,
    })
}

/// A JavaScript regular expression source in `regex` syntax, and whether it needs fancy-regex; `None` when
/// JavaScript itself would reject it (a trailing backslash, an unterminated class).
pub fn translate(src: &str) -> Option<(String, bool)> {
    let c: Vec<char> = src.chars().collect();
    let named = crate::js_re!(r"\(\?<[A-Za-z_$]").is_match(src);
    let n = c.len();
    let mut out = String::with_capacity(src.len() + 16);
    let mut fancy = false;
    let mut quantifiable = false;
    let mut i = 0;
    while i < n {
        let ch = c[i];
        i += 1;
        match ch {
            '\\' => {
                let e = *c.get(i)?;
                i += 1;
                quantifiable = true;
                if let Some(s) = common_escape(e, &c, &mut i) {
                    out.push_str(&s);
                    continue;
                }
                match e {
                    'd' => out.push_str("[0-9]"),
                    'D' => out.push_str("[^0-9]"),
                    'w' => out.push_str("[0-9A-Za-z_]"),
                    'W' => out.push_str("[^0-9A-Za-z_]"),
                    's' => out.push_str(&format!("[{JS_WS}]")),
                    'S' => out.push_str(&format!("[^{JS_WS}]")),
                    'b' => {
                        out.push_str(r"(?-u:\b)");
                        quantifiable = false;
                    }
                    'B' => {
                        out.push_str(r"(?-u:\B)");
                        quantifiable = false;
                    }
                    '1'..='9' => {
                        fancy = true;
                        out.push('\\');
                        out.push(e);
                        while i < n && c[i].is_ascii_digit() {
                            out.push(c[i]);
                            i += 1;
                        }
                    }
                    'k' if named => {
                        fancy = true;
                        out.push_str(r"\k");
                    }
                    e if e.is_ascii_alphanumeric() => out.push(e),
                    e => out.push_str(&regex::escape(&e.to_string())),
                }
            }
            '[' => {
                quantifiable = true;
                let neg = c.get(i) == Some(&'^');
                if neg {
                    i += 1;
                }
                if c.get(i) == Some(&']') {
                    i += 1;
                    out.push_str(if neg { r"[\x00-\x{10FFFF}]" } else { r"[^\x00-\x{10FFFF}]" });
                    continue;
                }
                out.push('[');
                if neg {
                    out.push('^');
                }
                let mut after_set = false;
                loop {
                    let ch = *c.get(i)?;
                    i += 1;
                    let mut set = false;
                    match ch {
                        ']' => break,
                        '\\' => {
                            let e = *c.get(i)?;
                            i += 1;
                            if let Some(s) = common_escape(e, &c, &mut i) {
                                out.push_str(&s);
                            } else {
                                match e {
                                    'd' => out.push_str("0-9"),
                                    'D' => out.push_str("[^0-9]"),
                                    'w' => out.push_str("0-9A-Za-z_"),
                                    'W' => out.push_str("[^0-9A-Za-z_]"),
                                    's' => out.push_str(JS_WS),
                                    'S' => out.push_str(&format!("[^{JS_WS}]")),
                                    'b' => out.push_str(r"\x08"),
                                    e if e.is_ascii_alphanumeric() => out.push(e),
                                    e if "[]\\-^&~".contains(e) => {
                                        out.push('\\');
                                        out.push(e);
                                    }
                                    e => out.push_str(&regex::escape(&e.to_string())),
                                }
                                set = matches!(e, 'd' | 'D' | 'w' | 'W' | 's' | 'S');
                            }
                        }
                        '-' => {
                            // A dash next to a class escape ([\w-.]) or another dash is a literal in JavaScript.
                            let next_set = c.get(i) == Some(&'\\') && c.get(i + 1).is_some_and(|x| "dDwWsS".contains(*x));
                            if after_set || next_set || c.get(i) == Some(&'-') {
                                out.push_str(r"\-");
                            } else {
                                out.push('-');
                            }
                        }
                        '[' | '&' | '~' => {
                            out.push('\\');
                            out.push(ch);
                        }
                        ch => out.push(ch),
                    }
                    after_set = set;
                }
                out.push(']');
            }
            '(' => {
                if c.get(i) == Some(&'?') {
                    match (c.get(i + 1), c.get(i + 2)) {
                        (Some('='), _) | (Some('!'), _) | (Some('<'), Some('=')) | (Some('<'), Some('!')) => fancy = true,
                        _ => {}
                    }
                }
                out.push('(');
                quantifiable = false;
            }
            ')' => {
                out.push(')');
                quantifiable = true;
            }
            '|' | '^' | '$' => {
                out.push(ch);
                quantifiable = false;
            }
            '.' => {
                out.push_str(DOT);
                quantifiable = true;
            }
            '*' | '+' | '?' => {
                out.push(ch);
                quantifiable = false;
            }
            '{' => match quantifier_len(&c, i - 1).filter(|_| quantifiable) {
                Some(len) => {
                    out.extend(&c[i - 1..i - 1 + len]);
                    i += len - 1;
                    quantifiable = false;
                }
                None => {
                    out.push_str(r"\{");
                    quantifiable = true;
                }
            },
            '}' | ']' => {
                out.push('\\');
                out.push(ch);
                quantifiable = true;
            }
            ch => {
                out.push(ch);
                quantifiable = true;
            }
        }
    }
    if fancy {
        // fancy-regex has no `(?-u:…)` groups: its word boundary is Unicode's (a small difference on non-ASCII text).
        out = out.replace(r"(?-u:\b)", r"\b").replace(r"(?-u:\B)", r"\B");
    }
    Some((out, fancy))
}

/// `new RegExp(src, ignore_case ? "i" : "")`, or `None` when it can't be compiled.
pub fn compile_js(src: &str, ignore_case: bool) -> Option<JsRe> {
    let (body, fancy) = translate(src)?;
    let full = if ignore_case { format!("(?i){body}") } else { body };
    if !fancy {
        if let Ok(r) = regex::RegexBuilder::new(&full).size_limit(1 << 25).build() {
            return Some(JsRe::Plain(r));
        }
    }
    fancy_regex::RegexBuilder::new(&full).backtrack_limit(1_000_000).delegate_size_limit(1 << 25).build().ok().map(JsRe::Fancy)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn m(src: &str, text: &str) -> Option<String> {
        compile_js(src, true).unwrap_or_else(|| panic!("{src}")).exec(text).and_then(|g| g[0].clone())
    }

    #[test]
    fn translates_javascript_syntax() {
        assert_eq!(m(r"cdn\.shopify\.com\/s\/", "x CDN.shopify.com/s/files"), Some("CDN.shopify.com/s/".into()));
        assert_eq!(m(r"[\w-.]+\.js", "a/b-c.d.js"), Some("b-c.d.js".into()));
        assert_eq!(m(r"a{", "xa{"), Some("a{".into()));
        assert_eq!(m(r"{foo}", "{foo}"), Some("{foo}".into()));
        assert_eq!(m(r"ab{2}", "abbb"), Some("abb".into()));
        assert_eq!(m(r"a.b", "a\nb"), None);
        assert_eq!(m(r"\bjquery\b", "myjquery jquery"), Some("jquery".into()));
        assert_eq!(m(r"(?<!x)foo", "xfoo foo"), Some("foo".into()));
        assert_eq!(m(r"(['\x22])x\1", "'x'"), Some("'x'".into()));
        assert_eq!(m(r"(?!angular\.io)\bangular.{0,32}\.js", "angular.io angular.min.js"), Some("angular.min.js".into()));
        assert!(compile_js(r"(?<!x)foo", true).unwrap().is_fancy());
        assert!(!compile_js(r"\/wp-content\/", true).unwrap().is_fancy());
        assert_eq!(m(r"\/\'\#\<\>\_\=", "/'#<>_="), Some("/'#<>_=".into()));
        assert_eq!(m(r"[\/\.\#&~\[]+", "/.#&~["), Some("/.#&~[".into()));
        assert_eq!(m(r"\e\y", "ey"), Some("ey".into()));
        assert!(compile_js(r"(unclosed", true).is_none());
        assert!(compile_js(r"[abc", true).is_none());
    }
}
