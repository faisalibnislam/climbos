//! directory-clean/companies.ts: company names, legal endings and noise taken off, and the ways one company is written
//! grouped under one name, only where the Directory has evidence that they are the same company: the same domain, or
//! the same city and country. A similar name alone never groups two companies, and evidence alone isn't enough either:
//! the names must agree too (the same name without its legal ending and noise, one name inside the other, or initials).

use std::sync::OnceLock;

use regex::Regex;
use serde_json::{json, Value};

use super::text::fold;
use super::CleanItem;
use crate::clean::companies::company_key;
use crate::clean::js::{len16, re, trim};
use crate::clean::places::country_code;
use crate::clean::tables::static_re;

const LEGAL: &[&str] = &[
    "and company", "and co", "& co", "& cie", "pty ltd", "pte ltd", "sdn bhd", "sp z o o", "sp z oo", "s a r l", "s r l", "s p a", "s a", "s l", "b v", "n v",
    "l l c", "se", "incorporated", "corporation", "company", "limited", "gmbh & co kg", "gmbh & co. kg", "gmbh", "mbh", "ag & co kg", "kgaa", "sarl", "sas", "sasu",
    "eurl", "sa", "pllc", "lllp", "inc", "llc", "llp", "ltd", "plc", "corp", "co", "lp", "ag", "kg", "ug", "ohg", "gbr", "e k", "ek", "ev", "e v", "sl", "slu", "sau",
    "spa", "srl", "bv", "nv", "pty", "pc", "ab", "as", "asa", "oy", "oyj", "aps", "kk", "pte", "bhd", "lda", "sro", "kft", "zrt", "ulc", "sc", "scp", "scop",
];

/// Words that describe the company's form or reach, not which company it is.
const NOISE: [&str; 17] =
    ["holdings", "holding", "group", "groupe", "gruppe", "grupo", "international", "intl", "global", "worldwide", "enterprises", "ventures", "the", "hq", "headquarters", "head office", "corporate"];

fn escape_js(s: &str) -> String {
    let mut out = String::new();
    for c in s.chars() {
        if ".*+?^${}()|[]\\".contains(c) {
            out.push('\\');
        }
        out.push(c);
    }
    out
}

fn legal_end() -> &'static Regex {
    static R: OnceLock<Regex> = OnceLock::new();
    R.get_or_init(|| {
        let mut list: Vec<&str> = LEGAL.to_vec();
        // Longest first (a stable sort, as JavaScript's).
        list.sort_by_key(|l| std::cmp::Reverse(len16(l)));
        let alts: Vec<String> = list.iter().map(|l| l.split(' ').map(escape_js).collect::<Vec<_>>().join(r"[.\s]*")).collect();
        re(&format!(r"(?i)[\s,]+(?:{})\.?$", alts.join("|")))
    })
}

/// A name as shown without legal endings and noise in brackets: "Acme Holdings Ltd." -> "Acme Holdings". Never empty.
pub fn company_display(name: &str) -> String {
    let s = static_re!(r"(?i)\s*\((?:formerly|previously|anciennement|ehemals|antes|before|fka|f\/k\/a|a\.?k\.?a\.?|dba|d\/b\/a|uk|usa|us|eu|europe|deutschland|france|españa|espana)\b[^)]*\)").replace_all(name, "");
    let s = static_re!(r"(?i)\s+[-–|]\s+(?:head office|hq|headquarters|corporate|main office|siège|siege|zentrale|sede central|oficina central)$").replace(&s, "");
    let s = static_re!(r"\s+").replace_all(&s, " ");
    let mut s = trim(&s).to_string();
    for _ in 0..3 {
        let next = legal_end().replace(&s, "");
        let next = static_re!(r"[\s,]+$").replace(&next, "");
        let next = trim(&next).to_string();
        if next == s || next.is_empty() {
            break;
        }
        s = next;
    }
    if s.is_empty() {
        trim(name).to_string()
    } else {
        s
    }
}

/// What says which company a name is: folded, no legal endings, noise words or a trailing country.
/// "The Acme Holdings Ltd. (UK)" -> "acme".
pub fn company_core(name: &str) -> String {
    let base = company_key(Some(&fold(&company_display(name)))).unwrap_or_else(|| fold(name));
    let mut words: Vec<&str> = base.split(' ').filter(|w| !w.is_empty() && !NOISE.contains(w)).collect();
    // "Acme Deutschland", "Acme UK"
    for n in [2usize, 1] {
        if words.len() > n {
            let last = words[words.len() - n..].join(" ");
            if (len16(&last) >= 4 || ["uk", "us", "usa"].contains(&last.as_str())) && country_code(Some(&last)).is_some_and(|c| c != "EU") {
                words.truncate(words.len() - n);
                break;
            }
        }
    }
    let list = if words.is_empty() { base.split(' ').collect() } else { words };
    trim(&list.join(" ")).to_string()
}

fn initials(name: &str) -> String {
    name.split(' ').filter(|w| !["and", "of", "for", "und", "et", "y", "de", "der"].contains(w)).filter_map(|w| w.chars().next()).collect()
}

/// How two names of one group agree ("same", "inside", "initials") and how sure, or None when they don't.
pub fn names_agree(a: &str, b: &str) -> Option<(&'static str, f64)> {
    let ca = company_core(a);
    let cb = company_core(b);
    if ca.is_empty() || cb.is_empty() {
        return None;
    }
    if ca == cb {
        return Some(("same", 1.0));
    }
    if ca.replace(' ', "") == cb.replace(' ', "") {
        return Some(("same", 0.98));
    }
    let (short, long) = if len16(&ca) <= len16(&cb) { (&ca, &cb) } else { (&cb, &ca) };
    // One inside the other as whole words at the start: "acme" and "acme widgets". A short one-word name is too thin.
    if len16(short) >= 4 && (long.starts_with(&format!("{short} ")) || long == short) {
        return Some(("inside", 0.9));
    }
    // Initials of the whole name, noise words included ("International Business Machines" -> "ibm").
    let full_of = |n: &str| company_key(Some(&fold(&company_display(n)))).unwrap_or_default();
    let (sn, ln) = if len16(&ca) <= len16(&cb) { (a, b) } else { (b, a) };
    if static_re!("^[a-z0-9]{2,6}$").is_match(short) && !short.contains(' ') && initials(&full_of(ln)) == full_of(sn).replace(' ', "") {
        return Some(("initials", 0.88));
    }
    None
}

/// One name to the name it is a variant of.
#[derive(Clone, Debug, PartialEq)]
pub struct CompanyRuling {
    pub key: String,
    pub suggestion: Value,
    pub confidence: f64,
    pub reason: String,
}

/// A name the rules couldn't call the same as its group's name (for e5; domain groups only).
#[derive(Clone, Debug, PartialEq)]
pub struct Unsure {
    pub key: String,
    pub value: String,
    pub canonical: String,
}

/// companyGroupByRules(): the names of one group (one domain, or one city and country) to the name they are variants
/// of: the most used one, without its legal ending. Names already written as the group's name are left out.
pub fn company_group_by_rules(item: &CleanItem) -> (Vec<CompanyRuling>, Vec<Unsure>) {
    let Some(g) = item.company.as_ref().filter(|g| g.names.len() >= 2) else { return (vec![], vec![]) };
    let mut sorted = g.names.clone();
    sorted.sort_by(|a, b| b.rows.cmp(&a.rows).then(len16(&a.value).cmp(&len16(&b.value))).then(a.value.cmp(&b.value)));
    let top = sorted[0].clone();
    let canonical = company_display(&top.value);
    let mut rulings = vec![];
    let mut unsure = vec![];
    let domain = g.evidence == "domain";
    let place = if domain { format!("the same domain ({})", g.group) } else { "the same city and country".to_string() };
    for (i, n) in sorted.iter().enumerate() {
        if n.value == canonical {
            continue;
        }
        let agree = if i == 0 { Some(("same", 1.0)) } else { names_agree(&n.value, &top.value) };
        // A place is weaker evidence than a domain: only the very same name groups there.
        let Some((how, _)) = agree.filter(|(how, _)| domain || *how == "same") else {
            if domain {
                unsure.push(Unsure { key: n.key.clone(), value: n.value.clone(), canonical: canonical.clone() });
            }
            continue;
        };
        let words = if i == 0 {
            "legal ending taken off"
        } else if how == "same" {
            "same name without legal ending and noise"
        } else if how == "inside" {
            "one name inside the other"
        } else {
            "initials of the other"
        };
        // Same domain and the same name: sure. One name inside the other or initials: less so. A place alone: lower still.
        let confidence = if domain {
            if how == "same" {
                0.97
            } else {
                0.86
            }
        } else {
            0.9
        };
        rulings.push(CompanyRuling {
            key: n.key.clone(),
            suggestion: json!({ "name": canonical, "evidence": format!("{words}; {place}") }),
            confidence,
            reason: format!("{words}, {place}"),
        });
    }
    (rulings, unsure)
}
