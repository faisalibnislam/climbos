//! Placeholder and junk names (owner, 2026-12-03): they never match anyone in the duplicate finder (matching.rs), and
//! the AI clean-up lists them with its other junk for review, so they're hidden from searches by default like other
//! junk. Three rules, checked in this order:
//!   digits         digits in the name ("Customer 1042", "Jane Doe2")
//!   same_names     the first name is the last name ("Robert Robert")
//!   keyboard_mash  keyboard runs ("Asdfgh"), a name repeated with a few extra consonants ("MinnieCoini MinnieCoiniQW"),
//!                  or two or three capitals stuck on the end of a word ("CoiniQW"; not II, III, IV, Jr, Sr)
//!
//! The same rules run in Rust (junk_name_reason, for a name at a time) and in DuckDB (JUNK_NAME_MACROS'
//! junk_name(full, first, last), for millions of rows); a test holds the two to the same answers.

/// Why a name is junk, with how a person reads it.
pub const JUNK_NAME_REASONS: [(&str, &str); 3] = [("digits", "Digits in the name"), ("same_names", "First and last name the same"), ("keyboard_mash", "Keyboard mash")];

/// The label of a junk_name_reason() answer ("Keyboard mash").
pub fn junk_name_label(reason: &str) -> Option<&'static str> {
    JUNK_NAME_REASONS.iter().find(|(r, _)| *r == reason).map(|(_, l)| *l)
}

/// Four letters in a row on a keyboard row that no real name has.
const KEY_RUNS: [&str; 15] = ["qwer", "asdf", "sdfg", "dfgh", "fghj", "ghjk", "hjkl", "zxcv", "xcvb", "cvbn", "vbnm", "tyui", "yuio", "uiop", "wxcv"];
/// Capitals that may end a word: roman numerals and Jr / Sr.
const CAPS_TAILS: [&str; 9] = ["II", "III", "IV", "VI", "VII", "VIII", "IX", "JR", "SR"];

fn trimmed(s: Option<&str>) -> Option<&str> {
    s.map(str::trim).filter(|s| !s.is_empty())
}

/// The words compared: first and last name when both are there, else the full name's words.
fn words(full: Option<&str>, first: Option<&str>, last: Option<&str>) -> Vec<String> {
    if let (Some(f), Some(l)) = (trimmed(first), trimmed(last)) {
        return vec![f.to_string(), l.to_string()];
    }
    let joined = [first, last].iter().filter_map(|x| trimmed(*x)).collect::<Vec<_>>().join(" ");
    let text = trimmed(full).map(str::to_string).unwrap_or(joined);
    text.split_whitespace().map(str::to_string).collect()
}

/// A word's letters only, in lower case.
fn letters(w: &str) -> String {
    w.chars().filter(|c| c.is_alphabetic()).flat_map(char::to_lowercase).collect()
}

fn has_vowel(s: &str) -> bool {
    s.chars().any(|c| "aeiouy".contains(c))
}

/// Two or three capitals stuck on the end of a longer word after a small letter ("CoiniQW"), not II, III, IV, Jr, Sr.
fn caps_tail(w: &str) -> bool {
    let chars: Vec<char> = w.chars().collect();
    if chars.len() < 5 {
        return false;
    }
    let tail = chars.iter().rev().take_while(|c| c.is_ascii_uppercase()).count();
    if !(2..=3).contains(&tail) || tail >= chars.len() || !chars[chars.len() - tail - 1].is_ascii_lowercase() {
        return false;
    }
    let t: String = chars[chars.len() - tail..].iter().collect();
    !CAPS_TAILS.contains(&t.as_str())
}

/// Why this name is a placeholder or junk (a JUNK_NAME_REASONS key), or None for a name that may be a person's.
/// `full` is the full name; `first` and `last` the split one (any may be missing).
pub fn junk_name_reason(full: Option<&str>, first: Option<&str>, last: Option<&str>) -> Option<&'static str> {
    let all = [full, first, last].iter().filter_map(|x| *x).collect::<Vec<_>>().join(" ");
    if all.chars().any(|c| c.is_ascii_digit()) {
        return Some("digits");
    }
    let ws = words(full, first, last);
    let norm: Vec<String> = ws.iter().map(|w| letters(w)).collect();
    if norm.len() >= 2 && norm[0].chars().count() >= 2 && norm.iter().all(|w| *w == norm[0]) {
        return Some("same_names");
    }
    let runs = ws.iter().any(|w| {
        let l = w.to_lowercase();
        KEY_RUNS.iter().any(|r| l.contains(r))
    });
    let repeated = norm.iter().any(|x| {
        let n = x.chars().count();
        n >= 3
            && norm.iter().any(|y| {
                let extra = y.chars().count().saturating_sub(n);
                (2..=3).contains(&extra) && y.starts_with(x.as_str()) && !has_vowel(&y.chars().skip(n).collect::<String>())
            })
    });
    if runs || repeated || ws.iter().any(|w| caps_tail(w)) {
        return Some("keyboard_mash");
    }
    None
}

/// junk_name(full, first, last) in DuckDB: the same answers as junk_name_reason(), as text (or null).
pub const JUNK_NAME_MACROS: &str = r"
create or replace macro jn_words(fl, fs, ls) as case when nullif(trim(fs), '') is not null and nullif(trim(ls), '') is not null then [trim(fs), trim(ls)]
  else list_filter(regexp_split_to_array(coalesce(nullif(trim(fl), ''), trim(concat_ws(' ', nullif(trim(fs), ''), nullif(trim(ls), ''))), ''), '\s+'), w -> w <> '') end;
create or replace macro jn_letters(w) as lower(regexp_replace(w, '[^\pL]', '', 'g'));
create or replace macro jn_caps_tail(w) as length(w) >= 5 and regexp_matches(w, '[a-z][A-Z]{2,3}$')
  and not list_contains(['II', 'III', 'IV', 'VI', 'VII', 'VIII', 'IX', 'JR', 'SR'], regexp_extract(w, '[A-Z]{2,3}$'));
create or replace macro jn_check(ws, nw) as case
  when len(nw) >= 2 and length(nw[1]) >= 2 and list_bool_and(list_transform(nw, w -> w = nw[1])) then 'same_names'
  when coalesce(list_bool_or(list_transform(ws, w -> regexp_matches(lower(w), '(qwer|asdf|sdfg|dfgh|fghj|ghjk|hjkl|zxcv|xcvb|cvbn|vbnm|tyui|yuio|uiop|wxcv)'))), false)
    or coalesce(list_bool_or(list_transform(nw, x -> length(x) >= 3 and coalesce(list_bool_or(list_transform(nw, y -> length(y) - length(x) between 2 and 3
      and starts_with(y, x) and not regexp_matches(substr(y, length(x) + 1), '[aeiouy]'))), false))), false)
    or coalesce(list_bool_or(list_transform(ws, w -> jn_caps_tail(w))), false) then 'keyboard_mash' end;
create or replace macro junk_name(fl, fs, ls) as case
  when regexp_matches(concat_ws(' ', fl, fs, ls), '[0-9]') then 'digits'
  else jn_check(jn_words(fl, fs, ls), list_transform(jn_words(fl, fs, ls), w -> jn_letters(w))) end;
";

#[cfg(test)]
mod tests {
    use super::*;

    /// Names with their answer: the Rust and the DuckDB rules must agree on each.
    pub const CASES: [(Option<&str>, Option<&str>, Option<&str>, Option<&str>); 22] = [
        (Some("Robert Robert"), Some("Robert"), Some("Robert"), Some("same_names")),
        (Some("Robert Robert"), None, None, Some("same_names")),
        (None, Some("robert"), Some("ROBERT"), Some("same_names")),
        (Some("MinnieCoini MinnieCoiniQW"), Some("MinnieCoini"), Some("MinnieCoiniQW"), Some("keyboard_mash")),
        (Some("Jane Doe2"), Some("Jane"), Some("Doe2"), Some("digits")),
        (Some("Customer 1042"), None, None, Some("digits")),
        (Some("Asdfg Smith"), None, None, Some("keyboard_mash")),
        (Some("Jon Jonsn"), None, None, Some("keyboard_mash")),
        (Some("Deb Spence"), Some("Deb"), Some("Spence"), None),
        (Some("David Quinn"), Some("David"), Some("Quinn"), None),
        (Some("Noreen Jennings"), Some("Noreen"), Some("Jennings"), None),
        (Some("John Smith III"), Some("John"), Some("Smith III"), None),
        (Some("Martin Luther King JR"), None, None, None),
        (Some("Kofi Annan"), None, None, None),
        (Some("Ann Annan"), None, None, None),
        (Some("Pat McDonald"), Some("Pat"), Some("McDonald"), None),
        (Some("Leah LaToya"), None, None, None),
        (Some("Liberty Doherty"), None, None, None),
        (Some("Jo Jo"), Some("Jo"), Some("Jo"), Some("same_names")),
        (Some("A A"), None, None, None),
        (Some("Cher"), Some("Cher"), None, None),
        (None, None, None, None),
    ];

    #[test]
    fn junk_names_in_rust() {
        for (full, first, last, want) in CASES {
            assert_eq!(junk_name_reason(full, first, last), want, "{full:?} / {first:?} / {last:?}");
        }
        assert_eq!(junk_name_label("same_names"), Some("First and last name the same"));
        assert_eq!(junk_name_label("nope"), None);
    }

    #[test]
    fn junk_names_in_duckdb_agree() {
        let (_d, duck) = super::super::testkit::test_duck("junk");
        let c = duck.connect().unwrap();
        c.run(JUNK_NAME_MACROS).unwrap();
        let opt = |v: Option<&str>| v.map(super::super::sql::lit).unwrap_or_else(|| "null::varchar".into());
        for (full, first, last, want) in CASES {
            let r = c.rows(&format!("select junk_name({}, {}, {}) as r", opt(full), opt(first), opt(last)), &[]).unwrap();
            assert_eq!(r[0].get("r").and_then(|v| v.as_str()), want, "{full:?} / {first:?} / {last:?}");
        }
    }
}
