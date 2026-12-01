//! text.ts: garbled-encoding repair, the accent-insensitive matching key and the one-case test.

use unicode_normalization::UnicodeNormalization;

use super::js::{lower, nfkd, squish, trim, upper};
use super::tables::{static_re, tables};

/// One garbled run back to the UTF-8 it was, or None when it doesn't decode cleanly.
fn undo_once(run: &str) -> Option<String> {
    let cp = &tables().cp1252;
    let mut bytes = Vec::with_capacity(run.len());
    for ch in run.chars() {
        let code = ch as u32;
        if code <= 0xff {
            bytes.push(code as u8);
        } else {
            bytes.push(*cp.get(&ch)?);
        }
    }
    let s = String::from_utf8(bytes).ok()?;
    // TextDecoder drops a byte-order mark at the start.
    Some(match s.strip_prefix('\u{FEFF}') {
        Some(rest) => rest.to_string(),
        None => s,
    })
}

/// fixMojibake(): "JosÃ© MÃ¼ller" -> "José Müller", each garbled run on its own, twice at most.
pub fn fix_mojibake(s: &str) -> String {
    let t = tables();
    let mut out = s.to_string();
    for _ in 0..2 {
        if !t.mojibake.is_match(&out) {
            break;
        }
        let next = t.mojibake_run.replace_all(&out, |c: &regex::Captures| undo_once(&c[0]).unwrap_or_else(|| c[0].to_string()));
        if next == out {
            break;
        }
        out = next.into_owned();
    }
    out
}

/// repairText(): mojibake undone, NFC, C1 controls removed, whitespace collapsed; and whether the text itself changed.
pub fn repair_text(s: &str) -> (String, bool) {
    let fixed: String = fix_mojibake(s).nfc().filter(|c| !matches!(c, '\u{80}'..='\u{9F}' | '\u{AD}')).collect();
    let changed = fixed != s;
    (squish(&fixed), changed)
}

/// NFKD with the marks taken out (`.normalize("NFKD").replace(/\p{M}/gu, "")`).
pub fn strip_marks(s: &str) -> String {
    let d = nfkd(s);
    static_re!(r"\p{M}").replace_all(&d, "").into_owned()
}

/// matchKey(): José = Jose, Müller = Muller = Mueller, Ærø = Aero.
pub fn match_key(s: Option<&str>) -> Option<String> {
    let s = s.filter(|s| !s.is_empty())?;
    let k = lower(&strip_marks(s))
        .replace('ß', "ss")
        .replace('æ', "ae")
        .replace('œ', "oe")
        .replace('ø', "o")
        .replace('ł', "l")
        .replace('đ', "d")
        .replace('þ', "th")
        .replace('ı', "i");
    let k = static_re!(r"([a-z])ue([b-df-hj-np-rtv-z]|s[a-z])").replace_all(&k, "${1}u${2}");
    let k = static_re!(r"([a-z])oe([b-df-hj-np-rtv-z]|s[a-z])").replace_all(&k, "${1}o${2}");
    let k = static_re!(r"([a-z])ae([b-df-hj-np-rtv-z]|s[a-z])").replace_all(&k, "${1}a${2}");
    let k = static_re!(r"[^\p{L}\p{N}]+").replace_all(&k, " ");
    let k = trim(&k);
    (!k.is_empty()).then(|| k.to_string())
}

/// isSingleCase(): letters, all upper case or all lower case.
pub fn is_single_case(s: &str) -> bool {
    let up = upper(s);
    let low = lower(s);
    up != low && (s == up || s == low)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn repairs_and_keys() {
        assert_eq!(fix_mojibake("JosÃ© MÃ¼ller"), "José Müller");
        assert_eq!(fix_mojibake("Itâ€™s"), "It’s");
        assert_eq!(repair_text("  a\u{AD}b  c "), ("ab c".to_string(), true));
        assert_eq!(match_key(Some("Müller")), Some("muller".into()));
        assert_eq!(match_key(Some("Mueller")), Some("muller".into()));
        assert_eq!(match_key(Some("Ærø")), Some("aero".into()));
        assert_eq!(match_key(Some("Joe's")), Some("joe s".into()));
        assert!(is_single_case("ACME"));
        assert!(!is_single_case("Acme"));
        assert!(!is_single_case("123"));
    }
}
