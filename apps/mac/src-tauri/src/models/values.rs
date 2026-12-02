//! Value-vector stores for smart search (docs/intelligence-reference.md "Search"): e5 vectors of
//! *distinct values* (job titles, industries, topic names, tender titles, signal texts), never one per
//! Directory person. One folder per kind, chosen by the engine:
//!
//!   vectors.i8   n rows of `dims` int8 numbers (e5 unit vectors x 127, rounded), appended
//!   values.txt   the n values, one a line, same order (newlines in a value become spaces)
//!
//! Searches map the vectors file instead of reading it, so a big store costs page cache (which macOS
//! takes back under pressure), not the shell's own memory: at 2M titles the file is 768 MB on disk and
//! the shell keeps only the line offsets (4 bytes a value). Appends go to the end of both files; a
//! crash between the two is repaired on the next open (the longer file is cut back to the shorter).
//!
//!   models.values_append {dir, dims, values: [..], vectors: base64}  -> {count, added}
//!   models.values_search {dir, dims, queries: base64, k?, floor?}     -> {hits: [[{row, value, score}]], rows, ms}
//!   models.values_has    {dir, values: [..]}                          -> {has: [bool]}
//!   models.values_stats  {dir}                                        -> {count, dims, bytes}
//!   models.values_close  {dir?}                                       -> lets the open stores go

use std::collections::{HashMap, HashSet};
use std::fs::{self, File, OpenOptions};
use std::hash::{Hash, Hasher};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use std::time::Instant;

use memmap2::Mmap;
use serde_json::{json, Value};

use super::knn;

const VECTORS: &str = "vectors.i8";
const VALUES: &str = "values.txt";
/// One request's worth: the engine sends batches of a few hundred.
const MAX_APPEND: usize = 10_000;

struct Store {
    dims: usize,
    /// Byte length of each file when mapped: a newer append makes the mapping stale.
    len: (u64, u64),
    vectors: Option<Mmap>,
    values: Option<Mmap>,
    /// Start of each line in values.txt, plus the end.
    starts: Vec<u32>,
    /// Hashes of every value, built on the first `has` (the background embedder) and dropped on close.
    seen: Option<HashSet<u64>>,
}

fn stores() -> &'static Mutex<HashMap<PathBuf, Store>> {
    static S: OnceLock<Mutex<HashMap<PathBuf, Store>>> = OnceLock::new();
    S.get_or_init(|| Mutex::new(HashMap::new()))
}

fn hash(v: &str) -> u64 {
    let mut h = std::collections::hash_map::DefaultHasher::new();
    v.hash(&mut h);
    h.finish()
}

/// A value as stored: one line, trimmed, at most 300 bytes (cut on a character boundary).
fn tidy(v: &str) -> String {
    let one: String = v.chars().map(|c| if c == '\n' || c == '\r' { ' ' } else { c }).collect();
    let t = one.trim();
    let mut end = t.len().min(300);
    while !t.is_char_boundary(end) {
        end -= 1;
    }
    t[..end].to_string()
}

fn dir_param(params: &Value) -> Result<PathBuf, String> {
    let d = PathBuf::from(params.get("dir").and_then(Value::as_str).ok_or("Missing dir.")?);
    if !d.is_absolute() || d.components().any(|c| matches!(c, std::path::Component::ParentDir)) {
        return Err("The store folder must be an absolute path.".into());
    }
    Ok(d)
}

fn file_len(p: &Path) -> u64 {
    fs::metadata(p).map(|m| m.len()).unwrap_or(0)
}

/// Opens (or re-opens after an append) the store in `dir`, repairing a torn append.
fn open<'a>(map: &'a mut HashMap<PathBuf, Store>, dir: &Path, dims: usize) -> Result<&'a mut Store, String> {
    let (vp, tp) = (dir.join(VECTORS), dir.join(VALUES));
    let len = (file_len(&vp), file_len(&tp));
    let fresh = map.get(dir).is_none_or(|s| s.len != len || s.dims != dims);
    if fresh {
        let mut starts: Vec<u32> = vec![0];
        let values = if len.1 > 0 {
            // SAFETY: the file is only ever appended to by this module, under the stores lock.
            let m = unsafe { Mmap::map(&File::open(&tp).map_err(|e| e.to_string())?) }.map_err(|e| e.to_string())?;
            for (i, b) in m.iter().enumerate() {
                if *b == b'\n' {
                    starts.push(i as u32 + 1);
                }
            }
            Some(m)
        } else {
            None
        };
        let lines = starts.len() - 1;
        let rows = (len.0 as usize) / dims;
        if rows != lines || !(len.0 as usize).is_multiple_of(dims) {
            // A torn append: keep the rows both files have.
            let keep = rows.min(lines);
            drop(values);
            OpenOptions::new().write(true).open(&vp).and_then(|f| f.set_len((keep * dims) as u64)).map_err(|e| e.to_string())?;
            OpenOptions::new().write(true).open(&tp).and_then(|f| f.set_len(starts[keep] as u64)).map_err(|e| e.to_string())?;
            map.remove(dir);
            return open(map, dir, dims);
        }
        let vectors = if len.0 > 0 {
            // SAFETY: as above.
            Some(unsafe { Mmap::map(&File::open(&vp).map_err(|e| e.to_string())?) }.map_err(|e| e.to_string())?)
        } else {
            None
        };
        let seen = map.remove(dir).and_then(|s| s.seen);
        map.insert(dir.to_path_buf(), Store { dims, len, vectors, values, starts, seen });
    }
    Ok(map.get_mut(dir).expect("just opened"))
}

impl Store {
    fn count(&self) -> usize {
        self.starts.len() - 1
    }
    fn value(&self, row: usize) -> &str {
        let (a, b) = (self.starts[row] as usize, self.starts[row + 1] as usize - 1);
        self.values.as_ref().and_then(|m| std::str::from_utf8(&m[a..b]).ok()).unwrap_or("")
    }
    fn seen(&mut self) -> &HashSet<u64> {
        if self.seen.is_none() {
            let set: HashSet<u64> = (0..self.count()).map(|r| hash(self.value(r))).collect();
            self.seen = Some(set);
        }
        self.seen.as_ref().expect("just built")
    }
}

fn dims_param(params: &Value) -> Result<usize, String> {
    let d = params.get("dims").and_then(Value::as_u64).unwrap_or(384) as usize;
    if d == 0 || d > 4096 {
        return Err("dims must be 1 to 4096.".into());
    }
    Ok(d)
}

pub fn append(params: &Value) -> Result<Value, String> {
    use base64::Engine as _;
    let dir = dir_param(params)?;
    let dims = dims_param(params)?;
    let values: Vec<String> = params.get("values").and_then(Value::as_array).ok_or("Missing values.")?.iter().map(|v| tidy(v.as_str().unwrap_or(""))).collect();
    let raw = base64::engine::general_purpose::STANDARD.decode(params.get("vectors").and_then(Value::as_str).ok_or("Missing vectors.")?).map_err(|e| format!("The vectors aren't base64: {e}"))?;
    if values.len() > MAX_APPEND {
        return Err(format!("At most {MAX_APPEND} values at a time."));
    }
    if raw.len() != values.len() * dims {
        return Err("The vectors don't match the values.".into());
    }
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let mut map = stores().lock().map_err(|_| "The value stores are busy.")?;
    let store = open(&mut map, &dir, dims)?;
    // Skip values already there (and repeats in this batch).
    let mut keep: Vec<usize> = Vec::new();
    let mut batch: HashSet<u64> = HashSet::new();
    {
        let seen = store.seen();
        for (i, v) in values.iter().enumerate() {
            let h = hash(v);
            if !v.is_empty() && !seen.contains(&h) && batch.insert(h) {
                keep.push(i);
            }
        }
    }
    if !keep.is_empty() {
        let mut vf = OpenOptions::new().create(true).append(true).open(dir.join(VECTORS)).map_err(|e| e.to_string())?;
        let mut tf = OpenOptions::new().create(true).append(true).open(dir.join(VALUES)).map_err(|e| e.to_string())?;
        let mut vbuf = Vec::with_capacity(keep.len() * dims);
        let mut tbuf = String::new();
        for &i in &keep {
            vbuf.extend_from_slice(&raw[i * dims..(i + 1) * dims]);
            tbuf.push_str(&values[i]);
            tbuf.push('\n');
        }
        // Vectors first: a value line is only ever there with its vector (open() cuts back a torn append).
        vf.write_all(&vbuf).and_then(|_| vf.sync_data()).map_err(|e| e.to_string())?;
        tf.write_all(tbuf.as_bytes()).and_then(|_| tf.sync_data()).map_err(|e| e.to_string())?;
        let mut seen = store.seen.take();
        if let Some(s) = seen.as_mut() {
            s.extend(keep.iter().map(|&i| hash(&values[i])));
        }
        let store = open(&mut map, &dir, dims)?;
        store.seen = seen;
        return Ok(json!({ "count": store.count(), "added": keep.len() }));
    }
    Ok(json!({ "count": store.count(), "added": 0 }))
}

pub fn search(params: &Value) -> Result<Value, String> {
    use base64::Engine as _;
    let dir = dir_param(params)?;
    let dims = dims_param(params)?;
    let k = params.get("k").and_then(Value::as_u64).unwrap_or(20).clamp(1, 500) as usize;
    let floor = params.get("floor").and_then(Value::as_f64).unwrap_or(0.0).clamp(-1.0, 1.0);
    let raw = base64::engine::general_purpose::STANDARD.decode(params.get("queries").and_then(Value::as_str).ok_or("Missing queries.")?).map_err(|e| format!("The queries aren't base64: {e}"))?;
    if raw.is_empty() || !raw.len().is_multiple_of(dims) || raw.len() / dims > 64 {
        return Err("Send 1 to 64 query rows of that many numbers.".into());
    }
    let queries: Vec<i8> = raw.into_iter().map(|b| b as i8).collect();
    let threads = params.get("threads").and_then(Value::as_u64).map(|t| t as usize).unwrap_or_else(knn::default_threads);
    let started = Instant::now();
    let mut map = stores().lock().map_err(|_| "The value stores are busy.")?;
    if !dir.join(VECTORS).exists() {
        return Ok(json!({ "hits": vec![Vec::<Value>::new(); queries.len() / dims], "rows": 0, "ms": 0 }));
    }
    let store = open(&mut map, &dir, dims)?;
    let rows = store.count();
    let data: &[i8] = match store.vectors.as_ref() {
        // SAFETY: i8 and u8 have the same layout.
        Some(m) => unsafe { std::slice::from_raw_parts(m.as_ptr() as *const i8, rows * dims) },
        None => &[],
    };
    let floor_i = (floor * 127.0 * 127.0).floor() as i32;
    let found = knn::search(data, dims, &queries, k, floor_i, threads);
    let hits: Vec<Vec<Value>> = found
        .into_iter()
        .map(|h| h.into_iter().map(|(row, score)| json!({ "row": row, "value": store.value(row as usize), "score": (score * 1000.0).round() / 1000.0 })).collect())
        .collect();
    Ok(json!({ "hits": hits, "rows": rows, "ms": started.elapsed().as_millis() as u64 }))
}

pub fn has(params: &Value) -> Result<Value, String> {
    let dir = dir_param(params)?;
    let dims = dims_param(params)?;
    let values: Vec<String> = params.get("values").and_then(Value::as_array).ok_or("Missing values.")?.iter().map(|v| tidy(v.as_str().unwrap_or(""))).collect();
    if values.len() > 100_000 {
        return Err("At most 100,000 values at a time.".into());
    }
    if !dir.join(VECTORS).exists() {
        return Ok(json!({ "has": vec![false; values.len()] }));
    }
    let mut map = stores().lock().map_err(|_| "The value stores are busy.")?;
    let seen = open(&mut map, &dir, dims)?.seen();
    Ok(json!({ "has": values.iter().map(|v| seen.contains(&hash(v))).collect::<Vec<_>>() }))
}

pub fn stats(params: &Value) -> Result<Value, String> {
    let dir = dir_param(params)?;
    let dims = dims_param(params)?;
    let bytes = file_len(&dir.join(VECTORS)) + file_len(&dir.join(VALUES));
    if bytes == 0 {
        return Ok(json!({ "count": 0, "dims": dims, "bytes": 0 }));
    }
    let mut map = stores().lock().map_err(|_| "The value stores are busy.")?;
    let s = open(&mut map, &dir, dims)?;
    Ok(json!({ "count": s.count(), "dims": dims, "bytes": bytes, "offsetBytes": s.starts.len() * 4, "hashBytes": s.seen.as_ref().map(|h| h.capacity() * 16).unwrap_or(0) }))
}

pub fn close(params: &Value) -> Value {
    let mut map = match stores().lock() {
        Ok(m) => m,
        Err(p) => p.into_inner(),
    };
    match params.get("dir").and_then(Value::as_str) {
        Some(d) => {
            map.remove(Path::new(d));
        }
        None => map.clear(),
    }
    let open = map.len();
    drop(map);
    // The store's hashes (about 260 MB at 2M titles) are freed now: hand the memory back to macOS too.
    super::system::release_free_memory();
    json!({ "open": open })
}

#[cfg(test)]
mod tests {
    use super::*;
    use base64::Engine as _;

    fn b64(v: &[i8]) -> String {
        base64::engine::general_purpose::STANDARD.encode(v.iter().map(|&x| x as u8).collect::<Vec<u8>>())
    }

    fn unit(seed: u32, dims: usize) -> Vec<i8> {
        let mut x = seed.wrapping_mul(2654435761) ^ 0x51ed_270b;
        let v: Vec<f32> = (0..dims)
            .map(|_| {
                x = x.wrapping_mul(1664525).wrapping_add(1013904223);
                ((x >> 16) % 201) as f32 - 100.0
            })
            .collect();
        let n = v.iter().map(|a| a * a).sum::<f32>().sqrt();
        v.iter().map(|a| ((a / n) * 127.0).round() as i8).collect()
    }

    #[test]
    fn appends_skips_repeats_searches_and_survives_a_torn_write() {
        let dir = std::env::temp_dir().join(format!("climbos-values-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        let d = dir.to_str().unwrap();
        let dims = 32;
        let vals = ["Head of IT", "IT Director", "Chief Information Officer", "Head of IT", "Dental Hygienist"];
        let vecs: Vec<i8> = (0..vals.len() as u32).flat_map(|i| unit(if i == 3 { 0 } else { i }, dims)).collect();
        let r = append(&json!({ "dir": d, "dims": dims, "values": vals, "vectors": b64(&vecs) })).unwrap();
        assert_eq!(r["added"], 4);
        // Again: nothing new.
        let r = append(&json!({ "dir": d, "dims": dims, "values": vals, "vectors": b64(&vecs) })).unwrap();
        assert_eq!(r["added"], 0);
        assert_eq!(r["count"], 4);
        let h = has(&json!({ "dir": d, "dims": dims, "values": ["IT Director", "Plumber"] })).unwrap();
        assert_eq!(h["has"], json!([true, false]));
        let s = search(&json!({ "dir": d, "dims": dims, "queries": b64(&unit(2, dims)), "k": 2 })).unwrap();
        assert_eq!(s["hits"][0][0]["value"], "Chief Information Officer");
        assert!(s["hits"][0][0]["score"].as_f64().unwrap() > 0.99);
        // A floor of 0.99 keeps only the exact one.
        let s = search(&json!({ "dir": d, "dims": dims, "queries": b64(&unit(2, dims)), "k": 5, "floor": 0.99 })).unwrap();
        assert_eq!(s["hits"][0].as_array().unwrap().len(), 1);
        // A torn append (a vector without its line) is cut back on the next open.
        close(&json!({}));
        OpenOptions::new().append(true).open(dir.join(VECTORS)).unwrap().write_all(&[1u8; 32]).unwrap();
        let st = stats(&json!({ "dir": d, "dims": dims })).unwrap();
        assert_eq!(st["count"], 4);
        assert_eq!(file_len(&dir.join(VECTORS)), 4 * 32);
        assert!(append(&json!({ "dir": "relative/path", "values": [], "vectors": "" })).is_err());
        close(&json!({}));
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn values_are_one_tidy_line() {
        assert_eq!(tidy("  Head\nof IT \r"), "Head of IT");
        assert_eq!(tidy(&"é".repeat(400)).len(), 300);
    }
}
