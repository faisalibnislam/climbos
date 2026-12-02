//! directory-clean/junk.ts: junk and team-inbox rows the import kept. The import already refuses test addresses,
//! throwaway inboxes and exact placeholder names, and marks team inboxes (info@, sales@) without dropping them. The
//! pass flags, per person:
//!   role_only   a team inbox and no person's name: almost always not a person
//!   role_named  a team inbox with a name: often a real person behind it
//!   test_name   test, demo, dummy... as a word of the name ("Demo User 2")
//!   digits      digits in the name ("Customer 1042")
//!   no_letters  no letters at all ("---", "123")
//!   repeated    one letter four times or more ("Aaaaa")
//!   no_vowels   a Latin word of five letters or more without a vowel ("Xkcdq")
//!   junk_name   the duplicate matching's junk-name rule ("Robert Robert", keyboard mash), when the app sets it
//!
//! Flags are person-level: they stay in the Directory (never in the shared cache) and only hide the row from searches
//! until someone shows flagged rows or clears the flag. The same rules run in DuckDB (junk_sql) and here (junk_of).

use std::collections::HashSet;
use std::sync::{Arc, Mutex, OnceLock};

use super::text::fold;
use crate::clean::js::{lower, squish, trim};
use crate::clean::tables::static_re;
use crate::local::normalise_data::lists;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum JunkReason {
    RoleOnly,
    RoleNamed,
    TestName,
    Digits,
    NoLetters,
    Repeated,
    NoVowels,
    JunkName,
}

pub const JUNK_REASONS: [JunkReason; 8] = [
    JunkReason::RoleOnly,
    JunkReason::RoleNamed,
    JunkReason::TestName,
    JunkReason::Digits,
    JunkReason::NoLetters,
    JunkReason::Repeated,
    JunkReason::NoVowels,
    JunkReason::JunkName,
];

/// The reasons junk_sql() gives (the junk-name rule's come from the app's pass).
const SQL_REASONS: [JunkReason; 7] =
    [JunkReason::RoleOnly, JunkReason::RoleNamed, JunkReason::TestName, JunkReason::Digits, JunkReason::NoLetters, JunkReason::Repeated, JunkReason::NoVowels];

impl JunkReason {
    pub fn as_str(self) -> &'static str {
        match self {
            JunkReason::RoleOnly => "role_only",
            JunkReason::RoleNamed => "role_named",
            JunkReason::TestName => "test_name",
            JunkReason::Digits => "digits",
            JunkReason::NoLetters => "no_letters",
            JunkReason::Repeated => "repeated",
            JunkReason::NoVowels => "no_vowels",
            JunkReason::JunkName => "junk_name",
        }
    }

    pub fn parse(s: &str) -> Option<JunkReason> {
        JUNK_REASONS.into_iter().find(|r| r.as_str() == s)
    }

    /// JUNK_LABELS.
    pub fn label(self) -> &'static str {
        match self {
            JunkReason::RoleOnly => "Team inbox, no name",
            JunkReason::RoleNamed => "Team inbox with a name",
            JunkReason::TestName => "Test or demo name",
            JunkReason::Digits => "Digits in the name",
            JunkReason::NoLetters => "Name without letters",
            JunkReason::Repeated => "Repeated letters",
            JunkReason::NoVowels => "Name without vowels",
            JunkReason::JunkName => "Placeholder name",
        }
    }

    /// JUNK_CONFIDENCE: how sure each rule is before the thresholds decide.
    pub fn confidence(self) -> f64 {
        match self {
            JunkReason::RoleOnly => 0.97,
            JunkReason::RoleNamed => 0.75,
            JunkReason::TestName => 0.9,
            JunkReason::Digits => 0.88,
            JunkReason::NoLetters => 0.97,
            JunkReason::Repeated => 0.93,
            JunkReason::NoVowels => 0.8,
            JunkReason::JunkName => 0.85,
        }
    }
}

/// The label for a reason's text (the reason itself when it isn't one of ours).
pub fn junk_label(reason: &str) -> String {
    JunkReason::parse(reason).map(|r| r.label().to_string()).unwrap_or_else(|| reason.to_string())
}

/// Team inboxes in German, French and Spanish the import's list doesn't have.
pub const MORE_ROLE_LOCALS: &[&str] = &[
    "kontakt", "contacto", "contato", "bonjour", "hola", "hallo", "buero", "bureau", "verkauf", "vertrieb", "ventas", "ventes", "commercial", "comercial", "rh",
    "rrhh", "empleo", "emploi", "karriere", "bewerbung", "recrutement", "facturation", "facturacion", "factura", "rechnung", "rechnungen", "buchhaltung",
    "comptabilite", "compta", "administracion", "verwaltung", "secretariat", "secretaria", "sekretariat", "accueil", "recepcion", "empfang", "prensa",
    "kundenservice", "service-client", "serviceclient", "atencionalcliente", "reservierung", "reservation", "reservas", "anfrage", "anfragen", "pedidos",
    "commandes",
];

/// The team-inbox local parts: the import's list, then the ones above (a Set in the TypeScript: each once, in order).
pub fn roles() -> &'static Vec<String> {
    static R: OnceLock<Vec<String>> = OnceLock::new();
    R.get_or_init(|| {
        let mut seen = HashSet::new();
        lists().d.role_locals.iter().map(String::as_str).chain(MORE_ROLE_LOCALS.iter().copied()).filter(|r| !r.is_empty() && seen.insert(r.to_string())).map(str::to_string).collect()
    })
}

const TEST_WORDS: [&str; 19] =
    ["test", "testing", "tester", "testuser", "demo", "dummy", "sample", "placeholder", "fake", "example", "beispiel", "exemple", "ejemplo", "prueba", "essai", "asdf", "qwerty", "lorem", "ipsum"];

/// names.ts MASH_SQL: keyboard mashes at the start of a word.
pub const MASH_SQL: &str = "(?:^| )(?:asdf|qwer|zxcv|hjkl|jkl;|sdfg|dfgh|uiop)";

/// isPlaceholderName(): a placeholder name of the import's list, or a keyboard mash.
pub fn is_placeholder_name(name: &str) -> bool {
    let n = squish(&lower(name));
    lists().d.placeholder_names.contains(&n) || static_re!("(?:^| )(?:asdf|qwer|zxcv|hjkl|jkl;|sdfg|dfgh|uiop)").is_match(&n)
}

/// One person, as junk_of reads them.
pub struct JunkInput<'a> {
    pub full_name: Option<&'a str>,
    pub email: Option<&'a str>,
}

#[derive(Clone, Debug, PartialEq)]
pub struct JunkHit {
    pub reason: JunkReason,
    pub key: String,
    pub confidence: f64,
}

fn repeated_letter(n: &str) -> bool {
    let mut run = 0;
    let mut prev = '\0';
    for c in n.chars() {
        if c.is_ascii_lowercase() && c == prev {
            run += 1;
            if run >= 4 {
                return true;
            }
        } else {
            run = if c.is_ascii_lowercase() { 1 } else { 0 };
        }
        prev = c;
    }
    false
}

/// The first junk rule a person matches (in JUNK_REASONS order), with the value it's grouped by for review.
pub fn junk_of(p: &JunkInput) -> Option<JunkHit> {
    let name = trim(p.full_name.unwrap_or("")).to_string();
    let n = trim(&static_re!(r"\s+").replace_all(&fold(&name), " ")).to_string();
    let local = p.email.map(|e| lower(e).split('@').next().unwrap_or("").split('+').next().unwrap_or("").to_string());
    let hit = |reason: JunkReason, key: &str| Some(JunkHit { reason, key: key.to_string(), confidence: reason.confidence() });
    if let Some(l) = local.as_deref().filter(|l| roles().iter().any(|r| r == l)) {
        return if name.is_empty() { hit(JunkReason::RoleOnly, l) } else { hit(JunkReason::RoleNamed, l) };
    }
    if name.is_empty() || is_placeholder_name(&name) {
        return None;
    }
    if static_re!(r"(^|[^\p{L}])(test|testing|tester|testuser|demo|dummy|sample|placeholder|fake|example|beispiel|exemple|ejemplo|prueba|essai|asdf|qwerty|lorem|ipsum)([^\p{L}]|$)").is_match(&n) {
        return hit(JunkReason::TestName, &n);
    }
    if n.chars().any(|c| c.is_ascii_digit()) {
        return hit(JunkReason::Digits, &n);
    }
    if !static_re!(r"\p{L}").is_match(&n) {
        return hit(JunkReason::NoLetters, &n);
    }
    if repeated_letter(&n) {
        return hit(JunkReason::Repeated, &n);
    }
    let words_ok = n.split(|c: char| !c.is_ascii_lowercase()).any(|w| w.len() >= 5 && !w.chars().any(|c| "aeiouy".contains(c)));
    if words_ok && static_re!(r"^[a-z .'-]+$").is_match(&n) {
        return hit(JunkReason::NoVowels, &n);
    }
    None
}

fn sq(s: &str) -> String {
    format!("'{}'", s.replace('\'', "''"))
}

/// The same rules in DuckDB over a people relation (columns id, full_name, email): one row per flagged person, (id,
/// reason, key, confidence). `placeholders` are the import's placeholder names.
pub fn junk_sql(people: &str, placeholders: &[String]) -> String {
    let roles = format!("[{}]", roles().iter().map(|r| sq(r)).collect::<Vec<_>>().join(", "));
    let ph = format!("[{}]", placeholders.iter().map(|p| sq(p)).collect::<Vec<_>>().join(", "));
    let conf = SQL_REASONS.iter().map(|r| format!("when '{}' then {}", r.as_str(), js_number(r.confidence()))).collect::<Vec<_>>().join(" ");
    let letters4 = ('a'..='z').map(|c| format!("{c}{{4}}")).collect::<Vec<_>>().join("|");
    format!(
        r"(
  select id, reason, key, case reason {conf} end::double as confidence from (
    select id, n, local, nm,
      case
        when local is not null and list_contains({roles}, local) then case when nm = '' then 'role_only' else 'role_named' end
        when nm = '' or list_contains({ph}, lower(regexp_replace(trim(nm), '\s+', ' ', 'g'))) or regexp_matches(lower(nm), '(?:^| )(?:asdf|qwer|zxcv|hjkl|jkl;|sdfg|dfgh|uiop)') then null
        when regexp_matches(n, '(^|[^\pL])({tw})([^\pL]|$)') then 'test_name'
        when regexp_matches(n, '[0-9]') then 'digits'
        when not regexp_matches(n, '\pL') then 'no_letters'
        when regexp_matches(n, '({letters4})') then 'repeated'
        when regexp_matches(n, '^[a-z .''-]+$') and list_bool_or(list_transform(regexp_split_to_array(n, '[^a-z]+'), w -> length(w) >= 5 and not regexp_matches(w, '[aeiouy]'))) then 'no_vowels'
      end as reason,
      case when local is not null and list_contains({roles}, local) then local else n end as key
    from (
      select id, coalesce(trim(full_name), '') as nm,
        trim(regexp_replace(replace(lower(strip_accents(coalesce(trim(full_name), ''))), 'ß', 'ss'), '\s+', ' ', 'g')) as n,
        case when email is null then null else split_part(split_part(lower(email), '@', 1), '+', 1) end as local
      from {people}
    )
  ) where reason is not null
)",
        tw = TEST_WORDS.join("|"),
    )
}

/// A number as JavaScript writes it in a template ("0.97", "0.8").
fn js_number(x: f64) -> String {
    crate::local::fields::js_number(x)
}

// ------------------------------------------------------------------------------------------------ the junk-name rule

/// The duplicate matching's junk-name rule (full name, first name, last name) -> why it's a placeholder, or None.
/// The other part of the port exposes it (something like `local::junk::junk_name_reason`); the app sets it here so
/// the clean-up's junk list flags those names for review too.
pub type JunkNameRule = Arc<dyn Fn(&str, Option<&str>, Option<&str>) -> Option<String> + Send + Sync>;

static JUNK_NAME_RULE: Mutex<Option<JunkNameRule>> = Mutex::new(None);

/// Sets (or clears) the junk-name rule the clean-up's junk pass also uses.
pub fn set_junk_name_rule(rule: Option<JunkNameRule>) {
    *JUNK_NAME_RULE.lock().unwrap_or_else(|e| e.into_inner()) = rule;
}

/// The junk-name rule, when the app set one.
pub fn junk_name_rule() -> Option<JunkNameRule> {
    JUNK_NAME_RULE.lock().unwrap_or_else(|e| e.into_inner()).clone()
}

/// The key a junk-name flag is grouped by for review: the name folded, spaces made one (as junk_of's other rules).
pub fn junk_name_key(full: &str) -> String {
    trim(&static_re!(r"\s+").replace_all(&fold(trim(full)), " ")).to_string()
}
