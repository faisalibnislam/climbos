//! names.ts: people's names cased, with honorifics and suffixes moved out.

use super::js::{len16, lower, slice16_from, squish, upper, upper_unit_at};
use super::tables::{static_re, tables};
use super::text::{is_single_case, repair_text};
use super::Fixes;

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Role {
    Full,
    First,
    Last,
}

impl Role {
    pub fn parse(s: &str) -> Option<Role> {
        match s {
            "full" => Some(Role::Full),
            "first" => Some(Role::First),
            "last" => Some(Role::Last),
            _ => None,
        }
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Role::Full => "full",
            Role::First => "first",
            Role::Last => "last",
        }
    }
}

/// `w.toLowerCase().replace(/\./g, "")`.
fn bare(w: &str) -> String {
    lower(w).replace('.', "")
}

/// caseNameWord(): "o'brien" -> "O'Brien", "smith-jones" -> "Smith-Jones", "mcdonald" -> "McDonald".
pub fn case_name_word(word: &str) -> String {
    let low = lower(word);
    if matches!(low.as_str(), "ii" | "iii" | "iv" | "vi" | "vii" | "viii") {
        return upper(&low);
    }
    let t = tables();
    low.split('-')
        .map(|part| {
            let p = static_re!(r"^\p{Ll}").replace(part, |c: &regex::Captures| upper(&c[0]));
            let p = static_re!(r"^(\p{Lu})(['’])(\p{Ll})").replace(&p, |c: &regex::Captures| format!("{}{}{}", &c[1], &c[2], upper(&c[3])));
            let p = p.into_owned();
            if static_re!(r"^Mc\p{Ll}").is_match(&p) && len16(&p) > 3 {
                upper_unit_at(&p, 2)
            } else if t.mac_names.contains(&lower(&p)) {
                format!("Mac{}", slice16_from(&upper_unit_at(&p, 3), 3))
            } else {
                p
            }
        })
        .collect::<Vec<_>>()
        .join("-")
}

/// caseName(): proper case for a name written all upper or all lower case; particles stay small inside a surname.
pub fn case_name(name: &str, role: Role) -> String {
    if !is_single_case(name) {
        return name.to_string();
    }
    let t = tables();
    let words: Vec<&str> = name.split(' ').collect();
    let n = words.len();
    words
        .iter()
        .enumerate()
        .map(|(i, w)| {
            let particle = t.name_particles.contains(&lower(w)) && i + 1 < n && (role == Role::Last || (role == Role::Full && i > 0));
            if particle {
                lower(w)
            } else {
                case_name_word(w)
            }
        })
        .collect::<Vec<_>>()
        .join(" ")
}

pub struct CleanName {
    pub value: Option<String>,
    pub honorific: Option<String>,
    pub suffix: Option<String>,
    pub fixes: Fixes,
}

/// cleanPersonName(): "DR. SARAH O'NEILL, BDS" (full) -> Sarah O'Neill, honorific Dr, suffix BDS.
pub fn clean_person_name(raw: &str, role: Role) -> CleanName {
    let t = tables();
    let mut fixes = Fixes::default();
    let (text, changed) = repair_text(raw);
    let no_pics = squish(&static_re!(r"[\p{Extended_Pictographic}\u{1F1E6}-\u{1F1FF}\u{FE0F}\u{200D}\u{20E3}]").replace_all(&text, ""));
    if changed || no_pics != text {
        fixes.add("text");
    }
    // Nicknames in brackets or quotes: Tom (Tommy) Lee, Robert "Bob" Smith.
    let s = static_re!(r"\s*\([^)]*\)").replace_all(&no_pics, "");
    let s = static_re!(r#"\s*"[^"]*""#).replace_all(&s, "");
    let mut s = squish(&s);

    let mut suffixes: Vec<String> = Vec::new();
    if let Some(comma) = s.find(',') {
        let head = super::js::trim(&s[..comma]).to_string();
        let tail: Vec<String> = s[comma + 1..].split([',', ';']).map(|x| super::js::trim(x).to_string()).filter(|x| !x.is_empty()).collect();
        let tail_words: Vec<&str> = tail.iter().flat_map(|x| x.split(' ')).collect();
        if !tail_words.is_empty() && tail_words.iter().all(|w| t.suffixes.contains_key(&bare(w))) {
            suffixes.extend(tail_words.iter().map(|w| t.suffixes[&bare(w)].clone()));
            s = head;
        } else if role == Role::Full && tail.len() == 1 && !head.is_empty() && !head.contains(' ') {
            // "Smith, John" -> "John Smith".
            s = format!("{} {}", tail[0], head);
        } else {
            s = squish(&s.replace(',', " "));
        }
    }

    let mut words: Vec<&str> = s.split(' ').filter(|w| !w.is_empty()).collect();
    let mut honorifics: Vec<&str> = Vec::new();
    // Honorifics at the front ("Dr. Prof. Hans Müller"), keeping at least one word.
    while words.len() > 1 {
        let b = bare(words[0]);
        let Some(h) = t.honorifics.get(&b) else { break };
        if t.ambiguous_honorifics.contains(&b) && !(words[0].ends_with('.') || words.len() > 2) {
            break;
        }
        honorifics.push(h);
        words.remove(0);
    }
    // Suffixes at the end without a comma ("Bob Smith Jr.", "Jane Doe PhD"), keeping at least one word.
    let mut trailing: Vec<String> = Vec::new();
    while words.len() > 1 && t.bare_suffixes.contains(&bare(words[words.len() - 1])) {
        let w = words.pop().unwrap_or_default();
        trailing.insert(0, t.suffixes[&bare(w)].clone());
    }
    suffixes.splice(0..0, trailing);
    if !honorifics.is_empty() || !suffixes.is_empty() {
        fixes.add("parts");
    }

    let joined = words.join(" ");
    let cased = case_name(&joined, role);
    if cased != joined {
        fixes.add("case");
    }
    let value = (!cased.is_empty() && static_re!(r"\p{L}").is_match(&cased)).then_some(cased);
    if value.is_none() && !raw.is_empty() {
        fixes.add("text");
    }
    let mut unique: Vec<String> = Vec::new();
    for x in suffixes {
        if !unique.contains(&x) {
            unique.push(x);
        }
    }
    CleanName {
        value,
        honorific: (!honorifics.is_empty()).then(|| honorifics.join(" ")),
        suffix: (!unique.is_empty()).then(|| unique.join(", ")),
        fixes,
    }
}

/// nameNeedsWorkSql(): whether DuckDB must send a name value to clean_person_name (a superset of the values it changes).
pub fn name_needs_work_sql(col: &str) -> String {
    let t = tables();
    let mut seen = std::collections::HashSet::new();
    let words: Vec<&str> = t
        .honorific_keys
        .iter()
        .chain(&t.suffix_keys)
        .filter(|w| seen.insert(w.as_str()))
        .filter(|w| !w.is_empty() && w.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit()))
        .map(String::as_str)
        .collect();
    let words = words.join("|");
    let hint = &t.mojibake_hint;
    format!(
        "({col} = upper({col}) or {col} = lower({col}) or not regexp_full_match({col}, '[\\p{{L}} ''’.-]+')\n    or regexp_matches({col}, '[ÃÂâ]') or regexp_matches({col}, '{hint}') or regexp_matches(lower({col}), '(?:^|[ .])(?:{words})(?:[ .]|$)'))"
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cleans_names() {
        let n = clean_person_name("DR. SARAH O'NEILL, BDS", Role::Full);
        assert_eq!(n.value.as_deref(), Some("Sarah O'Neill"));
        assert_eq!(n.honorific.as_deref(), Some("Dr"));
        assert_eq!(n.suffix.as_deref(), Some("BDS"));
        assert_eq!(n.fixes.0, vec!["parts", "case"]);
        assert_eq!(clean_person_name("VAN DER BERG", Role::Last).value.as_deref(), Some("van der Berg"));
        assert_eq!(clean_person_name("JOHN MCDONALD", Role::Full).value.as_deref(), Some("John McDonald"));
        assert_eq!(clean_person_name("macdonald", Role::Last).value.as_deref(), Some("MacDonald"));
        assert_eq!(clean_person_name("Smith, John", Role::Full).value.as_deref(), Some("John Smith"));
        let b = clean_person_name("Bob J. Smith Jr.", Role::Full);
        assert_eq!((b.value.as_deref(), b.suffix.as_deref()), (Some("Bob J. Smith"), Some("Jr.")));
        assert_eq!(clean_person_name("Major Tom", Role::Full).honorific, None);
        assert_eq!(clean_person_name("🚀", Role::Full).value, None);
    }
}
