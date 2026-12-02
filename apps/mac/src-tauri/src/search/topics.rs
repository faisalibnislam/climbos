//! Similar companies and look-alikes for the window (apps/mac/src/engine/topics-rpc.ts and
//! packages/leads/src/topics: centreBy, similarTo, fromBytea): an exact scan over the workspace's company vectors,
//! which SQL can't do quickly.
//!
//!   rpc climbos_similar_companies { ws, seeds: uuid[], lim?: 1..200 } -> [{ id, score, seed }]
//!
//! The caller's membership is checked as the caller, then the workspace's rows are read as the service role. The
//! centred vectors are kept for the next call (one workspace at a time, ~400 bytes a company) until its vectors or
//! means change.

use std::collections::{HashMap, HashSet};
use std::sync::{Arc, Mutex, OnceLock};

use base64::Engine as _;
use serde_json::{json, Value};

use crate::api::{ApiError, Caller};
use crate::db::Role;

use super::js;
use super::Db;

pub const TOPIC_DIMS: usize = 384;
const SCALE: f64 = 127.0;

/// e5 unit vector → int8 (x127, rounded as JavaScript rounds, clamped).
pub fn quantize(v: &[f32]) -> Vec<i8> {
    v.iter().map(|x| js::round(*x as f64 * SCALE).clamp(-127.0, 127.0) as i8).collect()
}

/// Cosine of two int8 unit vectors.
pub fn cos_i8(a: &[i8], b: &[i8]) -> f64 {
    let s: i32 = a.iter().zip(b).map(|(x, y)| *x as i32 * *y as i32).sum();
    s as f64 / (SCALE * SCALE)
}

/// A bytea as the database hands it back: `{"$bytes": base64}` (db/values.rs) or "\x…" hex (PostgREST).
pub fn from_bytea(v: &Value) -> Option<Vec<i8>> {
    if let Some(b) = v.get("$bytes").and_then(Value::as_str) {
        return base64::engine::general_purpose::STANDARD.decode(b).ok().map(|b| b.into_iter().map(|x| x as i8).collect());
    }
    let hex = v.as_str()?.strip_prefix("\\x")?;
    let n = hex.len() / 2;
    Some((0..n).map(|i| u8::from_str_radix(hex.get(2 * i..2 * i + 2).unwrap_or(""), 16).unwrap_or(0) as i8).collect())
}

/// Means for centring: one over everything, and one per group (language).
#[derive(Clone, Debug, Default)]
pub struct CentreMeans {
    pub all: Vec<f32>,
    pub by: HashMap<String, Vec<f32>>,
}

/// Each row centred on its group's mean (or the overall one) and made a unit vector again, int8.
pub fn centre_by(data: &[i8], dims: usize, groups: &[String], means: &CentreMeans) -> Vec<i8> {
    let n = data.len() / dims;
    let mut out = vec![0i8; n * dims];
    let mut row = vec![0f64; dims];
    for r in 0..n {
        let m = groups.get(r).and_then(|g| means.by.get(g)).unwrap_or(&means.all);
        let mut norm = 0f64;
        for d in 0..dims {
            // A shorter mean reads as NaN past its end, as a Float32Array does.
            let x = data[r * dims + d] as f64 / SCALE - m.get(d).map_or(f64::NAN, |v| *v as f64);
            row[d] = x;
            norm += x * x;
        }
        let norm = norm.sqrt();
        let norm = if norm.is_nan() || norm == 0.0 { 1.0 } else { norm };
        for d in 0..dims {
            let v = js::round(row[d] / norm * SCALE);
            out[r * dims + d] = if v.is_nan() { 0 } else { v.clamp(-127.0, 127.0) as i8 };
        }
    }
    out
}

pub struct VectorSet {
    pub ids: Vec<String>,
    /// Row-major int8, ids.len() * dims.
    pub data: Vec<i8>,
    pub dims: usize,
}

#[derive(Clone, Debug, PartialEq)]
pub struct SimilarHit {
    pub id: String,
    pub score: f64,
    pub seed: String,
}

/// Companies most like any of the seeds, best first (the seeds left out). A company's score is its highest
/// similarity to a seed, and `seed` says which.
pub fn similar_to(set: &VectorSet, seeds: &[String], limit: usize) -> Vec<SimilarHit> {
    let pos: HashMap<&str, usize> = set.ids.iter().enumerate().map(|(i, id)| (id.as_str(), i)).collect();
    let mut seen = HashSet::new();
    let seed_rows: Vec<usize> = seeds.iter().filter(|s| seen.insert(s.as_str())).filter_map(|s| pos.get(s.as_str()).copied()).collect();
    if seed_rows.is_empty() || limit == 0 {
        return vec![];
    }
    let seed_set: HashSet<usize> = seed_rows.iter().copied().collect();
    let d = set.dims;
    let mut top: Vec<SimilarHit> = Vec::new();
    let mut worst = f64::NEG_INFINITY;
    for r in 0..set.ids.len() {
        if seed_set.contains(&r) {
            continue;
        }
        let mut best = f64::NEG_INFINITY;
        let mut from = seed_rows[0];
        for &s in &seed_rows {
            let v = cos_i8(&set.data[r * d..(r + 1) * d], &set.data[s * d..(s + 1) * d]);
            if v > best {
                best = v;
                from = s;
            }
        }
        if best < -1.0 {
            continue;
        }
        if top.len() < limit || best > worst {
            top.push(SimilarHit { id: set.ids[r].clone(), score: js::round(best * 1000.0) / 1000.0, seed: set.ids[from].clone() });
            top.sort_by(|a, b| b.score.partial_cmp(&a.score).unwrap_or(std::cmp::Ordering::Equal).then_with(|| js::cmp16(&a.id, &b.id)));
            if top.len() > limit {
                top.pop();
            }
            worst = top.last().map_or(f64::NEG_INFINITY, |h| h.score);
        }
    }
    top
}

pub fn is_uuid(s: &str) -> bool {
    let b = s.as_bytes();
    b.len() == 36 && b.iter().enumerate().all(|(i, c)| if [8, 13, 18, 23].contains(&i) { *c == b'-' } else { c.is_ascii_hexdigit() })
}

/// `${v}` for a row's value in a cache key (null as "null").
fn key_part(v: &Value) -> String {
    match v {
        Value::Null => "null".into(),
        other => js::string(Some(other)),
    }
}

struct Cached {
    ws: String,
    key: String,
    set: Arc<VectorSet>,
}

fn cache() -> &'static Mutex<Option<Cached>> {
    static C: OnceLock<Mutex<Option<Cached>>> = OnceLock::new();
    C.get_or_init(|| Mutex::new(None))
}

/// Whether the caller belongs to the workspace (asked as the caller, so row-level security decides).
pub async fn check_member(db: &dyn Db, caller: &Caller, ws: &str) -> Result<(), ApiError> {
    if !is_uuid(ws) {
        return Err(ApiError::rest(400, "22023", "Choose a workspace.", None, None));
    }
    let rows = db.query(Role::Authenticated, caller.claims.clone(), "select public.is_workspace_member($1::uuid) as ok", vec![json!(ws)]).await?;
    if rows.first().and_then(|r| r["ok"].as_bool()) != Some(true) {
        return Err(ApiError::rest(404, "P0002", "Workspace not found.", None, None));
    }
    Ok(())
}

/// climbos_similar_companies.
pub async fn similar_companies(db: &dyn Db, args: &serde_json::Map<String, Value>, caller: &Caller) -> Result<Value, ApiError> {
    let ws = js::string(args.get("ws"));
    if !is_uuid(&ws) {
        return Err(ApiError::rest(400, "22023", "Choose a workspace.", None, None));
    }
    let seeds: Vec<String> = args.get("seeds").and_then(Value::as_array).map(|a| a.iter().map(|s| js::string(Some(s))).filter(|s| is_uuid(s)).take(200).collect()).unwrap_or_default();
    if seeds.is_empty() {
        return Err(ApiError::rest(400, "22023", "Choose at least one company.", None, None));
    }
    let lim = {
        let n = match args.get("lim") {
            None | Some(Value::Null) => 50.0,
            Some(Value::Number(n)) => n.as_f64().unwrap_or(f64::NAN),
            Some(Value::String(s)) => {
                let t = s.trim();
                if t.is_empty() {
                    0.0
                } else {
                    t.parse::<f64>().unwrap_or(f64::NAN)
                }
            }
            Some(Value::Bool(b)) => f64::from(u8::from(*b)),
            Some(_) => f64::NAN,
        }
        .floor();
        let n = if n.is_nan() || n == 0.0 { 50.0 } else { n };
        n.clamp(1.0, 200.0) as usize
    };
    check_member(db, caller, &ws).await?;
    // Membership checked once; the vectors are read without row-level security's per-row check.
    let sr = Role::ServiceRole;
    let claims = caller.claims.clone();
    let head = db
        .query(
            sr,
            claims.clone(),
            "select (select count(*)::integer from public.company_embeddings where workspace_id = $1) as n, (select max(embedded_at)::text from public.company_embeddings where workspace_id = $1) as newest, (select built_at::text from public.topic_state where workspace_id = $1) as built",
            vec![json!(ws)],
        )
        .await?;
    let h = head.first().cloned().unwrap_or(Value::Null);
    let key = format!("{}|{}|{}", key_part(&h["n"]), key_part(&h["newest"]), key_part(&h["built"]));
    let hit = cache().lock().ok().and_then(|c| c.as_ref().filter(|c| c.ws == ws && c.key == key).map(|c| c.set.clone()));
    let set = match hit {
        Some(s) => s,
        None => {
            let state = db.query(sr, claims.clone(), "select means from public.topic_state where workspace_id = $1", vec![json!(ws)]).await?;
            let rows = db.query(sr, claims.clone(), "select company_id, lang, vector from public.company_embeddings where workspace_id = $1 order by company_id", vec![json!(ws)]).await?;
            let mut ids = Vec::new();
            let mut langs = Vec::new();
            let mut data: Vec<i8> = Vec::with_capacity(rows.len() * TOPIC_DIMS);
            for r in &rows {
                let Some(v) = from_bytea(&r["vector"]) else { continue };
                if v.len() != TOPIC_DIMS {
                    continue;
                }
                data.extend_from_slice(&v);
                ids.push(js::string(Some(&r["company_id"])));
                langs.push(js::string(Some(&r["lang"])));
            }
            let f32s = |v: &Value| -> Vec<f32> { v.as_array().map(|a| a.iter().map(|x| x.as_f64().unwrap_or(f64::NAN) as f32).collect()).unwrap_or_default() };
            let means = state.first().map(|s| &s["means"]).filter(|m| m["all"].as_array().is_some_and(|a| a.len() == TOPIC_DIMS)).map(|m| CentreMeans {
                all: f32s(&m["all"]),
                by: m["by"].as_object().map(|o| o.iter().map(|(k, v)| (k.clone(), f32s(v))).collect()).unwrap_or_default(),
            });
            // Before the first grouping there are no means yet: compare the raw vectors.
            let data = match &means {
                Some(m) => centre_by(&data, TOPIC_DIMS, &langs, m),
                None => data,
            };
            let set = Arc::new(VectorSet { ids, data, dims: TOPIC_DIMS });
            if let Ok(mut c) = cache().lock() {
                *c = Some(Cached { ws: ws.clone(), key, set: set.clone() });
            }
            set
        }
    };
    let hits = similar_to(&set, &seeds, lim);
    Ok(Value::Array(hits.into_iter().map(|h| json!({ "id": h.id, "score": js::value(h.score), "seed": h.seed })).collect()))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Three tight groups of eight in 64 dimensions (the topics tests' blobs, made without randomness).
    fn blobs() -> (VectorSet, Vec<usize>) {
        let (dims, per, groups) = (64, 8, 3);
        let mut data = Vec::new();
        let mut truth = Vec::new();
        for g in 0..groups {
            for i in 0..per {
                let mut v = vec![0f32; dims];
                v[g * 10] = 1.0;
                v[g * 10 + 1 + (i % 5)] = 0.3 + 0.05 * i as f32;
                let n = v.iter().map(|x| x * x).sum::<f32>().sqrt();
                data.extend(quantize(&v.iter().map(|x| x / n).collect::<Vec<_>>()));
                truth.push(g);
            }
        }
        // Interleave the groups so row order says nothing.
        let n = groups * per;
        let order: Vec<usize> = (0..n).map(|i| (i % groups) * per + i / groups).collect();
        let mut d2 = Vec::new();
        let mut t2 = Vec::new();
        for &o in &order {
            d2.extend_from_slice(&data[o * dims..(o + 1) * dims]);
            t2.push(truth[o]);
        }
        (VectorSet { ids: (0..n).map(|i| format!("c{i}")).collect(), data: d2, dims }, t2)
    }

    #[test]
    fn ranks_companies_like_any_of_the_seeds_without_the_seeds() {
        let (set, truth) = blobs();
        let g = |id: &str| truth[id[1..].parse::<usize>().unwrap()];
        let hits = similar_to(&set, &["c0".into()], 7);
        assert_eq!(hits.len(), 7);
        assert!(hits.iter().all(|h| g(&h.id) == g("c0") && h.seed == "c0"), "{hits:?}");
        let both = similar_to(&set, &["c0".into(), "c1".into()], 14);
        let groups: HashSet<usize> = both.iter().map(|h| g(&h.id)).collect();
        assert_eq!(groups, [g("c0"), g("c1")].into_iter().collect());
        assert!(similar_to(&set, &["nope".into()], 5).is_empty());
        assert!(hits.windows(2).all(|w| w[0].score >= w[1].score));
    }

    #[test]
    fn reads_bytea_both_ways_and_centres_on_the_groups_mean() {
        let v: Vec<i8> = vec![1, -2, 127, -127];
        assert_eq!(from_bytea(&json!({ "$bytes": "Af5/gQ==" })), Some(v.clone()));
        assert_eq!(from_bytea(&json!("\\x01fe7f81")), Some(v));
        assert_eq!(from_bytea(&json!(5)), None);
        assert_eq!(quantize(&[0.5, -0.5, 2.0, -0.0039]), vec![64, -63, 127, 0]);
        let means = CentreMeans { all: vec![0.0, 0.0], by: [("de".to_string(), vec![0.5, 0.0])].into_iter().collect() };
        let out = centre_by(&[127, 0, 127, 0], 2, &["de".into(), "en".into()], &means);
        assert_eq!(out, vec![127, 0, 127, 0]);
        let out = centre_by(&[64, 64], 2, &["de".into()], &means);
        assert_eq!(out, vec![1, 127]);
        assert!(is_uuid("11111111-1111-4111-8111-111111111111") && !is_uuid("nope"));
    }
}
