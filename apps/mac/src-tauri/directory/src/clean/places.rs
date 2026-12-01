//! places.ts (states, provinces and cities) and countryCode() from directory.ts.

use super::js::{lower, nfkd, slice16, squish, trim, upper};
use super::names::case_name_word;
use super::tables::{static_re, tables};
use super::text::{is_single_case, repair_text, strip_marks};
use super::Fixes;

/// places.ts's stateKey(): accents and dots out, lower case, letters and single spaces only.
fn state_key(s: &str) -> String {
    let k = lower(&strip_marks(s)).replace('.', " ");
    let k = static_re!("[^a-z ]").replace_all(&k, " ");
    squish(&k)
}

pub struct StateCode {
    pub code: String,
    pub country: Option<&'static str>,
}

/// stateCode(): a US state's, Canadian province's or Australian state's postal code and its country.
pub fn state_code(raw: &str) -> Option<StateCode> {
    let t = tables();
    if raw.is_empty() {
        return None;
    }
    let k = state_key(raw);
    if k.is_empty() {
        return None;
    }
    let up = upper(&k.replace(' ', ""));
    let country = |code: &str| -> Option<&'static str> {
        let (us, ca, au) = (t.us_codes.contains(code), t.ca_codes.contains(code), t.au_codes.contains(code));
        // WA is Washington first, as the import always read it; NT is both Canadian and Australian.
        if us {
            Some("US")
        } else if ca && au {
            None
        } else if ca {
            Some("CA")
        } else if au {
            Some("AU")
        } else {
            None
        }
    };
    if static_re!("^[A-Z]{2,3}$").is_match(&up)
        && (t.us_codes.contains(&up) || t.ca_codes.contains(&up) || t.au_codes.contains(&up))
        && k.replace(' ', "").len() == up.len()
        && k.len() <= 5
    {
        let c = country(&up);
        return Some(StateCode { code: up, country: c });
    }
    if let Some(code) = t.us_states.get(&k) {
        return Some(StateCode { code: code.clone(), country: Some("US") });
    }
    if let Some(code) = t.ca_provinces.get(&k) {
        return Some(StateCode { code: code.clone(), country: Some("CA") });
    }
    if let Some(code) = t.au_states.get(&k) {
        return Some(StateCode { code: code.clone(), country: Some("AU") });
    }
    t.state_short.get(&k).map(|code| StateCode { code: code.clone(), country: country(code) })
}

pub struct CleanState {
    pub state: Option<String>,
    pub country: Option<&'static str>,
    pub fixes: Fixes,
}

/// cleanState(): the code when known ("Calif." -> "CA"), else cased like a name.
pub fn clean_state(raw: &str) -> CleanState {
    let (text, changed) = repair_text(raw);
    let mut fixes = Fixes::default();
    if changed {
        fixes.add("text");
    }
    let s = slice16(&text, 100);
    if let Some(known) = state_code(&s) {
        if known.code != s {
            fixes.add("place");
        }
        return CleanState { state: Some(known.code), country: known.country, fixes };
    }
    let cased = case_place(&s);
    if cased != s {
        fixes.add("place");
    }
    CleanState { state: (!cased.is_empty()).then_some(cased), country: None, fixes }
}

/// casePlace(): words cased like a name, small words kept small after the first.
fn case_place(s: &str) -> String {
    if !is_single_case(s) {
        return s.to_string();
    }
    let small = &tables().city_small;
    s.split(' ')
        .enumerate()
        .map(|(i, w)| {
            w.split('-')
                .enumerate()
                .map(|(j, part)| if (i > 0 || j > 0) && small.contains(&lower(part)) { lower(part) } else { case_name_word(part) })
                .collect::<Vec<_>>()
                .join("-")
        })
        .collect::<Vec<_>>()
        .join(" ")
}

pub struct CleanCity {
    pub city: Option<String>,
    pub fixes: Fixes,
}

/// cleanCity(): "NYC" -> New York, "SAN JOSE" -> San Jose, "ft. worth" -> Fort Worth.
pub fn clean_city(raw: &str) -> CleanCity {
    let (text, changed) = repair_text(raw);
    let mut fixes = Fixes::default();
    if changed {
        fixes.add("text");
    }
    let s = slice16(&text, 100);
    let out = match tables().city_aliases.get(&state_key(&s)) {
        Some(a) => a.clone(),
        None => case_place(&s),
    };
    if out != s {
        fixes.add("place");
    }
    CleanCity { city: (!out.is_empty()).then_some(out), fixes }
}

/// directory.ts's fold(): accents (the combining block only) and dots out, lower case, words apart by one space.
fn fold(s: &str) -> String {
    let d: String = nfkd(s).chars().filter(|c| !('\u{300}'..='\u{36F}').contains(c)).collect();
    let k = static_re!(r"[.'’]").replace_all(&lower(&d), "").into_owned();
    let k = static_re!(r"[^\p{L}\p{N}]+").replace_all(&k, " ");
    trim(&k).to_string()
}

/// countryCode(): the ISO code a country column means ("Germany", "DEU", "de", "Berlin, Germany"), "EU" for Europe.
pub fn country_code(raw: Option<&str>) -> Option<String> {
    let raw = raw.filter(|r| !r.is_empty())?;
    let t = tables();
    let try_one = |v: &str| -> Option<String> {
        let v = trim(v);
        if static_re!("^[A-Za-z]{2}$").is_match(v) {
            let up = upper(v);
            return match up.as_str() {
                "UK" => Some("GB".into()),
                "EL" => Some("GR".into()),
                "EU" => Some("EU".into()),
                _ => t.iso2.contains(&up).then_some(up),
            };
        }
        t.country_names.get(&fold(v)).cloned()
    };
    if let Some(c) = try_one(raw) {
        return Some(c);
    }
    let parts: Vec<&str> = static_re!(r"[,;/|()]+").split(raw).map(trim).filter(|p| !p.is_empty()).collect();
    parts.iter().rev().find_map(|p| try_one(p))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cleans_places() {
        let s = clean_state("Calif.");
        assert_eq!((s.state.as_deref(), s.country), (Some("CA"), Some("US")));
        assert_eq!(clean_state("N.Y.").state.as_deref(), Some("NY"));
        assert_eq!(clean_state("NT").country, None);
        assert_eq!(clean_state("STRATFORD-UPON-AVON").state.as_deref(), Some("Stratford-upon-Avon"));
        assert_eq!(clean_city("NYC").city.as_deref(), Some("New York"));
        assert_eq!(clean_city("ft. worth").city.as_deref(), Some("Fort Worth"));
        assert_eq!(clean_city("o'fallon").city.as_deref(), Some("O'Fallon"));
        assert_eq!(country_code(Some("Deutschland")).as_deref(), Some("DE"));
        assert_eq!(country_code(Some("Berlin, Germany")).as_deref(), Some("DE"));
        assert_eq!(country_code(Some("uk")).as_deref(), Some("GB"));
        assert_eq!(country_code(Some("Ελλάδα")).as_deref(), Some("GR"));
        assert_eq!(country_code(Some("N/A")), None);
    }
}
