//! The place list behind "near Chicago" and "within 50 miles of Austin" (packages/leads/src/directory-fields/places.ts,
//! the lookups smart search uses): GeoNames' cities15000 (CC BY 4.0, credited in NOTICE), exported by
//! search-export.test.ts to data/places.tsv. The text is part of the app; the index over it is built the first time
//! such words come ([`load`]) and dropped again after ten minutes unused, as the TypeScript did.

use std::collections::HashMap;
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

use regex::Regex;

use super::js;
use super::lexicon::decompose;

/// Unused this long, the index is dropped (the next lookup builds it again).
pub const PLACES_IDLE: Duration = Duration::from_secs(10 * 60);

const CODE_REGIONS: [&str; 3] = ["US", "CA", "AU"];

/// One place as a lookup returns it.
#[derive(Clone, Debug, PartialEq)]
pub struct Place {
    pub name: String,
    pub region_name: Option<String>,
    pub country: String,
    /// Two decimals as stored (the list keeps float32).
    pub lat: f64,
    pub lng: f64,
}

struct Index {
    names: Vec<&'static str>,
    country: Vec<&'static str>,
    region: Vec<Option<&'static str>>,
    lat: Vec<f32>,
    lng: Vec<f32>,
    /// Each key a place is found by (its name, ASCII name, initials, name without "city") → the largest such place.
    first: HashMap<String, u32>,
}

struct State {
    index: Option<std::sync::Arc<Index>>,
    used: Instant,
}

fn state() -> &'static Mutex<State> {
    static S: OnceLock<Mutex<State>> = OnceLock::new();
    S.get_or_init(|| Mutex::new(State { index: None, used: Instant::now() }))
}

/// placeKey: accents off, lowercase, anything but a-z and 0-9 as one space.
pub fn place_key(s: &str) -> String {
    static RES: OnceLock<(Regex, Regex)> = OnceLock::new();
    let (marks, other) = RES.get_or_init(|| (Regex::new(r"\p{M}").unwrap(), Regex::new(r"[^a-z0-9]+").unwrap()));
    let s = decompose(s, false);
    let s = marks.replace_all(&s, "").to_lowercase();
    other.replace_all(&s, " ").trim().to_string()
}

/// Words that make a search need the place list: load it before reading them.
pub fn needs_places(text: &str) -> bool {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"(?i)(?-u:\b)(?:near|nearby|within|around|close to)(?-u:\b)").unwrap()).is_match(text)
}

/// The place list (GeoNames cities15000, CC BY 4.0), shipped gzipped and unpacked the first time it's needed.
fn places_text() -> &'static str {
    static TEXT: OnceLock<String> = OnceLock::new();
    TEXT.get_or_init(|| {
        use std::io::Read as _;
        let mut out = String::new();
        flate2::read::GzDecoder::new(&include_bytes!("data/places.tsv.gz")[..]).read_to_string(&mut out).expect("the bundled place list");
        out
    })
}

fn build() -> Index {
    let text: &'static str = places_text();
    let mut region_names: HashMap<&str, &'static str> = HashMap::new();
    let mut region_at: HashMap<String, Option<&'static str>> = HashMap::new();
    let mut ix = Index { names: Vec::new(), country: Vec::new(), region: Vec::new(), lat: Vec::new(), lng: Vec::new(), first: HashMap::new() };
    for line in text.split('\n') {
        if let Some(rest) = line.strip_prefix("R\t") {
            let mut p = rest.split('\t');
            if let (Some(key), Some(name)) = (p.next(), p.next()) {
                if !key.is_empty() && !name.is_empty() {
                    region_names.insert(key, name);
                }
            }
            continue;
        }
        let cols: Vec<&'static str> = line.split('\t').collect();
        let col = |i: usize| cols.get(i).copied().unwrap_or("");
        let (name, ascii, abbr, country, admin1) = (col(0), col(1), col(2), col(3), col(4));
        if name.is_empty() || country.is_empty() {
            continue;
        }
        let i = ix.names.len() as u32;
        let rk = format!("{country}.{admin1}");
        let region = *region_at.entry(rk.clone()).or_insert_with(|| region_names.get(rk.as_str()).copied());
        let la = col(5).parse::<f64>().unwrap_or(f64::NAN) as f32;
        let ln = col(6).parse::<f64>().unwrap_or(f64::NAN) as f32;
        ix.names.push(name);
        ix.country.push(country);
        ix.region.push(region);
        ix.lat.push(la);
        ix.lng.push(ln);
        let key = place_key(name);
        let mut index = |k: String| {
            if !k.is_empty() {
                ix.first.entry(k).or_insert(i);
            }
        };
        // "New York City" is also found without "city" (as the Directory writes it).
        if key.ends_with(" city") && key.split(' ').count() >= 3 {
            index(key[..key.len() - 5].to_string());
        }
        if !ascii.is_empty() {
            index(place_key(ascii));
        }
        if !abbr.is_empty() {
            for a in abbr.split(',') {
                index(place_key(a));
            }
        }
        index(key);
    }
    ix
}

/// Builds the index once (tens of milliseconds); every lookup needs it first.
pub fn load() {
    let mut s = state().lock().unwrap_or_else(|p| p.into_inner());
    s.used = Instant::now();
    if s.index.is_none() {
        s.index = Some(std::sync::Arc::new(build()));
    }
}

pub fn loaded() -> bool {
    state().lock().map(|s| s.index.is_some()).unwrap_or(false)
}

/// Drops the index (tests, and after it has gone unused).
pub fn unload() {
    if let Ok(mut s) = state().lock() {
        s.index = None;
    }
}

/// Drops the index when it has gone unused for [`PLACES_IDLE`]; the search RPC calls it now and then.
pub fn unload_if_idle() {
    if let Ok(mut s) = state().lock() {
        if s.index.is_some() && s.used.elapsed() >= PLACES_IDLE {
            s.index = None;
        }
    }
}

fn index() -> Option<std::sync::Arc<Index>> {
    let mut s = state().lock().ok()?;
    let ix = s.index.clone()?;
    s.used = Instant::now();
    Some(ix)
}

/// The single best place for a name in free text: a whole name, the largest. None before [`load`].
pub fn place_by_name(name: &str) -> Option<Place> {
    let ix = index()?;
    let name_part = name.split(',').next().unwrap_or("");
    let i = *ix.first.get(&place_key(name_part))? as usize;
    // Two decimals as stored (float32 holds them to about 1 m).
    let two = |x: f32| js::round(x as f64 * 100.0) / 100.0;
    Some(Place { name: ix.names[i].to_string(), region_name: ix.region[i].map(str::to_string), country: ix.country[i].to_string(), lat: two(ix.lat[i]), lng: two(ix.lng[i]) })
}

/// "Austin, Texas", "London, England, GB": the region's name, and the country outside the US, Canada and Australia.
pub fn place_label(p: &Place) -> String {
    let region = match &p.region_name {
        Some(r) if !r.is_empty() && *r != p.name => format!(", {r}"),
        _ => String::new(),
    };
    let country = if CODE_REGIONS.contains(&p.country.as_str()) { String::new() } else { format!(", {}", p.country) };
    format!("{}{region}{country}", p.name)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn finds_places_by_name_once_loaded() {
        assert!(needs_places("VPs NEAR Boston") && !needs_places("nearly there"));
        load();
        let austin = place_by_name("austin").unwrap();
        assert_eq!(place_label(&austin), "Austin, Texas");
        assert_eq!(place_by_name("new york").unwrap().name, "New York City");
        assert!(place_by_name("xyzzyville").is_none());
        let london = place_by_name("london").unwrap();
        assert_eq!(place_label(&london), "London, England, GB");
    }
}
