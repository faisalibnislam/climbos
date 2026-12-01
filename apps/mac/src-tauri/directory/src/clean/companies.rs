//! companies.ts: company names cased when a file shouts or whispers, and the matching key.

use super::js::{len16, lower, slice16, trim, upper};
use super::tables::{static_re, tables};
use super::text::{is_single_case, match_key, repair_text};
use super::Fixes;

fn case_company_word(w: &str, i: usize, n: usize) -> String {
    let t = tables();
    let low = lower(w);
    let bare_word = low.strip_suffix(['.', ',']).unwrap_or(&low);
    if let Some(legal) = t.legal_suffixes.get(&bare_word.replace('.', "")) {
        if i > 0 {
            return if w.ends_with('.') && !legal.ends_with('.') {
                format!("{legal}.")
            } else if w.ends_with(',') {
                format!("{legal},")
            } else {
                legal.clone()
            };
        }
    }
    if t.company_acronyms.contains(bare_word) {
        return upper(w);
    }
    // Short words with no vowels are initials (KPMG, HSBC, CVS); so are words with "&" or a digit and a letter (AT&T, 3M, H&M).
    if static_re!(r"^[\p{L}]{2,5}$").is_match(bare_word) && !static_re!("[aeiouy]").is_match(bare_word) {
        return upper(w);
    }
    if bare_word.contains('&') && len16(bare_word) <= 6 {
        return upper(w);
    }
    if static_re!(r"^\d+[a-z]{1,2}$").is_match(bare_word) && !static_re!(r"^\d+(st|nd|rd|th)$").is_match(bare_word) {
        return upper(w);
    }
    if i > 0 && i + 1 < n && t.company_small.contains(bare_word) {
        return low;
    }
    let cased = static_re!(r"(^|[-/(])(\p{Ll})").replace_all(&low, |c: &regex::Captures| format!("{}{}", &c[1], upper(&c[2])));
    // O'Reilly (only before another small letter: the JavaScript pattern's lookahead).
    static_re!(r"^(\p{Lu})(['’])(\p{Ll})(\p{Ll})")
        .replace(&cased, |c: &regex::Captures| format!("{}{}{}{}", &c[1], &c[2], upper(&c[3]), &c[4]))
        .into_owned()
}

pub struct CleanCompany {
    pub name: Option<String>,
    pub key: Option<String>,
    pub fixes: Fixes,
}

/// cleanCompanyName(): "ACME HOLDINGS, INC." -> Acme Holdings, Inc. (key "acme holdings"); mixed case kept as written.
pub fn clean_company_name(raw: &str) -> CleanCompany {
    let mut fixes = Fixes::default();
    let (text, changed) = repair_text(raw);
    if changed {
        fixes.add("text");
    }
    let mut name = slice16(&text, 200).into_owned();
    if is_single_case(&name) {
        let words: Vec<&str> = name.split(' ').collect();
        let cased = words.iter().enumerate().map(|(i, w)| case_company_word(w, i, words.len())).collect::<Vec<_>>().join(" ");
        if cased != name {
            fixes.add("case");
        }
        name = cased;
    }
    let key = company_key(Some(&name));
    CleanCompany { name: (!name.is_empty()).then_some(name), key, fixes }
}

/// companyKey(): "The Acme Company, Inc." = "ACME CO" = "Acme & Co." = "acme".
pub fn company_key(name: Option<&str>) -> Option<String> {
    let name = name.filter(|n| !n.is_empty())?;
    let k = lower(name).replace('&', " and ");
    let k = static_re!(r"[.,'’]").replace_all(&k, "");
    let k = match_key(Some(&k)).unwrap_or_default();
    let k = static_re!(r"^the\s+").replace(&k, "").into_owned();
    let stripped = tables().company_key_suffix.replace(&k, "");
    let stripped = trim(&stripped);
    // Keep the name when it is only a legal ending ("Company", "Limited").
    let out = if stripped.is_empty() { k.as_str() } else { stripped };
    (!out.is_empty()).then(|| out.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cleans_companies() {
        let c = clean_company_name("ACME HOLDINGS, INC.");
        assert_eq!(c.name.as_deref(), Some("Acme Holdings, Inc."));
        assert_eq!(c.key.as_deref(), Some("acme holdings"));
        assert_eq!(c.fixes.0, vec!["case"]);
        assert_eq!(clean_company_name("IBM").name.as_deref(), Some("IBM"));
        assert_eq!(clean_company_name("o'reilly media").name.as_deref(), Some("O'Reilly Media"));
        assert_eq!(company_key(Some("The Acme Company, Inc.")).as_deref(), Some("acme"));
        assert_eq!(company_key(Some("Company")).as_deref(), Some("company"));
    }
}
