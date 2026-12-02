//! The words smart search knows (packages/leads/src/search/lexicon.ts): seniorities, departments, title acronyms,
//! industries, countries in a dozen languages, states, cities, technologies, signal kinds and company sizes. The
//! TypeScript builds the list (countries from Intl's region names); search-export.test.ts writes it to
//! data/lexicon.json and the word sets and labels to data/tables.json, which this reads once.

use std::collections::{HashMap, HashSet};
use std::sync::OnceLock;

use regex::Regex;
use serde::{Deserialize, Serialize};
use serde_json::Value;

use super::types::Range;

/// A phrase the parser looks for (normalised words), and what it means.
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
pub struct Entry {
    pub field: String,
    pub values: Vec<String>,
    pub labels: Vec<String>,
    /// How sure a bare match is (cues and context move it).
    pub conf: f64,
    /// What sort of word it is, for the context rules in parse.rs.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub kind: Option<String>,
    /// Only when typed in capitals (US, IT).
    #[serde(default)]
    pub upper: bool,
    /// A German compound ("Softwarefirmen"), read in parse.rs.
    #[serde(skip)]
    pub compound: bool,
    /// A size word's range, set in parse.rs.
    #[serde(skip)]
    pub range: Option<Range>,
}

impl Entry {
    pub fn kind_is(&self, k: &str) -> bool {
        self.kind.as_deref() == Some(k)
    }
}

pub struct Lexicon {
    pub map: HashMap<String, Vec<Entry>>,
    /// The keys in the order they were added (the technology index takes the last spelling, as the Map did).
    pub order: Vec<String>,
    pub max_words: usize,
    /// ISO code → English name, in the order Intl listed them.
    pub country_name: Vec<(String, String)>,
    country_index: HashMap<String, String>,
}

impl Lexicon {
    pub fn get(&self, k: &str) -> &[Entry] {
        self.map.get(k).map(Vec::as_slice).unwrap_or(&[])
    }

    /// "DE" → "Germany".
    pub fn country(&self, code: &str) -> Option<&str> {
        self.country_index.get(code).map(String::as_str)
    }
}

#[derive(Deserialize)]
struct LexiconFile {
    #[serde(rename = "maxWords")]
    max_words: usize,
    entries: Vec<(String, Vec<Entry>)>,
    #[serde(rename = "countryName")]
    country_name: Vec<(String, String)>,
}

/// The lexicon without the workspace's own values, read once.
pub fn base() -> &'static Lexicon {
    static L: OnceLock<Lexicon> = OnceLock::new();
    L.get_or_init(|| {
        let f: LexiconFile = serde_json::from_str(include_str!("data/lexicon.json")).expect("search/data/lexicon.json");
        let order = f.entries.iter().map(|(k, _)| k.clone()).collect();
        let country_index = f.country_name.iter().cloned().collect();
        Lexicon { map: f.entries.into_iter().collect(), order, max_words: f.max_words, country_name: f.country_name, country_index }
    })
}

/// The size words with their ranges (SIZE_WORDS), by normalised phrase.
#[derive(Clone, Debug, Deserialize)]
pub struct SizeWord {
    pub words: Vec<String>,
    pub range: Range,
    pub label: String,
    pub conf: f64,
}

/// The word sets, labels and lists the rules and the model use (data/tables.json).
pub struct Tables {
    pub fields: Vec<String>,
    pub field_label: HashMap<String, String>,
    pub pages: Vec<String>,
    pub page_label: HashMap<String, String>,
    pub page_fields: HashMap<String, HashSet<String>>,
    pub stopwords: HashSet<String>,
    pub company_nouns: HashSet<String>,
    pub people_nouns: HashSet<String>,
    pub generic_industry_words: HashSet<String>,
    pub sector_jargon: HashSet<String>,
    pub nameish_countries: HashSet<String>,
    pub state_or_city: HashSet<String>,
    pub common_word_tech: HashSet<String>,
    pub size_words: Vec<SizeWord>,
    /// (value, label) pairs the model may answer with.
    pub seniorities: Vec<(String, String)>,
    pub departments: Vec<(String, String)>,
    pub industries: Vec<String>,
    pub signal_kinds: Vec<(String, String)>,
}

pub fn tables() -> &'static Tables {
    static T: OnceLock<Tables> = OnceLock::new();
    T.get_or_init(|| {
        let v: Value = serde_json::from_str(include_str!("data/tables.json")).expect("search/data/tables.json");
        let strings = |k: &str| -> Vec<String> { serde_json::from_value(v[k].clone()).unwrap_or_default() };
        let set = |k: &str| -> HashSet<String> { strings(k).into_iter().collect() };
        let map = |k: &str| -> HashMap<String, String> { serde_json::from_value(v[k].clone()).unwrap_or_default() };
        let pairs = |k: &str| -> Vec<(String, String)> { serde_json::from_value(v[k].clone()).unwrap_or_default() };
        let page_fields: HashMap<String, Vec<String>> = serde_json::from_value(v["pageFields"].clone()).unwrap_or_default();
        Tables {
            fields: strings("fields"),
            field_label: map("fieldLabel"),
            pages: strings("pages"),
            page_label: map("pageLabel"),
            page_fields: page_fields.into_iter().map(|(k, f)| (k, f.into_iter().collect())).collect(),
            stopwords: set("stopwords"),
            company_nouns: set("companyNouns"),
            people_nouns: set("peopleNouns"),
            generic_industry_words: set("genericIndustryWords"),
            sector_jargon: set("sectorJargon"),
            nameish_countries: set("nameishCountries"),
            state_or_city: set("stateOrCity"),
            common_word_tech: set("commonWordTech"),
            size_words: serde_json::from_value(v["sizeWords"].clone()).unwrap_or_default(),
            seniorities: pairs("seniorities"),
            departments: pairs("departments"),
            industries: strings("industries"),
            signal_kinds: pairs("signalKinds"),
        }
    })
}

/// The filters a page supports (pages.ts fieldsFor); empty for an unknown page.
pub fn fields_for(page: &str) -> &'static HashSet<String> {
    static EMPTY: OnceLock<HashSet<String>> = OnceLock::new();
    tables().page_fields.get(page).unwrap_or_else(|| EMPTY.get_or_init(HashSet::new))
}

pub fn is_page(page: &str) -> bool {
    tables().pages.iter().any(|p| p == page)
}

pub fn field_label(f: &str) -> &'static str {
    tables().field_label.get(f).map(String::as_str).unwrap_or("")
}

pub fn page_label(p: &str) -> &'static str {
    tables().page_label.get(p).map(String::as_str).unwrap_or("")
}

/// A size word's range by its normalised phrase (lexicon.ts sizeWord).
pub fn size_word(k: &str) -> Option<&'static SizeWord> {
    tables().size_words.iter().find(|s| s.words.iter().any(|w| w == k))
}

/// Unicode's compatibility decomposition (NFKD), or the canonical one (NFD), as String.prototype.normalize.
pub fn decompose(s: &str, compatible: bool) -> String {
    let mut n = tokenizers::NormalizedString::from(s);
    if compatible {
        n.nfkd();
    } else {
        n.nfd();
    }
    n.get().to_string()
}

/// Lowercase, accents off, "&" as "and", one space between words (lexicon.ts norm).
pub fn norm(s: &str) -> String {
    static RES: OnceLock<[Regex; 4]> = OnceLock::new();
    let [marks, other, dots, spaces] = RES.get_or_init(|| {
        [Regex::new(r"\p{M}").unwrap(), Regex::new(r"[^\p{L}\p{N}+#.]+").unwrap(), Regex::new(r"(^|\s)\.+|\.+(\s|$)").unwrap(), Regex::new(r"\s+").unwrap()]
    });
    let s = decompose(s, true);
    let s = marks.replace_all(&s, "");
    let s = s.to_lowercase().replace('&', " and ").replace(['’', '\''], "");
    let s = other.replace_all(&s, " ");
    let s = dots.replace_all(&s, " ");
    spaces.replace_all(&s, " ").trim().to_string()
}

/// A technology's key: its normalised name.
pub fn tech_key(name: &str) -> String {
    norm(name)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalises_as_the_typescript_does() {
        assert_eq!(norm("  Geschäftsführer & Co.  "), "geschaftsfuhrer and co");
        assert_eq!(norm("U.S."), "u.s");
        assert_eq!(norm("node.js, C++ / C#"), "node.js c++ c#");
        assert_eq!(norm("don’t"), "dont");
        assert_eq!(norm("Zahnärzte"), "zahnarzte");
        assert_eq!(norm("ﬁnance"), "finance");
    }

    #[test]
    fn reads_the_exported_word_lists() {
        let lx = base();
        assert!(lx.max_words >= 3);
        assert_eq!(lx.get("germany")[0].values, vec!["DE".to_string()]);
        assert_eq!(lx.country("DE"), Some("Germany"));
        assert!(lx.get("it").iter().any(|e| e.upper));
        assert!(fields_for("find").contains("seniority"));
        assert!(!fields_for("signals").contains("seniority"));
        assert_eq!(page_label("find"), "Find");
        assert_eq!(size_word("small businesses").map(|s| s.label.as_str()), Some("1–50"));
        assert!(tables().stopwords.contains("the"));
    }
}
