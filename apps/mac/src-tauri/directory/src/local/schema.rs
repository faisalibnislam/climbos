//! Schema stubs (src/engine/directory/schema.ts): a Directory written before a column existed keeps working.
//!
//! Parquet files are never rewritten just to add a column. Every read of people, deltas, source rows and search rows
//! lists one empty Parquet file with today's full schema beside the real files and reads them with union_by_name, so a
//! column missing from every older file reads as empty instead of failing. The stubs sit under
//! <root>/.schema/part=none/ so a read with hive partitioning sees the same key as the real files; each name carries a
//! hash of its columns (the same SHA-1 prefix as before), so a schema change writes a new stub and old ones go.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};

use super::duckdb::DuckConn;
use super::sql::lit;

pub const STUB_NAMES: [&str; 5] = ["people", "people-delta", "source", "search", "search-delta"];

fn stubs() -> &'static Mutex<HashMap<(PathBuf, String), PathBuf>> {
    static S: OnceLock<Mutex<HashMap<(PathBuf, String), PathBuf>>> = OnceLock::new();
    S.get_or_init(Default::default)
}

fn dir_of(root: &Path) -> PathBuf {
    root.join(".schema").join("part=none")
}

/// The stub's path for this root and name (set by ensure_stub), or None before it's written.
pub fn stub_path(root: &Path, name: &str) -> Option<PathBuf> {
    let p = stubs().lock().unwrap().get(&(root.to_path_buf(), name.to_string())).cloned()?;
    p.exists().then_some(p)
}

/// A read_parquet() file list: the given files or globs, plus the stub when there is one.
pub fn with_stub(root: &Path, name: &str, files: &[String]) -> String {
    let mut all: Vec<String> = files.to_vec();
    if let Some(s) = stub_path(root, name) {
        all.push(s.to_string_lossy().into_owned());
    }
    format!("[{}]", all.iter().map(|f| lit(f)).collect::<Vec<_>>().join(", "))
}

/// Writes the empty file of `select` (run with `limit 0`) unless the same schema's stub is there already. `spec`
/// identifies the schema (its column list and types).
pub fn ensure_stub(c: &DuckConn, root: &Path, name: &str, select: &str, spec: &str) -> Result<PathBuf, String> {
    let dir = dir_of(root);
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let file = dir.join(format!("{name}-{}.parquet", &sha1_hex(spec.as_bytes())[..10]));
    if !file.exists() {
        let tmp = PathBuf::from(format!("{}.tmp", file.to_string_lossy()));
        c.run(&format!("copy (select * from ({select}) limit 0) to {} (format parquet)", lit(&tmp.to_string_lossy())))?;
        std::fs::rename(&tmp, &file).map_err(|e| e.to_string())?;
    }
    // Stubs of an older schema go.
    if let Ok(rd) = std::fs::read_dir(&dir) {
        for e in rd.flatten() {
            let f = e.file_name().to_string_lossy().into_owned();
            if f.starts_with(&format!("{name}-")) && e.path() != file && !f.ends_with(".tmp") {
                let _ = std::fs::remove_file(e.path());
            }
        }
    }
    stubs().lock().unwrap().insert((root.to_path_buf(), name.to_string()), file.clone());
    Ok(file)
}

/// Lets reads under `to_root` (a backup's frozen or restored copy) list the stubs written for `from_root` (the live
/// Directory). Returns how many it found.
pub fn share_stubs(from_root: &Path, to_root: &Path) -> usize {
    let mut n = 0;
    for name in STUB_NAMES {
        for (from, to) in [(from_root.to_path_buf(), to_root.to_path_buf()), (from_root.join("search"), to_root.join("search"))] {
            if let Some(p) = stub_path(&from, name) {
                stubs().lock().unwrap().insert((to, name.to_string()), p);
                n += 1;
            }
        }
    }
    n
}

/// A typed empty relation of these columns ("select null::t as c, ..."), the usual stub query.
pub fn typed_empty(columns: &[(&str, &str)]) -> String {
    format!("select {}", columns.iter().map(|(c, t)| format!("null::{t} as {c}")).collect::<Vec<_>>().join(", "))
}

pub fn spec_of(columns: &[(&str, &str)]) -> String {
    columns.iter().map(|(c, t)| format!("{c} {t}")).collect::<Vec<_>>().join(",")
}

/// SHA-1 as lowercase hex (only for stub names, matching the files the TypeScript engine wrote).
pub fn sha1_hex(data: &[u8]) -> String {
    let mut h: [u32; 5] = [0x67452301, 0xEFCDAB89, 0x98BADCFE, 0x10325476, 0xC3D2E1F0];
    let mut msg = data.to_vec();
    let bits = (data.len() as u64).wrapping_mul(8);
    msg.push(0x80);
    while msg.len() % 64 != 56 {
        msg.push(0);
    }
    msg.extend_from_slice(&bits.to_be_bytes());
    for chunk in msg.chunks(64) {
        let mut w = [0u32; 80];
        for i in 0..16 {
            w[i] = u32::from_be_bytes([chunk[4 * i], chunk[4 * i + 1], chunk[4 * i + 2], chunk[4 * i + 3]]);
        }
        for i in 16..80 {
            w[i] = (w[i - 3] ^ w[i - 8] ^ w[i - 14] ^ w[i - 16]).rotate_left(1);
        }
        let (mut a, mut b, mut c, mut d, mut e) = (h[0], h[1], h[2], h[3], h[4]);
        for (i, wi) in w.iter().enumerate() {
            let (f, k) = match i {
                0..=19 => ((b & c) | (!b & d), 0x5A827999),
                20..=39 => (b ^ c ^ d, 0x6ED9EBA1),
                40..=59 => ((b & c) | (b & d) | (c & d), 0x8F1BBCDC),
                _ => (b ^ c ^ d, 0xCA62C1D6),
            };
            let t = a.rotate_left(5).wrapping_add(f).wrapping_add(e).wrapping_add(k).wrapping_add(*wi);
            e = d;
            d = c;
            c = b.rotate_left(30);
            b = a;
            a = t;
        }
        h[0] = h[0].wrapping_add(a);
        h[1] = h[1].wrapping_add(b);
        h[2] = h[2].wrapping_add(c);
        h[3] = h[3].wrapping_add(d);
        h[4] = h[4].wrapping_add(e);
    }
    h.iter().map(|x| format!("{x:08x}")).collect()
}

#[cfg(test)]
mod tests {
    #[test]
    fn sha1() {
        assert_eq!(super::sha1_hex(b"abc"), "a9993e364706816aba3e25717850c26c9cd0d89d");
        assert_eq!(super::sha1_hex(b""), "da39a3ee5e6b4b0d3255bfef95601890afd80709");
    }
}
