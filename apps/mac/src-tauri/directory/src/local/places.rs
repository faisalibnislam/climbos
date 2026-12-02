//! The offline place list (packages/leads/src/directory-fields/places.ts) for the import: the nearest listed place
//! to coordinates (to fill a missing city, region or country) and each country's rough box (to read which way
//! round coordinates are written). The list is GeoNames' cities15000 (CC BY 4.0, credited in NOTICE), unzipped
//! into data/places.tsv by scripts/normalise-data.mjs.
//!
//! The list (about 32,000 places) is read the first time a lookup needs it and dropped again after ten minutes
//! unused, as the TypeScript does. The search's place lookups by name (findPlaces, placeByName) aren't ported here.

use std::collections::HashMap;
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};

use crate::clean::places::{clean_city, state_code};

const TSV: &str = include_str!("data/places.tsv");

/// Unused this long, the list is dropped (the next lookup reads it again).
pub const PLACES_IDLE: Duration = Duration::from_secs(10 * 60);

/// One listed place, as a lookup returns it.
#[derive(Clone, Debug, PartialEq)]
pub struct Place {
    pub name: String,
    /// The name as the Directory writes a city (its clean-up: "New York City" -> "New York").
    pub city: String,
    /// The region as the Directory stores it: a code in the US, Canada and Australia ("TX", "ON", "NSW"), else the name.
    pub region: Option<String>,
    pub region_name: Option<String>,
    pub country: String,
    /// Two decimals as stored.
    pub lat: f64,
    pub lng: f64,
    pub pop: u32,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct CountryBox {
    pub s: f64,
    pub n: f64,
    pub w: f64,
    pub e: f64,
}

/// The loaded list, by column (as the TypeScript keeps it; coordinates as 32-bit floats).
struct Cache {
    names: Vec<String>,
    country: Vec<u16>,
    countries: Vec<String>,
    region: Vec<u16>,
    /// Index 0 is "no region".
    regions: Vec<(Option<String>, Option<String>)>,
    lat: Vec<f32>,
    lng: Vec<f32>,
    pop: Vec<u32>,
    grid: HashMap<(i32, i32), Vec<u32>>,
    boxes: HashMap<String, CountryBox>,
}

const CODE_REGIONS: [&str; 3] = ["US", "CA", "AU"];

fn parse() -> Cache {
    let mut region_names: HashMap<&str, &str> = HashMap::new();
    let mut c = Cache {
        names: Vec::new(),
        country: Vec::new(),
        countries: Vec::new(),
        region: Vec::new(),
        regions: vec![(None, None)],
        lat: Vec::new(),
        lng: Vec::new(),
        pop: Vec::new(),
        grid: HashMap::new(),
        boxes: HashMap::new(),
    };
    let mut country_at: HashMap<String, u16> = HashMap::new();
    let mut region_at: HashMap<String, u16> = HashMap::new();
    for line in TSV.split('\n') {
        if let Some(rest) = line.strip_prefix("R\t") {
            let mut p = rest.split('\t');
            if let (Some(k), Some(n)) = (p.next(), p.next()) {
                if !k.is_empty() && !n.is_empty() {
                    region_names.insert(k, n);
                }
            }
            continue;
        }
        let f: Vec<&str> = line.split('\t').collect();
        let get = |i: usize| f.get(i).copied().unwrap_or("");
        let (name, country, admin1) = (get(0), get(3), get(4));
        if name.is_empty() || country.is_empty() {
            continue;
        }
        let i = c.names.len() as u32;
        c.names.push(name.to_string());
        let ci = *country_at.entry(country.to_string()).or_insert_with(|| {
            c.countries.push(country.to_string());
            (c.countries.len() - 1) as u16
        });
        c.country.push(ci);
        let rk = format!("{country}.{admin1}");
        let ri = match region_at.get(&rk) {
            Some(&r) => r,
            None => {
                let region_name = region_names.get(rk.as_str()).map(|s| s.to_string());
                // The Directory keeps US states, Canadian provinces and Australian states as codes (clean/places.ts).
                let region = region_name.as_ref().map(|rn| {
                    if country == "US" && admin1.len() == 2 && admin1.bytes().all(|b| b.is_ascii_uppercase()) {
                        admin1.to_string()
                    } else if CODE_REGIONS.contains(&country) {
                        state_code(rn).map(|s| s.code).unwrap_or_else(|| rn.clone())
                    } else {
                        rn.clone()
                    }
                });
                c.regions.push((region, region_name));
                let r = (c.regions.len() - 1) as u16;
                region_at.insert(rk, r);
                r
            }
        };
        c.region.push(ri);
        let la: f64 = get(5).parse().unwrap_or(f64::NAN);
        let ln: f64 = get(6).parse().unwrap_or(f64::NAN);
        c.lat.push(la as f32);
        c.lng.push(ln as f32);
        c.pop.push(get(7).parse().unwrap_or(0));
        c.grid.entry((la.floor() as i32, ln.floor() as i32)).or_default().push(i);
        c.boxes
            .entry(country.to_string())
            .and_modify(|b| {
                b.s = b.s.min(la);
                b.n = b.n.max(la);
                b.w = b.w.min(ln);
                b.e = b.e.max(ln);
            })
            .or_insert(CountryBox { s: la, n: la, w: ln, e: ln });
    }
    c
}

struct Loaded {
    cache: Option<Arc<Cache>>,
    used: Instant,
    watching: bool,
}

fn state() -> &'static Mutex<Loaded> {
    static S: OnceLock<Mutex<Loaded>> = OnceLock::new();
    S.get_or_init(|| Mutex::new(Loaded { cache: None, used: Instant::now(), watching: false }))
}

/// The list, read on first use; drops itself after PLACES_IDLE unused.
fn data() -> Arc<Cache> {
    let mut st = state().lock().unwrap();
    st.used = Instant::now();
    if let Some(c) = &st.cache {
        return c.clone();
    }
    let c = Arc::new(parse());
    st.cache = Some(c.clone());
    if !st.watching {
        st.watching = true;
        std::thread::spawn(|| loop {
            std::thread::sleep(Duration::from_secs(60));
            let mut st = state().lock().unwrap();
            if st.cache.is_some() && st.used.elapsed() >= PLACES_IDLE {
                st.cache = None;
            }
            if st.cache.is_none() {
                st.watching = false;
                return;
            }
        });
    }
    c
}

/// Reads the list now (it's otherwise read by the first lookup).
pub fn load_places() {
    data();
}

/// Drops the list (tests, and after it has gone unused).
pub fn unload_places() {
    state().lock().unwrap().cache = None;
}

pub fn places_loaded() -> bool {
    state().lock().unwrap().cache.is_some()
}

fn place_at(c: &Cache, i: usize) -> Place {
    let (region, region_name) = c.regions[c.region[i] as usize].clone();
    let name = c.names[i].clone();
    Place {
        city: clean_city(&name).city.unwrap_or_else(|| name.clone()),
        name,
        region,
        region_name,
        country: c.countries[c.country[i] as usize].clone(),
        // Two decimals as stored (float32 holds them to about 1 m).
        lat: crate::clean::js::round(c.lat[i] as f64 * 100.0) / 100.0,
        lng: crate::clean::js::round(c.lng[i] as f64 * 100.0) / 100.0,
        pop: c.pop[i],
    }
}

fn rad(d: f64) -> f64 {
    d * std::f64::consts::PI / 180.0
}

fn km(a: f64, b: f64, c: f64, d: f64) -> f64 {
    let x = (rad(c - a) / 2.0).sin().powi(2) + rad(a).cos() * rad(c).cos() * (rad(d - b) / 2.0).sin().powi(2);
    2.0 * 6371.0088 * x.sqrt().min(1.0).asin()
}

/// nearestPlace(): the nearest listed place within `max_km`, searching outward cell by cell (1° cells; wraps at the
/// antimeridian), with its distance.
pub fn nearest_place(lat: f64, lng: f64, max_km: f64) -> Option<(Place, f64)> {
    let d = data();
    let mut best: Option<(usize, f64)> = None;
    let ring = ((max_km / 111.0 / rad(lat.abs().min(89.0)).cos().max(0.05)).ceil() + 1.0).min(180.0) as i32;
    let lat_ring = (max_km / 111.0).ceil() as i32 + 1;
    for dy in -lat_ring..=lat_ring {
        let cy = lat.floor() as i32 + dy;
        if !(-90..=89).contains(&cy) {
            continue;
        }
        for dx in -ring..=ring {
            let mut cx = lng.floor() as i32 + dx;
            if cx < -180 {
                cx += 360;
            }
            if cx >= 180 {
                cx -= 360;
            }
            for &i in d.grid.get(&(cy, cx)).map(Vec::as_slice).unwrap_or(&[]) {
                let i = i as usize;
                let dist = km(lat, lng, d.lat[i] as f64, d.lng[i] as f64);
                if dist <= max_km && best.is_none_or(|(_, b)| dist < b) {
                    best = Some((i, dist));
                }
            }
        }
    }
    best.map(|(i, k)| (place_at(&d, i), k))
}

/// countryBox(): a country's box from its listed places, padded by 4°: enough to tell lat,lng from lng,lat.
pub fn country_box(country: &str) -> Option<CountryBox> {
    let code = if country.chars().count() == 2 { Some(crate::clean::js::upper(country)) } else { crate::clean::places::country_code(Some(country)) };
    let d = data();
    let b = d.boxes.get(&code?)?;
    Some(CountryBox { s: b.s - 4.0, n: b.n + 4.0, w: b.w - 4.0, e: b.e + 4.0 })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn nearest_places_and_country_boxes() {
        let (p, km) = nearest_place(30.26, -97.75, 30.0).expect("Austin");
        assert_eq!((p.city.as_str(), p.region.as_deref(), p.country.as_str()), ("Austin", Some("TX"), "US"));
        assert!(km < 5.0);
        assert!(nearest_place(0.0, -150.0, 30.0).is_none());
        let b = country_box("GB").unwrap();
        assert!(b.s < 51.5 && b.n > 51.5 && b.w < 0.0 && b.e > 0.0);
        assert_eq!(country_box("United Kingdom"), Some(b));
        assert!(country_box("Atlantis").is_none());
        assert!(places_loaded());
    }
}
