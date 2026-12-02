//! industries.ts: free text in an industry column mapped to one standard industry.

use std::collections::HashMap;
use std::sync::OnceLock;

use super::js::{lower, squish, trim};
use super::tables::{static_re, tables};
use super::text::strip_marks;

/// industries.ts's norm(): lower case, "&" as "and", letters and digits only, filler words ("industry") out.
pub(crate) fn norm(s: &str) -> String {
    let t = tables();
    let k = lower(&strip_marks(s)).replace('&', " and ");
    let k = static_re!("[^a-z0-9]+").replace_all(&k, " ");
    let k = t.industry_filler.replace_all(&k, " ");
    squish(&k)
}

/// singular(): "restaurants" -> "restaurant".
pub(crate) fn singular(s: &str) -> String {
    tables().industry_singular.replace_all(s, "${1}").into_owned()
}

/// INDUSTRY_KEYS: every name and synonym, and their singular forms, to the standard name (the first entry wins).
fn by_key() -> &'static HashMap<String, String> {
    static M: OnceLock<HashMap<String, String>> = OnceLock::new();
    M.get_or_init(|| {
        let mut m = HashMap::new();
        for (name, syns) in &tables().industry_table {
            let n = trim(name).to_string();
            for s in std::iter::once(&n).chain(syns) {
                let k = norm(s);
                for k in [k.clone(), singular(&k)] {
                    if !k.is_empty() && !m.contains_key(&k) {
                        m.insert(k, n.clone());
                    }
                }
            }
        }
        m
    })
}

/// standardIndustry(): [name, group] of the standard industry a value means. "SaaS" -> Software Development.
pub fn standard_industry(raw: Option<&str>) -> Option<(&'static str, &'static str)> {
    let raw = raw.filter(|r| !r.is_empty())?;
    let k = norm(raw);
    if k.is_empty() {
        return None;
    }
    let t = tables();
    let keys = by_key();
    let name = match keys.get(&k).or_else(|| keys.get(&singular(&k))) {
        Some(n) => n.as_str(),
        None => t.industry_keywords.iter().find(|(re, _)| re.is_match(&k)).map(|(_, n)| n.as_str())?,
    };
    t.industries.iter().find(|(n, _)| n == name).map(|(n, g)| (n.as_str(), g.as_str()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn standard_industries() {
        assert_eq!(standard_industry(Some("SaaS")).map(|i| i.0), Some("Software Development"));
        assert_eq!(standard_industry(Some("Information Technology & Services")).map(|i| i.0), Some("IT Services and IT Consulting"));
        assert_eq!(standard_industry(Some("Plumbing & Heating")).map(|i| i.0), Some("Specialty Trade Contractors"));
        assert_eq!(standard_industry(Some("Restaurants")).map(|i| i.0), Some("Restaurants"));
        assert_eq!(standard_industry(Some("zzz")), None);
    }
}
